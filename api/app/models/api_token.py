"""Scoped API tokens used by external projects.

Unlike the single global integration.api_key in config.yaml, these tokens are
managed from the admin panel, can be revoked individually, carry only an
explicit set of create permissions, and never grant admin access.
"""

from datetime import datetime
import uuid

from sqlalchemy import Boolean, Column, DateTime, JSON, String

from app.database import Base
from app.types import GUID


class ApiToken(Base):
    __tablename__ = "api_tokens"

    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    # Human-readable project name shown in the panel.
    name = Column(String(100), nullable=False)
    # Only a SHA-256 hash is stored; the plaintext token is returned once on
    # creation and cannot be recovered later.
    token_hash = Column(String(64), unique=True, nullable=False, index=True)
    # First few characters, for identifying a token in the list.
    token_prefix = Column(String(16), nullable=False)
    # e.g. ["temp.create", "permanent.create"]. JSON keeps the model portable
    # between PostgreSQL and the SQLite test database.
    scopes = Column(JSON, nullable=False, default=list)
    enabled = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime, nullable=False, default=datetime.utcnow)
    last_used_at = Column(DateTime, nullable=True)

    def __repr__(self):
        return f"<ApiToken {self.name} {self.token_prefix}...>"
