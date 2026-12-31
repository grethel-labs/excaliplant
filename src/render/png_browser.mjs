/**
 * Browser variant of `png.mjs`. The native rasteriser cannot run in a browser,
 * so `toPng()` rejects with a clear error and resvg is never bundled. Selected
 * through the `browser` condition of the `#png` import in `package.json`.
 * @module render/png_browser
 */

import { ExcaliplantError } from "../core/errors.mjs";

/**
 * @typedef {object} PngOptions
 * @property {number} [width] Output width in pixels.
 * @property {number} [scale] Scale factor relative to the SVG size.
 * @property {string} [background] Background colour.
 */

/**
 * Always throws: PNG output needs Node and the native rasteriser. Draw the SVG onto a canvas to get a PNG in a browser.
 * @param {string} _svg
 * @param {PngOptions} [_options]
 * @returns {never}
 * @throws {ExcaliplantError} Code `PNG_UNAVAILABLE`.
 */
export function svgToPng(_svg, _options) {
  throw new ExcaliplantError(
    "PNG output is not available in this build (no native rasteriser); use toSvg() and draw the SVG onto a canvas",
    { code: "PNG_UNAVAILABLE" },
  );
}
