"""Print units for labelling without showing full secrets: long random parts are cut to their first characters."""
import re

from make_units import entropy


def mask(v, limit=110):
    v = re.sub(r"\b[a-z]{4}(?: [a-z]{4}){3}\b", "~app password", v)   # Gmail app passwords have spaces
    def cut(m):
        w = m[0]
        letters = re.fullmatch(r"[A-Za-z]+(?:[-_/=][A-Za-z]+)*", w)
        if len(w) < 6 or (letters and len(w) < 40 and not re.search(r"[a-z][A-Z]{2,}[a-z]|(?:[A-Z][a-z]?){5}", w) and (len(w) < 12 or entropy(w) < 3.7)) or re.fullmatch(r"[\d]+", w) and len(w) < 9:
            return w
        kinds = "".join(k for k, p in (("a", "[a-z]"), ("A", "[A-Z]"), ("0", "[0-9]"), ("+", "[^A-Za-z0-9]")) if re.search(p, w))
        return f"{w[:3 if len(w) < 14 else 5]}~{len(w)}{kinds}"
    return re.sub(r"[A-Za-z0-9+/=_@!#%&*^\-]+", cut, v[:400])[:limit].replace("\n", "\\n")
