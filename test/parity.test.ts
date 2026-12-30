import { CelScalar, celEnv, celMethod, listType, parse, plan } from "@bufbuild/cel";
import { strings } from "@bufbuild/cel/ext";
import { describe, expect, test } from "vitest";
import { matchCel, score, scoreCel, type Dialect } from "../src/index.js";
import { fixture, load, names } from "./fixture.js";

// Stands in for the Kubernetes findAll(). scripts/test-kubernetes.mjs runs the real one.
const findAll = celMethod("findAll", CelScalar.STRING, [CelScalar.STRING], listType(CelScalar.STRING), function (this: string, p: string) {
  return this.match(new RegExp(p, "gu")) ?? [];
});

function evaluator(cel: string, dialect: Dialect) {
  const run = plan(dialect === "standard" ? celEnv() : celEnv({ funcs: [...strings, findAll] }), parse(cel));
  return (text: string) => run({ text });
}

const label = (t: string) => JSON.stringify(t.slice(0, 80));

describe.each(names)("%s", (name) => {
  const model = load(name);
  const full = fixture.fullScores[name]!;
  const short = fixture.shortScores[name]!;

  test("JavaScript scorer matches Python", () => {
    fixture.texts.forEach((t, i) => {
      expect(score(model, t), label(t)).toBeCloseTo(full[i]!, 9);
      expect(score(model, t, fixture.short), label(t)).toBeCloseTo(short[i]!, 9);
    });
  });

  test("kubernetes CEL matches Python", () => {
    const options = { input: "text", dialect: "kubernetes", maxChars: fixture.short } as const;
    const getScore = evaluator(scoreCel(model, options), "kubernetes");
    const isMatch = evaluator(matchCel(model, options), "kubernetes");
    fixture.texts.forEach((t, i) => {
      expect(getScore(t), label(t)).toBeCloseTo(short[i]!, 9);
      expect(isMatch(t), label(t)).toBe(short[i]! >= model.threshold);
    });
  });

  test.skipIf(model.features.some((f) => f.type === "ratio"))("standard CEL matches Python", () => {
    const getScore = evaluator(scoreCel(model, { input: "text" }), "standard");
    const isMatch = evaluator(matchCel(model, { input: "text" }), "standard");
    fixture.texts.forEach((t, i) => {
      expect(getScore(t), label(t)).toBeCloseTo(full[i]!, 9);
      expect(isMatch(t), label(t)).toBe(full[i]! >= model.threshold);
    });
  });
});
