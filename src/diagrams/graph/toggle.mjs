/**
 * The control of a group that can be collapsed, and the number of elements that
 * a collapsed group hides. Both sit before the title and are part of its size,
 * so the layout keeps room for them.
 * @module diagrams/graph/toggle
 */

import { LINE_HEIGHT, textWidth } from "../../layout/measure.mjs";
import { folderTab } from "../../draw/shapes.mjs";
import { roleStyle } from "../../draw/theme.mjs";
import { literalCreole, parseCreole, plainText } from "../../syntax/creole.mjs";

/** @typedef {import("../../model/graph.mjs").GraphNode} GraphNode */
/** @typedef {import("../../layout/measure.mjs").RichLayout} RichLayout */

/**
 * @typedef {object} Toggle
 * @property {boolean} collapsed
 * @property {number} hidden Number of nodes and groups inside.
 * @property {boolean} control Whether a person can use it. Otherwise only the number is shown.
 */

/** Height of the control, and its width without a number. */
const SIZE = 18;
/** Half the length of the lines of the sign. */
const ARM = 4.5;
const FONT = 12;
/** Space on both sides of the number. */
const PAD = 5;
/** Space between the control and the title. */
const GAP = 7;

/** @param {Toggle} toggle */
const numberOf = ({ collapsed, hidden }) => (collapsed ? String(hidden) : "");

/** @param {Toggle} toggle */
function widthOf(toggle) {
  const number = numberOf(toggle);
  if (!number) return SIZE;
  return (toggle.control ? SIZE - 2 : PAD) + textWidth(number, FONT) + PAD;
}

/**
 * Add room for the control to the title of a group.
 * @param {GraphNode} node
 * @param {RichLayout} title
 * @returns {RichLayout}
 */
export function withToggle(node, title) {
  const toggle = /** @type {Toggle | undefined} */ (node.data.toggle);
  if (!toggle) return title;
  const width = widthOf(toggle) + (title.text ? GAP : 0);
  const lead = { width, body: title };
  node.data.toggleLead = lead;
  return {
    ...title,
    width: width + (title.text ? title.width : 0),
    height: Math.max(SIZE, title.height),
    lead,
  };
}

/**
 * Draw the control where the title left room for it. The parts keep their scene
 * IDs when the group is collapsed or expanded, so a browser changes the control
 * in place and the keyboard focus stays on it.
 * @param {import("../../draw/canvas.mjs").Canvas} canvas
 * @param {GraphNode} node
 */
export function drawToggle(canvas, node) {
  const toggle = /** @type {Toggle | undefined} */ (node.data.toggle);
  const lead = node.data.toggleLead;
  if (!toggle || !Number.isFinite(lead?.x) || !Number.isFinite(lead?.y)) return;
  const { collapsed, hidden, control } = toggle;
  const style = roleStyle(canvas.theme, "badge");
  // In the middle of the first line of the title.
  const { height, fontSize } = lead.body;
  const top = lead.y + Math.max(0, (SIZE - height) / 2);
  const line = Math.min(height, fontSize * LINE_HEIGHT);
  const box = { x: lead.x, y: top + (line - SIZE) / 2, w: widthOf(toggle) };
  const paint = () => {
    canvas.rect(box.x, box.y, box.w, SIZE, {
      fill: style.fill,
      stroke: style.stroke,
      fillStyle: "solid",
      strokeWidth: 1,
      roughness: 0,
      rounded: true,
    });
    let x = box.x + PAD;
    if (control) {
      const [cx, cy] = [box.x + SIZE / 2, box.y + SIZE / 2];
      const sign = { stroke: style.text, strokeWidth: 1.6, roughness: 0 };
      canvas.line(
        [
          [cx - ARM, cy],
          [cx + ARM, cy],
        ],
        sign,
      );
      if (collapsed)
        canvas.line(
          [
            [cx, cy - ARM],
            [cx, cy + ARM],
          ],
          sign,
        );
      x = box.x + SIZE - 2;
    }
    if (collapsed) {
      const number = numberOf(toggle);
      canvas.withPart("number", () =>
        canvas.text(number, x, box.y + (SIZE - FONT * 1.25) / 2, { size: FONT, color: style.text }),
      );
    }
  };
  const mark = control
    ? {
        kind: /** @type {const} */ ("toggle"),
        state: collapsed ? "collapsed" : "expanded",
        alt: titleOf(node),
      }
    : { kind: /** @type {const} */ ("count"), alt: `Collapsed, ${hidden} hidden` };
  canvas.withPart(control ? "toggle" : "count", () => canvas.markPart(mark, paint));
}

/**
 * Whether a node is a collapsed package or folder. These are common, so marks and
 * lines keep to the body below and beside their tab.
 * @param {GraphNode} node
 */
export const isCollapsedFolder = (node) =>
  !!node.data.toggle && !node.container && (node.shape === "package" || node.shape === "folder");

/** Height of the tab of a collapsed package or folder, else 0. @param {GraphNode} node */
export const tabHeight = (node) => (isCollapsedFolder(node) ? folderTab(node.width).height : 0);

/** The title of a group in one line. @param {GraphNode} node */
function titleOf(node) {
  const text = plainText((node.data.literal ? literalCreole : parseCreole)(node.label));
  return text.replace(/\s+/g, " ").trim() || node.id;
}
