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
    moved: 245,
    way: 57350,
    turned: 104,
    rerouted: 135,
    shift: 2730,
    merged: 423,
    mergedUnrelated: 0,
    crossings: 266,
    titles: 6,
    labels: 30,
    shortHeads: 126,
    close: 3,
    hugging: 1610,
    borders: 1240,
    foreign: 1,
    leaving: 3,
    offCentre: 78,
    jogs: 10,
    against: 128,
    sideways: 442,
    loose: 76,
    uneven: 151,
    length: 490000,
    bends: 1290,
  },
  "add a node": {
    moved: 8,
    way: 374,
    turned: 0,
    rerouted: 22,
    shift: 1570,
    merged: 964,
    mergedUnrelated: 34,
    crossings: 386,
    titles: 5,
    labels: 40,
    shortHeads: 169,
    close: 2,
    hugging: 3470,
    borders: 2310,
    foreign: 0,
    leaving: 0,
    offCentre: 63,
    jogs: 9,
    against: 186,
    sideways: 391,
    loose: 80,
    uneven: 221,
    length: 563510,
    bends: 1620,
  },
  "label an edge": {
    moved: 13,
    way: 409,
    turned: 0,
    rerouted: 30,
    shift: 1,
    merged: 863,
    mergedUnrelated: 91,
    crossings: 146,
    titles: 7,
    labels: 42,
    shortHeads: 131,
    close: 2,
    hugging: 861,
    borders: 1430,
    foreign: 0,
    leaving: 3,
    offCentre: 45,
    jogs: 3,
    against: 96,
    sideways: 206,
    loose: 84,
    uneven: 191,
    length: 481920,
    bends: 1310,
  },
  "expand a node": {
    moved: 2560,
    way: 578920,
    turned: 500,
    rerouted: 508,
    shift: 41,
    merged: 72,
    mergedUnrelated: 0,
    crossings: 279,
    titles: 1,
    labels: 30,
    shortHeads: 175,
    close: 1,
    hugging: 2040,
    borders: 1230,
    foreign: 5,
    leaving: 2,
    offCentre: 208,
    jogs: 4,
    against: 106,
    sideways: 535,
    loose: 52,
    uneven: 130,
    length: 561730,
    bends: 1140,
  },
  "add a note": {
    moved: 2,
    way: 53,
    turned: 0,
    rerouted: 17,
    shift: 2020,
    merged: 805,
    mergedUnrelated: 0,
    crossings: 224,
    titles: 4,
    labels: 39,
    shortHeads: 161,
    close: 2,
    hugging: 3560,
    borders: 3240,
    foreign: 0,
    leaving: 0,
    offCentre: 65,
    jogs: 7,
    against: 162,
    sideways: 661,
    loose: 80,
    uneven: 214,
    length: 501990,
    bends: 1420,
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
      add(fresh, qualityOf(await render(sourceOf(d), COMPONENT)));
    }
    if (process.env.LIMITS) console.log(JSON.stringify({ name, kept, fresh }));
    const over = Object.entries(limits).filter(([key, limit]) => !(kept[key] <= limit));
    const text = over.map(([key, limit]) => `${key} ${Math.round(kept[key])} instead of ${limit}`);
    assert.deepEqual(text, []);
    assert.ok(kept.merged <= fresh.merged, "no more merged lines than in new layouts");
    assert.ok(kept.mergedUnrelated <= fresh.mergedUnrelated);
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
