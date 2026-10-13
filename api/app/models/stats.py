"""Daily counters behind the statistics panel.

Cleanup deletes addresses and emails, so the live tables cannot answer
"how many were created/received last month" - the rows are gone. These counters
are incremented as the events happen (the API on creation and cleanup, the MX
on delivery) and survive the rows they describe.
"""

from sqlalchemy import BigInteger, Column, Date, Integer

from app.database import Base


class StatsDaily(Base):
    __tablename__ = 'stats_daily'

    # UTC day the counters belong to (the whole app stores naive UTC).
    day = Column(Date, primary_key=True)

    # Creation: temporary addresses vs permanent mailboxes
    addresses_created = Column(Integer, nullable=False, default=0)
    permanent_created = Column(Integer, nullable=False, default=0)

    # Deliveries: every stored message, and those that reached a permanent
    # mailbox (a message may be counted in both, hence two columns).
    emails_received = Column(Integer, nullable=False, default=0)
    permanent_emails_received = Column(Integer, nullable=False, default=0)
    bytes_received = Column(BigInteger, nullable=False, default=0)

    # What cleanup removed that day
    addresses_deleted = Column(Integer, nullable=False, default=0)
    emails_purged = Column(Integer, nullable=False, default=0)

    def __repr__(self):
        return f'<StatsDaily {self.day}>'
