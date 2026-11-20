/**
 * Regression tests for Batch 3 fixes (#45, #46, #47):
 *   #45 standoffCell budget bug, level-scoped doors, coverCell door & Euclidean budget, changeTokenElevation watchdog
 *   #46 chooseVaried NaN/-Infinity safety, clamped negative edgeDistanceFeet, heal supportPlan LOS/fallback,
 *       routing no-pursuit, morale starting disposition & hysteresis, DEFAULT_ARCHETYPE fallback
 *   #47 focus.js canvas.tokens null-safety, dialogue.js async rejection safety, trace.js buffer shrink
 */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {
  makeActor, makeToken, makeCombat, makeCombatant, makeEnemyEntry, makeSpell,
  installMockSpellAction, resetWorld, setSetting, TOKEN_DISPOSITIONS
} from "./helpers/mock.mjs";
import {standardActions, makeSnapshot} from "./helpers/world.mjs";

import * as compat from "../scripts/compat.js";
import {standoffCell, coverCell} from "../scripts/movement.js";
import {chooseVaried} from "../scripts/variety.js";
import {decide} from "../scripts/decision.js";
import {stateFor, DISPOSITIONS} from "../scripts/morale.js";
import {inferArchetypeDetailed} from "../scripts/archetypes.js";
import {focusName, setFocus} from "../scripts/focus.js";
import {say, announce, newTurn} from "../scripts/dialogue.js";
import {recordTurn, last, clear as clearTrace} from "../scripts/trace.js";

const foe = (name, opts = {}) => makeActor({name, disposition: TOKEN_DISPOSITIONS.FRIENDLY, ...opts});
const friend = (name, opts = {}) => makeActor({name, ...opts});
const ctx = (budgetFeet = 0, extra = {}) => ({budgetFeet, rejected: new Set(), memory: {buffsUsed: new Set()}, ...extra});

beforeEach(() => {
  resetWorld();
  canvas.walls = {placeables: []};
  clearTrace();
  newTurn();
});

/* -------------------------------------------- */
/*  #45 Movement fixes                          */
/* -------------------------------------------- */

describe("#45 movement: standoffCell, level-scoped doors, coverCell", () => {
  test("standoffCell backs AWAY when standoffFeet > current range even if budgetFeet < standoffFeet", () => {
    const archer = friend("Archer");
    const target = foe("Enemy");
    const aTok = makeToken(archer, {x: 1200, y: 1000}); // col 60, row 50
    const tTok = makeToken(target, {x: 1000, y: 1000}); // col 50, row 50 (distance = 10 ft on 1ft/20px grid)
    // Desired standoff = 20 ft, remaining budget = 5 ft (< 10 ft current distance)
    // Old bug: Math.min(20, 5) = 5 → t = 0.5 → walked TOWARD enemy (col ~55)
    const goal = standoffCell({col: 60, row: 50}, {col: 50, row: 50}, 20, 20, 1, 5, aTok, tTok);
    assert.ok(goal, "returned a standoff goal");
    assert.ok(goal.col > 60, `kiting goal must be farther from enemy (col > 60), got col=${goal.col}`);
  });

  test("standoffCell clamps kiting destination inside scene gridBounds", () => {
    const archer = friend("Archer");
    const target = foe("Enemy");
    const aTok = makeToken(archer, {x: 3900, y: 1000}); // col 195 near maxCol 200 (width 4000)
    const tTok = makeToken(target, {x: 3800, y: 1000}); // col 190
    const goal = standoffCell({col: 195, row: 50}, {col: 190, row: 50}, 20, 20, 1, 30, aTok, tTok);
    assert.ok(goal, "returned a clamped standoff goal");
    assert.ok(goal.col < 200, `must stay inside scene bounds (col < 200), got col=${goal.col}`);
  });

  test("closedUnlockedDoorsBetween ignores doors on other scene levels", () => {
    const doorLvl1 = {door: 1, ds: 0, c: [1060, 960, 1060, 1060], levels: new Set(["level-1"])};
    const doorLvl2 = {door: 1, ds: 0, c: [1060, 960, 1060, 1060], levels: new Set(["level-2"])};
    canvas.walls = {placeables: [{document: doorLvl1}, {document: doorLvl2}]};

    const found1 = compat.closedUnlockedDoorsBetween({x: 1000, y: 1000}, {x: 1100, y: 1000}, "level-1");
    assert.equal(found1.length, 1);
    assert.equal(found1[0], doorLvl1);
  });

  test("coverCell rejects cells behind closed unlocked doors and enforces Euclidean budget", () => {
    const archer = friend("Archer");
    const aTok = makeToken(archer, {x: 1000, y: 1000}); // cell 50,50
    const threat = foe("Threat");
    const tTok = makeToken(threat, {x: 1400, y: 1000});
    // Unlocked door along y=990 (between row 50 and row 49)
    const door = {door: 1, ds: 0, c: [900, 990, 1100, 990]};
    canvas.walls = {placeables: [{document: door}]};
    // Sight blocked only across that door (y <= 980)
    aTok.object.checkCollision = (_dest, {origin, type} = {}) => (type === "sight") && origin && (origin.y <= 980);

    const cell = coverCell({col: 50, row: 50}, tTok, aTok, 2);
    assert.equal(cell, null, "must not pick cover cell across a closed unlocked door that moveTowards would open");
  });
});

/* -------------------------------------------- */
/*  #46 AI decision, variety, morale, archetype */
/* -------------------------------------------- */

describe("#46 AI decision, variety, morale, and archetype fixes", () => {
  test("chooseVaried does not crash when all scores are -Infinity or leading score is NaN", () => {
    assert.equal(chooseVaried([{item: "a", score: -Infinity}, {item: "b", score: -Infinity}], 0.5), "a");
    assert.equal(chooseVaried([{item: "nan", score: NaN}, {item: "good", score: 10}], 0.5), "good");
    assert.equal(chooseVaried([{item: "onlyNan", score: NaN}], 0.5), "onlyNan");
  });

  test("negative edgeDistanceFeet on overlapping large tokens does not reject melee attacks", () => {
    const giant = friend("Giant", {ap: [6, 6], flags: {auto: true, archetype: "brute"}});
    giant.actions = standardActions();
    const gTok = makeToken(giant, {x: 1000, y: 1000, width: 4, height: 4});
    const hero = foe("Hero");
    const hTok = makeToken(hero, {x: 1020, y: 1020, width: 1, height: 1}); // overlapping center (edgeDistance < 0)
    const entry = makeEnemyEntry(hero, {tokenDocument: hTok, distance: 0});
    const plan = decide(giant, makeSnapshot(giant, [entry], {self: gTok}), ctx(0));
    assert.equal(plan?.type, "attack", "overlapping large token must still melee strike");
  });

  test("supportPlan falls through from self/touch heal to a ranged heal spell and respects sightBlocked", () => {
    installMockSpellAction();
    const touchHeal = makeSpell({name: "Touch Mend", rune: "life", gesture: "touch", damage: {restoration: true}, cost: {action: 2}, range: {maximum: 1}});
    const rangedHeal = makeSpell({name: "Remote Mend", rune: "life", gesture: "bolt", damage: {restoration: true}, cost: {action: 2}, range: {maximum: 20}});
    const cleric = friend("Cleric", {ap: [6, 6], spells: [touchHeal, rangedHeal], flags: {auto: true, archetype: "brute"}});
    cleric.actions = standardActions();
    const cTok = makeToken(cleric, {x: 1000, y: 1000});

    const woundedAlly = friend("Wounded", {hp: [10, 100]});
    const wTok = makeToken(woundedAlly, {x: 1200, y: 1000}); // 10 ft away (> touch 1, <= ranged 20)
    const blockedAlly = friend("Blocked", {hp: [5, 100]});
    const bTok = makeToken(blockedAlly, {x: 1100, y: 1000});

    const allies = [
      {actor: blockedAlly, tokenDocument: bTok, distanceFeet: 5, healthPct: 0.05, incapacitated: false, sightBlocked: true, sameLevel: true},
      {actor: woundedAlly, tokenDocument: wTok, distanceFeet: 10, healthPct: 0.1, incapacitated: false, sightBlocked: false, sameLevel: true}
    ];
    const snap = makeSnapshot(cleric, [makeEnemyEntry(foe("Foe"), {distance: 15})], {self: cTok, allies});
    const plan = decide(cleric, snap, ctx(0));
    assert.equal(plan?.isHeal, true);
    assert.equal(plan?.target?.actor, woundedAlly, "skips sight-blocked ally and uses second (ranged) heal spell");
  });

  test("routing combatant does not pursue hidden enemies", () => {
    const router = friend("Router", {ap: [6, 6], flags: {auto: true, archetype: "brute"}});
    router.actions = standardActions();
    const rTok = makeToken(router, {x: 1000, y: 1000});
    const hiddenFoe = foe("Sneak");
    const hTok = makeToken(hiddenFoe, {x: 1200, y: 1000});
    const combat = makeCombat([makeCombatant(router, rTok), makeCombatant(hiddenFoe, hTok)]);
    const mem = {
      buffsUsed: new Set(),
      lastKnown: new Map([[compat.actorKey(hiddenFoe), {cell: {col: 60, row: 50}, round: combat.round, level: null, witness: compat.actorKey(router)}]])
    };
    const snap = makeSnapshot(router, [], {self: rTok, hidden: [{actor: hiddenFoe, tokenDocument: hTok}]});
    const plan = decide(router, snap, ctx(15, {morale: {level: 5, disposition: DISPOSITIONS.ROUTING}, memory: mem}));
    assert.notEqual(plan?.reason, "pursue", "routing combatant must not hunt hidden enemies");
  });

  test("starting morale override initializes with matching disposition (routing/wavering)", async () => {
    makeCombat([]);
    const panicked = friend("Panicked");
    await panicked.setFlag("melting-pot", "morale", 10);
    assert.equal(stateFor(panicked).disposition, DISPOSITIONS.ROUTING);
    const shaky = friend("Shaky");
    await shaky.setFlag("melting-pot", "morale", 30);
    assert.equal(stateFor(shaky).disposition, DISPOSITIONS.WAVERING);
  });

  test("SETTINGS.DEFAULT_ARCHETYPE is honored for fallback actors", () => {
    setSetting("defaultArchetype", "guardian");
    const unarmed = friend("Guard");
    assert.equal(inferArchetypeDetailed(unarmed, []).id, "guardian");
  });
});

/* -------------------------------------------- */
/*  #47 Focus null-safety, dialogue, trace      */
/* -------------------------------------------- */

describe("#47 focus null-safety, dialogue rejection handling, trace buffer shrink", () => {
  test("focusName and setFocus do not throw when canvas.tokens is null", async () => {
    const flags = new Map();
    const combat = makeCombat([]);
    combat.getFlag = (_ns, k) => flags.get(k);
    combat.setFlag = async (_ns, k, v) => { flags.set(k, v); };
    const origTokens = Object.getOwnPropertyDescriptor(canvas, "tokens");
    Object.defineProperty(canvas, "tokens", {value: null, configurable: true});
    try {
      await setFocus(combat, "tok-missing");
      assert.equal(focusName(combat), "?");
    } finally {
      Object.defineProperty(canvas, "tokens", origTokens);
    }
  });

  test("dialogue say/announce swallow rejected promises from canvas.hud.bubbles.say", async () => {
    setSetting("dialogue", true);
    setSetting("dialogueFreq", 100);
    setSetting("intent", true);
    const origSay = canvas.hud.bubbles.say;
    canvas.hud.bubbles.say = () => Promise.reject(new Error("bubble boom"));
    try {
      const tok = makeToken(friend("Talker"), {x: 1000, y: 1000});
      say(tok, "engage", 1.0);
      announce(tok, "Attacking!");
      await new Promise(r => setTimeout(r, 10));
    } finally {
      canvas.hud.bubbles.say = origSay;
    }
  });

  test("trace buffer shrinks immediately when TRACE_BUFFER is lowered", () => {
    setSetting("traceBuffer", 100);
    for ( let i = 0; i < 80; i++ ) recordTurn({actor: `A${i}`, round: 1});
    assert.equal(last(200).length, 80);
    setSetting("traceBuffer", 50);
    recordTurn({actor: "Final", round: 2});
    assert.equal(last(200).length, 50, "must trim all excess rows when buffer limit shrinks");
  });
});
