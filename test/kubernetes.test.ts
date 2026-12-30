import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parseAllDocuments } from "yaml";
import { kubernetesPolicy, loadModel, loadRules, parseRules } from "../src/index.js";

const url = (path: string) => new URL(`../${path}`, import.meta.url);
const model = loadModel(url("models/secret.json"));
const rules = loadRules(url("models/secret-rules.json"));
const docs = (yaml: string) => parseAllDocuments(yaml).map((d) => { expect(d.errors).toEqual([]); return d.toJS(); });

test("rules/kubernetes is up to date (npm run build:rules)", () => {
  expect(readFileSync(url("rules/kubernetes/secrets.yaml"), "utf8")).toBe(kubernetesPolicy(model, rules));
  expect(readFileSync(url("rules/kubernetes/secrets-deny.yaml"), "utf8")).toBe(kubernetesPolicy(model, rules, { action: "deny" }));
});

test("warns by default, and an error in the policy never stops a deployment", () => {
  const all = docs(kubernetesPolicy(model, rules, { name: "acme" }));
  expect(all.map((d) => d.metadata.name)).toEqual(["acme", "acme", "acme-limit", "acme-limit"]);
  expect(all.filter((d) => d.spec.failurePolicy).map((d) => d.spec.failurePolicy)).toEqual(["Ignore", "Ignore"]);
  expect(all.filter((d) => d.spec.validationActions).map((d) => d.spec.validationActions)).toEqual([["Warn", "Audit"], ["Warn", "Audit"]]);
});

test("deny refuses secrets, but never a ConfigMap that is only too big", () => {
  const all = docs(kubernetesPolicy(model, rules, { action: "deny" }));
  expect(all.filter((d) => d.spec.validationActions).map((d) => d.spec.validationActions)).toEqual([["Deny"], ["Warn", "Audit"]]);
});

test("small enough for kubectl apply, which keeps a copy in an annotation of at most 256 KB", () => {
  for (const doc of docs(kubernetesPolicy(model, rules))) expect(JSON.stringify(doc).length).toBeLessThan(100_000);
});

test("refuses bad options and bad rules", () => {
  for (const name of ["", "A", "a b", "-a", "a".repeat(60), "a\nb"]) expect(() => kubernetesPolicy(model, rules, { name }), name).toThrow();
  expect(() => kubernetesPolicy(model, rules, { action: "block" as "deny" })).toThrow();
  for (const bad of [null, {}, { ...rules, format: 2 }, { ...rules, find: "" }, { ...rules, look: [] }, { ...rules, skip: ["a\nb"] }, { ...rules, maxLine: 0 }]) expect(() => parseRules(bad)).toThrow();
});
