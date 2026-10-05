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

/**
 * Fraction of physical health remaining, in [0, 1].
 * Reserve-resource actors (Important adversaries, heroes) use wounds as their real health pool.
 */
export function healthFraction(actor) {
  const res = actor?.resources ?? actor?.system?.resources;
  if ( !res ) return 1;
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

/* -------------------------------------------- */
/*  Tokens, dispositions, distances             */
/* -------------------------------------------- */

/** The primary Token (placeable or TokenDocument — getActiveTokens depends on core args) for this Actor, or null. */
export function getToken(actor) {
  return actor?.getActiveTokens?.(true, true)?.[0] ?? null;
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
  const center = token?.center ?? token?.object?.center ?? {x: token?.x ?? 0, y: token?.y ?? 0};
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
  const push = (a) => { if ( a && !seen.has(a.id) ) { seen.add(a.id); out.push(a); } };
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
  const regions = canvas.scene?.regions ?? [];
  if ( !regions?.length ) return [];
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
    const shapes = region.shapes ?? [];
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
 *  ellipse, polygon). Unknown shapes fail open — not feared. */
export function pointInRegionShape(shape, point) {
  const d = shape?.data ?? {};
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
  return action?.usage?.isAttack === true;
}

/**
 * Effective maximum attack range in feet, or null when unknown.
 * Ranged actions carry a numeric range.maximum once the weapon choice is prepared.
 */
export function attackRangeFeet(action, actor) {
  const range = action?.range;
  if ( Number.isFinite(range?.maximum) ) return range.maximum;
  // Weapon-configured actions (strike) may resolve range through usage; consult equipped weapons as fallback
  if ( action?.usage?.isRanged ) {
    for ( const w of equippedWeapons(actor) ) {
      const max = w?.system?.range?.maximum;
      if ( Number.isFinite(max) ) return max;
    }
  }
  return null;
}

export function equippedWeapons(actor) {
  const weapons = actor?.itemTypes?.weapon ?? [];
  return weapons.filter(w => w?.system?.equipped && !w?.system?.dropped);
}

/**
 * Castable spell actions for this actor: one CrucibleSpellAction per known iconic
 * spell composition. Spell actions are NOT part of actor.actions — the system builds
 * them on demand for "spell.*" ids (see CrucibleActor.macroAction).
 * @returns {CrucibleSpellAction[]}
 */
export function spellActions(actor) {
  const SpellAction = game.system?.api?.models?.CrucibleSpellAction;
  const grimoire = actor?.grimoire ?? actor?.system?.grimoire;
  if ( !SpellAction || !grimoire?.iconicSpells ) return [];
  // Component references may be lowercase id strings or resolved config objects with .id
  const part = (v) => (typeof v === "string" ? v : (v?.id ?? "none")).toLowerCase();
  const composed = SpellAction.COMPOSITION_STATES?.COMPOSED ?? "composed";
  const actions = [];
  for ( const spell of grimoire.iconicSpells ) {
    if ( spell.system?.isKnown === false ) continue;
    for ( const a of spell.system?.actions ?? [] ) {
      const rune = part(a.rune);
      const gesture = part(a.gesture);
      const inflection = part(a.inflection);
      const id = `spell.${rune}.${gesture}.${inflection}`;
      try {
        // Construct with the spell's own action data — fromId alone under-configures
        // (no healing flag, wrong target/cost). Each action carries its mpKind.
        const data = { ...a, id, rune, gesture, inflection, composition: composed, tags: [...(a.tags ?? []), "spell", "iconicSpell"] };
        const action = new SpellAction(data, { actor });
        const isHeal = a.damage?.restoration === true;
        action.mpKind = isHeal ? "heal" : spellKind(action);
        actions.push(action);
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
  let action;
  if ( actionId.startsWith("spell.") ) {
    action = spellActions(actor).find(a => a.id === actionId);
    if ( !action ) throw new Error(`Spell action "${actionId}" is not available on actor "${actor?.name}"`);
  } else {
    action = actor?.actions?.[actionId];
    if ( !action ) throw new Error(`Action "${actionId}" does not exist on actor "${actor?.name}"`);
  }
  const previous = action.usage?.forcedTargets;
  if ( action.usage ) action.usage.forcedTargets = forcedTargets;
  try {
    if ( actionId.startsWith("spell.") ) {
      return await action.use({dialog: false, token: tokenDocument});
    }
    return await actor.useAction(actionId, {dialog: false, token: tokenDocument});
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
  if ( usage.restoration || action.damage?.restoration === true ) return "heal";
  const targetCfg = globalThis.SYSTEM?.ACTION?.TARGET_TYPES?.[action.target?.type];
  if ( targetCfg?.region ) return "region";
  if ( action.target?.type === "self" ) return "buff";
  if ( usage.isAttack ) return "attack";
  return "other";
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
    waypoint.elevation = elevation;
    waypoint.action = action;
  }
  if ( typeof tokenDocument.move === "function" ) {
    try {
      // A previously interrupted move can leave this token's movement workflow
      // pending forever (v14 pauses resolution at region checkpoints); issuing a
      // new move also stops the old one, but make it explicit so a wedged
      // workflow can never hold the next hop hostage.
      tokenDocument.stopMovement?.();
      // Race the workflow against a watchdog: a move that never resolves (region
      // checkpoint pending) is treated as blocked so the caller zeroes the
      // movement budget and ends its turn instead of hanging to the timeout.
      const MOVE_WATCHDOG_MS = TUNING.movement.moveWatchdogMs;
      let watchdog;
      const gate = new Promise(resolve => { watchdog = setTimeout(() => resolve("watchdog"), MOVE_WATCHDOG_MS); });
      const result = await Promise.race([tokenDocument.move(waypoint), gate]);
      clearTimeout(watchdog);
      if ( result === "watchdog" ) {
        // The move() promise stays pending — stop the wedged workflow so the
        // token does not keep walking underneath the following turns.
        tokenDocument.stopMovement?.();
        console.warn(`[melting-pot] move workflow for "${tokenDocument.name}" did not resolve within ${MOVE_WATCHDOG_MS}ms — treating as blocked`);
        return false;
      }
      // v14 TokenDocument#move resolves to a boolean (canvas/placeables/token.mjs)
      // — success is exactly `true`; false/undefined/objects all mean blocked.
      // (A former `typeof result === "object" && result.completed !== false` arm
      // could never fire and would misclassify future object results.)
      return result === true;
    } catch (err) {
      console.warn("[melting-pot] TokenDocument#move failed — not teleporting as a fail-safe:", err);
      return false;
    }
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

/**
 * Change a token's elevation in place (no planar movement) — the vertical-only
 * waypoint of the movement workflow. Used when a horizontal approach is blocked
 * but the creature can still climb or descend toward its target's height.
 * The workflow clamps to what the creature's stride and the terrain allow.
 */
export async function changeTokenElevation(tokenDocument, elevation) {
  if ( !tokenDocument || !Number.isFinite(elevation) ) return false;
  const action = (elevation < (tokenDocument.elevation ?? 0)) ? "fly" : "climb";
  try {
    await tokenDocument.move({ elevation, action }, { animate: false });
    return true;
  } catch (err) {
    return false;
  }
}

/**
 * Change the token's level the same way the changeLevel region behavior does once
 * its dialog is confirmed — a vertical move() that ignores walls — just without
 * the dialog, so automation does not stall on a prompt.
 */
export async function changeLevel(tokenDocument, destinationLevelId) {
  const level = canvas?.scene?.levels?.get?.(destinationLevelId);
  if ( !level || !tokenDocument ) return false;
  try {
    // v14 move() resolves false when the move is refused (blocked, collision) —
    // reporting true unconditionally made the engine count the action on the OLD
    // level while the token never left it.
    const moved = await tokenDocument.move(
      { elevation: level.elevation.base, level: destinationLevelId, action: "walk" },
      { animate: false, constrainOptions: { ignoreWalls: true } });
    return moved === true;
  } catch (err) {
    console.warn(`[melting-pot] could not change level to ${destinationLevelId}:`, err);
    return false;
  }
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
