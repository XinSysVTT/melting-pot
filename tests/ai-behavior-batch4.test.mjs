/**
 * Batch-4 AI behavior (github issues #12, #13, #15):
 *   #12 competing scored behaviors in decide();
 *   #13 flanking destinations in movement;
 *   #15 level transitions chosen by walking (path) distance.
 */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {
  makeActor, makeToken, makeEnemyEntry, makeSpell, installMockSpellAction,
  resetWorld, canvasState, TOKEN_DISPOSITIONS
} from "./helpers/mock.mjs";
import {standardActions, makeSnapshot} from "./helpers/world.mjs";

import {decide} from "../scripts/decision.js";
import {engageCell, flankersOf, pathCells} from "../scripts/movement.js";

const ctx = (budgetFeet = 0) => ({budgetFeet, rejected: new Set(), memory: {buffsUsed: new Set()}});
const foe = (name, opts = {}) => makeActor({name, disposition: TOKEN_DISPOSITIONS.FRIENDLY, ...opts});
const friend = (name, opts = {}) => makeActor({name, ...opts});

beforeEach(() => resetWorld());

/* -------------------------------------------- */
/*  #12 Competing scored behaviors               */
/* -------------------------------------------- */

describe("#12 competing behaviors", () => {
  const strike = {id: "strike", usage: {isAttack: true, isMelee: true, isRanged: false, bonuses: {ability: 4, skill: 4}},
    cost: {action: 2}, range: {maximum: 3}, target: {type: "single"}, damage: {base: 6}};
  function weakFoe(hp = [4, 40]) {
    const a = foe("Weakling", {hp});
    a.defenses = {physical: {total: 8}};
    return makeEnemyEntry(a, {distance: 2});
  }
  const healerEntry = () => {
    installMockSpellAction();
    const cleric = friend("Cleric", {spells: [makeSpell({name: "Mend", rune: "life", gesture: "touch", damage: {restoration: true}, cost: {action: 3, focus: 1}, range: {maximum: 10}})]});
    return {actor: cleric, tokenDocument: {name: "Cleric"}, token: null, disposition: TOKEN_DISPOSITIONS.FRIENDLY,
      distanceFeet: 30, healthPct: 1, incapacitated: false, cell: {col: 6, row: 0}};
  };

  test("a hurt combatant finishes a foe it can drop instead of withdrawing", () => {
    const actor = friend("Hurt", {ap: [4, 4], flags: {auto: true, archetype: "brute"}});
    actor.actions = {strike, defend: standardActions().defend};
    const snap = makeSnapshot(actor, [weakFoe([4, 40])], {allies: [healerEntry()], selfHealthPct: 0.2});
    const plan = decide(actor, snap, ctx(30));
    assert.equal(plan.type, "attack"); // kill shot (90) beats withdraw (75)
  });

  test("...but withdraws when the foe will not drop this turn", () => {
    const actor = friend("Hurt", {ap: [4, 4], flags: {auto: true, archetype: "brute"}});
    actor.actions = {strike, defend: standardActions().defend};
    const snap = makeSnapshot(actor, [weakFoe([40, 40])], {allies: [healerEntry()], selfHealthPct: 0.2});
    const plan = decide(actor, snap, ctx(30));
    assert.equal(plan.reason, "withdraw");
  });

  test("a prone combatant takes a kill shot rather than standing first", () => {
    const actor = friend("Downed", {ap: [4, 4], conditions: ["prone"], flags: {auto: true, archetype: "brute"}});
    actor.actions = {strike, defend: standardActions().defend};
    assert.equal(decide(actor, makeSnapshot(actor, [weakFoe([4, 40])]), ctx(30)).type, "attack");
    assert.equal(decide(actor, makeSnapshot(actor, [weakFoe([40, 40])]), ctx(30)).reason, "stand");
  });
});

/* -------------------------------------------- */
/*  #13 Flanking destinations                    */
/* -------------------------------------------- */

describe("#13 flanking destinations", () => {
  test("an approach prefers the side across from an engaged ally", () => {
    const hero = friend("Hero");
    const heroTok = makeToken(hero, {x: 1000, y: 1000}); // cell 50,50
    const target = foe("Target");
    const targetTok = makeToken(target, {x: 1400, y: 1000}); // cell 70,50
    const plain = engageCell({col: 50, row: 50}, {col: 70, row: 50}, heroTok, targetTok);
    assert.equal(plain.row, 50); // straight in
    const flanked = engageCell({col: 50, row: 50}, {col: 70, row: 50}, heroTok, targetTok, null, [{x: 1410, y: 990}]); // ally above
    assert.ok(flanked.row > 50, `expected a cell below the target, got ${JSON.stringify(flanked)}`);
  });

  test("flankers are allies already in melee with the target", () => {
    const target = foe("Target"); const targetTok = makeToken(target, {x: 1400, y: 1000});
    const near = friend("Near"); const nearTok = makeToken(near, {x: 1400, y: 980}); // 1 ft
    const far = friend("Far"); const farTok = makeToken(far, {x: 1000, y: 1000});    // 20 ft
    const snap = {allies: [
      {actor: near, tokenDocument: nearTok, incapacitated: false},
      {actor: far, tokenDocument: farTok, incapacitated: false}
    ]};
    assert.equal(flankersOf(snap, targetTok).length, 1);
  });
});

/* -------------------------------------------- */
/*  #15 Level transitions by path distance       */
/* -------------------------------------------- */

describe("#15 level transitions by walking distance", () => {
  // Vertical/horizontal mock walls on Token#checkCollision (see movement.test.mjs)
  function installWalls(selfDoc, walls) {
    selfDoc.object.checkCollision = (dest, {origin} = {}) => {
      if ( !origin ) return false;
      return walls.some(({x, y, min, max}) => {
        if ( x !== undefined ) {
          if ( (origin.x < x) === (dest.x < x) ) return false;
          const t = (x - origin.x) / (dest.x - origin.x);
          const yAt = origin.y + (t * (dest.y - origin.y));
          return (yAt >= min) && (yAt <= max);
        }
        if ( (origin.y < y) === (dest.y < y) ) return false;
        const t = (y - origin.y) / (dest.y - origin.y);
        const xAt = origin.x + (t * (dest.x - origin.x));
        return (xAt >= min) && (xAt <= max);
      });
    };
  }
  // Box around cells (53..54, 49..51) — unreachable from (50,50)
  const BOX = [
    {x: 1060, min: 975, max: 1045}, {x: 1100, min: 975, max: 1045},
    {y: 980, min: 1055, max: 4000}, {y: 1040, min: 1055, max: 4000}
  ];

  test("pathCells measures walking steps and reports walled-off goals as unreachable", () => {
    const walker = friend("Walker");
    const tok = makeToken(walker, {x: 1000, y: 1000});
    installWalls(tok, BOX);
    assert.equal(pathCells({col: 50, row: 50}, {col: 50, row: 58}, tok), 8);
    assert.equal(pathCells({col: 50, row: 50}, {col: 54, row: 50}, tok), null);
  });

  test("the nearer stairwell behind a wall loses to a reachable one farther away", () => {
    const actor = friend("Climber", {ap: [6, 6], flags: {auto: true, archetype: "brute"}});
    actor.actions = standardActions();
    const tok = makeToken(actor, {x: 1000, y: 1000});
    installWalls(tok, BOX);
    // rectangle regions; levelTransitions() reports the rectangle center
    const stairs = (x, y) => canvasState.scene.regions.push({
      name: `Stairs@${x}`, levels: ["lower", "upper"],
      behaviors: {contents: [{type: "changeLevel", disabled: false}]},
      shapes: [{type: "rectangle", x, y, width: 400, height: 40}]
    });
    stairs(890, 990);   // center (1090, 1010) = cell 54,50 — 4 cells away, boxed in
    stairs(810, 1150);  // center (1010, 1170) = cell 50,58 — 8 cells away, open
    const enemy = makeEnemyEntry(foe("Upstairs"), {distance: 30});
    Object.assign(enemy, {levelId: "upper", sameLevel: false, elevation: 50, verticalDeltaFt: 50, tokenDocument: null});
    const snap = {...makeSnapshot(actor, [enemy]), selfLevelId: "lower", selfCell: {col: 50, row: 50}, self: tok};
    const plan = decide(actor, snap, ctx(60));
    assert.equal(plan.reason, "level");
    assert.equal(plan.transition.y, 1170); // pre-#15: the boxed-in stairs at y 1010
  });
});
