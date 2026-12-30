# cel-checknet

Small neural networks as plain CEL rules.

cel-checknet turns a tiny trained model into one expression in
[CEL](https://cel.dev), the rule language that Kubernetes and
[Protovalidate](https://protovalidate.com) already run. The system you have does
the scoring. There is no AI server, no webhook and no API call.

![Kubernetes warns about two secrets in a ConfigMap](docs/demo.gif)

| Where | What it checks |
| --- | --- |
| [Protovalidate](#block-spam-with-protovalidate) | Spam in text that reaches your API |
| [Kubernetes admission policy](#find-secrets-in-configmaps-with-kubernetes) | Secrets pasted into a ConfigMap in plain text |

It is the sister project of [pg-checknet](https://github.com/Trapa-Eureka/pg-checknet),
which puts the same kind of network inside a database `CHECK` constraint. Both read
the same model files.

## Try it now

This needs Node.js 22 or later, and no server or cluster:

```sh
npx cel-checknet test secret "DB_PASSWORD=admin"
npx cel-checknet test spam "FREE prize! Call 0900123456 now"
```

`npx cel-checknet --help` shows all commands. They print text and never connect to anything.

## Block spam with Protovalidate

To see it work first, run the small TypeScript example. It needs Git and `curl`:

```sh
git clone https://github.com/Trapa-Eureka/cel-checknet.git
cd cel-checknet/examples/protovalidate
npm install
npm start
```

It publishes a normal comment and holds a spam comment for review. Now in your own project:

Put the rule into your Protobuf folder as `checknet/spam.proto`. If that folder is `proto`:

```sh
mkdir -p proto/checknet
npx cel-checknet protovalidate -o proto/checknet/spam.proto
```

Then add one line to a field:

```proto
syntax = "proto3";

package blog.v1;

import "buf/validate/validate.proto";
import "checknet/spam.proto";

message CreateCommentRequest {
  string text = 1 [(buf.validate.field).string.(checknet.not_spam) = true];
}
```

Generate your code as usual. A text that looks like spam now fails validation with the
rule id `string.not_spam`.

- **Python** needs nothing else.
- **Go** needs an import path for the rule file. Use Buf managed mode, or write the file
  yourself with `--go-package`.
- **Java** was tested with messages built from descriptors, not with generated code. There the
  validator needs the rule as an extension, as in [`Check.java`](test/protovalidate/java/src/main/java/Check.java).
- **TypeScript** needs the rule file in the validator:

```ts
import { create, createRegistry } from "@bufbuild/protobuf";
import { createValidator } from "@bufbuild/protovalidate";
import { file_checknet_spam } from "./gen/checknet/spam_pb.js";
import { CreateCommentRequestSchema } from "./gen/blog_pb.js";

// Make this once. The first check takes about 0.1 s, because it reads the whole rule.
const validator = createValidator({ registry: createRegistry(file_checknet_spam) });

export function receive(text: string) {
  const result = validator.validate(CreateCommentRequestSchema, create(CreateCommentRequestSchema, { text }));
  if (result.kind === "error") throw result.error; // the rule could not run
  if (result.kind === "valid") return { status: "published" };
  // It can be wrong about a real person. Keep the text and let someone look at it.
  if (result.violations.every((v) => v.ruleId === "string.not_spam")) return { status: "held for review", text };
  return { status: "refused", why: result.violations.map((v) => v.message) };
}
```

**How good is it?** This is the English model of pg-checknet. On old English SMS messages it
caught 90.5% of spam and stopped 0.28% of normal messages by mistake
([how it was measured](https://github.com/Trapa-Eureka/pg-checknet#how-good-is-it)).
Your users write differently, so watch it on your own data before you block anyone.

**How long does it take?** One run on a cloud machine. Compare the rows, not the numbers.

| | 100 characters | 1,000 | 5,000 |
| --- | --- | --- | --- |
| Python | 0.07 ms | 0.15 ms | 0.5 ms |
| Go | 0.3 ms | 2 ms | 10 ms |
| TypeScript | 0.9 ms | 6 ms | 28 ms |

Texts over 5,000 characters fail with the same rule id and their own message. They are
not scored, so a huge text cannot keep your server busy.

The rule uses extension number 51873, from the range that Protovalidate keeps for private
use. If another rule in your project has it, choose another one with `--number`.

## Find secrets in ConfigMaps with Kubernetes

A ConfigMap is not encrypted and many people can read it, so passwords do not belong there.
This policy warns when one looks like it holds a password or key.

**1. Have a cluster.** You need `kubectl` and Kubernetes 1.30 or later. The policy is for the whole
cluster, so try it on a practice cluster first. If `kubectl get nodes` lists one that you may use
for tests, go to step 2.

If you have none, make one with [kind](https://kind.sigs.k8s.io/docs/user/quick-start/#installation). It needs
Docker to be running. Start Docker in any way that works for you: Docker Desktop, from the terminal, or
another tool that gives you a working `docker` command. It is ready when `docker info` shows no error.

```sh
kind create cluster --name checknet
```

Any other practice cluster, such as minikube, is fine too.

**2. Install the policy.**

```sh
npx cel-checknet kubernetes -o secrets.yaml
kubectl apply -f secrets.yaml
```

You can read the file before you apply it. It is also [here](rules/kubernetes/secrets.yaml).

**3. Try it.** Wait about ten seconds, then:

```sh
kubectl create configmap test --from-literal=DB_PASSWORD=x7Rk2mQ9vLp4
```

```
Warning: Validation failed for ValidatingAdmissionPolicy 'cel-checknet-secrets' with binding
'cel-checknet-secrets': Looks like a secret in plain text: DB_PASSWORD. Use a Secret instead.
If this is wrong, add the label cel-checknet/skip.
configmap/test created
```

**4. Clean up.** `kind delete cluster --name checknet`, or to remove only the policy,
`kubectl delete -f secrets.yaml`.

| If you see | It means |
| --- | --- |
| `localhost:8080 ... connection refused` | `kubectl` has no cluster. Do step 1 |
| `failed to connect to the docker API` | Docker is not running. Start it and try again |
| No warning | The policy is not active yet. Wait a little and use another ConfigMap name |

Good to know:

- **It only warns.** The ConfigMap is still saved. To refuse it instead, write the
  file with `--deny` and apply it again. Try the warnings for a while first.
- **It names keys and never shows a value**, because warnings can end up in logs.
- **It leaves old ConfigMaps alone** until somebody changes their data.
- **It says so when it cannot check.** A ConfigMap over about 130 KB, or with very many lines that
  could be secrets, gets its own warning. It is not refused for that, even with `--deny`.
- **To skip one ConfigMap**, give it the label `cel-checknet/skip: "true"`. Anybody who can write the
  ConfigMap can do that too.

**How does it decide?** Rules pick the lines that could be a secret, and a small network judges
only those lines.

**How good is it?** On 698 lines from public repositories that it had never seen, it caught 90 of 91 strong
secrets and 129 of 142 weak passwords such as `admin`. 16% of its alarms were wrong. Good rules alone
caught a little more, but 25% of their alarms were wrong. The difference is smaller than it looks, so please read
[the results](training/RESULTS.md).

**How long does it take?** One run on a cloud machine, per request.

| ConfigMap | Without | With |
| --- | --- | --- |
| 15 lines | 1.1 ms | 2.2 ms |
| 500 lines | 1.3 ms | 16 ms |
| 120 KB | 2.8 ms | 126 ms |

To see what it says about a file you have, without a cluster:
`npx cel-checknet test secret - < app.properties`. It prints line numbers and names, never values.

## Write your own files

```sh
npx cel-checknet kubernetes --deny --name no-secrets -o no-secrets.yaml
npx cel-checknet protovalidate --max-chars 2000 --message "please write that differently" -o spam.proto
```

`--model my-model.json` takes [your own model](#how-it-works).

### From JavaScript

`npm install cel-checknet`. This turns the English spam model into one CEL expression, for any other
system that runs CEL:

```js
// try.mjs
import { loadModel, matchCel, score } from "cel-checknet";

const model = loadModel("spam-en");

console.log(matchCel(model, { input: "this" }));             // the CEL rule
console.log(score(model, "FREE prize! Call 0900123456"));    // the same score in JavaScript
```

```sh
node try.mjs
```

| Function | Gives you |
| --- | --- |
| `matchCel(model, options)` | A CEL expression that is `true` when the text matches |
| `scoreCel(model, options)` | A CEL expression for the raw score |
| `score(model, text)` | The same score, computed in JavaScript |
| `protovalidateRule(model, options)` | A complete `.proto` rule file |
| `kubernetesPolicy(model, rules, options)` | A complete Kubernetes policy file |
| `findSecrets(model, rules, data)` | Where a ConfigMap seems to hold secrets, computed in JavaScript |
| `loadModel(source)`, `loadRules(source)`, `parseModel(json)` | A checked model, or an error that says what is wrong |

Options of `matchCel` and `scoreCel`:

| Option | Meaning |
| --- | --- |
| `input` | CEL for the text to check, such as `this` or `object.data["key"]`. It goes into the rule as it is, so never build it from user input |
| `dialect` | `"standard"` (default) runs on any CEL engine. `"kubernetes"` may also use functions that only Kubernetes has |
| `maxChars` | Read only the first characters. Kubernetes only |

## How it works

1. Each feature becomes a number. For example, "contains the word *free*" is 1 or 0.
2. Each neuron becomes a sum: `0.3 + 1.2*x[0] + (-0.7)*x[1]`.
3. CEL has no variables, so `[value].map(x, ...)` computes each layer once and passes it on.

The model file is JSON. These are the features it can use:

| Feature | Value | Works in |
| --- | --- | --- |
| `word`, `latin-word` | 1 if the whole word is there | Everywhere |
| `substring` | 1 if any of the texts is there | Everywhere |
| `regex` | 1 if the pattern matches | Everywhere |
| `length` | Number of characters, from 0 to 1 | Everywhere |
| `ratio` | Matches divided by number of characters | Kubernetes only |

Patterns that could mean different things in different engines, such as `.` or `\b`,
are refused when the model is loaded.

## Does it give the same answer?

Yes, in every engine tried so far. Each one was compared with the reference scorer in
Python, on 110 difficult texts: empty, very long, emoji, accents, five languages.

| Engine | Models | Same answer | Largest score difference |
| --- | --- | --- | --- |
| Kubernetes 1.36.2, 1.37.0 and 1.38.0 | 7 | 770 of 770 in each version | 3.6e-15 |
| JavaScript (`@bufbuild/cel`) | 7 | All | Under 1e-9 |

The finished spam rule was also checked through Protovalidate itself, with the same texts,
the length limit and, once by hand, 5,574 real SMS messages:

| Protovalidate | Same answer |
| --- | --- |
| TypeScript 1.3.2 | 5,688 of 5,688 |
| Python 2.2.0 | 5,688 of 5,688 |
| Go 1.4.1 | 5,688 of 5,688 |
| Java 1.4.0 | 114 of 114, without the SMS messages |
| C++ and others | Not tried. [Check it yourself](conformance/README.md) with our texts and answers |

The finished Kubernetes policy was compared with Python too, as whole ConfigMaps:

| ConfigMaps | Kubernetes | Same answer |
| --- | --- | --- |
| 327 made up to be difficult | 1.36.2, 1.37.0 and 1.38.0. Once by hand, 1.30.0 and 1.33.0 | 327 of 327 in each version |
| 8,897 real ones, once by hand | 1.38.0 | 8,841 of 8,841 that it could check. 52 were too big and got the warning, and 4 are not valid ConfigMaps |

This shows that the conversion is exact. It says nothing about how good a model is.

## Limits

- **Kubernetes allows 100,000 characters in one expression.** The converter stops with an
  error above that.
- **Kubernetes also limits the work per policy, and going over can be silent.** The policy
  estimates its own work before every step and warns instead. The tests check both sides of each limit.
- **The Kubernetes policy reads the first 500 characters of a line** and names of up to 80
  characters. It does not read `binaryData`.
- **It is a first filter, not security.** Anyone who can read the rule can read the weights.

## Not there yet

- Other languages than English for spam. pg-checknet has models, but they were not tried here.
- Conftest and other tools that use OPA. They need a different language, Rego.
- A check of the labels by a person. An AI model wrote them, see [LABELING.md](training/LABELING.md).

Found a mistake or a wrong alarm? [Open an issue](https://github.com/Trapa-Eureka/cel-checknet/issues), but
**never paste a real secret into it**. Change the characters first. For a security problem, see [SECURITY.md](SECURITY.md).

## Development

```sh
git clone https://github.com/Trapa-Eureka/cel-checknet.git
cd cel-checknet
npm install

npm test                    # fast, in JavaScript
npm run test:protovalidate  # the spam rule in TypeScript, Python, Go and Java
npm run test:kubernetes     # inside real Kubernetes API servers
npm run check               # everything
npm run build:rules         # write rules/ again after a change
```

`npm run test:protovalidate` skips Python (3.11 or later), Go or Java (with Maven) if you do not
have it, and says so.

`npm run test:kubernetes` downloads free API server builds into `.cache/`. It needs
`curl` and `tar`, but no Docker and no cluster. There is no hosted CI.

After you change `training/model.py` or `training/policy.py`, write the expected answers again with
`python3 training/make_fixtures.py` and `python3 training/make_policy_fixtures.py`. They need only Python.

## License

Code: [MIT](LICENSE). The secret model learned from public ConfigMaps ([details](training/LABELING.md)). The spam model learned from the
[SMS Spam Collection](https://doi.org/10.24432/C5CC84) by Tiago Almeida and J. M. Hidalgo, CC BY 4.0.
