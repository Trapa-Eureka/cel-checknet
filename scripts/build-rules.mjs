// Write the ready-made rule files in rules/ from the models in models/.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { DEFAULT_MAX_CHARS, kubernetesPolicy, loadModel, loadRules, protovalidateRule } from "../dist/index.js";

const root = new URL("../", import.meta.url);
mkdirSync(new URL("rules/checknet/", root), { recursive: true });
writeFileSync(new URL("rules/checknet/spam.proto", root), protovalidateRule(loadModel(new URL("models/spam-en.json", root))));
console.log("wrote rules/checknet/spam.proto");

mkdirSync(new URL("rules/kubernetes/", root), { recursive: true });
const [model, lines] = [loadModel(new URL("models/secret.json", root)), loadRules(new URL("models/secret-rules.json", root))];
writeFileSync(new URL("rules/kubernetes/secrets.yaml", root), kubernetesPolicy(model, lines));
writeFileSync(new URL("rules/kubernetes/secrets-deny.yaml", root), kubernetesPolicy(model, lines, { action: "deny" }));
console.log("wrote rules/kubernetes/secrets.yaml and secrets-deny.yaml");

// Texts and answers for people who test another language. The answers come from the scores that Python wrote.
const fixture = JSON.parse(readFileSync(new URL("test/fixtures/parity.json", root), "utf8"));
const spam = loadModel(new URL("models/spam-en.json", root));
const n = DEFAULT_MAX_CHARS, tooLong = `cannot be longer than ${n} characters`;
const cases = [
  ...fixture.texts.map((text, i) => ({ text, message: Array.from(text).length > n ? tooLong : fixture.fullScores["spam-en"][i] >= spam.threshold ? "looks like spam" : "" })),
  { text: "a".repeat(n), message: "" }, { text: "a".repeat(n + 1), message: tooLong }, { text: "👍".repeat(n), message: "" }, { text: "👍".repeat(n + 1), message: tooLong },
];
mkdirSync(new URL("conformance/", root), { recursive: true });
writeFileSync(new URL("conformance/spam.json", root), `[\n${cases.map((c) => JSON.stringify(c)).join(",\n")}\n]\n`);
console.log(`wrote conformance/spam.json, ${cases.length} texts`);
