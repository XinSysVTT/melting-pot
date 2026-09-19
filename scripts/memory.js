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
import {takePoolLoss, attackerForLoss} from "./attribution.js";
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

export function registerMemoryHooks() {
  Hooks.on("updateActor", (actor, change) => {
    if ( !change?.system?.resources || !game.combat?.started ) return;
    _attributeDamage(actor);
  });
  Hooks.on("deleteCombat", () => { store = {combatId: null, round: null, grudges: new Map(), lastTargets: new Map(), sharedTargets: new Map(), buffsUsed: new Set()}; });
}

/** On a health decrease, blame the hostile actor from the most recent action message. */
function _attributeDamage(victim) {
  const reserve = victim.system?.usesReserveResources === true;
  const pool = reserve ? victim.resources?.wounds : victim.resources?.health;
  const lost = takePoolLoss(victim, pool);
  if ( lost <= 0 ) return;

  const memory = getMemory(game.combat);
  const attacker = attackerForLoss(victim, lost);
  if ( !attacker ) return debug(`memory: ${victim.name} lost ${lost} hp (attacker unknown)`);
  const grudgeMap = memory.grudges.get(victim.id) ?? new Map();
  grudgeMap.set(attacker.id, (grudgeMap.get(attacker.id) ?? 0) + lost);
  memory.grudges.set(victim.id, grudgeMap);
  debug(`memory: grudge ${victim.name} → ${attacker.name} +${lost}`);
}
