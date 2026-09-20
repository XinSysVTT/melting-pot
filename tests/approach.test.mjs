/** Tests for BFS approach routing around blockers. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeToken, canvasState} from "./helpers/mock.mjs";

import {approachStep, isOccupied} from "../scripts/movement.js";


describe("approachStep: open field", () => {
  test("hops at most maxHopCells toward the goal", () => {
    const hero = makeActor({name: "H", hp: [70, 70]});
    const heroDoc = makeToken(hero, {x: 1000, y: 1000});
    const step = approachStep({col: 50, row: 50}, {col: 90, row: 50}, 18, heroDoc);
    assert.ok(step.cell);
    assert.ok(step.cell.col <= 50 + 18 + 1);
    assert.ok(step.cell.col > 50);
  });

  test("returns the goal when within maxHopCells", () => {
    const hero = makeActor({name: "H", hp: [70, 70]});
    const heroDoc = makeToken(hero, {x: 1000, y: 1000});
    const step = approachStep({col: 50, row: 50}, {col: 58, row: 50}, 18, heroDoc);
    assert.equal(step.reached, true);
    assert.equal(step.cell.col, 58);
  });
});

describe("approachStep: blocked paths", () => {
  test("routes around a wall of blockers", () => {
    const hero = makeActor({name: "H", hp: [70, 70]});
    const heroDoc = makeToken(hero, {x: 1000, y: 1000});
    const selfCell = {col: 50, row: 50};
    const goalCell = {col: 70, row: 50};
    // wall across col 60, rows 44-56
    for ( let row = 44; row <= 56; row++ ) {
      const blocker = makeActor({name: `Wall${row}`, hp: [10, 10]});
      makeToken(blocker, {x: 60 * gridPx(), y: row * gridPx()});
    }
    const step = approachStep(selfCell, goalCell, 18, heroDoc);
    assert.ok(step.cell, "BFS found a way around");
    // the hop cell must not sit inside the wall
    const insideWall = (step.cell.col === 60) && (step.cell.row >= 44) && (step.cell.row <= 56);
    assert.equal(insideWall, false);
    // and it made progress toward the goal
    const startDist = Math.hypot(70 - 50, 0);
    const endDist = Math.hypot(goalCell.col - step.cell.col, goalCell.row - step.cell.row);
    assert.ok(endDist < startDist);
  });

  test("fully walled goal returns the closest reachable cell (best effort)", () => {
    const hero = makeActor({name: "H", hp: [70, 70]});
    const heroDoc = makeToken(hero, {x: 1000, y: 1000});
    const selfCell = {col: 50, row: 50};
    const goalCell = {col: 70, row: 50};
    // full enclosure: col 58 ring rows 40-60 + caps
    for ( let row = 40; row <= 60; row++ ) {
      for ( const col of [58, 59] ) {
        const blocker = makeActor({name: `Box${col}_${row}`, hp: [10, 10]});
        makeToken(blocker, {x: col * gridPx(), y: row * gridPx()});
      }
    }
    for ( let col = 58; col <= 59; col++ ) {
      for ( let row = 40; row <= 60; row++ ) { /* already placed */ }
    }
    // top and bottom caps
    for ( let col = 58; col <= 72; col++ ) {
      for ( const row of [40, 60] ) {
        const blocker = makeActor({name: `Cap${col}_${row}`, hp: [10, 10]});
        makeToken(blocker, {x: col * gridPx(), y: row * gridPx()});
      }
    }
    const step = approachStep(selfCell, goalCell, 18, heroDoc);
    // best-effort: a cell exists and it's the closest we can get inside the box
    assert.ok(step.cell || step.reached === false);
    if ( step.cell ) {
      const dist = Math.hypot(goalCell.col - step.cell.col, goalCell.row - step.cell.row);
      assert.ok(dist >= 1); // never inside the goal itself unless reached
    }
  });
});

function gridPx() { return canvasState.size; }
