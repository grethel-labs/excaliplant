/**
 * Bind declarative hooks on an inline excaliplant SVG.
 * @module browser/hooks
 */

const PART = "g[data-excaliplant-hook][data-excaliplant-element-id]";
const VARIANT = "g[data-excaliplant-variant]";
const HOOK_NAME = /^(?:[A-Za-z_][A-Za-z0-9_-]{0,63}|@line:[0-9]{1,15}:[0-9]{1,15})$/;
const bindings = new WeakMap();
/**
 * Where a binding says how another feature gives up an attribute that the
 * binding keeps now. A property of the SVG, so that this file stays on its own.
 */
const HAND_OVER = Symbol.for("excaliplant.hand-over");
/** On a pointer press that a feature has claimed but that can still be a click. */
const MAY_CLICK = Symbol.for("excaliplant.may-click");

/** A status symbol or badge says nothing about the name of its node or what to focus. @param {Element} element */
const isMark = (element) => element.hasAttribute("data-excaliplant-mark");

/** @typedef {"base" | "hover" | "click"} State */
/** @typedef {{ id: string | undefined, classes: string[], type: "hover" | "click", active: boolean, elementId: string, sourceElementId?: string, clickMode?: "button" }} HookEventDetail */
/** @typedef {{ id: string | undefined, classes: string[], hovered: Element | null, selected: boolean, pressed: number, button: boolean, state: State, parts: Part[], representative: Part | null, parent: string | null, clickFromChildren: boolean }} Hook */
/** @typedef {{ hook: Hook, element: Element, id: string, variants: Map<string, Element>, link: Element | null }} Part */

/** @param {SVGSVGElement} svg */
function svgView(svg) {
  const view = svg?.ownerDocument.defaultView;
  if (svg?.localName !== "svg" || svg.namespaceURI !== "http://www.w3.org/2000/svg" || !view) {
    throw new TypeError("Expected an inline SVG element");
  }
  return view;
}

/**
 * Subscribe to an author hook ID (`#id`) or class (`.class`) on a bound SVG.
 * @param {SVGSVGElement} svg
 * @param {string} selector A single ID or class selector.
 * @param {(event: CustomEvent<HookEventDetail>) => void} listener
 * @returns {() => void} Remove this subscription.
 * @public
 */
export function onHook(svg, selector, listener) {
  const view = svgView(svg);
  if (
    typeof selector !== "string" ||
    !/^[#.][A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(selector) ||
    selector !== selector.trim()
  ) {
    throw new TypeError("Expected a single hook ID or class selector");
  }
  if (typeof listener !== "function") throw new TypeError("Expected a hook event listener");
  const token = selector.slice(1);
  /** @param {CustomEvent<HookEventDetail>} event */
  function notify(event) {
    if (!(event.target instanceof view.Element) || event.target.closest("svg") !== svg) return;
    const { detail } = event;
    if (selector[0] === "#") {
      if (detail?.id === token) listener(event);
    } else if (Array.isArray(detail?.classes) && detail.classes.includes(token)) listener(event);
  }
  svg.addEventListener("excaliplant:hook", notify);
  return () => svg.removeEventListener("excaliplant:hook", notify);
}

/**
 * Enable pointer and keyboard hooks on an inline SVG rendered with
 * `{ interactive: true }`. Each interaction dispatches a bubbling
 * `excaliplant:hook` CustomEvent with a {@link HookEventDetail} payload.
 * Toggle selection and button presses take visual precedence over hover.
 * A click forwarded to an enclosing hook includes the original primitive's
 * ID as `sourceElementId`.
 *
 * The binding follows an `excaliplant:update` event on the SVG. Selection,
 * hover and focus stay with hooks that still exist: a hook with an ID is
 * recognized by the ID, others by their primitives.
 *
 * @param {SVGSVGElement} svg
 * @returns {() => void} Remove the listeners and restore the default visuals.
 * @public
 */
export function bindHooks(svg) {
  const view = svgView(svg);
  const existing = bindings.get(svg);
  if (existing) return existing;

  /** @type {Map<string, Hook>} */
  let hooks = new Map();
  /** @type {Map<Element, Part>} */
  let parts = new Map();
  /** @type {Map<EventTarget, Part>} */
  let controls = new Map();
  /** @type {Map<number | string, Hook[]>} */
  const presses = new Map();
  /** Attributes set on controls, with the value to restore. @type {Map<Element, Map<string, { value: string, original: string | null }>>} */
  const attributes = new Map();
  let hasButtons = false;

  /**
   * Read the hooks from the SVG and keep the state of those known before.
   * @returns {Set<Hook>} Hooks that are gone.
   */
  function collect() {
    /** @type {Map<string, { element: Element, id: string, variants: Map<string, Element> }[]>} */
    const found = new Map();
    for (const element of svg.querySelectorAll(PART)) {
      if (element.closest("svg") !== svg) continue;
      const name = element.getAttribute("data-excaliplant-hook");
      const id = element.getAttribute("data-excaliplant-element-id");
      const variants = new Map(
        Array.from(element.querySelectorAll(VARIANT), (variant) => [
          variant.getAttribute("data-excaliplant-variant"),
          variant,
        ]),
      );
      if (!name || !id || !variants.has("base")) continue;
      if (!found.has(name)) found.set(name, []);
      found.get(name).push({ element, id, variants });
    }

    const previousParts = parts;
    /** Hooks whose state is still to be taken over. @type {Set<Hook>} */
    const known = new Set(hooks.values());
    const knownById = new Map([...known].filter(({ id }) => id).map((hook) => [hook.id, hook]));
    hooks = new Map();
    parts = new Map();
    controls = new Map();
    for (const [name, primitives] of found) {
      const [{ element }] = primitives;
      const id = element.getAttribute("data-excaliplant-hook-id") ?? undefined;
      const parent = element.getAttribute("data-excaliplant-hook-parent");
      const button = element.getAttribute("data-excaliplant-click-mode") === "button";
      const candidates = id
        ? [knownById.get(id)]
        : primitives
            .map((primitive) => previousParts.get(primitive.element)?.hook)
            .filter((candidate) => !candidate?.id);
      const hook = candidates.find((candidate) => known.has(candidate)) ?? {
        id,
        classes: [],
        hovered: null,
        selected: false,
        pressed: 0,
        button,
        state: "base",
        parts: [],
        representative: null,
        parent: null,
        clickFromChildren: false,
      };
      known.delete(hook);
      hook.classes = element.getAttribute("data-excaliplant-hook-classes")?.split(" ") ?? [];
      hook.selected &&= !button;
      hook.button = button;
      hook.parent = parent && HOOK_NAME.test(parent) && parent === parent.trim() ? parent : null;
      hook.clickFromChildren =
        element.getAttribute("data-excaliplant-click-from-children") === "true";
      hook.parts = primitives.map((primitive) => ({
        hook,
        ...primitive,
        link: primitive.element.querySelector(":scope > a[href]"),
      }));
      for (const part of hook.parts) parts.set(part.element, part);
      hooks.set(name, hook);
    }

    hasButtons = [...hooks.values()].some((hook) => hook.button);
    /** @type {Map<Element, Map<string, string>>} */
    const wanted = new Map();
    for (const hook of hooks.values()) {
      const linked = hook.parts.filter((part) => part.link);
      const named = hook.parts.filter((part) => !isMark(part.element));
      const candidates = linked.length ? linked : named.length ? named : hook.parts;
      // Focus is on the previous control, so keep it when it is still suitable.
      const part =
        candidates.find(({ element }) => element === hook.representative?.element) ?? candidates[0];
      const control = part.link ?? part.element;
      hook.representative = part;
      controls.set(control, part);
      let label = "";
      for (const sibling of hook.parts) {
        if (isMark(sibling.element)) continue;
        label = sibling.variants.get("base").textContent.trim();
        if (label) break;
      }
      const values = new Map([
        ["tabindex", "0"],
        ["aria-label", label || hook.id || hook.classes.join(" ")],
      ]);
      if (!part.link) {
        values.set("role", "button");
        if (!hook.button) values.set("aria-pressed", String(hook.selected));
      }
      wanted.set(control, values);
      for (const sibling of hook.parts) {
        if (sibling.link && sibling !== part)
          wanted.set(sibling.link, new Map([["tabindex", "-1"]]));
      }
    }
    setAttributes(wanted);
    // Their nodes can belong to other hooks now.
    for (const hook of known) hook.parts = [];
    return known;
  }

  /** Set these attributes on controls and restore all others. @param {Map<Element, Map<string, string>>} wanted */
  function setAttributes(wanted) {
    for (const [el, current] of attributes) {
      for (const [key, { original }] of current) {
        if (wanted.get(el)?.has(key)) continue;
        current.delete(key);
        if (original === null) el.removeAttribute(key);
        else el.setAttribute(key, original);
      }
      if (!current.size) attributes.delete(el);
    }
    for (const [el, values] of wanted) {
      if (!attributes.has(el)) attributes.set(el, new Map());
      const current = attributes.get(el);
      for (const [key, value] of values) {
        const { value: last, original } = current.get(key) ?? { original: el.getAttribute(key) };
        if (last === value) continue;
        current.set(key, { value, original });
        el.setAttribute(key, value);
      }
    }
  }

  /** @param {Hook} hook @param {State} state */
  function show(hook, state) {
    hook.state = state;
    for (const { variants } of hook.parts) {
      const visible = variants.get(state) ?? variants.get("base");
      for (const variant of variants.values()) {
        if (variant.hasAttribute("display") !== (variant === visible)) continue;
        if (variant === visible) variant.removeAttribute("display");
        else variant.setAttribute("display", "none");
      }
    }
  }

  /** @param {Hook} hook */
  function updateAppearance(hook) {
    const state = hook.selected || hook.pressed ? "click" : hook.hovered ? "hover" : "base";
    if (state !== hook.state) show(hook, state);
  }

  /**
   * @param {Part} part
   * @param {HookEventDetail["type"]} type
   * @param {boolean} active
   * @param {string} [sourceElementId] Original primitive ID for a forwarded click.
   */
  function publish({ hook, element, id }, type, active, sourceElementId) {
    const target = svg.contains(element) ? element : svg;
    updateAppearance(hook);
    const control = hook.representative.link ?? hook.representative.element;
    const pressed = attributes.get(control)?.get("aria-pressed");
    if (type === "click" && pressed) {
      pressed.value = String(active);
      control.setAttribute("aria-pressed", pressed.value);
    }
    target.dispatchEvent(
      new view.CustomEvent("excaliplant:hook", {
        bubbles: true,
        detail: {
          id: hook.id,
          classes: [...hook.classes],
          type,
          active,
          elementId: id,
          ...(sourceElementId !== undefined ? { sourceElementId } : {}),
          ...(type === "click" && hook.button && { clickMode: "button" }),
        },
      }),
    );
  }

  /** @param {EventTarget | null} target */
  function findPart(target) {
    if (!(target instanceof view.Element) || target.closest("svg") !== svg) return;
    return parts.get(target.closest(PART));
  }

  /** @param {PointerEvent} event */
  function hover(event) {
    if (event.pointerType === "touch") return;
    const part = findPart(event.target);
    if (!part) return;
    const { hook } = part;
    const active = event.type === "pointerover";
    if (active && hook.hovered) hook.hovered = part.element;
    if (findPart(event.relatedTarget)?.hook === hook || Boolean(hook.hovered) === active) return;
    hook.hovered = active ? part.element : null;
    publish(part, "hover", active);
  }

  /** @param {Part} part @param {(recipient: Part, sourceElementId?: string) => void} visit */
  function visitClickRecipients(part, visit) {
    const wasConnected = svg.isConnected;
    visit(part);
    let parent = hooks.get(part.hook.parent);
    if (!parent) return;
    const visited = new Set([part.hook]);
    while (
      parent &&
      bindings.get(svg) === cleanup &&
      (!wasConnected || svg.isConnected) &&
      !visited.has(parent)
    ) {
      const representative = parent.representative;
      if (representative.element.closest("svg") !== svg) break;
      visited.add(parent);
      if (parent.clickFromChildren) visit(representative, part.id);
      parent = hooks.get(parent.parent);
    }
  }

  /** @param {Part} part */
  function activate(part) {
    visitClickRecipients(part, (recipient, sourceElementId) => {
      const { hook } = recipient;
      if (!hook.button) hook.selected = !hook.selected;
      publish(recipient, "click", hook.button || hook.selected, sourceElementId);
    });
  }

  /** @param {number | string} input @param {Part} part */
  function press(input, part) {
    if (presses.has(input)) return;
    /** @type {Hook[]} */
    const recipients = [];
    visitClickRecipients(part, ({ hook }) => {
      if (!hook.button) return;
      recipients.push(hook);
      hook.pressed++;
      updateAppearance(hook);
    });
    if (recipients.length) presses.set(input, recipients);
  }

  /** @param {number | string} input */
  function release(input) {
    const recipients = presses.get(input);
    if (!recipients) return;
    presses.delete(input);
    for (const hook of recipients) {
      hook.pressed--;
      updateAppearance(hook);
    }
  }

  /** @param {PointerEvent} event */
  function pointerdown(event) {
    if (event.button !== 0) return;
    if (event.defaultPrevented && !(/** @type {any} */ (event)[MAY_CLICK])) return;
    const part = findPart(event.target);
    if (part) press(event.pointerId, part);
  }

  /** @param {PointerEvent} event */
  function releasePointer(event) {
    release(event.pointerId);
  }

  function releaseAll() {
    for (const input of presses.keys()) release(input);
  }

  /** @param {FocusEvent} event */
  function focusout(event) {
    if (!controls.has(event.target)) return;
    release("Enter");
    release(" ");
  }

  /** @param {MouseEvent} event */
  function click(event) {
    const part = findPart(event.target);
    if (part) activate(part);
  }

  /** @param {KeyboardEvent} event */
  function keydown(event) {
    const part = controls.get(event.target);
    if (!part || event.defaultPrevented) return;
    if (hasButtons && !event.repeat && (event.key === "Enter" || event.key === " "))
      press(event.key, part);
    if (event.key === " ") event.preventDefault();
    if (event.key === "Enter") {
      if (event.repeat || !part.link) event.preventDefault();
      if (!event.repeat && !part.link) activate(part);
    }
  }

  /** @param {KeyboardEvent} event */
  function keyup(event) {
    const part = controls.get(event.target);
    const wasPressed = presses.has(event.key);
    release(event.key);
    if (!part || event.defaultPrevented || event.key !== " ") return;
    event.preventDefault();
    if (part.hook.button && !wasPressed) return;
    if (part.link)
      part.link.dispatchEvent(new view.MouseEvent("click", { bubbles: true, cancelable: true }));
    else activate(part);
  }

  let listeningForButtons = false;
  // Not on the SVG: Chrome makes an SVG element with a focus listener a tab stop.
  const root = svg.getRootNode?.();
  const focusRoot = view.ShadowRoot && root instanceof view.ShadowRoot ? root : svg.ownerDocument;
  /** Presses matter only while there are buttons. */
  function listenForButtons() {
    if (listeningForButtons === hasButtons) return;
    listeningForButtons = hasButtons;
    const method = hasButtons ? "addEventListener" : "removeEventListener";
    svg[method]("pointerdown", pointerdown);
    focusRoot[method]("focusout", focusout);
    view[method]("pointerup", releasePointer, true);
    view[method]("pointercancel", releasePointer, true);
    view[method]("blur", releaseAll);
    if (!hasButtons) releaseAll();
  }

  function update() {
    const gone = collect();
    listenForButtons();
    for (const hook of hooks.values()) {
      updateAppearance(hook);
      // New primitives of a hook start with their base variant.
      show(hook, hook.state);
    }
    // No pointerout comes from a primitive that is gone or has another hook now.
    const left = [...hooks.values(), ...gone].filter(
      (hook) => hook.hovered && parts.get(hook.hovered)?.hook !== hook,
    );
    const now = left.map((hook) => parts.get(hook.hovered));
    for (const hook of left) hook.hovered = null;
    const entered = now.filter((part) => part && !part.hook.hovered);
    for (const part of entered) part.hook.hovered = part.element;
    for (const hook of left) publish(hook.representative, "hover", false);
    for (const part of entered) publish(part, "hover", true);
  }

  collect();
  listenForButtons();
  svg.addEventListener("pointerover", hover);
  svg.addEventListener("pointerout", hover);
  svg.addEventListener("click", click);
  svg.addEventListener("keydown", keydown);
  svg.addEventListener("keyup", keyup);
  svg.addEventListener("excaliplant:update", update);

  function cleanup() {
    if (bindings.get(svg) !== cleanup) return;
    bindings.delete(svg);
    svg.removeEventListener("pointerover", hover);
    svg.removeEventListener("pointerout", hover);
    svg.removeEventListener("click", click);
    svg.removeEventListener("keydown", keydown);
    svg.removeEventListener("keyup", keyup);
    svg.removeEventListener("excaliplant:update", update);
    presses.clear();
    hasButtons = false;
    listenForButtons();
    for (const hook of hooks.values()) show(hook, "base");
    setAttributes(new Map());
    delete (/** @type {any} */ (svg)[HAND_OVER]);
  }

  bindings.set(svg, cleanup);
  // An attribute that another feature added before the binding is not one to
  // restore: the binding removes it at its own end.
  /** @type {any} */ (svg)[HAND_OVER] = (
    /** @type {Element} */ element,
    /** @type {string} */ name,
    /** @type {string} */ value,
    /** What the feature found there. @type {string | null} */ original = null,
  ) => {
    const held = attributes.get(element)?.get(name);
    if (!held) return false;
    if (held.original === value) held.original = original;
    return true;
  };
  return cleanup;
}
