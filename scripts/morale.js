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
import {onPoolLoss} from "./attribution.js";
import {TUNING} from "./tuning.js";
import {say as sayLine} from "./dialogue.js";
import {debug} from "./logger.js";

export const DISPOSITIONS = {STEADY: "steady", WAVERING: "wavering", ROUTING: "routing"};

/** Thresholds with hysteresis: rallying needs a higher score than breaking did. */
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

/**
 * Current morale state for an actor within the given combat (or null when
 * disabled/immune). The combat is passed by the engine — the same object that
 * triggered the turn — because the game.combat global can transition (or null)
 * mid-turn while state must stay keyed to the triggering combat. Falls back to
 * the global when called without one (hook listeners, older callers).
 * @param {CrucibleActor} actor
 * @param {Combat} [combat]  the combat to key the state against; defaults to game.combat
 */
export function stateFor(actor, combat = null) {
  if ( !moraleEnabled() || !actor || isImmune(actor) ) return null;
  const combatRef = combat ?? game.combat;
  if ( combatRef?.started !== true ) return null;
  const stored = actor.getFlag(MODULE_ID, "moraleState");
  const valid = stored && (stored.combatId === combatRef.id);
  if ( !valid ) return {level: startingMorale(actor), disposition: DISPOSITIONS.STEADY};
  return {level: stored.level, disposition: stored.disposition ?? dispositionFor(stored.level)};
}

function dispositionFor(level) {
  if ( level <= TUNING.morale.routAt ) return DISPOSITIONS.ROUTING;
  if ( level <= TUNING.morale.waverAt ) return DISPOSITIONS.WAVERING;
  return DISPOSITIONS.STEADY;
}

/**
 * Disposition transitions with hysteresis: breaking is easy, rallying is not —
 * a routing combatant only recovers past RALLY_AT, a wavering one past RALLY_WAVER_AT.
 */
function transitionDisposition(previous, level) {
  switch ( previous ) {
    case DISPOSITIONS.ROUTING:
      if ( level > TUNING.morale.waverAt ) return DISPOSITIONS.STEADY;
      if ( level >= TUNING.morale.rallyAt ) return DISPOSITIONS.WAVERING;
      return DISPOSITIONS.ROUTING;
    case DISPOSITIONS.WAVERING:
      if ( level <= TUNING.morale.routAt ) return DISPOSITIONS.ROUTING;
      if ( level > TUNING.morale.rallyWaverAt ) return DISPOSITIONS.STEADY;
      return DISPOSITIONS.WAVERING;
    default:
      return dispositionFor(level);
  }
}

async function adjust(actor, delta, reason, combatRef = null) {
  const combat = combatRef ?? game.combat;
  if ( !combat?.started || isImmune(actor) ) return;
  // Key the state against the combat the caller holds — the game.combat global
  // can transition (or null) mid-turn while the adjustment belongs to the
  // triggering combat.
  const current = stateFor(actor, combat) ?? {level: startingMorale(actor), disposition: DISPOSITIONS.STEADY};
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
  // Damage → nerve loss is dispatched by attribution.js
  onPoolLoss((actor, lost) => _trackDamage(actor, lost));
  Hooks.on("updateActor", (actor) => {
    if ( !game.combat?.started ) return;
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
    lastRoundApplied.clear();
  });
}

/** Nerve damage scales with the fraction of the pool lost.
 * Reserve-pool actors (heroes, Important adversaries) measure damage in wounds —
 * losing health is just losing stamina, not nerve. */
async function _trackDamage(actor, lost) {
  if ( !actor?.resources || !(lost > 0) ) return;
  const reserve = actor.system?.usesReserveResources === true;
  const pool = reserve ? actor.resources.wounds : actor.resources.health;
  const poolMax = pool?.max ?? 0;
  const fraction = poolMax > 0 ? Math.min(lost / poolMax, 1) : 0;
  const delta = -Math.round(TUNING.morale.damageBase + TUNING.morale.damageScale * fraction);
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
    await adjust(other, -TUNING.morale.allyDeathPenalty, `ally ${actor.name} died`);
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
      // The fallen neither threaten nor reassure: corpses and the incapacitated
      // used to count toward local odds, so a lone survivor beside three dead
      // foes read as outnumbered
      if ( compat.isDead(other) || compat.isIncapacitated(other) ) continue;
      const d = compat.distanceFeet(token, doc);
      if ( d > TUNING.morale.regenRadius ) continue;
      const disposition = compat.dispositionTowards(actor, other);
      if ( disposition === D.HOSTILE ) enemies++;
      else if ( disposition === D.FRIENDLY ) allies++;
    }
    if ( enemies >= TUNING.morale.outnumberRatio * (allies + 1) ) {
      await adjust(actor, -TUNING.morale.outnumberPenalty, `outnumbered locally (${enemies}v${allies})`, combat);
    } else {
      // The combat ARGUMENT, not the global: the hook's combat is authoritative
      // and the global can already have transitioned by the time we get here.
      const current = stateFor(actor, combat);
      const ceiling = startingMorale(actor);
      if ( current && (current.level < ceiling) ) {
        await adjust(actor, +TUNING.morale.regenPerRound, `steady round`, combat);
      }
    }
  }
}
