/**
 * Change SVG nodes in place so that focus, listeners and animations stay.
 * @module browser/patch
 */

/**
 * Turn a rendered node into another rendering of it. Only what differs between
 * the two renderings is touched, so attributes from others stay. A node with
 * another name takes its place.
 * @template {ChildNode} T
 * @param {T} live Node in the page, once inserted as `before`.
 * @param {T} before Previous rendering.
 * @param {T} after Next rendering. Its nodes can be moved out.
 * @returns {T} The node that is in the page now.
 */
export function patchNode(live, before, after) {
  if (!sameKind(before, after)) {
    live.replaceWith(after);
    return after;
  }
  if (before.nodeValue !== after.nodeValue) live.nodeValue = after.nodeValue;
  if (before.nodeType === 1) {
    patchAttributes(
      /** @type {any} */ (live),
      /** @type {any} */ (before),
      /** @type {any} */ (after),
    );
  }

  const [from, to] = [[...before.childNodes], [...after.childNodes]];
  const nodes = [...live.childNodes];
  // Children that somebody else changed cannot be matched, so draw them again.
  if (nodes.length !== from.length || !nodes.every((node, i) => sameKind(node, from[i]))) {
    /** @type {any} */ (live).replaceChildren(...to);
    return live;
  }
  const shorter = Math.min(from.length, to.length);
  let head = 0;
  while (head < shorter && sameKind(from[head], to[head])) head++;
  let tail = 0;
  while (tail < shorter - head && sameKind(from.at(-1 - tail), to.at(-1 - tail))) tail++;
  for (let i = 0; i < head; i++) patchNode(nodes[i], from[i], to[i]);
  for (let i = 1; i <= tail; i++) patchNode(nodes.at(-i), from.at(-i), to.at(-i));
  for (const node of nodes.slice(head, nodes.length - tail)) live.removeChild(node);
  const next = tail ? nodes.at(-tail) : null;
  for (const node of to.slice(head, to.length - tail)) live.insertBefore(node, next);
  return live;
}

/**
 * Whether one node can become the other. `bindHooks()` hides variants, which
 * must not spread to anything else.
 * @param {any} a
 * @param {any} b
 */
function sameKind(a, b) {
  const variant = "data-excaliplant-variant";
  return a.nodeName === b.nodeName && a.getAttribute?.(variant) === b.getAttribute?.(variant);
}

/** @param {Element} live @param {Element} before @param {Element} after */
function patchAttributes(live, before, after) {
  for (const { namespaceURI, localName } of [...before.attributes]) {
    if (!after.hasAttributeNS(namespaceURI, localName)) {
      live.removeAttributeNS(namespaceURI, localName);
    }
  }
  for (const { namespaceURI, localName, name, value } of after.attributes) {
    if (before.getAttributeNS(namespaceURI, localName) !== value) {
      live.setAttributeNS(namespaceURI, name, value);
    }
  }
}

/**
 * Put a node before a sibling, if possible without taking it out of the page in
 * between, which would end focus, hover and animations.
 * @param {Element} parent
 * @param {Element} node
 * @param {Element | null} next
 */
export function placeNode(parent, node, next) {
  const { moveBefore } = /** @type {any} */ (parent);
  if (moveBefore && node.parentNode === parent) moveBefore.call(parent, node, next);
  else parent.insertBefore(node, next);
}
