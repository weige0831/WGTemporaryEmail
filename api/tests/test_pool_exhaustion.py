"""An exhausted connection pool is a retryable 503, not a 500 with a traceback.

Under load each unhandled pool timeout printed a full traceback, and the
printing alone kept the workers busy and drove the log to a megabyte a
second.
"""
import logging
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.exc import TimeoutError as PoolTimeout
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import QueuePool

import app.database
from app.config import settings
from app.database import Base
from app.main import app as service
from app.main import pool_exhausted_handler


@pytest.fixture
def one_connection(tmp_path, monkeypatch):
    """The service's own get_db, bound to a pool that holds one connection."""
    engine = create_engine(
        'sqlite:///%s/db.sqlite' % tmp_path,
        connect_args={'check_same_thread': False},
        poolclass=QueuePool, pool_size=1, max_overflow=0, pool_timeout=0.2)
    Base.metadata.create_all(bind=engine)
    monkeypatch.setattr(app.database, 'SessionLocal', sessionmaker(bind=engine, autoflush=False, autocommit=False))
    yield engine
    engine.dispose()


def admin_headers():
    return {'Authorization': 'Bearer %s' % settings.ADMIN_TOKEN}


def test_a_request_through_the_service_leaves_no_connection_out(one_connection):
    with TestClient(service) as client:
        response = client.get('/api/v1/admin/stats', headers=admin_headers())
    assert response.status_code == 200
    assert one_connection.pool.checkedout() == 0


def test_an_exhausted_pool_answers_503_through_the_service(one_connection):
    held = one_connection.connect()  # the only connection there is
    try:
        with TestClient(service) as client:
            begin = time.monotonic()
            response = client.get('/api/v1/admin/stats', headers=admin_headers())
            elapsed = time.monotonic() - begin
    finally:
        held.close()
    assert response.status_code == 503
    assert response.headers['retry-after'] == '1'
    assert response.json() == {'detail': 'Database is busy; retry shortly'}
    assert elapsed < 5


def test_the_pool_timeout_is_registered_on_the_service():
    assert PoolTimeout in service.exception_handlers


def test_the_503_is_logged_as_one_line_without_a_traceback(caplog):
    app = FastAPI()
    app.add_exception_handler(PoolTimeout, pool_exhausted_handler)

    @app.get('/api/v1/short/addresses')
    def busy():
        raise PoolTimeout('QueuePool limit of size 18 overflow 18 reached, connection timed out, timeout 10.00')

    with TestClient(app) as client:
        with caplog.at_level(logging.WARNING, logger='app.main'):
            response = client.get('/api/v1/short/addresses')

    assert response.status_code == 503
    assert 'QueuePool' not in response.text
    records = [record for record in caplog.records if 'pool exhausted' in record.getMessage()]
    assert len(records) == 1
    assert records[0].exc_info is None
    assert 'GET /api/v1/short/addresses' in records[0].getMessage()
