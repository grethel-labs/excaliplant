/**
 * Error types raised by the pipeline.
 * @module core/errors
 */

/**
 * Base class for every error thrown by excaliplant.
 * @public
 */
export class ExcaliplantError extends Error {
  /**
   * @param {string} message
   * @param {{ line?: number, code?: string, cause?: unknown }} [details]
   */
  constructor(message, details = {}) {
    super(details.line ? `${message} (line ${details.line})` : message, { cause: details.cause });
    this.name = "ExcaliplantError";
    /** Source line number (1-based) when known. */
    this.line = details.line ?? null;
    /** Stable machine-readable code. */
    this.code = details.code ?? "EXCALIPLANT_ERROR";
  }
}

/**
 * Raised when the source cannot be parsed (syntax error, strict mode, preprocessor failure).
 * @public
 */
export class ParseError extends ExcaliplantError {
  /**
   * @param {string} message
   * @param {{ line?: number, code?: string, cause?: unknown }} [details]
   */
  constructor(message, details = {}) {
    super(message, { code: "PARSE_ERROR", ...details });
    this.name = "ParseError";
  }
}

/**
 * Raised when an input exceeds a configured resource limit.
 * @public
 */
export class LimitError extends ExcaliplantError {
  /**
   * @param {string} message
   * @param {{ line?: number }} [details]
   */
  constructor(message, details = {}) {
    super(message, { code: "LIMIT_EXCEEDED", ...details });
    this.name = "LimitError";
  }
}

/**
 * Raised when structured graph data (`renderGraph`) is invalid. The message
 * starts with the JSON path of the offending value, such as `nodes[3].parent`.
 * @public
 */
export class GraphDataError extends ParseError {
  /**
   * @param {string} path JSON path of the invalid value; empty for the document itself.
   * @param {string} message
   */
  constructor(path, message) {
    super(`${path || "Graph data"}: ${message}`, { code: "INVALID_GRAPH_DATA" });
    this.name = "GraphDataError";
    /** JSON path of the invalid value, e.g. `edges[0].to`. Empty for the document itself. */
    this.path = path;
  }
}
