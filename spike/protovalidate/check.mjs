import { readFileSync, writeFileSync } from "node:fs";
import { create } from "@bufbuild/protobuf";
import { createValidator } from "@bufbuild/protovalidate";
import { loadModel, score } from "pg-checknet";
import { CommentSchema, ScoreSchema } from "./gen/spam_pb.js";
const model = loadModel("spam-en");
const fixtures = JSON.parse(readFileSync(process.argv[3], "utf8")).texts;
const sms = readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean).map((l) => l.slice(l.indexOf("\t") + 1));
const texts = [...fixtures, ...sms, "hello free prize ".repeat(600)];
const v = createValidator();
let t = performance.now(); v.validate(CommentSchema, create(CommentSchema, { text: "hi" }));
console.log("first call (compile): %s ms", (performance.now() - t).toFixed(1));
let same = 0, spam = 0, worst = 0, bad = []; const out = [];
for (const text of texts) {
  const want = score(model, text);
  const r = v.validate(CommentSchema, create(CommentSchema, { text }));
  if (r.kind === "error") { console.log("ERROR", r.error); process.exit(1); }
  const isSpam = r.kind === "invalid";
  const s = v.validate(ScoreSchema, create(ScoreSchema, { text }));
  const got = Number(s.violations[0].message.slice(6));
  worst = Math.max(worst, Math.abs(got - want));
  if (isSpam === want >= model.threshold) same++; else bad.push(text);
  spam += isSpam; out.push([text, want, isSpam]);
}
console.log(`verdicts equal ${same}/${texts.length}, flagged ${spam}, largest score difference ${worst}`, bad.slice(0, 5));
const time = (list) => { const a = []; for (const text of list) { const m = create(CommentSchema, { text }); const t = performance.now(); v.validate(CommentSchema, m); a.push(performance.now() - t); } a.sort((x, y) => x - y); return `median ${a[a.length >> 1].toFixed(2)} ms, p99 ${a[Math.floor(a.length * 0.99)].toFixed(2)} ms`; };
console.log("SMS text:", time(sms)); console.log("10,000 chars:", time(Array(50).fill("hello world abc ".repeat(625))));
writeFileSync("/tmp/ts-out.json", JSON.stringify(out));
