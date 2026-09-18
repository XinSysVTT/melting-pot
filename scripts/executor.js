/**
 * Melting Pot — action execution.
 * Executes decided plans through the Crucible action workflow (no dialogs).
 */
import * as compat from "./compat.js";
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
    debug("executor: confirming message", pending.id);
    await compat.confirmActionMessage(pending);
  }
  return {rejected: false};
}
