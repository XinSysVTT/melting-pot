/**
 * Melting Pot — Crucible compatibility layer.
 *
 * Every call into the Crucible system API goes through this module so that
 * pre-1.0 API churn (Crucible is 0.10.x) can be repaired in one file.
 *
 * Verified against Crucible 0.10.2 and Foundry VTT 14.368:
 *  - CrucibleActor document exposes .actions, .resources, .defenses, .abilities
 *    (documents/actor.mjs:45-126) and .getDispositionTowards(other).
 *  - Prepared CrucibleActions expose usage.isAttack / isMelee / isRanged / hasDice
 *    and cost.action resolved from the equipped weapon.
 *  - CrucibleAction#clone shares `usage` by reference, so setting
 *    action.usage.forcedTargets before actor.useAction() propagates (models/action.mjs:1179).
 *  - actor.useAction(actionId, {dialog: false, token}) runs without any dialog
 *    (documents/actor.mjs:825, models/action.mjs:1368).
 *  - v14 TokenDocument#move(destinationOrWaypoints) pathfinds and animates.
 */
import {TUNING} from "./tuning.js"; // dependency-free; no cycle

const HOSTILE = () => CONST.TOKEN_DISPOSITIONS.HOSTILE;
const FRIENDLY = () => CONST.TOKEN_DISPOSITIONS.FRIENDLY;

export function isCrucible() {
  return game.system?.id === "crucible";
}

/* -------------------------------------------- */
/*  Actor state                                 */
/* -------------------------------------------- */

export function actorType(actor) {
  return actor?.type ?? null;
}

export function isDead(actor) {
  return (actor?.isDead ?? actor?.system?.isDead) === true;
}

export function isIncapacitated(actor) {
  return (actor?.isIncapacitated ?? actor?.system?.isIncapacitated) === true;
}

/** Does the actor carry a status condition? Crucible models conditions as
 *  ActiveEffects; `actor.statuses` is the prepared set of their ids. */
export function hasStatus(actor, status) {
  return actor?.statuses?.has?.(status) === true;
}

/**
 * Remove a status condition from the actor, mirroring the system's own stand-up
 * logic (const/action.mjs movement postActivate): delete a status-only effect,
 * otherwise drop the status from the effect's statuses list.
 * Used when automated movement stands a prone actor up — the AI repositions
 * physically via TokenDocument#move, which bypasses the system's move action.
 */
export async function removeStatus(actor, status) {
  for ( const effect of actor?.effects ?? [] ) {
    if ( !effect?.statuses?.has?.(status) ) continue;
    try {
      if ( effect.statuses.size <= 1 ) await effect.delete();
      else await effect.update({statuses: [...effect.statuses].filter(s => s !== status)});
    } catch (err) {
      console.warn(`[melting-pot] could not remove status "${status}" from ${actor?.name}:`, err);
    }
  }
}

/* -------------------------------------------- */
/*  Vertical movement capability (M9+)         */
/* -------------------------------------------- */

/**
 * Can the actor fly? True when the actor already has the "flying" status effect
 * (already airborne) or a "FLYING" special-status effect. Crucible does not yet
 * have per-actor movement-mode data (it is a system TODO), so the flying status
 * is the only reliable signal that a creature is intended to be airborne.
 */
export function canFly(actor) {
  if ( hasStatus(actor, "flying") ) return true;
  try {
    const flyStatus = CONFIG?.specialStatusEffects?.FLYING;
    if ( flyStatus && hasStatus(actor, flyStatus) ) return true;
  } catch { /* CONFIG unavailable (unit tests) */ }
  return false;
}

/**
 * Can the actor climb? Crucible allows any creature to use the "climb" movement
 * action (costMultiplier 2, speedMultiplier 0.25). The system will check for a
 * climbable surface and apply "falling" if none exists. We allow climbing but
 * respect the budget cost: the effective vertical reach per stride is 0.25× the
 * creature's stride in feet.
 */
export function climbReachFeet(actor) {
  const stride = actor?.system?.movement?.stride;
  return Number.isFinite(stride) ? stride * 0.25 : 1.25; // 5ft stride × 0.25 = 1.25 ft
}

/**
 * Resolve the best movement action for a requested elevation change.
 * Returns the action string ("fly", "climb", or null when the creature
 * cannot reach the target elevation by any vertical movement mode).
 *
 * Rules (verified against Crucible 0.10.2 MOVEMENT_ACTIONS):
 *  - Already-flying creatures use "fly" for both ascent and descent.
 *  - Grounded creatures ascending use "climb" (climbable surface required;
 *    the system will apply "falling" if none exists — that is the correct
 *    system-enforced consequence, not something we override).
 *  - Grounded creatures descending: small drops (≤ meleeVerticalLimit ft)
 *    are safe and use "climb" (climbing down). Larger drops without flight
 *    would trigger "falling" — we do NOT attempt them.
 */
export function verticalAction(actor, elevationDelta) {
  if ( elevationDelta === 0 ) return null;
  // Already flying — full freedom of vertical movement
  if ( canFly(actor) ) return "fly";
  // Ascending: climb (the system enforces climbable-surface checks)
  if ( elevationDelta > 0 ) return "climb";
  // Descending while grounded: small drops are safe climbs-down
  if ( Math.abs(elevationDelta) <= (TUNING.vertical.meleeVerticalLimit ?? 4) ) return "climb";
  // Large descent without flight — do NOT attempt; falling would result
  return null;
}

/**
 * Determine whether `tokenDocument` can legitimately reach `desiredElevation`
 * at the given top-left destination `(topLeftX, topLeftY)`.
 *
 * When Crucible's surface API (`_findSupportingSurface` / `_findClimbableSurface`)
 * is present on `tokenDocument`, grounded creatures may ONLY change elevation if:
 *  - there is a supporting surface at `desiredElevation` at the destination (via a
 *    small step or adjacent climbable surface), OR
 *  - the destination is adjacent to a climbable surface (`_findClimbableSurface`).
 * Otherwise returns `null` so the token walks horizontally at its current height
 * instead of floating up in mid-air while approaching a cliff.
 */
export function resolveReachableElevation(tokenDocument, topLeftX, topLeftY, desiredElevation, fallbackAction = null) {
  if ( !tokenDocument || !Number.isFinite(desiredElevation) ) return null;
  const currentElev = Number(tokenDocument.elevation ?? 0);
  const delta = desiredElevation - currentElev;
  if ( Math.abs(delta) <= 0.5 ) {
    return fallbackAction ? { elevation: desiredElevation, action: fallbackAction } : null;
  }

  const actor = tokenDocument.actor;
  if ( canFly(actor) ) return { elevation: desiredElevation, action: "fly" };

  if ( typeof tokenDocument._findSupportingSurface === "function" ) {
    const destPos = {
      x: topLeftX ?? tokenDocument.x ?? 0,
      y: topLeftY ?? tokenDocument.y ?? 0,
      elevation: desiredElevation,
      level: tokenDocument.level,
      width: tokenDocument.width ?? 1,
      height: tokenDocument.height ?? 1
    };
    const originPos = {
      x: tokenDocument.x ?? destPos.x,
      y: tokenDocument.y ?? destPos.y,
      elevation: Math.max(currentElev, desiredElevation),
      level: tokenDocument.level,
      width: tokenDocument.width ?? 1,
      height: tokenDocument.height ?? 1
    };
    const support = tokenDocument._findSupportingSurface(destPos);
    const hasFloorAtDest = support && (Math.abs(support.elevation - desiredElevation) <= 0.5);
    const canClimbAtOrigin = (typeof tokenDocument._findClimbableSurface === "function")
      && !!tokenDocument._findClimbableSurface(originPos);
    const canClimbAtDest = (typeof tokenDocument._findClimbableSurface === "function")
      && !!tokenDocument._findClimbableSurface(destPos);
    const smallStep = Math.abs(delta) <= (TUNING.vertical.meleeVerticalLimit ?? 4);

    if ( delta > 0 ) {
      if ( hasFloorAtDest && (smallStep || canClimbAtOrigin || canClimbAtDest) ) {
        return { elevation: desiredElevation, action: smallStep ? "walk" : "climb" };
      }
      if ( canClimbAtDest ) {
        return { elevation: desiredElevation, action: "climb" };
      }
      return null;
    }
    if ( hasFloorAtDest && (smallStep || canClimbAtOrigin || canClimbAtDest) ) {
      return { elevation: desiredElevation, action: smallStep ? "walk" : "climb" };
    }
    if ( canClimbAtDest && canClimbAtOrigin ) {
      return { elevation: desiredElevation, action: "climb" };
    }
    return null;
  }

  const action = ((fallbackAction && (fallbackAction !== "walk")) ? fallbackAction : null)
    ?? (actor ? verticalAction(actor, delta) : null)
    ?? fallbackAction;
  return action ? { elevation: desiredElevation, action } : null;
}

/**
 * Fraction of physical health remaining, in [0, 1].
 * Reserve-resource actors (Important adversaries, heroes) use wounds as their real health pool.
 */
export function healthFraction(actor) {
  const res = actor?.resources ?? actor?.system?.resources;
  if ( !res ) return 1;
  // Reserve-pool actors (heroes, Important adversaries) measure real health via wounds
  if ( actor?.system?.usesReserveResources === true && res.wounds?.max > 0 )
    return 1 - (res.wounds.value / res.wounds.max);
  if ( res.health?.max > 0 ) return res.health.value / res.health.max;
  if ( res.wounds?.max > 0 ) return 1 - (res.wounds.value / res.wounds.max);
  return 1;
}

export function actionPoints(actor) {
  const res = actor?.resources ?? actor?.system?.resources;
  return {value: res?.action?.value ?? 0, max: res?.action?.max ?? 0};
}

export function defenseTotal(actor, type) {
  return actor?.defenses?.[type]?.total ?? null;
}

/**
 * Canonical per-combatant key (#16). Unlinked tokens dragged from the same
 * world NPC share `actor.id`; only `actor.uuid` (or the synthetic token's id)
 * distinguishes them. Falls back to `actor.id` when neither is present.
 */
export function actorKey(actor) {
  return actor?.uuid ?? actor?.token?.id ?? actor?.id ?? null;
}

/**
 * Total damage the actor can absorb before dropping (#19). Standard actors
 * drop at 0 health; reserve-pool actors (heroes, Important adversaries) absorb
 * damage in health first and then overflow into wounds until `wounds.value === wounds.max`.
 * Returns null when the actor exposes no usable pool.
 */
export function remainingVitality(actor) {
  const res = actor?.resources ?? actor?.system?.resources;
  if ( !res ) return null;
  if ( actor?.system?.usesReserveResources === true ) {
    const healthLeft = ((res.health?.max ?? 0) > 0) ? Math.max(res.health.value ?? 0, 0) : 0;
    const woundsRoom = ((res.wounds?.max ?? 0) > 0) ? Math.max(res.wounds.max - (res.wounds.value ?? 0), 0) : Infinity;
    return healthLeft + woundsRoom;
  }
  const hp = res.health?.value;
  return Number.isFinite(hp) ? Math.max(hp, 0) : null;
}

/**
 * Engagement reach in feet (#18). Crucible's `actor.system.movement.engagement`
 * is flanking capacity (number of enemies before flanked), NOT a distance —
 * engagement is 1 grid unit edge-to-edge (`CrucibleTokenObject#getEngagementRectangle(1)`).
 */
export function engagementReachFeet() {
  return Math.max(gridInfo().distance, 1);
}

/* -------------------------------------------- */
/*  Tokens, dispositions, distances             */
/* -------------------------------------------- */

/** The primary Token (placeable or TokenDocument — getActiveTokens depends on core args) for this Actor, or null. */
export function getToken(actor) {
  return actor?.token
    ?? actor?.getActiveTokens?.(true, true)?.[0]
    ?? actor?.getActiveTokens?.(false, true)?.[0]
    ?? null;
}

export function getTokenDocument(actor) {
  const token = getToken(actor);
  // getActiveTokens(true, true) returns TokenDocuments; (true, false) returns placeables — normalize
  return token?.document ?? token ?? null;
}

/**
 * Allegiance of `actor` toward `other`, derived from token dispositions — the same
 * logic the system itself uses (CrucibleActor.getDispositionTowards).
 * Returns CONST.TOKEN_DISPOSITIONS.HOSTILE / FRIENDLY / NEUTRAL.
 */
export function dispositionTowards(actor, other) {
  if ( actor?.getDispositionTowards ) return actor.getDispositionTowards(other);
  // Fallback: replicate the disposition-group rules
  const D = CONST.TOKEN_DISPOSITIONS;
  const own = actor?.getDisposition?.() ?? actor?.prototypeToken?.disposition ?? D.NEUTRAL;
  const theirs = other?.getDisposition?.() ?? other?.prototypeToken?.disposition ?? D.NEUTRAL;
  if ( own === D.HOSTILE ) return (theirs === D.HOSTILE) ? D.FRIENDLY : D.HOSTILE;
  return (theirs === D.HOSTILE) ? D.HOSTILE : D.FRIENDLY;
}

export function isHostileTowards(actor, other) {
  return dispositionTowards(actor, other) === HOSTILE();
}

/**
 * Passive awareness total — the system's own stealth-observation gate sorts
 * observers on `actor.skills.awareness.passive`. Read through both faces
 * defensively (the system is pre-1.0); null when unavailable.
 */
export function awarenessPassive(actor) {
  return actor?.skills?.awareness?.passive
    ?? actor?.system?.skills?.awareness?.passive
    ?? null;
}

/**
 * Distance in scene units (feet) between two TokenDocuments.
 */
export function distanceFeet(tokenA, tokenB) {
  if ( !tokenA || !tokenB ) return Infinity;
  try {
    if ( typeof tokenA.getDistance === "function" ) return tokenA.getDistance(tokenB);
  } catch (err) { /* fall through to manual measurement */ }
  const a = tokenA.center ?? tokenA.object?.center;
  const b = tokenB.center ?? tokenB.object?.center;
  return pointDistanceFeet(a, b);
}

/** Radius of a token's footprint in feet (half its width across). */
function radiusFeet(token) {
  const distance = canvas?.dimensions?.distance ?? 5;
  return ((token?.width ?? 1) * distance) / 2;
}

/**
 * Edge-to-edge distance in feet: the center-to-center distance minus both
 * footprints' radii. Attack ranges are measured from the body edge, so a
 * size-4 brute standing against a size-4 foe is at 0 ft reach even though
 * their centers are 4 ft apart — the raw center distance made every melee
 * attack permanently out of range for large tokens.
 */
export function edgeDistanceFeet(centerFt, tokenA, tokenB) {
  if ( !Number.isFinite(centerFt) ) return centerFt;
  const distance = canvas?.dimensions?.distance ?? 5;
  const radius = (t) => ((t?.width ?? 1) * distance) / 2;
  return centerFt - radius(tokenA) - radius(tokenB);
}

/** Feet between a pixel point and a token (for pre-move position comparisons). */
export function distanceFeetFromPoint(token, point) {
  // token.center exists on placeables; for TokenDocuments, compute center from position + grid size
  let center = token?.center ?? token?.object?.center;
  if ( !center && token ) {
    const size = canvas?.dimensions?.size ?? 100;
    const w = (token.width ?? 1) * size;
    const h = (token.height ?? 1) * size;
    center = {x: (token.x ?? 0) + w / 2, y: (token.y ?? 0) + h / 2};
  }
  return pointDistanceFeet(center, point);
}

function pointDistanceFeet(a, b) {
  if ( !a || !b ) return Infinity;
  const px = Math.hypot(a.x - b.x, a.y - b.y);
  const grid = canvas?.grid;
  if ( grid?.measureDistance ) return grid.measureDistance(a, b);
  const size = canvas?.dimensions?.size ?? 100;
  const distance = canvas?.dimensions?.distance ?? 5;
  return (px / size) * distance;
}

/**
 * Would a straight move between two pixel points cross a movement-blocking wall?
 * Uses the token placeable's own checkCollision — core's movement rule (type
 * "move", so movement-blocking walls only, not sight walls; mode "any"). Returns
 * true (blocked), false (clear), or null when collision testing is unavailable.
 */
export function moveBlocked(tokenDocument, pointA, pointB) {
  const token = tokenDocument?.object ?? tokenDocument;
  if ( typeof token?.checkCollision !== "function" ) return null;
  try {
    return token.checkCollision(pointB, {origin: pointA, type: "move", mode: "any"}) === true;
  } catch (err) {
    return null;
  }
}

/* -------------------------------------------- */
/*  Regions & AOE threats                       */
/* -------------------------------------------- */

/** Actors present on the scene (combatants first, then token actors), deduplicated. */
function sceneActors() {
  const seen = new Set();
  const out = [];
  const push = (a) => {
    const k = actorKey(a);
    if ( a && k && !seen.has(k) ) { seen.add(k); out.push(a); }
  };
  for ( const c of game.combat?.combatants ?? [] ) push(c.actor);
  for ( const p of canvas.tokens?.placeables ?? [] ) push(p.document?.actor ?? p.actor);
  return out;
}

/**
 * Scene regions that are dangerous to stand in. Two sources count:
 *  - persistent spell regions: an ActiveEffect on a scene actor references the
 *    region via `system.regions` — Crucible keeps such a region alive only while
 *    that effect lasts, so the threat naturally expires when the spell ends;
 *  - hazard regions: any `crucible.hazard` behavior (GM-placed hazards).
 * Decorative regions (no spell reference, no hazard behavior) are ignored.
 * @returns {Array<{uuid: string, name: string, shapes: object[], sources: string[]}>}
 */
export function regionThreats() {
  const regions = canvas.scene?.regions;
  const count = regions?.size ?? regions?.length ?? 0;
  if ( !count ) return [];
  const spellRefs = new Map(); // region uuid → effect labels
  for ( const actor of sceneActors() ) {
    for ( const effect of actor?.effects ?? [] ) {
      for ( const uuid of (effect?.system?.regions ?? []) ) {
        const key = String(uuid);
        const label = `${effect.name ?? "region effect"} (${actor.name})`;
        spellRefs.set(key, [...(spellRefs.get(key) ?? []), label]);
      }
    }
  }
  const threats = [];
  for ( const region of regions ) {
    const shapes = Array.isArray(region.shapes) ? region.shapes : [...(region.shapes ?? [])];
    if ( !shapes.length ) continue;
    const sources = [...(spellRefs.get(String(region.uuid)) ?? [])];
    for ( const behavior of region.behaviors ?? [] ) {
      if ( behavior?.type === "crucible.hazard" ) sources.push(behavior.name ?? "hazard");
    }
    if ( sources.length ) threats.push({uuid: region.uuid, name: region.name ?? "", shapes, sources});
  }
  return threats;
}

/** Is a pixel point inside any of the given threat regions' shapes? */
export function pointInRegionThreats(threats, point) {
  if ( !threats?.length || !point ) return false;
  return threats.some(t => (t.shapes ?? []).some(s => pointInRegionShape(s, point)));
}

/** Point-in-shape for Foundry region shape documents (rectangle, circle,
 *  ellipse, polygon). Unknown shapes fail open — not feared.
 *  v14 note: `region.shapes` yields BaseShapeData subclass instances whose
 *  coordinates sit on the shape itself (`shape.x`); the deprecated v13
 *  `RegionShape` wrapper carried them under `.data`. Both are read here —
 *  reading only `.data` made AOE threat avoidance never fire on live v14
 *  scenes while the mocked tests kept passing. */
export function pointInRegionShape(shape, point) {
  const d = shape?.data ?? shape ?? {};
  const {x, y} = point;
  switch ( shape?.type ) {
    case "rectangle":
      return (x >= d.x) && (x <= d.x + (d.width ?? 0)) && (y >= d.y) && (y <= d.y + (d.height ?? 0));
    case "circle":
      return Number.isFinite(d.radius) && (Math.hypot(x - d.x, y - d.y) <= d.radius);
    case "ellipse": {
      const rx = d.radiusX ?? d.radius, ry = d.radiusY ?? d.radius;
      if ( !rx || !ry ) return false;
      const nx = (x - d.x) / rx, ny = (y - d.y) / ry;
      return (nx * nx + ny * ny) <= 1;
    }
    case "polygon":
      return pointInPolygon(d.points ?? [], point);
    default:
      return false;
  }
}

/** Ray-casting point-in-polygon; points are a flat [x1,y1,x2,y2,…] array. */
function pointInPolygon(points, {x, y}) {
  const flat = points.flat?.() ?? points;
  if ( flat.length < 6 ) return false;
  let inside = false;
  for ( let i = 0, j = flat.length - 2; i < flat.length; j = i, i += 2 ) {
    const xi = flat[i], yi = flat[i + 1], xj = flat[j], yj = flat[j + 1];
    if ( ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ) inside = !inside;
  }
  return inside;
}

/* -------------------------------------------- */
/*  Taxonomy, talents & groups                  */
/* -------------------------------------------- */

/**
 * The adversary's embedded taxonomy data — the system's own details schema embeds
 * the taxonomy item's schema (name, category, talents, resistances, movement…).
 * Null for actors without one (heroes, sparse mocks).
 */
export function taxonomyOf(actor) {
  return actor?.system?.details?.taxonomy ?? null;
}

/** Names of the actor's talent items (adversary talents: Flight, Swarm, …). */
export function actorTalents(actor) {
  return (actor?.items ?? [])
    .filter(i => i?.type === "talent")
    .map(i => i.name);
}

/** The actor's threat rank: minion / normal / elite / boss. */
export function threatRank(actor) {
  return actor?.system?.advancement?.rank ?? "normal";
}

/**
 * Member actors of a group actor, or null when the actor is not a group.
 * Prefers the system's prepared member set (`system.actors`), falling back to
 * resolving `system.members` ids through the actor directory.
 */
export function groupMembers(actor) {
  if ( actor?.type !== "group" ) return null;
  const prepared = actor?.system?.actors;
  if ( prepared instanceof Set ) return [...prepared].filter(Boolean);
  if ( Array.isArray(prepared) ) return prepared.filter(Boolean);
  const ids = (actor?.system?.members ?? []).map(m => m?.actorId).filter(Boolean);
  return ids.map(id => game.actors.get(id)).filter(Boolean);
}

/**
 * Resolve a group actor's members to concrete scene `{actor, tokenDocument}` pairs (#44).
 * For unlinked tokens, each token on the scene yields its own synthetic `doc.actor`
 * instead of reusing the shared base world Actor.
 */
export function groupMemberEntries(groupActor, {combat = null} = {}) {
  const members = groupMembers(groupActor);
  if ( !members ) return null;
  // Track declared per-actor quantities from Crucible's `system.members` so we don't
  // sweep unrelated tokens of the same prototype actor elsewhere on the scene (#44).
  const quotas = new Map();
  for ( const m of groupActor?.system?.members ?? [] ) {
    if ( !m?.actorId ) continue;
    const qty = Number(m.quantity);
    if ( Number.isFinite(qty) && (qty > 0) ) {
      quotas.set(m.actorId, (quotas.get(m.actorId) ?? 0) + qty);
    }
  }
  const counts = new Map();
  const memberIdSet = new Set(members.map(m => m.id).filter(Boolean));
  const memberSet = new Set(members);
  const entries = [];
  const seenTokens = new Set();
  const matchedMemberIds = new Set();

  const sceneTokens = combat?.scene?.tokens;
  const tokenPool = (sceneTokens && ((sceneTokens.size ?? sceneTokens.length ?? 0) > 0))
    ? [...sceneTokens]
    : (canvas?.tokens?.placeables ?? []);

  for ( const item of tokenPool ) {
    const doc = item?.document ?? item;
    const tokActor = doc?.actor;
    if ( !doc || !tokActor ) continue;
    const baseId = doc.actorId ?? tokActor.id;
    if ( !memberSet.has(tokActor) && !memberIdSet.has(baseId) ) continue;
    if ( baseId && quotas.has(baseId) && ((counts.get(baseId) ?? 0) >= quotas.get(baseId)) ) continue;
    const key = doc.id ?? actorKey(tokActor);
    if ( seenTokens.has(key) ) continue;
    seenTokens.add(key);
    if ( baseId ) {
      matchedMemberIds.add(baseId);
      counts.set(baseId, (counts.get(baseId) ?? 0) + 1);
    }
    entries.push({actor: tokActor, tokenDocument: doc});
  }

  for ( const m of members ) {
    if ( m.id && matchedMemberIds.has(m.id) ) continue;
    const doc = getTokenDocument(m);
    if ( !doc ) continue;
    const resolvedActor = doc.actor ?? m;
    const key = doc.id ?? actorKey(resolvedActor);
    if ( seenTokens.has(key) ) continue;
    seenTokens.add(key);
    entries.push({actor: resolvedActor, tokenDocument: doc});
  }
  return entries;
}

/* -------------------------------------------- */
/*  Actions                                     */
/* -------------------------------------------- */

/** The prepared action registry: {actionId: CrucibleAction}. */
export function actions(actor) {
  return actor?.actions ?? {};
}

export function actionCost(action) {
  return {
    action: action?.cost?.action ?? 0,
    focus: action?.cost?.focus ?? 0,
    heroism: action?.cost?.heroism ?? 0
  };
}

export function isAffordable(action, actor) {
  const cost = actionCost(action);
  const res = actor?.resources ?? actor?.system?.resources;
  if ( cost.action > (res?.action?.value ?? 0) ) return false;
  if ( cost.focus > (res?.focus?.value ?? 0) ) return false;
  if ( cost.heroism > (res?.heroism?.value ?? 0) ) return false;
  return true;
}

export function isAttackAction(action) {
  return (action?.target?.isAttack === true) || (action?.usage?.isAttack === true);
}

export function isMeleeAction(action) {
  return (action?.range?.category === "melee")
    || (action?.usage?.isMelee === true)
    || (action?.tags?.has?.("melee") === true);
}

export function isRangedAction(action) {
  return (action?.range?.category === "ranged")
    || (action?.usage?.isRanged === true)
    || (action?.tags?.has?.("ranged") === true);
}

/** Range in feet declared on an equipped weapon item (Crucible 0.11+ stores a number
 *  at `system.range`; 0.10.x and test mocks store `{maximum}`). */
export function weaponRangeFeet(weapon) {
  const sysRange = weapon?.system?.range;
  if ( Number.isFinite(sysRange?.maximum) ) return sysRange.maximum;
  if ( Number.isFinite(sysRange) && (sysRange > 0) ) return sysRange;
  return null;
}

/**
 * Effective maximum attack range in feet, or null when unknown.
 * Ranged actions carry a numeric range.maximum once the weapon choice is prepared.
 */
export function attackRangeFeet(action, actor) {
  const range = action?.range;
  if ( Number.isFinite(range?.maximum) ) return range.maximum;
  if ( Number.isFinite(action?.usage?.weaponRange) && (action.usage.weaponRange > 0) ) {
    return action.usage.weaponRange;
  }
  // Weapon-configured actions (strike) may resolve range through usage; consult equipped weapons as fallback
  if ( isRangedAction(action) ) {
    const usageWeaponRange = weaponRangeFeet(action?.usage?.weapon);
    if ( Number.isFinite(usageWeaponRange) ) return usageWeaponRange;
    for ( const w of equippedWeapons(actor) ) {
      const max = weaponRangeFeet(w);
      if ( Number.isFinite(max) ) return max;
    }
  }
  return null;
}

export function equippedWeapons(actor) {
  const weapons = actor?.itemTypes?.weapon ?? [];
  return weapons.filter(w => w?.system?.equipped && !w?.system?.dropped);
}

function hasActionTag(action, tag) {
  const tags = action?.tags;
  return (tags?.has?.(tag) === true) || (Array.isArray(tags) && tags.includes(tag));
}

/**
 * Castable spell actions for this actor.
 * In Crucible 0.11.3+, iconic spell items are already registered and bound on
 * `actor.actions[action.id]` (preserving hook IDs, `parent`/item references, and
 * restoration tags). Prefer those bound actions directly; only synthesize a
 * `CrucibleSpellAction` when a known iconic spell is not present in `actor.actions`
 * (e.g. composed spellcraft or older 0.10.x / mock actors).
 * @returns {CrucibleAction[]}
 */
export function spellActions(actor) {
  const boundMap = actor?.actions ?? {};
  const SpellAction = game.system?.api?.models?.CrucibleSpellAction;
  const grimoire = actor?.grimoire ?? actor?.system?.grimoire;
  const actions = [];
  const seen = new Set();

  // 1. Collect iconic/spell actions already bound onto actor.actions by Crucible 0.11+
  for ( const bound of Object.values(boundMap) ) {
    if ( !bound?.id || seen.has(bound.id) ) continue;
    if ( bound.item?.system?.isKnown === false ) continue;
    if ( (bound.id === "counterspell") || hasActionTag(bound, "reaction") || hasActionTag(bound, "noncombat") ) continue;
    const isSpellBound = bound.isIconic === true || bound.isComposed === true
      || hasActionTag(bound, "iconicSpell") || hasActionTag(bound, "spell")
      || bound.item?.type === "spell";
    if ( !isSpellBound ) continue;
    if ( !bound.mpKind ) bound.mpKind = spellKind(bound);
    actions.push(bound);
    seen.add(bound.id);
  }

  // 2. Inspect grimoire.iconicSpells: reuse bound actions when present, otherwise synthesize
  if ( !grimoire?.iconicSpells ) return actions;
  const componentId = (v) => {
    const raw = typeof v === "string" ? v : (v?.id ?? "");
    const lower = raw.toLowerCase();
    return lower === "none" ? "" : lower;
  };
  const composed = SpellAction?.COMPOSITION_STATES?.COMPOSED ?? "composed";
  for ( const spell of grimoire.iconicSpells ) {
    if ( spell.system?.isKnown === false ) continue;
    for ( const a of spell.system?.actions ?? [] ) {
      if ( a?.id && boundMap[a.id] ) {
        if ( !seen.has(a.id) ) {
          const bound = boundMap[a.id];
          if ( !bound.mpKind ) bound.mpKind = spellKind(bound);
          actions.push(bound);
          seen.add(a.id);
        }
        continue;
      }
      if ( !SpellAction ) continue;
      const rune = componentId(a.rune);
      const gesture = componentId(a.gesture);
      const inflection = componentId(a.inflection);
      const id = `spell.${rune || "none"}.${gesture || "none"}.${inflection || "none"}`;
      if ( seen.has(id) ) continue;
      try {
        const src = typeof a.toObject === "function" ? a.toObject(false) : {...a};
        const rawTags = Array.isArray(src.tags) ? src.tags : [...(src.tags ?? [])];
        const tags = [...new Set([...rawTags, "spell", "iconicSpell"])];
        const data = {...src, id, rune, gesture, inflection, composition: composed, tags};
        const action = new SpellAction(data, {actor, parent: spell.system ?? spell});
        const isHeal = a.damage?.restoration === true
          || action.usage?.restoration === true
          || hasActionTag(action, "healing")
          || hasActionTag(action, "rallying");
        action.mpKind = isHeal ? "heal" : spellKind(action);
        actions.push(action);
        seen.add(id);
      } catch (err) {
        console.warn(`[melting-pot] could not build spell action ${id}:`, err);
      }
    }
  }
  return actions;
}

/**
 * Cheap precheck for actions the system will refuse outright, so the AI never
 * burns a turn step (or a trace "rejected" entry) on a guaranteed refusal.
 * Models the one refusal that bites the AI in practice: Crucible's escape is
 * restraint-only (HOOKS.escape.canUse requires an effect carrying the
 * restrained status with a finite DC). Unknown actions default to true —
 * only certainties belong here.
 */
export function canActorUseAction(actor, actionId) {
  if ( actionId === "escape" ) {
    const effects = actor?.effects ?? [];
    return effects.some(e => (e?.statuses?.has?.("restrained") === true) && Number.isFinite(e?.system?.dc));
  }
  return true;
}

/**
 * Execute an action without any dialog, forcing the given target actors.
 * forcedTargets is read by CrucibleAction.acquireTargets and is the mechanism the
 * system itself uses for programmatic targeting (hazard dialogs, AI actors).
 * Handles "spell.*" ids, which are constructed on demand instead of registry lookups.
 */
export async function useAction(actor, actionId, {tokenDocument = null, forcedTargets = []} = {}) {
  let action = actor?.actions?.[actionId] ?? null;
  let isSyntheticSpell = false;
  if ( !action && actionId.startsWith("spell.") ) {
    action = spellActions(actor).find(a => a.id === actionId) ?? null;
    isSyntheticSpell = !!action;
  }
  if ( !action ) {
    const kind = actionId.startsWith("spell.") ? "Spell action" : "Action";
    throw new Error(`${kind} "${actionId}" is not available on actor "${actor?.name}"`);
  }
  // Crucible 0.11.3 CrucibleCounterspellAction starts at composition=NONE (0) and
  // throws CannotUseNotComposed when invoked with {dialog: false} unless composed (2) (#38).
  const composedState = game.system?.api?.models?.CrucibleSpellAction?.COMPOSITION_STATES?.COMPOSED ?? 2;
  if ( (actionId === "counterspell") && (typeof action.clone === "function") && (action.composition !== composedState) ) {
    action = action.clone({composition: composedState});
    isSyntheticSpell = true;
  }
  const previous = action.usage?.forcedTargets;
  if ( action.usage ) action.usage.forcedTargets = forcedTargets;
  try {
    if ( isSyntheticSpell ) {
      return await action.use({dialog: false, token: tokenDocument});
    }
    if ( typeof actor?.useAction === "function" ) {
      // CrucibleActor#useAction reads `this.token || null` and overwrites options.token
      // when called on a synthetic/unlinked actor whose `.token` getter is null;
      // prefer direct `action.use` when `actor.useAction` is the system prototype method
      // and `actor.token` is missing, while preserving spy/mock `actor.useAction` in tests.
      if ( (typeof action.use === "function") && !actor.token && tokenDocument ) {
        return await action.use({dialog: false, token: tokenDocument});
      }
      return await actor.useAction(actionId, {dialog: false, token: tokenDocument});
    }
    if ( typeof action.use === "function" ) {
      return await action.use({dialog: false, token: tokenDocument});
    }
    return null;
  } finally {
    if ( action.usage ) action.usage.forcedTargets = previous;
  }
}

/**
 * Confirm an action's chat message. Crucible applies resource costs and effects when
 * the action's ChatMessage is confirmed, not during Action#use — automation must confirm
 * explicitly or the turn's AP budget never moves.
 */
export async function confirmActionMessage(message) {
  const Action = game.system?.api?.models?.CrucibleAction;
  if ( Action?.confirmMessage ) return Action.confirmMessage(message);
  console.warn("[melting-pot] CrucibleAction.confirmMessage unavailable; message left unconfirmed.");
  return null;
}

/** The newest unconfirmed Crucible action message, or null. */
export function pendingActionMessage() {
  return [...game.messages].reverse().find(m => m.flags?.crucible?.action && !m.flags.crucible?.confirmed) ?? null;
}

/**
 * Classify an action's delivery kind for the decision engine:
 * attack (offensive), heal (restoration), buff (self-targeted), region (AOE placement),
 * summon, or other.
 */
export function spellKind(action) {
  if ( action?.mpKind ) return action.mpKind;
  if ( !action ) return "other";
  if ( action.target?.type === "summon" || action.summon?.actorUuid ) return "summon";
  const usage = action.usage ?? {};
  if ( usage.restoration || action.damage?.restoration === true
    || hasActionTag(action, "healing") || hasActionTag(action, "rallying") ) return "heal";
  const targetCfg = globalThis.SYSTEM?.ACTION?.TARGET_TYPES?.[action.target?.type];
  if ( targetCfg?.region ) return "region";
  if ( action.target?.type === "self" ) return "buff";
  if ( isAttackAction(action) ) return "attack";
  return "other";
}

/**
 * Does the actor carry an active concealment effect or status ("invisible",
 * "sneak", or "hide")? Moving breaks "hide" unless the actor's move action has
 * the "subtle" tag (e.g. Chameleon talent). A token with `tokenDocument.hidden`
 * that lacks active concealment (such as an ambusher or False Appearance creature)
 * reveals itself as soon as it moves or acts in combat.
 */
export function isConcealed(actor, {moving = false} = {}) {
  if ( !actor ) return false;
  if ( hasStatus(actor, "invisible") ) return true;
  if ( hasStatus(actor, "sneak") ) return true;
  const subtleMove = actor?.actions?.move?.tags?.has?.("subtle") === true;
  if ( (!moving || subtleMove) && hasStatus(actor, "hide") ) return true;
  for ( const effect of actor?.effects ?? [] ) {
    const id = String(effect?.id ?? effect?._id ?? "").toLowerCase();
    const name = String(effect?.name ?? "").toLowerCase();
    if ( id.startsWith("sneak") || (name === "sneak") ) return true;
    if ( (!moving || subtleMove) && (id.startsWith("hide") || (name === "hide")) ) return true;
  }
  return false;
}

/**
 * Clear Foundry's token-level `hidden` flag (and any associated combatant's
 * `hidden` flag) when a hidden combatant reveals itself (e.g. by moving out of
 * False Appearance / ambush or attacking) or is uncovered by a Search action.
 */
export async function revealToken(tokenDocument, combatant = null) {
  let revealed = false;
  if ( tokenDocument && (tokenDocument.hidden === true) ) {
    try {
      if ( typeof tokenDocument.update === "function" ) {
        await tokenDocument.update({hidden: false});
      }
      tokenDocument.hidden = false;
      revealed = true;
    } catch (err) {
      console.warn(`[melting-pot] could not reveal token "${tokenDocument.name}":`, err);
    }
  }
  const entry = combatant
    ?? tokenDocument?.combatant
    ?? game?.combat?.combatants?.find?.(c => (c?.tokenId === tokenDocument?.id) || (c?.token === tokenDocument))
    ?? null;
  if ( entry && (entry.hidden === true) ) {
    try {
      if ( typeof entry.update === "function" ) {
        await entry.update({hidden: false});
      }
      entry.hidden = false;
      revealed = true;
    } catch (err) {
      console.warn(`[melting-pot] could not reveal combatant "${entry.name}":`, err);
    }
  }
  return revealed;
}

/** Is this action's delivery an AOE region (cone, fan, pulse, aura, blast, ray…)? */
export function isRegionAction(action) {
  return spellKind(action) === "region";
}

/**
 * The chat message created by this actor's most recent action, via the system's own
 * action history (flags.crucible.actionHistory[0].messageId) — precise attribution
 * even when several actions are in flight. Falls back to null for transient actors.
 */
export function latestActionMessage(actor) {
  const messageId = actor?.flags?.crucible?.actionHistory?.[0]?.messageId;
  if ( !messageId ) return null;
  const message = game.messages.get(messageId);
  return (message && !message.flags?.crucible?.confirmed) ? message : null;
}

/* -------------------------------------------- */
/*  Movement                                    */
/* -------------------------------------------- */

export function isSquareGrid() {
  return canvas?.grid?.type === CONST.GRID_TYPES.SQUARE;
}

/** {size: px per cell, distance: feet per cell} */
export function gridInfo() {
  return {
    size: canvas?.dimensions?.size ?? 100,
    distance: canvas?.dimensions?.distance ?? 5
  };
}

export function gridBounds() {
  const dim = canvas?.dimensions;
  if ( !dim ) return null;
  return {minX: 0, minY: 0, maxX: dim.width, maxY: dim.height};
}

/**
 * Race a v14 movement workflow against the watchdog: a move that never resolves
 * (region checkpoint pending) is stopped and reported as blocked, so the caller
 * zeroes its budget and ends its turn instead of hanging to the turn timeout.
 * Shared by moveTokenTo and changeLevel — any `move()` await must go through
 * this or it can wedge the whole turn (live: level changes issued inside
 * changeLevel regions hung exactly like ordinary moves).
 * @returns {Promise<boolean>} true only when the workflow completed
 */
async function moveWithWatchdog(tokenDocument, waypoint, {animate = undefined, constrainOptions = null} = {}) {
  try {
    // A previously interrupted move can leave this token's movement workflow
    // pending forever; issuing a new move also stops the old one, but make it
    // explicit so a wedged workflow can never hold the next hop hostage.
    tokenDocument.stopMovement?.();
    const watchdogMs = TUNING.movement.moveWatchdogMs;
    let watchdog;
    const gate = new Promise(resolve => { watchdog = setTimeout(() => resolve("watchdog"), watchdogMs); });
    const options = { animate, ...(constrainOptions ? {constrainOptions} : {}) };
    const moving = tokenDocument.move(waypoint, options);
    // The watchdog may win the race while the workflow is still pending; a later
    // REJECTION of that losing promise must not surface as an unhandled error.
    moving.catch?.(() => {});
    const result = await Promise.race([moving, gate]);
    clearTimeout(watchdog);
    if ( result === "watchdog" ) {
      // The move() promise stays pending — stop the wedged workflow so the
      // token does not keep walking underneath the following turns.
      tokenDocument.stopMovement?.();
      console.warn(`[melting-pot] move workflow for "${tokenDocument.name}" did not resolve within ${watchdogMs}ms — treating as blocked`);
      return false;
    }
    // v14 TokenDocument#move resolves to a boolean (canvas/placeables/token.mjs)
    // — success is exactly `true`; false/undefined/objects all mean blocked.
    // (A former `typeof result === "object" && result.completed !== false` arm
    // could never fire and would misclassify future object results.)
    return result === true;
  } catch (err) {
    console.warn(`[melting-pot] movement workflow for "${tokenDocument.name}" failed — treating as blocked:`, err);
    return false;
  }
}

/**
 * Move a token so its CENTER lands on the given pixel point, using the v14
 * pathfinding move workflow and falling back to a direct document update.
 * TokenDocument#move resolves to a boolean (true = arrived, false = blocked).
 * move() waypoints are the document's TOP-LEFT x/y, not the center — the intended
 * center is offset by half the footprint here (verified live: a size-4 token's
 * center otherwise lands two full cells off, into walls or other tokens).
 * `elevation` (absolute ft) requests a vertical change toward the value; the
 * movement workflow clamps it per the creature's own stride/surfaces, so a
 * descending drake lands over successive hops and a climbing creature rises
 * only as fast as it legitimately can. Verified live.
 */
export async function moveTokenTo(tokenDocument, x, y, {elevation = null, action = "walk"} = {}) {
  const size = canvas?.dimensions?.size ?? 100;
  const w = tokenDocument?.width ?? 1;
  const h = tokenDocument?.height ?? tokenDocument?.width ?? 1;
  const topLeft = { x: x - (w * size) / 2, y: y - (h * size) / 2 };
  const waypoint = { x: topLeft.x, y: topLeft.y };
  if ( (elevation !== null) && Number.isFinite(elevation) ) {
    const reachable = resolveReachableElevation(tokenDocument, topLeft.x, topLeft.y, elevation, action);
    if ( reachable ) {
      waypoint.elevation = reachable.elevation;
      waypoint.action = reachable.action;
    }
  }
  if ( typeof tokenDocument.move === "function" ) {
    return moveWithWatchdog(tokenDocument, waypoint);
  }
  // Legacy path only: no move() API available
  await tokenDocument.update(waypoint);
  return true;
}

/* -------------------------------------------- */
/*  Verticality (M9)                            */
/* -------------------------------------------- */

/** The token's {levelId, elevation} — nulls on flat scenes. */
export function tokenLevel(tokenDocument) {
  return {
    levelId: tokenDocument?.level ?? null,
    elevation: Number(tokenDocument?.elevation ?? 0)
  };
}

/** Representative pixel point for a region's shapes (rectangle center / point average). */
function regionPoint(shapes) {
  for ( const shape of shapes ?? [] ) {
    if ( (shape.type === "rectangle") && Number.isFinite(shape.x) ) {
      return { x: shape.x + (shape.width ?? 0) / 2, y: shape.y + (shape.height ?? 0) / 2 };
    }
    if ( Array.isArray(shape.points) && (shape.points.length >= 2) ) {
      let x = 0, y = 0, n = 0;
      for ( let i = 0; i + 1 < shape.points.length; i += 2 ) { x += shape.points[i]; y += shape.points[i + 1]; n++; }
      if ( n ) return { x: x / n, y: y / n };
    }
  }
  return null;
}

/**
 * Every level transition on the scene: regions carrying an enabled changeLevel
 * behavior. `levels` lists the levels the transition serves — empty means all of
 * them (the common case: a stairwell region spanning every level).
 */
export function levelTransitions() {
  const regions = canvas?.scene?.regions ?? [];
  const out = [];
  for ( const region of regions ) {
    const behavior = (region.behaviors?.contents ?? []).find(b => (b.type === "changeLevel") && (b.disabled !== true));
    if ( !behavior ) continue;
    const point = regionPoint(region.shapes ?? []);
    if ( !point ) continue;
    out.push({ name: region.name ?? "Level transition", x: point.x, y: point.y, levels: [...(region.levels ?? [])] });
  }
  return out;
}

/** Nearest transition to a pixel point, with its distance in pixels. */
export function nearestLevelTransition(point) {
  let best = null;
  for ( const t of levelTransitions() ) {
    const distance = Math.hypot(t.x - point.x, t.y - point.y);
    if ( !best || (distance < best.distance) ) best = { ...t, distance };
  }
  return best;
}

/** Is the token standing close enough to the transition to use it? */
export function nearLevelTransition(tokenDocument, transition) {
  if ( !tokenDocument || !transition ) return false;
  const {size, distance} = gridInfo();
  const toleranceFt = TUNING.vertical.transitionArriveCells * distance;
  const center = tokenDocument.center ?? tokenDocument.object?.center ?? {x: tokenDocument.x, y: tokenDocument.y};
  return Math.hypot(center.x - transition.x, center.y - transition.y) <= toleranceFt * size / Math.max(distance, 0.01);
}

/**
 * Is a sight-blocking wall (or similar) between the two tokens? Uses the shooter's
 * own sight collision test — the same check a player's arrow would face. Returns
 * true (blocked), false (clear); unavailable collision data counts as clear.
 */
export function sightBlocked(tokenA, tokenB) {
  const shooter = tokenA?.object ?? tokenA;
  if ( typeof shooter?.checkCollision !== "function" ) return false;
  const target = tokenB?.center ?? tokenB?.object?.center ?? tokenB;
  if ( !target ) return false;
  try {
    return shooter.checkCollision(target, { type: "sight", mode: "any" }) === true;
  } catch (err) {
    return false;
  }
}

/** Is sight between pixel `origin` and `targetToken` blocked by a wall? (#34) */
export function sightBlockedFromPoint(tokenDocument, origin, targetToken) {
  const shooter = tokenDocument?.object ?? tokenDocument;
  if ( typeof shooter?.checkCollision !== "function" ) return false;
  const target = targetToken?.center ?? targetToken?.object?.center ?? targetToken;
  if ( !origin || !target ) return false;
  try {
    return shooter.checkCollision(target, { origin, type: "sight", mode: "any" }) === true;
  } catch {
    return false;
  }
}

/** 2D segment intersection test for door checks. */
function segmentsIntersect(a, b, c, d) {
  const ccw = (p, q, r) => (r.y - p.y) * (q.x - p.x) > (q.y - p.y) * (r.x - p.x);
  return (ccw(a, c, d) !== ccw(b, c, d)) && (ccw(a, b, c) !== ccw(a, b, d));
}

function wallMatchesLevel(wallDoc, level) {
  if ( level == null ) return true;
  const levels = wallDoc?.levels;
  const count = levels?.size ?? levels?.length ?? 0;
  if ( count === 0 ) return true;
  return (levels?.has?.(level) === true) || (Array.isArray(levels) && levels.includes(level));
}

/**
 * Find ALL closed, unlocked standard doors intersecting (pointA, pointB) on the
 * given scene level (#34, #45). Secret doors (door === 2) and locked doors
 * (ds === 2) are never passable.
 */
export function closedUnlockedDoorsBetween(pointA, pointB, level = null) {
  if ( !pointA || !pointB ) return [];
  const walls = canvas?.walls?.placeables ?? canvas?.scene?.walls ?? [];
  const DOOR = globalThis.CONST?.WALL_DOOR_TYPES?.DOOR ?? 1;
  const CLOSED = globalThis.CONST?.WALL_DOOR_STATES?.CLOSED ?? 0;
  const out = [];
  for ( const w of walls ) {
    const doc = w?.document ?? w;
    if ( !doc || (doc.door !== DOOR) || (doc.ds !== CLOSED) ) continue;
    if ( !wallMatchesLevel(doc, level) ) continue;
    const coords = doc.c;
    if ( !Array.isArray(coords) || (coords.length < 4) ) continue;
    if ( segmentsIntersect(pointA, pointB, {x: coords[0], y: coords[1]}, {x: coords[2], y: coords[3]}) ) {
      out.push(doc);
    }
  }
  return out;
}

/**
 * Does any movement-blocking wall OTHER than an open or closed-unlocked standard
 * door intersect (pointA, pointB) on the given scene level? Prevents door-aware
 * pathing from clearing a multi-cell segment that crosses both an unlocked door
 * and a solid/locked wall (#34, #45).
 */
export function hasBlockingNonDoorWallBetween(pointA, pointB, level = null) {
  if ( !pointA || !pointB ) return false;
  const walls = canvas?.walls?.placeables ?? canvas?.scene?.walls ?? [];
  const DOOR = globalThis.CONST?.WALL_DOOR_TYPES?.DOOR ?? 1;
  const CLOSED = globalThis.CONST?.WALL_DOOR_STATES?.CLOSED ?? 0;
  const OPEN = globalThis.CONST?.WALL_DOOR_STATES?.OPEN ?? 1;
  const MOVE_NONE = globalThis.CONST?.WALL_MOVEMENT_TYPES?.NONE ?? 0;
  for ( const w of walls ) {
    const doc = w?.document ?? w;
    if ( !doc || (doc.move === MOVE_NONE) ) continue;
    if ( !wallMatchesLevel(doc, level) ) continue;
    const isPassableDoor = (doc.door === DOOR) && ((doc.ds === CLOSED) || (doc.ds === OPEN));
    if ( isPassableDoor ) continue;
    const coords = doc.c;
    if ( !Array.isArray(coords) || (coords.length < 4) ) continue;
    if ( segmentsIntersect(pointA, pointB, {x: coords[0], y: coords[1]}, {x: coords[2], y: coords[3]}) ) {
      return true;
    }
  }
  return false;
}

/** Single-door convenience wrapper (kept for callers expecting one doc or null). */
export function closedUnlockedDoorBetween(pointA, pointB, level = null) {
  return closedUnlockedDoorsBetween(pointA, pointB, level)[0] ?? null;
}

/** Open a closed door document (#34). */
export async function openDoor(wallDoc) {
  if ( !wallDoc?.update ) return false;
  const OPEN = globalThis.CONST?.WALL_DOOR_STATES?.OPEN ?? 1;
  try {
    await wallDoc.update({ds: OPEN});
    return true;
  } catch {
    return false;
  }
}

/**
 * Change a token's elevation in place (no planar movement) — the vertical-only
 * waypoint of the movement workflow. Used when a horizontal approach is blocked
 * but the creature can still climb or descend toward its target's height.
 * Gates on vertical movement capability: flying creatures fly, grounded
 * creatures climb (the system enforces surface checks), and creatures that
 * cannot reach the elevation are left where they are.
 */
export async function changeTokenElevation(tokenDocument, elevation) {
  if ( !tokenDocument || !Number.isFinite(elevation) ) return false;
  const reachable = resolveReachableElevation(tokenDocument, tokenDocument.x ?? 0, tokenDocument.y ?? 0, elevation);
  if ( !reachable ) return false; // creature cannot reach this elevation from here
  return moveWithWatchdog(tokenDocument, { elevation: reachable.elevation, action: reachable.action }, { animate: false });
}

/**
 * Change the token's level the same way the changeLevel region behavior does once
 * its dialog is confirmed — a vertical move() that ignores walls — just without
 * the dialog, so automation does not stall on a prompt.
 */
export async function changeLevel(tokenDocument, destinationLevelId) {
  const level = canvas?.scene?.levels?.get?.(destinationLevelId);
  if ( !level || !tokenDocument ) return false;
  if ( typeof tokenDocument.move !== "function" ) return false;
  // Watchdog-raced like every other move: a level change issued inside a
  // changeLevel region can wedge at the same region checkpoints, and a wedged
  // level transition used to hang the turn until the timeout.
  return moveWithWatchdog(tokenDocument,
    { elevation: level.elevation.base, level: destinationLevelId, action: "walk" },
    { animate: false, constrainOptions: { ignoreWalls: true } });
}

/**
 * Rotate a token document to face its direction of travel. Uses the same mapping
 * core applies after a drag-move (canvas/placeables/token.mjs:4223):
 * rotation = toDegrees(ray.angle) - 90, where rotation 0 faces south.
 * A separate awaited update before the move makes the token visibly turn, then walk.
 */
export async function updateTokenRotation(tokenDocument, rotation) {
  if ( !tokenDocument ) return;
  try {
    await tokenDocument.update({rotation});
  } catch (err) {
    console.warn("[melting-pot] could not update token rotation:", err);
  }
}

/* -------------------------------------------- */
/*  Misc                                        */
/* -------------------------------------------- */

/**
 * Feet this actor may reposition per turn: 6 strides (the system's own planning
 * assumption) at the actor's stride length.
 */
export function turnMovementFeet(actor) {
  const stride = actor?.system?.movement?.stride;
  if ( !Number.isFinite(stride) ) return 30;
  return stride * 6;
}

export function whisperGM(content) {
  const gmIds = game.users.filter(u => u.isGM).map(u => u.id);
  if ( !gmIds.length ) return;
  ChatMessage.create({
    content,
    whisper: gmIds,
    speaker: {alias: "Melting Pot"}
  });
}
