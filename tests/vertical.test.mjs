/** Tests for M9 verticality: level perception, cross-level targeting and attack
 *  gating, and seek-transition movement decisions. */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeToken, makeEnemyEntry, makeCombat, resetWorld, canvasState, TOKEN_DISPOSITIONS} from "./helpers/mock.mjs";
import {standardActions, makeSnapshot} from "./helpers/world.mjs";

import {decide} from "../scripts/decision.js";
import {levelTransitions, nearestLevelTransition, nearLevelTransition, resolveReachableElevation} from "../scripts/compat.js";
import {pickTarget} from "../scripts/targeting.js";

const BRUTE_PROFILE = {prefersRanged: false, standoffPct: 0, finishWeight: 40, distanceWeight: 3, flankWeight: 12, defendBias: 0.3};

function context(opts = {}) {
  return {budgetFeet: opts.budgetFeet ?? 48, rejected: new Set(), memory: {buffsUsed: new Set()}};
}

/** Enemy entry standing on another level, hanging directly over/below self. */
function crossLevelEnemy(name, {distance = 3, levelId = "upper", vertical = 50} = {}) {
  const enemy = makeActor({name, disposition: TOKEN_DISPOSITIONS.FRIENDLY});
  const entry = makeEnemyEntry(enemy, {distance});
  entry.levelId = levelId;
  entry.elevation = vertical;
  entry.sameLevel = false;
  entry.verticalDeltaFt = vertical;
  return entry;
}

function sameLevelEnemy(name, distance = 3) {
  const enemy = makeActor({name, disposition: TOKEN_DISPOSITIONS.FRIENDLY});
  const entry = makeEnemyEntry(enemy, {distance});
  entry.levelId = "lower";
  entry.elevation = 0;
  entry.sameLevel = true;
  entry.verticalDeltaFt = 0;
  return entry;
}

function addStairs({x = 500, y = 1000, levels = []} = {}) {
  canvasState.scene.regions.push({
    name: "Stairs",
    levels,
    behaviors: {contents: [{type: "changeLevel", disabled: false}]},
    shapes: [{type: "rectangle", x, y, width: 400, height: 40}]
  });
}

describe("compat: level transitions", () => {
  beforeEach(() => resetWorld());

  test("finds changeLevel regions and their representative point", () => {
    addStairs({x: 8800, y: 5080});
    const t = levelTransitions();
    assert.equal(t.length, 1);
    assert.equal(t[0].x, 9000); // rectangle center: 8800 + 400/2
    assert.equal(t[0].y, 5100); // 5080 + 40/2
    assert.deepEqual(t[0].levels, []); // empty = serves every level
  });

  test("skips disabled behaviors and regions without changeLevel", () => {
    addStairs();
    canvasState.scene.regions.push({
      name: "Broken stairs", levels: [],
      behaviors: {contents: [{type: "changeLevel", disabled: true}]},
      shapes: [{type: "rectangle", x: 0, y: 0, width: 100, height: 100}]
    });
    canvasState.scene.regions.push({
      name: "Just a rug", levels: [],
      behaviors: {contents: [{type: "defineSurface"}]},
      shapes: [{type: "rectangle", x: 0, y: 0, width: 100, height: 100}]
    });
    assert.equal(levelTransitions().length, 1);
  });

  test("nearestLevelTransition picks the closest by pixel distance", () => {
    addStairs({x: 500, y: 1000});
    addStairs({x: 5000, y: 1000});
    const nearest = nearestLevelTransition({x: 600, y: 1010});
    assert.equal(nearest.x, 700);
    assert.ok(nearest.distance < 300);
  });

  test("nearLevelTransition honors the arrival tolerance", () => {
    const stairs = {x: 9000, y: 5100};
    const nearDoc = {center: {x: 9020, y: 5110}};   // ~22px away — inside 1.5 cells (30px)
    const farDoc = {center: {x: 9500, y: 5100}};    // 500px away
    assert.equal(nearLevelTransition(nearDoc, stairs), true);
    assert.equal(nearLevelTransition(farDoc, stairs), false);
  });
});

describe("decision: verticality", () => {
  beforeEach(() => resetWorld());

  test("melee is never eligible against a cross-level target", () => {
    const actor = makeActor({name: "B", flags: {auto: true}});
    actor.actions = standardActions();
    const entry = crossLevelEnemy("Upstairs");
    entry.distanceFeet = 0; // directly beneath them — still another level
    entry.tokenDocument = null;
    const plan = decide(actor, makeSnapshot(actor, [entry], {selfToken: null}), context({budgetFeet: 0}));
    assert.equal(plan.type, "filler"); // defend — no melee through the ceiling
  });

  test("ranged attacks a cross-level target within 3D range", () => {
    const actor = makeActor({name: "Archer", flags: {auto: true}});
    actor.actions = {
      shot: {id: "shot", name: "Shot", usage: {isAttack: true, isMelee: false, isRanged: true, hasDice: true}, cost: {action: 3}, range: {maximum: 60}, target: {type: "single"}}
    };
    const entry = crossLevelEnemy("Upstairs", {distance: 20, vertical: 50}); // 3D ≈ 53.9 ≤ 60
    const plan = decide(actor, makeSnapshot(actor, [entry], {selfToken: null}), context({budgetFeet: 0}));
    assert.equal(plan.type, "attack");
    assert.equal(plan.actionId, "shot");
  });

  test("ranged out of 3D range is not eligible even if planar distance fits", () => {
    const actor = makeActor({name: "Archer", flags: {auto: true}});
    actor.actions = {
      shot: {id: "shot", name: "Shot", usage: {isAttack: true, isMelee: false, isRanged: true, hasDice: true}, cost: {action: 3}, range: {maximum: 40}, target: {type: "single"}},
      defend: {id: "defend", usage: {isAttack: false}, cost: {action: 2}, range: {}, target: {type: "self"}}
    };
    const entry = crossLevelEnemy("HighUp", {distance: 20, vertical: 50}); // 3D ≈ 53.9 > 40
    entry.tokenDocument = null;
    const plan = decide(actor, makeSnapshot(actor, [entry], {selfToken: null}), context({budgetFeet: 0}));
    assert.equal(plan.type, "filler");
  });

  test("a cross-level target with a transition seeks the stairs", () => {
    const actor = makeActor({name: "Chaser", flags: {auto: true}});
    actor.actions = standardActions(); // melee only — nothing can reach upstairs
    addStairs({x: 500, y: 1000});
    const entry = crossLevelEnemy("Upstairs", {distance: 30});
    entry.tokenDocument = null;
    const plan = decide(actor, makeSnapshot(actor, [entry], {selfToken: null}), context());
    assert.equal(plan.type, "move");
    assert.equal(plan.reason, "level");
    assert.equal(plan.transition.destinationLevelId, "upper");
    assert.equal(plan.transition.x, 700);
  });

  test("a cross-level target with no transition is engaged by elevation approach", () => {
    // 0.18.2: the defend dead-end stranded whole encounters (live Verdant Paths:
    // fliers overhead vs grounded hunters, no stairs — both sides defended 46
    // rounds). The elevation approach closes the gap; the movement workflow
    // clamps what the creature cannot actually do.
    const actor = makeActor({name: "Stuck", flags: {auto: true}});
    actor.actions = standardActions();
    const entry = crossLevelEnemy("Upstairs", {distance: 30});
    entry.tokenDocument = null;
    const plan = decide(actor, makeSnapshot(actor, [entry], {selfToken: null}), context());
    assert.equal(plan.type, "move");
    assert.notEqual(plan.reason, "level"); // no stairs to seek
    assert.equal(plan.desiredElevation, entry.elevation);
  });

  test("the transition must serve the target's level — unusable ones fall back to the elevation approach", () => {
    const actor = makeActor({name: "Chaser", flags: {auto: true}});
    actor.actions = standardActions();
    addStairs({x: 500, y: 1000, levels: ["lower", "other"]}); // does not serve "upper"
    const entry = crossLevelEnemy("Upstairs", {distance: 30});
    entry.tokenDocument = null;
    const plan = decide(actor, makeSnapshot(actor, [entry], {selfToken: null}), context());
    assert.equal(plan.type, "move");
    assert.notEqual(plan.reason, "level");
    assert.equal(plan.desiredElevation, entry.elevation);
  });

  test("same-level enemies outrank a cross-level enemy", () => {
    const upstairs = crossLevelEnemy("Upstairs", {distance: 1});
    const downstairs = sameLevelEnemy("Downstairs", 10);
    const best = pickTarget([upstairs, downstairs], BRUTE_PROFILE, {actorId: "act0001"});
    assert.equal(best.actor.name, "Downstairs");
  });
});

describe("decision: vertical melee gate", () => {
  beforeEach(() => resetWorld());

  test("melee never swings at a target floating 50 ft overhead on the same level", () => {
    const actor = makeActor({name: "B", flags: {auto: true}});
    actor.actions = standardActions();
    const entry = sameLevelEnemy("Floater", 6); // same level id, right beneath it
    entry.verticalDeltaFt = 50;
    entry.elevation = 50;
    entry.tokenDocument = null;
    const plan = decide(actor, makeSnapshot(actor, [entry], {selfToken: null}), context({budgetFeet: 0}));
    assert.notEqual(plan?.type, "attack"); // no swinging at the ceiling
  });

  test("melee still strikes a target at a trivial height difference", () => {
    const actor = makeActor({name: "B2", flags: {auto: true}});
    actor.actions = standardActions();
    const entry = sameLevelEnemy("Grounded", 2); // a small step up, within reach
    entry.verticalDeltaFt = 1;
    entry.elevation = 1;
    entry.tokenDocument = null;
    const plan = decide(actor, makeSnapshot(actor, [entry], {selfToken: null}), context({budgetFeet: 0}));
    assert.equal(plan.type, "attack");
  });
});

describe("targeting: vertical preference", () => {
  beforeEach(() => resetWorld());

  test("a melee profile prefers a grounded enemy over a floating one", () => {
    const floater = sameLevelEnemy("Floater", 4);
    floater.verticalDeltaFt = 50;
    floater.elevation = 50;
    const grounded = sameLevelEnemy("Grounded", 12);
    const best = pickTarget([floater, grounded], BRUTE_PROFILE, {actorId: "act0001"});
    assert.equal(best.actor.name, "Grounded");
  });
});

describe("decision: line of sight", () => {
  beforeEach(() => resetWorld());

  test("no attacks against a sight-blocked target", () => {
    const actor = makeActor({name: "Sniper", flags: {auto: true}});
    actor.actions = {
      shot: {id: "shot", name: "Shot", usage: {isAttack: true, isMelee: false, isRanged: true, hasDice: true}, cost: {action: 3}, range: {maximum: 60}, target: {type: "single"}},
      defend: {id: "defend", usage: {isAttack: false}, cost: {action: 2}, range: {}, target: {type: "self"}}
    };
    const entry = sameLevelEnemy("Indoors", 25);
    entry.sightBlocked = true; // inside the General Store
    const plan = decide(actor, makeSnapshot(actor, [entry], {selfToken: null}), context({budgetFeet: 0}));
    assert.notEqual(plan?.type, "attack"); // no arrows through walls
  });

  test("a visible target is preferred over an indoor one", () => {
    const indoors = sameLevelEnemy("Indoors", 5);
    indoors.sightBlocked = true;
    const outdoors = sameLevelEnemy("Outdoors", 25);
    const best = pickTarget([indoors, outdoors], BRUTE_PROFILE, {actorId: "act0001"});
    assert.equal(best.actor.name, "Outdoors");
  });
});

describe("compat: cliff and surface elevation gating", () => {
  beforeEach(() => resetWorld());

  test("a grounded creature on flat ground far from a cliff does not float up to cliff elevation", () => {
    const actor = makeActor({name: "Walker"});
    const tokenDoc = {
      actor,
      x: 0,
      y: 0,
      elevation: 0,
      width: 1,
      height: 1,
      _findSupportingSurface: () => ({elevation: 0}),
      _findClimbableSurface: () => null
    };
    const res = resolveReachableElevation(tokenDoc, 100, 0, 20);
    assert.equal(res, null);
  });

  test("a grounded creature adjacent to a climbable cliff surface climbs it", () => {
    const actor = makeActor({name: "Climber"});
    const tokenDoc = {
      actor,
      x: 80,
      y: 0,
      elevation: 0,
      width: 1,
      height: 1,
      _findSupportingSurface: () => ({elevation: 0}),
      _findClimbableSurface: (pos) => (pos.x >= 80 ? {elevation: 20} : null)
    };
    const res = resolveReachableElevation(tokenDoc, 80, 0, 20);
    assert.deepEqual(res, {elevation: 20, action: "climb"});
  });

  test("a flying creature can change elevation in open air without surfaces", () => {
    const actor = makeActor({name: "Drake", conditions: ["flying"]});
    const tokenDoc = {
      actor,
      x: 0,
      y: 0,
      elevation: 30,
      width: 1,
      height: 1,
      _findSupportingSurface: () => ({elevation: 0}),
      _findClimbableSurface: () => null
    };
    const res = resolveReachableElevation(tokenDoc, 100, 0, 0);
    assert.deepEqual(res, {elevation: 0, action: "fly"});
  });
});
