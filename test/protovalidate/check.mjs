import { readFileSync, writeFileSync } from "node:fs";
import { create, createRegistry } from "@bufbuild/protobuf";
import { createValidator } from "@bufbuild/protovalidate";
import { file_checknet_spam } from "./gen/es/checknet/spam_pb.js";
import { CommentSchema, UncheckedSchema } from "./gen/es/comment_pb.js";

const { texts, timed } = JSON.parse(readFileSync("input.json", "utf8"));
const validator = createValidator({ registry: createRegistry(file_checknet_spam) });
function check(schema, text) {
  const result = validator.validate(schema, create(schema, { text }));
  if (result.kind === "error") throw result.error;
  return result.violations?.map((v) => v.message).join("|") ?? "";
}
const now = () => performance.now();
const start = now();
check(CommentSchema, "hi");
const first = now() - start;
const answers = texts.map((t) => check(CommentSchema, t));
const unchecked = texts.map((t) => check(UncheckedSchema, t));
const ms = timed.map((t) => {
  const runs = Array.from({ length: 50 }, () => { const s = now(); check(CommentSchema, t); return now() - s; });
  return runs.sort((a, b) => a - b)[25];
});
writeFileSync("out-typescript.json", JSON.stringify({ answers, unchecked, first, ms }));
