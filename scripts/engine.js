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
import {moveTowards} from "./movement.js";
import {stateFor, DISPOSITIONS} from "./morale.js";
import {resolveArchetype} from "./archetypes.js";
import {getMemory, recordTargetChoice, recordLastTarget, noteSightings} from "./memory.js";
import {captureBlockState} from "./snapshot.js";
import {recordTurn as recordTrace} from "./trace.js";
import {newTurn as newDialogueTurn, say as sayLine, announce} from "./dialogue.js";
import {getFocus, clearFocus} from "./focus.js";
import {delay} from "./utils.js";

/** Serialized combat-boundary work: every hook handler queues here. */
let _boundaryChain = Promise.resolve();

/** Duplicate-execution locks keyed by combat:combatant:round:turn. */
const _activeTurns = new Set();

/** Consecutive dead/incapacitated auto-skips, reset whenever a turn actually runs. */
let _autoSkips = 0;
const MAX_AUTO_SKIPS = 20;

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
  Hooks.on("deleteCombat", () => _activeTurns.clear());
}

function _enqueue(label, fn) {
  _boundaryChain = _boundaryChain
    .then(fn)
    .catch(err => error(`boundary work "${label}" failed:`, err));
  return _boundaryChain;
}

/**
 * GM override: play the current combatant's turn right now, regardless of its
 * opt-in flag (keybinding / panel action). Skips only active-player owners.
 * @returns {Promise<void>}
 */
export async function forceAutomateCurrentTurn() {
  if ( !game.user.isGM ) return;
  const combat = game.combat;
  if ( combat?.started !== true ) return;
  const combatant = combat.combatant;
  const actor = combatant?.actor;
  if ( !actor ) return;
  if ( (combatant.players ?? []).some(u => u.active) ) {
    ui.notifications.warn(game.i18n.format("NOTIFY.ActiveOwner", {name: actor.name}));
    return;
  }
  captureBlockState(combat);
  await runTurn(actor, combatant);
}

/* -------------------------------------------- */
/*  Turn gating                                 */
/* -------------------------------------------- */

async function maybeAutomateTurn(combat, source) {
  debug(`trigger ${source}: combatant=${combat?.combatant?.name ?? "none"} enabled=${getSetting(SETTINGS.ENABLE)} paused=${game.paused}`);
  if ( !getSetting(SETTINGS.ENABLE) ) return;
  if ( !game.user.isGM || game.paused ) return;

  const combatant = combat?.combatant;
  const actor = combatant?.actor;
  if ( !actor || !combat?.started ) return;

  if ( !isOptedIn(actor) ) { _autoSkips = 0; return; } // a live (non-corpse) turn resets the skip streak
  // Group actors are managed through their member combatants — automating the group
  // document itself is not supported (yet)
  if ( actor.type === "group" ) {
    debug(`${actor.name} is a group actor; group automation is not supported yet.`);
    return;
  }

  // Never take over a combatant while an owning player is actively connected —
  // ownership alone is not enough to skip (absent players' characters can be automated)
  const activeOwners = (combatant.players ?? []).filter(u => u.active);
  if ( activeOwners.length ) {
    debug(`${actor.name} has an active player owner; skipping.`);
    return;
  }
  if ( compat.isIncapacitated(actor) || compat.isDead(actor) ) {
    // A corpse holding the tracker stalls the whole chain — the early return used
    // to dead-end the fight silently. With auto-cycle on, advance past it; the
    // consecutive-skip cap keeps an all-dead tracker from spinning forever.
    debug(`${actor.name} is incapacitated/dead; skipping their turn.`);
    if ( getSetting(SETTINGS.AUTOCYCLE) && combat.started && !game.paused ) {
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

  const lock = `${combat.id}:${combatant.id}:${combat.round}:${combat.turn}`;
  if ( _activeTurns.has(lock) ) {
    debug(`turn already executing for ${actor.name}; skipping duplicate trigger (${source}).`);
    return;
  }
  _activeTurns.add(lock);

  if ( getSetting(SETTINGS.ANNOUNCE) ) {
    compat.whisperGM(game.i18n.format("NOTIFY.TurnStart", {name: actor.name}));
  }

  const started = performance.now();
  try {
    // Safety snapshot: taken before the first automated turn of this combat
    captureBlockState(combat);
    const timeoutMs = getSetting(SETTINGS.TURN_TIMEOUT);
    await Promise.race([
      runTurn(actor, combatant, combat),
      new Promise((_, reject) => setTimeout(() => reject(new Error("TURN_TIMEOUT")), timeoutMs))
    ]);
    if ( getSetting(SETTINGS.ANNOUNCE) ) {
      const seconds = ((performance.now() - started) / 1000).toFixed(1);
      compat.whisperGM(`${actor.name}: automated turn finished in ${seconds}s.`);
    }
    // Optional hands-off mode: advance to the next combatant automatically
    if ( getSetting(SETTINGS.AUTOCYCLE) && combat?.started && !game.paused ) {
      await delay(getSetting(SETTINGS.TURN_DELAY));
      await combat.nextTurn();
    }
  } catch (err) {
    if ( err.message === "TURN_TIMEOUT" ) {
      warn(`turn for ${actor.name} timed out`);
      ui.notifications.warn(game.i18n.format("NOTIFY.TurnTimeout", {name: actor.name}));
    } else {
      error(`turn for ${actor.name} failed:`, err);
      ui.notifications.error(game.i18n.format("NOTIFY.TurnError", {name: actor.name, message: err.message}));
      if ( getSetting(SETTINGS.PAUSE_ON_ERROR) ) {
        log("pausing game after automated turn error");
        await game.togglePause(true);
      }
    }
  } finally {
    _activeTurns.delete(lock);
  }
}

/* -------------------------------------------- */
/*  Turn execution                              */
/* -------------------------------------------- */

/**
 * Play one actor's turn: while Action Points remain, decide and execute one step
 * at a time, re-reading the battlefield after each action.
 */
async function runTurn(actor, combatant, combat = game.combat) {
  const tokenDocument = compat.getTokenDocument(actor) ?? combatant?.token ?? null;
  if ( !tokenDocument ) {
    ui.notifications.warn(game.i18n.format("NOTIFY.NoToken", {name: actor.name}));
    return;
  }

  newDialogueTurn();
  if ( !getSetting(SETTINGS.INTENT) ) sayLine(tokenDocument, "engage", 0.5);

  let budgetFeet = compat.turnMovementFeet(actor);
  let actionsTaken = 0;
  let feetMoved = 0;
  let lastTargetName = null;
  let searchedThisTurn = false;
  const rejected = new Set(); // actions the system refused this turn — try something else

  for ( let step = 0; step < maxStepsPerTurn(); step++ ) {
    if ( game.paused ) break;
    if ( compat.isDead(actor) || compat.isIncapacitated(actor) ) break;
    if ( compat.actionPoints(actor).value <= 0 ) break;

    const snap = snapshot(actor);
    if ( !snap ) break;

    const moraleState = stateFor(actor);
    const b0 = {profile: resolveArchetype(actor)};
    const memory = getMemory(combat ?? game.combat);
    // Every visible enemy pins its position in the shared last-known store —
    // this is what hidden-target pursuit hunts from when sight breaks later
    noteSightings(memory, actor, snap.enemies, combat?.round ?? 0);
    const plan = decide(actor, snap, {budgetFeet, rejected, morale: moraleState, memory, focus: getFocus(combat), searched: searchedThisTurn});
    if ( !plan ) break;

    if ( plan.type === "move" || plan.type === "flee" ) {
      // Telegraph the maneuver like a player would
      announce(tokenDocument, plan.reason === "flee" ? "Falling back!"
        : plan.reason === "kite" ? "Keeping my distance!"
        : plan.reason === "stand" ? "Standing up!"
        : plan.reason === "pursue" ? `Hunting for ${plan.target.actor.name}!`
        : `Moving in on ${plan.target.actor.name}!`);
      // Retreating creatures escape first so leaving engagement does not provoke
      // reactive strikes from the creatures they are fleeing
      if ( (plan.reason === "kite") || (plan.reason === "flee") ) {
        const escape = compat.actions(actor)?.escape;
        if ( escape && !rejected.has("escape") && compat.isAffordable(escape, actor) ) {
          const outcome = await executePlan(actor, {type: "filler", actionId: "escape"}, {tokenDocument});
          if ( outcome?.rejected ) rejected.add("escape");
          else actionsTaken++;
        }
      }
      const wasProne = compat.hasStatus(actor, "prone");
      // Level transition: standing in the transition is enough — take it without
      // moving (the region's own confirm dialog is deliberately bypassed; the AI
      // applies the same document move the behavior applies after the prompt)
      if ( (plan.reason === "level") && plan.transition
        && compat.nearLevelTransition(tokenDocument, plan.transition) ) {
        announce(tokenDocument, "Taking the stairs!");
        const changed = await compat.changeLevel(tokenDocument, plan.transition.destinationLevelId);
        debug(`level transition → ${plan.transition.destinationLevelId}: ${changed ? "changed" : "failed"}`);
        if ( changed ) {
          actionsTaken++;
          await delay(getSetting(SETTINGS.TURN_DELAY));
          continue; // fresh decision on the new level — the target may now be reachable
        }
      }
      const result = await moveTowards(snap, plan, budgetFeet);
      if ( result.moved <= 0 ) {
        debug(`movement produced no progress (${result.reason}); ending move phase.`);
        budgetFeet = 0; // stop proposing moves this turn, but attacks may still fire
      } else {
        feetMoved += result.moved;
        budgetFeet -= result.moved;
        actionsTaken++;
        if ( plan.reason === "kite" ) budgetFeet = 0; // one retreat per turn, then fight
        // The AI repositions physically via TokenDocument#move, bypassing the
        // system's move action — apply the stand-up that movement would grant
        if ( wasProne ) {
          await compat.removeStatus(actor, "prone");
          if ( plan.reason !== "stand" ) announce(tokenDocument, "Standing up!");
        }
      }
    } else if ( plan.type === "filler" ) {
      announce(tokenDocument, plan.label ?? "Defending!");
      const outcome = await executePlan(actor, plan, {tokenDocument});
      actionsTaken++;
      if ( outcome?.rejected ) {
        rejected.add(plan.actionId);
        continue; // try the next filler / end the turn
      }
      break; // filler ends the turn by definition
    } else {
      const before = compat.actionPoints(actor).value;
      if ( plan.target ) {
        recordTargetChoice(memory, actor.id, plan.target.actor.id);
        recordLastTarget(memory, actor.id, plan.target.actor.id);
        lastTargetName = plan.target.actor.name;
      }
      announce(tokenDocument, plan.target ? `${plan.label ?? plan.actionId} → ${plan.target.actor.name}!` : (plan.label ?? plan.actionId));
      const outcome = await executePlan(actor, plan, {tokenDocument});
      if ( outcome?.heldForConfirm ) break; // lethal blow held for the GM — end the turn here
      if ( outcome?.rejected ) {
        rejected.add(plan.actionId);
        continue; // try the next-best attack
      }
      actionsTaken++;
      // A self-buff counts as spent only once it actually went through
      if ( plan.actionId.startsWith("spell.") ) memory?.buffsUsed?.add(`${actor.id}:${plan.actionId}`);
      // One search per turn at a last-known position — then the filler defends
      if ( plan.actionId === "search" ) searchedThisTurn = true;
      // Skirmisher strike-and-fade: hit, then Escape + step out of engagement
      // before the enemy can answer, if Action Points remain
      if ( (b0?.profile?.id === "skirmisher") && (compat.actionPoints(actor).value >= 2) && plan.target ) {
        const escape = compat.actions(actor)?.escape;
        const stillEngaged = plan.target.actor.getActiveTokens(true, true)[0]
          ? (compat.distanceFeet(tokenDocument, plan.target.actor.getActiveTokens(true, true)[0]?.document ?? plan.target.actor.getActiveTokens(true, true)[0]) <= (actor.system?.movement?.engagement ?? 5))
          : false;
        if ( escape && !rejected.has("escape") && compat.isAffordable(escape, actor) && stillEngaged ) {
          announce(tokenDocument, "Strike and fade!");
          const fade = await executePlan(actor, {type: "filler", actionId: "escape"}, {tokenDocument});
          if ( !fade?.rejected ) {
            actionsTaken++;
            const step = await moveTowards(snap, {
              type: "move",
              target: plan.target,
              profile: {...b0.profile, standoffPct: 0.8, prefersRanged: false},
              reason: "kite",
              desiredRange: (actor.system?.movement?.engagement ?? 5) * 2
            }, Math.max(compat.turnMovementFeet(actor) - Math.round(compat.distanceFeet(tokenDocument, plan.target.actor.getActiveTokens(true, true)[0]?.document ?? tokenDocument)), 0) || 10);
            if ( step.moved > 0 ) { feetMoved += step.moved; actionsTaken++; }
          } else {
            rejected.add("escape");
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
    await delay(getSetting(SETTINGS.TURN_DELAY));
  }

  // Trace row + morale-flavored exit line
  const moraleState = stateFor(actor);
  recordTrace({
    combatId: combatant?.combat?.id ?? game.combat?.id ?? null,
    round: game.combat?.round ?? null,
    actorId: actor.id,
    actor: actor.name,
    disposition: moraleState?.disposition ?? null,
    target: lastTargetName,
    actions: actionsTaken,
    feet: feetMoved,
    errors: rejected.size ? [...rejected].join("+") : ""
  });

  // Focus bookkeeping: a designated target that went down releases the focus
  const focus = getFocus(combat);
  if ( focus ) {
    const focusActor = canvas.tokens.get(focus.tokenId)?.actor;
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
