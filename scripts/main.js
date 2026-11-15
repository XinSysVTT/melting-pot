/**
 * Melting Pot — Crucible combat automation.
 * Entry point: settings, UI, and engine wiring. All system API access lives in
 * compat.js; decision logic in decision.js; turn flow in engine.js.
 */
import {MODULE_ID, SETTINGS} from "./settings.js";
import {registerSettings, setSetting, getSetting} from "./settings.js";
import {registerEngineHooks, forceAutomateCurrentTurn, evaluateCombatEnd} from "./engine.js";
import {registerReactionHooks} from "./reaction.js";
import {registerAttributionHooks} from "./attribution.js";
import {registerMoraleHooks} from "./morale.js";
import {registerMemoryHooks} from "./memory.js";
import {restoreBlockState} from "./snapshot.js";
import {registerDebriefHooks} from "./debrief.js";
import * as trace from "./trace.js";
import {registerUIHooks, openPanel, automateAllActors} from "./ui.js";
import {registerSheetHooks} from "./sheet.js";
import {setFocus, clearFocus} from "./focus.js";
import * as compat from "./compat.js";
import {isCrucible} from "./compat.js";
import {log, warn} from "./logger.js";

Hooks.once("init", () => {
  registerSettings();
  registerAttributionHooks();
  registerEngineHooks();
  registerReactionHooks();
  registerMoraleHooks();
  registerMemoryHooks();
  registerDebriefHooks();
  registerUIHooks();
  registerSheetHooks();
  registerKeybindings();
  log(`initialising (module ${MODULE_ID})`);
});

Hooks.once("ready", () => {
  if ( !isCrucible() ) {
    warn(game.i18n.localize("NOTIFY.NotCrucible"));
    return;
  }
  // Public API for macros and other modules
  const module = game.modules.get(MODULE_ID);
  module.api = {
    setAutomationActive: (v) => setSetting(SETTINGS.ENABLE, !!v),
    isAutomationActive: () => getSetting(SETTINGS.ENABLE),
    forceAutomateTurn: forceAutomateCurrentTurn,
    undoBlock: () => restoreBlockState(game.combat),
    openPanel,
    automateAll: () => automateAllActors("all"),
    automateHostiles: () => automateAllActors("hostiles"),
    disableAll: () => automateAllActors("none"),
    setFocus: async (tokenId) => { await setFocus(game.combat, tokenId); },
    clearFocus: () => clearFocus(game.combat),
    evaluateCombatEnd: (combat = game.combat) => evaluateCombatEnd(combat),
    trace
  };
  log("public API exposed — game.modules.get('melting-pot').api");
  log("ready — Crucible system detected");
});

function registerKeybindings() {
  game.keybindings.register(MODULE_ID, "toggleAutomation", {
    name: "KEYB.Toggle",
    hint: "KEYB.ToggleHint",
    restricted: true,
    default: [],
    onDown: async () => {
      const next = !getSetting(SETTINGS.ENABLE);
      await setSetting(SETTINGS.ENABLE, next);
      log("master switch →", next);
    }
  });
  game.keybindings.register(MODULE_ID, "forceAutomateTurn", {
    name: "KEYB.Force",
    hint: "KEYB.ForceHint",
    restricted: true,
    default: [],
    onDown: () => forceAutomateCurrentTurn()
  });
  game.keybindings.register(MODULE_ID, "focusTarget", {
    name: "KEYB.Focus",
    hint: "KEYB.FocusHint",
    restricted: true,
    default: [],
    onDown: async () => {
      const combat = game.combat;
      if ( !combat?.started ) {
        ui.notifications.warn(game.i18n.format("NOTIFY.FocusNeedsCombat"));
        return;
      }
      const targets = [...(game.user.targets ?? [])];
      if ( targets.length === 1 ) {
        const token = targets[0];
        await setFocus(combat, token.document?.id ?? token.id);
        compat.whisperGM(game.i18n.format("NOTIFY.FocusSet", {name: token.name}));
      } else {
        await clearFocus(combat);
        compat.whisperGM(game.i18n.localize("NOTIFY.FocusClearedManual"));
      }
    }
  });
  game.keybindings.register(MODULE_ID, "undoBlock", {
    name: "KEYB.Undo",
    hint: "KEYB.UndoHint",
    restricted: true,
    default: [],
    onDown: async () => {
      if ( !game.combat?.started ) {
        ui.notifications.warn("Melting Pot: no active combat to undo.");
        return;
      }
      const result = await restoreBlockState(game.combat);
      ui.notifications.info(`Melting Pot: restored ${result.restored} combatants.`);
    }
  });
}

