/**
 * Melting Pot — movement.
 * Repositions the acting token toward/away from its target within a per-turn stride
 * budget. Crucible's own "move" action is NOT invoked (MVP): movement is a physical
 * token reposition constrained by the actor's stride-derived budget, executed through
 * the v14 pathfinding move workflow which handles walls and animation.
 */
import * as compat from "./compat.js";
import {tokenCenter, pointToCell, cellCenter, cellDistance, ringAround, sameCell, lerpPoint, delay} from "./utils.js";
import {TUNING} from "./tuning.js";
import {debug} from "./logger.js";

/**
 * Move according to a move plan.
 * @param {object} snap      perception snapshot for the acting actor
 * @param {object} plan      {type:"move", target, profile, reason}
 * @param {number} budgetFeet remaining repositioning budget this turn
 * @returns {Promise<{moved: number, reason: string}>} moved feet (0 when no move happened)
 */
export async function moveTowards(snap, plan, budgetFeet) {
  const selfDoc = snap.self;
  const targetDoc = plan.target.tokenDocument;
  const {size, distance} = compat.gridInfo();

  if ( !compat.isSquareGrid() ) {
    debug("movement: no square grid, skipping");
    return {moved: 0, reason: "no-grid"};
  }

  const selfCenter = tokenCenter(selfDoc);
  const targetCenter = tokenCenter(targetDoc);
  const selfCell = pointToCell(selfCenter, size);
  const targetCell = pointToCell(targetCenter, size);

  // De-overlap: if our token is visually stacked on another creature, slide to the
  // nearest free cell first — before any tactical positioning. This un-stacks
  // pre-placed overlaps and keeps big tokens from swallowing small ones.
  if ( isOverlapping(selfDoc) ) {
    const free = nearestFreeCell(selfCell, selfDoc);
    if ( free && !sameCell(free, selfCell) ) {
      const destination = cellCenter(free, size);
      debug(`movement: de-overlap from (${selfCenter.x},${selfCenter.y}) → cell ${JSON.stringify(free)}`);
      const oldX = selfDoc.x, oldY = selfDoc.y;
      const completed = await compat.moveTokenTo(selfDoc, destination.x, destination.y);
      const moved = completed
        ? Math.round(pxToFeet(Math.hypot(destination.x - oldX, destination.y - oldY), size, distance))
        : 0;
      await delay(Math.min(TUNING.movement.walkPaceMax, TUNING.movement.walkPaceBase));
      return {moved, reason: moved > 0 ? "moved" : "blocked"};
    }
  }

  // Already in the desired position?
  const desiredRange = plan.desiredRange ?? 0;
  const currentDistance = plan.target.distanceFeet;
  if ( plan.profile.prefersRanged && (currentDistance <= desiredRange * 1.1) ) {
    return {moved: 0, reason: "in-standoff"};
  }

  const goalCell = plan.reason === "flee"
    ? fleeCell(snap, plan, size, distance, budgetFeet)
    : plan.profile.prefersRanged
      ? standoffCell(selfCell, targetCell, desiredRange, size, distance, budgetFeet, snap.self)
      : engageCell(selfCell, targetCell, snap.self);

  if ( !goalCell || sameCell(goalCell, selfCell) ) {
    debug(`movement: no goal (goal=${JSON.stringify(goalCell)}, self=${JSON.stringify(selfCell)}, target=${JSON.stringify(targetCell)})`);
    return {moved: 0, reason: "no-goal"};
  }

  // Clip the destination to the movement budget along the straight-line direction
  let destination = cellCenter(goalCell, size);
  const straight = Math.hypot(destination.x - selfCenter.x, destination.y - selfCenter.y);
  const budgetPx = budgetFeet * (size / distance);
  if ( straight > budgetPx ) {
    const clipped = lerpPoint(selfCenter, destination, budgetPx / straight);
    const clippedCell = nearestFreeCell(pointToCell(clipped, size), snap.self);
    if ( !clippedCell || sameCell(clippedCell, selfCell) ) return {moved: 0, reason: "budget"};
    destination = cellCenter(clippedCell, size);
  }
  debug(`movement: goal=${JSON.stringify(goalCell)} dest=(${Math.round(destination.x)},${Math.round(destination.y)}) straight=${Math.round(straight)}px budgetPx=${Math.round(budgetPx)} from=(${selfCenter.x},${selfCenter.y})`);

  // Measure from the requested destination — the document updates asynchronously
  // while the token animates, so re-reading it here can race the movement
  const oldX = selfDoc.x, oldY = selfDoc.y;
  const completed = await compat.moveTokenTo(selfDoc, destination.x, destination.y);
  if ( !completed ) return {moved: 0, reason: "blocked"};

  const moved = Math.round(pxToFeet(Math.hypot(destination.x - oldX, destination.y - oldY), size, distance));
  debug(`movement: moved ${moved} ft → dest (${Math.round(destination.x)}, ${Math.round(destination.y)})`);
  // Walk-time pacing so the turn reads like a creature moving, not a teleport
  await delay(Math.min(TUNING.movement.walkPaceMax, TUNING.movement.walkPaceBase + Math.round(moved) * TUNING.movement.walkPacePerFoot));
  return {moved, reason: "moved"};
}

/**
 * Melee positioning: the nearest free cell within radius 2 of the target that is
 * closer to the target than we are now, keeping one cell of spacing from other creatures.
 */
export function engageCell(selfCell, targetCell, selfDoc) {
  const candidates = ringAround(targetCell, 2)
    .filter(c => cellDistance(c, targetCell) <= 2)
    .filter(c => !isOccupied(c, selfDoc))
    .map(c => ({cell: c, fromSelf: cellDistance(c, selfCell)}))
    .sort((a, b) => a.fromSelf - b.fromSelf);
  for ( const {cell} of candidates ) {
    // Do not pick a cell that is not strictly closer to the target than we are now
    if ( cellDistance(cell, targetCell) >= cellDistance(selfCell, targetCell) ) continue;
    return cell;
  }
  return null;
}

/**
 * Fleeing: run directly away from the nearest threat for as far as the budget
 * allows, staying inside the scene bounds.
 */
export function fleeCell(snap, plan, size, distance, budgetFeet) {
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
  return nearestFreeCell(pointToCell(destination, size), selfDoc);
}

/**
 * Ranged positioning: a free cell roughly at the standoff distance from the target,
 * sampled along the target→self line (the standoff is measured from the TARGET).
 */
export function standoffCell(selfCell, targetCell, standoffFeet, size, distance, budgetFeet, selfDoc) {
  const selfCenter = cellCenter(selfCell, size);
  const targetCenter = cellCenter(targetCell, size);
  const feetToPx = size / distance;
  const standoffPx = Math.min(standoffFeet, budgetFeet) * feetToPx;
  const totalPx = Math.hypot(targetCenter.x - selfCenter.x, targetCenter.y - selfCenter.y);
  // No cap at self: when already inside the standoff radius this lands BEYOND
  // the current position, which is exactly the kite-away behavior
  const t = totalPx > 0 ? standoffPx / totalPx : 0;
  const point = lerpPoint(targetCenter, selfCenter, t);
  return nearestFreeCell(pointToCell(point, size), selfDoc);
}

/**
 * Find the nearest cell to `cell` that keeps one cell of spacing from every other
 * creature — tokens must never stack. The acting token itself is ignored.
 */
export function nearestFreeCell(cell, selfDoc) {
  if ( !isOccupied(cell, selfDoc) ) return cell;
  const candidates = ringAround(cell, 3)
    .filter(c => !isOccupied(c, selfDoc))
    .sort((a, b) => cellDistance(a, cell) - cellDistance(b, cell));
  return candidates[0] ?? null;
}

/** Minimum center separation (in grid cells) so two creatures' tokens don't overlap. */
function separationCells(selfDoc, otherDoc) {
  const selfWidth = selfDoc?.width ?? 1;
  const otherWidth = otherDoc?.width ?? 1;
  return Math.ceil((selfWidth + otherWidth) / 2) + TUNING.movement.spacingCells;
}

/** Is the actor's token visually overlapping another creature's token? */
function isOverlapping(selfDoc) {
  const g = compat.gridInfo();
  const selfCenter = tokenCenter(selfDoc);
  for ( const placeable of canvas.tokens?.placeables ?? [] ) {
    const doc = placeable.document ?? placeable;
    if ( selfDoc && (doc.id === selfDoc.id) ) continue;
    const other = tokenCenter(doc);
    const sep = separationCells(selfDoc, doc) * g.size;
    if ( Math.hypot(other.x - selfCenter.x, other.y - selfCenter.y) < sep ) return true;
  }
  return false;
}

/**
 * Is a cell free? A cell counts as occupied when any other creature's center sits
 * closer than the two creatures' footprints allow — Crucible tokens are several
 * cells wide, so center-in-cell checks let big tokens visually swallow small ones.
 */
function isOccupied(cell, selfDoc) {
  const g = compat.gridInfo();
  const candidate = cellCenter(cell, g.size);
  for ( const placeable of canvas.tokens?.placeables ?? [] ) {
    const doc = placeable.document ?? placeable;
    if ( selfDoc && (doc.id === selfDoc.id) ) continue;
    const other = tokenCenter(doc);
    const minCells = separationCells(selfDoc, doc);
    const cellsAway = Math.hypot(other.x - candidate.x, other.y - candidate.y) / g.size;
    if ( cellsAway < minCells ) return true;
  }
  return false;
}

function pxToFeet(px, size, distance) {
  return (px / size) * distance;
}
