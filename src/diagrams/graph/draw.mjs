/**
 * Draw a laid-out graph model onto the canvas.
 * @module diagrams/graph/draw
 */

import {
  folderOutline,
  meetOutline,
  rectangle,
  shape as shapeDef,
  arc,
  folderTab,
} from "../../draw/shapes.mjs";
import { roleStyle, themeColor } from "../../draw/theme.mjs";
import { TRANSPARENT, mixColors } from "../../syntax/color.mjs";
import { identifyGraph } from "../../model/identity.mjs";
import { Obstacles, alongPolyline, nearEnd, segmentInBox } from "../../layout/labels.mjs";
import { isLoop } from "./loops.mjs";
import { hasTab, tabWidth } from "./route.mjs";
import { drawToggle, isCollapsedFolder } from "./toggle.mjs";
import { collapsedContent } from "./content.mjs";
import { drawMarks } from "../../draw/marks.mjs";
import { BADGE_HEIGHT, STATUS_SIZE } from "../../draw/status.mjs";

/** @typedef {import("../../model/graph.mjs").GraphModel} GraphModel */
/** @typedef {import("../../model/graph.mjs").GraphNode} GraphNode */
/** @typedef {import("../../draw/canvas.mjs").Canvas} Canvas */
/** @typedef {(x: number, y: number) => string} BackgroundAt */
/** @typedef {{ node: GraphNode, draw: (obstacles: Obstacles, backgroundAt: BackgroundAt) => void }} ContainerHeader */

const VISIBILITY = {
  "+": { shape: "circle", color: "special.visibility-public.stroke", filled: true },
  "-": { shape: "square", color: "special.visibility-private.stroke", filled: false },
  "#": { shape: "diamond", color: "special.visibility-protected.stroke", filled: true },
  "~": { shape: "triangle", color: "special.visibility-package.stroke", filled: false },
};

/**
 * @param {GraphModel} model
 * @param {Canvas} canvas
 */
export function drawGraph(model, canvas) {
  const theme = canvas.theme;
  const identities = identifyGraph(model);
  /** @type {Map<string, string>} */
  const ids = new Map();
  const nodes = [...model.nodes.values()].filter((n) => !n.hidden && !n.removed);
  nodes.sort((a, b) => Number(b.container) - Number(a.container) || a.depth - b.depth);

  // Everything labels must keep clear of: nodes, connector lines and their heads.
  const obstacles = new Obstacles();
  for (const n of nodes) {
    if (!n.container)
      obstacles.addBox(
        { x: n.x, y: n.y, w: n.width, h: n.height },
        { weight: 3, owner: `node:${n.id}` },
      );
  }
  // Container outlines: labels should not sit on a frame line.
  for (const n of nodes) {
    if (!n.container) continue;
    const owner = `title:${n.id}`;
    const t = 3;
    const tab = n.shape === "package" || n.shape === "folder" ? n.headerHeight : 0;
    for (const box of [
      { x: n.x, y: n.y + tab, w: n.width, h: t },
      { x: n.x, y: n.y + n.height - t, w: n.width, h: t },
      { x: n.x, y: n.y, w: t, h: n.height },
      { x: n.x + n.width - t, y: n.y, w: t, h: n.height },
    ])
      obstacles.addBox(box, { weight: 6, owner });
  }
  /** @type {{ edge: import("../../model/graph.mjs").GraphEdge, from: GraphNode, to: GraphNode, pts: [number, number][] }[]} */
  const visible = [];
  for (const edge of model.edges) {
    if (edge.hidden || edge.points.length < 2) continue;
    const from = model.nodes.get(edge.from);
    const to = model.nodes.get(edge.to);
    if (!from || !to || from.hidden || to.hidden) continue;
    /** @type {[number, number][]} */
    const pts = edge.points.map((p) => [p[0], p[1]]);
    pts[0] = clip(pts[0], pts[1], from, edge);
    pts[pts.length - 1] = clip(pts[pts.length - 1], pts[pts.length - 2], to, edge);
    visible.push({ edge, from, to, pts });
    obstacles.addPolyline(pts, { owner: edge.id });
    if (edge.startHead) obstacles.addHead(pts[0], pts[1]);
    if (edge.endHead) obstacles.addHead(pts[pts.length - 1], pts[pts.length - 2]);
  }

  /** @type {ContainerHeader[]} */
  const headers = [];
  const content = collapsedContent(model, identities, canvas.liveStatus);
  /** @param {GraphNode} node @param {() => string | null | void} draw */
  const drawPartsOf = (node, draw) => {
    const { element, token } = identities.nodes.get(node.id);
    return canvas.withElement(element, () => canvas.withHookAlias(node.id, draw, node), token);
  };
  /** @type {Map<string, any>} First primitive of each node, where a live status keeps its place. */
  const firsts = new Map();
  for (const node of nodes) {
    const start = canvas.elements.length;
    const id = drawPartsOf(node, () => canvas.group(() => drawNode(node, canvas, theme, headers)));
    if (id) ids.set(node.id, id);
    if (canvas.elements.length === start) continue;
    const first = canvas.elements[start];
    firsts.set(node.id, first);
    canvas.markPosition(first, {
      x: node.x,
      y: node.y,
      parent: node.parent ? identities.nodes.get(node.parent.id).element.id : null,
      fixed: node.data.pinned === true,
      hidden: node.data.hiddenPositions,
    });
    canvas.markContent(first, content.groups.get(node.id));
  }
  // Edge label backdrops take the colour of the innermost container below them.
  const containers = nodes.filter((n) => n.container).sort((a, b) => b.depth - a.depth);
  /** @param {number} px @param {number} py */
  const backgroundAt = (px, py) => {
    const c = containers.find(
      (n) =>
        px >= n.x &&
        px <= n.x + n.width &&
        py >= n.y &&
        py <= n.y + n.height &&
        n.data.fill &&
        n.data.fill !== TRANSPARENT,
    );
    return c ? c.data.fill : (theme.surface ?? theme.background);
  };
  for (const v of visible) {
    const { element, token } = identities.edges.get(v.edge.id);
    const start = canvas.elements.length;
    canvas.withElement(
      element,
      () =>
        canvas.withHookAlias(v.edge.data.hookAlias, () =>
          drawEdge(v.edge, v.from, v.to, canvas, ids, v.pts, obstacles, backgroundAt),
        ),
      token,
    );
    canvas.markContent(canvas.elements[start], content.edges.get(v.edge.id));
  }
  // Container titles last: placed where lines cross least, drawn above the lines.
  for (const { node, draw } of headers)
    drawPartsOf(node, () => canvas.withPart("title", () => draw(obstacles, backgroundAt)));
  for (const node of nodes) if (node.data.toggle) drawPartsOf(node, () => drawToggle(canvas, node));
  // Status and badges on top of everything. They take no part in the layout.
  if (canvas.marks.size || canvas.liveStatus) {
    /** @type {Map<string, { x: number, y: number, w: number, h: number }[]>} */
    const ends = new Map();
    for (const v of visible) {
      const reversed = [...v.pts].reverse();
      for (const [node, pts, head] of /** @type {const} */ ([
        [v.from, v.pts, v.edge.startHead],
        [v.to, reversed, v.edge.endHead],
      ])) {
        const list = ends.get(node.id) ?? [];
        list.push(edgeEnd(pts, !!head));
        ends.set(node.id, list);
      }
    }
    /** @type {{ x: number, y: number, w: number, h: number }[]} */
    const taken = [];
    for (const node of nodes) {
      const anchor = { ...markAnchor(node), avoid: ends.get(node.id), taken };
      drawPartsOf(node, () => drawMarks(canvas, node.id, anchor, firsts.get(node.id)));
    }
  }
}

/**
 * Where the status of a node or group sits.
 * - Leaves: on the top line at the top right corner, a little inside. Badges go left,
 *   and a row that is too wide continues in a row above.
 * - Groups: on the top outline, reaching a few pixels into the group, so that the marks
 *   keep away from the title and from the marks of nodes inside. Badges that do not fit
 *   before the title or the left edge continue to the right of the symbol.
 * - Icons and ellipses: on the corner of the icon or on the outline at 45 degrees, with
 *   the badges on the right so that they do not cover the shape.
 * @param {GraphNode} node
 * @returns {import("../../draw/status.mjs").MarkAnchor}
 */
export function markAnchor(node) {
  const anchor = { ...placeMarks(node), maxWidth: Math.max(80, node.width) };
  return { ...anchor, alternatives: alternativesFor(node, anchor) };
}

/** How much of a line next to its end the badges keep clear of. */
const END_LENGTH = 20;

/**
 * The box around the last stretch of an edge at a node, with its head.
 * @param {[number, number][]} pts The edge, starting at the node.
 * @param {boolean} head
 */
function edgeEnd(pts, head) {
  const near = [pts[0]];
  let left = END_LENGTH;
  for (let i = 1; i < pts.length && left > 0; i++) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    const d = Math.hypot(bx - ax, by - ay);
    if (d <= left) near.push(pts[i]);
    else near.push([ax + ((bx - ax) * left) / d, ay + ((by - ay) * left) / d]);
    left -= d;
  }
  const pad = head ? 7 : 3;
  const xs = near.map((p) => p[0]);
  const ys = near.map((p) => p[1]);
  const x = Math.min(...xs) - pad;
  const y = Math.min(...ys) - pad;
  return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y };
}

/**
 * Where the badges go when the first place covers an edge end: to the right of
 * the symbol, outward, then along the bottom edge at the right corner.
 * @param {GraphNode} node
 * @param {import("../../draw/status.mjs").MarkAnchor} anchor
 * @returns {Partial<import("../../draw/status.mjs").MarkAnchor>[]}
 */
function alternativesFor(node, anchor) {
  const { x, y, width: w, height: h } = node;
  const out = x + w + Math.max(w, 160);
  const geo = node.data.geo;
  /** @type {Partial<import("../../draw/status.mjs").MarkAnchor>[]} */
  const list = [];
  // One row, however long: a second row would stand above the shape, where edges arrive.
  list.push({ badges: "right", limit: Infinity, spill: false });
  if (geo?.placement === "below") {
    // Beside the lower half of the icon, above its label.
    const [iw, ih] = geo.icon;
    const bx = x + (w + iw) / 2 + 2;
    list.push({
      x: bx,
      y: y + ih - BADGE_HEIGHT / 2,
      badges: "right",
      free: true,
      limit: out,
      spill: false,
    });
    return list;
  }
  const round =
    node.shape === "usecase" ||
    node.shape === "circle" ||
    node.shape === "cloud" ||
    node.data.round;
  if (round || node.shape === "diamond") {
    const k = node.shape === "diamond" ? 0.25 : Math.SQRT1_2 / 2;
    const bx = node.shape === "diamond" ? x + w * 0.75 : x + w / 2 + w * k;
    const by = node.shape === "diamond" ? y + h * 0.75 : y + h / 2 + h * k;
    list.push({ x: bx, y: by, badges: "right", free: true, limit: out, spill: false });
  } else {
    const lift = node.container ? -6 : 0;
    list.push({
      x: x + w - 3,
      y: y + h + lift,
      badges: "left",
      free: true,
      limit: x,
      spill: false,
    });
  }
  return list;
}

/** @param {GraphNode} node @returns {import("../../draw/status.mjs").MarkAnchor} */
function placeMarks(node) {
  const { x, y, width: w, height: h } = node;
  const geo = node.data.geo;
  const inset = 3;
  /** Groups: how far above their top line the marks are centred, so that they reach 2 px into the group. */
  const lift = 6;
  if (geo?.placement === "below") {
    const [iw] = geo.icon;
    const left = x + (w - iw) / 2;
    return { x: left + iw + 2, y, badges: "right", limit: x + w + STATUS_SIZE / 2 };
  }
  if (node.shape === "diamond")
    return { x: x + w * 0.75, y: y + h * 0.25, badges: "right", limit: x + w + STATUS_SIZE / 2 };
  if (
    node.shape === "usecase" ||
    node.shape === "circle" ||
    node.shape === "cloud" ||
    node.data.round
  ) {
    // The point of the ellipse at 45 degrees. The corner of its box is far off the line.
    const quarter = Math.SQRT1_2 / 2;
    return {
      x: x + w / 2 + w * quarter,
      y: y + h / 2 - h * quarter,
      badges: "right",
      limit: x + w + STATUS_SIZE / 2,
    };
  }
  if (node.container) {
    if (node.shape === "package" || node.shape === "folder") {
      // The free space right of the tab, on the line of the body.
      return {
        x: x + w,
        y: y + (geo?.headerHeight ?? 0) - lift,
        limit: x + tabWidth(node) + 6,
        spill: true,
      };
    }
    if (node.shape === "frame" && geo?.blocks?.length) {
      const tag = Math.max(...geo.blocks.map((/** @type {any} */ b) => b.width)) + 20 + 8;
      return { x: x + w, y: y - lift, limit: x + tag + 6, spill: true };
    }
    return { x: x + w, y: y - lift, limit: x, spill: true };
  }
  if (isCollapsedFolder(node)) {
    const tab = folderTab(w);
    return { x: x + w - inset, y: y + tab.height, limit: x + tab.width + 6 };
  }
  if (geo?.generics) {
    // The type parameter box sticks out of the top right corner.
    const gw = geo.generics.width + 10;
    return { x: x + w - gw - STATUS_SIZE / 2 - 2, y, limit: x };
  }
  // A tiny node, such as a port, lets a row reach a little beyond its left edge.
  return { x: x + w - inset, y, limit: Math.min(x, x + w - 96) };
}

/**
 * Resolve node style from role, colour spec and theme.
 * @param {GraphNode} node
 * @param {import("../../draw/theme.mjs").Theme} theme
 */
export function nodeStyle(node, theme) {
  const c = node.colors;
  return roleStyle(theme, node.role, {
    fill: c.fill,
    stroke: c.stroke,
    text: c.text ?? node.data.textStyle?.text,
    fontSize: node.data.textStyle?.fontSize,
    strokeStyle: c.strokeStyle,
    // Graph data shows every stereotype and uses none as a marker.
    fillStyle: !node.data.literal && node.stereotypes.includes("c4") ? "solid" : undefined,
    strokeWidth: c.strokeWidth,
  });
}

/**
 * @param {GraphNode} node
 * @param {Canvas} canvas
 * @param {import("../../draw/theme.mjs").Theme} theme
 * @param {ContainerHeader[] | null} [headers] Deferred container titles.
 * @returns {string | null} Bindable element id.
 */
export function drawNode(node, canvas, theme, headers = null) {
  const s = nodeStyle(node, theme);
  const style = {
    stroke: s.stroke,
    fill: s.fill,
    fillStyle: s.fillStyle,
    strokeWidth: s.strokeWidth,
    strokeStyle: s.strokeStyle,
    link: node.link,
  };
  const { x, y, width: w, height: h } = node;
  const geo = node.data.geo;
  if (node.data.draw) return node.data.draw(canvas, node, style, s);
  if (geo?.kind === "container") {
    // Containers get a light tint so nested elements stay readable.
    const fill =
      node.colors.fill ??
      (s.fill === TRANSPARENT
        ? TRANSPARENT
        : mixColors(s.fill, theme.surface ?? theme.background, 0.6));
    node.data.fill = fill;
    return drawContainer(node, canvas, { ...style, fill }, s.text, headers);
  }
  if (geo?.kind === "class") return drawClass(node, canvas, style, s.text, theme);
  const def = shapeDef(node.shape);
  if (geo?.placement === "below") {
    const [iw, ih] = geo.icon;
    const id = def.draw(canvas, x + (w - iw) / 2, y, iw, ih, style);
    let ty = y + ih + 6;
    for (const b of geo.blocks) {
      canvas.richText(b, x + (w - b.width) / 2, ty, { color: s.text });
      ty += b.height + 4;
    }
    return id;
  }
  const id =
    node.shape === "port" ? canvas.rect(x, y, w, h, style) : def.draw(canvas, x, y, w, h, style);
  if (geo?.blocks?.length) {
    const [pt, pr, pb, pl] = def.pad;
    const innerW = w - pl - pr;
    const innerH = h - pt - pb;
    let ty = y + pt + Math.max(0, (innerH - geo.textHeight) / 2);
    const left = node.shape === "note";
    for (const b of geo.blocks) {
      const bx = left ? x + pl : x + pl + (innerW - b.width) / 2;
      canvas.richText(b, bx, ty, { color: s.text, align: left ? "left" : "center" });
      ty += b.height + 4;
    }
  }
  return id;
}

/**
 * @param {GraphNode} node
 * @param {Canvas} canvas
 * @param {import("../../draw/canvas.mjs").Style} style
 * @param {string} textColor
 * @param {ContainerHeader[] | null} [headers]
 */
function drawContainer(node, canvas, style, textColor, headers = null) {
  const { x, y, width: w, height: h } = node;
  const geo = node.data.geo;
  // An icon such as an actor cannot hold anything, so it gets a frame as a group.
  const named = shapeDef(node.shape);
  const def = named.label === "below" ? shapeDef("rectangle") : named;
  let id;
  // Title plates match what lies below them: the container's own fill, else
  // (unfilled frames, packages …) the fill of the container around it.
  /** @type {BackgroundAt | null} */
  let backgroundAt = null;
  const plateFill = (/** @type {{ x: number, y: number, w: number, h: number }} */ box) =>
    style.fill && style.fill !== TRANSPARENT
      ? style.fill
      : backgroundAt
        ? backgroundAt(box.x + box.w / 2, box.y + box.h / 2)
        : (canvas.theme.surface ?? canvas.theme.background);
  // Same colour as the container so only the crossing line disappears. Whether a
  // plate is needed depends on other elements, so it has its own part numbers.
  const drawPlate = (/** @type {{ x: number, y: number, w: number, h: number }} */ box) =>
    canvas.withPart("plate", () =>
      canvas.rect(box.x, box.y, box.w, box.h, {
        fill: plateFill(box),
        stroke: TRANSPARENT,
        strokeWidth: 1,
        roughness: 0,
      }),
    );
  if (node.shape === "package" || node.shape === "folder") {
    const tabW = tabWidth(node);
    const tabH = geo.headerHeight;
    canvas.line(
      [
        [x, y + tabH],
        [x, y],
        [x + tabW - 8, y],
        [x + tabW, y + tabH],
      ],
      { ...style, closed: true },
    );
    id = canvas.rect(x, y + tabH, w, h - tabH, style);
    const drawTab = (
      /** @type {Obstacles | null} */ obstacles,
      /** @type {BackgroundAt | null} */ bg = null,
    ) => {
      backgroundAt = bg;
      const bw = Math.max(0, ...geo.blocks.map((/** @type {any} */ b) => b.width));
      const bh = geo.blocks.reduce(
        (/** @type {number} */ sum, /** @type {any} */ b) => sum + b.height,
        0,
      );
      const box = { x: x + 8, y: y + 5, w: bw + 8, h: bh + 4 };
      if (obstacles?.segments.some((sg) => segmentInBox(sg.a, sg.b, box) > 0)) {
        drawPlate(box);
      }
      let ty = y + 7;
      for (const b of geo.blocks) {
        canvas.richText(b, x + 12, ty, { color: textColor, align: "left" });
        ty += b.height;
      }
    };
    if (headers) headers.push({ node, draw: drawTab });
    else drawTab(null);
    return id;
  }
  id = def.draw(canvas, x, y, w, h, style);
  let ty = y + 8 + (node.shape === "node" ? 10 : 0) + (node.shape === "cloud" ? 14 : 0);
  if (node.shape === "frame") {
    const lw = Math.max(0, ...geo.blocks.map((/** @type {any} */ b) => b.width)) + 20;
    const lh =
      geo.blocks.reduce((/** @type {number} */ s, /** @type {any} */ b) => s + b.height, 0) + 8;
    canvas.line(
      [
        [x, y + lh],
        [x + lw, y + lh],
        [x + lw + 8, y + lh - 8],
        [x + lw + 8, y],
      ],
      { ...style, fill: undefined },
    );
    const frameTop = ty - 4;
    const drawFrameTitle = (
      /** @type {Obstacles | null} */ obstacles,
      /** @type {BackgroundAt | null} */ bg = null,
    ) => {
      backgroundAt = bg;
      const box = { x: x + 6, y: frameTop - 2, w: lw - 8, h: lh - 6 };
      if (obstacles?.segments.some((sg) => segmentInBox(sg.a, sg.b, box) > 0)) {
        drawPlate(box);
      }
      let cy = frameTop;
      for (const b of geo.blocks) {
        canvas.richText(b, x + 10, cy, { color: textColor, align: "left" });
        cy += b.height;
      }
    };
    if (headers) headers.push({ node, draw: drawFrameTitle });
    else drawFrameTitle(null);
    return id;
  }
  const top = ty;
  const drawTitle = (
    /** @type {Obstacles | null} */ obstacles,
    /** @type {BackgroundAt | null} */ bg = null,
  ) => {
    backgroundAt = bg;
    const bw = Math.max(0, ...geo.blocks.map((/** @type {any} */ b) => b.width));
    const bh = geo.blocks.reduce(
      (/** @type {number} */ sum, /** @type {any} */ b) => sum + b.height,
      0,
    );
    // Prefer the centre, then the corners, whichever is crossed by fewest lines.
    const xs = [x + (w - bw) / 2, x + 14, x + w - bw - 14];
    const chosen = node.data.titleBox;
    const box = chosen
      ? { x: x + chosen.dx, y: y + chosen.dy, w: chosen.w, h: chosen.h }
      : obstacles
        ? obstacles.place(
            xs.map((cx, i) => ({ x: cx - 4, y: top - 2, w: bw + 8, h: bh + 4, penalty: i * 30 })),
            { owner: `title:${node.id}` },
          )
        : { x: xs[0] - 4, y: top - 2, w: bw + 8, h: bh + 4 };
    if (chosen) obstacles?.addBox(box, { weight: 2, owner: `title:${node.id}` });
    // A plate only where a line actually runs behind the title.
    const crossed = obstacles
      ? obstacles.segments.some((sg) => segmentInBox(sg.a, sg.b, box) > 0)
      : false;
    if (crossed) {
      drawPlate(box);
    }
    let cy = top;
    for (const b of geo.blocks) {
      canvas.richText(b, box.x + 4 + (bw - b.width) / 2, cy, { color: textColor });
      cy += b.height;
    }
  };
  if (headers) headers.push({ node, draw: drawTitle });
  else drawTitle(null);
  if (node.role === "compositeState") {
    canvas.line(
      [
        [x, y + geo.headerHeight],
        [x + w, y + geo.headerHeight],
      ],
      { stroke: style.stroke, strokeWidth: 1 },
    );
  }
  return id;
}

/**
 * @param {GraphNode} node
 * @param {Canvas} canvas
 * @param {import("../../draw/canvas.mjs").Style} style
 * @param {string} textColor
 * @param {import("../../draw/theme.mjs").Theme} theme
 */
function drawClass(node, canvas, style, textColor, theme) {
  const { x, y, width: w, height: h } = node;
  /** @type {import("./layout.mjs").ClassGeo} */
  const geo = node.data.geo;
  const id = canvas.rect(x, y, w, h, style);
  const thin = { stroke: style.stroke, strokeWidth: 1 };
  // header
  const nameBlockW = geo.name.width + (geo.spot ? 30 : 0);
  let ty = y + 7;
  if (geo.stereo) {
    canvas.richText(geo.stereo, x + (w - geo.stereo.width) / 2 + (geo.spot ? 14 : 0), ty, {
      color: textColor,
    });
    ty += geo.stereo.height;
  }
  const nx = x + (w - nameBlockW) / 2 + (geo.spot ? 30 : 0);
  if (geo.spot) {
    const cy = ty + geo.name.height / 2;
    canvas.ellipse(nx - 30, cy - 11, 22, 22, {
      fill: geo.spot.color,
      fillStyle: "solid",
      stroke: theme.ink,
      strokeWidth: 1,
      roughness: Math.min(theme.roughness, 0.5),
    });
    canvas.text(geo.spot.char, nx - 19, cy - 9, {
      size: 14,
      color: themeColor(theme, "special.class-spot.text"),
      align: "center",
    });
  }
  const italic = node.classHeader?.abstract || node.classHeader?.keyword === "interface";
  if (geo.name.plain) {
    canvas.text(geo.name.text, nx, ty, {
      size: geo.name.fontSize,
      color: textColor,
      bold: true,
      italic,
      width: geo.name.width,
    });
  } else canvas.richText(geo.name, nx, ty, { color: textColor, align: "left" });
  if (node.keyword === "object" || node.keyword === "map") {
    canvas.line(
      [
        [nx, ty + geo.name.height - 1],
        [nx + geo.name.width, ty + geo.name.height - 1],
      ],
      thin,
    );
  }
  if (geo.generics) {
    const gw = geo.generics.width + 10;
    const gh = geo.generics.height + 4;
    canvas.rect(x + w - gw + 6, y - gh / 2, gw, gh, {
      fill: theme.surface ?? theme.background,
      stroke: style.stroke,
      strokeStyle: "dashed",
      strokeWidth: 1,
    });
    canvas.richText(geo.generics, x + w - gw + 11, y - gh / 2 + 2, { color: textColor });
  }
  let cy = y + geo.headerHeight;
  for (const comp of geo.compartments) {
    canvas.line(
      [
        [x, cy],
        [x + w, cy],
      ],
      { ...thin, strokeStyle: comp.separator === "dotted" ? "dotted" : "solid" },
    );
    if (comp.separator === "double") {
      canvas.line(
        [
          [x, cy + 3],
          [x + w, cy + 3],
        ],
        thin,
      );
    }
    let ry = cy + 5;
    if (comp.title) {
      canvas.richText(comp.title, x + (w - comp.title.width) / 2, ry, { color: textColor });
      ry += comp.title.height + 4;
    }
    for (const row of comp.rows) {
      let rx = x + 10;
      const vis = row.member.visibility ? VISIBILITY[row.member.visibility] : null;
      if (vis) {
        drawVisibility(canvas, vis, rx + 4, ry + row.text.height / 2, theme);
        rx += 16;
      }
      const t = row.text;
      if (t.plain) {
        canvas.text(t.text, rx, ry, {
          size: t.fontSize,
          color: textColor,
          italic: row.member.isAbstract,
          width: t.width,
        });
      } else canvas.richText(t, rx, ry, { color: textColor, align: "left" });
      if (row.member.isStatic) {
        canvas.line(
          [
            [rx, ry + t.height - 2],
            [rx + t.width, ry + t.height - 2],
          ],
          { stroke: textColor, strokeWidth: 1, roughness: 0 },
        );
      }
      ry += t.height;
    }
    cy += comp.height;
  }
  if (geo.table) {
    for (const row of geo.table) {
      canvas.line(
        [
          [x, cy],
          [x + w, cy],
        ],
        thin,
      );
      const rh = Math.max(row.key.height, row.value.height) + 6;
      canvas.richText(row.key, x + 8, cy + 3, { color: textColor, align: "left" });
      canvas.richText(row.value, x + geo.tableKeyWidth + 8, cy + 3, {
        color: textColor,
        align: "left",
      });
      canvas.line(
        [
          [x + geo.tableKeyWidth, cy],
          [x + geo.tableKeyWidth, cy + rh],
        ],
        thin,
      );
      cy += rh;
    }
  }
  return id;
}

/**
 * @param {Canvas} canvas
 * @param {{ shape: string, color: string, filled: boolean }} vis
 * @param {number} cx
 * @param {number} cy
 * @param {import("../../draw/theme.mjs").Theme} theme
 */
function drawVisibility(canvas, vis, cx, cy, theme) {
  const style = {
    stroke: themeColor(theme, vis.color),
    fill: vis.filled ? themeColor(theme, vis.color) : TRANSPARENT,
    strokeWidth: 1,
    roughness: 0,
  };
  void theme;
  if (vis.shape === "circle") canvas.ellipse(cx - 4, cy - 4, 8, 8, style);
  else if (vis.shape === "square") canvas.rect(cx - 4, cy - 4, 8, 8, style);
  else if (vis.shape === "diamond") canvas.diamond(cx - 5, cy - 5, 10, 10, style);
  else
    canvas.line(
      [
        [cx, cy - 5],
        [cx + 5, cy + 4],
        [cx - 5, cy + 4],
      ],
      { ...style, closed: true },
    );
}

/**
 * Outline of a node or group that does not fill its box.
 * @param {GraphNode} node
 */
function outlineOf(node) {
  const { x, y, width, height } = node;
  if (hasTab(node))
    return folderOutline(x, y, width, height, tabWidth(node), node.data.geo.headerHeight, 8);
  return shapeDef(node.shape).outline?.(x, y, width, height) ?? null;
}

/**
 * Move a route endpoint from the bounding box onto curved outlines.
 * @param {[number, number]} p Endpoint on the bounding box.
 * @param {[number, number]} q Neighbour point.
 * @param {GraphNode} node
 * @param {import("../../model/graph.mjs").GraphEdge} edge
 * @returns {[number, number]}
 */
function clip(p, q, node, edge) {
  const geo = node.data.geo;
  if (geo?.placement === "below") {
    // Horizontal approaches at icon height attach to the icon, not the label block.
    const [iw, ih] = geo.icon;
    const left = node.x + (node.width - iw) / 2;
    if (isLoop(edge)) {
      const icon = rectangle(left, node.y, iw, ih);
      const label = rectangle(node.x, node.y + ih, node.width, node.height - ih);
      return meetOutline([icon, label], p, q) ?? p;
    }
    if (Math.abs(p[1] - q[1]) < 0.01 && p[1] <= node.y + ih)
      return [q[0] < p[0] ? left : left + iw, p[1]];
    return p;
  }
  // Other lines at nodes end at the box, except at the round shapes below.
  const isExactEnd = node.container || node.data.toggle || isLoop(edge);
  const outline = isExactEnd ? outlineOf(node) : null;
  if (outline) return meetOutline(outline, p, q) ?? p;
  const round =
    node.shape === "usecase" ||
    node.shape === "circle" ||
    node.shape === "diamond" ||
    node.data.round;
  if (!round) return p;
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  const rx = node.width / 2;
  const ry = node.height / 2;
  const dx = p[0] - q[0];
  const dy = p[1] - q[1];
  if (Math.abs(dx) < 0.01 && Math.abs(dy) > 0) {
    const t = (p[0] - cx) / rx;
    const off =
      node.shape === "diamond" ? ry * (1 - Math.abs(t)) : ry * Math.sqrt(Math.max(0, 1 - t * t));
    return [p[0], dy > 0 ? cy - off : cy + off];
  }
  if (Math.abs(dy) < 0.01 && Math.abs(dx) > 0) {
    const t = (p[1] - cy) / ry;
    const off =
      node.shape === "diamond" ? rx * (1 - Math.abs(t)) : rx * Math.sqrt(Math.max(0, 1 - t * t));
    return [dx > 0 ? cx - off : cx + off, p[1]];
  }
  return p;
}

/**
 * @param {import("../../model/graph.mjs").GraphEdge} edge
 * @param {GraphNode} from
 * @param {GraphNode} to
 * @param {Canvas} canvas
 * @param {Map<string, string>} ids
 */
export function drawEdge(
  edge,
  from,
  to,
  canvas,
  ids,
  points = null,
  obstacles = null,
  backgroundAt = null,
) {
  const theme = canvas.theme;
  const s = roleStyle(theme, edge.role === "note" ? "edge" : edge.role, {
    stroke: edge.color ?? undefined,
  });
  /** @type {[number, number][]} */
  const pts = points ?? edge.points.map((p) => [p[0], p[1]]);
  if (!points && pts.length >= 2) {
    pts[0] = clip(pts[0], pts[1], from, edge);
    pts[pts.length - 1] = clip(pts[pts.length - 1], pts[pts.length - 2], to, edge);
  }
  const strokeWidth =
    edge.thickness ?? (edge.bold ? s.strokeWidth * 1.8 : edge.role === "note" ? 1 : s.strokeWidth);
  canvas.arrow(pts, {
    start: edge.startHead,
    end: edge.endHead,
    stroke: s.stroke,
    strokeWidth,
    strokeStyle: edge.lineStyle,
    from: ids.get(from.id) ?? null,
    to: ids.get(to.id) ?? null,
  });
  const labelStyle = roleStyle(theme, "edgeLabel");
  if (edge.labelBox && edge.data.labelLayout) {
    const elk = edge.labelBox;
    const placed = obstacles
      ? obstacles.place(
          alongPolyline(pts, elk.width, elk.height, {
            preferred: { x: elk.x, y: elk.y, w: elk.width, h: elk.height },
          }),
          { owner: edge.id },
        )
      : { x: elk.x, y: elk.y, w: elk.width, h: elk.height };
    const b = { x: placed.x, y: placed.y, width: placed.w, height: placed.h };
    const laid = edge.data.labelLayout;
    const drawLabel = () => {
      canvas.rect(b.x, b.y, b.width, b.height, {
        fill: backgroundAt
          ? backgroundAt(b.x + b.width / 2, b.y + b.height / 2)
          : (theme.surface ?? theme.background),
        stroke: TRANSPARENT,
        strokeWidth: 1,
        roughness: 0,
      });
      const arrowW = edge.data.labelArrow ? 14 : 0;
      const tx = b.x + (b.width - laid.width - arrowW) / 2;
      canvas.richText(laid, tx + (edge.data.labelArrow === "<" ? arrowW : 0), b.y + 1, {
        color: edge.color ?? labelStyle.text,
      });
      if (edge.data.labelArrow) {
        const ax = edge.data.labelArrow === ">" ? tx + laid.width + 4 : tx;
        const cy = b.y + b.height / 2;
        const tip = edge.data.labelArrow === ">" ? ax + 8 : ax;
        const back = edge.data.labelArrow === ">" ? ax : ax + 8;
        canvas.line(
          [
            [back, cy - 4],
            [tip, cy],
            [back, cy + 4],
          ],
          {
            closed: true,
            fill: labelStyle.text,
            stroke: labelStyle.text,
            strokeWidth: 1,
            roughness: 0,
          },
        );
      }
    };
    canvas.withPart("label", () => canvas.group(drawLabel));
  }
  for (const which of /** @type {const} */ (["fromLabel", "toLabel"])) {
    const laid = edge.data[`${which}Layout`];
    if (!laid || pts.length < 2) continue;
    const atStart = which === "fromLabel";
    const tip = atStart ? pts[0] : pts[pts.length - 1];
    const prev = atStart ? pts[1] : pts[pts.length - 2];
    const w = laid.width + 4;
    const h = laid.height;
    // Beside the line, beyond the arrowhead, away from other labels and lines.
    const box = obstacles
      ? obstacles.place(nearEnd(tip, prev, w, h, !!(atStart ? edge.startHead : edge.endHead)), {
          owner: edge.id,
        })
      : (() => {
          const b = edge[`${which}Box`];
          return b ? { x: b.x, y: b.y, w: b.width, h: b.height } : null;
        })();
    if (box)
      canvas.withPart(which, () =>
        canvas.richText(laid, box.x + 2, box.y, { color: labelStyle.text }),
      );
  }
}

export { arc };
