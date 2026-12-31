/**
 * Let people connect two nodes or groups of an inline excaliplant SVG, by
 * dragging from one to the other or by choosing the first and then the second.
 * @module browser/connect
 */

import { frame, make, preview } from "./connect_overlay.mjs";
import { readThemeColors } from "./theme_colors.mjs";

/**
 * @typedef {object} ConnectOptions
 * @property {(from: string, to: string) => boolean} [canConnect] Whether the
 *   host allows this pair, asked with node or group IDs. It marks the possible
 *   targets and is asked again right before the event. A call that throws or
 *   returns a promise refuses the pair and reports the error.
 * @property {boolean} [allowSelf] Allow connecting a node or group with itself.
 *   Off by default.
 */

/** @typedef {import("./connect_overlay.mjs").Box} Box */

/**
 * A node or group with its primitives: the ones that draw it and its status
 * symbol and badges.
 * @typedef {{ kind: string, parts: Element[], marks: Element[], boxes: { outline: Box | null, all: Box[] } | null }} Vertex
 */

/**
 * A pointer that is down. `source` is the node or group under it, `picked` the
 * start that was chosen before.
 * @typedef {{ id: number, type: string, x: number, y: number, source: string | null, picked: string | null, moved: boolean, dragging: boolean, cancelled: boolean }} Gesture
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const NAMED = "[data-excaliplant-key]";
/** Movement in CSS pixels that still counts as a click. @type {Record<string, number>} */
const THRESHOLD = { mouse: 5, pen: 8, touch: 10 };
/** A click this long after a pointer gesture on a node belongs to it. */
const CLICK_AFTER_MS = 700;
/** The running binding of each SVG. */
const bindings = new WeakMap();

/** @param {SVGSVGElement} svg */
function checkSvg(svg) {
  if (svg?.localName !== "svg" || svg.namespaceURI !== SVG_NS || !svg.ownerDocument.defaultView) {
    throw new TypeError("Expected an inline SVG element");
  }
}

/** @param {unknown} options */
function checkOptions(options) {
  const proto =
    typeof options === "object" && options !== null ? Object.getPrototypeOf(options) : 0;
  if (options !== undefined && proto !== Object.prototype && proto !== null) {
    throw new TypeError("Expected an options object");
  }
  const value = /** @type {Record<string, any>} */ (options ?? {});
  const own = (/** @type {string} */ key) => (Object.hasOwn(value, key) ? value[key] : undefined);
  const canConnect = /** @type {((from: string, to: string) => unknown) | undefined} */ (
    own("canConnect")
  );
  if (canConnect !== undefined && typeof canConnect !== "function") {
    throw new TypeError("canConnect is a function");
  }
  return { canConnect, allowSelf: own("allowSelf") === true };
}

/** @param {MouseEvent | KeyboardEvent} event */
const modified = (event) => event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;

/** A tab stop of its own: a link or an element with a tabindex. @param {Element} el */
function isTabStop(el) {
  const index = el.getAttribute("tabindex");
  if (index !== null) return index !== "-1";
  return el.localName === "a" && (el.hasAttribute("href") || el.hasAttributeNS(XLINK_NS, "href"));
}

/**
 * Enable connecting two nodes or groups on an SVG rendered with
 * `interactive: true`. People drag from one to the other, or choose the first
 * and then the second with a click, a tap or Enter or Space. A completed
 * action sends one bubbling, cancelable `excaliplant:connect` CustomEvent with
 * `{ from, to }` as `detail` to the SVG. The diagram is not changed: the host
 * adds the edge to its data and renders again. If a listener calls
 * `preventDefault()`, the start stays chosen, as for a refused pair.
 *
 * While it is enabled, clicks and Enter or Space on a node or group are for
 * connecting: hooks do not activate and links do not navigate. Escape, a click
 * on the background and a window that loses focus cancel. A second call on the
 * same SVG replaces the first one.
 *
 * @param {SVGSVGElement} svg
 * @param {ConnectOptions} [options]
 * @returns {() => void} Cancel a running action and remove everything it added.
 * @throws {TypeError} For an SVG that is not inline, or options of the wrong type.
 * @public
 */
export function enableConnect(svg, options) {
  checkSvg(svg);
  const { canConnect, allowSelf } = checkOptions(options);
  bindings.get(svg)?.();

  const page = svg.ownerDocument;
  const view = /** @type {Window & typeof globalThis} */ (page.defaultView);
  /** Nodes and groups by ID, in drawing order. @type {Map<string, Vertex>} */
  let vertices = new Map();
  /** The group that places the drawing. @type {SVGGElement | null} */
  let scene = null;
  /** The chosen start. @type {string | null} */
  let picked = null;
  let pickedName = "";
  /** What `canConnect` said about each target of the start. @type {Map<string, boolean>} */
  let allowed = new Map();
  let reported = false;
  /** The target under the pointer. @type {string | null} */
  let hovered = null;
  /** The node or group with keyboard focus. @type {string | null} */
  let focused = null;
  /** The pointer, while the preview follows it. @type {{ x: number, y: number } | null} */
  let pointer = null;
  /** @type {Gesture | null} */
  let gesture = null;
  /** When the last gesture on a node ended, to tell its click from others. */
  let clickedAt = -Infinity;
  /** The element on which Space was pressed. @type {EventTarget | null} */
  let space = null;
  /** @type {SVGGElement | null} */
  let layer = null;
  let stopped = false;
  /** Attributes added for focus and screen readers. @type {Map<Element, Map<string, string>>} */
  const added = new Map();

  const announcer = page.createElement("div");
  announcer.setAttribute("data-excaliplant-connect-status", "");
  announcer.setAttribute("role", "status");
  announcer.setAttribute("aria-live", "polite");
  Object.assign(announcer.style, {
    position: "absolute",
    width: "1px",
    height: "1px",
    margin: "-1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
    pointerEvents: "none",
  });

  /** @param {string} text */
  function say(text) {
    if (!stopped) announcer.textContent = text;
  }

  function scan() {
    vertices = new Map();
    scene = null;
    for (const el of svg.querySelectorAll("[data-excaliplant-kind]")) {
      const kind = el.getAttribute("data-excaliplant-kind");
      const id = el.getAttribute("data-excaliplant-key");
      if ((kind !== "node" && kind !== "group") || id === null || el.closest("svg") !== svg) {
        continue;
      }
      if (!scene) {
        let up = el;
        while (up.parentElement && up.parentElement !== /** @type {Element} */ (svg)) {
          up = up.parentElement;
        }
        scene = /** @type {SVGGElement} */ (up);
      }
      let vertex = vertices.get(id);
      if (!vertex) vertices.set(id, (vertex = { kind, parts: [], marks: [], boxes: null }));
      (el.hasAttribute("data-excaliplant-mark") ? vertex.marks : vertex.parts).push(el);
    }
  }

  /** @param {Element} el @returns {Box | null} */
  function boxOf(el) {
    try {
      const { x, y, width, height } = /** @type {SVGGraphicsElement} */ (el).getBBox();
      return width || height ? { x, y, width, height } : null;
    } catch {
      return null;
    }
  }

  /**
   * The boxes of a node or group in the coordinates of the drawing, which do
   * not change with scrolling, zoom or CSS transforms.
   * @param {Vertex} vertex
   */
  function boxesOf(vertex) {
    if (vertex.boxes) return vertex.boxes;
    /** @type {Box | null} */
    let outline = null;
    for (const box of vertex.parts.map(boxOf)) {
      if (!box) continue;
      if (!outline) outline = box;
      else {
        const x = Math.min(outline.x, box.x);
        const y = Math.min(outline.y, box.y);
        outline = {
          x,
          y,
          width: Math.max(outline.x + outline.width, box.x + box.width) - x,
          height: Math.max(outline.y + outline.height, box.y + box.height) - y,
        };
      }
    }
    const marks = vertex.marks.map(boxOf).filter((box) => box !== null);
    const boxes = { outline, all: outline ? [outline, ...marks] : marks };
    // An SVG that is not shown has no boxes yet.
    if (outline) vertex.boxes = boxes;
    return boxes;
  }

  /** @param {string | null} id */
  const outlineOf = (id) => {
    const vertex = id === null ? undefined : vertices.get(id);
    return vertex ? boxesOf(vertex).outline : null;
  };

  /** A point of the window in the coordinates of the drawing. */
  function toDrawing(/** @type {number} */ x, /** @type {number} */ y) {
    const matrix = scene?.getScreenCTM();
    if (!matrix) return null;
    try {
      const point = new view.DOMPoint(x, y).matrixTransform(matrix.inverse());
      return Number.isFinite(point.x) && Number.isFinite(point.y) ? point : null;
    } catch {
      return null;
    }
  }

  /**
   * The node or group at a point of the window. Of nested ones the innermost,
   * which is the smallest. A node is hit anywhere inside its frame, also where
   * nothing is painted.
   * @param {number} x
   * @param {number} y
   * @returns {string | null}
   */
  function vertexAt(x, y) {
    const root = /** @type {Document | ShadowRoot} */ (svg.getRootNode());
    // Nothing is hit through other content of the page.
    const top = root.elementFromPoint?.(x, y);
    if (!top || (top !== /** @type {Element} */ (svg) && !svg.contains(top))) return null;
    const point = toDrawing(x, y);
    if (!point) return null;
    /** @type {string | null} */
    let found = null;
    let area = Infinity;
    for (const [id, vertex] of vertices) {
      const { outline, all } = boxesOf(vertex);
      const inside = all.some(
        (box) =>
          point.x >= box.x - 2 &&
          point.x <= box.x + box.width + 2 &&
          point.y >= box.y - 2 &&
          point.y <= box.y + box.height + 2,
      );
      const size = outline ? outline.width * outline.height : 0;
      if (inside && size <= area) [found, area] = [id, size];
    }
    // An edge that crosses a group is the edge, not the group.
    if (found !== null && vertices.get(found)?.kind === "group") {
      if (top.closest('[data-excaliplant-kind="edge"]')) return null;
    }
    return found;
  }

  /** The node or group of an element in the SVG. @param {unknown} target @returns {string | null} */
  function vertexOf(target) {
    if (!(target instanceof view.Element) || target.closest("svg") !== svg) return null;
    const el =
      target.closest(NAMED) ?? (target.localName === "a" ? target.querySelector(NAMED) : null);
    const id = el?.getAttribute("data-excaliplant-key");
    const kind = el?.getAttribute("data-excaliplant-kind");
    return (kind === "node" || kind === "group") && vertices.has(id) ? id : null;
  }

  /** The words of a node or group, or its ID. @param {string} id */
  function nameOf(id) {
    const words = (vertices.get(id)?.parts ?? [])
      .flatMap((part) => [...part.querySelectorAll("text")])
      .filter((text) => {
        const variant = text.closest("[data-excaliplant-variant]");
        return !variant || variant.getAttribute("data-excaliplant-variant") === "base";
      })
      .map((text) => text.textContent)
      .join(" ")
      .trim();
    return (words || id).slice(0, 100);
  }

  /** @param {Element} el @param {string} name @param {string} value */
  function add(el, name, value) {
    if (el.hasAttribute(name)) return;
    el.setAttribute(name, value);
    if (!added.has(el)) added.set(el, new Map());
    added.get(el)?.set(name, value);
  }

  /**
   * Give every node and group that has none a tab stop. Those of hooks, links
   * and the host stay, with their names and roles.
   */
  function makeFocusable() {
    for (const [id, { parts, marks }] of vertices) {
      const stop = [...parts, ...marks].some((part) => {
        const parent = part.parentElement;
        return (
          (parent?.localName === "a" && isTabStop(parent)) ||
          [part, ...part.querySelectorAll("a, [tabindex]")].some(isTabStop)
        );
      });
      const part = parts[0];
      if (stop || !part || part.hasAttribute("tabindex")) continue;
      add(part, "tabindex", "0");
      add(part, "role", "button");
      if (!part.hasAttribute("aria-labelledby")) add(part, "aria-label", nameOf(id));
    }
  }

  function removeAdded() {
    for (const [el, attributes] of added) {
      for (const [name, value] of attributes) {
        // Somebody else's value stays.
        if (el.getAttribute(name) === value) el.removeAttribute(name);
      }
    }
    added.clear();
  }

  /** @param {unknown} error */
  function report(error) {
    if (reported) return;
    reported = true;
    if (view.reportError) view.reportError(error);
    else
      view.setTimeout(() => {
        throw error;
      });
  }

  /** @param {string} from @param {string} to */
  function ask(from, to) {
    if (!canConnect) return true;
    try {
      const answer = canConnect(from, to);
      if (typeof (/** @type {any} */ (answer)?.then) === "function") {
        /** @type {any} */ (answer).then(
          () => {},
          () => {},
        );
        throw new TypeError("canConnect has to answer at once, not with a promise");
      }
      return Boolean(answer);
    } catch (error) {
      report(error);
      return false;
    }
  }

  function askAll() {
    allowed = new Map();
    const from = picked;
    if (from === null) return;
    for (const id of [...vertices.keys()]) {
      if (picked !== from) return;
      if (id !== from || allowSelf) allowed.set(id, ask(from, id));
    }
  }

  /** @param {string} id */
  function pick(id) {
    picked = id;
    pickedName = nameOf(id);
    hovered = null;
    reported = false;
    askAll();
    const count = [...allowed.values()].filter(Boolean).length;
    say(
      `Connecting from ${pickedName}. ${count} possible ${count === 1 ? "target" : "targets"}. ` +
        "Choose one, or press Escape to cancel.",
    );
    draw();
  }

  function reset() {
    picked = null;
    allowed = new Map();
    hovered = null;
    pointer = null;
    draw();
  }

  /** Stop following the pointer that is down. It sends nothing when released. */
  function drop() {
    if (!gesture || gesture.cancelled) return;
    gesture.cancelled = true;
    if (svg.hasPointerCapture(gesture.id)) svg.releasePointerCapture(gesture.id);
  }

  /** @param {string} [why] */
  function cancel(why = "Connecting cancelled.") {
    drop();
    if (picked === null) return;
    reset();
    say(why);
  }

  /** @param {string} from @param {string} to */
  function refuse(from, to) {
    allowed.set(to, false);
    hovered = to;
    say(`${nameOf(from)} cannot be connected to ${nameOf(to)}.`);
    draw();
  }

  /** @param {string} from @param {string} to */
  function connect(from, to) {
    if (!vertices.has(from) || !vertices.has(to)) return cancel();
    if (picked !== from) pick(from);
    if ((from === to && !allowSelf) || !ask(from, to)) return refuse(from, to);
    if (stopped || picked !== from) return;
    const names = [nameOf(from), nameOf(to)];
    // Done before the listeners run: they may update the diagram at once.
    reset();
    const done = svg.dispatchEvent(
      new view.CustomEvent("excaliplant:connect", {
        bubbles: true,
        cancelable: true,
        detail: { from, to },
      }),
    );
    if (stopped || picked !== null) return;
    if (done) say(`Connection from ${names[0]} to ${names[1]} requested.`);
    else if (vertices.has(from) && vertices.has(to)) {
      pick(from);
      refuse(from, to);
    }
  }

  /** A click, tap or key on a node or group. @param {string} id */
  function choose(id) {
    if (picked === null) pick(id);
    else if (picked === id && !allowSelf) cancel();
    else connect(picked, id);
  }

  /** Draw everything that belongs to the current state. */
  function draw() {
    layer?.remove();
    layer = null;
    if (stopped || !scene || (picked === null && focused === null)) return;
    const palette = readThemeColors(svg);
    layer = /** @type {SVGGElement} */ (
      make(page, "g", {
        "data-excaliplant-connect-layer": "",
        "pointer-events": "none",
        "aria-hidden": "true",
      })
    );
    const transform = scene.getAttribute("transform");
    if (transform) layer.setAttribute("transform", transform);
    /** @param {import("./connect_overlay.mjs").Mark} mark @param {string} id */
    const mark = (mark, id) => {
      const box = outlineOf(id);
      if (box) layer?.append(frame(page, mark, id, box, palette));
    };
    if (focused !== null) mark("focus", focused);
    if (picked !== null) {
      const current = hovered ?? focused;
      const target =
        current !== null && (current !== picked || allowSelf) && vertices.has(current)
          ? current
          : null;
      for (const [id, yes] of allowed) if (yes && id !== target && id !== picked) mark("valid", id);
      // With `allowSelf` the start is also a target.
      if (allowed.get(picked) && target !== picked) mark("valid", picked);
      mark("source", picked);
      if (target !== null) mark(allowed.get(target) ? "target" : "refused", target);
      const from = outlineOf(picked);
      const state = target === null ? "free" : allowed.get(target) ? "valid" : "refused";
      const line =
        from &&
        preview(
          page,
          {
            from,
            to: outlineOf(target),
            point: pointer && toDrawing(pointer.x, pointer.y),
            self: target === picked,
            state,
          },
          palette,
        );
      if (line) layer.append(line);
    }
    svg.append(layer);
  }

  /** @param {number} x @param {number} y */
  function follow(x, y) {
    const over = vertexAt(x, y);
    pointer = { x, y };
    hovered = over;
    draw();
  }

  /** @param {Gesture} current */
  function startDrag(current) {
    current.dragging = true;
    try {
      svg.setPointerCapture(current.id);
    } catch {
      // The pointer is gone already.
    }
    if (picked !== current.source) pick(/** @type {string} */ (current.source));
  }

  /** @param {PointerEvent} event */
  function pointerdown(event) {
    if (!event.isPrimary || event.button !== 0 || event.defaultPrevented || modified(event)) return;
    // One action at a time. A release of this kind of pointer that never
    // arrived does not block the next one.
    if (gesture && gesture.type !== event.pointerType && !gesture.cancelled) return;
    const source = vertexAt(event.clientX, event.clientY);
    clickedAt = -Infinity;
    gesture = {
      id: event.pointerId,
      type: event.pointerType,
      x: event.clientX,
      y: event.clientY,
      source,
      picked,
      moved: false,
      dragging: false,
      cancelled: false,
    };
    // No text selection, no dragging of links, no press of a hook.
    if (source !== null) event.preventDefault();
  }

  /** @param {Gesture} current @param {PointerEvent} event */
  const distance = (current, event) =>
    Math.hypot(event.clientX - current.x, event.clientY - current.y);

  /** The pointer that is down moves. @param {PointerEvent} event */
  function pointermove(event) {
    if (!gesture || event.pointerId !== gesture.id || gesture.cancelled) return;
    // The button was released, and no pointerup said so.
    if (event.pointerType === "mouse" && !(event.buttons & 1)) {
      // A click can still follow.
      if (gesture.source !== null) clickedAt = event.timeStamp;
      cancel();
      gesture = null;
      return;
    }
    gesture.moved ||= distance(gesture, event) > (THRESHOLD[gesture.type] ?? 5);
    if (gesture.source === null || !gesture.moved) return;
    if (!gesture.dragging) startDrag(gesture);
    follow(event.clientX, event.clientY);
  }

  /** The preview follows a mouse or pen after the start was chosen. @param {PointerEvent} event */
  function hover(event) {
    const held = gesture !== null && !gesture.cancelled;
    if (picked === null || held || !event.isPrimary || event.pointerType === "touch") return;
    follow(event.clientX, event.clientY);
  }

  function leave() {
    if (gesture?.dragging || (pointer === null && hovered === null)) return;
    pointer = null;
    hovered = null;
    draw();
  }

  /** @param {PointerEvent} event */
  function pointerup(event) {
    const current = gesture;
    if (!current || event.pointerId !== current.id || event.button !== 0) return;
    if (current.source !== null) clickedAt = event.timeStamp;
    const far = distance(current, event) > (THRESHOLD[current.type] ?? 5);
    if (far && current.source !== null && !current.cancelled && !current.dragging) {
      startDrag(current);
    }
    gesture = null;
    if (svg.hasPointerCapture(current.id)) svg.releasePointerCapture(current.id);
    if (current.cancelled) return;
    if (!svg.isConnected) return reset();
    const source = current.source;
    if (source === null) {
      // A click on the background. A drag there pans or selects something else.
      if (!current.moved && !far) cancel();
      return;
    }
    if (current.type === "touch") pointer = null;
    if (!current.dragging) return choose(source);
    const target = vertexAt(event.clientX, event.clientY);
    if (target === source && !(allowSelf && far)) {
      // It ends where it began: a click, on top of what was chosen before.
      if (current.picked === source && !allowSelf) return cancel();
      if (current.picked !== null) return connect(current.picked, source);
      hovered = null;
      return draw();
    }
    if (target === null) return cancel();
    connect(source, target);
  }

  /** @param {PointerEvent} event */
  function pointercancel(event) {
    const current = gesture;
    if (!current || event.pointerId !== current.id) return;
    // Scrolling from the background takes the pointer away, but not the choice.
    if (current.source !== null) cancel();
    gesture = null;
  }

  /** @param {PointerEvent} event */
  function lostcapture(event) {
    // Touch also reports the capture that moves from a primitive to the SVG.
    if (event.target !== svg || !gesture?.dragging || event.pointerId !== gesture.id) return;
    // After a release the gesture is gone already.
    if (!gesture.cancelled) cancel();
  }

  /**
   * Browsers ignore `touch-action` on the parts of an SVG, so the gesture is
   * claimed here: a touch that starts on a node or group does not scroll.
   * @param {TouchEvent} event
   */
  function touchstart(event) {
    if (event.touches.length === 1 && event.cancelable && gesture?.source != null) {
      event.preventDefault();
    }
  }

  /** @param {MouseEvent} event */
  function click(event) {
    if (event.timeStamp - clickedAt < CLICK_AFTER_MS) {
      // The pointer events did this one already.
      clickedAt = -Infinity;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const id = vertexOf(event.target);
    if (id === null || event.button !== 0 || event.defaultPrevented || modified(event)) return;
    // Without pointer events: a screen reader, or a script.
    event.preventDefault();
    event.stopPropagation();
    choose(id);
  }

  /** @param {KeyboardEvent} event */
  function keydown(event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    const id = vertexOf(event.target);
    if (id === null || event.defaultPrevented || modified(event)) return;
    event.preventDefault();
    event.stopPropagation();
    clickedAt = -Infinity;
    if (event.repeat) return;
    if (event.key === "Enter") choose(id);
    else space = event.target;
  }

  /** @param {KeyboardEvent} event */
  function keyup(event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    const id = vertexOf(event.target);
    if (id === null || modified(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key !== " ") return;
    const pressed = space === event.target;
    space = null;
    if (pressed) choose(id);
  }

  /** @param {KeyboardEvent} event */
  function escape(event) {
    const pressing = gesture !== null && gesture.source !== null && !gesture.cancelled;
    if (event.key !== "Escape" || (picked === null && !pressing)) return;
    // A dialog around the diagram stays open.
    event.preventDefault();
    cancel();
  }

  function blur() {
    cancel();
  }

  /** @param {Event} event */
  function focusin(event) {
    const target = /** @type {Element} */ (event.composedPath()[0]);
    const id = vertexOf(target);
    if (id === null || !target.matches(":focus-visible")) return focusout();
    focused = id;
    pointer = null;
    hovered = null;
    if (picked !== null && focused !== picked && allowed.get(focused) === false) {
      say(`${nameOf(focused)}: not a possible target.`);
    }
    draw();
  }

  function focusout() {
    if (focused === null) return;
    focused = null;
    draw();
  }

  /** Follow an update of a mounted diagram. */
  function refresh() {
    if (stopped) return;
    scan();
    makeFocusable();
    const root = /** @type {Document | ShadowRoot} */ (svg.getRootNode());
    const active = /** @type {Element | null} */ (root.activeElement);
    focused = active?.matches(":focus-visible") ? vertexOf(active) : null;
    if (gesture && gesture.source !== null && !vertices.has(gesture.source)) drop();
    if (gesture && gesture.picked !== null && !vertices.has(gesture.picked)) gesture.picked = null;
    if (picked !== null && !vertices.has(picked)) {
      cancel(`Connecting cancelled: ${pickedName} is gone.`);
      return;
    }
    askAll();
    hovered = pointer ? vertexAt(pointer.x, pointer.y) : null;
    draw();
  }

  /**
   * Before other features react to an update, the attributes go, so that they
   * do not take them for the ones of the drawing.
   */
  function beforeRefresh() {
    removeAdded();
  }

  const root = svg.getRootNode();
  const focusRoot = root instanceof view.ShadowRoot ? root : page;
  /** @type {[EventTarget, string, any, (boolean | AddEventListenerOptions)?][]} */
  const listeners = [
    [svg, "pointerdown", pointerdown, true],
    [svg, "pointermove", hover],
    [svg, "pointerleave", leave],
    [svg, "lostpointercapture", lostcapture],
    [svg, "touchstart", touchstart, { passive: false }],
    // Capture: before hooks and links.
    [svg, "click", click, true],
    [svg, "keydown", keydown, true],
    [svg, "keyup", keyup, true],
    // Not on the SVG: Chrome makes an SVG element with a focus listener a tab stop.
    [focusRoot, "focusin", focusin],
    [focusRoot, "focusout", focusout],
    [svg, "excaliplant:update", beforeRefresh, true],
    [svg, "excaliplant:update", refresh],
    [view, "pointermove", pointermove, true],
    [view, "pointerup", pointerup, true],
    [view, "pointercancel", pointercancel, true],
    [view, "keydown", escape, true],
    // Not in the capture phase: only the window itself, not elements that blur.
    [view, "blur", blur],
  ];

  function cleanup() {
    if (stopped) return;
    drop();
    stopped = true;
    gesture = null;
    picked = null;
    for (const [target, type, listener, how] of listeners) {
      target.removeEventListener(type, listener, how);
    }
    removeAdded();
    layer?.remove();
    layer = null;
    announcer.remove();
    if (bindings.get(svg) === cleanup) bindings.delete(svg);
  }

  scan();
  makeFocusable();
  for (const [target, type, listener, how] of listeners) {
    target.addEventListener(type, listener, how);
  }
  // Beside the diagram, so that it is also read inside a modal dialog.
  const parent = svg.parentNode;
  if (parent instanceof view.HTMLElement || parent instanceof view.ShadowRoot) {
    svg.after(announcer);
  } else page.body.append(announcer);
  bindings.set(svg, cleanup);
  return cleanup;
}
