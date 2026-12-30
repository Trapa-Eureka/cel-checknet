"""Train the network of the secret detector and write models/secret.json. Needs the private data (LABELING.md)."""
import hashlib
import json
import pathlib
import random
import warnings

import numpy as np

import two_steps as t
from compare_secret import load
from make_batch import split  # noqa: F401  (the parts were made with it)
from secret_features import line, made_up_secrets

warnings.filterwarnings("ignore")
OUT = pathlib.Path(__file__).parent.parent / "models/secret.json"


def training_set():
    rows = [r for part in ("train", "test") for r in load(part)]
    pairs = [(line(r["key"], r["value"]), int(r["label"] != "no")) for r in rows]
    pairs = [p for p in pairs if t.step1(p[0])]
    weak, dummy = t.made_up(random.Random(4), 200)
    pairs += [(x, 1) for x in made_up_secrets(random.Random(3), 250) + weak] + [(x, 0) for x in dummy]
    return [p[0] for p in pairs], np.array([p[1] for p in pairs])


if __name__ == "__main__":
    texts, y = training_set()
    m = t.fit("network", np.array([t.vector(x) for x in texts]), y)
    r = lambda a: np.round(a, 4).tolist()
    layers = [{"activation": "relu" if i == 0 else "linear", "weights": r(c.T), "bias": r(b)} for i, (c, b) in enumerate(zip(m.coefs_, m.intercepts_))]
    OUT.write_text(json.dumps({"format": 1, "name": "secret", "features": t.FEATURES, "layers": layers, "threshold": 0,
                               "metadata": {"input": "one line, `name: value`, that the rules in training/two_steps.py let through", "data": "public ConfigMaps labelled by hand, see training/LABELING.md"}}) + "\n")
    print(len(texts), "lines,", len(t.FEATURES), "features,", sum(np.size(l["weights"]) + len(l["bias"]) for l in layers), "numbers, sha256", hashlib.sha256(OUT.read_bytes()).hexdigest()[:16])
