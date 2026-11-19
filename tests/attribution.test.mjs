/** Tests for the damage-attribution dispatcher: baselines, pool selection, single dispatch. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeCombat} from "./helpers/mock.mjs";

import {registerAttributionHooks, onPoolLoss, recentHostileAttacker} from "../scripts/attribution.js";

registerAttributionHooks();

function update(actor, pool, value) {
  Hooks.callAll("updateActor", actor, {system: {resources: {[pool]: {value}}}});
}

describe("attribution: baselines", () => {
  test("an unseeded loss is swallowed (combatStart must seed first)", () => {
    const actor = makeActor({name: "Unseeded", hp: [70, 70]});
    makeCombat([{actor}]);
    const seen = [];
    onPoolLoss((a, lost) => seen.push([a, lost]));
    actor.resources.health.value = 55;
    update(actor, "health", 55);
    assert.deepEqual(seen, []);
  });

  test("combatStart seeds, then a real loss dispatches", () => {
    const actor = makeActor({name: "Seeded", hp: [70, 70]});
    const combat = makeCombat([{actor}]);
    const seen = [];
    onPoolLoss((a, lost) => seen.push([a, lost]));
    Hooks.callAll("combatStart", combat);
    actor.resources.health.value = 55;
    update(actor, "health", 55);
    assert.equal(seen.length, 1);
    assert.equal(seen[0][0], actor);
    assert.equal(seen[0][1], 15);
  });

  test("deleteCombat clears baselines — the next combat's first hit is not lost", () => {
    const actor = makeActor({name: "Veteran", hp: [70, 70]});
    const combat = makeCombat([{actor}]);
    const seen = [];
    onPoolLoss((a, lost) => seen.push(lost));
    Hooks.callAll("combatStart", combat);
    Hooks.callAll("deleteCombat", combat);
    actor.resources.health.value = 50;
    update(actor, "health", 50);
    assert.deepEqual(seen, []);
  });
});

describe("attribution: dispatch", () => {
  test("every registered listener sees the loss exactly once", () => {
    const actor = makeActor({name: "Watched", hp: [70, 70]});
    const combat = makeCombat([{actor}]);
    const first = [];
    const second = [];
    onPoolLoss((a, lost) => first.push(lost));
    onPoolLoss((a, lost) => second.push(lost));
    Hooks.callAll("combatStart", combat);
    actor.resources.health.value = 60;
    update(actor, "health", 60);
    assert.deepEqual(first, [10]);
    assert.deepEqual(second, [10]);
  });

  test("reserve-pool actors take wounds upward, and health changes do not fire", () => {
    // Crucible actor-base.mjs:257: wounds start at 0 and count UP toward max (#17)
    const actor = makeActor({name: "Hero", hp: [70, 70], wounds: [0, 10]});
    const combat = makeCombat([{actor}]);
    const seen = [];
    onPoolLoss((a, lost) => seen.push(lost));
    Hooks.callAll("combatStart", combat);
    actor.resources.wounds.value = 4;
    update(actor, "wounds", 4);
    assert.deepEqual(seen, [4]);
    actor.resources.health.value = 50;
    update(actor, "health", 50);
    assert.deepEqual(seen, [4], "health movement is ignored for reserve-pool actors");
  });

  test("heals and unrelated updates do not dispatch", () => {
    const actor = makeActor({name: "Healed", hp: [50, 70]});
    const combat = makeCombat([{actor}]);
    const seen = [];
    onPoolLoss((a, lost) => seen.push(lost));
    Hooks.callAll("combatStart", combat);
    actor.resources.health.value = 60;
    update(actor, "health", 60);
    update(actor, "focus", 3);
    assert.deepEqual(seen, []);
  });

  test("no dispatch while the combat is not running", () => {
    const actor = makeActor({name: "Peaceful", hp: [70, 70]});
    makeCombat([{actor}]);
    game.combat = null;
    const seen = [];
    onPoolLoss((a, lost) => seen.push(lost));
    actor.resources.health.value = 10;
    update(actor, "health", 10);
    assert.deepEqual(seen, []);
  });
});

describe("attribution: attacker identity", () => {
  test("a loss carries the hostile speaker of the most recent action", () => {
    const victim = makeActor({name: "Victim", hp: [70, 70], disposition: 1});
    const foe = makeActor({name: "Foe", hp: [70, 70], disposition: -1});
    game.actors = {get: (id) => (id === foe.id ? foe : null), getName: () => null, filter: () => []};
    game.messages.push({flags: {crucible: {action: true}}, speaker: {actor: foe.id}, timestamp: Date.now()});
    const combat = makeCombat([{actor: victim}]);
    const seen = [];
    onPoolLoss((a, lost, attacker) => seen.push([lost, attacker?.name]));
    Hooks.callAll("combatStart", combat);
    victim.resources.health.value = 65;
    update(victim, "health", 65);
    assert.deepEqual(seen, [[5, "Foe"]]);
  });

  test("an unattributed loss still dispatches, with a null attacker", () => {
    const victim = makeActor({name: "Loner", hp: [70, 70], disposition: 1});
    game.actors = {get: () => null, getName: () => null, filter: () => []};
    game.messages = [];
    const combat = makeCombat([{actor: victim}]);
    const seen = [];
    onPoolLoss((a, lost, attacker) => seen.push([lost, attacker]));
    Hooks.callAll("combatStart", combat);
    victim.resources.health.value = 65;
    update(victim, "health", 65);
    assert.deepEqual(seen, [[5, null]]);
  });
});

describe("attribution: recentHostileAttacker", () => {
  test("ignores stale messages outside the attribution window", () => {
    const victim = makeActor({name: "Victim", hp: [70, 70], disposition: 1});
    const foe = makeActor({name: "Old Foe", hp: [70, 70], disposition: -1});
    game.actors = {get: (id) => (id === foe.id ? foe : null), getName: () => null, filter: () => []};
    game.messages.push({flags: {crucible: {action: true}}, speaker: {actor: foe.id}, timestamp: Date.now() - 60000});
    assert.equal(recentHostileAttacker(victim), null);
  });
});
