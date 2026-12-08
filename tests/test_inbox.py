"""Offline tests for the app-issue inbox: a fake sheet and a fake GitHub."""

import unittest

from feed import inbox

SHEET = ('﻿Timestamp,Title,Issue:\r\n'
         '08/12/2026 10:00:00,Cell figures missing,"No figures since Monday, @someone look"\r\n'
         '08/12/2026 11:00:00,,Only a description\r\n'
         '08/12/2026 11:30:00,,\r\n'
         '08/12/2026 12:00:00,Cell figures missing,"No figures since Monday, @someone look"\r\n')


def fake_fetch(status=200, text=SHEET):
    return lambda url: (status, "text/csv", text.encode())


class FakeGitHub:
    def __init__(self, filed=()):
        self.keys, self.made = set(filed), []

    def filed(self):
        return set(self.keys)

    def ensure_label(self):
        pass

    def create(self, data):
        self.made.append(data)
        self.keys.update(inbox._KEY.findall(data["body"]))
        return f"https://github.com/x/y/issues/{len(self.made)}"


class Inbox(unittest.TestCase):
    def test_rows_by_header_skip_blank(self):
        r = inbox.rows(SHEET)
        self.assertEqual(len(r), 3)
        self.assertEqual(r[0]["title"], "Cell figures missing")
        self.assertEqual(r[1], {"when": "08/12/2026 11:00:00", "title": "", "body": "Only a description"})

    def test_columns_found_in_any_order(self):
        r = inbox.rows("Issue:,Timestamp,Title\nbody text,t1,the title\n")
        self.assertEqual(r, [{"when": "t1", "title": "the title", "body": "body text"}])

    def test_missing_columns_raise(self):
        with self.assertRaises(ValueError):
            inbox.rows("Timestamp,Something\n1,2\n")

    def test_issue_quiet_mentions_label_and_key(self):
        row = inbox.rows(SHEET)[0]
        data = inbox.issue(row)
        self.assertEqual(data["labels"], ["from-app"])
        self.assertNotIn("@someone", data["body"])
        self.assertEqual(inbox._KEY.findall(data["body"]), [inbox.key(row)])
        self.assertEqual(inbox.issue(inbox.rows(SHEET)[1])["title"], "Only a description")

    def test_files_new_rows_once(self):
        gh = FakeGitHub()
        self.assertEqual(inbox.run(fake_fetch(), "u", gh), 2)       # the repeated row is one issue
        self.assertEqual(inbox.run(fake_fetch(), "u", gh), 0)       # nothing twice
        self.assertEqual(len(gh.made), 2)

    def test_cap_oldest_first(self):
        sheet = "Timestamp,Title,Issue:\n" + "".join(f"t{i},title {i},b\n" for i in range(15))
        gh = FakeGitHub()
        inbox.run(fake_fetch(text=sheet), "u", gh)
        self.assertEqual([d["title"] for d in gh.made], [f"title {i}" for i in range(inbox.CAP)])
        inbox.run(fake_fetch(text=sheet), "u", gh)
        self.assertEqual(len(gh.made), 15)

    def test_dry_run_files_nothing(self):
        gh = FakeGitHub()
        self.assertEqual(inbox.run(fake_fetch(), "u", gh, dry_run=True), 2)
        self.assertEqual(gh.made, [])

    def test_sheet_error_raises(self):
        with self.assertRaises(OSError):
            inbox.run(fake_fetch(status=404), "u", FakeGitHub())

    def test_main_without_sheet_is_quiet(self):
        import os
        old = os.environ.pop("ISSUE_FORM_CSV", None)
        try:
            self.assertEqual(inbox.main([]), 0)
        finally:
            if old is not None:
                os.environ["ISSUE_FORM_CSV"] = old


if __name__ == "__main__":
    unittest.main()
