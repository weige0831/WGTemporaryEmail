#!/usr/bin/env python3
"""Check that the access-log redaction in entrypoint.sh covers every spelling
of a request that carries a mailbox token.

The rules are nginx `map` regexes over $request_uri, the request path as the
client wrote it. The API decodes it before routing, so a path can be spelled
in more than one way and work all the same; the log must not carry the token
in any of them.

Run from web/:
    python scripts/check_redaction.py        # exit 1 when a token would leak
"""
import pathlib
import re
import sys

ENTRYPOINT = pathlib.Path(__file__).resolve().parent.parent / "entrypoint.sh"
# 64 hex characters, like a real one - spelled from bytes, so that nothing
# in the tree reads as a token to the release scan.
TOKEN = bytes(range(32)).hex()


def redaction():
    """The redaction as a function, built from the map block in entrypoint.sh."""
    text = ENTRYPOINT.read_text(encoding="utf-8")
    start = text.index("map $request_uri $redacted_uri {")
    block = text[start:text.index("\n}", start)]
    rules = []
    for m in re.finditer(r'"(~\*?)(\^.*)"\s+(\S+);', block):
        flags = re.IGNORECASE if m.group(1) == "~*" else 0
        rules.append((re.compile(m.group(2), flags), m.group(3)))
    if not rules:
        raise SystemExit("no rule found in the map block of entrypoint.sh")

    def apply(uri):
        for pattern, result in rules:
            hit = pattern.search(uri)
            if hit:
                return pattern.sub(lambda m: m.expand(result), uri, count=1)
        return uri

    return apply


LEAKS = [
    "/api/v1/{t}/emails",
    "/api/v1/{t}",
    "/api/v1/{t}/emails/42?limit=50",
    "/api/v1/{t}/attachments/7d0e8a6c-1b2f-4c3d-9e8f-0a1b2c3d4e5f",
    "/api/v1/{t}%2Femails",
    # The slash after the prefix, encoded: the API routes it all the same.
    "/api/v1%2F{t}/emails",
    "/api/v1%2f{t}%2Femails",
    "/api/v1/short/{t}/emails",
    "/api/v1/short/{t}",
    "/api/v1/short%2F{t}%2Femails",
    "//api/v1/{t}/emails",
    "/API/V1/{T}/emails",
    "/api/v1/{T}/emails",
]

READABLE = [
    "/",
    "/mailbox",
    "/admin/dashboard",
    "/api.html",
    "/api/v1/live",
    "/api/v1/addresses",
    "/api/v1/permanent-addresses/keys",
    "/api/v1/setup/status",
    "/api/v1/setup/verify",
    "/api/v1/admin/stats",
    "/api/v1/admin/addresses?page=2",
    "/api/v1/short/status",
    "/api/v1/short/domains?page=2",
    "/api/v1/short/addresses",
    "/_next/static/chunks/2a7b1c9d4e6f8a0b3c5d7e9f1a2b4c6d.js",
]


def main():
    redact = redaction()
    failed = False
    for template in LEAKS:
        uri = template.format(t=TOKEN, T=TOKEN.upper())
        logged = redact(uri)
        if TOKEN in logged.lower():
            print("LEAK  {}  is logged as  {}".format(uri, logged))
            failed = True
    for uri in READABLE:
        logged = redact(uri)
        if "<token>" in logged:
            print("HIDDEN  {}  is logged as  {}".format(uri, logged))
            failed = True
    if failed:
        return 1
    print("redaction: {} spellings of a token request are covered, {} paths stay readable"
          .format(len(LEAKS), len(READABLE)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
