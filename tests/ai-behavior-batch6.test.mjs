/**
 * Batch 6–8 tests (GitHub issues #26–#35):
 *   #26 unlinked token sheet edits write to app.actor, single field only;
 *   #27 isLethalBlow does not sum multi-target AOE rolls onto one victim;
 *   #28 panel focus check (guarded in ui.js);
 *   #29 dialogue ordering: routing barks "rout" (not "engage"), heal & defend wired;
 *   #30 module.json and package.json aligned at 0.19.0 / Crucible 0.11.3;
 *   #31 M15 taxonomy & talent-driven archetype inference;
 *   #32 M14 summon spell execution (gated by SETTINGS.SUMMONS, once per combat);
 *   #33 M19 proactive escape when restrained + Crucible 0.11.x reactions;
 *   #34 M18 door-aware BFS + post-attack cover repositioning;
 *   #35 M16 group actor automation.
 */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {
  makeActor, makeToken, makeCombat, makeCombatant, makeEnemyEntry, makeSpell,
  installMockSpellAction, resetWorld, setSetting, canvasState, TOKEN_DISPOSITIONS
} from "./helpers/mock.mjs";
import {standardActions, makeSnapshot} from "./helpers/world.mjs";

import * as compat from "../scripts/compat.js";
import {decide} from "../scripts/decision.js";
import {isLethalBlow} from "../scripts/executor.js";
import {inferArchetypeDetailed} from "../scripts/archetypes.js";
import {approachStep, coverCell} from "../scripts/movement.js";
import {maybeAutomateTurn} from "../scripts/engine.js";
import {registerReactionHooks} from "../scripts/reaction.js";

const MODULE_ID = "melting-pot";
const settle = (ms) => new Promise(r => setTimeout(r, ms));
const ctx = (budgetFeet = 0, extra = {}) => ({budgetFeet, rejected: new Set(), memory: {buffsUsed: new Set()}, ...extra});
const foe = (name, opts = {}) => makeActor({name, disposition: TOKEN_DISPOSITIONS.FRIENDLY, ...opts});
const friend = (name, opts = {}) => makeActor({name, ...opts});

registerReactionHooks();

beforeEach(() => {
  resetWorld();
  canvas.walls = {placeables: []};
  game.messages.get = (id) => game.messages.find(m => m.id === id) ?? null;
});

/* -------------------------------------------- */
/*  #27 Multi-target AOE isLethalBlow            */
/* -------------------------------------------- */

describe("#27 isLethalBlow multi-target AOE", () => {
  test("does not sum damage across separate untagged AOE rolls onto one victim", () => {
    const actor = makeActor({name: "Hero", hp: [25, 70]});
    // 3 victims in a blast each took 10 damage — total 30 would false-positive if summed
    const aoeFlags = {crucible: {action: {target: {type: "blast"}}}};
    const msg = {flags: aoeFlags, rolls: [{data: {damage: {total: 10}}}, {data: {damage: {total: 10}}}, {data: {damage: {total: 10}}}]};
    assert.equal(isLethalBlow(msg, {actor}), false);
    // If one roll IS >= 25, still flags lethal
    const lethalMsg = {flags: aoeFlags, rolls: [{data: {damage: {total: 10}}}, {data: {damage: {total: 25}}}]};
    assert.equal(isLethalBlow(lethalMsg, {actor}), true);
  });

  test("target-scoped rolls match only the target's own damage", () => {
    const a = makeActor({name: "VictimA", hp: [20, 70]});
    const b = makeActor({name: "VictimB", hp: [20, 70]});
    const msg = {rolls: [
      {data: {targetId: a.id, damage: {total: 8}}},
      {data: {targetId: b.id, damage: {total: 25}}}
    ]};
    assert.equal(isLethalBlow(msg, {actor: a}), false);
    assert.equal(isLethalBlow(msg, {actor: b}), true);
  });
});

/* -------------------------------------------- */
/*  #29 Dialogue ordering                        */
/* -------------------------------------------- */

describe("#29 dialogue ordering for routing combatants", () => {
  test("routing combatant barks a rout line at turn start, never engage", async () => {
    setSetting("intent", false);
    setSetting("dialogue", true);
    setSetting("dialogueFreq", 100);
    const spoken = [];
    const origSay = canvas.hud.bubbles.say;
    canvas.hud.bubbles.say = (_p, text) => spoken.push(text);
    const origRand = Math.random;
    Math.random = () => 0; // deterministic roll
    try {
      const router = friend("Router", {hp: [10, 70], ap: [6, 6], flags: {auto: true}});
      router.actions = standardActions();
      const rTok = makeToken(router, {x: 1000, y: 1000});
      rTok.move = async (wp) => { rTok.x = wp.x ?? rTok.x; rTok.y = wp.y ?? rTok.y; return true; };
      const threat = foe("Threat");
      const combat = makeCombat([makeCombatant(router, rTok), makeCombatant(threat, makeToken(threat, {x: 1040, y: 1000}))]);
      router.setFlag(MODULE_ID, "moraleState", {combatId: combat.id, level: 5, disposition: "routing"});
      await maybeAutomateTurn(combat, "combatRound");
      assert.ok(spoken.includes("Run! RUN!"), `expected rout line, got ${JSON.stringify(spoken)}`);
      assert.ok(!spoken.includes("You're mine!"), "must not bark engage while routing");
    } finally {
      canvas.hud.bubbles.say = origSay;
      Math.random = origRand;
    }
  });
});

/* -------------------------------------------- */
/*  #30 Manifest version alignment               */
/* -------------------------------------------- */

describe("#30 manifest version & Crucible 0.11.3 alignment", () => {
  test("module.json and package.json match 0.19.0 and Crucible 0.11.3", () => {
    const mod = JSON.parse(readFileSync(new URL("../module.json", import.meta.url), "utf8"));
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    assert.equal(mod.version, "0.19.0");
    assert.equal(pkg.version, "0.19.0");
    assert.equal(mod.compatibility.verified, "14.370");
    assert.equal(mod.relationships.systems[0].compatibility.verified, "0.11.3");
  });
});

/* -------------------------------------------- */
/*  #31 M15 Taxonomy & talent inference          */
/* -------------------------------------------- */

describe("#31 M15 taxonomy and talent-driven archetype inference", () => {
  test("infers guardian from Crucible archetype/taxonomy details", () => {
    const a = friend("Bulwark");
    a.system.details = {archetype: "Guardian", taxonomy: {name: "Construct"}};
    const d = inferArchetypeDetailed(a, []);
    assert.equal(d.id, "guardian");
    assert.ok(d.confidence >= 0.8);
  });

  test("infers skirmisher from adversary talents like Ambusher", () => {
    const a = friend("Shadow");
    a.items = [{type: "talent", name: "Ambusher"}];
    const d = inferArchetypeDetailed(a, []);
    assert.equal(d.id, "skirmisher");
    assert.ok(d.reasons.some(r => r.key === "PANEL.Infer.Talent"));
  });
});

/* -------------------------------------------- */
/*  #32 M14 Summon spell execution               */
/* -------------------------------------------- */

describe("#32 M14 summon spell execution", () => {
  function summoner() {
    installMockSpellAction();
    const sum = makeSpell({name: "Conjure Imp", rune: "void", gesture: "conjure", inflection: "none",
      cost: {action: 3, focus: 1}, target: {type: "summon"}});
    const a = friend("Warlock", {ap: [6, 6], focus: [5, 5], spells: [sum], flags: {auto: true, archetype: "brute"}});
    a.actions = standardActions();
    return a;
  }

  test("casts summon spell once per combat when SETTINGS.SUMMONS is enabled", () => {
    setSetting("summons", true);
    const a = summoner();
    const enemy = makeEnemyEntry(foe("Hero"), {distance: 10});
    const mem = {buffsUsed: new Set()};
    const first = decide(a, makeSnapshot(a, [enemy]), ctx(0, {memory: mem}));
    assert.equal(first.isSummon, true);
    assert.match(first.actionId, /^spell\./);
    // Once recorded as spent, it does not cast again
    mem.buffsUsed.add(`${compat.actorKey(a)}:${first.actionId}`);
    const second = decide(a, makeSnapshot(a, [enemy]), ctx(0, {memory: mem}));
    assert.notEqual(second.isSummon, true);
  });

  test("respects SETTINGS.SUMMONS = false", () => {
    setSetting("summons", false);
    const a = summoner();
    const enemy = makeEnemyEntry(foe("Hero"), {distance: 2});
    const plan = decide(a, makeSnapshot(a, [enemy]), ctx(0));
    assert.notEqual(plan.isSummon, true);
  });
});

/* -------------------------------------------- */
/*  #33 M19 Proactive escape & 0.11.x reactions  */
/* -------------------------------------------- */

describe("#33 M19 restrained escape & Crucible 0.11.x reactions", () => {
  test("a restrained steady combatant attempts escape before plain attacking", () => {
    const a = friend("Trapped", {ap: [6, 6], conditions: ["restrained"], flags: {auto: true, archetype: "brute"}});
    a.effects = [{statuses: new Set(["restrained"]), system: {dc: 14}}];
    a.actions = standardActions();
    const plan = decide(a, makeSnapshot(a, [makeEnemyEntry(foe("Foe"), {distance: 2})]), ctx(0));
    assert.equal(plan.type, "attack");
    assert.equal(plan.actionId, "escape");
  });

  test("spellcatch and gallowsHumor trigger on Crucible action chat messages", async () => {
    setSetting("enable", true);
    const mage = foe("EnemyMage");
    const mageTok = makeToken(mage, {x: 1200, y: 1000});
    const catcher = friend("Catcher", {ap: [6, 6], flags: {auto: true}});
    catcher.actions = {spellcatch: {id: "spellcatch", cost: {action: 0}, usage: {}}};
    const catcherTok = makeToken(catcher, {x: 1000, y: 1000});
    const used = [];
    catcher.useAction = async (id) => { used.push(id); return {id: "m1"}; };

    const jester = friend("Jester", {ap: [6, 6], flags: {auto: true}});
    jester.actions = {gallowsHumor: {id: "gallowsHumor", cost: {action: 0}, usage: {}}};
    const jesterTok = makeToken(jester, {x: 1040, y: 1000});
    jester.useAction = async (id) => { used.push(id); return {id: "m2"}; };

    const combat = makeCombat([
      makeCombatant(mage, mageTok),
      makeCombatant(catcher, catcherTok),
      makeCombatant(jester, jesterTok)
    ]);
    game.combat = combat;

    // 1. Hostile spell targeting Catcher → spellcatch
    Hooks.callAll("createChatMessage", {
      speaker: {token: mageTok.id, actor: mage.id},
      flags: {crucible: {action: {id: "spell.fire.bolt.none", targets: [catcherTok.id]}}},
      rolls: []
    });
    // 2. Friendly ally crit fail → gallowsHumor
    Hooks.callAll("createChatMessage", {
      speaker: {token: catcherTok.id, actor: catcher.id},
      flags: {crucible: {action: {id: "strike"}}},
      rolls: [{isCriticalFailure: true}]
    });
    await settle(25);
    assert.ok(used.includes("spellcatch"), `expected spellcatch, got ${JSON.stringify(used)}`);
    assert.ok(used.includes("gallowsHumor"), `expected gallowsHumor, got ${JSON.stringify(used)}`);
  });
});

/* -------------------------------------------- */
/*  #34 M18 Doors & post-attack cover            */
/* -------------------------------------------- */

describe("#34 M18 door-aware BFS & coverCell", () => {
  test("BFS crosses an unlocked closed door (ds=0, door=1) but stops at a locked door (ds=2)", () => {
    const walker = friend("Walker");
    const tok = makeToken(walker, {x: 1000, y: 1000}); // cell 50,50
    // Wall along x=1060 blocking movement
    tok.object.checkCollision = (dest, {origin} = {}) => {
      if ( !origin ) return false;
      return (origin.x < 1060) !== (dest.x < 1060);
    };
    // Unlocked closed door at x=1060
    const unlockedDoor = {door: 1, ds: 0, c: [1060, 960, 1060, 1060], update: async () => {}};
    canvas.walls = {placeables: [{document: unlockedDoor}]};
    const openStep = approachStep({col: 50, row: 50}, {col: 54, row: 50}, 4, tok, null);
    assert.equal(openStep.reached, true);

    // Locked door (ds=2) must NOT be crossed
    unlockedDoor.ds = 2;
    const lockedStep = approachStep({col: 50, row: 50}, {col: 54, row: 50}, 4, tok, null);
    assert.equal(lockedStep.reached, false);
  });

  test("coverCell finds a nearby cell that breaks sight to the threat", () => {
    const archer = friend("Archer");
    const aTok = makeToken(archer, {x: 1000, y: 1000}); // cell 50,50
    const threat = foe("Threat");
    const tTok = makeToken(threat, {x: 1400, y: 1000});
    // Sight is blocked from any cell with y <= 980 (row <= 48)
    aTok.object.checkCollision = (_dest, {origin, type} = {}) => (type === "sight") && origin && (origin.y <= 980);
    const cell = coverCell({col: 50, row: 50}, tTok, aTok, 10);
    assert.ok(cell, "found a cover cell");
    assert.ok(cell.row <= 48);
  });
});

/* -------------------------------------------- */
/*  #35 M16 Group actor automation               */
/* -------------------------------------------- */

describe("#35 M16 group actor automation", () => {
  test("automates each living member of an opted-in group combatant", async () => {
    setSetting("enable", true);
    const m1 = friend("Goblin A", {ap: [6, 6], flags: {auto: true, archetype: "brute"}});
    const m2 = friend("Goblin B", {ap: [6, 6], flags: {auto: true, archetype: "brute"}});
    m1.actions = standardActions(); m2.actions = standardActions();
    const t1 = makeToken(m1, {x: 1000, y: 1000});
    const t2 = makeToken(m2, {x: 1000, y: 1040});
    const hero = foe("Hero", {hp: [100, 100]});
    const hTok = makeToken(hero, {x: 1040, y: 1000}); // in melee reach of both
    const acted = [];
    for ( const m of [m1, m2] ) {
      m.useAction = async (id) => {
        acted.push(`${m.name}:${id}`);
        m.resources.action.value = 0;
        return {id: "msg"};
      };
    }
    const group = makeActor({name: "Goblin Pack", type: "group", flags: {auto: true}});
    group.system.actors = new Set([m1, m2]);
    // Group itself is the combatant (members without their own combatant entry act on the group's turn)
    const combat = makeCombat([
      makeCombatant(group, null),
      makeCombatant(hero, hTok)
    ]);
    await maybeAutomateTurn(combat, "combatRound");
    assert.ok(acted.some(a => a.startsWith("Goblin A:")), `Goblin A acted: ${JSON.stringify(acted)}`);
    assert.ok(acted.some(a => a.startsWith("Goblin B:")), `Goblin B acted: ${JSON.stringify(acted)}`);
  });

  test("skips group members owned by an active player", async () => {
    setSetting("enable", true);
    const pc = friend("PlayerChar", {ap: [6, 6], flags: {auto: true, archetype: "brute"}});
    pc.actions = standardActions();
    pc.testUserPermission = (u, lvl) => u.id === "player1" && lvl === "OWNER";
    makeToken(pc, {x: 1000, y: 1000});
    const hero = foe("Enemy", {hp: [100, 100]});
    const hTok = makeToken(hero, {x: 1040, y: 1000});
    let acted = false;
    pc.useAction = async () => { acted = true; return {id: "msg"}; };
    game.users = [{id: "player1", active: true, isGM: false}];
    const group = makeActor({name: "Party", type: "group", flags: {auto: true}});
    group.system.actors = new Set([pc]);
    const combat = makeCombat([makeCombatant(group, null), makeCombatant(hero, hTok)]);
    await maybeAutomateTurn(combat, "combatRound");
    assert.equal(acted, false, "must not automate an active player's character inside a group");
  });
});
