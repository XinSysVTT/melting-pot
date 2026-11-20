/**
 * Melting Pot — movement.
 * Repositions the acting token toward/away from its target within a per-turn stride
 * budget. Crucible's own "move" action is NOT invoked: movement is a physical token
 * reposition constrained by the actor's stride-derived budget, executed through the
 * v14 pathfinding move workflow which handles walls and animation.
 *
 * Geometry model: TokenDocument#x/y is the token's TOP-LEFT corner (verified live
 * against v14); every distance here works in grid cells from token centers, and
 * footprint sizes (token width in cells) define non-overlap separation.
 */
import * as compat from "./compat.js";
import {tokenCenter, pointToCell, cellCenter, cellDistance, ringAround, sameCell, lerpPoint, delay} from "./utils.js";
import {TUNING} from "./tuning.js";
import {debug} from "./logger.js";

/* -------------------------------------------- */
/*  Footprint geometry                          */
/* -------------------------------------------- */

/** Half the token's footprint, in grid cells (minimum 1). */
export function tokenRadiusCells(doc) {
  return Math.ceil(((doc?.width ?? 1) / 2)) || 1;
}

/** Center distance (in cells) at which two creatures' edges just touch. */
export function separationCells(a, b) {
  const half = (doc) => Math.max(1, (doc?.width ?? 1) / 2);
  return half(a) + half(b);
}

/** True half-width sum (in cells) below which two square token footprints physically overlap. */
function physicalSeparationCells(a, b) {
  const half = (doc) => Math.max(0.5, (doc?.width ?? 1) / 2);
  return half(a) + half(b);
}

/** Does placing `selfDoc` at `point` physically overlap `doc` (or violate spacing when `!physicalOnly`)? */
function tokenBlocksPoint(selfDoc, point, doc, size, {physicalOnly = false} = {}) {
  const other = tokenCenter(doc);
  const dxCells = Math.abs(other.x - point.x) / size;
  const dyCells = Math.abs(other.y - point.y) / size;
  const minPhysical = physicalSeparationCells(selfDoc, doc) - 0.49;
  if ( Math.max(dxCells, dyCells) < minPhysical ) return true;
  if ( physicalOnly ) return false;
  const minCells = separationCells(selfDoc, doc) - 0.51;
  return Math.hypot(dxCells, dyCells) < minCells;
}

/** Would the actor's token visually overlap another creature's? (The current
 *  target is excluded unless physically overlapping its footprint.) */
export function isOverlapping(selfDoc, targetDoc = null) {
  return stackMatesOf(selfDoc, targetDoc).length > 0;
}

/** Tokens currently overlapping the actor's own footprint — these must not block
 *  the first escape steps, or a stacked pair could never separate. */
function stackMatesOf(selfDoc, targetDoc) {
  const g = compat.gridInfo();
  const selfCenter = tokenCenter(selfDoc);
  const mates = [];
  for ( const placeable of canvas.tokens?.placeables ?? [] ) {
    const doc = placeable.document ?? placeable;
    if ( selfDoc && (doc.id === selfDoc.id) ) continue;
    if ( doc.actor && compat.isDead(doc.actor) ) continue;
    const isTarget = !!(targetDoc && (doc.id === targetDoc.id));
    if ( tokenBlocksPoint(selfDoc, selfCenter, doc, g.size, {physicalOnly: isTarget}) ) {
      mates.push(doc);
    }
  }
  return mates;
}

/**
 * Is a cell free? A cell is occupied when any creature (other than the mover)
 * would overlap it: center distance closer than the two footprints allow.
 * Even when a target is in `skipDocs`, its physical square footprint cannot be
 * entered — tokens may stand edge-to-edge with their target, never inside it.
 */
export function isOccupied(cell, selfDoc, skipDocs = []) {
  const g = compat.gridInfo();
  const candidate = cellCenter(cell, g.size);
  const selfCenter = selfDoc ? tokenCenter(selfDoc) : null;
  const skipIds = new Set([selfDoc?.id, ...skipDocs.map(d => d?.id).filter(Boolean)]);
  for ( const placeable of canvas.tokens?.placeables ?? [] ) {
    const doc = placeable.document ?? placeable;
    if ( doc.id === selfDoc?.id ) continue;
    if ( doc.actor && compat.isDead(doc.actor) ) continue;
    const skipped = skipIds.has(doc.id);
    if ( skipped ) {
      // Never allow stepping into a target's physical footprint (unless already
      // stacked on it and stepping strictly outward).
      if ( tokenBlocksPoint(selfDoc, candidate, doc, g.size, {physicalOnly: true}) ) {
        if ( selfCenter && tokenBlocksPoint(selfDoc, selfCenter, doc, g.size, {physicalOnly: true}) ) {
          const other = tokenCenter(doc);
          const startCheb = Math.max(Math.abs(other.x - selfCenter.x), Math.abs(other.y - selfCenter.y)) / g.size;
          const nextCheb = Math.max(Math.abs(other.x - candidate.x), Math.abs(other.y - candidate.y)) / g.size;
          if ( nextCheb > startCheb + 0.01 ) continue;
        }
        return true;
      }
      continue;
    }
    if ( tokenBlocksPoint(selfDoc, candidate, doc, g.size) ) return true;
  }
  return false;
}

/** Nearest free cell to `cell`, honoring footprint separation. */
export function nearestFreeCell(cell, selfDoc, skipDocs = []) {
  if ( !isOccupied(cell, selfDoc, skipDocs) ) return cell;
  const candidates = ringAround(cell, 3)
    .filter(c => !isOccupied(c, selfDoc, skipDocs))
    .sort((a, b) => cellDistance(a, cell) - cellDistance(b, cell));
  return candidates[0] ?? null;
}

/* -------------------------------------------- */
/*  Goal cells                                  */
/* -------------------------------------------- */

/**
 * Melee positioning: stand edge-adjacent to the target's footprint. Candidates ring
 * the target at body-radius + own-radius (edges touching); the target itself is not
 * an obstacle, but every other creature is. Must land strictly closer than our
 * current center distance. Threatened cells (avoid) are only used when no safe
 * candidate exists — engaging beats standing frozen in the open.
 */
export function engageCell(selfCell, targetCell, selfDoc, targetDoc, avoid = null, flankers = []) {
  const g = compat.gridInfo();
  const targetCenter = cellCenter(targetCell, g.size);
  const selfCenter = cellCenter(selfCell, g.size);
  const minContact = physicalSeparationCells(selfDoc, targetDoc);
  // Desired distance: edges touching, but never closer than physical non-overlap allows.
  // On microgrids with odd-width tokens (e.g. width 3 + width 4), the physical half-width
  // sum can exceed the separation formula — desired must be at least minContact or no cell
  // can satisfy both the Chebyshev non-overlap filter and the distance band filter.
  const desired = Math.max(separationCells(selfDoc, targetDoc) - 0.51, minContact);
  const selfDist = Math.hypot(selfCenter.x - targetCenter.x, selfCenter.y - targetCenter.y) / g.size;
  const selfCheb = Math.max(Math.abs(selfCenter.x - targetCenter.x), Math.abs(selfCenter.y - targetCenter.y)) / g.size;
  if ( targetDoc && (selfCheb >= minContact - 0.49) && (Math.abs(selfDist - desired) <= 0.75) ) {
    return null;
  }
  // Search enough rings to cover the desired engagement distance plus margin.
  // On microgrids (1 ft/cell) with large tokens (width 4) the contact ring is far
  // from the target center — the old fixed maxRing missed it entirely.
  const maxRing = Math.ceil(desired) + 2;
  debug("engageCell: desired=", desired.toFixed(2), "minContact=", minContact.toFixed(2),
    "selfDist=", selfDist.toFixed(2), "maxRing=", maxRing,
    "selfW=", selfDoc?.width, "targetW=", targetDoc?.width);
  const allCells = ringAround(targetCell, maxRing);
  const candidates = allCells
    .map(c => {
      const center = cellCenter(c, g.size);
      const dx = Math.abs(center.x - targetCenter.x) / g.size;
      const dy = Math.abs(center.y - targetCenter.y) / g.size;
      return {
        cell: c,
        center,
        cheb: Math.max(dx, dy),
        dist: Math.hypot(center.x - targetCenter.x, center.y - targetCenter.y) / g.size
      };
    })
    .filter(o => o.cheb >= minContact - 0.49)
    .filter(o => Math.abs(o.dist - desired) <= 0.75)
    .filter(o => !isOccupied(o.cell, selfDoc, [targetDoc]))
    .filter(o => o.dist < selfDist - 0.01)
    .map(o => {
      // Flanking destinations (#13): travel cost in cells, discounted for cells
      // OPPOSITE an ally already engaged with the target (cosine of the angle
      // between candidate→target and ally→target; -1 = directly across). The
      // discount is capped by TUNING.movement.flankBiasCells, so a flank is only
      // taken when the detour is modest.
      const travel = Math.hypot(o.center.x - selfCenter.x, o.center.y - selfCenter.y) / g.size;
      let opposite = 0;
      for ( const f of flankers ) {
        const ax = f.x - targetCenter.x; const ay = f.y - targetCenter.y;
        const cx = o.center.x - targetCenter.x; const cy = o.center.y - targetCenter.y;
        const norm = Math.hypot(ax, ay) * Math.hypot(cx, cy);
        if ( norm > 0 ) opposite = Math.max(opposite, -((ax * cx) + (ay * cy)) / norm);
      }
      return {...o, cost: travel - (TUNING.movement.flankBiasCells * opposite)};
    })
    .sort((a, b) => a.cost - b.cost);
  if ( !candidates.length ) {
    debug("engageCell: 0 candidates after filters (allCells=", allCells.length, ")");
  }
  const safe = avoid ? candidates.filter(o => !avoid(o.cell)) : candidates;
  return (safe[0] ?? candidates[0])?.cell ?? null;
}

/**
 * Centers of living allies already engaged with the target (#13) — the anchors
 * an approaching melee combatant tries to stand across from.
 */
export function flankersOf(snap, targetDoc) {
  if ( !targetDoc ) return [];
  const out = [];
  for ( const a of snap?.allies ?? [] ) {
    if ( a.incapacitated || !a.tokenDocument ) continue;
    let d;
    try { d = compat.distanceFeet(a.tokenDocument, targetDoc); } catch { continue; }
    if ( Number.isFinite(d) && (d <= TUNING.targeting.meleeBandFeet) ) out.push(tokenCenter(a.tokenDocument));
  }
  return out;
}

/**
 * Post-attack cover (#34): find the nearest free, wall-reachable, non-threatened
 * cell within the remaining stride budget (capped at 4 cells) from which line of
 * sight to `threatDoc` is blocked. Null when no cover is nearby.
 */
export function coverCell(selfCell, threatDoc, selfDoc, budgetFeet, avoid = null) {
  if ( !selfCell || !threatDoc || !selfDoc || !(budgetFeet > 0) ) return null;
  const g = compat.gridInfo();
  const maxR = Math.min(Math.floor(budgetFeet / Math.max(g.distance, 0.5)), 4);
  if ( maxR < 1 ) return null;
  const selfCenter = cellCenter(selfCell, g.size);
  const selfLevel = selfDoc?.level ?? null;
  const candidates = ringAround(selfCell, maxR)
    .filter(c => {
      const cc = cellCenter(c, g.size);
      return (Math.hypot(cc.x - selfCenter.x, cc.y - selfCenter.y) / g.size) * g.distance <= budgetFeet + 0.01;
    })
    .filter(c => !isOccupied(c, selfDoc, []))
    .filter(c => !(avoid && avoid(c)))
    .filter(c => !wallBetween(selfDoc, selfCell, c, g.size))
    // Never step through a closed unlocked door for cover: opening it destroys the cover (#45)
    .filter(c => compat.closedUnlockedDoorsBetween(selfCenter, cellCenter(c, g.size), selfLevel).length === 0)
    .filter(c => compat.sightBlockedFromPoint(selfDoc, cellCenter(c, g.size), threatDoc) === true)
    .sort((a, b) => {
      const ca = cellCenter(a, g.size); const cb = cellCenter(b, g.size);
      return Math.hypot(ca.x - selfCenter.x, ca.y - selfCenter.y) - Math.hypot(cb.x - selfCenter.x, cb.y - selfCenter.y);
    });
  return candidates[0] ?? null;
}

/**
 * Number of BFS steps from `selfCell` to `goalCell`, or null when unreachable
 * within the search budget (#15 — level transitions by walking distance).
 */
export function pathCells(selfCell, goalCell, selfDoc) {
  const {path, reached} = approachStep(selfCell, goalCell, Infinity, selfDoc, null);
  return reached ? (path?.length ?? 0) : null;
}

/**
 * Stand-up shuffle: a free adjacent cell to step into when a prone actor stands up.
 * Any non-crawl movement stands a prone actor up (the system's own rule), so the
 * step only has to go somewhere legal — it prefers closing on the target. Null
 * when the actor is boxed in.
 */
export function standCell(selfCell, targetCell, selfDoc, targetDoc = null) {
  const skip = targetDoc ? [targetDoc] : [];
  const size = compat.gridInfo().size;
  return ringAround(selfCell, 1)
    .filter(c => (!targetCell || !sameCell(c, targetCell)) && !isOccupied(c, selfDoc, skip))
    .filter(c => !wallBetween(selfDoc, selfCell, c, size)) // no shuffling through walls
    // Euclidean (not the module's Chebyshev cellDistance) so "toward the target"
    // prefers the straight step over a diagonal tie; without a target every step
    // ties and ring order decides.
    .sort((a, b) => (targetCell
      ? (Math.hypot(a.col - targetCell.col, a.row - targetCell.row)
        - Math.hypot(b.col - targetCell.col, b.row - targetCell.row))
      : 0))[0] ?? null;
}

/**
 * Ranged positioning: hold at the standoff distance from the target's footprint
 * edge, along the target→self line. When already inside the standoff radius the
 * point lands beyond the current position — that is the kite-away behavior.
 * A threatened landing cell slides to the nearest safe alternative (the
 * threatened cell itself is the last resort).
 */
export function standoffCell(selfCell, targetCell, standoffFeet, size, distance, budgetFeet, selfDoc, targetDoc, avoid = null) {
  const selfCenter = cellCenter(selfCell, size);
  const targetCenter = cellCenter(targetCell, size);
  const feetToPx = size / distance;
  const edgeOffset = tokenRadiusCells(targetDoc) * size; // standoff measured from the body edge
  // Do NOT clamp standoffFeet to budgetFeet (#45): moveTowards clamps the hop to
  // budgetFeet afterward, whereas clamping standoffPx here shrinks t < 1 and walks
  // kiting ranged units TOWARD enemies.
  const standoffPx = (standoffFeet * feetToPx) + edgeOffset;
  const totalPx = Math.hypot(targetCenter.x - selfCenter.x, targetCenter.y - selfCenter.y);
  // Interpolate from the TARGET toward self, uncapped: when self is inside the
  // standoff radius, t > 1 lands BEYOND the current position — the kite-away.
  const t = totalPx > 0 ? standoffPx / totalPx : 0;
  const rawPoint = lerpPoint(targetCenter, selfCenter, t);
  const bounds = compat.gridBounds();
  const point = bounds
    ? {
      x: Math.min(Math.max(rawPoint.x, bounds.minX + size), bounds.maxX - size),
      y: Math.min(Math.max(rawPoint.y, bounds.minY + size), bounds.maxY - size)
    }
    : rawPoint;
  const cell = nearestFreeCell(pointToCell(point, size), selfDoc, [targetDoc]);
  if ( !cell || !avoid || !avoid(cell) ) return cell;
  return nearestSafeCell(cell, selfDoc, [targetDoc], avoid) ?? cell;
}

/**
 * Fleeing: run directly away from the nearest threat for as far as the budget
 * allows, staying inside the scene bounds — and out of any AOE threat region
 * when a safe flee cell exists.
 */
export function fleeCell(snap, plan, size, distance, budgetFeet, avoid = null) {
  const selfDoc = snap.self;
  const selfCenter = tokenCenter(selfDoc);
  const threatCenter = tokenCenter(plan.target.tokenDocument);
  const dx = selfCenter.x - threatCenter.x;
  const dy = selfCenter.y - threatCenter.y;
  const magnitude = Math.hypot(dx, dy) || 1;
  const budgetPx = budgetFeet * (size / distance);
  const bounds = compat.gridBounds();
  const margin = size;
  let destination = {
    x: selfCenter.x + (dx / magnitude) * budgetPx,
    y: selfCenter.y + (dy / magnitude) * budgetPx
  };
  if ( bounds ) {
    destination.x = Math.min(Math.max(destination.x, bounds.minX + margin), bounds.maxX - margin);
    destination.y = Math.min(Math.max(destination.y, bounds.minY + margin), bounds.maxY - margin);
  }
  const cell = nearestFreeCell(pointToCell(destination, size), selfDoc);
  if ( !cell || !avoid || !avoid(cell) ) return cell;
  return nearestSafeCell(cell, selfDoc, [], avoid) ?? cell;
}

/** Nearest cell around `cell` that is both free and not feared (avoid). Null
 *  when the whole ring is hostile territory. */
function nearestSafeCell(cell, selfDoc, skipDocs, avoid) {
  return ringAround(cell, 3)
    .filter(c => !isOccupied(c, selfDoc, skipDocs) && !avoid(c))
    .sort((a, b) => cellDistance(a, cell) - cellDistance(b, cell))[0] ?? null;
}


/**
 * BFS toward the goal over free cells (8-way), honoring footprint separation.
 * Edges crossing a movement-blocking wall are not traversed, so the path routes
 * around walls and the closest-reachable fallback is wall-aware. Returns the cell
 * the actor should hop to THIS move: at most maxHopCells steps along the path.
 * If the goal is unreachable, returns the closest reachable cell to the goal
 * instead — best effort, so actors still advance. `avoid` marks cells feared
 * (AOE threats): BFS never crosses them except onto the goal itself.
 * @returns {{cell: {col: number, row: number}|null, reached: boolean,
 *            path: {col: number, row: number}[]}} `path` is the full route from
 *            the first step after self to the returned cell (empty when lost).
 */
export function approachStep(selfCell, goalCell, maxHopCells, selfDoc, targetDoc, avoid = null) {
  const g = compat.gridInfo();
  const stackMates = stackMatesOf(selfDoc, targetDoc);
  const bounds = compat.gridBounds();
  const maxCols = Math.ceil((bounds?.maxX ?? 0) / g.size);
  const maxRows = Math.ceil((bounds?.maxY ?? 0) / g.size);
  const key = (c) => `${c.col},${c.row}`;
  const walkable = (cell) => {
    if ( bounds && ((cell.col < 0) || (cell.row < 0) || (cell.col >= maxCols) || (cell.row >= maxRows)) ) return false;
    if ( (cell.col === goalCell.col) && (cell.row === goalCell.row) ) {
      return !isOccupied(cell, selfDoc, [targetDoc, ...stackMates]);
    }
    if ( avoid && avoid(cell) ) return false; // feared ground is crossed only at the goal itself
    return !isOccupied(cell, selfDoc, [targetDoc, ...stackMates]);
  };
  const parents = new Map();
  const startDist = Math.hypot(goalCell.col - selfCell.col, goalCell.row - selfCell.row);
  const queue = [selfCell];
  parents.set(key(selfCell), null);
  let best = null;
  let bestDist = startDist;
  let nodes = 0;
  while ( queue.length && (nodes < 6000) ) {
    const cur = queue.shift();
    nodes++;
    const curDist = Math.hypot(cur.col - goalCell.col, cur.row - goalCell.row);
    if ( curDist < bestDist ) { bestDist = curDist; best = cur; }
    if ( (cur.col === goalCell.col) && (cur.row === goalCell.row) ) { best = cur; break; }
    for ( const n of ringAround(cur, 1) ) {
      const k = key(n);
      if ( parents.has(k) ) continue;
      if ( !walkable(n) ) continue;
      if ( wallBetween(selfDoc, cur, n, g.size) ) continue; // wall in the way — route around
      if ( segmentBlockedByToken(selfDoc, cur, n, g.size, [targetDoc, ...stackMates]) ) continue;
      parents.set(k, cur);
      queue.push(n);
    }
  }
  if ( !best ) return {cell: null, reached: false};
  const path = [];
  let cur = best;
  while ( cur && !((cur.col === selfCell.col) && (cur.row === selfCell.row)) ) {
    path.unshift(cur);
    cur = parents.get(key(cur)) ?? null;
    if ( path.length > 500 ) break;
  }
  const reached = (bestDist < 0.5);
  const hop = path[Math.min(maxHopCells, path.length) - 1] ?? null;
  return {cell: hop, reached, path};
}

/**
 * The farthest cell along a BFS path (capped at maxHopCells steps) whose
 * straight-line distance from the start still fits the remaining stride budget
 * and does not pass through a wall or another token's footprint.
 * Straight-line is the right measure — that is the displacement the engine books.
 * Prefixes may zigzag, so every cell is measured individually and the last one
 * inside the budget wins. Null when even the first step is unaffordable.
 */
function hopWithinBudget(path, selfCell, maxHopCells, budgetFeet, distance, selfDoc = null, targetDoc = null, size = null) {
  const maxCells = budgetFeet / distance;
  let hop = null;
  const n = Math.min(maxHopCells, path.length);
  const skip = targetDoc ? [targetDoc, ...stackMatesOf(selfDoc, targetDoc)] : stackMatesOf(selfDoc, null);
  for ( let i = 0; i < n; i++ ) {
    const c = path[i];
    if ( Math.hypot(c.col - selfCell.col, c.row - selfCell.row) > maxCells ) continue;
    if ( selfDoc && size && (i > 0) ) {
      if ( wallBetween(selfDoc, selfCell, c, size) ) break;
      if ( segmentBlockedByToken(selfDoc, selfCell, c, size, skip) ) break;
    }
    hop = c;
  }
  return hop;
}

/* -------------------------------------------- */
/*  Turn movement                               */
/* -------------------------------------------- */

/**
 * Move according to a move plan.
 * @param {object} snap      perception snapshot for the acting actor
 * @param {object} plan      {type:"move"|"flee", target, profile, reason, desiredRange,
 *                           goalCell?} — pursuit plans carry a goalCell and a target
 *                           that is only an identity (the hidden token's live position
 *                           must not influence the route)
 * @param {number} budgetFeet remaining repositioning budget this turn
 * @returns {Promise<{moved: number, verticalFt: number, reason: string}>}
 *   `moved` is PLANAR feet booked against the stride budget (0 when no move
 *   happened); `verticalFt` is the elevation delta, reported separately so
 *   vertical progress never inflates booked distance.
 */
export async function moveTowards(snap, plan, budgetFeet) {
  const selfDoc = snap.self;
  const targetDoc = plan.target?.tokenDocument ?? null;
  const {size, distance} = compat.gridInfo();

  if ( !compat.isSquareGrid() ) {
    debug("movement: no square grid, skipping");
    return {moved: 0, verticalFt: 0, reason: "no-grid"};
  }

  // AOE threat memory (M13): persistent spell regions and hazards are feared —
  // goal cells slide out of them and long BFS routes path around them. Nothing
  // freezes: every fallback falls back to the plain (unfeared) behavior.
  const threats = compat.regionThreats();
  const avoidThreat = threats.length
    ? (cell) => compat.pointInRegionThreats(threats, cellCenter(cell, size))
    : null;
  if ( avoidThreat ) debug(`movement: ${threats.length} threat region(s) active — avoiding them`);

  const selfCenter = tokenCenter(selfDoc);
  const targetCenter = targetDoc ? tokenCenter(targetDoc) : null;
  const selfCell = pointToCell(selfCenter, size);
  const targetCell = targetDoc ? pointToCell(targetCenter, size) : null;

  // De-overlap: if our token is visually stacked on another creature (not the
  // target), slide to the nearest free cell first — this un-stacks pre-placed
  // overlaps on the first turn. The slide is real movement: it must fit the
  // remaining stride budget, and a budget that cannot pay for it falls through
  // to the normal (budget-aware) behavior instead of booking an overrun.
  if ( isOverlapping(selfDoc, targetDoc) ) {
    const free = nearestFreeCell(selfCell, selfDoc, [targetDoc, ...stackMatesOf(selfDoc, targetDoc)]);
    const slideFt = free ? Math.hypot(free.col - selfCell.col, free.row - selfCell.row) * distance : Infinity;
    if ( free && !sameCell(free, selfCell) && (slideFt <= budgetFeet) ) {
      const destination = cellCenter(free, size);
      debug(`movement: de-overlap from (${selfCenter.x},${selfCenter.y}) → cell ${JSON.stringify(free)}`);
      const before = tokenCenter(selfDoc);
      // Open any unlocked closed doors along the hop segment before moving (#34, #45)
  for ( const door of compat.closedUnlockedDoorsBetween(before, destination, selfDoc?.level ?? null) ) {
    debug("movement: opening unlocked door along path");
    await compat.openDoor(door);
  }
  await faceTowards(selfDoc, destination);
      await compat.moveTokenTo(selfDoc, destination.x, destination.y);
      await delay(TUNING.movement.commitSettleMs);
      const after = tokenCenter(selfDoc);
      const moved = Math.round(pxToFeet(Math.hypot(after.x - before.x, after.y - before.y), size, distance));
      await delay(Math.min(TUNING.movement.walkPaceMax, TUNING.movement.walkPaceBase));
      return {moved, verticalFt: 0, reason: moved > 0 ? "moved" : "blocked"};
    }
  }

  // Stand-up shuffle: any movement stands a prone actor up, so the "stand" plan
  // needs just one free adjacent cell — prefer stepping toward the target. When
  // boxed in, report no progress so the turn falls through to attacking prone.
  // The step is real movement and must fit the remaining stride budget.
  if ( plan.reason === "stand" ) {
    const free = standCell(selfCell, targetCell, selfDoc, targetDoc);
    if ( !free ) {
      debug("movement: stand-up blocked (boxed in)");
      return {moved: 0, verticalFt: 0, reason: "no-room"};
    }
    const stepFt = Math.hypot(free.col - selfCell.col, free.row - selfCell.row) * distance;
    if ( stepFt > budgetFeet ) {
      debug(`movement: stand-up step costs ${stepFt.toFixed(1)}ft, only ${budgetFeet}ft remain — staying down`);
      return {moved: 0, verticalFt: 0, reason: "no-budget"};
    }
    const destination = cellCenter(free, size);
    const before = tokenCenter(selfDoc);
    // Open any unlocked closed doors along the hop segment before moving (#34, #45)
  for ( const door of compat.closedUnlockedDoorsBetween(before, destination, selfDoc?.level ?? null) ) {
    debug("movement: opening unlocked door along path");
    await compat.openDoor(door);
  }
  await faceTowards(selfDoc, destination);
    await compat.moveTokenTo(selfDoc, destination.x, destination.y);
    await delay(TUNING.movement.commitSettleMs);
    const after = tokenCenter(selfDoc);
    const moved = Math.round(pxToFeet(Math.hypot(after.x - before.x, after.y - before.y), size, distance));
    await delay(Math.min(TUNING.movement.walkPaceMax, TUNING.movement.walkPaceBase));
    return {moved, verticalFt: 0, reason: moved > 0 ? "moved" : "blocked"};
  }

  // Already in the desired position? Only meaningful while closing in: a kite
  // is issued precisely BECAUSE the target is inside the standoff, so this
  // short-circuit used to swallow every kite as "in-standoff" — artillery never
  // backed away, its budget was zeroed for "no progress", and it defended.
  const desiredRange = plan.desiredRange ?? 0;
  if ( plan.target && plan.profile.prefersRanged && !plan.goalCell
    && (plan.reason !== "kite") && (plan.reason !== "cover")
    && (plan.target.distanceFeet <= desiredRange * 1.1) ) {
    return {moved: 0, verticalFt: 0, reason: "in-standoff"};
  }

  // Goal selection: a pursuit plan walks straight to its remembered cell; a
  // level-transition plan walks to the transition's point; flee / standoff /
  // engagement goals otherwise.
  const goalCell = plan.goalCell
    ? plan.goalCell
    : plan.transition
      ? pointToCell({x: plan.transition.x, y: plan.transition.y}, size)
      : plan.reason === "flee"
        ? fleeCell(snap, plan, size, distance, budgetFeet, avoidThreat)
        : plan.profile.prefersRanged
          ? standoffCell(selfCell, targetCell, desiredRange, size, distance, budgetFeet, snap.self, targetDoc, avoidThreat)
          : engageCell(selfCell, targetCell, snap.self, targetDoc, avoidThreat,
            plan.reason === "attack" ? flankersOf(snap, targetDoc) : []);

  if ( !goalCell || sameCell(goalCell, selfCell) ) {
    // Planar-adjacent (or boxed in) but vertically separated: the elevation-aware
    // approach can still close the gap by descending or climbing in place.
    // engageCell only returns strictly closer cells, so a flier hovering directly
    // over its prey has no planar goal — without this fallback it dead-ended in
    // defend instead of landing (the exact scenario the elevation approach
    // exists for). Gates on vertical capability: only flying creatures descend
    // from height, grounded creatures climb only small gaps or climbable surfaces.
    const desiredElevation = plan.desiredElevation;
    if ( Number.isFinite(desiredElevation) ) {
      const elevBefore = Number(selfDoc.elevation ?? 0);
      const elevDelta = desiredElevation - elevBefore;
      const vAction = compat.verticalAction(selfDoc.actor, elevDelta);
      if ( vAction && Math.abs(elevDelta) > 0.5 ) {
        await compat.changeTokenElevation(selfDoc, desiredElevation);
        await delay(TUNING.movement.commitSettleMs);
        const verticalFt = Number(selfDoc.elevation ?? 0) - elevBefore;
        if ( verticalFt !== 0 ) {
          debug(`movement: vertical-only ${verticalFt > 0 ? "climb" : "descend"} ${Math.abs(Math.round(verticalFt))} ft (no planar goal, action=${vAction})`);
          await delay(Math.min(TUNING.movement.walkPaceMax, TUNING.movement.walkPaceBase));
          return {moved: 0, verticalFt, reason: "moved"};
        }
      }
    }
    debug(`movement: no goal (goal=${JSON.stringify(goalCell)}, self=${JSON.stringify(selfCell)}, target=${JSON.stringify(targetCell)})`);
    return {moved: 0, verticalFt: 0, reason: "no-goal"};
  }

  // Route to the goal: a single move is capped by Foundry's own per-move speed,
  // so for long transits hop along a BFS path over free cells (around blockers).
  // A wall between us and a near goal gets the same BFS treatment — it re-routes
  // around the wall, or lands on the closest reachable cell.
  // The hop must fit the REMAINING budget: floor (never round up) the affordable
  // cell count, and clamp the path walk to it — diagonal steps cost √2 cells, so
  // an unclamped hop could book past the budget that is left.
  const budgetCells = Math.floor(budgetFeet / distance);
  if ( budgetCells < 1 ) {
    debug(`movement: remaining budget ${budgetFeet}ft is under one cell (${distance}ft) — no move`);
    return {moved: 0, verticalFt: 0, reason: "no-budget"};
  }
  const maxHopCells = Math.min(budgetCells, 18); // stay under Foundry's per-move speed cap
  const goalDist = Math.hypot(goalCell.col - selfCell.col, goalCell.row - selfCell.row);
  // A directly reachable goal is within maxHopCells ≤ budgetCells, so its straight
  // line never exceeds budgetFeet — no clamp needed on this branch.
  let destinationCell = goalCell;
  const directSkip = targetDoc ? [targetDoc, ...stackMatesOf(selfDoc, targetDoc)] : stackMatesOf(selfDoc, null);
  if ( (goalDist > maxHopCells)
    || wallBetween(selfDoc, selfCell, goalCell, size)
    || segmentBlockedByToken(selfDoc, selfCell, goalCell, size, directSkip) ) {
    let step = approachStep(selfCell, goalCell, maxHopCells, snap.self, targetDoc, avoidThreat);
    if ( !step.cell && avoidThreat ) step = approachStep(selfCell, goalCell, maxHopCells, snap.self, targetDoc); // singed beats frozen
    if ( !step.cell ) {
      debug("movement: no path toward goal (best effort failed)");
      return {moved: 0, verticalFt: 0, reason: "no-path"};
    }
    destinationCell = hopWithinBudget(step.path ?? [step.cell], selfCell, maxHopCells, budgetFeet, distance, snap.self, targetDoc, size);
    if ( !destinationCell ) {
      debug(`movement: next hop exceeds the remaining ${budgetFeet}ft budget — no move`);
      return {moved: 0, verticalFt: 0, reason: "no-budget"};
    }
  }
  let destination = cellCenter(destinationCell, size);
  debug(`movement: goal=${JSON.stringify(goalCell)} dest=(${Math.round(destination.x)},${Math.round(destination.y)}) budget=${budgetFeet}ft from=(${selfCenter.x},${selfCenter.y})`);

  // Measure ACTUAL displacement: move() can resolve false (blocked, token-vs-token
  // collision in combat, cost) while the requested destination is far away — booking
  // the attempted distance as movement made the AI think it charged while standing
  // still. Partial moves commit their displacement asynchronously AFTER move()
  // resolves, so give the doc a settle beat before reading it.
  const before = tokenCenter(selfDoc);
  const elevBefore = Number(selfDoc.elevation ?? 0);
  // Open any unlocked closed doors along the hop segment before moving (#34, #45)
  for ( const door of compat.closedUnlockedDoorsBetween(before, destination, selfDoc?.level ?? null) ) {
    debug("movement: opening unlocked door along path");
    await compat.openDoor(door);
  }
  await faceTowards(selfDoc, destination);
  // Approach moves also travel vertically toward the target's elevation: a hovering
  // drake descends as it closes, a hunter climbs toward a ledge. Gates on vertical
  // capability: only flying creatures use "fly", grounded creatures use "climb"
  // (surface-validated by the system), and creatures that cannot reach the target
  // elevation travel horizontally only — they will not teleport to a cliff top.
  let elevation = null;
  if ( plan.desiredElevation != null ) {
    const elevDelta = plan.desiredElevation - elevBefore;
    const vAction = compat.verticalAction(selfDoc.actor, elevDelta);
    if ( vAction ) elevation = { elevation: plan.desiredElevation, action: vAction };
  }
  const completed = await compat.moveTokenTo(selfDoc, destination.x, destination.y, elevation ?? {});
  await delay(TUNING.movement.commitSettleMs);
  const after = tokenCenter(selfDoc);
  // Split the accounting: `moved` is PLANAR displacement only — that is what the
  // engine books against the stride budget and sums into the trace `feet` column.
  // The elevation delta rides along as `verticalFt` so the trace can report it
  // without inflating booked distance (folding it in used to book a descending
  // drake √(planar²+vertical²) — up to 2× the ground it actually covered).
  const planarFt = Math.hypot(after.x - before.x, after.y - before.y) / size * distance;
  let elevDelta = Number(selfDoc.elevation ?? 0) - elevBefore;
  let moved = Math.round(planarFt);
  let verticalFt = elevDelta;
  if ( (moved <= 0) && !completed && elevation ) {
    // Horizontally wedged (crowds, walls): a vertical-only waypoint can still
    // climb or descend toward the target's height. That is real engagement
    // progress, but it is vertical only — reported through verticalFt, never
    // booked as planar feet against the stride budget.
    await compat.changeTokenElevation(selfDoc, elevation.elevation);
    await delay(TUNING.movement.commitSettleMs);
    verticalFt = Number(selfDoc.elevation ?? 0) - elevBefore;
  }
  if ( (moved <= 0) && !completed ) return {moved: 0, verticalFt, reason: "blocked"};
  debug(`movement: moved ${moved} ft (vertical ${Math.round(verticalFt)} ft) → dest (${Math.round(destination.x)}, ${Math.round(destination.y)})`);
  // Walk-time pacing so the turn reads like a creature moving, not a teleport
  await delay(Math.min(TUNING.movement.walkPaceMax, TUNING.movement.walkPaceBase + moved * TUNING.movement.walkPacePerFoot));
  return {moved, verticalFt, reason: "moved"};
}

function pxToFeet(px, size, distance) {
  return (px / size) * distance;
}

/** Does the straight line between two cells cross a movement-blocking wall?
 *  Unavailable collision testing counts as clear (no behavior change). */
function wallBetween(selfDoc, cellA, cellB, size) {
  const a = cellCenter(cellA, size);
  const b = cellCenter(cellB, size);
  if ( compat.moveBlocked(selfDoc, a, b) !== true ) return false;
  // Unlocked closed doors are traversable in BFS only when no solid/locked wall
  // also blocks the same segment (#34, #45 level-scoped)
  const level = selfDoc?.level ?? null;
  const doors = compat.closedUnlockedDoorsBetween(a, b, level);
  return !doors.length || compat.hasBlockingNonDoorWallBetween(a, b, level);
}

/**
 * Does a straight-line segment between `cellA` and `cellB` pass through another
 * token's footprint? Samples points along the segment and checks footprint/spacing
 * overlap against active tokens on the canvas.
 */
function segmentBlockedByToken(selfDoc, cellA, cellB, size, skipDocs = []) {
  if ( !selfDoc || sameCell(cellA, cellB) ) return false;
  const pointA = cellCenter(cellA, size);
  const pointB = cellCenter(cellB, size);
  const spanCells = Math.hypot(cellB.col - cellA.col, cellB.row - cellA.row);
  const steps = Math.max(2, Math.ceil(spanCells * 4));
  const skipIds = new Set([selfDoc?.id, ...skipDocs.map(d => d?.id).filter(Boolean)]);

  for ( const placeable of canvas.tokens?.placeables ?? [] ) {
    const doc = placeable.document ?? placeable;
    if ( doc.id === selfDoc?.id ) continue;
    if ( doc.actor && compat.isDead(doc.actor) ) continue;
    const physicalOnly = skipIds.has(doc.id);
    const other = tokenCenter(doc);
    const startBlocked = tokenBlocksPoint(selfDoc, pointA, doc, size, {physicalOnly});
    const startCheb = Math.max(Math.abs(other.x - pointA.x), Math.abs(other.y - pointA.y)) / size;

    for ( let i = 1; i <= steps; i++ ) {
      const t = i / steps;
      const pt = {
        x: pointA.x + (pointB.x - pointA.x) * t,
        y: pointA.y + (pointB.y - pointA.y) * t
      };
      if ( tokenBlocksPoint(selfDoc, pt, doc, size, {physicalOnly}) ) {
        if ( startBlocked ) {
          const cheb = Math.max(Math.abs(other.x - pt.x), Math.abs(other.y - pt.y)) / size;
          if ( cheb > startCheb + 0.01 ) continue;
        }
        return true;
      }
    }
  }
  return false;
}

/**
 * Token rotation degrees that face a point, mirroring core's own movement rule
 * (canvas/placeables/token.mjs:4223): rotation = toDegrees(atan2(dy, dx)) - 90.
 * Rotation 0 faces south; 90 west, 180 north, 270 east.
 */
export function rotationTowards(fromCenter, toPoint) {
  const dx = toPoint.x - fromCenter.x;
  const dy = toPoint.y - fromCenter.y;
  if ( !dx && !dy ) return null;
  return ((Math.atan2(dy, dx) * 180 / Math.PI) - 90 + 360) % 360;
}

/** Turn the token to face its movement destination before the move. */
async function faceTowards(selfDoc, destination) {
  const rotation = rotationTowards(tokenCenter(selfDoc), destination);
  if ( rotation === null ) return;
  if ( selfDoc.rotation === rotation ) return;
  await compat.updateTokenRotation(selfDoc, rotation);
}
