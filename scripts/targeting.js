import {debug} from "./logger.js";

/**
 * Pick the best target from a snapshot's enemy list.
 * Scoring favors wounded (finishable) enemies that are close, adds a flanking bonus
 * when engaging the enemy would raise its Flanked stage, and penalizes enemies our
 * allies already engage (spread attackers — Crucible flanking subtracts the ally bonus).
 * @param {PerceivedCombatant[]} enemies   non-incapacitated enemies from perception
 * @param {object} profile                 the resolved archetype profile
 * @param {object} [options]
 * @param {boolean} [options.preferRanged] weight distance less (ranged attacker)
 * @param {Token} [options.selfToken]      acting actor's placeable (flanking queries)
 * @returns {PerceivedCombatant|null}
 */
export function pickTarget(enemies, profile, {preferRanged = false, selfToken = null} = {}) {
  if ( !enemies?.length ) return null;
  const distanceWeight = preferRanged ? Math.max(profile.distanceWeight / 4, 0.5) : profile.distanceWeight;
  const flankWeight = profile.flankWeight ?? 12;

  let best = null;
  let bestScore = -Infinity;
  for ( const enemy of enemies ) {
    const finishBonus = (1 - enemy.healthPct) * profile.finishWeight;
    const distancePenalty = enemy.distanceFeet * distanceWeight * 0.1;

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
        if ( engagedEnemy?.actor && (engagedEnemy.actor !== enemy.actor) ) alliesEngaging++;
      }
    }

    const score = finishBonus + flankBonus - (alliesEngaging * 8) - distancePenalty;
    if ( score > bestScore ) {
      bestScore = score;
      best = enemy;
    }
  }
  debug("targeting: picked", best?.actor?.name, "score", bestScore.toFixed(1));
  return best;
}
