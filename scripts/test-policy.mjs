// Install the finished policy files in a real API server and send ConfigMaps to them.
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parseAllDocuments } from "yaml";
import { SKIP_LABEL } from "../dist/index.js";
import { api, group, root } from "./kubernetes-server.mjs";

const cases = JSON.parse(readFileSync(new URL("test/fixtures/policy.json", root), "utf8"));
const NAME = "cel-checknet-secrets";
const path = { ValidatingAdmissionPolicy: "validatingadmissionpolicies", ValidatingAdmissionPolicyBinding: "validatingadmissionpolicybindings" };
const map = (data, labels, name = "test") => ({ apiVersion: "v1", kind: "ConfigMap", metadata: { name, labels }, data });
export const send = (data, labels) => api("POST", "/api/v1/namespaces/default/configmaps?dryRun=All", map(data, labels));

/** Errors are ignored in the real file. Here they must be seen, so the test changes that one line. */
export async function install(file) {
  const docs = parseAllDocuments(readFileSync(new URL(file, root), "utf8")).map((d) => d.toJS());
  for (const doc of docs) {
    if (doc.kind === "ValidatingAdmissionPolicy") doc.spec.failurePolicy = "Fail";
    const { status, body } = await api("POST", `${group}/${path[doc.kind]}`, doc);
    if (status !== 201) throw new Error(`${file}: ${body.message}`);
  }
  const big = { a: "x".repeat(900_000) };
  for (let i = 0; !((await send({ PASSWORD: "x9Kd82mfkQ4t" })).warnings.length + ((await send({ PASSWORD: "x9Kd82mfkQ4t" })).status === 422)) || !(await send(big)).warnings.length; i++) {
    if (i > 60) throw new Error(`${file} never became active`);
    await sleep(500);
  }
  return async () => {
    for (const doc of docs) await api("DELETE", `${group}/${path[doc.kind]}/${doc.metadata.name}`);
    for (let i = 0; (await send({ PASSWORD: "x9Kd82mfkQ4t" })).status !== 201 || (await send(big)).warnings.length; i++) {
      if (i > 60) throw new Error("the policy did not go away");
      await sleep(500);
    }
  };
}

/** { key: lines } from the message. */
export function found(message) {
  const list = message?.match(/plain text: (.*)\. Use a Secret/s)?.[1];
  return Object.fromEntries((list?.split(", ") ?? []).map((s) => { const m = s.match(/^(.*?)(?: \((\d+) lines\))?$/); return [m[1], Number(m[2] ?? 1)]; }));
}
const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

export async function testPolicy(version) {
  const wrong = [];
  const expect = (ok, what) => { if (!ok) wrong.push(what); };
  let remove = await install("rules/kubernetes/secrets.yaml");
  for (const [i, { data, secrets }] of cases.entries()) {
    const { status, body, warnings } = await send(data);
    const got = found(warnings.join(" "));
    // One warning, or none at all. An error inside the policy would be a warning too.
    expect(status === 201 && same(got, secrets) && warnings.length === (Object.keys(secrets).length ? 1 : 0), `ConfigMap ${i}: ${JSON.stringify(got)} instead of ${JSON.stringify(secrets)} ${status === 201 ? warnings : body.message}`);
  }
  const agree = cases.length - wrong.length;

  // The limits. The file estimates the cost of every step, and must stop itself before Kubernetes does.
  const yaml = readFileSync(new URL("rules/kubernetes/secrets.yaml", root), "utf8");
  const [budget] = yaml.match(/(?<=sum\(\) <= )\d+/).map(Number);
  const [find, rules, network] = [/data\[k\]\) \/ 10 \+ 1\) \* (\d+) \+ (\d+)/, /size\(s\)\) \/ 10 \+ 1\) \* (\d+) \+ size\(s\) \/ 5 \+ (\d+)/, /size\(s\) \/ 10 \+ 1\) \* (\d+) \+ (\d+)\)\.sum/].map((r) => yaml.match(r).slice(1).map(Number));
  const cost = (size, [a, b]) => (Math.floor(size / 10) + 1) * a + b;
  const costOfRules = (size) => cost(Math.min(size, 500), rules) + Math.floor(size / 5);
  const lines = (line, n) => Array(n).fill(line).join("\n");
  const keys = (n, value) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, value]));
  const secret = "DB_PASSWORD: x9Kd82mfkQ4t7Wq", long = `password: ${"x9Kd8".repeat(98)}`;
  const limits = [
    ["one long line", (n) => ({ a: "y".repeat(n) }), (n) => cost(n, find), {}],
    ["many short lines", (n) => ({ a: "y\n".repeat(n) }), (n) => cost(2 * n, find), {}],
    ["many keys", (n) => keys(n, "y".repeat(500)), (n) => n * cost(500, find), {}],
    ...["pwd", "pwd: true", "monkey business", "some_password_setting: false ,", `pwd ${"y".repeat(496)}`, `pwd ${"y".repeat(2000)}`].map((l) =>
      [`lines like ${l.slice(0, 20)}`, (n) => ({ a: lines(l, n) }), (n) => n * costOfRules(l.length), {}]),
    ...["pwd: ab1c", secret, long].map((l) => [`secrets like ${l.slice(0, 20)}`, (n) => ({ a: lines(l, n) }), (n) => n * cost(l.length, network), "all"]),
  ];
  for (const [what, data, estimate, secrets] of limits) {
    let [ok, over] = [1, 2_000_000];
    while (over - ok > 1) { const n = (ok + over) >> 1; if (estimate(n) <= budget) ok = n; else over = n; }
    const inside = await send(data(ok));
    const got = found(inside.warnings.join(" "));
    expect(inside.status === 201 && (secrets === "all" ? got.a === ok : inside.warnings.length === 0), `${what} x ${ok}, inside the limit: ${inside.status} ${inside.warnings}`);
    const outside = await send(data(over));
    expect(outside.status === 201 && outside.warnings.length === 1 && outside.warnings[0].includes("Not checked for secrets"), `${what} x ${over}, over the limit: ${outside.status} ${outside.warnings}`);
  }
  const notChecked = async (data, what) => {
    const { status, warnings } = await send(data);
    expect(status === 201 && warnings.length === 1 && warnings[0].includes("Not checked for secrets"), `${what}: ${status} ${warnings}`);
  };
  await notChecked(keys(1_001, "y"), "1001 keys");
  await notChecked(keys(50_000, "y"), "50000 keys");
  await notChecked({ a: `${lines("y".repeat(99), 9_000)}\n${secret}` }, "a secret in 900 KB");

  // What a person sees
  const one = await send({ "app.env": `${secret}\n${secret}2\nLOG=info`, DB_PASSWORD: "x9Kd82mfkQ4t7Wq", ok: "1" });
  expect(same(found(one.warnings[0]), { "app.env": 2, DB_PASSWORD: 1 }), `message: ${one.warnings}`);
  expect(!one.warnings[0].includes("x9Kd"), "the message shows a secret");
  const many = await send(Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`PASSWORD_${"x".repeat(60)}_${i}`, "x9Kd82mfkQ4t7Wq"])));
  expect(many.status === 201 && many.warnings.length === 1 && Object.keys(found(many.warnings[0])).length === 15, `15 long keys: ${many.status} ${many.warnings}`);
  expect((await send({ DB_PASSWORD: "x9Kd82mfkQ4t7Wq" }, { [SKIP_LABEL]: "yes" })).warnings.length === 0, "the label does not turn the check off");
  for (const body of [map(undefined), { ...map(undefined), binaryData: { a: "AAEC" } }]) {
    const r = await api("POST", "/api/v1/namespaces/default/configmaps?dryRun=All", body);
    expect(r.status === 201 && r.warnings.length === 0, `no data: ${r.status} ${r.warnings}`);
  }

  // Changes: a ConfigMap that was there before is left alone until its data changes
  const url = "/api/v1/namespaces/default/configmaps";
  expect((await api("POST", url, map({ DB_PASSWORD: "x9Kd82mfkQ4t7Wq" }, undefined, "old"))).status === 201, "warn mode refused a ConfigMap");
  await remove();
  remove = await install("rules/kubernetes/secrets-deny.yaml");
  const change = (data, labels) => api("PUT", `${url}/old`, map(data, labels, "old"));
  expect((await change({ DB_PASSWORD: "x9Kd82mfkQ4t7Wq" }, { team: "a" })).status === 200, "a new label on an old ConfigMap was refused");
  expect((await change({ DB_PASSWORD: "x9Kd82mfkQ4t7Wr" })).status === 422, "a new secret in an old ConfigMap was accepted");
  expect((await change({ LOG_LEVEL: "info" })).status === 200, "removing the secret was refused");
  const refused = await send({ DB_PASSWORD: "x9Kd82mfkQ4t7Wq" });
  expect(refused.status === 422 && refused.body.message.includes("Use a Secret instead") && !refused.body.message.includes("x9Kd"), `deny: ${refused.status} ${refused.body.message}`);
  await notChecked({ a: "x".repeat(900_000) }, "deny mode, too big");
  await api("DELETE", `${url}/old`);

  for (const n of [NAME, `${NAME}-limit`]) {
    const { typeChecking } = (await api("GET", `${group}/validatingadmissionpolicies/${n}`)).body.status ?? {};
    expect(!typeChecking?.expressionWarnings, `${n}: ${JSON.stringify(typeChecking)}`);
  }
  await remove();
  console.log(`Kubernetes ${version}: the policy agrees with Python on ${agree} of ${cases.length} ConfigMaps. ${wrong.length ? `${wrong.length} FAILURES` : `All ${limits.length} limits, warn, deny and update tests pass`}`);
  if (wrong.length) { console.error(wrong.slice(0, 12).join("\n")); process.exitCode = 1; }
}
