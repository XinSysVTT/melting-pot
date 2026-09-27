/** Tests for the decision engine: action selection, support casting, morale branches. */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeSpell, makeEnemyEntry, makeToken, resetWorld, TOKEN_DISPOSITIONS} from "./helpers/mock.mjs";
import {standardActions, makeSnapshot} from "./helpers/world.mjs";

import {decide} from "../scripts/decision.js";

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
