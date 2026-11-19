/**
 * Melting Pot — module settings.
 * World-scoped booleans control what the GM client automates; everything here is GM-facing.
 */
export const MODULE_ID = "melting-pot";

export const SETTINGS = {
  ENABLE: "enable",
  TURN_DELAY: "turnDelay",
  TURN_TIMEOUT: "turnTimeout",
  PAUSE_ON_ERROR: "pauseOnError",
  ANNOUNCE: "announceTurns",
  DEFAULT_ARCHETYPE: "defaultArchetype",
  MORALE: "morale",
  ACTION_CAP: "actionCap",
  LETHAL_GUARD: "lethalGuard",
  INTENT: "intent",
  AUTOCYCLE: "autocycle",
  DIALOGUE: "dialogue",
  DIALOGUE_FREQ: "dialogueFreq",
  SUMMONS: "summons",
  TRACE_BUFFER: "traceBuffer",
  HIDDEN_PURSUIT: "hiddenPursuit",
  VARIETY: "variety",
  COMBAT_END: "combatEnd",
  DEBRIEF: "debrief",
  DEBUG: "debug"
};

export function registerSettings() {
  game.settings.register(MODULE_ID, SETTINGS.ENABLE, {
    name: "SETTINGS.EnableName",
    hint: "SETTINGS.EnableHint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });

  game.settings.register(MODULE_ID, SETTINGS.TURN_DELAY, {
    name: "SETTINGS.TurnDelayName",
    hint: "SETTINGS.TurnDelayHint",
    scope: "world",
    config: true,
    type: Number,
    default: 900,
    range: {min: 0, max: 3000, step: 50}
  });

  game.settings.register(MODULE_ID, SETTINGS.TURN_TIMEOUT, {
    name: "SETTINGS.TurnTimeoutName",
    hint: "SETTINGS.TurnTimeoutHint",
    scope: "world",
    config: true,
    type: Number,
    default: 30000,
    range: {min: 5000, max: 120000, step: 1000}
  });

  game.settings.register(MODULE_ID, SETTINGS.PAUSE_ON_ERROR, {
    name: "SETTINGS.PauseOnErrorName",
    hint: "SETTINGS.PauseOnErrorHint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, SETTINGS.ANNOUNCE, {
    name: "SETTINGS.AnnounceTurnsName",
    hint: "SETTINGS.AnnounceTurnsHint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, SETTINGS.MORALE, {
    name: "Morale & Retreats",
    hint: "Combatants lose nerve when wounded, when allies die, or when outnumbered. Wavering combatants hold ground; routing ones drop everything and flee.",
    scope: "world",
    config: false, // toggled from the control panel
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, SETTINGS.ACTION_CAP, {
    name: "Actions Per Turn",
    hint: "Safety cap on how many steps the AI may take in a single turn.",
    scope: "world",
    config: false, // exposed through the control panel
    type: Number,
    default: 10,
    range: {min: 1, max: 20, step: 1}
  });

  game.settings.register(MODULE_ID, SETTINGS.LETHAL_GUARD, {
    name: "Lethal Blow Confirmation",
    hint: "When an automated attack would drop a combatant to 0 health, leave the blow unconfirmed for the GM to resolve by hand. Controls which targets are guarded.",
    scope: "world",
    config: false, // toggled from the control panel
    type: String,
    choices: {
      both: "SETTINGS.LETHAL_GUARD.both",
      friendlies: "SETTINGS.LETHAL_GUARD.friendlies",
      hostiles: "SETTINGS.LETHAL_GUARD.hostiles",
      off: "SETTINGS.LETHAL_GUARD.off"
    },
    default: "both"
  });


  game.settings.register(MODULE_ID, SETTINGS.INTENT, {
    name: "Announce Intent (speech bubbles)",
    hint: "Automated combatants telegraph what they are about to do — Striking X, Healing Y, Moving in — as speech bubbles.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, SETTINGS.AUTOCYCLE, {
    name: "Auto-Advance Turns",
    hint: "When an automated turn finishes, advance to the next combatant automatically. Leave off to keep Next Turn under GM control.",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });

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
    hint: "Master frequency (%) scaling how often eligible moments produce a line — 100 keeps each context's own chance, lower values make everyone quieter.",
    scope: "world",
    config: false,
    type: Number,
    default: 100,
    range: {min: 0, max: 100, step: 5}
  });

  game.settings.register(MODULE_ID, SETTINGS.HIDDEN_PURSUIT, {
    name: "Hidden-Target Pursuit",
    hint: "When nothing is visible to fight, hunt the last-known position of a hidden enemy and search it. Sightings are shared between automated allies.",
    scope: "world",
    config: false, // toggled from the control panel
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, SETTINGS.VARIETY, {
    name: "AI Variety",
    hint: "How much automated combatants stray from the single best choice (0 = always the optimum, fully predictable). Sharper minds (higher intellect) stray less; options far behind the best are never picked.",
    scope: "world",
    config: true,
    type: Number,
    default: 30,
    range: {min: 0, max: 100, step: 5}
  });

  game.settings.register(MODULE_ID, SETTINGS.SUMMONS, {
    name: "Summon Spells",
    hint: "Opted-in combatants cast their summon-classified spells; the system's own summoning workflow spawns and enrolls the creatures.",
    scope: "world",
    config: false, // exposed through the control panel
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, SETTINGS.TRACE_BUFFER, {
    name: "AI Trace Buffer (turns)",
    hint: "How many recent automated turns the decision trace keeps in memory.",
    scope: "world",
    config: true,
    type: Number,
    default: 200,
    range: {min: 50, max: 2000, step: 50}
  });

  game.settings.register(MODULE_ID, SETTINGS.DEBRIEF, {
    name: "Post-Combat Debrief",
    hint: "Whisper the GM a summary (damage MVP, downs, rounds) when a combat ends.",
    scope: "world",
    config: false,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, SETTINGS.COMBAT_END, {
    name: "Combat End Tracking",
    hint: "Detect when all combatants on one side are defeated or incapacitated.",
    scope: "world",
    config: false, // toggled from the control panel
    type: String,
    choices: {
      notify: "SETTINGS.COMBAT_END.notify",
      end: "SETTINGS.COMBAT_END.end",
      off: "SETTINGS.COMBAT_END.off"
    },
    default: "notify"
  });

  game.settings.register(MODULE_ID, SETTINGS.DEBUG, {
    name: "Debug Logging",
    hint: "Verbose decision tracing in the console for every automated turn.",
    scope: "world",
    config: false, // toggled from the control panel
    type: Boolean,
    default: false
  });

  game.settings.register(MODULE_ID, SETTINGS.DEFAULT_ARCHETYPE, {
    name: "SETTINGS.DefaultArchetypeName",
    hint: "SETTINGS.DefaultArchetypeHint",
    scope: "world",
    config: false, // exposed through the control panel instead of the core settings sheet
    type: String,
    choices: {
      auto: "SETTINGS.ARCHETYPE.auto",
      brute: "SETTINGS.ARCHETYPE.brute",
      skirmisher: "SETTINGS.ARCHETYPE.skirmisher",
      artillery: "SETTINGS.ARCHETYPE.artillery",
      guardian: "SETTINGS.ARCHETYPE.guardian"
    },
    default: "auto"
  });
}

export function getSetting(key) {
  return game.settings.get(MODULE_ID, key);
}

export async function setSetting(key, value) {
  await game.settings.set(MODULE_ID, key, value);
}
