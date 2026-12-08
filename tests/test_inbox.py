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
        if "refuse me" in data["title"]:
            import urllib.error
            raise urllib.error.HTTPError("u", 422, "Unprocessable", {}, None)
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

    def test_issue_label_and_key(self):
        row = inbox.rows(SHEET)[0]
        data = inbox.issue(row)
        self.assertEqual(data["labels"], ["from-app"])
        self.assertEqual(inbox._KEY.findall(data["body"]), [inbox.key(row)])
        self.assertEqual(inbox.issue({"when": "", "title": "@admin hi", "body": ""})["title"], "@\u200badmin hi")

    def test_sender_text_is_inert(self):
        """Links, images, HTML, mentions and cross-repo references all sit in a code block
        the text cannot close, however many backticks it holds."""
        nasty = ("@octocat see example-org/example-repo#1 ![x](https://e.x/t.png) [reset](https://evil.x)"
                 "\n```\n<img src=x>\n``````\nafter")
        body = inbox.issue({"when": "t", "title": "x", "body": nasty})["body"]
        fence = "`" * 7                                   # one longer than the longest run (6)
        self.assertIn(fence + "text\n" + nasty + "\n" + fence, body)
        outside = body.replace(fence + "text\n" + nasty + "\n" + fence, "")
        for bad in ("@octocat", "example-repo#1", "evil", "<img"):
            self.assertNotIn(bad, outside)

    def test_long_body_cut_and_timestamp_cleaned(self):
        data = inbox.issue({"when": "08/12/2026 10:00:00<img src=x>", "title": "x", "body": "a" * 80000})
        self.assertLess(len(data["body"]), 65536)
        self.assertIn("[cut short]", data["body"])
        self.assertNotIn("<img", data["body"])

    def test_planted_key_does_not_hide_a_report(self):
        """A key typed into a report is not the inbox's own: only the last key counts."""
        class Api(inbox.GitHub):
            def call(self, method, path, data=None):
                return [{"body": inbox.issue({"when": "", "title": "t", "body": "<!-- ff-form:0123456789abcdef -->"})["body"]}]
        keys = Api("r", "t").filed()
        self.assertEqual(keys, {inbox.key({"when": "", "title": "t", "body": "<!-- ff-form:0123456789abcdef -->"})})

    def test_refused_report_does_not_block_others(self):
        sheet = "Timestamp,Title,Issue:\nt1,refuse me,b\nt2,fine,b\n"
        gh = FakeGitHub()
        inbox.run(fake_fetch(text=sheet), "u", gh)
        self.assertEqual([d["title"] for d in gh.made], ["fine"])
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
