/**
 * Melting Pot — combat dialogue.
 *
 * Opted-in combatants occasionally bark short combat lines as speech bubbles
 * (core Foundry bubbles — no third-party module required). One line max per turn,
 * gated by a frequency setting and a per-combat cooldown so it never spams.
 */
import {MODULE_ID, getSetting, SETTINGS} from "./settings.js";
import {debug} from "./logger.js";

/** Phrases by context. Deliberately generic — the GM's world supplies the flavor. */
const PHRASES = {
  engage: ["You're mine!", "Come here!", "For glory!", "Get them!", "Now you fall!", "I've got you now!"],
  hurt: ["Argh!", "I'm bleeding!", "That one hurt!", "Not like this!", "I can still fight!"],
  kill: ["And stay down!", "One less!", "Too easy!"],
  rout: ["Run! RUN!", "We're beaten!", "Save yourselves!", "I'm out of here!", "This isn't worth dying for!"],
  waver: ["This was a mistake…", "Fall back!", "We can't win this!"],
  heal: ["Hold on, I've got you!", "You'll live!", "Steady now!"],
  defend: ["Come and get me!", "Is that all you've got?", "I don't think so!"]
};

const saidThisTurn = new Set(); // actorIds that already spoke this turn boundary

/** Reset the per-turn anti-spam set (called at turn boundaries). */
export function newTurn() {
  saidThisTurn.clear();
}

/** Make a token speak if dialogue is enabled, the dice agree, and it hasn't spoken. */
export function say(tokenDocument, context, roll = 1.0) {
  try {
    if ( !getSetting(SETTINGS.DIALOGUE) ) return;
    if ( saidThisTurn.has(tokenDocument?.id) ) return;
    if ( Math.random() > roll ) return;
    const lines = PHRASES[context];
    if ( !lines?.length ) return;
    const placeable = tokenDocument?.object ?? tokenDocument;
    if ( !placeable || !canvas.hud?.bubbles?.say ) return;
    const line = lines[Math.floor(Math.random() * lines.length)];
    canvas.hud.bubbles.say(placeable, line, {pan: false});
    saidThisTurn.add(tokenDocument.id);
    debug(`dialogue: ${tokenDocument.name} — "${line}"`);
  } catch (err) {
    debug("dialogue failed:", err);
  }
}

export function registerDialogueSettings() {
  game.settings.register(MODULE_ID, SETTINGS.DIALOGUE, {
    name: "Combat Dialogue",
    hint: "Opted-in combatants occasionally shout short combat lines as speech bubbles.",
    scope: "world",
    config: false,
    type: Boolean,
    default: true
  });
  game.settings.register(MODULE_ID, SETTINGS.DIALOGUE_FREQ, {
    name: "Dialogue Frequency",
    hint: "Chance (%) that an eligible moment produces a line.",
    scope: "world",
    config: false,
    type: Number,
    default: 25,
    range: {min: 0, max: 100, step: 5}
  });
}

/** Frequency as a 0-1 roll threshold. */
export function frequency() {
  const v = getSetting(SETTINGS.DIALOGUE_FREQ);
  return Number.isFinite(v) ? Math.min(Math.max(v, 0), 100) / 100 : 0.25;
}
