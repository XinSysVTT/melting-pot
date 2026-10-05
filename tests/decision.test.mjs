/** Tests for the decision engine: action selection, support casting, morale branches. */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeSpell, makeEnemyEntry, makeToken, makeCombat, resetWorld, canvasState, TOKEN_DISPOSITIONS} from "./helpers/mock.mjs";
import {standardActions, makeSnapshot} from "./helpers/world.mjs";

import {decide} from "../scripts/decision.js";
import {pickTarget} from "../scripts/targeting.js";
import {getMemory, recordPlanTarget} from "../scripts/memory.js";

function actorWith(opts = {}) {
  const actor = makeActor({
    name: opts.name ?? "Decider",
    type: opts.type ?? "adversary",
    hp: opts.hp ?? [70, 70],
    ap: opts.ap ?? [6, 6],
    focus: opts.focus ?? [5, 5],
    heroism: opts.heroism ?? [0, 0],
    rank: opts.rank ?? "normal",
    important: opts.important ?? false,
    spells: opts.spells ?? [],
    flags: {auto: true, ...(opts.flags ?? {})}
  });
  actor.actions = opts.actions ?? standardActions();
  return actor;
}

function enemyAt(name, distance, hpPct = 1) {
  const enemy = makeActor({name, hp: [Math.round(100 * hpPct), 100], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
  return makeEnemyEntry(enemy, {distance});
}

describe("decision: basic action selection", () => {
  let actor, ctx;
  beforeEach(() => {
    actor = actorWith();
    ctx = {budgetFeet: 60, rejected: new Set(), memory: {buffsUsed: new Set()}};
  });

  test("attacks an enemy in melee range with the strongest fit", () => {
    const enemy = enemyAt("Victim", 3);
    const plan = decide(actor, makeSnapshot(actor, [enemy], {selfToken: null}), ctx);
    assert.equal(plan.type, "attack");
    assert.equal(plan.actionId, "heavyStrike"); // tie on fit → higher cost wins
    assert.equal(plan.target.actor.name, "Victim");
  });

  test("prefers melee actions when engaged and ranged when far", () => {
    const ranged = {id: "shot", usage: {isAttack: true, isRanged: true, isMelee: false}, cost: {action: 3}, range: {maximum: 30}, target: {type: "single"}};
    actor.actions = {strike: standardActions().strike, shot: ranged};
    const near = enemyAt("Near", 1); // truly engaged (within the 1.6ft melee proxy)
    const planNear = decide(actor, makeSnapshot(actor, [near]), ctx);
    assert.equal(planNear.actionId, "strike");

    const far = enemyAt("Far", 20);
    const planFar = decide(actor, makeSnapshot(actor, [far]), ctx);
    assert.equal(planFar.actionId, "shot");
  });

  test("moves toward an out-of-range enemy", () => {
    const far = enemyAt("Far", 30);
    const plan = decide(actor, makeSnapshot(actor, [far]), ctx);
    assert.equal(plan.type, "move");
    assert.equal(plan.reason, "attack");
    assert.equal(plan.target.actor.name, "Far");
  });

  test("defends when nothing is reachable and movement budget is spent", () => {
    const far = enemyAt("Far", 30);
    const plan = decide(actor, makeSnapshot(actor, [far]), {budgetFeet: 0, rejected: new Set(), memory: {buffsUsed: new Set()}});
    assert.equal(plan.type, "filler");
    assert.equal(plan.actionId, "defend");
  });

  test("with no AP left, proposes only free movement — never an attack", () => {
    const broke = actorWith({ap: [0, 6]});
    const plan = decide(broke, makeSnapshot(broke, [enemyAt("V", 3)]), ctx);
    assert.notEqual(plan.type, "attack");
    assert.notEqual(plan.type, "filler"); // defend costs AP too
    assert.equal(plan.type, "move"); // movement is free
  });

  test("skips actions in the rejected set and tries the next best", () => {
    const near = enemyAt("V", 3);
    const plan = decide(actor, makeSnapshot(actor, [near]), {budgetFeet: 0, rejected: new Set(["heavyStrike"]), memory: {buffsUsed: new Set()}});
    assert.equal(plan.type, "attack");
    assert.equal(plan.actionId, "strike");
  });

  test("no enemies → defend filler", () => {
    const plan = decide(actor, makeSnapshot(actor, []), ctx);
    assert.equal(plan.type, "filler");
    assert.equal(plan.actionId, "defend");
  });
});

describe("decision: support casting", () => {
  test("heals a wounded ally before attacking", () => {
    installSpells();
    const actor = actorWith({spells: healerSpells(), ap: [6, 6], focus: [5, 5]});
    const woundedAlly = makeActor({name: "Wounded", hp: [20, 70], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    const allyEntry = {
      actor: woundedAlly, tokenDocument: {name: "Wounded"}, token: null, disposition: TOKEN_DISPOSITIONS.FRIENDLY,
      distanceFeet: 10, healthPct: 20 / 70, incapacitated: false, cell: {col: 1, row: 0}
    };
    const enemy = enemyAt("V", 3);
    const plan = decide(actor, makeSnapshot(actor, [enemy], {allies: [allyEntry]}), {budgetFeet: 0, rejected: new Set(), memory: {buffsUsed: new Set()}});
    assert.equal(plan.type, "attack");
    assert.match(plan.actionId, /^spell\./);
  });

  test("does not heal a healthy team — attacks instead", () => {
    installSpells();
    const actor = actorWith({spells: healerSpells(), ap: [6, 6], focus: [5, 5]});
    const healthyAlly = {
      actor: makeActor({name: "Healthy", hp: [70, 70], disposition: TOKEN_DISPOSITIONS.FRIENDLY}),
      tokenDocument: {name: "Healthy"}, token: null, disposition: TOKEN_DISPOSITIONS.FRIENDLY,
      distanceFeet: 10, healthPct: 1, incapacitated: false, cell: {col: 1, row: 0}
    };
    const enemy = enemyAt("V", 3);
    const plan = decide(actor, makeSnapshot(actor, [enemy], {allies: [healthyAlly]}), {budgetFeet: 0, rejected: new Set(), memory: {buffsUsed: new Set()}});
    assert.equal(plan.actionId, "heavyStrike");
  });

  test("proposes a self-buff when hurt without burning it before execution", () => {
    installSpells();
    const actor = actorWith({spells: buffSpells(), hp: [30, 70], ap: [6, 6], focus: [5, 5]});
    const memory = {buffsUsed: new Set()};
    const enemy = enemyAt("V", 2);
    const plan = decide(actor, makeSnapshot(actor, [enemy]), {budgetFeet: 0, rejected: new Set(), memory});
    assert.equal(plan.actionId, "spell.illumination.aspect.eluding");
    // The decision must NOT mark the buff spent — only the engine does that after
    // the cast succeeds, so a rejected cast no longer burns the buff for the fight
    assert.ok(!memory.buffsUsed.has(`${actor.id}:spell.illumination.aspect.eluding`));
  });

  test("will not repeat a buff already raised this combat", () => {
    installSpells();
    const actor = actorWith({spells: buffSpells(), hp: [30, 70], ap: [6, 6], focus: [5, 5]});
    const memory = {buffsUsed: new Set([`${actor.id}:spell.illumination.aspect.eluding`])};
    const enemy = enemyAt("V", 2);
    const plan = decide(actor, makeSnapshot(actor, [enemy]), {budgetFeet: 0, rejected: new Set(), memory});
    assert.notEqual(plan.actionId, "spell.illumination.aspect.eluding");
  });
});

describe("decision: AOE discipline", () => {
  test("skips a region spell unless two or more enemies cluster in its area", () => {
    installSpells();
    const pulse = {id: "pulseSpell", usage: {isAttack: true, isRanged: false, isMelee: false}, cost: {action: 4, focus: 2}, range: {maximum: 0}, target: {type: "pulse"}, damage: {}};
    const actor = actorWith({actions: {...standardActions(), pulseSpell: pulse}, ap: [6, 6], focus: [5, 5]});
    const solo = enemyAt("Lone", 2);
    const plan = decide(actor, makeSnapshot(actor, [solo]), {budgetFeet: 0, rejected: new Set(), memory: {buffsUsed: new Set()}});
    assert.notEqual(plan.actionId, "pulseSpell"); // region spell skipped for a single victim
  });
});

describe("decision: morale branches", () => {
  test("routing combatants flee instead of attacking", () => {
    const actor = actorWith({hp: [2, 70], ap: [6, 6]});
    const enemy = enemyAt("Threat", 3);
    const plan = decide(actor, makeSnapshot(actor, [enemy]), {budgetFeet: 60, rejected: new Set(), memory: {buffsUsed: new Set()}, morale: {level: 10, disposition: "routing"}});
    assert.equal(plan.type, "flee");
  });

  test("wavering combatants refuse to advance but still fight in reach", () => {
    const actor = actorWith({ap: [6, 6]});
    const enemy = enemyAt("V", 3);
    const inReach = decide(actor, makeSnapshot(actor, [enemy]), {budgetFeet: 60, rejected: new Set(), memory: {buffsUsed: new Set()}, morale: {level: 35, disposition: "wavering"}});
    assert.equal(inReach.type, "attack");

    const far = enemyAt("V2", 30);
    const outOfReach = decide(actor, makeSnapshot(actor, [far]), {budgetFeet: 60, rejected: new Set(), memory: {buffsUsed: new Set()}, morale: {level: 35, disposition: "wavering"}});
    assert.notEqual(outOfReach.type, "move"); // no advance while wavering
  });
});

describe("decision: boss behavior", () => {
  test("elite ranks prefer Heroism-fueled actions", () => {
    installSpells();
    const hero = makeActor({name: "Hero Foe", hp: [100, 100], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    const smite = {id: "smite", usage: {isAttack: true, isMelee: true, isRanged: false}, cost: {action: 3, heroism: 1}, range: {maximum: 3}, target: {type: "single"}};
    const elite = actorWith({rank: "elite", ap: [8, 8], heroism: [2, 2], actions: {strike: standardActions().strike, smite}});
    const enemy = makeEnemyEntry(hero, {distance: 3});
    const plan = decide(elite, makeSnapshot(elite, [enemy]), {budgetFeet: 0, rejected: new Set(), memory: {buffsUsed: new Set()}});
    assert.equal(plan.actionId, "smite");
  });
});

/* -------------------------------------------- */
/*  helpers                                     */
/* -------------------------------------------- */

import {installMockSpellAction} from "./helpers/mock.mjs";

function installSpells() { installMockSpellAction(); }
function healerSpells() {
  return [makeSpell({name: "Lifebloom", rune: "life", gesture: "aura", inflection: "extend", damage: {restoration: true}, cost: {action: 6, focus: 2}, target: {type: "pulse"}})];
}
function buffSpells() {
  return [makeSpell({name: "Invisibility", rune: "illumination", gesture: "aspect", inflection: "eluding", cost: {action: 3, focus: 2}, target: {type: "self"}})];
}

describe("decision: edge-based melee reach", () => {
  beforeEach(() => resetWorld());

  test("a size-4 brute standing against a size-4 foe can strike", () => {
    // Two size-4 tokens, centers 4 cells apart (80px on the 20px mock grid):
    // center distance 4 ft on the 1ft grid, but edge-to-edge they are touching.
    const actor = makeActor({name: "Brute", hp: [70, 70], ap: [6, 6], flags: {auto: true}});
    actor.actions = standardActions();
    const foe = makeActor({name: "Foe", hp: [70, 70], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    makeToken(actor, {x: 1000, y: 1000, size: 4});
    const foeToken = makeToken(foe, {x: 1080, y: 1000, size: 4});
    const entry = makeEnemyEntry(foe, {distance: 4});
    entry.tokenDocument = foeToken.document ?? foeToken;
    const plan = decide(actor, makeSnapshot(actor, [entry]), {budgetFeet: 48, rejected: new Set(), memory: {buffsUsed: new Set()}});
    assert.equal(plan.type, "attack"); // not "move" — the strike is in reach
  });
});

/* -------------------------------------------- */
/*  Cross-level transition resolution           */
/* -------------------------------------------- */

function addStairs({x = 500, y = 1000, levels = []} = {}) {
  canvasState.scene.regions.push({
    name: `Stairs@${x}`,
    levels,
    behaviors: {contents: [{type: "changeLevel", disabled: false}]},
    shapes: [{type: "rectangle", x, y, width: 400, height: 40}]
  });
}

/** Cross-level enemy entry; levelId defaults to unknown (null) like a token
 *  that carries no level metadata — the shape that dead-ended the live guardian. */
function crossLevelEnemy(name, distance, {levelId = null, vertical = 50} = {}) {
  const entry = enemyAt(name, distance);
  entry.levelId = levelId;
  entry.elevation = vertical;
  entry.sameLevel = false;
  entry.verticalDeltaFt = vertical;
  entry.tokenDocument = null;
  return entry;
}

function crossLevelContext() {
  return {budgetFeet: 60, rejected: new Set(), memory: {buffsUsed: new Set()}};
}

describe("decision: cross-level transition resolution", () => {
  beforeEach(() => resetWorld());

  // Characterization, not regression: pre-existing behavior — the target's own
  // levelId short-circuits the resolution, so the plan is identical before and
  // after the elevation-band fix. Kept to pin the resolution order (named level
  // wins over anything else).
  test("an empty-levels transition resolves the destination from the target's named level", () => {
    const actor = actorWith();
    addStairs({x: 500, y: 1000, levels: []}); // serves every level
    const enemy = crossLevelEnemy("Upstairs", 30, {levelId: "upper"});
    const snap = {...makeSnapshot(actor, [enemy], {selfToken: null}), selfLevelId: "lower"};
    const plan = decide(actor, snap, crossLevelContext());
    assert.equal(plan.type, "move"); // not a defend filler
    assert.equal(plan.reason, "level");
    assert.equal(plan.transition.destinationLevelId, "upper");
  });

  test("an all-serving transition with a level-less target resolves the destination from elevation bands", () => {
    // 2026-10-05 mirror-case regression: the actor names a level, the target
    // names none, the only stairwell serves every level — the old resolution
    // (`t.levels.find(...)` on an empty list) found no nameable destination and
    // defended forever. The target's elevation band names it instead.
    const actor = actorWith();
    addStairs({x: 500, y: 1000, levels: []}); // serves every level
    const enemy = crossLevelEnemy("Upstairs", 30, {levelId: null, vertical: 50}); // 50ft: inside the upper band
    const snap = {...makeSnapshot(actor, [enemy], {selfToken: null}), selfLevelId: "lower"};
    const plan = decide(actor, snap, crossLevelContext());
    assert.equal(plan.type, "move"); // pre-fix: defend filler
    assert.equal(plan.reason, "level");
    assert.equal(plan.transition.destinationLevelId, "upper");
  });

  test("a level-less target inside the actor's own elevation band approaches instead of hunting stairs", () => {
    // The other half of the mirror case: the band resolution says the target is
    // on the level the actor already stands on — no stairs to seek, the
    // elevation-aware approach closes the height gap instead of defending.
    const actor = actorWith();
    addStairs({x: 500, y: 1000, levels: []});
    const enemy = crossLevelEnemy("Upstairs", 30, {levelId: null, vertical: 20}); // 20ft: inside lower's band
    const snap = {...makeSnapshot(actor, [enemy], {selfToken: null}), selfLevelId: "lower"};
    const plan = decide(actor, snap, crossLevelContext());
    assert.equal(plan.type, "move"); // pre-fix: defend filler
    assert.notEqual(plan.reason, "level"); // no stair hunt — same level by elevation
    assert.equal(plan.desiredElevation, 20); // climbs toward the target
  });

  test("a transition that only serves the actor's own level is skipped for one that leads elsewhere", () => {
    const actor = actorWith();
    addStairs({x: 500, y: 1000, levels: ["lower"]});        // nearest — but leads nowhere but home
    addStairs({x: 2000, y: 1000, levels: ["lower", "upper"]}); // farther — actually usable
    const enemy = crossLevelEnemy("Upstairs", 30, {levelId: null});
    const snap = {...makeSnapshot(actor, [enemy], {selfToken: null}), selfLevelId: "lower"};
    const plan = decide(actor, snap, crossLevelContext());
    assert.equal(plan.type, "move"); // the nearest unusable transition must not dead-end into defend
    assert.equal(plan.reason, "level");
    assert.equal(plan.transition.destinationLevelId, "upper");
    assert.equal(plan.transition.x, 2200); // took the farther, useful transition
  });

  test("a cross-level target with no usable transition is engaged by elevation approach", () => {
    // Live Verdant Paths stalemate: self on "lower", the flier level-less and 50ft
    // up, and the only stairs serve the level the actor stands on — the old gate
    // dead-ended into defend-forever. The elevation approach closes the gap (the
    // movement workflow clamps what the creature cannot do), so the dead-end is
    // reached honestly only once the budget is spent.
    const actor = actorWith();
    addStairs({x: 500, y: 1000, levels: ["lower"]}); // only serves the level the actor stands on
    const enemy = crossLevelEnemy("Upstairs", 30, {levelId: null, vertical: 50});
    const snap = {...makeSnapshot(actor, [enemy], {selfToken: null}), selfLevelId: "lower"};
    const plan = decide(actor, snap, crossLevelContext());
    assert.equal(plan.type, "move"); // pre-fix: defend filler
    assert.notEqual(plan.reason, "level"); // no stair hunt — nothing usable
    assert.equal(plan.desiredElevation, 50); // climbs toward the target
  });

  test("a cross-level target with no usable transition still defends once the budget is spent", () => {
    const actor = actorWith();
    addStairs({x: 500, y: 1000, levels: ["lower"]});
    const enemy = crossLevelEnemy("Upstairs", 30, {levelId: null, vertical: 50});
    const snap = {...makeSnapshot(actor, [enemy], {selfToken: null}), selfLevelId: "lower"};
    const plan = decide(actor, snap, {...crossLevelContext(), budgetFeet: 0});
    assert.equal(plan.type, "filler"); // nothing achievable this turn
    assert.equal(plan.actionId, "defend");
  });

  test("elevation-only difference (both tokens level-less) approaches and climbs instead of defending", () => {
    // Live stalemate: hovering fliers 20ft up on an elevation-banded scene where
    // no token carries a level id. sameLevel false from the elevation delta alone
    // must NOT trigger the level-transition hunt — nothing can reach, so the old
    // gate dead-ended both sides into "Defend Self" forever.
    const actor = actorWith();
    const enemy = enemyAt("Hovering Drakeling", 30);
    enemy.levelId = null;      // both tokens level-less
    enemy.sameLevel = false;   // inflated by the 20ft elevation delta
    enemy.elevation = 20;
    enemy.verticalDeltaFt = 20;
    const snap = {...makeSnapshot(actor, [enemy], {selfToken: null}), selfLevelId: null};
    const plan = decide(actor, snap, crossLevelContext());
    assert.equal(plan.type, "move"); // not the defend filler
    assert.equal(plan.reason, "attack"); // the elevation-aware approach branch
    assert.equal(plan.desiredElevation, 20); // climbs toward the flier
  });

  test("elevation-only difference never hunts stairs even when a transition exists", () => {
    const actor = actorWith();
    addStairs({x: 500, y: 1000, levels: ["lower", "upper"]}); // exists, but no level names a side of this fight
    const enemy = enemyAt("Hovering Drakeling", 30);
    enemy.levelId = null;
    enemy.sameLevel = false;
    enemy.elevation = 20;
    enemy.verticalDeltaFt = 20;
    const snap = {...makeSnapshot(actor, [enemy], {selfToken: null}), selfLevelId: null};
    const plan = decide(actor, snap, crossLevelContext());
    assert.equal(plan.type, "move");
    assert.notEqual(plan.reason, "level"); // no stair hunt for an elevation-only gap
    assert.equal(plan.desiredElevation, 20);
  });
});

/* -------------------------------------------- */
/*  Target persistence for non-attacking actors */
/* -------------------------------------------- */

describe("decision: target persistence for non-attacking actors", () => {
  beforeEach(() => resetWorld());

  test("(b) after recordPlanTarget feeds a move plan, pickTarget returns the same target", () => {
    const combat = makeCombat([]);
    const actor = actorWith();
    const foeA = enemyAt("FoeA", 10);
    const foeB = enemyAt("FoeB", 10);
    const enemies = [foeA, foeB];
    const profile = {finishWeight: 0, distanceWeight: 0, flankWeight: 0, defendBias: 0.3};
    const memory = getMemory(combat);

    // Step 1: two equidistant, unwounded enemies — the pick is a stable tie-break.
    const first = pickTarget(enemies, profile, {memory, actorId: actor.id});
    assert.equal(first.actor.name, "FoeA");

    // The actor MOVES toward FoeB (no attack plan). The engine records the plan's
    // target through memory.recordPlanTarget — the persistence channel that used
    // to be attack-only.
    recordPlanTarget(actor, {type: "move", target: foeB});

    // Step 2: same candidate set — the recorded chase target must now win.
    const second = pickTarget(enemies, profile, {memory, actorId: actor.id});
    assert.equal(second.actor.name, "FoeB");
  });
});
