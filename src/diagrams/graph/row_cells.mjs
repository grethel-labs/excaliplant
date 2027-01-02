/**
 * The places of a block of rows, each with the lines that lead to it.
 * @module diagrams/graph/row_cells
 */

import { GraphNode } from "../../model/graph.mjs";
import { labelSize } from "./arrange.mjs";
import { HEAD_ROOM, slideRange } from "./route.mjs";
import { inflate, spanBox } from "./router.mjs";
import { overlapArea } from "../../layout/labels.mjs";
import { copyOf } from "./rows.mjs";

/** @typedef {import("../../model/graph.mjs").GraphEdge} GraphEdge */
/** @typedef {import("./rows.mjs").Draft} Draft */
/** @typedef {import("./rows.mjs").RowOptions} RowOptions */
/** @typedef {import("./row_lines.mjs").Line} Line */
/** @typedef {import("./row_lines.mjs").Link} Link */
/** @typedef {import("./row_lines.mjs").Piece} Piece */
/** @typedef {[number, number]} Point */

/**
 * A piece with the ends of its links, relative to the centre of its main element.
 * @typedef {object} Cell
 * @property {Piece} piece
 * @property {Point} at Centre of the main element, before it moves to its place.
 * @property {number} u0 With the ends of the links in front of it.
 * @property {number} u1
 * @property {number} v0
 * @property {number} v1
 * @property {End[]} ends
 * @property {GraphEdge[]} inner Edges that lie completely in the cell.
 *
 * Route from a lane to the element of a link.
 * @typedef {object} End
 * @property {Link} link
 * @property {number} v
 * @property {Point[]} route
 * @property {GraphEdge} edge The edge of this route, with its labels.
 */

export const LABELS = /** @type {const} */ (["labelBox", "fromLabelBox", "toLabelBox"]);

/** Key of the links between the elements of a chain. They have no lane in common. */
export const STEP = "step";

/** Distance of lanes beside each other. */
export const LANE = 12;
/** Pieces that ELK lays out at once. It takes much longer for many separate parts. */
const BATCH = 40;
/** Distance that two ends on one side of an element need. */
const LEAST_GAP = 7;
/** Distance of a label from its line. */
const LABEL_GAP = 5;

/** @param {RowOptions} options */
export const clearance = (options) => Math.max(HEAD_ROOM + 2, options.layerSpacing / 2);

/** @param {GraphNode[]} nodes */
export function descendants(nodes) {
  const all = [...nodes];
  for (const n of all) all.push(...n.children);
  return all;
}

/**
 * The size of every piece and the lines at it.
 * @param {Draft} draft
 * @param {Line} line
 * @param {RowOptions & { ratio: number }} options
 * @param {string} id
 * @returns {Promise<(Cell | null)[]>} Null for pieces with a line that cannot be led to its element.
 */
export async function cellsOf(draft, line, options, id) {
  const { pieces, steps = [] } = line;
  steps.forEach((edge, i) => {
    const [a, b] = edge.data.reversed ? [edge.to, edge.from] : [edge.from, edge.to];
    pieces[i].links.push({ edge, inside: a, outside: b, hub: b, before: false, lane: STEP });
    pieces[i + 1].links.push({ edge, inside: b, outside: a, hub: a, before: true, lane: STEP });
  });
  /** @type {Map<string, Piece>} */
  const pieceOf = new Map();
  for (const piece of pieces) for (const n of descendants(piece.members)) pieceOf.set(n.id, piece);
  /** @type {Map<Piece, GraphEdge[]>} */
  const inner = new Map(pieces.map((p) => [p, []]));
  for (const e of draft.edges) {
    const piece = pieceOf.get(e.from);
    if (piece && piece === pieceOf.get(e.to)) inner.get(piece)?.push(e);
  }
  const lr = draft.direction === "LR";
  const makers = pieces.map((p) => new CellMaker(p, inner.get(p) ?? [], lr, clearance(options)));
  const others = makers.filter((maker) => !maker.isSimple());
  /** Pieces that ELK failed to lay out. They stay where they are. @type {Set<CellMaker>} */
  const failed = new Set();
  const { direction, meta } = draft;
  const shape = line.kind === "flow" ? { cutting: options.ratio } : {};
  for (let i = 0; i < others.length; i += BATCH) {
    const batch = others.slice(i, i + BATCH);
    /** @type {Map<string, GraphNode>} */
    const nodes = new Map();
    const edges = batch.flatMap((maker) => maker.addTo(nodes, id));
    const part = { nodes, edges, direction, meta, width: 0, height: 0 };
    await options.layout(part, shape).catch(() => batch.forEach((maker) => failed.add(maker)));
  }
  return makers.map((maker) => (failed.has(maker) ? null : maker.finish()));
}

/** Builds the cell of one piece. */
class CellMaker {
  /**
   * @param {Piece} piece
   * @param {GraphEdge[]} inner
   * @param {boolean} lr
   * @param {number} clear Room for the head of a line.
   */
  constructor(piece, inner, lr, clear) {
    this.piece = piece;
    this.inner = inner;
    this.lr = lr;
    this.clear = clear;
    /** @type {{ link: Link, edge: GraphEdge }[] | null} */
    this.stubs = null;
  }

  /** @param {boolean} before */
  linksOn(before) {
    return this.piece.links.filter((l) => l.before === before);
  }

  /** Whether it is a single element with lines that need no layout. */
  isSimple() {
    const { main, members, links } = this.piece;
    if (members.length > 1 || main.container || main.data.ports || this.inner.length) return false;
    return links.every((link) => {
      const { edge, before } = link;
      if (edge.fromLabel || edge.toLabel) return false;
      return !edge.label || !hasLabel(link) || this.linksOn(before).length === 1;
    });
  }

  /**
   * Add the piece to a layout. Each of its lines ends at a stub in front of the
   * element or behind it.
   * @param {Map<string, GraphNode>} nodes
   * @param {string} id
   * @returns {GraphEdge[]} The edges to lay out.
   */
  addTo(nodes, id) {
    for (const n of descendants(this.piece.members)) nodes.set(n.id, n);
    this.stubs = this.piece.links.map((link) => {
      const { edge, inside, before } = link;
      const target = /** @type {GraphNode} */ (nodes.get(inside));
      const stubId = `${id}:stub:${before} ${inside}`;
      if (!nodes.has(stubId)) {
        const stub = new GraphNode(stubId, { label: "" });
        const [width, height] = this.lr ? [1, target.height] : [target.width, 1];
        Object.assign(stub, { width, height, hidden: true });
        stub.data = { ports: "stub" };
        nodes.set(stubId, stub);
      }
      const isFrom = edge.from === inside;
      // The stub is where the lane is, whatever the direction of the edge.
      const reversed = isFrom === before;
      const copy = copyOf(edge, {
        // Both ends of a step are in the same layout.
        id: `${edge.id}:${before}`,
        [isFrom ? "to" : "from"]: stubId,
        [isFrom ? "toLabel" : "fromLabel"]: null,
        label: hasLabel(link) ? edge.label : null,
        // Those of an earlier layout are somewhere else.
        labelBox: null,
        fromLabelBox: null,
        toLabelBox: null,
        data: { ...edge.data, reversed },
      });
      return { link, edge: copy };
    });
    return [...this.inner, ...this.stubs.map((s) => s.edge)];
  }

  /** @returns {Cell | null} */
  finish() {
    const { piece, inner, lr, stubs } = this;
    const { main } = piece;
    const flip = (/** @type {Point} */ [x, y]) => /** @type {Point} */ (lr ? [x, y] : [y, x]);
    /** @type {Point} */
    const at = [main.x + main.width / 2, main.y + main.height / 2];
    // Groups of different size start on one line.
    if (main.children.length) at[lr ? 0 : 1] = lr ? main.x : main.y;
    const [cu, cv] = flip(at);
    const box = { u0: Infinity, u1: -Infinity, v0: Infinity, v1: -Infinity };
    /** @param {Point} p @returns {Point} The point relative to the centre. */
    const add = (p) => {
      const [u, v] = flip(p);
      box.u0 = Math.min(box.u0, u - cu);
      box.u1 = Math.max(box.u1, u - cu);
      box.v0 = Math.min(box.v0, v - cv);
      box.v1 = Math.max(box.v1, v - cv);
      return [u - cu, v - cv];
    };
    /** @param {{ x: number, y: number, width: number, height: number } | null} b */
    const addBox = (b) => {
      if (!b) return;
      add([b.x, b.y]);
      add([b.x + b.width, b.y + b.height]);
    };
    for (const n of descendants(piece.members)) addBox(n);
    const ends = stubs
      ? stubs.map(({ link, edge }) => {
          const points = edge.from === link.inside ? [...edge.points].reverse() : edge.points;
          return { link, edge, points };
        })
      : [true, false].flatMap((before) => this.straightEnds(before));
    for (const e of inner) e.points.forEach(add);
    for (const e of [...inner, ...ends.map((end) => end.edge)])
      for (const key of LABELS) addBox(e[key]);
    /** @type {Cell["ends"]} */
    const routes = [];
    for (const { link, edge, points } of ends) {
      if (points.length < 2) return null;
      // The first point can move along the flow. All others need their place.
      const [u, v] = flip(points[0]);
      const route = [/** @type {Point} */ ([u - cu, v - cv]), ...points.slice(1).map(add)];
      if (Math.abs(route[0][1] - route[1][1]) > 0.5) return null;
      routes.push({ link, edge, route, v: v - cv });
    }
    this.straighten(routes);
    if (this.linksOn(true).length) box.u0 -= this.clear;
    if (this.linksOn(false).length) box.u1 += this.clear;
    for (const { link, route, v } of routes) {
      const to = link.before ? box.u0 : box.u1;
      const [low, high] = [Math.min(to, route[0][0]), Math.max(to, route[0][0])];
      // Other parts of the piece can lie between its stub and the lane.
      const way = lr ? { x: cu + low, y: cv + v } : { x: cv + v, y: cu + low };
      const size = lr ? { w: high - low, h: 0 } : { w: 0, h: high - low };
      if (stubs && this.isBlocked({ ...way, ...size })) return null;
      route[0][0] = to;
    }
    return { piece, at, ...box, inner, ends: routes };
  }

  /**
   * Lead the steps of a chain through the middle of their elements, so that they
   * go straight on from one to the next. ELK spreads all lines of a side evenly.
   * @param {End[]} ends
   */
  straighten(ends) {
    const { main } = this.piece;
    const [u, v] = this.lr ? [0, 1] : [1, 0];
    const centre = v === 0 ? main.x + main.width / 2 : main.y + main.height / 2;
    const inner = this.inner.flatMap((e) => [
      ...(e.from === main.id ? [e.points[0]] : []),
      ...(e.to === main.id ? [e.points[e.points.length - 1]] : []),
    ]);
    for (const end of ends) {
      const { link, route, edge } = end;
      const isDirect = link.inside === main.id && !main.container && route.length === 2;
      if (link.lane !== STEP || !isDirect || Math.abs(end.v) < 0.5) continue;
      const at = edge.points[edge.from === main.id ? 0 : edge.points.length - 1];
      const others = [
        ...ends.flatMap((o) =>
          o !== end && o.link.before === link.before ? [o.route[o.route.length - 1][1]] : [],
        ),
        ...inner.flatMap((p) => (Math.abs(p[u] - at[u]) < 2 ? [p[v] - centre] : [])),
      ];
      if (others.some((o) => Math.abs(o) < LEAST_GAP)) continue;
      for (const box of [edge.labelBox, edge.fromLabelBox, edge.toLabelBox])
        if (box) box[this.lr ? "y" : "x"] -= end.v;
      end.v = route[0][1] = route[1][1] = 0;
    }
  }

  /**
   * Whether a line along the flow would touch an element, a label or run along
   * another line of the piece.
   * @param {{ x: number, y: number, w: number, h: number }} line
   */
  isBlocked(line) {
    const { inner, piece, lr } = this;
    const near = inflate(line, 5);
    const across = lr ? 1 : 0;
    const lines = inner.flatMap((e) =>
      e.points.slice(1).flatMap((b, i) => {
        const a = e.points[i];
        return Math.abs(a[across] - b[across]) < 0.5 ? [spanBox(a, b)] : [];
      }),
    );
    const boxes = [...piece.members, ...inner.flatMap((e) => LABELS.map((key) => e[key]))];
    for (const b of boxes) if (b) lines.push({ x: b.x, y: b.y, w: b.width, h: b.height });
    return lines.some((box) => overlapArea(near, inflate(box, 1)) > 0);
  }

  /**
   * Straight lines to one side of a single element.
   * @param {boolean} before
   */
  straightEnds(before) {
    const { lr, piece } = this;
    const { main } = piece;
    const links = this.linksOn(before);
    // Steps of a chain go straight through the middle, other lines beside them.
    links.sort((a, b) => Number(b.lane === STEP) - Number(a.lane === STEP));
    const [low, high] = slideRange(main, lr ? 1 : 0);
    const hasStep = links[0]?.lane === STEP;
    const gap = hasStep
      ? Math.min(LANE, (high - low) / links.length)
      : Math.min(2 * LANE, (high - low) / links.length);
    const [from, to] = lr ? [main.x, main.x + main.width] : [main.y, main.y + main.height];
    const side = before ? from : to;
    const out = before ? -1 : 1;
    return links.map((link, i) => {
      const place = hasStep ? Math.ceil(i / 2) * (i % 2 ? 1 : -1) : i - (links.length - 1) / 2;
      const v = (low + high) / 2 + place * gap;
      const edge = copyOf(link.edge, { labelBox: null, fromLabelBox: null, toLabelBox: null });
      const size = hasLabel(link) ? labelSize(edge) : null;
      if (size) {
        const [width, height] = size;
        const u = side + out * this.clear + (before ? (lr ? -width : -height) : 0);
        const [x, y] = lr ? [u, v - LABEL_GAP - height] : [v + LABEL_GAP, u];
        edge.labelBox = { x, y, width, height };
      }
      const points = [side + out, side].map((u) => /** @type {Point} */ (lr ? [u, v] : [v, u]));
      return { link, edge, points };
    });
  }
}

/** The label of a step stands in front of the element that it leads to. @param {Link} link */
const hasLabel = ({ lane, before }) => lane !== STEP || before;
