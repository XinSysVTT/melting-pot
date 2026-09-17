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
