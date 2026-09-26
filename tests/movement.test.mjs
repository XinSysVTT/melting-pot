/** Tests for movement planning: engagement, standoff, fleeing, spacing. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeToken, canvasState, TOKEN_DISPOSITIONS} from "./helpers/mock.mjs";

import {engageCell, standoffCell, fleeCell, nearestFreeCell, rotationTowards} from "../scripts/movement.js";

const size = () => canvasState.size;
const distance = () => canvasState.distance;

describe("movement: engagement cells", () => {
  test("finds a free cell adjacent to the target", () => {
    const hero = makeActor({name: "H", hp: [70, 70]});
    const heroToken = makeToken(hero, {x: 1000, y: 1000});
    const brute = makeActor({name: "B", hp: [100, 100]});
    const bruteToken = makeToken(brute, {x: 1400, y: 1000});
    const cell = engageCell({col: 50, row: 50}, {col: 70, row: 50}, heroToken.document ?? heroToken);
    assert.ok(cell);
    const cheb = Math.max(Math.abs(cell.col - 70), Math.abs(cell.row - 50));
    assert.ok(cheb <= 2); // within engagement ring
  });

  test("never picks the cell the actor already occupies", () => {
    const hero = makeActor({name: "H", hp: [70, 70]});
    const heroToken = makeToken(hero, {x: 1380, y: 1000}); // adjacent to target already
    const cell = engageCell({col: 69, row: 50}, {col: 70, row: 50}, heroToken.document ?? heroToken);
    // already engaged → no strictly-closer cell exists
    assert.equal(cell, null);
  });

  test("spacing: rejects cells within one cell of another creature", () => {
    const hero = makeActor({name: "H", hp: [70, 70]});
    const heroToken = makeToken(hero, {x: 1000, y: 1000});
    const blocker = makeActor({name: "Blocker", hp: [50, 50]});
    makeToken(blocker, {x: 1360, y: 960}); // sits on the nearest approach cell
    const cell = engageCell({col: 50, row: 50}, {col: 70, row: 50}, heroToken.document ?? heroToken);
    if ( cell ) {
      // whatever cell is picked, it must keep distance from the blocker's cell (col 68, row 48)
      const cheb = Math.max(Math.abs(cell.col - 68), Math.abs(cell.row - 48));
      assert.ok(cheb > 1);
    }
  });
});

describe("movement: standoff cells (artillery)", () => {
  test("holds at a fraction of the requested range from the target", () => {
    const hero = makeActor({name: "H", hp: [70, 70]});
    const heroToken = makeToken(hero, {x: 1000, y: 1000});
    const cell = standoffCell({col: 50, row: 50}, {col: 70, row: 50}, 10, size(), distance(), 60, heroToken.document ?? heroToken);
    assert.ok(cell);
    const d = Math.max(Math.abs(cell.col - 70), Math.abs(cell.row - 50));
    assert.ok(d >= 8 && d <= 12); // ~10 cells from the target
  });

  test("never proposes a cell closer than the standoff allows", () => {
    const hero = makeActor({name: "H", hp: [70, 70]});
    const heroToken = makeToken(hero, {x: 1340, y: 1000}); // 3 cells from target
    const cell = standoffCell({col: 67, row: 50}, {col: 70, row: 50}, 10, size(), distance(), 60, heroToken.document ?? heroToken);
    assert.ok(cell);
    const d = Math.max(Math.abs(cell.col - 70), Math.abs(cell.row - 50));
    assert.ok(d >= 5); // retreats to at least some distance
  });
});

describe("movement: fleeing", () => {
  test("runs away from the threat", () => {
    const hero = makeActor({name: "H", hp: [70, 70]});
    const heroToken = makeToken(hero, {x: 2000, y: 1500});
    const brute = makeActor({name: "Threat", hp: [100, 100]});
    const bruteToken = makeToken(brute, {x: 2100, y: 1500});
    const snap = {self: heroToken.document ?? heroToken};
    const plan = {target: {tokenDocument: bruteToken.document ?? bruteToken}};
    const cell = fleeCell(snap, plan, size(), distance(), 40);
    assert.ok(cell);
    assert.ok(cell.col < 100); // fled left, away from the threat on the right
  });
});

describe("movement: spacing", () => {
  test("nearestFreeCell skips the blocker's footprint neighborhood", () => {
    const hero = makeActor({name: "H", hp: [70, 70]});
    const heroToken = makeToken(hero, {x: 1000, y: 1000});
    const blocker = makeActor({name: "B", hp: [50, 50]});
    makeToken(blocker, {x: 1000, y: 1000});
    // Blocker sits exactly on the seed cell → cell itself and the immediate ring are
    // inside the footprint separation; the nearest free cell must be further out
    const cell = nearestFreeCell({col: 50, row: 50}, heroToken.document ?? heroToken);
    assert.ok(cell);
    const cellsAway = Math.hypot((cell.col + 0.5) * 20 - 1000, (cell.row + 0.5) * 20 - 1000) / 20;
    assert.ok(cellsAway >= 2); // footprint separation for two width-1 tokens
  });
});

describe("movement: facing while moving", () => {
  // Core's rule (token.mjs:4223): rotation = toDegrees(atan2(dy, dx)) - 90 —
  // rotation 0 faces south, 90 west, 180 north, 270 east.
  const C = {x: 100, y: 100};

  test("faces south (0°) when moving down", () => {
    assert.equal(rotationTowards(C, {x: 100, y: 200}), 0);
  });

  test("faces west (90°) when moving left", () => {
    assert.equal(rotationTowards(C, {x: 0, y: 100}), 90);
  });

  test("faces north (180°) when moving up", () => {
    assert.equal(rotationTowards(C, {x: 100, y: 0}), 180);
  });

  test("faces east (270°) when moving right", () => {
    assert.equal(rotationTowards(C, {x: 200, y: 100}), 270);
  });

  test("faces northeast (225°) on a diagonal", () => {
    assert.equal(rotationTowards(C, {x: 200, y: 0}), 225);
  });

  test("returns null for a zero-length direction", () => {
    assert.equal(rotationTowards(C, {x: 100, y: 100}), null);
  });
});
