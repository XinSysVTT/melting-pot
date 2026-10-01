/** Tests for AOE threat memory (M13): threat regions, shape tests, path avoidance. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeToken, resetWorld, nextId, canvasState, TOKEN_DISPOSITIONS} from "./helpers/mock.mjs";

import {regionThreats, pointInRegionShape, pointInRegionThreats} from "../scripts/compat.js";
import {approachStep, engageCell} from "../scripts/movement.js";
import {cellCenter} from "../scripts/utils.js";

const gridPx = () => canvasState.size;

describe("threat shapes", () => {
  test("rectangle contains points inside its bounds only", () => {
    const rect = {type: "rectangle", data: {x: 100, y: 100, width: 200, height: 100}};
    assert.equal(pointInRegionShape(rect, {x: 150, y: 150}), true);
    assert.equal(pointInRegionShape(rect, {x: 100, y: 100}), true, "edges count as inside");
    assert.equal(pointInRegionShape(rect, {x: 99, y: 150}), false);
    assert.equal(pointInRegionShape(rect, {x: 301, y: 150}), false);
  });

  test("circle contains points within the radius", () => {
    const circle = {type: "circle", data: {x: 0, y: 0, radius: 50}};
    assert.equal(pointInRegionShape(circle, {x: 30, y: 30}), true);
    assert.equal(pointInRegionShape(circle, {x: 60, y: 0}), false);
  });

  test("ellipse uses its two radii", () => {
    const ellipse = {type: "ellipse", data: {x: 0, y: 0, radiusX: 100, radiusY: 20}};
    assert.equal(pointInRegionShape(ellipse, {x: 90, y: 5}), true);
    assert.equal(pointInRegionShape(ellipse, {x: 90, y: 30}), false);
  });

  test("polygon ray-casts a triangle", () => {
    const tri = {type: "polygon", data: {points: [0, 0, 100, 0, 100, 100]}};
    assert.equal(pointInRegionShape(tri, {x: 50, y: 20}), true);
    assert.equal(pointInRegionShape(tri, {x: 10, y: 90}), false);
  });

  test("unknown shapes fail open (not feared)", () => {
    assert.equal(pointInRegionShape({type: "tube", data: {}}, {x: 1, y: 1}), false);
  });

  test("pointInRegionThreats spans all regions and shapes", () => {
    const threats = [
      {uuid: "a", shapes: [{type: "circle", data: {x: 0, y: 0, radius: 10}}]},
      {uuid: "b", shapes: [{type: "rectangle", data: {x: 100, y: 100, width: 10, height: 10}}]}
    ];
    assert.equal(pointInRegionThreats(threats, {x: 105, y: 105}), true);
    assert.equal(pointInRegionThreats(threats, {x: 5, y: 5}), true);
    assert.equal(pointInRegionThreats(threats, {x: 50, y: 50}), false);
    assert.equal(pointInRegionThreats([], {x: 5, y: 5}), false);
  });
});

describe("regionThreats: attribution", () => {
  test("regions without a spell reference or hazard behavior are ignored", () => {
    resetWorld();
    canvasState.scene.regions = [{uuid: nextId("rgn"), name: "Decor", shapes: [{type: "rectangle", data: {x: 0, y: 0, width: 100, height: 100}}], behaviors: []}];
    assert.deepEqual(regionThreats(), []);
  });

  test("a region referenced by a spell effect is a threat", () => {
    resetWorld();
    const caster = makeActor({name: "Pyromancer"});
    makeToken(caster, {x: 1000, y: 1000});
    const uuid = nextId("rgn");
    caster.effects = [{name: "Flame Aura", origin: "Actor.xyz", system: {regions: [uuid]}}];
    canvasState.scene.regions = [{uuid, name: "Flame Zone", shapes: [{type: "circle", data: {x: 1000, y: 1000, radius: 60}}], behaviors: []}];
    const threats = regionThreats();
    assert.equal(threats.length, 1);
    assert.equal(threats[0].name, "Flame Zone");
    assert.match(threats[0].sources[0], /Flame Aura/);
    assert.match(threats[0].sources[0], /Pyromancer/);
  });

  test("a hazard behavior makes a region a threat", () => {
    resetWorld();
    canvasState.scene.regions = [{
      uuid: nextId("rgn"), name: "Burning Ground",
      shapes: [{type: "rectangle", data: {x: 0, y: 0, width: 40, height: 40}}],
      behaviors: [{type: "crucible.hazard", name: "Burning ground"}]
    }];
    const threats = regionThreats();
    assert.equal(threats.length, 1);
    assert.match(threats[0].sources[0], /Burning ground/);
  });

  test("when the spell effect ends, its region is no longer feared", () => {
    resetWorld();
    const caster = makeActor({name: "Pyromancer"});
    makeToken(caster, {x: 1000, y: 1000});
    const uuid = nextId("rgn");
    caster.effects = [{name: "Flame Aura", system: {regions: [uuid]}}];
    canvasState.scene.regions = [{uuid, name: "Flame Zone", shapes: [{type: "circle", data: {x: 1000, y: 1000, radius: 60}}], behaviors: []}];
    assert.equal(regionThreats().length, 1);
    caster.effects = []; // the spell's effect expired — the region lingers on the scene
    assert.equal(regionThreats().length, 0);
  });
});

describe("movement: threat avoidance", () => {
  function fearedBand(shapes) {
    const threats = [{uuid: "band", name: "band", shapes}];
    return (cell) => pointInRegionThreats(threats, cellCenter(cell, gridPx()));
  }

  test("BFS routes around a threatened band when a safe path exists", () => {
    resetWorld();
    const hero = makeActor({name: "H"});
    const heroDoc = makeToken(hero, {x: 1000, y: 1000});
    // a vertical band of fire at col 60, rows 44-56
    const avoid = fearedBand([{type: "rectangle", data: {x: 60 * gridPx(), y: 44 * gridPx(), width: gridPx(), height: 13 * gridPx()}}]);
    const step = approachStep({col: 50, row: 50}, {col: 70, row: 50}, 18, heroDoc, null, avoid);
    assert.ok(step.cell);
    assert.equal(avoid(step.cell), false, "the hop lands outside the threatened band");
  });

  test("no safe route exists — the actor still advances instead of freezing", () => {
    resetWorld();
    const hero = makeActor({name: "H"});
    const heroDoc = makeToken(hero, {x: 1000, y: 1000});
    // a full-height wall of fire separating the scene in two
    const avoid = fearedBand([{type: "rectangle", data: {x: 60 * gridPx(), y: 0, width: gridPx(), height: 4000}}]);
    const step = approachStep({col: 50, row: 50}, {col: 70, row: 50}, 18, heroDoc, null, avoid);
    assert.ok(step.cell, "singed beats frozen");
  });

  test("without threats the avoid predicate is absent and pathing is unchanged", () => {
    resetWorld();
    const hero = makeActor({name: "H"});
    const heroDoc = makeToken(hero, {x: 1000, y: 1000});
    const step = approachStep({col: 50, row: 50}, {col: 58, row: 50}, 18, heroDoc, null);
    assert.equal(step.reached, true);
    assert.equal(step.cell.col, 58);
  });

  test("engageCell steps aside from a threatened engagement cell", () => {
    resetWorld();
    const hero = makeActor({name: "H"});
    const heroDoc = makeToken(hero, {x: 50 * gridPx(), y: 50 * gridPx()});
    const foe = makeActor({name: "Foe", disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    const foeDoc = makeToken(foe, {x: 55 * gridPx(), y: 50 * gridPx()});
    // fire on the nearest engagement cell (54, 50)
    const avoid = fearedBand([{type: "rectangle", data: {x: 54 * gridPx(), y: 50 * gridPx(), width: gridPx(), height: gridPx()}}]);
    const cell = engageCell({col: 50, row: 50}, {col: 55, row: 50}, heroDoc, foeDoc, avoid);
    assert.ok(cell);
    assert.equal(avoid(cell), false, "engages from a cell outside the fire");
    const open = engageCell({col: 50, row: 50}, {col: 55, row: 50}, heroDoc, foeDoc);
    assert.deepEqual(cell, open, "without threats the usual nearest cell wins");
  });
});
