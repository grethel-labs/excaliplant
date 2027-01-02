/**
 * Scoring helper for `@startuml` diagram detection. Each module lists
 * weighted line patterns; the module with the highest total wins.
 * @module diagrams/detect
 */

/** @typedef {import("../core/source.mjs").SourceLine} SourceLine */

/**
 * @param {SourceLine[]} lines
 * @param {[RegExp, number][]} patterns
 * @param {number} [scan] Maximum lines to inspect.
 * @returns {number}
 */
export function score(lines, patterns, scan = 400) {
  let total = 0;
  const n = Math.min(lines.length, scan);
  for (let i = 0; i < n; i++) {
    // Only the start of a line matters for detection; this also bounds regex cost.
    const t = lines[i].text.trim().slice(0, 500);
    if (!t) continue;
    for (const [re, w] of patterns) {
      if (re.test(t)) {
        total += w;
        break;
      }
    }
  }
  return total;
}

/** Declarations that no sequence diagram can contain. */
const FOREIGN = [
  // A name has to follow: `node -> state` is a message between participants.
  /^(component|port|portin|portout|interface|class|abstract|enum|annotation|protocol|struct|record|dataclass|exception|metaclass|namespace|object|map|state|usecase|node|artifact|cloud|storage|stack|card|file|frame|folder|agent|hexagon|person|process|rectangle|package)\s+["[(\w]/i,
  /^\[[^\]]+\]\s*(as\s|#|<<|$)/,
  /^\([^)]+\)\s*(as\s|#|<<|$)/,
];

const TEXT_BLOCK =
  /^(?:([rh]?note|ref)\b(?!\s*")[^:]*|(title|legend|header|footer)(\s+(left|right|center|top|bottom))*)$/i;
const TEXT_BLOCK_END = /^end\s*([rh]?note|ref|title|legend|header|footer)$/i;

/**
 * Whether a source declares something that does not exist in sequence
 * diagrams. The text of notes and legends does not count.
 * @param {SourceLine[]} lines
 * @param {number} [scan] Maximum lines to inspect.
 * @returns {boolean}
 */
export function hasForeignDeclaration(lines, scan = 400) {
  let inText = false;
  const n = Math.min(lines.length, scan);
  for (let i = 0; i < n; i++) {
    const t = lines[i].text.trim().slice(0, 500);
    if (inText) inText = !TEXT_BLOCK_END.test(t);
    else if (TEXT_BLOCK.test(t)) inText = true;
    else if (FOREIGN.some((re) => re.test(t))) return true;
  }
  return false;
}
