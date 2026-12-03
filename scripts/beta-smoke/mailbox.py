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


def read_code(raw):
    message = email.message_from_bytes(raw, policy=default)
    sender = getaddresses(message.get_all("From", []))
    recipients = getaddresses(message.get_all("To", []))
    if (len(sender) != 1 or sender[0][1].lower() != "login@auth.kachalka-app.ru"
            or os.environ["BETA_TEST_EMAIL"].lower() not in {addr.lower() for _, addr in recipients}):
        return None
    if message.get("Subject") != "Ваш код для Журнала тренировок":
        raise ValueError("Unexpected template")
    body = message.get_body(preferencelist=("html", "plain"))
    parser = VisibleText()
    parser.feed(body.get_content())
    codes = set(re.findall(r"(?<!\d)\d{8}(?!\d)", " ".join(parser.fragments), re.ASCII))
    if len(codes) != 1:
        raise ValueError("Expected one eight-digit code")
    return codes.pop()


def run():
    with imaplib.IMAP4_SSL(os.environ["BETA_IMAP_HOST"], timeout=15) as box:
        box.login(os.environ["BETA_TEST_EMAIL"], os.environ["BETA_IMAP_PASSWORD"])
        folder = os.getenv("BETA_IMAP_FOLDER") or "INBOX"
        if box.select('"' + folder.replace('\\', '\\\\').replace('"', '\\"') + '"', readonly=True)[0] != "OK":
            raise ValueError("Cannot open folder")
        validity = int(box.response("UIDVALIDITY")[1][0])
        if sys.argv[1] == "cursor":
            return f"{validity}:{int(box.response('UIDNEXT')[1][0])}"
        expected_validity, first = map(int, sys.argv[2].split(":"))
        if expected_validity != validity:
            raise ValueError("Mailbox changed")
        deadline = time.monotonic() + 100
        while time.monotonic() < deadline:
            status, matches = box.uid("SEARCH", None, "UID", f"{first}:*")
            if status != "OK":
                raise ValueError("Mailbox search failed")
            for uid in matches[0].split():
                if int(uid) < first:
                    continue
                status, data = box.uid("FETCH", uid, "(BODY.PEEK[])")
                if status == "OK" and isinstance(data[0], tuple):
                    code = read_code(data[0][1])
                    if code:
                        return code
                first = int(uid) + 1
            time.sleep(3)
        raise TimeoutError("No new code")


if __name__ == "__main__":
    try:
        print(run())
    except Exception as error:
        sys.exit(f"IMAP/OTP: {type(error).__name__}")
