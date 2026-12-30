"""Choose what to label by hand. Writes training/data/to_label.json, in a fixed order.

Owners of repositories, not single values, are divided into "test" and "train", so that
nobody's habits are in both. Values that look like a secret by name or format are all taken,
up to a limit per owner. Of the rest a random sample is taken, with a weight that says how
many values each sampled one stands for.
"""
import hashlib
import json
import random
from collections import Counter, defaultdict

from make_units import DATA, KNOWN, named_like_secret

PER_OWNER = 10
SAMPLES = {("hinted", "test"): 800, ("hinted", "train"): 800, ("likely", "test"): 150, ("likely", "train"): 100,
           ("other", "test"): 250, ("other", "train"): 100, ("auto", "test"): 100, ("auto", "train"): 0}


def split(owner):
    return "test" if int(hashlib.sha256(owner.lower().encode()).hexdigest(), 16) % 2 else "train"


if __name__ == "__main__":
    pools, used = defaultdict(list), Counter()
    units = [json.loads(line) for line in (DATA / "units.jsonl").open(encoding="utf8")]
    random.Random(1).shuffle(units)
    for u in units:
        owner = u["repos"][0].split("/")[0]
        stratum = u["group"]
        if stratum == "likely" and (named_like_secret(u["key"]) or KNOWN.search(u["value"])):
            stratum = "hinted"
        # A weight only makes sense if the limit applies before the sample is drawn.
        if used[owner, stratum] < PER_OWNER:
            used[owner, stratum] += 1
            pools[stratum, split(owner)].append(u)
    chosen = []
    for (stratum, part), n in SAMPLES.items():
        pool = pools[stratum, part]
        take = pool[:n]
        chosen += [{"id": u["id"], "stratum": stratum, "split": part, "weight": round(len(pool) / len(take), 3)} for u in take]
        print(stratum, part, "pool", len(pool), "taken", len(take))
    (DATA / "to_label.json").write_text(json.dumps(chosen))
