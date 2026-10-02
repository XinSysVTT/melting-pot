/** Tests for the Crucible compat layer: affordability, ranges, classification. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeSpell, TOKEN_DISPOSITIONS} from "./helpers/mock.mjs";

import {isAffordable, attackRangeFeet, spellKind, healthFraction, isAttackAction, dispositionTowards, moveTokenTo, edgeDistanceFeet, taxonomyOf, actorTalents, threatRank, groupMembers} from "../scripts/compat.js";

describe("compat: affordability", () => {
  test("checks action, focus and heroism pools", () => {
    const actor = makeActor({ap: [3, 6], focus: [1, 5], heroism: [0, 2]});
    const cheap = {cost: {action: 3, focus: 1}};
    const tooExpensive = {cost: {action: 4, focus: 1}};
    const needsFocus = {cost: {action: 1, focus: 2}};
    const needsHeroism = {cost: {action: 1, heroism: 1}};
    assert.equal(isAffordable(cheap, actor), true);
    assert.equal(isAffordable(tooExpensive, actor), false);
    assert.equal(isAffordable(needsFocus, actor), false);
    assert.equal(isAffordable(needsHeroism, actor), false);
  });
});

describe("compat: ranges", () => {
  test("numeric range.maximum is used directly", () => {
    const actor = makeActor({});
    const action = {range: {maximum: 30}};
    assert.equal(attackRangeFeet(action, actor), 30);
  });

  test("non-numeric range yields null", () => {
    const actor = makeActor({});
    assert.equal(attackRangeFeet({range: {maximum: null}}, actor), null);
  });
});

describe("compat: health fractions", () => {
  test("standard actors use health", () => {
    const actor = makeActor({hp: [35, 70]});
    assert.equal(healthFraction(actor), 0.5);
  });

  test("reserve-pool actors use wounds (heroes, Important adversaries)", () => {
    const actor = makeActor({hp: [0, 0], wounds: [3, 12]});
    assert.equal(healthFraction(actor), 0.75);
  });

  test("an empty-pool actor reports full health", () => {
    const actor = makeActor({hp: [0, 0]});
    assert.equal(healthFraction(actor), 1);
  });
});

describe("compat: spell classification", () => {
  test("damage.restoration marks a heal", () => {
    const heal = {usage: {}, damage: {restoration: true}, target: {type: "pulse"}};
    assert.equal(spellKind(heal), "heal");
  });

  test("self-targeted actions are buffs", () => {
    const buff = {usage: {isAttack: false}, target: {type: "self"}};
    assert.equal(spellKind(buff), "buff");
  });

  test("region target types are region", () => {
    const region = {usage: {isAttack: true}, target: {type: "pulse"}};
    assert.equal(spellKind(region), "region");
  });

  test("attacking single-target spells are attacks", () => {
    const attack = {usage: {isAttack: true, restoration: false}, target: {type: "single"}};
    assert.equal(spellKind(attack), "attack");
  });

  test("isAttackAction follows prepared usage", () => {
    assert.equal(isAttackAction({usage: {isAttack: true}}), true);
    assert.equal(isAttackAction({usage: {isAttack: false}}), false);
    assert.equal(isAttackAction({usage: {}}), false);
  });
});

describe("compat: allegiance", () => {
  test("hostile vs friendly is hostile", () => {
    const brute = makeActor({disposition: TOKEN_DISPOSITIONS.HOSTILE});
    const hero = makeActor({disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    assert.equal(dispositionTowards(brute, hero), TOKEN_DISPOSITIONS.HOSTILE);
    assert.equal(dispositionTowards(hero, brute), TOKEN_DISPOSITIONS.HOSTILE);
  });

  test("same-disposition friendlies are allies", () => {
    const a = makeActor({disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    const b = makeActor({disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    assert.equal(dispositionTowards(a, b), TOKEN_DISPOSITIONS.FRIENDLY);
  });

  test("hostiles see hostiles as allies", () => {
    const a = makeActor({disposition: TOKEN_DISPOSITIONS.HOSTILE});
    const b = makeActor({disposition: TOKEN_DISPOSITIONS.HOSTILE});
    assert.equal(dispositionTowards(a, b), TOKEN_DISPOSITIONS.FRIENDLY);
  });
});

describe("compat: moveTokenTo", () => {
  test("converts the intended center to the top-left waypoint move() expects", async () => {
    let received = null;
    const doc = {
      width: 4,
      height: 4,
      move: async (wp) => { received = wp; return true; }
    };
    // mock canvas.dimensions.size = 20 → a size-4 footprint offsets by 40px
    const ok = await moveTokenTo(doc, 100, 60);
    assert.equal(ok, true);
    assert.deepEqual(received, {x: 60, y: 20});
  });

  test("reports blocked when move() refuses, without teleporting", async () => {
    const doc = {
      width: 1,
      height: 1,
      x: 100,
      y: 100,
      move: async () => false,
      update: async (data) => { Object.assign(doc, data); }
    };
    const ok = await moveTokenTo(doc, 200, 100);
    assert.equal(ok, false);
    assert.equal(doc.x, 100); // no teleport fail-safe
  });
});

describe("compat: edge distance", () => {
  test("subtracts both footprints' radii from the center distance", () => {
    // two size-4 tokens, centers 4 ft apart on the 1ft mock grid → touching edges
    const a = {width: 4};
    const b = {width: 4};
    assert.equal(edgeDistanceFeet(4, a, b), 0);
    assert.equal(edgeDistanceFeet(7.5, a, b), 3.5);
  });

  test("width-1 tokens lose half a foot per side on the mock grid", () => {
    assert.equal(edgeDistanceFeet(3, {width: 1}, {width: 1}), 2);
  });
});

describe("compat: elevation waypoints", () => {
  test("an elevation request rides the move waypoint with its action", async () => {
    let received = null;
    const doc = { width: 4, height: 4, move: async (wp) => { received = wp; return true; } };
    await moveTokenTo(doc, 100, 60, { elevation: 12, action: "fly" });
    assert.deepEqual(received, { x: 60, y: 20, elevation: 12, action: "fly" });
  });

  test("no elevation request keeps the waypoint planar", async () => {
    let received = null;
    const doc = { width: 1, height: 1, move: async (wp) => { received = wp; return true; } };
    await moveTokenTo(doc, 100, 60);
    assert.deepEqual(received, { x: 90, y: 50 });
    assert.equal("elevation" in received, false);
  });
});

describe("compat: taxonomy, talents & groups (pre-staged seams)", () => {
  test("taxonomyOf returns the embedded taxonomy data, null when absent", () => {
    const wild = makeActor({name: "Wolf"});
    wild.system.details = {taxonomy: {name: "Beast", category: "beast"}};
    assert.deepEqual(taxonomyOf(wild), {name: "Beast", category: "beast"});
    const bare = makeActor({name: "Bare"});
    assert.equal(taxonomyOf(bare), null);
  });

  test("actorTalents lists talent item names", () => {
    const actor = makeActor({name: "Winged"});
    actor.items.push({type: "talent", name: "Flight", id: "t1"});
    actor.items.push({type: "weapon", name: "Claw", id: "w1"});
    assert.deepEqual(actorTalents(actor), ["Flight"]);
    assert.deepEqual(actorTalents(makeActor({name: "Plain"})), []);
  });

  test("threatRank reads the advancement rank, defaulting to normal", () => {
    assert.equal(threatRank(makeActor({rank: "boss"})), "boss");
    assert.equal(threatRank(makeActor({})), "normal");
    assert.equal(threatRank(null), "normal");
  });

  test("groupMembers resolves the prepared member set", () => {
    const memberA = makeActor({name: "Member A"});
    const memberB = makeActor({name: "Member B"});
    const group = makeActor({name: "Gang", type: "group"});
    group.system.actors = new Set([memberA, memberB]);
    group.system.members = [{actorId: memberA.id}, {actorId: memberB.id}];
    assert.deepEqual(groupMembers(group), [memberA, memberB]);
  });

  test("groupMembers falls back to resolving member ids", () => {
    const member = makeActor({name: "Solo"});
    const group = makeActor({name: "Duo", type: "group"});
    delete group.system.actors;
    group.system.members = [{actorId: member.id}, {actorId: "missing"}];
    game.actors = {get: (id) => (id === member.id ? member : null)};
    assert.deepEqual(groupMembers(group), [member]);
  });

  test("groupMembers is null for non-group actors", () => {
    assert.equal(groupMembers(makeActor({name: "Lone"})), null);
  });
});
