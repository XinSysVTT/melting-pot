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
let _warnedAutoConfirm = false;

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
  const pending = compat.latestActionMessage(actor); // actor-scoped only — a global scan could confirm another combatant's action mid-race
  if ( !pending && !_warnedAutoConfirm ) {
    let autoConfirm = null;
    try { autoConfirm = game.settings?.get?.("crucible", "autoConfirm"); } catch { /* setting absent in tests */ }
    const guardMode = getSetting(SETTINGS.LETHAL_GUARD);
    if ( (autoConfirm === 2) && (guardMode !== "off") && (guardMode !== false) ) {
      _warnedAutoConfirm = true;
      compat.whisperGM("Melting Pot: Crucible's 'Auto-Confirm Actions' is set to All Actions, which confirms attacks before the Lethal Blow Guard can hold them.");
    }
  }
  if ( pending ) {
    // Lethal-blow guard: a blow that would drop the target to 0 health is left for
    // the GM to confirm by hand (so nothing dies without a human decision).
    // Mode: "both" = all targets, "friendlies" = only friendly/neutral targets,
    // "hostiles" = only hostile targets, "off" = never hold.
    if ( plan.target && isLethalBlow(pending, plan.target) ) {
      const guardMode = getSetting(SETTINGS.LETHAL_GUARD);
      const targetDisp = plan.target.actor?.getDisposition?.()
        ?? plan.target.actor?.prototypeToken?.disposition
        ?? CONST.TOKEN_DISPOSITIONS.NEUTRAL;
      const isHostile = targetDisp === CONST.TOKEN_DISPOSITIONS.HOSTILE;
      const shouldGuard = (guardMode === "both")
        || (guardMode === "friendlies" && !isHostile)
        || (guardMode === "hostiles" && isHostile)
        || (guardMode === true); // legacy boolean true → guard everything
      if ( shouldGuard ) {
        compat.whisperGM(game.i18n.format("NOTIFY.LethalBlow", {actor: actor.name, target: plan.target.actor.name}));
        if ( getSetting(SETTINGS.PAUSE_ON_ERROR) ) await game.togglePause(true);
        return {rejected: false, heldForConfirm: true};
      }
    }
    debug("executor: confirming message", pending.id);
    await compat.confirmActionMessage(pending);
  }
  return {rejected: false};
}

/** Would the pending action's damage kill the target, per Crucible reserve rules?
 *  Standard actors: damage >= remaining health. Reserve-pool actors (heroes,
 *  Important adversaries): damage eats health first, then overflows into wounds —
 *  the blow is lethal only if it would push wounds to their maximum. Verified
 *  message shape: Crucible AttackRolls carry resolved damage at data.damage.total.
 *  Exported for unit tests. */
export function isLethalBlow(message, target) {
  const actor = target?.actor;
  if ( !actor ) return false;
  const res = actor.resources ?? {};
  const rolls = message.rolls ?? [];
  const targetKeys = new Set([actor.uuid, actor.id, target?.tokenDocument?.id, target?.tokenDocument?.uuid].filter(Boolean));
  // Crucible 0.11.3 AttackRoll stores `roll.data.target` as a UUID string (#39)
  const rollTarget = (r) => {
    const t = r?.data?.target;
    if ( typeof t === "string" ) return t || null;
    return r?.data?.targetUuid ?? r?.data?.targetId ?? t?.uuid ?? t?.id ?? r?.options?.target ?? null;
  };
  const targetScoped = rolls.some(r => rollTarget(r) != null);
  const actionFlag = message?.flags?.crucible?.action;
  const msgTargets = message?.flags?.crucible?.targets ?? actionFlag?.targets ?? [];
  const isMultiTargetAoe = !targetScoped && (rolls.length > 1)
    && (compat.isRegionAction(actionFlag) || (msgTargets.length > 1));
  let healthDamage = 0;
  let woundsDamage = 0;
  let sawDamageRecord = false;
  for ( const roll of rolls ) {
    const record = roll?.data?.damage;
    if ( !record || !Number.isFinite(record.total) ) continue;
    // Skip healing/restoration and non-vital (e.g. morale/madness) damage records (#39).
    // Crucible 0.11.3 `severe` attacks target `resource: "wounds"` directly on reserve actors.
    if ( record.restoration === true ) continue;
    const resType = record.resource ?? "health";
    if ( (resType !== "health") && (resType !== "wounds") ) continue;
    if ( targetScoped ) {
      const rt = rollTarget(roll);
      if ( !rt || !targetKeys.has(rt) ) continue;
      sawDamageRecord = true;
      if ( resType === "wounds" ) woundsDamage += record.total;
      else healthDamage += record.total;
    } else if ( isMultiTargetAoe ) {
      // Multi-target AOE rolls without per-roll target ids: compare the worst
      // single roll rather than summing every victim's damage onto one target (#27)
      sawDamageRecord = true;
      if ( resType === "wounds" ) woundsDamage = Math.max(woundsDamage, record.total);
      else healthDamage = Math.max(healthDamage, record.total);
    } else {
      sawDamageRecord = true;
      if ( resType === "wounds" ) woundsDamage += record.total;
      else healthDamage += record.total;
    }
  }
  if ( !sawDamageRecord ) return false; // no damage computed — nothing to judge

  const reserve = actor.system?.usesReserveResources === true;
  if ( reserve ) {
    // Health is eaten first, overflow lands in wounds; direct `wounds` damage (e.g. `severe`)
    // hits wounds immediately. Death = wounds maxed.
    const healthLeft = ((res.health?.max ?? 0) > 0) ? (res.health.value ?? 0) : 0;
    const woundsRoom = ((res.wounds?.max ?? 0) > 0) ? (res.wounds.max - res.wounds.value) : Number.POSITIVE_INFINITY;
    const healthOverflow = Math.max(0, healthDamage - healthLeft);
    return (woundsDamage + healthOverflow) >= woundsRoom;
  }
  if ( !((res.health?.max ?? 0) > 0) ) return false;
  return healthDamage >= (res.health.value ?? 0);
}
