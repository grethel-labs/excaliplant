// Checks and random diagrams for the geometry of graph layouts.

import { segmentInBox } from "../src/layout/labels.mjs";
import { prng } from "../scripts/elk-corpus.mjs";

/** Half the width of the largest icon that stands above its label. */
const ICON = 17;

/** Whether a line that comes from `next` ends at the border of a box, or beside the icon in it. */
function touches([px, py], next, { x, y, width, height }) {
  const gaps = [px - x, x + width - px, py - y, y + height - py];
  const least = Math.min(...gaps);
  const isBeside = Math.abs(py - next[1]) < 0.5 && Math.abs(px - x - width / 2) < ICON;
  return Math.abs(least) < 1.5 || (least > 0 && isBeside);
}

/**
 * Everything that is wrong with the geometry of a layout. Nodes in `exact` may
 * lie outside of their group, on other groups and on each other, and lines
 * between those can start inside of them.
 * @param {object} layout
 * @param {Set<string>} [exact]
 */
export function problemsOf(layout, exact = new Set()) {
  const problems = [];
  const all = [
    ...Object.entries(layout.nodes).map(([id, n]) => ({ id, ...n, isGroup: false })),
    ...Object.entries(layout.groups).map(([id, n]) => ({ id, ...n, isGroup: true })),
  ];
  const byId = new Map(all.map((n) => [n.id, n]));
  const contains = (outer, n) => {
    for (let p = byId.get(n.parent); p; p = byId.get(p.parent)) if (p === outer) return true;
    return false;
  };
  for (const [i, a] of all.entries()) {
    const p = byId.get(a.parent);
    if (
      p &&
      !exact.has(a.id) &&
      (a.x < p.x - 0.1 ||
        a.y < p.y - 0.1 ||
        a.x + a.width > p.x + p.width + 0.1 ||
        a.y + a.height > p.y + p.height + 0.1)
    )
      problems.push(`${a.id} sticks out of ${p.id}`);
    for (const b of all.slice(i + 1)) {
      if (contains(a, b) || contains(b, a)) continue;
      if (exact.has(a.id) ? b.isGroup || exact.has(b.id) : a.isGroup && exact.has(b.id)) continue;
      const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      if (w > 1 && h > 1) problems.push(`${a.id} overlaps ${b.id}`);
    }
  }
  for (const [id, e] of Object.entries(layout.edges)) {
    const ends = [
      [e.from, ...e.points],
      [e.to, ...[...e.points].reverse()],
    ];
    for (const [end, point, next] of exact.size || !e.points.length ? [] : ends)
      if (byId.has(end) && !touches(point, next, byId.get(end)))
        problems.push(`${id} does not touch ${end}`);
    for (const n of all) {
      if (n.isGroup || n.id === e.from || n.id === e.to) continue;
      const box = { x: n.x + 1.5, y: n.y + 1.5, w: n.width - 3, h: n.height - 3 };
      if (e.points.some((p, i) => i > 0 && segmentInBox(e.points[i - 1], p, box) > 0.5))
        problems.push(`${id} runs through ${n.id}`);
    }
  }
  return problems;
}

/** Box of a scene element. */
const boxOf = (e) => ({ x: e.x, y: e.y, w: e.width, h: e.height });

const overlapOf = (a, b) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return Math.min(w, h);
};

/** Arrows, labels, titles and node boxes as they are drawn, by element ID. */
function drawingOf(result) {
  const { origin, nodes, groups } = result.layout;
  const edges = [];
  const labels = [];
  const titles = [];
  for (const e of result.excalidraw.elements) {
    const owner = e.customData?.excaliplantElement;
    if (!owner) continue;
    if (owner.kind === "edge" && e.type === "arrow")
      edges.push({
        ...owner,
        points: e.points.map(([x, y]) => [x + e.x, y + e.y]),
        heads: [e.startArrowhead, e.endArrowhead],
        look: [e.strokeColor, e.strokeStyle, e.strokeWidth].join(),
      });
    if (owner.kind === "edge" && e.type === "text") labels.push({ ...owner, box: boxOf(e) });
    if (owner.kind === "group" && e.type === "text") titles.push({ ...owner, box: boxOf(e) });
  }
  const placed = (/** @type {object} */ list) =>
    Object.entries(list).map(([id, n]) => ({
      id,
      box: { x: n.x + origin.x, y: n.y + origin.y, w: n.width, h: n.height },
    }));
  return { edges, labels, titles, boxes: placed(nodes), groups: placed(groups) };
}

/** Length of the parts of a route that run along the sides of a box. */
function alongBox(pts, box, distance) {
  let sum = 0;
  const [lo, hi] = [
    [box.x, box.y],
    [box.x + box.w, box.y + box.h],
  ];
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    const axis = Math.abs(a[0] - b[0]) < 0.5 ? 0 : 1;
    const m = 1 - axis;
    if (Math.min(Math.abs(a[axis] - lo[axis]), Math.abs(a[axis] - hi[axis])) >= distance) continue;
    const shared = Math.min(Math.max(a[m], b[m]), hi[m]) - Math.max(Math.min(a[m], b[m]), lo[m]);
    if (shared > 3) sum += shared;
  }
  return sum;
}

/** Length for which two orthogonal routes lie closer than `near`, and how often they cross. */
function meetingOf(p, q, near = 3) {
  let shared = 0;
  let crossings = 0;
  for (let i = 1; i < p.length; i++) {
    for (let j = 1; j < q.length; j++) {
      const [a, b, c, d] = [p[i - 1], p[i], q[j - 1], q[j]];
      const axis = Math.abs(a[0] - b[0]) < 0.5 ? 0 : 1;
      const other = Math.abs(c[0] - d[0]) < 0.5 ? 0 : 1;
      const m = 1 - axis;
      if (axis === other) {
        if (Math.abs(a[axis] - c[axis]) > near) continue;
        const from = Math.max(Math.min(a[m], b[m]), Math.min(c[m], d[m]));
        const to = Math.min(Math.max(a[m], b[m]), Math.max(c[m], d[m]));
        if (to - from > 3) shared += to - from;
      } else if (
        c[axis] !== d[axis] &&
        Math.min(c[axis], d[axis]) < a[axis] &&
        Math.max(c[axis], d[axis]) > a[axis] &&
        Math.min(a[m], b[m]) < c[m] &&
        Math.max(a[m], b[m]) > c[m]
      )
        crossings++;
    }
  }
  return { shared, crossings };
}

/** Pixels of lines on top of another line that looks different, or closer to it than `near`. */
export function mergedLooks(result, near) {
  const { edges } = drawingOf(result);
  let sum = 0;
  for (const [i, e] of edges.entries())
    for (const f of edges.slice(i + 1))
      if (e.look !== f.look) sum += meetingOf(e.points, f.points, near).shared;
  return sum;
}

/**
 * Whether lines of two elements cross where the reader could take the crossing
 * for a branch: anywhere but right in front of an element that has a line to both.
 */
export function unclearCrossings(result, a, b) {
  const { edges } = drawingOf(result);
  const otherOf = (e, hub) => (e.from === hub ? e.to : e.from);
  const linesOf = (hub) => edges.filter((e) => e.from === hub || e.to === hub);
  const common = linesOf(a)
    .map((e) => otherOf(e, a))
    .filter((id) => linesOf(b).some((e) => otherOf(e, b) === id));
  /** The line without its last part, and that part when it belongs to a common element. */
  const partsOf = (e, hub) => {
    const pts = e.from === hub ? e.points : [...e.points].reverse();
    const isCommon = common.includes(otherOf(e, hub));
    return { way: isCommon ? pts.slice(0, -1) : pts, end: isCommon ? pts.slice(-2) : [] };
  };
  const unclear = [];
  for (const e of linesOf(a))
    for (const f of linesOf(b)) {
      const [p, q] = [partsOf(e, a), partsOf(f, b)];
      if (meetingOf(p.way, q.way).crossings) unclear.push(`${e.id} and ${f.id}`);
    }
  return unclear;
}

/**
 * What makes a drawing hard to read, as numbers to add up over many diagrams.
 * @returns {Record<string, number>}
 */
export function qualityOf(result) {
  const { edges, labels, titles, boxes, groups } = drawingOf(result);
  const q = {
    /** Pixels of lines on top of another line. */
    merged: 0,
    /** The same for edges without a common end. */
    mergedUnrelated: 0,
    crossings: 0,
    /** Lines through the title of a group. */
    titles: 0,
    /** Lines through the label of another edge, and labels on nodes and on other labels. */
    labels: 0,
    /** Heads whose last segment is shorter than the head. */
    shortHeads: 0,
    /** Lines that nearly touch a node. */
    close: 0,
    /** Pixels of lines along the side of a node that is less than 14 px away. */
    hugging: 0,
    /** Pixels of lines on the border of a group. */
    borders: 0,
    /** Lines through groups that hold neither end. */
    foreign: 0,
    /** Edges that leave a group although it holds both ends. */
    leaving: 0,
    /** Single ends far from the middle of their side. */
    offCentre: 0,
    /** Inner segments that look like a mistake. */
    jogs: 0,
    /** Edges against the direction of the diagram. */
    against: 0,
    /** Ends on the sides that the flow does not use. */
    sideways: 0,
    /** Ends near the corners of shapes that do not fill theirs. */
    loose: 0,
    /** Neighbours that are nearly in one row. */
    uneven: 0,
    /** Length of all lines. */
    length: 0,
    bends: 0,
  };
  const flow = result.layout.direction === "LR" ? 0 : 1;
  const boxById = new Map([...boxes, ...groups].map((b) => [b.id, b.box]));
  const placeOf = (id) => result.layout.nodes[id] ?? result.layout.groups[id];
  const isInside = (id, group) => {
    for (let at = id; at; at = placeOf(at).parent) if (at === group) return true;
    return false;
  };
  const middleOf = (box, axis) => (axis === 0 ? box.x + box.w / 2 : box.y + box.h / 2);
  /** Ends by side of a node. @type {Map<string, number[]>} */
  const sides = new Map();
  for (const [i, e] of edges.entries()) {
    const pts = e.points;
    for (const f of edges.slice(i + 1)) {
      const { shared, crossings } = meetingOf(pts, f.points);
      q.merged += shared;
      q.crossings += crossings;
      if (![f.from, f.to].some((id) => id === e.from || id === e.to)) q.mergedUnrelated += shared;
    }
    const hits = (box, least = 0.5) =>
      pts.some((p, k) => k > 0 && segmentInBox(pts[k - 1], p, box) > least);
    for (const t of titles) if (hits(t.box)) q.titles++;
    for (const l of labels) if (l.id !== e.id && hits(l.box)) q.labels++;
    for (const { id, box } of boxes) {
      if (id === e.from || id === e.to) continue;
      if (hits({ x: box.x - 5, y: box.y - 5, w: box.w + 10, h: box.h + 10 })) q.close++;
    }
    const ends = [
      [pts[0], pts[1]],
      [pts[pts.length - 1], pts[pts.length - 2]],
    ];
    e.heads.forEach((head, k) => {
      const [a, b] = ends[k];
      if (head && Math.hypot(a[0] - b[0], a[1] - b[1]) < 24) q.shortHeads++;
    });
    for (let k = 1; k < pts.length; k++)
      q.length += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    q.bends += pts.length - 2;
    const [from, to] = [boxById.get(e.from), boxById.get(e.to)];
    if (from !== to && middleOf(to, flow) < middleOf(from, flow) - 1) q.against++;
    for (const [id, box, [a, b]] of [
      [e.from, from, ends[0]],
      [e.to, to, ends[1]],
    ]) {
      const axis = Math.abs(a[0] - b[0]) < 0.5 ? 0 : 1;
      if (axis === flow) q.sideways++;
      const side = `${id} ${axis} ${a[1 - axis] > middleOf(box, 1 - axis)}`;
      const off = Math.abs(a[axis] - middleOf(box, axis)) / (axis === 0 ? box.w : box.h);
      sides.set(side, [...(sides.get(side) ?? []), off]);
      const shape = result.model.nodes.get(id)?.shape;
      if (off > 0.31 && ["cloud", "database", "queue", "storage"].includes(shape)) q.loose++;
    }
    for (let k = 2; k < pts.length - 1; k++)
      if (Math.abs(pts[k][0] - pts[k - 1][0]) + Math.abs(pts[k][1] - pts[k - 1][1]) < 12) q.jogs++;
    for (const { id, box } of boxes)
      if (id !== e.from && id !== e.to) q.hugging += alongBox(pts, box, 14);
    for (const { id, box } of groups) {
      q.borders += alongBox(pts, box, 3);
      const inside = [e.from, e.to].filter((n) => n !== id && isInside(n, id)).length;
      if (!inside && ![e.from, e.to].includes(id) && hits(box)) q.foreign++;
      const isOut = ([x, y]) =>
        x < box.x - 1 || y < box.y - 1 || x > box.x + box.w + 1 || y > box.y + box.h + 1;
      if (inside === 2 && pts.some(isOut)) q.leaving++;
    }
  }
  for (const [i, a] of boxes.entries())
    for (const b of boxes.slice(i + 1)) {
      if (result.layout.nodes[a.id].parent !== result.layout.nodes[b.id].parent) continue;
      const off = Math.abs(middleOf(a.box, flow) - middleOf(b.box, flow));
      if (off > 1 && off < 20 && overlapOf(a.box, b.box) > -100) q.uneven++;
    }
  for (const offs of sides.values()) if (offs.length === 1 && offs[0] > 0.3) q.offCentre++;
  for (const [i, l] of labels.entries()) {
    for (const { box } of boxes) if (overlapOf(l.box, box) > 1) q.labels++;
    for (const o of labels.slice(i + 1)) if (overlapOf(l.box, o.box) > 1) q.labels++;
  }
  return q;
}

/**
 * How much a drawing changed for people who know the earlier one.
 * @returns {Record<string, number>}
 */
export function changeOf(before, after) {
  const q = {
    /** Nodes with another position. */
    moved: 0,
    way: 0,
    /** Siblings next to each other that are on other sides now. */
    turned: 0,
    /** Edges that got another shape although both ends are still there. */
    rerouted: 0,
    /** Growth at the top and left, which moves everything on the page. */
    shift: 0,
  };
  const both = [];
  for (const kind of ["nodes", "groups"])
    for (const [id, a] of Object.entries(before[kind])) {
      const b = after[kind][id];
      if (!b) continue;
      if (a.parent === b.parent) both.push([a, b]);
      const way = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
      if (kind === "groups" || !way) continue;
      q.moved++;
      q.way += way;
    }
  /** Side of `a` on which `b` is, when they are in one row or column. */
  const sideOf = (a, b) => {
    const inColumn = a.x < b.x + b.width && b.x < a.x + a.width;
    const inRow = a.y < b.y + b.height && b.y < a.y + a.height;
    if (inColumn === inRow) return "";
    return inRow ? (a.x < b.x ? "right" : "left") : a.y < b.y ? "below" : "above";
  };
  for (const [i, [a, a2]] of both.entries())
    for (const [b, b2] of both.slice(i + 1)) {
      const side = a.parent === b.parent && sideOf(a, b);
      if (side && side !== sideOf(a2, b2)) q.turned++;
    }
  for (const [id, a] of Object.entries(before.edges)) {
    const b = after.edges[id];
    if (b && a.points.length !== b.points.length) q.rerouted++;
  }
  const least = (layout, key) =>
    Math.min(...["nodes", "groups"].flatMap((k) => Object.values(layout[k]).map((n) => n[key])));
  for (const key of ["x", "y"]) q.shift += Math.max(0, least(before, key) - least(after, key));
  return q;
}

/** A random diagram as data, so that tests can edit it. */
export function randomDiagram(seed) {
  const r = prng(seed * 7919 + 3);
  const count = r.int(4, 30);
  const groups = Array.from({ length: r.int(0, Math.floor(count / 5)) }, (_, i) => ({
    id: `G${i}`,
    parent: i && r.chance(0.35) ? `G${r.int(0, i - 1)}` : null,
    keyword: r.pick(["package", "node", "rectangle", "frame"]),
  }));
  const nodes = Array.from({ length: count }, (_, i) => ({
    id: `N${i}`,
    parent: groups.length && r.chance(0.7) ? r.pick(groups).id : null,
    keyword: r.pick(["component", "node", "database", "actor", "interface", "usecase", "cloud"]),
    label: `${r.pick(["Name", "A longer name here", "X"])} ${i}`,
  }));
  const edges = Array.from({ length: r.int(count >> 1, count + 5) }, () => {
    const from = r.int(0, count - 1);
    const to = Math.min(count - 1, from + r.int(0, 6));
    const label = r.chance(0.3) ? r.pick(["uses", "calls it", "a longer label"]) : "";
    return { from: `N${from}`, to: `N${to}`, label };
  });
  if (groups.length) edges.push({ from: "N0", to: r.pick(groups).id, label: "" });
  return { r, lr: r.chance(0.4), groups, nodes, edges, notes: [] };
}

export function sourceOf({ lr, groups, nodes, edges, notes }) {
  const lines = ["@startuml", ...(lr ? ["left to right direction"] : [])];
  const walk = (parent) => {
    for (const n of nodes)
      if (n.parent === parent) lines.push(`${n.keyword} "${n.label}" as ${n.id}`);
    for (const g of groups) {
      if (g.parent !== parent) continue;
      lines.push(`${g.keyword} "${g.title ?? `Title of ${g.id}`}" as ${g.id} {`);
      walk(g.id);
      lines.push("}");
    }
  };
  walk(null);
  for (const e of edges) lines.push(`${e.from} --> ${e.to}${e.label && ` : ${e.label}`}`);
  const isThere = (id) => [...nodes, ...groups].some((n) => n.id === id);
  for (const n of notes) if (isThere(n.of)) lines.push(`note ${n.side} of ${n.of} : ${n.text}`);
  return lines.concat("@enduml").join("\n");
}

/** One edit that a person could make. */
export function edit(d, id, wanted) {
  const { r } = d;
  const isInside = (x, g) => {
    for (let p = x.parent; p; p = d.groups.find((o) => o.id === p)?.parent)
      if (p === g.id) return true;
    return false;
  };
  const component = (nodeId, parent, label = `New ${nodeId}`) =>
    d.nodes.push({ id: nodeId, parent, keyword: "component", label });
  const kinds = {
    "add a node": () => {
      const other = r.pick(d.nodes).id;
      component(id, d.groups.length && r.chance(0.6) ? r.pick(d.groups).id : null);
      d.edges.push({ from: other, to: id, label: r.chance(0.4) ? "new link" : "" });
      if (r.chance(0.2)) d.edges.push({ from: id, to: other, label: "" });
    },
    "add a group": () => {
      d.edges.push({ from: r.pick(d.nodes).id, to: `${id}n0`, label: "" });
      d.groups.push({ id, parent: null, keyword: "package" });
      for (let i = 0; i < 4; i++) component(`${id}n${i}`, id);
      for (let i = 1; i < 4; i++)
        d.edges.push({ from: `${id}n${i - 1}`, to: `${id}n${i}`, label: "" });
    },
    "wrap nodes in a group": () => {
      d.groups.push({ id, parent: null, keyword: "node" });
      for (const n of d.nodes) if (!n.parent && r.chance(0.3)) n.parent = id;
    },
    "remove a group around its content": () => {
      const g = r.pick(d.groups);
      if (!g) return;
      d.groups = d.groups.filter((x) => x !== g);
      for (const x of [...d.nodes, ...d.groups]) if (x.parent === g.id) x.parent = g.parent;
      d.edges = d.edges.filter((e) => e.from !== g.id && e.to !== g.id);
    },
    "move a node": () => {
      if (d.groups.length) r.pick(d.nodes).parent = r.pick(d.groups).id;
    },
    "move a group": () => {
      if (d.groups.length < 2) return;
      const [g, into] = [r.pick(d.groups), r.pick(d.groups)];
      if (g !== into && !isInside(into, g)) g.parent = into.id;
    },
    "rename a node": () => {
      r.pick(d.nodes).label = "A much longer label than before";
    },
    "remove a node": () => {
      const n = r.pick(d.nodes);
      if (d.nodes.length < 3) return;
      d.nodes = d.nodes.filter((x) => x !== n);
      d.edges = d.edges.filter((e) => e.from !== n.id && e.to !== n.id);
    },
    "collapse a group": () => {
      const g = r.pick(d.groups);
      if (!g) return;
      const gone = new Set([...d.nodes, ...d.groups].filter((x) => isInside(x, g)));
      const ids = new Set([...gone].map((x) => x.id));
      const end = (/** @type {string} */ x) => (ids.has(x) ? g.id : x);
      d.nodes = d.nodes.filter((x) => !gone.has(x));
      d.groups = d.groups.filter((x) => !gone.has(x) && x !== g);
      component(g.id, g.parent);
      d.edges = d.edges.map((e) => ({ ...e, from: end(e.from), to: end(e.to) }));
      d.edges = d.edges.filter((e) => e.from !== e.to);
    },
    "expand a node": () => {
      const n = r.pick(d.nodes);
      d.nodes = d.nodes.filter((x) => x !== n);
      d.groups.push({ id: n.id, parent: n.parent, keyword: "package" });
      for (let i = 0; i < 5; i++) component(`${id}n${i}`, n.id);
      d.edges.push({ from: `${id}n0`, to: `${id}n1`, label: "x" });
    },
    "label an edge": () => {
      const e = d.edges.length && r.pick(d.edges);
      if (e) e.label = r.pick(["new", "a much longer label", "two lines\\nof text", ""]);
    },
    "add a note": () => {
      const side = r.pick(["left", "right", "top", "bottom"]);
      d.notes.push({ of: r.pick(d.nodes).id, side, text: `About ${id}` });
    },
    "add edges": () => {
      const n = r.pick(d.nodes).id;
      d.edges.push({ from: n, to: n, label: "self" });
      d.edges.push({ from: r.pick(d.nodes).id, to: r.pick(d.nodes).id, label: "" });
    },
  };
  const kind = wanted ?? r.pick(Object.keys(kinds));
  kinds[kind]();
  return kind;
}
