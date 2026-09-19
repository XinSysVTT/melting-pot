/** Tests for morale state: thresholds, hysteresis, reserve pools. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeCombat} from "./helpers/mock.mjs";

import {stateFor, DISPOSITIONS} from "../scripts/morale.js";
import {TUNING} from "../scripts/tuning.js";

const {routAt, waverAt, rallyAt, rallyWaverAt, damageBase, damageScale} = TUNING.morale;

function combat() { return makeCombat([]); }

describe("morale: state reading", () => {
  test("fresh combatants start steady at 100", async () => {
    const c = combat();
    const actor = makeActor({name: "Fresh"});
    await actor.setFlag("melting-pot", "moraleState", undefined);
    const state = stateFor(actor);
    assert.equal(state.level, 100);
    assert.equal(state.disposition, DISPOSITIONS.STEADY);
  });

  test("honors the starting-morale override flag", async () => {
    combat();
    const actor = makeActor({name: "Shaky"});
    await actor.setFlag("melting-pot", "morale", 25);
    const state = stateFor(actor);
    assert.equal(state.level, 25);
  });

  test("state from a previous combat is ignored (combat-keyed)", async () => {
    const c = combat();
    const actor = makeActor({name: "Veteran"});
    await actor.setFlag("melting-pot", "moraleState", {combatId: "old-combat", level: 5, disposition: "routing"});
    const state = stateFor(actor);
    assert.equal(state.level, 100);
  });

  test("routing state survives a page reload (same combat id)", async () => {
    const c = combat();
    const actor = makeActor({name: "Router"});
    await actor.setFlag("melting-pot", "moraleState", {combatId: c.id, level: 10, disposition: "routing"});
    const state = stateFor(actor);
    assert.equal(state.disposition, DISPOSITIONS.ROUTING);
  });
});

describe("morale: disposition thresholds", () => {
  test("thresholds match tuning", () => {
    assert.ok(routAt < waverAt);
    assert.ok(rallyAt > routAt);   // hysteresis: rallying is harder than breaking
    assert.ok(rallyWaverAt > waverAt);
  });

  test("level 0 → routing, mid → steady (pure threshold function shape)", () => {
    // The pure threshold mapping: stateFor derives these for fresh states
    const c = combat();
    const actor = makeActor({name: "X"});
    actor.setFlag("melting-pot", "moraleState", {combatId: c.id, level: 0, disposition: "routing"});
    assert.equal(stateFor(actor).disposition, DISPOSITIONS.ROUTING);
    actor.setFlag("melting-pot", "moraleState", {combatId: c.id, level: 100, disposition: "steady"});
    assert.equal(stateFor(actor).disposition, DISPOSITIONS.STEADY);
  });
});

describe("morale: reserve-pool awareness", () => {
  test("wounds-based actors are detected via usesReserveResources", () => {
    const boss = makeActor({name: "Boss", hp: [0, 0], wounds: [3, 12], important: true});
    assert.equal(boss.system.usesReserveResources, true);
    const grunt = makeActor({name: "Grunt", hp: [20, 20]});
    assert.equal(grunt.system.usesReserveResources, false);
  });
});
