/**
 * Grid of boxes for "what is near here" questions. Layout asks them for every
 * candidate position and every route, so scanning all elements would make the
 * work grow with the square of the diagram.
 * @module layout/spatial
 */

/** @typedef {import("./labels.mjs").Box} Box */

const CELL = 256;
/** Boxes over more cells than this are kept in one list instead. */
const MAX_CELLS = 64;

/** @template T */
export class SpatialIndex {
  constructor() {
    /** @type {{ box: Box, item: T }[]} */
    this.entries = [];
    /** Entry numbers by cell. @type {Map<string, number[]>} */
    this.cells = new Map();
    /** @type {number[]} */
    this.large = [];
  }

  /**
   * @param {Box} box
   * @param {T} item
   */
  add(box, item) {
    const n = this.entries.push({ box, item }) - 1;
    const keys = cellsOf(box);
    if (!keys) {
      this.large.push(n);
      return;
    }
    for (const key of keys) {
      const list = this.cells.get(key);
      if (list) list.push(n);
      else this.cells.set(key, [n]);
    }
  }

  /**
   * Items whose box touches `box`, in the order they were added.
   * @param {Box} box
   * @returns {T[]}
   */
  query(box) {
    const keys = cellsOf(box);
    /** @type {Iterable<number>} */
    let candidates;
    if (!keys) candidates = this.entries.keys();
    else {
      const found = new Set(this.large);
      for (const key of keys) for (const n of this.cells.get(key) ?? []) found.add(n);
      candidates = [...found].sort((a, b) => a - b);
    }
    /** @type {T[]} */
    const out = [];
    for (const n of candidates) {
      const { box: b, item } = this.entries[n];
      if (b.x <= box.x + box.w && b.x + b.w >= box.x && b.y <= box.y + box.h && b.y + b.h >= box.y)
        out.push(item);
    }
    return out;
  }
}

/**
 * @param {Box} box
 * @returns {string[] | null} null when the box covers too many cells.
 */
function cellsOf(box) {
  const x1 = Math.floor(box.x / CELL);
  const y1 = Math.floor(box.y / CELL);
  const x2 = Math.floor((box.x + box.w) / CELL);
  const y2 = Math.floor((box.y + box.h) / CELL);
  if (!((x2 - x1 + 1) * (y2 - y1 + 1) <= MAX_CELLS)) return null;
  const out = [];
  for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) out.push(`${x},${y}`);
  return out;
}
