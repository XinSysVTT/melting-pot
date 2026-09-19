/**
 * Melting Pot — post-combat debrief.
 *
 * Watches damage dealt by automated combatants and deaths; when the combat ends,
 * whispers the GM a short summary: damage MVP, kills, rounds survived.
 * Self-contained accumulators so hook ordering with the memory module doesn't matter.
 */
import {MODULE_ID, getSetting, SETTINGS} from "./settings.js";
import * as compat from "./compat.js";
import {log, debug} from "./logger.js";

let ledger = {combatId: null, damageDealt: new Map(), kills: [], lastHealth: new Map()};

function currentLedger() {
  const id = game.combat?.id ?? null;
  if ( ledger.combatId !== id ) {
    ledger = {combatId: id, damageDealt: new Map(), kills: [], lastHealth: new Map()};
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
    ledger = {combatId: null, damageDealt: new Map(), kills: [], lastHealth: new Map()};
  });
}

async function _track(actor) {
  const book = currentLedger();
  const res = actor.resources;
  if ( !res?.health ) return;
  const key = actor.id;
  const previous = book.lastHealth.get(key);
  book.lastHealth.set(key, {value: res.health.value, max: res.health.max});
  if ( !previous ) return;
  const lost = previous.value - res.health.value;
  if ( lost > 0 ) {
    // Attribute to the most recent hostile action message's speaker
    const attacker = _recentHostileAttacker(actor);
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

function _recentHostileAttacker(victim) {
  const cutoff = Date.now() - 12000;
  for ( const message of [...game.messages].reverse() ) {
    const timestamp = message.timestamp ?? message?._source?.timestamp ?? 0;
    if ( timestamp < cutoff ) break;
    if ( !message.flags?.crucible?.action ) continue;
    const attackerId = message.speaker?.actor;
    const attacker = attackerId ? game.actors.get(attackerId) : null;
    if ( !attacker || (attacker === victim) ) continue;
    if ( compat.isHostileTowards(attacker, victim) ) return attacker;
  }
  return null;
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
