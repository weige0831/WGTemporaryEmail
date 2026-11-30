"""Bound how many API requests are inside the application at once."""

import asyncio

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

# Watched continuously by probes and by the supervisor's idea of a healthy
# container; they must answer even while the service is saturated.
PASS_THROUGH = ('/api/v1/live', '/api/v1/health', '/api/v1/setup/status')

# anyio runs endpoint code on 40 threads per worker and hands the threads out
# first come, first served. Keep a margin for file responses and tasks that
# also take a thread.
THREADS_PER_WORKER = 40
MARGIN = 8


def inflight_limit(pool_capacity: int) -> int:
    """How many requests may be inside the application at once.

    Never more than the worker threads minus a margin, and never more than the
    pooled connections, so that a request inside always finds both when it
    needs them.
    """
    return max(4, min(THREADS_PER_WORKER - MARGIN, pool_capacity))


class InflightLimit:
    """Admit at most ``limit`` API requests at a time into the application.

    A request that uses the database takes a worker thread three times (to
    open its session, to run the endpoint, to serialise the response) and
    keeps its pooled connection from the second until its session is closed
    after the response. The threads are handed out first come, first served.

    Under a burst every thread was soon held by a request waiting for a
    connection, while every connection belonged to a request that had already
    been answered and was waiting for a thread to serialise its response.
    Nothing could move until the pool timeout took the waiting threads away,
    ten seconds later, failing those requests with a 500 each; with a long
    queue this repeated for minutes and uvicorn ended up replacing the worker.

    With fewer requests inside than threads, an answered request always finds
    a thread free, so its connection goes back to the pool at once. Requests
    beyond the limit wait here as a suspended task: no thread, no connection.
    """

    def __init__(self, app: ASGIApp, limit: int, wait_seconds: float = 10.0) -> None:
        self.app = app
        self.limit = limit
        self.wait_seconds = wait_seconds
        self._slots: asyncio.Semaphore | None = None

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        path = scope.get('path', '')
        if scope['type'] != 'http' or not path.startswith('/api/') or path in PASS_THROUGH:
            await self.app(scope, receive, send)
            return

        if self._slots is None:
            self._slots = asyncio.Semaphore(self.limit)
        try:
            async with asyncio.timeout(self.wait_seconds):
                await self._slots.acquire()
        except TimeoutError:
            await JSONResponse(
                status_code=503,
                content={'detail': 'Server is busy; retry shortly'},
                headers={'Retry-After': '1'},
            )(scope, receive, send)
            return

        try:
            await self.app(scope, receive, send)
        finally:
            self._slots.release()
