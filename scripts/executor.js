/**
 * Melting Pot — action execution.
 * Executes decided plans through the Crucible action workflow (no dialogs).
 */
import * as compat from "./compat.js";
import {getSetting, SETTINGS} from "./settings.js";
import {debug} from "./logger.js";

/**
 * Execute an attack or filler plan.
 * @param {CrucibleActor} actor
 * @param {object} plan      decision plan ({type: "attack"|"filler", actionId, target?})
 * @param {object} context   {tokenDocument}
 * @returns {Promise<boolean>} true when the action produced a chat message (i.e. it ran)
 */
export async function executePlan(actor, plan, {tokenDocument} = {}) {
  const forcedTargets = plan.target ? [plan.target.actor] : [];
  debug("executor:", plan.type, plan.actionId, "→", forcedTargets.map(t => t.name).join(", ") || "(no target)");
  const result = await compat.useAction(actor, plan.actionId, {tokenDocument, forcedTargets});

  // use() resolves null when the system rejected the action (unmet requirements, no hands, ...)
  if ( result === null || result === undefined ) {
    debug("executor: action rejected by the system");
    return {rejected: true};
  }

  // Crucible applies costs/effects on message confirmation — confirm what we just created
  const pending = compat.latestActionMessage(actor) ?? compat.pendingActionMessage();
  if ( pending ) {
    // Lethal-blow guard: a blow that would drop the target to 0 health is left for
    // the GM to confirm by hand (so nothing dies without a human decision)
    if ( plan.target && getSetting(SETTINGS.LETHAL_GUARD) && _isLethal(pending, plan.target) ) {
      compat.whisperGM(game.i18n.format("NOTIFY.LethalBlow", {actor: actor.name, target: plan.target.actor.name}));
      if ( getSetting(SETTINGS.PAUSE_ON_ERROR) ) await game.togglePause(true);
      return {rejected: false, heldForConfirm: true};
    }
    debug("executor: confirming message", pending.id);
    await compat.confirmActionMessage(pending);
  }
  return {rejected: false};
}

/** Does any roll on the pending action message deal at least the target's remaining health? */
function _isLethal(message, target) {
  const health = target.actor?.resources?.health;
  if ( !health || !(health.max > 0) ) return false; // reserve-pool actors are not health-lethal
  const rolls = message.rolls ?? [];
  return rolls.some(r => Number.isFinite(r?.total) && (r.total >= health.value));
}
