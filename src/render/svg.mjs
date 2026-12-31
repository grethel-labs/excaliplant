/**
 * Excalidraw JSON → standalone SVG.
 *
 * Sketchy elements (`roughness > 0`) are drawn through roughjs with the same
 * per-element seed Excalidraw uses, so the SVG mirrors what Excalidraw shows.
 * Clean elements (`roughness === 0`) become plain SVG primitives. All text and
 * attribute values are escaped; colours are validated before use.
 * @module render/svg
 */

import rough from "roughjs";
import { excalifontFaceCss } from "#font";
import { urlFaceCss } from "./font_face.mjs";
import { ASCENDER, DESCENDER, UNITS_PER_EM } from "../layout/font_metrics.mjs";

const generator = /** @type {any} */ (rough).generator();
const hookToken = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

/** @param {unknown} value */
function isHookToken(value) {
  return typeof value === "string" && hookToken.test(value) && value === value.trim();
}

/** @param {unknown} value */
function isHookName(value) {
  return (
    typeof value === "string" &&
    (isHookToken(value) || /^@line:[0-9]{1,15}:[0-9]{1,15}$/.test(value)) &&
    value === value.trim()
  );
}

/**
 * @typedef {object} SvgOptions
 * @property {number} [padding] Whitespace around the drawing (default 24).
 * @property {string} [background] Background colour (default: document background).
 * @property {boolean} [embedFont] Inline Excalifont as a data URL (default true).
 * @property {string} [fontUrl] Load Excalifont from this URL instead of embedding it (ignored when `embedFont` is false). `https:`, `http:`, `blob:`, `data:font/` or a relative URL; anything else throws `INVALID_FONT_URL`.
 * @property {boolean} [interactive] Include hook states and full hover hit regions for an inline SVG host (default false).
 */

/** @typedef {{ name: string, id: string | null, classes: string[], hover: any, click: any, parent: string | null, clickFromChildren: boolean, button: boolean }} HookVariants */

/**
 * Escape text content for XML.
 * @param {string} s
 */
export function escapeXml(s) {
  return String(s).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
}

/**
 * Validate a colour before it is written into an attribute.
 * @param {unknown} c
 * @param {string} fallback
 */
function color(c, fallback) {
  if (
    typeof c !== "string" ||
    !/^(#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|transparent)$/.test(c)
  )
    return fallback;
  return c.length === 9 && c.endsWith("00") ? "transparent" : c;
}

/** @param {number} n */
const num = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : 0);

/**
 * Everything the SVG of a document consists of. `renderElement` depends on
 * nothing but the element, `background` and `options.interactive`.
 * @typedef {object} SvgPlan
 * @property {any[]} elements Elements to draw, in drawing order.
 * @property {number} width
 * @property {number} height
 * @property {string} background Validated colour.
 * @property {string} transform Places the elements inside the padding.
 * @property {string} rootAttributes Attributes of the `<svg>` element, with a leading space, or an empty string.
 * @property {(el: any) => string} renderElement Markup of one element: a single `<g>`, or `<a>` around it, or nothing.
 */

const PATH_COLOR = "(?:#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?|transparent)";
const PATH_COLORS = new RegExp(
  `^(?:path|ok|failed|unknown)=${PATH_COLOR},${PATH_COLOR},${PATH_COLOR}(?:;(?:path|ok|failed|unknown)=${PATH_COLOR},${PATH_COLOR},${PATH_COLOR}){0,3}$`,
);

/**
 * The theme colours for `highlightPath()` as an attribute of the interactive SVG.
 * @param {unknown} colors From the document, so not to be trusted.
 */
function pathColorsAttribute(colors) {
  return typeof colors === "string" && PATH_COLORS.test(colors)
    ? ` data-excaliplant-path-colors="${colors}"`
    : "";
}

/**
 * Prepare a document for drawing without rendering its elements. Shared by
 * {@link excalidrawToSvg} and live updates.
 * @param {import("./excalidraw.mjs").ExcalidrawDocument} doc
 * @param {SvgOptions} [options]
 * @returns {SvgPlan}
 */
export function planSvg(doc, options = {}) {
  const padding = Math.max(0, Math.min(1000, options.padding ?? 24));
  const elements = (doc.elements ?? []).filter((e) => !e.isDeleted).map(withSafeNumbers);
  /** @type {Map<any, HookVariants> | null} */
  const hooks = options.interactive === true ? new Map() : null;
  if (hooks) {
    for (const el of elements) {
      const hook = readHook(el);
      if (hook) hooks.set(el, hook);
    }
  }
  const b = bounds(elements, hooks);
  const background = color(options.background ?? doc.appState?.viewBackgroundColor, "#ffffff");
  return {
    elements,
    width: num(b.w + padding * 2),
    height: num(b.h + padding * 2),
    background,
    transform: `translate(${num(padding - b.x)} ${num(padding - b.y)})`,
    rootAttributes: hooks ? pathColorsAttribute(doc.appState?.excaliplantPathColors) : "",
    renderElement: (el) => renderElement(el, background, hooks?.get(el), hooks !== null),
  };
}

/**
 * CSS that loads Excalifont as the options say, or nothing.
 * @param {Pick<SvgOptions, "embedFont" | "fontUrl">} options
 */
export function fontFaceRule({ embedFont, fontUrl }) {
  if (embedFont === false) return "";
  return fontUrl === undefined ? excalifontFaceCss() : urlFaceCss(fontUrl);
}

/**
 * Assemble the SVG document around the markup of its elements.
 * @param {SvgPlan} plan
 * @param {string} body
 * @param {SvgOptions} [options]
 */
export function wrapSvg(
  { width: w, height: h, background, transform, rootAttributes },
  body,
  options = {},
) {
  // `&` starts a character reference inside <style> in SVG/HTML markup.
  const css = fontFaceRule(options).replaceAll("&", "&amp;");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"${rootAttributes}>`,
    `<defs><style>${css}text{font-family:Excalifont,"Segoe UI Emoji",sans-serif;white-space:pre;}</style></defs>`,
    background === "transparent"
      ? ""
      : `<rect x="0" y="0" width="${w}" height="${h}" fill="${background}"/>`,
    `<g transform="${transform}">${body}</g></svg>`,
  ].join("");
}

/**
 * Convert an Excalidraw document to SVG markup.
 * @param {import("./excalidraw.mjs").ExcalidrawDocument} doc
 * @param {SvgOptions} [options]
 * @returns {string}
 * @public
 */
export function excalidrawToSvg(doc, options = {}) {
  const plan = planSvg(doc, options);
  return wrapSvg(plan, plan.elements.map(plan.renderElement).join(""), options);
}

/** Largest distance from the origin in an imported document. */
const MAX_COORDINATE = 1_000_000;
/** Most hachure lines across a shape. Larger shapes get a wider gap. */
const MAX_HACHURE_LINES = 10_000;

/**
 * Accepted range and replacement for the numbers of an element.
 * @type {readonly (readonly [string, number, number, number])[]}
 */
const NUMBER_FIELDS = [
  ["x", -MAX_COORDINATE, MAX_COORDINATE, 0],
  ["y", -MAX_COORDINATE, MAX_COORDINATE, 0],
  ["width", -MAX_COORDINATE, MAX_COORDINATE, 0],
  ["height", -MAX_COORDINATE, MAX_COORDINATE, 0],
  ["opacity", 0, 100, 100],
  ["seed", 0, 2 ** 32, 1],
  ["roughness", 0, 10, 1],
  ["strokeWidth", 0.1, 1000, 1],
  ["fontSize", 0.1, 10_000, 20],
  ["lineHeight", 0.1, 100, 1.25],
];

/** @param {unknown} v @param {number} min @param {number} max @param {number} fallback */
function safeNumber(v, min, max, fallback) {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

/**
 * Replace values that are not usable numbers. The renderer also accepts imported
 * documents, and RoughJS neither checks types nor bounds its work.
 * @param {any} el
 * @returns {any} The same object when nothing had to change.
 */
function withSafeNumbers(el) {
  /** @type {Record<string, unknown>} */
  const fixed = {};
  for (const [key, min, max, fallback] of NUMBER_FIELDS) {
    if (el[key] === undefined && key === "lineHeight") continue;
    const value = safeNumber(el[key], min, max, fallback);
    if (!Object.is(value, el[key])) fixed[key] = value;
  }
  if (el.type === "line" || el.type === "arrow") {
    const points = Array.isArray(el.points) ? el.points : [];
    const at = (/** @type {unknown} */ p, /** @type {number} */ i) =>
      safeNumber(Array.isArray(p) ? p[i] : 0, -MAX_COORDINATE, MAX_COORDINATE, 0);
    if (points !== el.points || points.some((p) => at(p, 0) !== p?.[0] || at(p, 1) !== p?.[1]))
      fixed.points = points.map((p) => [at(p, 0), at(p, 1)]);
  } else if (el.points !== undefined && el.points !== null) fixed.points = null;
  return Object.keys(fixed).length ? { ...el, ...fixed } : el;
}

/**
 * @param {any[]} elements
 * @param {Map<any, HookVariants> | null} hooks
 */
function bounds(elements, hooks) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const e of elements) {
    const slot = e.customData?.excaliplantStatusSlot;
    if (Number.isFinite(slot?.x) && Number.isFinite(slot?.y)) {
      for (const [dx, dy] of [
        [-10, -10],
        [10, 10],
      ]) {
        minX = Math.min(minX, slot.x + dx);
        minY = Math.min(minY, slot.y + dy);
        maxX = Math.max(maxX, slot.x + dx);
        maxY = Math.max(maxY, slot.y + dy);
      }
    }
    const pts = e.points
      ? e.points.map((/** @type {number[]} */ p) => [e.x + p[0], e.y + p[1]])
      : [
          [e.x, e.y],
          [e.x + e.width, e.y + e.height],
        ];
    const hook = hooks?.get(e);
    if (hook && e.type === "text") extendTextBounds(pts, e, hook);
    for (const [x, y] of pts) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 1, h: 1 };
  // Arrowheads and rough strokes can overshoot slightly.
  return { x: minX - 4, y: minY - 4, w: maxX - minX + 8, h: maxY - minY + 8 };
}

/**
 * Reserve space for larger labels around the existing alignment anchor.
 * @param {number[][]} points
 * @param {any} el Text element.
 * @param {HookVariants} hook
 */
function extendTextBounds(points, el, hook) {
  const fontSize = Math.max(hook.hover.fontSize, hook.click.fontSize);
  const scale = fontSize / el.fontSize;
  if (!Number.isFinite(scale) || scale <= 1) return;
  const align = el.textAlign === "center" ? 0.5 : el.textAlign === "right" ? 1 : 0;
  const width = el.width * scale;
  const height = el.height * scale;
  const x = el.x + (el.width - width) * align;
  const italic = el.customData?.italic === true;
  const shift = italic ? fontSize * (el.lineHeight ?? 1.25) * 0.15 : 0;
  const skew = italic ? height * Math.tan(Math.PI / 18) : 0;
  points.push([x + Math.min(0, shift - skew), el.y], [x + width + shift, el.y + height]);
}

/** @param {any} el @returns {HookVariants | null} */
function readHook(el) {
  const hook = el.customData?.excaliplantHook;
  if (
    !isHookName(hook?.name) ||
    typeof el.id !== "string" ||
    !el.id ||
    el.id.length > 256 ||
    /[\u0000-\u001f\uD800-\uDFFF\uFFFE\uFFFF]/u.test(el.id)
  ) {
    return null;
  }
  const id = isHookToken(hook.id) ? hook.id : null;
  const classes = Array.isArray(hook.classes)
    ? [...new Set(hook.classes.slice(0, 32).filter(isHookToken))]
    : [];
  if (!id && classes.length === 0) return null;
  return {
    name: hook.name,
    id,
    classes,
    parent: isHookName(hook.parent) ? hook.parent : null,
    clickFromChildren: hook.clickFromChildren === true,
    button: hook.clickMode === "button",
    // A status symbol or badge keeps its colours when its node is hovered or clicked.
    hover: readMark(el) ? el : styleHookElement(el, hook.hover),
    click: readMark(el) ? el : styleHookElement(el, hook.click),
  };
}

/** @param {unknown} value */
function tooltipTitle(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  const text = value.replace(
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu,
    "\uFFFD",
  );
  return `<title>${escapeXml(text)}</title>`;
}

/**
 * Identify the node, group or edge that a primitive belongs to. Text that XML
 * cannot represent would arrive as a different ID, so it gives no attributes.
 * @param {any} el
 */
function elementAttributes(el) {
  const element = el.customData?.excaliplantElement;
  const edge = element?.kind === "edge";
  if (!edge && element?.kind !== "node" && element?.kind !== "group") return "";
  const ids = [
    ["key", element.id],
    ...(edge
      ? [
          ["from", element.from],
          ["to", element.to],
        ]
      : []),
  ];
  let out = ` data-excaliplant-kind="${element.kind}"`;
  for (const [name, id] of ids) {
    if (typeof id !== "string" || !isWritable(id)) return "";
    out += ` data-excaliplant-${name}="${attributeText(id)}"`;
  }
  const number = edge ? element.count : element.hidden;
  if (Number.isSafeInteger(number) && number > 0)
    out += ` data-excaliplant-${edge ? "count" : "hidden"}="${number}"`;
  return out + (edge ? "" : positionAttributes(el)) + contentAttribute(el);
}

/**
 * What a collapsed group hides or a merged line stands for, as JSON. The browser
 * modules read it with `readContent()`.
 * @param {any} el
 */
function contentAttribute(el) {
  const { own, nodes, edges } = el.customData?.excaliplantContent ?? {};
  /** @param {unknown} list @param {(entry: unknown[]) => boolean} isEntry */
  const entries = (list, isEntry) =>
    Array.isArray(list) ? list.filter((entry) => Array.isArray(entry) && isEntry(entry)) : [];
  /** @param {unknown} part */
  const isText = (part) => typeof part === "string";
  const content = {
    own: own === true || undefined,
    nodes: entries(
      nodes,
      ([id, ...about]) =>
        isText(id) && about.length <= 3 && about.every((part) => part === null || isText(part)),
    ),
    edges: entries(
      edges,
      (entry) =>
        entry.length === 4 && entry.slice(0, 3).every(isText) && Number.isSafeInteger(entry[3]),
    ),
  };
  if (!content.own && !content.nodes.length && !content.edges.length) return "";
  // JSON escapes most of what XML cannot carry. It is full of double quotes, so
  // single quotes around it keep the SVG much smaller.
  const text = JSON.stringify(content)
    .replace(/[\uFFFE\uFFFF]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`)
    .replace(/[^"]+/g, escapeXml);
  return ` data-excaliplant-content='${text}'`;
}

/** Whether XML can represent a text. @param {string} text */
const isWritable = (text) =>
  !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(text);

/** Parsers turn literal line breaks and tabs in attributes into spaces. @param {string} text */
const attributeText = (text) =>
  escapeXml(text).replace(/[\t\n\r]/g, (c) => `&#${c.charCodeAt(0)};`);

/** The marks of nodes and groups, with their states. @type {Map<unknown, Set<unknown>>} */
const MARK_STATES = new Map([
  ["status", new Set(["ok", "warning", "error", "busy", "off", "unknown"])],
  ["badge", new Set()],
  ["toggle", new Set(["expanded", "collapsed"])],
  ["count", new Set()],
]);
const SLOT_COLOR = "(?:#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?|transparent)";
const SLOT_COLORS = new RegExp(
  `^(?:${SLOT_COLOR},${SLOT_COLOR},${SLOT_COLOR};){5}${SLOT_COLOR},${SLOT_COLOR},${SLOT_COLOR}$`,
);

/**
 * The part of a status symbol, a badge, or the control or number of a group
 * that a primitive is, from the scene.
 * @param {any} el
 * @returns {{ kind: "status" | "badge" | "toggle" | "count", state: string | null, alt: string | null } | null}
 */
function readMark(el) {
  const mark = el.customData?.excaliplantMark;
  const states = MARK_STATES.get(mark?.kind);
  if (!states) return null;
  return {
    kind: mark.kind,
    state: states.has(mark.state) ? mark.state : null,
    alt: typeof mark.alt === "string" && mark.alt.trim() ? mark.alt : null,
  };
}

/**
 * Attributes of the primitives of a status symbol or badge, and of the one that
 * keeps the place for a status a browser shows later. The first primitive of a
 * mark is its image for screen readers, the others are hidden from them.
 * @param {any} el
 * @param {ReturnType<typeof readMark>} mark
 */
function markAttributes(el, mark) {
  let out = "";
  if (mark) {
    out += ` data-excaliplant-mark="${mark.kind}"`;
    const isToggle = mark.kind === "toggle";
    if (mark.state) out += ` data-excaliplant-${isToggle ? "toggle" : "status"}="${mark.state}"`;
    const alt = mark.alt && escapeXml(xmlText(mark.alt));
    // The control of a group is an image of its state before `enableGroups()` makes it a button.
    if (alt && isToggle) out += ` data-excaliplant-toggle-name="${alt}"`;
    const text = alt && isToggle ? toggleText(el, mark.state) : alt;
    out += text ? ` role="img" aria-label="${text}"` : ' aria-hidden="true"';
  }
  const slot = el.customData?.excaliplantStatusSlot;
  if (
    Number.isFinite(slot?.x) &&
    Number.isFinite(slot?.y) &&
    typeof slot.colors === "string" &&
    SLOT_COLORS.test(slot.colors)
  ) {
    out += ` data-excaliplant-status-slot="${num(slot.x)} ${num(slot.y)}" data-excaliplant-status-colors="${slot.colors}"`;
  }
  return out;
}

/** What the control of a group shows, in words. @param {any} el @param {string | null} state */
function toggleText(el, state) {
  if (state !== "collapsed") return "Expanded";
  const hidden = el.customData.excaliplantElement?.hidden;
  return Number.isSafeInteger(hidden) && hidden > 0 ? `Collapsed, ${hidden} hidden` : "Collapsed";
}

/**
 * Where the node or group of a primitive is, on the one that keeps it.
 * @param {any} el
 */
function positionAttributes(el) {
  const place = el.customData?.excaliplantPosition;
  if (!Number.isFinite(place?.x) || !Number.isFinite(place?.y)) return "";
  const { x, y, parent, fixed, hidden } = place;
  return (
    ` data-excaliplant-position="${num(x)} ${num(y)}"` +
    (typeof parent === "string" && isWritable(parent)
      ? ` data-excaliplant-parent="${attributeText(parent)}"`
      : "") +
    (fixed === true ? ' data-excaliplant-fixed=""' : "") +
    hiddenAttribute(hidden)
  );
}

/**
 * Positions of what a collapsed group hides, as JSON: the corner of the group
 * and a list, `[[x, y], [[id, x, y], …]]`.
 * @param {any} hidden
 */
function hiddenAttribute(hidden) {
  const { corner, positions } = hidden ?? {};
  if (!Number.isFinite(corner?.x) || !Number.isFinite(corner?.y)) return "";
  if (typeof positions !== "object" || positions === null) return "";
  const list = Object.entries(positions).filter(
    ([id, at]) => isWritable(id) && Number.isFinite(at?.x) && Number.isFinite(at?.y),
  );
  if (!list.length) return "";
  const text = JSON.stringify([[corner.x, corner.y], list.map(([id, { x, y }]) => [id, x, y])]);
  return ` data-excaliplant-hidden-positions="${attributeText(text)}"`;
}

/** Text that XML can carry. @param {string} value */
function xmlText(value) {
  return value.replace(
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu,
    "\uFFFD",
  );
}

/** @param {any} el @param {string} bg @param {HookVariants | undefined} hook @param {boolean} interactive */
function renderElement(el, bg, hook, interactive) {
  const mark = interactive ? readMark(el) : null;
  const identity = interactive ? elementAttributes(el) + markAttributes(el, mark) : "";
  const body = renderBody(el, bg);
  const opacity = el.opacity < 100 ? ` opacity="${num(el.opacity / 100)}"` : "";
  const link = typeof el.link === "string" && /^(https?:|mailto:)/i.test(el.link) ? el.link : null;
  // A status symbol or badge says what it is, not what the node around it is.
  const title = tooltipTitle(
    mark ? mark.kind !== "toggle" && mark.alt : el.customData?.excaliplantTooltip,
  );
  if (!hook && !(interactive && title))
    return body ? wrapLink(`<g${identity}${opacity}>${title}${body}</g>`, link) : "";
  const geometry = interactionHitRegion(el, bg);
  if (!geometry && !body) return "";
  const hit = `<g aria-hidden="true" opacity="0" pointer-events="painted">${geometry}</g>`;
  if (!hook) {
    const visuals = `<g${opacity} pointer-events="none">${body}</g>`;
    return `<g${identity}>${title}${wrapLink(visuals + hit, link)}</g>`;
  }
  let variants = `<g data-excaliplant-variant="base">${body}</g>`;
  for (const state of ["hover", "click"]) {
    const styled = hook[state];
    if (styled !== el)
      variants += `<g data-excaliplant-variant="${state}" display="none">${renderBody(styled, bg)}</g>`;
  }
  const visuals = `<g${opacity} pointer-events="none">${variants}</g>`;
  const hookId = hook.id ? ` data-excaliplant-hook-id="${escapeXml(hook.id)}"` : "";
  const hookClasses = hook.classes.length
    ? ` data-excaliplant-hook-classes="${escapeXml(hook.classes.join(" "))}"`
    : "";
  const hookParent = hook.parent ? ` data-excaliplant-hook-parent="${escapeXml(hook.parent)}"` : "";
  const clickFromChildren = hook.clickFromChildren
    ? ' data-excaliplant-click-from-children="true"'
    : "";
  const clickMode = hook.button ? ' data-excaliplant-click-mode="button"' : "";
  return `<g${identity} data-excaliplant-hook="${escapeXml(hook.name)}"${hookId}${hookClasses}${hookParent}${clickFromChildren}${clickMode} data-excaliplant-element-id="${escapeXml(el.id)}">${title}${wrapLink(visuals + hit, link)}</g>`;
}

/** @param {string} body @param {string | null} link */
function wrapLink(body, link) {
  return link ? `<a xlink:href="${escapeXml(link)}" href="${escapeXml(link)}">${body}</a>` : body;
}

/**
 * Validate the variant independently from the PlantUML parser. The SVG
 * renderer also accepts imported Excalidraw documents.
 * @param {any} el
 * @param {unknown} style
 */
function styleHookElement(el, style) {
  if (typeof style !== "object" || style === null) return el;
  /** @param {string} key */
  const own = (key) => (Object.hasOwn(style, key) ? style[key] : undefined);
  /** @param {string} key @param {number} min @param {number} max @param {number} fallback */
  const bounded = (key, min, max, fallback) => {
    const v = own(key);
    return Number.isFinite(v) && v >= min && v <= max ? v : fallback;
  };
  if (el.type === "text") {
    const strokeColor = color(own("text"), el.strokeColor);
    const fontSize = bounded("fontSize", 6, 72, el.fontSize);
    return strokeColor === el.strokeColor && fontSize === el.fontSize
      ? el
      : { ...el, strokeColor, fontSize };
  }

  const strokeColor = color(own("stroke"), el.strokeColor);
  const backgroundColor = color(own("fill"), el.backgroundColor);
  const strokeWidth = bounded("strokeWidth", 0.5, 12, el.strokeWidth);
  const dash = own("strokeStyle");
  const strokeStyle =
    dash === "solid" || dash === "dashed" || dash === "dotted" ? dash : el.strokeStyle;
  const rounded = el.type === "rectangle" ? own("rounded") : undefined;
  const roundness =
    rounded === true ? (el.roundness ?? { type: 3 }) : rounded === false ? null : el.roundness;
  return strokeColor === el.strokeColor &&
    backgroundColor === el.backgroundColor &&
    strokeWidth === el.strokeWidth &&
    strokeStyle === el.strokeStyle &&
    roundness === el.roundness
    ? el
    : { ...el, strokeColor, backgroundColor, strokeWidth, strokeStyle, roundness };
}

/** @param {any} el @param {string} bg */
function interactionHitRegion(el, bg) {
  if (el.type === "text")
    return `<rect x="${num(el.x)}" y="${num(el.y)}" width="${num(el.width)}" height="${num(el.height)}" fill="#000000"/>`;

  return renderBody(
    {
      ...el,
      roughness: 0,
      strokeColor: "#000000",
      backgroundColor: "#000000",
      strokeWidth: el.points ? Math.max(10, el.strokeWidth) : el.strokeWidth,
      strokeStyle: "solid",
    },
    bg,
  );
}

/** @param {any} el @param {string} bg */
function renderBody(el, bg) {
  switch (el.type) {
    case "rectangle":
      return shape(el, "rect");
    case "ellipse":
      return shape(el, "ellipse");
    case "diamond":
      return shape(el, "diamond");
    case "line":
      return linear(el, bg, false);
    case "arrow":
      return linear(el, bg, true);
    case "text":
      return text(el);
    default:
      return "";
  }
}

/**
 * Rough options derived the same way Excalidraw derives them.
 * @param {any} el
 * @param {boolean} filled
 */
function roughOptions(el, filled) {
  const sw = el.strokeWidth;
  let extent = Math.max(Math.abs(el.width), Math.abs(el.height));
  for (const [x, y] of filled ? (el.points ?? []) : [])
    extent = Math.max(extent, 2 * Math.abs(x), 2 * Math.abs(y));
  /** @type {any} */
  const o = {
    seed: (el.seed >>> 0) % 2147483647 || 1,
    roughness: el.roughness,
    stroke: color(el.strokeColor, "#000000"),
    strokeWidth: el.strokeStyle === "solid" ? sw : sw + 0.5,
    disableMultiStroke: el.strokeStyle !== "solid",
    preserveVertices: el.roughness < 2,
    fillWeight: sw / 2,
    hachureGap: Math.max(sw * 4, extent / MAX_HACHURE_LINES),
  };
  if (el.strokeStyle === "dashed") o.strokeLineDash = [8, 8 + sw];
  if (el.strokeStyle === "dotted") o.strokeLineDash = [1.5, 6 + sw];
  const fill = color(el.backgroundColor, "transparent");
  if (filled && fill !== "transparent") {
    o.fill = fill;
    o.fillStyle = el.fillStyle ?? "solid";
  }
  return o;
}

/** @param {any} el */
function dashAttr(el) {
  const sw = el.strokeWidth;
  if (el.strokeStyle === "dashed") return ` stroke-dasharray="8 ${num(8 + sw)}"`;
  if (el.strokeStyle === "dotted") return ` stroke-dasharray="1.5 ${num(6 + sw)}"`;
  return "";
}

/**
 * @param {any} el
 * @param {"rect" | "ellipse" | "diamond"} kind
 */
function shape(el, kind) {
  const { x, y, width: w, height: h } = el;
  const stroke = color(el.strokeColor, "#000000");
  const fill = color(el.backgroundColor, "transparent");
  const r = el.roundness ? Math.min(32, Math.min(w, h) * 0.25) : 0;
  if (el.roughness === 0) {
    const common = `fill="${fill === "transparent" ? "none" : fill}" stroke="${stroke === "transparent" ? "none" : stroke}" stroke-width="${num(el.strokeWidth)}"${dashAttr(el)}`;
    if (kind === "rect")
      return `<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" rx="${num(r)}" ${common}/>`;
    if (kind === "ellipse")
      return `<ellipse cx="${num(x + w / 2)}" cy="${num(y + h / 2)}" rx="${num(w / 2)}" ry="${num(h / 2)}" ${common}/>`;
    return `<polygon points="${num(x + w / 2)},${num(y)} ${num(x + w)},${num(y + h / 2)} ${num(x + w / 2)},${num(y + h)} ${num(x)},${num(y + h / 2)}" ${common}/>`;
  }
  const o = roughOptions(el, true);
  if (stroke === "transparent") o.stroke = "none";
  let d;
  if (kind === "rect") {
    d = r
      ? generator.path(
          `M ${x + r} ${y} L ${x + w - r} ${y} Q ${x + w} ${y} ${x + w} ${y + r} L ${x + w} ${y + h - r} Q ${x + w} ${y + h} ${x + w - r} ${y + h} L ${x + r} ${y + h} Q ${x} ${y + h} ${x} ${y + h - r} L ${x} ${y + r} Q ${x} ${y} ${x + r} ${y}`,
          o,
        )
      : generator.rectangle(x, y, w, h, o);
  } else if (kind === "ellipse") {
    d = generator.ellipse(x + w / 2, y + h / 2, w, h, { ...o, curveFitting: 1 });
  } else {
    d = generator.polygon(
      [
        [x + w / 2, y],
        [x + w, y + h / 2],
        [x + w / 2, y + h],
        [x, y + h / 2],
      ],
      o,
    );
  }
  return drawable(d);
}

/**
 * Serialise a roughjs drawable into SVG paths. RoughJS passes text in the
 * numbers of an imported document through to its output, so it is escaped.
 * @param {any} d
 */
function drawable(d) {
  return generator
    .toPaths(d)
    .map((p) => {
      const stroke = p.stroke && p.stroke !== "none" ? p.stroke : "none";
      const fill = p.fill && p.fill !== "none" ? p.fill : "none";
      const dash =
        d.options.strokeLineDash && stroke !== "none" && fill === "none"
          ? ` stroke-dasharray="${escapeXml(d.options.strokeLineDash.join(" "))}"`
          : "";
      return `<path d="${escapeXml(p.d)}" stroke="${stroke}" stroke-width="${num(p.strokeWidth)}" fill="${fill}"${dash} stroke-linecap="round" stroke-linejoin="round"/>`;
    })
    .join("");
}

/**
 * Lines and arrows (open or closed polylines, optionally curved).
 * @param {any} el
 * @param {string} bg
 * @param {boolean} isArrow
 */
function linear(el, bg, isArrow) {
  /** @type {[number, number][]} */
  const pts = el.points.map((/** @type {number[]} */ p) => [el.x + p[0], el.y + p[1]]);
  if (pts.length < 2) return "";
  const stroke = color(el.strokeColor, "#000000");
  const fill = color(el.backgroundColor, "transparent");
  const first = pts[0];
  const last = pts[pts.length - 1];
  const closed =
    !isArrow && pts.length > 2 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.5;
  const curved = !!el.roundness;
  let out = "";
  if (el.roughness === 0) {
    const d = curved
      ? smoothPath(pts, closed)
      : `M ${pts.map((p) => `${num(p[0])} ${num(p[1])}`).join(" L ")}${closed ? " Z" : ""}`;
    const f = closed && fill !== "transparent" ? fill : "none";
    if (stroke !== "transparent" || f !== "none") {
      out += `<path d="${d}" fill="${f}" stroke="${stroke === "transparent" ? "none" : stroke}" stroke-width="${num(el.strokeWidth)}"${dashAttr(el)} stroke-linejoin="round" stroke-linecap="round"/>`;
    }
  } else {
    const o = roughOptions(el, closed);
    if (!closed) o.preserveVertices = true;
    if (stroke === "transparent") o.stroke = "none";
    let d;
    if (curved && pts.length > 2) {
      // RoughJS jitters every point of a curve. For arrows, roughen the Bézier
      // handles of the existing route so the shaft meets its heads at the tips.
      d = isArrow ? generator.path(smoothPath(pts, false), o) : generator.curve(pts, o);
    } else if (closed) d = generator.polygon(pts.slice(0, -1), o);
    else d = generator.linearPath(pts, o);
    out += drawable(d);
  }
  if (isArrow) {
    out += arrowhead(el, pts[1], pts[0], el.startArrowhead, bg);
    out += arrowhead(el, pts[pts.length - 2], pts[pts.length - 1], el.endArrowhead, bg);
  }
  return out;
}

/**
 * Catmull-Rom spline through points as cubic Béziers.
 * @param {[number, number][]} pts
 * @param {boolean} closed
 */
function smoothPath(pts, closed) {
  let d = `M ${num(pts[0][0])} ${num(pts[0][1])}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C ${num(c1[0])} ${num(c1[1])} ${num(c2[0])} ${num(c2[1])} ${num(p2[0])} ${num(p2[1])}`;
  }
  return closed ? `${d} Z` : d;
}

/**
 * Draw an arrowhead at `tip`, pointing away from `from`.
 * @param {any} el
 * @param {[number, number]} from
 * @param {[number, number]} tip
 * @param {string | null} head
 * @param {string} bg
 */
function arrowhead(el, from, tip, head, bg) {
  if (!head) return "";
  const stroke = color(el.strokeColor, "#000000");
  const sw = el.strokeWidth;
  const seg = Math.hypot(tip[0] - from[0], tip[1] - from[1]) || 1;
  const ux = (tip[0] - from[0]) / seg;
  const uy = (tip[1] - from[1]) / seg;
  const nx = -uy;
  const ny = ux;
  const scale = Math.min(1, seg / 30) * (1 + Math.max(0, sw - 2) * 0.15);
  /** @param {number} back @param {number} side @returns {[number, number]} */
  const at = (back, side) => [
    tip[0] - ux * back * scale + nx * side * scale,
    tip[1] - uy * back * scale + ny * side * scale,
  ];
  const o = {
    ...roughOptions({ ...el, strokeStyle: "solid", backgroundColor: "transparent" }, false),
    roughness: Math.min(el.roughness, 0.6),
    preserveVertices: true,
  };
  /** @param {[number, number][]} poly @param {string} fill */
  const polygon = (poly, fill) =>
    el.roughness === 0
      ? `<polygon points="${poly.map((p) => `${num(p[0])},${num(p[1])}`).join(" ")}" fill="${fill}" stroke="${stroke}" stroke-width="${num(sw)}" stroke-linejoin="round"/>`
      : drawable(generator.polygon(poly, { ...o, fill, fillStyle: "solid" }));
  /** @param {[number, number][]} poly */
  const polyline = (poly) =>
    el.roughness === 0
      ? `<polyline points="${poly.map((p) => `${num(p[0])},${num(p[1])}`).join(" ")}" fill="none" stroke="${stroke}" stroke-width="${num(sw)}" stroke-linecap="round" stroke-linejoin="round"/>`
      : drawable(generator.linearPath(poly, o));
  /** @param {[number, number]} c @param {number} r @param {string} fill */
  const circle = (c, r, fill) =>
    el.roughness === 0
      ? `<circle cx="${num(c[0])}" cy="${num(c[1])}" r="${num(r * scale)}" fill="${fill}" stroke="${stroke}" stroke-width="${num(sw)}"/>`
      : drawable(generator.circle(c[0], c[1], r * 2 * scale, { ...o, fill, fillStyle: "solid" }));
  switch (head) {
    case "arrow":
      return polyline([at(16, -8), tip, at(16, 8)]);
    case "triangle":
      return polygon([tip, at(16, -8), at(16, 8)], stroke);
    case "triangle_outline":
      return polygon([tip, at(18, -9), at(18, 9)], bg);
    case "diamond":
      return polygon([tip, at(10, -7), at(20, 0), at(10, 7)], stroke);
    case "diamond_outline":
      return polygon([tip, at(10, -7), at(20, 0), at(10, 7)], bg);
    case "dot":
    case "circle":
      return circle(at(6, 0), 6, stroke);
    case "circle_outline":
      return circle(at(6, 0), 6, bg);
    case "bar":
      return polyline([at(0, -9), at(0, 9)]);
    case "crowfoot_one":
      return polyline([at(8, -8), at(8, 8)]);
    case "crowfoot_many":
      return polyline([at(0, -9), at(14, 0), at(0, 9)]);
    case "crowfoot_one_or_many":
      return polyline([at(0, -9), at(14, 0), at(0, 9)]) + polyline([at(18, -9), at(18, 9)]);
    default:
      return "";
  }
}

/**
 * Text element with per-line positioning matching Excalidraw's baseline maths.
 * @param {any} el
 */
function text(el) {
  const size = el.fontSize;
  const lh = size * (el.lineHeight ?? 1.25);
  const em = size / UNITS_PER_EM;
  const gap = lh - em * ASCENDER + em * DESCENDER;
  const baseline = em * ASCENDER + gap / 2;
  const anchor = el.textAlign === "center" ? "middle" : el.textAlign === "right" ? "end" : "start";
  const ax = el.textAlign === "center" ? el.width / 2 : el.textAlign === "right" ? el.width : 0;
  const fill = color(el.strokeColor, "#000000");
  const bold = el.customData?.bold === true;
  const italic = el.customData?.italic === true;
  const family =
    el.fontFamily === 8
      ? ` font-family="'Comic Shanns','Cascadia Code',ui-monospace,monospace"`
      : "";
  const weight = bold
    ? ` stroke="${fill}" stroke-width="${num(size / 30)}" paint-order="stroke"`
    : "";
  const lines = String(el.text ?? "").split("\n");
  const tspans = lines
    .map(
      (line, i) =>
        `<text x="${num(ax)}" y="${num(baseline + i * lh)}" xml:space="preserve" font-size="${num(size)}" fill="${fill}" text-anchor="${anchor}"${family}${weight}>${escapeXml(line)}</text>`,
    )
    .join("");
  const transform = italic
    ? `translate(${num(el.x)} ${num(el.y)}) skewX(-10) translate(${num(lh * 0.15)} 0)`
    : `translate(${num(el.x)} ${num(el.y)})`;
  return `<g transform="${transform}">${tspans}</g>`;
}
