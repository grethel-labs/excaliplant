/**
 * Positions that people chose for nodes and groups. They come from the render
 * option `positions` or from `position` in graph data, and are untrusted.
 * @module model/positions
 */

import { POSITION_LIMITS } from "../core/limits.mjs";
import { offsetsIn } from "./collapsed_layout.mjs";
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
 * Positions of what a collapsed group hides, for a person who moves the group:
 * they have to go along. In scene coordinates.
 * @typedef {object} HiddenPositions
 * @property {Position} corner Upper left corner of the group if it were expanded.
 * @property {Positions} positions
 */

/**
 * The chosen positions of the elements that `model` has. The option wins over
 * the position in the data. Entries that cannot be used are reported and left out.
 * @param {unknown} option Value of the render option.
 * @param {GraphModel} model
 * @param {import("../core/diagnostics.mjs").Diagnostics} [diagnostics]
 * @returns {{ shown: Map<GraphNode, Position>, hidden: Map<GraphNode, Position> }}
 *   `hidden` are those in collapsed groups. They count again when the group is expanded.
 */
export function readPositions(option, model, diagnostics) {
  const out = { shown: new Map(), hidden: new Map() };
  const within = [...(model.collapsed?.within.keys() ?? [])];
  for (const [nodes, into] of /** @type {const} */ ([
    [model.nodes.values(), out.shown],
    [within, out.hidden],
  ]))
    for (const n of nodes) if (!n.removed && n.data.position) into.set(n, n.data.position);
  if (option === undefined || option === null) return out;
  if (typeof option !== "object" || Array.isArray(option)) {
    diagnostics?.warn("positions was not used: it is not an object");
    return out;
  }
  /** @type {Map<string, GraphNode>} */
  const byId = new Map();
  const ids = identifyGraph(model).nodes;
  for (const node of [...model.nodes.values(), ...within])
    if (!node.removed) byId.set(/** @type {any} */ (ids.get(node.id)).element.id, node);
  /** @type {{ unknown: string[], invalid: string[] }} */
  const left = { unknown: [], invalid: [] };
  for (const id of Object.keys(option)) {
    const value = /** @type {Record<string, unknown>} */ (option)[id];
    if (value === null || value === undefined) continue;
    const node = byId.get(id);
    const position = node && readPosition(value);
    if (!node) left.unknown.push(id);
    else if (!position) left.invalid.push(id);
    else (model.nodes.has(node.id) ? out.shown : out.hidden).set(node, position);
  }
  if (left.unknown.length)
    diagnostics?.warn(`positions: the diagram has no node or group ${names(left.unknown)}`);
  if (left.invalid.length)
    diagnostics?.warn(
      `positions: x and y must be numbers up to ${POSITION_LIMITS.maxCoordinate} for ${names(left.invalid)}`,
    );
  return out;
}

/** About what a group needs beside and above its content. */
const BORDER = { x: 32, y: 72 };

/**
 * What the collapsed groups of a laid-out model hide that has a position.
 * @param {GraphModel} model
 * @param {Map<GraphNode, Position>} shown
 * @param {Map<GraphNode, Position>} hidden
 * @returns {Map<GraphNode, HiddenPositions>} By collapsed group.
 */
export function hiddenPositions(model, shown, hidden) {
  /** @type {Map<GraphNode, HiddenPositions>} */
  const out = new Map();
  if (!hidden.size) return out;
  const { nodes } = identifyGraph(model);
  const idOf = (/** @type {GraphNode} */ n) => /** @type {any} */ (nodes.get(n.id)).element.id;
  for (const [group, parts] of model.collapsed?.hidden ?? []) {
    // The outermost first, like the arranger does it.
    const pinned = parts.filter((n) => hidden.has(n)).sort((a, b) => a.depth - b.depth);
    if (!pinned.length) continue;
    const at = (/** @type {GraphNode} */ n) => /** @type {Position} */ (hidden.get(n));
    let corner = shown.get(group);
    if (!corner && model.hiddenLayouts) {
      const offsets = offsetsIn(idOf(group), model.hiddenLayouts);
      const first = pinned.find((n) => offsets.has(idOf(n)));
      const off = first && offsets.get(idOf(first));
      if (first && off) corner = { x: at(first).x - off.x, y: at(first).y - off.y };
    }
    corner ??= {
      x: Math.min(...pinned.map((n) => at(n).x - BORDER.x * (n.depth - group.depth))),
      y: Math.min(...pinned.map((n) => at(n).y - BORDER.y * (n.depth - group.depth))),
    };
    const positions = Object.fromEntries(pinned.map((n) => [idOf(n), { ...at(n) }]));
    out.set(group, { corner: { ...corner }, positions });
  }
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
