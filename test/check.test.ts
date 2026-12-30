import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { findSecrets, loadModel, loadRules } from "../src/index.js";

const url = (path: string) => new URL(`../${path}`, import.meta.url);
const model = loadModel(url("models/secret.json"));
const rules = loadRules(url("models/secret-rules.json"));

test("JavaScript finds the same secrets as Python and Kubernetes", () => {
  const cases = JSON.parse(readFileSync(url("test/fixtures/policy.json"), "utf8")) as { data: Record<string, string>; secrets: Record<string, number> }[];
  for (const [i, { data, secrets }] of cases.entries()) {
    const count: Record<string, number> = {};
    for (const f of findSecrets(model, rules, data)) count[f.key] = (count[f.key] ?? 0) + 1;
    expect(count, `ConfigMap ${i}`).toEqual(secrets);
  }
});

test("says where the secret is", () => {
  expect(findSecrets(model, rules, { "app.env": "# app\nLOG=info\nexport DB_PASSWORD='x9Kd82mfkQ4t'\n" })).toEqual([{ key: "app.env", line: 3, name: "DB_PASSWORD" }]);
});
