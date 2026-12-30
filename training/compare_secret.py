"""Compare the secret model with Gitleaks, a regular-expression policy and a linear model.

Everything is designed on the training part. `--test` opens the test part, to be used once.
Needs numpy, scikit-learn and a gitleaks binary (--gitleaks PATH).
"""
import argparse
import json
import pathlib
import random
import re
import subprocess
import tempfile
import warnings

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.neural_network import MLPClassifier

from make_batch import split
from make_units import DATA
from model import compile_feature
from secret_features import FEATURES, line, made_up_secrets

warnings.filterwarnings("ignore")
HIDDEN, EXTRA, MADE_UP, SEEDS = 8, 3000, 400, range(5)
CHECKS = [compile_feature(f) for f in FEATURES]

# The kind of policy people write by hand. Fixed before any result was seen.
SIMPLE = re.compile(r"""^[^:=]*(password|passwd|pwd|secret|token|api[-_.]?key|access[-_.]?key|private[-_.]?key)[^:=]*:\s*["']?(?![$<{%\s])\S+""", re.I)
CAREFUL_NAME = re.compile(r"^[^:=]*(password|passwd|pwd|_pass|secret|token|api[-_.]?key|(access|secret|private|encryption|signing|master)[-_.]?key|salt)[\"']?\s*:", re.I)
CAREFUL_VALUE = re.compile(r"""your|change.?me|replace|placeholder|example|xxx|dummy|:\s*["']?([$<{%@!*]|true|false|none|null|[\d.]{1,7}["']?$)|\$\{|\{\{|[()\[\]]""", re.I)
URL_LOGIN = re.compile(r"://[^/\s:@]*:([^/\s@]+)@")
FORMAT = re.compile(r"\b(AKIA|ASIA)[A-Z0-9]{16}\b|\bgh[po]_\w{36}|hooks\.slack\.com/services/T\w+/B\w+/\w+|BEGIN [A-Z ]*PRIVATE KEY")


def careful(t):
    login = URL_LOGIN.search(t)
    if FORMAT.search(t) or (login and not re.search(r"[$<{*]", login[1])):
        return True
    return bool(CAREFUL_NAME.search(t)) and not CAREFUL_VALUE.search(t)


def gitleaks(binary, texts):
    with tempfile.TemporaryDirectory() as d:
        r = random.Random(0)
        for n, t in enumerate(texts):
            if "PRIVATE KEY" in t and "BEGIN" in t:   # the data keeps only the first line of a key, and Gitleaks needs the rest
                t += "\n" + "\n".join("".join(r.choices("ABCDEFGHabcdefgh0123456789+/", k=64)) for _ in range(6)) + "\n-----END PRIVATE KEY-----"
            pathlib.Path(d, f"{n}.yaml").write_text(t + "\n", encoding="utf8", errors="replace")
        report = pathlib.Path(d, "report.json")
        subprocess.run([binary, "dir", d, "--redact", "--no-banner", "-l", "error", "--exit-code", "0", "-f", "json", "-r", str(report)], check=True)
        found = {int(pathlib.Path(x["File"]).stem) for x in json.loads(report.read_text())}
    return np.array([n in found for n in range(len(texts))])


def vector(t):
    return [c(t) for c in CHECKS]


def load(part):
    return [json.loads(x) for x in (DATA / f"{part}.jsonl").open(encoding="utf8")]


def extra_negatives(known):
    """Unlabelled lines of training owners without any hint. In the samples none of 350 was a secret."""
    pool = [u for u in map(json.loads, (DATA / "units.jsonl").open(encoding="utf8")) if u["group"] in ("other", "auto") and u["id"] not in known and split(u["repos"][0].split("/")[0]) == "train"]
    return random.Random(2).sample(pool, EXTRA)


def fit(kind, X, y, w):
    if kind == "linear":
        return [LogisticRegression(C=1.0, max_iter=5000).fit(X, y, sample_weight=w)]
    # scikit-learn's network takes no weights before 1.7, so repeat rows instead
    rep = np.repeat(np.arange(len(y)), np.maximum(1, np.round(w).astype(int)))
    return [MLPClassifier((HIDDEN,), alpha=0.3, max_iter=400, learning_rate_init=0.003, random_state=s).fit(X[rep], y[rep]) for s in SEEDS]


def score(models, X):
    s = [m.decision_function(X) if hasattr(m, "decision_function") else np.log(np.clip(m.predict_proba(X)[:, 1], 1e-12, 1) / np.clip(m.predict_proba(X)[:, 0], 1e-12, 1)) for m in models]
    return np.array(s)


def row(name, hit, labels, weight):
    hit, strong, weak, no = np.asarray(hit), labels == "strong", labels == "weak", labels == "no"
    caught = hit & ~no
    wrong = hit & no
    precision = caught.sum() / max(1, hit.sum())
    print(f"{name:34} strong {hit[strong].sum():3}/{strong.sum()} ({hit[strong].mean():4.0%})  weak {hit[weak].sum():3}/{weak.sum()} ({hit[weak].mean():4.0%})  all {hit[~no].mean():4.0%}"
          f"  wrong {wrong.sum():3} (weighted {weight[wrong].sum():5.0f})  precision {precision:4.0%}")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--gitleaks", required=True)
    p.add_argument("--test", action="store_true")
    a = p.parse_args()
    train = load("train")
    T = [line(r["key"], r["value"]) for r in train]
    L, W = np.array([r["label"] for r in train]), np.array([r["weight"] for r in train])
    G = np.array([r["owner"] for r in train])
    extra = extra_negatives({r["id"] for r in train})
    X, y = np.array([vector(t) for t in T]), (L != "no").astype(int)
    XE = np.array([vector(t) for t in [line(u["key"], u["value"]) for u in extra] + made_up_secrets(random.Random(3), MADE_UP)])
    yE = np.array([0] * EXTRA + [1] * MADE_UP)
    print(f"train: {len(T)} labelled values, {EXTRA} extra negatives, {MADE_UP} made-up secrets, {len(FEATURES)} features")
    leaks = gitleaks(a.gitleaks, T)
    row("Gitleaks", leaks, L, W)
    row("simple policy", [bool(SIMPLE.search(t)) for t in T], L, W)
    row("careful policy", [careful(t) for t in T], L, W)
    threshold = {}
    for kind in ("linear", "network"):
        out = np.zeros((1 if kind == "linear" else len(SEEDS), len(y)))
        for tr, te in StratifiedGroupKFold(5, shuffle=True, random_state=0).split(X, y, G):
            m = fit(kind, np.vstack([X[tr], XE]), np.concatenate([y[tr], yE]), np.ones(len(tr) + len(yE)))
            out[:, te] = score(m, X[te])
        s = out[0]   # the first network is the one that would ship
        same = np.sort(s[y == 1])[::-1][int(leaks[y == 1].sum()) - 1]
        threshold[kind] = {"at Gitleaks' recall": same, "balanced": 0.0}
        row(f"{kind}, as many as Gitleaks", s >= same, L, W)
        row(f"{kind}, balanced", s >= 0, L, W)
        row(f"careful policy, then {kind}", np.array([careful(t) for t in T]) & (s >= -1), L, W)
        for q in (0.8, 0.9, 0.95):
            t = np.quantile(s[y == 1], 1 - q)
            print(f"    catching {q:.0%}: {int((s[y == 0] >= t).sum())} wrong", "" if kind == "linear" else f"(other seeds {[int((o[y == 0] >= np.quantile(o[y == 1], 1 - q)).sum()) for o in out[1:]]})")
    if not a.test:
        raise SystemExit

    # From here on nothing is chosen any more: the features, the models and the thresholds are fixed.
    test = load("test")
    TT = [line(r["key"], r["value"]) for r in test]
    L, W, G = np.array([r["label"] for r in test]), np.array([r["weight"] for r in test]), np.array([r["owner"] for r in test])
    XT, secret = np.array([vector(t) for t in TT]), L != "no"
    print(f"\nTEST: {len(TT)} values, {secret.sum()} secrets")
    hits = {"Gitleaks": gitleaks(a.gitleaks, TT), "simple policy": np.array([bool(SIMPLE.search(t)) for t in TT]), "careful policy": np.array([careful(t) for t in TT])}
    scores = {}
    for kind in ("linear", "network"):
        s = score(fit(kind, np.vstack([X, XE]), np.concatenate([y, yE]), np.ones(len(y) + len(yE))), XT)
        scores[kind] = s
        for name, t in threshold[kind].items():
            hits[f"{kind}, {name}"] = s[0] >= t
    for name, h in hits.items():
        row(name, h, L, W)
    print("Thought of after the test part was seen, so only a hint:")
    for kind, s in scores.items():
        row(f"careful policy, then {kind}", hits["careful policy"] & (s[0] >= -1), L, W)
    print("\nWrong ones when each model catches exactly as many secrets as the other tool:")
    for other in ("Gitleaks", "careful policy"):
        n = int(hits[other][secret].sum())
        for kind, s in scores.items():
            wrong = [(o >= np.sort(o[secret])[::-1][n - 1]) & ~secret for o in s]
            print(f"  {other} {int((hits[other] & ~secret).sum())} (weighted {W[hits[other] & ~secret].sum():.0f})  {kind} {[int(w.sum()) for w in wrong]} (weighted {[int(W[w].sum()) for w in wrong]})")
    # How sure is that? Draw the repository owners again and again.
    r, owners = np.random.default_rng(0), np.unique(G)
    rows_of = {o: np.flatnonzero(G == o) for o in owners}
    print("\nChange in wrong ones and in recall, 95% range over 2000 redraws of the owners:")
    for name, other in (("network, at Gitleaks' recall", "Gitleaks"), ("network, balanced", "careful policy"), ("linear, balanced", "careful policy"), ("network, balanced", "linear, balanced")):
        d, e = [], []
        for _ in range(2000):
            i = np.concatenate([rows_of[o] for o in r.choice(owners, len(owners))])
            x, z, q = hits[name][i], hits[other][i], secret[i]
            d.append((x & ~q).sum() / max(1, (z & ~q).sum()) - 1)
            e.append(x[q].mean() - z[q].mean())
        print(f"  {name} against {other}: wrong {np.quantile(d, .025):+.0%} to {np.quantile(d, .975):+.0%}, recall {np.quantile(e, .025):+.1%} to {np.quantile(e, .975):+.1%}")
