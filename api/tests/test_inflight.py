"""The in-flight limit: a bounded number of API requests inside at once.

Without it a burst deadlocked the worker: all 40 threads were held by
requests waiting for a pooled connection while every connection belonged to
an answered request waiting for a thread. These tests pin the properties
that rule that out.
"""
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import app.main
from app.config import settings
from app.inflight import InflightLimit, inflight_limit
from app.maintenance import MaintenanceMode


def build(sleep, **options):
    """An app whose only work is a sleep inside a worker thread."""
    app = FastAPI()
    app.add_middleware(InflightLimit, **options)
    state = {'inside': 0, 'peak': 0}

    @app.get('/api/v1/slow')
    def slow():
        state['inside'] += 1
        state['peak'] = max(state['peak'], state['inside'])
        time.sleep(sleep)
        state['inside'] -= 1
        return {'ok': True}

    @app.get('/api/v1/live')
    async def live():
        return {'status': 'alive'}

    @app.get('/page')
    def page():
        return {'ok': True}

    return app, state


def concurrently(client, path, count):
    with ThreadPoolExecutor(max_workers=count) as pool:
        return list(pool.map(lambda _: client.get(path), range(count)))


def test_no_more_requests_inside_than_the_limit():
    app, state = build(0.2, limit=3)
    with TestClient(app) as client:
        responses = concurrently(client, '/api/v1/slow', 12)
    assert [response.status_code for response in responses] == [200] * 12
    assert state['peak'] == 3


def test_requests_that_cannot_get_in_soon_are_asked_to_retry():
    app, _ = build(0.8, limit=1, wait_seconds=0.2)
    with TestClient(app) as client:
        responses = concurrently(client, '/api/v1/slow', 4)
    statuses = sorted(response.status_code for response in responses)
    assert statuses == [200, 503, 503, 503]
    for response in responses:
        if response.status_code == 503:
            assert response.headers['retry-after'] == '1'
            assert response.json() == {'detail': 'Server is busy; retry shortly'}


def test_probes_and_pages_are_not_held_behind_the_queue():
    app, _ = build(0.8, limit=1, wait_seconds=2)
    with TestClient(app) as client:
        with ThreadPoolExecutor(max_workers=4) as pool:
            busy = [pool.submit(client.get, '/api/v1/slow') for _ in range(4)]
            time.sleep(0.2)
            begin = time.monotonic()
            live = client.get('/api/v1/live')
            page = client.get('/page')
            elapsed = time.monotonic() - begin
            for task in busy:
                task.result()
    assert live.status_code == 200 and page.status_code == 200
    assert elapsed < 0.4


def test_the_limit_never_reaches_the_thread_or_the_connection_count():
    assert inflight_limit(36) == 32
    assert inflight_limit(30) == 30
    assert inflight_limit(15) == 15
    assert inflight_limit(2) == 4


def test_the_service_wears_the_limit_outside_every_other_middleware():
    # add_middleware puts each layer in front: the first entry is the outermost.
    # The one layer in front of the limit is the maintenance switch: pure ASGI,
    # it answers a closed site at once and builds nothing a held request would carry.
    stack = app.main.app.user_middleware
    assert stack[0].cls is MaintenanceMode
    limit, innermost = stack[1], stack[-1]
    assert limit.cls is InflightLimit
    assert limit.kwargs['limit'] == inflight_limit(settings.DB_POOL_SIZE + settings.DB_MAX_OVERFLOW)
    assert len(stack) > 2 and innermost.cls is not InflightLimit


@pytest.mark.parametrize('pool_size, overflow', [(5, 10), (18, 18), (1, 0)])
def test_limit_follows_the_pool_configuration(monkeypatch, pool_size, overflow):
    monkeypatch.setattr(settings, 'DB_POOL_SIZE', pool_size)
    monkeypatch.setattr(settings, 'DB_MAX_OVERFLOW', overflow)
    assert inflight_limit(settings.DB_POOL_SIZE + settings.DB_MAX_OVERFLOW) == max(4, min(32, pool_size + overflow))
