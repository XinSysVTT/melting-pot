/** Tests for the lethal-blow guard: Crucible reserve-pool death rules. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor} from "./helpers/mock.mjs";

import {isLethalBlow} from "../scripts/executor.js";

/** A pending action message with one resolved damage record. */
function msg(damage) {
  return {rolls: [{data: {damage: {total: damage}}}]};
}

function target({hp = [20, 20], wounds = null, rank = "normal", important = false} = {}) {
  return {actor: makeActor({hp, wounds, rank, important})};
}

describe("lethal guard: standard actors", () => {
  test("damage >= remaining health is lethal", () => {
    const t = target({hp: [20, 20]});
    assert.equal(isLethalBlow(msg(20), t), true);
    assert.equal(isLethalBlow(msg(25), t), true);
  });

  test("damage below remaining health is not lethal", () => {
    const t = target({hp: [20, 20]});
    assert.equal(isLethalBlow(msg(11), t), false);
  });

  test("no health pool → never health-lethal", () => {
    const t = target({hp: [0, 0]});
    assert.equal(isLethalBlow(msg(50), t), false);
  });
});

describe("lethal guard: reserve-pool actors (heroes, Important adversaries)", () => {
  test("hero at full health: only overflow into wounds is lethal", () => {
    // health 70, wounds 5/36 → capacity = 70 + 31 = 101
    const t = target({hp: [70, 70], wounds: [5, 36]});
    assert.equal(isLethalBlow(msg(60), t), false);  // eats health only
    assert.equal(isLethalBlow(msg(101), t), true);  // health 70 + overflow 31 = wounds maxed
  });

  test("hero at 0 health keeps being attackable — only wounds-maxing blows are held", () => {
    // health 0/70, wounds 30/36 → capacity = 0 + 6 = 6
    const t = target({hp: [0, 70], wounds: [30, 36]});
    assert.equal(isLethalBlow(msg(5), t), false);   // 5 wounds added, 1 room left — keep fighting
    assert.equal(isLethalBlow(msg(6), t), true);    // wounds maxed — the actual death blow
    assert.equal(isLethalBlow(msg(40), t), true);   // way past capacity
  });

  test("pure-wounds adversaries (health max 0) die only when wounds max", () => {
    const t = target({hp: [0, 0], wounds: [10, 20], important: true});
    assert.equal(isLethalBlow(msg(9), t), false);
    assert.equal(isLethalBlow(msg(10), t), true);
  });
});

describe("lethal guard: message shapes", () => {
  test("missing damage record → not held (nothing to judge)", () => {
    const t = target({hp: [2, 20]});
    assert.equal(isLethalBlow({rolls: [{total: 19}]}, t), false);
    assert.equal(isLethalBlow({rolls: []}, t), false);
  });

  test("missing target → false", () => {
    assert.equal(isLethalBlow(msg(50), {actor: null}), false);
    assert.equal(isLethalBlow(msg(50), null), false);
  });

  test("multiple damage records sum before judging", () => {
    const t = target({hp: [20, 20]});
    const message = {rolls: [{data: {damage: {total: 8}}}, {data: {damage: {total: 14}}}]};
    assert.equal(isLethalBlow(message, t), true); // 22 ≥ 20
  });
});
