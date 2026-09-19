/** Tests for combat memory: grudges, persistence, spreading. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeCombat, makeToken} from "./helpers/mock.mjs";

import {getMemory, recordTargetChoice, sharedCount, grudge, lastTarget, recordLastTarget} from "../scripts/memory.js";
import {takePoolLoss, attackerForLoss, recentHostileAttacker} from "../scripts/attribution.js";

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
    recordLastTarget(m, "v", "x"); // warm the store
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

describe("attribution: pool losses", () => {
  test("takePoolLoss reports the loss since the previous update", () => {
    const actor = makeActor({name: "V", hp: [50, 70]});
    actor.resources.health.value = 50;
    assert.equal(takePoolLoss(actor, actor.resources.health), 0); // baseline
    actor.resources.health.value = 38;
    assert.equal(takePoolLoss(actor, actor.resources.health), 12);
    actor.resources.health.value = 40; // healed up
    assert.equal(takePoolLoss(actor, actor.resources.health), 0);
  });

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
