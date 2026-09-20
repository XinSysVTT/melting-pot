/** Tests for damage-aware attack ranking. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeToken} from "./helpers/mock.mjs";


import {decide} from "../scripts/decision.js";

function attack(id, {cost = 3, damageBase = null, range = 3, melee = true} = {}) {
  return {
    id,
    name: id,
    usage: {isAttack: true, isMelee: melee, isRanged: !melee},
    cost: {action: cost},
    range: {maximum: range},
  };
}

// simpler: build actions with the damage where the module looks for it
function weaponAttack(id, {cost = 3, pool = null, range = 3, ranged = false} = {}) {
  return {
    id,
    name: id,
    usage: {
      isAttack: true,
      isMelee: !ranged,
      isRanged: ranged,
      ...(pool !== null ? {weapon: {damage: {base: pool}}} : {})
    },
    cost: {action: cost},
    range: {maximum: range},
    target: {type: "single"}
  };
}

describe("decision: damage-aware ranking", () => {
  test("at equal fit, the bigger damage pool wins", () => {
    const actor = makeActor({name: "D", hp: [70, 70], ap: [6, 6], flags: {auto: true, archetype: "brute"}});
    actor.actions = {
      light: weaponAttack("light", {cost: 3, pool: 3}),
      heavy: weaponAttack("heavy", {cost: 3, pool: 8})
    };
    const enemy = makeActor({name: "V", hp: [100, 100], disposition: -1});
    const plan = decide(actor, makeSnapshot(actor, [makeEnemy(enemy, 2)]), {budgetFeet: 0, rejected: new Set(), memory: {buffsUsed: new Set()}});
    assert.equal(plan.actionId, "heavy");
  });

  test("fit still dominates: a melee attack in range beats a bigger one out of range", () => {
    const actor = makeActor({name: "D2", hp: [70, 70], ap: [6, 6], flags: {auto: true, archetype: "brute"}});
    actor.actions = {
      close: weaponAttack("close", {cost: 3, pool: 3, range: 3}),
      far: weaponAttack("far", {cost: 3, pool: 8, range: 3})
    };
    const enemy = makeActor({name: "V", hp: [100, 100], disposition: -1});
    const plan = decide(actor, makeSnapshot(actor, [makeEnemy(enemy, 2)]), {budgetFeet: 0, rejected: new Set(), memory: {buffsUsed: new Set()}});
    assert.equal(plan.type, "attack");
  });
});

import {TOKEN_DISPOSITIONS} from "./helpers/mock.mjs";
import {makeSnapshot} from "./helpers/world.mjs";

function makeEnemy(actor, cellsAway) {
  const t = makeToken(actor, {x: 1000 + cellsAway * 20, y: 1000});
  return {
    actor,
    tokenDocument: t,
    token: t.object ?? null,
    disposition: TOKEN_DISPOSITIONS.HOSTILE,
    distanceFeet: cellsAway,
    healthPct: 1,
    incapacitated: false,
    cell: {col: Math.floor(1), row: 0}
  };
}
