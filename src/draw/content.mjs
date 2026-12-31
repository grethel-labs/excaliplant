/**
 * What a collapsed group hides, and which edges a merged line stands for. A
 * browser needs it to show the status of something hidden, and a path through it.
 *
 * The scene keeps it in `customData.excaliplantContent` of one primitive of the
 * group or line, and the interactive SVG as JSON in `data-excaliplant-content`:
 * `{ own, nodes: [[id, name, state, text], …], edges: [[id, from, to, at], …] }`.
 * Everything appears once, so the size follows that of the source. Both are
 * untrusted when they are read.
 * @module draw/content
 */

import { MAX_STATUS_TEXT, isStatusState } from "./status.mjs";

/** @typedef {import("./status.mjs").StatusValue} StatusValue */

/**
 * A hidden node or group. `name` is its label in one line, and `status` the one
 * from the render.
 * @typedef {{ id: string, name: string, status: StatusValue | null }} HiddenNode
 */

/**
 * An edge as in the source, with the IDs of its real ends. `at` is its place
 * among all edges that the expanded diagram draws, from 0.
 * @typedef {{ id: string, from: string, to: string, at: number }} SourceEdge
 */

/**
 * @typedef {object} Content
 * @property {boolean} own Whether the group has a status of its own.
 * @property {HiddenNode[]} nodes Hidden nodes and groups at any depth, in source order.
 * @property {SourceEdge[]} edges In a group the edges within it, at a line those that it stands for.
 */

/** Most entries of a list that are read. */
const MAX_ENTRIES = 100_000;

/**
 * The short form for the scene.
 * @param {Partial<Content>} content
 * @returns {object}
 */
export function packContent({ own = false, nodes = [], edges = [] }) {
  return {
    ...(own && { own }),
    ...(nodes.length && {
      nodes: nodes.map(({ id, name, status }) => {
        const entry = [id, name === id ? null : name, status?.state ?? null, status?.text ?? null];
        while (entry.at(-1) === null) entry.pop();
        return entry;
      }),
    }),
    ...(edges.length && { edges: edges.map(({ id, from, to, at }) => [id, from, to, at]) }),
  };
}

/** @param {unknown} list @returns {unknown[][]} */
const entriesOf = (list) =>
  Array.isArray(list) ? list.slice(0, MAX_ENTRIES).filter((entry) => Array.isArray(entry)) : [];

/** @param {unknown} value @returns {value is string} */
const isText = (value) =>
  typeof value === "string" && value.trim() !== "" && value.length <= MAX_STATUS_TEXT;

/**
 * Read the short form. Entries that are not well formed are left out.
 * @param {unknown} value
 * @returns {Content | null}
 */
export function readContent(value) {
  if (typeof value !== "object" || value === null) return null;
  const own = (/** @type {string} */ key) =>
    Object.hasOwn(value, key) ? /** @type {any} */ (value)[key] : undefined;
  /** @type {HiddenNode[]} */
  const nodes = [];
  for (const [id, name, state, text] of entriesOf(own("nodes"))) {
    if (typeof id !== "string") continue;
    const status = isStatusState(state) ? { state, ...(isText(text) && { text }) } : null;
    nodes.push({ id, name: isText(name) ? name : id, status });
  }
  /** @type {SourceEdge[]} */
  const edges = [];
  for (const [id, from, to, at] of entriesOf(own("edges")))
    if (
      typeof id === "string" &&
      typeof from === "string" &&
      typeof to === "string" &&
      typeof at === "number" &&
      Number.isSafeInteger(at) &&
      at >= 0
    )
      edges.push({ id, from, to, at });
  const isOwn = own("own") === true;
  return isOwn || nodes.length || edges.length ? { own: isOwn, nodes, edges } : null;
}

/**
 * The content that an element of an interactive SVG names.
 * @param {{ getAttribute(name: string): string | null }} el
 * @returns {Content | null}
 */
export function contentOf(el) {
  const text = el.getAttribute("data-excaliplant-content");
  if (text === null) return null;
  try {
    return readContent(JSON.parse(text));
  } catch {
    return null;
  }
}
