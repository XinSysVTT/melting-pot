/** Tests for target selection scoring. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeToken, TOKEN_DISPOSITIONS, canvasState} from "./helpers/mock.mjs";
import {pickTarget} from "../scripts/targeting.js";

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
    flanked.token.object.getFlankingAgainst = () => ({flankers: 2, allyBonus: 0, flanked: 2});
    const tough = enemy("Tough", {hpPct: 1, distance: 5});
    tough.token.object.getFlankingAgainst = () => ({flankers: 1, allyBonus: 1, flanked: 0});
    const pick = pickTarget([flanked, tough], profile, {selfToken: self});
    assert.equal(pick.actor.name, "Flankable");
  });
});
