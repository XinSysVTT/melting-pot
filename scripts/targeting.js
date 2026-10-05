import {TUNING} from "./tuning.js";
import {sharedCount} from "./memory.js";
import {debug} from "./logger.js";

/**
 * Pick the best target from a snapshot's enemy list.
 * Scoring favors wounded (finishable) enemies that are close, adds a flanking bonus
 * when engaging the enemy would raise its Flanked stage, penalizes enemies our
 * allies already engage (never counting the acting actor itself — Crucible
 * engagement is symmetric, so the actor standing next to its target is in the
 * enemy's engagement set too), adds a grudge bonus toward whoever hurt us most,
 * keeps last turn's target for stability, and spreads the team across enemies.
 * Social penalties (spread + engaging) are denominated in equivalent feet of
 * distance and halved inside the melee band, so they scale with the profile's
 * own distance sensitivity and can never outweigh distance itself.
 * @param {PerceivedCombatant[]} enemies   non-incapacitated enemies from perception
 * @param {object} profile                 the resolved archetype profile
 * @param {object} [options]
 * @param {boolean} [options.preferRanged] weight distance less (ranged attacker)
 * @param {Token} [options.selfToken]      acting actor's placeable (flanking queries)
 * @param {object} [options.memory]        combat memory (grudges, lastTargets, sharedTargets)
 * @param {string} [options.actorId]       acting actor id
 * @returns {PerceivedCombatant|null}
 */
export function pickTarget(enemies, profile, {preferRanged = false, selfToken = null, memory = null, actorId = null} = {}) {
  if ( !enemies?.length ) return null;
  const distanceWeight = preferRanged ? Math.max(profile.distanceWeight / 4, 0.5) : profile.distanceWeight;
  // Score per foot of distance — social penalties share this rate (tuning.targeting)
  // so crowding is measured in the same currency as distance and can never dominate it.
  const feetRate = distanceWeight * 0.1;
  const flankWeight = profile.flankWeight ?? TUNING.targeting.flankWeightDefault;
  const previousTargetId = memory?.lastTargets?.get?.(actorId) ?? null;
  // Symmetric engagement: the acting actor is listed among its target's enemies.
  // Match it by actor id, or by token id for entries that are the acting token itself.
  const selfActorId = actorId ?? selfToken?.actor?.id ?? null;
  const selfTokenId = selfToken?.id ?? null;

  let best = null;
  let bestScore = -Infinity;
  for ( const enemy of enemies ) {
    const finishBonus = (1 - enemy.healthPct) * profile.finishWeight;
    const distancePenalty = enemy.distanceFeet * feetRate;
    // Verticality: an enemy on another level cannot be meleed — chasing it means
    // finding the stairs, so only prefer it when nothing closer to hand exists.
    // A melee-profile actor likewise deprioritizes a target hovering overhead on
    // the same level (a drake 50 ft up is not a sword target).
    const meleeProfile = !preferRanged;
    const verticallyUnreachable = Math.abs(enemy.verticalDeltaFt ?? 0) > TUNING.vertical.meleeVerticalLimit;
    const levelPenalty = ((enemy.sameLevel === false) || (meleeProfile && verticallyUnreachable))
      ? TUNING.vertical.crossLevelPenalty : 0;
    // Line of sight: a target behind walls can't be attacked from here — prefer
    // visible foes, or approach the house when nothing else remains
    const sightPenalty = (enemy.sightBlocked === true) ? TUNING.targeting.blindTargetPenalty : 0;

    // Flanking: engaging this enemy raises its Flanked stage; allies already
    // engaged with it waste their bonus, so spread attackers instead
    let flankBonus = 0;
    let alliesEngaging = 0;
    const enemyPlaceable = enemy.token?.object ?? enemy.token;
    if ( selfToken && enemyPlaceable?.engagement ) {
      try {
        const flanking = selfToken.getFlankingAgainst?.(enemyPlaceable, {includeSelf: true});
        if ( flanking ) flankBonus = flanking.flanked * flankWeight;
      } catch (err) { /* engagement data unavailable — skip flanking scoring */ }
      for ( const engagedEnemy of enemyPlaceable.engagement.enemies ?? [] ) {
        const foe = engagedEnemy?.actor;
        if ( !foe || (foe === enemy.actor) ) continue;          // the enemy itself is not an engaging ally
        if ( selfActorId && (foe.id === selfActorId) ) continue; // engagement is symmetric — the actor is in the set too; never count yourself
        if ( selfTokenId && (engagedEnemy.id === selfTokenId) ) continue;
        alliesEngaging++;
      }
    }

    // Tactical memory
    const grudgeBonus = Math.min(memory?.grudges?.get?.(actorId)?.get?.(enemy.actor.id) ?? 0, TUNING.targeting.grudgeCap) * TUNING.targeting.grudgeScale;
    const persistenceBonus = (enemy.actor.id === previousTargetId) ? TUNING.targeting.persistenceBonus : 0;
    // Social penalties in equivalent feet of distance (tuning.targeting): allies
    // who already picked this target, plus other foes already engaged with it.
    // Inside the melee band the engaging tax is halved — a toe-to-toe scrum is
    // the normal state of melee, not a crowd — and the total is capped so a
    // dogpile can never outweigh simply closing the distance to fight.
    const spreadFeet = ((memory?.sharedTargets) ? sharedCount(memory, enemy.actor.id, actorId) : 0) * TUNING.targeting.spreadFeet;
    const engagedPerFoe = (enemy.distanceFeet <= TUNING.targeting.meleeBandFeet)
      ? TUNING.targeting.engagedMeleeFeet : TUNING.targeting.engagedFeet;
    const socialFeet = Math.min(spreadFeet + (alliesEngaging * engagedPerFoe), TUNING.targeting.socialPenaltyCapFeet);

    const score = finishBonus + flankBonus + grudgeBonus + persistenceBonus
      - (socialFeet * feetRate) - distancePenalty
      - levelPenalty - sightPenalty;
    if ( score > bestScore ) {
      bestScore = score;
      best = enemy;
    }
  }
  debug("targeting: picked", best?.actor?.name, "score", bestScore.toFixed(1));
  return best;
}
