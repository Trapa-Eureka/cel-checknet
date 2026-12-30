// Write the ready-made rule files in rules/ from the models in models/.
import { mkdirSync, writeFileSync } from "node:fs";
import { loadModel, protovalidateRule } from "../dist/index.js";

const root = new URL("../", import.meta.url);
mkdirSync(new URL("rules/checknet/", root), { recursive: true });
writeFileSync(new URL("rules/checknet/spam.proto", root), protovalidateRule(loadModel(new URL("models/spam-en.json", root))));
console.log("wrote rules/checknet/spam.proto");
