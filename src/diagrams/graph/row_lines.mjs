/**
 * Find elements that ELK put into one line that is much too long.
 * @module diagrams/graph/row_lines
 */

import { lookOf } from "./row_places.mjs";
import { childrenOf } from "./rows.mjs";
import { MAX_WRAP_NODES } from "./wrapping.mjs";

/** @typedef {import("../../model/graph.mjs").GraphNode} GraphNode */
/** @typedef {import("../../model/graph.mjs").GraphEdge} GraphEdge */
/** @typedef {import("./rows.mjs").Draft} Draft */
/** @typedef {import("./rows.mjs").RowOptions} RowOptions */
/** @typedef {import("./rows.mjs").Size} Size */

/**
 * Connection of a piece with something outside of it.
 * @typedef {object} Link
 * @property {GraphEdge} edge
 * @property {string} inside ID of the end in the piece.
 * @property {string} outside ID of the other end.
 * @property {string} hub What it leads to there. Links to the same hub can share a line.
 * @property {boolean} before Whether the line comes to the piece from the side where the flow starts.
 * @property {string} lane Links with the same key do share one.
 *
 * One place of the later rows: an element with what belongs only to it.
 * @typedef {object} Piece
 * @property {GraphNode} main
 * @property {GraphNode[]} members Children of the group, `main` first.
 * @property {Link[]} links
 *
 * @typedef {object} Line
 * @property {GraphNode | null} group
 * @property {Piece[]} pieces In source order.
 * @property {"free" | "fan" | "chain" | "shelf" | "flow"} kind A shelf holds pieces of any size, a
 *   flow is a single piece that ELK can cut.
 * @property {GraphEdge[]} [steps] The edges between the pieces of a chain.
 * @property {Size} least What the line takes at least without rows.
 */

/** A line gets rows from so many elements on. */
const MANY = 9;
/** Wide elements, such as groups, need rows earlier. */
const SOME = 4;
/** Length in pixels from which that is the case. */
const LONG = 2000;
/** A shorter line fits on a screen as it is. */
const SHORT = 700;
/** How much longer a line can be than the side of a square with the same content. */
const TOO_LONG = 1.75;
/** Width to height, or the other way round, that a group with rows should not reach. */
const OBLONG = 2.75;
/** Lanes on one side of a row. */
const MAX_LANES = 4;
/**
 * Elements whose lines run between the rows. A third one would have to cross a
 * line where it branches, and nobody could tell the crossing from a branch.
 */
const MAX_HUBS = 2;

/**
 * @param {Draft} draft
 * @param {GraphNode | null} group The top level when null.
 * @param {RowOptions} options
 * @param {boolean} hasSize Whether the group is as large as its content needs.
 * @returns {Line | null}
 */
export function findLine(draft, group, options, hasSize) {
  const kids = childrenOf(draft, group);
  const hasRows = draft.arranged.has(group);
  if (kids.length < (hasRows ? 2 : SOME)) return null;
  const lr = draft.direction === "LR";
  const spaceOf = (/** @type {GraphNode} */ n) => {
    const [x, y] = lr
      ? [options.layerSpacing, options.nodeSpacing]
      : [options.nodeSpacing, options.layerSpacing];
    return { width: n.width + x, height: n.height + y };
  };
  const target = options.aspectRatio ?? 1;
  /** Side of a square with so much content, stretched to the wanted shape. */
  const sideFor = (/** @type {GraphNode[]} */ nodes, /** @type {"width" | "height"} */ key) => {
    const area = nodes.reduce((sum, n) => sum + spaceOf(n).width * spaceOf(n).height, 0);
    return Math.sqrt(key === "width" ? area * target : area / target);
  };
  const lengthOf = (/** @type {Piece[]} */ pieces, /** @type {"width" | "height"} */ key) => {
    const at = key === "width" ? "x" : "y";
    let length = 0;
    for (const { members } of pieces) {
      const start = Math.min(...members.map((n) => n[at]));
      length += Math.max(...members.map((n) => n[at] - start + spaceOf(n)[key]));
    }
    return length;
  };
  /** @type {["width" | "height", "width" | "height"]} */
  const [along, across] = lr ? ["width", "height"] : ["height", "width"];
  // A group that looks different already gets the right shape with the last few parts too.
  const isStrict =
    hasRows && hasSize && ratioOf(group ? [group] : kids, across, options.aspectRatio) > OBLONG;
  const isTooLong = (
    /** @type {Piece[]} */ pieces,
    /** @type {"width" | "height"} */ key,
    isFree = false,
  ) => {
    const [length, all] = [lengthOf(pieces, key), pieces.flatMap((p) => p.members)];
    if (isFree && isStrict) return length > SHORT && length > sideFor(all, key);
    return length > (pieces.length >= MANY ? SHORT : LONG) && length > TOO_LONG * sideFor(all, key);
  };
  const links = linksOf(draft, group, kids);
  const leastFor = (/** @type {Piece[]} */ pieces, isChain = false) =>
    leastOf(pieces, isChain, { draft, group, links, options, spaceOf });
  // The top level of top-to-bottom diagrams already stands in rows.
  const isPacked = (/** @type {Line["kind"]} */ kind) =>
    !group && !lr && (kind === "free" || kind === "shelf");
  for (const least of [MANY, SOME]) {
    const [best] = findSets(kids, links, least, draft)
      .filter(({ pieces, kind }) => {
        const isFree = kind === "free" || kind === "shelf";
        const isEnough = pieces.length >= (kind === "shelf" && isStrict ? 2 : least);
        return isEnough && !isPacked(kind) && isTooLong(pieces, across, isFree);
      })
      .sort((a, b) => b.pieces.length - a.pieces.length);
    if (best) return { group, ...best, least: leastFor(best.pieces) };
  }
  // At the top level a flow keeps its direction unless the caller wants another
  // shape, and ELK itself can cut it when there are no groups.
  if (!group && (options.aspectRatio === undefined || !kids.some((n) => n.container))) return null;
  const flows = flowsOf(kids, links);
  // Many flows beside each other can fill a group well, whatever their length.
  const isOblong = draft.isLaidOut && ratioOf(kids, along, options.aspectRatio) > TOO_LONG;
  for (const flow of flows) {
    const own = new Set(flow.all);
    const others = kids.filter((n) => !own.has(n));
    const isAlone = !others.length || (draft.isLaidOut && sticksOut(flow.all, others, along));
    const chain = isOblong || isAlone ? chainOf(flow) : null;
    const isMovable = !chain?.pieces.some((p) => draft.rigid.has(p.main));
    if (chain && isMovable && isTooLong(chain.pieces, along))
      return { group, ...chain, least: leastFor(chain.pieces, true) };
  }
  if (!isOblong) return null;
  for (const { all, outer, hasHidden } of flows) {
    const isRight = all.length >= MANY && all.length <= MAX_WRAP_NODES;
    const isPlain = isRight && !all.some((n) => n.children.length || n.data.block);
    if (!isPlain || hasHidden || draft.rigid.has(all[0])) continue;
    const pieces = [{ main: all[0], members: all, links: [...outer.values()].flat() }];
    if (lengthOf(pieces, along) < TOO_LONG * sideFor(all, along)) continue;
    if (!separateLanes(pieces, Infinity)) continue;
    return { group, pieces, kind: "flow", least: { width: 0, height: 0 } };
  }
  return null;
}

/**
 * What a line takes at least without rows. Only elements count that ELK surely
 * puts into one line: a chain, or those with the same connections, as nothing
 * pulls one of them further than the others. A label stands between the hub and
 * the element, so elements with one are further away.
 * @param {Piece[]} pieces
 * @param {boolean} isChain
 * @param {object} context
 * @param {Draft} context.draft
 * @param {GraphNode | null} context.group
 * @param {Links} context.links
 * @param {RowOptions} context.options
 * @param {(n: GraphNode) => Size} context.spaceOf
 * @returns {Size}
 */
function leastOf(pieces, isChain, { draft, group, links, options, spaceOf }) {
  const key = (draft.direction === "LR") === isChain ? "width" : "height";
  const leadsOut = (/** @type {Link} */ { edge, inside }) =>
    (edge.from === inside) !== !!edge.data.reversed;
  /** Length of the elements with the same connections. @type {Map<string, number>} */
  const lengths = new Map();
  for (const { main, members, links: own } of pieces) {
    if (main.children.length || main.data.block || (members.length > 1 && !isChain)) continue;
    // With a wanted shape, ELK moves separate elements.
    if (!isChain && !own.length && !group && options.aspectRatio !== undefined) continue;
    const ends = own.map((l) => `${l.hub} ${leadsOut(l)} ${!!l.edge.label}`);
    const alike = isChain ? "" : ends.sort().join();
    // There is no space behind the last one.
    const space = spaceOf(main)[key];
    lengths.set(alike, (lengths.get(alike) ?? main[key] - space) + space);
  }
  const isBetween = !isChain && new Set(pieces.flatMap((p) => p.links.map(leadsOut))).size > 1;
  const isKnown = !isBetween || hasOneWay(pieces, draft, group, links);
  return { width: 0, height: 0, [key]: isKnown ? Math.max(0, ...lengths.values()) : 0 };
}

/**
 * Whether nothing but the pieces connects the elements around them. Another way
 * from one to the other can be longer, and then ELK spreads the pieces along it.
 * @param {Piece[]} pieces
 * @param {Draft} draft
 * @param {GraphNode | null} group
 * @param {Links} links
 */
function hasOneWay(pieces, draft, group, links) {
  const own = new Set(pieces.flatMap((p) => p.members.map((n) => n.id)));
  const hubs = [...new Set(pieces.flatMap((p) => p.links.map((l) => l.outside)))];
  const isOther = (/** @type {GraphEdge} */ e) => !own.has(e.from) && !own.has(e.to);
  // Lines from outside reach across the whole group, however deep the rest of it is.
  const isOutside = hubs.some((id) => draft.nodes.get(id)?.parent !== group);
  if (isOutside && links.some(({ edge, from, to }) => from && to && isOther(edge))) return false;
  /** @type {Set<GraphNode | null>} */
  const around = new Set([null]);
  for (let g = group; g; g = g.parent) around.add(g);
  // What lies in one group hangs together as well.
  const outermost = (/** @type {string} */ id) => {
    let n = draft.nodes.get(id) ?? null;
    while (n && !around.has(n) && !around.has(n.parent)) n = n.parent;
    return n;
  };
  /** @type {Map<GraphNode | null, Set<GraphNode | null>>} */
  const next = new Map();
  for (const edge of draft.edges.filter(isOther)) {
    const [a, b] = [outermost(edge.from), outermost(edge.to)];
    next.set(a, (next.get(a) ?? new Set()).add(b));
    next.set(b, (next.get(b) ?? new Set()).add(a));
  }
  const ends = new Set(hubs.map(outermost));
  const seen = new Set([...ends].slice(0, 1));
  for (const n of seen) for (const other of next.get(n) ?? []) seen.add(other);
  return ends.size === hubs.length && [...ends].every((n, i) => !i || !seen.has(n));
}

/**
 * Space that laid out elements take from the first to the last.
 * @param {GraphNode[]} nodes
 * @param {"width" | "height"} size
 */
function extentOf(nodes, size) {
  const at = size === "width" ? "x" : "y";
  let [from, to] = [Infinity, -Infinity];
  for (const n of nodes) {
    from = Math.min(from, n[at]);
    to = Math.max(to, n[at] + n[size]);
  }
  return to - from;
}

/**
 * How much more space elements take along the flow than across.
 * @param {GraphNode[]} nodes
 * @param {"width" | "height"} along
 * @param {number} [target] Wanted width divided by height.
 */
function ratioOf(nodes, along, target = 1) {
  const ratio = extentOf(nodes, "width") / extentOf(nodes, "height") / target;
  return along === "width" ? ratio : 1 / ratio;
}

/**
 * Whether a flow makes its group much longer than the rest of the content does.
 * @param {GraphNode[]} flow
 * @param {GraphNode[]} others
 * @param {"width" | "height"} along
 */
const sticksOut = (flow, others, along) => extentOf(flow, along) > 1.5 * extentOf(others, along);

/**
 * The edges at the children of a group, each end as the child that holds it.
 * @param {Draft} draft
 * @param {GraphNode | null} group
 * @param {GraphNode[]} kids
 */
function linksOf(draft, group, kids) {
  const own = new Set(kids);
  const childOf = (/** @type {string} */ id) => {
    let n = draft.nodes.get(id) ?? null;
    while (n && n.parent !== group) n = n.parent;
    return n && own.has(n) ? n : null;
  };
  /** @type {{ edge: GraphEdge, from: GraphNode | null, to: GraphNode | null }[]} */
  const inner = [];
  for (const edge of draft.edges) {
    const [from, to] = [childOf(edge.from), childOf(edge.to)];
    if (from !== to) inner.push({ edge, from, to });
  }
  return inner;
}

/** @typedef {ReturnType<typeof linksOf>} Links */

/**
 * What a line is connected to outside of its piece. A block of rows holds many
 * elements, so only the lines of one of its lanes lead to the same place.
 * @param {GraphEdge} edge
 * @param {string} outside
 */
const hubOf = (edge, outside) =>
  edge.data.docks?.[edge.from === outside ? "from" : "to"] ?? outside;

/**
 * Elements that have no order among themselves: those without connections, and
 * those around the same element.
 * @param {GraphNode[]} kids
 * @param {Links} links
 * @param {number} least So many connections make an element the hub of others.
 * @param {Draft} draft
 * @returns {{ pieces: Piece[], kind: Line["kind"] }[]}
 */
function findSets(kids, links, least, { isLaidOut, rigid }) {
  /** @type {Map<GraphNode, Set<GraphNode>>} */
  const around = new Map(kids.map((n) => [n, new Set()]));
  for (const { from, to } of links) {
    if (!from || !to) continue;
    around.get(from)?.add(to);
    around.get(to)?.add(from);
  }
  const isHub = (/** @type {GraphNode} */ n) =>
    /** @type {Set<GraphNode>} */ (around.get(n)).size >= least;

  // Without the hubs, what still holds together is one piece.
  /** @type {Map<GraphNode, Piece>} */
  const pieceOf = new Map();
  /** @type {Piece[]} */
  const pieces = [];
  for (const start of kids) {
    if (pieceOf.has(start) || isHub(start)) continue;
    /** @type {Piece} */
    const piece = { main: start, members: [start], links: [] };
    pieces.push(piece);
    pieceOf.set(start, piece);
    for (const n of piece.members)
      for (const next of /** @type {Set<GraphNode>} */ (around.get(n))) {
        if (pieceOf.has(next) || isHub(next)) continue;
        pieceOf.set(next, piece);
        piece.members.push(next);
      }
  }

  /** Pieces that cannot stand in rows. @type {Set<Piece>} */
  const unfit = new Set();
  for (const { edge, from, to } of links) {
    const [a, b] = [from && pieceOf.get(from), to && pieceOf.get(to)];
    if (a === b) continue;
    for (const [piece, inside, outside] of /** @type {const} */ ([
      [a, edge.from, edge.to],
      [b, edge.to, edge.from],
    ])) {
      if (!piece) continue;
      const isSource = (edge.from === inside) !== !!edge.data.reversed;
      const link = {
        edge,
        inside,
        outside,
        hub: hubOf(edge, outside),
        before: !isSource,
        lane: "",
      };
      piece.links.push(link);
      if (isUnfit(link)) unfit.add(piece);
    }
  }

  // Rows of single elements with a whole group between them are no rows.
  const hasGroup = (/** @type {Piece} */ p) =>
    p.members.some((n) => n.children.length || n.data.block);
  const isSingle = (/** @type {Piece} */ p) => p.members.length === 1 && !hasGroup(p);
  // The author can ask for one line (`rank=same` in DOT).
  const isFixed = (/** @type {Piece} */ p) => p.members.some((n) => n.data.sameRank);
  const fit = pieces.filter((p) => !unfit.has(p) && !rigid.has(p.main) && !isFixed(p));
  const free = fit.filter((p) => !p.links.length);
  /** @type {{ pieces: Piece[], kind: Line["kind"] }[]} */
  const sets = [
    { pieces: free.filter(isSingle), kind: "free" },
    { pieces: free.filter((p) => !isSingle(p) && isLaidOut), kind: "shelf" },
  ];
  for (const list of byHub(fit)) {
    const shared = shareLanes(list);
    for (const part of [shared.filter(hasGroup), shared.filter((p) => !hasGroup(p))]) {
      const usual = part.map((p) => p.members.length).sort((a, b) => a - b)[part.length >> 1];
      const isEven = (/** @type {Piece} */ p) => p.members.length <= Math.max(4, 3 * usual);
      sets.push({ pieces: part.filter(isEven), kind: "fan" });
    }
  }
  return sets;
}

/**
 * Whether an edge cannot share a line with others: their labels at the hub would
 * lie on top of each other, and a note belongs to the hub alone.
 * @param {Link} link
 */
function isUnfit({ edge, outside }) {
  return !!(edge.from === outside ? edge.fromLabel : edge.toLabel) || !!edge.data.note;
}

/**
 * Group pieces by the element that most of them are connected to.
 * @param {Piece[]} pieces
 * @returns {Piece[][]}
 */
function byHub(pieces) {
  /** @type {Map<string, Set<Piece>>} */
  const byKey = new Map();
  const keyOf = (/** @type {Link} */ l) => `${l.before} ${l.hub}`;
  for (const p of pieces)
    for (const l of p.links) {
      const list = byKey.get(keyOf(l)) ?? new Set();
      byKey.set(keyOf(l), list.add(p));
    }
  /** @type {Map<Set<Piece>, Piece[]>} */
  const chosen = new Map();
  for (const p of pieces) {
    /** @type {Set<Piece> | null} */
    let best = null;
    for (const l of p.links) {
      const list = /** @type {Set<Piece>} */ (byKey.get(keyOf(l)));
      if (!best || list.size > best.size) best = list;
    }
    if (best) chosen.set(best, [...(chosen.get(best) ?? []), p]);
  }
  return [...chosen.values()];
}

/**
 * Give the links lanes and leave pieces out that need too many of them. Lines to
 * the same hub share a lane when they look the same.
 * @param {Piece[]} pieces
 */
function shareLanes(pieces) {
  /** @type {Map<string, { before: number, links: Link[], pieces: Set<Piece> }>} */
  const byHub = new Map();
  for (const p of pieces)
    for (const l of p.links) {
      const hub = byHub.get(l.hub) ?? { before: 0, links: [], pieces: new Set() };
      hub.before += l.before ? 1 : -1;
      hub.links.push(l);
      byHub.set(l.hub, { ...hub, pieces: hub.pieces.add(p) });
    }
  const hubs = [...byHub].sort(([, a], [, b]) => b.pieces.size - a.pieces.size);
  /** @type {Map<string, { count: number, before: boolean }>} */
  const uses = new Map();
  for (const [id, hub] of hubs.slice(0, MAX_HUBS)) {
    // All lines of one hub on one side, or one of them would run around the rows.
    const before = hub.before >= 0;
    /** @type {Map<string, number>} */
    const parallel = new Map();
    for (const l of hub.links) {
      const key = `${before} ${l.edge.from === l.outside} ${id} ${lookOf(l.edge, l.outside)}`;
      const nth = parallel.get(`${key} ${l.inside}`) ?? 0;
      parallel.set(`${key} ${l.inside}`, nth + 1);
      l.before = before;
      l.lane = `${nth} ${key}`;
      uses.set(l.lane, { count: (uses.get(l.lane)?.count ?? 0) + 1, before });
    }
  }
  const lanes = [...uses].sort(([, a], [, b]) => b.count - a.count);
  const kept = new Set(
    [true, false]
      .flatMap((before) => lanes.filter(([, lane]) => lane.before === before).slice(0, MAX_LANES))
      .map(([lane]) => lane),
  );
  return pieces.filter((p) => p.links.every((l) => kept.has(l.lane)));
}

/**
 * Give every link a lane of its own. A flow has steps between its elements, and
 * a line that branches between them would look connected to them.
 * @param {Piece[]} pieces
 * @param {number} most Lanes that one side has room for.
 * @returns {boolean} Whether there is room.
 */
function separateLanes(pieces, most) {
  const links = pieces.flatMap((p) => p.links);
  links.forEach((l, i) => (l.lane = `own ${i}`));
  return (
    !links.some(isUnfit) &&
    [true, false].every((before) => links.filter((l) => l.before === before).length <= most)
  );
}

/**
 * Elements that hang together, with the flow between them.
 * @typedef {object} Flow
 * @property {GraphNode[]} all In source order.
 * @property {Map<GraphNode, Map<GraphNode, GraphEdge[]>>} next
 * @property {Map<GraphNode, Set<GraphNode>>} around
 * @property {Map<GraphNode, Link[]>} outer Connections with elements outside of the group.
 * @property {boolean} hasHidden Whether invisible edges force it into its direction.
 */

/**
 * @param {GraphNode[]} kids
 * @param {Links} links
 * @returns {Flow[]}
 */
function flowsOf(kids, links) {
  /** @type {Flow["next"]} */
  const next = new Map(kids.map((n) => [n, new Map()]));
  /** @type {Flow["around"]} */
  const around = new Map(kids.map((n) => [n, new Set()]));
  /** @type {Flow["outer"]} */
  const outer = new Map();
  for (const { edge, from, to } of links) {
    if (from && to) {
      const [a, b] = edge.data.reversed ? [to, from] : [from, to];
      const steps = /** @type {Map<GraphNode, GraphEdge[]>} */ (next.get(a));
      steps.set(b, [...(steps.get(b) ?? []), edge]);
      around.get(a)?.add(b);
      around.get(b)?.add(a);
      continue;
    }
    const own = /** @type {GraphNode} */ (from ?? to);
    const [inside, outside] = from ? [edge.from, edge.to] : [edge.to, edge.from];
    const before = (inside === edge.from) === !!edge.data.reversed;
    outer.set(own, [
      ...(outer.get(own) ?? []),
      { edge, inside, outside, hub: hubOf(edge, outside), before, lane: "" },
    ]);
  }
  /** @type {Flow[]} */
  const flows = [];
  const seen = new Set();
  for (const start of kids) {
    if (seen.has(start)) continue;
    const all = connected([start], around, new Set());
    for (const n of all) seen.add(n);
    const own = new Map(all.flatMap((n) => (outer.has(n) ? [[n, outer.get(n) ?? []]] : [])));
    if (all.length < SOME) continue;
    const hasHidden = all.some((n) =>
      [...(next.get(n)?.values() ?? [])].flat().some((e) => e.hidden),
    );
    flows.push({ all, next, around, outer: own, hasHidden });
  }
  return flows;
}

/**
 * A way through all elements without branches, except for what belongs to a
 * single element of it.
 * @param {Flow} flow
 * @returns {{ pieces: Piece[], kind: "chain", steps: GraphEdge[] } | null}
 */
function chainOf({ all, next, around, outer, hasHidden }) {
  const path = hasHidden ? null : longestWay(all, next);
  if (!path || path.length < SOME) return null;
  const onPath = new Set(path);
  /** @type {GraphEdge[]} */
  const steps = [];
  /** @type {Piece[]} */
  const pieces = [];
  for (const [i, main] of path.entries()) {
    const beside = [...(around.get(main) ?? [])].filter((n) => !onPath.has(n));
    const members = [main, ...connected(beside, around, onPath)];
    const ways = [...(next.get(main) ?? [])].filter(([n]) => onPath.has(n));
    if (members.length > 4 || ways.length !== (i < path.length - 1 ? 1 : 0)) return null;
    for (const [n, edges] of ways) {
      if (n !== path[i + 1] || edges.length > 1) return null;
      steps.push(edges[0]);
    }
    pieces.push({ main, members, links: members.flatMap((n) => outer.get(n) ?? []) });
  }
  // What belongs to two elements of the way would stand in two places.
  if (pieces.reduce((sum, p) => sum + p.members.length, 0) !== all.length) return null;
  return separateLanes(pieces, MAX_LANES) ? { pieces, kind: "chain", steps } : null;
}

/**
 * Everything that can be reached without passing `border`.
 * @param {GraphNode[]} start
 * @param {Map<GraphNode, Set<GraphNode>>} around
 * @param {Set<GraphNode>} border
 */
function connected(start, around, border) {
  const seen = new Set(start);
  for (const n of seen)
    for (const other of around.get(n) ?? []) if (!border.has(other)) seen.add(other);
  return [...seen];
}

/**
 * The longest way along the flow, or null when the flow runs in circles.
 * @param {GraphNode[]} nodes
 * @param {Map<GraphNode, Map<GraphNode, GraphEdge[]>>} next
 */
function longestWay(nodes, next) {
  /** @type {Map<GraphNode, number>} */
  const open = new Map(nodes.map((n) => [n, 0]));
  const stepsOf = (/** @type {GraphNode} */ n) => [...(next.get(n)?.keys() ?? [])];
  for (const n of nodes) for (const m of stepsOf(n)) open.set(m, (open.get(m) ?? 0) + 1);
  const order = nodes.filter((n) => !open.get(n));
  /** @type {Map<GraphNode, { length: number, from: GraphNode | null }>} */
  const ways = new Map(order.map((n) => [n, { length: 1, from: null }]));
  let last = order[0];
  for (const n of order) {
    const { length } = /** @type {{ length: number }} */ (ways.get(n));
    if (length > (ways.get(last)?.length ?? 0)) last = n;
    for (const m of stepsOf(n)) {
      if (length + 1 > (ways.get(m)?.length ?? 0)) ways.set(m, { length: length + 1, from: n });
      const left = (open.get(m) ?? 0) - 1;
      open.set(m, left);
      if (!left) order.push(m);
    }
  }
  if (order.length < nodes.length) return null;
  /** @type {GraphNode[]} */
  const path = [];
  for (let n = /** @type {GraphNode | null} */ (last); n; n = ways.get(n)?.from ?? null)
    path.unshift(n);
  return path;
}
