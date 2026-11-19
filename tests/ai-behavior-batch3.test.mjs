/**
 * Batch-3 AI behavior (github issues #9, #10, #11, #14):
 *   #9  morale v2 — positive events, leader death, leader aura, healing, cornered;
 *   #10 tactical withdrawal before routing;
 *   #11 controlled randomness;
 *   #14 group tactics — bodyguarding, coordinated finishes, synchronized charges.
 */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {
  makeActor, makeToken, makeCombat, makeCombatant, makeEnemyEntry, makeSpell,
  installMockSpellAction, resetWorld, setSetting, TOKEN_DISPOSITIONS
} from "./helpers/mock.mjs";
import {standardActions, makeSnapshot} from "./helpers/world.mjs";

import {decide} from "../scripts/decision.js";
import {pickTarget} from "../scripts/targeting.js";
import {registerMoraleHooks} from "../scripts/morale.js";
import {registerAttributionHooks} from "../scripts/attribution.js";
import {chooseVaried, varietyFor} from "../scripts/variety.js";
import {ARCHETYPES} from "../scripts/archetypes.js";
import {TUNING} from "../scripts/tuning.js";

const MODULE_ID = "melting-pot";
const settle = (ms) => new Promise(r => setTimeout(r, ms));
const ctx = (budgetFeet = 0, extra = {}) => ({budgetFeet, rejected: new Set(), memory: {buffsUsed: new Set()}, ...extra});
// The default actor disposition is HOSTILE; FRIENDLY actors are its enemies.
const foe = (name, opts = {}) => makeActor({name, disposition: TOKEN_DISPOSITIONS.FRIENDLY, ...opts});
const friend = (name, opts = {}) => makeActor({name, ...opts});
const level = (actor) => actor.getFlag(MODULE_ID, "moraleState")?.level;
let roundSeq = 100;

registerMoraleHooks();
registerAttributionHooks();

beforeEach(() => resetWorld());

function healerSpell() {
  installMockSpellAction();
  return [makeSpell({name: "Mend", rune: "life", gesture: "touch", damage: {restoration: true}, cost: {action: 3, focus: 1}, range: {maximum: 10}})];
}
const allyEntry = (actor, tokenDocument, distanceFeet, healthPct = 1) => ({
  actor, tokenDocument, token: tokenDocument, disposition: TOKEN_DISPOSITIONS.FRIENDLY,
  distanceFeet, healthPct, incapacitated: false, cell: {col: 0, row: 0}
});

/* -------------------------------------------- */
/*  #9 Morale v2                                 */
/* -------------------------------------------- */

describe("#9 morale v2", () => {
  function scene(...actors) {
    const combatants = actors.map((a, i) => makeCombatant(a, makeToken(a, {x: 1000 + i * 40, y: 1000})));
    const combat = makeCombat(combatants);
    combat.round = ++roundSeq;
    game.combat = combat;
    return combat;
  }
  const setLevel = (actor, combat, lvl, disposition = "steady") =>
    actor.setFlag(MODULE_ID, "moraleState", {combatId: combat.id, level: lvl, disposition});

  test("an enemy's death heartens its foes", async () => {
    const hero = friend("Hero", {flags: {auto: true}});
    const victim = foe("Victim");
    const combat = scene(hero, victim);
    setLevel(hero, combat, 50);
    victim.system.isDead = true;
    Hooks.callAll("updateActor", victim, {});
    await settle(10);
    assert.equal(level(hero), 50 + TUNING.morale.enemyDeathBoost);
  });

  test("a fallen leader shakes its side far more than a common ally", async () => {
    // resetWorld() rewinds the id counter and morale's announce-once death key is
    // module-global — offset the ids so this boss is not "already dead"
    for ( let i = 0; i < 5; i++ ) makeActor({name: `pad${i}`});
    const minion = friend("Minion", {flags: {auto: true}});
    const boss = friend("Warlord", {rank: "boss"});
    const combat = scene(minion, boss);
    setLevel(minion, combat, 60);
    boss.system.isDead = true;
    Hooks.callAll("updateActor", boss, {});
    await settle(10);
    assert.equal(level(minion), 60 - TUNING.morale.leaderDeathPenalty); // pre-#9: 60 - 12
  });

  test("a foe breaking into a rout heartens its enemies; healing steadies", async () => {
    const coward = friend("Coward", {hp: [50, 50], flags: {auto: true}});
    const watcher = foe("Watcher", {flags: {auto: true}});
    const combat = scene(coward, watcher);
    Hooks.callAll("combatStart", combat); // seed attribution baselines
    setLevel(coward, combat, 20, "wavering");
    setLevel(watcher, combat, 50);
    coward.resources.health.value = 45; // a hit: nerve 20 - (10 + 25×0.1) → routing
    Hooks.callAll("updateActor", coward, {system: {resources: {health: {value: 45}}}});
    await settle(15);
    assert.equal(coward.getFlag(MODULE_ID, "moraleState").disposition, "routing");
    assert.equal(level(watcher), 50 + TUNING.morale.enemyRoutBoost);

    const before = level(coward);
    coward.resources.health.value = 50;
    Hooks.callAll("updateActor", coward, {system: {resources: {health: {value: 50}}}});
    await settle(10);
    assert.equal(level(coward), before + TUNING.morale.healBoost);
  });

  test("a leader nearby adds to a quiet round's recovery", async () => {
    const soldier = friend("Soldier", {flags: {auto: true}});
    const captain = friend("Captain", {important: true});
    const combat = scene(soldier, captain);
    setLevel(soldier, combat, 70);
    Hooks.callAll("updateCombat", combat, {turn: 1});
    await settle(10);
    assert.equal(level(soldier), 70 + TUNING.morale.regenPerRound + TUNING.morale.leaderAura);
  });

  test("a cornered router fights back instead of fleeing", () => {
    const rat = friend("Rat", {ap: [6, 6]});
    rat.actions = standardActions();
    const enemy = makeEnemyEntry(foe("Hunter"), {distance: 1});
    const morale = {level: 5, disposition: "routing"};
    assert.equal(decide(rat, makeSnapshot(rat, [enemy]), ctx(30, {morale})).type, "flee");
    const plan = decide(rat, makeSnapshot(rat, [enemy]), ctx(0, {morale, cornered: true}));
    assert.equal(plan.type, "attack");
  });
});

/* -------------------------------------------- */
/*  #10 Tactical withdrawal                      */
/* -------------------------------------------- */

describe("#10 tactical withdrawal", () => {
  function hurtFighter(opts = {}) {
    const a = friend("Hurt", {ap: [6, 6], flags: {auto: true, archetype: "brute"}, ...opts});
    a.actions = standardActions();
    return a;
  }

  test("falls back toward an allied healer when pressed", () => {
    const actor = hurtFighter();
    const healer = friend("Cleric", {spells: healerSpell()});
    const snap = makeSnapshot(actor, [makeEnemyEntry(foe("Ogre"), {distance: 2})],
      {allies: [allyEntry(healer, {name: "Cleric"}, 30)], selfHealthPct: 0.2});
    const plan = decide(actor, snap, ctx(30));
    assert.equal(plan.type, "move");
    assert.equal(plan.reason, "withdraw");
    assert.equal(plan.target.actor.name, "Cleric");
  });

  test("not pressed, it holds for the healer instead of advancing", () => {
    const actor = hurtFighter();
    const healer = friend("Cleric", {spells: healerSpell()});
    const snap = makeSnapshot(actor, [makeEnemyEntry(foe("Ogre"), {distance: 30})],
      {allies: [allyEntry(healer, {name: "Cleric"}, 30)], selfHealthPct: 0.2});
    const plan = decide(actor, snap, ctx(30));
    assert.notEqual(plan.type, "move"); // pre-#10: approach
  });

  test("without a healer, falls back behind a better-placed ally", () => {
    const actor = hurtFighter();
    makeToken(actor, {x: 1000, y: 1000});
    const ogre = foe("Ogre"); const ogreTok = makeToken(ogre, {x: 1040, y: 1000}); // 2 ft
    const buddy = friend("Buddy"); const buddyTok = makeToken(buddy, {x: 800, y: 1000}); // 10 ft behind
    const snap = makeSnapshot(actor, [makeEnemyEntry(ogre, {distance: 2, token: ogreTok})],
      {allies: [allyEntry(buddy, buddyTok, 10)], selfHealthPct: 0.2});
    const plan = decide(actor, snap, ctx(30));
    assert.equal(plan.reason, "withdraw");
    assert.equal(plan.target.actor.name, "Buddy");
  });

  test("bosses and the fearless never withdraw", () => {
    const healer = friend("Cleric", {spells: healerSpell()});
    for ( const actor of [hurtFighter({rank: "boss"}), hurtFighter({flags: {auto: true, archetype: "brute", moraleImmune: true}})] ) {
      const snap = makeSnapshot(actor, [makeEnemyEntry(foe("Ogre"), {distance: 2})],
        {allies: [allyEntry(healer, {name: "Cleric"}, 30)], selfHealthPct: 0.2});
      assert.equal(decide(actor, snap, ctx(30)).type, "attack");
    }
  });
});

/* -------------------------------------------- */
/*  #11 Controlled randomness                    */
/* -------------------------------------------- */

describe("#11 controlled randomness", () => {
  const scored = [{item: "best", score: 20}, {item: "close", score: 18}, {item: "far", score: 5}];

  test("variety 0 is the deterministic argmax", () => {
    assert.equal(chooseVaried(scored, 0, () => 0.999), "best");
  });

  test("with variety, near-best options can win but far-behind ones never do", () => {
    const picks = new Set();
    for ( let r = 0; r < 1; r += 0.01 ) picks.add(chooseVaried(scored, 1, () => r));
    assert.ok(picks.has("best") && picks.has("close"));
    assert.ok(!picks.has("far"));
  });

  test("sharper minds play with less variety; setting 0 disables it", () => {
    setSetting("variety", 100);
    const dull = friend("Dull"); dull.system.abilities = {intellect: {value: 0}};
    const sharp = friend("Sharp"); sharp.system.abilities = {intellect: {value: 10}};
    assert.equal(varietyFor(dull), 1);
    assert.equal(varietyFor(sharp), TUNING.variety.sharpFloor);
    setSetting("variety", 0);
    assert.equal(varietyFor(dull), 0);
  });
});

/* -------------------------------------------- */
/*  #14 Group tactics                            */
/* -------------------------------------------- */

describe("#14 group tactics", () => {
  test("a guardian goes for the enemy menacing its archer over a nearer one", () => {
    const near = foe("Near"); const nearTok = makeToken(near, {x: 1100, y: 1000});       // 5 ft
    const raider = foe("Raider"); const raiderTok = makeToken(raider, {x: 1300, y: 1000}); // 15 ft
    const archer = friend("Archer", {flags: {archetype: "artillery"}});
    const archerTok = makeToken(archer, {x: 1340, y: 1000}); // 2 ft from the raider
    const enemies = [makeEnemyEntry(near, {distance: 5, token: nearTok}), makeEnemyEntry(raider, {distance: 15, token: raiderTok})];
    const allies = [allyEntry(archer, archerTok, 17)];
    assert.equal(pickTarget(enemies, ARCHETYPES.guardian, {allies}).actor.name, "Raider");
    assert.equal(pickTarget(enemies, ARCHETYPES.brute, {allies}).actor.name, "Near"); // no bodyguard instinct
  });

  test("allies already on a target we can finish together: focus instead of spreading", () => {
    const strike = {id: "s", usage: {isAttack: true, isMelee: true, bonuses: {ability: 2, skill: 2}}, cost: {action: 2}, range: {maximum: 3}, damage: {base: 4}};
    const mk = (name) => {
      const a = foe(name, {hp: [20, 40]});
      a.defenses = {physical: {total: 10}};
      return makeEnemyEntry(a, {distance: 5});
    };
    const marked = mk("Marked"); const other = mk("Other");
    const actorId = "self";
    const memory = {sharedTargets: new Map([[marked.actor.id, new Set(["ally"])]]), lastTargets: new Map(), grudges: new Map()};
    const profile = {finishWeight: 40, distanceWeight: 3, flankWeight: 0};
    assert.equal(pickTarget([marked, other], profile, {memory, actorId}).actor.name, "Other"); // spread (legacy)
    assert.equal(pickTarget([marked, other], profile, {memory, actorId, attackPool: [strike], ap: 2}).actor.name, "Marked");
  });

  test("a melee charger far ahead of lagging allies waits once, then charges", () => {
    const actor = friend("Charger", {ap: [6, 6], flags: {auto: true, archetype: "brute"}});
    actor.actions = standardActions();
    makeToken(actor, {x: 1000, y: 1000});
    const target = foe("Target"); const targetTok = makeToken(target, {x: 2000, y: 1000}); // 50 ft
    const laggard = friend("Laggard"); const lagTok = makeToken(laggard, {x: 600, y: 1000}); // 70 ft from target
    const snap = makeSnapshot(actor, [makeEnemyEntry(target, {distance: 50, token: targetTok})], {allies: [allyEntry(laggard, lagTok, 20)]});
    const c = ctx(20);
    const first = decide(actor, snap, c);
    assert.equal(first.type, "filler"); // waits
    assert.equal(first.chargeHold, true);
    // Decision must NOT burn the hold before execution (#23); once recorded by
    // the engine after a successful defend, the next turn charges.
    assert.equal(c.memory.chargeHolds, undefined);
    c.memory.chargeHolds = new Map([[actor.id, 1]]);
    assert.equal(decide(actor, snap, c).type, "move");   // never a standing stalemate
  });
});
