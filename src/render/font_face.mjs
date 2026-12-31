/**
 * `@font-face` rules for Excalifont. Shared by the Node and browser font
 * entries; free of Node built-ins.
 * @module render/font_face
 */

import { ExcaliplantError } from "../core/errors.mjs";

const MAX_FONT_URL_LENGTH = 2048;

/**
 * `@font-face` rule that embeds a woff2 file as a data URL.
 * @param {string} base64 Base64 of `Excalifont-Regular.woff2`.
 * @returns {string}
 */
export function embeddedFaceCss(base64) {
  return `@font-face{font-family:"Excalifont";src:url(data:font/woff2;base64,${base64}) format("woff2");}`;
}

/**
 * Check a font URL and return it in a form that is safe inside a CSS string.
 * Accepts `https:`, `http:`, `blob:` and `data:font/` URLs, plus relative
 * references (`./fonts/x.woff2`, `/fonts/x.woff2`, `x.woff2`). Rejects every
 * other scheme, protocol-relative URLs, control characters, whitespace, quotes,
 * backslashes, angle brackets and parentheses, so the value cannot leave the CSS
 * string, the `<style>` element or the `url()` token.
 * @param {unknown} value
 * @returns {string}
 * @throws {ExcaliplantError} Code `INVALID_FONT_URL`.
 */
export function checkFontUrl(value) {
  const bad = (/** @type {string} */ why) =>
    new ExcaliplantError(`fontUrl ${why}`, { code: "INVALID_FONT_URL" });
  if (typeof value !== "string" || value === "") throw bad("must be a non-empty string");
  if (value.length > MAX_FONT_URL_LENGTH) throw bad(`is longer than ${MAX_FONT_URL_LENGTH}`);
  if (/[\u0000-\u0020\u007f-\u009f"'\\<>()`{}]/.test(value) || /[\u2028\u2029]/.test(value)) {
    throw bad("contains a character that is not allowed");
  }
  if (value.startsWith("//")) throw bad("must not be protocol-relative");
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(value)?.[1]?.toLowerCase();
  if (scheme === undefined) return value;
  if (scheme === "https" || scheme === "http" || scheme === "blob") return value;
  if (scheme === "data" && /^data:font\//i.test(value)) return value;
  throw bad(`uses the scheme "${scheme}:", which is not allowed`);
}

/**
 * `@font-face` rule that loads Excalifont from a URL.
 * @param {unknown} url See {@link checkFontUrl}.
 * @returns {string}
 */
export function urlFaceCss(url) {
  const safe = checkFontUrl(url);
  return `@font-face{font-family:"Excalifont";src:url("${safe}") format("woff2");font-display:swap;}`;
}
