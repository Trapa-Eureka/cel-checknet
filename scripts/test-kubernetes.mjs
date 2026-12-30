// Compare the generated CEL with the Python scores inside real Kubernetes API servers.
// Usage: node scripts/test-kubernetes.mjs [version ...]   Needs curl and tar. No Docker, no cluster.
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { loadModel, matchCel, scoreCel } from "../dist/index.js";
import { api, group, root, withServer } from "./kubernetes-server.mjs";
import { testPolicy } from "./test-policy.mjs";

const versions = process.argv.length > 2 ? process.argv.slice(2) : ["1.36.2", "1.37.0", "1.38.0"];
const fixture = JSON.parse(readFileSync(new URL("test/fixtures/parity.json", root), "utf8"));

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

async function testModels(version) {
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
}

for (const v of versions) {
  await withServer(v, async () => {
    await testModels(v);
    await testPolicy(v);
  });
}
