/** Tests for behavior-profile inference with confidence + reasons. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeSpell, installMockSpellAction} from "./helpers/mock.mjs";

import {inferArchetype, inferArchetypeDetailed, resolveArchetype, confidenceBand} from "../scripts/archetypes.js";

/** Attach equipped weapons to a mock actor the way compat.equippedWeapons reads them. */
function giveWeapons(actor, weapons) {
  actor.itemTypes = {weapon: weapons.map(w => ({
    name: w.name,
    system: {equipped: true, dropped: false, ...(w.system ?? {})}
  }))};
}

const longbow = {name: "Longbow", system: {range: {maximum: 60}}};
const sword = {name: "Longsword", system: {range: {maximum: 5}}};

describe("archetypes: inference detail", () => {
  test("an attack spell with range picks artillery, spells cited as reason", () => {
    installMockSpellAction();
    const actor = makeActor({spells: [makeSpell({name: "Fire Bolt", range: {maximum: 30}})]});
    const d = inferArchetypeDetailed(actor);
    assert.equal(d.id, "artillery");
    assert.equal(d.confidence, 0.5);
    assert.equal(d.reasons[0].key, "PANEL.Infer.RangedSpells");
    assert.equal(d.reasons[0].n, 1);
  });

  test("a ranged weapon names itself and its range", () => {
    const actor = makeActor({});
    giveWeapons(actor, [longbow]);
    const d = inferArchetypeDetailed(actor);
    assert.equal(d.id, "artillery");
    assert.equal(d.reasons.some(r => (r.key === "PANEL.Infer.RangedWeapon") && (r.name === "Longbow") && (r.range === 60)), true);
  });

  test("a melee-only loadout is a confident brute", () => {
    const actor = makeActor({});
    giveWeapons(actor, [sword]);
    const d = inferArchetypeDetailed(actor);
    assert.equal(d.id, "brute");
    assert.equal(d.confidence, 0.9);
    assert.equal(confidenceBand(d.confidence), "high");
    assert.equal(d.reasons[0].key, "PANEL.Infer.MeleeOnly");
  });

  test("an actor with no weapons infers brute at medium confidence", () => {
    const d = inferArchetypeDetailed(makeActor({}));
    assert.equal(d.id, "brute");
    assert.equal(d.confidence, 0.5);
    assert.equal(confidenceBand(d.confidence), "medium");
    assert.equal(d.reasons[0].key, "PANEL.Infer.Unarmed");
  });

  test("a mixed loadout still infers artillery but less confidently", () => {
    const actor = makeActor({});
    giveWeapons(actor, [longbow, sword]);
    const mixed = inferArchetypeDetailed(actor);
    assert.equal(mixed.id, "artillery");
    assert.equal(mixed.confidence, 0.5);
    assert.equal(mixed.reasons.some(r => r.key === "PANEL.Infer.Hybrid"), true);
  });

  test("multiple ranged signals stack toward high confidence", () => {
    const actor = makeActor({});
    giveWeapons(actor, [longbow, {name: "Shortbow", system: {range: {maximum: 40}}}]);
    const d = inferArchetypeDetailed(actor);
    assert.equal(d.id, "artillery");
    assert.equal(d.confidence, 0.7);
    assert.equal(confidenceBand(d.confidence), "medium");
  });

  test("the id-only wrapper agrees with the detailed inference", () => {
    const melee = makeActor({});
    giveWeapons(melee, [sword]);
    assert.equal(inferArchetype(melee), "brute");
    const ranged = makeActor({});
    giveWeapons(ranged, [longbow]);
    assert.equal(inferArchetype(ranged), "artillery");
  });
});

describe("archetypes: resolveArchetype", () => {
  test("an explicit override skips inference and carries no explanation", () => {
    const actor = makeActor({flags: {auto: true, archetype: "guardian"}}); // mock reads flags flat
    giveWeapons(actor, [longbow]);
    const profile = resolveArchetype(actor);
    assert.equal(profile.id, "guardian");
    assert.equal(profile.inferred, undefined);
  });

  test("auto inference attaches confidence + reasons to the profile", () => {
    const actor = makeActor({});
    giveWeapons(actor, [sword]);
    const profile = resolveArchetype(actor);
    assert.equal(profile.id, "brute");
    assert.equal(profile.inferred.confidence, 0.9);
    assert.equal(profile.inferred.reasons[0].key, "PANEL.Infer.MeleeOnly");
  });

  test("inference respects the spells argument when given", () => {
    const spellShot = {id: "spell.x", name: "Bolt", usage: {isAttack: true}, range: {maximum: 45}, target: {type: "single"}};
    const actor = makeActor({});
    const profile = resolveArchetype(actor, [spellShot]);
    assert.equal(profile.id, "artillery");
    assert.equal(profile.inferred.reasons[0].n, 1);
  });

  test("confidence bands cut at 0.5 and 0.8", () => {
    assert.equal(confidenceBand(0.95), "high");
    assert.equal(confidenceBand(0.8), "high");
    assert.equal(confidenceBand(0.79), "medium");
    assert.equal(confidenceBand(0.5), "medium");
    assert.equal(confidenceBand(0.49), "low");
  });
});
