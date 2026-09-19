/**
 * Melting Pot — combat memory.
 *
 * Per-combat tactical memory shared by the decision engine:
 *   grudges        — how much damage each enemy has dealt to each opted-in actor
 *   lastTargets    — the target each actor chose last turn (persistence: no flip-flopping)
 *   sharedTargets  — which targets opted-in allies already picked this round (spread the team)
 *
 * State lives in a module-level store keyed to the combat id; it resets when a new
 * combat starts and survives page reloads only within the session.
 */
import * as compat from "./compat.js";
import {debug} from "./logger.js";

let store = {combatId: null, round: null, grudges: new Map(), lastTargets: new Map(), sharedTargets: new Map(), buffsUsed: new Set()};

/** The memory store for the active combat (reset when the combat changes). */
export function getMemory(combat) {
  const id = combat?.id ?? null;
  if ( store.combatId !== id ) {
    debug("memory: new combat store", id);
    store = {combatId: id, round: null, grudges: new Map(), lastTargets: new Map(), sharedTargets: new Map(), buffsUsed: new Set()};
  }
  // Shared-target counts are per-round
  if ( combat && (store.round !== combat.round) ) {
    store.round = combat.round;
    store.sharedTargets = new Map();
  }
  return store;
}

/** Record a target choice so allies can spread out this round. */
export function recordTargetChoice(memory, actorId, targetActorId) {
  if ( !memory || !targetActorId ) return;
  const set = memory.sharedTargets.get(targetActorId) ?? new Set();
  set.add(actorId);
  memory.sharedTargets.set(targetActorId, set);
}

/** How many opted-in allies already picked this target this round (excluding actor). */
export function sharedCount(memory, targetActorId, actorId) {
  const set = memory?.sharedTargets?.get(targetActorId);
  if ( !set ) return 0;
  return set.has(actorId) ? set.size - 1 : set.size;
}

/** Total damage `attackerId` has dealt to `victimId` this combat. */
export function grudge(memory, victimId, attackerId) {
  return memory?.grudges?.get(victimId)?.get(attackerId) ?? 0;
}

/** The target this actor chose last turn, or null. */
export function lastTarget(memory, actorId) {
  return memory?.lastTargets?.get(actorId) ?? null;
}

export function recordLastTarget(memory, actorId, targetActorId) {
  if ( memory && targetActorId ) memory.lastTargets.set(actorId, targetActorId);
}

/* -------------------------------------------- */
/*  Damage attribution                          */
/* -------------------------------------------- */

const lastHealth = new Map(); // actorId → {value, max}
const ATTRIBUTION_WINDOW_MS = 12000;

export function registerMemoryHooks() {
  Hooks.on("updateActor", (actor, change) => {
    if ( !change?.system?.resources || !game.combat?.started ) return;
    _attributeDamage(actor);
  });
  Hooks.on("deleteCombat", () => { store = {combatId: null, round: null, grudges: new Map(), lastTargets: new Map(), sharedTargets: new Map()}; lastHealth.clear(); });
}

/** On a health decrease, blame the hostile actor from the most recent action message. */
async function _attributeDamage(victim) {
  const res = victim.resources;
  if ( !res?.health ) return;
  const key = victim.id;
  const previous = lastHealth.get(key);
  lastHealth.set(key, {value: res.health.value, max: res.health.max});
  if ( !previous ) return;
  const lost = previous.value - res.health.value;
  if ( lost <= 0 ) return;

  const memory = getMemory(game.combat);
  const attacker = _recentHostileAttacker(victim);
  if ( !attacker ) return debug(`memory: ${victim.name} lost ${lost} hp (attacker unknown)`);
  const grudgeMap = memory.grudges.get(victim.id) ?? new Map();
  grudgeMap.set(attacker.id, (grudgeMap.get(attacker.id) ?? 0) + lost);
  memory.grudges.set(victim.id, grudgeMap);
  debug(`memory: grudge ${victim.name} → ${attacker.name} +${lost}`);
}

/** The speaker of the most recent Crucible action message who is hostile to the victim. */
function _recentHostileAttacker(victim) {
  const cutoff = Date.now() - ATTRIBUTION_WINDOW_MS;
  for ( const message of [...game.messages].reverse() ) {
    const timestamp = message.timestamp ?? message?._source?.timestamp ?? 0;
    if ( timestamp < cutoff ) break;
    if ( !message.flags?.crucible?.action ) continue;
    const attackerId = message.speaker?.actor;
    const attacker = attackerId ? game.actors.get(attackerId) : null;
    if ( !attacker || (attacker === victim) ) continue;
    if ( compat.isHostileTowards(attacker, victim) ) return attacker;
  }
  return null;
}
