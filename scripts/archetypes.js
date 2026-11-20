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
    defendBias: 0.7,
    protectWeight: 15      // bonus for enemies menacing a vulnerable ally (bodyguard, #14)
  }
};

/**
 * Resolve the profile for an actor: explicit override flag → world default → inference.
 * @param {CrucibleActor} actor
 * @returns {object} a profile from ARCHETYPES (always resolves to a concrete one).
 *  When the profile came from inference it carries `inferred` = {confidence, reasons}.
 */
export function resolveArchetype(actor, spells = null) {
  const override = archetypeOverride(actor);
  let inferred = null;
  let chosen = override;
  if ( override === "auto" ) {
    inferred = inferArchetypeDetailed(actor, spells);
    chosen = inferred.id;
  }
  let profile = {...(ARCHETYPES[chosen] ?? ARCHETYPES[worldDefault()])};
  // Aggression dial (0-100): pushes the profile harder or softer. 50 = unchanged.
  const aggro = aggressionOverride(actor);
  if ( aggro !== null ) {
    const t = aggro / 100;
    profile.finishWeight = profile.finishWeight * (0.6 + 0.8 * t);
    profile.distanceWeight = Math.max(profile.distanceWeight * (1.3 - 0.6 * t), 0.4);
    profile.defendBias = Math.min(profile.defendBias * (1.6 - 1.6 * t), 0.8);
  }
  if ( inferred ) {
    profile.inferred = inferred;
    debug("profile", actor.name, "→", chosen,
      `(confidence ${inferred.confidence}; ${inferred.reasons.map(r => r.text).join(" · ")})`);
  } else {
    debug("profile", actor.name, "→", profile.id, `(override=${override})`);
  }
  return profile;
}

function worldDefault() {
  const d = getSetting(SETTINGS.DEFAULT_ARCHETYPE);
  if ( d && d !== "auto" ) return d;
  return "brute";
}

/** Confidence bands for display. */
export function confidenceBand(confidence) {
  if ( confidence >= 0.8 ) return "high";
  if ( confidence >= 0.5 ) return "medium";
  return "low";
}

/** "Suggests Artillery · high confidence · melee-only loadout" — the localized
 *  explanation shown on panel rows and the sheet tab for "auto" profiles. */
export function inferenceLine(actor) {
  const d = inferArchetypeDetailed(actor);
  const profile = d.id.charAt(0).toUpperCase() + d.id.slice(1);
  const confidence = game.i18n.format(`PANEL.Infer.Confidence.${confidenceBand(d.confidence)}`);
  const reasons = d.reasons.map(r => game.i18n.format(r.key, r)).join(" · ");
  return game.i18n.format("PANEL.Infer.Line", {profile, confidence, reasons});
}

const ROLE_PATTERNS = [
  {id: "guardian",   re: /\b(guardian|sentinel|protector|warden|defender|bulwark|tank|phalanx|bodyguard|interpose|taunt|stalwart|shield\s*wall)\b/i},
  {id: "skirmisher", re: /\b(skirmisher|assassin|rogue|ambush(?:er)?|stalker|raider|striker|lurker|chameleon|nimble|evasive|pounce|hit\s*and\s*run)\b/i},
  {id: "artillery",  re: /\b(artillery|archer|marksman|sniper|sharpshooter|mage|caster|spellcaster|warlock|shaman|volley)\b/i},
  {id: "brute",      re: /\b(brute|berserker|juggernaut|brawler|charger|ravager)\b/i}
];

function matchRole(text) {
  if ( typeof text !== "string" || !text ) return null;
  for ( const {id, re} of ROLE_PATTERNS ) if ( re.test(text) ) return id;
  return null;
}

/**
 * Infer a profile from the actor's offensive options, Crucible taxonomy/archetype
 * details, and adversary talents (#31), explaining the choice.
 * Signals: an attack spell with range ≥10 ft or an equipped ranged weapon
 * (range ≥15 ft) → artillery; otherwise Crucible archetype/taxonomy/talents can
 * classify guardian / skirmisher / artillery / brute; fallback is brute.
 * @returns {{id: string, confidence: number, reasons: {key: string, text: string}[]}}
 *  reasons carry a localization key plus a plain-text fallback.
 */
export function inferArchetypeDetailed(actor, spells = null) {
  const knownSpells = spells ?? compat.spellActions(actor);
  const rangedSpells = knownSpells.filter(a =>
    compat.isAttackAction(a) && Number.isFinite(a.range?.maximum) && (a.range.maximum >= 10));
  const weapons = compat.equippedWeapons(actor);
  const rangedWeapons = weapons.filter(w => {
    const max = compat.weaponRangeFeet(w);
    return Number.isFinite(max) && (max >= 15);
  });
  const meleeWeapons = weapons.length - rangedWeapons.length;

  // Crucible adversary taxonomy, archetype field, and talents (#31)
  const rawArch = actor?.system?.details?.archetype;
  const archLabel = typeof rawArch === "string" ? rawArch : (rawArch?.name ?? rawArch?.id ?? null);
  const tax = compat.taxonomyOf(actor);
  const taxLabel = typeof tax === "string" ? tax : (tax?.name ?? tax?.category ?? null);
  const talents = compat.actorTalents(actor);
  const archRole = matchRole(archLabel);
  const taxRole = matchRole(taxLabel);
  const matchedTalent = talents.find(t => matchRole(t) !== null) ?? null;
  const talentRole = matchedTalent ? matchRole(matchedTalent) : null;

  const reasons = [];
  let id, confidence;

  if ( rangedSpells.length || rangedWeapons.length ) {
    id = "artillery";
    confidence = Math.min(0.95, 0.45 * rangedSpells.length + 0.35 * rangedWeapons.length);
    if ( rangedSpells.length ) {
      reasons.push({key: "PANEL.Infer.RangedSpells", n: rangedSpells.length,
        text: `${rangedSpells.length} ranged spell${rangedSpells.length > 1 ? "s" : ""}`});
    }
    for ( const w of rangedWeapons ) {
      const max = compat.weaponRangeFeet(w);
      reasons.push({key: "PANEL.Infer.RangedWeapon", name: w.name, range: max,
        text: `${w.name} (${max} ft)`});
    }
    if ( meleeWeapons > 0 ) {
      confidence = Math.max(0.5, confidence - 0.15);
      reasons.push({key: "PANEL.Infer.Hybrid", n: meleeWeapons,
        text: "also carries melee weapons"});
    } else {
      confidence = Math.max(0.5, confidence);
    }
    if ( (archRole === "artillery") || (taxRole === "artillery") || (talentRole === "artillery") ) {
      confidence = Math.min(0.98, confidence + 0.1);
    }
  } else if ( archRole || taxRole || talentRole ) {
    id = archRole ?? talentRole ?? taxRole;
    confidence = archRole ? 0.85 : (talentRole ? 0.8 : 0.75);
    if ( archRole ) reasons.push({key: "PANEL.Infer.Taxonomy", name: archLabel, text: `archetype: ${archLabel}`});
    if ( talentRole && (talentRole === id) ) reasons.push({key: "PANEL.Infer.Talent", name: matchedTalent, text: `talent: ${matchedTalent}`});
    if ( taxRole && !archRole && (taxRole === id) ) reasons.push({key: "PANEL.Infer.Taxonomy", name: taxLabel, text: `taxonomy: ${taxLabel}`});
  } else {
    id = worldDefault();
    confidence = meleeWeapons > 0 ? 0.9 : 0.5;
    reasons.push(meleeWeapons > 0
      ? {key: "PANEL.Infer.MeleeOnly", n: meleeWeapons, text: "melee-only loadout"}
      : {key: "PANEL.Infer.Unarmed", text: "no equipped weapons found"});
  }
  return {id, confidence, reasons};
}

/** Id-only wrapper kept for call sites that just need the profile id. */
export function inferArchetype(actor, spells = null) {
  return inferArchetypeDetailed(actor, spells).id;
}
