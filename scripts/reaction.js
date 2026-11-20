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
import {tokenCenter} from "./utils.js";
import {debug} from "./logger.js";

/** tokenId → {x, y} of the last observed position. */
const lastPositions = new Map();

/** Debounce locks so one boundary crossing yields one strike. */
const _strikeLocks = new Set();

/** Serialized reactive-strike work — never interleave two confirmations. */
let _reactionChain = Promise.resolve();

export function registerReactionHooks() {
  Hooks.on("updateToken", (doc, change) => {
    _reactionChain = _reactionChain.then(() => _onTokenMoved(doc, change)).catch(() => {});
  });
  // Crucible 0.11.x action-triggered reactions (#33): spellcatch, gallowsHumor,
  // and Inquisitor reactiveStrike against spellcasting in engagement
  Hooks.on("createChatMessage", (message) => {
    _reactionChain = _reactionChain.then(() => _onActionMessage(message)).catch(() => {});
  });
  // Seed missing baselines at every turn boundary — covers joining a combat that is
  // already running (combatStart does not re-fire for clients that reload mid-combat)
  Hooks.on("updateCombat", (combat) => {
    if ( combat?.started !== true ) return;
    for ( const c of combat.combatants ) {
      const t = c.token;
      if ( t && !lastPositions.has(t.id) ) {
        const cPos = tokenCenter(t);
        lastPositions.set(t.id, {x: t.x, y: t.y, cx: cPos.x, cy: cPos.y});
      }
    }
  });
  Hooks.on("deleteToken", (doc) => lastPositions.delete(doc.id));
  Hooks.on("deleteCombat", () => lastPositions.clear());
}

/** Center pixel point for a token document at top-left (x, y). */
function centerAt(doc, x, y) {
  const size = compat.gridInfo().size;
  const halfW = ((doc?.width ?? 1) * size) / 2;
  const halfH = ((doc?.height ?? doc?.width ?? 1) * size) / 2;
  return {x: x + halfW, y: y + halfH};
}

function isActiveGM() {
  if ( !game.user?.isGM ) return false;
  const activeGM = game.users?.activeGM;
  return activeGM ? activeGM.isSelf === true : true;
}

async function _onTokenMoved(doc, change) {
  if ( !getSetting(SETTINGS.ENABLE) || !isActiveGM() ) return;
  // Track both top-left (for race-safe partial change deltas) and center (for
  // distanceFeetFromPoint against watcherDoc.center) (#18).
  const previous = lastPositions.get(doc.id);
  const nextX = Number.isFinite(change?.x) ? change.x : (previous?.x ?? doc.x);
  const nextY = Number.isFinite(change?.y) ? change.y : (previous?.y ?? doc.y);
  const nextCenter = Number.isFinite(nextX) && Number.isFinite(nextY)
    ? centerAt(doc, nextX, nextY)
    : tokenCenter(doc);
  const next = {x: nextX, y: nextY, cx: nextCenter.x, cy: nextCenter.y};
  lastPositions.set(doc.id, next);
  if ( game.combat?.started !== true ) return;
  debug(`movement: ${doc.name ?? doc.id} (${previous?.cx},${previous?.cy}) → (${next.cx},${next.cy})`);
  if ( !previous || ((previous.cx === next.cx) && (previous.cy === next.cy)) ) return;

  const mover = doc.actor;
  if ( !mover || compat.isDead(mover) ) return;

  const reach = compat.engagementReachFeet();
  for ( const placeable of canvas.tokens?.placeables ?? [] ) {
    const watcherDoc = placeable.document ?? placeable;
    if ( watcherDoc.id === doc.id ) continue;
    const watcher = watcherDoc.actor;
    if ( !watcher || !isOptedIn(watcher) ) continue;
    if ( compat.isDead(watcher) || compat.isIncapacitated(watcher) ) continue;
    if ( compat.dispositionTowards(watcher, mover) !== CONST.TOKEN_DISPOSITIONS.HOSTILE ) continue;

    // Edge-to-edge distance against 1 grid unit engagement reach (#18)
    const prevPoint = {x: previous.cx, y: previous.cy};
    const nextPoint = {x: next.cx, y: next.cy};
    const prevEdge = compat.edgeDistanceFeet(compat.distanceFeetFromPoint(watcherDoc, prevPoint), watcherDoc, doc);
    const nextEdge = compat.edgeDistanceFeet(compat.distanceFeetFromPoint(watcherDoc, nextPoint), watcherDoc, doc);
    const wasEngaged = prevEdge <= reach;
    const isEngaged = nextEdge <= reach;
    if ( !wasEngaged || isEngaged ) continue;

    await _attemptReactiveStrike(watcher, watcherDoc, mover);
  }
}

/**
 * Spend the watcher's Reaction on a Reactive Strike against the mover.
 * The system's own rules decide legality (own turn, escaped movers, already
 * reacted) — a rejection here is logged and harmless.
 */
async function _attemptReaction(watcher, watcherDoc, actionId, targets = []) {
  const targetKey = targets[0] ? compat.actorKey(targets[0]) : "none";
  const lockKey = `${compat.actorKey(watcher)}:${actionId}:${targetKey}`;
  if ( _strikeLocks.has(lockKey) ) return;
  _strikeLocks.add(lockKey);
  try {
    const action = compat.actions(watcher)?.[actionId];
    if ( !action || !compat.isAffordable(action, watcher) ) return;
    if ( (actionId === "reactiveStrike") && !compat.isAttackAction(action) ) return;

    debug(`reaction: ${watcher.name} uses ${actionId}${targets[0] ? ` → ${targets[0].name}` : ""}`);
    await compat.useAction(watcher, actionId, {tokenDocument: watcherDoc, forcedTargets: targets});
    const pending = compat.latestActionMessage(watcher); // actor-scoped only
    if ( pending ) await compat.confirmActionMessage(pending);
  } catch (err) {
    debug(`reaction ${actionId} failed (${watcher.name}):`, err);
  } finally {
    setTimeout(() => _strikeLocks.delete(lockKey), 1000);
  }
}

async function _attemptReactiveStrike(watcher, watcherDoc, mover) {
  return _attemptReaction(watcher, watcherDoc, "reactiveStrike", [mover]);
}

/**
 * Crucible 0.11.x message-triggered reactions (#33):
 *  - `spellcatch` when a hostile casts a spell targeting an opted-in actor;
 *  - `reactiveStrike` when a hostile casts a spell in engagement of an Inquisitor;
 *  - `gallowsHumor` when a friendly ally critically fails a roll.
 */
async function _onActionMessage(message) {
  if ( !getSetting(SETTINGS.ENABLE) || !isActiveGM() ) return;
  if ( game.combat?.started !== true ) return;
  const actionFlag = message?.flags?.crucible?.action;
  if ( !actionFlag ) return;

  const tokenId = message.speaker?.token;
  const speakerDoc = tokenId
    ? (canvas.tokens?.placeables ?? []).find(p => (p.document?.id ?? p.id) === tokenId)?.document
    : null;
  const speaker = speakerDoc?.actor ?? (message.speaker?.actor ? game.actors?.get?.(message.speaker.actor) : null);
  if ( !speaker ) return;

  const actionId = typeof actionFlag === "string" ? actionFlag : (actionFlag.id ?? "");
  const hasTag = (tags, tag) => (tags?.has?.(tag) === true) || (tags?.includes?.(tag) === true);
  // Never trigger a reaction off another reaction message (#33, #38)
  if ( ["reactiveStrike", "counterspell", "spellcatch", "gallowsHumor"].includes(actionId) || hasTag(actionFlag.tags, "reaction") ) return;

  const isSpell = actionId.startsWith("spell.") || hasTag(actionFlag.tags, "spell")
    || hasTag(actionFlag.tags, "iconicSpell") || hasTag(actionFlag.tags, "composed");
  const isCritFail = (message.rolls ?? []).some(r => r?.isCriticalFailure === true);
  const D = CONST.TOKEN_DISPOSITIONS;
  const reach = compat.engagementReachFeet();

  // Extract all target ids/uuids from message flags if present.
  // Crucible 0.11.3 serializeUsage() stores {actor: uuid, token: uuid} in flags.crucible.targets (#38).
  const targetIds = new Set(
    (message.flags?.crucible?.targets ?? actionFlag.targets ?? [])
      .flatMap(t => (typeof t === "string"
        ? [t]
        : [t?.actor, t?.token, t?.id, t?.uuid, t?.actorId, t?.actorUuid, t?.tokenId, t?.tokenUuid]))
      .filter(Boolean)
  );

  for ( const placeable of canvas.tokens?.placeables ?? [] ) {
    const doc = placeable.document ?? placeable;
    const watcher = doc.actor;
    if ( !watcher || (watcher === speaker) || !isOptedIn(watcher) ) continue;
    if ( compat.isDead(watcher) || compat.isIncapacitated(watcher) ) continue;

    const disp = compat.dispositionTowards(watcher, speaker);
    if ( isSpell && (disp === D.HOSTILE) ) {
      // 1. counterspell (Crucible 0.11.3) when targeted by a hostile spell
      const targeted = targetIds.has(doc.id) || targetIds.has(doc.uuid)
        || targetIds.has(watcher.id) || targetIds.has(watcher.uuid);
      const watcherActions = compat.actions(watcher);
      const counterId = watcherActions?.counterspell ? "counterspell"
        : (watcherActions?.spellcatch ? "spellcatch" : null);
      if ( targeted && counterId ) {
        await _attemptReaction(watcher, doc, counterId, [speaker]);
      }
      // 2. Inquisitor reactiveStrike against spellcasting in engagement
      const hasInquisitor = watcher.talentIds?.has?.("inquisitor000000")
        || compat.actorTalents(watcher).some(t => /inquisitor/i.test(t));
      if ( hasInquisitor && speakerDoc ) {
        const edge = compat.edgeDistanceFeet(compat.distanceFeet(doc, speakerDoc), doc, speakerDoc);
        if ( edge <= reach ) await _attemptReaction(watcher, doc, "reactiveStrike", [speaker]);
      }
    } else if ( isCritFail && (disp === D.FRIENDLY) && compat.actions(watcher)?.gallowsHumor ) {
      // 3. gallowsHumor when a friendly ally critically fails
      await _attemptReaction(watcher, doc, "gallowsHumor", [speaker]);
    }
  }
}
