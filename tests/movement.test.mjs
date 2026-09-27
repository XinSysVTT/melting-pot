/** Tests for movement planning: engagement, standoff, fleeing, spacing. */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeToken, canvasState, resetWorld, TOKEN_DISPOSITIONS} from "./helpers/mock.mjs";

import {engageCell, standoffCell, fleeCell, nearestFreeCell, rotationTowards, approachStep, standCell, moveTowards} from "../scripts/movement.js";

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

describe("movement: wall-aware pathing", () => {
  // Mock grid: size 20px, distance 1ft/cell. Cell (c,r) center = (c*20+10, r*20+10).
  // A mock Token#checkCollision (the API compat.moveBlocked uses) blocks segments
  // crossing the given wall lines.
  function installWalls(selfDoc, walls) {
    selfDoc.object.checkCollision = (dest, {origin} = {}) => {
      if ( !origin ) return false;
      return walls.some(({x, y, span, min, max}) => {
        if ( x !== undefined ) { // vertical wall at x, spanning y in [min,max]
          if ( ((origin.x < x) === (dest.x < x)) ) return false;
          const t = (x - origin.x) / (dest.x - origin.x);
          const yAt = origin.y + (t * (dest.y - origin.y));
          return (yAt >= min) && (yAt <= max);
        }
        if ( ((origin.y < y) === (dest.y < y)) ) return false; // horizontal wall at y
        const t = (y - origin.y) / (dest.y - origin.y);
        const xAt = origin.x + (t * (dest.x - origin.x));
        return (xAt >= min) && (xAt <= max);
      });
    };
  }

  test("BFS routes around a wall instead of hitting it", () => {
    resetWorld();
    const actor = makeActor({name: "Walker"});
    const selfToken = makeToken(actor, {x: 1000, y: 1000}); // cell 50,50
    // Wall on the col 52/53 boundary blocking rows 49-51 including the diagonal
    // edge crossings at y=980/1040 (rows 48 and 52 stay open)
    installWalls(selfToken, [{x: 1060, min: 975, max: 1045}]);
    const step = approachStep({col: 50, row: 50}, {col: 54, row: 50}, 3, selfToken, null);
    assert.equal(step.reached, true);
    // The hop must not land beyond the wall inside the blocked band (rows 49-51) —
    // legal detours go over the top (row 48) or around the bottom (row 52+)
    const past = (step.cell.col >= 53) && (step.cell.row >= 49) && (step.cell.row <= 51);
    assert.equal(past, false, `hop ${JSON.stringify(step.cell)} crosses the wall`);
  });

  test("a fully walled-off goal falls back to the closest reachable cell", () => {
    resetWorld();
    const actor = makeActor({name: "Boxed Out"});
    const selfToken = makeToken(actor, {x: 1000, y: 1000});
    // A closed box around cells (53..54, 49..51): the goal is unreachable. Top and
    // bottom walls run to the scene edge so there is no way around them.
    installWalls(selfToken, [
      {x: 1060, min: 975, max: 1045}, {x: 1100, min: 975, max: 1045},
      {y: 980, min: 1055, max: 4000}, {y: 1040, min: 1055, max: 4000}
    ]);
    const step = approachStep({col: 50, row: 50}, {col: 54, row: 50}, 8, selfToken, null);
    assert.equal(step.reached, false);
    assert.deepEqual(step.cell, {col: 52, row: 50}); // closest reachable, pressed against the wall
  });

  test("without collision data the straight path is unchanged", () => {
    resetWorld();
    const actor = makeActor({name: "Free"});
    const selfToken = makeToken(actor, {x: 1000, y: 1000}); // object has no checkCollision
    const step = approachStep({col: 50, row: 50}, {col: 54, row: 50}, 3, selfToken, null);
    assert.equal(step.reached, true);
    assert.equal(step.cell.col, 53); // 3 cells east — BFS tie-breaks the row on its own
  });

  test("stand-up shuffle refuses to step through a wall", () => {
    resetWorld();
    const actor = makeActor({name: "Shuffler"});
    const selfToken = makeToken(actor, {x: 1000, y: 1000});
    // Wall just east, covering the east and northeast step crossings (y=1010/1000)
    // but leaving the southeast crossing (y=1020) open
    installWalls(selfToken, [{x: 1020, min: 975, max: 1015}]);
    const cell = standCell({col: 50, row: 50}, {col: 54, row: 50}, selfToken, null);
    assert.deepEqual(cell, {col: 51, row: 51}); // southeast — toward the target, around the wall
  });
});

describe("movement: blocked-approach safety", () => {
  beforeEach(() => resetWorld());

  // Regression: v0.16.1 crashed here with "Assignment to constant variable" —
  // desiredElevation is set on nearly every approach, and a fully-blocked move
  // (wall, crowded doorway) hit the vertical-retry path that reassigned a const.
  test("a fully blocked approach returns moved 0 instead of throwing", async () => {
    const actor = makeActor({name: "Stuck", hp: [70, 70]});
    const selfToken = makeToken(actor, {x: 1000, y: 1000});
    const selfDoc = selfToken.document ?? selfToken;
    selfDoc.elevation = 5;
    const foe = makeActor({name: "Foe", disposition: TOKEN_DISPOSITIONS.FRIENDLY});
    const foeToken = makeToken(foe, {x: 1060, y: 1000});
    const foeDoc = foeToken.document ?? foeToken;
    selfDoc.move = async () => false; // Foundry refuses every movement

    const entry = {
      actor: foe,
      tokenDocument: foeDoc,
      token: foeToken,
      disposition: TOKEN_DISPOSITIONS.HOSTILE,
      distanceFeet: 3,
      healthPct: 1,
      incapacitated: false,
      cell: {col: 53, row: 50},
      elevation: 0,
      levelId: null,
      sameLevel: true,
      verticalDeltaFt: -5,
      sightBlocked: false
    };
    const plan = {
      type: "move", target: entry,
      profile: {prefersRanged: false, standoffPct: 0},
      reason: "attack", desiredRange: 0,
      desiredElevation: 0 // elevation request present — the crash trigger
    };
    const result = await moveTowards(
      {self: selfDoc, selfToken},
      plan, 48);
    assert.deepEqual(result, {moved: 0, reason: "blocked"});
  });
});
