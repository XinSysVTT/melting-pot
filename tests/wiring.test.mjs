/**
 * Static wiring guard for the entry point.
 *
 * A past regression shipped with registerAttributionHooks defined but never
 * called — silently disabling damage-driven morale, grudges, and the debrief
 * ledger. Importing main.js under the mock would drag in ApplicationV2 UI
 * code, so this guard instead asserts the wiring textually: every registrar
 * main.js imports must also be invoked, and the known-required set must all
 * be present.
 */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import path from "node:path";

const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "main.js"), "utf8");

/** Identifiers imported from other modules. */
function importedIdentifiers() {
  const ids = new Set();
  for (const m of source.matchAll(/import\s*\{([^}]+)\}\s*from/g)) {
    for (const part of m[1].split(",")) {
      const id = part.trim().split(/\s+as\s+/).pop().trim();
      if ( id ) ids.add(id);
    }
  }
  return ids;
}

/** main.js with its import lines stripped — only executable body remains. */
const body = source.replace(/^import[^;]+;$/gm, "");
const imported = importedIdentifiers();
const registrarImports = [...imported].filter((id) => /^register[A-Z]/.test(id));

/** Every registrar the entry point must wire, imports or locals. */
const REQUIRED = [
  "registerSettings",
  "registerAttributionHooks",
  "registerEngineHooks",
  "registerReactionHooks",
  "registerMoraleHooks",
  "registerMemoryHooks",
  "registerDebriefHooks",
  "registerUIHooks",
  "registerSheetHooks",
  "registerKeybindings"
];

function isCalled(id) {
  return new RegExp(`(?<![\\w.$])${id}\\s*\\(`).test(body);
}

describe("wiring: entry point registers every subsystem", () => {
  test("every required registrar is invoked", () => {
    const missing = REQUIRED.filter((id) => !isCalled(id));
    assert.deepEqual(missing, [], "main.js never calls: " + missing.join(", "));
  });

  test("every imported register* symbol is invoked", () => {
    const uncalled = registrarImports.filter((id) => !isCalled(id));
    assert.deepEqual(uncalled, [], "imported but never called: " + uncalled.join(", "));
  });
});
