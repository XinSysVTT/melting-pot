/**
 * Melting Pot — safety snapshots.
 *
 * Before the first automated turn of a combat, capture the position and core
 * resources of every combatant. The GM can then undo the whole AI block from the
 * control panel — restoring tokens and actors to their pre-automation state.
 * One snapshot per combat; cleared when the combat ends.
 */
import {MODULE_ID} from "./settings.js";
import * as compat from "./compat.js";
import {debug, log} from "./logger.js";

/** The stored snapshot for the current combat. */
let snapshot = null;

// Crucible's `resources.morale` pool IS restored here (#41); Melting Pot's own
// nerve flag (`flags.melting-pot.moraleState`) is not.
const TRACKED_RESOURCES = ["health", "wounds", "morale", "madness", "action", "focus", "heroism"];

/** Capture positions and resource pools for all combatants (including group members, #44). */
export function captureBlockState(combat) {
  if ( !combat?.started ) return null;
  if ( snapshot && (snapshot.combatId === combat.id) ) return snapshot; // already have one
  const state = [];
  const seenTokens = new Set();
  const pushEntry = (token, actor) => {
    if ( !token || !actor ) return;
    if ( token.id && seenTokens.has(token.id) ) return;
    if ( token.id ) seenTokens.add(token.id);
    const resources = {};
    for ( const key of TRACKED_RESOURCES ) {
      const r = actor.resources?.[key];
      if ( r ) resources[key] = {value: r.value, max: r.max};
    }
    state.push({
      tokenId: token.id,
      actorId: actor.id,
      actorLink: token.actorLink !== false,
      x: token.x,
      y: token.y,
      elevation: Number.isFinite(token.elevation) ? token.elevation : 0,
      ...(token.level !== undefined ? {level: token.level} : {}),
      resources
    });
  };
  for ( const combatant of combat.combatants ) {
    const actor = combatant.actor;
    if ( !actor ) continue;
    if ( actor.type === "group" ) {
      for ( const entry of compat.groupMemberEntries(actor, {combat}) ?? [] ) {
        pushEntry(entry.tokenDocument, entry.actor);
      }
      continue;
    }
    pushEntry(combatant.token, actor);
  }
  snapshot = {combatId: combat.id, state};
  debug(`snapshot: captured ${state.length} combatants for undo`);
  return snapshot;
}

export function hasSnapshot(combat) {
  return !!snapshot && !!combat && (snapshot.combatId === combat.id);
}

export function clearSnapshot(combat) {
  if ( !combat || (snapshot?.combatId === combat.id) ) snapshot = null;
}

/** Undo: restore every captured token position, elevation/level, and actor resource pool.
 *  Linked tokens batch-update world Actors; unlinked tokens update each synthetic
 *  token actor directly so identical NPCs never collide or overwrite the prototype (#16). */
export async function restoreBlockState(combat) {
  if ( !hasSnapshot(combat) ) return {restored: 0};
  const stored = snapshot;
  const scene = combat.scene ?? game.scenes.get(combat.sceneId) ?? game.scenes.active;
  const updates = [];
  const linkedActorUpdates = new Map();
  const unlinkedRestores = [];
  for ( const entry of stored.state ) {
    const tokenUpdate = {_id: entry.tokenId, x: entry.x, y: entry.y, elevation: entry.elevation ?? 0};
    if ( entry.level !== undefined ) tokenUpdate.level = entry.level;
    updates.push(tokenUpdate);
    const restore = {};
    for ( const [key, value] of Object.entries(entry.resources) ) {
      restore[`system.resources.${key}.value`] = value.value;
      restore[`system.resources.${key}.max`] = value.max;
    }
    if ( entry.actorLink === false ) {
      unlinkedRestores.push({tokenId: entry.tokenId, restore});
    } else if ( !linkedActorUpdates.has(entry.actorId) ) {
      linkedActorUpdates.set(entry.actorId, {_id: entry.actorId, ...restore});
    }
  }
  if ( updates.length ) await scene.updateEmbeddedDocuments("Token", updates);
  if ( linkedActorUpdates.size ) await Actor.updateDocuments([...linkedActorUpdates.values()]);
  for ( const {tokenId, restore} of unlinkedRestores ) {
    const tokDoc = scene?.tokens?.get?.(tokenId)
      ?? (canvas?.tokens?.placeables ?? []).find(p => (p.document?.id ?? p.id) === tokenId)?.document;
    if ( tokDoc?.actor?.update ) await tokDoc.actor.update(restore);
  }
  log(`snapshot: restored ${stored.state.length} combatants (undo)`);
  snapshot = null;
  return {restored: stored.state.length};
}
