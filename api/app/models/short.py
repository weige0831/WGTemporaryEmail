"""Models for the short-domain temp mail module.

Deliberately separate from Address/Email: the module has its own domains,
mailboxes and mail, and none of the temp/permanent mailbox code reads or
writes these tables (see db/migrations/009_short_domains.sql).
"""

import uuid
from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    LargeBinary,
    SmallInteger,
    String,
    Text,
)

from app.database import Base
from app.types import GUID


class ShortDomain(Base):
    """A domain of the short-domain pool.

    A domain takes part in the creation queue only while ``enabled`` and
    ``mx_ok`` (the verdict of the automatic MX check) are both true. The check
    switches a domain off when its MX records stop pointing here and back on
    once they do again; it marks the domains it switched off with
    ``auto_disabled``, so a domain the operator switched off (no mark) is
    never checked and never switched back on by the checker.

    A domain the check keeps finding gone (no MX record, or no such domain)
    is switched off for good once ``gone_streak`` reaches
    ``shortmail.mx_gone_disable_after``: it then is a domain like one the
    operator switched off - not checked, counted as disabled, switched on
    again only by hand - with ``retired_at`` saying when that happened.
    """

    __tablename__ = "short_domains"

    id = Column(Integer, primary_key=True, autoincrement=True)
    domain = Column(String(253), unique=True, nullable=False)
    enabled = Column(Boolean, nullable=False, default=True)
    # Set while the automatic MX check keeps the domain switched off.
    auto_disabled = Column(Boolean, nullable=False, default=False)
    mx_ok = Column(Boolean, nullable=False, default=False)
    # MX hosts seen at the last answered check, for the panel.
    mx_records = Column(Text, nullable=False, default='')
    # Why the last check failed (wrong MX) or could not answer (resolver error).
    check_error = Column(String(255), nullable=False, default='')
    # Time of the last check that returned a real answer.
    checked_at = Column(DateTime, nullable=True)
    next_check_at = Column(DateTime, nullable=False, default=datetime.utcnow)
    # How many checks in a row found no MX record or no such domain. A check
    # that got another answer (the records point here, or somewhere else)
    # starts it at zero; one that got no answer leaves it as it is.
    gone_streak = Column(SmallInteger, nullable=False, default=0)
    # When the check disabled the domain for good (None while it did not);
    # cleared when the operator switches the domain on.
    retired_at = Column(DateTime, nullable=True)
    # Creation quota: take_count takes happened in natural minute take_minute
    # (epoch / 60). The quota resets by itself when the minute changes.
    take_minute = Column(BigInteger, nullable=False, default=0)
    take_count = Column(SmallInteger, nullable=False, default=0)
    taken_total = Column(Integer, nullable=False, default=0)
    # Least-recently-taken order for the queue.
    last_taken_at = Column(DateTime, nullable=False, default=datetime.utcnow)
    created_at = Column(DateTime, nullable=False, default=datetime.utcnow)
    # The category of shortmail.categories the name is filed under, and the
    # suffix of it that the name ends with; '' for a domain in no category.
    # Written by app.short.categories, from the rule and the list, so that
    # counting, filtering and picking by category is an index look-up on a
    # pool of any size (migration 011).
    category = Column(String(40), nullable=False, default='')
    suffix = Column(String(63), nullable=False, default='')

    def is_ready(self) -> bool:
        """Whether the creation queue may hand this domain out right now."""
        return bool(self.enabled and self.mx_ok)

    def status(self) -> str:
        """ready | pending | mx_failed | disabled (see STATUS_* in app.short.domains).

        A domain the check switched off counts as mx_failed whatever else is
        stored with it: that is what the operator needs to see."""
        if self.auto_disabled:
            return 'mx_failed'
        if not self.enabled:
            return 'disabled'
        if self.mx_ok:
            return 'ready'
        return 'pending' if self.checked_at is None else 'mx_failed'

    def __repr__(self):
        return f"<ShortDomain {self.domain}>"


class ShortAddress(Base):
    """A mailbox created on a short domain by the queue."""

    __tablename__ = "short_addresses"

    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    domain_id = Column(Integer, ForeignKey("short_domains.id", ondelete="CASCADE"), nullable=False, index=True)
    email = Column(String(255), unique=True, nullable=False)
    domain = Column(String(253), nullable=False)
    token = Column(String(64), unique=True, nullable=False)
    created_at = Column(DateTime, nullable=False, default=datetime.utcnow)
    expires_at = Column(DateTime, nullable=False, index=True)

    def is_expired(self) -> bool:
        return datetime.utcnow() > self.expires_at

    def __repr__(self):
        return f"<ShortAddress {self.email}>"


class ShortEmail(Base):
    """A message delivered to a short-domain mailbox (one row per recipient)."""

    __tablename__ = "short_emails"

    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    address_id = Column(GUID, ForeignKey("short_addresses.id", ondelete="CASCADE"), nullable=False, index=True)
    message_id = Column(String(255))
    subject = Column(Text)
    from_address = Column(String(255), nullable=False)
    to_address = Column(String(255), nullable=False)
    raw_headers = Column(Text, nullable=False)
    body_plain = Column(Text)
    body_html = Column(Text)
    raw_message = Column(LargeBinary, nullable=False)
    size_bytes = Column(BigInteger, nullable=False, default=0)

    # Validation results
    dkim_valid = Column(Boolean, nullable=True)  # nullable - true/false if checked, NULL if not
    spf_result = Column(String(20))
    dmarc_result = Column(String(20))

    has_attachments = Column(Boolean, default=False)
    is_read = Column(Boolean, nullable=False, default=False)
    read_at = Column(DateTime, nullable=True)
    received_at = Column(DateTime, nullable=False, default=datetime.utcnow, index=True)

    def __repr__(self):
        return f"<ShortEmail {self.message_id}>"


class ShortAttachment(Base):
    """An attachment of a short-domain email."""

    __tablename__ = "short_attachments"

    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    email_id = Column(GUID, ForeignKey("short_emails.id", ondelete="CASCADE"), nullable=False, index=True)
    filename = Column(String(255), nullable=False)
    content_type = Column(String(127), nullable=False)
    size_bytes = Column(BigInteger, nullable=False)
    data = Column(LargeBinary, nullable=False)
    created_at = Column(DateTime, nullable=False, default=datetime.utcnow)

    def __repr__(self):
        return f"<ShortAttachment {self.filename}>"
