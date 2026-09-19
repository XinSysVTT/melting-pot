/**
 * Melting Pot — Crucible combat automation.
 * Entry point: settings, UI, and engine wiring. All system API access lives in
 * compat.js; decision logic in decision.js; turn flow in engine.js.
 */
import {MODULE_ID} from "./settings.js";
import {registerSettings} from "./settings.js";
import {registerEngineHooks} from "./engine.js";
import {registerReactionHooks} from "./reaction.js";
import {registerMoraleHooks} from "./morale.js";
import {registerMemoryHooks} from "./memory.js";
import {registerUIHooks} from "./ui.js";
import {isCrucible} from "./compat.js";
import {log, warn} from "./logger.js";

Hooks.once("init", () => {
  registerSettings();
  registerEngineHooks();
  registerReactionHooks();
  registerMoraleHooks();
  registerMemoryHooks();
  registerUIHooks();
  log(`initialising (module ${MODULE_ID})`);
});

Hooks.once("ready", () => {
  if ( !isCrucible() ) {
    warn(game.i18n.localize("NOTIFY.NotCrucible"));
    return;
  }
  log("ready — Crucible system detected");
});
