/**
 * Regression tests for Batch 2 fixes:
 *   #39 isLethalBlow() string roll.data.target, flags.crucible.targets, healing/morale skip
 *   #40 sheet.js partial re-render nav link restoration + group sheet support (source/logic check)
 *   #41 snapshot.js resources.morale restore + non-combat Combat subtypes (exploration/social)
 *   #43 hasSnapshot(null) undo safety, deleteCombat clearSnapshot, AUTOCYCLE post-delay guard, zombie abort
 *   #44 evaluateCombatEnd() group expansion, unlinked synthetic token group members, group snapshot
 */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {
  makeActor, makeToken, makeCombat, makeCombatant,
  resetWorld, setSetting, canvasState, TOKEN_DISPOSITIONS
} from "./helpers/mock.mjs";
import {standardActions} from "./helpers/world.mjs";

import {isLethalBlow} from "../scripts/executor.js";
import {captureBlockState, hasSnapshot, restoreBlockState, clearSnapshot} from "../scripts/snapshot.js";
import {evaluateCombatEnd, maybeAutomateTurn, registerEngineHooks} from "../scripts/engine.js";

const foe = (name, opts = {}) => makeActor({name, disposition: TOKEN_DISPOSITIONS.FRIENDLY, ...opts});
const friend = (name, opts = {}) => makeActor({name, ...opts});

registerEngineHooks();

beforeEach(() => {
  resetWorld();
  clearSnapshot();
  game.paused = false;
  setSetting("enable", true);
  setSetting("turnDelay", 0);
  setSetting("turnTimeout", 30000);
  setSetting("autocycle", false);
});

/* -------------------------------------------- */
/*  #39 isLethalBlow Crucible 0.11.3 payloads   */
/* -------------------------------------------- */

describe("#39 isLethalBlow Crucible 0.11.3 payload compatibility", () => {
  test("scopes per-target rolls when roll.data.target is a UUID string", () => {
    const a = makeActor({name: "VictimA", hp: [20, 70]});
    const b = makeActor({name: "VictimB", hp: [20, 70]});
    a.uuid = `Actor.${a.id}`;
    b.uuid = `Actor.${b.id}`;
    const msg = {
      rolls: [
        {data: {target: a.uuid, damage: {total: 8, resource: "health"}}},
        {data: {target: b.uuid, damage: {total: 25, resource: "health"}}}
      ]
    };
    assert.equal(isLethalBlow(msg, {actor: a}), false);
    assert.equal(isLethalBlow(msg, {actor: b}), true);
  });

  test("reads multi-target count from flags.crucible.targets (not actionFlag.targets)", () => {
    const a = makeActor({name: "VictimA", hp: [25, 70]});
    const msg = {
      flags: {crucible: {action: {id: "cleave"}, targets: [{actor: a.uuid}, {actor: "Actor.other"}]}},
      rolls: [
        {data: {damage: {total: 15, resource: "health"}}},
        {data: {damage: {total: 15, resource: "health"}}}
      ]
    };
    // Without recognizing flags.crucible.targets.length > 1, 15+15=30 >= 25 would false-positive
    assert.equal(isLethalBlow(msg, {actor: a}), false);
  });

  test("ignores restoration (healing) and morale-resource damage rolls", () => {
    const a = makeActor({name: "Hero", hp: [10, 70]});
    const healMsg = {rolls: [{data: {target: a.uuid, damage: {total: 50, restoration: true, resource: "health"}}}]};
    const moraleMsg = {rolls: [{data: {target: a.uuid, damage: {total: 50, resource: "morale"}}}]};
    assert.equal(isLethalBlow(healMsg, {actor: a}), false, "healing roll must never trigger lethal blow");
    assert.equal(isLethalBlow(moraleMsg, {actor: a}), false, "morale damage must never trigger lethal blow");
  });

  test("catches lethal severe attacks targeting resource: 'wounds' directly on reserve actors", () => {
    const hero = makeActor({name: "Hero", hp: [50, 50], wounds: [2, 3]}); // 1 wound room left
    hero.uuid = `Actor.${hero.id}`;
    const severeLethal = {rolls: [{data: {target: hero.uuid, damage: {total: 1, resource: "wounds"}}}]};
    const severeNonLethal = {rolls: [{data: {target: hero.uuid, damage: {total: 0, resource: "wounds"}}}]};
    assert.equal(isLethalBlow(severeLethal, {actor: hero}), true, "severe wounds hit reaching max must be lethal");
    assert.equal(isLethalBlow(severeNonLethal, {actor: hero}), false);
  });

  test("empty string roll.data.target does not falsely suppress lethality", () => {
    const a = makeActor({name: "Hero", hp: [10, 70]});
    const msg = {rolls: [{data: {target: "", damage: {total: 15, resource: "health"}}}]};
    assert.equal(isLethalBlow(msg, {actor: a}), true);
  });
});

/* -------------------------------------------- */
/*  #40 sheet.js partial re-render & groups     */
/* -------------------------------------------- */

describe("#40 sheet.js partial re-render and group support", () => {
  test("checks nav link and tab section independently, syncs controls, and supports inline group sheets", () => {
    const src = readFileSync(new URL("../scripts/sheet.js", import.meta.url), "utf8");
    assert.match(src, /ACTOR_TYPES\s*=\s*\["adversary",\s*"hero",\s*"group"\]/);
    assert.match(src, /nav\.querySelector\(`a\[data-tab="\$\{TAB_ID\}"\]`\)/);
    assert.match(src, /element\.querySelector\("\[data-mp-tab\]"\)/);
    assert.match(src, /function syncControls\(/);
    assert.match(src, /isInlineGroup/);
  });
});

/* -------------------------------------------- */
/*  #41 resources.morale undo & Combat subtypes */
/* -------------------------------------------- */

describe("#41 snapshot resources.morale & non-combat Combat subtypes", () => {
  test("snapshot captures and restores Crucible system.resources.morale", async () => {
    const hero = foe("Hero", {hp: [50, 50]});
    hero.resources.morale = {value: 30, max: 30};
    const tok = makeToken(hero, {x: 1000, y: 1000});
    const combat = makeCombat([makeCombatant(hero, tok)]);

    captureBlockState(combat);
    hero.resources.morale.value = 10;

    let actorUpdatePayload = null;
    globalThis.Actor = {updateDocuments: async (arr) => { actorUpdatePayload = arr; }};
    const scene = {updateEmbeddedDocuments: async () => {}, tokens: new Map()};
    combat.scene = scene;

    await restoreBlockState(combat);
    assert.ok(actorUpdatePayload, "Actor.updateDocuments called");
    assert.equal(actorUpdatePayload[0]["system.resources.morale.value"], 30);
    assert.equal(actorUpdatePayload[0]["system.resources.morale.max"], 30);
  });

  test("engine skips Crucible 0.11.3 exploration and social Combat subtypes", async () => {
    const npc = friend("Scout", {ap: [6, 6], flags: {auto: true}});
    npc.actions = standardActions();
    let acted = false;
    npc.useAction = async () => { acted = true; return {id: "m"}; };
    const t1 = makeToken(npc, {x: 1000, y: 1000});
    const hero = foe("Hero");
    const t2 = makeToken(hero, {x: 1040, y: 1000});

    for ( const subtype of ["exploration", "social"] ) {
      const combat = makeCombat([makeCombatant(npc, t1), makeCombatant(hero, t2)]);
      combat.type = subtype;
      assert.equal(evaluateCombatEnd(combat), null, `${subtype} combat must not trigger combat-end`);
      await maybeAutomateTurn(combat, "combatRound");
      assert.equal(acted, false, `${subtype} combat must not run combat AI`);
    }
  });
});

/* -------------------------------------------- */
/*  #43 Engine lifecycle, Undo & AUTOCYCLE      */
/* -------------------------------------------- */

describe("#43 engine lifecycle & undo safety", () => {
  test("hasSnapshot(null) is false and deleteCombat clears stored snapshot", async () => {
    const npc = friend("Orc", {hp: [40, 40]});
    const tok = makeToken(npc, {x: 1000, y: 1000});
    const combat = makeCombat([makeCombatant(npc, tok)]);
    captureBlockState(combat);

    assert.equal(hasSnapshot(combat), true);
    assert.equal(hasSnapshot(null), false, "hasSnapshot(null) must be false");
    const emptyRestore = await restoreBlockState(null);
    assert.deepEqual(emptyRestore, {restored: 0});

    Hooks.callAll("deleteCombat", combat);
    assert.equal(hasSnapshot(combat), false, "deleteCombat must clear snapshot");
  });

  test("AUTOCYCLE does not call combat.nextTurn() if game is paused during TURN_DELAY", async () => {
    setSetting("autocycle", true);
    setSetting("turnDelay", 30);
    const npc = friend("Goblin", {ap: [0, 6], flags: {auto: true}});
    npc.actions = standardActions();
    const tok = makeToken(npc, {x: 1000, y: 1000});
    const hero = foe("Hero");
    const hTok = makeToken(hero, {x: 1040, y: 1000});
    const combat = makeCombat([makeCombatant(npc, tok), makeCombatant(hero, hTok)]);
    let advanced = 0;
    combat.nextTurn = async () => { advanced++; };

    const turnPromise = maybeAutomateTurn(combat, "combatRound");
    setTimeout(() => { game.paused = true; }, 5);
    await turnPromise;
    assert.equal(advanced, 0, "must not advance turn after GM pauses during TURN_DELAY");
  });
});

/* -------------------------------------------- */
/*  #44 Group actor automation & combat-end     */
/* -------------------------------------------- */

describe("#44 group actor combat-end, synthetic tokens, and undo snapshot", () => {
  test("evaluateCombatEnd counts living group members (no premature Victory)", () => {
    const hero = foe("Hero", {hp: [50, 50]});
    const hTok = makeToken(hero, {x: 1000, y: 1000});
    const deadBoss = friend("Boss", {hp: [0, 50]});
    deadBoss.system.isDead = true;
    const bTok = makeToken(deadBoss, {x: 1040, y: 1000});

    const gob = friend("Goblin", {hp: [30, 30]});
    makeToken(gob, {x: 1080, y: 1000});
    const group = makeActor({name: "Goblin Pack", type: "group"});
    group.system.actors = new Set([gob]);

    const combat = makeCombat([
      makeCombatant(hero, hTok),
      makeCombatant(deadBoss, bTok),
      makeCombatant(group, null)
    ]);
    assert.equal(evaluateCombatEnd(combat), null, "must NOT declare Victory while group member Goblin is alive");

    gob.system.isDead = true;
    const ended = evaluateCombatEnd(combat);
    assert.equal(ended?.outcome, "victory", "declares Victory once all group members are also dead");
  });

  test("runGroupTurn automates each unlinked token's synthetic actor separately and snapshot captures them", async () => {
    const baseGob = friend("Goblin", {hp: [30, 30], ap: [6, 6]});
    // Two unlinked tokens sharing baseGob.id, each with its own synthetic token actor
    const synth1 = friend("Goblin #1", {id: baseGob.id, hp: [30, 30], ap: [6, 6], flags: {auto: true, archetype: "brute"}});
    const synth2 = friend("Goblin #2", {id: baseGob.id, hp: [30, 30], ap: [6, 6], flags: {auto: true, archetype: "brute"}});
    synth1.actions = standardActions();
    synth2.actions = standardActions();
    const t1 = makeToken(synth1, {x: 1000, y: 1000});
    const t2 = makeToken(synth2, {x: 1000, y: 1040});
    t1.actorLink = false; t1.actorId = baseGob.id;
    t2.actorLink = false; t2.actorId = baseGob.id;

    const hero = foe("Hero", {hp: [100, 100]});
    const hTok = makeToken(hero, {x: 1040, y: 1000});

    const acted = [];
    for ( const s of [synth1, synth2] ) {
      s.useAction = async (id) => {
        acted.push(`${s.name}:${id}`);
        s.resources.action.value = 0;
        return {id: "msg"};
      };
    }

    const group = makeActor({name: "Goblin Pack", type: "group", flags: {auto: true}});
    group.system.actors = new Set([baseGob]);
    const combat = makeCombat([makeCombatant(group, null), makeCombatant(hero, hTok)]);

    await maybeAutomateTurn(combat, "combatRound");
    assert.ok(acted.some(a => a.startsWith("Goblin #1:")), `synth1 acted: ${JSON.stringify(acted)}`);
    assert.ok(acted.some(a => a.startsWith("Goblin #2:")), `synth2 acted: ${JSON.stringify(acted)}`);
    assert.equal(hasSnapshot(combat), true);
  });

  test("groupMemberEntries respects system.members quantity cap (no sweeping unrelated tokens)", () => {
    const baseGob = friend("Goblin", {hp: [30, 30]});
    for ( let i = 1; i <= 4; i++ ) {
      const s = friend(`Goblin #${i}`, {id: baseGob.id, hp: [30, 30]});
      const t = makeToken(s, {x: 1000 + i * 40, y: 1000});
      t.actorLink = false;
      t.actorId = baseGob.id;
    }
    const group = makeActor({name: "Pair", type: "group"});
    group.system.actors = new Set([baseGob]);
    group.system.members = [{actorId: baseGob.id, quantity: 2}];

    const hero = foe("Hero", {hp: [50, 50]});
    const combat = makeCombat([makeCombatant(group, null), makeCombatant(hero, makeToken(hero, {x: 800, y: 1000}))]);
    // Mark first 2 goblins dead — quantity=2 cap means the other 2 unrelated goblins don't keep combat alive
    canvasState.tokens[0].actor.system.isDead = true;
    canvasState.tokens[1].actor.system.isDead = true;
    const ended = evaluateCombatEnd(combat);
    assert.equal(ended?.outcome, "victory", "quantity=2 group must not count unrelated extra tokens on the scene");
  });
});
