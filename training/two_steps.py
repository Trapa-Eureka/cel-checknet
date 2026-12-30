"""The secret detector: quick rules first, then a small network for the lines that they find.

    line --> could this be a secret? (rules, wide on purpose) --> is it really one? (network)

The rules only use patterns that also work in CEL, so both steps can run inside Kubernetes.
"""
import re

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.neural_network import MLPClassifier

from model import compile_feature
from secret_features import NAME, RATIO, REGEX, i
from secret_features import VALUE as LOOSE_VALUE

# The start of the value. LOOSE_VALUE also matched a later "=" or ":", such as the "=" at the end of a base64 key.
VALUE = "^[^:=]*[:=] *[\"']?"
REGEX = {n: p.replace(LOOSE_VALUE, VALUE) for n, p in REGEX.items()}

HIDDEN, SEED = 8, 0

# Step 1. A line goes on if SURE matches, or if LOOK matches and SKIP does not.
SURE = [
    r"://[^/ :@]*:[^/ @$<{*]+@",
    r"(AKIA|ASIA)[A-Z0-9]{14,16}|gh[pousr]_[A-Za-z0-9]{30,}|glpat-[A-Za-z0-9_-]{16,}|xox[abp]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{30,}|eyJ[A-Za-z0-9_-]{8,}[.]eyJ|sk_(live|test)_[A-Za-z0-9]{16,}|SG[.][A-Za-z0-9_-]{16,}[.]|GOCSPX-|hooks[.]slack[.]com/services/T[A-Z0-9]{6,}/B|BEGIN [A-Z ]*PRIVATE KEY",
]
LOOK = [NAME + i("(passw|pwd|_pass|[.]pass|-pass|^pass|rpcpass|passphrase|pass_|secret|token|credential|api[_.-]?key|(access|private|encryption|encrypt|signing|master|shared|storage|dsn|account|license)[_.-]?key|salt|_auth *:)"),
        r"^[ \"']*[Kk]ey[\"']? *[:=]", r"(auth_pass|masterauth|requirepass|PASSWORD|password)[ =]+[A-Za-z0-9]"]
SKIP = [VALUE + r"([$%]|\{\{|<|@@|[(]|[\[{|>]|\*+[\"']?$|!(env|secret|vault|ENV|Env|Find|KeyOf))",
        VALUE + i("(true|false|yes|no|on|off|none|null|nil|todo|string)") + r"[\"']? *(#[^\n]*)?$",
        VALUE + r"[0-9.,eE-]{1,7}[a-zA-Z%]{0,3}[\"']? *(#[^\n]*)?$", VALUE + r"[\"']? *(#[^\n]*)?$",
        VALUE + r"[A-Za-z_][A-Za-z0-9_.]*[(\[]", VALUE + r"(/|[.]/)[a-z]", NAME + i("(cost|price|tokens?_(per|limit|count)|per_token)"),
        NAME + i("(name|file|path|type|method|methods|endpoint|host|port|ttl|live|enabled|policy|scope|scopes|ref|namespace|issuer|domain|mode|algo|alg|pattern|attribute|alias|preference|requirement|strategy|title|category|limit|expiry|timeout|agent|label|hint|tokenizer|tokens|events)") + r"[\"']? *[:=]",
        VALUE + "not (specified|set)"]

MORE = {
    "constant_name": VALUE + r">? ?[A-Z][A-Z0-9]*(_[A-Z0-9]+)+[\"']? *$",
    "code_name": VALUE + r"[a-z][A-Za-z0-9]*(_[a-z0-9]+)+[\"']? *$",
    "read_from_code": VALUE + r"([a-z_]+[.][A-Za-z_]+|" + i("env") + r"[.])",
    "env_name": VALUE + r"(process|os|env|config|conf|args|self|var|local|data)[.]",
    "base64_of_a_dummy": VALUE + r"(ZmFrZ|ZXhhbXBs|cGxhY2Vob2xk|Y2hhbmdl|dGVzd|TG9yZW0)",
    "counting": r"(12345678|abcdefgh|ABCDEFGH|00000000|XXXX|xxxx|\*\*\*)",
    "name_ends_in_secret": NAME + i("secret") + r"[\"']? *[:=]",
    "name_ends_in_secret_key": NAME + "(SECRET_KEY|secret_key)" + r"[\"']? *[:=]",
    "name_ends_in_token": NAME + i("token") + r"[\"']? *[:=]",
    "name_ends_in_password": NAME + i("(password|passwd|pwd|pass)") + r"[\"']? *[:=]",
    "name_has_database": NAME + i("(db|sql|postgres|mongo|mysql|redis|rabbit|database|datasource|admin|root)"),
    "camel_words": VALUE + r"[a-z]+([A-Z][a-z]+)+[\"']? *$",
    "login_dummy": i("://[^/ :@]*:[^/ @]*(password|your|some|secret|changeme|xxx|<)[^/ @]*@"),
    "login_example_host": i("@[^/ ]*(host|server|localhost|example|ip)[:/]"),
    "ends_with_kind": VALUE + r"[A-Za-z0-9_-]*" + i("(token|secret|key|password|credentials|creds|auth|app|config)") + r"[\"']? *$",
    "three_or_more_parts": VALUE + r"[a-z0-9]+(-[a-z0-9]+){2,}[\"']? *$",
}
FEATURES = [{"type": "regex", "name": n, "pattern": p.replace('\\"', '"')} for n, p in {**REGEX, **MORE}.items()] + [{"type": "ratio", "name": n, "pattern": p} for n, p in RATIO.items()] + [{"type": "length", "max": 80}]
CHECKS = [compile_feature(f) for f in FEATURES]
_sure, _look, _skip = ([re.compile(p) for p in ps] for ps in (SURE, LOOK, SKIP))


def made_up(r, n):
    """Weak passwords (1) and things people write instead of a secret (0), from general knowledge."""
    word = lambda: r.choice("app web api shop blog cloud data admin backend order user payment mail store test demo dev prod service central portal billing report media game".split())
    kind = lambda: r.choice(["secret", "token", "key", "password", "credentials", "auth"])
    names = ["DB_PASSWORD", "password", "POSTGRES_PASSWORD", "MYSQL_ROOT_PASSWORD", "spring.datasource.password", "REDIS_PASSWORD", "JWT_SECRET", "SECRET_KEY", "api_key", "API_KEY", "client_secret", "clientSecret", "token", "ACCESS_TOKEN", "secret", "smtp_password", "secretKey", "ADMIN_PASSWORD"]
    passwords = names[:6] + ["smtp_password", "ADMIN_PASSWORD"]
    common = "admin root password postgres guest secret changeit 123456 12345678 qwerty letmein welcome minioadmin rabbitmq redis mysql test toor pass demo user airflow grafana keycloak sonar docker oracle master".split()
    weak = [lambda: (r.choice(passwords), r.choice(common) + r.choice(["", "", "", "123", "1", "!", "@123", "2024"])),
            lambda: (r.choice(passwords), word() + r.choice(["123", "pass", "password", "1234", "@123", "pw", "_password", "-password"])),
            lambda: (r.choice(["JWT_SECRET", "SECRET_KEY", "secret"]), r.choice(["my", "super", "mysuper", "very"]) + r.choice(["secret", "secretkey", "-secret-key", "_secret_key", "jwtsecret"])),
            lambda: ("DATABASE_URL", f"postgres://{word()}:{r.choice(common)}@{word()}-db:5432/{word()}")]
    dummy = [lambda: (r.choice(names), r.choice(["your", "YOUR", "your-own", "<your"]) + r.choice(["-", "_"]) + word() + r.choice(["-", "_"]) + kind()),
             lambda: (r.choice(names), r.choice(["changeme", "CHANGE_ME", "change-me", "REPLACE_ME", "replace-me", "placeholder", "TODO", "xxxxxxxx", "insert-here", "dummy", "example", "to-be-replaced", "set-me", "FILL_ME_IN", "some_secret", "fake-key"])),
             lambda: (r.choice(["existingSecret", "secretName", "vaultSecretKey", "KUBE_SECRET", "clientSecretRef", "webhook_secret", "tlsSecret", "credentialsSecret", "secret", "token", "imagePullSecret"]), f"{word()}-{word()}-{kind()}"),
             lambda: (r.choice(names), f"{word()}_{word()}_{kind()}".upper()),
             lambda: (r.choice(names), r.choice(["config", "args", "self", "settings", "env", "process.env", "var"]) + "." + r.choice([kind(), word() + "_" + kind()])),
             lambda: ("DATABASE_URL", f"postgres://user:{r.choice(['your-password', 'some_password', 'YOUR_PASSWORD', 'changeme'])}@{word()}:5432/{word()}"),
             lambda: (r.choice(names), r.choice(["ZmFrZS1", "ZXhhbXBsZS1", "cGxhY2Vob2xkZXI", "Y2hhbmdlbWU"]) + "".join(r.choices("abcdefghijklmnopABCDEFGH0123456789", k=20)))]
    f = lambda kv: f"{kv[0]}: {kv[1]}"
    return [f(r.choice(weak)()) for _ in range(n)], [f(r.choice(dummy)()) for _ in range(n)]


def step1(text):
    return any(p.search(text) for p in _sure) or (any(p.search(text) for p in _look) and not any(p.search(text) for p in _skip))


def vector(text):
    return [c(text) for c in CHECKS]


def fit(kind, X, y, seed=SEED, hidden=HIDDEN, alpha=1.0):
    if kind == "linear":
        return LogisticRegression(C=0.5, max_iter=5000).fit(X, y)
    return MLPClassifier((hidden,), alpha=alpha, max_iter=500, learning_rate_init=0.003, random_state=seed).fit(X, y)


def score(m, X):
    if isinstance(m, LogisticRegression):
        return m.decision_function(X)
    p = np.clip(m.predict_proba(X)[:, 1], 1e-12, 1 - 1e-12)
    return np.log(p / (1 - p))
