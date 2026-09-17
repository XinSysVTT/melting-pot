/**
 * Melting Pot — target selection.
 * Scores perceived enemies and returns the best one. MVP scoring favors wounded
 * (finishable) enemies that are close; profile weights shape the trade-offs.
 */
import {debug} from "./logger.js";

/**
 * Pick the best target from a snapshot's enemy list.
 * @param {PerceivedCombatant[]} enemies   non-incapacitated enemies from perception
 * @param {object} profile                 the resolved archetype profile
 * @param {object} [options]
 * @param {boolean} [options.preferRanged] weight distance less (ranged attacker)
 * @returns {PerceivedCombatant|null}
 */
export function pickTarget(enemies, profile, {preferRanged = false} = {}) {
  if ( !enemies?.length ) return null;
  const distanceWeight = preferRanged ? Math.max(profile.distanceWeight / 4, 0.5) : profile.distanceWeight;

  let best = null;
  let bestScore = -Infinity;
  for ( const enemy of enemies ) {
    const finishBonus = (1 - enemy.healthPct) * profile.finishWeight;
    const distancePenalty = enemy.distanceFeet * distanceWeight * 0.1;
    const score = finishBonus - distancePenalty;
    if ( score > bestScore ) {
      bestScore = score;
      best = enemy;
    }
  }
  debug("targeting: picked", best?.actor?.name, "score", bestScore.toFixed(1));
  return best;
}
