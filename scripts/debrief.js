/**
 * Melting Pot — post-combat debrief.
 *
 * Watches damage dealt by automated combatants and deaths; when the combat ends,
 * whispers the GM a short summary: damage MVP, downs, rounds survived.
 * Damage attribution is shared with the memory module (attribution.js).
 */
import {MODULE_ID, getSetting, SETTINGS} from "./settings.js";
import * as compat from "./compat.js";
import {onPoolLoss} from "./attribution.js";
import {log} from "./logger.js";

let ledger = {combatId: null, damageDealt: new Map(), kills: []};

function currentLedger() {
  const id = game.combat?.id ?? null;
  if ( ledger.combatId !== id ) {
    ledger = {combatId: id, damageDealt: new Map(), kills: []};
  }
  return ledger;
}

function isActiveGM() {
  if ( !game.user?.isGM ) return false;
  const activeGM = game.users?.activeGM;
  return activeGM ? activeGM.isSelf === true : true;
}

function escapeHTML(value) {
  const s = String(value ?? "");
  if ( typeof globalThis.foundry?.utils?.escapeHTML === "function" ) {
    return globalThis.foundry.utils.escapeHTML(s);
  }
  return s.replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  })[ch]);
}

export function registerDebriefHooks() {
  Hooks.on("combatStart", (combat) => {
    if ( !isActiveGM() || !combat?.id ) return;
    ledger = {combatId: combat.id, damageDealt: new Map(), kills: []};
  });
  onPoolLoss((actor, lost, attacker) => {
    if ( !isActiveGM() ) return;
    _track(actor, lost, attacker);
  });
  Hooks.on("deleteCombat", (combat) => {
    if ( !isActiveGM() ) return;
    if ( combat?.id && ledger.combatId && (ledger.combatId !== combat.id) ) return;
    if ( !ledger.combatId && !combat?.started ) return;
    const snapshot = ledger;
    ledger = {combatId: null, damageDealt: new Map(), kills: []};
    if ( getSetting(SETTINGS.DEBRIEF) ) {
      _whisperDebrief(combat, snapshot).catch(err =>
        console.warn("[melting-pot] debrief whisper failed:", err));
    }
  });
}

/** Record damage dealt and downs for the debrief. */
function _track(actor, lost, attacker) {
  const book = currentLedger();
  if ( lost > 0 && attacker ) {
    const aKey = compat.actorKey(attacker);
    const dealt = book.damageDealt.get(aKey) ?? {name: attacker.name, total: 0};
    dealt.total += lost;
    book.damageDealt.set(aKey, dealt);
  }
  const vKey = compat.actorKey(actor);
  if ( compat.isDead(actor) && !book.kills.some(k => k.id === vKey) ) {
    book.kills.push({id: vKey, name: actor.name});
  }
}

async function _whisperDebrief(combat, book = ledger) {
  const automated = [...book.damageDealt.values()].sort((a, b) => b.total - a.total);
  const lines = [];
  if ( automated.length ) {
    const [mvp] = automated;
    lines.push(`🏆 Damage MVP: <b>${escapeHTML(mvp.name)}</b> — ${mvp.total} damage dealt.`);
    lines.push(automated.slice(1, 4).map(e => `${escapeHTML(e.name)}: ${e.total}`).join(" · ") || "");
  } else {
    lines.push("No automated damage was dealt.");
  }
  if ( book.kills.length ) lines.push(`☠ Down at combat end: ${book.kills.map(k => escapeHTML(k.name)).join(", ")}.`);
  lines.push(`Rounds: ${combat?.round ?? "?"}.`);
  const content = `<p><b>Melting Pot — combat debrief</b></p>` + lines.filter(Boolean).map(l => `<p>${l}</p>`).join("");
  const gmIds = game.users.filter(u => u.isGM).map(u => u.id);
  if ( gmIds.length ) await ChatMessage.create({content, whisper: gmIds, speaker: {alias: "Melting Pot"}});
  log("debrief posted");
}
