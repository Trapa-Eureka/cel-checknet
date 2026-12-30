import { patternOf, type Feature, type Model } from "./model.js";

/**
 * "standard" uses only what every CEL engine has.
 * "kubernetes" may also use findAll() and substring(), which Kubernetes adds.
 */
export type Dialect = "standard" | "kubernetes";

export interface CelOptions {
  /** CEL expression for the text to check, such as `this` or `object.data[k]`. */
  input: string;
  dialect?: Dialect;
  /** Read only the first characters. Kubernetes only: standard CEL cannot cut a text. */
  maxChars?: number;
}

/** Kubernetes refuses a longer expression. Counted in characters. */
export const KUBERNETES_MAX_EXPRESSION = 100_000;

/** The Rust engine refuses more than 32 nested levels, and a + b + c + ... is one level per term. */
const GROUP = 8;

const text = (s: string) => JSON.stringify(s);

/** A CEL double. `1` would be an int, and CEL does not mix the two. */
function double(v: number): string {
  const s = String(v);
  const d = /[.e]/.test(s) ? s : `${s}.0`;
  return v < 0 ? `(${d})` : d;
}

function add(terms: string[]): string {
  while (terms.length > GROUP) {
    const groups: string[] = [];
    for (let i = 0; i < terms.length; i += GROUP) groups.push(`(${terms.slice(i, i + GROUP).join(" + ")})`);
    terms = groups;
  }
  return terms.join(" + ");
}

/** CEL has no variables. A one-item list with map() computes a value once and gives it a name. */
const bind = (name: string, value: string, body: string) => `[${value}].map(${name}, ${body})[0]`;

/** s is the text, n its length as a double, at least 1. */
function featureCel(f: Feature, dialect: Dialect): string {
  switch (f.type) {
    case "substring":
      return `([${f.values.map(text).join(", ")}].exists(v, s.contains(v)) ? 1.0 : 0.0)`;
    case "length":
      return `(size(s) > ${f.max} ? 1.0 : double(size(s))/${double(f.max)})`;
    case "ratio":
      if (dialect !== "kubernetes") {
        throw new Error(`Feature "${f.name}" counts matches. Only the kubernetes dialect can do that.`);
      }
      return `double(s.findAll(${text(f.pattern)}).size())/n`;
    default:
      return `(s.matches(${text(patternOf(f))}) ? 1.0 : 0.0)`;
  }
}

/** CEL expression for the raw score, a double. */
export function scoreCel(model: Model, { input, dialect = "standard", maxChars }: CelOptions): string {
  if (maxChars !== undefined) {
    if (dialect !== "kubernetes") throw new Error("maxChars needs the kubernetes dialect");
    if (!Number.isSafeInteger(maxChars) || maxChars < 1) throw new Error("maxChars must be a whole number above 0");
  }
  let net = `[[${model.features.map((f) => featureCel(f, dialect)).join(", ")}]]`;
  for (const layer of model.layers) {
    const rows = layer.weights.map((row, j) =>
      add([double(layer.bias[j]!), ...row.flatMap((w, i) => (w === 0 ? [] : [`${double(w)}*x[${i}]`]))]),
    );
    net += `.map(x, [${rows.join(", ")}]${layer.activation === "relu" ? ".map(z, z > 0.0 ? z : 0.0)" : ""})`;
  }
  net += "[0][0]";
  if (model.features.some((f) => f.type === "ratio")) net = bind("n", "size(s) > 0 ? double(size(s)) : 1.0", net);
  const value = maxChars === undefined ? input : bind("t", input, `size(t) > ${maxChars} ? t.substring(0, ${maxChars}) : t`);
  return checkSize(bind("s", value, net), dialect);
}

/** CEL expression that is true when the text matches what the model looks for. */
export function matchCel(model: Model, options: CelOptions): string {
  return checkSize(`${scoreCel(model, options)} >= ${double(model.threshold)}`, options.dialect);
}

function checkSize(cel: string, dialect?: Dialect): string {
  const size = Array.from(cel).length;
  if (dialect === "kubernetes" && size > KUBERNETES_MAX_EXPRESSION) {
    throw new Error(`The expression has ${size} characters and Kubernetes allows ${KUBERNETES_MAX_EXPRESSION}. Use a smaller model or round its weights.`);
  }
  return cel;
}
