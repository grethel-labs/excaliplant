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
  worstStatus,
} from "../draw/status.mjs";
import { contentOf } from "../draw/content.mjs";

const SVG_NS = "http://www.w3.org/2000/svg";
const COLOR = /^(?:#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?|transparent)$/;
const SINGLE_LINE = /^[^\u0000-\u001f\u007f-\u009f\uD800-\uDFFF￾￿]+$/u;
const SLOT = "[data-excaliplant-status-slot]";
const CONTENT = "[data-excaliplant-content]";
const STATIC = '[data-excaliplant-mark="status"]';
const states = new WeakMap();

/**
 * A status as written in graph data.
 * @typedef {object} StatusValue
 * @property {"ok" | "warning" | "error" | "busy" | "off" | "unknown"} state
 * @property {string | null} [text] Text alternative, one line of up to 200 characters. It is the tooltip of the symbol and what a screen reader reads.
 */

/**
 * What this module changed at a node or group.
 * @typedef {object} Drawing
 * @property {Element | null} node The symbol this module drew, if any.
 * @property {Element[]} hidden Symbols of the scene that this module hid.
 */

/**
 * Something that a collapsed group hides.
 * @typedef {object} Item
 * @property {string} name
 * @property {StatusValue | null} scene Its status in the scene.
 * @property {StatusValue | null} status The one that counts: from `setStatus()`, or else from the scene.
 */

/**
 * @typedef {object} Collapsed
 * @property {string} id
 * @property {boolean} own Whether the scene gives the group itself a status.
 * @property {Item[]} items
 * @property {number} live How many items have a status from `setStatus()`.
 */

/**
 * @typedef {object} State
 * @property {Map<string, StatusValue | null>} overrides What `setStatus()` set, also on hidden elements.
 * @property {Map<string, Drawing>} drawings By the node or group that shows them.
 * @property {Map<string, Element>} slots
 * @property {Map<string, Collapsed>} groups
 * @property {Map<string, { group: Collapsed, item: Item }>} hidden By the ID of what is hidden.
 * @property {Element | null} layer
 * @property {MutationObserver} observer
 * @property {boolean} stale Whether the SVG has changed since it was read.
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
 * - The status of something inside a collapsed group shows on that group, like
 *   one from the data: the worst one inside counts and the text names who has
 *   it. A status of the group itself wins.
 * - After an update of a mounted diagram, a node that now has a status in the
 *   scene shows that one. The others keep what was set here, also when their
 *   group is collapsed or expanded.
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
  const at = placeOf(svg, state, id);
  if (at === null) return false;
  override(state, id, value);
  show(svg, state, at);
  return true;
}

/**
 * Take back what `setStatus()` did to a node or group. It shows the status of
 * the scene again, if it has one. A collapsed group does the same for
 * something inside it.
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
  if (!state?.overrides.has(id)) return false;
  override(state, id, undefined);
  const at = placeOf(svg, state, id);
  if (at === null) clear(state, id);
  else show(svg, state, at);
  return true;
}

/**
 * @param {SVGSVGElement} svg
 * @returns {State}
 */
function stateOf(svg) {
  const known = states.get(svg);
  if (known) return known;
  const view = /** @type {Window & typeof globalThis} */ (svg.ownerDocument.defaultView);
  const observer = new view.MutationObserver((records) => {
    if (hasNews(own, records)) own.stale = true;
  });
  /** @type {State} */
  const own = {
    overrides: new Map(),
    drawings: new Map(),
    slots: new Map(),
    groups: new Map(),
    hidden: new Map(),
    layer: null,
    observer,
    stale: true,
  };
  states.set(svg, own);
  observer.observe(svg, {
    subtree: true,
    childList: true,
    attributeFilter: ["key", "kind", "status-slot", "content"].map((s) => `data-excaliplant-${s}`),
  });
  svg.addEventListener("excaliplant:update", () => refresh(svg, own));
  return own;
}

/**
 * The node or group that shows the status of `id`: itself, or the collapsed
 * group around it. `null` if there is no place for it.
 * @param {SVGSVGElement} svg
 * @param {State} state
 * @param {string} id
 * @returns {string | null}
 */
function placeOf(svg, state, id) {
  // Reading everything again for each unknown ID would be slow.
  if (state.stale || hasNews(state, state.observer.takeRecords())) scan(svg, state);
  const at = state.slots.has(id) ? id : state.hidden.get(id)?.group.id;
  return at !== undefined && state.slots.has(at) ? at : null;
}

/**
 * Whether changes of the SVG can concern what `scan()` read, and not only the
 * symbols that this module draws.
 * @param {State} state
 * @param {MutationRecord[]} records
 */
const hasNews = (state, records) =>
  records.some(
    ({ type, target, addedNodes, removedNodes }) =>
      type === "attributes" ||
      (target !== state.layer &&
        [...addedNodes, ...removedNodes].some((node) => node !== state.layer)),
  );

/**
 * Read where symbols have their place, and what collapsed groups hide.
 * @param {SVGSVGElement} svg
 * @param {State} state
 */
function scan(svg, state) {
  state.observer.takeRecords();
  state.stale = false;
  state.slots.clear();
  state.groups.clear();
  state.hidden.clear();
  /** @type {[string, import("../draw/content.mjs").Content][]} */
  const contents = [];
  for (const el of svg.querySelectorAll(`${SLOT}, ${CONTENT}`)) {
    const id = el.getAttribute("data-excaliplant-key");
    if (id === null || el.closest("svg") !== svg) continue;
    if (el.matches(SLOT) && !state.slots.has(id)) state.slots.set(id, el);
    const content = el.getAttribute("data-excaliplant-kind") === "edge" ? null : contentOf(el);
    if (content) contents.push([id, content]);
  }
  for (const [id, { own, nodes }] of contents) {
    if (state.groups.has(id)) continue;
    /** @type {Collapsed} */
    const group = { id, own, items: [], live: 0 };
    state.groups.set(id, group);
    for (const { id: inner, name, status } of nodes) {
      // What is drawn is not hidden, whatever a group says.
      if (state.hidden.has(inner) || state.slots.has(inner)) continue;
      const live = state.overrides.get(inner);
      if (live !== undefined) group.live++;
      const item = { name, scene: status, status: live === undefined ? status : live };
      group.items.push(item);
      state.hidden.set(inner, { group, item });
    }
  }
}

/**
 * Remember a status without drawing it.
 * @param {State} state
 * @param {string} id
 * @param {StatusValue | null | undefined} value `undefined` forgets it.
 */
function override(state, id, value) {
  const before = state.overrides.has(id);
  if (value === undefined) state.overrides.delete(id);
  else state.overrides.set(id, value);
  const { group, item } = state.hidden.get(id) ?? {};
  if (!group || !item) return;
  group.live += Number(value !== undefined) - Number(before);
  item.status = value === undefined ? item.scene : value;
}

/**
 * What a node or group shows instead of the status of the scene. `undefined`
 * if nothing was set on it, nor on something inside that it speaks for.
 * @param {State} state
 * @param {string} id
 * @returns {StatusValue | null | undefined}
 */
function liveStatus(state, id) {
  const own = state.overrides.get(id);
  if (own !== undefined) return own;
  const group = state.groups.get(id);
  if (!group || group.own || !group.live) return undefined;
  return worstStatus(group.items, ({ name }) => name);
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

/** Take back what was changed at a node or group. @param {State} state @param {string} id */
function clear(state, id) {
  const drawing = state.drawings.get(id);
  drawing?.node?.remove();
  for (const el of drawing?.hidden ?? []) el.removeAttribute("display");
  state.drawings.delete(id);
}

/**
 * Draw the status that a node or group has now, and hide or show the symbols
 * of the scene.
 * @param {SVGSVGElement} svg
 * @param {State} state
 * @param {string} id One with a slot.
 */
function show(svg, state, id) {
  clear(state, id);
  const slot = state.slots.get(id);
  const status = liveStatus(state, id);
  if (status === undefined || !slot) return;
  const layer = layerFor(svg, state, slot);
  /** @type {Drawing} */
  const drawing = { node: null, hidden: sceneSymbols(svg, id) };
  state.drawings.set(id, drawing);
  for (const el of drawing.hidden) el.setAttribute("display", "none");
  if (!status) return;
  const [x, y] = (slot.getAttribute("data-excaliplant-status-slot") ?? "0 0")
    .split(" ")
    .map(Number);
  const colors = (slot.getAttribute("data-excaliplant-status-colors") ?? "").split(";");
  const index = STATUS_STATES.indexOf(status.state);
  drawing.node = symbol(svg.ownerDocument, id, status, [x, y], colors[index]?.split(","));
  layer.append(drawing.node);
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
 * After an update: follow the nodes that moved, were hidden or came back, and
 * let a status of the scene win over one set here.
 * @param {SVGSVGElement} svg
 * @param {State} state
 */
function refresh(svg, state) {
  for (const id of [...state.drawings.keys()]) clear(state, id);
  scan(svg, state);
  /** @type {Set<string>} */
  const places = new Set();
  for (const id of [...state.overrides.keys()]) {
    const at = state.slots.has(id) ? id : (state.hidden.get(id)?.group.id ?? null);
    const inScene =
      at === id
        ? (state.groups.get(id)?.own ?? sceneSymbols(svg, id).length > 0)
        : !!state.hidden.get(id)?.item.scene;
    // The node is gone, or the scene shows a status on it again.
    if (at === null || !state.slots.has(at) || inScene) override(state, id, undefined);
    else places.add(at);
  }
  for (const at of places) show(svg, state, at);
}
