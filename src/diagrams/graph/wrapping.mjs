/** @typedef {import("elkjs/lib/elk-api.js").ElkNode} ElkNode */
/** @typedef {import("elkjs/lib/elk-api.js").ElkExtendedEdge} ElkEdge */
/** @typedef {import("elkjs/lib/elk-api.js").ElkPoint} ElkPoint */
/** @typedef {import("elkjs/lib/elk-api.js").ElkShape} ElkShape */
/** @typedef {import("elkjs/lib/elk-api.js").ElkEdgeSection} ElkSection */

// Wrapping runs a second layered layout. Keep it to modest flat graphs even
// when the caller raises the regular parse limits.
export const MAX_WRAP_NODES = 128;
const MAX_WRAP_EDGES = 256;
const EPSILON = 1e-6;
const LABEL_NODE = "__wrap_label__";
const END_PLACEMENTS = new Set(["HEAD", "TAIL"]);

/**
 * @typedef {object} LabelSplit
 * @property {string} node Stand-in node that holds the centre label's place.
 * @property {string} first Half from the edge's source to the stand-in.
 * @property {string} second Half from the stand-in to the edge's target.
 * @property {ElkEdge} edge The original edge, without layout results.
 * @property {any} label The original centre label.
 *
 * @typedef {object} WrappingInput
 * @property {ElkNode} graph Input for the wrapping run.
 * @property {LabelSplit[]} splits Centre-labelled edges replaced by stand-ins.
 * @property {boolean} vertical Whether layers stack downwards.
 * @property {number} gap Space between an edge and its label.
 */

/**
 * ELK never wraps next to an edge-label dummy layer, so a chain whose links all
 * carry centre labels cannot wrap at all. For the wrapping run, each such label
 * becomes a node of the label's size, split into two unlabelled halves. The
 * halves meet the stand-in at ports on one border, so the joined route runs
 * along the label's side as it does in the regular layout.
 * @param {ElkNode} wrapped The copied input, changed in place.
 * @param {boolean} vertical
 * @param {number} gap
 * @returns {LabelSplit[] | null}
 */
function splitCentreLabels(wrapped, vertical, gap) {
  const edges = /** @type {ElkEdge[]} */ (wrapped.edges);
  const ids = new Set([
    ...(wrapped.children ?? []).map((node) => node.id),
    ...edges.map((edge) => edge.id),
  ]);
  /** @type {LabelSplit[]} */
  const splits = [];
  /** @type {ElkEdge[]} */
  const kept = [];
  for (const edge of edges) {
    const labels = /** @type {any[]} */ (edge.labels ?? []);
    const centre = labels.filter(
      (label) => !END_PLACEMENTS.has(label.layoutOptions?.["elk.edgeLabels.placement"]),
    );
    if (centre.length !== 1) {
      kept.push(edge);
      continue;
    }
    const [label] = centre;
    const node = `${LABEL_NODE}${edge.id}`;
    const first = `${node}:in`;
    const second = `${node}:out`;
    const ports = [`${node}:north`, `${node}:south`];
    if ([node, first, second, ...ports].some((id) => ids.has(id))) return null;
    const width = label.width + (vertical ? gap : 0);
    const height = label.height + (vertical ? 0 : gap);
    // The route enters at the top-left corner and leaves at the bottom-left
    // (vertical) or top-right corner, leaving the label beside the line.
    const [inPort, outPort] = vertical
      ? [
          { id: ports[0], x: 0, y: 0, side: "NORTH" },
          { id: ports[1], x: 0, y: height, side: "SOUTH" },
        ]
      : [
          { id: ports[0], x: 0, y: 0, side: "WEST" },
          { id: ports[1], x: width, y: 0, side: "EAST" },
        ];
    wrapped.children?.push({
      id: node,
      width,
      height,
      layoutOptions: { "elk.portConstraints": "FIXED_POS" },
      ports: [inPort, outPort].map((port) => ({
        id: port.id,
        x: port.x,
        y: port.y,
        width: 0,
        height: 0,
        layoutOptions: { "elk.port.side": port.side },
      })),
    });
    const ends = labels.filter((l) => l !== label);
    const options = edge.layoutOptions ?? {};
    kept.push(
      {
        id: first,
        sources: edge.sources,
        targets: [inPort.id],
        labels: ends.filter((l) => l.layoutOptions?.["elk.edgeLabels.placement"] === "TAIL"),
        layoutOptions: { ...options },
      },
      {
        id: second,
        sources: [outPort.id],
        targets: edge.targets,
        labels: ends.filter((l) => l.layoutOptions?.["elk.edgeLabels.placement"] === "HEAD"),
        layoutOptions: { ...options },
      },
    );
    splits.push({ node, first, second, edge, label });
  }
  wrapped.edges = kept;
  return splits;
}

/**
 * Prepare an independent input before the regular run, which consumes its
 * argument.
 * @param {ElkNode} graph
 * @param {number} [aspectRatio]
 * @returns {WrappingInput | null}
 */
export function wrappingInput(graph, aspectRatio) {
  if (aspectRatio === undefined) return null;
  const { children, edges, layoutOptions } = graph;
  if (
    layoutOptions["elk.algorithm"] !== "layered" ||
    layoutOptions["elk.edgeRouting"] !== "ORTHOGONAL" ||
    children.length > MAX_WRAP_NODES ||
    !edges.length ||
    edges.length > MAX_WRAP_EDGES ||
    children.some((node) => node.children || node.ports) ||
    edges.some((edge) => edge.sources[0] === edge.targets[0])
  ) {
    return null;
  }
  const boundedRatio = Math.max(1 / 32, Math.min(32, aspectRatio));
  // The input consists of plain JSON data, including all nested option objects.
  const wrapped = JSON.parse(JSON.stringify(graph));
  wrapped.layoutOptions["elk.aspectRatio"] = String(boundedRatio);
  wrapped.layoutOptions["elk.layered.wrapping.strategy"] = "MULTI_EDGE";
  const vertical = layoutOptions["elk.direction"] !== "RIGHT";
  const spacing = Number(layoutOptions["elk.spacing.edgeLabel"]);
  const gap = Number.isFinite(spacing) && spacing >= 0 ? spacing : 0;
  const splits = splitCentreLabels(wrapped, vertical, gap);
  return splits ? { graph: wrapped, splits, vertical, gap } : null;
}

/** @param {ElkPoint[]} points */
function withoutRedundantPoints(points) {
  /** @type {ElkPoint[]} */
  const out = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && samePoint(last, p)) continue;
    const before = out[out.length - 2];
    if (
      before &&
      ((Math.abs(before.x - last.x) < EPSILON && Math.abs(last.x - p.x) < EPSILON) ||
        (Math.abs(before.y - last.y) < EPSILON && Math.abs(last.y - p.y) < EPSILON))
    ) {
      out[out.length - 1] = { x: p.x, y: p.y };
      continue;
    }
    out.push({ x: p.x, y: p.y });
  }
  return out;
}

/** @param {ElkSection[]} sections */
function sectionPoints(sections) {
  return sections.flatMap((s) => [s.startPoint, ...(s.bendPoints ?? []), s.endPoint]);
}

/**
 * Turn the wrapping run's output back into the shape of the regular input:
 * drop the stand-in nodes, join each pair of halves into one route through
 * the stand-in's ports, and put the centre label where the stand-in sat.
 * Returns null when the output does not have the expected parts; the caller
 * then keeps the regular layout.
 * @param {ElkNode} result
 * @param {WrappingInput} input
 * @returns {ElkNode | null}
 */
export function restoreWrapping(result, input) {
  if (!input.splits.length) return result;
  if (!Array.isArray(result.children) || !Array.isArray(result.edges)) return null;
  const standIns = new Set(input.splits.map((split) => split.node));
  const nodes = new Map(result.children.map((node) => [node?.id, node]));
  const edges = new Map(result.edges.map((edge) => [edge?.id, edge]));
  /** @type {Map<string, ElkEdge>} */
  const joined = new Map();
  for (const split of input.splits) {
    const node = nodes.get(split.node);
    const first = edges.get(split.first);
    const second = edges.get(split.second);
    if (!usableBox(node) || !first || !second) return null;
    if ((first.container ?? result.id) !== result.id) return null;
    if ((second.container ?? result.id) !== result.id) return null;
    const head = orderedSections(first);
    const tail = orderedSections(second);
    if (!head || !tail) return null;
    const points = withoutRedundantPoints([...sectionPoints(head), ...sectionPoints(tail)]);
    if (points.length < 2) return null;
    const { label } = split;
    const box = {
      ...label,
      x: node.x + (input.vertical ? input.gap : 0),
      y: node.y + (input.vertical ? 0 : input.gap),
    };
    joined.set(split.edge.id, {
      ...split.edge,
      container: result.id,
      sections: [
        {
          id: `${split.edge.id}_s0`,
          startPoint: points[0],
          bendPoints: points.slice(1, -1),
          endPoint: points[points.length - 1],
          incomingShape: head[0].incomingShape,
          outgoingShape: tail[tail.length - 1].outgoingShape,
        },
      ],
      labels: [box, ...(first.labels ?? []), ...(second.labels ?? [])],
    });
  }
  const halves = new Set(input.splits.flatMap((split) => [split.first, split.second]));
  return {
    ...result,
    children: result.children.filter((node) => !standIns.has(node?.id)),
    edges: [
      ...result.edges.filter((edge) => !halves.has(edge?.id)),
      ...input.splits.map((split) => /** @type {ElkEdge} */ (joined.get(split.edge.id))),
    ],
  };
}

/** @param {ElkPoint} a @param {ElkPoint} b */
function samePoint(a, b) {
  return Math.abs(a.x - b.x) < EPSILON && Math.abs(a.y - b.y) < EPSILON;
}

/** @param {ElkShape} box */
function usableBox(box) {
  return (
    box &&
    Number.isFinite(box.x) &&
    Number.isFinite(box.y) &&
    Number.isFinite(box.width) &&
    Number.isFinite(box.height) &&
    Number.isFinite(box.x + box.width) &&
    Number.isFinite(box.y + box.height) &&
    box.width > 0 &&
    box.height > 0
  );
}

/** @param {ElkPoint} p @param {ElkShape} node */
function onBorder(p, node) {
  const x = p.x - node.x;
  const y = p.y - node.y;
  return (
    x >= -EPSILON &&
    y >= -EPSILON &&
    x <= node.width + EPSILON &&
    y <= node.height + EPSILON &&
    (Math.abs(x) < EPSILON ||
      Math.abs(y) < EPSILON ||
      Math.abs(x - node.width) < EPSILON ||
      Math.abs(y - node.height) < EPSILON)
  );
}

/**
 * The graph model represents each binary edge as one polyline. Follow ELK's
 * section chain and reject disconnected or branching output.
 * @param {ElkEdge} edge
 * @returns {ElkSection[] | null}
 */
function orderedSections(edge) {
  const sections = edge.sections;
  if (!Array.isArray(sections) || !sections.length || sections.some((s) => !s)) return null;
  if (sections.length === 1) return sections;
  const byId = new Map(sections.map((s) => [s.id, s]));
  let section = sections.find((s) => s.incomingShape === edge.sources[0]);
  const ordered = [];
  while (section && ordered.length < sections.length) {
    ordered.push(section);
    const outgoing = section.outgoingSections ?? [];
    if (outgoing.length > 1 || (outgoing.length === 1 && !byId.has(outgoing[0]))) return null;
    section = byId.get(outgoing[0]);
  }
  return !section && ordered.length === sections.length ? ordered : null;
}

/** @param {ElkSection} section */
function usableSection(section) {
  if (section.bendPoints != null && !Array.isArray(section.bendPoints)) return false;
  const points = [section.startPoint, ...(section.bendPoints ?? []), section.endPoint];
  return points.every(
    (p, i) =>
      p &&
      Number.isFinite(p.x) &&
      Number.isFinite(p.y) &&
      (i === 0 ||
        Math.abs(p.x - points[i - 1].x) < EPSILON ||
        Math.abs(p.y - points[i - 1].y) < EPSILON),
  );
}

/**
 * A failed wrap can omit sections or leave labels at their initial origin.
 * Keep the regular layout unless the alternative preserves every node,
 * connector and label with usable geometry.
 * @param {ElkNode} wrapped
 * @param {ElkNode} normal
 */
export function usableWrapping(wrapped, normal) {
  if (
    wrapped.id !== normal.id ||
    !Array.isArray(wrapped.children) ||
    wrapped.children.length !== normal.children.length ||
    !Array.isArray(wrapped.edges) ||
    wrapped.edges.length !== normal.edges.length ||
    wrapped.children.some((node) => !usableBox(node) || node.children?.length)
  ) {
    return false;
  }
  const nodes = new Map(wrapped.children.map((n) => [n.id, n]));
  for (const node of normal.children) {
    const box = nodes.get(node.id);
    if (
      !box ||
      Math.abs(box.width - node.width) > EPSILON ||
      Math.abs(box.height - node.height) > EPSILON
    ) {
      return false;
    }
  }
  const edges = new Map(wrapped.edges.map((e) => [e?.id, e]));
  for (const expected of normal.edges) {
    const edge = edges.get(expected.id);
    const source = nodes.get(expected.sources[0]);
    const target = nodes.get(expected.targets[0]);
    if (
      !edge ||
      !source ||
      !target ||
      edge.sources?.[0] !== source.id ||
      edge.targets?.[0] !== target.id ||
      (edge.container ?? wrapped.id) !== wrapped.id
    ) {
      return false;
    }
    const sections = orderedSections(edge);
    if (!sections?.every(usableSection)) return false;
    const first = sections[0];
    const last = sections[sections.length - 1];
    if (
      !onBorder(first.startPoint, source) ||
      !onBorder(last.endPoint, target) ||
      (first.incomingShape != null && first.incomingShape !== source.id) ||
      (last.outgoingShape != null && last.outgoingShape !== target.id) ||
      sections.some((s, i) => i > 0 && !samePoint(sections[i - 1].endPoint, s.startPoint))
    ) {
      return false;
    }
    const expectedLabels = expected.labels ?? [];
    const edgeLabels = edge.labels ?? [];
    if (!Array.isArray(edgeLabels) || edgeLabels.length !== expectedLabels.length) return false;
    const labels = new Map(edgeLabels.map((l) => [l?.id, l]));
    for (const label of expectedLabels) {
      const box = labels.get(label.id);
      if (!usableBox(box) || (box.x === 0 && box.y === 0 && (label.x !== 0 || label.y !== 0))) {
        return false;
      }
    }
    edge.sections = sections;
  }
  return true;
}
