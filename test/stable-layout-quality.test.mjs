// How kept layouts look after some edits, measured over many diagrams. Every
// rule of the arrangement and of the router shows in at least one of the
// numbers, see `qualityOf` and `changeOf` for what they mean.

import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { render, renderAll } from "../src/index.mjs";
import { exampleSources, randomSources, testSources, variantsOf } from "../scripts/elk-corpus.mjs";
import {
  changeOf,
  edit,
  problemsOf,
  qualityOf,
  randomDiagram,
  sourceOf,
} from "./graph_geometry.mjs";

const COMPONENT = { kind: "component", theme: "plain" };

/** What a host does between two renders. */
const stored = (layout) => JSON.parse(JSON.stringify(layout));

const add = (sums, numbers) => {
  for (const [key, n] of Object.entries(numbers)) sums[key] = (sums[key] ?? 0) + n;
};

/**
 * Sums over 60 diagrams with five edits each, by kind of edit. The limits are
 * the numbers of this version with little slack. When a change makes some of
 * them better and others worse, look at the pictures before changing a limit.
 */
const LIMITS = {
  "any edit": {
    moved: 255,
    way: 57370,
    turned: 97,
    rerouted: 139,
    shift: 2810,
    merged: 140,
    mergedUnrelated: 0,
    crossings: 261,
    titles: 7,
    labels: 3,
    shortHeads: 8,
    close: 5,
    hugging: 1950,
    borders: 1540,
    foreign: 1,
    leaving: 2,
    offCentre: 66,
    jogs: 7,
    against: 127,
    sideways: 600,
    loose: 81,
    uneven: 146,
    length: 506940,
    bends: 1500,
  },
  "add a node": {
    moved: 10,
    way: 450,
    turned: 0,
    rerouted: 23,
    shift: 1700,
    merged: 134,
    mergedUnrelated: 13,
    crossings: 380,
    titles: 6,
    labels: 4,
    shortHeads: 18,
    close: 4,
    hugging: 3880,
    borders: 2300,
    foreign: 0,
    leaving: 1,
    offCentre: 55,
    jogs: 8,
    against: 184,
    sideways: 620,
    loose: 84,
    uneven: 214,
    length: 578720,
    bends: 1870,
  },
  "label an edge": {
    moved: 20,
    way: 720,
    turned: 1,
    rerouted: 7,
    shift: 69,
    merged: 0,
    mergedUnrelated: 0,
    crossings: 145,
    titles: 6,
    labels: 9,
    shortHeads: 8,
    close: 4,
    hugging: 590,
    borders: 1420,
    foreign: 0,
    leaving: 2,
    offCentre: 33,
    jogs: 5,
    against: 95,
    sideways: 400,
    loose: 83,
    uneven: 183,
    length: 495320,
    bends: 1520,
  },
  "expand a node": {
    moved: 2600,
    way: 588810,
    turned: 520,
    rerouted: 520,
    shift: 118,
    merged: 103,
    mergedUnrelated: 32,
    crossings: 298,
    titles: 1,
    labels: 7,
    shortHeads: 21,
    close: 2,
    hugging: 2050,
    borders: 1150,
    foreign: 5,
    leaving: 5,
    offCentre: 196,
    jogs: 6,
    against: 106,
    sideways: 740,
    loose: 58,
    uneven: 123,
    length: 589690,
    bends: 1450,
  },
  "add a note": {
    moved: 7,
    way: 198,
    turned: 0,
    rerouted: 16,
    shift: 2020,
    merged: 22,
    mergedUnrelated: 22,
    crossings: 230,
    titles: 4,
    labels: 2,
    shortHeads: 6,
    close: 4,
    hugging: 3800,
    borders: 3220,
    foreign: 0,
    leaving: 0,
    offCentre: 49,
    jogs: 4,
    against: 157,
    sideways: 880,
    loose: 84,
    uneven: 203,
    length: 515100,
    bends: 1670,
  },
};

for (const [name, limits] of Object.entries(LIMITS)) {
  test(`drawings stay readable: ${name}`, async () => {
    const kept = {};
    const fresh = {};
    for (let seed = 1000; seed < 1060; seed++) {
      const d = randomDiagram(seed);
      let previous = await render(sourceOf(d), COMPONENT);
      for (let step = 0; step < 5; step++) {
        edit(d, `X${step}`, name === "any edit" ? undefined : name);
        const options = { ...COMPONENT, previousLayout: stored(previous.layout) };
        const next = await render(sourceOf(d), options);
        assert.deepEqual(problemsOf(next.layout), [], `seed ${seed}, step ${step}`);
        add(kept, changeOf(previous.layout, next.layout));
        previous = next;
      }
      add(kept, qualityOf(previous));
      // For comparison. New layouts have no merged lines, kept ones trade a few for short ways.
      if (process.env.LIMITS) add(fresh, qualityOf(await render(sourceOf(d), COMPONENT)));
    }
    if (process.env.LIMITS) console.log(JSON.stringify({ name, kept, fresh }));
    const over = Object.entries(limits).filter(([key, limit]) => !(kept[key] <= limit));
    const text = over.map(([key, limit]) => `${key} ${Math.round(kept[key])} instead of ${limit}`);
    assert.deepEqual(text, []);
  });
}

test("every diagram is reproduced from its own layout", async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const written = [...exampleSources(root), ...testSources(root)];
  const random = Array.from({ length: 80 }, (_, i) => {
    const d = randomDiagram(3000 + i);
    // Titles that are wider than the group, which gets no wider for them.
    d.groups.forEach((g, k) => (g.title = k % 2 ? "Kitchen and dining room" : `Hall ${k}`));
    return { name: `random ${i}`, src: sourceOf(d), kind: "component" };
  });
  let count = 0;
  for (const { name, src, kind } of [
    ...written,
    ...variantsOf(written),
    ...randomSources(80),
    ...random,
  ]) {
    const first = await renderAll(src, { theme: "plain", kind }).catch(() => []);
    for (const [i, { layout, excalidraw }] of first.entries()) {
      if (!layout) continue;
      const options = { theme: "plain", kind, previousLayout: stored(layout) };
      const second = (await renderAll(src, options))[i];
      assert.deepEqual(second.layout, layout, name);
      assert.deepEqual(second.excalidraw, excalidraw, name);
      count++;
    }
  }
  assert.ok(count > 300, `${count} diagrams`);
});
