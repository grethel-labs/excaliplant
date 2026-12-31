/**
 * Show or change the status of a node or group in an inline excaliplant SVG
 * without rendering again.
 * @module browser/status
 */

import {
  MAX_STATUS_TEXT,
  STATUS_STATES,
  isStatusState,
  statusAlt,
  statusPieces,
} from "../draw/status.mjs";

const SVG_NS = "http://www.w3.org/2000/svg";
const COLOR = /^(?:#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?|transparent)$/;
const SINGLE_LINE = /^[^\u0000-\u001f\u007f-\u009f\uD800-\uDFFF￾￿]+$/u;
const SLOT = "[data-excaliplant-status-slot]";
const STATIC = '[data-excaliplant-mark="status"]';
const states = new WeakMap();

/**
 * A status as written in graph data.
 * @typedef {object} StatusValue
 * @property {"ok" | "warning" | "error" | "busy" | "off" | "unknown"} state
 * @property {string | null} [text] Text alternative, one line of up to 200 characters. It is the tooltip of the symbol and what a screen reader reads.
 */

/**
 * @typedef {object} Override
 * @property {StatusValue | null} status
 * @property {Element | null} node The symbol this module drew, if any.
 * @property {Element[]} hidden Symbols of the scene that this module hid.
 */

/**
 * @typedef {object} State
 * @property {Map<string, Override>} overrides
 * @property {Map<string, Element>} slots
 * @property {Element | null} layer
 */

/** @param {SVGSVGElement} svg */
function checkSvg(svg) {
  if (svg?.localName !== "svg" || svg.namespaceURI !== SVG_NS || !svg.ownerDocument.defaultView) {
    throw new TypeError("Expected an inline SVG element");
  }
}

/**
 * @param {unknown} status
 * @returns {{ state: StatusValue["state"], text?: string } | null}
 */
function checkStatus(status) {
  if (status === null) return null;
  const proto = typeof status === "object" ? Object.getPrototypeOf(status) : 0;
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError("Expected a status object or null");
  }
  const value = /** @type {Record<string, unknown>} */ (status);
  const { state, text } = value;
  if (!Object.hasOwn(value, "state") || !isStatusState(state)) {
    throw new TypeError(`The status needs a state: ${STATUS_STATES.join(", ")}`);
  }
  const given = Object.hasOwn(value, "text") ? text : undefined;
  if (given === undefined || given === null) return { state };
  if (
    typeof given !== "string" ||
    given.length > MAX_STATUS_TEXT ||
    !given.trim() ||
    !SINGLE_LINE.test(given)
  ) {
    throw new TypeError(
      `The status text must be one line of text, at most ${MAX_STATUS_TEXT} characters`,
    );
  }
  return { state, text: given };
}

/**
 * Show a status on a node or group, or hide the one it has. It works on a
 * diagram rendered with `interactive: true` and `liveStatus: true`, also for a
 * node that had no status then, and changes nothing in the layout.
 *
 * - An object shows that status. It is the same form as `status` in graph data.
 *   `null` shows none, also where the scene has a status of its own.
 * - After an update of a mounted diagram, a node that now has a status in the
 *   scene shows that one. The others keep what was set here.
 *
 * @param {SVGSVGElement} svg
 * @param {string} id ID of the node or group.
 * @param {StatusValue | null} status
 * @returns {boolean} `false` if the SVG has no place for a status on this ID: the ID is unknown, or the diagram was rendered without `liveStatus`.
 * @throws {TypeError} For an SVG that is not inline, or a status that is not valid.
 * @public
 */
export function setStatus(svg, id, status) {
  checkSvg(svg);
  if (typeof id !== "string") throw new TypeError("Expected the ID of a node or group");
  const value = checkStatus(status);
  const state = stateOf(svg);
  const slot = findSlot(svg, state, id);
  if (!slot) return false;
  const next = state.overrides.get(id) ?? { status: null, node: null, hidden: [] };
  state.overrides.set(id, next);
  next.status = value;
  place(svg, state, id, next, slot);
  return true;
}

/**
 * Take back what `setStatus()` did to a node or group. It shows the status of
 * the scene again, if it has one.
 * @param {SVGSVGElement} svg
 * @param {string} id ID of the node or group.
 * @returns {boolean} `false` if `setStatus()` had not set anything on this ID.
 * @throws {TypeError} For an SVG that is not inline, or an ID that is no string.
 * @public
 */
export function resetStatus(svg, id) {
  checkSvg(svg);
  if (typeof id !== "string") throw new TypeError("Expected the ID of a node or group");
  const state = states.get(svg);
  const override = state?.overrides.get(id);
  if (!override) return false;
  override.node?.remove();
  for (const el of override.hidden) el.removeAttribute("display");
  state.overrides.delete(id);
  return true;
}

/**
 * @param {SVGSVGElement} svg
 * @returns {State}
 */
function stateOf(svg) {
  let state = states.get(svg);
  if (state) return state;
  /** @type {State} */
  state = { overrides: new Map(), slots: new Map(), layer: null };
  states.set(svg, state);
  const own = state;
  svg.addEventListener("excaliplant:update", () => refresh(svg, own));
  return state;
}

/**
 * The primitive that keeps the place of the status of `id`.
 * @param {SVGSVGElement} svg
 * @param {State} state
 * @param {string} id
 * @returns {Element | undefined}
 */
function findSlot(svg, state, id) {
  let slot = state.slots.get(id);
  if (slot?.isConnected && slot.closest("svg") === svg) return slot;
  state.slots.clear();
  for (const el of svg.querySelectorAll(SLOT)) {
    const key = el.getAttribute("data-excaliplant-key");
    if (key !== null && el.closest("svg") === svg && !state.slots.has(key))
      state.slots.set(key, el);
  }
  slot = state.slots.get(id);
  return slot;
}

/**
 * The symbols of the scene on a node or group.
 * @param {SVGSVGElement} svg
 * @param {string} id
 */
function sceneSymbols(svg, id) {
  return [...svg.querySelectorAll(STATIC)].filter(
    (el) => el.getAttribute("data-excaliplant-key") === id && el.closest("svg") === svg,
  );
}

/** @param {Element} slot @param {SVGSVGElement} svg */
function sceneOf(slot, svg) {
  let scene = slot;
  while (scene.parentNode !== svg) scene = /** @type {Element} */ (scene.parentNode);
  return scene;
}

/**
 * @param {SVGSVGElement} svg
 * @param {State} state
 * @param {Element} slot
 */
function layerFor(svg, state, slot) {
  const scene = sceneOf(slot, svg);
  if (!state.layer?.isConnected) {
    const layer = svg.ownerDocument.createElementNS(SVG_NS, "g");
    layer.setAttribute("data-excaliplant-live-status-layer", "");
    // The symbols are only to look at: hover and clicks reach the node below.
    layer.setAttribute("pointer-events", "none");
    svg.append(layer);
    state.layer = layer;
  }
  const transform = scene.getAttribute("transform");
  if (transform) state.layer.setAttribute("transform", transform);
  else state.layer.removeAttribute("transform");
  return state.layer;
}

/**
 * Draw the override of one node, and hide or show the symbols of the scene.
 * @param {SVGSVGElement} svg
 * @param {State} state
 * @param {string} id
 * @param {Override} override
 * @param {Element} slot
 */
function place(svg, state, id, override, slot) {
  const layer = layerFor(svg, state, slot);
  override.node?.remove();
  override.node = null;
  for (const el of override.hidden) el.removeAttribute("display");
  override.hidden = sceneSymbols(svg, id);
  for (const el of override.hidden) el.setAttribute("display", "none");
  if (!override.status) return;
  const [x, y] = (slot.getAttribute("data-excaliplant-status-slot") ?? "0 0")
    .split(" ")
    .map(Number);
  const colors = (slot.getAttribute("data-excaliplant-status-colors") ?? "").split(";");
  const index = STATUS_STATES.indexOf(override.status.state);
  const node = symbol(svg.ownerDocument, id, override.status, [x, y], colors[index]?.split(","));
  layer.append(node);
  override.node = node;
}

/**
 * @param {Document} page
 * @param {string} id
 * @param {{ state: StatusValue["state"], text?: string | null }} status
 * @param {number[]} at
 * @param {string[] | undefined} colors Fill, outline and glyph colour.
 */
function symbol(page, id, status, [x, y], colors) {
  const [fill, stroke, text] = [0, 1, 2].map((i) =>
    colors?.[i] !== undefined && COLOR.test(colors[i]) ? colors[i] : "currentColor",
  );
  /** @type {(name: string, attributes: Record<string, string | number>) => Element} */
  const make = (name, attributes) => {
    const el = page.createElementNS(SVG_NS, name);
    for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, String(value));
    return el;
  };
  const group = make("g", {
    "data-excaliplant-live-status": status.state,
    "data-excaliplant-key": id,
    transform: `translate(${Number.isFinite(x) ? x : 0} ${Number.isFinite(y) ? y : 0})`,
    "aria-label": statusAlt({ state: status.state, text: status.text ?? undefined }),
  });
  group.setAttribute("role", "img");
  const title = page.createElementNS(SVG_NS, "title");
  title.textContent = statusAlt({ state: status.state, text: status.text ?? undefined });
  group.append(title);
  for (const piece of statusPieces(status.state)) {
    const body = piece.paint === "body";
    if (piece.type === "ellipse") {
      group.append(
        make("circle", {
          cx: piece.cx,
          cy: piece.cy,
          r: piece.r,
          fill: body ? fill : text,
          stroke: body ? stroke : text,
          "stroke-width": 1.5,
        }),
      );
    } else {
      const points = piece.points.map((p) => p.join(",")).join(" ");
      group.append(
        piece.closed
          ? make("polygon", {
              points,
              fill: body ? fill : "none",
              stroke: body ? stroke : text,
              "stroke-width": piece.width,
              "stroke-linejoin": "round",
            })
          : make("polyline", {
              points,
              fill: "none",
              stroke: text,
              "stroke-width": piece.width,
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
            }),
      );
    }
  }
  return group;
}

/**
 * After an update: follow the nodes that moved, and let a status of the scene
 * win over one set here.
 * @param {SVGSVGElement} svg
 * @param {State} state
 */
function refresh(svg, state) {
  state.slots.clear();
  for (const [id, override] of [...state.overrides]) {
    const slot = findSlot(svg, state, id);
    if (slot && sceneSymbols(svg, id).length === 0) {
      place(svg, state, id, override, slot);
      continue;
    }
    // The node is gone, or the scene shows a status on it again.
    override.node?.remove();
    for (const el of override.hidden) el.removeAttribute("display");
    state.overrides.delete(id);
  }
}
