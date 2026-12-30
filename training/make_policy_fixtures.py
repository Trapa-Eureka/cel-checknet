"""Write test/fixtures/policy.json: made-up ConfigMaps and what the policy must say about them."""
import json
import pathlib
import random

import policy

r = random.Random(7)
pick = lambda a, n: "".join(r.choice(a) for _ in range(n))
ALNUM = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"
secret = lambda n=24: pick(ALNUM, n)
NAMES = ["DB_PASSWORD", "password", "api_key", "JWT_SECRET", "client.secret", "spring.datasource.password", "LOG_LEVEL", "SERVER_PORT",
         "timeout", "token_url", "secretName", "key", "image", "message", "tls.key", "aws_access_key_id", "MAX_TOKENS", "salt", "x"]
VALUES = [lambda: secret(r.randint(8, 48)), lambda: "admin", lambda: "changeme", lambda: "${DB_PASSWORD}", lambda: "true", lambda: str(r.randint(1, 99999)),
          lambda: "", lambda: "my-app-secret", lambda: f"postgres://app:{secret(16)}@db:5432/app", lambda: "https://example.org/a?b=c", lambda: "/etc/app/key.pem",
          lambda: "AKIA" + pick("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", 16), lambda: "안녕하세요 비밀번호", lambda: "{{ .Values.password }}", lambda: '"' + secret(20) + '"',
          lambda: "'quoted' ", lambda: "é" * 9, lambda: "😀" * 5, lambda: "a = b = c", lambda: '"', lambda: ",;,", lambda: secret(12) + ' ;,']
START = ["", "  ", "- ", "export ", "# ", "set ", "\t", "// ", "    - ", '"', "'"]
MIDDLE = [": ", "=", " = ", ":", '": ', "' : ", " ", "=>", "=="]
END = ["", ",", ";", " ", "\r", '"', "  # note"]
line = lambda: r.choice(START) + r.choice(NAMES) + r.choice(MIDDLE) + r.choice(VALUES)() + r.choice(END)

cases = [
    {"empty": ""}, {"spaces": "  \n\n \t"}, {"password": ""}, {"password": "\n"}, {"password": "admin"}, {"password": "admin\n"}, {"DB_PASSWORD": secret()},
    {"app.properties": f"server.port=8080\nspring.datasource.password={secret()}\nlogging.level=info\n"},
    {"app.yaml": f'db:\n  user: app\n  password: "{secret()}"\n  host: db\nredis:\n  password: "{secret()}"\n'},
    {".env": f"export API_KEY='{secret(32)}'\r\nexport DEBUG=true\r\n"},
    {"config.json": json.dumps({"password": secret(), "port": 80}, indent=2)}, {"config.json": json.dumps({"password": secret(), "port": 80})},
    {"key.pem": "-----BEGIN PRIVATE KEY-----\n" + "\n".join(secret(64) for _ in range(20)) + "\n-----END PRIVATE KEY-----\n"},
    {"ca.crt": "-----BEGIN CERTIFICATE-----\n" + "\n".join(secret(64) for _ in range(20)) + "\n-----END CERTIFICATE-----\n"},
    {"a": "1", "PASSWORD": secret(), "b": "2", "TOKEN": secret(40), "c": "x\n" * 30},
    {"no-newline": "a: b\npassword: " + secret()}, {"long": "password: " + secret(5000)}, {"long": "x" * 5000 + " password: " + secret()},
    {"long.txt": "a: 1\n" + "x" * 3000 + f"\npassword: {secret()}"}, {"0-starts-with-digit": secret(40)}, {"-": secret(40)}, {"k" * 120: secret(40), "p" * 100 + "password": secret(40)},
    {"password": "안녕😀" * 200}, {"unicode": "비밀번호: " + secret() + "\npassword: 비밀번호123\nпароль: " + secret()},
    {"weird": 'password: "\npassword: \'\npassword: ""\npassword:\npassword: ,\n:password: x9Kd82mfkQ\n= y\npassword'},
    {"big.txt": "\n".join(f"setting_{i} = {i}" for i in range(3500)) + f"\npassword = {secret()}"},
    {f"KEY_{i}": str(i) for i in range(300)} | {"DB_PASSWORD": secret()},
]
cases += [{"file.txt": "\n".join(line() for _ in range(r.randint(1, 12)))} for _ in range(150)]
cases += [{r.choice(NAMES): r.choice(VALUES)() + r.choice(END) for _ in range(r.randint(1, 5))} for _ in range(150)]

out = [{"data": c, "secrets": policy.check(c)} for c in cases]
path = pathlib.Path(__file__).parent.parent / "test/fixtures/policy.json"
path.write_text(json.dumps(out, ensure_ascii=False, indent=0) + "\n", encoding="utf8")
print(len(out), "ConfigMaps,", sum(bool(o["secrets"]) for o in out), "with a secret")
