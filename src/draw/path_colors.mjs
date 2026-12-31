/**
 * Colours that the browser function `highlightPath()` takes from the theme.
 * @module draw/path_colors
 */

import { themeColor } from "./theme.mjs";

/**
 * The colours of the path roles as one string for the interactive SVG:
 * `path=<fill>,<stroke>,<text>;ok=…;failed=…;unknown=…`. The fill is the line
 * and the symbol, the stroke is the ring around a symbol, the text is its glyph.
 * @param {import("./theme.mjs").Theme} theme
 * @returns {string}
 */
export function pathColors(theme) {
  const roles = [
    [
      themeColor(theme, "roles.path.fill"),
      themeColor(theme, "roles.path.stroke"),
      themeColor(theme, "roles.path.text"),
    ],
    [
      themeColor(theme, "roles.path-ok.fill"),
      themeColor(theme, "roles.path-ok.stroke"),
      themeColor(theme, "roles.path-ok.text"),
    ],
    [
      themeColor(theme, "roles.path-failed.fill"),
      themeColor(theme, "roles.path-failed.stroke"),
      themeColor(theme, "roles.path-failed.text"),
    ],
    [
      themeColor(theme, "roles.path-unknown.fill"),
      themeColor(theme, "roles.path-unknown.stroke"),
      themeColor(theme, "roles.path-unknown.text"),
    ],
  ];
  return ["path", "ok", "failed", "unknown"]
    .map((name, i) => `${name}=${roles[i].join(",")}`)
    .join(";");
}
