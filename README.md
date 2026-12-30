# cel-checknet

Small neural networks as plain CEL rules.

cel-checknet turns a tiny trained model into one expression in
[CEL](https://cel.dev), the rule language that Kubernetes and
[Protovalidate](https://protovalidate.com) already run. The system you have does
the scoring. There is no AI server, no webhook and no API call.

> **Work in progress.** The converter works and is tested. The ready-made rules, the
> command line tool and the npm package do not exist yet. See [Status](#status).

## What it will do

| Where | What it checks | State |
| --- | --- | --- |
| Kubernetes admission policy | Secrets pasted into a ConfigMap in plain text | Converter done. The model is not trained yet |
| Protovalidate | Spam in text that reaches your API | Converter done. The rule file is next |

It is the sister project of [pg-checknet](https://github.com/Trapa-Eureka/pg-checknet),
which puts the same kind of network inside a database `CHECK` constraint. Both read
the same model files.

## Try the converter

You need Node.js 22 or later.

```sh
git clone https://github.com/Trapa-Eureka/cel-checknet.git
cd cel-checknet
npm install
npm run build
```

This turns the English spam model of pg-checknet into CEL:

```js
// try.mjs
import { loadModel, matchCel, score } from "./dist/index.js";

const model = loadModel("node_modules/pg-checknet/models/spam-en.json");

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
| `loadModel(path)`, `parseModel(json)` | A checked model, or an error that says what is wrong |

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
| Rust (inside `protovalidate` for Python) | 6 | 660 of 660, checked by hand | 1.8e-15 |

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
- [ ] 3. Protovalidate spam rule
- [ ] 4. Data for the secret model
- [ ] 5. Compare the secret model with Gitleaks. If it is not better, it will not ship
- [ ] 6. Kubernetes policy
- [ ] 7. Command line tool, guides and demo
- [ ] 8. First release

## Development

```sh
npm test                    # fast, in JavaScript
npm run test:kubernetes     # inside real Kubernetes API servers
npm run check               # everything
```

`npm run test:kubernetes` downloads free API server builds into `.cache/`. It needs
`curl` and `tar`, but no Docker and no cluster. There is no hosted CI.

After you change `training/model.py`, write the expected scores again with
`python3 training/make_fixtures.py`. It needs only Python.

## License

[MIT](LICENSE)
