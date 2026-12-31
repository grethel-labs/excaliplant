/**
 * Public identity of the nodes, groups and edges of a graph model. It depends
 * on what the author wrote, never on the drawing order or on other elements.
 * @module model/identity
 */

import { DEFAULT_LIMITS, METADATA_PER_ELEMENT } from "../core/limits.mjs";
import { LimitError } from "../core/errors.mjs";
import { boundedToken, idSegment } from "../core/hash.mjs";

/**
 * @typedef {object} Identity
 * @property {import("../draw/canvas.mjs").LogicalElement} element Public metadata.
 * @property {string} token Unambiguous token for scene IDs.
 */

/**
 * Identify every node and edge, including hidden ones.
 *
 * - A node or group has the ID from the source. One without an ID in the source
 *   is numbered within the node it belongs to: `orders.note#1`.
 * - An edge has the author's ID, or `<from>-><to>#<n>`, where `n` counts the
 *   edges of the same ordered pair in source order.
 *
 * IDs are unique among nodes and groups, and among edges. When a hostile name
 * makes two readable IDs equal, the later one takes the next free number. Tokens
 * keep the names apart and need no such correction.
 * @param {import("./graph.mjs").GraphModel} model
 * @param {number} [maxLength] Maximum total length of the IDs.
 * @returns {{ nodes: Map<string, Identity>, edges: Map<string, Identity> }} Both by the ID in the model.
 */
export function identifyGraph(
  model,
  maxLength = DEFAULT_LIMITS.maxElements * METADATA_PER_ELEMENT,
) {
  let length = 0;
  /** Names repeat in every edge, so check the size before building an ID. @param {string[]} names */
  const reserve = (...names) => {
    for (const name of names) length += name.length;
    if (length > maxLength) throw new LimitError(`Element IDs exceed ${maxLength} characters`);
  };

  /** @type {Map<string, Identity>} */
  const nodes = new Map();
  const nodeId = numbering();
  const nodeToken = numbering();
  for (const node of model.nodes.values()) if (!node.generated) nodeId.used.add(node.id);
  for (const node of model.nodes.values()) {
    let id = node.id;
    let token = boundedToken(`n-${idSegment(id)}`);
    if (node.generated) {
      const { name, owner } = node.generated;
      const of = owner === null ? null : nodes.get(owner);
      reserve(name, of?.element.id ?? "");
      id = nodeId.next(of ? `${of.element.id}.${name}` : name);
      token = boundedToken(nodeToken.next(`g-${of?.token ?? "r"}-${idSegment(name)}`, "-"));
    }
    reserve(id);
    nodes.set(node.id, { element: { kind: node.container ? "group" : "node", id }, token });
  }

  /** @type {Map<string, Identity>} */
  const edges = new Map();
  const edgeId = numbering();
  const edgeToken = numbering();
  /** The first edge with an author ID owns it. @type {Map<string, string>} */
  const owners = new Map();
  for (const edge of model.edges) {
    if (edge.authorId !== null && !owners.has(edge.authorId)) owners.set(edge.authorId, edge.id);
  }
  for (const id of owners.keys()) edgeId.used.add(id);
  for (const edge of model.edges) {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (!from || !to) continue;
    const ends = { from: from.element.id, to: to.element.id };
    reserve(ends.from, ends.to);
    const pair = `${ends.from}->${ends.to}`;
    const pairToken = `e-${from.token}-${to.token}`;
    if (edge.authorId !== null && owners.get(edge.authorId) === edge.id) {
      edgeId.skip(pair);
      edgeToken.skip(pairToken);
      edges.set(edge.id, {
        element: { kind: "edge", id: edge.authorId, ...ends },
        token: boundedToken(`k-${idSegment(edge.authorId)}`),
      });
    } else {
      edges.set(edge.id, {
        element: { kind: "edge", id: edgeId.next(pair), ...ends },
        token: edgeToken.next(pairToken, "-"),
      });
    }
  }
  return { nodes, edges };
}

/** Count per prefix, passing over names that are taken. */
function numbering() {
  /** @type {Map<string, number>} */
  const counts = new Map();
  /** @type {Set<string>} */
  const used = new Set();
  /** @param {string} prefix */
  const skip = (prefix) => {
    const n = (counts.get(prefix) ?? 0) + 1;
    counts.set(prefix, n);
    return n;
  };
  return {
    used,
    skip,
    /** @param {string} prefix @param {string} [separator] */
    next(prefix, separator = "#") {
      let id = `${prefix}${separator}${skip(prefix)}`;
      while (used.has(id)) id = `${prefix}${separator}${skip(prefix)}`;
      used.add(id);
      return id;
    },
  };
}
