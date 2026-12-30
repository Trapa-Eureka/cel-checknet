"""Throwaway secret model trained on made-up strings. Only for checking the structure, not accuracy."""
import json, random, re, string, sys, warnings
import numpy as np
from sklearn.neural_network import MLPClassifier
warnings.filterwarnings("ignore")

CAP = 256
PATTERNS = ["[A-Z]", "[a-z]", "[0-9]", "[^A-Za-z0-9]", "[aeiou]", "[a-z][a-z][a-z]", "[0-9][A-Za-z]",
            "[A-Za-z][0-9]", "[a-z][A-Z]", "[A-Z][a-z]", "[ ./-]", "[bcdfghjklmnpqrstvwxz]{4}"]
WORDS = "config server region cache redis worker enable debug value service cluster account metric gateway default backend public timeout password strength high token expiry secret name main queue topic user".split()
AN = string.ascii_letters + string.digits


def features(s):
    s = s[:CAP]
    n = max(len(s), 1)
    return [len(re.findall(p, s)) / n for p in PATTERNS] + [min(len(s), 64) / 64]


def score(model, s):
    x = np.array(features(s))
    for l in model["layers"]:
        x = np.array(l["weights"]) @ x + np.array(l["bias"])
        if l["activation"] == "relu":
            x = np.maximum(x, 0)
    return float(x[0])


def is_secret(model, s):
    return bool(s) and score(model, s) > 0


def secret(r):
    pick = lambda a, n: "".join(r.choice(a) for _ in range(n))
    return r.choice([lambda: "AKIA" + pick(string.ascii_uppercase + string.digits, 16), lambda: "ghp_" + pick(AN, 36),
                     lambda: pick("0123456789abcdef", r.choice([32, 40, 64])), lambda: pick(AN + "+/", 43) + "=",
                     lambda: pick(AN + "!@#$%", r.randint(12, 24))])()


def plain(r):
    w = lambda: r.choice(WORDS)
    return r.choice([lambda: "-".join(w() for _ in range(r.randint(1, 5))), lambda: "https://" + ".".join(w() for _ in range(3)) + "/" + w(),
                     lambda: str(r.randint(0, 99999)), lambda: " ".join(w() for _ in range(r.randint(2, 9))),
                     lambda: f"registry.io/{w()}/{w()}:v{r.randint(0,30)}.{r.randint(0,30)}.{r.randint(0,30)}",
                     lambda: ",".join(w() + "=" + str(r.randint(1, 900)) for _ in range(r.randint(1, 4)))])()


def train(hidden):
    r = random.Random(1)
    data = [(secret(r), 1) for _ in range(5000)] + [(plain(r), 0) for _ in range(5000)]
    m = MLPClassifier(hidden, max_iter=60, random_state=0).fit([features(s) for s, _ in data], [y for _, y in data])
    layers = [{"activation": "relu" if i < len(m.coefs_) - 1 else "linear", "weights": c.T.tolist(), "bias": b.tolist()}
              for i, (c, b) in enumerate(zip(m.coefs_, m.intercepts_))]
    return {"params": sum(a.size for a in m.coefs_ + m.intercepts_), "layers": layers}
