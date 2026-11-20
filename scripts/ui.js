/**
 * Melting Pot — UI: control panel + scene controls button.
 * The panel lists combatants (or scene tokens) and lets the GM opt each actor in
 * or out and override its behavioral profile.
 */
import {MODULE_ID, getSetting, setSetting, SETTINGS} from "./settings.js";
import * as compat from "./compat.js";
import {isOptedIn, setOptIn, archetypeOverride, setArchetypeOverride, moraleOverride, setMoraleOverride, moraleImmune, setMoraleImmune, aggressionOverride, setAggressionOverride} from "./config.js";
import {ARCHETYPES, inferenceLine} from "./archetypes.js";
import {getFocus, setFocus, clearFocus, focusName} from "./focus.js";
import {hasSnapshot, restoreBlockState} from "./snapshot.js";
import {enqueueAutomateTurn} from "./engine.js";
import {log} from "./logger.js";

/** Map legacy boolean lethalGuard values to the new string mode. */
function normalizeLethalGuard(value) {
  if ( value === true ) return "both";
  if ( value === false ) return "off";
  return value ?? "both";
}

const ApplicationV2 = () => foundry.applications.api.ApplicationV2;
const HandlebarsMixin = () => foundry.applications.api.HandlebarsApplicationMixin;

/** Open the Melting Pot control panel (also exposed via the module API). */
export function openPanel() {
  const existing = foundry.applications.instances.get("melting-pot-panel");
  if ( existing ) return existing.render({force: true}); // focus + refresh, never close
  new (ensurePanelClass())().render({force: true});
}

/** The panel class is built on first use — foundry.applications.api is not
 *  populated when module scripts evaluate during early boot. */
let MeltingPotPanel = null;
function ensurePanelClass() {
  if ( MeltingPotPanel ) return MeltingPotPanel;

  const AppV2 = foundry.applications.api.ApplicationV2;
  const WithHandlebars = foundry.applications.api.HandlebarsApplicationMixin;
  MeltingPotPanel = class MeltingPotPanel extends WithHandlebars(AppV2) {

    static DEFAULT_OPTIONS = {
      id: "melting-pot-panel",
      tag: "form",
      window: {
        title: "PANEL.Title",
        contentClasses: ["melting-pot-panel"]
      },
      position: {width: 560},
      form: {
        handler: MeltingPotPanel.#onSubmit,
        closeOnSubmit: false
      },
      actions: {
        refresh: MeltingPotPanel.#onRefresh,
        toggleMaster: MeltingPotPanel.#onToggleMaster,
        undo: MeltingPotPanel.#onUndo,
        focusTargeted: MeltingPotPanel.#onFocusTargeted,
        clearFocus: MeltingPotPanel.#onClearFocus,
        automateAll: MeltingPotPanel.#onAutomateAll,
        automateHostiles: MeltingPotPanel.#onAutomateHostiles,
        disableAll: MeltingPotPanel.#onDisableAll
      }
    };

    static PARTS = {
      form: {template: "modules/melting-pot/templates/panel.hbs"}
    };

    /** @inheritDoc */
    async _prepareContext(_options) {
      const context = await super._prepareContext(_options);
      context.enabled = getSetting(SETTINGS.ENABLE);
      context.debug = getSetting(SETTINGS.DEBUG);
      context.lethalGuard = normalizeLethalGuard(getSetting(SETTINGS.LETHAL_GUARD));
      context.hiddenPursuit = getSetting(SETTINGS.HIDDEN_PURSUIT);
      context.combatEnd = getSetting(SETTINGS.COMBAT_END) ?? "notify";
      context.canUndo = hasSnapshot(game.combat);
      context.archetypes = Object.values(ARCHETYPES).map(a => ({id: a.id, label: a.label}));
      context.combatActive = !!game.combat?.started;
      const focus = getFocus(game.combat);
      context.focusName = focusName(game.combat);
      context.entries = buildEntries();
      return context;
    }

    static async #onSubmit(_event, _form, formData) {
      const data = formData.object;
      const actorIds = new Set();
      for ( const key of Object.keys(data) ) {
        const match = /^(?:auto|arch|morale|mimmune|aggr)_(.+)$/.exec(key);
        if ( match ) actorIds.add(match[1]);
      }
      for ( const actorId of actorIds ) {
        const targets = allActorsForId(actorId);
        for ( const actor of targets ) {
          await setOptIn(actor, data[`auto_${actorId}`] === "on" || data[`auto_${actorId}`] === true);
          await setArchetypeOverride(actor, data[`arch_${actorId}`] ?? "auto");
          await setMoraleOverride(actor, data[`morale_${actorId}`] ?? "");
          await setMoraleImmune(actor, data[`mimmune_${actorId}`] === "on" || data[`mimmune_${actorId}`] === true);
          await setAggressionOverride(actor, data[`aggr_${actorId}`] ?? "");
        }
      }
      await setSetting(SETTINGS.ENABLE, data.enabled === "on" || data.enabled === true);
      await setSetting(SETTINGS.DEBUG, data.debug === "on" || data.debug === true);
      await setSetting(SETTINGS.LETHAL_GUARD, data.lethalGuard ?? "both");
      await setSetting(SETTINGS.HIDDEN_PURSUIT, data.hiddenPursuit === "on" || data.hiddenPursuit === true);
      await setSetting(SETTINGS.COMBAT_END, data.combatEnd ?? "notify");
      log("configuration saved");
      this.render({force: true});
      if ( game.combat?.started && getSetting(SETTINGS.ENABLE) ) {
        await enqueueAutomateTurn(game.combat, "panelSave");
      }
    }

    static async #onRefresh() {
      this.render({force: true});
    }

    static async #onUndo() {
      const result = await restoreBlockState(game.combat);
      log("undo:", result);
      ui.notifications.info(`Melting Pot: restored ${result.restored} combatants.`);
      this.render({force: true});
    }

    /** Focus fire: the GM's currently targeted token becomes the AI's priority target. */
    static async #onFocusTargeted() {
      if ( !game.combat?.started ) {
        ui.notifications.warn(game.i18n.format("NOTIFY.FocusNeedsCombat"));
        return;
      }
      const targets = [...(game.user.targets ?? [])];
      if ( targets.length !== 1 ) {
        ui.notifications.warn(game.i18n.format("NOTIFY.FocusNeedsOne"));
        return;
      }
      const token = targets[0];
      await setFocus(game.combat, token.document?.id ?? token.id);
      compat.whisperGM(game.i18n.format("NOTIFY.FocusSet", {name: token.name}));
      this.render({force: true});
    }

    static async #onClearFocus() {
      await clearFocus(game.combat);
      this.render({force: true});
    }

    static async #onToggleMaster() {
      const next = !getSetting(SETTINGS.ENABLE);
      await setSetting(SETTINGS.ENABLE, next);
      log("master switch →", next);
      this.render({force: true});
      if ( next && game.combat?.started ) {
        await enqueueAutomateTurn(game.combat, "panelToggleMaster");
      }
    }

    static async #onAutomateAll() {
      const count = await automateAllActors("all");
      ui.notifications.info(`Melting Pot: enabled automation for all ${count} combatant(s).`);
      this.render({force: true});
    }

    static async #onAutomateHostiles() {
      const count = await automateAllActors("hostiles");
      ui.notifications.info(`Melting Pot: enabled automation for ${count} hostile combatant(s).`);
      this.render({force: true});
    }

    static async #onDisableAll() {
      const count = await automateAllActors("none");
      ui.notifications.info(`Melting Pot: disabled automation for ${count} combatant(s).`);
      this.render({force: true});
    }
  };

  return MeltingPotPanel;
}

export function registerUIHooks() {
  Hooks.on("getSceneControlButtons", (controls) => {
    const tokenControls = controls.tokens;
    if ( !tokenControls?.tools || tokenControls.tools["melting-pot"] ) return;
    tokenControls.tools["melting-pot"] = {
      name: "melting-pot",
      title: "Melting Pot — Combat Automation",
      icon: "fa-solid fa-robot",
      order: Object.keys(tokenControls.tools).length,
      button: true,
      visible: game.user.isGM,
      onChange: () => {
        openPanel();
      }
    };
  });
}

/* -------------------------------------------- */
/*  Entry list                                  */
/* -------------------------------------------- */

function buildEntries() {
  const seen = new Set();
  const entries = [];

  const pushActor = (actor) => {
    if ( !actor || seen.has(actor.id) ) return;
    seen.add(actor.id);
    const D = CONST.TOKEN_DISPOSITIONS;
    const disposition = actor.getDisposition?.() ?? actor.prototypeToken?.disposition ?? D.NEUTRAL;
    const key = (disposition === D.HOSTILE) ? "hostile"
      : (disposition === D.FRIENDLY) ? "friendly"
      : (disposition === D.SECRET) ? "secret" : "neutral";
    const archOverride = archetypeOverride(actor);
    entries.push({
      actorId: actor.id,
      actor,
      name: actor.name,
      img: actor.img ?? CONST.DEFAULT_TOKEN,
      dispositionKey: key,
      dispositionLabel: `PANEL.Disposition.${key}`,
      optedIn: isOptedIn(actor),
      archetype: archOverride,
      inferredLine: (archOverride === "auto") ? inferenceLine(actor) : null,
      morale: moraleOverride(actor) ?? "",
      moraleImmune: moraleImmune(actor),
      aggression: aggressionOverride(actor) ?? ""
    });
  };

  const combat = game.combat;
  if ( combat?.started ) {
    for ( const combatant of combat.combatants ) pushActor(combatant.actor);
  } else {
    for ( const placeable of canvas.tokens?.placeables ?? [] ) {
      pushActor(placeable.document?.actor ?? placeable.actor);
      if ( entries.length >= 30 ) break; // keep the panel manageable
    }
  }
  return entries;
}

/** Collect both the base Actor and any synthetic token Actors matching `actorId`. */
function allActorsForId(actorId) {
  const out = new Set();
  const base = game.actors?.get?.(actorId);
  if ( base ) out.add(base);
  for ( const c of game.combat?.combatants ?? [] ) {
    if ( c.actor?.id === actorId ) out.add(c.actor);
  }
  for ( const p of canvas.tokens?.placeables ?? [] ) {
    const a = p.document?.actor ?? p.actor;
    if ( a?.id === actorId ) out.add(a);
  }
  return [...out];
}

/**
 * Bulk-update opt-in across all combatants in the active encounter (or all tokens
 * on the active scene when no combat is running).
 * @param {"all"|"hostiles"|"none"} mode
 * @returns {Promise<number>} count of distinct actor IDs updated
 */
export async function automateAllActors(mode = "all") {
  const entries = buildEntries();
  const D = CONST.TOKEN_DISPOSITIONS;
  let count = 0;
  for ( const entry of entries ) {
    const disposition = entry.actor.getDisposition?.() ?? entry.actor.prototypeToken?.disposition ?? D.NEUTRAL;
    const shouldOptIn = (mode === "all")
      ? true
      : (mode === "hostiles")
        ? (disposition === D.HOSTILE)
        : false;
    for ( const actor of allActorsForId(entry.actorId) ) {
      await setOptIn(actor, shouldOptIn);
    }
    if ( (mode === "none") || shouldOptIn ) count++;
  }
  if ( (mode === "all") || (mode === "hostiles") ) {
    if ( !getSetting(SETTINGS.ENABLE) ) await setSetting(SETTINGS.ENABLE, true);
    if ( game.combat?.started ) {
      await enqueueAutomateTurn(game.combat, `panel:${mode}`);
    }
  }
  log(`bulk automation (${mode}) → ${count} actor(s)`);
  return count;
}
