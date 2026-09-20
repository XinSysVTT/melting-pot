/**
 * Melting Pot — per-actor configuration (opt-in flags).
 * Everything is stored on the Actor under flags.melting-pot so it survives scene changes.
 */
import {MODULE_ID} from "./settings.js";

export function isOptedIn(actor) {
  return actor?.getFlag(MODULE_ID, "auto") === true;
}

export async function setOptIn(actor, value) {
  if ( value ) return actor.setFlag(MODULE_ID, "auto", true);
  return actor.unsetFlag(MODULE_ID, "auto");
}

export function archetypeOverride(actor) {
  return actor?.getFlag(MODULE_ID, "archetype") ?? "auto";
}

export async function setArchetypeOverride(actor, value) {
  if ( !value || (value === "auto") ) return actor.unsetFlag(MODULE_ID, "archetype");
  return actor.setFlag(MODULE_ID, "archetype", value);
}

/** Starting morale override (number 0-100, or null when unset). */
export function moraleOverride(actor) {
  const v = actor?.getFlag(MODULE_ID, "morale");
  return Number.isFinite(v) ? v : null;
}

export async function setMoraleOverride(actor, value) {
  const n = Number(value);
  if ( (value === "") || (value === null) || (value === undefined) || !Number.isFinite(n) ) {
    return actor.unsetFlag(MODULE_ID, "morale");
  }
  return actor.setFlag(MODULE_ID, "morale", Math.min(Math.max(n, 0), 100));
}

export function moraleImmune(actor) {
  return actor?.getFlag(MODULE_ID, "moraleImmune") === true;
}

export async function setMoraleImmune(actor, value) {
  if ( value ) return actor.setFlag(MODULE_ID, "moraleImmune", true);
  return actor.unsetFlag(MODULE_ID, "moraleImmune");
}

/** Aggression dial (0-100): scales how hard the actor pushes and whether it
 *  bothers defending. null = profile defaults. */
export function aggressionOverride(actor) {
  const v = actor?.getFlag(MODULE_ID, "aggression");
  return Number.isFinite(v) ? Math.min(Math.max(v, 0), 100) : null;
}

export async function setAggressionOverride(actor, value) {
  const n = Number(value);
  if ( (value === "") || (value === null) || (value === undefined) || !Number.isFinite(n) ) {
    return actor.unsetFlag(MODULE_ID, "aggression");
  }
  return actor.setFlag(MODULE_ID, "aggression", Math.min(Math.max(n, 0), 100));
}
