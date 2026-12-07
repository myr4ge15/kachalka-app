"""Read only new beta login messages from a dedicated IMAP inbox."""
import email
import imaplib
import os
import re
import sys
import time
from email.policy import default
from email.utils import getaddresses
from html.parser import HTMLParser


class VisibleText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.fragments = []

    def handle_data(self, data):
        self.fragments.append(data.strip())


class MailCheckError(Exception):
    """Only fixed diagnostic text may be reported to Actions."""


def read_code(raw):
    message = email.message_from_bytes(raw, policy=default)
    sender = getaddresses(message.get_all("From", []))
    recipients = getaddresses([value for field in ("To", "Delivered-To", "X-Original-To")
                               for value in message.get_all(field, [])])
    if len(sender) != 1 or sender[0][1].lower() != "login@auth.kachalka-app.ru":
        return None, "sender"
    if os.environ["BETA_TEST_EMAIL"].strip().lower() not in {addr.lower() for _, addr in recipients}:
        return None, "recipient"
    if message.get("Subject") != "Ваш код для Журнала тренировок":
        raise MailCheckError("unexpected subject")
    body = message.get_body(preferencelist=("html", "plain"))
    if body is None:
        raise MailCheckError("no readable message body")
    parser = VisibleText()
    parser.feed(body.get_content())
    codes = set(re.findall(r"(?<!\d)\d{8}(?!\d)", " ".join(parser.fragments), re.ASCII))
    if len(codes) != 1:
        raise MailCheckError("expected one eight-digit code")
    return codes.pop(), None


def run():
    with imaplib.IMAP4_SSL(os.environ["BETA_IMAP_HOST"], timeout=15) as box:
        box.login(os.environ["BETA_TEST_EMAIL"], os.environ["BETA_IMAP_PASSWORD"])
        folder = os.getenv("BETA_IMAP_FOLDER") or "INBOX"
        if box.select('"' + folder.replace('\\', '\\\\').replace('"', '\\"') + '"', readonly=True)[0] != "OK":
            raise MailCheckError("cannot open configured folder")
        validity = int(box.response("UIDVALIDITY")[1][0])
        if sys.argv[1] == "cursor":
            return f"{validity}:{int(box.response('UIDNEXT')[1][0])}"
        expected_validity, first = map(int, sys.argv[2].split(":"))
        if expected_validity != validity:
            raise MailCheckError("mailbox UID validity changed")
        deadline = time.monotonic() + 100
        skipped = {"sender": 0, "recipient": 0}
        while time.monotonic() < deadline:
            box.noop()  # Ask the server for mailbox updates before the UID search.
            status, matches = box.uid("SEARCH", None, "UID", f"{first}:*")
            if status != "OK":
                raise MailCheckError("mailbox search failed")
            for uid in matches[0].split():
                if int(uid) < first:
                    continue
                status, data = box.uid("FETCH", uid, "(BODY.PEEK[])")
                if status != "OK" or not data or not isinstance(data[0], tuple):
                    raise MailCheckError("new UID found but message fetch failed")
                code, reason = read_code(data[0][1])
                if code:
                    return code
                skipped[reason] += 1
                first = int(uid) + 1
            time.sleep(3)
        raise MailCheckError(f"timeout: skipped sender={skipped['sender']}, recipient={skipped['recipient']}")


if __name__ == "__main__":
    try:
        print(run())
    except MailCheckError as error:
        sys.exit(f"IMAP/OTP: {error}")
    except Exception as error:
        sys.exit(f"IMAP/OTP: {type(error).__name__}")
