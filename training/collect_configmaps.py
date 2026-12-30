"""Collect ConfigMap values from public GitHub repositories. No login needed.

Everything goes to training/data/, which git ignores, because public repositories hold
real leaked secrets. Never commit the data, and never try a secret to see if it works.

    python3 training/collect_configmaps.py find                 # list repositories by topic
    python3 training/collect_configmaps.py add names.json       # or put your own list of "owner/name" first
    python3 training/collect_configmaps.py fetch --seconds 160  # run again until it says done

GitHub stops anonymous downloads for a while after some hundred repositories. The script then
stops too. Wait, and run it again.
"""
import argparse
import json
import os
import pathlib
import re
import shutil
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED

import yaml

DATA = pathlib.Path(__file__).parent / "data"
REPOS, DONE, VALUES = DATA / "repos.json", DATA / "done.txt", DATA / "configmaps.jsonl"
MAX_MAPS_PER_REPO = 40
WORKERS = 2   # GitHub blocks anonymous clones for a while when there are too many
QUERIES = [
    "topic:gitops", "topic:argocd", "topic:fluxcd", "topic:homelab kubernetes", "topic:k8s-at-home", "topic:kustomize",
    "topic:kubernetes-deployment", "topic:kubernetes-cluster", "topic:k8s", "topic:minikube", "topic:microservices kubernetes",
    "k8s manifests in:name,description", "k8s yaml in:name,description", "kubernetes demo in:name,description",
    "kubernetes deployment in:name,description", "k8s config in:name", "gitops in:name", "k8s infra in:name", "kubernetes wordpress in:name,description",
    "kubernetes mysql in:name,description", "kubernetes django in:name,description", "kubernetes spring boot in:name,description",
    "kubernetes nodejs mongodb in:name,description", "k8s laravel in:name,description",
]
Loader = getattr(yaml, "CSafeLoader", yaml.SafeLoader)


def find():
    repos = json.loads(REPOS.read_text()) if REPOS.exists() else {}
    seen = set(repos.get("_queries", []))
    for q in QUERIES:
        for page in (1, 2):
            key = f"{q}#{page}"
            if key in seen:
                continue
            url = "https://api.github.com/search/repositories?" + urllib.parse.urlencode({"q": q + " fork:false archived:false size:<60000", "sort": "updated", "per_page": 100, "page": page})
            try:
                items = json.load(urllib.request.urlopen(url, timeout=30))["items"]
            except urllib.error.HTTPError as e:
                print("rate limit, run find again in a minute" if e.code in (403, 429) else f"{q}: {e}")
                return
            for r in items:
                repos[r["full_name"]] = {"stars": r["stargazers_count"], "license": (r["license"] or {}).get("spdx_id")}
            seen.add(key)
            repos["_queries"] = sorted(seen)
            REPOS.write_text(json.dumps(repos))
            time.sleep(7)
    print("done:", len(repos) - 1, "repositories")


def add(path):
    names = json.loads(pathlib.Path(path).read_text())
    repos = json.loads(REPOS.read_text()) if REPOS.exists() else {}
    first = {n: {"via": "list"} for n in names if re.fullmatch(r"[\w.-]+/[\w.-]+", n)}
    REPOS.write_text(json.dumps({**first, **{r: v for r, v in repos.items() if r not in first}}))
    print("added", len(first), "repositories")


def configmaps(text):
    for doc in re.split(r"^---.*$", text, flags=re.M):
        if not re.search(r"^kind:\s*[\"']?ConfigMap\b", doc, re.M):
            continue
        try:
            d = yaml.load(doc, Loader=Loader)
        except (yaml.YAMLError, ValueError, RecursionError):
            continue   # mostly Helm templates, which are not YAML yet
        if isinstance(d, dict) and isinstance(d.get("data"), dict):
            meta = d.get("metadata")
            yield (meta.get("name") if isinstance(meta, dict) else None), {str(k): v for k, v in d["data"].items() if isinstance(v, str) and v}


def fetch_one(repo):
    tmp = tempfile.mkdtemp(prefix="cm-")
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_LFS_SKIP_SMUDGE": "1"}
    git = lambda *a: subprocess.run(["git", "-c", "core.hooksPath=/dev/null", "-c", "core.symlinks=false", *a], env=env, capture_output=True, text=True, timeout=60, check=True).stdout
    rows = []
    try:
        git("clone", "-q", "--depth", "1", "--filter=blob:none", "--no-checkout", f"https://github.com/{repo}", tmp)
        git("-C", tmp, "sparse-checkout", "set", "--no-cone", "*.yaml", "*.yml")
        git("-C", tmp, "checkout", "-q")
        commit = git("-C", tmp, "rev-parse", "HEAD").strip()
        maps = 0
        for path in sorted(pathlib.Path(tmp).rglob("*.y*ml")):
            if maps >= MAX_MAPS_PER_REPO or path.is_symlink() or not path.is_file() or path.stat().st_size > 1_000_000:
                continue
            text = path.read_text(encoding="utf8", errors="replace")
            if "ConfigMap" not in text:
                continue
            for name, data in configmaps(text):
                maps += 1
                rows += [{"repo": repo, "commit": commit, "path": str(path.relative_to(tmp)), "map": name, "key": k, "value": v} for k, v in data.items()]
                if maps >= MAX_MAPS_PER_REPO:
                    break
        return repo, rows, None
    except (subprocess.SubprocessError, OSError) as e:
        return repo, [], type(e).__name__
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def fetch(seconds):
    stop = time.time() + seconds
    finished = set(DONE.read_text().split()) if DONE.exists() else set()
    todo = [r for r in json.loads(REPOS.read_text()) if r != "_queries" and r not in finished]
    failed = in_a_row = 0
    with ThreadPoolExecutor(WORKERS) as pool, VALUES.open("a", encoding="utf8") as out, DONE.open("a") as log:
        queue, running = iter(todo), set()
        while True:
            while len(running) < WORKERS and in_a_row < 8 and time.time() < stop - 25 and (repo := next(queue, None)):
                running.add(pool.submit(fetch_one, repo))
            if not running:
                break
            ready, running = wait(running, return_when=FIRST_COMPLETED)
            for f in ready:
                repo, rows, error = f.result()
                if error:
                    failed, in_a_row = failed + 1, in_a_row + 1
                    continue   # not marked as finished, so the next run tries it again
                in_a_row = 0
                out.writelines(json.dumps(r, ensure_ascii=True) + "\n" for r in rows)
                out.flush()
                log.write(repo + "\n")
                log.flush()
                finished.add(repo)
    left = sum(r not in finished for r in todo)
    if in_a_row >= 8:
        print("stopped: too many failures in a row. Wait some minutes and run fetch again")
    print(f"{'done' if not left else f'{left} repositories left'}, failed this time: {failed}, values so far: {sum(1 for _ in VALUES.open())}")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("command", choices=["find", "add", "fetch"])
    p.add_argument("file", nargs="?", help="for add")
    p.add_argument("--seconds", type=int, default=3600)
    a = p.parse_args()
    DATA.mkdir(exist_ok=True)
    if a.command == "add":
        add(a.file or p.error("add needs a file"))
    elif a.command == "find":
        find()
    else:
        fetch(a.seconds)
