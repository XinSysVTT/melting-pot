/** Tests for combat memory: grudges, persistence, spreading. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeCombat, makeToken} from "./helpers/mock.mjs";

import {getMemory, recordTargetChoice, sharedCount, grudge, lastTarget, recordLastTarget, recordPlanTarget} from "../scripts/memory.js";
import {recentHostileAttacker} from "../scripts/attribution.js";

describe("memory: store lifecycle", () => {
  test("a new combat resets the store", () => {
    const c1 = makeCombat([]);
    const m1 = getMemory(c1);
    recordTargetChoice(m1, "a1", "t1");
    const c2 = makeCombat([]);
    const m2 = getMemory(c2);
    assert.notEqual(m1, m2);
    assert.equal(m2.combatId, c2.id);
    assert.equal(sharedCount(m2, "t1", "a2"), 0);
  });

  test("shared target counts clear each round", () => {
    const c = makeCombat([]);
    const m = getMemory(c);
    recordTargetChoice(m, "a1", "t1");
    assert.equal(sharedCount(m, "t1", "a2"), 1);
    c.round = 2;
    const m2 = getMemory(c);
    assert.equal(sharedCount(m2, "t1", "a2"), 0);
  });

  test("your own pick does not count against you", () => {
    const c = makeCombat([]);
    const m = getMemory(c);
    recordTargetChoice(m, "me", "t1");
    assert.equal(sharedCount(m, "t1", "me"), 0);
  });
});

describe("memory: grudges", () => {
  test("grudge accumulates per attacker", () => {
    const c = makeCombat([]);
    const m = getMemory(c);
    m.grudges.set("victim", new Map([["attacker-a", 9]]));
    assert.equal(grudge(m, "victim", "attacker-a"), 9);
    assert.equal(grudge(m, "victim", "attacker-b"), 0);
  });

  test("last target persists within the combat", () => {
    const c = makeCombat([]);
    const m = getMemory(c);
    recordLastTarget(m, "hero", "goblin");
    assert.equal(lastTarget(m, "hero"), "goblin");
  });
});

describe("memory: plan-target recording", () => {
  test("recordPlanTarget writes lastTargets/sharedTargets like the attack-plan path", () => {
    // Reference: what the engine does for attack plans today, recorded by hand.
    const manual = makeCombat([]);
    const mManual = getMemory(manual);
    recordTargetChoice(mManual, "hero", "foe-1");
    recordLastTarget(mManual, "hero", "foe-1");

    // New path: a plain move plan through recordPlanTarget.
    const viaPlan = makeCombat([]);
    const mPlan = getMemory(viaPlan);
    recordPlanTarget({id: "hero"}, {type: "move", target: {actor: {id: "foe-1"}, tokenDocument: null}});

    assert.equal(mPlan.lastTargets.get("hero"), mManual.lastTargets.get("hero"));
    assert.deepEqual([...mPlan.sharedTargets.get("foe-1")], [...mManual.sharedTargets.get("foe-1")]);
    assert.equal(sharedCount(mPlan, "foe-1", "hero"), 0); // own pick never counts against self
  });

  test("respects pre-existing lastTargets/grudges the same way the attack path does", () => {
    const manual = makeCombat([]);
    const mManual = getMemory(manual);
    mManual.lastTargets.set("hero", "old-foe");
    mManual.grudges.set("hero", new Map([["old-foe", 12]]));
    recordTargetChoice(mManual, "hero", "new-foe");
    recordLastTarget(mManual, "hero", "new-foe");

    const viaPlan = makeCombat([]);
    const mPlan = getMemory(viaPlan);
    mPlan.lastTargets.set("hero", "old-foe");
    mPlan.grudges.set("hero", new Map([["old-foe", 12]]));
    recordPlanTarget({id: "hero"}, {type: "move", target: {actor: {id: "new-foe"}, tokenDocument: null}});

    assert.equal(mPlan.lastTargets.get("hero"), "new-foe"); // overwritten, same as the attack path
    assert.equal(mPlan.grudges.get("hero").get("old-foe"), 12); // grudges untouched
    assert.deepEqual([...mPlan.sharedTargets.get("new-foe")], [...mManual.sharedTargets.get("new-foe")]);
  });

  test("a flee plan records lastTargets but never sharedTargets (fleeing is not a team pick)", () => {
    const c = makeCombat([]);
    const actor = makeActor({name: "Runner"});
    const threat = makeActor({name: "Threat", disposition: 1});
    // The combat is passed explicitly, like the engine does for the triggering turn.
    recordPlanTarget(actor, {type: "flee", target: {actor: threat, tokenDocument: null}}, c);

    const m = getMemory(c);
    assert.equal(lastTarget(m, actor.id), threat.id,
      "the fleeing actor remembers what it fled from (own persistence)");
    assert.equal(m.sharedTargets.size, 0,
      "the pursuer must not be broadcast as having picked the victim — allies would pile onto it");
    assert.equal(sharedCount(m, threat.id, actor.id), 0);
  });

  test("recordPlanTarget accepts the turn's prebuilt memory store (engine path)", () => {
    const c = makeCombat([]);
    const m = getMemory(c); // the store the engine builds once per turn and threads through
    recordPlanTarget({id: "hero"}, {type: "move", target: {actor: {id: "foe-1"}, tokenDocument: null}}, m);
    assert.equal(m.lastTargets.get("hero"), "foe-1");
    assert.ok(m.sharedTargets.get("foe-1")?.has("hero"));
  });

  test("plans without a usable target are a no-op", () => {
    const c = makeCombat([]);
    const m = getMemory(c);
    const actor = makeActor({name: "Caster"});
    recordPlanTarget(actor, {type: "attack", actionId: "spell.x", target: null});
    recordPlanTarget(actor, {type: "filler", actionId: "defend"});
    recordPlanTarget(null, {type: "move", target: {actor: {id: "foe"}}});
    assert.equal(m.lastTargets.size, 0);
    assert.equal(m.sharedTargets.size, 0);
  });

  test("records the chase target for the next pick's persistence read", () => {
    const c = makeCombat([]);
    const actor = makeActor({name: "Guardian"});
    const foeB = makeActor({name: "FoeB", disposition: 1});
    recordPlanTarget(actor, {type: "move", target: {actor: foeB, tokenDocument: null}});
    const m = getMemory(c);
    assert.equal(lastTarget(m, actor.id), foeB.id); // the mover's chase target is remembered
  });
});

describe("attribution: hostile attacker scan", () => {
  test("recentHostileAttacker finds the hostile speaker of the latest action", () => {
    const victim = makeActor({name: "Victim", hp: [50, 70], disposition: 1});
    const attacker = makeActor({name: "Foe", hp: [50, 70], disposition: -1});
    game.actors = {get: (id) => (id === attacker.id ? attacker : null), getName: () => null, filter: () => []};
    game.messages.push({flags: {crucible: {action: true}}, speaker: {actor: attacker.id}, timestamp: Date.now()});
    const found = recentHostileAttacker(victim);
    assert.equal(found?.name, "Foe");
  });

  test("allies are never attributed as attackers", () => {
    const victim = makeActor({name: "Victim", hp: [50, 70], disposition: 1});
    const friend = makeActor({name: "Friend", hp: [50, 70], disposition: 1});
    game.actors = {get: (id) => (id === friend.id ? friend : null), getName: () => null, filter: () => []};
    game.messages.push({flags: {crucible: {action: true}}, speaker: {actor: friend.id}, timestamp: Date.now()});
    assert.equal(recentHostileAttacker(victim), null);
  });
});
