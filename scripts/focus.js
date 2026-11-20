/**
 * Melting Pot — GM focus fire.
 *
 * The GM designates one enemy (via Foundry's own token targeting + the panel
 * button or hotkey) and every automated combatant makes it their target until
 * told otherwise. The designation lives on the Combat document as a flag, so it
 * is per-fight by nature and disappears with the combat.
 *
 * Focus overrides target SELECTION only — every physical rule still applies
 * (line of sight, levels, reach). A focused target behind a wall gets walked
 * to, not shot at.
 */
import {debug} from "./logger.js";

const FLAG = "focusTokenId";

/** The designated focus target of this combat: {tokenId} | null. */
export function getFocus(combat) {
  const tokenId = combat?.getFlag?.("melting-pot", FLAG);
  return tokenId ? { tokenId } : null;
}

/** Display name for the current focus target, or null when unfocused. */
export function focusName(combat) {
  const focus = getFocus(combat);
  if ( !focus ) return null;
  return combat?.combatants?.find?.(c => (c.tokenId === focus.tokenId))?.name
    ?? canvas?.tokens?.get?.(focus.tokenId)?.name
    ?? "?";
}

export async function setFocus(combat, tokenId) {
  if ( !combat || !tokenId ) return;
  await combat.setFlag("melting-pot", FLAG, tokenId);
  const name = combat.combatants?.find?.(c => c.tokenId === tokenId)?.name
    ?? canvas?.tokens?.get?.(tokenId)?.name
    ?? tokenId;
  debug("focus: GM designated", name);
}

export async function clearFocus(combat) {
  if ( !combat?.getFlag?.("melting-pot", FLAG) ) return;
  await combat.unsetFlag("melting-pot", FLAG);
  debug("focus: cleared");
}
