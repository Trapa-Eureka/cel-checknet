# cel-checknet

Small neural networks as plain CEL rules.

cel-checknet turns a tiny trained model into one expression in
[CEL](https://cel.dev), the rule language that Kubernetes and
[Protovalidate](https://protovalidate.com) already run. The system you have does
the scoring. There is no AI server, no webhook and no API call.

> **Work in progress.** The Protovalidate spam rule is ready to try. The Kubernetes
> policy, the command line tool and the npm package do not exist yet. See [Status](#status).

| Where | What it checks | State |
| --- | --- | --- |
| Protovalidate | Spam in text that reaches your API | Ready to try |
| Kubernetes admission policy | Secrets pasted into a ConfigMap in plain text | The model is trained and tested ([results](training/RESULTS.md)). The policy is next |

It is the sister project of [pg-checknet](https://github.com/Trapa-Eureka/pg-checknet),
which puts the same kind of network inside a database `CHECK` constraint. Both read
the same model files.

## Block spam with Protovalidate

Copy [`rules/checknet/spam.proto`](rules/checknet/spam.proto) into your Protobuf folder as
`checknet/spam.proto`. Then add one line to a field:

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
  yourself with the `goPackage` option below.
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
not scored, so a huge text cannot keep your server busy. For another limit, message or
name, or for your own model, write the file yourself with
`protovalidateRule(model, { maxChars, message, package, rule, number, goPackage })`.

The rule uses extension number 51873, from the range that Protovalidate keeps for private
use. If another rule in your project has it, choose another `number`.

## Try the converter

You need Node.js 22 or later.

```sh
git clone https://github.com/Trapa-Eureka/cel-checknet.git
cd cel-checknet
npm install
npm run build
```

This turns the English spam model into CEL:

```js
// try.mjs
import { loadModel, matchCel, score } from "./dist/index.js";

const model = loadModel("models/spam-en.json");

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
| `loadModel(path)`, `parseModel(json)` | A checked model, or an error that says what is wrong |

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
| Java, C++ | Not tried |

This shows that the conversion is exact. It says nothing about how good a model is.

## Limits

- **Kubernetes allows 100,000 characters in one expression.** The converter stops with an
  error above that.
- **Kubernetes also limits the work per expression.** In early tests a network with 241
  numbers could check about 400 to 600 values in one ConfigMap, and one with 961 about
  170 to 200. Details, in Korean: [spike/README.md](spike/README.md).
- **It is a first filter, not security.** Anyone who can read the rule can read the weights.

## Status

- [x] 1. Check that the idea works in both systems
- [x] 2. Converter
- [x] 3. Protovalidate spam rule
- [x] 4. Data for the secret model ([how it was made](training/LABELING.md))
- [x] 5. Secret model: rules first, then a network. Compared with Gitleaks and with plain rules ([results](training/RESULTS.md))
- [ ] 6. Kubernetes policy
- [ ] 7. Command line tool, guides and demo
- [ ] 8. First release

## Development

```sh
npm test                    # fast, in JavaScript
npm run test:protovalidate  # the spam rule in TypeScript, Python and Go
npm run test:kubernetes     # inside real Kubernetes API servers
npm run check               # everything
npm run build:rules         # write rules/ again after a change
```

`npm run test:protovalidate` skips Python (3.11 or later) or Go if you do not have it, and says so.

`npm run test:kubernetes` downloads free API server builds into `.cache/`. It needs
`curl` and `tar`, but no Docker and no cluster. There is no hosted CI.

After you change `training/model.py`, write the expected scores again with
`python3 training/make_fixtures.py`. It needs only Python.

## License

Code: [MIT](LICENSE). The spam model learned from the
[SMS Spam Collection](https://doi.org/10.24432/C5CC84) by Tiago Almeida and J. M. Hidalgo, CC BY 4.0.
