/** Tests for the lethal-blow guard: Crucible reserve-pool death semantics. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor} from "./helpers/mock.mjs";

import {isLethalBlow} from "../scripts/executor.js";

function msgWithDamage(total) {
  return {rolls: [{data: {damage: {total}, resource: "health"}}]};
}

describe("lethal guard: standard actors (health pool)", () => {
  const actor = makeActor({name: "Grunt", hp: [20, 70]});

  test("damage above remaining health is lethal", () => {
    actor.resources.health.value = 5;
    assert.equal(isLethalBlow(msgWithDamage(11), {actor}), true);
  });

  test("damage below remaining health is not", () => {
    actor.resources.health.value = 20;
    assert.equal(isLethalBlow(msgWithDamage(11), {actor}), false);
  });

  test("exact remaining health counts as lethal", () => {
    actor.resources.health.value = 11;
    assert.equal(isLethalBlow(msgWithDamage(11), {actor}), true);
  });
});

describe("lethal guard: reserve-pool actors (heroes, Important adversaries)", () => {
  // 0 health is WEAKENED, not dying — damage overflows into wounds
  const hero = makeActor({name: "Hero", hp: [0, 70], wounds: [5, 36], important: true});

  test("a blow at 0 health is NOT lethal unless it would max wounds", () => {
    // Zarajah case from the Ring of Valor: 0 health, wounds 5/36, 11 damage
    assert.equal(isLethalBlow(msgWithDamage(11), {actor: hero}), false);
  });

  test("a blow that would max wounds IS lethal", () => {
    // capacity = 0 health left + 31 wound room = 31
    assert.equal(isLethalBlow(msgWithDamage(31), {actor: hero}), true);
    assert.equal(isLethalBlow(msgWithDamage(40), {actor: hero}), true);
  });

  test("a wounded hero with health remaining is judged on total capacity", () => {
    hero.resources.health.value = 20;
    hero.resources.wounds.value = 30; // 6 wound room left
    // capacity = 20 + 6 = 26
    assert.equal(isLethalBlow(msgWithDamage(11), {actor: hero}), false);
    assert.equal(isLethalBlow(msgWithDamage(26), {actor: hero}), true);
  });
});

describe("lethal guard: edge cases", () => {
  test("misses (damage 0) are never lethal", () => {
    const actor = makeActor({name: "Lucky", hp: [2, 70]});
    assert.equal(isLethalBlow(msgWithDamage(0), {actor}), false);
  });

  test("no target actor → false", () => {
    assert.equal(isLethalBlow(msgWithDamage(50), {actor: null}), false);
  });
});
