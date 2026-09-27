/**
 * Melting Pot — safety snapshots.
 *
 * Before the first automated turn of a combat, capture the position and core
 * resources of every combatant. The GM can then undo the whole AI block from the
 * control panel — restoring tokens and actors to their pre-automation state.
 * One snapshot per combat; cleared when the combat ends.
 */
import {MODULE_ID} from "./settings.js";
import {debug, log} from "./logger.js";

/** The stored snapshot for the current combat. */
let snapshot = null;

// Morale/nerve is deliberately NOT tracked here — it is an actor flag, and Undo
// restores positions and resource pools, not nerve state.
const TRACKED_RESOURCES = ["health", "wounds", "madness", "action", "focus", "heroism"];

/** Capture positions and resource pools for all combatants. */
export function captureBlockState(combat) {
  if ( !combat?.started ) return null;
  if ( snapshot && (snapshot.combatId === combat.id) ) return snapshot; // already have one
  const state = [];
  for ( const combatant of combat.combatants ) {
    const token = combatant.token;
    const actor = combatant.actor;
    if ( !token || !actor ) continue;
    const resources = {};
    for ( const key of TRACKED_RESOURCES ) {
      const r = actor.resources?.[key];
      if ( r ) resources[key] = {value: r.value, max: r.max};
    }
    state.push({tokenId: token.id, actorId: actor.id, x: token.x, y: token.y, resources});
  }
  snapshot = {combatId: combat.id, state};
  debug(`snapshot: captured ${state.length} combatants for undo`);
  return snapshot;
}

export function hasSnapshot(combat) {
  return !!snapshot && (!combat || snapshot.combatId === combat.id);
}

export function clearSnapshot(combat) {
  if ( !combat || (snapshot?.combatId === combat.id) ) snapshot = null;
}

/** Undo: restore every captured token position and actor resource pool. */
export async function restoreBlockState(combat) {
  if ( !hasSnapshot(combat) ) return {restored: 0};
  const stored = snapshot;
  const updates = [];
  const actorUpdates = [];
  for ( const entry of stored.state ) {
    updates.push({_id: entry.tokenId, x: entry.x, y: entry.y});
    const restore = {};
    for ( const [key, value] of Object.entries(entry.resources) ) {
      restore[`system.resources.${key}.value`] = value.value;
      restore[`system.resources.${key}.max`] = value.max;
    }
    actorUpdates.push({_id: entry.actorId, ...restore});
  }
  const scene = combat.scene ?? game.scenes.get(combat.sceneId) ?? game.scenes.active;
  if ( updates.length ) await scene.updateEmbeddedDocuments("Token", updates);
  if ( actorUpdates.length ) await Actor.updateDocuments(actorUpdates);
  log(`snapshot: restored ${stored.state.length} combatants (undo)`);
  snapshot = null;
  return {restored: stored.state.length};
}
