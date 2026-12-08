"""
Issues sent from the app. The app's "Report an issue" form posts to a Google Form; its
response sheet is published as CSV, and each scheduled run files the rows not yet seen
as GitHub issues labelled `from-app`.

Which rows have been filed is read back from the issues themselves: each carries a
hidden key made from the row, so there is no state file to keep and a row is never filed
twice, even if a run fails halfway. At most `CAP` issues are filed a run, oldest first,
so a burst of spam waits in the sheet instead of flooding the tracker.

    python -m feed.inbox            file new rows (needs ISSUE_FORM_CSV, GITHUB_TOKEN, GITHUB_REPOSITORY)
    python -m feed.inbox --dry-run  show what would be filed; reads the sheet only
"""

import argparse
import csv
import hashlib
import io
import json
import logging
import os
import re
import sys
import urllib.error
import urllib.request

from . import net

log = logging.getLogger("inbox")

LABEL = "from-app"
CAP = 10
MAX_BODY = 20000       # characters of a report kept; GitHub refuses bodies over 65536
API = "https://api.github.com"
_KEY = re.compile(r"<!-- ff-form:([0-9a-f]{16}) -->")


def rows(csv_text: str) -> list[dict]:
    """The sheet's responses as {when, title, body}, in sheet order. Columns are found by
    their header (Timestamp, Title, Issue...), so reordering the form changes nothing."""
    reader = csv.reader(io.StringIO(csv_text.lstrip("﻿")))
    head = [h.strip().lower() for h in next(reader, [])]
    col = lambda word: next((i for i, h in enumerate(head) if h.startswith(word)), None)
    iw, it, ib = col("timestamp"), col("title"), col("issue")
    if it is None or ib is None:
        raise ValueError(f"sheet has no Title / Issue columns: {head}")
    out = []
    for r in reader:
        cell = lambda i: r[i].strip() if i is not None and i < len(r) else ""
        if cell(it) or cell(ib):
            out.append({"when": cell(iw), "title": cell(it), "body": cell(ib)})
    return out


def key(row: dict) -> str:
    """Made from the text alone, so the same report sent twice (a double tap, a retry)
    is filed once."""
    raw = "\x1f".join((" ".join(row["title"].split()), row["body"].strip()))
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


def _quiet(s: str) -> str:
    """Anyone can fill in the form, so @names in the title are broken up: an issue must
    not notify people on GitHub on a stranger's behalf."""
    return s.replace("@", "@\u200b")


def _inert(text: str) -> str:
    """A stranger's text as a code block: GitHub shows it as typed, and acts on nothing in
    it. No links, images or HTML are rendered, and no @mention notifies anyone, nor does
    a reference such as owner/repo#1 post a note on another project's issue. The fence is
    longer than any run of backticks in the text, so the text cannot close it."""
    runs = re.findall(r"`+", text)
    fence = "`" * max(3, 1 + max(map(len, runs), default=0))
    return f"{fence}text\n{text}\n{fence}"


def issue(row: dict) -> dict:
    title = " ".join(row["title"].split())[:200] or " ".join(row["body"].split())[:80] or "(no title)"
    text = row["body"][:MAX_BODY] + ("\n[cut short]" if len(row["body"]) > MAX_BODY else "")
    when = re.sub(r"[^0-9/:. -]", "", row["when"])[:40]      # Google's timestamp; kept to its characters
    body = ("Sent from the Figure Feed app" + (f", {when}" if when else "") + ". Shown as typed.\n\n"
            + (_inert(text) if text.strip() else "_(no description)_")
            + f"\n\n<!-- ff-form:{key(row)} -->")
    return {"title": _quiet(title), "body": body, "labels": [LABEL]}


def to_file(sheet: list[dict], filed: set[str], cap: int = CAP) -> list[dict]:
    """The rows not yet filed, oldest first, at most `cap`; duplicates within the sheet once."""
    out, seen = [], set(filed)
    for row in sheet:
        k = key(row)
        if k not in seen:
            seen.add(k)
            out.append(row)
    return out[:cap]


class GitHub:
    def __init__(self, repo: str, token: str):
        self.repo, self.token = repo, token

    def call(self, method: str, path: str, data: dict | None = None):
        req = urllib.request.Request(
            API + path, method=method, data=json.dumps(data).encode() if data is not None else None,
            headers={"Authorization": f"Bearer {self.token}", "Accept": "application/vnd.github+json",
                     "X-GitHub-Api-Version": "2022-11-28", "User-Agent": net.USER_AGENT,
                     "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)

    def filed(self) -> set[str]:
        """Keys of every issue (open or closed) this inbox has filed. Every issue is read,
        not only labelled ones: if a label were ever dropped, rows would be filed again."""
        keys, page = set(), 1
        while True:
            batch = self.call("GET", f"/repos/{self.repo}/issues?state=all&per_page=100&page={page}")
            for i in batch:
                # The last key is the inbox's own; one inside the sender's text is not.
                found = _KEY.findall(i.get("body") or "")
                if found:
                    keys.add(found[-1])
            if len(batch) < 100:
                return keys
            page += 1

    def ensure_label(self) -> None:
        try:
            self.call("POST", f"/repos/{self.repo}/labels",
                      {"name": LABEL, "color": "F0997B", "description": "Sent from the app's Report an issue form"})
        except urllib.error.HTTPError as e:
            if e.code != 422:          # 422: it exists already
                raise

    def create(self, data: dict) -> str:
        return self.call("POST", f"/repos/{self.repo}/issues", data)["html_url"]


def read_sheet(fetch, url: str) -> list[dict]:
    status, _, body = fetch(url)
    if status != 200:
        raise OSError(f"sheet returned HTTP {status}")
    return rows(body.decode("utf-8", "replace"))


def run(fetch, url: str, gh, dry_run: bool = False) -> int:
    sheet = read_sheet(fetch, url)
    filed = gh.filed() if gh else set()
    new = to_file(sheet, filed)
    log.info("Inbox: %d response(s) in the sheet, %d already filed, %d to file now",
             len(sheet), len(filed), len(new))
    if new and not dry_run:
        gh.ensure_label()
    for row in new:
        data = issue(row)
        if dry_run:
            log.info("would file: %s\n%s\n", data["title"], data["body"])
            continue
        # One report GitHub refuses must not hold up the rest: warn and go on.
        try:
            log.info("filed %s", gh.create(data))
        except urllib.error.HTTPError as e:
            log.warning("::warning::a report was not filed (GitHub said HTTP %s); it stays in the sheet", e.code)
    return len(new)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--dry-run", action="store_true", help="show what would be filed; file nothing")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s", stream=sys.stdout)
    url = os.environ.get("ISSUE_FORM_CSV", "").strip()
    if not url:
        log.info("ISSUE_FORM_CSV is not set; no app issues to read")
        return 0
    repo, token = os.environ.get("GITHUB_REPOSITORY", ""), os.environ.get("GITHUB_TOKEN", "")
    gh = GitHub(repo, token) if repo and token else None
    if not gh and not args.dry_run:
        log.error("GITHUB_TOKEN and GITHUB_REPOSITORY are needed to file issues")
        return 1
    try:
        run(net.fetch, url, gh, args.dry_run)
    except (OSError, ValueError, urllib.error.HTTPError) as e:
        # Never fail the feed over the inbox: warn, and the next run tries again.
        log.warning("::warning::app issues not filed: %s", e)
    return 0


if __name__ == "__main__":
    sys.exit(main())
