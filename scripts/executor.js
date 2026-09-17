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
  return result instanceof Object;
}
