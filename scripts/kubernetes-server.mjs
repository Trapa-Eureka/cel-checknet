// Start a real Kubernetes API server on this machine, without Docker or a cluster. Needs curl and tar.
import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const root = new URL("../", import.meta.url);
export const group = "/apis/admissionregistration.k8s.io/v1";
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

/** One request. Warnings are the lines that kubectl would print. */
export function api(method, path, body) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: PORT, path, method, rejectUnauthorized: false, headers: { authorization: "Bearer test", "content-type": "application/json" } }, (res) => {
      let data = "";
      res.setEncoding("utf8").on("data", (d) => (data += d)).on("end", () => {
        const warnings = [...(res.headers.warning ?? "").matchAll(/299 - ("(?:[^"\\]|\\.)*")/g)].map((m) => m[1].slice(1, -1).replace(/\\(.)/g, "$1"));
        let answer;
        try { answer = JSON.parse(data); } catch { answer = { message: data }; }
        resolve({ status: res.statusCode, body: answer, warnings });
      });
    });
    req.on("error", reject).end(body && JSON.stringify(body));
  });
}

/** Run `work` while the server is up. */
export async function withServer(version, work) {
  if (await api("GET", "/version").then(() => true, () => false)) throw new Error(`Port ${PORT} is in use. Stop that server first.`);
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
    start("kube-apiserver", [`--etcd-servers=http://127.0.0.1:${ETCD}`, `--secure-port=${PORT}`, "--bind-address=127.0.0.1", "--advertise-address=192.0.2.1", "--endpoint-reconciler-type=none", `--cert-dir=${join(tmp, "certs")}`, `--token-auth-file=${join(tmp, "tokens")}`, "--authorization-mode=RBAC", `--service-account-key-file=${key}`, `--service-account-signing-key-file=${key}`, "--service-account-issuer=https://localhost", "--service-cluster-ip-range=10.0.0.0/24", "--disable-admission-plugins=ServiceAccount"]),
  ];
  try {
    for (let i = 0; ; i++) {
      if (servers.some((s) => s.exitCode !== null) || i > 120) throw new Error(`Kubernetes ${version} did not start\n${readFileSync(join(tmp, "log"), "utf8").slice(-2000)}`);
      if (await api("GET", "/api/v1/namespaces/default").then((r) => r.status === 200, () => false)) break;
      await sleep(500);
    }
    const server = (await api("GET", "/version")).body.gitVersion;
    if (server !== `v${version}`) throw new Error(`Port ${PORT} is used by another server (${server})`);
    await work();
  } finally {
    for (const s of servers.reverse()) { s.kill(); await s.done; }
    rmSync(tmp, { recursive: true, force: true });
  }
}
