/**
 * Positions that people chose for nodes and groups. They come from the render
 * option `positions` or from `position` in graph data, and are untrusted.
 * @module model/positions
 */

import { POSITION_LIMITS } from "../core/limits.mjs";
import { identifyGraph } from "./identity.mjs";

/** @typedef {import("./graph.mjs").GraphModel} GraphModel */
/** @typedef {import("./graph.mjs").GraphNode} GraphNode */

/**
 * The upper left corner of a node or of the frame of a group, in the coordinates
 * of the scene: what `layout.nodes[id]` or `layout.groups[id]` plus
 * `layout.origin` gives.
 * @typedef {{ x: number, y: number }} Position
 */

/**
 * Positions by the ID of the node or group. Plain JSON that a host can store.
 * @typedef {Record<string, Position>} Positions
 */

/** How many IDs a message names. */
const NAMED = 3;

/** @param {unknown} v @returns {v is number} */
const usable = (v) => typeof v === "number" && Math.abs(v) <= POSITION_LIMITS.maxCoordinate;

/**
 * Read one position.
 * @param {unknown} value
 * @returns {Position | null} null when it is none.
 */
export function readPosition(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const [x, y] = ["x", "y"].map((key) =>
    Object.hasOwn(value, key) ? /** @type {any} */ (value)[key] : undefined,
  );
  return usable(x) && usable(y) ? { x, y } : null;
}

/**
 * The chosen positions of the elements that `model` has. The option wins over
 * the position in the data. Entries that cannot be used are reported and left out.
 * @param {unknown} option Value of the render option.
 * @param {GraphModel} model
 * @param {import("../core/diagnostics.mjs").Diagnostics} [diagnostics]
 * @returns {Map<GraphNode, Position>}
 */
export function readPositions(option, model, diagnostics) {
  /** @type {Map<GraphNode, Position>} */
  const out = new Map();
  for (const n of model.nodes.values())
    if (!n.removed && n.data.position) out.set(n, n.data.position);
  if (option === undefined || option === null) return out;
  if (typeof option !== "object" || Array.isArray(option)) {
    diagnostics?.warn("positions was not used: it is not an object");
    return out;
  }
  /** @type {Map<string, GraphNode>} */
  const byId = new Map();
  for (const [key, { element }] of identifyGraph(model).nodes) {
    const node = /** @type {GraphNode} */ (model.nodes.get(key));
    if (!node.removed) byId.set(element.id, node);
  }
  /** @type {{ unknown: string[], invalid: string[] }} */
  const left = { unknown: [], invalid: [] };
  for (const id of Object.keys(option)) {
    const value = /** @type {Record<string, unknown>} */ (option)[id];
    if (value === null || value === undefined) continue;
    const node = byId.get(id);
    const position = node && readPosition(value);
    if (!node) left.unknown.push(id);
    else if (!position) left.invalid.push(id);
    else out.set(node, position);
  }
  if (left.unknown.length)
    diagnostics?.warn(`positions: the diagram has no node or group ${names(left.unknown)}`);
  if (left.invalid.length)
    diagnostics?.warn(
      `positions: x and y must be numbers up to ${POSITION_LIMITS.maxCoordinate} for ${names(left.invalid)}`,
    );
  return out;
}

/**
 * Say which nodes had to stay below one with a position.
 * @param {GraphNode[]} covered
 * @param {GraphModel} model
 * @param {import("../core/diagnostics.mjs").Diagnostics} [diagnostics]
 */
export function warnCovered(covered, model, diagnostics) {
  if (!covered.length) return;
  const { nodes } = identifyGraph(model);
  const ids = covered.map((n) => nodes.get(n.id)?.element.id ?? n.id);
  diagnostics?.warn(`positions: an element with a position covers ${names(ids)}`);
}

/** @param {string[]} ids */
function names(ids) {
  const shown = ids
    .slice(0, NAMED)
    .map((id) => JSON.stringify(id.length > 60 ? `${id.slice(0, 57)}...` : id));
  const more = ids.length - shown.length;
  return shown.join(", ") + (more ? ` and ${more} more` : "");
}
