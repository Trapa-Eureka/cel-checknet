import type { Rules } from "./kubernetes.js";
import { score, type Model } from "./model.js";

/** One line that looks like a secret. The value is left out on purpose. */
export interface Finding {
  key: string;
  /** Line number inside the value, from 1. */
  line: number;
  /** Name of the setting on that line, if it has one. */
  name: string;
}

/** JavaScript before Node.js 23 does not know (?i:...), so spell out both cases. */
const portable = (pattern: string) =>
  pattern.replace(/^\(\?m\)/, "").replace(/\(\?i:([^()]*)\)/g, (_, words: string) => `(?:${words.replace(/[a-z]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`)})`);

/** `  - export "NAME": "value",` becomes `NAME: value`. */
function normal(raw: string, head: RegExp, label: RegExp, maxLine: number): { name: string; text: string } {
  const t = raw.trim();
  const start = head.exec(t)?.[0] ?? "";
  let [name, value] = ["", t];
  if (start !== "" && start.length !== t.length) {
    name = /^[A-Za-z0-9_./[\]-]*/.exec(label.exec(start)?.[0] ?? "")![0];
    value = /^.*[^,;\s]/u.exec(t.slice(start.length))?.[0] ?? "";
    if (value.length > 1 && /^(".*"|'.*')$/u.test(value)) value = value.slice(1, -1);
  }
  return { name, text: Array.from(`${name}: ${value}`).slice(0, maxLine).join("") };
}

/** The same check as the Kubernetes policy, without its size limits. */
export function findSecrets(model: Model, rules: Rules, data: Record<string, string>): Finding[] {
  const compile = (p: string) => new RegExp(portable(p), "u");
  const [find, head, label] = [rules.find, rules.head, rules.label].map(compile) as [RegExp, RegExp, RegExp];
  const [sure, look, skip] = [rules.sure, rules.look, rules.skip].map((list) => list.map(compile)) as [RegExp[], RegExp[], RegExp[]];
  const any = (list: RegExp[], s: string) => list.some((p) => p.test(s));
  return Object.entries(data).flatMap(([key, value]) =>
    (value.trim().includes("\n") ? value : `${key}: ${value}`).split("\n").flatMap((raw, i) => {
      const hit = find.exec(raw)?.[0];
      if (hit === undefined) return [];
      const { name, text } = normal(hit, head, label, rules.maxLine);
      const secret = (any(sure, text) || (any(look, text) && !any(skip, text))) && score(model, text) >= model.threshold;
      return secret ? [{ key, line: i + 1, name }] : [];
    }),
  );
}
