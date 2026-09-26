/**
 * Melting Pot — per-actor sheet tab.
 *
 * Injects a "Melting Pot" tab into Crucible's actor sheets (adversary + hero): the
 * same per-actor controls the panel offers — opt-in, behavior profile, nerve, fear-
 * less, aggression — next to the actor's own configuration.
 *
 * Crucible's tabs are ApplicationV2's DOM-driven tab system: `changeTab` toggles
 * `.active` on nav links and `.tab[data-group]` sections, and `[data-action="tab"]`
 * clicks are handled by the sheet's own action delegation. An injected nav link and
 * section therefore participate natively — no sheet classes are patched, and the
 * injection is reapplied on every re-render.
 *
 * The controls are deliberately kept OUT of the sheet's form flow: change events are
 * stopped from bubbling to the sheet form (Crucible submits on change and would try
 * to interpret unknown fields) and written straight through config.js setters, which
 * own the unset semantics.
 */
import {isOptedIn, setOptIn, archetypeOverride, setArchetypeOverride, moraleOverride, setMoraleOverride, moraleImmune, setMoraleImmune, aggressionOverride, setAggressionOverride} from "./config.js";
import {ARCHETYPES, inferenceLine} from "./archetypes.js";
import {log} from "./logger.js";

const TAB_ID = "melting-pot";
const ACTOR_TYPES = ["adversary", "hero"]; // group actors are not automatable

export function registerSheetHooks() {
  Hooks.on("renderActorSheetV2", (app, element) => {
    injectTab(app, element)?.catch(err => console.warn("[melting-pot] sheet tab injection failed:", err));
  });
}

async function injectTab(app, element) {
  const actor = app.actor;
  if ( !actor || !game.user.isGM || !app.isEditable ) return;
  if ( !ACTOR_TYPES.includes(actor.type) ) return;
  if ( element.querySelector(`[data-mp-tab]`) ) return; // already injected

  const nav = element.querySelector("nav.sheet-tabs");
  const body = element.querySelector(".sheet-body");
  if ( !nav || !body ) return;

  const override = archetypeOverride(actor);
  const html = await foundry.applications.handlebars.renderTemplate(
    "modules/melting-pot/templates/actor-sheet-tab.hbs",
    {
      actorId: actor.id,
      optedIn: isOptedIn(actor),
      archetype: override,
      archetypes: Object.values(ARCHETYPES).map(a => ({id: a.id, label: a.label})),
      inferredLine: (override === "auto") ? inferenceLine(actor) : null,
      morale: moraleOverride(actor) ?? "",
      moraleImmune: moraleImmune(actor),
      aggression: aggressionOverride(actor) ?? ""
    });

  const link = document.createElement("a");
  link.className = TAB_ID;
  link.dataset.action = "tab";
  link.dataset.group = "sheet";
  link.dataset.tab = TAB_ID;
  link.dataset.tooltip = game.i18n.localize("SHEET.TabLabel");
  link.innerHTML = `<img class="tab-icon" src="modules/melting-pot/ui/tab-icon.svg" alt="">`;
  nav.appendChild(link);

  const section = document.createElement("section");
  section.className = `tab mp-sheet-tab`;
  section.dataset.group = "sheet";
  section.dataset.tab = TAB_ID;
  section.dataset.mpTab = "true";
  section.innerHTML = html;
  section.addEventListener("change", (event) => {
    event.stopPropagation(); // keep Crucible's submitOnChange away from our fields
    onControlChange(event);
  });
  body.appendChild(section);
}

/** Persist the tab's controls through the same config setters the panel uses.
 *  All values are read up front: each setter may re-render the sheet, detaching
 *  the section while the writes are still in flight. */
async function onControlChange(event) {
  const section = event.currentTarget;
  const actor = game.actors.get(section.querySelector("[data-actor-id]")?.dataset.actorId);
  if ( !actor ) return;
  const field = (name) => section.querySelector(`[name="${name}"]`);
  const values = {
    auto: field("auto")?.checked === true,
    archetype: field("archetype")?.value ?? "auto",
    morale: field("morale")?.value ?? "",
    moraleImmune: field("moraleImmune")?.checked === true,
    aggression: field("aggression")?.value ?? ""
  };
  await setOptIn(actor, values.auto);
  await setArchetypeOverride(actor, values.archetype);
  await setMoraleOverride(actor, values.morale);
  await setMoraleImmune(actor, values.moraleImmune);
  await setAggressionOverride(actor, values.aggression);
  log("sheet configuration saved:", actor.name);
}
