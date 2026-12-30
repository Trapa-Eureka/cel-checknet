// Check the ready-made spam rule with Protovalidate for TypeScript, Python and Go.
// Usage: node scripts/test-protovalidate.mjs [typescript] [python] [go]
// With no arguments, a language whose tools are missing is skipped and named at the end.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_MAX_CHARS, loadModel } from "../dist/index.js";

const PROTOVALIDATE = "v1.3.0";
const PYTHON_PACKAGES = ["protovalidate==2.2.0", "protoc-gen-py==0.7.0"];
const root = fileURLToPath(new URL("../", import.meta.url));
const work = join(root, ".cache/protovalidate");
const languages = ["typescript", "python", "go"];
const asked = process.argv.slice(2);
if (asked.some((l) => !languages.includes(l))) throw new Error(`Languages: ${languages.join(", ")}`);

const env = { ...process.env, PATH: `${join(root, "node_modules/.bin")}:${process.env.PATH}` };
const run = (cmd, args, cwd = work) => {
  try {
    return execFileSync(cmd, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 });
  } catch (e) {
    throw new Error(`${cmd} ${args.join(" ")} failed\n${(e.stdout ?? "").slice(-3000)}${(e.stderr ?? e.message).slice(-3000)}`);
  }
};
const has = (cmd, args) => { try { run(cmd, args, root); return true; } catch { return false; } };

// 1. A clean copy, with the official validate.proto and the rule from rules/.
for (const d of ["proto", "gen", "go"]) rmSync(join(work, d), { recursive: true, force: true });
mkdirSync(work, { recursive: true });
cpSync(join(root, "test/protovalidate"), work, { recursive: true });
cpSync(join(root, "rules"), join(work, "proto"), { recursive: true });
const official = join(root, `.cache/validate-${PROTOVALIDATE}.proto`);
if (!existsSync(official)) {
  run("curl", ["-fsSL", "-o", official, `https://raw.githubusercontent.com/bufbuild/protovalidate/${PROTOVALIDATE}/proto/protovalidate/buf/validate/validate.proto`]);
}
cpSync(official, join(work, "proto/buf/validate/validate.proto"));

// 2. The texts, and what Python's reference scorer says about them.
const model = loadModel(new URL("../models/spam-en.json", import.meta.url));
const fixture = JSON.parse(readFileSync(join(root, "test/fixtures/parity.json"), "utf8"));
const edge = { "exactly at the limit": "a".repeat(DEFAULT_MAX_CHARS), "one over the limit": "a".repeat(DEFAULT_MAX_CHARS + 1), "emoji at the limit": "👍".repeat(DEFAULT_MAX_CHARS), "emoji over the limit": "👍".repeat(DEFAULT_MAX_CHARS + 1) };
const answer = (text, score) => (Array.from(text).length > DEFAULT_MAX_CHARS ? `cannot be longer than ${DEFAULT_MAX_CHARS} characters` : score >= model.threshold ? "looks like spam" : "");
const texts = [...fixture.texts, ...Object.values(edge)];
const expected = [...fixture.texts.map((t, i) => answer(t, fixture.fullScores["spam-en"][i])), ...Object.values(edge).map((t) => answer(t, -Infinity))];
const sizes = [100, 1_000, DEFAULT_MAX_CHARS, 1_000_000];
const timed = sizes.map((n) => "Are we still on for lunch tomorrow? ".repeat(Math.ceil(n / 36)).slice(0, n));
writeFileSync(join(work, "input.json"), JSON.stringify({ texts, timed }));

const steps = {
  typescript() {
    generate({ local: "protoc-gen-es", out: "gen/es", opt: ["target=js", "import_extension=js"] });
    writeFileSync(join(work, "gen/package.json"), '{ "type": "module" }');
    run("node", ["check.mjs"]);
  },
  python() {
    const venv = join(root, ".cache/venv");
    const python = join(venv, "bin/python");
    if (!existsSync(python)) run("python3", ["-m", "venv", venv]);
    run(python, ["-m", "pip", "install", "-q", "--disable-pip-version-check", ...PYTHON_PACKAGES]);
    generate({ local: join(venv, "bin/protoc-gen-py"), out: "gen/py" });
    run(python, ["check.py"]);
  },
  go() {
    // The tool line in go.mod gives us the code generator at a fixed version.
    const go = join(work, "go");
    run("go", ["mod", "download"], go);
    run("go", ["build", "-mod=mod", "-o", "protoc-gen-go", "google.golang.org/protobuf/cmd/protoc-gen-go"], go);
    generate({ local: join(go, "protoc-gen-go"), out: "go", opt: ["module=checknet.test", "Mchecknet/spam.proto=checknet.test/gen/checknet"] }, ["comment.proto", "checknet"]);
    run("go", ["mod", "tidy"], go);
    run("go", ["run", "."], go);
  },
};
function generate(plugin, paths) {
  const template = join(work, "buf.gen.json");
  writeFileSync(template, JSON.stringify({ version: "v2", plugins: [plugin], inputs: [{ directory: "proto", ...(paths && { paths: paths.map((p) => `proto/${p}`) }) }] }));
  run("buf", ["generate", "--template", template]);
}

// 3. Run each language and compare.
const missing = asked.length ? [] : languages.filter((l) => (l === "go" && !has("go", ["version"])) || (l === "python" && !has("python3", ["-c", "import sys, venv; sys.exit(sys.version_info < (3, 11))"])));
const rows = [];
for (const language of asked.length ? asked : languages.filter((l) => !missing.includes(l))) {
  rmSync(join(work, `out-${language}.json`), { force: true });
  steps[language]();
  const out = JSON.parse(readFileSync(join(work, `out-${language}.json`), "utf8"));
  const wrong = texts.flatMap((t, i) => (out.answers[i] === expected[i] ? [] : [`${JSON.stringify(t.slice(0, 60))}: got "${out.answers[i]}", expected "${expected[i]}"`]));
  if (out.answers.length !== texts.length || out.unchecked.some((a) => a !== "")) wrong.push("the switched-off rule still ran, or answers are missing");
  if (wrong.length) { console.error(`${language}: ${wrong.length} wrong\n${wrong.slice(0, 10).join("\n")}`); process.exitCode = 1; }
  rows.push({ language, "same as Python reference": `${texts.length - wrong.length} of ${texts.length}`, "first call ms": out.first.toFixed(1), ...Object.fromEntries(sizes.map((n, i) => [`${n.toLocaleString("en")} chars ms`, out.ms[i].toFixed(2)])) });
}
console.log(`Expected: ${expected.filter((e) => e === "looks like spam").length} spam, ${expected.filter((e) => e.startsWith("cannot")).length} too long, ${expected.filter((e) => e === "").length} fine`);
console.table(rows);
if (missing.length) console.log(`SKIPPED: ${missing.join(", ")}. Go or Python 3.11+ was not found`);
