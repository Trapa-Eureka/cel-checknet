// Compare the generated CEL with the Python scores inside real Kubernetes API servers.
// Usage: node scripts/test-kubernetes.mjs [version ...]   Needs curl and tar. No Docker, no cluster.
import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { loadModel, matchCel, scoreCel } from "../dist/index.js";

const versions = process.argv.length > 2 ? process.argv.slice(2) : ["1.36.2", "1.37.0", "1.38.0"];
const root = new URL("../", import.meta.url);
const fixture = JSON.parse(readFileSync(new URL("test/fixtures/parity.json", root), "utf8"));
const [PORT, ETCD, PEER] = [16443, 12379, 12380];

function download(version) {
  const platform = `${process.platform === "win32" ? "windows" : process.platform}-${process.arch === "x64" ? "amd64" : process.arch}`;
  const dir = new URL(`.cache/envtest-${version}-${platform}/`, root).pathname;
  if (!existsSync(dir)) {
    const part = `${dir.slice(0, -1)}.part`;
    rmSync(part, { recursive: true, force: true });
    mkdirSync(part, { recursive: true });
    const name = `envtest-v${version}-${platform}.tar.gz`;
    execFileSync("curl", ["-fsSL", "-o", join(part, name), `https://github.com/kubernetes-sigs/controller-tools/releases/download/envtest-v${version}/${name}`]);
    execFileSync("tar", ["xzf", name], { cwd: part });
    renameSync(part, dir);
  }
  return join(dir, "controller-tools/envtest");
}

function api(method, path, body) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: PORT, path, method, rejectUnauthorized: false, headers: { authorization: "Bearer test", "content-type": "application/json" } }, (res) => {
      let data = "";
      res.setEncoding("utf8").on("data", (d) => (data += d)).on("end", () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); } catch { resolve({ status: res.statusCode, body: { message: data } }); }
      });
    });
    req.on("error", reject).end(body && JSON.stringify(body));
  });
}

const group = "/apis/admissionregistration.k8s.io/v1";

/** A policy that refuses every ConfigMap and reports the score and the verdict in the message. */
async function install(name, model) {
  const options = { input: "object.data.text", dialect: "kubernetes", maxChars: fixture.short };
  const meta = { apiVersion: "admissionregistration.k8s.io/v1", metadata: { name } };
  const policy = await api("POST", `${group}/validatingadmissionpolicies`, {
    ...meta, kind: "ValidatingAdmissionPolicy",
    spec: {
      matchConstraints: { resourceRules: [{ apiGroups: [""], apiVersions: ["v1"], operations: ["CREATE"], resources: ["configmaps"] }] },
      matchConditions: [{ name: "only-this-model", expression: `object.metadata.name == ${JSON.stringify(name)}` }],
      variables: [{ name: "score", expression: scoreCel(model, options) }, { name: "match", expression: matchCel(model, options) }],
      validations: [{ expression: "false", message: "failed", messageExpression: "'score=' + string(variables.score) + ' match=' + string(variables.match)" }],
    },
  });
  if (policy.status !== 201) throw new Error(`${name}: ${policy.body.message.slice(-400)}`);
  const binding = await api("POST", `${group}/validatingadmissionpolicybindings`, { ...meta, kind: "ValidatingAdmissionPolicyBinding", spec: { policyName: name, validationActions: ["Deny"] } });
  if (binding.status !== 201) throw new Error(binding.body.message);
}

async function check(version) {
  const bin = download(version);
  const tmp = mkdtempSync(join(tmpdir(), "cel-checknet-"));
  const key = join(tmp, "sa.key");
  writeFileSync(key, generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs1", format: "pem" }), { mode: 0o600 });
  writeFileSync(join(tmp, "tokens"), "test,admin,1,system:masters\n", { mode: 0o600 });
  const log = openSync(join(tmp, "log"), "w");
  const start = (cmd, args) => {
    const child = spawn(join(bin, cmd), args, { stdio: ["ignore", log, log] });
    child.on("error", () => {});
    child.done = new Promise((r) => { child.on("exit", r); child.on("error", r); });
    return child;
  };
  const servers = [
    start("etcd", ["--data-dir", join(tmp, "etcd"), `--listen-client-urls=http://127.0.0.1:${ETCD}`, `--advertise-client-urls=http://127.0.0.1:${ETCD}`, `--listen-peer-urls=http://127.0.0.1:${PEER}`]),
    start("kube-apiserver", [`--etcd-servers=http://127.0.0.1:${ETCD}`, `--secure-port=${PORT}`, "--bind-address=127.0.0.1", `--cert-dir=${join(tmp, "certs")}`, `--token-auth-file=${join(tmp, "tokens")}`, "--authorization-mode=RBAC", `--service-account-key-file=${key}`, `--service-account-signing-key-file=${key}`, "--service-account-issuer=https://localhost", "--service-cluster-ip-range=10.0.0.0/24", "--disable-admission-plugins=ServiceAccount"]),
  ];
  try {
    for (let i = 0; ; i++) {
      if (servers.some((s) => s.exitCode !== null) || i > 120) throw new Error(`Kubernetes ${version} did not start\n${readFileSync(join(tmp, "log"), "utf8").slice(-2000)}`);
      if (await api("GET", "/api/v1/namespaces/default").then((r) => r.status === 200, () => false)) break;
      await sleep(500);
    }
    const server = (await api("GET", "/version")).body.gitVersion;
    if (server !== `v${version}`) throw new Error(`Port ${PORT} is used by another server (${server})`);
    let count = 0, worst = 0;
    const wrong = [];
    for (const [name, scores] of Object.entries(fixture.shortScores)) {
      const model = loadModel(new URL(name === "structure-test" ? "test/fixtures/structure-test.json" : `node_modules/pg-checknet/models/${name}.json`, root));
      await install(name, model);
      const send = (text) => api("POST", "/api/v1/namespaces/default/configmaps?dryRun=All", { apiVersion: "v1", kind: "ConfigMap", metadata: { name }, data: { text } });
      for (let i = 0; (await send("ready?")).status === 201; i++) {   // the policy needs a moment to become active
        if (i > 60) throw new Error(`${name}: the policy never became active`);
        await sleep(500);
      }
      for (const [i, text] of fixture.texts.entries()) {
        const { body } = await send(text);
        const m = body.message?.match(/score=(\S+) match=(true|false)/);
        const difference = m ? Math.abs(Number(m[1]) - scores[i]) : Infinity;
        if (!(difference < 1e-9) || (m[2] === "true") !== scores[i] >= model.threshold) wrong.push(`${name} ${JSON.stringify(text.slice(0, 60))}: ${m ? m[0] : body.message}, expected ${scores[i]}`);
        else worst = Math.max(worst, difference);
        count++;
      }
      const { typeChecking } = (await api("GET", `${group}/validatingadmissionpolicies/${name}`)).body.status ?? {};
      if (typeChecking?.expressionWarnings) wrong.push(`${name}: ${JSON.stringify(typeChecking)}`);
    }
    console.log(`Kubernetes ${version}: ${count - wrong.length} of ${count} agree with Python, largest score difference ${worst.toExponential(1)}`);
    if (wrong.length) { console.error(wrong.slice(0, 10).join("\n")); process.exitCode = 1; }
  } finally {
    for (const s of servers.reverse()) { s.kill(); await s.done; }
    rmSync(tmp, { recursive: true, force: true });
  }
}

for (const v of versions) await check(v);
