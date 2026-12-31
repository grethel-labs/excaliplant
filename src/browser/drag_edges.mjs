/**
 * How the line of an edge follows while one of its ends is dragged. It is only a
 * picture for the time of the drag: the next render draws the real route.
 * @module browser/drag_edges
 */

import { borderPoint } from "./connect_overlay.mjs";

/** @typedef {import("./connect_overlay.mjs").Box} Box */
/** @typedef {import("./connect_overlay.mjs").Point} Point */

const NUMBER = /-?\d*\.?\d+(?:e[-+]?\d+)?/gi;

/** @param {Point} a @param {Point} b */
const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** @param {Point} a @param {Point} b */
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });

/**
 * The corners of a drawn line. Rough lines are drawn twice, so a part that does
 * not continue the line is left out.
 * @param {string} d Path data with absolute `M`, `L` and `C`.
 * @returns {Point[]} Empty for other path data.
 */
export function cornersOf(d) {
  if (/[^MLCe\d\s,.+-]/i.test(d) || /[mlc]/.test(d)) return [];
  /** @type {Point[]} */
  const points = [];
  /** @type {Point | null} */
  let pen = null;
  for (const [, command, values] of d.matchAll(/([MLC])([^MLC]*)/g)) {
    const numbers = (values.match(NUMBER) ?? []).map(Number);
    const size = command === "C" ? 6 : 2;
    for (let i = size; i <= numbers.length; i += size) {
      const to = { x: numbers[i - 2], y: numbers[i - 1] };
      const draws = command !== "M" || i > size;
      if (!points.length) points.push(to);
      else if (draws && pen && apart(pen, points[points.length - 1]) < 0.01) points.push(to);
      pen = to;
    }
  }
  return points.filter((point, i) => !i || apart(point, points[i - 1]) > 0.01);
}

/**
 * The line with its ends moved. Corners next to an end move along as far as the
 * line keeps its directions. If it would run back through an end, it becomes a
 * straight line between the two boxes.
 * @param {Point[]} points At least two.
 * @param {Point} from Shift of the start.
 * @param {Point} to Shift of the end.
 * @param {Box | null} fromBox Box of the start, moved already.
 * @param {Box | null} toBox
 * @returns {Point[]}
 */
export function follow(points, from, to, fromBox, toBox) {
  const moved = points.map((point) => ({ ...point }));
  const last = points.length - 1;
  moved[0] = add(points[0], from);
  moved[last] = add(points[last], to);
  if (last > 1) {
    bend(points[0], points[1], moved[1], from);
    bend(points[last], points[last - 1], moved[last - 1], to);
  }
  if (keeps(points, moved, 0, 1) && keeps(points, moved, last, last - 1)) return moved;
  if (!fromBox || !toBox) return [moved[0], moved[last]];
  const middle = (/** @type {Box} */ box) => ({
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  });
  const start = borderPoint(fromBox, middle(toBox));
  return [start, borderPoint(toBox, start)];
}

/**
 * Keep the first part of a line upright or level when its end moves.
 * @param {Point} end @param {Point} next @param {Point} moved Changed. @param {Point} shift
 */
function bend(end, next, moved, shift) {
  if (Math.abs(next.y - end.y) <= Math.abs(next.x - end.x)) moved.y += shift.y;
  else moved.x += shift.x;
}

/**
 * Whether the line still leaves an end in about the same direction.
 * @param {Point[]} points @param {Point[]} moved @param {number} end @param {number} next
 */
function keeps(points, moved, end, next) {
  const [ax, ay] = [points[next].x - points[end].x, points[next].y - points[end].y];
  const [bx, by] = [moved[next].x - moved[end].x, moved[next].y - moved[end].y];
  const length = Math.hypot(bx, by);
  return length > 4 && ax * bx + ay * by > 0.35 * Math.hypot(ax, ay) * length;
}

/**
 * The place on a line that is nearest to a point, as a fraction of its length.
 * @param {Point[]} points
 * @param {Point} at
 */
export function nearest(points, at) {
  let [best, distance, before] = [0, Infinity, 0];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const length = apart(a, b);
    const along = ((at.x - a.x) * (b.x - a.x) + (at.y - a.y) * (b.y - a.y)) / (length || 1);
    const t = Math.max(0, Math.min(length, along));
    const near = add(a, {
      x: ((b.x - a.x) * t) / (length || 1),
      y: ((b.y - a.y) * t) / (length || 1),
    });
    if (apart(near, at) < distance) [best, distance] = [before + t, apart(near, at)];
    before += length;
  }
  return before ? best / before : 0;
}

/**
 * The point at a fraction of the length of a line.
 * @param {Point[]} points
 * @param {number} fraction
 */
export function pointAt(points, fraction) {
  const lengths = points.slice(1).map((point, i) => apart(points[i], point));
  let left = fraction * lengths.reduce((a, b) => a + b, 0);
  for (const [i, length] of lengths.entries()) {
    if (left <= length || i === lengths.length - 1) {
      const t = length ? Math.min(1, left / length) : 0;
      const [a, b] = [points[i], points[i + 1]];
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    left -= length;
  }
  return points[0];
}

/**
 * The transform that puts something at the end of a line, such as an arrowhead,
 * at the end of another one, turned with it.
 * @param {Point[]} points
 * @param {Point[]} moved
 * @param {boolean} atEnd
 */
export function carry(points, moved, atEnd) {
  const ends = (/** @type {Point[]} */ line) =>
    atEnd ? [line[line.length - 1], line[line.length - 2]] : [line[0], line[1]];
  const [tip, back] = ends(points);
  const [newTip, newBack] = ends(moved);
  const turn =
    Math.atan2(newTip.y - newBack.y, newTip.x - newBack.x) -
    Math.atan2(tip.y - back.y, tip.x - back.x);
  const angle = Math.round((turn * 18000) / Math.PI) / 100;
  return `translate(${newTip.x} ${newTip.y}) rotate(${angle}) translate(${-tip.x} ${-tip.y})`;
}
