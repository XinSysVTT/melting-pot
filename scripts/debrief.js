/**
 * Melting Pot — post-combat debrief.
 *
 * Watches damage dealt by automated combatants and deaths; when the combat ends,
 * whispers the GM a short summary: damage MVP, downs, rounds survived.
 * Damage attribution is shared with the memory module (attribution.js).
 */
import {MODULE_ID, getSetting, SETTINGS} from "./settings.js";
import * as compat from "./compat.js";
import {takePoolLoss, attackerForLoss} from "./attribution.js";
import {log} from "./logger.js";

let ledger = {combatId: null, damageDealt: new Map(), kills: []};

function currentLedger() {
  const id = game.combat?.id ?? null;
  if ( ledger.combatId !== id ) {
    ledger = {combatId: id, damageDealt: new Map(), kills: []};
  }
  return ledger;
}

export function registerDebriefHooks() {
  Hooks.on("updateActor", (actor, change) => {
    if ( !change?.system?.resources || !game.combat?.started ) return;
    _track(actor);
  });
  Hooks.on("deleteCombat", (combat) => {
    if ( getSetting(SETTINGS.DEBRIEF) ) _whisperDebrief(combat);
    ledger = {combatId: null, damageDealt: new Map(), kills: []};
  });
}

/** Track a combatant's health; attribute losses to the most recent hostile actor. */
function _track(actor) {
  const book = currentLedger();
  const pool = actor.resources?.health;
  const lost = takePoolLoss(actor, pool);
  if ( lost > 0 ) {
    const attacker = attackerForLoss(actor, lost);
    if ( attacker ) {
      const dealt = book.damageDealt.get(attacker.id) ?? {name: attacker.name, total: 0};
      dealt.total += lost;
      book.damageDealt.set(attacker.id, dealt);
    }
  }
  if ( compat.isDead(actor) && !book.kills.some(k => k.id === actor.id) ) {
    book.kills.push({id: actor.id, name: actor.name});
  }
}

async function _whisperDebrief(combat) {
  const book = ledger;
  const automated = [...book.damageDealt.values()].sort((a, b) => b.total - a.total);
  const lines = [];
  if ( automated.length ) {
    const [mvp] = automated;
    lines.push(`🏆 Damage MVP: <b>${mvp.name}</b> — ${mvp.total} damage dealt.`);
    lines.push(automated.slice(1, 4).map(e => `${e.name}: ${e.total}`).join(" · ") || "");
  } else {
    lines.push("No automated damage was dealt.");
  }
  if ( book.kills.length ) lines.push(`☠ Down at combat end: ${book.kills.map(k => k.name).join(", ")}.`);
  lines.push(`Rounds: ${combat?.round ?? "?"}.`);
  const content = `<p><b>Melting Pot — combat debrief</b></p>` + lines.filter(Boolean).map(l => `<p>${l}</p>`).join("");
  const gmIds = game.users.filter(u => u.isGM).map(u => u.id);
  if ( gmIds.length ) await ChatMessage.create({content, whisper: gmIds, speaker: {alias: "Melting Pot"}});
  log("debrief posted");
}
