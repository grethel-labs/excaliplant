/**
 * A block of rows that ELK sees as one element.
 *
 * Coordinates here are `[u, v]`: `u` runs along the flow of the diagram and `v`
 * across. A rank is what has the same `u` (a row in top-to-bottom diagrams, a
 * column in left-to-right ones), a file what has the same `v`.
 * @module diagrams/graph/row_block
 */

import { GraphEdge, GraphNode } from "../../model/graph.mjs";
import { segmentInBox } from "../../layout/labels.mjs";
import { GROUP_PADDING, normalizeRoute, titleCandidates } from "./route.mjs";
import { inflate, spanBox } from "./router.mjs";
import { cellsOf, clearance, descendants, LABELS, LANE, STEP } from "./row_cells.mjs";

/** @typedef {import("./rows.mjs").Draft} Draft */
/** @typedef {import("./rows.mjs").RowOptions} RowOptions */
/** @typedef {import("./row_lines.mjs").Line} Line */
/** @typedef {import("./row_lines.mjs").Link} Link */
/** @typedef {import("./row_lines.mjs").Piece} Piece */
/** @typedef {import("./row_cells.mjs").Cell} Cell */
/** @typedef {import("./row_cells.mjs").End} End */
/** @typedef {import("./row_cells.mjs").Point} Point */
/** @typedef {GraphEdge["labelBox"]} LabelBox */

/**
 * @typedef {object} Place
 * @property {Cell} cell
 * @property {number} rank
 * @property {number} file
 * @property {number} u Place of the main element in the block.
 * @property {number} v
 */

/** Distance of the lanes in front of a row from those behind the row before. */
const LANE_GAP = 24;
/** Distance of the lines beside the rows from the elements. */
const BESIDE = 24;
/** Distance of a line from the title that it passes. */
const TITLE_GAP = 8;
/** Lengths of a line that are tried around the one with the right shape. */
const NEAR = 6;

export class Block {
  /**
   * Arrange a line in rows.
   * @param {Draft} draft
   * @param {Line} line
   * @param {RowOptions & { ratio: number }} options
   * @param {string} id
   * @returns {Promise<Block | null>} Null when the pieces cannot be arranged.
   */
  static async create(draft, line, options, id) {
    const { members } = line.pieces[0];
    const lr = draft.direction === "LR";
    const lengthOf = () => {
      const spans = members.map((n) => (lr ? [n.x, n.width] : [n.y, n.height]));
      return Math.max(...spans.map(([a, size]) => a + size)) - Math.min(...spans.map(([a]) => a));
    };
    const old = lengthOf();
    const restore = rememberPlaces(line, draft);
    const cells = await cellsOf(draft, line, options, id);
    const bad = line.pieces.filter((_, i) => !cells[i]);
    // ELK cannot cut every flow.
    if (line.kind === "flow" && lengthOf() > old * 0.8) bad.push(line.pieces[0]);
    if (!bad.length) return new Block(draft, line, /** @type {Cell[]} */ (cells), options, id);
    for (const piece of bad) draft.rigid.add(piece.main);
    restore();
    return null;
  }

  /**
   * @param {Draft} draft
   * @param {Line} line
   * @param {Cell[]} cells
   * @param {RowOptions & { ratio: number }} options
   * @param {string} id
   */
  constructor(draft, line, cells, options, id) {
    this.line = line;
    this.cells = cells;
    this.lr = draft.direction === "LR";
    this.options = options;
    /** Lanes in front of the ranks and behind them, the busiest one first. */
    this.lanes = { before: lanesOf(cells, true), after: lanesOf(cells, false) };
    const [first, second] = line.kind === "fan" ? hubsOf(cells) : [];
    // All elements belong to the first hub. So a line to the second one can cross
    // the lanes of the first without looking connected to anything new.
    for (const own of Object.values(this.lanes))
      own.sort((a, b) => Number(second?.lanes.has(a)) - Number(second?.lanes.has(b)));
    /** Whether the lines of both hubs come from the same side. */
    this.isPaired =
      !!second &&
      Object.values(this.lanes).some(
        (own) => own.some((l) => first.lanes.has(l)) && own.some((l) => second.lanes.has(l)),
      );
    /** The element that all lines of the block lead to. @type {string | null} */
    this.hub = first && !second ? first.id : null;
    /** Lanes that come along the start and the end of the rows. @type {Set<string>[]} */
    this.beside = second ? [first.lanes, second.lanes] : [new Set(), new Set()];
    /** Whether the second hub has the start of the rows. */
    this.isSwapped = false;
    /** Where lines from above can enter beside the title of the group. */
    this.titleEnd = !this.lr && line.group && this.lanes.before.length ? titleEndOf(line.group) : 0;
    this.node = new GraphNode(id, { label: "", parent: line.group });
    const { x, y } = cells[0].piece.main;
    Object.assign(this.node, { x, y });
    /** One edge per lane. @type {Map<string, GraphEdge>} */
    this.trunks = new Map();
    this.plan = this.arrange();
  }

  /** Give the block its rows and its size. */
  arrange() {
    this.plan = this.choosePlan();
    const [width, height] = this.xy([this.plan.u, this.plan.v]);
    Object.assign(this.node, { width, height });
    this.node.data = { block: true, ports: "block", docks: this.docks() };
    return this.plan;
  }

  /** Let the two hubs change the sides on which their lines run. */
  swap() {
    this.beside.reverse();
    this.isSwapped = !this.isSwapped;
    this.arrange();
  }

  /** Whether the lines of two hubs cross before they reach the rows. */
  isCrossed() {
    const [left, right] = this.beside.map((own) =>
      [...this.trunks].flatMap(([lane, edge]) => (own.has(lane) ? [edge] : [])),
    );
    return this.isPaired && left.some((e) => crossingsOf(e, right) > 0);
  }

  /** @param {Point} p @returns {Point} The same point as `[x, y]`, or back. */
  xy([u, v]) {
    return this.lr ? [u, v] : [v, u];
  }

  /** Find the length of a line of pieces that gives the best shape. */
  choosePlan() {
    const count = this.cells.length;
    const ratioOf = (/** @type {{ u: number, v: number }} */ { u, v }) => {
      const [width, height] = this.xy([u, v]);
      return width / height / this.options.ratio;
    };
    // Chains run along the flow, everything else from left to right. So a longer
    // line makes the block wider or, in a chain from top to bottom, higher.
    const isDown = this.line.kind === "chain" && !this.lr;
    let [low, high] = [1, count];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (ratioOf(this.planFor(middle)) < 1 !== isDown) low = middle + 1;
      else high = middle;
    }
    let best = this.planFor(low);
    let least = Infinity;
    for (let length = Math.max(1, low - NEAR); length <= Math.min(count, low + NEAR); length++) {
      const plan = this.planFor(length);
      const empty = (length - (count % length)) % length;
      const miss = Math.abs(Math.log(ratioOf(plan))) + empty / count / 2;
      if (miss >= least) continue;
      least = miss;
      best = plan;
    }
    return best;
  }

  /**
   * Sizes and positions of the ranks and files.
   * @param {number} count Number of pieces in a line of text.
   */
  planFor(count) {
    const { cells, lanes, lr, options } = this;
    const { kind } = this.line;
    const isChain = kind === "chain";
    /** @type {Place[]} */
    const places = cells.map((cell, i) => {
      const [at, line] = [i % count, Math.floor(i / count)];
      const [rank, file] = lr || isChain ? [at, line] : [line, at];
      return { cell, rank, file, u: 0, v: 0 };
    });
    const ranks = extents(places, "rank", (c) => [c.u0, c.u1]);
    const files = extents(places, "file", (c) => [c.v0, c.v1]);
    /** Highest lane that each rank needs, plus one. */
    const most = {
      before: ranks.map(() => 0),
      after: ranks.map(() => 0),
    };
    for (const { rank, cell } of places)
      for (const { link } of cell.ends) {
        const side = link.before ? "before" : "after";
        most[side][rank] = Math.max(most[side][rank], this.levelOf(link.lane) + 1);
      }
    const used = (/** @type {number} */ rank, /** @type {boolean} */ before) =>
      most[before ? "before" : "after"][rank];
    const last = ranks.length - 1;
    // The lines of all ranks enter and leave the block here.
    const highest = (/** @type {string[]} */ own) =>
      own.reduce((most, lane) => Math.max(most, this.levelOf(lane) + 1), 0);
    most.before[0] = highest(lanes.before);
    most.after[last] = highest(lanes.after);
    // A chain comes back from the end of a line to the start of the next one.
    const turn = isChain && files.length > 1 ? 1 : 0;
    // The lanes also keep away from elements that have no line on this side.
    for (const { rank, cell } of places)
      for (const before of [true, false]) {
        const hasLane = used(rank, before) || (turn && rank === (before ? 0 : last));
        if (!hasLane || cell.ends.some(({ link }) => link.before === before)) continue;
        if (before) ranks[rank].before = Math.max(ranks[rank].before, LANE - cell.u0);
        else ranks[rank].after = Math.max(ranks[rank].after, LANE + cell.u1);
      }
    /** Lanes for steps to an element that is not exactly opposite. */
    const bends = ranks.map(() => false);
    if (isChain) places.forEach(({ rank }, i) => (bends[rank] ||= rank > 0 && this.isBent(i)));
    // Along the flow: lanes behind a rank, then those in front of the next one.
    /** Centre of each rank. @type {number[]} */
    const rankAt = [];
    let u = 0;
    ranks.forEach((rank, i) => {
      const front = used(i, true) + (i ? Number(bends[i]) : turn);
      const back = i ? used(i - 1, false) : 0;
      if (i) {
        u += Math.max(0, back - 1) * LANE;
        if (isChain) u += front && back ? LANE : 0;
        else if (!front && !back) u += options.nodeSpacing;
        else u += front && back ? LANE_GAP : clearance(options);
      }
      u += Math.max(0, front - 1) * LANE;
      rankAt.push(u + rank.before);
      u += rank.before + rank.after;
    });
    u += Math.max(0, used(last, false) + turn - 1) * LANE;

    // Across the flow: the lanes of the further ranks run through one gap near the middle.
    const through = [...lanes.before, ...lanes.after].filter((lane) => {
      const isBefore = lanes.before.includes(lane);
      if (this.isPaired) return true;
      const users = places.filter((p) => p.cell.ends.some(({ link }) => link.lane === lane));
      const [{ rank, file }] = users;
      const isBeyond = (/** @type {{ rank: number, file: number }} */ p) =>
        p.file === file && (isBefore ? p.rank < rank : p.rank > rank);
      // A line alone goes straight on when there is nothing on its way.
      if (users.length === 1 && !places.some(isBeyond)) return false;
      return users.some((p) => p.rank !== (isBefore ? 0 : last));
    });
    // With two hubs, each has one side of the rows. In the middle, the lines of
    // one would cross those of the other, which looks like a branch.
    const [first, second] = this.beside.map((own) => through.filter((lane) => own.has(lane)));
    const inner = first.length || second.length ? [] : through;
    const middle = files.length >> 1 || 1;
    /** @type {number[]} */
    const fileAt = [];
    /** Lane beside each file on which a chain comes back. @type {number[]} */
    const turnAt = [];
    /** @type {Map<string, number>} */
    const trunkAt = new Map();
    let v = 0;
    first.forEach((lane, i) => trunkAt.set(lane, i * LANE));
    if (first.length) v += (first.length - 1) * LANE + BESIDE;
    const openGap = (/** @type {number} */ i) => {
      const lines = (i === middle ? inner.length : 0) + turn;
      const least = turn ? options.layerSpacing : options.nodeSpacing;
      const room = Math.max(least, (lines + 1) * LANE + 20);
      let at = v + (room - (lines - 1) * LANE) / 2;
      if (i === middle)
        for (const lane of inner) {
          trunkAt.set(lane, at);
          at += LANE;
        }
      turnAt.push(at);
      v += room;
    };
    files.forEach((file, i) => {
      if (i) openGap(i);
      fileAt.push(v + file.before);
      v += file.before + file.after;
    });
    if (files.length <= middle && inner.length) openGap(middle);
    /** Where the lines on the left come in beside the title. @type {Map<string, number>} */
    const entryAt = new Map(first.map((lane, i) => [lane, this.titleEnd + i * LANE]));
    if (this.isPaired && this.titleEnd) {
      const [own, others] = this.beside.map((lanes) =>
        Math.min(
          ...places.flatMap(({ cell, rank, file }) =>
            rank
              ? []
              : cell.ends.flatMap((e) => (lanes.has(e.link.lane) ? fileAt[file] + e.v : [])),
          ),
        ),
      );
      // No lane of the second hub may be there yet, unless the lines only lead to
      // its own. Best is the way straight to an element.
      const isStraight = first.length === 1 && (this.isSwapped || own < others);
      const room = this.isSwapped ? -Infinity : first.length * LANE - others;
      const push = Math.max(0, this.titleEnd + (isStraight ? -own : room));
      if (isStraight) entryAt.set(first[0], own + push);
      fileAt.forEach((at, i) => (fileAt[i] = at + push));
      v += push;
    }
    if (second.length) v += BESIDE;
    second.forEach((lane, i) => trunkAt.set(lane, v + i * LANE));
    v += Math.max(0, second.length - 1) * LANE;
    for (const p of places) Object.assign(p, { u: rankAt[p.rank], v: fileAt[p.file] });
    if (kind === "shelf") {
      // Parts of any size stand close together instead of in columns.
      const ends = ranks.map(() => 0);
      for (const p of places) {
        p.v = ends[p.rank] - p.cell.v0;
        ends[p.rank] = p.v + p.cell.v1 + options.nodeSpacing;
      }
      v = Math.max(...ends) - options.nodeSpacing;
    }
    return { places, ranks, files, rankAt, trunkAt, turnAt, entryAt, used, u, v };
  }

  /**
   * Whether the step to an element does not arrive opposite to where it starts.
   * @param {number} index
   */
  isBent(index) {
    const [a, b] = [this.stepAt(index - 1, false), this.stepAt(index, true)];
    return !!a && !!b && Math.abs(a.v - b.v) > 0.5;
  }

  /** @param {number} index @param {boolean} before */
  stepAt(index, before) {
    return this.cells[index]?.ends.find(({ link }) => link.lane === STEP && link.before === before);
  }

  /** Where the line of each lane enters the block. */
  docks() {
    const { plan, lanes } = this;
    /** @type {{ edge: string, end: "from" | "to", x: number, y: number, side: string }[]} */
    const docks = [];
    for (const before of [true, false]) {
      const rank = before ? 0 : plan.ranks.length - 1;
      const own = before ? lanes.before : lanes.after;
      const wanted = own.map((lane) => {
        const trunk = plan.trunkAt.get(lane);
        const near = this.ways(lane)
          .filter((w) => w.rank === rank || trunk === undefined)
          .map((w) => w.v)
          .sort((a, b) => a - b);
        return this.dockAt(lane, near, before);
      });
      // Nothing moves under the title. ELK has already spread the lines of a flow.
      const low = Math.min(before ? this.titleEnd : 0, ...wanted);
      const places = this.line.kind === "flow" ? wanted : apart(wanted, low, plan.v);
      for (const [i, lane] of own.entries()) {
        const [x, y] = this.xy([before ? 0 : plan.u, places[i]]);
        const side = this.lr ? (before ? "WEST" : "EAST") : before ? "NORTH" : "SOUTH";
        docks.push({ edge: this.trunkId(lane), end: before ? "to" : "from", x, y, side });
      }
    }
    return docks;
  }

  /**
   * Where a line meets the first lane, or the last one behind the rows.
   * @param {string} lane
   * @param {number[]} near Ends of the lane at the elements on this side, in ascending order.
   * @param {boolean} before
   */
  dockAt(lane, near, before) {
    const { trunkAt, entryAt, files } = this.plan;
    const trunk = trunkAt.get(lane);
    const last = near.length - 1;
    if (trunk === undefined) return near[near.length >> 1];
    // From above, the trunk of the first hub would run through the title of the group.
    const outer = (before && entryAt.get(lane)) || trunk;
    if (this.isPaired) return outer;
    const isFull = near.length === files.length;
    if (this.beside.some((own) => own.has(lane)))
      return isFull || (before && near.length)
        ? (near[last >> 1] + near[(last + 1) >> 1]) / 2
        : outer;
    // Straight on to an element in the middle, or to the gap between two.
    return isFull && near.length % 2 ? near[last >> 1] : trunk;
  }

  /** @param {string} lane */
  trunkId(lane) {
    const { before, after } = this.lanes;
    return `${this.node.id}:${[...before, ...after].indexOf(lane)}`;
  }

  /**
   * The links of a lane with their place.
   * @param {string} lane
   */
  ways(lane) {
    return this.plan.places.flatMap((place) =>
      place.cell.ends.filter(({ link }) => link.lane === lane).map((end) => inBlock(end, place)),
    );
  }

  /**
   * Put the block into the draft instead of its pieces.
   * @param {Draft} draft
   */
  pack(draft) {
    const { group } = this.line;
    const gone = new Set(this.line.pieces.flatMap((p) => p.members));
    if (group) {
      const at = group.children.findIndex((n) => gone.has(n));
      group.children = group.children.filter((n) => !gone.has(n));
      group.children.splice(at, 0, this.node);
    }
    /** @type {Set<string>} */
    const ids = new Set();
    for (const n of descendants([...gone])) ids.add(n.id);
    // Keep the place in the source order also at the top level.
    const rest = [...draft.nodes.values()];
    draft.nodes.clear();
    let placed = false;
    for (const n of rest) {
      if (!ids.has(n.id)) draft.nodes.set(n.id, n);
      else if (!placed) {
        draft.nodes.set(this.node.id, this.node);
        placed = true;
      }
    }
    const links = new Map(
      this.cells.flatMap((c) => c.ends.map(({ link }) => /** @type {const} */ ([link.edge, link]))),
    );
    for (const edge of this.line.steps ?? []) links.delete(edge);
    /** @type {GraphEdge[]} */
    const edges = [];
    for (const e of draft.edges) {
      const link = links.get(e);
      if (link) {
        if (this.trunks.has(link.lane)) continue;
        const trunk = this.trunkFor(link);
        this.trunks.set(link.lane, trunk);
        edges.push(trunk);
      } else if (!ids.has(e.from) && !ids.has(e.to)) edges.push(e);
    }
    draft.edges = edges;
  }

  /**
   * The edge that stands for all of one lane. It looks like each of them.
   * @param {Link} link
   */
  trunkFor({ edge: like, outside, before, lane }) {
    const [from, to] = before ? [outside, this.node.id] : [this.node.id, outside];
    const edge = new GraphEdge(this.trunkId(lane), from, to);
    // Blocks around this one ask for the look when they give out their lanes.
    const { role, color, lineStyle, bold, thickness } = like;
    Object.assign(edge, { role, color, lineStyle, bold, thickness });
    const head = like.from === outside ? like.startHead : like.endHead;
    if (before) edge.startHead = head;
    else edge.endHead = head;
    // The other end can be at a block too, which knows the line by another name.
    const other = like.data.docks?.[like.from === outside ? "from" : "to"];
    edge.data.docks = before ? { from: other, to: edge.id } : { from: edge.id, to: other };
    return edge;
  }

  /** Put the pieces back and draw their lines through the lanes. */
  unfold() {
    const { node, plan } = this;
    const [u0, v0] = this.xy([node.x, node.y]);
    for (const { cell, u, v } of plan.places) {
      const [x, y] = this.xy([u0 + u, v0 + v]);
      shift(cell, x - cell.at[0], y - cell.at[1]);
    }
    const draw = (
      /** @type {GraphEdge} */ edge,
      /** @type {Point[]} */ inside,
      /** @type {Point[]} */ start,
      /** @type {boolean} */ isForward,
    ) => {
      const points = normalizeRoute([
        ...start,
        ...inside.map(([u, v]) => this.xy([u0 + u, v0 + v])),
      ]);
      edge.points = isForward ? points : points.reverse();
    };
    for (const [lane, trunk] of this.trunks) {
      const isBefore = this.lanes.before.includes(lane);
      const outer = isBefore ? 0 : plan.ranks.length - 1;
      const line = isBefore ? trunk.points : [...trunk.points].reverse();
      const dock = this.xy(line[line.length - 1])[1] - v0;
      for (const way of this.ways(lane)) {
        /** @type {Point[]} */
        const inside = [[this.laneAt(outer, lane), dock]];
        const at = plan.trunkAt.get(lane);
        if (way.rank !== outer && at !== undefined) {
          inside.push([this.laneAt(outer, lane), at], [this.laneAt(way.rank, lane), at]);
        }
        inside.push([inside[inside.length - 1][0], way.v], ...way.points);
        draw(way.link.edge, inside, line, way.link.edge.from === way.link.outside);
      }
    }
    this.line.steps?.forEach((edge, i) => {
      const [a, b] = [this.placed(i, false), this.placed(i + 1, true)];
      const inside = [...a.points].reverse();
      if (plan.places[i].file === plan.places[i + 1].file) {
        const start = plan.rankAt[b.rank] - plan.ranks[b.rank].before;
        const bend = start - plan.used(b.rank, true) * LANE;
        if (this.isBent(i + 1)) inside.push([bend, a.v], [bend, b.v]);
      } else {
        const back = plan.turnAt[plan.places[i].file];
        const [end, start] = [this.edgeOf(a.rank, false), this.edgeOf(0, true)];
        inside.push([end, a.v], [end, back], [start, back], [start, b.v]);
      }
      draw(edge, [...inside, ...b.points], [], !edge.data.reversed);
    });
  }

  /**
   * Place of a lane among those of its side, from the elements outwards.
   * @param {string} lane
   */
  levelOf(lane) {
    // The lines of a flow go straight on out of the block, so none needs room beside another.
    if (this.line.kind === "flow") return 0;
    const { before, after } = this.lanes;
    return Math.max(before.indexOf(lane), after.indexOf(lane));
  }

  /**
   * Position of a lane along the flow.
   * @param {number} rank
   * @param {string} lane
   */
  laneAt(rank, lane) {
    const { ranks, rankAt } = this.plan;
    const space = this.levelOf(lane) * LANE;
    return this.lanes.before.includes(lane)
      ? rankAt[rank] - ranks[rank].before - space
      : rankAt[rank] + ranks[rank].after + space;
  }

  /**
   * First free position in front of a rank or behind it.
   * @param {number} rank
   * @param {boolean} before
   */
  edgeOf(rank, before) {
    const { ranks, rankAt, used } = this.plan;
    const space = used(rank, before) * LANE;
    return before
      ? rankAt[rank] - ranks[rank].before - space
      : rankAt[rank] + ranks[rank].after + space;
  }

  /**
   * The end of a step in the block.
   * @param {number} index
   * @param {boolean} before
   */
  placed(index, before) {
    return inBlock(/** @type {End} */ (this.stepAt(index, before)), this.plan.places[index]);
  }
}

/**
 * Laying out the pieces moves them. The returned function puts them back.
 * @param {Line} line
 * @param {Draft} draft
 */
function rememberPlaces({ pieces }, { edges }) {
  const nodes = descendants(pieces.flatMap((p) => p.members));
  const ids = new Set(nodes.map((n) => n.id));
  const places = nodes.map(({ x, y, width, height }) => ({ x, y, width, height }));
  const inner = edges.filter((e) => ids.has(e.from) && ids.has(e.to));
  const routes = inner.map(({ points, labelBox, fromLabelBox, toLabelBox }) => {
    return { points, labelBox, fromLabelBox, toLabelBox };
  });
  return () => {
    nodes.forEach((n, i) => Object.assign(n, places[i]));
    inner.forEach((e, i) => Object.assign(e, routes[i]));
  };
}

/**
 * @param {End} end
 * @param {Place} place
 */
function inBlock({ link, route, v }, place) {
  const points = route.map(([a, b]) => /** @type {Point} */ ([place.u + a, place.v + b]));
  return { link, rank: place.rank, v: place.v + v, points };
}

/**
 * Space that the cells of each rank or file need before and after the centre.
 * @param {Place[]} places
 * @param {"rank" | "file"} key
 * @param {(cell: Cell) => Point} sizeOf
 */
function extents(places, key, sizeOf) {
  /** @type {{ before: number, after: number }[]} */
  const list = [];
  for (const p of places) {
    const e = (list[p[key]] ??= { before: 0, after: 0 });
    const [from, to] = sizeOf(p.cell);
    e.before = Math.max(e.before, -from);
    e.after = Math.max(e.after, to);
  }
  return list;
}

/**
 * How often an edge crosses others or lies on them.
 * @param {GraphEdge} edge
 * @param {GraphEdge[]} others
 */
export function crossingsOf(edge, others) {
  const partsOf = (/** @type {GraphEdge} */ { points }) =>
    points.slice(1).map((p, i) => /** @type {const} */ ([points[i], p]));
  const boxes = partsOf(edge).map(([a, b]) => inflate(spanBox(a, b), 0.5));
  let count = 0;
  for (const other of others)
    for (const [a, b] of other === edge ? [] : partsOf(other))
      for (const box of boxes) if (segmentInBox(a, b, box) > 0) count++;
  return count;
}

/**
 * Move places that are closer together than lanes, as little as possible.
 * @param {number[]} wanted
 * @param {number} low
 * @param {number} high
 */
function apart(wanted, low, high) {
  /** Places that stand one lane apart from each other. @type {{ at: number, own: number[] }[]} */
  const groups = [];
  for (const i of [...wanted.keys()].sort((a, b) => wanted[a] - wanted[b] || a - b)) {
    let group = { at: wanted[i], own: [i] };
    for (;;) {
      const last = groups[groups.length - 1];
      const size = (last?.own.length ?? 0) * LANE;
      if (!last || last.at + size <= group.at) break;
      const own = [...last.own, ...group.own];
      const sum = last.at * last.own.length + (group.at - size) * group.own.length;
      const at = Math.min(Math.max(sum / own.length, low), high - (own.length - 1) * LANE);
      group = { at, own };
      groups.pop();
    }
    groups.push(group);
  }
  const places = [...wanted];
  for (const { at, own } of groups) own.forEach((i, nth) => (places[i] = at + nth * LANE));
  return places;
}

/** @param {Cell[]} cells @param {boolean} before */
function lanesOf(cells, before) {
  /** @type {Map<string, number>} */
  const uses = new Map();
  for (const { ends } of cells)
    for (const { link } of ends)
      if (link.before === before && link.lane !== STEP)
        uses.set(link.lane, (uses.get(link.lane) ?? 0) + 1);
  return [...uses].sort((a, b) => b[1] - a[1]).map(([lane]) => lane);
}

/**
 * What the lines of a fan lead to, the one with the most elements first.
 * @param {Cell[]} cells
 */
function hubsOf(cells) {
  /** @type {Map<string, { id: string, cells: Set<Cell>, lanes: Set<string> }>} */
  const hubs = new Map();
  for (const cell of cells)
    for (const { link } of cell.ends) {
      const hub = hubs.get(link.hub) ?? { id: link.outside, cells: new Set(), lanes: new Set() };
      hubs.set(link.hub, hub);
      hub.cells.add(cell);
      hub.lanes.add(link.lane);
    }
  return [...hubs.values()].sort((a, b) => b.cells.size - a.cells.size);
}

/**
 * Where the title of a group ends that has its fixed place on the left, seen
 * from the content of the group.
 * @param {GraphNode} group
 */
function titleEndOf(group) {
  const { boxes, fixed } = titleCandidates(group);
  if (!fixed) return 0;
  // The group has no size yet that could limit the title.
  const width = Math.max(boxes[0].w, group.data.geo.minWidth);
  return Math.max(0, width + TITLE_GAP - GROUP_PADDING);
}

/** @param {Cell} cell @param {number} dx @param {number} dy */
function shift({ piece, inner, ends }, dx, dy) {
  for (const n of descendants(piece.members)) {
    n.x += dx;
    n.y += dy;
  }
  const moved = (/** @type {LabelBox} */ box) => box && { ...box, x: box.x + dx, y: box.y + dy };
  for (const e of inner) {
    e.points = e.points.map(([x, y]) => [x + dx, y + dy]);
    for (const key of LABELS) e[key] = moved(e[key]);
  }
  for (const { link, edge } of ends)
    for (const key of LABELS) if (edge[key]) link.edge[key] = moved(edge[key]);
}
