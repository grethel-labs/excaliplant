/**
 * The theme colours that browser features draw with. A render writes them to the
 * interactive SVG, see the path roles in `draw/path_colors.mjs`.
 * @module browser/theme_colors
 */

/**
 * The colours of one kind of step. `fill` is the line and the symbol, `stroke`
 * the ring around a symbol and `text` the sign inside it.
 * @typedef {object} PathColors
 * @property {string} [fill]
 * @property {string} [stroke]
 * @property {string} [text]
 */

export const KINDS = ["path", "ok", "failed", "unknown"];
export const COLOR =
  /^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|transparent|currentColor)$/;
const THEME_COLORS = /^(?:(?:path|ok|failed|unknown)=[^,;=]+,[^,;=]+,[^,;=]+;?){1,4}$/;

/**
 * Colours for a diagram that does not say which theme it was drawn with.
 * Keywords stay readable on light and dark pages.
 * @type {Record<string, Required<PathColors>>}
 */
const FALLBACK = {
  path: { fill: "darkorange", stroke: "white", text: "black" },
  ok: { fill: "seagreen", stroke: "white", text: "white" },
  failed: { fill: "crimson", stroke: "white", text: "white" },
  unknown: { fill: "mediumpurple", stroke: "white", text: "black" },
};

/**
 * The colours of the theme the diagram was drawn with, then the fallback. The
 * attribute is checked, since a page or a scene can hold anything.
 * @param {SVGSVGElement} svg
 * @param {Record<string, PathColors>} [given] Colours that win over the theme.
 * @returns {Record<string, Required<PathColors>>}
 */
export function readThemeColors(svg, given = {}) {
  const written = svg.getAttribute("data-excaliplant-path-colors") ?? "";
  /** @type {Record<string, string[]>} */
  const theme = {};
  if (THEME_COLORS.test(written)) {
    for (const entry of written.split(";")) {
      const [name, list] = entry.split("=");
      if (KINDS.includes(name)) theme[name] = list.split(",");
    }
  }
  /** @type {Record<string, Required<PathColors>>} */
  const out = {};
  for (const kind of KINDS) {
    const fromTheme = theme[kind]?.every((color) => COLOR.test(color)) ? theme[kind] : null;
    const base = fromTheme
      ? { fill: fromTheme[0], stroke: fromTheme[1], text: fromTheme[2] }
      : FALLBACK[kind];
    out[kind] = { ...base, ...given[kind] };
  }
  return out;
}
