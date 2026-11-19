/**
 * Batch-2 AI behavior (github issues #6, #7, #8):
 *   #6 expected-value attack selection (hit chance × damage after resistances);
 *   #7 turn-level AP planning (best opening action of the AP sequence);
 *   #8 kill-aware and threat-aware target scoring.
 */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeEnemyEntry, makeSpell, installMockSpellAction, resetWorld, TOKEN_DISPOSITIONS} from "./helpers/mock.mjs";
import {standardActions, makeSnapshot} from "./helpers/world.mjs";

import {decide} from "../scripts/decision.js";
import {pickTarget, killBonusFor, threatScoreFor} from "../scripts/targeting.js";
import * as ev from "../scripts/evaluation.js";
import {TUNING} from "../scripts/tuning.js";

const ctx = (budgetFeet = 0) => ({budgetFeet, rejected: new Set(), memory: {buffsUsed: new Set()}});
const melee = (id, cost, base, extra = {}) => ({
  id, usage: {isAttack: true, isMelee: true, isRanged: false, hasDice: true, bonuses: {ability: 2, skill: 2}, ...(extra.usage ?? {})},
  cost: {action: cost}, range: {maximum: 3}, target: {type: "single"}, damage: {base, type: extra.type ?? "slashing"}
});
function defender(name, {physical = 14, hp = [60, 60], resist = {}} = {}) {
  const a = makeActor({name, hp, disposition: TOKEN_DISPOSITIONS.FRIENDLY});
  a.defenses = {physical: {total: physical}, reflex: {total: 12}, fortitude: {total: 12}, willpower: {total: 12}};
  a.system.resistances = Object.fromEntries(Object.entries(resist).map(([k, v]) => [k, {total: v}]));
  return a;
}

beforeEach(() => resetWorld());

describe("#6 evaluation: Crucible attack math", () => {
  test("hit chance follows 3d8 + bonus > DC", () => {
    const a = melee("x", 2, 4, {usage: {bonuses: {}}});
    assert.equal(ev.expectedDamage(a, defender("T", {physical: 23})).pHit, 1 / 512); // only 24 beats 23
    assert.equal(ev.expectedDamage(a, defender("T", {physical: 2})).pHit, 1);
    const easy = ev.expectedDamage(a, defender("T", {physical: 10})).pHit;
    const hard = ev.expectedDamage(a, defender("T", {physical: 16})).pHit;
    assert.ok(easy > hard);
  });

  test("resistance lowers, vulnerability raises, invulnerable zeroes expected damage", () => {
    const a = melee("x", 2, 6);
    const plain = ev.expectedDamage(a, defender("T")).expected;
    assert.ok(ev.expectedDamage(a, defender("T", {resist: {slashing: 4}})).expected < plain);
    assert.ok(ev.expectedDamage(a, defender("T", {resist: {slashing: -4}})).expected > plain);
    const inv = defender("T"); inv.statuses.add("invulnerable");
    assert.equal(ev.expectedDamage(a, inv).expected, 0);
  });

  test("spells test the rune's defense, not physical", () => {
    const spell = {...melee("bolt", 2, 6), usage: {isAttack: true, defenseType: "reflex", bonuses: {}}};
    const t = defender("T", {physical: 30}); // untouchable physically
    assert.ok(ev.expectedDamage(spell, t).pHit > 0.5); // reflex 12
  });

  test("unknown data returns null (legacy fallback)", () => {
    assert.equal(ev.expectedDamage(standardActions().strike, defender("T")), null); // no damage base
    assert.equal(ev.expectedDamage(melee("x", 2, 4), makeActor({name: "NoDefenses"})), null);
  });

  test("decide prefers the type the target does not resist", () => {
    const actor = makeActor({name: "Caster", ap: [4, 4], flags: {auto: true, archetype: "brute"}});
    actor.actions = {fire: melee("fire", 4, 10, {type: "fire"}), cold: melee("cold", 4, 7, {type: "cold"}), defend: standardActions().defend};
    const t = defender("Salamander", {resist: {fire: 8}});
    const plan = decide(actor, makeSnapshot(actor, [makeEnemyEntry(t, {distance: 1})]), ctx());
    assert.equal(plan.actionId, "cold"); // legacy: fire (bigger base)
  });
});

describe("#7 turn-level AP planning", () => {
  test("knapsack picks the best opening action", () => {
    const best = ev.planFirstAction(
      [{key: "quick", cost: 2, value: 5}, {key: "heavy", cost: 4, value: 8}],
      [{cost: 2, value: 5}, {cost: 4, value: 8}], 4);
    assert.equal(best.key, "quick");
    assert.equal(best.total, 10);
  });

  test("a scarce-resource action is used once, AP-only actions fill the rest", () => {
    const best = ev.planFirstAction(
      [{key: "spell", cost: 3, value: 9}, {key: "strike", cost: 2, value: 4}],
      [{cost: 2, value: 4}], 5);
    assert.equal(best.key, "spell"); // 9 + 4 = 13 beats 4 + 4 = 8
  });

  test("decide opens with two cheap strikes over one expensive swing", () => {
    const actor = makeActor({name: "Duelist", ap: [4, 4], flags: {auto: true, archetype: "brute"}});
    actor.actions = {quick: melee("quick", 2, 5), heavy: melee("heavy", 4, 7), defend: standardActions().defend};
    const plan = decide(actor, makeSnapshot(actor, [makeEnemyEntry(defender("T"), {distance: 1})]), ctx());
    assert.equal(plan.actionId, "quick"); // legacy: heavy (higher damage and cost)
  });

  test("with unknown damage data the legacy order is unchanged", () => {
    const actor = makeActor({name: "Legacy", ap: [6, 6], flags: {auto: true, archetype: "brute"}});
    actor.actions = standardActions();
    const plan = decide(actor, makeSnapshot(actor, [makeEnemyEntry(defender("T"), {distance: 1})]), ctx());
    assert.equal(plan.actionId, "heavyStrike");
  });
});

describe("#8 kill- and threat-aware targeting", () => {
  const profile = {finishWeight: 40, distanceWeight: 1, flankWeight: 0, defendBias: 0.3};

  test("an enemy we can drop this turn outranks a more wounded-looking one we cannot", () => {
    const fragile = makeEnemyEntry(defender("Fragile", {physical: 8, hp: [8, 10]}), {distance: 5});   // 20% wounded
    const tank = makeEnemyEntry(defender("Tank", {physical: 8, hp: [40, 100]}), {distance: 5});       // 60% wounded
    const pool = [melee("quick", 2, 5)];
    assert.equal(pickTarget([fragile, tank], profile, {}).actor.name, "Tank"); // legacy
    assert.ok(killBonusFor(fragile, pool, 4) === TUNING.targeting.killBonus);
    assert.equal(pickTarget([fragile, tank], profile, {attackPool: pool, ap: 4}).actor.name, "Fragile");
  });

  test("a healer outranks an otherwise identical enemy", () => {
    installMockSpellAction();
    const heal = makeSpell({name: "Mend", rune: "life", gesture: "touch", damage: {restoration: true}, cost: {action: 3, focus: 1}, range: {maximum: 10}});
    const medic = makeActor({name: "Medic", disposition: TOKEN_DISPOSITIONS.FRIENDLY, spells: [heal]});
    const grunt = makeActor({name: "Grunt", disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    const enemies = [makeEnemyEntry(grunt, {distance: 5}), makeEnemyEntry(medic, {distance: 5})];
    assert.equal(threatScoreFor(enemies[1], null), TUNING.targeting.healerBonus);
    assert.equal(pickTarget(enemies, profile, {}).actor.name, "Medic");
  });

  test("hard hitters and proven damage dealers score more threat", () => {
    const brute = makeActor({name: "Brute", disposition: TOKEN_DISPOSITIONS.FRIENDLY, actions: {smash: melee("smash", 3, 12)}});
    const weak = makeActor({name: "Weak", disposition: TOKEN_DISPOSITIONS.FRIENDLY, actions: {poke: melee("poke", 3, 2)}});
    const bE = makeEnemyEntry(brute, {distance: 5});
    const wE = makeEnemyEntry(weak, {distance: 5});
    assert.ok(threatScoreFor(bE, null) > threatScoreFor(wE, null));
    const memory = {grudges: new Map([["victim", new Map([[weak.id, 30]])]])};
    assert.ok(threatScoreFor(wE, memory) > threatScoreFor(wE, null));
  });
});
