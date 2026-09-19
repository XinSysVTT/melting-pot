/**
 * Melting Pot — damage attribution.
 *
 * Single source of truth for "who hurt whom": one health-delta registry per actor and
 * one recent-hostile-attacker scan over Crucible action chat messages. Consumers:
 * memory.js (grudges), morale.js (nerve damage), debrief.js (damage MVP).
 */

const ATTRIBUTION_WINDOW_MS = 12000;
import * as compat from "./compat.js";
const lastHealth = new Map(); // actorId → {value, max}

/**
 * Track a resource pool delta for an actor. Returns the positive loss since the
 * previous update (0 when the pool grew or there is no baseline yet).
 * @param {CrucibleActor} actor
 * @param {{value: number, max: number}} pool  the pool to watch (health, or wounds for reserve actors)
 * @returns {number}
 */
export function takePoolLoss(actor, pool) {
  const key = actor.id;
  const previous = lastHealth.get(key);
  lastHealth.set(key, {value: pool?.value ?? 0, max: pool?.max ?? 0});
  if ( !previous ) return 0;
  return Math.max(previous.value - (pool?.value ?? 0), 0);
}

/** The speaker of the most recent Crucible action message who is hostile to the victim. */
export function recentHostileAttacker(victim) {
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

/** Who most plausibly dealt the pool loss the caller just measured. */
export function attackerForLoss(victim, lost) {
  if ( lost <= 0 ) return null;
  return recentHostileAttacker(victim);
}
