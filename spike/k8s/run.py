"""Start a real kube-apiserver + etcd, install the policy, send ConfigMaps, compare every verdict with Python."""
import json, os, random, re, ssl, subprocess, sys, tempfile, time, urllib.request, urllib.error, statistics
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from celnet import network
import secret_model as sm

BIN = sys.argv[1]
PORT = 16443
HIDDEN = [tuple(map(int, a.split(","))) for a in sys.argv[2:]] or [(16,), (64,), (128,), (256,), (64, 64)]
ctx = ssl._create_unverified_context()


def api(method, path, body=None):
    req = urllib.request.Request(f"https://127.0.0.1:{PORT}{path}", method=method, data=json.dumps(body).encode() if body else None,
                                 headers={"Authorization": "Bearer t", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, context=ctx) as r:
            return r.status, json.load(r), r.headers.get_all("Warning") or []
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: return e.code, json.loads(raw), []
        except ValueError: return e.code, {"message": raw.decode()[:300]}, []


def policy(name, model, action, on_error="Fail"):
    f = [f"double(s.findAll('{p}').size())/n" for p in sm.PATTERNS] + ["(n > 64.0 ? 64.0 : n)/64.0"]
    net = network(f, model["layers"])
    # An empty value is never a secret. Skipping it also avoids dividing by zero.
    one = (f"[object.data[k]].map(v, size(v) > {sm.CAP} ? v.substring(0, {sm.CAP}) : v)"
           f".exists(s, size(s) > 0 && [double(size(s))].exists(n, {net} > 0.0))")
    hits = f"has(object.data) ? object.data.filter(k, {one}) : []"
    spec = {"failurePolicy": on_error,
            "matchConstraints": {"resourceRules": [{"apiGroups": [""], "apiVersions": ["v1"], "operations": ["CREATE", "UPDATE"], "resources": ["configmaps"]}]},
            "matchConditions": [{"name": "test-only", "expression": "request.namespace == 'default'"}],
            "variables": [{"name": "hits", "expression": hits}],
            "validations": [{"expression": "size(variables.hits) == 0", "message": "possible secret",
                             "messageExpression": "'possible secret in: ' + variables.hits.join(',')"}]}
    g = "admissionregistration.k8s.io/v1"
    return ({"apiVersion": g, "kind": "ValidatingAdmissionPolicy", "metadata": {"name": name}, "spec": spec},
            {"apiVersion": g, "kind": "ValidatingAdmissionPolicyBinding", "metadata": {"name": name}, "spec": {"policyName": name, "validationActions": [action]}})


R = "/apis/admissionregistration.k8s.io/v1/validatingadmissionpolicies"
B = "/apis/admissionregistration.k8s.io/v1/validatingadmissionpolicybindings"


def install(model, action, on_error="Fail"):
    api("DELETE", f"{B}/nn"); api("DELETE", f"{R}/nn"); time.sleep(3)
    p, b = policy("nn", model, action, on_error)
    st, r, _ = api("POST", R, p)
    if st != 201: return st, "..." + r.get("message", "")[-300:], len(json.dumps(p))
    st, r, _ = api("POST", B, b)
    for _ in range(60):   # wait until the policy is active
        s, r, w = send({"probe": "ghp_" + "aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE3fG5"})
        if s != 201 or w: break
        time.sleep(0.5)
    return 201, "", len(json.dumps(p))


def send(data):
    return api("POST", "/api/v1/namespaces/default/configmaps?dryRun=All",
               {"apiVersion": "v1", "kind": "ConfigMap", "metadata": {"generateName": "t-"}, "data": data})


def verdict(data):
    s, r, _ = send(data)
    if s == 201: return set(), None
    m = r.get("message", "")
    k = re.search(r"possible secret in: ([\w.,-]*)", m)
    return (set(k.group(1).split(",")), None) if k else (None, m[-220:])


def timed(data, n=30):
    t = []
    for _ in range(n):
        a = time.perf_counter(); send(data); t.append((time.perf_counter() - a) * 1000)
    return statistics.median(t)


tmp = tempfile.mkdtemp(); log = open(f"{tmp}/log", "w")
open(f"{tmp}/tok", "w").write("t,admin,1,system:masters\n")
subprocess.run(["openssl", "genrsa", "-out", f"{tmp}/sa.key", "2048"], check=True, capture_output=True)
ps = [subprocess.Popen([f"{BIN}/etcd", "--data-dir", f"{tmp}/etcd", "--listen-client-urls", "http://127.0.0.1:12379", "--advertise-client-urls", "http://127.0.0.1:12379", "--listen-peer-urls", "http://127.0.0.1:12380"], stdout=log, stderr=log)]
ps.append(subprocess.Popen([f"{BIN}/kube-apiserver", "--etcd-servers=http://127.0.0.1:12379", f"--secure-port={PORT}", "--bind-address=127.0.0.1", f"--cert-dir={tmp}/c", f"--token-auth-file={tmp}/tok", "--authorization-mode=RBAC", f"--service-account-key-file={tmp}/sa.key", f"--service-account-signing-key-file={tmp}/sa.key", "--service-account-issuer=https://x", "--service-cluster-ip-range=10.0.0.0/24", "--disable-admission-plugins=ServiceAccount"], stdout=log, stderr=log))
try:
    for _ in range(90):
        try:
            if api("GET", "/api/v1/namespaces/default")[0] == 200: break
        except Exception: pass
        time.sleep(1)
    else: raise SystemExit(open(f"{tmp}/log").read()[-3000:])
    print("server", api("GET", "/version")[1]["gitVersion"])
    r = random.Random(99)
    mixed = lambda n: {f"k{i}": (sm.secret(r) if i % 2 else sm.plain(r)) for i in range(n)}
    base100 = mixed(100); print("no policy, 100 values: %.1f ms" % timed(base100))
    for hidden in HIDDEN:
        m = sm.train(hidden)
        st, msg, size = install(m, "Deny"); print(f"\n== {m['params']} params, policy {size/1000:.0f} KB, install {st} {msg}")
        if st != 201: continue
        print("typeChecking:", json.dumps(api("GET", f"{R}/nn")[1].get("status", {}).get("typeChecking"))[:300])
        same = total = 0; err = None
        for _ in range(10):
            d = mixed(100); got, err = verdict(d)
            if err: break
            want = {k for k, v in d.items() if sm.is_secret(m, v)}
            same += sum((k in got) == (k in want) for k in d); total += len(d)
        print(f"100-value ConfigMaps: {same}/{total} verdicts equal", err or "")
        if not err: print("100 values: %.1f ms" % timed(base100))
        edge = {"empty": "", "space": " ", "newline": "\n", "korean": "비밀번호는 여기에 없습니다", "emoji": "🙂🙂", "long": "abc def " * 5000, "long-secret": "x" * 300 + "ghp_" + "aB3" * 12, "quote": "it's \\ \"q\""}
        got, err = verdict(edge); want = {k for k, v in edge.items() if sm.is_secret(m, v)}
        print("edge cases equal:", got == want if got is not None else err, "| got", got, "want", want, "| scores", {k: round(sm.score(m, v), 4) for k, v in edge.items()})
        for label, f in [("40-char values", lambda: sm.secret(r)[:40].ljust(40, "a")), ("256+ char values", lambda: "".join(r.choice(sm.AN) for _ in range(300)))]:
            lo, hi = 1, 1500
            if verdict({"a": f()})[1]: print(label, "fails even with 1"); continue
            while hi - lo > 5:
                mid = (lo + hi) // 2
                _, e = verdict({f"k{i}": f() for i in range(mid)})
                if e: hi, last = mid, e
                else: lo = mid
            print(f"max {label}: ~{lo}", "" if hi == 1500 else "| over: " + last)
    m = sm.train((16,))
    install(m, "Warn", "Ignore")
    s, _, w = send({"db.password": "ghp_aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE3fG5", "mode": "debug"}); print("\nWarn mode:", s, w)
    s, _, w = send(base100); print("Warn mode, 50 hits:", s, len(w), [len(x) for x in w], w[0][-60:] if w else "")
    s, _, w = send({f"k{i}": "".join(r.choice(sm.AN) for _ in range(300)) for i in range(3000)}); print("Warn+Ignore, 3000 long values:", s, w[:1])
finally:
    for p in reversed(ps): p.terminate(); p.wait()
