// Contracts of `previousLayout`: what exists stays where it is, and what is new
// is placed and connected cleanly around it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { render, renderAll, renderGraph, parse } from "../src/index.mjs";
import { createTheme } from "../src/draw/theme.mjs";
import { arrangeGraph } from "../src/diagrams/graph/arrange.mjs";
import { diffScenes } from "../src/browser/live.mjs";
import { clearLayoutCache, layoutCacheStats } from "../src/diagrams/graph/elk_runner.mjs";
import { layoutGraph } from "../src/diagrams/graph/layout.mjs";
import { segmentInBox } from "../src/layout/labels.mjs";
import { readLayout, snapshotLayout } from "../src/model/layout_snapshot.mjs";
import { prng } from "../scripts/elk-corpus.mjs";

const COMPONENT = { kind: "component" };

/** What a host does between two renders. */
const stored = (layout) => JSON.parse(JSON.stringify(layout));

const notUsed = (result) =>
  result.diagnostics.map((d) => d.message).filter((m) => m.startsWith("previousLayout"));

/** Everything that is wrong with the geometry of a layout. */
function problemsOf(layout) {
  const problems = [];
  const all = [
    ...Object.entries(layout.nodes).map(([id, n]) => ({ id, ...n, isGroup: false })),
    ...Object.entries(layout.groups).map(([id, n]) => ({ id, ...n, isGroup: true })),
  ];
  const byId = new Map(all.map((n) => [n.id, n]));
  const contains = (outer, n) => {
    for (let p = byId.get(n.parent); p; p = byId.get(p.parent)) if (p === outer) return true;
    return false;
  };
  for (const [i, a] of all.entries()) {
    const p = byId.get(a.parent);
    if (
      p &&
      (a.x < p.x - 0.1 ||
        a.y < p.y - 0.1 ||
        a.x + a.width > p.x + p.width + 0.1 ||
        a.y + a.height > p.y + p.height + 0.1)
    )
      problems.push(`${a.id} sticks out of ${p.id}`);
    for (const b of all.slice(i + 1)) {
      if (contains(a, b) || contains(b, a)) continue;
      const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      if (w > 1 && h > 1) problems.push(`${a.id} overlaps ${b.id}`);
    }
  }
  for (const [id, e] of Object.entries(layout.edges)) {
    for (const n of all) {
      if (n.isGroup || n.id === e.from || n.id === e.to) continue;
      const box = { x: n.x + 1.5, y: n.y + 1.5, w: n.width - 3, h: n.height - 3 };
      if (e.points.some((p, i) => i > 0 && segmentInBox(e.points[i - 1], p, box) > 0.5))
        problems.push(`${id} runs through ${n.id}`);
    }
  }
  return problems;
}

/** Nodes (not groups) with another position than before. */
const movedNodes = (before, after) =>
  Object.keys(before.nodes).filter((id) => {
    const [a, b] = [before.nodes[id], after.nodes[id]];
    return b && (a.x !== b.x || a.y !== b.y);
  });

const reroutedEdges = (before, after) =>
  Object.keys(before.edges).filter(
    (id) =>
      after.edges[id] &&
      JSON.stringify(before.edges[id].points) !== JSON.stringify(after.edges[id].points),
  );

// Diagrams that grow by one element at a time. A step adds its lines at the
// mark `'<group>`, or at the end.
const GROWING = {
  network: {
    source: `@startuml
cloud "Internet" as internet
node "Router" as router
node "Firewall" as fw
node "DMZ" as dmz {
  component "Reverse proxy" as proxy
  component "VPN gateway" as vpn
  'dmz
}
node "LAN" as lan {
  node "Switch 1" as sw1
  node "Workstation 1" as pc1
  node "Workstation 2" as pc2
  node "Printer" as printer
  'lan
}
node "Servers" as srv {
  node "Switch 2" as sw2
  component "Web server" as web
  component "App server" as app
  database "Database" as db
  storage "NAS" as nas
  'srv
}
node "IoT" as iot {
  node "Access point" as ap
  component "Camera" as cam
  component "Lamp" as lamp
  'iot
}
internet --> router
router --> fw
fw --> proxy
fw --> vpn
fw --> sw1 : VLAN 10
fw --> sw2 : VLAN 20
fw --> ap : VLAN 30
sw1 --> pc1
sw1 --> pc2
sw1 --> printer
sw2 --> web
sw2 --> app
app --> db
web --> app
sw2 --> nas
proxy --> web : https
ap --> cam
ap --> lamp
db --> nas : backup
'end
@enduml`,
    steps: [
      { lan: 'node "Workstation 3" as pc3', end: "sw1 --> pc3" },
      { iot: 'component "Smart plug" as plug', end: "ap --> plug" },
      { srv: 'component "Cache" as cache', end: "app --> cache" },
      { dmz: 'component "Mail relay" as mail', end: "fw --> mail" },
      { end: 'actor "Admin" as admin\nadmin --> vpn : SSH' },
      { srv: 'component "Monitoring" as mon', end: "mon --> web\nmon --> app\nmon --> db" },
      { lan: 'node "Phone" as phone', end: "sw1 --> phone" },
      { end: 'cloud "CDN" as cdn\ninternet --> cdn' },
      { iot: 'component "Door lock" as door', end: "ap --> door" },
      { srv: 'component "CI runner" as ci' },
    ],
  },
  class: {
    source: `@startuml
package "Shop" as shop {
  class Order {
    +id : int
    +total : Money
    +submit() : void
  }
  class Customer {
    +name : String
    +email : String
  }
  class Product {
    +sku : String
    +price : Money
  }
  'shop
}
package "Payment" as pay {
  class Card
  class Transfer
  'pay
}
interface Repository
class SqlRepository
class Money
Customer "1" --> "*" Order : places
Order "1" *-- "1..*" Product
Order --> Card : paid by
Repository <|.. SqlRepository
SqlRepository ..> Order : stores
Product ..> Money
'end
@enduml`,
    steps: [
      { shop: "class Category {\n+name : String\n}", end: "Product --> Category : in" },
      { pay: "class Paypal", end: "Order --> Paypal" },
      { shop: "class Address", end: 'Customer --> "0..*" Address' },
      { end: "class MemoryRepository\nRepository <|.. MemoryRepository" },
      { shop: "class Coupon {\n+code : String\n}", end: 'Order "*" --> "0..1" Coupon' },
      { end: "enum Currency {\nEUR\nUSD\n}\nMoney --> Currency" },
      { pay: "class Refund", end: "Refund --> Card : reverses" },
      { end: "class OrderEvent\nOrder ..> OrderEvent : emits" },
      { end: "note right of Customer : Personal data" },
      { end: "class EventBus\nOrderEvent --> EventBus" },
    ],
  },
  state: {
    source: `@startuml
[*] --> Draft
Draft : entry / create
state check <<choice>>
Draft --> Review : submit
Review --> check
check --> Approved : [ok]
check --> Draft : [changes]
state Fulfilment {
  [*] --> Picking
  Picking --> Packing
  Packing --> Shipped
  Shipped --> [*]
  'fulfilment
}
Approved --> Fulfilment
Fulfilment --> [*]
'end
@enduml`,
    steps: [
      { end: "check --> Rejected : [no]" },
      { end: "Rejected --> [*]" },
      { end: "Approved --> OnHold : hold\nOnHold --> Approved : resume" },
      { end: "Draft --> Cancelled : cancel" },
      { fulfilment: "Packing --> Damaged : broken" },
      { end: "Cancelled --> [*]" },
      { end: "Review --> Review : remind" },
      { end: "Fulfilment --> Returned : return" },
      { end: "Returned --> Refunded" },
      { end: "Review --> Escalated : timeout\nEscalated --> Review" },
    ],
  },
  pipeline: {
    source: `@startuml
left to right direction
rectangle "Sources" as src {
  component "CRM" as crm
  component "ERP" as erp
  component "Logs" as logs
  'src
}
rectangle "Processing" as proc {
  component "Clean" as clean
  component "Join" as join
  component "Aggregate" as agg
  'proc
}
rectangle "Serving" as out {
  database "Warehouse" as dwh
  component "Dashboards" as bi
  component "API" as api
  'out
}
crm --> clean
erp --> clean : nightly
logs --> clean
clean --> join
join --> agg
agg --> dwh
dwh --> bi
dwh --> api
'end
@enduml`,
    steps: [
      { src: 'component "Web shop" as shop', end: "shop --> clean : clicks" },
      { proc: 'component "Scoring" as ml', end: "join --> ml\nml --> dwh" },
      { out: 'component "CSV export" as export', end: "dwh --> export" },
      { end: 'actor "Analyst" as analyst\nbi --> analyst' },
      { src: 'component "Sensors" as iot', end: "iot --> clean" },
      { end: 'cloud "Partner" as partner\napi --> partner : pulls' },
      { proc: 'component "Quality checks" as dq', end: "clean --> dq" },
      { end: 'queue "Alerts" as alerts\ndq --> alerts' },
      { out: 'component "Catalog" as cat' },
      { end: "note bottom of bi : Every hour" },
    ],
  },
};

/** The source after the first `count` steps. */
function grown({ source, steps }, count) {
  let text = source;
  for (const step of steps.slice(0, count))
    for (const [mark, lines] of Object.entries(step))
      text = text.replace(new RegExp(`^ *'${mark}$`, "m"), (m) => `${lines}\n${m}`);
  return text;
}

for (const [name, diagram] of Object.entries(GROWING)) {
  test(`${name}: ten additions in a row move no node and stay clean`, async () => {
    let previous = await render(diagram.source);
    for (let i = 1; i <= diagram.steps.length; i++) {
      const next = await render(grown(diagram, i), { previousLayout: stored(previous.layout) });
      assert.deepEqual(notUsed(next), []);
      assert.deepEqual(movedNodes(previous.layout, next.layout), [], `step ${i}`);
      assert.deepEqual(problemsOf(next.layout), [], `step ${i}`);
      assert.ok(Object.keys(next.layout.edges).length >= Object.keys(previous.layout.edges).length);
      previous = next;
    }
    // Labels keep off the nodes, also those of new edges.
    for (const edge of previous.model.edges) {
      const l = edge.labelBox;
      if (!l) continue;
      for (const n of previous.model.nodes.values()) {
        if (n.container || n.removed) continue;
        const w = Math.min(l.x + l.width, n.x + n.width) - Math.max(l.x, n.x);
        const h = Math.min(l.y + l.height, n.y + n.height) - Math.max(l.y, n.y);
        assert.ok(w < 1 || h < 1, `label "${edge.label}" covers ${n.id}`);
      }
    }
    // Taking everything out again moves nothing either.
    const back = await render(diagram.source, { previousLayout: stored(previous.layout) });
    assert.deepEqual(notUsed(back), []);
    assert.deepEqual(movedNodes(back.layout, previous.layout), []);
    assert.deepEqual(reroutedEdges(back.layout, previous.layout), []);
  });
}

test("a node added to a diagram of 50 leaves every other element as it was", async () => {
  const nodes = Array.from({ length: 50 }, (_, i) => `component "Service ${i}" as s${i}`);
  const edges = Array.from({ length: 49 }, (_, i) => `s${Math.floor(i / 3)} --> s${i + 1}`);
  const source = (...more) => ["@startuml", ...nodes, ...edges, ...more, "@enduml"].join("\n");
  const before = await render(source());
  const after = await render(source('component "New" as added', "s7 --> added"), {
    previousLayout: stored(before.layout),
  });
  assert.deepEqual(notUsed(after), []);
  assert.deepEqual(problemsOf(after.layout), []);
  const { removed, moved, changed } = diffScenes(before, after);
  assert.deepEqual([removed, moved], [[], []]);
  // The node with the new connection lists the arrow, its drawing is the same.
  const byId = new Map(after.excalidraw.elements.map((e) => [e.id, e]));
  assert.equal(changed.length, 1);
  const [node] = before.excalidraw.elements.filter((e) => e.id === changed[0]);
  const { boundElements } = byId.get(node.id);
  assert.equal(node.customData.excaliplantElement.id, "s7");
  assert.deepEqual({ ...byId.get(node.id), boundElements: null }, { ...node, boundElements: null });
  assert.equal(boundElements.length, node.boundElements.length + 1);
});

test("a render with its own layout is identical and needs no ELK run", async () => {
  for (const diagram of Object.values(GROWING)) {
    const source = grown(diagram, 10);
    const first = await render(source, { theme: "plain" });
    clearLayoutCache();
    const { elkRuns } = layoutCacheStats();
    const second = await render(source, { theme: "plain", previousLayout: stored(first.layout) });
    assert.equal(layoutCacheStats().elkRuns, elkRuns);
    assert.deepEqual(second.excalidraw, first.excalidraw);
    assert.deepEqual(second.layout, first.layout);
  }
});

/** A random diagram as data, so that tests can edit it. */
function randomDiagram(seed) {
  const r = prng(seed * 7919 + 3);
  const count = r.int(4, 30);
  const groups = Array.from({ length: r.int(0, Math.floor(count / 5)) }, (_, i) => ({
    id: `G${i}`,
    parent: i && r.chance(0.35) ? `G${r.int(0, i - 1)}` : null,
    keyword: r.pick(["package", "node", "rectangle", "frame"]),
  }));
  const nodes = Array.from({ length: count }, (_, i) => ({
    id: `N${i}`,
    parent: groups.length && r.chance(0.7) ? r.pick(groups).id : null,
    keyword: r.pick(["component", "node", "database", "actor", "interface", "usecase", "cloud"]),
    label: `${r.pick(["Name", "A longer name here", "X"])} ${i}`,
  }));
  const edges = Array.from({ length: r.int(count >> 1, count + 5) }, () => {
    const from = r.int(0, count - 1);
    const to = Math.min(count - 1, from + r.int(0, 6));
    const label = r.chance(0.3) ? r.pick(["uses", "calls it", "a longer label"]) : "";
    return { from: `N${from}`, to: `N${to}`, label };
  });
  if (groups.length) edges.push({ from: "N0", to: r.pick(groups).id, label: "" });
  return { r, lr: r.chance(0.4), groups, nodes, edges };
}

function sourceOf({ lr, groups, nodes, edges }) {
  const lines = ["@startuml", ...(lr ? ["left to right direction"] : [])];
  const walk = (parent) => {
    for (const n of nodes)
      if (n.parent === parent) lines.push(`${n.keyword} "${n.label}" as ${n.id}`);
    for (const g of groups) {
      if (g.parent !== parent) continue;
      lines.push(`${g.keyword} "Title of ${g.id}" as ${g.id} {`);
      walk(g.id);
      lines.push("}");
    }
  };
  walk(null);
  for (const e of edges) lines.push(`${e.from} --> ${e.to}${e.label && ` : ${e.label}`}`);
  return lines.concat("@enduml").join("\n");
}

/** One edit that a person could make. */
function edit(d, id) {
  const { r } = d;
  const isInside = (x, g) => {
    for (let p = x.parent; p; p = d.groups.find((o) => o.id === p)?.parent)
      if (p === g.id) return true;
    return false;
  };
  const component = (nodeId, parent, label = `New ${nodeId}`) =>
    d.nodes.push({ id: nodeId, parent, keyword: "component", label });
  const kinds = {
    "add a node": () => {
      const other = r.pick(d.nodes).id;
      component(id, d.groups.length && r.chance(0.6) ? r.pick(d.groups).id : null);
      d.edges.push({ from: other, to: id, label: r.chance(0.4) ? "new link" : "" });
    },
    "add a group": () => {
      d.edges.push({ from: r.pick(d.nodes).id, to: `${id}n0`, label: "" });
      d.groups.push({ id, parent: null, keyword: "package" });
      for (let i = 0; i < 4; i++) component(`${id}n${i}`, id);
      for (let i = 1; i < 4; i++)
        d.edges.push({ from: `${id}n${i - 1}`, to: `${id}n${i}`, label: "" });
    },
    "wrap nodes in a group": () => {
      d.groups.push({ id, parent: null, keyword: "node" });
      for (const n of d.nodes) if (!n.parent && r.chance(0.3)) n.parent = id;
    },
    "remove a group around its content": () => {
      const g = r.pick(d.groups);
      if (!g) return;
      d.groups = d.groups.filter((x) => x !== g);
      for (const x of [...d.nodes, ...d.groups]) if (x.parent === g.id) x.parent = g.parent;
      d.edges = d.edges.filter((e) => e.from !== g.id && e.to !== g.id);
    },
    "move a node": () => {
      if (d.groups.length) r.pick(d.nodes).parent = r.pick(d.groups).id;
    },
    "move a group": () => {
      if (d.groups.length < 2) return;
      const [g, into] = [r.pick(d.groups), r.pick(d.groups)];
      if (g !== into && !isInside(into, g)) g.parent = into.id;
    },
    "rename a node": () => {
      r.pick(d.nodes).label = "A much longer label than before";
    },
    "remove a node": () => {
      const n = r.pick(d.nodes);
      if (d.nodes.length < 3) return;
      d.nodes = d.nodes.filter((x) => x !== n);
      d.edges = d.edges.filter((e) => e.from !== n.id && e.to !== n.id);
    },
    "collapse a group": () => {
      const g = r.pick(d.groups);
      if (!g) return;
      const gone = new Set([...d.nodes, ...d.groups].filter((x) => isInside(x, g)));
      const ids = new Set([...gone].map((x) => x.id));
      const end = (/** @type {string} */ x) => (ids.has(x) ? g.id : x);
      d.nodes = d.nodes.filter((x) => !gone.has(x));
      d.groups = d.groups.filter((x) => !gone.has(x) && x !== g);
      component(g.id, g.parent);
      d.edges = d.edges.map((e) => ({ ...e, from: end(e.from), to: end(e.to) }));
      d.edges = d.edges.filter((e) => e.from !== e.to);
    },
    "expand a node": () => {
      const n = r.pick(d.nodes);
      d.nodes = d.nodes.filter((x) => x !== n);
      d.groups.push({ id: n.id, parent: n.parent, keyword: "package" });
      for (let i = 0; i < 5; i++) component(`${id}n${i}`, n.id);
      d.edges.push({ from: `${id}n0`, to: `${id}n1`, label: "x" });
    },
    "add edges": () => {
      const n = r.pick(d.nodes).id;
      d.edges.push({ from: n, to: n, label: "self" });
      d.edges.push({ from: r.pick(d.nodes).id, to: r.pick(d.nodes).id, label: "" });
    },
  };
  const kind = r.pick(Object.keys(kinds));
  kinds[kind]();
  return kind;
}

test("random edits of random diagrams stay clean and deterministic", async () => {
  for (let seed = 0; seed < 50; seed++) {
    const d = randomDiagram(seed);
    let previous = await render(sourceOf(d), COMPONENT);
    for (let step = 0; step < 6; step++) {
      const kind = edit(d, `X${step}`);
      const source = sourceOf(d);
      const options = { ...COMPONENT, previousLayout: stored(previous.layout) };
      const next = await render(source, options);
      const where = `seed ${seed}, step ${step}, ${kind}`;
      assert.deepEqual(notUsed(next), [], where);
      assert.deepEqual(problemsOf(next.layout), [], where);
      if (kind.startsWith("remove")) {
        assert.deepEqual(movedNodes(previous.layout, next.layout), [], where);
      }
      if (step === 0) {
        const again = await render(source, { ...options, layoutCache: false });
        assert.deepEqual(again.excalidraw, next.excalidraw, where);
      }
      previous = next;
    }
  }
});

test("a growing group pushes its neighbours away to the side where they were", async () => {
  const source = (content) => `@startuml
node "Shop" as shop ${content}
node "Mail" as mail
database "Backup" as backup
actor User
User --> shop
User --> mail
shop --> backup
mail --> backup
@enduml`;
  const collapsed = await render(source(""), COMPONENT);
  const { shop, mail, backup } = collapsed.layout.nodes;
  assert.ok(mail.x > shop.x + shop.width && backup.y > shop.y + shop.height);
  const parts = Array.from({ length: 6 }, (_, i) => `component "Part ${i}" as p${i}`);
  const expanded = await render(source(`{\n${parts.join("\n")}\np0 --> p1\np1 --> p2\n}`), {
    ...COMPONENT,
    previousLayout: stored(collapsed.layout),
  });
  assert.deepEqual(problemsOf(expanded.layout), []);
  const group = expanded.layout.groups.shop;
  assert.deepEqual([group.x, group.y], [shop.x, shop.y], "the upper left corner stays");
  assert.ok(expanded.layout.nodes.mail.x > group.x + group.width);
  assert.equal(expanded.layout.nodes.mail.y, mail.y);
  assert.ok(expanded.layout.nodes.backup.y > group.y + group.height);
  assert.deepEqual(movedNodes(collapsed.layout, expanded.layout), ["mail", "backup"]);

  const again = await render(source(""), {
    ...COMPONENT,
    previousLayout: stored(expanded.layout),
  });
  assert.deepEqual(movedNodes(expanded.layout, again.layout), [], "collapsing moves nothing");
  assert.deepEqual([again.layout.nodes.shop.x, again.layout.nodes.shop.y], [shop.x, shop.y]);
});

test("new nodes that belong together are arranged as one block", async () => {
  const source = (more) => `@startuml\ncomponent A\ncomponent B\nA --> B\n${more}@enduml`;
  const before = await render(source(""));
  const after = await render(
    source("component C\ncomponent D\ncomponent E\nC --> D\nC --> E\nB --> C\n"),
    { previousLayout: stored(before.layout) },
  );
  assert.deepEqual(problemsOf(after.layout), []);
  const { A, B, C, D, E } = after.layout.nodes;
  assert.deepEqual([A.x, B.x], [before.layout.nodes.A.x, before.layout.nodes.B.x]);
  assert.ok(C.y > B.y + B.height, "the block follows the node it is connected to");
  assert.equal(D.y, E.y);
  assert.ok(D.y > C.y + C.height);
});

test("the scene keeps its place when something new lies before the first node", async () => {
  const source = (more) => `@startuml\nnode A\nnode B\nA --> B\n${more}@enduml`;
  const before = await render(source(""));
  const after = await render(source("node First\nFirst --> A\n"), {
    previousLayout: stored(before.layout),
  });
  const boxOf = (result, id) => {
    const element = result.excalidraw.elements.find(
      (e) => e.customData?.excaliplantElement?.id === id,
    );
    return [element.x, element.y];
  };
  assert.deepEqual(boxOf(after, "A"), boxOf(before, "A"));
  assert.deepEqual(after.layout.origin, before.layout.origin);
  assert.ok(Math.min(...after.excalidraw.elements.map((e) => e.y)) < 0);
  // The picture shows everything all the same.
  const [, , width, height] = (await after.toSvg({ embedFont: false }))
    .match(/viewBox="([^"]+)"/)[1]
    .split(" ")
    .map(Number);
  assert.ok(height > width);
});

test("graph data keeps its layout by the IDs of the data", async () => {
  const data = {
    version: 1,
    nodes: [{ id: "a" }, { id: "b" }, { id: "c" }],
    edges: [
      { id: "first", from: "a", to: "b", label: "one" },
      { from: "a", to: "c" },
    ],
  };
  const before = await renderGraph(data);
  assert.deepEqual(Object.keys(before.layout.edges), ["first", "a->c#1"]);
  data.nodes.unshift({ id: "z" });
  data.edges.unshift({ from: "b", to: "z", label: "**new**" });
  const after = await renderGraph(data, { previousLayout: stored(before.layout) });
  assert.deepEqual(notUsed(after), []);
  assert.deepEqual(problemsOf(after.layout), []);
  assert.deepEqual(movedNodes(before.layout, after.layout), []);
  assert.deepEqual(reroutedEdges(before.layout, after.layout), []);
});

test("diagrams without a graph layout return no layout and say when one is passed", async () => {
  const sequence = "@startuml\nAlice -> Bob : hi\n@enduml";
  const plain = await render(sequence);
  assert.equal(plain.layout, null);
  assert.deepEqual(plain.diagnostics, []);
  assert.deepEqual((await render(sequence, { previousLayout: null })).diagnostics, []);
  const { layout } = await render("@startuml\nclass A\n@enduml");
  const passed = await render(sequence, { previousLayout: layout });
  assert.deepEqual(notUsed(passed), ["previousLayout has no effect on sequence diagrams"]);
  assert.deepEqual(passed.excalidraw, plain.excalidraw);
});

test("a layout that does not fit leads to a new layout with a diagnostic", async () => {
  const source = "@startuml\nclass A\nclass B\nA --> B : uses\n@enduml";
  const fresh = await render(source);
  const cases = [
    ["an earlier version", { ...fresh.layout, version: 0 }, /version 0 is not supported/],
    ["another direction", { ...fresh.layout, direction: "LR" }, /another direction/],
    ["another diagram", (await render("@startuml\nclass X\n@enduml")).layout, /no node of this/],
  ];
  for (const [name, previousLayout, message] of cases) {
    const result = await render(source, { previousLayout });
    assert.equal(notUsed(result).length, 1, name);
    assert.match(notUsed(result)[0], message);
    assert.deepEqual(result.excalidraw, fresh.excalidraw, name);
    assert.deepEqual(result.layout, fresh.layout, name);
  }
  // Every block of a document gets the same options.
  const [first, second] = await renderAll(`${source}\n@startuml\nclass X\n@enduml`, {
    previousLayout: fresh.layout,
  });
  assert.deepEqual([notUsed(first).length, notUsed(second).length], [0, 1]);
});

// The function behind `previousLayout`, with what only later options need.

/** A laid-out model and what `arrangeGraph` needs to keep all of it. */
async function arranged(source) {
  const { model } = parse(source, COMPONENT);
  await layoutGraph(model, createTheme("sketch"));
  const snapshot = snapshotLayout(model, { x: 0, y: 0 });
  const { nodes, routes } = readLayout(snapshot, model);
  const input = {
    nodes,
    routes,
    nodeSpacing: 44,
    layerSpacing: 52,
    layoutPart: async () => assert.fail("there are no new parts"),
  };
  /** @param {string} id @param {object} change */
  const put = (id, change) => {
    const node = model.nodes.get(id);
    nodes.set(node, { ...nodes.get(node), exact: true, ...change });
  };
  return { model, snapshot, input, put };
}

const PLACED = `@startuml
package P {
  component a
  component b
  component c
}
component d
a --> b
b --> c
c --> d
@enduml`;

test("exact positions may overlap each other and lie outside of their group", async () => {
  const { model, snapshot, input, put } = await arranged(PLACED);
  const { a, d } = snapshot.nodes;
  put("b", { x: a.x + 10, y: a.y + 10 });
  put("a", {});
  put("c", { x: d.x + 400, y: d.y });
  assert.equal(await arrangeGraph(model, input), null);
  const after = snapshotLayout(model, { x: 0, y: 0 });
  assert.deepEqual([after.nodes.b.x, after.nodes.b.y], [a.x + 10, a.y + 10]);
  assert.deepEqual([after.nodes.a.x, after.nodes.a.y], [a.x, a.y]);
  assert.deepEqual([after.nodes.c.x, after.nodes.c.y], [d.x + 400, d.y]);
  assert.deepEqual(after.groups.P, snapshot.groups.P, "the group does not follow");
  assert.equal(Object.keys(after.edges).length, 3, "every edge has a route");
});

test("other nodes make way for an exact position", async () => {
  const { model, snapshot, input, put } = await arranged(PLACED);
  const { d } = snapshot.nodes;
  put("d", { x: snapshot.nodes.b.x + 5, y: snapshot.nodes.b.y });
  assert.equal(await arrangeGraph(model, input), null);
  const after = snapshotLayout(model, { x: 0, y: 0 });
  assert.equal(after.nodes.d.x, snapshot.nodes.b.x + 5);
  assert.notDeepEqual(after.nodes.d, d);
  const { b, d: now } = after.nodes;
  const apart =
    b.x >= now.x + now.width ||
    now.x >= b.x + b.width ||
    b.y >= now.y + now.height ||
    now.y >= b.y + b.height;
  assert.ok(apart);
});

test("the work is limited, and a thousand nodes stay well within the limit", async () => {
  const { model, input } = await arranged(PLACED);
  assert.match(
    (await arrangeGraph(model, { ...input, maxWork: 5 })) ?? "",
    /too much work for a diagram of this size/,
  );

  const count = 1000;
  const lines = Array.from({ length: count }, (_, i) => `component "Service ${i}" as s${i}`);
  const nodes = {};
  for (let i = 0; i < count; i++) {
    nodes[`s${i}`] = {
      x: (i % 40) * 180,
      y: Math.floor(i / 40) * 120,
      width: 120,
      height: 44,
      parent: null,
    };
    if (i >= 40) lines.push(`s${i - 40} --> s${i}`);
  }
  const previousLayout = {
    version: 1,
    direction: "TB",
    origin: { x: 0, y: 0 },
    nodes,
    groups: {},
    edges: {},
  };
  const source = ["@startuml", ...lines, "component new", "s500 --> new", "@enduml"].join("\n");
  const result = await render(source, { ...COMPONENT, previousLayout });
  assert.deepEqual(notUsed(result), []);
  assert.deepEqual(movedNodes(previousLayout, result.layout), []);
  assert.equal(Object.keys(result.layout.edges).length, count - 40 + 1);
});
