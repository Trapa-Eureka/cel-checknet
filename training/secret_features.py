"""What the secret model looks at. The text is one line, `name: value`.

Only patterns that mean the same in Python, JavaScript and RE2, so the converter can use them.
"""
import re


def i(words):
    """Letters in either case, spelled out because CEL has no portable flag for it."""
    return re.sub(r"[a-z]", lambda m: f"[{m[0].upper()}{m[0]}]", words)


NAME = r"^[^:=]*"       # still inside the name
VALUE = r"[:=] *[\"']?"  # the value starts here
REGEX = {
    # the name of the setting
    "name_password": NAME + i("(passw|passwd|pwd|_pass|\\.pass|^pass)") ,
    "name_secret": NAME + i("secret"),
    "name_token": NAME + i("token"),
    "name_api_key": NAME + i("api[_.-]?key"),
    "name_other_key": NAME + i("(access|secret|private|encryption|encrypt|signing|master|shared|storage)[_.-]?key"),
    "name_any_key": NAME + i("key") + " *[:=]",
    "name_auth": NAME + i("(credential|auth)"),
    "name_session": NAME + i("(jwt|salt|cookie|session)"),
    "name_connection": NAME + i("(url|uri|dsn|conn)"),
    "name_webhook": NAME + i("(webhook|slack)"),
    "name_about_a_secret": NAME + i("(name|file|path|url|uri|id|type|method|endpoint|host|port|user|username|ttl|live|validity|enabled|policy|scope|scopes|ref|namespace|issuer|domain|mode|env|algo|alg|pattern|attribute|alias|preference|requirement|attachment|key|title|label|class|provider|store)") + "[\"']? *[:=]",
    "name_is_a_reference": NAME + i("(existing|config|kube|tls|certificate|vault|github|webhook|connection|credential|credentials|docker)") + "[_A-Za-z]*[_-]?" + i("secret") + "[a-zA-Z_]*[\"']? *[:=]",
    "name_counts_tokens": NAME + i("(cost|count|limit|max|input|output|num)"),
    "name_missing": r"^ *[:=]",
    # the shape of the value
    "login_in_url": r"://[^/ :@]*:[^/ @$<{*_][^/ @]*@",
    "starts_as_variable": VALUE + r"([$<%@#!*]|\{|__|" + i("env") + r"[.(:])",
    "has_variable": r"(\$\{|\$\(|\{\{|\$[A-Z_]|\{[A-Za-z_]+\})",
    "placeholder": VALUE + ".*".replace(".", "[^\\n]") + i("(your|change[_-]?me|replace|placeholder|example|insert|dummy|todo|xxx|fake|sample|some[_-]|here|fill|not-used|required)"),
    "known_format": r"(AKIA|ASIA|ghp_|gho_|glpat-|xox[abp]-|AIza|eyJ[A-Za-z0-9_-]{10}|sk_|SG\.|AVNS_|GOCSPX|BEGIN [A-Z ]*PRIVATE KEY)",
    # shapes that are almost never anything else
    "certain": r"(hooks\.slack\.com/services/T[A-Z0-9]{7,}/B[A-Z0-9]{7,}/[A-Za-z0-9]{20,}|BEGIN [A-Z ]*PRIVATE KEY|(AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{36}|[:=] *[\"']?[a-z]{4} [a-z]{4} [a-z]{4} [a-z]{4}[\"']? *$)",
    "slack_webhook": r"hooks\.slack\.com/services/T[A-Z0-9]{7,}/B[A-Z0-9]{7,}/[A-Za-z0-9]{20,}",
    "plain_url_or_path": VALUE + r"([a-z]+://|/|\./)",
    "code": r"[()\[\]]",
    "has_spaces": VALUE + r"[^ ]+ +[^ #]",
    "dashed_words": VALUE + r"[a-z]+(-[a-z]+)+[\"']? *$",
    "one_word": VALUE + r"[a-z]+[\"']? *$",
    "word_and_digits": VALUE + r"[A-Za-z@]+[0-9!@#$_.-]+[A-Za-z0-9!]*[\"']? *$",
    "capitals": VALUE + r"[A-Z_]+[\"']? *$",
    "dotted_name": VALUE + r"[A-Za-z_]+([.][A-Za-z_]+)+[\"']? *$",
    "only_number": VALUE + r"[0-9.,]+[\"']? *$",
    "short_number": VALUE + r"[0-9.,]{1,6}[a-z]*[\"']? *$",
    "switch": VALUE + i("(true|false|yes|no|on|off|none|null|default|info|debug)") + r"[\"']? *(#[^\n]*)?$",
    "empty": VALUE + r"[\"']? *(#[^\n]*)?$",
    "placeholder_word": i("(your|change|replace|placeholder|example|some)") + "[_-]?" + i("(me|this|secret|password|key|token|value|your|a|the|with)"),
    "name_of_a_secret": VALUE + r"[a-z0-9]+([-_][a-z0-9]+)*[-_]" + i("(secret|credentials|creds|key|token|password|tls|cert|url|uri|id)") + r"[\"']? *$",
    "short_mixed": VALUE + r"[^ :/]*([a-z][0-9]|[0-9][a-z]|[A-Z][0-9]|[0-9][A-Z])",
    "well_known_password": VALUE + i("(admin|root|password|passwd|pass|postgres|mysql|guest|secret|changeit|test|123456|12345678|user|minioadmin|rabbitmq|redis|abc|mysecret|mysecretpassword|supersecret|mypassword|docker|airflow|sa|demo)") + r"[0-9!@#]*[\"']? *$",
    "says_password": VALUE + "[A-Za-z0-9_-]*" + i("(passw|secret|pwd)"),
    "hex": VALUE + r"[0-9a-f]{32,}[\"']? *$",
    "uuid": r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}",
    "long_run": r"[A-Za-z0-9+/_=-]{20,}",
    "very_long_run": r"[A-Za-z0-9+/_=]{40,}",
    "mixed_run": VALUE + r"[^ :/]*([a-z][0-9][A-Z]|[A-Z][0-9][a-z]|[0-9][a-z][A-Z]|[0-9][A-Z][a-z]|[a-z][A-Z][0-9]|[A-Z][a-z][0-9])",
    "symbols": VALUE + r"[^ :/]*[!@#%^&*+?~]",
    "digest_or_image": r"(sha256|sha512|@sha|\.io/|:v?[0-9]+\.[0-9])",
    "public_key": r"(ssh-|ecdsa-|MII|CERTIFICATE|age1)",
    "comment": r"^ *(#|//|--|;)",
}
RATIO = {"digits": "[0-9]", "capital_letters": "[A-Z]", "vowels": "[aeiou]", "digit_then_letter": "[0-9][A-Za-z]", "four_consonants": "[bcdfghjklmnpqrstvwxz]{4}", "punctuation": "[^A-Za-z0-9 ]"}
FEATURES = [{"type": "regex", "name": n, "pattern": p.replace('\\"', '"')} for n, p in REGEX.items()] + [{"type": "ratio", "name": n, "pattern": p} for n, p in RATIO.items()] + [{"type": "length", "max": 80}]


def line(key, value):
    return f"{key}: {value}".replace("\n", " ")


def made_up_secrets(r, n):
    """Random secrets in formats that everybody knows. They teach the model what 200 real examples cannot."""
    low, up, dig = "abcdefghijklmnopqrstuvwxyz", "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "0123456789"
    pick = lambda a, k: "".join(r.choice(a) for _ in range(k))
    any_ = low + up + dig
    names = ["DB_PASSWORD", "password", "spring.datasource.password", "SECRET_KEY", "secretKey", "JWT_SECRET", "api_key", "apiKey", "API_TOKEN", "ACCESS_TOKEN", "client_secret", "clientSecret", "encryption.key", "REDIS_PASSWORD", "smtp_password", "aws_secret_access_key", "secret", "token", "SALT", "AUTH_TOKEN", "private_key"]
    kinds = [
        lambda: line(r.choice(names), pick(any_, r.randint(10, 48))),
        lambda: line(r.choice(names), pick("0123456789abcdef", r.choice([32, 40, 64]))),
        lambda: line(r.choice(names), pick(any_ + "!@#%^&*+-_", r.randint(10, 24))),
        lambda: line(r.choice(names), pick(any_ + "+/", 43) + "="),
        lambda: line(r.choice(["aws_access_key_id", "AWS_ACCESS_KEY_ID", "accessKey", "S3_ACCESS_KEY"]), r.choice(["AKIA", "ASIA"]) + pick(up + dig, 16)),
        lambda: line(r.choice(["slack_api_url", "api_url", "webhook_url", "url"]), f"https://hooks.slack.com/services/T{pick(up + dig, 8)}/B{pick(up + dig, 10)}/{pick(any_, 24)}"),
        lambda: line("", f"-----BEGIN {r.choice(['', 'RSA ', 'EC ', 'OPENSSH '])}PRIVATE KEY-----"),
        lambda: line(r.choice(["token", "GITHUB_TOKEN", "GIT_PASSWORD"]), "ghp_" + pick(any_, 36)),
        lambda: line(r.choice(["DATABASE_URL", "MONGO_URI", "REDIS_URL", "uri"]), f"{r.choice(['postgres', 'mongodb+srv', 'redis', 'amqp'])}://{pick(low, 6)}:{pick(any_, r.randint(8, 24))}@{pick(low, 8)}.{r.choice(['mongodb.net', 'svc.cluster.local', 'example.org'])}/{pick(low, 5)}"),
        lambda: line(r.choice(["smtp_password", "EMAIL_PASSWORD"]), " ".join(pick(low, 4) for _ in range(4))),
    ]
    return [r.choice(kinds)() for _ in range(n)]
