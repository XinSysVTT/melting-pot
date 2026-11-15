/** Tests for hidden-target pursuit (M12): sightings, pursuit, search, sharing. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeToken, makeCombat, makeCombatant, makeEnemyEntry, resetWorld, canvasState, TOKEN_DISPOSITIONS} from "./helpers/mock.mjs";
import {standardActions, makeSnapshot} from "./helpers/world.mjs";

import {decide} from "../scripts/decision.js";
import * as compat from "../scripts/compat.js";
import {getMemory, noteSightings, lastKnownOf, forgetTarget} from "../scripts/memory.js";
import {snapshot} from "../scripts/perception.js";
import {TUNING} from "../scripts/tuning.js";
import {DISPOSITIONS} from "../scripts/morale.js";

function searchActions() {
  return {
    ...standardActions(),
    search: {id: "search", name: "Search", usage: {isAttack: false}, cost: {action: 2}, range: {}, target: {type: "self"}}
  };
}

function hunter(name = "Hunter") {
  const actor = makeActor({name, hp: [70, 70], ap: [6, 6]});
  actor.actions = searchActions();
  return actor;
}

/** Snapshot for pursuit tests: self at cell (0,0), no visible enemies. */
function hiddenSnap(actor, hidden = [], enemies = []) {
  const doc = actor.getActiveTokens(true, true)[0]?.document ?? null;
  return {
    self: doc, selfToken: null,
    selfCell: {col: 0, row: 0},
    selfHealthPct: 1,
    selfLevelId: null, selfElevation: 0,
    enemies, allies: [], all: [...enemies], hidden
  };
}

function ctxFor(actor, memory, over = {}) {
  return {budgetFeet: 30, rejected: new Set(), morale: null, memory, focus: null, searched: false, ...over};
}

/** A hidden hostile presence (FRIENDLY disposition reads as hostile to the default HOSTILE watcher). */
function hiddenFoe(name = "Sneak", {x = 1300} = {}) {
  const foe = makeActor({name, hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
  const doc = makeToken(foe, {x, hidden: true});
  return {actor: foe, tokenDocument: doc, disposition: TOKEN_DISPOSITIONS.HOSTILE};
}

function memoryFor() {
  const memory = getMemory(makeCombat([]));
  memory.lastKnown.clear(); // combat ids repeat across tests — start every test from a clean store
  return memory;
}

describe("perception: hidden presences", () => {
  test("a hidden enemy is excluded from targeting but listed as a presence", () => {
    resetWorld();
    const watcher = hunter();
    makeToken(watcher, {x: 1000, y: 1000});
    makeToken(makeActor({name: "Sneak", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY}), {x: 1200, y: 1000, hidden: true});
    const snap = snapshot(watcher);
    assert.equal(snap.enemies.length, 0);
    assert.equal(snap.all.length, 0);
    assert.equal(snap.hidden.length, 1);
    assert.equal(snap.hidden[0].actor.name, "Sneak");
    assert.equal(snap.hidden[0].cell, undefined, "the live position must not leak into the snapshot");
  });

  test("a dead hidden token is not worth hunting", () => {
    resetWorld();
    const watcher = hunter();
    makeToken(watcher, {x: 1000, y: 1000});
    const corpse = makeActor({name: "Ghost", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    corpse.system.isDead = true;
    makeToken(corpse, {x: 1200, y: 1000, hidden: true});
    assert.equal(snapshot(watcher).hidden.length, 0);
  });
});

describe("perception: combat membership", () => {
  // 2026-10-05 live regression: a token removed from the combat but left on the
  // scene stayed a valid target and an artillery fired on the non-combatant for
  // three turns. While combat runs, enemies/allies are intersected with the set
  // of active (non-defeated) combatant token ids; `all` stays unfiltered.

  test("a hostile token outside the combat is not a target while combat runs", () => {
    resetWorld();
    game.combat = null;
    const watcher = hunter();
    const watcherToken = makeToken(watcher, {x: 1000, y: 1000});
    const fighter = makeActor({name: "Fighter", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    const fighterToken = makeToken(fighter, {x: 1200, y: 1000});
    const bystander = makeActor({name: "Bystander", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    makeToken(bystander, {x: 1400, y: 1000});
    makeCombat([
      makeCombatant(watcher, watcherToken),
      makeCombatant(fighter, fighterToken)
    ]);
    const snap = snapshot(watcher);
    assert.equal(snap.enemies.length, 1);
    assert.equal(snap.enemies[0].actor.name, "Fighter");
    assert.equal(snap.all.length, 2, "the bystander stays perceivable — GM focus-fire may designate it");
  });

  test("a defeated combatant's token is dropped from enemies and allies", () => {
    resetWorld();
    game.combat = null;
    const watcher = hunter();
    const watcherToken = makeToken(watcher, {x: 1000, y: 1000});
    const standing = makeActor({name: "Standing", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    const standingToken = makeToken(standing, {x: 1200, y: 1000});
    const downed = makeActor({name: "Downed", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    const downedToken = makeToken(downed, {x: 1400, y: 1000});
    makeCombat([
      makeCombatant(watcher, watcherToken),
      makeCombatant(standing, standingToken),
      makeCombatant(downed, downedToken, {defeated: true})
    ]);
    const snap = snapshot(watcher);
    assert.equal(snap.enemies.length, 1);
    assert.equal(snap.enemies[0].actor.name, "Standing");
    assert.equal(snap.all.length, 2, "the downed token is still perceivable, just not actionable");
  });

  test("without a running combat every hostile token is still a target", () => {
    resetWorld();
    game.combat = null;
    const watcher = hunter();
    makeToken(watcher, {x: 1000, y: 1000});
    makeToken(makeActor({name: "Foe One", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY}), {x: 1200, y: 1000});
    makeToken(makeActor({name: "Foe Two", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY}), {x: 1400, y: 1000});
    assert.equal(snapshot(watcher).enemies.length, 2);
    // A combat that exists but has not started changes nothing yet
    const pending = makeCombat([]);
    pending.started = false;
    assert.equal(snapshot(watcher).enemies.length, 2, "not started — no membership filter applies");
    pending.started = true;
    assert.equal(snapshot(watcher).enemies.length, 0, "once started, membership governs");
  });

  test("a second combat on another scene does not empty the viewed scene's enemy list", () => {
    // 2026-10-05 regression: the engine automates every started combat, so with
    // two running at once `game.combat` points at the other fight — keying the
    // membership filter on it alone left this scene's hostiles unactionable
    // (whole-encounter pacifism). Only a combat on the VIEWED scene governs.
    resetWorld();
    game.combat = null;
    canvasState.scene.id = "scene-a";
    const watcher = hunter();
    const watcherToken = makeToken(watcher, {x: 1000, y: 1000});
    const fighter = makeActor({name: "Fighter", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    const fighterToken = makeToken(fighter, {x: 1200, y: 1000});
    const combatA = makeCombat([
      makeCombatant(watcher, watcherToken),
      makeCombatant(fighter, fighterToken)
    ]);
    combatA.scene.id = "scene-a"; // mock gap: makeCombat's scene carries no id — the test shapes it like the real system
    // A second fight starts on another scene; the UI's active combat flips to it.
    const combatB = makeCombat([]);
    combatB.scene.id = "scene-b";
    game.combats = [combatA, combatB];
    const snap = snapshot(watcher); // game.combat === combatB here (makeCombat set it)
    assert.equal(snap.enemies.length, 1, "the viewed scene's combatants stay actionable");
    assert.equal(snap.enemies[0].actor.name, "Fighter");
  });
});

describe("memory: last-known positions", () => {
  test("sightings pin, refresh, and can be forgotten", () => {
    const memory = memoryFor();
    noteSightings(memory, {id: "a1"}, [{actor: {id: "foe1"}, cell: {col: 3, row: 2}, levelId: "lower", elevation: 0, incapacitated: false}], 1);
    assert.deepEqual(lastKnownOf(memory, "foe1").cell, {col: 3, row: 2});
    assert.equal(lastKnownOf(memory, "foe1").witness, "a1");
    noteSightings(memory, {id: "a2"}, [{actor: {id: "foe1"}, cell: {col: 9, row: 9}, levelId: "lower", elevation: 0, incapacitated: false}], 2);
    assert.deepEqual(lastKnownOf(memory, "foe1").cell, {col: 9, row: 9}, "the freshest sighting wins");
    forgetTarget(memory, "foe1");
    assert.equal(lastKnownOf(memory, "foe1"), null);
  });

  test("incapacitated enemies are not pinned", () => {
    const memory = memoryFor();
    noteSightings(memory, {id: "a1"}, [{actor: {id: "downed"}, cell: {col: 1, row: 1}, levelId: null, elevation: 0, incapacitated: true}], 1);
    assert.equal(lastKnownOf(memory, "downed"), null);
  });
});

describe("decision: hidden-target pursuit", () => {
  test("with no visible enemy, closes on the last-known cell", () => {
    resetWorld();
    const actor = hunter();
    makeToken(actor, {x: 1000, y: 1000});
    const sneak = hiddenFoe();
    const memory = memoryFor();
    memory.lastKnown.set(sneak.actor.id, {cell: {col: 6, row: 0}, levelId: null, elevation: 0, round: 1, witness: actor.id});
    const plan = decide(actor, hiddenSnap(actor, [sneak]), ctxFor(actor, memory));
    assert.equal(plan.type, "move");
    assert.equal(plan.reason, "pursue");
    assert.deepEqual(plan.goalCell, {col: 6, row: 0});
    assert.equal(plan.target.actor.name, "Sneak");
  });

  test("at the last-known cell it searches — once per turn", () => {
    resetWorld();
    const actor = hunter();
    makeToken(actor, {x: 1000, y: 1000});
    const sneak = hiddenFoe();
    const memory = memoryFor();
    memory.lastKnown.set(sneak.actor.id, {cell: {col: 0, row: 0}, levelId: null, elevation: 0, round: 1, witness: actor.id});
    const search = decide(actor, hiddenSnap(actor, [sneak]), ctxFor(actor, memory));
    assert.equal(search.type, "attack");
    assert.equal(search.actionId, "search");
    const after = decide(actor, hiddenSnap(actor, [sneak]), ctxFor(actor, memory, {searched: true}));
    assert.equal(after.type, "filler", "a second search is refused — the filler defends instead");
  });

  test("stale sightings go cold and are dropped from memory", () => {
    resetWorld();
    const actor = hunter();
    makeToken(actor, {x: 1000, y: 1000});
    const sneak = hiddenFoe();
    const memory = memoryFor();
    memory.lastKnown.set(sneak.actor.id, {cell: {col: 6, row: 0}, levelId: null, elevation: 0, round: 1, witness: actor.id});
    game.combat.round = 1 + TUNING.hidden.maxAgeRounds;
    const plan = decide(actor, hiddenSnap(actor, [sneak]), ctxFor(actor, memory));
    assert.equal(plan.type, "filler");
    assert.equal(lastKnownOf(memory, sneak.actor.id), null, "the expired entry is forgotten");
  });

  test("an ally's sighting needs passive awareness to act on", () => {
    resetWorld();
    const actor = hunter();
    makeToken(actor, {x: 1000, y: 1000});
    const sneak = hiddenFoe();
    const memory = memoryFor();
    memory.lastKnown.set(sneak.actor.id, {cell: {col: 6, row: 0}, levelId: null, elevation: 0, round: 1, witness: "ally-id"});

    actor.skills = {awareness: {passive: TUNING.hidden.shareAwarenessMin - 2}};
    const dim = decide(actor, hiddenSnap(actor, [sneak]), ctxFor(actor, memory));
    assert.equal(dim.type, "filler", "too unaware to have overheard the report");

    actor.skills = {awareness: {passive: TUNING.hidden.shareAwarenessMin + 2}};
    const sharp = decide(actor, hiddenSnap(actor, [sneak]), ctxFor(actor, memory));
    assert.equal(sharp.reason, "pursue");
  });

  test("a sighting on another level is not chased (yet)", () => {
    resetWorld();
    const actor = hunter();
    makeToken(actor, {x: 1000, y: 1000});
    const sneak = hiddenFoe();
    const memory = memoryFor();
    memory.lastKnown.set(sneak.actor.id, {cell: {col: 6, row: 0}, levelId: "upper", elevation: 50, round: 1, witness: actor.id});
    const plan = decide(actor, hiddenSnap(actor, [sneak]), ctxFor(actor, memory));
    assert.equal(plan.type, "filler");
  });

  test("wavering combatants hold ground instead of hunting", () => {
    resetWorld();
    const actor = hunter();
    makeToken(actor, {x: 1000, y: 1000});
    const sneak = hiddenFoe();
    const memory = memoryFor();
    memory.lastKnown.set(sneak.actor.id, {cell: {col: 6, row: 0}, levelId: null, elevation: 0, round: 1, witness: actor.id});
    const plan = decide(actor, hiddenSnap(actor, [sneak]), ctxFor(actor, memory, {morale: {disposition: DISPOSITIONS.WAVERING}}));
    assert.equal(plan.type, "filler");
  });

  test("pursuit respects the movement budget", () => {
    resetWorld();
    const actor = hunter();
    makeToken(actor, {x: 1000, y: 1000});
    const sneak = hiddenFoe();
    const memory = memoryFor();
    memory.lastKnown.set(sneak.actor.id, {cell: {col: 6, row: 0}, levelId: null, elevation: 0, round: 1, witness: actor.id});
    const plan = decide(actor, hiddenSnap(actor, [sneak]), ctxFor(actor, memory, {budgetFeet: 0}));
    assert.equal(plan.type, "filler");
  });

  test("a visible enemy outranks the hunt", () => {
    resetWorld();
    const actor = hunter();
    makeToken(actor, {x: 1000, y: 1000});
    const sneak = hiddenFoe();
    const memory = memoryFor();
    memory.lastKnown.set(sneak.actor.id, {cell: {col: 6, row: 0}, levelId: null, elevation: 0, round: 1, witness: actor.id});
    const visible = makeActor({name: "Visible", hp: [80, 80], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    const plan = decide(actor, hiddenSnap(actor, [sneak], [makeEnemyEntry(visible, {distance: 3})]), ctxFor(actor, memory));
    assert.equal(plan.type, "attack");
  });

  test("GM focus designates a hidden target through its last-known position", () => {
    resetWorld();
    const actor = hunter();
    makeToken(actor, {x: 1000, y: 1000});
    // A non-hostile presence is only huntable when the GM designates it
    const bystander = makeActor({name: "Bystander", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    const doc = makeToken(bystander, {x: 1300, hidden: true});
    const presence = {actor: bystander, tokenDocument: doc, disposition: TOKEN_DISPOSITIONS.FRIENDLY};
    const memory = memoryFor();
    memory.lastKnown.set(bystander.id, {cell: {col: 7, row: 0}, levelId: null, elevation: 0, round: 1, witness: "someone-else"});

    const unfocused = decide(actor, hiddenSnap(actor, [presence]), ctxFor(actor, memory));
    assert.equal(unfocused.type, "filler", "non-hostile and unfocused: no hunt");

    const focused = decide(actor, hiddenSnap(actor, [presence]), ctxFor(actor, memory, {focus: {tokenId: doc.id}}));
    assert.equal(focused.type, "move", "the GM designation reaches through the concealment");
    assert.equal(focused.reason, "pursue");
    assert.deepEqual(focused.goalCell, {col: 7, row: 0});
  });

  test("with no sighting memory, an empty field just defends", () => {
    resetWorld();
    const actor = hunter();
    makeToken(actor, {x: 1000, y: 1000});
    const sneak = hiddenFoe();
    const memory = memoryFor();
    const plan = decide(actor, hiddenSnap(actor, [sneak]), ctxFor(actor, memory));
    assert.equal(plan.type, "filler");
  });

  test("microgrid 4x4 tokens search at footprint contact (4 cells center-to-center)", () => {
    resetWorld();
    const actor = hunter();
    const selfDoc = makeToken(actor, {x: 1000, y: 1000, size: 4});
    const foe = makeActor({name: "Sneak", hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    const doc = makeToken(foe, {x: 1080, y: 1000, size: 4, hidden: true});
    const sneak = {actor: foe, tokenDocument: doc, disposition: TOKEN_DISPOSITIONS.HOSTILE};
    const memory = memoryFor();
    // 4 cells apart center-to-center is edge-to-edge contact for two 4x4 tokens
    memory.lastKnown.set(foe.id, {cell: {col: 4, row: 0}, levelId: null, elevation: 0, round: 1, witness: actor.id});
    const snap = {...hiddenSnap(actor, [sneak]), self: selfDoc};
    const plan = decide(actor, snap, ctxFor(actor, memory));
    assert.equal(plan.type, "attack");
    assert.equal(plan.actionId, "search");
  });

  test("Crucible 0.11+ action schema (target.isAttack + range.category): hidden token attacks when in reach", async () => {
    resetWorld();
    const ambusher = makeActor({name: "Luminous Copper Ooze", hp: [40, 40], ap: [6, 6]});
    // Crucible 0.11.3 sets target.isAttack and range.category instead of usage.isAttack / usage.isMelee
    ambusher.actions = {
      strike: {
        id: "strike",
        name: "Strike",
        target: {type: "single", isAttack: true},
        range: {category: "melee", maximum: 1},
        usage: {weapon: {system: {damage: {base: 8}}}},
        cost: {action: 2, focus: 0, heroism: 0}
      },
      defend: {
        id: "defend",
        name: "Defend",
        target: {type: "self", isAttack: false},
        range: {category: "none"},
        usage: {},
        cost: {action: 2, focus: 0, heroism: 0}
      }
    };
    const ambusherDoc = makeToken(ambusher, {x: 1000, y: 1000, hidden: true});
    const hero = makeActor({name: "Hero", hp: [60, 60], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    const heroDoc = makeToken(hero, {x: 1020, y: 1000});
    const snap = makeSnapshot(ambusher, [makeEnemyEntry(hero, {distance: 1, tokenDocument: heroDoc})]);
    snap.self = ambusherDoc;

    const plan = decide(ambusher, snap, ctxFor(ambusher, memoryFor()));
    assert.equal(plan.type, "attack");
    assert.equal(plan.actionId, "strike");
    assert.equal(plan.target.actor.name, "Hero");

    // Revealing the ambusher clears tokenDocument.hidden so enemies can perceive it
    const combatant = {id: "cmb1", name: ambusher.name, tokenId: ambusherDoc.id, token: ambusherDoc, hidden: true, update(data) { Object.assign(this, data); return Promise.resolve(this); }};
    const revealed = await compat.revealToken(ambusherDoc, combatant);
    assert.equal(revealed, true);
    assert.equal(ambusherDoc.hidden, false);
    assert.equal(combatant.hidden, false);
  });

  test("compat.isConcealed distinguishes False Appearance (hidden flag only) from invisible/sneak/hide", () => {
    resetWorld();
    const ooze = makeActor({name: "Luminous Iron Ooze"});
    assert.equal(compat.isConcealed(ooze, {moving: true}), false);
    assert.equal(compat.isConcealed(ooze, {moving: false}), false);

    const invisible = makeActor({name: "Stalker", conditions: ["invisible"]});
    assert.equal(compat.isConcealed(invisible, {moving: true}), true);
    assert.equal(compat.isConcealed(invisible, {moving: false}), true);

    const hider = makeActor({name: "Rogue", conditions: ["hide"]});
    assert.equal(compat.isConcealed(hider, {moving: false}), true);
    assert.equal(compat.isConcealed(hider, {moving: true}), false, "normal movement breaks hide");
    hider.actions = {move: {tags: new Set(["subtle"])}};
    assert.equal(compat.isConcealed(hider, {moving: true}), true, "Chameleon (subtle move) preserves hide");
  });
});
