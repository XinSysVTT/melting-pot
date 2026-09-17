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
import {debug} from "./logger.js";

/** Universal actions the MVP deliberately never invokes. */
const UNSUPPORTED = new Set([
  "move", "fall", "cast", "search", "rest", "reload", "delay",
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
 * @param {object} ctx         {budgetFeet: number} remaining reposition budget
 * @returns {object|null} plan
 */
export function decide(actor, snap, ctx) {
  const profile = resolveArchetype(actor);
  const ap = compat.actionPoints(actor).value;

  const enemies = snap.enemies.filter(e => !e.incapacitated);
  if ( !enemies.length ) {
    return fillerPlan(actor, ap, profile);
  }

  const target = pickTarget(enemies, profile, {preferRanged: profile.prefersRanged});
  if ( !target ) return fillerPlan(actor, ap, profile);

  // Collect affordable attack actions, best-fit first
  const attacks = Object.values(compat.actions(actor) ?? {})
    .filter(a => compat.isAttackAction(a) && !UNSUPPORTED.has(a.id) && compat.isAffordable(a, actor));
  if ( attacks.length ) {
    const chosen = chooseAttack(attacks, target, profile);
    if ( chosen ) {
      debug("decision: attack", chosen.id, "→", target.actor.name);
      return {type: "attack", actionId: chosen.id, target};
    }
  }

  // Nothing attackable in range: move if budget allows, otherwise fall through to filler
  if ( ctx.budgetFeet > 0 ) {
    debug("decision: move toward", target.actor.name, `(budget ${ctx.budgetFeet}ft)`);
    return {
      type: "move",
      target,
      profile,
      reason: "attack",
      // Artillery holds at a fraction of its own longest weapon range; melee closes fully
      desiredRange: profile.prefersRanged ? standoffRange(actor, profile) : 0
    };
  }

  return fillerPlan(actor, ap, profile);
}

/** Preferred engagement distance in feet for a ranged profile, from the acting actor's weapons. */
function standoffRange(actor, profile) {
  let max = 30;
  for ( const w of compat.equippedWeapons(actor) ) {
    const r = w?.system?.range?.maximum;
    if ( Number.isFinite(r) ) max = Math.max(max, r);
  }
  return max * profile.standoffPct;
}

/**
 * Choose the attack action that best fits the current distance: prefer ranged
 * actions at distance and melee actions up close; break ties on higher AP cost
 * (spend big hits while points remain).
 */
function chooseAttack(attacks, target, profile) {
  const melee = meleeRangeFeet();
  const inMelee = target.distanceFeet <= melee;

  const ranked = attacks.map(action => {
    const usage = action.usage ?? {};
    let fit = 0;
    if ( inMelee && usage.isMelee ) fit += 2;
    if ( !inMelee && usage.isRanged ) fit += 2;
    if ( !inMelee && usage.isMelee ) fit -= 1;
    // Ranged actions must respect their declared maximum range
    if ( usage.isRanged ) {
      const max = compat.attackRangeFeet(action, null);
      if ( Number.isFinite(max) && (target.distanceFeet > max) ) fit -= 10;
    }
    return {action, fit, cost: compat.actionCost(action).action};
  }).filter(r => r.fit > -5);

  ranked.sort((a, b) => (b.fit - a.fit) || (b.cost - a.cost));
  const best = ranked[0];
  if ( !best ) return null;

  // A melee-preferring profile will not start ranged attacks from engagement
  // distance with a ranged weapon when a melee option exists — ranked sort handles
  // the common cases; MVP keeps this simple.
  return best.action;
}

/** End-of-turn filler: defend if affordable, otherwise end the turn. */
function fillerPlan(actor, ap, profile) {
  const defend = compat.actions(actor)?.defend;
  if ( defend && (ap > 0) && compat.isAffordable(defend, actor) ) {
    debug("decision: filler defend");
    return {type: "filler", actionId: "defend"};
  }
  debug("decision: end turn (no useful action)");
  return null;
}
