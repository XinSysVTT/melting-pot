/**
 * Melting Pot — decision engine.
 * Turns a battlefield snapshot into one plan step: attack, move, or filler.
 * The engine (engine.js) re-invokes this in a loop while Action Points remain.
 *
 * Plan shapes:
 *   {type: "attack", actionId, target}       — execute an attack action against target
 *   {type: "move", target, profile, reason}  — reposition toward/away from target
 *   {type: "filler", actionId}               — spend remaining AP on a defensive action
 *   null                                     — end the turn
 */
import * as compat from "./compat.js";
import {pickTarget} from "./targeting.js";
import {resolveArchetype} from "./archetypes.js";
import {DISPOSITIONS} from "./morale.js";
import {debug} from "./logger.js";

/** Universal actions the MVP deliberately never invokes. */
const UNSUPPORTED = new Set([
  "move", "fall", "search", "rest", "reload", "delay",
  "escape", "reactiveStrike", "throwWeapon", "investiture", "summon"
]);

/** Feet within which a non-ranged attack is considered in range (adjacent-ish). */
function meleeRangeFeet() {
  const {size, distance} = compat.gridInfo();
  return distance * 1.6;
}

/**
 * Decide the next step of the turn.
 * @param {CrucibleActor} actor
 * @param {object} snap        perception snapshot
 * @param {object} ctx         {budgetFeet: number, rejected: Set<string>} rejected action ids this turn
 * @returns {object|null} plan
 */
export function decide(actor, snap, ctx) {
  const profile = resolveArchetype(actor);
  const ap = compat.actionPoints(actor).value;
  const rejected = ctx.rejected ?? new Set();
  const morale = ctx.morale ?? null;

  const enemies = snap.enemies.filter(e => !e.incapacitated);

  // Routing: drop everything and run from the nearest threat
  if ( morale?.disposition === DISPOSITIONS.ROUTING ) {
    const nearest = enemies.slice().sort((a, b) => a.distanceFeet - b.distanceFeet)[0];
    if ( nearest ) {
      debug("decision: routing — flee");
      return {type: "flee", target: nearest, profile, reason: "flee"};
    }
    // nobody left to fear — fall through to normal behavior
  }

  if ( !enemies.length ) {
    return fillerPlan(actor, ap, profile, rejected);
  }

  const target = pickTarget(enemies, profile, {preferRanged: profile.prefersRanged, selfToken: snap.selfToken});
  if ( !target ) return fillerPlan(actor, ap, profile, rejected);

  const standoff = profile.prefersRanged ? standoffRange(actor, profile) : 0;

  // Collect affordable attack actions that are actually usable at the current distance.
  // Registry actions (weapons, talents) plus constructed "spell.*" actions for known spells.
  const attacks = [
    ...Object.values(compat.actions(actor) ?? {}),
    ...compat.spellActions(actor)
  ].filter(a => compat.isAttackAction(a) && !UNSUPPORTED.has(a.id) && !rejected.has(a.id) && compat.isAffordable(a, actor));
  const chosen = attacks.length ? chooseAttack(attacks, target, actor) : null;

  // Ranged profiles keep their distance: when an enemy closes inside half the
  // preferred standoff, kite away before attacking (once movement budget remains)
  const tooClose = profile.prefersRanged && (target.distanceFeet < standoff * 0.5);
  if ( chosen && !tooClose ) {
    debug("decision: attack", chosen.id, "→", target.actor.name);
    return {type: "attack", actionId: chosen.id, target};
  }

  // Nothing attackable in range (or kiting): move if budget allows.
  // A wavering combatant refuses to advance toward the enemy — it only retreats.
  const advancing = morale?.disposition !== DISPOSITIONS.WAVERING;
  if ( ctx.budgetFeet > 0 && (tooClose || advancing) ) {
    debug("decision: move", target.actor.name, `(${tooClose ? "kite" : "approach"}, budget ${ctx.budgetFeet}ft)`);
    return {
      type: "move",
      target,
      profile,
      reason: tooClose ? "kite" : "attack",
      // Artillery holds at a fraction of its own longest attack range; melee closes fully
      desiredRange: standoff
    };
  }

  return fillerPlan(actor, ap, profile, rejected);
}

/** Preferred engagement distance in feet for a ranged profile: longest attack reach (spells included). */
function standoffRange(actor, profile) {
  let max = 0;
  for ( const w of compat.equippedWeapons(actor) ) {
    const r = w?.system?.range?.maximum;
    if ( Number.isFinite(r) ) max = Math.max(max, r);
  }
  for ( const sa of compat.spellActions(actor) ) {
    if ( !sa.usage?.isAttack ) continue;
    const r = sa.range?.maximum;
    if ( Number.isFinite(r) ) max = Math.max(max, r);
  }
  return (max || 30) * profile.standoffPct;
}

/**
 * Choose the attack action that best fits the current distance. Only actions usable
 * at the target's current distance are eligible — out-of-range attacks return null so
 * the engine moves first. Melee actions are preferred in engagement, ranged at distance;
 * ties break on higher AP cost (spend big hits while points remain).
 */
function chooseAttack(attacks, target, actor) {
  const melee = meleeRangeFeet();
  const ranked = [];
  for ( const action of attacks ) {
    const usage = action.usage ?? {};
    const declaredMax = compat.attackRangeFeet(action, actor);
    let maxRange;
    if ( usage.isRanged ) {
      if ( !Number.isFinite(declaredMax) ) continue; // unknown ranged reach: do not gamble
      maxRange = declaredMax;
    } else {
      maxRange = Math.max(melee, Number.isFinite(declaredMax) ? declaredMax : 0);
    }
    if ( target.distanceFeet > maxRange ) continue;

    const fit = (usage.isMelee && (target.distanceFeet <= melee)) ? 2 : usage.isRanged ? 2 : 1;
    ranked.push({action, fit, cost: compat.actionCost(action).action});
  }
  ranked.sort((a, b) => (b.fit - a.fit) || (b.cost - a.cost));
  return ranked[0]?.action ?? null;
}

/** End-of-turn filler: defend if affordable, otherwise end the turn. */
function fillerPlan(actor, ap, profile, rejected) {
  const defend = compat.actions(actor)?.defend;
  if ( defend && !rejected.has("defend") && (ap > 0) && compat.isAffordable(defend, actor) ) {
    debug("decision: filler defend");
    return {type: "filler", actionId: "defend"};
  }
  debug("decision: end turn (no useful action)");
  return null;
}
