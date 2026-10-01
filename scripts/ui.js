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
import {log} from "./logger.js";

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
        clearFocus: MeltingPotPanel.#onClearFocus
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
      context.lethalGuard = getSetting(SETTINGS.LETHAL_GUARD);
      context.hiddenPursuit = getSetting(SETTINGS.HIDDEN_PURSUIT);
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
        const actor = game.actors.get(actorId);
        if ( !actor ) continue;
        await setOptIn(actor, data[`auto_${actorId}`] === "on" || data[`auto_${actorId}`] === true);
        await setArchetypeOverride(actor, data[`arch_${actorId}`] ?? "auto");
        await setMoraleOverride(actor, data[`morale_${actorId}`] ?? "");
        await setMoraleImmune(actor, data[`mimmune_${actorId}`] === "on" || data[`mimmune_${actorId}`] === true);
        await setAggressionOverride(actor, data[`aggr_${actorId}`] ?? "");
      }
      await setSetting(SETTINGS.ENABLE, data.enabled === "on" || data.enabled === true);
      await setSetting(SETTINGS.DEBUG, data.debug === "on" || data.debug === true);
      await setSetting(SETTINGS.LETHAL_GUARD, data.lethalGuard === "on" || data.lethalGuard === true);
      await setSetting(SETTINGS.HIDDEN_PURSUIT, data.hiddenPursuit === "on" || data.hiddenPursuit === true);
      log("configuration saved");
      this.render({force: true});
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
