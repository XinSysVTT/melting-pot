/**
 * Batch-5 audit fixes (github issues #16–#24):
 *   #16 unlinked tokens sharing actor.id do not collide across attribution, morale, memory, undo;
 *   #17 Crucible wounds count UP on damage (onPoolLoss) and DOWN on healing (onPoolGain);
 *   #18 engagement reach is 1 grid unit edge-to-edge (not movement.engagement flanking count);
 *   #19 killAssessment honors reserve pools (health + remaining wounds);
 *   #20 caster-centered AOE (pulse/aura) checks around self; target-centered blasts check self-damage;
 *   #21 EV attack selection skips 0-expected-damage attacks (invulnerable / fully resisted);
 *   #22 perception honors token.canDetect() for stealth;
 *   #23 chargeHold is not burned when defend is rejected;
 *   #24 spellActions and transition BFS are cached per step/round.
 */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {
  makeActor, makeToken, makeCombat, makeCombatant, makeEnemyEntry, makeSpell,
  installMockSpellAction, resetWorld, canvasState, TOKEN_DISPOSITIONS
} from "./helpers/mock.mjs";
import {standardActions, makeSnapshot} from "./helpers/world.mjs";

import * as compat from "../scripts/compat.js";
import {decide} from "../scripts/decision.js";
import {pickTarget, killAssessment} from "../scripts/targeting.js";
import {snapshot} from "../scripts/perception.js";
import {registerAttributionHooks, onPoolLoss, onPoolGain} from "../scripts/attribution.js";
import {captureBlockState, restoreBlockState} from "../scripts/snapshot.js";
import {getMemory, recordPlanTarget} from "../scripts/memory.js";
import {maybeAutomateTurn} from "../scripts/engine.js";

const MODULE_ID = "melting-pot";
const ctx = (budgetFeet = 0, extra = {}) => ({budgetFeet, rejected: new Set(), memory: {buffsUsed: new Set()}, ...extra});
const foe = (name, opts = {}) => makeActor({name, disposition: TOKEN_DISPOSITIONS.FRIENDLY, ...opts});
const friend = (name, opts = {}) => makeActor({name, ...opts});

registerAttributionHooks();

beforeEach(() => {
  resetWorld();
  game.messages.get = (id) => game.messages.find(m => m.id === id) ?? null;
});

/* -------------------------------------------- */
/*  #16 Unlinked token identity & undo           */
/* -------------------------------------------- */

describe("#16 unlinked tokens sharing actor.id", () => {
  test("actorKey distinguishes unlinked tokens with the same actor.id via uuid", () => {
    const g1 = friend("Goblin 1", {hp: [30, 30]});
    const g2 = friend("Goblin 2", {hp: [30, 30]});
    g2.id = g1.id; // same world NPC actor id
    g1.uuid = "Scene.s1.Token.t1.Actor." + g1.id;
    g2.uuid = "Scene.s1.Token.t2.Actor." + g2.id;
    assert.notEqual(compat.actorKey(g1), compat.actorKey(g2));
  });

  test("attribution keeps separate HP baselines for two unlinked tokens sharing actor.id", () => {
    const g1 = friend("Goblin 1", {hp: [30, 30]});
    const g2 = friend("Goblin 2", {hp: [30, 30]});
    g2.id = g1.id;
    g1.uuid = "Scene.s1.Token.t1.Actor." + g1.id;
    g2.uuid = "Scene.s1.Token.t2.Actor." + g2.id;
    const combat = makeCombat([makeCombatant(g1, makeToken(g1)), makeCombatant(g2, makeToken(g2))]);
    const losses = [];
    onPoolLoss((a, lost) => losses.push([a.name, lost]));
    Hooks.callAll("combatStart", combat);

    g1.resources.health.value = 15;
    Hooks.callAll("updateActor", g1, {system: {resources: {health: {value: 15}}}});
    g2.resources.health.value = 20;
    Hooks.callAll("updateActor", g2, {system: {resources: {health: {value: 20}}}});
    // Pre-#16: g2 compared 20 against g1's 15 and reported +5 healing instead of -10 damage
    assert.deepEqual(losses, [["Goblin 1", 15], ["Goblin 2", 10]]);
  });

  test("memory keeps separate lastTargets for two unlinked tokens sharing actor.id", () => {
    const g1 = friend("Goblin 1"); const g2 = friend("Goblin 2");
    g2.id = g1.id;
    g1.uuid = "Scene.s1.Token.t1.Actor." + g1.id;
    g2.uuid = "Scene.s1.Token.t2.Actor." + g2.id;
    const f1 = foe("Hero A"); const f2 = foe("Hero B");
    const combat = makeCombat([]);
    const mem = getMemory(combat);
    recordPlanTarget(g1, {type: "attack", target: makeEnemyEntry(f1)}, mem);
    recordPlanTarget(g2, {type: "attack", target: makeEnemyEntry(f2)}, mem);
    assert.equal(mem.lastTargets.get(compat.actorKey(g1)), compat.actorKey(f1));
    assert.equal(mem.lastTargets.get(compat.actorKey(g2)), compat.actorKey(f2));
  });

  test("undo restores unlinked token actors directly and preserves elevation", async () => {
    const g1 = friend("Goblin 1", {hp: [30, 30]});
    const tok1 = makeToken(g1, {x: 1000, y: 1000});
    tok1.actorLink = false;
    tok1.elevation = 20;
    const actorUpdates = [];
    g1.update = async (data) => { actorUpdates.push(data); };
    const tokenUpdates = [];
    const scene = {
      id: "scene-1",
      tokens: new Map([[tok1.id, tok1]]),
      updateEmbeddedDocuments: async (_type, docs) => { tokenUpdates.push(...docs); }
    };
    const combat = makeCombat([makeCombatant(g1, tok1)]);
    combat.scene = scene;
    globalThis.Actor = {updateDocuments: async () => { throw new Error("must not call Actor.updateDocuments for unlinked tokens"); }};

    captureBlockState(combat);
    tok1.x = 1200; tok1.elevation = 0; g1.resources.health.value = 5;
    await restoreBlockState(combat);

    assert.equal(tokenUpdates.length, 1);
    assert.equal(tokenUpdates[0].elevation, 20);
    assert.equal(actorUpdates.length, 1);
    assert.equal(actorUpdates[0]["system.resources.health.value"], 30);
  });

  test("regionThreats discovers active spell regions on a second unlinked token sharing actor.id", () => {
    const s1 = friend("Shaman 1"); const s2 = friend("Shaman 2");
    s2.id = s1.id;
    s1.uuid = `Scene.s1.Token.t1.Actor.${s1.id}`;
    s2.uuid = `Scene.s1.Token.t2.Actor.${s2.id}`;
    s2.effects = [{name: "Wall of Fire", system: {regions: ["Region.fire1"]}}];
    makeToken(s1, {x: 1000, y: 1000});
    makeToken(s2, {x: 1100, y: 1000});
    canvasState.scene.regions = [{uuid: "Region.fire1", name: "Fire", shapes: [{type: "circle", x: 1100, y: 1000, radius: 60}], behaviors: []}];
    const threats = compat.regionThreats();
    assert.equal(threats.length, 1);
    assert.equal(threats[0].uuid, "Region.fire1");
  });
});

/* -------------------------------------------- */
/*  #17 Crucible wounds direction                */
/* -------------------------------------------- */

describe("#17 wounds direction in attribution", () => {
  test("increasing wounds fires onPoolLoss; decreasing wounds fires onPoolGain", () => {
    const hero = makeActor({name: "Hero", hp: [70, 70], wounds: [0, 10]});
    const combat = makeCombat([{actor: hero}]);
    const losses = [];
    const gains = [];
    onPoolLoss((a, n) => { if ( a === hero ) losses.push(n); });
    onPoolGain((a, n) => { if ( a === hero ) gains.push(n); });
    Hooks.callAll("combatStart", combat);

    hero.resources.wounds.value = 3; // took 3 wounds
    Hooks.callAll("updateActor", hero, {system: {resources: {wounds: {value: 3}}}});
    hero.resources.wounds.value = 1; // healed 2 wounds
    Hooks.callAll("updateActor", hero, {system: {resources: {wounds: {value: 1}}}});

    assert.deepEqual(losses, [3]);
    assert.deepEqual(gains, [2]);
  });
});

/* -------------------------------------------- */
/*  #18 Engagement reach                         */
/* -------------------------------------------- */

describe("#18 engagement reach is 1 grid unit edge-to-edge", () => {
  test("engagementReachFeet ignores movement.engagement flanking capacity", () => {
    assert.equal(compat.engagementReachFeet(), Math.max(canvasState.distance, 1));
  });

  test("skirmisher with flanking capacity 1 still fades from an adjacent foe", async () => {
    const skirm = friend("Skirm", {ap: [6, 6], stride: 10, engagement: 1, flags: {auto: true, archetype: "skirmisher"}});
    skirm.actions = standardActions();
    const skirmTok = makeToken(skirm, {x: 1000, y: 1000});
    const threat = foe("Threat", {hp: [50, 50]});
    const threatTok = makeToken(threat, {x: 1040, y: 1000}); // 2 ft centers = 1 ft edge-to-edge
    const combat = makeCombat([makeCombatant(skirm, skirmTok), makeCombatant(threat, threatTok)]);
    skirm.useAction = async (id) => {
      skirm.resources.action.value = Math.max(skirm.resources.action.value - (skirm.actions[id]?.cost?.action ?? 0), 0);
      return {id: "msg-1"};
    };
    const moves = [];
    skirmTok.move = async (wp) => { moves.push(wp); skirmTok.x = wp.x ?? skirmTok.x; skirmTok.y = wp.y ?? skirmTok.y; return true; };

    await maybeAutomateTurn(combat, "combatRound");
    assert.ok(moves.length >= 1, "skirmisher faded despite movement.engagement === 1");
  });
});

/* -------------------------------------------- */
/*  #19 Reserve-pool killAssessment              */
/* -------------------------------------------- */

describe("#19 killAssessment honors reserve pools", () => {
  test("a hero at low health with full wounds is NOT a 1-hit kill shot", () => {
    const strike = {id: "s", usage: {isAttack: true, isMelee: true, bonuses: {ability: 4, skill: 4}}, cost: {action: 2}, range: {maximum: 3}, damage: {base: 6}};
    const hero = foe("Hero", {hp: [4, 40], wounds: [0, 30]}); // 4 health + 30 wounds = 34 total vitality
    hero.defenses = {physical: {total: 10}};
    const k = killAssessment(makeEnemyEntry(hero, {distance: 2}), [strike], 2);
    assert.equal(k.remaining, 34);
    assert.ok(k.potential < k.remaining, "single strike cannot drop 34 remaining vitality");
  });
});

/* -------------------------------------------- */
/*  #20 Caster-centered AOE & self-blast         */
/* -------------------------------------------- */

describe("#20 caster-centered AOE and self-damage check", () => {
  test("a pulse centered on caster checks enemies/allies around caster, not target", () => {
    const pulse = {
      id: "pulse", mpKind: "region", usage: {isAttack: true, isRanged: true, isMelee: false},
      cost: {action: 2, focus: 1}, range: {maximum: 30}, target: {type: "pulse", size: 5}
    };
    const caster = friend("Caster", {ap: [6, 6], focus: [5, 5], flags: {auto: true, archetype: "brute"}});
    caster.actions = {pulse, defend: standardActions().defend};
    const cTok = makeToken(caster, {x: 1000, y: 1000});
    const a = foe("A"); const aTok = makeToken(a, {x: 1040, y: 1000}); // 2 ft from caster
    const b = foe("B"); const bTok = makeToken(b, {x: 1060, y: 1000}); // 3 ft from caster
    const ally = friend("Buddy"); const allyTok = makeToken(ally, {x: 980, y: 1000}); // 1 ft from caster
    const enemies = [makeEnemyEntry(a, {distance: 2, token: aTok}), makeEnemyEntry(b, {distance: 3, token: bTok})];
    const allies = [{actor: ally, tokenDocument: allyTok, token: allyTok, disposition: TOKEN_DISPOSITIONS.FRIENDLY,
      distanceFeet: 1, healthPct: 1, incapacitated: false, cell: {col: 49, row: 50}}];

    const clean = decide(caster, makeSnapshot(caster, enemies, {allies: []}), ctx(0));
    assert.equal(clean.actionId, "pulse");
    const withAlly = decide(caster, makeSnapshot(caster, enemies, {allies}), ctx(0));
    assert.notEqual(withAlly.actionId, "pulse");
  });

  test("a target-centered blast is skipped if caster stands inside its own blast radius", () => {
    const blast = {
      id: "blast", mpKind: "region", usage: {isAttack: true, isRanged: true, isMelee: false},
      cost: {action: 2, focus: 1}, range: {maximum: 30}, target: {type: "blast", size: 5}
    };
    const caster = friend("Caster", {ap: [6, 6], focus: [5, 5], flags: {auto: true, archetype: "brute"}});
    caster.actions = {blast, defend: standardActions().defend};
    makeToken(caster, {x: 1000, y: 1000});
    const a = foe("A"); const aTok = makeToken(a, {x: 1040, y: 1000}); // 2 ft away (inside radius 5)
    const b = foe("B"); const bTok = makeToken(b, {x: 1060, y: 1000});
    const enemies = [makeEnemyEntry(a, {distance: 2, token: aTok}), makeEnemyEntry(b, {distance: 3, token: bTok})];
    const plan = decide(caster, makeSnapshot(caster, enemies), ctx(0));
    assert.notEqual(plan.actionId, "blast");
  });

  test("directional cone/ray spells are NOT blocked by caster self-damage check", () => {
    const cone = {
      id: "cone", mpKind: "region", usage: {isAttack: true, isRanged: true, isMelee: false},
      cost: {action: 2, focus: 1}, range: {maximum: 15}, target: {type: "cone", size: 15}
    };
    const caster = friend("Mage", {ap: [6, 6], focus: [5, 5], flags: {auto: true, archetype: "brute"}});
    caster.actions = {cone, defend: standardActions().defend};
    makeToken(caster, {x: 1000, y: 1000});
    const a = foe("A"); const aTok = makeToken(a, {x: 1200, y: 1000}); // 10 ft
    const b = foe("B"); const bTok = makeToken(b, {x: 1220, y: 1000}); // 11 ft
    const enemies = [makeEnemyEntry(a, {distance: 10, token: aTok}), makeEnemyEntry(b, {distance: 11, token: bTok})];
    const plan = decide(caster, makeSnapshot(caster, enemies), ctx(0));
    assert.equal(plan.actionId, "cone");
  });
});

/* -------------------------------------------- */
/*  #21 Zero-EV attack skip                      */
/* -------------------------------------------- */

describe("#21 zero-EV attacks are skipped", () => {
  test("does not waste AP swinging at or advancing into an invulnerable target, and prefers a harmable foe", () => {
    const strike = {id: "strike", usage: {isAttack: true, isMelee: true, isRanged: false, bonuses: {ability: 2}}, cost: {action: 2}, range: {maximum: 3}, damage: {base: 6, type: "slashing"}};
    const actor = friend("Fighter", {ap: [6, 6], flags: {auto: true, archetype: "brute"}});
    actor.actions = {strike, defend: standardActions().defend};
    const inv = foe("Ghost");
    inv.defenses = {physical: {total: 12}};
    inv.statuses.add("invulnerable");
    // Solo invulnerable target even with movement budget: defends instead of advancing
    const solo = decide(actor, makeSnapshot(actor, [makeEnemyEntry(inv, {distance: 10})]), ctx(30));
    assert.equal(solo.type, "filler");
    assert.equal(solo.actionId, "defend");
    // With a harmable enemy farther away: picks the harmable enemy
    const bandit = foe("Bandit");
    bandit.defenses = {physical: {total: 12}};
    const mixed = decide(actor, makeSnapshot(actor, [makeEnemyEntry(inv, {distance: 2}), makeEnemyEntry(bandit, {distance: 20})]), ctx(30));
    assert.equal(mixed.type, "move");
    assert.equal(mixed.target.actor.name, "Bandit");
  });
});

/* -------------------------------------------- */
/*  #22 Stealth perception via canDetect         */
/* -------------------------------------------- */

describe("#22 perception honors token.canDetect()", () => {
  test("undetected hostile goes to snap.hidden, while stealthed friendly ally stays in snap.allies", () => {
    const hunter = friend("Hunter");
    const hunterTok = makeToken(hunter, {x: 1000, y: 1000});
    const rogue = foe("Rogue");
    const rogueTok = makeToken(rogue, {x: 1100, y: 1000, hidden: false});
    const ally = friend("StealthAlly");
    const allyTok = makeToken(ally, {x: 1040, y: 1000, hidden: false});
    hunterTok.object.canDetect = (placeable) => {
      const id = (placeable.document ?? placeable).id;
      return (id !== rogueTok.id) && (id !== allyTok.id);
    };

    const snap = snapshot(hunter, hunterTok);
    assert.equal(snap.enemies.length, 0);
    assert.equal(snap.hidden.length, 1);
    assert.equal(snap.hidden[0].actor.name, "Rogue");
    assert.equal(snap.allies.length, 1);
    assert.equal(snap.allies[0].actor.name, "StealthAlly");
  });
});

/* -------------------------------------------- */
/*  #23 chargeHold not burned on rejected defend */
/* -------------------------------------------- */

describe("#23 chargeHold waits for successful defend", () => {
  test("decide() flags chargeHold without mutating memory", () => {
    const actor = friend("Charger", {ap: [6, 6], flags: {auto: true, archetype: "brute"}});
    actor.actions = standardActions();
    makeToken(actor, {x: 1000, y: 1000});
    const target = foe("Target"); const targetTok = makeToken(target, {x: 2000, y: 1000});
    const laggard = friend("Laggard"); const lagTok = makeToken(laggard, {x: 600, y: 1000});
    const snap = makeSnapshot(actor, [makeEnemyEntry(target, {distance: 50, token: targetTok})],
      {allies: [{actor: laggard, tokenDocument: lagTok, token: lagTok, disposition: TOKEN_DISPOSITIONS.FRIENDLY,
        distanceFeet: 20, healthPct: 1, incapacitated: false, cell: {col: 30, row: 50}}]});
    const c = ctx(20);
    const plan = decide(actor, snap, c);
    assert.equal(plan.type, "filler");
    assert.equal(plan.chargeHold, true);
    assert.equal(c.memory.chargeHolds, undefined);
  });
});
