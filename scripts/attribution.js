/**
 * Melting Pot — damage attribution.
 *
 * SINGLE source of truth for "who hurt whom": one updateActor hook computes each
 * actor's pool loss exactly once per tick and dispatches it to registered listeners
 * (morale, memory/grudges, debrief). Consumers must not read pools themselves —
 * a destructive per-consumer baseline is what caused the 0.8.0 regression where
 * only the first registered consumer ever saw damage.
 *
 * Pool selection: wounds for reserve-pool actors (heroes, Important adversaries),
 * health for everyone else. Baselines seed at combat start and clear at combat end.
 */
import * as compat from "./compat.js";
import {debug} from "./logger.js";

const ATTRIBUTION_WINDOW_MS = 12000;
const listeners = [];
const gainListeners = [];
const lastHealth = new Map(); // actorId → {value, max}

/**
 * Register a pool-loss listener.
 * @param {(actor, lost: number, attacker: CrucibleActor|null) => void} fn
 */
export function onPoolLoss(fn) {
  listeners.push(fn);
}

/**
 * Register a pool-gain listener (healing / restoration), dispatched from the same
 * single baseline as losses so consumers never read pools themselves.
 * @param {(actor, gained: number) => void} fn
 */
export function onPoolGain(fn) {
  gainListeners.push(fn);
}

export function registerAttributionHooks() {
  Hooks.on("updateActor", (actor, change) => {
    if ( !change?.system?.resources || !game.combat?.started ) return;
    const pool = activePool(actor);
    const delta = takePoolDelta(actor, pool);
    if ( delta > 0 ) {
      for ( const fn of gainListeners ) {
        try { fn(actor, delta); }
        catch (err) { debug("attribution gain listener failed:", err); }
      }
      return;
    }
    const lost = -delta;
    if ( lost <= 0 ) return;
    const attacker = recentHostileAttacker(actor);
    debug(`attribution: ${actor.name} lost ${lost} ${pool === actor.resources?.wounds ? "wounds" : "health"}${attacker ? ` → ${attacker.name}` : ""}`);
    for ( const fn of listeners ) {
      try { fn(actor, lost, attacker); }
      catch (err) { debug("attribution listener failed:", err); }
    }
  });
  // Seed baselines when a combat starts; clear when it ends (prevents stale
  // baselines from a previous encounter swallowing the first hit of the next one)
  Hooks.on("combatStart", (combat) => {
    lastHealth.clear();
    for ( const c of combat.combatants ) seedActor(c.actor);
  });
  Hooks.on("deleteCombat", () => lastHealth.clear());
}

function activePool(actor) {
  const reserve = actor.system?.usesReserveResources === true;
  return reserve ? actor.resources?.wounds : actor.resources?.health;
}

function seedActor(actor) {
  const pool = activePool(actor);
  const key = compat.actorKey(actor);
  if ( pool && key ) lastHealth.set(key, {value: pool.value ?? 0, max: pool.max ?? 0});
}

/** Compare the pool's current value against the baseline; returns the signed
 *  change (negative = loss/damage, positive = gain/healing; 0 without a baseline).
 *  Crucible reserve-pool actors count `wounds.value` UP from 0 toward `max` as
 *  they take damage (actor-base.mjs:257), so wounds deltas are inverted (#17). */
function takePoolDelta(actor, pool) {
  const key = compat.actorKey(actor);
  if ( !key ) return 0;
  const previous = lastHealth.get(key);
  lastHealth.set(key, {value: pool?.value ?? 0, max: pool?.max ?? 0});
  if ( !previous ) return 0;
  const raw = (pool?.value ?? 0) - previous.value;
  return (pool === actor.resources?.wounds) ? -raw : raw;
}

/** The speaker of the most recent Crucible action message who is hostile to the victim. */
export function recentHostileAttacker(victim) {
  const cutoff = Date.now() - ATTRIBUTION_WINDOW_MS;
  for ( const message of [...game.messages].reverse() ) {
    const timestamp = message.timestamp ?? message?._source?.timestamp ?? 0;
    if ( timestamp < cutoff ) break;
    if ( !message.flags?.crucible?.action ) continue;
    const tokenId = message.speaker?.token;
    const tokenActor = tokenId ? (canvas?.tokens?.placeables ?? []).find(p => (p.document?.id ?? p.id) === tokenId)?.actor : null;
    const attackerId = message.speaker?.actor;
    const attacker = tokenActor ?? (attackerId ? game.actors.get(attackerId) : null);
    if ( !attacker || (attacker === victim) ) continue;
    if ( compat.isHostileTowards(attacker, victim) ) return attacker;
  }
  return null;
}
