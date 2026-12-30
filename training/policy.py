"""Reference for the Kubernetes policy: a whole ConfigMap in, the keys with a secret out.

    find lines worth a look --> write each one as `name: value` --> rules --> network

The CEL in rules/kubernetes/ must agree with this file.
"""
import json
import pathlib
import re
import sys

from model import compile_feature, portable, score

ROOT = pathlib.Path(__file__).parent.parent
MODEL = json.loads((ROOT / "models/secret.json").read_text())
RULES = ROOT / "models/secret-rules.json"

# Cheap and wide: every line that the rules could want. It runs once over the whole value.
# Kubernetes charges for the length of a pattern, so this one is short.
FIND = (r"(?m)^([^:=\r\n]*(?i:pass|pwd|secret|token|credential|salt|key|_auth *:)"
        r"|[^\r\n]*(://[^/ @\r\n]*:[^/ @\r\n]+@|AKIA|ASIA|gh[pousr]_|glpat-|xox|AIza|eyJ|sk_|SG[.]|GOCSPX-|hooks[.]sl|PRIVATE KEY|masterauth|pass|PASSWORD)"
        r")[^\r\n]*")
# The start of a line up to its value: `  - export "NAME": `
HEAD = r"^([-#;/*]+\s*)?(export\s+|set\s+)?[\"'<]?[A-Za-z_][A-Za-z0-9_./\[\]-]{0,79}[\"']?\s*[:=]\s*"
NAME = r"[A-Za-z_][A-Za-z0-9_./\[\]-]*[\"']?\s*[:=]\s*$"
MAX_LINE = 500

if __name__ == "__main__" and sys.argv[1:] == ["export"]:
    from two_steps import LOOK, SKIP, SURE   # needs scikit-learn
    clean = lambda ps: [p.replace('\\"', '"') for p in ps]
    out = {"format": 1, "name": "secret", "find": FIND, "head": HEAD.replace('\\"', '"'), "label": NAME.replace('\\"', '"'),
           "sure": clean(SURE), "look": clean(LOOK), "skip": clean(SKIP), "maxLine": MAX_LINE}
    RULES.write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n")

_rx = lambda p: re.compile(portable(p), re.A)
_find = re.compile(FIND, re.A)
_head, _name = _rx(HEAD), _rx(NAME)
_rules = json.loads(RULES.read_text())
SURE, LOOK, SKIP = _rules["sure"], _rules["look"], _rules["skip"]
_sure, _look, _skip = ([_rx(p) for p in ps] for ps in (SURE, LOOK, SKIP))
_checks = [compile_feature(f) for f in MODEL["features"]]


def normal(raw, limit=MAX_LINE):
    t = raw.strip(" \t\r\n\v\f")
    m = _head.search(t)
    if not m or len(m[0]) == len(t):
        return (": " + t)[:limit]
    v = re.sub(r"[,;\s]+\Z", "", t[len(m[0]):], flags=re.A)
    if len(v) > 1 and v[0] == v[-1] and v[0] in "\"'":
        v = v[1:-1]
    name = re.search(r"^[A-Za-z0-9_./\[\]-]*", _name.search(m[0])[0])[0]
    return f"{name}: {v}"[:limit]


def rules(s):
    return any(p.search(s) for p in _sure) or (any(p.search(s) for p in _look) and not any(p.search(s) for p in _skip))


def network(s):
    return score(MODEL, s) >= MODEL["threshold"]


def text_of(key, value):
    return value if "\n" in value.strip() else f"{key}: {value}"


def candidates(key, value):
    return [m[0] for m in _find.finditer(text_of(key, value))]


def check(data):
    """{key: number of lines that look like a secret}"""
    out = {k: sum(1 for l in candidates(k, v) if rules(s := normal(l)) and network(s)) for k, v in data.items()}
    return {k: n for k, n in out.items() if n}
