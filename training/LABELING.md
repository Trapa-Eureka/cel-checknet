# Data for the secret model

Real ConfigMaps from public GitHub repositories, labelled by hand. **The data is not in this
repository and will not be published**, because it holds real leaked secrets. Here are only
the method and the counts.

## Rules for handling it

- It stays in `training/data/`, which git ignores.
- Nobody tries a secret to see if it works.
- Only counts and made-up examples are published.
- `show.py` cuts long values, so that labelling does not print whole secrets. Short passwords can still be seen.

## What was collected (30 December 2026)

1,898 repositories were read. 1,279 of them had ConfigMaps, with 32,412 values in 8,909 ConfigMaps.
More than half of the repositories came from topics such as `gitops`. The rest came from GitHub code
search, for ConfigMaps that mention words like `DB_PASSWORD`. **So the share of secrets in this data
is much higher than in normal clusters.**

One unit is a whole one-line value, or one line of a longer value such as a configuration file.

## Labels

| Label | Meaning | Made-up example |
| --- | --- | --- |
| strong | A random-looking secret, or a login to a real outside service. Access key ids count too | `DB_PASSWORD: x7Rk2mQ9vLp4` |
| weak | A password that is easy to guess or a well-known default | `DB_PASSWORD: admin` |
| no | Not a secret: placeholders, variables, encrypted values, names of secrets, public keys, hashes | `DB_PASSWORD: ${DB_PASSWORD}` |
| unsure | Cannot be decided from the text. Left out | |

Results are always shown for strong and weak separately. A weak password is an ordinary word, so
only the name of the setting gives it away.

## Result

| | Test | Train |
| --- | --- | --- |
| Values | 1,128 | 862 |
| strong | 74 (39 owners) | 128 (65 owners) |
| weak | 176 | 159 |
| no | 878 | 575 |
| Owners of repositories | 310 | 295 |

No owner and no value is in both parts. One owner gives at most 10 values per group.

## How values were chosen

| Group | Labelled in test | Secrets found |
| --- | --- | --- |
| The name or format hints at a secret | all 653, 25 of them unsure | 249 |
| Only looks random | 150 of 1,160 | 1 |
| Nothing special | 250 of 4,356 | 0 |
| Cannot be a secret, such as `true` or `${VAR}` | 100 of 3,287 | 0 |

Each sampled value has a weight that says how many values it stands for.

## Known weak points

- **One labeller.** Claude, an AI model, made the labels from shortened values. A simple rule then
  judged the first group again, and every difference was looked at a second time. That corrected 11
  labels and moved 2 from weak to strong. No person has checked the labels yet.
- **The hints and the test are not independent.** A secret with an unusual name and format is only
  found through the samples, so recall is a little too high for every tool.
- **Test has only 74 strong secrets.** One more or less moves the result by more than 1 point.

## The second set, for the final test

391 more repositories were read, only from owners who are not in the first set. They gave 38,790 lines.
Every line that either set of rules noticed was labelled, 474 in all, at most 10 per owner. So were 100 of
347 other lines with a hint in the name or format, and 150 of 2,247 lines without one.

| strong | weak | no | unsure |
| --- | --- | --- | --- |
| 91 | 142 | 465 | 26 |

The model was frozen before these lines were looked at, and its answers were not shown during labelling.
The labeller was the same AI model that wrote the rules, so this is not an independent check. No secret
was found in the 250 lines that neither set of rules noticed, apart from two weak passwords.

## What it says about the design

- 183 of the 537 secrets in both parts are inside longer values.
- 105 of those 183 start after the first 256 characters of the value, so a policy that reads only the
  start of a value misses them. It has to read line by line.
- Half of all ConfigMaps have 15 lines or fewer, and 95% have at most 548. 4.7% have more than 600.

## Do it again

```sh
pip install pyyaml
python3 training/collect_configmaps.py find
python3 training/collect_configmaps.py fetch    # again until it says done
python3 training/make_units.py
python3 training/make_batch.py                  # what to label
# write training/data/labels.json: { "<id>": "strong" | "weak" | "no" | "unsure" }
python3 training/build_dataset.py
```
