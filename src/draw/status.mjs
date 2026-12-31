/**
 * Status indicators and badges: what they are, the limits that apply, and the
 * shapes of the status symbols. Pure data, shared by the drawing code and the
 * browser function that shows a status without a render.
 * @module draw/status
 */

/**
 * The status of a node or group.
 * @typedef {"ok" | "warning" | "error" | "busy" | "off" | "unknown"} StatusState
 */

/**
 * A status as written in graph data and in `@status`.
 * @typedef {object} StatusValue
 * @property {StatusState} state
 * @property {string} [text] Text alternative for the symbol, for tooltips and screen readers.
 */

/** The six statuses, in the order of the documentation. */
export const STATUS_STATES = Object.freeze(
  /** @type {readonly StatusState[]} */ (["ok", "warning", "error", "busy", "off", "unknown"]),
);

/**
 * Severity of the statuses, worst first. A collapsed group without a status of
 * its own shows the first of these that something inside has.
 * @type {readonly StatusState[]}
 */
export const STATUS_SEVERITY = Object.freeze(["error", "warning", "unknown", "busy", "off", "ok"]);

/** Most badges on one node or group. */
export const MAX_BADGES = 4;
/** Longest badge text in characters. */
export const MAX_BADGE_LENGTH = 24;
/** Longest status text in characters. */
export const MAX_STATUS_TEXT = 200;

/** Diameter of a status symbol. */
export const STATUS_SIZE = 16;
/** Height of a badge. */
export const BADGE_HEIGHT = 16;
/** Font size of badge text. */
export const BADGE_FONT = 11;
/** Space between the symbol and the badges, and between badges. */
export const MARK_GAP = 3;
/** Distance between two rows of badges. */
export const ROW_STEP = BADGE_HEIGHT + 2;

/** @param {unknown} value @returns {value is StatusState} */
export function isStatusState(value) {
  return typeof value === "string" && STATUS_STATES.includes(/** @type {any} */ (value));
}

/**
 * One piece of a status symbol, in a box of {@link STATUS_SIZE} around (0, 0).
 * `body` pieces take the fill and outline of the role, `glyph` pieces its text
 * colour.
 * @typedef {{ type: "ellipse", cx: number, cy: number, r: number, paint: "body" | "glyph" }
 *   | { type: "line", points: [number, number][], closed: boolean, paint: "body" | "glyph", width: number }} StatusPiece
 */

const R = STATUS_SIZE / 2;
const GLYPH_WIDTH = 1.8;

/**
 * @param {[number, number][]} points
 * @param {boolean} [closed]
 * @returns {StatusPiece}
 */
const glyphLine = (points, closed = false) => ({
  type: "line",
  points,
  closed,
  paint: "glyph",
  width: GLYPH_WIDTH,
});

/** @param {number} cx @param {number} cy @param {number} r @returns {StatusPiece} */
const glyphDot = (cx, cy, r) => ({ type: "ellipse", cx, cy, r, paint: "glyph" });

/** @param {[number, number][]} points @returns {StatusPiece} */
const body = (points) => ({ type: "line", points, closed: true, paint: "body", width: 1.5 });

/**
 * Points of an arc around (0, 0).
 * @param {number} radius
 * @param {number} from Degrees, 0 is to the right and 90 is down.
 * @param {number} to
 * @returns {[number, number][]}
 */
function arc(radius, from, to) {
  /** @type {[number, number][]} */
  const points = [];
  const steps = Math.max(2, Math.ceil(Math.abs(to - from) / 30));
  for (let i = 0; i <= steps; i++) {
    const angle = ((from + ((to - from) * i) / steps) * Math.PI) / 180;
    points.push([round(Math.cos(angle) * radius), round(Math.sin(angle) * radius)]);
  }
  return points;
}

/** @param {number} n */
const round = (n) => Math.round(n * 100) / 100;

/**
 * The shapes of the symbol of a status. They differ in outline and in the
 * mark inside, so that no status relies on its colour: a disc with a check
 * mark, a triangle with an exclamation mark, a disc with a cross, a disc with a
 * circular arrow, a disc with a dash, and a diamond with a question mark.
 * @param {StatusState} state
 * @returns {StatusPiece[]}
 */
export function statusPieces(state) {
  switch (state) {
    case "ok":
      return [
        { type: "ellipse", cx: 0, cy: 0, r: R, paint: "body" },
        glyphLine([
          [-3.6, 0.2],
          [-1, 2.8],
          [3.8, -2.8],
        ]),
      ];
    case "warning":
      return [
        body([
          [0, -R - 0.5],
          [R + 1, R - 1.5],
          [-R - 1, R - 1.5],
        ]),
        glyphLine([
          [0, -3],
          [0, 1.6],
        ]),
        glyphDot(0, 4.3, 1),
      ];
    case "error":
      return [
        { type: "ellipse", cx: 0, cy: 0, r: R, paint: "body" },
        glyphLine([
          [-3.2, -3.2],
          [3.2, 3.2],
        ]),
        glyphLine([
          [3.2, -3.2],
          [-3.2, 3.2],
        ]),
      ];
    case "busy": {
      const sweep = arc(3.8, -40, 220);
      const [tx, ty] = sweep[sweep.length - 1];
      return [
        { type: "ellipse", cx: 0, cy: 0, r: R, paint: "body" },
        glyphLine(sweep),
        // An arrowhead at the end of the arc, pointing along it.
        glyphLine(
          [
            [round(tx - 3.4), round(ty - 0.4)],
            [tx, ty],
            [round(tx + 0.4), round(ty - 3.4)],
          ],
          false,
        ),
      ];
    }
    case "off":
      return [
        { type: "ellipse", cx: 0, cy: 0, r: R, paint: "body" },
        glyphLine([
          [-3.8, 0],
          [3.8, 0],
        ]),
      ];
    case "unknown":
      return [
        body([
          [0, -R - 1.5],
          [R + 1.5, 0],
          [0, R + 1.5],
          [-R - 1.5, 0],
        ]),
        glyphLine([
          [-2.4, -2.2],
          [-2.4, -3],
          [-1.4, -4],
          [1.4, -4],
          [2.4, -3],
          [2.4, -1.8],
          [0, 0.4],
          [0, 1.4],
        ]),
        glyphDot(0, 4.1, 1),
      ];
    default:
      return [];
  }
}

/**
 * Text alternative of a status.
 * @param {StatusValue} status
 */
export function statusAlt({ state, text }) {
  return text?.trim() ? `Status: ${state}. ${text.trim()}` : `Status: ${state}`;
}

/**
 * The corner where the marks of a shape sit: the centre of the status symbol,
 * which badges follow towards the left.
 * @typedef {object} MarkAnchor
 * @property {number} x Centre of the status symbol.
 * @property {number} y
 * @property {number} [limit] Where badges on the left of the symbol must stop: the left edge of the shape, or the right end of a title. A badge that would reach beyond it moves to a row above, or with `spill` to the right of the symbol.
 * @property {"left" | "right"} [badges] Which side of the symbol the badges take. Default `left`. Icons and ellipses take `right`, so the badges do not cover them.
 * @property {number} [maxWidth] Widest badge. A longer text is cut with an ellipsis, and the text alternative keeps all of it. Default 140.
 * @property {boolean} [free] Badges do not keep clear of the symbol, because the symbol is elsewhere. Used by `alternatives`.
 * @property {Partial<MarkAnchor>[]} [alternatives] Other places for the badges, tried in order when the first covers an edge end or a mark. The symbol never moves.
 * @property {{ x: number, y: number, w: number, h: number }[]} [avoid] Boxes the badges keep off, such as the ends of the edges of this node.
 * @property {{ x: number, y: number, w: number, h: number }[]} [taken] Boxes of marks already drawn. Marks drawn here are added to it.
 * @property {boolean} [spill] Continue to the right of the symbol instead of in a row above. For groups, whose titles lie above them.
 */

/**
 * The worst status in a list, with a text that names who has it: `NAS: disk
 * full (+2)` when two more have the same. Of several, the first counts.
 * @template {{ status?: { state: StatusState, text?: string | null } | null }} T
 * @param {readonly T[]} items
 * @param {(item: T) => string} nameOf In one line.
 * @returns {{ state: StatusState, text: string, item: T } | null}
 */
export function worstStatus(items, nameOf) {
  let worst = STATUS_SEVERITY.length;
  let count = 0;
  /** @type {T | null} */
  let first = null;
  for (const item of items) {
    if (!item.status) continue;
    const rank = STATUS_SEVERITY.indexOf(item.status.state);
    if (rank < worst) [worst, count, first] = [rank, 1, item];
    else if (rank === worst) count++;
  }
  if (!first) return null;
  const more = count > 1 ? ` (+${count - 1})` : "";
  const name = nameOf(first);
  const about = oneLine(first.status?.text ?? "");
  const text = shorten(about ? `${name}: ${about}` : name, MAX_STATUS_TEXT - more.length) + more;
  return { state: STATUS_SEVERITY[worst], text, item: first };
}

/** @param {string} text */
export const oneLine = (text) => text.replace(/\s+/g, " ").trim();

/** @param {string} text @param {number} length */
export const shorten = (text, length) =>
  text.length <= length ? text : `${text.slice(0, length - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
