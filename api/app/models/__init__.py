"""Models package"""

from app.models.address import Address
from app.models.email import Email, EmailRecipient, Attachment
from app.models.stats import StatsDaily

__all__ = ["Address", "Email", "EmailRecipient", "Attachment", "StatsDaily"]
