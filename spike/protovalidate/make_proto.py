"""pg-checknet spam model -> proto/spam.proto with the network inside a Protovalidate rule."""
import json, os, sys
sys.path.insert(0, "..")
from celnet import network, num

m = json.load(open("node_modules/pg-checknet/models/spam-en.json"))
EDGE = "[^A-Za-z0-9_]"


def pattern(f):
    if f["type"] == "regex": return f["pattern"]
    assert f["type"] == "word"
    # Spell out both cases: only A-Z is case-insensitive, as in pg-checknet.
    word = "".join(f"[{c.upper()}{c.lower()}]" if c.isascii() and c.isalpha() else c for c in f["value"])
    return f"(^|{EDGE}){word}($|{EDGE})"


feats = [f"(this.matches({json.dumps(pattern(f), ensure_ascii=False)}) ? 1.0 : 0.0)" for f in m["features"]]
net = network(feats, m["layers"])
q = lambda s: json.dumps(s, ensure_ascii=False)
os.makedirs("proto", exist_ok=True)
open("proto/spam.proto", "w").write(f'''syntax = "proto3";
package spike;
import "buf/validate/validate.proto";

message Comment {{
  string text = 1 [(buf.validate.field).cel = {{
    id: "text.spam" message: "looks like spam"
    expression: {q(f"{net} < {num(m['threshold'])}")}
  }}];
}}

// Test only: the message is the raw score, so scores can be compared too.
message Score {{
  string text = 1 [(buf.validate.field).cel = {{
    id: "score" expression: {q(f"'score:' + string({net})")}
  }}];
}}
''')
print("rule size: %.1f KB" % (len(net) / 1000))
