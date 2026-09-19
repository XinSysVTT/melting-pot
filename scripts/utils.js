/**
 * Melting Pot — small shared helpers.
 */

export function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** Grid cell (col, row) for a pixel point on a square grid. */
export function pointToCell(point, size) {
  return {
    col: Math.floor(point.x / size),
    row: Math.floor(point.y / size)
  };
}

/** Pixel center of a grid cell. */
export function cellCenter(cell, size) {
  return {x: (cell.col + 0.5) * size, y: (cell.row + 0.5) * size};
}

/** Chebyshev distance between cells (how many steps a king takes). */
export function cellDistance(a, b) {
  return Math.max(Math.abs(a.col - b.col), Math.abs(a.row - b.row));
}

/** Are two cell coordinates the same cell? */
export function sameCell(a, b) {
  return (a.col === b.col) && (a.row === b.row);
}

/** Token center pixel point. TokenDocument#x/y is the token top-left corner
 *  (verified against live v14: doc 2470 vs placeable center 2510 for width 4). */
export function tokenCenter(tokenDocument) {
  const size = canvas?.dimensions?.size ?? 100;
  const halfW = ((tokenDocument?.width ?? 1) * size) / 2;
  const halfH = ((tokenDocument?.height ?? tokenDocument?.width ?? 1) * size) / 2;
  return {x: (tokenDocument?.x ?? 0) + halfW, y: (tokenDocument?.y ?? 0) + halfH};
}

/** Neighboring cells (8-way) around a cell. */
export function neighbors(cell) {
  const out = [];
  for ( let dc = -1; dc <= 1; dc++ ) {
    for ( let dr = -1; dr <= 1; dr++ ) {
      if ( !dc && !dr ) continue;
      out.push({col: cell.col + dc, row: cell.row + dr});
    }
  }
  return out;
}

/** Cells within Chebyshev radius r around a cell, excluding the center. */
export function ringAround(cell, r) {
  const out = [];
  for ( let dc = -r; dc <= r; dc++ ) {
    for ( let dr = -r; dr <= r; dr++ ) {
      if ( !dc && !dr ) continue;
      out.push({col: cell.col + dc, row: cell.row + dr});
    }
  }
  return out;
}

/** Linear interpolation between two points, t in [0, 1]. */
export function lerpPoint(a, b, t) {
  return {x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t};
}
