import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { loadModel, protovalidateRule } from "../src/index.js";

const model = loadModel(new URL("../models/spam-en.json", import.meta.url));

test("rules/checknet/spam.proto is up to date (npm run build:rules)", () => {
  expect(readFileSync(new URL("../rules/checknet/spam.proto", import.meta.url), "utf8")).toBe(protovalidateRule(model));
});

test("options end up in the file", () => {
  const proto = protovalidateRule(model, { package: "acme.rules.v1", rule: "clean", number: 60_000, message: 'say "no"', maxChars: 10, goPackage: "acme.dev/rules" });
  expect(proto).toContain("package acme.rules.v1;");
  expect(proto).toContain("optional bool clean = 60000 ");
  expect(proto).toContain('id: "string.clean"');
  expect(proto).toContain('option go_package = "acme.dev/rules";');
  // Put the expression back together, as the Protobuf compiler does.
  const cel = [...proto.matchAll(/^ {6}(".*")$/gm)].map((m) => JSON.parse(m[1]!) as string).join("");
  expect(cel).toMatch(/^!rule \? "" : size\(this\) > 10 \? "cannot be longer than 10 characters" : /);
  expect(cel.endsWith(' ? "say \\"no\\"" : ""')).toBe(true);
});

test("refuses options that would write a broken file", () => {
  for (const bad of [{ package: "a b" }, { package: "A" }, { rule: "x;" }, { rule: "" }, { number: 5 }, { number: 19_500 }, { number: 1.5 }, { maxChars: 0 }, { message: "" }, { message: "a\nb" }, { goPackage: "a\nb" }]) {
    expect(() => protovalidateRule(model, bad), JSON.stringify(bad)).toThrow();
  }
});
