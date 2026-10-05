/**
 * Tests for the engine's trigger gating, trace-row provenance, and plan-target
 * persistence (F5 + F2 recording hook, 2026-10-05 live ember run):
 *   - trace rows carry the round/turn captured from the COMBAT ARGUMENT at turn
 *     start, not the game.combat global at row-build time;
 *   - maybeAutomateTurn skips automation without a valid tracker position;
 *   - every plan bearing a target (attack, move, flee) forwards to
 *     memory.recordPlanTarget so non-attacking actors write lastTargets too.
 *
 * The engine is driven through the exported maybeAutomateTurn seam on the mocked world.
 */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {
  makeActor, makeToken, makeCombat, makeCombatant, resetWorld,
  TOKEN_DISPOSITIONS
} from "./helpers/mock.mjs";
import {standardActions} from "./helpers/world.mjs";

import {maybeAutomateTurn} from "../scripts/engine.js";
import {getMemory} from "../scripts/memory.js";
import * as trace from "../scripts/trace.js";

const MODULE_ID = "melting-pot";
const settle = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/** Actor-side useAction spy. `onCall` runs before returning (seam for mid-turn
 *  world mutations); actions "succeed" unless it returns null. */
function spyUseAction(actor, {onCall = null} = {}) {
  const calls = [];
  actor.useAction = async (actionId) => {
    calls.push(actionId);
    if ( onCall ) onCall(actionId);
    return {id: `msg-${calls.length}`};
  };
  return calls;
}

/** Give the token document the v14 move() the workflow path drives. */
function spyMove(tokenDoc) {
  const moves = [];
  tokenDoc.move = async (waypoint) => {
    moves.push({...waypoint});
    if ( typeof waypoint.x === "number" ) tokenDoc.x = waypoint.x;
    if ( typeof waypoint.y === "number" ) tokenDoc.y = waypoint.y;
    return true;
  };
  return moves;
}

/** The executor's message lookup reads game.messages like a Map. */
function stubMessageLookup() {
  game.messages.get = (id) => game.messages.find(m => m.id === id) ?? null;
}

/** A steady melee attacker in strike reach of a hostile threat, both in combat. */
function meleeScenario() {
  const attacker = makeActor({name: "Attacker", hp: [70, 70], ap: [6, 6], flags: {auto: true}});
  attacker.setFlag(MODULE_ID, "archetype", "brute"); // deterministic melee profile
  attacker.actions = standardActions();
  const attackerToken = makeToken(attacker, {x: 1000, y: 1000});
  const threat = makeActor({name: "Threat", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
  const threatToken = makeToken(threat, {x: 1040, y: 1000}); // 2 ft — inside strike reach
  const combat = makeCombat([
    makeCombatant(attacker, attackerToken),
    makeCombatant(threat, threatToken)
  ]);
  return {attacker, attackerToken, threat, threatToken, combat};
}

/** A steady melee chaser with an out-of-reach threat and a deep action pool —
 *  the turn is move-only for as long as the target stays far. */
function chaseScenario({ap = [6, 6]} = {}) {
  const chaser = makeActor({name: "Chaser", hp: [70, 70], ap, flags: {auto: true}});
  chaser.setFlag(MODULE_ID, "archetype", "brute");
  chaser.actions = standardActions();
  const chaserToken = makeToken(chaser, {x: 1000, y: 1000});
  const threat = makeActor({name: "Runner", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
  const threatToken = makeToken(threat, {x: 1200, y: 1000}); // 10 ft — out of strike reach
  const combat = makeCombat([
    makeCombatant(chaser, chaserToken),
    makeCombatant(threat, threatToken)
  ]);
  return {chaser, chaserToken, threat, threatToken, combat};
}

function rowsFor(actorId) {
  return trace.last(200).filter(r => r.actorId === actorId);
}

beforeEach(() => {
  resetWorld();
  trace.clear();
  stubMessageLookup();
});

describe("engine: trace row provenance", () => {
  test("round/turn come from the combat argument even when game.combat nulls mid-turn", async () => {
    const {attacker, combat} = meleeScenario();
    combat.round = 3; // mid-fight round, distinct from any fresh default
    const calls = spyUseAction(attacker, {
      onCall: () => { game.combat = null; } // the live failure: the global transitions while the turn runs
    });

    await maybeAutomateTurn(combat, "combatRound");

    assert.ok(calls.length >= 1, "a real attack step ran");
    const rows = rowsFor(attacker.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].round, 3, "the row describes the turn as triggered, not the global");
    assert.equal(rows[0].turn, 0);
    assert.equal(rows[0].combatId, combat.id);
  });
});

describe("engine: trigger gating", () => {
  test("automation skips when combat.round is not finite or combat.turn is null", async () => {
    const {attacker, combat} = meleeScenario();
    const calls = spyUseAction(attacker);

    combat.round = NaN; // degenerate round
    await maybeAutomateTurn(combat, "combatRound");
    combat.round = 1;
    combat.turn = null; // degenerate turn
    await maybeAutomateTurn(combat, "combatRound");

    assert.deepEqual(calls, [], "no automation ran for either degenerate trigger");
    assert.equal(rowsFor(attacker.id).length, 0, "no trace rows either");

    // Positive control: the same trigger with a valid tracker position runs the turn
    combat.turn = 0;
    await maybeAutomateTurn(combat, "combatRound");
    assert.ok(calls.length >= 1);
    assert.equal(rowsFor(attacker.id).length, 1);  });
});

describe("engine: plan-target persistence", () => {
  // ES module exports are live bindings and cannot be spied, so the forwarding is
  // verified behaviorally through memory.js's own state: a MOVE-only turn (unaffordable
  // attack pool) must still write lastTargets/sharedTargets — the write can only have
  // come from the move plan's recordPlanTarget forwarding.
  test("a move plan bearing a target forwards to memory.recordPlanTarget", async () => {
    const {chaser, chaserToken, threat, combat} = chaseScenario({ap: [1, 1]}); // AP 1: strike/heavyStrike unaffordable
    const calls = spyUseAction(chaser);
    spyMove(chaserToken);

    await maybeAutomateTurn(combat, "combatRound");

    assert.deepEqual(calls, [], "no attack ever ran — the turn is move-only");
    const memory = getMemory(combat);
    assert.equal(memory.lastTargets.get(chaser.id), threat.id,
      "the move plan recorded the target for persistence");
    assert.ok(memory.sharedTargets.get(threat.id)?.has(chaser.id),
      "sharedTargets gained the chaser for this round");
    const rows = rowsFor(chaser.id);
    assert.equal(rows.length, 1);
  });

  test("a flee plan bearing a target forwards to memory.recordPlanTarget too", async () => {
    const {chaser, chaserToken, threat, combat} = chaseScenario();
    chaser.setFlag(MODULE_ID, "moraleState", {combatId: combat.id, level: 10, disposition: "routing"});
    spyMove(chaserToken);

    await maybeAutomateTurn(combat, "combatRound");

    const memory = getMemory(combat);
    assert.equal(memory.lastTargets.get(chaser.id), threat.id,
      "the flee plan recorded the threat it fled from");
  });
});
