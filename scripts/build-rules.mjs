// Write the ready-made rule files in rules/ from the models in models/.
import { mkdirSync, writeFileSync } from "node:fs";
import { kubernetesPolicy, loadModel, loadRules, protovalidateRule } from "../dist/index.js";

const root = new URL("../", import.meta.url);
mkdirSync(new URL("rules/checknet/", root), { recursive: true });
writeFileSync(new URL("rules/checknet/spam.proto", root), protovalidateRule(loadModel(new URL("models/spam-en.json", root))));
console.log("wrote rules/checknet/spam.proto");

mkdirSync(new URL("rules/kubernetes/", root), { recursive: true });
const [model, lines] = [loadModel(new URL("models/secret.json", root)), loadRules(new URL("models/secret-rules.json", root))];
writeFileSync(new URL("rules/kubernetes/secrets.yaml", root), kubernetesPolicy(model, lines));
writeFileSync(new URL("rules/kubernetes/secrets-deny.yaml", root), kubernetesPolicy(model, lines, { action: "deny" }));
console.log("wrote rules/kubernetes/secrets.yaml and secrets-deny.yaml");
