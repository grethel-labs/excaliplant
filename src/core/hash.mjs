/**
 * Deterministic hashing and pseudo-random numbers. Output must be stable across
 * runs so generated documents diff cleanly; nothing in the pipeline may call
 * `Math.random`.
 * @module core/hash
 */

/**
 * FNV-1a 32-bit hash.
 * @param {string} text
 * @returns {number} Unsigned 32-bit integer.
 */
export function stableHash32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Mulberry32 generator seeded from a 32-bit integer.
 * @param {number} seed
 * @returns {() => number} Function yielding floats in `[0, 1)`.
 */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Encode arbitrary text as one segment of a scene ID. Letters and digits stay
 * readable. Everything else is escaped with `_`, so different texts never give
 * the same segment and a bare `-` always separates two segments.
 * @param {string} text
 * @returns {string} Characters from `[A-Za-z0-9_-]`.
 */
export function idSegment(text) {
  return text.replace(/[^A-Za-z0-9]/g, (c) =>
    c === "_" || c === "-" ? `_${c}` : `_x${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** Longest token {@link boundedToken} returns unchanged. */
const MAX_TOKEN_LENGTH = 100;

/**
 * Bound the length of an ID token. A long token is replaced by its SHA-256
 * digest. A short hash would let hostile names collide.
 * @param {string} token Token built from {@link idSegment} parts, starting with its own kind letter.
 * @returns {string} The token itself, or `h-<digest>`.
 */
export function boundedToken(token) {
  return token.length <= MAX_TOKEN_LENGTH ? token : `h-${sha256(token)}`;
}

/** Fractional bits of the cube roots of the first 64 primes, and square roots of the first 8. */
const { SHA_K, SHA_H } = (() => {
  const primes = [];
  for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p)) primes.push(n);
  /** @param {number} n */
  const fraction = (n) => ((n - Math.floor(n)) * 2 ** 32) | 0;
  return {
    SHA_K: Int32Array.from(primes, (p) => fraction(Math.cbrt(p))),
    SHA_H: Int32Array.from(primes.slice(0, 8), (p) => fraction(Math.sqrt(p))),
  };
})();

/**
 * SHA-256 of ASCII text. The pipeline is synchronous and also runs in
 * browsers, where the platform only offers an asynchronous digest.
 * @param {string} ascii
 * @returns {string} 64 hexadecimal digits.
 */
export function sha256(ascii) {
  const length = ascii.length;
  const words = new Int32Array((((length + 8) >> 6) + 1) * 16);
  for (let i = 0; i < length; i++) words[i >> 2] |= ascii.charCodeAt(i) << (24 - (i % 4) * 8);
  words[length >> 2] |= 0x80 << (24 - (length % 4) * 8);
  words[words.length - 2] = Math.floor(length / 2 ** 29);
  words[words.length - 1] = length << 3;
  const state = Int32Array.from(SHA_H);
  const w = new Int32Array(64);
  /** @param {number} x @param {number} n */
  const rotate = (x, n) => (x >>> n) | (x << (32 - n));
  for (let block = 0; block < words.length; block += 16) {
    let [a, b, c, d, e, f, g, h] = state;
    for (let i = 0; i < 64; i++) {
      if (i < 16) w[i] = words[block + i];
      else {
        const s0 = rotate(w[i - 15], 7) ^ rotate(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotate(w[i - 2], 17) ^ rotate(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
      }
      const t1 =
        h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + SHA_K[i] + w[i];
      const t2 = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, h].forEach((value, i) => (state[i] += value));
  }
  return Array.from(state, (word) => (word >>> 0).toString(16).padStart(8, "0")).join("");
}
