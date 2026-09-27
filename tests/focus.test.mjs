/** Tests for GM focus fire: the designated target overrides scoring, works across
 *  dispositions, falls back when down, and still obeys physical attack gates. */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeEnemyEntry, resetWorld, TOKEN_DISPOSITIONS} from "./helpers/mock.mjs";
import {standardActions, makeSnapshot} from "./helpers/world.mjs";
import {decide} from "../scripts/decision.js";

function actorWith(opts = {}) {
  const actor = makeActor({name: opts.name ?? "Hunter", flags: {auto: true}});
  actor.actions = opts.actions ?? standardActions();
  return actor;
}

function entryWithId(entry, id) {
  entry.tokenDocument = {...(entry.tokenDocument ?? {x: 0, y: 0}), id};
  return entry;
}

function ctx(focus = null) {
  return {budgetFeet: 48, rejected: new Set(), memory: {buffsUsed: new Set()}, focus};
}

describe("decision: GM focus fire", () => {
  beforeEach(() => resetWorld());

  test("the focused target wins even when it scores worse", () => {
    const actor = actorWith();
    const near = entryWithId(makeEnemyEntry(makeActor({name: "Near", disposition: TOKEN_DISPOSITIONS.FRIENDLY}), {distance: 4}), "tokNear");
    const far = entryWithId(makeEnemyEntry(makeActor({name: "Far", disposition: TOKEN_DISPOSITIONS.FRIENDLY}), {distance: 30}), "tokFar");
    const snap = {...makeSnapshot(actor, [near, far]), all: [near, far]};
    const plan = decide(actor, snap, ctx({tokenId: "tokFar"}));
    assert.equal(plan.target.actor.name, "Far"); // focused despite the worse score
    assert.equal(plan.type, "move"); // ...and approached "as needed"
  });

  test("focus works on a neutral-disposition token that normal targeting would skip", () => {
    const actor = actorWith();
    const neutral = entryWithId(makeEnemyEntry(makeActor({name: "Bystander", disposition: TOKEN_DISPOSITIONS.NEUTRAL}), {distance: 6}), "tokNeutral");
    const snap = {...makeSnapshot(actor, []), all: [neutral]}; // neutral is not in enemies[]
    const plan = decide(actor, snap, ctx({tokenId: "tokNeutral"}));
    assert.equal(plan.target.actor.name, "Bystander");
  });

  test("a downed focus target falls back to normal targeting", () => {
    const actor = actorWith();
    const down = entryWithId(makeEnemyEntry(makeActor({name: "Down", disposition: TOKEN_DISPOSITIONS.FRIENDLY}), {distance: 4}), "tokDown");
    down.incapacitated = true;
    const other = entryWithId(makeEnemyEntry(makeActor({name: "Other", disposition: TOKEN_DISPOSITIONS.FRIENDLY}), {distance: 8}), "tokOther");
    const snap = {...makeSnapshot(actor, [other]), all: [down, other]};
    const plan = decide(actor, snap, ctx({tokenId: "tokDown"}));
    assert.equal(plan.target.actor.name, "Other");
  });

  test("a focus target behind a wall is approached, not attacked", () => {
    const actor = actorWith();
    const hidden = entryWithId(makeEnemyEntry(makeActor({name: "Indoors", disposition: TOKEN_DISPOSITIONS.FRIENDLY}), {distance: 6}), "tokHide");
    hidden.sightBlocked = true;
    const snap = {...makeSnapshot(actor, [hidden]), all: [hidden]};
    const plan = decide(actor, snap, ctx({tokenId: "tokHide"}));
    assert.notEqual(plan?.type, "attack");
  });

  test("no focus set: normal scoring applies", () => {
    const actor = actorWith();
    const near = entryWithId(makeEnemyEntry(makeActor({name: "Near", disposition: TOKEN_DISPOSITIONS.FRIENDLY}), {distance: 4}), "tokNear");
    const snap = {...makeSnapshot(actor, [near]), all: [near]};
    const plan = decide(actor, snap, ctx(null));
    assert.equal(plan.target.actor.name, "Near");
  });
});
