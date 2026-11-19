/**
 * Batch-1 AI behavior fixes (github-issues.md, batch-1):
 *   1. crowded artillery that cannot kite attacks instead of defending;
 *   2. skirmisher strike-and-fade steps away without the always-refused `escape`;
 *   3. region spells avoid allies in the blast (friendly fire);
 *   4. support heals only target allies within the heal's reach;
 *   5. morale outnumbering ignores dead / incapacitated tokens.
 */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {
  makeActor, makeToken, makeCombat, makeCombatant, makeEnemyEntry, makeSpell,
  installMockSpellAction, resetWorld, TOKEN_DISPOSITIONS
} from "./helpers/mock.mjs";
import {standardActions, makeSnapshot} from "./helpers/world.mjs";

import {decide} from "../scripts/decision.js";
import {maybeAutomateTurn} from "../scripts/engine.js";
import {registerMoraleHooks} from "../scripts/morale.js";
import {TUNING} from "../scripts/tuning.js";
import * as trace from "../scripts/trace.js";

const MODULE_ID = "melting-pot";
const settle = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const ctxWith = (budgetFeet) => ({budgetFeet, rejected: new Set(), memory: {buffsUsed: new Set()}});

function foe(name, {hp = [100, 100]} = {}) {
  return makeActor({name, hp, disposition: TOKEN_DISPOSITIONS.FRIENDLY}); // hostile to the default-HOSTILE actor
}

beforeEach(() => {
  resetWorld();
  trace.clear();
  game.messages.get = (id) => game.messages.find(m => m.id === id) ?? null;
});

/* -------------------------------------------- */
/*  1. Crowded artillery                         */
/* -------------------------------------------- */

describe("batch-1: crowded artillery", () => {
  const shot = {id: "shot", usage: {isAttack: true, isRanged: true, isMelee: false}, cost: {action: 3}, range: {maximum: 60}, target: {type: "single"}};

  function artillery(actions) {
    const actor = makeActor({name: "Archer", ap: [6, 6], flags: {auto: true, archetype: "artillery"}});
    actor.actions = actions;
    return actor;
  }

  test("with no movement left it shoots instead of defending", () => {
    const actor = artillery({shot, defend: standardActions().defend});
    const enemy = makeEnemyEntry(foe("Crowder"), {distance: 1});
    const plan = decide(actor, makeSnapshot(actor, [enemy]), ctxWith(0));
    assert.equal(plan.type, "attack"); // pre-fix: filler defend
    assert.equal(plan.actionId, "shot");
  });

  test("crowded and unable to kite, a melee option in reach is preferred", () => {
    const actor = artillery({shot, strike: standardActions().strike, defend: standardActions().defend});
    const enemy = makeEnemyEntry(foe("Crowder"), {distance: 1});
    const plan = decide(actor, makeSnapshot(actor, [enemy]), ctxWith(0));
    assert.equal(plan.type, "attack");
    assert.equal(plan.actionId, "strike");
  });

  test("with movement left it still kites first (unchanged)", () => {
    const actor = artillery({shot, defend: standardActions().defend});
    const enemy = makeEnemyEntry(foe("Crowder"), {distance: 1});
    const plan = decide(actor, makeSnapshot(actor, [enemy]), ctxWith(30));
    assert.equal(plan.type, "move");
    assert.equal(plan.reason, "kite");
  });

  test("a full turn actually backs away, then shoots (kite is not swallowed as in-standoff)", async () => {
    const actor = artillery({shot, defend: standardActions().defend});
    const tok = makeToken(actor, {x: 1000, y: 1000});
    const threat = foe("Crowder", {hp: [50, 50]});
    const threatTok = makeToken(threat, {x: 1040, y: 1000}); // 2 ft — deep inside half the standoff
    const combat = makeCombat([makeCombatant(actor, tok), makeCombatant(threat, threatTok)]);
    const calls = [];
    actor.useAction = async (id) => {
      calls.push(id);
      actor.resources.action.value = Math.max(actor.resources.action.value - (actor.actions[id]?.cost?.action ?? 0), 0);
      return {id: `msg-${calls.length}`};
    };
    const moves = [];
    tok.move = async (wp) => { moves.push({...wp}); tok.x = wp.x ?? tok.x; tok.y = wp.y ?? tok.y; return true; };

    await maybeAutomateTurn(combat, "combatRound");

    assert.ok(moves.length >= 1, "the kite moved the token"); // pre-fix: 0 moves, then defend
    assert.ok(Math.abs(tok.x - threatTok.x) / 20 > 2, "ended farther from the threat");
    assert.ok(calls.includes("shot"), "shot after kiting instead of only defending");
  });
});

/* -------------------------------------------- */
/*  2. Skirmisher strike-and-fade                */
/* -------------------------------------------- */

describe("batch-1: skirmisher strike-and-fade", () => {
  test("fades out of engagement after striking without attempting escape", async () => {
    const skirm = makeActor({name: "Skirm", ap: [6, 6], stride: 10, flags: {auto: true, archetype: "skirmisher"}});
    skirm.actions = standardActions();
    const skirmToken = makeToken(skirm, {x: 1000, y: 1000});
    const threat = foe("Threat", {hp: [50, 50]});
    const threatToken = makeToken(threat, {x: 1040, y: 1000}); // 2 ft — engaged, inside strike reach
    const combat = makeCombat([makeCombatant(skirm, skirmToken), makeCombatant(threat, threatToken)]);

    const calls = [];
    skirm.useAction = async (actionId) => {
      calls.push(actionId);
      const cost = skirm.actions[actionId]?.cost?.action ?? 0;
      skirm.resources.action.value = Math.max(skirm.resources.action.value - cost, 0);
      // escape models the system's restraint-only refusal
      return actionId === "escape" ? null : {id: `msg-${calls.length}`};
    };
    const moves = [];
    skirmToken.move = async (wp) => {
      moves.push({...wp});
      if ( typeof wp.x === "number" ) skirmToken.x = wp.x;
      if ( typeof wp.y === "number" ) skirmToken.y = wp.y;
      return true;
    };

    await maybeAutomateTurn(combat, "combatRound");

    assert.ok(calls.some(id => /strike/i.test(id)), "the strike landed first");
    assert.equal(calls.includes("escape"), false, "no refused escape was attempted");
    assert.ok(moves.length >= 1, "the fade moved the token");
    const after = Math.hypot(skirmToken.x - threatToken.x, skirmToken.y - threatToken.y) / 20;
    assert.ok(after > 2, `the skirmisher ended farther than it started (${after} ft)`);
  });
});

/* -------------------------------------------- */
/*  3. AOE friendly fire                         */
/* -------------------------------------------- */

describe("batch-1: AOE friendly fire", () => {
  const blast = {
    id: "blast", mpKind: "region", usage: {isAttack: true, isRanged: true, isMelee: false},
    cost: {action: 2, focus: 1}, range: {maximum: 30}, target: {type: "blast", size: 5}
  };

  function scenario({withAlly}) {
    const caster = makeActor({name: "Caster", ap: [6, 6], focus: [5, 5], flags: {auto: true, archetype: "brute"}});
    caster.actions = {...standardActions(), blast};
    makeToken(caster, {x: 1000, y: 1000});
    const a = foe("A"); const aTok = makeToken(a, {x: 1200, y: 1000}); // 10 ft
    const b = foe("B"); const bTok = makeToken(b, {x: 1240, y: 1000}); // 2 ft from A
    const enemies = [makeEnemyEntry(a, {distance: 10, token: aTok}), makeEnemyEntry(b, {distance: 12, token: bTok})];
    const allies = [];
    if ( withAlly ) {
      const friend = makeActor({name: "Friend"});
      const fTok = makeToken(friend, {x: 1220, y: 1000}); // 1 ft from A — inside the blast
      allies.push({actor: friend, tokenDocument: fTok, token: fTok, disposition: TOKEN_DISPOSITIONS.FRIENDLY,
        distanceFeet: 11, healthPct: 1, incapacitated: false, cell: {col: 11, row: 0}});
    }
    return {caster, snap: makeSnapshot(caster, enemies, {allies})};
  }

  test("casts into a clean enemy cluster", () => {
    const {caster, snap} = scenario({withAlly: false});
    const plan = decide(caster, snap, ctxWith(0));
    assert.equal(plan.actionId, "blast");
  });

  test("holds the blast when an ally stands in it", () => {
    const {caster, snap} = scenario({withAlly: true});
    const plan = decide(caster, snap, ctxWith(0));
    assert.notEqual(plan.actionId, "blast"); // pre-fix: blast
  });
});

/* -------------------------------------------- */
/*  4. Heal reach                                */
/* -------------------------------------------- */

describe("batch-1: heal reach", () => {
  function healer() {
    installMockSpellAction();
    const spells = [makeSpell({name: "Mend", rune: "life", gesture: "touch", inflection: "none",
      damage: {restoration: true}, cost: {action: 3, focus: 1}, range: {maximum: 10}, target: {type: "single"}})];
    const actor = makeActor({name: "Healer", ap: [6, 6], focus: [5, 5], spells, flags: {auto: true, archetype: "brute"}});
    actor.actions = standardActions();
    return actor;
  }
  const ally = (name, distanceFeet, healthPct) => ({
    actor: makeActor({name, hp: [Math.round(70 * healthPct), 70]}), tokenDocument: {name}, token: null,
    disposition: TOKEN_DISPOSITIONS.FRIENDLY, distanceFeet, healthPct, incapacitated: false, cell: {col: 1, row: 0}
  });

  test("heals the reachable ally over a more wounded one out of range", () => {
    const actor = healer();
    const far = ally("Far", 40, 0.1);
    const near = ally("Near", 5, 0.4);
    const enemy = makeEnemyEntry(foe("V"), {distance: 2});
    const plan = decide(actor, makeSnapshot(actor, [enemy], {allies: [far, near]}), ctxWith(0));
    assert.match(plan.actionId, /^spell\./);
    assert.equal(plan.target.actor.name, "Near"); // pre-fix: Far (then rejected)
  });

  test("with only an out-of-range ally wounded, it attacks instead", () => {
    const actor = healer();
    const far = ally("Far", 40, 0.1);
    const enemy = makeEnemyEntry(foe("V"), {distance: 2});
    const plan = decide(actor, makeSnapshot(actor, [enemy], {allies: [far]}), ctxWith(0));
    assert.equal(plan.type, "attack");
    assert.doesNotMatch(plan.actionId, /^spell\./);
  });
});

/* -------------------------------------------- */
/*  5. Morale ignores the fallen                 */
/* -------------------------------------------- */

describe("batch-1: morale outnumbering ignores the fallen", () => {
  registerMoraleHooks(); // once per test process
  let roundSeq = 0;

  async function runRound({dead}) {
    const actor = makeActor({name: "Survivor", flags: {auto: true}});
    const tok = makeToken(actor, {x: 1000, y: 1000});
    const combatants = [makeCombatant(actor, tok)];
    for ( let i = 0; i < 3; i++ ) {
      const f = foe(`Foe${i}`);
      if ( dead ) f.system.isDead = true;
      combatants.push(makeCombatant(f, makeToken(f, {x: 1040 + i * 20, y: 1000})));
    }
    const combat = makeCombat(combatants);
    // resetWorld() rewinds the id counter, so actor + combat ids repeat across
    // tests; morale's once-per-round guard is module-global — use a fresh round
    combat.round = ++roundSeq;
    actor.setFlag(MODULE_ID, "moraleState", {combatId: combat.id, level: 80, disposition: "steady"});
    Hooks.callAll("updateCombat", combat, {turn: 1});
    await settle(10);
    return actor.getFlag(MODULE_ID, "moraleState").level;
  }

  test("three living foes close by still shake nerve (control)", async () => {
    assert.equal(await runRound({dead: false}), 80 - TUNING.morale.outnumberPenalty);
  });

  test("three corpses close by do not count as outnumbering", async () => {
    assert.equal(await runRound({dead: true}), 80 + TUNING.morale.regenPerRound); // pre-fix: 74
  });
});
