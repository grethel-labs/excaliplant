/**
 * Node shape library. Each shape knows how to draw its outline inside a box,
 * where its label goes and how much padding the label needs. Shapes are
 * composed only of canvas primitives, so they render identically in
 * Excalidraw, SVG and PNG.
 * @module draw/shapes
 */

/** @typedef {import("./canvas.mjs").Canvas} Canvas */
/** @typedef {import("./canvas.mjs").Style} Style */
/** @typedef {import("./canvas.mjs").Point} Point */

/**
 * @typedef {object} ShapeDef
 * @property {"inside" | "below"} label Label placement.
 * @property {[number, number, number, number]} pad Label padding (top, right, bottom, left) for inside labels.
 * @property {[number, number]} [icon] Fixed icon size for `below` shapes.
 * @property {[number, number]} [min] Minimum outline size.
 * @property {(c: Canvas, x: number, y: number, w: number, h: number, s: Style) => string} draw Returns the bindable element id.
 * @property {(x: number, y: number, w: number, h: number) => Point[][]} [outline] Closed polygons that
 *   cover the shape together, for shapes that do not fill their box. Lines end at them.
 */

const PAD = 12;

/** @param {number} n */
const r2 = (n) => Math.round(n * 100) / 100;

/**
 * Sample an elliptic arc into points.
 * @param {number} cx
 * @param {number} cy
 * @param {number} rx
 * @param {number} ry
 * @param {number} a0 Start angle in degrees.
 * @param {number} a1 End angle in degrees.
 * @param {number} [steps]
 * @returns {Point[]}
 */
export function arc(cx, cy, rx, ry, a0, a1, steps = 12) {
  /** @type {Point[]} */
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const a = ((a0 + ((a1 - a0) * i) / steps) * Math.PI) / 180;
    pts.push([r2(cx + Math.cos(a) * rx), r2(cy + Math.sin(a) * ry)]);
  }
  return pts;
}

/** @type {(x: number, y: number, w: number, h: number) => Point[]} */
export const rectangle = (x, y, w, h) => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

/** Rectangle with round corners as Excalidraw draws them. @type {typeof rectangle} */
const rounded = (x, y, w, h) => {
  const r = Math.min(32, w / 4, h / 4);
  return [
    ...arc(x + r, y + r, r, r, 180, 270),
    ...arc(x + w - r, y + r, r, r, 270, 360),
    ...arc(x + w - r, y + h - r, r, r, 0, 90),
    ...arc(x + r, y + h - r, r, r, 90, 180),
  ];
};

/** @type {typeof rectangle} */
const database = (x, y, w, h) => {
  const ry = Math.min(10, h / 6);
  return [
    ...arc(x + w / 2, y + ry, w / 2, ry, 180, 360, 10),
    ...arc(x + w / 2, y + h - ry, w / 2, ry, 0, 180, 10),
  ];
};

/** @type {typeof rectangle} */
const queue = (x, y, w, h) => {
  const rx = Math.min(10, w / 6);
  return [
    ...arc(x + rx, y + h / 2, rx, h / 2, 90, 270, 10),
    ...arc(x + w - rx, y + h / 2, rx, h / 2, -90, 90, 10),
  ];
};

/** @type {typeof rectangle} */
const cloud = (x, y, w, h) => {
  const bumps = [
    [0.18, 0.62, 0.18, 0.28, 110, 250],
    [0.32, 0.3, 0.2, 0.26, 180, 300],
    [0.6, 0.26, 0.26, 0.24, 210, 340],
    [0.84, 0.5, 0.16, 0.3, 270, 420],
    [0.62, 0.78, 0.26, 0.22, 0, 150],
    [0.3, 0.78, 0.2, 0.2, 20, 160],
  ];
  return bumps.flatMap(([cx, cy, rx, ry, a0, a1]) =>
    arc(x + cx * w, y + cy * h, rx * w, ry * h, a0, a1, 6),
  );
};

/** @type {typeof rectangle} */
const hexagon = (x, y, w, h) => {
  const d = Math.min(18, w / 4);
  return [
    [x + d, y],
    [x + w - d, y],
    [x + w, y + h / 2],
    [x + w - d, y + h],
    [x + d, y + h],
    [x, y + h / 2],
  ];
};

/** @type {typeof rectangle} */
const pentagon = (x, y, w, h) => {
  const d = Math.min(16, w / 5);
  return [
    [x, y],
    [x + w - d, y],
    [x + w, y + h / 2],
    [x + w - d, y + h],
    [x, y + h],
  ];
};

/** @type {typeof rectangle} */
const chevron = (x, y, w, h) => {
  const d = Math.min(14, w / 5);
  return [
    [x, y],
    [x + w - d, y],
    [x + w, y + h / 2],
    [x + w - d, y + h],
    [x, y + h],
    [x + d, y + h / 2],
  ];
};

/** Rectangle with a cut top-right corner. @type {typeof rectangle} */
const folded = (x, y, w, h) => [
  [x, y],
  [x + w - FOLD, y],
  [x + w, y + FOLD],
  [x + w, y + h],
  [x, y + h],
];

/** Size of the folded corner of files and notes. */
const FOLD = 12;

/** Steps of a round outline, enough for a few hundred pixels. */
const ROUND_STEPS = 64;

/**
 * Points on the smooth curve that is drawn through the given ones.
 * @param {Point[]} pts
 * @returns {Point[]}
 */
function smooth(pts) {
  /** @type {Point[]} */
  const out = [];
  pts.forEach((b, i) => {
    const c = pts[i + 1];
    if (!c) return out.push(b);
    const [a, d] = [pts[i - 1] ?? b, pts[i + 2] ?? c];
    for (const t of [0, 0.25, 0.5, 0.75]) {
      const at = (/** @type {0 | 1} */ k) =>
        b[k] +
        (t / 2) *
          (c[k] -
            a[k] +
            t * (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k] + t * (3 * (b[k] - c[k]) + d[k] - a[k])));
      out.push([at(0), at(1)]);
    }
  });
  return out;
}

/** @type {Record<string, ShapeDef>} */
export const SHAPES = {
  rectangle: {
    label: "inside",
    pad: [PAD, PAD, PAD, PAD],
    draw: (c, x, y, w, h, s) => c.rect(x, y, w, h, s),
  },
  rounded: {
    label: "inside",
    pad: [PAD, PAD + 4, PAD, PAD + 4],
    outline: (x, y, w, h) => [rounded(x, y, w, h)],
    draw: (c, x, y, w, h, s) => c.rect(x, y, w, h, { ...s, rounded: true }),
  },
  component: {
    label: "inside",
    pad: [PAD, PAD + 24, PAD, PAD],
    draw: (c, x, y, w, h, s) => {
      const id = c.rect(x, y, w, h, s);
      // UML2 component icon in the top-right corner.
      const ix = x + w - 22;
      const iy = y + 8;
      const thin = { ...s, strokeWidth: 1, fill: s.fill };
      c.rect(ix, iy, 14, 16, thin);
      c.rect(ix - 4, iy + 3, 8, 4, thin);
      c.rect(ix - 4, iy + 9, 8, 4, thin);
      return id;
    },
  },
  component1: {
    label: "inside",
    pad: [PAD, PAD, PAD, PAD + 12],
    outline: (x, y, w, h) => [
      rectangle(x, y, w, h),
      rectangle(x - 8, y + h * 0.25 - 6, 16, 10),
      rectangle(x - 8, y + h * 0.65 - 4, 16, 10),
    ],
    draw: (c, x, y, w, h, s) => {
      const id = c.rect(x, y, w, h, s);
      c.rect(x - 8, y + h * 0.25 - 6, 16, 10, s);
      c.rect(x - 8, y + h * 0.65 - 4, 16, 10, s);
      return id;
    },
  },
  node: {
    label: "inside",
    pad: [PAD + 10, PAD + 12, PAD, PAD],
    outline: (x, y, w, h) => [
      [
        [x, y + 10],
        [x + 10, y],
        [x + w, y],
        [x + w, y + h - 10],
        [x + w - 10, y + h],
        [x, y + h],
      ],
    ],
    draw: (c, x, y, w, h, s) => {
      const d = 10;
      const id = c.rect(x, y + d, w - d, h - d, s);
      c.line(
        [
          [x, y + d],
          [x + d, y],
          [x + w, y],
          [x + w, y + h - d],
          [x + w - d, y + h],
        ],
        { ...s, fill: undefined },
      );
      c.line(
        [
          [x + w - d, y + d],
          [x + w, y],
        ],
        { ...s, fill: undefined },
      );
      return id;
    },
  },
  database: {
    label: "inside",
    pad: [PAD + 14, PAD, PAD, PAD],
    min: [60, 60],
    outline: (x, y, w, h) => [database(x, y, w, h)],
    draw: (c, x, y, w, h, s) => {
      const ry = Math.min(10, h / 6);
      const body = c.line(database(x, y, w, h), { ...s, closed: true });
      c.line(arc(x + w / 2, y + ry, w / 2, ry, 0, 180, 10), { ...s, fill: undefined });
      return body;
    },
  },
  queue: {
    label: "inside",
    pad: [PAD, PAD + 14, PAD, PAD],
    min: [80, 40],
    outline: (x, y, w, h) => [queue(x, y, w, h)],
    draw: (c, x, y, w, h, s) => {
      const rx = Math.min(10, w / 6);
      const body = c.line(queue(x, y, w, h), { ...s, closed: true });
      c.line(arc(x + w - rx, y + h / 2, rx, h / 2, 90, 270, 10), { ...s, fill: undefined });
      return body;
    },
  },
  storage: {
    label: "inside",
    pad: [PAD, PAD + 10, PAD, PAD + 10],
    outline: (x, y, w, h) => [rounded(x, y, w, h)],
    draw: (c, x, y, w, h, s) => c.rect(x, y, w, h, { ...s, rounded: true }),
  },
  cloud: {
    label: "inside",
    pad: [PAD + 10, PAD + 18, PAD + 10, PAD + 18],
    min: [100, 60],
    outline: (x, y, w, h) => {
      const pts = cloud(x, y, w, h);
      return [smooth([...pts, pts[0]])];
    },
    draw: (c, x, y, w, h, s) => c.line(cloud(x, y, w, h), { ...s, closed: true, curved: true }),
  },
  folder: {
    label: "inside",
    pad: [PAD + 12, PAD, PAD, PAD],
    outline: (x, y, w, h) => {
      const { width: tw, height: th } = folderTab(w);
      return folderOutline(x, y, w, h, tw, th, 6);
    },
    draw: (c, x, y, w, h, s) => {
      const { width: tw, height: th } = folderTab(w);
      c.line(
        [
          [x, y + th],
          [x, y],
          [x + tw - 6, y],
          [x + tw, y + th],
        ],
        { ...s, closed: true },
      );
      return c.rect(x, y + th, w, h - th, s);
    },
  },
  frame: {
    label: "inside",
    pad: [PAD + 8, PAD, PAD, PAD],
    draw: (c, x, y, w, h, s) => c.rect(x, y, w, h, s),
  },
  artifact: {
    label: "inside",
    pad: [PAD, PAD + 20, PAD, PAD],
    draw: (c, x, y, w, h, s) => {
      const id = c.rect(x, y, w, h, s);
      const ix = x + w - 20;
      const iy = y + 7;
      const thin = { ...s, strokeWidth: 1 };
      c.line(
        [
          [ix, iy],
          [ix + 8, iy],
          [ix + 12, iy + 4],
          [ix + 12, iy + 16],
          [ix, iy + 16],
        ],
        { ...thin, closed: true },
      );
      c.line(
        [
          [ix + 8, iy],
          [ix + 8, iy + 4],
          [ix + 12, iy + 4],
        ],
        { ...thin, fill: undefined },
      );
      return id;
    },
  },
  file: {
    label: "inside",
    pad: [PAD, PAD + 8, PAD, PAD],
    outline: (x, y, w, h) => [folded(x, y, w, h)],
    draw: drawFolded,
  },
  note: {
    label: "inside",
    pad: [8, 18, 8, 10],
    outline: (x, y, w, h) => [folded(x, y, w, h)],
    draw: drawFolded,
  },
  card: {
    label: "inside",
    pad: [PAD, PAD, PAD, PAD],
    draw: (c, x, y, w, h, s) => c.rect(x, y, w, h, s),
  },
  agent: {
    label: "inside",
    pad: [PAD, PAD, PAD, PAD],
    draw: (c, x, y, w, h, s) => c.rect(x, y, w, h, s),
  },
  stack: {
    label: "inside",
    pad: [PAD + 6, PAD + 6, PAD, PAD],
    outline: (x, y, w, h) => [0, 4, 8].map((d) => rectangle(x + d, y + 8 - d, w - 8, h - 8)),
    draw: (c, x, y, w, h, s) => {
      c.rect(x + 8, y, w - 8, h - 8, s);
      c.rect(x + 4, y + 4, w - 8, h - 8, s);
      return c.rect(x, y + 8, w - 8, h - 8, s);
    },
  },
  collections: {
    label: "inside",
    pad: [PAD + 4, PAD + 4, PAD, PAD],
    outline: (x, y, w, h) => [0, 6].map((d) => rectangle(x + d, y + 6 - d, w - 6, h - 6)),
    draw: (c, x, y, w, h, s) => {
      c.rect(x + 6, y, w - 6, h - 6, s);
      return c.rect(x, y + 6, w - 6, h - 6, s);
    },
  },
  hexagon: {
    label: "inside",
    pad: [PAD, PAD + 16, PAD, PAD + 16],
    outline: (x, y, w, h) => [hexagon(x, y, w, h)],
    draw: (c, x, y, w, h, s) => c.line(hexagon(x, y, w, h), { ...s, closed: true }),
  },
  process: {
    label: "inside",
    pad: [PAD, PAD + 16, PAD, PAD],
    outline: (x, y, w, h) => [pentagon(x, y, w, h)],
    draw: (c, x, y, w, h, s) => c.line(pentagon(x, y, w, h), { ...s, closed: true }),
  },
  action: {
    label: "inside",
    pad: [PAD, PAD + 16, PAD, PAD + 8],
    outline: (x, y, w, h) => [chevron(x, y, w, h)],
    draw: (c, x, y, w, h, s) => c.line(chevron(x, y, w, h), { ...s, closed: true }),
  },
  usecase: {
    label: "inside",
    pad: [PAD + 4, PAD + 22, PAD + 4, PAD + 22],
    min: [100, 44],
    outline: (x, y, w, h) => [arc(x + w / 2, y + h / 2, w / 2, h / 2, 0, 360, ROUND_STEPS)],
    draw: (c, x, y, w, h, s) => c.ellipse(x, y, w, h, s),
  },
  circle: {
    label: "inside",
    pad: [PAD + 6, PAD + 6, PAD + 6, PAD + 6],
    outline: (x, y, w, h) => {
      const r = Math.max(w, h) / 2;
      return [arc(x + w / 2, y + h / 2, r, r, 0, 360, ROUND_STEPS)];
    },
    draw: (c, x, y, w, h, s) => {
      const d = Math.max(w, h);
      return c.ellipse(x + (w - d) / 2, y + (h - d) / 2, d, d, s);
    },
  },
  diamond: {
    label: "inside",
    pad: [PAD + 4, PAD + 24, PAD + 4, PAD + 24],
    outline: (x, y, w, h) => [
      [
        [x + w / 2, y],
        [x + w, y + h / 2],
        [x + w / 2, y + h],
        [x, y + h / 2],
      ],
    ],
    draw: (c, x, y, w, h, s) => c.diamond(x, y, w, h, s),
  },
  label: {
    label: "inside",
    pad: [4, 4, 4, 4],
    draw: (c, x, y, w, h, s) =>
      c.rect(x, y, w, h, { ...s, stroke: "transparent", fill: "transparent", strokeWidth: 1 }),
  },
  person: {
    label: "inside",
    pad: [PAD + 34, PAD, PAD, PAD],
    min: [90, 80],
    outline: (x, y, w, h) => [
      arc(x + w / 2, y + 15, 15, 15, 0, 360, 24),
      rounded(x, y + 26, w, h - 26),
    ],
    draw: (c, x, y, w, h, s) => {
      c.ellipse(x + w / 2 - 15, y, 30, 30, s);
      return c.rect(x, y + 26, w, h - 26, { ...s, rounded: true });
    },
  },
  actor: {
    label: "below",
    pad: [2, 2, 2, 2],
    icon: [32, 56],
    draw: (c, x, y, w, _h, s) => {
      const cx = x + w / 2;
      const line = { ...s, fill: undefined };
      const head = c.ellipse(cx - 9, y, 18, 18, {
        ...s,
        fill: s.fill === "transparent" ? undefined : s.fill,
      });
      c.line(
        [
          [cx, y + 18],
          [cx, y + 38],
        ],
        line,
      );
      c.line(
        [
          [cx - 15, y + 25],
          [cx + 15, y + 25],
        ],
        line,
      );
      c.line(
        [
          [cx - 13, y + 56],
          [cx, y + 38],
          [cx + 13, y + 56],
        ],
        line,
      );
      return head;
    },
  },
  boundary: {
    label: "below",
    pad: [2, 2, 2, 2],
    icon: [48, 36],
    draw: (c, x, y, w, _h, s) => {
      const cx = x + w / 2 + 6;
      c.line(
        [
          [cx - 22, y + 2],
          [cx - 22, y + 34],
        ],
        s,
      );
      c.line(
        [
          [cx - 22, y + 18],
          [cx - 16, y + 18],
        ],
        s,
      );
      return c.ellipse(cx - 16, y + 2, 32, 32, s);
    },
  },
  control: {
    label: "below",
    pad: [2, 2, 2, 2],
    icon: [36, 40],
    draw: (c, x, y, w, _h, s) => {
      const cx = x + w / 2;
      const id = c.ellipse(cx - 16, y + 6, 32, 32, s);
      c.line(
        [
          [cx + 6, y + 1],
          [cx - 2, y + 6],
          [cx + 6, y + 11],
        ],
        { ...s, fill: undefined },
      );
      return id;
    },
  },
  entity: {
    label: "below",
    pad: [2, 2, 2, 2],
    icon: [36, 38],
    draw: (c, x, y, w, _h, s) => {
      const cx = x + w / 2;
      const id = c.ellipse(cx - 16, y, 32, 32, s);
      c.line(
        [
          [cx - 16, y + 36],
          [cx + 16, y + 36],
        ],
        s,
      );
      return id;
    },
  },
  interface: {
    label: "below",
    pad: [2, 2, 2, 2],
    icon: [22, 22],
    draw: (c, x, y, w, _h, s) => c.ellipse(x + w / 2 - 10, y + 1, 20, 20, s),
  },
  start: {
    label: "below",
    pad: [0, 0, 0, 0],
    icon: [24, 24],
    draw: (c, x, y, w, _h, s) =>
      c.ellipse(x + w / 2 - 12, y, 24, 24, { ...s, fill: s.stroke, fillStyle: "solid" }),
  },
  end: {
    label: "below",
    pad: [0, 0, 0, 0],
    icon: [28, 28],
    draw: (c, x, y, w, _h, s) => {
      const id = c.ellipse(x + w / 2 - 14, y, 28, 28, { ...s, fill: "transparent" });
      c.ellipse(x + w / 2 - 8, y + 6, 16, 16, { ...s, fill: s.stroke, fillStyle: "solid" });
      return id;
    },
  },
};

/**
 * Draw a rectangle with a folded top-right corner.
 * @param {Canvas} c
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {Style} s
 * @returns {string}
 */
function drawFolded(c, x, y, w, h, s) {
  const f = FOLD;
  const id = c.line(folded(x, y, w, h), { ...s, closed: true });
  c.line(
    [
      [x + w - f, y],
      [x + w - f, y + f],
      [x + w, y + f],
    ],
    { ...s, fill: undefined },
  );
  return id;
}

/** Shape aliases from PlantUML keywords. */
const ALIASES = new Map([
  ["rect", "rectangle"],
  ["package", "folder"],
  ["participant", "rectangle"],
  ["usecase/", "usecase"],
  ["actor/", "actor"],
  ["database", "database"],
  ["queue", "queue"],
  ["port", "rectangle"],
]);

/**
 * Size of the tab of the `folder` shape. The rest of the outline starts below it.
 * @param {number} width Width of the shape.
 */
export const folderTab = (width) => ({ width: Math.min(60, width * 0.4), height: 12 });

/**
 * Tab and body of a folder.
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {number} tabWidth
 * @param {number} tabHeight
 * @param {number} slant How much narrower the tab is at its top.
 * @returns {Point[][]}
 */
export const folderOutline = (x, y, w, h, tabWidth, tabHeight, slant) => [
  [
    [x, y + tabHeight],
    [x, y],
    [x + tabWidth - slant, y],
    [x + tabWidth, y + tabHeight],
  ],
  rectangle(x, y + tabHeight, w, h - tabHeight),
];

/**
 * Where a line from `q` to `p` meets the outline of a shape. It is made longer
 * when it ends before that.
 * @param {Point[][]} outline
 * @param {Point} p
 * @param {Point} q Point of the line before `p`.
 * @returns {Point | null} null when the line passes the shape.
 */
export function meetOutline(outline, p, q) {
  const [dx, dy] = [p[0] - q[0], p[1] - q[1]];
  /** Parts of the way from q to p, 1 is at p. @type {number[]} */
  const hits = [];
  let isInside = false;
  for (const polygon of outline) {
    let isWithin = false;
    polygon.forEach((a, i) => {
      const b = polygon[(i + 1) % polygon.length];
      const [ex, ey] = [b[0] - a[0], b[1] - a[1]];
      if (a[1] > q[1] !== b[1] > q[1] && q[0] < a[0] + (ex * (q[1] - a[1])) / ey)
        isWithin = !isWithin;
      const det = ex * dy - ey * dx;
      if (Math.abs(det) < 1e-9) return;
      const [qx, qy] = [a[0] - q[0], a[1] - q[1]];
      const t = (ex * qy - ey * qx) / det;
      const u = (dx * qy - dy * qx) / det;
      if (t >= 0 && u >= 0 && u <= 1) hits.push(t);
    });
    isInside ||= isWithin;
  }
  if (!hits.length) return null;
  // A line to a parent group starts at its content and ends at its inner side.
  const t = isInside ? Math.max(...hits) : Math.min(...hits);
  return [r2(q[0] + dx * t), r2(q[1] + dy * t)];
}

/**
 * Look up a shape definition (falls back to `rectangle`).
 * @param {string} name
 * @returns {ShapeDef}
 */
export function shape(name) {
  return SHAPES[name] ?? SHAPES[ALIASES.get(name) ?? ""] ?? SHAPES.rectangle;
}
