/**
 * Tests for the retreat / turn-lifecycle fixes from the 2026-10-05 live ember run (F1):
 *   - the escape preamble never attempts an action the system will refuse (restraint-only);
 *   - a successful flee hop zeroes the movement budget (no hop-looping to the ACTION_CAP);
 *   - TURN_TIMEOUT under autocycle still advances the tracker;
 *   - an abandoned (zombie) runTurn records no duplicate row — the tracker emits one
 *     timedOut row instead;
 *   - the pacing budget ends a turn cleanly before the timeout can fire mid-step.
 *
 * The engine is driven through the exported maybeAutomateTurn seam on the mocked world.
 */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {
  makeActor, makeToken, makeCombat, makeCombatant, resetWorld, setSetting,
  TOKEN_DISPOSITIONS
} from "./helpers/mock.mjs";
import {standardActions} from "./helpers/world.mjs";

import {maybeAutomateTurn} from "../scripts/engine.js";
import * as trace from "../scripts/trace.js";

const MODULE_ID = "melting-pot";
const settle = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/** Actor-side useAction spy. "escape" models the system's own refusal: a non-restrained
 *  actor's escape returns null (executor reports rejected); a restrained one succeeds. */
function spyUseAction(actor, {hangMs = 0} = {}) {
  const calls = [];
  const isRestrained = () => (actor.effects ?? [])
    .some(e => (e?.statuses?.has?.("restrained") === true) && Number.isFinite(e?.system?.dc));
  actor.useAction = async (actionId) => {
    calls.push(actionId);
    if ( hangMs > 0 ) await settle(hangMs);
    return (actionId === "escape") && !isRestrained() ? null : {id: `msg-${calls.length}`};
  };
  return calls;
}

/** Give the token document the v14 move() the workflow path drives: waypoints are
 *  TOP-LEFT coordinates; committing updates x/y (and elevation) and resolves true. */
function spyMove(tokenDoc) {
  const moves = [];
  tokenDoc.move = async (waypoint) => {
    moves.push({...waypoint});
    if ( typeof waypoint.x === "number" ) tokenDoc.x = waypoint.x;
    if ( typeof waypoint.y === "number" ) tokenDoc.y = waypoint.y;
    if ( typeof waypoint.elevation === "number" ) tokenDoc.elevation = waypoint.elevation;
    return true;
  };
  return moves;
}

/** The executor's message lookup reads game.messages like a Map. */
function stubMessageLookup() {
  game.messages.get = (id) => game.messages.find(m => m.id === id) ?? null;
}

/** A routing combatant + a hostile threat, both enrolled in a running combat.
 *  (The threat reads as hostile to the default-HOSTILE router per the mock's
 *  disposition-group rules.) */
function routingScenario({stride = 10, routerX = 1000, threatX = 1200} = {}) {
  const router = makeActor({name: "Router", hp: [70, 70], ap: [6, 6], stride, flags: {auto: true}});
  router.actions = standardActions();
  const routerToken = makeToken(router, {x: routerX, y: 1000});
  const threat = makeActor({name: "Threat", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
  const threatToken = makeToken(threat, {x: threatX, y: 1000});
  const combat = makeCombat([
    makeCombatant(router, routerToken),
    makeCombatant(threat, threatToken)
  ]);
  // Routing nerve, keyed to this combat's id — level below the rout threshold
  router.setFlag(MODULE_ID, "moraleState", {combatId: combat.id, level: 10, disposition: "routing"});
  const moveCalls = spyMove(routerToken);
  const escapeCalls = spyUseAction(router);
  return {router, routerToken, threat, threatToken, combat, moveCalls, escapeCalls};
}

/** A steady melee combatant wedged on a hanging action, with a hostile threat in reach. */
function wedgedAttackerScenario({hangMs = 0} = {}) {
  const attacker = makeActor({name: "Wedged", hp: [70, 70], ap: [6, 6], flags: {auto: true}});
  attacker.actions = standardActions();
  const attackerToken = makeToken(attacker, {x: 1000, y: 1000});
  const threat = makeActor({name: "Threat", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
  makeToken(threat, {x: 1040, y: 1000}); // 2 ft — inside strike reach
  const combat = makeCombat([
    makeCombatant(attacker, attackerToken),
    makeCombatant(threat)
  ]);
  const calls = spyUseAction(attacker, {hangMs});
  spyMove(attackerToken);
  return {attacker, attackerToken, threat, combat, calls};
}

/** A steady melee combatant chasing a distant threat — approach hops do NOT zero the
 *  budget, so without the pacing budget the turn keeps hopping until the timeout fires. */
function chaserScenario({stride = 30, threatX = 2200} = {}) {
  const chaser = makeActor({name: "Chaser", hp: [70, 70], ap: [6, 6], stride, flags: {auto: true}});
  chaser.actions = standardActions();
  const chaserToken = makeToken(chaser, {x: 1000, y: 1000});
  const threat = makeActor({name: "Runner", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
  makeToken(threat, {x: threatX, y: 1000}); // 60 ft — far out of strike reach
  const combat = makeCombat([
    makeCombatant(chaser, chaserToken),
    makeCombatant(threat)
  ]);
  const calls = spyUseAction(chaser);
  const moveCalls = spyMove(chaserToken);
  return {chaser, chaserToken, threat, combat, calls, moveCalls};
}

function rowsFor(actorId) {
  return trace.last(200).filter(r => r.actorId === actorId);
}

beforeEach(() => {
  resetWorld();
  trace.clear();
  stubMessageLookup();
});

describe("retreat: escape precheck", () => {
  test("a routing actor that is not restrained never attempts escape and books no refusal", async () => {
    const {router, combat, escapeCalls, moveCalls} = routingScenario();
    await maybeAutomateTurn(combat, "combatRound");

    assert.equal(escapeCalls.includes("escape"), false, "no refused action was ever attempted");
    const rows = rowsFor(router.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].errors, "", "the trace errors column stays empty");
    assert.ok(rows[0].actions >= 1, "the flee hop itself still ran");
    assert.ok(moveCalls.length >= 1);
  });

  test("a restrained actor with a finite DC still attempts escape (the precheck passes)", async () => {
    const {router, combat, escapeCalls} = routingScenario();
    router.effects.push({statuses: new Set(["restrained"]), system: {dc: 12}});
    await maybeAutomateTurn(combat, "combatRound");

    assert.ok(escapeCalls.includes("escape"), "a usable escape is still attempted");
    const rows = rowsFor(router.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].errors, "", "the attempt succeeded — no refusal recorded");
  });
});

describe("retreat: flee budget", () => {
  test("a successful flee hop zeroes the movement budget — no further movement that turn", async () => {
    const {router, combat, moveCalls} = routingScenario();
    await maybeAutomateTurn(combat, "combatRound");

    assert.equal(moveCalls.length, 1, "exactly one hop — the budget was zeroed after it");
    const rows = rowsFor(router.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].actions, 1, "no movement steps after the hop");
    assert.ok(rows[0].feet > 0);
    assert.equal(rows[0].errors, "");
  });
});

describe("retreat: turn timeout", () => {
  test("TURN_TIMEOUT under autocycle still advances the tracker", async () => {
    setSetting("turnTimeout", 300);
    setSetting("autocycle", true);
    const hangMs = 1200;
    const {attacker, combat} = wedgedAttackerScenario({hangMs});
    let nextTurns = 0;
    combat.nextTurn = async () => { nextTurns++; };

    await maybeAutomateTurn(combat, "combatRound");
    assert.equal(nextTurns, 1, "the wedged turn did not pin the tracker");

    await settle(hangMs + 500); // let the zombie settle so it cannot pollute later tests
  });

  test("a timed-out turn records exactly one timedOut row — the zombie adds no duplicate", async () => {
    setSetting("turnTimeout", 200);
    const hangMs = 800;
    const {attacker, combat} = wedgedAttackerScenario({hangMs});

    await maybeAutomateTurn(combat, "combatRound");
    const rowsAtTimeout = rowsFor(attacker.id);
    assert.equal(rowsAtTimeout.length, 1);
    assert.equal(rowsAtTimeout[0].timedOut, true, "the stall is visible in the trace");

    await settle(hangMs + 500); // the abandoned runTurn finishes its in-flight step
    const rowsAfter = rowsFor(attacker.id);
    assert.equal(rowsAfter.length, 1, "the zombie recorded no duplicate row");
    assert.equal(rowsAfter[0].timedOut, true);
  });
});

describe("retreat: pacing budget", () => {
  test("the turn ends cleanly once the remaining timeout cannot fit another paced hop", async () => {
    setSetting("turnTimeout", 4500); // one real hop costs ~1.75s; a second cannot fit
    const {chaser, combat, moveCalls} = chaserScenario({stride: 30}); // 180 ft budget → hops would keep going
    await maybeAutomateTurn(combat, "combatRound");

    assert.equal(moveCalls.length, 1, "no hop was started that could not finish in budget");
    const rows = rowsFor(chaser.id);
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].timedOut, true, "the turn ended cleanly, not abandoned by the timeout");
    assert.equal(rows[0].errors, "");
  });
});
