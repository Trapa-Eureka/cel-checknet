import { readFileSync } from "node:fs";

export type Feature =
  /** Whole word, A-Z case ignored. */
  | { type: "word"; value: string }
  /** Whole word written without accents. Also matches the accented spelling. */
  | { type: "latin-word"; value: string }
  /** Any of these exact pieces of text. For languages without spaces between words. */
  | { type: "substring"; values: string[] }
  | { type: "regex"; name: string; pattern: string }
  /** Number of matches divided by the number of characters. */
  | { type: "ratio"; name: string; pattern: string }
  /** Number of characters, capped at max, as a value from 0 to 1. */
  | { type: "length"; max: number };

export interface Layer {
  activation: "relu" | "linear";
  /** One row per neuron, one weight per input. */
  weights: number[][];
  bias: number[];
}

/** The same file format as pg-checknet, plus the "ratio" and "length" features. */
export interface Model {
  format: 1;
  name: string;
  features: Feature[];
  layers: Layer[];
  threshold: number;
}

const EDGE = "[^A-Za-z0-9_]";
const LATIN_EDGE = "[^A-Za-z0-9_À-ÖØ-öø-ÿ]";
const ACCENTS: Record<string, string> = { a: "áÁ", e: "éÉ", i: "íÍ", n: "ñÑ", o: "óÓ", u: "úÚüÜ" };

const anyCase = (word: string, accents: Record<string, string> = {}) =>
  Array.from(word, (c) => (/[a-z]/.test(c) ? `[${c}${c.toUpperCase()}${accents[c] ?? ""}]` : c)).join("");

/**
 * The regular expression of a feature. Case and word edges are spelled out,
 * so no engine needs flags and every engine gives the same answer.
 */
export function patternOf(f: Exclude<Feature, { type: "substring" | "length" }>): string {
  switch (f.type) {
    case "word":
      return `(^|${EDGE})${anyCase(f.value)}($|${EDGE})`;
    case "latin-word":
      return `(^|${LATIN_EDGE})${anyCase(f.value, ACCENTS)}($|${LATIN_EDGE})`;
    default:
      return f.pattern;
  }
}

/** Every regular expression that the features of a model run. */
export function featurePatterns(model: Model): string[] {
  return model.features.flatMap((f) => (f.type === "substring" || f.type === "length" ? [] : [f.type === "ratio" ? f.pattern : patternOf(f)]));
}

/** Why a pattern could behave differently in Python, JavaScript and RE2, or null if it is safe. */
export function patternProblem(pattern: string): string | null {
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "\\") {
      const next = pattern[++i] ?? "";
      if (/[A-Za-z0-9]/.test(next) && !/[dDwWnrt]/.test(next)) return `\\${next} is not supported`;
    } else if (inClass) {
      if (c === "[") return "[ inside [...] must be written as \\[";
      if (c === "]") inClass = false;
    } else if (c === "[") {
      inClass = true;
      const first = pattern[i + 1] === "^" ? pattern[i + 2] : pattern[i + 1];
      if (first === "]") return "] at the start of [...] must be written as \\]";
    } else if (c === ".") {
      return ". is not supported, use a class such as [^\\n]";
    } else if (c === "(" && pattern[i + 1] === "?" && pattern[i + 2] !== ":") {
      return "(? is only supported as (?:";
    } else if (c === "{" && (pattern.slice(i).match(/^\{([\d,]+)\}/)?.[1] ?? "").split(",").some((n) => Number(n) > 1000)) {
      return "a repeat count cannot be over 1000";
    }
  }
  try {
    new RegExp(pattern, "u");
  } catch {
    return "not a valid regular expression";
  }
  return null;
}

/** Check untrusted input and return it as a Model. Throws an Error that says what is wrong. */
export function parseModel(input: unknown): Model {
  const fail = (why: string): never => {
    throw new Error(`Invalid model: ${why}`);
  };
  const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  const m = input as Model;
  if (typeof m !== "object" || m === null) fail("not an object");
  if (m.format !== 1) fail("format must be 1");
  if (typeof m.name !== "string" || !/^[a-z0-9][a-z0-9._-]*$/i.test(m.name)) {
    fail("name may only use letters, digits, dot, dash and underscore");
  }
  if (!isNumber(m.threshold)) fail("threshold must be a number");
  if (!Array.isArray(m.features) || m.features.length === 0) fail("features is empty");
  for (const f of m.features) {
    switch (f?.type) {
      case "substring": {
        const ok = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 64 && !/[\0-\x1f]/.test(v) && v.isWellFormed();
        if (!Array.isArray(f.values) || f.values.length === 0 || !f.values.every(ok)) {
          fail("substring needs a list of short texts");
        }
        break;
      }
      case "word":
      case "latin-word":
        if (typeof f.value !== "string" || !/^[a-z0-9_]+$/.test(f.value)) {
          fail(`word ${JSON.stringify(f.value)} must be lowercase ASCII`);
        }
        break;
      case "regex":
      case "ratio": {
        if (typeof f.pattern !== "string" || f.pattern === "" || /[\0-\x1f]/.test(f.pattern) || !f.pattern.isWellFormed()) {
          fail(`${f.type} pattern is empty or invalid`);
        }
        const problem = patternProblem(f.pattern);
        if (problem) fail(`${f.type} pattern ${JSON.stringify(f.pattern)}: ${problem}`);
        if (f.type === "ratio" && new RegExp(f.pattern, "u").test("")) fail("a ratio pattern cannot match empty text");
        break;
      }
      case "length":
        if (!Number.isSafeInteger(f.max) || f.max < 1) fail("length max must be a whole number above 0");
        break;
      default:
        fail("unknown feature type");
    }
  }
  if (!Array.isArray(m.layers) || m.layers.length === 0) fail("layers is empty");
  let inputs = m.features.length;
  m.layers.forEach((layer, i) => {
    const expected = i === m.layers.length - 1 ? "linear" : "relu";
    if (layer?.activation !== expected) fail(`layer ${i} must use ${expected}`);
    if (!Array.isArray(layer.weights) || !Array.isArray(layer.bias)) fail(`layer ${i} is incomplete`);
    if (layer.weights.length !== layer.bias.length || layer.weights.length === 0) {
      fail(`layer ${i} has mismatched weights and bias`);
    }
    for (const row of layer.weights) {
      if (!Array.isArray(row) || row.length !== inputs || !row.every(isNumber)) {
        fail(`layer ${i} needs ${inputs} finite weights per neuron`);
      }
    }
    if (!layer.bias.every(isNumber)) fail(`layer ${i} has a non-numeric bias`);
    inputs = layer.weights.length;
  });
  if (inputs !== 1) fail("the last layer must have exactly one output");
  return m;
}

/** A bare name such as "secret" is a file that comes with this package. Anything else is a path. */
export function readJson(source: string | URL): unknown {
  const bundled = typeof source === "string" && /^[a-z][a-z-]*$/.test(source);
  return JSON.parse(readFileSync(bundled ? new URL(`../models/${source}.json`, import.meta.url) : source, "utf8"));
}

/** Load "spam-en" or "secret", or your own model file. */
export function loadModel(source: string | URL): Model {
  return parseModel(readJson(source));
}

/** Score a text in JavaScript. At or above model.threshold means a match. */
export function score(model: Model, text: string, maxChars?: number): number {
  const chars = Array.from(text);
  const size = Math.min(chars.length, maxChars ?? Infinity);
  const input = size < chars.length ? chars.slice(0, size).join("") : text;
  let x = model.features.map((f): number => {
    switch (f.type) {
      case "substring":
        return f.values.some((v) => input.includes(v)) ? 1 : 0;
      case "length":
        return Math.min(size, f.max) / f.max;
      case "ratio":
        return (input.match(new RegExp(f.pattern, "gu"))?.length ?? 0) / Math.max(size, 1);
      default:
        return new RegExp(patternOf(f), "u").test(input) ? 1 : 0;
    }
  });
  for (const layer of model.layers) {
    x = layer.weights.map((row, j) => {
      const z = row.reduce((sum, w, i) => sum + w * x[i]!, layer.bias[j]!);
      return layer.activation === "relu" ? Math.max(0, z) : z;
    });
  }
  return x[0]!;
}
