/**
 * Melting Pot — logging helpers.
 * Normal operation logs a handful of lines per turn; verbose tracing requires the debug setting.
 */
import {MODULE_ID, getSetting, SETTINGS} from "./settings.js";

export function log(...args) {
  console.log(`%c[${MODULE_ID}]`, "color: #b5651d; font-weight: bold;", ...args);
}

export function debug(...args) {
  if ( getSetting(SETTINGS.DEBUG) ) console.debug(`[${MODULE_ID}]`, ...args);
}

export function warn(...args) {
  console.warn(`[${MODULE_ID}]`, ...args);
}

export function error(...args) {
  console.error(`[${MODULE_ID}]`, ...args);
}
