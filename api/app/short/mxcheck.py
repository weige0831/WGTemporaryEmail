"""MX lookup and verdict for the short-domain pool.

Stricter than the check on the regular domain page ("at least one MX points
here"): a short domain is only served when *every* MX record points at this
server, because mail for a mailbox on it must not be able to go anywhere
else.

A lookup that gets no answer at all (timeout, SERVFAIL from every server) is
reported as an error rather than a wrong record: the caller then keeps the
domain's current state and tries again, so a resolver hiccup cannot switch
a working domain off.

``shortmail.mx_nameservers`` names the resolvers that are asked (IP
addresses); empty means the server's own. Each check is a cold lookup, so how
long a round over the pool takes is settled by how fast the resolver answers:
measured from one cloud host in China, the container's default path (the
Docker resolver, which falls back to a
public resolver abroad when the host has only a loopback resolver) answered 70-100 lookups a second with now and then a
tenth of them lost, and a public resolver in the country 170-200 without
one lost.
"""

import ipaddress
import logging
from dataclasses import dataclass, field
from typing import List, Optional, Tuple

import dns.resolver

from app.config import settings

logger = logging.getLogger(__name__)

LOOKUP_SECONDS = 5
ATTEMPTS = 2
MAX_NAMESERVERS = 3

OK = 'ok'
WRONG = 'wrong'
ERROR = 'error'

# The two answers that mean the domain can no longer receive mail here: it
# has no MX record, or it does not exist. Such an answer is counted; once
# shortmail.mx_gone_disable_after checks in a row gave one, the domain is
# disabled for good (app.short.worker). Any other answer - the records point
# here again, or they point somewhere else - starts the count over.
GONE_MESSAGES = frozenset({'no MX records', 'domain does not exist'})

# A malformed setting is reported once, not on every lookup that reads it.
_warned = {'nameservers': False}


@dataclass
class Verdict:
    kind: str                       # OK | WRONG | ERROR
    records: List[str] = field(default_factory=list)
    message: str = ''

    def gone(self) -> bool:
        """A wrong verdict that says the domain can no longer receive mail
        here (no MX record, or no such domain)."""
        return self.kind == WRONG and self.message in GONE_MESSAGES


def expected_host() -> str:
    """The MX host this server is known by (server.hostname)."""
    return (getattr(settings, 'HOSTNAME', '') or '').strip().lower().rstrip('.')


def validate_nameservers(value, strict: bool = False) -> List[str]:
    """``shortmail.mx_nameservers`` as it is used: up to three IP addresses.

    With ``strict`` (a save from the panel) anything else is a ValueError with
    the message the panel shows; from a hand-edited file the addresses that
    are not one are dropped instead, so the check keeps running on the rest,
    or on the server's own resolver.
    """
    items = value if isinstance(value, list) else []
    out = []
    for item in items:
        text = item.strip() if isinstance(item, str) else ''
        try:
            ipaddress.ip_address(text)
        except ValueError:
            text = ''
        if text and text not in out:
            out.append(text)
    if strict and (not isinstance(value, list) or len(value) > MAX_NAMESERVERS or len(out) != len(value)):
        raise ValueError(f'shortmail.mx_nameservers 必须是最多 {MAX_NAMESERVERS} 个 IP 地址的列表')
    if len(out) != len(items) and not _warned['nameservers']:
        _warned['nameservers'] = True
        logger.warning('shortmail.mx_nameservers has entries that are not IP addresses; they are ignored')
    return out[:MAX_NAMESERVERS]


def nameservers() -> List[str]:
    """The resolvers to ask; empty for the server's own."""
    return validate_nameservers(getattr(settings, 'SHORT_MX_NAMESERVERS', None))


def lookup_mx(domain: str) -> Verdict:
    """Look the domain's MX up and compare it with this server. Never raises."""
    expected = expected_host()
    if not expected:
        return Verdict(ERROR, [], 'server.hostname is not configured')

    last_error: Optional[Exception] = None
    resolvers = nameservers()
    for _ in range(ATTEMPTS):
        try:
            records, missing = _resolve(domain, resolvers)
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


def _resolve(domain: str, resolvers: Optional[List[str]] = None) -> Tuple[Optional[List[str]], Optional[str]]:
    """MX hosts of the domain, or (None, why there are none). Raises on no answer."""
    # A fresh resolver per call: it is used from several threads at once and
    # picks up a changed /etc/resolv.conf for free - and a changed setting.
    resolver = dns.resolver.Resolver()
    resolver.timeout = 2
    resolver.lifetime = LOOKUP_SECONDS
    if resolvers:
        resolver.nameservers = resolvers
    try:
        answers = resolver.resolve(domain, 'MX')
    except dns.resolver.NXDOMAIN:
        return None, 'domain does not exist'
    except dns.resolver.NoAnswer:
        return None, 'no MX records'
    # A null MX ("0 .") is a real answer that names no host.
    hosts = {str(answer.exchange).rstrip('.').lower() for answer in answers}
    return sorted(host for host in hosts if host), None
