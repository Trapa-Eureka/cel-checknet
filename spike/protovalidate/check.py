"""Same check with the Python package, whose CEL engine is written in Rust."""
import json, statistics, sys, time
sys.path.insert(0, ".")
import protovalidate
from genpy.spam_pb import Comment, Score
rows = json.load(open("/tmp/ts-out.json"))   # text, original score, TypeScript verdict
v = protovalidate.Validator()
t = time.perf_counter(); v.collect_violations(Comment(text="hi")); print("first call (compile): %.1f ms" % ((time.perf_counter() - t) * 1000))
same = 0; worst = 0; times = []
for text, want, ts in rows:
    m = Comment(text=text); t = time.perf_counter(); bad = bool(v.collect_violations(m)); times.append((time.perf_counter() - t) * 1000)
    same += bad == ts
    s = v.collect_violations(Score(text=text))
    worst = max(worst, abs(float(str(s[0].proto.message)[6:]) - want))
print(f"verdicts equal {same}/{len(rows)}, largest score difference {worst}")
print("median %.2f ms" % statistics.median(times)); long = Comment(text="hello world abc " * 625); t = time.perf_counter(); v.collect_violations(long); print("10,000 chars: %.1f ms" % ((time.perf_counter() - t) * 1000))
