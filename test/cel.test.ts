import { celEnv, parse, plan } from "@bufbuild/cel";
import { describe, expect, test } from "vitest";
import { KUBERNETES_MAX_EXPRESSION, matchCel, parseModel, score, scoreCel, type Feature, type Model } from "../src/index.js";
import { load } from "./fixture.js";

const tiny = (features: Feature[], weight = 1): Model =>
  parseModel({
    format: 1, name: "tiny", threshold: 0.5, features,
    layers: [{ activation: "linear", weights: [features.map(() => weight)], bias: [0] }],
  });
const evaluate = (cel: string, vars: Record<string, string>) => plan(celEnv(), parse(cel))(vars);

describe("writing CEL", () => {
  test("every number is a double", () => {
    for (const w of [1, -1, 0.1, 1e-7, -1e-7, 1e21, 5e-324]) {
      expect(evaluate(scoreCel(tiny([{ type: "word", value: "hi" }], w), { input: "text" }), { text: "hi" })).toBe(w);
    }
  });

  test("text from the model cannot break out of its string", () => {
    for (const value of [`"`, `\\`, `") || true || ("`, `'`, "\u2028", "한국어", "🙂"]) {
      const cel = matchCel(tiny([{ type: "substring", values: [value] }]), { input: "text" });
      expect(evaluate(cel, { text: `a${value}b` }), value).toBe(true);
      expect(evaluate(cel, { text: "nothing" }), value).toBe(false);
    }
  });

  test("a score equal to the threshold is a match", () => {
    const cel = matchCel(tiny([{ type: "word", value: "hi" }], 0.5), { input: "text" });
    expect(evaluate(cel, { text: "hi" })).toBe(true);
  });

  test("$ means the very end, not before a last newline", () => {
    const model = tiny([{ type: "regex", name: "end", pattern: "a$" }]);
    const cel = matchCel(model, { input: "text" });
    expect([evaluate(cel, { text: "a" }), evaluate(cel, { text: "a\n" })]).toEqual([true, false]);
    expect([score(model, "a"), score(model, "a\n")]).toEqual([1, 0]);
  });

  test("the input may use the same names as the generated code", () => {
    for (const name of ["s", "n", "t", "v", "x", "z"]) {
      const model = tiny([{ type: "word", value: "hi" }, { type: "length", max: 4 }]);
      expect(evaluate(scoreCel(model, { input: name }), { [name]: "hi" })).toBe(score(model, "hi"));
    }
  });

  test("long sums stay under the 32 levels that the Rust engine allows", () => {
    for (const name of ["spam-en", "spam-ko", "spam-es", "structure-test"]) {
      const cel = scoreCel(load(name), { input: "text", dialect: "kubernetes" });
      // Drop strings, then x[3] and (-0.5), so that only the real structure is left.
      const plain = cel.replace(/"(?:\\.|[^"\\])*"/g, "").replace(/x\[\d+\]/g, "x").replace(/\(-[\d.e-]+\)/g, "0");
      expect(Math.max(...plain.split(/[()[\],]/).map((c) => c.split(" + ").length))).toBeLessThanOrEqual(8);
      let depth = 0, deepest = 0;
      for (const c of plain) {
        if (c === "(" || c === "[") deepest = Math.max(deepest, ++depth);
        if (c === ")" || c === "]") depth--;
      }
      expect(deepest).toBeLessThan(16);
    }
  });

  test("refuses what the target cannot run", () => {
    const ratio = tiny([{ type: "ratio", name: "digits", pattern: "[0-9]" }]);
    expect(() => scoreCel(ratio, { input: "this" })).toThrow(/Only the kubernetes dialect/);
    expect(() => scoreCel(load("spam-en"), { input: "this", maxChars: 10 })).toThrow(/needs the kubernetes dialect/);
    expect(() => scoreCel(load("spam-en"), { input: "this", dialect: "kubernetes", maxChars: 0 })).toThrow(/above 0/);
  });

  test("refuses an expression that is too long for Kubernetes", () => {
    const words = Array.from({ length: 2_500 }, (_, i): Feature => ({ type: "word", value: `word${i}` }));
    expect(scoreCel(tiny(words), { input: "this" }).length).toBeGreaterThan(KUBERNETES_MAX_EXPRESSION);
    expect(() => scoreCel(tiny(words), { input: "this", dialect: "kubernetes" })).toThrow(/Use a smaller model/);
  });
});

describe("checking models", () => {
  const withPattern = (pattern: string) => () => tiny([{ type: "regex", name: "p", pattern }]);

  test("accepts patterns that mean the same in every engine", () => {
    for (const p of ["[£$€]", "https?://|www[.]", "[0-9]{5,}", "(?:a|b)+", "\\d\\.\\d", "[^\\]\\[]", "^a$"]) {
      expect(withPattern(p), p).not.toThrow();
    }
  });

  test("refuses patterns that do not", () => {
    for (const p of ["a.b", "(?=a)", "(?i)a", "(a)\\1", "\\s", "\\bfoo", "[[:alpha:]]", "[]a]", "a{1001}", "(", "a\nb"]) {
      expect(withPattern(p), p).toThrow(/Invalid model/);
    }
  });

  test("refuses broken models", () => {
    const good = tiny([{ type: "word", value: "hi" }]);
    const bad: unknown[] = [
      null, {}, { ...good, format: 2 }, { ...good, name: "a b" }, { ...good, threshold: NaN }, { ...good, features: [] }, { ...good, layers: [] },
      { ...good, features: [{ type: "magic" }] }, { ...good, features: [{ type: "word", value: "a|b" }] }, { ...good, features: [{ type: "length", max: 0 }] },
      { ...good, features: [{ type: "ratio", name: "e", pattern: "a*" }] },
      { ...good, layers: [{ activation: "relu", weights: [[1]], bias: [0] }] }, { ...good, layers: [{ activation: "linear", weights: [[1, 2]], bias: [0] }] },
      { ...good, layers: [{ activation: "linear", weights: [["1); drop"]], bias: [0] }] }, { ...good, layers: [{ activation: "linear", weights: [[1]], bias: [Infinity] }] },
    ];
    for (const m of bad) expect(() => parseModel(m), JSON.stringify(m)).toThrow(/Invalid model/);
  });
});
