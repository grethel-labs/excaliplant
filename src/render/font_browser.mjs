/**
 * Browser variant of `font.mjs`: the woff2 font is part of the bundle, nothing
 * is read from disk or fetched. Selected through the `browser` condition of the
 * `#font` import in `package.json`.
 * @module render/font_browser
 */

import { embeddedFaceCss } from "./font_face.mjs";
import { EXCALIFONT_WOFF2_BASE64 } from "./font_data.generated.mjs";

/** There is no TrueType file in the browser; PNG output is not available there. */
export const EXCALIFONT_TTF_PATH = "";

/**
 * `@font-face` rule with the woff2 font inlined as a data URL.
 * @returns {string}
 */
export function excalifontFaceCss() {
  return embeddedFaceCss(EXCALIFONT_WOFF2_BASE64);
}
