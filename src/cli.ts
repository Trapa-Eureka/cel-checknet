#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { DEFAULT_MAX_CHARS, findSecrets, kubernetesPolicy, loadModel, loadRules, protovalidateRule, score } from "./index.js";

const HELP = `cel-checknet
Small neural networks as plain CEL rules.

Usage:
  cel-checknet kubernetes [--deny]      write a policy that finds secrets in ConfigMaps
  cel-checknet protovalidate            write a rule that finds spam in a string field
  cel-checknet test secret "<line>"     try one setting, such as "DB_PASSWORD=admin"
  cel-checknet test spam "<text>"       try one text

Commands print to the screen. They never connect to a cluster or a server.
For test, "-" reads a whole file from standard input: cel-checknet test secret - < app.env
A test ends with 0 if nothing was found, 1 if something was, and 2 after an error.

Options:
  -o, --output <file>   write to a file
  --model <file>        your own model.json
  -h, --help
  -v, --version

For kubernetes:
  --deny                refuse the ConfigMap. The default only warns
  --name <name>         name of the policy (default: cel-checknet-secrets)
  --rules <file>        your own rules.json

For protovalidate:
  --max-chars <n>       longer texts are refused and not scored (default: ${DEFAULT_MAX_CHARS})
  --message <text>      default: looks like spam
  --package <name>      Protobuf package (default: checknet)
  --rule <name>         default: not_spam
  --number <n>          extension number, 50000 to 99999 (default: 51873)
  --go-package <path>   Go import path of the file
`;

const options = {
  output: { type: "string", short: "o" }, model: { type: "string" }, rules: { type: "string" }, name: { type: "string" }, deny: { type: "boolean" },
  "max-chars": { type: "string" }, message: { type: "string" }, package: { type: "string" }, rule: { type: "string" }, number: { type: "string" }, "go-package": { type: "string" },
  help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
} as const;
const COMMON = ["output", "model"];
const ALLOWED: Record<string, string[]> = {
  kubernetes: [...COMMON, "rules", "name", "deny"],
  protovalidate: [...COMMON, "max-chars", "message", "package", "rule", "number", "go-package"],
  "test secret": ["model", "rules"],
  "test spam": ["model"],
};
const own = (path: string) => new URL(`../${path}`, import.meta.url);

function run(argv: string[]): { text: string; code?: number } {
  const { values: o, positionals } = parseArgs({ args: argv, allowPositionals: true, options });
  if (o.version) return { text: `${JSON.parse(readFileSync(own("package.json"), "utf8")).version}\n` };
  if (o.help || positionals.length === 0) return { text: HELP };
  const command = positionals[0] === "test" ? positionals.slice(0, 2).join(" ") : positionals[0]!;
  const rest = positionals.slice(command.split(" ").length);
  if (command === "test") throw new Error('say what to test: test secret "<line>" or test spam "<text>"');
  if (!Object.hasOwn(ALLOWED, command)) throw new Error(`Unknown command: ${command}`);
  for (const name of Object.keys(o)) if (!ALLOWED[command]!.includes(name)) throw new Error(`${command} has no option --${name}`);

  const model = (name: string) => loadModel(o.model ?? own(`models/${name}.json`));
  const rules = () => loadRules(o.rules ?? own("models/secret-rules.json"));
  const whole = (name: "number" | "max-chars") => (o[name] === undefined ? undefined : /^\d+$/.test(o[name]) ? Number(o[name]) : NaN);

  if (command.startsWith("test")) {
    if (rest.length !== 1) throw new Error(`${command} needs one text in quotes`);
    const text = rest[0] === "-" ? readFileSync(0, "utf8") : rest[0]!;
    if (command === "test spam") {
      const m = model("spam-en"), s = score(m, text), spam = s >= m.threshold;
      return { text: `${spam ? "SPAM" : "OK"}  score ${s.toFixed(4)}, threshold ${m.threshold}\n`, code: Number(spam) };
    }
    // The empty last line makes one setting a small file, so that it is read as NAME=value.
    const found = findSecrets(model("secret"), rules(), { text: `${text}\n\n.` });
    return { text: found.length ? found.map((f) => `SECRET  line ${f.line}${f.name && `: ${f.name}`}\n`).join("") : "OK\n", code: Number(found.length > 0) };
  }
  if (rest.length) throw new Error(`Unexpected argument: ${rest[0]}`);
  const drop = <T extends object>(x: T) => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined));
  const text =
    command === "kubernetes"
      ? kubernetesPolicy(model("secret"), rules(), drop({ name: o.name, action: o.deny ? "deny" : undefined }))
      : protovalidateRule(model("spam-en"), drop({ package: o.package, rule: o.rule, message: o.message, number: whole("number"), maxChars: whole("max-chars"), goPackage: o["go-package"] }));
  if (o.output === undefined) return { text };
  writeFileSync(o.output, text);
  return { text: `Wrote ${o.output}\n` };
}

try {
  const { text, code = 0 } = run(process.argv.slice(2));
  process.stdout.write(text);
  process.exitCode = code;
} catch (e) {
  process.stderr.write(`cel-checknet: ${(e as Error).message}\nRun cel-checknet --help for usage.\n`);
  process.exitCode = 2;
}
