"""Cut ConfigMap values into units to label: a whole one-line value, or one line of a longer value.

Writes training/data/units.jsonl. Each unit gets a group:
  auto    nobody could call it a secret (true, 8080, ${VAR}, ...), so it is labelled "no" here
  likely  the key name or the shape of the value hints at a secret. All of these are labelled by hand
  other   everything else. A random sample is labelled by hand, to find what the hints miss
"""
import hashlib
import json
import math
import pathlib
import re
from collections import Counter

DATA = pathlib.Path(__file__).parent / "data"
LINE = re.compile(r"""^\s*(?:[-#;/*]+\s*)?(?:export\s+|set\s+)?["'<]?([A-Za-z_][\w.\-/\[\]]{0,79})["']?\s*(?:[:=]|=>)\s*(\S.*?)\s*$""")
# Names that hold a secret, minus names that only talk about one (token_url, clientId, secretName, author, ...)
KEY = re.compile(r"""pass(?!ive|enger|through|ed\b|es\b|key|port)|pwd|secret|token|api[-_.]?key|credential|authorization$|_auth$|^auth$|
    (access|account|encrypt\w*|signing|master|license|session|cookie|private|storage|shared)[-_.]?key|dsn|conn(ection)?[-_.]?(str|url)|salt|webhook|(database|db|mongo\w*|redis|amqp|rabbit\w*|postgres\w*|mysql)[-_.]?ur[il]""", re.I | re.X)
NOT_KEY = re.compile(r"(url|uri|endpoint|issuer|name|names|file|path|dir|type|method|methods|alg|algorithm|ttl|expir\w*|validity|lifetime|duration|length|size|count|enabled|policy|scopes?|mode|env|ref|version|provider|host|port|user|username|encryption|hint|prefix|header|key_?id|client_?id|hosts?_list|allowed_hosts?|event_types)$", re.I)
AUTO = re.compile(r"""^(?:|true|false|yes|no|on|off|null|none|nil|enabled?|disabled?|-?[\d.,:]{1,7}[a-z%]{0,2}|[\[\]{}()|>,;*"'\\-]+)$""", re.I)
VARIABLE = re.compile(r"""^["'(]*(?:\$\{?[\w.:\-]+\}?|\$\([^)]*\)|\{\{.*\}\}|<[^<>]*>|%\(?\w+\)?[s%]|\$__\w+\{.*\}|\*+|x{3,})["');,]*$""", re.I)
KNOWN = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY|\b(AKIA|ASIA)[A-Z0-9]{16}\b|\bgh[pousr]_\w{20,}|\bxox[abprs]-|\bAIza[\w-]{30,}|\beyJ[\w-]{10,}\.|\bsk[-_](live|test|proj)?|hooks\.slack\.com|discord(app)?\.com/api/webhooks|glpat-|\$2[aby]\$|://[^/\s:@]+:[^/\s@]+@")


# Encrypted with SOPS, or code and settings that read the secret from somewhere else
ELSEWHERE = re.compile(r"""^ENC\[AES|os\.environ|os\.getenv|getenv\(|process\.env|^\$\(?[\w({]|^["']?\{\{[^{}]*\}\}["']?$|^\$?__(file|env)|^!(env|secret|env_var|keyof|find|file)\b|^@?__?[A-Z_]+__?$|^@[A-Z_]+@$|^(await |new |not |return |f?["']Bearer |f["']|@)?[A-Za-z_][\w.]*(\(|\[["'])|^`|^(/[\w.-]+)+/?$|^(file|env|vault|secretref|op):""", re.I)


def entropy(s):
    return -sum(n / len(s) * math.log2(n / len(s)) for n in Counter(s).values()) if s else 0


def random_looking(v):
    return any(len(w) >= 16 and entropy(w) > 3.3 and re.search(r"\d", w) and re.search(r"[A-Za-z]", w) for w in re.findall(r"[A-Za-z0-9+/=_\-]+", v))


def named_like_secret(key):
    return bool(KEY.search(key)) and (not NOT_KEY.search(key) or bool(re.search(r"(database|db|mongo\w*|redis|amqp|rabbit\w*|postgres\w*|mysql|webhook)[-_.]?ur[il]$", key, re.I)))


def clean(v):
    v = v.strip().rstrip(",;").strip()
    return v[1:-1] if len(v) > 1 and v[0] == v[-1] and v[0] in "\"'" else v


def units(row):
    value = row["value"].strip()
    if "\n" not in value:
        yield row["key"], clean(value), "value"
        return
    pem = None   # lines since a BEGIN line
    for line in value.splitlines():
        if "-----BEGIN " in line and "-----END " not in line:
            pem, private = 0, "PRIVATE KEY" in line
        elif pem is not None:
            pem = None if "-----END " in line else pem + 1
            # The BEGIN line stands for the whole key. Of a certificate, keep two lines of the body.
            if pem is None or private or pem > 2:
                continue
        m = LINE.match(line)
        if m:
            yield m[1], clean(m[2]), "line"
        elif line.strip():
            yield "", line.strip(), "line"


PER_MAP_KEY, PER_REPO = 6, 40   # of "likely" units, so that one file cannot fill the data


def group(key, value):
    if AUTO.match(value) or VARIABLE.match(value) or ELSEWHERE.search(value):
        return "auto"
    return "likely" if KNOWN.search(value) or named_like_secret(key) or random_looking(value) else "other"


if __name__ == "__main__":
    seen, out, used = {}, [], Counter()
    for row in map(json.loads, (DATA / "configmaps.jsonl").open(encoding="utf8")):
        for key, value, kind in units(row):
            value = value[:2_000]
            u = seen.get((key.lower(), value))
            if u:
                u["repos"].add(row["repo"])
                continue
            g = group(key, value)
            if g == "likely" and not KNOWN.search(value):
                spot = (row["repo"], row["path"], row["key"])
                if used[spot] >= PER_MAP_KEY or used[row["repo"]] >= PER_REPO:
                    continue
                used[spot] += 1
                used[row["repo"]] += 1
            uid = hashlib.sha256(f"{key.lower()}\0{value}".encode("utf8", "replace")).hexdigest()[:12]
            u = {"id": uid, "key": key, "value": value, "kind": kind, "group": g, "map_key": row["key"], "path": row["path"], "repos": {row["repo"]}}
            seen[(key.lower(), value)] = u
            out.append(u)
    with (DATA / "units.jsonl").open("w", encoding="utf8") as f:
        for u in out:
            f.write(json.dumps({**u, "repos": sorted(u["repos"])}) + "\n")
    print(Counter((u["kind"], u["group"]) for u in out))
