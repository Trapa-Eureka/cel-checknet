import json
import statistics
import time

import protovalidate
from gen.py.comment_pb import Comment, Unchecked

data = json.load(open("input.json", encoding="utf8"))
validator = protovalidate.Validator()


def check(message, text):
    return "|".join(v.proto.message for v in validator.collect_violations(message(text=text)))


def timed(text):
    start = time.perf_counter()
    check(Comment, text)
    return (time.perf_counter() - start) * 1000


first = timed("hi")
out = {
    "answers": [check(Comment, t) for t in data["texts"]],
    "unchecked": [check(Unchecked, t) for t in data["texts"]],
    "first": first,
    "ms": [statistics.median(timed(t) for _ in range(50)) for t in data["timed"]],
}
json.dump(out, open("out-python.json", "w"))
