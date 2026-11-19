/**
 * Melting Pot — combat memory.
 *
 * Per-combat tactical memory shared by the decision engine:
 *   grudges        — how much damage each enemy has dealt to each opted-in actor
 *   lastTargets    — the target each actor chose last turn (persistence: no flip-flopping)
 *   sharedTargets  — which targets opted-in allies already picked this round (spread the team)
 *   lastKnown      — last-known position of each enemy (M12): refreshed on every sighting,
 *                    aged by combat round, consumed by hidden-target pursuit
 *
 * State lives in a module-level store keyed to the combat id; it resets when a new
 * combat starts and survives page reloads only within the session.
 */
import {onPoolLoss} from "./attribution.js";
import * as compat from "./compat.js";
import {debug} from "./logger.js";

let store = {combatId: null, round: null, grudges: new Map(), lastTargets: new Map(), sharedTargets: new Map(), buffsUsed: new Set(), lastKnown: new Map()};

/** The memory store for the active combat (reset when the combat changes). */
export function getMemory(combat) {
  const id = combat?.id ?? null;
  if ( store.combatId !== id ) {
    debug("memory: new combat store", id);
    store = {combatId: id, round: null, grudges: new Map(), lastTargets: new Map(), sharedTargets: new Map(), buffsUsed: new Set(), lastKnown: new Map()};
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

/**
 * Record the target of ANY plan that bears one — attack, move, or flee. The
 * engine calls this for every plan.target-bearing plan, so actors that chase or
 * reposition without attacking (guardians, pursuers) write memory too and
 * persistenceBonus can stabilize their target picks instead of letting them
 * re-roll between equidistant enemies every step.
 *
 * lastTargets pins the choice for the next pick. Attack- and move-shaped plans
 * also gain the actor in sharedTargets for this round (recordTargetChoice) so
 * allies spread out; a FLEE plan's "target" is the threat the actor is running
 * FROM — pinning it for the fleeing actor's own persistence is right, but
 * broadcasting it as the team's picked priority would send allies piling onto
 * the pursuer's victim, so the shared record is skipped for flee plans.
 *
 * Plans without a usable target are a no-op. The store is derived from
 * `combatOrStore`: a prebuilt memory store (as the engine holds one for the
 * whole turn) is used as-is, a Combat document is derived through getMemory,
 * and omitting the argument falls back to the game.combat global. Deriving
 * from the global mid-turn is what this parameter exists to avoid: a round
 * transition nulls/switches the global and getMemory would RESET the store,
 * writing persistence into a throwaway object.
 * @param {CrucibleActor} actor           the acting actor
 * @param {object} plan                   a decision plan; only plan.target matters
 * @param {Combat|object} [combatOrStore] the triggering combat, or the turn's
 *                                        prebuilt memory store; defaults to game.combat
 */
export function recordPlanTarget(actor, plan, combatOrStore = null) {
  const actorKey = compat.actorKey(actor);
  const targetKey = compat.actorKey(plan?.target?.actor);
  if ( !actorKey || !targetKey ) return;
  const memory = (combatOrStore?.lastTargets instanceof Map)
    ? combatOrStore
    : getMemory(combatOrStore ?? game.combat);
  if ( plan.type !== "flee" ) {
    recordTargetChoice(memory, actorKey, targetKey);
  }
  recordLastTarget(memory, actorKey, targetKey);
}

/* -------------------------------------------- */
/*  Last-known positions (hidden-target pursuit) */
/* -------------------------------------------- */

/** Pin fresh sightings: every enemy the witness can currently see updates that
 *  enemy's entry in the shared store. Called once per decision step with the
 *  perception snapshot's enemy list. */
export function noteSightings(memory, witness, enemies, round) {
  if ( !memory?.lastKnown ) return;
  const witnessKey = compat.actorKey(witness);
  for ( const e of enemies ) {
    if ( !e?.actor || e.incapacitated ) continue;
    const key = compat.actorKey(e.actor);
    if ( !key ) continue;
    memory.lastKnown.set(key, {
      cell: e.cell,
      levelId: e.levelId ?? null,
      elevation: e.elevation ?? 0,
      round,
      witness: witnessKey
    });
  }
}

/** The last-known-position entry for a target, or null. */
export function lastKnownOf(memory, targetActorId) {
  return memory?.lastKnown?.get(targetActorId) ?? null;
}

/** Drop a target's last-known entry (expired, or no longer relevant). */
export function forgetTarget(memory, targetActorId) {
  memory?.lastKnown?.delete(targetActorId);
}

export function registerMemoryHooks() {
  onPoolLoss((actor, lost, attacker) => _recordGrudge(actor, lost, attacker));
  Hooks.on("deleteCombat", () => resetMemory());
}

/** Drop the module-global store entirely (unit-test seam: the mock's resetStores
 *  calls this between tests so lastTargets/grudges never leak across cases). */
export function resetMemory() {
  store = {combatId: null, round: null, grudges: new Map(), lastTargets: new Map(), sharedTargets: new Map(), buffsUsed: new Set(), lastKnown: new Map()};
}

/** Record a grudge entry against the attacker. */
function _recordGrudge(victim, lost, attacker) {
  if ( !attacker ) return debug(`memory: ${victim.name} lost ${lost} hp (attacker unknown)`);
  const memory = getMemory(game.combat);
  const victimKey = compat.actorKey(victim);
  const attackerKey = compat.actorKey(attacker);
  if ( !victimKey || !attackerKey ) return;
  const grudgeMap = memory.grudges.get(victimKey) ?? new Map();
  grudgeMap.set(attackerKey, (grudgeMap.get(attackerKey) ?? 0) + lost);
  memory.grudges.set(victimKey, grudgeMap);
  debug(`memory: grudge ${victim.name} → ${attacker.name} +${lost}`);
}
