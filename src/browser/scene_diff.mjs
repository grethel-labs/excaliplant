/**
 * Compare two scenes by element ID. Works without a DOM.
 * @module browser/scene_diff
 */

/** @typedef {import("../render/excalidraw.mjs").ExcalidrawDocument} ExcalidrawDocument */

/**
 * A render result or its Excalidraw document, for example from a worker.
 * @typedef {ExcalidrawDocument | { excalidraw: ExcalidrawDocument }} Scene
 */

/**
 * IDs of scene elements (`elements[].id`). `moved` is a smallest set of kept
 * elements whose move turns the previous drawing order into the next one.
 * @typedef {object} SceneDiff
 * @property {string[]} added In the next drawing order.
 * @property {string[]} removed In the previous drawing order.
 * @property {string[]} changed Kept elements with different data, in the next drawing order.
 * @property {string[]} moved In the next drawing order.
 */

/** Nesting beyond this always counts as changed. Scenes need five levels. */
const MAX_DEPTH = 32;

/**
 * Compare two scenes by element ID. Deleted elements count as missing. IDs that
 * occur more than once are matched in drawing order.
 * @param {Scene} previous
 * @param {Scene} next
 * @returns {SceneDiff}
 * @public
 */
export function diffScenes(previous, next) {
  const before = keyElements(sceneDocument(previous).elements.filter((el) => !el.isDeleted));
  const after = keyElements(sceneDocument(next).elements.filter((el) => !el.isDeleted));
  const { added, removed, moved } = diffOrder([...before.keys()], [...after.keys()]);
  const changed = [];
  for (const [key, el] of after) {
    if (before.has(key) && !sameData(before.get(key), el)) changed.push(key);
  }
  return {
    added: added.map(elementId),
    removed: removed.map(elementId),
    changed: changed.map(elementId),
    moved: moved.map(elementId),
  };
}

/** @param {Scene} scene @returns {ExcalidrawDocument} */
export function sceneDocument(scene) {
  const doc = /** @type {any} */ (scene)?.excalidraw ?? scene;
  if (!Array.isArray(doc?.elements)) {
    throw new TypeError("Expected a render result or an Excalidraw document");
  }
  return doc;
}

/**
 * Give every element a unique key: how often its ID occurred before, and the ID.
 * @param {any[]} elements
 * @returns {Map<string, any>} In drawing order.
 */
export function keyElements(elements) {
  /** @type {Map<string, number>} */
  const seen = new Map();
  const keyed = new Map();
  for (const el of elements) {
    const id = typeof el.id === "string" ? el.id : "";
    const n = seen.get(id) ?? 0;
    seen.set(id, n + 1);
    keyed.set(`${n}:${id}`, el);
  }
  return keyed;
}

/** @param {string} key Key from {@link keyElements}. */
export function elementId(key) {
  return key.slice(key.indexOf(":") + 1);
}

/**
 * @param {string[]} previous Unique keys.
 * @param {string[]} next Unique keys.
 * @returns {{ added: string[], removed: string[], moved: string[] }}
 */
export function diffOrder(previous, next) {
  const position = new Map(previous.map((key, i) => [key, i]));
  const wanted = new Set(next);
  const kept = next.filter((key) => position.has(key));
  const inPlace = longestIncreasing(kept.map((key) => position.get(key)));
  return {
    added: next.filter((key) => !position.has(key)),
    removed: previous.filter((key) => !wanted.has(key)),
    moved: kept.filter((_, i) => !inPlace.has(i)),
  };
}

/**
 * @param {number[]} values Distinct numbers.
 * @returns {Set<number>} Indexes of a longest increasing subsequence.
 */
function longestIncreasing(values) {
  /** Index of the smallest value that ends a sequence of each length. @type {number[]} */
  const ends = [];
  /** @type {number[]} */
  const before = [];
  values.forEach((value, i) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[ends[middle]] < value) low = middle + 1;
      else high = middle;
    }
    before[i] = low > 0 ? ends[low - 1] : -1;
    ends[low] = i;
  });
  const result = new Set();
  for (let i = ends.at(-1) ?? -1; i >= 0; i = before[i]) result.add(i);
  return result;
}

/**
 * Compare JSON data. A missing key equals `undefined`.
 * @param {unknown} a
 * @param {unknown} b
 * @param {number} [depth]
 * @returns {boolean}
 */
export function sameData(a, b, depth = 0) {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b || depth > MAX_DEPTH) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const [keysOfA, keysOfB] = [Object.keys(a), Object.keys(b)];
  let shared = 0;
  for (const key of keysOfA) {
    const present = Object.hasOwn(b, key);
    if (present) shared++;
    if (!sameData(a[key], present ? b[key] : undefined, depth + 1)) return false;
  }
  if (shared < keysOfB.length) {
    return keysOfB.every((key) => b[key] === undefined || Object.hasOwn(a, key));
  }
  return true;
}

/**
 * Copy JSON data for a later {@link sameData}, so that a host can edit its scene.
 * @param {any} value
 * @param {number} [depth]
 * @returns {any}
 */
export function snapshot(value, depth = 0) {
  if (typeof value !== "object" || value === null) return value;
  // Not comparable at this depth, so never equal to anything.
  if (depth > MAX_DEPTH) return Symbol("too deep");
  if (Array.isArray(value)) return value.map((item) => snapshot(item, depth + 1));
  // Not an assignment, because a key can be `__proto__`.
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, snapshot(item, depth + 1)]),
  );
}
