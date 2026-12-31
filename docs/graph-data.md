# Graph data

Applications that already hold their systems as data can draw them without
writing PlantUML. `renderGraph(data, options)` takes a plain object, checks it
and draws it with the layout and drawing code of every graph diagram. It
returns the same `RenderResult` as `render()`. No PlantUML text is generated,
so names never need escaping.

Graph data is not `@startjson`. `@startjson` draws any JSON document as a
tree of tables. Graph data describes nodes and edges and is drawn like a
component diagram. In the CLI it is selected with `--graph-data`.

The [JSON Schema](graph-data.schema.json) describes the format. The package
ships it as `@grethel-labs/excaliplant/graph-data.schema.json`. TypeScript
types are exported as `GraphData`, `GraphDataNode`, `GraphDataEdge`,
`GraphDataColors`, `GraphDataEdgeColors`, `GraphDataShape` and
`GraphDataHead`; the render options are `GraphOptions`.

## Example

```json
{
  "version": 1,
  "title": "Office network",
  "direction": "LR",
  "nodes": [
    { "id": "internet", "label": "Internet", "shape": "cloud" },
    { "id": "office", "label": "Office", "shape": "package" },
    {
      "id": "router",
      "label": "Router",
      "parent": "office",
      "tooltip": "Uplink and firewall",
      "classes": ["device"],
      "colors": { "fill": "#eef", "stroke": "navy" },
      "lineWidth": 2
    },
    { "id": "nas", "label": "NAS", "parent": "office", "shape": "database", "hook": "nas" }
  ],
  "edges": [
    { "from": "internet", "to": "router", "label": "1 Gbit/s", "endHead": "arrow" },
    { "id": "lan", "from": "router", "to": "nas", "line": "dashed", "colors": { "stroke": "teal" } }
  ]
}
```

```js
import { readFileSync } from "node:fs";
import { renderGraph } from "@grethel-labs/excaliplant";

const data = JSON.parse(readFileSync("network.json", "utf8"));
const result = await renderGraph(data, { theme: "plain" });
const svg = await result.toSvg({ interactive: true });
```

```sh
npx excaliplant --graph-data network.json -o network.svg
```

When the data changes, pass the `layout` of the last result to keep the picture
[stable](../README.md#stable-layout):
`renderGraph(data, { previousLayout: result.layout })`.

## Format

The top level has `version` (always `1`) and `nodes`. `edges`, `title` and
`direction` (`TB` or `LR`, default `TB`) are optional.

Every optional field may be `null`, which means the same as leaving it out.

**Nodes** need an `id`. Everything else is optional.

| Field         | Meaning                                                                                              |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| `id`          | Your stable ID. Unique among nodes, at most 256 characters, no control characters.                   |
| `label`       | Text in the node. Defaults to the ID.                                                                |
| `shape`       | The PlantUML element keyword to draw like: `rectangle` (default), `cloud`, and so on.                |
| `parent`      | ID of the group that contains the node, or `null`. A node with children is a group.                  |
| `group`       | `true` draws the node as a group even without children. `false` on a node with children is an error. |
| `description` | A second text block under the label.                                                                 |
| `stereotypes` | Strings shown as `«name»` above the label. Shown as written, also `C4`.                              |
| `link`        | An `http:`, `https:` or `mailto:` URL.                                                               |
| `tooltip`     | Plain text tooltip.                                                                                  |
| `classes`     | [Hook](hooks.md) classes. Duplicates are merged.                                                     |
| `hook`        | [Hook](hooks.md) ID, unique in the document.                                                         |
| `colors`      | `fill`, `stroke` and `text`. See below.                                                              |
| `line`        | `solid` (default), `dashed` or `dotted`.                                                             |
| `lineWidth`   | Width of the outline, above 0 and at most 20.                                                        |
| `status`      | `{ "state": "ok", "text": "…" }`, see [status and badges](status.md).                                |
| `badges`      | Up to 4 short texts, see [status and badges](status.md).                                             |
| `position`    | `{ "x": 240, "y": 80 }`, the upper left corner. See [stored positions](drag.md#stored-positions).    |

A colour is a colour name such as `red`, `transparent`, or `#rgb`, `#rrggbb` or
`#rrggbbaa`. Nothing else is a colour: `red-ish`, `red/blue`, `rgb(...)` and
gradients are errors that name the field.

The shapes are `actor`, `agent`, `artifact`, `boundary`, `card`, `circle`,
`cloud`, `collections`, `component`, `control`, `database`, `entity`, `file`,
`folder`, `frame`, `hexagon`, `interface`, `label`, `node`, `package`,
`person`, `process`, `queue`, `rectangle`, `stack`, `storage`, `usecase`,
`action` and `port`. `package`, `folder` and `frame` are always drawn as groups.
Groups nest at most 64 levels deep, and a parent chain must not form a cycle.
A child can come before its group in the list.
Groups can be [collapsed](groups.md) with the option `collapsed`.

**Edges** need `from` and `to`, the IDs of two nodes or groups.

| Field                  | Meaning                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------ |
| `id`                   | Your stable ID. Unique among edges. Without it the edge is `<from>-><to>#<n>`.                   |
| `label`                | Text on the edge.                                                                                |
| `fromLabel`, `toLabel` | Text near the start and the end, such as a multiplicity.                                         |
| `line`                 | `solid` (default), `dashed` or `dotted`.                                                         |
| `lineWidth`            | Width of the line, above 0 and at most 20.                                                       |
| `startHead`, `endHead` | An arrowhead such as `arrow`, `triangle_outline`, `diamond` or `crowfoot_many`. None by default. |
| `classes`, `hook`      | As on nodes.                                                                                     |
| `colors`               | `stroke` colours the line and its labels. Colours are written as on nodes.                       |

In `<from>-><to>#<n>`, `n` counts the edges without an `id` of the same ordered
pair in source order, starting at 1. The label is not part of the ID. Give an edge an `id`
when it must keep its ID while other edges between the same nodes change. The
ID is the one that [hooks](hooks.md) and `customData.excaliplantElement` show on the drawn
elements. An `id` that equals the default ID of another edge is allowed; two
edges with the same `id` are an error.

## Text is shown as written

Labels, descriptions, stereotypes, titles and tooltips are plain text. A
`\n` in a JSON string is a line break. Nothing else has a meaning: `**bold**`,
`<b>`, `<br>`, `[[url]]`, lines that start with `*`, `#`, `=`, `|` or `----`,
and text that looks like PlantUML all appear as typed. Use the `link` field to
make a node a link. Control characters other than tab and line break are
removed, with a diagnostic. This includes U+FFFE and U+FFFF.

Long lines wrap automatically: node texts at about 360 pixels and edge labels
at about 220 pixels. Line breaks that you write are kept.

## Hooks and tooltips

`classes` and `hook` bind a node or edge to the [element hook](hooks.md)
system. The hook gets the default hover and click styles of the theme. A node
that has a `tooltip` gets the same tooltip as a PlantUML `@tooltip`.

## Errors, limits and unknown fields

Invalid data throws a `GraphDataError` whose message starts with the JSON path
and whose `path` property holds it, for example
`nodes[3].parent: unknown node "gateway"`. It reports a wrong type, a wrong
colour, a duplicate ID, an unknown parent or endpoint and a parent cycle. Use
`error.code` (`INVALID_GRAPH_DATA`) to tell it from other errors. The
`version` is checked first.

Everything that is too long or too many throws a `LimitError` whose message
starts with the path, for example `nodes[3].label: longer than 4000 characters`
or `nodes: more than 5000 entries`. This covers IDs (256 characters), links
(2048), hook names (64), lists such as `classes` (32 entries), and the render
option `limits`: `maxNodes`, `maxEdges`, `maxTextLength` per text,
`maxInputBytes` as the total number of text characters (links count too),
and `maxElements`. Groups nested more than 64 levels deep are also a
`LimitError`.

Fields the format does not define are ignored and reported in
`result.diagnostics`, with the field itself as the path, such as
`nodes[0].status: unknown field`. With `strict: true` (`--strict` in the CLI)
they throw instead. The `$schema` field is ignored on purpose, so that editors
can link the JSON Schema.

## Differences from PlantUML

- `renderGraph` takes an object. The CLI parses the file with `JSON.parse`.
- Nodes are found by ID only. A label is never an alias: two nodes can have the
  same label, and a label can equal another node's ID.
- Edges have no heads unless `startHead` or `endHead` is set.
- `kind` of the result is `graph`. The same graph written in PlantUML and as
  graph data has the same geometry.
