"""Join the labels with the values: training/data/labels.json -> test.jsonl and train.jsonl.

Labels: strong, weak, no, or unsure (left out). See training/LABELING.md.
"""
import json
from collections import Counter

from make_units import DATA

if __name__ == "__main__":
    units = {u["id"]: u for u in map(json.loads, (DATA / "units.jsonl").open(encoding="utf8"))}
    labels = json.loads((DATA / "labels.json").read_text())
    chosen = json.loads((DATA / "to_label.json").read_text())
    missing = [c["id"] for c in chosen if c["id"] not in labels]
    if missing:
        raise SystemExit(f"{len(missing)} values have no label yet")
    rows = {"test": [], "train": []}
    for c in chosen:
        u = units[c["id"]]
        if labels[c["id"]] != "unsure":
            rows[c["split"]].append({**c, "label": labels[c["id"]], "owner": u["repos"][0].split("/")[0].lower(), "kind": u["kind"], "key": u["key"], "value": u["value"]})
    if {r["owner"] for r in rows["test"]} & {r["owner"] for r in rows["train"]}:
        raise SystemExit("an owner is in both parts")
    if {(r["key"].lower(), r["value"]) for r in rows["test"]} & {(r["key"].lower(), r["value"]) for r in rows["train"]}:
        raise SystemExit("a value is in both parts")
    for part, items in rows.items():
        with (DATA / f"{part}.jsonl").open("w", encoding="utf8") as f:
            f.writelines(json.dumps(r) + "\n" for r in items)
        secret = [r for r in items if r["label"] != "no"]
        print(f"{part}: {len(items)} values from {len({r['owner'] for r in items})} owners,", dict(Counter(r["label"] for r in items)),
              f"| secrets from {len({r['owner'] for r in secret})} owners, {sum(r['kind'] == 'line' for r in secret)} inside longer values")
