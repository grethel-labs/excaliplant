/**
 * Paths through the nodes, groups and edges of a scene. Works without a DOM.
 * @module browser/path_graph
 */

import { sceneDocument } from "./scene_diff.mjs";

/** Longest path, in nodes or edges, and most states that one call accepts. */
export const MAX_PATH_ITEMS = 10000;

/** @typedef {import("./scene_diff.mjs").Scene} Scene */

/**
 * A path through a diagram, as nodes in order and optionally edges.
 * @typedef {object} PathInput
 * @property {string[]} [nodes] IDs of nodes or groups, in the order of the path.
 *   Between two of them the first edge that links them is used, in either direction.
 * @property {string[]} [edges] IDs of edges. An edge between two consecutive
 *   nodes is used there, and so chooses between parallel edges. Any other edge
 *   is highlighted with its two ends.
 * @property {Record<string, PathState>} [states] State by node, group or edge ID.
 *   An ID that names both a node and an edge applies to both.
 */

/** @typedef {"ok" | "failed" | "unknown"} PathState */

/**
 * What of a path the diagram does not have.
 * - `node`: no node or group with this ID in `id`.
 * - `edge`: no edge with this ID in `id`.
 * - `step`: both nodes exist, but no edge links `from` and `to`.
 * @typedef {{ kind: "node" | "edge", id: string } | { kind: "step", from: string, to: string }} MissingStep
 */

/**
 * @typedef {object} PathEdge
 * @property {string} id
 * @property {string} from
 * @property {string} to
 */

/**
 * The nodes, groups and edges that a diagram has, in drawing order.
 * @typedef {object} PathIndex
 * @property {Set<string>} vertices IDs of nodes and groups.
 * @property {PathEdge[]} edges Edges whose two ends exist, each ID once.
 */

/** @param {unknown} value */
const text = (value) => (typeof value === "string" ? value : undefined);

/**
 * Collect the logical elements from `{ kind, id, from?, to? }` entries in
 * drawing order. Entries that are not well formed are ignored, an edge needs
 * both of its ends.
 * @param {Iterable<{ kind?: unknown, id?: unknown, from?: unknown, to?: unknown } | null | undefined>} entries
 * @returns {PathIndex}
 */
export function createPathIndex(entries) {
  /** @type {Set<string>} */
  const vertices = new Set();
  /** @type {Map<string, PathEdge>} */
  const found = new Map();
  for (const entry of entries) {
    const id = text(entry?.id);
    if (id === undefined) continue;
    if (entry?.kind === "node" || entry?.kind === "group") vertices.add(id);
    else if (entry?.kind === "edge" && !found.has(id)) {
      const from = text(entry.from);
      const to = text(entry.to);
      if (from !== undefined && to !== undefined) found.set(id, { id, from, to });
    }
  }
  const edges = [...found.values()].filter(
    ({ from, to }) => vertices.has(from) && vertices.has(to),
  );
  return { vertices, edges };
}

/**
 * The logical elements of a scene, from `customData.excaliplantElement`.
 * Deleted elements and edges that were not drawn do not count.
 * @param {Scene} scene
 * @returns {PathIndex}
 */
export function indexScene(scene) {
  const { elements } = sceneDocument(scene);
  return createPathIndex(
    elements.map((el) => (el?.isDeleted ? null : el?.customData?.excaliplantElement)),
  );
}

/**
 * Edges between ordered pairs, in source order.
 * @param {PathIndex} index
 * @returns {Map<string, Map<string, PathEdge[]>>}
 */
function pairs(index) {
  /** @type {Map<string, Map<string, PathEdge[]>>} */
  const forward = new Map();
  for (const edge of index.edges) {
    let row = forward.get(edge.from);
    if (!row) forward.set(edge.from, (row = new Map()));
    const list = row.get(edge.to);
    if (list) list.push(edge);
    else row.set(edge.to, [edge]);
  }
  return forward;
}

/**
 * @typedef {object} Found
 * @property {string[]} nodes IDs of the nodes, from the start to the end.
 * @property {string[]} edges IDs of the edges between them, one fewer than nodes.
 */

/**
 * The shortest path between two nodes or groups of a scene, ready for
 * `highlightPath()`. It reads the scene, so a render result, its Excalidraw
 * document or the document of a worker all work, and needs no DOM.
 *
 * - Edges count in both directions unless `directed` is true. Then an edge can
 *   only be followed from its start to its end.
 * - Between two nodes with several edges, the first one in drawing order is
 *   used, and one drawn in the direction of the path comes before one drawn
 *   against it. Of several shortest paths, the one that visits the edges first
 *   in drawing order wins, edges in their direction before the others. The result is always the same for the same scene.
 * - A group is a node like any other. It is linked by the edges that end at it
 *   and is not linked to what it contains.
 * - Edges that were not drawn, for example hidden ones, do not exist here.
 * - The search is linear in the number of nodes and edges. It copes with cycles.
 *
 * @param {Scene} scene
 * @param {string} from ID of the first node or group.
 * @param {string} to ID of the last node or group.
 * @param {{ directed?: boolean }} [options] `directed` defaults to `false`.
 * @returns {Found | null} `null` if one of the IDs is unknown or there is no way.
 * @throws {TypeError} For IDs that are not strings or a value that is no scene.
 * @public
 */
export function findPath(scene, from, to, options = {}) {
  if (typeof from !== "string" || typeof to !== "string") {
    throw new TypeError("Expected the IDs of two nodes");
  }
  return shortestPath(indexScene(scene), from, to, options?.directed === true);
}

/**
 * @param {PathIndex} index
 * @param {string} from
 * @param {string} to
 * @param {boolean} directed
 * @returns {Found | null}
 */
export function shortestPath(index, from, to, directed) {
  const { vertices } = index;
  if (!vertices.has(from) || !vertices.has(to)) return null;
  if (from === to) return { nodes: [from], edges: [] };
  /** @type {Map<string, { edge: PathEdge, next: string }[]>} */
  const adjacent = new Map();
  /** @param {string} at @param {PathEdge} edge @param {string} next */
  const link = (at, edge, next) => {
    const list = adjacent.get(at);
    if (list) list.push({ edge, next });
    else adjacent.set(at, [{ edge, next }]);
  };
  // Edges are followed in their direction first, so that of parallel edges the
  // one drawn the way the path goes wins, as with `highlightPath()`.
  for (const edge of index.edges) if (edge.from !== edge.to) link(edge.from, edge, edge.to);
  if (!directed) {
    for (const edge of index.edges) if (edge.from !== edge.to) link(edge.to, edge, edge.from);
  }
  /** @type {Map<string, { before: string, edge: PathEdge } | null>} */
  const reached = new Map([[from, null]]);
  const queue = [from];
  for (let head = 0; head < queue.length && !reached.has(to); head++) {
    const at = queue[head];
    for (const { edge, next } of adjacent.get(at) ?? []) {
      if (reached.has(next)) continue;
      reached.set(next, { before: at, edge });
      queue.push(next);
    }
  }
  if (!reached.has(to)) return null;
  /** @type {string[]} */
  const nodes = [to];
  /** @type {string[]} */
  const edges = [];
  for (let step = reached.get(to); step; step = reached.get(step.before)) {
    nodes.push(step.before);
    edges.push(step.edge.id);
  }
  return { nodes: nodes.reverse(), edges: edges.reverse() };
}

const STATES = new Set(["ok", "failed", "unknown"]);

/**
 * @param {unknown} list
 * @param {string} what
 * @returns {string[]}
 */
function checkIds(list, what) {
  if (list === undefined || list === null) return [];
  if (
    !Array.isArray(list) ||
    list.length > MAX_PATH_ITEMS ||
    !list.every((id) => typeof id === "string")
  ) {
    throw new TypeError(`Expected ${what} as an array of at most ${MAX_PATH_ITEMS} strings`);
  }
  return list;
}

/**
 * Check what a host passes. Unknown IDs are fine, wrong types are not.
 * @param {unknown} path
 * @returns {{ nodes: string[], edges: string[], states: Map<string, PathState> }}
 */
export function checkPath(path) {
  const proto = typeof path === "object" && path !== null ? Object.getPrototypeOf(path) : 0;
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError("Expected a path object with nodes, edges and states");
  }
  const value = /** @type {Record<string, unknown>} */ (path);
  const nodes = checkIds(Object.hasOwn(value, "nodes") ? value.nodes : undefined, "nodes");
  const edges = checkIds(Object.hasOwn(value, "edges") ? value.edges : undefined, "edges");
  /** @type {Map<string, PathState>} */
  const states = new Map();
  const given = Object.hasOwn(value, "states") ? value.states : undefined;
  if (given !== undefined && given !== null) {
    const entries = typeof given === "object" ? Object.entries(given) : null;
    if (!entries || entries.length > MAX_PATH_ITEMS) {
      throw new TypeError(`Expected states as an object with at most ${MAX_PATH_ITEMS} entries`);
    }
    for (const [id, state] of entries) {
      if (typeof state !== "string" || !STATES.has(state)) {
        throw new TypeError("A state is ok, failed or unknown");
      }
      states.set(id, /** @type {PathState} */ (state));
    }
  }
  return { nodes, edges, states };
}

/**
 * @typedef {object} ResolvedPath
 * @property {Map<string, PathState | null>} nodes Nodes and groups to emphasize.
 * @property {Map<string, { state: PathState | null, forward: boolean }>} edges
 *   Edges to emphasize. `forward` is false for an edge that the path follows
 *   against its direction, or whose direction is not known.
 * @property {MissingStep[]} missing
 */

/**
 * Match a path against what a diagram has. Never throws for unknown IDs.
 * @param {PathIndex} index
 * @param {ReturnType<typeof checkPath>} path
 * @returns {ResolvedPath}
 */
export function resolvePath(index, path) {
  const { vertices } = index;
  const forward = pairs(index);
  /** @type {Map<string, PathEdge>} */
  const byId = new Map(index.edges.map((edge) => [edge.id, edge]));
  /** @type {ResolvedPath} */
  const out = { nodes: new Map(), edges: new Map(), missing: [] };
  /** @type {Set<string>} */
  const reported = new Set();
  /** @param {MissingStep} step */
  const report = (step) => {
    const key = JSON.stringify(step);
    if (reported.has(key)) return;
    reported.add(key);
    out.missing.push(step);
  };
  /** @param {string} id */
  const addNode = (id) => out.nodes.set(id, path.states.get(id) ?? null);
  /** @param {PathEdge} edge @param {boolean} along */
  const addEdge = (edge, along) => {
    if (!out.edges.has(edge.id)) {
      out.edges.set(edge.id, { state: path.states.get(edge.id) ?? null, forward: along });
    }
  };

  /** Explicit edges, by the ordered pair they link. @type {Map<string, PathEdge[]>} */
  const chosen = new Map();
  for (const id of path.edges) {
    const edge = byId.get(id);
    if (!edge) {
      report({ kind: "edge", id });
      continue;
    }
    for (const key of [`${edge.from}\n${edge.to}`, `${edge.to}\n${edge.from}`]) {
      const list = chosen.get(key);
      if (list) list.push(edge);
      else chosen.set(key, [edge]);
    }
  }
  /** @type {Set<string>} */
  const covered = new Set();
  /** The ordered pairs that the path goes along. @type {Set<string>} */
  const went = new Set();

  /** @type {string | null} */
  let last = null;
  for (const id of path.nodes) {
    if (!vertices.has(id)) {
      report({ kind: "node", id });
      last = null;
      continue;
    }
    addNode(id);
    if (last !== null && last !== id) {
      const [a, b] = [last, id];
      went.add(`${a}\n${b}`);
      const explicit = chosen.get(`${a}\n${b}`)?.[0];
      const edge = explicit ?? forward.get(a)?.get(b)?.[0] ?? forward.get(b)?.get(a)?.[0];
      if (edge) {
        addEdge(edge, edge.from === a);
        covered.add(edge.id);
      } else {
        report({ kind: "step", from: a, to: b });
      }
    }
    last = id;
  }
  // Explicit edges that no pair of nodes asked for stand for themselves.
  for (const id of path.edges) {
    const edge = byId.get(id);
    if (!edge || covered.has(id) || out.edges.has(id)) continue;
    // Against the direction of the edge only if the path goes that way.
    const against = went.has(`${edge.to}\n${edge.from}`) && !went.has(`${edge.from}\n${edge.to}`);
    addEdge(edge, !against);
    addNode(edge.from);
    addNode(edge.to);
  }
  return out;
}
