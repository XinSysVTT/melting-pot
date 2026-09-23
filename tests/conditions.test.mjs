/** Tests for condition behaviors: prone stand-first, exposed retreat bias, and the
 *  compat status helpers + stand-up shuffle movement behind them. */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeToken, makeEnemyEntry, resetWorld, TOKEN_DISPOSITIONS} from "./helpers/mock.mjs";
import {standardActions, makeSnapshot} from "./helpers/world.mjs";

import {decide} from "../scripts/decision.js";
import {hasStatus, removeStatus} from "../scripts/compat.js";
import {standCell} from "../scripts/movement.js";
import {DISPOSITIONS} from "../scripts/morale.js";

function actorWith(opts = {}) {
  const actor = makeActor({
    name: opts.name ?? "Decider",
    type: opts.type ?? "adversary",
    hp: opts.hp ?? [70, 70],
    ap: opts.ap ?? [6, 6],
    focus: opts.focus ?? [5, 5],
    spells: opts.spells ?? [],
    conditions: opts.conditions ?? [],
    flags: {auto: true, ...(opts.flags ?? {})}
  });
  actor.actions = opts.actions ?? standardActions();
  return actor;
}

function enemyAt(name, distance) {
  const enemy = makeActor({name, disposition: TOKEN_DISPOSITIONS.FRIENDLY});
  return makeEnemyEntry(enemy, {distance});
}

describe("compat: statuses", () => {
  test("hasStatus reads the actor's prepared status set", () => {
    const prone = makeActor({conditions: ["prone"]});
    assert.equal(hasStatus(prone, "prone"), true);
    assert.equal(hasStatus(prone, "exposed"), false);
    assert.equal(hasStatus(makeActor({}), "prone"), false);
  });

  test("removeStatus deletes a status-only effect", async () => {
    const actor = makeActor({conditions: ["prone"]});
    let deleted = false;
    actor.effects = [{id: "e1", statuses: new Set(["prone"]), delete: async () => { deleted = true; }}];
    await removeStatus(actor, "prone");
    assert.equal(deleted, true);
  });

  test("removeStatus filters the status out of multi-status effects", async () => {
    const actor = makeActor({conditions: ["prone"]});
    let updated = null;
    actor.effects = [{id: "e2", statuses: new Set(["prone", "exposed"]),
      update: async (data) => { updated = data; }}];
    await removeStatus(actor, "prone");
    assert.deepEqual(updated.statuses, ["exposed"]);
  });

  test("removeStatus tolerates actors without matching effects", async () => {
    await removeStatus(makeActor({}), "prone"); // no throw
  });
});

describe("decision: condition behaviors", () => {
  let ctx;
  beforeEach(() => {
    resetWorld();
    ctx = {budgetFeet: 60, rejected: new Set(), memory: {buffsUsed: new Set()}};
  });

  test("a prone combatant stands up before attacking through the bane", () => {
    const actor = actorWith({conditions: ["prone"]});
    const enemy = enemyAt("Victim", 3);
    const plan = decide(actor, makeSnapshot(actor, [enemy]), ctx);
    assert.equal(plan.type, "move");
    assert.equal(plan.reason, "stand");
  });

  test("a prone combatant without movement budget attacks prone", () => {
    const actor = actorWith({conditions: ["prone"]});
    const enemy = enemyAt("Victim", 3);
    const plan = decide(actor, makeSnapshot(actor, [enemy]), {...ctx, budgetFeet: 0});
    assert.equal(plan.type, "attack");
  });

  test("a wavering combatant stays down rather than advancing to stand", () => {
    const actor = actorWith({conditions: ["prone"]});
    const enemy = enemyAt("Victim", 3);
    const plan = decide(actor, makeSnapshot(actor, [enemy]), {...ctx, morale: {disposition: DISPOSITIONS.WAVERING}});
    assert.equal(plan.type, "attack"); // attacks in place; never a stand move
  });

  test("an exposed combatant holds its ground instead of pressing in", () => {
    const actor = actorWith({conditions: ["exposed"]});
    const far = enemyAt("Far", 30);
    const plan = decide(actor, makeSnapshot(actor, [far]), ctx);
    assert.equal(plan.type, "filler"); // defend rather than approach
    assert.equal(plan.actionId, "defend");
  });

  test("an unexposed combatant still approaches out-of-range enemies", () => {
    const actor = actorWith({});
    const far = enemyAt("Far", 30);
    const plan = decide(actor, makeSnapshot(actor, [far]), ctx);
    assert.equal(plan.type, "move");
    assert.equal(plan.reason, "attack");
  });

  test("exposure does not stop a crowded artillery combatant from kiting", () => {
    const actor = actorWith({flags: {auto: true, archetype: "artillery"}, conditions: ["exposed"]});
    const close = enemyAt("Crowder", 4);
    const plan = decide(actor, makeSnapshot(actor, [close]), ctx);
    assert.equal(plan.type, "move");
    assert.equal(plan.reason, "kite");
  });
});

describe("movement: stand-up shuffle", () => {
  beforeEach(() => resetWorld());

  test("steps into a free adjacent cell, preferring the side toward the target", () => {
    const actor = makeActor({name: "Shuffler"});
    const selfToken = makeToken(actor, {x: 1000, y: 1000});
    const targetActor = makeActor({name: "Target", disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    const targetToken = makeToken(targetActor, {x: 1040, y: 1000}); // 2 cells east
    const selfDoc = selfToken.document ?? selfToken;
    const cell = standCell({col: 50, row: 50}, {col: 52, row: 50}, selfDoc, targetToken.document ?? targetToken);
    assert.deepEqual(cell, {col: 51, row: 50}); // east — closest to the target
  });

  test("returns null when boxed in", () => {
    const actor = makeActor({name: "Boxed"});
    const selfToken = makeToken(actor, {x: 1000, y: 1000});
    // Blockers ringed two cells out: their footprint spacing occupies every neighbor
    for ( const [dc, dr] of [[-2, -2], [0, -2], [2, -2], [-2, 0], [2, 0], [-2, 2], [0, 2], [2, 2]] ) {
      makeToken(makeActor({name: `B${dc},${dr}`, disposition: TOKEN_DISPOSITIONS.FRIENDLY}),
        {x: 1000 + (dc * 20), y: 1000 + (dr * 20)});
    }
    const selfDoc = selfToken.document ?? selfToken;
    const cell = standCell({col: 50, row: 50}, {col: 60, row: 60}, selfDoc, null);
    assert.equal(cell, null);
  });
});
