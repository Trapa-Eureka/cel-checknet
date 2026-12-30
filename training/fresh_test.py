"""A second, untouched test for the finished two-step detector.

    prepare   cut the values of the new repositories into lines and choose what to label
    result    compare, once all chosen lines have a label

New means: the owner of the repository gave nothing to the first data set. The detector was
finished before any of these lines were looked at.
"""
import argparse
import json
import random
from collections import Counter, defaultdict

import numpy as np

from compare_secret import careful, gitleaks, row
from make_units import DATA, KNOWN, named_like_secret, units
from model import score
from secret_features import line
from two_steps import step1

PER_OWNER, SAMPLES = 10, {"rules": 1_000, "hinted": 100, "other": 150}
FRESH = DATA / "fresh"


def prepare():
    repos = set(json.loads((DATA / "fresh-repos.json").read_text()))
    old = {(u["key"].lower(), u["value"]) for u in map(json.loads, (DATA / "old/units.jsonl").open(encoding="utf8"))}
    seen, found = set(), []
    for r in map(json.loads, (DATA / "configmaps.jsonl").open(encoding="utf8")):
        if r["repo"] in repos:
            for key, value, kind in units(r):
                value = value[:2_000]
                if (key.lower(), value) not in seen and (key.lower(), value) not in old:
                    seen.add((key.lower(), value))
                    found.append({"key": key, "value": value, "kind": kind, "owner": r["repo"].split("/")[0].lower()})
    random.Random(21).shuffle(found)
    pools, used = defaultdict(list), Counter()
    for u in found:
        text = line(u["key"], u["value"])
        # Either set of rules is enough to be chosen, so that neither has an advantage.
        group = "rules" if step1(text) or careful(text) else "hinted" if named_like_secret(u["key"]) or KNOWN.search(u["value"]) else "other"
        if used[u["owner"], group] < PER_OWNER:
            used[u["owner"], group] += 1
            pools[group].append(u)
    chosen = []
    for group, n in SAMPLES.items():
        take = pools[group][:n]
        chosen += [{**u, "stratum": group, "weight": len(pools[group]) / len(take)} for u in take]
        print(group, "pool", len(pools[group]), "taken", len(take))
    print("lines", len(found), "owners", len({u["owner"] for u in chosen}))
    FRESH.mkdir(exist_ok=True)
    (FRESH / "chosen.json").write_text(json.dumps(chosen))


def result(binary):
    chosen = json.loads((FRESH / "chosen.json").read_text())
    labels = json.loads((FRESH / "labels.json").read_text())
    if len(labels) != len(chosen):
        raise SystemExit("some lines have no label")
    rows = [{**c, "label": x} for c, x in zip(chosen, labels) if x != "unsure"]
    T = [line(r["key"], r["value"]) for r in rows]
    L, W, G = (np.array([r[k] for r in rows]) for k in ("label", "weight", "owner"))
    model = json.loads((DATA.parent.parent / "models/secret.json").read_text())
    first = np.array([step1(t) for t in T])
    s = np.array([score(model, t) for t in T])
    rules, both = np.array([careful(t) for t in T]), first & (s >= model["threshold"])
    print(f"{len(T)} lines from {len(set(G))} owners, {(L != 'no').sum()} secrets from {len(set(G[L != 'no']))} owners")
    for name, h in (("Gitleaks", gitleaks(binary, T)), ("careful policy", rules), ("step 1 alone", first), ("two steps", both)):
        row(name, h, L, W)
    secret, r = L != "no", np.random.default_rng(0)
    owners = np.unique(G)
    of = {o: np.flatnonzero(G == o) for o in owners}
    d, e = [], []
    for _ in range(4000):
        i = np.concatenate([of[o] for o in r.choice(owners, len(owners))])
        q = secret[i]
        d.append((both[i] & ~q).sum() / max(1, (rules[i] & ~q).sum()) - 1)
        e.append(both[i][q].mean() - rules[i][q].mean())
    wrong = (both & ~secret).sum() / (rules & ~secret).sum() - 1
    recall = both[secret].mean() - rules[secret].mean()
    print(f"wrong alarms {wrong:+.0%} (95% range {np.quantile(d, .025):+.0%} to {np.quantile(d, .975):+.0%}), caught {recall:+.1%} points ({np.quantile(e, .025):+.1%} to {np.quantile(e, .975):+.1%})")
    print("PASSED" if wrong <= -0.3 and recall >= -0.03 else "NOT PASSED", "(needs at least 30% fewer wrong alarms and at most 3 points fewer caught)")
    return rows, T, L, s, first, rules, both


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("command", choices=["prepare", "result"])
    p.add_argument("--gitleaks")
    a = p.parse_args()
    prepare() if a.command == "prepare" else result(a.gitleaks)
