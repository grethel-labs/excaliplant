/**
 * Let people connect two nodes or groups of an inline excaliplant SVG, by
 * dragging from one to the other or by choosing the first and then the second.
 * @module browser/connect
 */

import { frame, make, preview } from "./connect_overlay.mjs";
import {
  THRESHOLD,
  checkSvg,
  createAnnouncer,
  createTabStops,
  isControl,
  isStillDown,
  mainButton,
  modified,
  ownOptions,
  reportError,
  swallowClick,
} from "./gestures.mjs";
import { readThemeColors } from "./theme_colors.mjs";
import { createVertices } from "./vertices.mjs";

/**
 * @typedef {object} ConnectOptions
 * @property {(from: string, to: string) => boolean} [canConnect] Whether the
 *   host allows this pair, asked with node or group IDs. It marks the possible
 *   targets and is asked again right before the event. A call that throws or
 *   returns a promise refuses the pair and reports the error.
 * @property {boolean} [allowSelf] Allow connecting a node or group with itself.
 *   Off by default.
 */

/**
 * A pointer that is down. `source` is the node or group under it, `picked` the
 * start that was chosen before. A `claimed` touch sends no click,
 * and in a `chord` another mouse button was pressed as well.
 * @typedef {{ id: number, type: string, x: number, y: number, source: string | null, picked: string | null, moved: boolean, dragging: boolean, cancelled: boolean, claimed: boolean, chord: boolean }} Gesture
 */

/** The property of the SVG with the cleanup of the running binding, which `destroy()` of a mounted diagram calls too. */
const RUNNING = Symbol.for("excaliplant.connect");

/** @param {unknown} options */
function checkOptions(options) {
  const own = ownOptions(options);
  const canConnect = /** @type {((from: string, to: string) => unknown) | undefined} */ (
    own("canConnect")
  );
  if (canConnect !== undefined && typeof canConnect !== "function") {
    throw new TypeError("canConnect is a function");
  }
  return { canConnect, allowSelf: own("allowSelf") === true };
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
 * same SVG replaces the first one, and `destroy()` of a mounted diagram ends
 * it.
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
  // Replacing a binding takes its tab stops away for a moment.
  const before = /** @type {Document | ShadowRoot} */ (svg.getRootNode()).activeElement;
  const held = before && svg.contains(before) ? /** @type {SVGElement} */ (before) : null;
  const heldVisibly = Boolean(held?.matches(":focus-visible"));
  const shared = /** @type {any} */ (svg);
  shared[RUNNING]?.();

  const page = svg.ownerDocument;
  const view = /** @type {Window & typeof globalThis} */ (page.defaultView);
  const nodes = createVertices(svg);
  const { vertices, outlineOf, toDrawing, vertexAt, vertexOf, nameOf } = nodes;
  const tabStops = createTabStops(svg);
  const announcer = createAnnouncer(svg, "data-excaliplant-connect-status");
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
  /** The pointer was used last: focus does not supply a target then. */
  let pointerLeads = false;
  /** The node or group that had focus last. @type {string | null} */
  let lastFocus = null;
  /** @type {Gesture | null} */
  let gesture = null;
  /** The element on which Space was pressed. @type {EventTarget | null} */
  let space = null;
  /** @type {SVGGElement | null} */
  let layer = null;
  /** The part of the layer that follows the pointer and the focus. @type {SVGGElement | null} */
  let moving = null;
  let stopped = false;

  /** @param {string} text */
  function say(text) {
    if (!stopped) announcer.say(text);
  }

  function makeFocusable() {
    for (const [id, vertex] of vertices) tabStops.offer(vertex, () => nameOf(id));
  }

  /** @param {unknown} error */
  function report(error) {
    if (!reported) reportError(view, error);
    reported = true;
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
    const toName = nameOf(to);
    const yes = (from !== to || allowSelf) && ask(from, to);
    // canConnect is host code: it can stop this, or update the diagram.
    if (stopped || picked !== from) return;
    if (!vertices.has(to)) return say(`${toName} is gone.`);
    if (!yes) return refuse(from, to);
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

  /**
   * Draw a frame into a group, if the node or group has a box.
   * @param {Element} into
   * @param {import("./connect_overlay.mjs").Mark} mark
   * @param {string} id
   */
  function mark(into, mark, id) {
    const box = outlineOf(id);
    if (box) into.append(frame(page, mark, id, box, readThemeColors(svg)));
  }

  /**
   * Draw everything that belongs to the current state: the frames of the start
   * and the possible targets, and above them what follows the pointer and focus.
   */
  function draw() {
    layer?.remove();
    layer = null;
    moving = null;
    const { scene } = nodes;
    if (stopped || !scene || (picked === null && focused === null)) return;
    layer = /** @type {SVGGElement} */ (
      make(page, "g", {
        "data-excaliplant-connect-layer": "",
        "pointer-events": "none",
        "aria-hidden": "true",
      })
    );
    const transform = scene.getAttribute("transform");
    if (transform) layer.setAttribute("transform", transform);
    if (picked !== null) {
      for (const [id, yes] of allowed) if (yes) mark(layer, "valid", id);
      mark(layer, "source", picked);
    }
    moving = /** @type {SVGGElement} */ (make(page, "g"));
    layer.append(moving);
    drawMoving();
    svg.append(layer);
  }

  /** The focus, the current target and the preview line. */
  function drawMoving() {
    if (!moving) return;
    moving.replaceChildren();
    if (focused !== null) mark(moving, "focus", focused);
    if (picked === null) return;
    const current = hovered ?? (pointerLeads ? null : focused);
    const target =
      current !== null && (current !== picked || allowSelf) && vertices.has(current)
        ? current
        : null;
    if (target !== null) mark(moving, allowed.get(target) ? "target" : "refused", target);
    const from = outlineOf(picked);
    if (!from) return;
    const line = preview(
      page,
      {
        from,
        to: outlineOf(target),
        point: pointer && toDrawing(pointer.x, pointer.y),
        self: target === picked,
        state: target === null ? "free" : allowed.get(target) ? "valid" : "refused",
      },
      readThemeColors(svg),
    );
    if (line) moving.append(line);
  }

  /** The pointer or the focus moved: the frames of the targets stay. */
  function redraw() {
    if (moving?.isConnected && (picked !== null || focused !== null)) drawMoving();
    else draw();
  }

  /** @param {number} x @param {number} y */
  function follow(x, y) {
    const over = vertexAt(x, y);
    pointer = { x, y };
    pointerLeads = true;
    hovered = over;
    redraw();
  }

  function followKeyboard() {
    pointerLeads = false;
    pointer = null;
    hovered = null;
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
    pointerLeads = true;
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
      claimed: false,
      chord: false,
    };
    if (source === null) return;
    // No text selection, no dragging of links, no press of a hook.
    event.preventDefault();
    swallowClick(view, gesture);
  }

  /** @param {Gesture} current @param {PointerEvent} event */
  const distance = (current, event) =>
    Math.hypot(event.clientX - current.x, event.clientY - current.y);

  /** The pointer that is down moves. @param {PointerEvent} event */
  function pointermove(event) {
    if (!gesture || event.pointerId !== gesture.id || gesture.cancelled) return;
    const button = mainButton(gesture, event);
    if (button === "released" && gesture.dragging) return pointerup(event);
    // Two buttons without a movement are no click.
    if (button !== "down") {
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
    redraw();
  }

  /** @param {PointerEvent} event */
  function pointerup(event) {
    const current = gesture;
    if (!current || event.pointerId !== current.id || event.button !== 0) return;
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
    // A finger leaves no pointer behind for the preview to follow.
    pointer = current.type === "touch" ? null : { x: event.clientX, y: event.clientY };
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
    if (!gesture.cancelled && !isStillDown(gesture, event)) cancel();
  }

  /** A right click during a drag opens no menu, which would end it. @param {Event} event */
  function contextmenu(event) {
    if (gesture?.dragging && !gesture.cancelled) event.preventDefault();
  }

  /**
   * Browsers ignore `touch-action` on the parts of an SVG, so the gesture is
   * claimed here: a touch that starts on a node or group does not scroll.
   * @param {TouchEvent} event
   */
  function touchstart(event) {
    if (event.touches.length === 1 && event.cancelable && gesture?.source != null) {
      event.preventDefault();
      gesture.claimed = true;
    }
  }

  /**
   * The clicks of pointer gestures never arrive here: this one is from a screen
   * reader or a script.
   * @param {MouseEvent} event
   */
  function click(event) {
    const id = vertexOf(event.target);
    if (id === null || event.button !== 0 || event.defaultPrevented || modified(event)) return;
    event.preventDefault();
    event.stopPropagation();
    followKeyboard();
    choose(id);
  }

  /** @param {KeyboardEvent} event */
  function keydown(event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    const id = vertexOf(event.target);
    if (id === null || event.defaultPrevented || modified(event)) return;
    event.preventDefault();
    event.stopPropagation();
    followKeyboard();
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
  function windowKeydown(event) {
    if (event.key === "Tab") pointerLeads = false;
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
    if (id === null || isControl(target) || !target.matches(":focus-visible")) return focusout();
    focused = id;
    // Focus that comes back after an update is no action of the keyboard.
    if (id !== lastFocus) {
      lastFocus = id;
      followKeyboard();
      if (picked !== null && id !== picked && allowed.get(id) === false) {
        say(`${nameOf(id)}: not a possible target.`);
      }
    }
    redraw();
  }

  function focusout() {
    if (focused === null) return;
    focused = null;
    redraw();
  }

  /** Follow an update of a mounted diagram. */
  function refresh() {
    if (stopped) return;
    nodes.scan();
    makeFocusable();
    const root = /** @type {Document | ShadowRoot} */ (svg.getRootNode());
    const active = /** @type {Element | null} */ (root.activeElement);
    focused = active?.matches(":focus-visible") && !isControl(active) ? vertexOf(active) : null;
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
    tabStops.remove();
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
    [view, "contextmenu", contextmenu, true],
    [view, "keydown", windowKeydown, true],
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
    tabStops.remove(true);
    layer?.remove();
    layer = null;
    moving = null;
    announcer.remove();
    if (shared[RUNNING] === cleanup) delete shared[RUNNING];
  }

  nodes.scan();
  makeFocusable();
  for (const [target, type, listener, how] of listeners) {
    target.addEventListener(type, listener, how);
  }
  announcer.place();
  shared[RUNNING] = cleanup;
  // Focus that a replaced binding lost, or that was on a node already.
  if (held?.isConnected && /** @type {any} */ (root).activeElement !== held) {
    held.focus(/** @type {FocusOptions} */ ({ preventScroll: true, focusVisible: heldVisibly }));
  }
  const active = /** @type {any} */ (root).activeElement;
  if (focused === null && active?.matches(":focus-visible") && !isControl(active)) {
    focused = vertexOf(active);
    lastFocus = focused;
    draw();
  }
  return cleanup;
}
