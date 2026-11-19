import {TUNING} from "./tuning.js";
import {sharedCount} from "./memory.js";
import * as compat from "./compat.js";
import * as evaluation from "./evaluation.js";
import {chooseVaried} from "./variety.js";
import {resolveArchetype} from "./archetypes.js";
import {debug} from "./logger.js";

/**
 * Kill assessment (#8): expected damage over our remaining AP against the
 * enemy's remaining health, and the resulting bonus — full when the expectation
 * covers it, otherwise a partial bonus proportional to the fraction we can take
 * off. Zero when the expectation is unknown (no defense/damage data).
 * @returns {{bonus: number, potential: number, remaining: number}}
 */
export function killAssessment(enemy, attackPool, ap) {
  const none = {bonus: 0, potential: 0, remaining: 0};
  if ( !attackPool?.length || !(ap > 0) ) return none;
  const remaining = enemy.actor?.resources?.health?.value;
  if ( !Number.isFinite(remaining) || (remaining <= 0) ) return none;
  const potential = evaluation.turnDamagePotential(attackPool, enemy.actor, ap, a => compat.actionCost(a).action);
  if ( !Number.isFinite(potential) || (potential <= 0) ) return {...none, remaining};
  const k = TUNING.targeting.killBonus;
  const bonus = (potential >= remaining) ? k : k * TUNING.targeting.killPartialScale * (potential / remaining);
  return {bonus, potential, remaining};
}

/** Kill bonus alone (see killAssessment). */
export function killBonusFor(enemy, attackPool, ap) {
  return killAssessment(enemy, attackPool, ap).bonus;
}

/**
 * Threat score (#8): how dangerous an enemy is to our side — its hardest-hitting
 * known attack, the damage it has already dealt this combat (attribution
 * ledger), and a role bonus for healers who undo our work.
 */
export function threatScoreFor(enemy, memory) {
  const t = TUNING.targeting;
  const actor = enemy.actor;
  let bestHit = 0;
  for ( const a of Object.values(compat.actions(actor) ?? {}) ) {
    if ( !compat.isAttackAction(a) ) continue;
    const parts = evaluation.damageParts(a);
    if ( parts ) bestHit = Math.max(bestHit, parts.base + parts.bonus);
  }
  let healer = false;
  try {
    for ( const s of compat.spellActions(actor) ) {
      const kind = compat.spellKind(s);
      if ( kind === "heal" ) healer = true;
      else if ( compat.isAttackAction(s) ) {
        const parts = evaluation.damageParts(s);
        if ( parts ) bestHit = Math.max(bestHit, parts.base + parts.bonus);
      }
    }
  } catch { /* spell data unavailable — weapons only */ }
  let dealt = 0;
  for ( const byAttacker of memory?.grudges?.values?.() ?? [] ) dealt += byAttacker?.get?.(actor.id) ?? 0;
  const raw = Math.min(bestHit + (dealt * t.threatDealtScale), t.threatCap);
  return (raw * t.threatScale) + (healer ? t.healerBonus : 0);
}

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
export function pickTarget(enemies, profile, {preferRanged = false, selfToken = null, memory = null, actorId = null, attackPool = null, ap = 0, allies = null, variety = 0, rng = Math.random} = {}) {
  if ( !enemies?.length ) return null;
  const vulnerable = (profile.protectWeight && allies?.length) ? vulnerableAllies(allies) : [];
  const scored = [];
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

    const kill = killAssessment(enemy, attackPool, ap);
    const killBonus = kill.bonus;
    const threatBonus = threatScoreFor(enemy, memory);

    // Group tactics (#14):
    //  - coordinated focus: when allies already picked this target this round and
    //    together we can plausibly finish it, the spread tax flips into a bonus;
    //  - bodyguarding: protective profiles prize enemies menacing a vulnerable ally.
    const shared = (memory?.sharedTargets) ? sharedCount(memory, enemy.actor.id, actorId) : 0;
    let groupBonus = 0;
    let socialTax = socialFeet * feetRate;
    if ( (shared > 0) && (kill.potential > 0) && (kill.remaining > 0) && (kill.potential < kill.remaining)
      && (kill.potential * (1 + shared) >= kill.remaining) ) {
      groupBonus += TUNING.group.groupFinishBonus;
      socialTax = alliesEngaging * engagedPerFoe * feetRate; // no spread tax on a coordinated kill
    }
    const protectWeight = profile.protectWeight ?? 0;
    if ( protectWeight && vulnerable.length && enemy.tokenDocument ) {
      const menacing = vulnerable.some(a => {
        try { return compat.distanceFeet(a.tokenDocument, enemy.tokenDocument) <= TUNING.group.protectRadiusFeet; }
        catch { return false; }
      });
      if ( menacing ) groupBonus += protectWeight;
    }

    const score = finishBonus + flankBonus + grudgeBonus + persistenceBonus + killBonus + threatBonus + groupBonus
      - socialTax - distancePenalty
      - levelPenalty - sightPenalty;
    scored.push({item: enemy, score});
    if ( score > bestScore ) {
      bestScore = score;
      best = enemy;
    }
  }
  // Controlled randomness (#11): near-best targets compete by softmax
  const chosen = chooseVaried(scored, variety, rng) ?? best;
  debug("targeting: picked", chosen?.actor?.name, "best", best?.actor?.name, "score", bestScore.toFixed(1),
    variety ? `(variety ${variety.toFixed(2)})` : "");
  return chosen;
}

/**
 * Allies worth protecting (#14): the badly wounded, healers, and ranged
 * profiles (artillery) — the ones a guardian should stand between.
 */
export function vulnerableAllies(allies) {
  return (allies ?? []).filter(a => {
    if ( !a?.tokenDocument || a.incapacitated ) return false;
    if ( (a.healthPct ?? 1) < TUNING.group.vulnerableHealthPct ) return true;
    try {
      if ( resolveArchetype(a.actor)?.prefersRanged ) return true;
      return compat.spellActions(a.actor).some(s => compat.spellKind(s) === "heal");
    } catch { return false; }
  });
}
