import { KUBERNETES_MAX_EXPRESSION, matchCel } from "./cel.js";
import { featurePatterns, readJson, type Model } from "./model.js";

/** The patterns that decide which lines the network has to judge. All in RE2 syntax. */
export interface Rules {
  format: 1;
  name: string;
  /** Runs once over a whole value and returns every line that could be of interest. */
  find: string;
  /** The start of a line up to its value, such as `  - export "NAME": `. */
  head: string;
  /** The name and its separator at the end of that start. */
  label: string;
  /** A line goes to the network if `sure` matches, or if `look` matches and `skip` does not. */
  sure: string[];
  look: string[];
  skip: string[];
  /** Characters of a line that are read. */
  maxLine: number;
}

export interface KubernetesOptions {
  /** Name of the policy. The other names start with it. */
  name?: string;
  /** What happens when a ConfigMap looks like it holds a secret. */
  action?: "warn" | "deny";
}

const MAX_KEYS = 1_000;
/** Kubernetes stops an expression at a cost of 1,000,000. We stay below it, because what happens then is silent. */
export const COST_BUDGET = 900_000;

const text = (s: string) => JSON.stringify(s);
const bind = (name: string, value: string, body: string) => `[${value}].map(${name}, ${body})[0]`;

/** What a pattern costs for every 10 characters of the text. */
const tick = (pattern: string) => Math.ceil(pattern.length / 4);
const ticks = (patterns: string[]) => patterns.reduce((sum, p) => sum + tick(p), 0);

/** Load the rules that belong to the "secret" model, or your own file. */
export function loadRules(source: string | URL = "secret-rules"): Rules {
  return parseRules(readJson(source));
}

/** Check untrusted input and return it as Rules. */
export function parseRules(input: unknown): Rules {
  const r = input as Rules;
  const fail = (why: string): never => {
    throw new Error(`Invalid rules: ${why}`);
  };
  if (typeof r !== "object" || r === null) fail("not an object");
  if (r.format !== 1) fail("format must be 1");
  const ok = (p: unknown) => typeof p === "string" && p !== "" && !/[\0-\x1f]/.test(p) && p.isWellFormed();
  for (const key of ["name", "find", "head", "label"] as const) if (!ok(r[key])) fail(`${key} is empty or invalid`);
  for (const key of ["sure", "look", "skip"] as const) {
    if (!Array.isArray(r[key]) || r[key].length === 0 || !r[key].every(ok)) fail(`${key} needs a list of patterns`);
  }
  if (!Number.isSafeInteger(r.maxLine) || r.maxLine < 1) fail("maxLine must be a whole number above 0");
  return r;
}

/** `  - export "NAME": "value",` becomes `NAME: value`, the form that the model knows. */
function normalCel(rules: Rules, line: string): string {
  const clean = bind("v", 't.substring(size(h)).find("^.*[^,;\\\\s]")', `size(v) > 1 && v.matches("^(\\".*\\"|'.*')$") ? v.substring(1, size(v) - 1) : v`);
  const name = `h.find(${text(rules.label)}).find("^[A-Za-z0-9_./\\\\[\\\\]-]*")`;
  const whole = bind("h", `t.find(${text(rules.head)})`, `h == "" || size(h) == size(t) ? ": " + t : ${name} + ": " + ${clean}`);
  const cut = bind("n", bind("t", `${line}.trim()`, whole), `size(n) > ${rules.maxLine} ? n.substring(0, ${rules.maxLine}) : n`);
  return cut;
}

/** YAML block text, so that people can read the policy. */
const block = (cel: string, indent: number) => `|-\n${cel.split("\n").map((l) => " ".repeat(indent) + l).join("\n")}`;

/** A complete policy file for Kubernetes 1.30 or later. It never prints a value, only names of keys. */
export function kubernetesPolicy(model: Model, rules: Rules, { name = "cel-checknet-secrets", action = "warn" }: KubernetesOptions = {}): string {
  if (!/^[a-z0-9]([-a-z0-9]{0,50}[a-z0-9])?$/.test(name)) throw new Error(`Invalid policy name ${text(name)}`);
  if (action !== "warn" && action !== "deny") throw new Error('action must be "warn" or "deny"');

  const any = (patterns: string[]) => `(${patterns.map((p) => `s.matches(${text(p)})`).join(" ||\n    ")})`;
  const passes = `${any(rules.sure)} ||\n    ${any(rules.look)} &&\n    !${any(rules.skip)}`;
  const judge = matchCel(model, { input: "s", dialect: "kubernetes" });

  // Upper limits of the cost for one line of `size` characters: (size / 10 + 1) * a + b
  const cost = {
    find: { a: tick(rules.find) + 10, b: 100 },
    rules: { a: ticks([rules.head, rules.label, ...rules.sure, ...rules.look, ...rules.skip]) + 40, b: 200 },
    network: { a: ticks(featurePatterns(model)) + 20, b: 200 + 5 * model.layers.reduce((n, l) => n + l.weights.length * (l.weights[0]!.length + 1), 0) },
  };
  const costCel = (s: string, { a, b }: { a: number; b: number }) => `(size(${s}) / 10 + 1) * ${a} + ${b}`;
  const cap = (s: string) => `(size(${s}) > ${rules.maxLine} ? ${rules.maxLine} : size(${s}))`;

  const variables: [string, string, string][] = [
    ["readable", "Can the whole ConfigMap be read within the limits of Kubernetes?",
      `size(object.data) <= ${MAX_KEYS} &&\nobject.data.map(k, ${costCel("object.data[k]", cost.find)}).sum() <= ${COST_BUDGET}`],
    ["found", "For each key, the lines that are worth a look",
      `!variables.readable ? [] : object.data.map(k, [[string(k)],\n  (object.data[k].trim().contains("\\n") ? object.data[k] : k + ": " + object.data[k])\n  .findAll(${text(rules.find)})])\n  .filter(f, size(f[1]) > 0)`],
    ["foundFits", "", `variables.found.map(f, f[1].map(s, (${cap("s")} / 10 + 1) * ${cost.rules.a} + size(s) / 5 + ${cost.rules.b}).sum()).sum() <= ${COST_BUDGET}`],
    ["lines", "The same lines as `name: value`, if the rules say that it could be a secret",
      `!variables.foundFits ? [] : variables.found.map(f, [f[0], f[1]\n  .map(l, ${normalCel(rules, "l")})\n  .filter(s, ${passes})])\n  .filter(f, size(f[1]) > 0)`],
    ["linesFit", "", `variables.lines.map(f, f[1].map(s, ${costCel("s", cost.network)}).sum()).sum() <= ${COST_BUDGET}`],
  ];
  const secrets: [string, string, string] = ["secrets", "The network decides",
    `!variables.linesFit ? [] : variables.lines.map(f, [f[0], f[1].filter(s,\n  ${judge})])\n  .filter(f, size(f[1]) > 0)`];
  for (const [n, , cel] of [...variables, secrets]) {
    if (Array.from(cel).length > KUBERNETES_MAX_EXPRESSION) throw new Error(`The expression for ${n} is too long for Kubernetes. Use a smaller model.`);
  }

  const policy = (n: string, vars: [string, string, string][], expression: string, message: string, messageExpression?: string) => `apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: ${n}
spec:
  failurePolicy: Ignore # an error in this policy never stops a deployment
  matchConstraints:
    resourceRules:
      - apiGroups: [""]
        apiVersions: ["v1"]
        operations: ["CREATE", "UPDATE"]
        resources: ["configmaps"]
  matchConditions:
    - name: has-data
      expression: has(object.data)
    - name: data-is-new # leave old ConfigMaps alone until somebody changes their data
      expression: request.operation == "CREATE" || !has(oldObject.data) || object.data != oldObject.data
  variables:
${vars.map(([v, why, cel]) => `${why ? `    # ${why}\n` : ""}    - name: ${v}\n      expression: ${block(cel, 8)}`).join("\n")}
  validations:
    - expression: ${block(expression, 8)}
      message: ${text(message)}
${messageExpression ? `      messageExpression: ${block(messageExpression, 8)}\n` : ""}`;

  const binding = (n: string, actions: string) => `apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: ${n}
spec:
  policyName: ${n}
  validationActions: [${actions}]
  matchResources:
    objectSelector: # a ConfigMap with this label is not checked
      matchExpressions:
        - { key: ${SKIP_LABEL}, operator: DoesNotExist }
`;

  return `# Generated by cel-checknet. Do not edit. Model: ${model.name}
#
# ${action === "warn" ? "Warns about" : "Refuses"} a ConfigMap that seems to hold a password or key in plain text.
# It can be wrong in both ways. It is a first filter, not security.
${[
    policy(name, [...variables, secrets], "size(variables.secrets) == 0",
      "This ConfigMap seems to hold a secret in plain text. Use a Secret instead.",
      `"Looks like a secret in plain text: " +\nvariables.secrets.map(f, f[0][0] + (size(f[1]) > 1 ? " (" + string(size(f[1])) + " lines)" : "")).join(", ") +\n". Use a Secret instead. If this is wrong, add the label ${SKIP_LABEL}."`),
    binding(name, action === "warn" ? "Warn, Audit" : "Deny"),
    // A separate policy, so that a ConfigMap is never refused only because it is big.
    policy(`${name}-limit`, variables, "variables.readable && variables.foundFits && variables.linesFit",
      "Not checked for secrets: this ConfigMap is too big, or too many of its lines could be secrets. Look at it yourself."),
    binding(`${name}-limit`, "Warn, Audit"),
  ].join("---\n")}`;
}

/** The label that turns the check off for one ConfigMap. */
export const SKIP_LABEL = "cel-checknet/skip";
