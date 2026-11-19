/**
 * Melting Pot — battlefield perception.
 * Builds a snapshot of the combat situation for one acting actor: who is on the field,
 * who is an enemy/ally (via the system's own disposition rules), and basic state.
 */
import * as compat from "./compat.js";
import {tokenCenter, pointToCell} from "./utils.js";

/**
 * @typedef {object} PerceivedCombatant
 * @property {CrucibleActor} actor
 * @property {TokenDocument} tokenDocument
 * @property {number} disposition   TOKEN_DISPOSITIONS relationship toward the acting actor
 * @property {number} distanceFeet  From the acting token
 * @property {number} healthPct     0..1
 * @property {boolean} incapacitated
 * @property {{col: number, row: number}} cell
 */

/**
 * Snapshot the battlefield from the perspective of the acting actor.
 * @param {CrucibleActor} actor
 * @returns {object|null} null when the actor has no token on the scene
 */
export function snapshot(actor, tokenOverride = null) {
  const token = tokenOverride ?? compat.getToken(actor);
  const tokenDocument = token?.document ?? token ?? null; // placeable or TokenDocument — normalize
  if ( !tokenDocument ) return null;

  const size = compat.gridInfo().size;
  const selfCell = pointToCell(tokenCenter(tokenDocument), size);
  const D = CONST.TOKEN_DISPOSITIONS;
  const selfLevel = compat.tokenLevel(tokenDocument);

  // Combat membership: once combat has started, only ACTIVE combatants (registered
  // in the combat and not defeated) are actionable as enemies/allies — a token
  // pulled from the combat but left on the scene must not be attacked (2026-10-05
  // live run: an artillery fired on a non-combatant for three turns). `all` stays
  // unfiltered so GM focus-fire can still designate any perceivable token,
  // combatant or not.
  // The filter only binds when the active combat belongs to the VIEWED scene:
  // the engine automates every started combat, and with two running at once
  // `game.combat` points at whichever the UI considers active — keying on it
  // alone emptied this scene's enemy list into whole-encounter pacifism. A
  // combat from another scene (or without a scene) fails open to the
  // disposition-only targeting that predates membership filtering.
  const combat = game.combat;
  let activeTokenIds = null;
  if ( combat?.started && ((combat.scene?.id ?? null) === (canvas.scene?.id ?? null)) ) {
    activeTokenIds = new Set();
    for ( const combatant of combat.combatants ?? [] ) {
      if ( combatant.isDefeated ) continue;                     // downed combatants drop out of targeting
      if ( combatant.tokenId != null ) activeTokenIds.add(combatant.tokenId); // some combatants may lack a token
    }
  }

  /** @type {PerceivedCombatant[]} */
  const enemies = [];
  /** @type {PerceivedCombatant[]} */
  const allies = [];
  /** @type {PerceivedCombatant[]} */
  const all = [];
  /** Hidden tokens: still on the scene but undetected. Identity only — their live
   *  position is deliberately NOT included, so decisions can never leak it into
   *  targeting. Hidden-target pursuit works from memory's last-known positions. */
  const hidden = [];
  const hiddenSeen = new Set();

  const selfPlaceable = token?.object ?? token ?? null;
  for ( const placeable of canvas.tokens?.placeables ?? [] ) {
    const doc = placeable.document ?? placeable;
    const other = doc.actor;
    if ( !other || (doc === tokenDocument) || (doc.id && tokenDocument.id && (doc.id === tokenDocument.id)) ) continue;
    if ( (other === actor) && ((actor._tokens?.length ?? 0) <= 1) ) continue;
    if ( other.type === "group" ) continue; // group aggregates are not individual combatants
    const disposition = compat.dispositionTowards(actor, other);
    // Undetected tokens: GM-hidden OR non-friendly tokens hidden via Crucible's
    // own stealth/detection rules (hide/sneak/invisible) when `canDetect` is
    // available (#22). Friendly allies are never dropped by `canDetect` so
    // healing, friendly-fire checks, withdrawal, and group tactics still see them.
    let undetected = doc.hidden === true;
    if ( !undetected && (disposition !== D.FRIENDLY) && (typeof selfPlaceable?.canDetect === "function") ) {
      try { undetected = selfPlaceable.canDetect(placeable) === false; }
      catch { /* detection API unavailable — fall back to doc.hidden */ }
    }
    if ( undetected ) {
      // Undetected presence — remembered, not perceived. Corpses are not worth hunting.
      const hKey = compat.actorKey(other);
      if ( hKey && !hiddenSeen.has(hKey) && !compat.isIncapacitated(other) && !compat.isDead(other) ) {
        hiddenSeen.add(hKey);
        hidden.push({actor: other, tokenDocument: doc, disposition});
      }
      continue;
    }
    if ( disposition === D.SECRET ) continue;
    const level = compat.tokenLevel(doc);
    const entry = {
      actor: other,
      tokenDocument: doc,
      token: placeable, // placeable reference for engagement/flanking queries
      disposition,
      distanceFeet: compat.distanceFeet(tokenDocument, doc),
      healthPct: compat.healthFraction(other),
      incapacitated: compat.isIncapacitated(other) || compat.isDead(other),
      cell: pointToCell(tokenCenter(doc), size),
      // Verticality: which level the combatant stands on and how far above/below self
      elevation: level.elevation,
      levelId: level.levelId,
      sameLevel: (level.levelId ?? null) === (selfLevel.levelId ?? null),
      verticalDeltaFt: level.elevation - selfLevel.elevation,
      // Line of sight: a wall between us makes attacks pointless (targets inside houses)
      sightBlocked: compat.sightBlocked(tokenDocument, doc)
    };
    // Non-combatants (while combat runs) are perceivable but not actionable
    const activeCombatant = !activeTokenIds || activeTokenIds.has(doc.id);
    if ( disposition === D.HOSTILE && activeCombatant ) enemies.push(entry);
    else if ( disposition === D.FRIENDLY && activeCombatant ) allies.push(entry);
    all.push(entry); // everything perceivable — GM focus fire may designate any of these
  }

  return {
    self: tokenDocument, selfToken: token, selfCell,
    selfHealthPct: compat.healthFraction(actor),
    selfLevelId: selfLevel.levelId, selfElevation: selfLevel.elevation,
    enemies, allies, all, hidden
  };
}
