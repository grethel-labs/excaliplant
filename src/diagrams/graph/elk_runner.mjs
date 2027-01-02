/**
 * The only place that talks to ELK. Three jobs:
 *
 * 1. Load `elkjs` lazily. The 1.5 MB bundle costs ~0.85 s to evaluate, and only
 *    graph diagrams need it, so it is imported on the first layout that really
 *    has to run ELK (never for sequence, gantt, mindmap, … and never on a
 *    layout-cache hit).
 * 2. Cache layouts. ELK is deterministic and the dominant cost of a render, so
 *    results are kept in a bounded LRU keyed by the complete ELK input graph
 *    (structure, sizes, labels and every layout option). Anything that is not
 *    part of that graph — theme, seed, colours, stroke style — does not change
 *    the key, so re-rendering the same diagram in another theme is a cache hit.
 * 3. Lay a graph out with simpler settings when the regular ones need more call
 *    stack than the JavaScript engine has, see {@link SIMPLER_OPTIONS}.
 *
 * The key is the serialized graph itself rather than a 32-bit hash: a hash
 * collision would silently return the geometry of a different diagram.
 * @module diagrams/graph/elk_runner
 */

import { ExcaliplantError } from "../../core/errors.mjs";
import { LAYOUT_CACHE_LIMITS } from "../../core/limits.mjs";

/**
 * Layout options for a graph that overflows the call stack. The network simplex
 * placement walks recursively through a helper graph with a node for every node,
 * label and edge, and for every layer an edge passes. In a dense graph the walk is
 * more than 10,000 calls deep. Linear segments need no such walk. Greedy cycle
 * breaking gives dense graphs fewer layers, so edges pass fewer of them.
 */
const SIMPLER_OPTIONS = {
  "elk.layered.nodePlacement.strategy": "LINEAR_SEGMENTS",
  "elk.layered.cycleBreaking.strategy": "GREEDY",
};

/** @type {Promise<any> | null} */
let elkPromise = null;
let elkLoaded = false;

/** @typedef {{ result: any, bytes: number, simplified: boolean }} CacheEntry */
/** Insertion order is recency order: the first key is the least recently used. @type {Map<string, CacheEntry>} */
const cache = new Map();
let cacheBytes = 0;
const stats = { hits: 0, misses: 0, elkRuns: 0 };

/**
 * Load `elkjs` once and create one shared instance. A failed import is not
 * remembered, so a later call can retry.
 * @returns {Promise<any>}
 */
function loadElk() {
  if (!elkPromise) {
    // elkjs ends with `if (typeof document === "undefined" && typeof self !== "undefined")
    // self.onmessage = …`: evaluated inside a Web Worker it installs its own message
    // handler. Loaded lazily, that replaces the handler of the host that runs the
    // library in the worker (the playground), which then never answers again. Put the
    // host's handler back right after ELK has been created, before any message can be
    // dispatched.
    const scope = /** @type {any} */ (globalThis);
    const hostHandler = scope.onmessage;
    elkPromise = import("elkjs/lib/elk.bundled.js")
      .then((mod) => {
        // The worker script is evaluated lazily by the constructor, not by the import.
        const elk = new /** @type {any} */ (mod).default();
        if (scope.onmessage !== hostHandler) scope.onmessage = hostHandler;
        elkLoaded = true;
        return elk;
      })
      .catch((err) => {
        elkPromise = null;
        throw err;
      });
  }
  return elkPromise;
}

/**
 * Whether `elkjs` has been imported in this process (diagnostics and tests).
 * @returns {boolean}
 */
export function isElkLoaded() {
  return elkLoaded;
}

/**
 * Drop every cached layout and reset the counters. Internal; used by tests.
 */
export function clearLayoutCache() {
  cache.clear();
  cacheBytes = 0;
  stats.hits = 0;
  stats.misses = 0;
  stats.elkRuns = 0;
}

/**
 * Cache counters and current size. Internal; used by tests and the benchmark.
 * @returns {{ hits: number, misses: number, elkRuns: number, entries: number, bytes: number }}
 */
export function layoutCacheStats() {
  return { ...stats, entries: cache.size, bytes: cacheBytes };
}

/**
 * Deep copy of plain JSON data (objects, arrays, primitives), which is all ELK
 * produces. Written by hand because `structuredClone` is not available in every
 * host the library is bundled for (the Obsidian bundle runs in a sandbox
 * without it); unlike `JSON.parse(JSON.stringify(x))` it keeps `-0`.
 * @template T
 * @param {T} value
 * @returns {T}
 */
function cloneJson(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return /** @type {any} */ (value.map(cloneJson));
  /** @type {any} */
  const out = {};
  for (const key of Object.keys(value)) out[key] = cloneJson(/** @type {any} */ (value)[key]);
  return out;
}

/**
 * @param {string} key
 * @param {any} result Freshly computed ELK result; a private copy is stored.
 * @param {boolean} simplified Whether it comes from the simpler settings.
 */
function remember(key, result, simplified) {
  const { maxEntries, maxBytes, maxEntryBytes } = LAYOUT_CACHE_LIMITS;
  const bytes = 2 * (key.length + JSON.stringify(result).length);
  if (bytes > maxEntryBytes) return;
  cacheBytes -= cache.get(key)?.bytes ?? 0;
  cache.set(key, { result: cloneJson(result), bytes, simplified });
  cacheBytes += bytes;
  while (cache.size > maxEntries || cacheBytes > maxBytes) {
    const oldest = /** @type {string} */ (cache.keys().next().value);
    cacheBytes -= /** @type {CacheEntry} */ (cache.get(oldest)).bytes;
    cache.delete(oldest);
  }
}

/**
 * Whether the call stack was too small. V8 and JavaScriptCore throw a
 * `RangeError`, which has other uses too, and SpiderMonkey an `InternalError`.
 * @param {any} error
 * @returns {boolean}
 */
function isStackOverflow(error) {
  const message = String(error?.message);
  return (
    (error?.name === "RangeError" && message.includes("call stack")) ||
    (error?.name === "InternalError" && message.includes("recursion"))
  );
}

/**
 * Nodes (without groups) and edges of an ELK graph, as text for people.
 * @param {any} graph
 * @returns {string}
 */
function sizeOf(graph) {
  let nodes = 0;
  const open = [...(graph.children ?? [])];
  for (let node = open.pop(); node; node = open.pop()) {
    if (node.children?.length) for (const child of node.children) open.push(child);
    else nodes++;
  }
  return `${nodes} nodes, ${(graph.edges ?? []).length} edges`;
}

/**
 * Second attempt for a graph that overflowed the stack.
 * @param {any} elk
 * @param {any} graph Unused copy of the input.
 * @returns {Promise<any>}
 */
async function runSimpler(elk, graph) {
  const size = sizeOf(graph);
  Object.assign(graph.layoutOptions, SIMPLER_OPTIONS);
  try {
    stats.elkRuns++;
    return await elk.layout(graph);
  } catch (cause) {
    if (!isStackOverflow(cause)) throw cause;
    throw new ExcaliplantError(
      `The diagram has too many nodes and connections for the layout engine (${size}). ` +
        "Split it into several diagrams or leave out connections.",
      { code: "LAYOUT_TOO_COMPLEX", cause },
    );
  }
}

/**
 * Lay out an ELK graph. ELK writes its result into the object it is given, so
 * callers must pass a graph they will not reuse. The returned object is always
 * private to the caller: on a cache hit it is a deep copy, so mutating it can
 * never change what later renders see.
 *
 * How deep the call stack is depends on the JavaScript engine, so close to the
 * limit one engine gives the regular layout and another one the simpler layout.
 * @param {any} graph ELK input graph (plain JSON; consumed by the call).
 * @param {object} [options]
 * @param {boolean} [options.cache] `false` bypasses the cache entirely.
 * @param {(size: string) => void} [options.onSimplified] Called when the regular
 *   settings overflowed the stack and the result comes from simpler ones. Without
 *   it there is no second attempt and the overflow is thrown.
 * @returns {Promise<any>}
 */
export async function runElk(graph, options = {}) {
  const useCache = options.cache !== false;
  const { onSimplified } = options;
  // The key has to be taken before ELK mutates the graph.
  const key = useCache || onSimplified ? JSON.stringify(graph) : "";
  if (useCache) {
    const hit = cache.get(key);
    if (hit && (onSimplified || !hit.simplified)) {
      cache.delete(key);
      cache.set(key, hit);
      stats.hits++;
      if (hit.simplified) onSimplified?.(sizeOf(hit.result));
      return cloneJson(hit.result);
    }
    stats.misses++;
  }
  const elk = await loadElk();
  stats.elkRuns++;
  let result;
  let simplified = false;
  try {
    result = await elk.layout(graph);
  } catch (err) {
    if (!onSimplified || !isStackOverflow(err)) throw err;
    result = await runSimpler(elk, JSON.parse(key));
    simplified = true;
    onSimplified(sizeOf(result));
  }
  if (useCache) remember(key, result, simplified);
  return result;
}
