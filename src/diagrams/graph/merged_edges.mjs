/**
 * Edges of collapsed groups. An edge to a hidden node ends at the collapsed
 * group instead. Several such edges between the same two, in the same
 * direction, become one line with their number.
 * @module diagrams/graph/merged_edges
 */

import { GraphEdge } from "../../model/graph.mjs";
import { LimitError } from "../../core/errors.mjs";
import { maxIdLength } from "../../core/limits.mjs";

/** @typedef {import("../../model/graph.mjs").GraphModel} GraphModel */
/** @typedef {import("../../model/identity.mjs").Identity} Identity */
/** Notes on links that a merged line shows. */
const SHOWN_NOTES = 3;
/**
 * Edges that become one line. `turned` holds those written from `to` to `from`.
 * @typedef {{ edges: GraphEdge[], turned: Set<GraphEdge>, from: string, to: string, arrow: "->" | "--" | "<->", note: boolean }} Bundle
 */

/**
 * Lead edges of hidden nodes to their collapsed groups and merge parallel ones.
 * Edges within a group, and those from a group to its own content, disappear.
 *
 * - An edge that stays alone keeps its ID, its labels and its style.
 * - A merged line gets the ID `<from>-><to>#merged`, from the start to the head.
 *   Lines without heads have `--` and lines with two heads `<->`. An ID that an
 *   edge of the source has is passed over: `a->b#merged#2`.
 * @param {GraphModel} model
 * @param {{ nodes: Map<string, Identity>, edges: Map<string, Identity> }} identities
 *   The entries of edges that end elsewhere now are replaced, merged ones are added.
 * @param {Map<string, string>} shownAs Collapsed group of each hidden node, by internal ID.
 * @returns {GraphEdge[]} Edges of the source that are not drawn as such.
 */
export function mergeEdges(model, identities, shownAs) {
  /** @type {GraphEdge[]} */
  const dropped = [];
  /** @type {Map<string, Bundle>} */
  const bundles = new Map();
  /** @type {(GraphEdge | Bundle)[]} */
  const kept = [];
  const order = new Map([...model.nodes.keys()].map((id, i) => [id, i]));

  for (const edge of model.edges) {
    const from = shownAs.get(edge.from) ?? edge.from;
    const to = shownAs.get(edge.to) ?? edge.to;
    if (from === edge.from && to === edge.to) {
      kept.push(edge);
      continue;
    }
    if (from === to) {
      dropped.push(edge);
      continue;
    }
    if (edge.hidden || !order.has(from) || !order.has(to)) {
      redirect(edge, from, to, identities);
      kept.push(edge);
      continue;
    }
    // Bring both ways of writing an arrow into one form.
    const both = !!edge.startHead === !!edge.endHead;
    const turned = both
      ? /** @type {number} */ (order.get(from)) > /** @type {number} */ (order.get(to))
      : !!edge.startHead;
    const [a, b] = turned ? [to, from] : [from, to];
    const arrow = !both ? "->" : edge.startHead ? "<->" : "--";
    const note = !!edge.data.note;
    const key = JSON.stringify([a, b, arrow, note]);
    let bundle = bundles.get(key);
    if (!bundle) {
      bundle = { edges: [], turned: new Set(), from: a, to: b, arrow, note };
      bundles.set(key, bundle);
      kept.push(bundle);
    }
    bundle.edges.push(edge);
    if (turned) bundle.turned.add(edge);
  }

  const used = new Set([...identities.edges.values()].map((i) => i.element.id));
  const limit = maxIdLength(identities.nodes.size + identities.edges.size);
  let length = 0;
  model.edges = kept.map((item) => {
    if (item instanceof GraphEdge) return item;
    const { edges, from, to, arrow, note } = item;
    if (edges.length === 1) {
      const [edge] = edges;
      redirect(
        edge,
        shownAs.get(edge.from) ?? edge.from,
        shownAs.get(edge.to) ?? edge.to,
        identities,
      );
      return edge;
    }
    dropped.push(...edges);
    const merged = mergedEdge(item, model.direction === "LR");
    const [start, end] = [from, to].map((id) => /** @type {Identity} */ (identities.nodes.get(id)));
    const base = `${start.element.id}${arrow}${end.element.id}#merged`;
    length += base.length;
    if (length > limit) throw new LimitError("The names of nodes and edges are too long");
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}#${n}`;
    used.add(id);
    const kind = `${arrow === "->" ? "a" : arrow === "--" ? "l" : "b"}${note ? "n" : ""}`;
    identities.edges.set(merged.id, {
      element: {
        kind: "edge",
        id,
        from: start.element.id,
        to: end.element.id,
        count: edges.length,
      },
      token: `m-${start.token}-${end.token}-${kind}`,
    });
    return merged;
  });
  return dropped;
}

/**
 * @param {GraphEdge} edge
 * @param {string} from
 * @param {string} to
 * @param {{ nodes: Map<string, Identity>, edges: Map<string, Identity> }} identities
 */
function redirect(edge, from, to, identities) {
  edge.from = from;
  edge.to = to;
  const identity = identities.edges.get(edge.id);
  const start = identities.nodes.get(from);
  const end = identities.nodes.get(to);
  if (!identity || !start || !end) return;
  identities.edges.set(edge.id, {
    ...identity,
    element: { ...identity.element, from: start.element.id, to: end.element.id },
  });
}

/**
 * One line for several edges. It has what all of them have in common.
 * @param {Bundle} bundle
 * @param {boolean} lr Whether the diagram runs from left to right.
 * @returns {GraphEdge}
 */
function mergedEdge({ edges, turned, from, to, arrow, note }, lr) {
  const [first] = edges;
  /** @template T @param {(e: GraphEdge) => T} read @param {T} otherwise @returns {T} */
  const common = (read, otherwise) => {
    const value = read(first);
    return edges.every((e) => read(e) === value) ? value : otherwise;
  };
  const label = common((e) => (e.data.linkNotes ? e.data.linkNotes.label : e.label), null);
  const count = `×${edges.length}`;
  const notes = [...new Set(edges.flatMap((e) => e.data.linkNotes?.texts ?? []))];
  const shown = notes.slice(0, SHOWN_NOTES);
  if (notes.length > shown.length) shown.push(`(+${notes.length - shown.length})`);
  // The line runs the way that the first edge had in the source.
  const against = lr ? "left" : "up";
  const isAgainst = turned.has(first) !== (first.direction === against);
  return new GraphEdge(`${first.id}m`, from, to, {
    startHead:
      arrow === "<->" ? common((e) => (turned.has(e) ? e.endHead : e.startHead), "arrow") : null,
    endHead:
      arrow === "--" ? null : common((e) => (turned.has(e) ? e.startHead : e.endHead), "arrow"),
    lineStyle: common((e) => e.lineStyle, "solid"),
    bold: common((e) => e.bold, false),
    color: common((e) => e.color, null),
    thickness: common((e) => e.thickness, null),
    role: common((e) => e.role, "edge"),
    length: common((e) => e.length, 2),
    direction: isAgainst ? against : null,
    label: [label ? `${label}${label.includes("\n") ? "\n" : " "}${count}` : count, ...shown].join(
      "\n",
    ),
    data: { literal: first.data.literal, ...(note && { note }), parts: edges },
  });
}
