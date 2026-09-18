/**
 * Melting Pot — reactions.
 *
 * Watches token movement; when a hostile leaves the engagement of an opted-in
 * automated actor, that actor attempts its Reactive Strike through the normal
 * action pipeline (system rules decide legality — reaction tag tests reject
 * out-of-turn misuse, escaped movers, and the like).
 *
 * Trigger detection keeps a last-position registry per token document: on each
 * position update, compare the previous distance to every automated actor's
 * engagement reach — inside → outside means "left engagement".
 */
import {MODULE_ID, getSetting, SETTINGS} from "./settings.js";
import * as compat from "./compat.js";
import {isOptedIn} from "./config.js";
import {debug} from "./logger.js";

/** tokenId → {x, y} of the last observed position. */
const lastPositions = new Map();

/** Debounce locks so one boundary crossing yields one strike. */
const _strikeLocks = new Set();

/** Serialized reactive-strike work — never interleave two confirmations. */
let _reactionChain = Promise.resolve();

export function registerReactionHooks() {
  Hooks.on("updateToken", (doc) => {
    const chain = _onTokenMoved(doc);
    _reactionChain = _reactionChain.then(() => chain).catch(() => {});
  });
  Hooks.on("deleteToken", (doc) => lastPositions.delete(doc.id));
  Hooks.on("deleteCombat", () => lastPositions.clear());
}

function engagementReachFeet(actor) {
  const reach = actor?.system?.movement?.engagement;
  return Number.isFinite(reach) ? Math.max(reach, 1) : 5;
}

async function _onTokenMoved(doc) {
  if ( !getSetting(SETTINGS.ENABLE) || !game.user.isGM ) return;
  if ( game.combat?.started !== true ) {
    lastPositions.set(doc.id, {x: doc.x, y: doc.y});
    return;
  }
  const previous = lastPositions.get(doc.id);
  lastPositions.set(doc.id, {x: doc.x, y: doc.y});
  if ( !previous || ((previous.x === doc.x) && (previous.y === doc.y)) ) return;

  const mover = doc.actor;
  if ( !mover || compat.isDead(mover) ) return;

  for ( const placeable of canvas.tokens?.placeables ?? [] ) {
    const watcherDoc = placeable.document ?? placeable;
    if ( watcherDoc.id === doc.id ) continue;
    const watcher = watcherDoc.actor;
    if ( !watcher || !isOptedIn(watcher) ) continue;
    if ( compat.isDead(watcher) || compat.isIncapacitated(watcher) ) continue;
    if ( compat.dispositionTowards(watcher, mover) !== CONST.TOKEN_DISPOSITIONS.HOSTILE ) continue;

    const reach = engagementReachFeet(watcher);
    const wasEngaged = compat.distanceFeetFromPoint(watcherDoc, previous) <= reach;
    const isEngaged = compat.distanceFeet(watcherDoc, doc) <= reach;
    if ( !wasEngaged || isEngaged ) continue;

    await _attemptReactiveStrike(watcher, watcherDoc, mover);
  }
}

/**
 * Spend the watcher's Reaction on a Reactive Strike against the mover.
 * The system's own rules decide legality (own turn, escaped movers, already
 * reacted) — a rejection here is logged and harmless.
 */
async function _attemptReactiveStrike(watcher, watcherDoc, mover) {
  const lockKey = `${watcher.id}:${mover.id}`;
  if ( _strikeLocks.has(lockKey) ) return;
  _strikeLocks.add(lockKey);
  try {
    const strike = compat.actions(watcher)?.reactiveStrike;
    if ( !strike || !compat.isAttackAction(strike) ) return;
    if ( !compat.isAffordable(strike, watcher) ) return;

    debug(`reaction: ${watcher.name} strikes at ${mover.name} for leaving engagement`);
    await compat.useAction(watcher, "reactiveStrike", {tokenDocument: watcherDoc, forcedTargets: [mover]});
    const pending = compat.latestActionMessage(watcher) ?? compat.pendingActionMessage();
    if ( pending ) await compat.confirmActionMessage(pending);
  } catch (err) {
    debug(`reaction strike failed (${watcher.name} → ${mover.name}):`, err);
  } finally {
    setTimeout(() => _strikeLocks.delete(lockKey), 1000);
  }
}
