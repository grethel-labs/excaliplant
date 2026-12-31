/**
 * Let people move the nodes and groups of an inline excaliplant SVG.
 * @module browser/drag
 */

import { createView } from "./drag_view.mjs";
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
import { createVertices } from "./vertices.mjs";

/** @typedef {import("./connect_overlay.mjs").Point} Point */

/**
 * @typedef {object} DragOptions
 * @property {number} [grid] Distance of the grid lines on which the upper left
 *   corner of a moved element snaps, in diagram units. Without it nothing snaps.
 * @property {(id: string, kind: "node" | "group") => boolean} [canMove] Whether
 *   the host lets this node or group move. It is asked for each one now and
 *   after every update, and again when a move starts. Dragging a node that
 *   cannot move moves its group. A call that throws answers no and reports the
 *   error.
 * @property {number} [hold] How long a dropped element waits at its new place
 *   for the `update()` of the host, in milliseconds. 3000 by default. After
 *   that it goes back.
 */

/**
 * The `detail` of an `excaliplant:move` event. Positions are the upper left
 * corner in the coordinates of the drawing, as the `positions` option of
 * `render()` takes them.
 * @typedef {object} MoveDetail
 * @property {string} id The moved node or group.
 * @property {"node" | "group"} kind
 * @property {{ x: number, y: number }} position Where it was dropped.
 * @property {{ x: number, y: number }} previous Where it was before.
 * @property {Record<string, { x: number, y: number }>} positions Everything to
 *   store: the moved element and, for a group, the nodes and groups in it that
 *   already have a position of their own, also those that a collapsed group hides.
 */

/**
 * What a collapsed group hides that has a position: where the corner of the
 * group would be if it were expanded, and the positions by ID.
 * @typedef {{ corner: Point, positions: [string, Point][] }} Hidden
 */

/** @typedef {{ x: number, y: number, parent: string | null, fixed: boolean, hidden: Hidden | null }} Place */

/**
 * A pointer that is down on something movable. A `claimed` touch sends no click,
 * and in a `chord` another mouse button was pressed as well.
 * @typedef {{ id: number, type: string, x: number, y: number, at: Point, target: EventTarget | null, source: string, claimed: boolean, chord: boolean, cancelled: boolean }} Gesture
 */

/**
 * The element that is being moved: where it is shown, and for a pointer where
 * the element was taken.
 * @typedef {{ id: string, name: string, to: Point, grab: Point | null }} Move
 */

/**
 * An element that waits for the host to draw it at `to`. The drawing can have it
 * at one of the places in `past` until then.
 * @typedef {{ to: Point, past: Point[], timer: number }} Pending
 */

/** The property of the SVG with the cleanup of the running binding, which `destroy()` of a mounted diagram calls too. */
const RUNNING = Symbol.for("excaliplant.drag");
/**
 * A property of the SVG while a binding runs. It takes a function, and if a
 * dropped element waits for its update, keeps it to call when none does anymore,
 * and answers `true`.
 */
const WAITING = Symbol.for("excaliplant.drag-waiting");
/** On a claimed pointer press that can still be a click, so that hooks show it. */
const MAY_CLICK = Symbol.for("excaliplant.may-click");
/** The largest coordinate that `render()` accepts. */
const MAX_COORDINATE = 100000;
/** Steps of the arrow keys without a grid, in diagram units, and the factor of Shift. */
const [STEP, LARGE_STEP] = [10, 5];
const DEFAULT_HOLD_MS = 3000;
/** The longest time a timer can wait. */
const MAX_HOLD_MS = 2 ** 31 - 1;
/** Drops of one element in a row, faster than the host draws them. */
const MAX_PAST = 50;
/** @type {Record<string, [number, number]>} */
const ARROWS = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** @param {unknown} options */
function checkOptions(options) {
  const own = ownOptions(options);
  const [grid, canMove, hold] = [own("grid"), own("canMove"), own("hold")];
  if (grid !== undefined && !(Number.isFinite(grid) && grid > 0 && grid <= MAX_COORDINATE)) {
    throw new TypeError(`grid is a number above 0, at most ${MAX_COORDINATE}`);
  }
  if (canMove !== undefined && typeof canMove !== "function") {
    throw new TypeError("canMove is a function");
  }
  if (hold !== undefined && !(Number.isFinite(hold) && hold >= 0 && hold <= MAX_HOLD_MS)) {
    throw new TypeError("hold is a number of milliseconds");
  }
  return {
    grid: /** @type {number | undefined} */ (grid),
    canMove: /** @type {((id: string, kind: string) => unknown) | undefined} */ (canMove),
    hold: /** @type {number} */ (hold ?? DEFAULT_HOLD_MS),
  };
}

/** @param {number} value */
const tidy = (value) =>
  Math.round(Math.max(-MAX_COORDINATE, Math.min(MAX_COORDINATE, value)) * 100) / 100 + 0;

/** @param {unknown} v @returns {v is number} */
const isCoordinate = (v) => typeof v === "number" && Math.abs(v) <= MAX_COORDINATE;

/** @param {Element} el @returns {Hidden | null} */
function readHidden(el) {
  const text = el.getAttribute("data-excaliplant-hidden-positions");
  if (text === null) return null;
  try {
    const [[x, y], list] = JSON.parse(text);
    /** @type {[string, Point][]} */
    const positions = [];
    for (const [id, px, py] of list)
      if (typeof id === "string" && isCoordinate(px) && isCoordinate(py))
        positions.push([id, { x: px, y: py }]);
    return Number.isFinite(x) && Number.isFinite(y) ? { corner: { x, y }, positions } : null;
  } catch {
    return null;
  }
}

/** @param {Point} a @param {Point} b */
const same = (a, b) => Math.abs(a.x - b.x) < 0.005 && Math.abs(a.y - b.y) < 0.005;

/**
 * Let people move the nodes and groups of a graph diagram rendered with
 * `interactive: true`: with mouse, pen or finger, or with the arrow keys and
 * Enter on a focused element. A finished move sends one bubbling, cancelable
 * `excaliplant:move` CustomEvent with `{ id, kind, position, previous, positions }`
 * as `detail` to the SVG. The diagram is not changed: the host stores
 * `positions`, renders with them and updates the diagram. Until then the
 * element stays where it was dropped, at most as long as `hold` says. If a
 * listener calls `preventDefault()`, it goes back at once.
 *
 * The content of a group and the ends of edges follow while something is
 * moved. Escape and a window that loses focus cancel. A click without movement
 * still reaches hooks and links. A second call on the same SVG replaces the
 * first one, and `destroy()` of a mounted diagram ends it.
 *
 * @param {SVGSVGElement} svg
 * @param {DragOptions} [options]
 * @returns {() => void} Cancel a running move and remove everything it added.
 * @throws {TypeError} For an SVG that is not inline, or options of the wrong type.
 * @public
 */
export function enableDrag(svg, options) {
  checkSvg(svg);
  const { grid, canMove, hold } = checkOptions(options);
  // Replacing a binding takes its tab stops away for a moment.
  const before = /** @type {Document | ShadowRoot} */ (svg.getRootNode()).activeElement;
  const held = before && svg.contains(before) ? /** @type {SVGElement} */ (before) : null;
  const heldVisibly = Boolean(held?.matches(":focus-visible"));
  const shared = /** @type {any} */ (svg);
  shared[RUNNING]?.();

  const page = svg.ownerDocument;
  const view = /** @type {Window & typeof globalThis} */ (page.defaultView);
  const nodes = createVertices(svg);
  const { vertices, toDrawing, vertexAt, vertexOf, nameOf } = nodes;
  const display = createView(svg, nodes);
  const tabStops = createTabStops(svg);
  const announcer = createAnnouncer(svg, "data-excaliplant-drag-status");
  /** Where the drawing has each node and group. @type {Map<string, Place>} */
  const places = new Map();
  /** @type {Map<string, string[]>} */
  const children = new Map();
  /** @type {Set<string>} */
  const movable = new Set();
  /** @type {Map<string, Pending>} */
  const pending = new Map();
  /** @type {Gesture | null} */
  let gesture = null;
  /** @type {Move | null} */
  let move = null;
  /** The pointer, while it moves something. @type {Point | null} */
  let pointer = null;
  /** The key that dropped an element is still down. @type {string | null} */
  let dropKey = null;
  let reported = false;
  let stopped = false;
  /** @type {(() => void) | null} */
  let afterDrops = null;

  /** Call what waits for the dropped elements, if none waits anymore. */
  function settle() {
    if (stopped || pending.size || !afterDrops) return;
    const run = afterDrops;
    afterDrops = null;
    run();
  }

  /** @param {string} text */
  function say(text) {
    if (!stopped) announcer.say(text);
  }

  /** @param {string} id */
  function ask(id) {
    if (!places.has(id)) return false;
    if (!canMove) return true;
    try {
      const answer = canMove(id, /** @type {string} */ (vertices.get(id)?.kind));
      if (typeof (/** @type {any} */ (answer)?.then) === "function") {
        /** @type {any} */ (answer).then(
          () => {},
          () => {},
        );
        throw new TypeError("canMove has to answer at once, not with a promise");
      }
      return Boolean(answer);
    } catch (error) {
      if (!reported) reportError(view, error);
      reported = true;
      return false;
    }
  }

  function scan() {
    nodes.scan();
    display.scan();
    places.clear();
    children.clear();
    movable.clear();
    for (const [id, { parts }] of vertices) {
      const el = parts.find((part) => part.hasAttribute("data-excaliplant-position"));
      const [x, y, rest] = (el?.getAttribute("data-excaliplant-position") ?? "")
        .split(" ")
        .map((part) => (part ? Number(part) : NaN));
      if (!el || !Number.isFinite(x) || !Number.isFinite(y) || rest !== undefined) continue;
      const parent = el.getAttribute("data-excaliplant-parent");
      places.set(id, {
        x,
        y,
        parent,
        fixed: el.hasAttribute("data-excaliplant-fixed"),
        hidden: readHidden(el),
      });
      if (parent === null) continue;
      const siblings = children.get(parent);
      if (siblings) siblings.push(id);
      else children.set(parent, [id]);
    }
    for (const id of [...places.keys()]) {
      if (stopped) return;
      if (ask(id)) movable.add(id);
    }
  }

  function invite() {
    for (const [id, vertex] of vertices) {
      if (movable.has(id)) tabStops.offer(vertex, () => nameOf(id));
      if (movableAt(id) === null) continue;
      for (const el of [...vertex.parts, ...vertex.marks])
        if (!isControl(el)) tabStops.add(el, "cursor", "grab");
    }
  }

  /** The element itself, or the nearest group around it that can move. @param {string | null} id */
  function movableAt(id) {
    /** @type {Set<string>} */
    const seen = new Set();
    for (let at = id; at !== null && !seen.has(at); at = places.get(at)?.parent ?? null) {
      if (movable.has(at)) return at;
      seen.add(at);
    }
    return null;
  }

  /** The element and everything in it. @param {string} id @returns {Set<string>} */
  function family(id) {
    const all = new Set([id]);
    for (const at of all) for (const child of children.get(at) ?? []) all.add(child);
    return all;
  }

  /** How far everything is shown away from its place. @returns {Map<string, Point>} */
  function shifts() {
    /** @type {Map<string, Point>} */
    const all = new Map();
    // Ancestors first: what waits in a group that waits has its own place.
    const depth = (/** @type {string} */ id) => {
      let n = 0;
      let at = places.get(id)?.parent ?? null;
      while (at !== null && n < places.size) [at, n] = [places.get(at)?.parent ?? null, n + 1];
      return n;
    };
    for (const id of [...pending.keys()].sort((a, b) => depth(a) - depth(b))) {
      const { to } = /** @type {Pending} */ (pending.get(id));
      const place = places.get(id);
      if (!place) continue;
      const by = { x: to.x - place.x, y: to.y - place.y };
      for (const inside of family(id)) all.set(inside, by);
    }
    const place = move && places.get(move.id);
    if (move && place) {
      const waits = all.get(move.id) ?? { x: 0, y: 0 };
      const by = { x: move.to.x - place.x - waits.x, y: move.to.y - place.y - waits.y };
      for (const inside of family(move.id)) {
        const own = all.get(inside);
        all.set(inside, { x: by.x + (own?.x ?? 0), y: by.y + (own?.y ?? 0) });
      }
    }
    return all;
  }

  /** Where an element is shown now. @param {string} id @param {Map<string, Point>} [by] */
  function shownAt(id, by = shifts()) {
    const place = /** @type {Place} */ (places.get(id));
    const shift = by.get(id);
    return { x: tidy(place.x + (shift?.x ?? 0)), y: tidy(place.y + (shift?.y ?? 0)) };
  }

  function draw() {
    if (stopped) return;
    display.show(shifts(), move && { id: move.id, inside: family(move.id) });
  }

  /** @param {string} id */
  function forget(id) {
    view.clearTimeout(pending.get(id)?.timer);
    pending.delete(id);
  }

  /**
   * Where the drawing can have an element as long as the host has not drawn its
   * last move: at its place, or taken along by a group that waits as well.
   * @param {string} id
   * @returns {Point[]}
   */
  function expected(id) {
    const { x, y, parent } = /** @type {Place} */ (places.get(id));
    /** @type {Set<string>} */
    const seen = new Set();
    for (let at = parent; at !== null && !seen.has(at); at = places.get(at)?.parent ?? null) {
      seen.add(at);
      const group = pending.get(at);
      const from = places.get(at);
      if (group && from) {
        const ways = [group.to, ...group.past];
        return [{ x, y }, ...ways.map((to) => ({ x: x + to.x - from.x, y: y + to.y - from.y }))];
      }
    }
    return [{ x, y }];
  }

  /** @param {string} id @param {Point} to */
  function wait(id, to) {
    const last = pending.get(id);
    const past = [...(last ? [...last.past, last.to] : []), ...expected(id)].slice(0, MAX_PAST);
    forget(id);
    const timer = view.setTimeout(() => {
      pending.delete(id);
      draw();
      settle();
    }, hold);
    pending.set(id, { to, past, timer });
  }

  /** @param {string} id @param {Point | null} grab */
  function begin(id, grab) {
    move = { id, name: nameOf(id), to: shownAt(id), grab };
    if (!grab) return;
    tabStops.add(svg, "cursor", "grabbing");
    const attributeFilter = ["viewBox", "width", "height", "preserveAspectRatio", "style", "class"];
    observer.observe(svg, { attributes: true, attributeFilter });
  }

  /** Release the pointer that is down. It does nothing more. */
  function drop() {
    if (!gesture || gesture.cancelled) return;
    gesture.cancelled = true;
    if (svg.hasPointerCapture(gesture.id)) svg.releasePointerCapture(gesture.id);
  }

  function endMove() {
    move = null;
    pointer = null;
    observer.disconnect();
    if (svg.getAttribute("cursor") === "grabbing") svg.removeAttribute("cursor");
  }

  /** @param {string} [why] */
  function cancel(why = "Move cancelled.") {
    drop();
    if (!move) return;
    endMove();
    draw();
    say(why);
  }

  /** The move is done: tell the host. */
  function finish() {
    if (!move) return;
    const { id, name, to } = move;
    const now = shifts();
    const inside = [...family(id)].filter((other) => other !== id);
    const waiting = new Map(pending);
    endMove();
    const previous = shownAt(id);
    if (same(previous, to)) {
      draw();
      return say(`${name} is where it was.`);
    }
    /** @type {[string, Point][]} */
    const moved = [[id, to]];
    for (const other of inside) {
      if (pending.has(other) || places.get(other)?.fixed) moved.push([other, shownAt(other, now)]);
    }
    for (const other of [id, ...inside]) {
      const { x, y, fixed, hidden } = /** @type {Place} */ (places.get(other));
      if (!hidden) continue;
      // The corner of a group with a position stays there when it is expanded.
      // Any other one moves as far as its node does.
      const own = other === id || waiting.has(other) || fixed;
      const from = own ? hidden.corner : { x, y };
      const at = other === id ? to : shownAt(other, now);
      for (const [name, p] of hidden.positions)
        if (!places.has(name))
          moved.push([name, { x: tidy(p.x + at.x - from.x), y: tidy(p.y + at.y - from.y) }]);
    }
    // Before the listeners run: they may update the diagram at once.
    wait(id, to);
    for (const [other, at] of moved) if (other !== id && pending.has(other)) wait(other, at);
    const mine = new Map(pending);
    draw();
    const done = svg.dispatchEvent(
      new view.CustomEvent("excaliplant:move", {
        bubbles: true,
        cancelable: true,
        detail: /** @type {MoveDetail} */ ({
          id,
          kind: vertices.get(id)?.kind,
          position: { ...to },
          previous,
          positions: Object.fromEntries(moved.map(([other, at]) => [other, { ...at }])),
        }),
      }),
    );
    if (stopped) return;
    if (done) return say(`${name} moved to ${to.x}, ${to.y}.`);
    // Back to where it was, unless a listener has changed that already.
    for (const [other] of moved) {
      if (pending.get(other) !== mine.get(other)) continue;
      const last = waiting.get(other);
      if (last) wait(other, last.to);
      else forget(other);
    }
    draw();
    say(`${name} cannot be moved there.`);
    settle();
  }

  /** @param {Point} to */
  function moveTo(to) {
    if (!move) return;
    const next = { x: tidy(to.x), y: tidy(to.y) };
    if (next.x === move.to.x && next.y === move.to.y && pointer === null) return;
    move.to = next;
    draw();
  }

  /** Put the element under the pointer. */
  function follow() {
    if (!move?.grab || !pointer) return;
    const at = toDrawing(pointer.x, pointer.y);
    if (!at) return;
    const { grab } = move;
    const snap = (/** @type {number} */ value) => (grid ? Math.round(value / grid) * grid : value);
    moveTo({ x: snap(at.x - grab.x), y: snap(at.y - grab.y) });
  }

  /** @param {Gesture} current */
  function startDrag(current) {
    /** @type {string | null} */
    let source = current.source;
    // It is asked again: the answer may have changed since the last update.
    while (source !== null && !(vertices.has(source) && ask(source)))
      source = movableAt(places.get(source)?.parent ?? null);
    if (stopped || gesture !== current) return;
    if (source === null) {
      current.cancelled = true;
      return;
    }
    current.source = source;
    try {
      svg.setPointerCapture(current.id);
    } catch {
      // The pointer is gone already.
    }
    const at = shownAt(source);
    begin(source, { x: current.at.x - at.x, y: current.at.y - at.y });
    say(`Moving ${move?.name}. Press Escape to cancel.`);
  }

  /** @param {PointerEvent} event */
  function pointerdown(event) {
    if (!event.isPrimary || event.button !== 0 || event.defaultPrevented || modified(event)) return;
    if (isControl(event.composedPath()[0])) return;
    if (gesture && gesture.type !== event.pointerType && !gesture.cancelled) return;
    if (move) cancel();
    gesture = null;
    const now = shifts();
    const source = movableAt(vertexAt(event.clientX, event.clientY, (id) => now.get(id)));
    const at = toDrawing(event.clientX, event.clientY);
    if (source === null || !at) return;
    gesture = {
      id: event.pointerId,
      type: event.pointerType,
      x: event.clientX,
      y: event.clientY,
      at: { x: at.x, y: at.y },
      target: event.composedPath()[0] ?? null,
      source,
      claimed: false,
      chord: false,
      cancelled: false,
    };
    // No text selection, no dragging of links, no panning by the host.
    event.preventDefault();
    /** @type {any} */ (event)[MAY_CLICK] = true;
  }

  /** @param {Gesture} current @param {PointerEvent} event */
  const isFar = (current, event) =>
    Math.hypot(event.clientX - current.x, event.clientY - current.y) >
    (THRESHOLD[current.type] ?? 5);

  /** @param {Gesture} current @param {PointerEvent} event */
  function advance(current, event) {
    if (!move && isFar(current, event)) {
      swallowClick(view, current);
      startDrag(current);
    }
    if (stopped || !move || current.cancelled) return;
    pointer = { x: event.clientX, y: event.clientY };
    follow();
  }

  /** @param {PointerEvent} event */
  function pointermove(event) {
    if (!gesture || event.pointerId !== gesture.id || gesture.cancelled) return;
    const button = mainButton(gesture, event);
    if (button === "released") return pointerup(event);
    if (button === "lost") {
      cancel();
      gesture = null;
      return;
    }
    advance(gesture, event);
  }

  /** @param {PointerEvent} event */
  function pointerup(event) {
    const current = gesture;
    if (!current || event.pointerId !== current.id || event.button !== 0) return;
    if (!current.cancelled) advance(current, event);
    if (stopped) return;
    gesture = null;
    if (svg.hasPointerCapture(current.id)) svg.releasePointerCapture(current.id);
    if (current.cancelled) return;
    if (!svg.isConnected) return endMove();
    if (move) finish();
    else if (current.claimed) tap(current);
  }

  /** A claimed touch without movement sends no click, so it gets one. @param {Gesture} current */
  function tap({ target, x, y }) {
    if (!(target instanceof view.Element) || !target.isConnected) return;
    target.dispatchEvent(
      new view.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        composed: true,
        view,
        detail: 1,
        clientX: x,
        clientY: y,
      }),
    );
  }

  /** @param {PointerEvent} event */
  function pointercancel(event) {
    if (!gesture || event.pointerId !== gesture.id) return;
    cancel();
    gesture = null;
  }

  /** @param {PointerEvent} event */
  function lostcapture(event) {
    // Touch also reports the capture that moves from a primitive to the SVG.
    if (event.target !== svg || !gesture || !move || event.pointerId !== gesture.id) return;
    // After a release the gesture is gone already.
    if (!gesture.cancelled && !isStillDown(gesture, event)) cancel();
  }

  /**
   * Browsers ignore `touch-action` on the parts of an SVG, so the gesture is
   * claimed here: a touch that starts on something movable does not scroll.
   * @param {TouchEvent} event
   */
  function touchstart(event) {
    if (event.touches.length === 1 && event.cancelable && gesture?.type === "touch") {
      event.preventDefault();
      gesture.claimed = true;
    }
  }

  /** A right click during a drag opens no menu, which would end the drag. @param {Event} event */
  function contextmenu(event) {
    if (move?.grab) event.preventDefault();
  }

  /** The browser starts to select text or to drag a link. @param {Event} event */
  function keepStill(event) {
    if (gesture && !gesture.cancelled) event.preventDefault();
  }

  /** @param {KeyboardEvent} event */
  function keydown(event) {
    const id = vertexOf(event.target);
    if (id === null || event.defaultPrevented || isControl(event.target)) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const moving = move !== null && move.grab === null && move.id === id;
    const arrow = Object.hasOwn(ARROWS, event.key) ? ARROWS[event.key] : null;
    if (arrow) {
      if (!movable.has(id) || (gesture && !gesture.cancelled)) return;
      // The page does not scroll.
      event.preventDefault();
      event.stopPropagation();
      if (!moving) {
        if (!ask(id) || stopped) return;
        cancel();
        begin(id, null);
      }
      const { to, name } = /** @type {Move} */ (move);
      const factor = event.shiftKey ? LARGE_STEP : 1;
      const step = (/** @type {number} */ value, /** @type {number} */ way) => {
        if (!way || !grid) return value + way * STEP * factor;
        // To the next grid line, and with Shift some lines further.
        const line = way > 0 ? Math.floor(value / grid + 1e-6) : Math.ceil(value / grid - 1e-6);
        return (line + way * factor) * grid;
      };
      moveTo({ x: step(to.x, arrow[0]), y: step(to.y, arrow[1]) });
      const at = /** @type {Move} */ (move).to;
      say(`${name} at ${at.x}, ${at.y}. Enter drops it, Escape cancels.`);
      return;
    }
    if (!moving || event.shiftKey || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    event.stopPropagation();
    dropKey = event.key;
    if (!event.repeat) finish();
  }

  /** The key that dropped an element does not press a hook. @param {KeyboardEvent} event */
  function keyup(event) {
    if (dropKey === null || event.key !== dropKey) return;
    dropKey = null;
    event.preventDefault();
    event.stopPropagation();
  }

  /** @param {KeyboardEvent} event */
  function windowKeydown(event) {
    const pressing = gesture !== null && !gesture.cancelled;
    if (event.key !== "Escape" || (!move && !pressing)) return;
    // A dialog around the diagram stays open.
    event.preventDefault();
    if (gesture && !move && pressing) swallowClick(view, gesture);
    cancel();
  }

  function focusout() {
    if (!move || move.grab) return;
    // An update takes the focus away for a moment only.
    view.setTimeout(() => {
      if (stopped || !move || move.grab) return;
      const root = /** @type {Document | ShadowRoot} */ (svg.getRootNode());
      if (vertexOf(root.activeElement) !== move.id || isControl(root.activeElement)) cancel();
    });
  }

  function blur() {
    cancel();
  }

  // A host that zooms or pans during a drag sends no event for it.
  const observer = new view.MutationObserver(follow);

  /** Follow an update of a mounted diagram. */
  function refresh() {
    if (stopped) return;
    scan();
    if (stopped) return;
    for (const [id, { to, past }] of pending) {
      const place = places.get(id);
      // An update that was on its way before the drop is not the answer yet.
      if (!place || same(place, to) || !past.some((at) => same(place, at))) forget(id);
    }
    invite();
    if (move && !movable.has(move.id)) {
      cancel(
        `Move cancelled: ${move.name} ${places.has(move.id) ? "cannot be moved" : "is gone"}.`,
      );
    } else if (gesture && !vertices.has(gesture.source)) drop();
    if (move) {
      if (move.grab) tabStops.add(svg, "cursor", "grabbing");
      follow();
    }
    draw();
    settle();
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
    [svg, "lostpointercapture", lostcapture],
    [svg, "touchstart", touchstart, { passive: false }],
    [svg, "dragstart", keepStill, true],
    // Capture: before hooks and links.
    [svg, "keydown", keydown, true],
    [svg, "keyup", keyup, true],
    // Not on the SVG: Chrome makes an SVG element with a focus listener a tab stop.
    [focusRoot, "focusout", focusout],
    [svg, "excaliplant:update", beforeRefresh, true],
    [svg, "excaliplant:update", refresh],
    [page, "selectstart", keepStill, true],
    [view, "pointermove", pointermove, true],
    [view, "pointerup", pointerup, true],
    [view, "pointercancel", pointercancel, true],
    [view, "scroll", follow, true],
    [view, "contextmenu", contextmenu, true],
    [view, "keydown", windowKeydown, true],
    // Not in the capture phase: only the window itself, not elements that blur.
    [view, "blur", blur],
  ];

  function cleanup() {
    if (stopped) return;
    drop();
    for (const id of [...pending.keys()]) forget(id);
    endMove();
    draw();
    stopped = true;
    gesture = null;
    for (const [target, type, listener, how] of listeners) {
      target.removeEventListener(type, listener, how);
    }
    tabStops.remove(true);
    announcer.remove();
    if (shared[RUNNING] !== cleanup) return;
    delete shared[RUNNING];
    delete shared[WAITING];
  }

  shared[RUNNING] = cleanup;
  shared[WAITING] = (/** @type {() => void} */ run) => {
    if (!pending.size) return false;
    afterDrops = run;
    return true;
  };
  scan();
  // canMove is host code: it can end this already.
  if (stopped) return cleanup;
  invite();
  for (const [target, type, listener, how] of listeners) {
    target.addEventListener(type, listener, how);
  }
  announcer.place();
  // Focus that a replaced binding lost.
  if (held?.isConnected && /** @type {any} */ (root).activeElement !== held) {
    held.focus(/** @type {FocusOptions} */ ({ preventScroll: true, focusVisible: heldVisibly }));
  }
  return cleanup;
}
