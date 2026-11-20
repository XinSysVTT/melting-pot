/**
 * Melting Pot — combat dialogue.
 *
 * Opted-in combatants occasionally bark short combat lines as speech bubbles
 * (core Foundry bubbles — no third-party module required). One line max per turn,
 * gated by a frequency setting and a per-combat cooldown so it never spams.
 */
import {getSetting, SETTINGS} from "./settings.js";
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

/**
 * Make a token speak if dialogue is enabled, the dice agree, and it hasn't spoken.
 * The master Dialogue Frequency setting scales each context's own likelihood —
 * a roll of 0.6 at frequency 100 speaks 60% of the time, at 50 only 30%.
 */
export function say(tokenDocument, context, roll = 1.0) {
  try {
    if ( !getSetting(SETTINGS.DIALOGUE) ) return;
    if ( saidThisTurn.has(tokenDocument?.id) ) return;
    if ( Math.random() > roll * frequency() ) return;
    const lines = PHRASES[context];
    if ( !lines?.length ) return;
    const placeable = tokenDocument?.object ?? tokenDocument;
    if ( !placeable || !canvas.hud?.bubbles?.say ) return;
    const line = lines[Math.floor(Math.random() * lines.length)];
    Promise.resolve(canvas.hud.bubbles.say(placeable, line, {pan: false}))
      .catch(err => debug("dialogue failed:", err));
    saidThisTurn.add(tokenDocument.id);
    debug(`dialogue: ${tokenDocument.name} — "${line}"`);
  } catch (err) {
    debug("dialogue failed:", err);
  }
}

/**
 * Announce concrete intent — always shown when the setting is on (no frequency
 * gate): the text IS the announcement. One bubble per plan step.
 */
export function announce(tokenDocument, text) {
  try {
    if ( !getSetting(SETTINGS.INTENT) || !text ) return;
    const placeable = tokenDocument?.object ?? tokenDocument;
    if ( !placeable || !canvas.hud?.bubbles?.say ) return;
    Promise.resolve(canvas.hud.bubbles.say(placeable, text, {pan: false}))
      .catch(err => debug("intent bubble failed:", err));
    debug(`intent: ${tokenDocument.name} — "${text}"`);
  } catch (err) {
    debug("intent bubble failed:", err);
  }
}

/** Master frequency as a 0–1 multiplier over each context's roll. */
export function frequency() {
  const v = getSetting(SETTINGS.DIALOGUE_FREQ);
  return Number.isFinite(v) ? Math.min(Math.max(v, 0), 100) / 100 : 1.0;
}
