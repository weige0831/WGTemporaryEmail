"""MX lookup and verdict for the short-domain pool.

Stricter than the check on the regular domain page ("at least one MX points
here"): a short domain is only served when *every* MX record points at this
server, because mail for a mailbox on it must not be able to go anywhere
else.

A lookup that gets no answer at all (timeout, SERVFAIL from every server) is
reported as an error rather than a wrong record: the caller then keeps the
domain's current state and tries again, so a resolver hiccup cannot switch
a working domain off.
"""

import logging
from dataclasses import dataclass, field
from typing import List, Optional, Tuple

import dns.resolver

from app.config import settings

logger = logging.getLogger(__name__)

LOOKUP_SECONDS = 5
ATTEMPTS = 2

OK = 'ok'
WRONG = 'wrong'
ERROR = 'error'


@dataclass
class Verdict:
    kind: str                       # OK | WRONG | ERROR
    records: List[str] = field(default_factory=list)
    message: str = ''


def expected_host() -> str:
    """The MX host this server is known by (server.hostname)."""
    return (getattr(settings, 'HOSTNAME', '') or '').strip().lower().rstrip('.')


def lookup_mx(domain: str) -> Verdict:
    """Look the domain's MX up and compare it with this server. Never raises."""
    expected = expected_host()
    if not expected:
        return Verdict(ERROR, [], 'server.hostname is not configured')

    last_error: Optional[Exception] = None
    for _ in range(ATTEMPTS):
        try:
            records, missing = _resolve(domain)
        except Exception as exc:  # timeout, SERVFAIL/REFUSED from every server, ...
            last_error = exc
            continue
        if missing:
            return Verdict(WRONG, [], missing)
        if records and all(record == expected for record in records):
            return Verdict(OK, records)
        if not records:
            return Verdict(WRONG, [], 'no MX records')
        return Verdict(WRONG, records, 'MX points to ' + ', '.join(records))

    return Verdict(ERROR, [], f'DNS lookup failed ({type(last_error).__name__})')


def _resolve(domain: str) -> Tuple[Optional[List[str]], Optional[str]]:
    """MX hosts of the domain, or (None, why there are none). Raises on no answer."""
    # A fresh resolver per call: it is used from several threads at once and
    # picks up a changed /etc/resolv.conf for free.
    resolver = dns.resolver.Resolver()
    resolver.timeout = 2
    resolver.lifetime = LOOKUP_SECONDS
    try:
        answers = resolver.resolve(domain, 'MX')
    except dns.resolver.NXDOMAIN:
        return None, 'domain does not exist'
    except dns.resolver.NoAnswer:
        return None, 'no MX records'
    # A null MX ("0 .") is a real answer that names no host.
    hosts = {str(answer.exchange).rstrip('.').lower() for answer in answers}
    return sorted(host for host in hosts if host), None
