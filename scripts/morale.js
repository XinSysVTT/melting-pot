/**
 * Melting Pot — morale (nerve).
 *
 * A per-combatant behavioral score in [0, 100] that degrades with battlefield events
 * and drives three dispositions:
 *   steady   — normal behavior
 *   wavering — stops advancing, defends, still fights in reach
 *   routing  — flees: escape + move away from the nearest threat, refuses to attack
 *
 * State persists on the actor (flags.melting-pot.morale) keyed to the combat id, so
 * it survives page reloads and resets when a new combat starts.
 *
 * Events: damage taken (scaled by the fraction of the pool lost), ally death,
 * local outnumbering at turn boundaries, small recovery otherwise. All debug-logged.
 */
import {MODULE_ID, getSetting, SETTINGS} from "./settings.js";
import * as compat from "./compat.js";
import {say as sayLine} from "./dialogue.js";
import {debug} from "./logger.js";

export const DISPOSITIONS = {STEADY: "steady", WAVERING: "wavering", ROUTING: "routing"};

/** Thresholds with hysteresis: rallying needs a higher score than breaking did. */
const ROUT_AT = 15;
const RALLY_AT = 30;
const WAVER_AT = 40;
const RALLY_WAVER_AT = 55;

const lastHealth = new Map(); // actorId → {value, max}
const lastRoundApplied = new Map(); // `${actorId}` → round of last per-round adjustment

/* -------------------------------------------- */
/*  State                                       */
/* -------------------------------------------- */

export function moraleEnabled() {
  return getSetting(SETTINGS.MORALE) !== false;
}

function startingMorale(actor) {
  const override = actor?.getFlag(MODULE_ID, "morale");
  return Number.isFinite(override) ? Math.min(Math.max(override, 0), 100) : 100;
}

export function isImmune(actor) {
  return actor?.getFlag(MODULE_ID, "moraleImmune") === true;
}

/** Current morale state for an actor within the active combat (or null when disabled/immune). */
export function stateFor(actor) {
  if ( !moraleEnabled() || !actor || isImmune(actor) ) return null;
  const combat = game.combat;
  if ( combat?.started !== true ) return null;
  const stored = actor.getFlag(MODULE_ID, "moraleState");
  const valid = stored && (stored.combatId === combat.id);
  if ( !valid ) return {level: startingMorale(actor), disposition: DISPOSITIONS.STEADY};
  return {level: stored.level, disposition: stored.disposition ?? dispositionFor(stored.level)};
}

function dispositionFor(level) {
  if ( level <= ROUT_AT ) return DISPOSITIONS.ROUTING;
  if ( level <= WAVER_AT ) return DISPOSITIONS.WAVERING;
  return DISPOSITIONS.STEADY;
}

/**
 * Disposition transitions with hysteresis: breaking is easy, rallying is not —
 * a routing combatant only recovers past RALLY_AT, a wavering one past RALLY_WAVER_AT.
 */
function transitionDisposition(previous, level) {
  switch ( previous ) {
    case DISPOSITIONS.ROUTING:
      if ( level > WAVER_AT ) return DISPOSITIONS.STEADY;
      if ( level >= RALLY_AT ) return DISPOSITIONS.WAVERING;
      return DISPOSITIONS.ROUTING;
    case DISPOSITIONS.WAVERING:
      if ( level <= ROUT_AT ) return DISPOSITIONS.ROUTING;
      if ( level > RALLY_WAVER_AT ) return DISPOSITIONS.STEADY;
      return DISPOSITIONS.WAVERING;
    default:
      return dispositionFor(level);
  }
}

async function adjust(actor, delta, reason) {
  const combat = game.combat;
  if ( !combat?.started || isImmune(actor) ) return;
  const current = stateFor(actor) ?? {level: startingMorale(actor), disposition: DISPOSITIONS.STEADY};
  const level = Math.min(Math.max(current.level + delta, 0), 100);
  const after = transitionDisposition(current.disposition, level);
  await actor.setFlag(MODULE_ID, "moraleState", {combatId: combat.id, level, disposition: after});
  // A solid hit stings — the combatant may cry out
  if ( delta <= -15 ) {
    const token = compat.getTokenDocument(actor);
    if ( token ) sayLine(token, "hurt", 0.5);
  }
  if ( current.disposition !== after ) {
    debug(`morale: ${actor.name} ${current.disposition} → ${after} (${level}, ${reason})`);
  } else {
    debug(`morale: ${actor.name} ${level} (${reason})`);
  }
}

/* -------------------------------------------- */
/*  Events                                      */
/* -------------------------------------------- */

export function registerMoraleHooks() {
  // Damage taken & deaths
  Hooks.on("updateActor", (actor, change) => {
    const res = change?.system?.resources;
    if ( !res || !game.combat?.started ) return;
    _trackDamage(actor);
    _trackDeath(actor);
  });
  // Per-round adjustments at turn boundaries
  Hooks.on("updateCombat", (combat, change) => {
    if ( combat?.started !== true ) return;
    if ( !("turn" in change) && !("round" in change) ) return;
    _perRoundAdjustments(combat);
  });
  Hooks.on("deleteCombat", (combat) => {
    // Morale flags are combat-keyed; they reset naturally on the next combat read
    lastHealth.clear();
    lastRoundApplied.clear();
  });
}

/** Track pool deltas per actor; large relative losses hit morale hardest.
 * Reserve-pool actors (heroes, Important adversaries) measure damage in wounds —
 * losing health is just losing stamina, not nerve. */
async function _trackDamage(actor) {
  if ( !actor?.resources ) return;
  const reserve = actor.system?.usesReserveResources === true;
  const res = actor.resources;
  const key = actor.id;
  const previous = lastHealth.get(key);
  const snapshot = reserve
    ? {value: res.wounds?.value ?? 0, max: res.wounds?.max ?? 0}
    : {value: res.health?.value ?? 0, max: res.health?.max ?? 0};
  lastHealth.set(key, snapshot);
  if ( !previous ) return;
  const lost = snapshot.value - previous.value;
  if ( lost <= 0 ) return;
  const poolMax = snapshot.max || previous.max;
  const fraction = poolMax > 0 ? Math.min(lost / poolMax, 1) : 0;
  const delta = -Math.round(10 + 25 * fraction);
  await adjust(actor, delta, `took ${lost} ${reserve ? "wounds" : "damage"}`);
}

/** Ally deaths shake everyone on the same side. */
async function _trackDeath(actor) {
  if ( !compat.isDead(actor) ) return;
  const key = `dead:${actor.id}:${game.combat?.id}`;
  if ( lastRoundApplied.get(key) ) return; // announce once
  lastRoundApplied.set(key, true);
  const D = CONST.TOKEN_DISPOSITIONS;
  for ( const placeable of canvas.tokens?.placeables ?? [] ) {
    const doc = placeable.document ?? placeable;
    const other = doc.actor;
    if ( !other || (other === actor) || !isOptedInListener(other) ) continue;
    if ( compat.dispositionTowards(other, actor) !== D.FRIENDLY ) continue;
    await adjust(other, -12, `ally ${actor.name} died`);
  }
}

function isOptedInListener(actor) {
  return actor?.getFlag(MODULE_ID, "auto") === true;
}

/** Once per round: local outnumbering penalizes, quiet rounds recover. */
async function _perRoundAdjustments(combat) {
  for ( const combatant of combat.combatants ) {
    const actor = combatant.actor;
    if ( !actor || !isOptedInListener(actor) || compat.isDead(actor) ) continue;
    const key = `${actor.id}:${combat.round}`;
    if ( lastRoundApplied.get(`${key}:adj`) === combat.round ) continue;
    lastRoundApplied.set(`${key}:adj`, combat.round);

    const token = combatant.token;
    if ( !token ) continue;
    const D = CONST.TOKEN_DISPOSITIONS;
    let enemies = 0;
    let allies = 0;
    for ( const placeable of canvas.tokens?.placeables ?? [] ) {
      const doc = placeable.document ?? placeable;
      const other = doc.actor;
      if ( !other || (other === actor) ) continue;
      const d = compat.distanceFeet(token, doc);
      if ( d > 30 ) continue;
      const disposition = compat.dispositionTowards(actor, other);
      if ( disposition === D.HOSTILE ) enemies++;
      else if ( disposition === D.FRIENDLY ) allies++;
    }
    if ( enemies >= 2 * (allies + 1) ) {
      await adjust(actor, -6, `outnumbered locally (${enemies}v${allies})`);
    } else {
      const current = stateFor(actor);
      const ceiling = startingMorale(actor);
      if ( current && (current.level < ceiling) && (current.level > 0) ) {
        await adjust(actor, +4, `steady round`);
      }
    }
  }
}
