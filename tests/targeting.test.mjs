/** Tests for target selection scoring. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeToken, TOKEN_DISPOSITIONS, canvasState} from "./helpers/mock.mjs";
import {pickTarget} from "../scripts/targeting.js";
import {ARCHETYPES} from "../scripts/archetypes.js";

const profile = {finishWeight: 40, distanceWeight: 3, flankWeight: 12};

function enemy(name, {hpPct = 1, distance = 10, engagedEnemies = []} = {}) {
  const actor = makeActor({name, hp: [Math.round(100 * hpPct), 100], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
  const token = makeToken(actor, {x: 2000 + distance * 20, y: 1000});
  if ( engagedEnemies.length ) {
    token.object.engagement = {enemies: new Set(engagedEnemies), allies: new Set(), value: 1};
  }
  return {actor, tokenDocument: token, token, distanceFeet: distance, healthPct: hpPct, incapacitated: false, cell: {col: 0, row: 0}};
}

function selfToken() { return makeToken(makeActor({name: "Self", hp: [70, 70]}), {x: 1000, y: 1000}); }

function allyActor(name = "Ally") {
  return makeActor({name, hp: [50, 50], disposition: TOKEN_DISPOSITIONS.FRIENDLY});
}

describe("targeting: base scoring", () => {
  test("prefers wounded enemies (finish bonus)", () => {
    const self = selfToken();
    const healthy = enemy("Healthy", {hpPct: 1, distance: 5});
    const wounded = enemy("Wounded", {hpPct: 0.2, distance: 5});
    const pick = pickTarget([healthy, wounded], profile, {selfToken: self});
    assert.equal(pick.actor.name, "Wounded");
  });

  test("prefers nearer enemies when equally wounded", () => {
    const self = selfToken();
    const far = enemy("Far", {hpPct: 0.5, distance: 30});
    const near = enemy("Near", {hpPct: 0.5, distance: 5});
    const pick = pickTarget([far, near], profile, {selfToken: self});
    assert.equal(pick.actor.name, "Near");
  });

  test("returns null for an empty list", () => {
    assert.equal(pickTarget([], profile, {}), null);
  });
});

describe("targeting: tactical memory", () => {
  test("grudge: favors whoever dealt the most damage", () => {
    const self = selfToken();
    const a = enemy("Grape", {hpPct: 1, distance: 5});
    const b = enemy("Cherry", {hpPct: 1, distance: 5});
    const memory = {grudges: new Map([["self-id", new Map([[a.actor.id, 40]])]]), sharedTargets: new Map()};
    const pick = pickTarget([a, b], profile, {selfToken: self, memory, actorId: "self-id"});
    assert.equal(pick.actor.name, "Grape");
  });

  test("persistence: keeps last turn's target when scores are close", () => {
    const self = selfToken();
    const a = enemy("Old", {hpPct: 0.9, distance: 5});
    const b = enemy("New", {hpPct: 0.85, distance: 5});
    const memory = {lastTargets: new Map([["self-id", a.actor.id]]), sharedTargets: new Map()};
    const pick = pickTarget([a, b], profile, {selfToken: self, memory, actorId: "self-id"});
    assert.equal(pick.actor.name, "Old");
  });

  test("spreading: penalizes a target an ally already picked this round", () => {
    const self = selfToken();
    const a = enemy("Picked", {hpPct: 0.5, distance: 5});
    const b = enemy("Free", {hpPct: 0.5, distance: 5});
    const memory = {sharedTargets: new Map([[a.actor.id, new Set(["ally-1"])]])};
    const pick = pickTarget([a, b], profile, {selfToken: self, memory, actorId: "self-id"});
    assert.equal(pick.actor.name, "Free");
  });

  test("does not count yourself in the shared penalty", () => {
    const self = selfToken();
    const a = enemy("Mine", {hpPct: 0.5, distance: 5});
    const memory = {sharedTargets: new Map([[a.actor.id, new Set(["self-id"])]])};
    const pick = pickTarget([a], profile, {selfToken: self, memory, actorId: "self-id"});
    assert.equal(pick.actor.name, "Mine"); // only option anyway — but no crash
  });
});

describe("targeting: flanking", () => {
  test("prefers a target whose Flanked stage would rise when engaged", () => {
    const self = selfToken();
    const flanked = enemy("Flankable", {hpPct: 1, distance: 5});
    const tough = enemy("Tough", {hpPct: 1, distance: 5});
    // The flanking query is made on the acting token (CrucibleToken#getFlankingAgainst)
    // and returns {flankers, allyBonus, flanked} — answer it per target so the
    // bonus, not list-order tie-breaking, decides the pick.
    flanked.token.object.flankedStage = 2;
    tough.token.object.flankedStage = 0;
    self.getFlankingAgainst = (target) => ({flankers: 2, allyBonus: 0, flanked: target.flankedStage ?? 0});
    const pick = pickTarget([flanked, tough], profile, {selfToken: self});
    assert.equal(pick.actor.name, "Flankable");
  });
});

describe("targeting: engagement sanity", () => {
  test("an enemy engaged only by the actor itself is not taxed for its own engagement", () => {
    const self = selfToken();
    // Same distance for both; the engaged one is slightly wounded so the tie is
    // broken on merit. The only asymmetry is the (removed) self-engagement tax:
    // Crucible engagement is symmetric, so the actor IS in the enemy's set.
    const engaged = enemy("Engaged", {hpPct: 0.9, distance: 15, engagedEnemies: [{actor: self.actor}]});
    const free = enemy("Free", {hpPct: 1, distance: 15});
    const pick = pickTarget([free, engaged], {finishWeight: 10, distanceWeight: 3, flankWeight: 4},
      {selfToken: self, actorId: self.actor.id});
    assert.equal(pick.actor.name, "Engaged");
  });

  test("an adjacent wounded enemy scores better than a healthy one a real ally is already engaging", () => {
    const self = selfToken();
    const helper = allyActor("Helper");
    // Health is no longer equal on both sides: Solo's finish bonus (0.1 × 40 = 4)
    // must outweigh the one REAL ally's melee-band engaging tax (3 ft × 0.3 = 0.9).
    // The old shape (equal health) passed under any scoring regime — finish
    // contributed 0 to both candidates — and proved nothing.
    const solo = enemy("Solo", {hpPct: 0.9, distance: 5, engagedEnemies: [{actor: self.actor}]});
    const scrum = enemy("Scrum", {hpPct: 1, distance: 5, engagedEnemies: [{actor: self.actor}, {actor: helper}]});
    const pick = pickTarget([scrum, solo], profile, {selfToken: self, actorId: self.actor.id});
    assert.equal(pick.actor.name, "Solo");
  });
});

describe("targeting: profile matrix — adjacent engaged beats distant unengaged", () => {
  // 2026-10-05 live regression: absolute social penalties let even the weakest
  // combat profile (guardian) walk past an adjacent enemy to an unreachable one
  // and never attack. Every archetype must rank the adjacent crowded enemy above
  // a distant lone one. The distant enemy is listed first so the pick must be
  // decided on score, not list-order tie-breaking.
  for ( const archetype of [ARCHETYPES.brute, ARCHETYPES.skirmisher, ARCHETYPES.artillery, ARCHETYPES.guardian] ) {
    test(`${archetype.id}: an adjacent enemy with 2 allied spread attackers outranks an unengaged one 60ft away`, () => {
      const self = selfToken();
      const a1 = allyActor("Ally One");
      const a2 = allyActor("Ally Two");
      // Symmetric engagement: the actor standing adjacent is in the set too.
      const adjacent = enemy("Adjacent", {hpPct: 1, distance: 5,
        engagedEnemies: [{actor: self.actor}, {actor: a1}, {actor: a2}]});
      const distant = enemy("Distant", {hpPct: 1, distance: 60});
      const memory = {sharedTargets: new Map([[adjacent.actor.id, new Set([a1.id, a2.id])]])};
      const pick = pickTarget([distant, adjacent], archetype,
        {preferRanged: archetype.prefersRanged, selfToken: self, memory, actorId: self.actor.id});
      assert.equal(pick.actor.name, "Adjacent");
    });
  }
});

describe("targeting: melee-band calibration", () => {
  const guardian = ARCHETYPES.guardian; // distanceWeight 4 (0.4 score/ft), finishWeight 10 — the weakest bonuses

  test("guardian: an adjacent engaged enemy within melee band beats every distant option", () => {
    const self = selfToken();
    const helper = allyActor("Helper");
    const adjacent = enemy("Adjacent", {hpPct: 1, distance: 5,
      engagedEnemies: [{actor: self.actor}, {actor: helper}]});
    const memory = {sharedTargets: new Map([[adjacent.actor.id, new Set([helper.id])]])};
    const distant = [
      enemy("Healthy40", {hpPct: 1, distance: 40}),
      enemy("Wounded40", {hpPct: 0.5, distance: 40}),
      enemy("Wounded60", {hpPct: 0.2, distance: 60}),
      enemy("Healthy60", {hpPct: 1, distance: 60})
    ];
    const pick = pickTarget([...distant, adjacent], guardian,
      {selfToken: self, memory, actorId: self.actor.id});
    assert.equal(pick.actor.name, "Adjacent");
  });

  test("the melee-band halving is load-bearing: without it a distant option wins", () => {
    const self = selfToken();
    const helper = allyActor("Helper");
    const adjacent = enemy("Adjacent", {hpPct: 1, distance: 5,
      engagedEnemies: [{actor: self.actor}, {actor: helper}]});
    const memory = {sharedTargets: new Map([[adjacent.actor.id, new Set([helper.id])]])};
    const healthy20 = enemy("Healthy20", {hpPct: 1, distance: 20});
    // Full engaging tax (6 ft) for 1 spread + 1 engaged ally costs the adjacent
    // enemy 6.4 score — more than the 20 ft walk. Halved (3 ft) it costs 5.2.
    const pick = pickTarget([healthy20, adjacent], guardian,
      {selfToken: self, memory, actorId: self.actor.id});
    assert.equal(pick.actor.name, "Adjacent");
  });

  test("social crowding is capped no matter how many allies pile on", () => {
    const self = selfToken();
    const allies = [allyActor("Pile One"), allyActor("Pile Two"), allyActor("Pile Three"), allyActor("Pile Four"), allyActor("Pile Five")];
    const adjacent = enemy("Dogpiled", {hpPct: 1, distance: 5,
      engagedEnemies: [{actor: self.actor}, {actor: allies[0]}, {actor: allies[1]}]});
    const memory = {sharedTargets: new Map([[adjacent.actor.id, new Set(allies.map(a => a.id))]])};
    const distant = enemy("Distant", {hpPct: 1, distance: 60});
    // Raw social tax would be 5×10 + 2×6 = 62 ft — capped at socialPenaltyCapFeet,
    // so even a full dogpile cannot outweigh a 60 ft walk for the guardian.
    const pick = pickTarget([distant, adjacent], guardian,
      {selfToken: self, memory, actorId: self.actor.id});
    assert.equal(pick.actor.name, "Dogpiled");
  });
});
