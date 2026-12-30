# Does the secret model beat simpler tools?

How the data was made: [LABELING.md](LABELING.md). All tests: 30 December 2026.

**Short answer: rules first, then a small network, is the best mix we found. Compared with good
rules alone it gives about half the wrong alarms and misses a few more weak passwords. It passed our
limit, but only just. It does not catch everything.**

## The final design, on new data

Rules look at every line first. They are wide on purpose. The network, 577 numbers, then judges only
the lines that they find. It was finished and frozen before anyone looked at the new data: 698 lines
from 184 owners who gave nothing to the first data set, 233 of them secrets. The test ran once.

| | Strong secrets caught | Weak passwords caught | All | Wrong alarms | Alarms that are right |
| --- | --- | --- | --- | --- | --- |
| Gitleaks 8.30.1, default rules | 45 of 91 (49%) | 1 of 142 (1%) | 20% | 2 | 96% |
| Careful rules alone | 89 of 91 (98%) | 136 of 142 (96%) | 97% | 77 | 75% |
| **Rules, then network** | **90 of 91 (99%)** | **129 of 142 (91%)** | **94%** | **41** | **84%** |

The limit was set before the test: at least 30% fewer wrong alarms than the careful rules, and at most
3 points fewer secrets caught. The result: **47% fewer** (95% range 18% to 66%) and **2.6 points
fewer** (range 7.2 fewer to 0.5 more). **Passed.**

### Read this before you trust it

- **It passed by one secret.** One more missed secret, and the loss would have been over 3 points.
- **Luck in training matters.** We trained the same network five more times with other random starts.
  Wrong alarms were 35 to 38, but three of the five missed one secret more and would not have passed.
- **26 lines were left out**, because their text does not say if they are secrets. If all 26 were
  secrets, the loss would be 3.9 points.
- **A linear model is about as good.** In the same place it caught the same number, with 45 wrong
  alarms instead of 41. The gain comes from the two steps, not from the network.
- **The network needs the rules.** Alone it gave 103 wrong alarms.
- **What it misses** is mostly weak: passwords inside a longer command, and values like `passkey_name`.
- **What it gets wrong** is mostly the name of a secret in place of the secret, such as
  `password: smtp_password`.

These checks came after the test and changed nothing in the model.

### Inside Kubernetes

The finished policy gives the same answers. We sent all 8,897 different ConfigMaps we had collected to
Kubernetes 1.38, and every one that it could check got the same answer as in Python. 52 (0.6%) were too big, 3 of
them with a secret. They got the warning that nothing was checked. It gave a warning for about 1 in 10
ConfigMaps, but this data has far more secrets than normal clusters.

---

# The first comparison

Tested with 1,128 values from real ConfigMaps, 250 of them secrets. This is where the two-step idea came from.

**In short: a model alone beats Gitleaks, but a small network is not better than a linear model, and
well-written rules are a much stronger rival than Gitleaks.**

## Results on the test part

| | Strong secrets caught | Weak passwords caught | Wrong alarms | Wrong alarms, estimated for all collected values |
| --- | --- | --- | --- | --- |
| Gitleaks 8.30.1, default rules | 45% | 2% | 7 | 14 |
| Simple rule on the name | 58% | 84% | 162 | 169 |
| Careful rules, written by hand | 91% | 96% | 80 | 80 |
| Linear model | 92% | 91% | 16 | 95 |
| Network, 54 inputs and 8 neurons | 91% | 91% | 16 | 95 |

The last column counts each sampled value as many times as there were values like it.

## The rule we set before

The network had to catch as many secrets as Gitleaks with at least 30% fewer wrong alarms.
At the same number of caught secrets, 37, Gitleaks had 7 wrong alarms and the network 0. **Passed.**
With the limit fixed on the training part, it caught fewer than Gitleaks, 9% against 15%, also with 0 wrong.

## What the rule did not ask

- **Gitleaks was an easy rival.** It is made for source code and for known key formats. It says
  little about `DB_PASSWORD: admin`, and that is what people put in ConfigMaps.
- **The network is no better than the linear model.** The difference is inside the noise.
- **Against careful rules it is mixed.** Among values with a suspicious name, wrong alarms fall from
  80 to 8. But the models also take image digests (`sha256:...`) for secrets, and the rules never do.
  Those are common, so the estimate for all values is no better: 95 against 80.
- **It is expensive.** In Kubernetes 1.38 one expression could check about 125 lines with the
  network, 157 with the linear model and 4,840 with short rules. 83% of the collected ConfigMaps have at most 100 lines.

## The idea that came out of it

Let the rules look first, and ask the model only about lines that they find. Only 0.34% of all
collected lines get that far, so it is also cheap. On this same test part it caught 92% with 16 wrong
alarms, against 94% and 80 for the rules. That was no proof, because the idea came after we had seen
the test part. So we collected new data for the test at the top of this page.

## Fairness notes

- In the first comparison, features and limits were chosen on the training part only. The careful rules were written once and
  not tuned, while the model got one round of improvement.
- Claude, an AI model, wrote the labels, the rules and the features. No person has checked them yet.
- Two notation mistakes in the patterns were fixed after the first test run. The results moved by at most one secret and two wrong alarms.
- Gitleaks saw each value as a one-line file `name: value`. Private keys got a made-up body, because the data keeps only their first line.

```sh
python3 training/compare_secret.py --gitleaks PATH          # training part
python3 training/compare_secret.py --gitleaks PATH --test   # test part
python3 training/train_secret.py                            # models/secret.json
python3 training/fresh_test.py result --gitleaks PATH       # the final design, new data
```
