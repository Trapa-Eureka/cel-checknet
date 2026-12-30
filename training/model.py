"""Reference scorer. The CEL that this project writes must agree with this file."""
import re

EDGE = r"[^A-Za-z0-9_]"
LATIN_EDGE = r"[^A-Za-z0-9_À-ÖØ-öø-ÿ]"
# Plain letter -> the same letter with the accents used in Spanish, both cases.
ACCENTS = {"a": "aáÁ", "e": "eéÉ", "i": "iíÍ", "n": "nñÑ", "o": "oóÓ", "u": "uúÚüÜ"}


def latin_pattern(word):
    return "".join(f"[{ACCENTS[c]}]" if c in ACCENTS else c for c in word)


def portable(pattern):
    r"""Python's $ also matches before a last newline. CEL and JavaScript do not, so use \Z."""
    return re.sub(r"\\.|\[(?:\\.|[^\]])*\]|\$", lambda m: r"\Z" if m[0] == "$" else m[0], pattern, flags=re.S)


def compile_feature(feature):
    """Return a function text -> number. Case is ignored for A-Z only."""
    kind = feature["type"]
    if kind == "substring":
        values = feature["values"]
        return lambda t: float(any(v in t for v in values))
    if kind == "length":
        return lambda t: min(len(t), feature["max"]) / feature["max"]
    if kind == "ratio":
        rx = re.compile(portable(feature["pattern"]), re.A)
        return lambda t: sum(1 for _ in rx.finditer(t)) / max(len(t), 1)
    if kind == "word":
        rx = re.compile(rf"(?:^|{EDGE}){feature['value']}(?:\Z|{EDGE})", re.I | re.A)
    elif kind == "latin-word":
        rx = re.compile(rf"(?:^|{LATIN_EDGE}){latin_pattern(feature['value'])}(?:\Z|{LATIN_EDGE})", re.I | re.A)
    elif kind == "regex":
        rx = re.compile(portable(feature["pattern"]), re.A)
    else:
        raise ValueError(f"unknown feature type {kind!r}")
    return lambda t: float(rx.search(t) is not None)


def score(model, text):
    """Raw score. At or above model['threshold'] means a match."""
    x = [compile_feature(f)(text) for f in model["features"]]
    for layer in model["layers"]:
        out = []
        for weights, bias in zip(layer["weights"], layer["bias"]):
            z = bias
            for w, v in zip(weights, x):
                z += w * v
            out.append(max(0.0, z) if layer["activation"] == "relu" else z)
        x = out
    return x[0]
