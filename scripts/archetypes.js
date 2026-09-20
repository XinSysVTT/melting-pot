/**
 * Melting Pot — behavioral profiles ("archetypes").
 *
 * A profile is a bundle of weights consumed by the decision engine. This is the
 * heuristic "personality" of an automated combatant. MVP ships four profiles plus
 * automatic inference from equipment.
 */
import * as compat from "./compat.js";
import {archetypeOverride, aggressionOverride} from "./config.js";
import {getSetting, SETTINGS} from "./settings.js";
import {debug} from "./logger.js";

export const ARCHETYPES = {
  brute: {
    id: "brute",
    label: "SETTINGS.ARCHETYPE.brute",
    prefersRanged: false,
    standoffPct: 0,        // stay in engagement
    finishWeight: 40,      // bonus for finishing wounded enemies
    distanceWeight: 3,     // penalty per foot of distance to target
    flankWeight: 12,       // bonus per Flanked stage the target would suffer
    defendBias: 0.3        // willingness to end the turn defending
  },
  skirmisher: {
    id: "skirmisher",
    label: "SETTINGS.ARCHETYPE.skirmisher",
    prefersRanged: false,
    standoffPct: 0,
    finishWeight: 60,
    distanceWeight: 2,
    flankWeight: 20,
    defendBias: 0.4
  },
  artillery: {
    id: "artillery",
    label: "SETTINGS.ARCHETYPE.artillery",
    prefersRanged: true,
    standoffPct: 0.7,      // hold at ~70% of weapon range
    finishWeight: 20,
    distanceWeight: 2,
    flankWeight: 6,
    defendBias: 0.3
  },
  guardian: {
    id: "guardian",
    label: "SETTINGS.ARCHETYPE.guardian",
    prefersRanged: false,
    standoffPct: 0,
    finishWeight: 10,
    distanceWeight: 4,
    flankWeight: 4,
    defendBias: 0.7
  }
};

/**
 * Resolve the profile for an actor: explicit override flag → world default → inference.
 * @param {CrucibleActor} actor
 * @returns {object} a profile from ARCHETYPES (always resolves to a concrete one)
 */
export function resolveArchetype(actor, spells = null) {
  const override = archetypeOverride(actor);
  const chosen = (override !== "auto") ? override : inferArchetype(actor, spells);
  let profile = {...(ARCHETYPES[chosen] ?? ARCHETYPES[worldDefault()])};
  // Aggression dial (0-100): pushes the profile harder or softer. 50 = unchanged.
  const aggro = aggressionOverride(actor);
  if ( aggro !== null ) {
    const t = aggro / 100;
    profile.finishWeight = profile.finishWeight * (0.6 + 0.8 * t);
    profile.distanceWeight = Math.max(profile.distanceWeight * (1.3 - 0.6 * t), 0.4);
    profile.defendBias = Math.min(profile.defendBias * (1.6 - 1.6 * t), 0.8);
  }
  debug("profile", actor.name, "→", profile.id, `(override=${override})`);
  return profile;
}

function worldDefault() {
  const d = getSetting(SETTINGS.DEFAULT_ARCHETYPE);
  if ( d && d !== "auto" ) return d;
  return "brute";
}

/**
 * Infer a profile from the actor's offensive options: any attack spell with real
 * range or any equipped ranged weapon → artillery (keep distance), otherwise brute.
 */
export function inferArchetype(actor, spells = null) {
  const knownSpells = spells ?? compat.spellActions(actor);
  const rangedSpells = knownSpells.filter(a =>
    a.usage?.isAttack && Number.isFinite(a.range?.maximum) && (a.range.maximum >= 10));
  if ( rangedSpells.length ) return "artillery";
  const ranged = compat.equippedWeapons(actor).some(w => {
    const max = w?.system?.range?.maximum;
    return Number.isFinite(max) && (max >= 15);
  });
  return ranged ? "artillery" : "brute";
}
