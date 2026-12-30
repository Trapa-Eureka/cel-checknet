"""Shared part: turn dense layers into one CEL expression. No `variables`, no cel.bind."""

def num(v):
    s = repr(float(v))
    if "e" not in s and "." not in s:
        s += ".0"
    return f"({s})" if v < 0 else s


def add(terms, group=8):
    """Sum in small groups. The Rust CEL parser refuses more than 32 levels, and a+b+c+... is one level per term."""
    while len(terms) > group:
        terms = ["(" + " + ".join(terms[i:i + group]) + ")" for i in range(0, len(terms), group)]
    return " + ".join(terms)


def network(features, layers):
    """features: list of CEL double expressions. Returns a CEL double expression.

    `[value].map(x, ...)` is used as a "let": x is computed once and reused.
    """
    expr = "[[" + ", ".join(features) + "]]"
    for layer in layers:
        rows = []
        for row, bias in zip(layer["weights"], layer["bias"]):
            terms = [f"{num(w)}*x[{i}]" for i, w in enumerate(row) if w != 0]
            rows.append(add([num(bias)] + terms))
        body = "[" + ", ".join(rows) + "]"
        if layer["activation"] == "relu":
            body += ".map(z, z > 0.0 ? z : 0.0)"
        expr += f".map(x, {body})"
    return expr + "[0][0]"
