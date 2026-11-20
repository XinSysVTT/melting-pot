/**
 * Melting Pot — turn engine.
 *
 * Listens to combat lifecycle hooks and plays the turn of any opted-in combatant.
 * All boundary work is serialized through a single promise chain because Foundry
 * fires combatRound/combatTurnChange from the same update without awaiting async
 * handlers — parallel work here would race (pattern proven by the 5e reference module).
 */
import {getSetting, SETTINGS} from "./settings.js";
import {log, debug, warn, error} from "./logger.js";
import * as compat from "./compat.js";
import {isOptedIn} from "./config.js";
import {snapshot} from "./perception.js";
import {decide} from "./decision.js";
import {executePlan} from "./executor.js";
import {moveTowards, coverCell} from "./movement.js";
import {stateFor, DISPOSITIONS} from "./morale.js";
import {resolveArchetype} from "./archetypes.js";
import {getMemory, recordTargetChoice, recordLastTarget, noteSightings} from "./memory.js";
import * as memoryApi from "./memory.js"; // local `memory` shadows the namespace inside runTurn
import {captureBlockState, clearSnapshot} from "./snapshot.js";
import {recordTurn as recordTrace} from "./trace.js";
import {newTurn as newDialogueTurn, say as sayLine, announce} from "./dialogue.js";
import {getFocus, clearFocus} from "./focus.js";
import {delay} from "./utils.js";
import {TUNING} from "./tuning.js"; // dependency-free; pacing estimates

/** Serialized combat-boundary work: every hook handler queues here. */
let _boundaryChain = Promise.resolve();

/** Duplicate-execution locks keyed by combat:combatant:round:turn. */
const _activeTurns = new Set();

/** Combats whose end-of-encounter notification/action has already fired. */
const _endedCombats = new Set();

/** Consecutive dead/incapacitated auto-skips, reset whenever a turn actually runs. */
let _autoSkips = 0;
const MAX_AUTO_SKIPS = 20;

/**
 * Pacing budget (2026-10-05 live run): a movement step's wall-clock cost is bounded
 * by the per-move async commit settle plus the longest walk-time pause (plus the
 * inter-step turn delay). When the remaining TURN_TIMEOUT cannot fit another
 * worst-case paced step, the turn ends cleanly instead of racing the timeout and
 * abandoning a zombie runTurn mid-step. Sourced from tuning.js so the estimate
 * cannot drift from the delays movement.js actually applies.
 */
const STEP_SETTLE_MS = TUNING.movement.commitSettleMs; // per-move async commit settle
const STEP_WALK_PACE_MS = TUNING.movement.walkPaceMax;  // worst-case walk-time pause after a move

/**
 * Turn-scoped abort token: fired when the TURN_TIMEOUT race abandons a runTurn, so
 * the zombie stops at its next step boundary and skips its own trace row (the
 * tracker emits the timedOut row instead). Promise.race cannot cancel the loser.
 */
function makeTurnAbort() {
  return {aborted: false};
}

/** Milliseconds helper: settings arrive as numbers, but never trust the store. */
function msSetting(key) {
  const v = Number(getSetting(key));
  return Number.isFinite(v) && (v > 0) ? v : 0;
}

/** Safety cap on decisions per turn (also guards against zero-cost action loops). */
function maxStepsPerTurn() {
  const cap = Number(getSetting(SETTINGS.ACTION_CAP));
  return (Number.isFinite(cap) && cap >= 1) ? cap : 10;
}

export function registerEngineHooks() {
  Hooks.on("combatStart", (combat) => {
    _enqueue("combatStart", () => maybeAutomateTurn(combat, "combatStart"));
  });
  // combatRound covers round 1 starting from combatStart as well as round advances
  Hooks.on("combatRound", (combat) => {
    _enqueue("combatRound", () => maybeAutomateTurn(combat, "combatRound"));
  });
  Hooks.on("combatTurnChange", (combat) => {
    _enqueue("combatTurnChange", () => maybeAutomateTurn(combat, "combatTurnChange"));
  });
  Hooks.on("deleteCombat", (combat) => {
    if ( combat?.id ) {
      for ( const key of _activeTurns ) {
        if ( key.startsWith(`${combat.id}:`) ) _activeTurns.delete(key);
      }
      _endedCombats.delete(combat.id);
    } else {
      _activeTurns.clear();
    }
    clearSnapshot(combat);
  });
  Hooks.on("updateCombatant", (combatant) => {
    const combat = combatant?.combat ?? game.combat;
    if ( combat?.started && game.user.isGM && isCombatEncounter(combat) ) {
      _enqueue("combatEndCheck:combatant", () => checkCombatEnd(combat));
    }
  });
  Hooks.on("updateActor", (actor) => {
    const combat = game.combat;
    if ( !combat?.started || !game.user.isGM || !isCombatEncounter(combat) ) return;
    const inCombat = (combat.combatants ?? []).some(c => {
      if ( c.actor?.id === actor.id ) return true;
      if ( c.actor?.type === "group" ) {
        return (compat.groupMembers(c.actor) ?? []).some(m => m.id === actor.id);
      }
      return false;
    });
    if ( inCombat ) {
      _enqueue("combatEndCheck:actor", () => checkCombatEnd(combat));
    }
  });
}

/** Crucible 0.11.3 defines Combat subtypes: "combat", "exploration", and "social" (#41). */
function isCombatEncounter(combat) {
  return !combat?.type || (combat.type === "combat");
}

function _enqueue(label, fn) {
  _boundaryChain = _boundaryChain
    .then(fn)
    .catch(err => error(`boundary work "${label}" failed:`, err));
  return _boundaryChain;
}

/** Queue a turn automation check on the serialized boundary chain (used by UI / API, #43). */
export function enqueueAutomateTurn(combat, source = "manual", options = {}) {
  return _enqueue(source, () => maybeAutomateTurn(combat, source, options));
}

/**
 * GM override: play the current combatant's turn right now, regardless of its
 * opt-in flag (keybinding / panel action). Routed through the serialized boundary
 * chain with full timeout, lock, error handling, and group expansion (#43).
 * @returns {Promise<void>}
 */
export async function forceAutomateCurrentTurn() {
  if ( !game.user.isGM ) return;
  const combat = game.combat;
  if ( (combat?.started !== true) || !isCombatEncounter(combat) ) return;
  const combatant = combat.combatant;
  const actor = combatant?.actor;
  if ( !actor ) return;
  if ( (combatant.players ?? []).some(u => u.active) ) {
    ui.notifications.warn(game.i18n.format("NOTIFY.ActiveOwner", {name: actor.name}));
    return;
  }
  await enqueueAutomateTurn(combat, "forceAutomate", {force: true});
}

/* -------------------------------------------- */
/*  Combat end detection                        */
/* -------------------------------------------- */

/**
 * Evaluate whether a started two-sided combat has reached an end state
 * (all friendlies or all hostiles defeated/dead/incapacitated).
 * Combats that never contained both FRIENDLY and HOSTILE combatants return null
 * so single-side tests or setup scenes do not falsely trigger combat-end.
 * @param {Combat} combat
 * @returns {{outcome: "victory"|"defeat"|"draw", winner: "friendlies"|"hostiles"|null, aliveFriendly: number, aliveHostile: number, round: number|null}|null}
 */
export function evaluateCombatEnd(combat) {
  if ( !combat?.started || !combat?.combatants || !isCombatEncounter(combat) ) return null;
  const D = CONST.TOKEN_DISPOSITIONS;
  let totalFriendly = 0;
  let totalHostile = 0;
  let aliveFriendly = 0;
  let aliveHostile = 0;
  const countedKeys = new Set();

  const tally = (actor, tokenDoc, defeated) => {
    const key = tokenDoc?.id ?? compat.actorKey(actor);
    if ( key && countedKeys.has(key) ) return;
    if ( key ) countedKeys.add(key);
    const disp = tokenDoc?.disposition
      ?? actor.getDisposition?.()
      ?? actor.prototypeToken?.disposition
      ?? D.NEUTRAL;
    const alive = !defeated && !compat.isDead(actor) && !compat.isIncapacitated(actor);
    if ( disp === D.FRIENDLY ) {
      totalFriendly++;
      if ( alive ) aliveFriendly++;
    } else if ( disp === D.HOSTILE ) {
      totalHostile++;
      if ( alive ) aliveHostile++;
    }
  };

  // Count non-group combatants first so group expansion skips members with their own entry (#44)
  const groups = [];
  for ( const c of combat.combatants ) {
    const actor = c?.actor;
    if ( !actor ) continue;
    if ( actor.type === "group" ) { groups.push(c); continue; }
    tally(actor, c.token, c.isDefeated);
  }
  for ( const gc of groups ) {
    const entries = compat.groupMemberEntries(gc.actor, {combat}) ?? [];
    for ( const entry of entries ) {
      tally(entry.actor, entry.tokenDocument, gc.isDefeated);
    }
  }

  if ( (totalFriendly === 0) || (totalHostile === 0) ) return null;
  const round = Number.isFinite(combat.round) ? combat.round : null;
  if ( (aliveHostile === 0) && (aliveFriendly > 0) ) {
    return {outcome: "victory", winner: "friendlies", aliveFriendly, aliveHostile, round};
  }
  if ( (aliveFriendly === 0) && (aliveHostile > 0) ) {
    return {outcome: "defeat", winner: "hostiles", aliveFriendly, aliveHostile, round};
  }
  if ( (aliveFriendly === 0) && (aliveHostile === 0) ) {
    return {outcome: "draw", winner: null, aliveFriendly, aliveHostile, round};
  }
  return null;
}

/**
 * Check whether combat has ended and apply the configured COMBAT_END action
 * ("notify" pauses & whispers the GM; "end" deletes/ends the combat; "off" skips).
 * Fires once per combat transition; clears if a downed combatant is revived.
 * @param {Combat} combat
 * @returns {Promise<object|null>} the end status if combat has ended, else null
 */
export async function checkCombatEnd(combat) {
  if ( !combat?.started ) return null;
  const mode = getSetting(SETTINGS.COMBAT_END) ?? "notify";
  if ( mode === "off" ) return null;

  const status = evaluateCombatEnd(combat);
  const key = combat.id ?? "__default__";
  if ( !status ) {
    _endedCombats.delete(key);
    return null;
  }
  if ( _endedCombats.has(key) ) return status;
  _endedCombats.add(key);

  const roundLabel = status.round ?? "?";
  const keyName = status.outcome === "victory" ? "NOTIFY.CombatEndVictory"
    : status.outcome === "defeat" ? "NOTIFY.CombatEndDefeat"
    : "NOTIFY.CombatEndDraw";
  const message = game.i18n.format(keyName, {round: roundLabel});
  log(`combat end detected (${status.outcome}, round ${roundLabel})`);
  compat.whisperGM(message);
  ui.notifications.info(message);
  Hooks.callAll("meltingPotCombatEnd", combat, status);

  if ( mode === "end" ) {
    if ( typeof combat.delete === "function" ) {
      await combat.delete();
    } else if ( typeof combat.endCombat === "function" ) {
      await combat.endCombat();
    }
  } else if ( !game.paused && (typeof game.togglePause === "function") ) {
    await game.togglePause(true);
  }
  return status;
}

/* -------------------------------------------- */
/*  Turn gating                                 */
/* -------------------------------------------- */

/**
 * Play the current combatant's turn when automation applies. Also exported for
 * unit tests, which drive it directly against mocked combats.
 */
export async function maybeAutomateTurn(combat, source, {force = false} = {}) {
  debug(`trigger ${source}: combatant=${combat?.combatant?.name ?? "none"} enabled=${getSetting(SETTINGS.ENABLE)} paused=${game.paused}`);
  if ( !force && !getSetting(SETTINGS.ENABLE) ) return;
  if ( !game.user.isGM || game.paused ) return;
  if ( !isCombatEncounter(combat) ) return;

  const combatant = combat?.combatant;
  const actor = combatant?.actor;
  if ( !actor || !combat?.started ) return;

  if ( await checkCombatEnd(combat) ) return;

  // A trigger without a valid tracker position cannot key the duplicate lock or
  // the trace row — round transitions momentarily null these (live capture:
  // round:null rows, and a degenerate lock key re-ran the same logical turn).
  if ( !Number.isFinite(combat.round) || (combat.turn == null) ) return;

  if ( !force && !isOptedIn(actor) ) { _autoSkips = 0; return; } // a live (non-corpse) turn resets the skip streak
  // Group actors (#35, #44): expand into concrete scene {actor, tokenDocument} pairs
  // (preserving synthetic token actors for unlinked tokens) that are living, non-player-
  // controlled, and do not already have their own non-defeated combatant entry.
  const isGroup = actor.type === "group";
  const ownCombatantKeys = isGroup
    ? new Set((combat.combatants ?? [])
      .filter(c => c && !c.isDefeated && c.actor && (c.actor !== actor))
      .flatMap(c => [c.token?.id, compat.actorKey(c.actor)].filter(Boolean)))
    : null;
  const hasActivePlayerOwner = (m) => (game.users ?? []).some(u =>
    u?.active && !u.isGM && (m.testUserPermission?.(u, "OWNER") === true));
  const groupMemberList = isGroup
    ? (compat.groupMemberEntries(actor, {combat}) ?? []).filter(entry =>
      entry?.actor && entry.tokenDocument
      && !compat.isDead(entry.actor) && !compat.isIncapacitated(entry.actor)
      && !hasActivePlayerOwner(entry.actor)
      && !ownCombatantKeys.has(entry.tokenDocument.id)
      && !ownCombatantKeys.has(compat.actorKey(entry.actor)))
    : null;

  // Never take over a combatant while an owning player is actively connected —
  // ownership alone is not enough to skip (absent players' characters can be automated)
  const activeOwners = (combatant.players ?? []).filter(u => u.active);
  if ( activeOwners.length ) {
    debug(`${actor.name} has an active player owner; skipping.`);
    return;
  }
  if ( (isGroup && !groupMemberList.length) || (!isGroup && (compat.isIncapacitated(actor) || compat.isDead(actor))) ) {
    // A corpse holding the tracker stalls the whole chain — the early return used
    // to dead-end the fight silently. With auto-cycle on, advance past it; the
    // consecutive-skip cap keeps an all-dead tracker from spinning forever.
    debug(`${actor.name} is incapacitated/dead; skipping their turn.`);
    if ( getSetting(SETTINGS.AUTOCYCLE) && getSetting(SETTINGS.ENABLE) && combat.started && !game.paused ) {
      if ( _autoSkips < MAX_AUTO_SKIPS ) {
        _autoSkips++;
        await combat.nextTurn();
      } else {
        debug("too many consecutive skipped turns — leaving turn advancement to the GM.");
      }
    }
    return;
  }
  _autoSkips = 0;

  // Capture the tracker position NOW — game.combat may transition mid-turn, but the
  // lock and the trace row must describe the turn as triggered.
  const triggeredRound = combat.round;
  const triggeredTurn = combat.turn;
  const lock = `${combat.id}:${combatant.id}:${triggeredRound}:${triggeredTurn}`;
  if ( _activeTurns.has(lock) ) {
    debug(`turn already executing for ${actor.name}; skipping duplicate trigger (${source}).`);
    return;
  }
  _activeTurns.add(lock);

  // The pre-race stretch (turn-start notify, runTurn invocation) can throw
  // synchronously — a dead chat socket under whisperGM, a malformed combatant —
  // which used to leak the duplicate lock forever: every later trigger for this
  // logical turn was then skipped. Release the lock before rethrowing (the
  // boundary chain logs the failure).
  const started = performance.now();
  let abort = null;
  let turnPromise;
  try {
    if ( getSetting(SETTINGS.ANNOUNCE) ) {
      compat.whisperGM(game.i18n.format("NOTIFY.TurnStart", {name: actor.name}));
    }
    abort = makeTurnAbort();
    turnPromise = isGroup
      ? runGroupTurn(groupMemberList, combatant, combat, abort, started)
      : runTurn(actor, combatant, combat, abort, started);
  } catch (err) {
    _activeTurns.delete(lock);
    throw err;
  }
  // Release the duplicate lock only when the invocation actually settles. On a
  // timeout the abandoned zombie keeps running — deleting the lock at race time let
  // a second trigger re-run the same logical turn concurrently with the zombie
  // (live capture: duplicate trace rows sharing one timestamp). On the normal path
  // the promise has already settled, so this deletes immediately.
  turnPromise.then(() => {}, (zombieErr) => {
    if ( abort.aborted ) error(`abandoned turn for ${actor.name} failed:`, zombieErr);
  }).finally(() => _activeTurns.delete(lock));

  const timeoutMs = msSetting(SETTINGS.TURN_TIMEOUT);
  let timeoutTimer = null;
  try {
    // Safety snapshot: taken before the first automated turn of this combat
    captureBlockState(combat);
    if ( timeoutMs > 0 ) {
      await Promise.race([
        turnPromise,
        new Promise((_, reject) => {
          timeoutTimer = setTimeout(() => {
            // Fire the abort BEFORE the rejection propagates: a zombie runTurn whose
            // tail executes between the race rejecting and the catch below could
            // otherwise pass the step-boundary abort check and emit its own trace
            // row alongside the timedOut row (duplicate-row window).
            abort.aborted = true;
            reject(new Error("TURN_TIMEOUT"));
          }, timeoutMs);
        })
      ]);
    } else {
      await turnPromise;
    }
    // Optional hands-off mode: advance to the next combatant automatically.
    // Re-validate state after TURN_DELAY so pausing/disabling/manual advance during
    // the delay never skips the next combatant's turn (#43).
    const canStillAdvance = () => getSetting(SETTINGS.AUTOCYCLE)
      && getSetting(SETTINGS.ENABLE)
      && (combat?.started === true)
      && !game.paused
      && (combat.round === triggeredRound)
      && (combat.turn === triggeredTurn);
    if ( await checkCombatEnd(combat) ) return;
    if ( canStillAdvance() ) {
      await delay(getSetting(SETTINGS.TURN_DELAY));
      if ( canStillAdvance() ) await combat.nextTurn();
    }
  } catch (err) {
    if ( err.message === "TURN_TIMEOUT" ) {
      // Fire the abort so the zombie runTurn stops at its next step boundary and
      // skips its own trace row — this handler emits the stall row instead.
      abort.aborted = true;
      warn(`turn for ${actor.name} timed out`);
      ui.notifications.warn(game.i18n.format("NOTIFY.TurnTimeout", {name: actor.name}));
      recordTrace({
        combatId: combat.id ?? null,
        round: triggeredRound,
        turn: triggeredTurn,
        actorId: actor.id,
        actor: actor.name,
        disposition: stateFor(actor, combat)?.disposition ?? null,
        target: null,
        actions: 0,
        feet: 0,
        verticalFt: 0,
        errors: "",
        timedOut: true
      });
      // A wedged turn must not pin the combat: under auto-cycle still advance the
      // tracker (2026-10-05 live run: one wedged turn froze the whole fight until a
      // GM advanced it by hand). Re-check state after TURN_DELAY (#43).
      const canAdvanceTimeout = () => getSetting(SETTINGS.AUTOCYCLE)
        && getSetting(SETTINGS.ENABLE)
        && (combat?.started === true)
        && !game.paused
        && (combat.round === triggeredRound)
        && (combat.turn === triggeredTurn);
      if ( canAdvanceTimeout() ) {
        await delay(getSetting(SETTINGS.TURN_DELAY));
        if ( canAdvanceTimeout() ) await combat.nextTurn();
      }
    } else {
      error(`turn for ${actor.name} failed:`, err);
      ui.notifications.error(game.i18n.format("NOTIFY.TurnError", {name: actor.name, message: err.message}));
      if ( getSetting(SETTINGS.PAUSE_ON_ERROR) ) {
        log("pausing game after automated turn error");
        await game.togglePause(true);
      }
    }
  } finally {
    clearTimeout(timeoutTimer);
  }
}

/* -------------------------------------------- */
/*  Turn execution                              */
/* -------------------------------------------- */

/**
 * Play one actor's turn: while Action Points remain, decide and execute one step
 * at a time, re-reading the battlefield after each action.
 * @param {CrucibleActor} actor
 * @param {Combatant} combatant
 * @param {Combat} combat      the combat that triggered the turn (NOT the global —
 *                             it may transition mid-turn; round/turn are captured
 *                             from it at turn start for the trace row)
 * @param {object} [abort]     turn-scoped abort token ({aborted}) — fired when the
 *                             TURN_TIMEOUT race abandons this invocation, so the
 *                             zombie stops at the next step boundary and skips its
 *                             trace row (the tracker already emitted a timedOut row)
 */
/** Run each actionable member of a group combatant sequentially under one turn (#35, #44). */
async function runGroupTurn(memberEntries, _combatant, combat, abort, sharedTurnStartedAt = performance.now()) {
  for ( const entry of memberEntries ) {
    if ( abort?.aborted || game.paused ) break;
    const memberActor = entry?.actor;
    const memberToken = entry?.tokenDocument ?? (memberActor ? compat.getTokenDocument(memberActor) : null);
    if ( !memberActor || !memberToken ) continue;
    if ( compat.isDead(memberActor) || compat.isIncapacitated(memberActor) ) continue;
    await runTurn(memberActor, {token: memberToken, combat}, combat, abort, sharedTurnStartedAt);
  }
}

async function runTurn(actor, combatant, combat = game.combat, abort = null, sharedTurnStartedAt = null) {
  const tokenDocument = combatant?.token ?? compat.getTokenDocument(actor) ?? null;
  if ( !tokenDocument ) {
    ui.notifications.warn(game.i18n.format("NOTIFY.NoToken", {name: actor.name}));
    return;
  }

  // Capture the tracker position at turn START: reading the global at row-build time
  // produced round:null rows during round transitions (live capture) and degenerated
  // the duplicate-lock key. The combat ARGUMENT is authoritative for this turn.
  const capturedRound = Number.isFinite(combat?.round) ? combat.round : null;
  const capturedTurn = combat?.turn ?? null;

  newDialogueTurn();
  // Check morale before barking an engage line (#29): routing/wavering
  // combatants bark their morale line instead of "You're mine!"
  const openingMorale = stateFor(actor, combat);
  if ( openingMorale?.disposition === DISPOSITIONS.ROUTING ) sayLine(tokenDocument, "rout", 0.7);
  else if ( openingMorale?.disposition === DISPOSITIONS.WAVERING ) sayLine(tokenDocument, "waver", 0.5);
  else if ( !getSetting(SETTINGS.INTENT) ) sayLine(tokenDocument, "engage", 0.5);

  let budgetFeet = compat.turnMovementFeet(actor);
  let actionsTaken = 0;
  let feetMoved = 0;
  let verticalMoved = 0;
  let lastTargetName = null;
  let searchedThisTurn = false;
  let cornered = false; // a routing flee found nowhere to go this turn (#9)
  const rejected = new Set(); // actions the system refused this turn — try something else

  // Pacing budget: never START a step whose worst-case trailing pacing cannot fit
  // the remaining turn timeout — end the turn cleanly instead of racing TURN_TIMEOUT
  // and abandoning a zombie (a flee turn could exceed the timeout on pacing alone).
  const timeoutMs = msSetting(SETTINGS.TURN_TIMEOUT);
  const turnStartedAt = sharedTurnStartedAt ?? performance.now();
  const turnDelayMs = msSetting(SETTINGS.TURN_DELAY);
  const pacedStepMs = STEP_SETTLE_MS + STEP_WALK_PACE_MS + turnDelayMs; // move/flee steps
  const plainStepMs = turnDelayMs; // attack/filler steps only trail the turn delay

  for ( let step = 0; step < maxStepsPerTurn(); step++ ) {
    if ( abort?.aborted ) { debug("turn abandoned by timeout — stopping at step boundary"); break; }
    if ( game.paused ) break;
    if ( compat.isDead(actor) || compat.isIncapacitated(actor) ) break;
    if ( compat.actionPoints(actor).value <= 0 ) break;

    const snap = snapshot(actor, tokenDocument);
    if ( !snap ) break;

    const moraleState = stateFor(actor, combat);
    const b0 = {profile: resolveArchetype(actor)};
    const memory = getMemory(combat ?? game.combat);
    // Every visible enemy pins its position in the shared last-known store —
    // this is what hidden-target pursuit hunts from when sight breaks later
    noteSightings(memory, actor, snap.enemies, combat?.round ?? 0);
    const plan = decide(actor, snap, {budgetFeet, rejected, morale: moraleState, memory, focus: getFocus(combat), searched: searchedThisTurn, cornered});
    if ( !plan ) break;

    // Persistence for EVERY target-bearing plan (attack, move, flee): chase- and
    // retreat-heavy actors must write lastTargets too, or persistence never
    // stabilizes their target picks (live run: a guardian re-picked every step).
    // The turn's own store is passed explicitly: re-deriving it from the
    // game.combat global here would reset the whole memory mid-round-transition
    // and write persistence into a throwaway store.
    if ( plan.target && (plan.reason !== "withdraw") && !plan.isHeal ) {
      memoryApi.recordPlanTarget(actor, plan, memory);
    }

    if ( Number.isFinite(timeoutMs) && (timeoutMs > 0) ) {
      const worstCaseStepMs = (plan.type === "move") || (plan.type === "flee") ? pacedStepMs : plainStepMs;
      const elapsedMs = performance.now() - turnStartedAt;
      if ( (elapsedMs + worstCaseStepMs) >= timeoutMs ) {
        debug(`pacing budget: ${Math.round(elapsedMs)}ms elapsed + ${Math.round(worstCaseStepMs)}ms worst-case step exceeds the ${timeoutMs}ms turn timeout — ending the turn cleanly.`);
        break;
      }
    }

    if ( plan.type === "move" || plan.type === "flee" ) {
      // Telegraph the maneuver like a player would
      announce(tokenDocument, plan.reason === "flee" ? "Falling back!"
        : plan.reason === "kite" ? "Keeping my distance!"
        : plan.reason === "stand" ? "Standing up!"
        : plan.reason === "pursue" ? `Hunting for ${plan.target.actor.name}!`
        : plan.reason === "withdraw" ? `Falling back to ${plan.target.actor.name}!`
        : `Moving in on ${plan.target.actor.name}!`);
      // Retreating creatures escape first so leaving engagement does not provoke
      // reactive strikes from the creatures they are fleeing. The precheck keeps
      // Crucible's expected refusal (escape is restraint-only) out of the turn and
      // the trace errors column entirely — 27 wasted "⚠ escape" turns in the live run.
      if ( (plan.reason === "kite") || (plan.reason === "flee") ) {
        const escape = compat.actions(actor)?.escape;
        if ( escape && !rejected.has("escape") && compat.isAffordable(escape, actor)
          && compat.canActorUseAction(actor, "escape") ) {
          const outcome = await executePlan(actor, {type: "filler", actionId: "escape"}, {tokenDocument});
          if ( abort?.aborted ) break;
          if ( outcome?.rejected ) rejected.add("escape");
          else actionsTaken++;
        }
      }
      const wasProne = compat.hasStatus(actor, "prone");
      // A routing actor whose flee budget is already spent has put its distance in —
      // zeroing the budget must also stop PROPOSING hops, or the flee plan hop-loops
      // to the ACTION_CAP maximizing its timeout exposure (live run). decide() emits
      // flee plans unconditionally for routing actors while a threat remains (the
      // routing branch never attacks), so the only way out is to stop the turn.
      if ( (plan.reason === "flee") && (budgetFeet <= 0) ) {
        debug("movement: flee budget spent — no further movement this turn.");
        break;
      } else {
        // Level transition: standing in the transition is enough — take it without
        // moving (the region's own confirm dialog is deliberately bypassed; the AI
        // applies the same document move the behavior applies after the prompt)
        if ( (plan.reason === "level") && plan.transition
          && compat.nearLevelTransition(tokenDocument, plan.transition) ) {
          announce(tokenDocument, "Taking the stairs!");
          const changed = await compat.changeLevel(tokenDocument, plan.transition.destinationLevelId);
          if ( abort?.aborted ) break;
          debug(`level transition → ${plan.transition.destinationLevelId}: ${changed ? "changed" : "failed"}`);
          if ( changed ) {
            actionsTaken++;
            await delay(getSetting(SETTINGS.TURN_DELAY));
            continue; // fresh decision on the new level — the target may now be reachable
          }
        }
        const result = await moveTowards(snap, plan, budgetFeet);
        if ( abort?.aborted ) break;
        // movement.js reports elevation change separately (planar `feet` stays planar);
        // read defensively so an older return shape still works
        const stepVerticalFt = Number(result?.verticalFt ?? 0);
        const absVertical = Number.isFinite(stepVerticalFt) ? Math.abs(stepVerticalFt) : 0;
        verticalMoved += Number.isFinite(stepVerticalFt) ? stepVerticalFt : 0;
        if ( (result.moved <= 0) && !(absVertical > 0) ) {
          debug(`movement produced no progress (${result.reason}); ending move phase.`);
          budgetFeet = 0; // stop proposing moves this turn, but attacks may still fire
          // Cornered rat (#9): a rout with nowhere to run turns and fights
          // instead of flee-looping into the defend filler
          if ( plan.reason === "flee" ) {
            cornered = true;
            announce(tokenDocument, "Cornered!");
          }
        } else {
          if ( result.moved > 0 ) {
            feetMoved += result.moved;
            budgetFeet -= result.moved;
          } else if ( absVertical > 0 ) {
            // Vertical-only progress still consumes movement budget so a clamped
            // climber/flyer cannot loop up to ACTION_CAP (#45)
            budgetFeet -= Math.max(1, Math.round(absVertical));
          }
          actionsTaken++;
          // A token hidden only by GM placement / False Appearance (no active
          // invisible/sneak/subtle-hide effect) reveals itself as soon as it moves
          if ( ((tokenDocument.hidden === true) || (combatant?.hidden === true))
            && !compat.isConcealed(actor, {moving: true}) ) {
            await compat.revealToken(tokenDocument, combatant);
          }
          // One retreat hop per turn: kiting stops to fight, fleeing has its distance —
          // running on hopped until the ACTION_CAP in the live run
          if ( (plan.reason === "kite") || (plan.reason === "flee") || (plan.reason === "withdraw") ) budgetFeet = 0;
          // The AI repositions physically via TokenDocument#move, bypassing the
          // system's move action — apply the stand-up that movement would grant
          if ( wasProne ) {
            await compat.removeStatus(actor, "prone");
            if ( plan.reason !== "stand" ) announce(tokenDocument, "Standing up!");
          }
        }
      }
    } else if ( plan.type === "filler" ) {
      announce(tokenDocument, plan.label ?? "Defending!");
      const outcome = await executePlan(actor, plan, {tokenDocument});
      if ( abort?.aborted ) break;
      actionsTaken++;
      if ( outcome?.rejected ) {
        rejected.add(plan.actionId);
        continue; // try the next filler / end the turn
      }
      // Record synchronized charge hold only once the defend filler succeeds (#23)
      if ( plan.chargeHold && memory ) {
        const key = compat.actorKey(actor);
        memory.chargeHolds ??= new Map();
        memory.chargeHolds.set(key, (memory.chargeHolds.get(key) ?? 0) + 1);
      }
      if ( plan.actionId === "defend" ) sayLine(tokenDocument, "defend", 0.35);
      if ( ((tokenDocument.hidden === true) || (combatant?.hidden === true))
        && !compat.isConcealed(actor) ) {
        await compat.revealToken(tokenDocument, combatant);
      }
      break; // filler ends the turn by definition
    } else {
      const before = compat.actionPoints(actor).value;
      if ( plan.target && !plan.isHeal ) {
        const selfKey = compat.actorKey(actor);
        const targetKey = compat.actorKey(plan.target.actor);
        recordTargetChoice(memory, selfKey, targetKey);
        recordLastTarget(memory, selfKey, targetKey);
        lastTargetName = plan.target.actor.name;
      }
      announce(tokenDocument, plan.target ? `${plan.label ?? plan.actionId} → ${plan.target.actor.name}!` : (plan.label ?? plan.actionId));
      const outcome = await executePlan(actor, plan, {tokenDocument});
      if ( abort?.aborted ) break;
      if ( outcome?.heldForConfirm ) break; // lethal blow held for the GM — end the turn here
      if ( outcome?.rejected ) {
        rejected.add(plan.actionId);
        continue; // try the next-best attack
      }
      actionsTaken++;
      // An ambusher that launches an offensive attack (or acts without concealment)
      // reveals its token and combatant entry on the canvas
      if ( ((tokenDocument.hidden === true) || (combatant?.hidden === true))
        && (plan.target || !compat.isConcealed(actor)) ) {
        await compat.revealToken(tokenDocument, combatant);
        if ( abort?.aborted ) break;
      }
      // A self-buff counts as spent only once it actually went through
      if ( plan.actionId.startsWith("spell.") ) memory?.buffsUsed?.add(`${compat.actorKey(actor)}:${plan.actionId}`);
      if ( plan.isHeal ) sayLine(tokenDocument, "heal", 0.5);
      // One search per turn at a last-known position — then the filler defends
      if ( plan.actionId === "search" ) searchedThisTurn = true;
      // Skirmisher strike-and-fade: hit, then step out of engagement before the
      // enemy can answer. No `escape` preamble — Crucible's escape is
      // restraint-only (always refused here), and the AI's physical
      // TokenDocument#move never provokes reactive strikes anyway (0.18.2). The
      // fade is charged against the movement budget actually left this turn.
      if ( (b0?.profile?.id === "skirmisher") && plan.target && !plan.isHeal && !plan.isSummon && (budgetFeet > 0) ) {
        const targetToken = plan.target.tokenDocument ?? compat.getToken(plan.target.actor);
        const targetDoc = targetToken?.document ?? targetToken;
        // Crucible engagement is 1 grid unit edge-to-edge, NOT movement.engagement (#18)
        const engagementFt = compat.engagementReachFeet();
        const edgeDist = targetDoc
          ? compat.edgeDistanceFeet(compat.distanceFeet(tokenDocument, targetDoc), tokenDocument, targetDoc)
          : Infinity;
        const stillEngaged = edgeDist <= engagementFt;
        if ( stillEngaged ) {
          announce(tokenDocument, "Strike and fade!");
          // prefersRanged routes moveTowards to the standoff (retreat) goal; the
          // old `prefersRanged: false` picked the ENGAGE goal, so an adjacent
          // skirmisher had nowhere closer to go and the fade never moved
          const step = await moveTowards(snap, {
            type: "move",
            target: plan.target,
            profile: {...b0.profile, standoffPct: 0.8, prefersRanged: true},
            reason: "kite",
            desiredRange: Math.max(engagementFt * 2, 5)
          }, budgetFeet);
          verticalMoved += Number(step?.verticalFt ?? 0);
          if ( step?.moved > 0 ) {
            feetMoved += step.moved;
            // One retreat hop per turn (same rule as kite/flee): with budget
            // left, the next decision step walked straight back into reach
            budgetFeet = 0;
            actionsTaken++;
          }
        }
      }
      // Post-attack cover (#34): artillery with remaining movement after its
      // final hostile attack steps behind a nearby sight-blocking wall if one exists
      if ( (b0?.profile?.id === "artillery") && plan.target && !plan.isHeal && !plan.isSummon
        && compat.isHostileTowards(actor, plan.target.actor) && !compat.isDead(plan.target.actor)
        && (budgetFeet > 0) && (compat.actionPoints(actor).value <= 0) ) {
        const threatDoc = plan.target.tokenDocument ?? compat.getTokenDocument(plan.target.actor);
        const threats = compat.regionThreats();
        const avoid = threats.length
          ? (cell) => compat.pointInRegionThreats(threats, {
            x: (cell.col + 0.5) * compat.gridInfo().size,
            y: (cell.row + 0.5) * compat.gridInfo().size
          })
          : null;
        const cover = threatDoc ? coverCell(snap.selfCell, threatDoc, tokenDocument, budgetFeet, avoid) : null;
        if ( cover ) {
          announce(tokenDocument, "Taking cover!");
          const step = await moveTowards(snap, {
            type: "move",
            target: plan.target,
            profile: b0.profile,
            reason: "cover",
            desiredRange: 0,
            goalCell: cover
          }, budgetFeet);
          verticalMoved += Number(step?.verticalFt ?? 0);
          if ( step?.moved > 0 ) {
            feetMoved += step.moved;
            budgetFeet = 0;
            actionsTaken++;
          }
        }
      }
      // Kill callout
      if ( plan.target?.actor && compat.isDead(plan.target.actor) ) sayLine(tokenDocument, "kill", 0.6);
      const after = compat.actionPoints(actor).value;
      if ( after >= before ) {
        warn(game.i18n.format("NOTIFY.ApNotSpent", {action: plan.actionId, name: actor.name}));
        break; // never loop on an action that does not consume resources
      }
    }
    if ( abort?.aborted ) break;
    await delay(getSetting(SETTINGS.TURN_DELAY));
  }

  // Abandoned by the timeout: the tracker already emitted the timedOut stall row —
  // the zombie must not add a second (duplicate) row for the same logical turn
  if ( abort?.aborted ) {
    debug(`turn for ${actor.name} was abandoned by the timeout — skipping its trace row.`);
    return;
  }

  // Trace row + morale-flavored exit line
  const moraleState = stateFor(actor, combat);
  recordTrace({
    combatId: combat?.id ?? combatant?.combat?.id ?? null,
    round: capturedRound,
    turn: capturedTurn,
    actorId: actor.id,
    actor: actor.name,
    disposition: moraleState?.disposition ?? null,
    target: lastTargetName,
    actions: actionsTaken,
    feet: feetMoved,
    verticalFt: verticalMoved,
    errors: rejected.size ? [...rejected].join("+") : ""
  });

  // Focus bookkeeping: a designated target that went down releases the focus
  const focus = getFocus(combat);
  if ( focus ) {
    const focusActor = canvas?.tokens?.get?.(focus.tokenId)?.actor;
    if ( focusActor && (compat.isDead(focusActor) || compat.isIncapacitated(focusActor)) ) {
      await clearFocus(combat);
      compat.whisperGM(game.i18n.format("NOTIFY.FocusCleared", {name: focusActor.name}));
    }
  }
  if ( moraleState?.disposition === DISPOSITIONS.ROUTING ) sayLine(tokenDocument, "rout", 0.7);
  else if ( moraleState?.disposition === DISPOSITIONS.WAVERING ) sayLine(tokenDocument, "waver", 0.5);

  if ( getSetting(SETTINGS.ANNOUNCE) && actionsTaken ) {
    compat.whisperGM(game.i18n.format("NOTIFY.TurnEnd", {name: actor.name, actions: actionsTaken, feet: feetMoved}));
  }
}
