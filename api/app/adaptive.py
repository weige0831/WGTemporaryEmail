"""Load-aware global admission control.

The per-IP limits protect against one abusive client; this module protects the
whole server from a distributed burst. It samples host CPU utilisation (the
container sees the host /proc/stat) and progressively enables a global
rate/concurrency budget:

    normal   (<65%)   no global global limit
    elevated (65-80%)50 req/s, 80 in flight
    high     (80-90%)15 req/s, 30 in flight
    critical (>=90%) 2 req/s, 8 in flight

Upward transitions are immediate. Downward transitions need three consecutive
samples and use lower thresholds (60/75/85) to avoid flapping. The middleware
is intentionally outside the per-IP rate limiter so a healthy server behaves
exactly as before.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from dataclasses import dataclass
from typing import Optional

logger = logging.getLogger(__name__)

NORMAL = 'normal'
ELEVATED = 'elevated'
HIGH = 'high'
CRITICAL = 'critical'
_ORDER = {NORMAL: 0, ELEVATED: 1, HIGH: 2, CRITICAL: 3}


@dataclass(frozen=True)
class Policy:
    name: str
    rate_per_second: float  # 0 = no global rate limit
    burst: int
    max_active: int         # 0 = no global concurrency limit


# Batch/script clients get the strict lane.
POLICIES = {
    NORMAL: Policy(NORMAL, 0.0, 0, 0),
    ELEVATED: Policy(ELEVATED, 50.0, 100, 80),
    HIGH: Policy(HIGH, 15.0, 30, 30),
    CRITICAL: Policy(CRITICAL, 2.0, 5, 8),
}

# Browser traffic gets a reserved, much larger lane so a batch job cannot make
# the web UI unusable. It is still bounded to protect the two-core host.
BROWSER_POLICIES = {
    NORMAL: Policy(NORMAL, 0.0, 0, 0),
    ELEVATED: Policy(ELEVATED, 100.0, 200, 100),
    HIGH: Policy(HIGH, 40.0, 80, 40),
    CRITICAL: Policy(CRITICAL, 15.0, 30, 20),
}

_BROWSER_MARKERS = ('mozilla/', 'chrome/', 'safari/', 'firefox/', 'edg/', 'opr/')


def is_browser(user_agent: str) -> bool:
    ua = (user_agent or '').lower()
    return bool(ua) and any(marker in ua for marker in _BROWSER_MARKERS)


def classify(cpu_percent: float) -> str:
    """Raw CPU classification, without hysteresis."""
    if cpu_percent >= 90.0:
        return CRITICAL
    if cpu_percent >= 80.0:
        return HIGH
    if cpu_percent >= 65.0:
        return ELEVATED
    return NORMAL


def _down_target(cpu_percent: float) -> str:
    """Lower band used while recovering to prevent threshold flapping."""
    if cpu_percent >= 85.0:
        return CRITICAL
    if cpu_percent >= 75.0:
        return HIGH
    if cpu_percent >= 60.0:
        return ELEVATED
    return NORMAL


class _TokenBucket:
    def __init__(self) -> None:
        self._tokens = 0.0
        self._last = time.monotonic()
        self._initialized = False
        self._lock = threading.Lock()

    def take(self, rate: float, burst: int) -> bool:
        if rate <= 0:
            return True
        now = time.monotonic()
        with self._lock:
            if not self._initialized:
                # Start with a full burst: a browser opening a mailbox at the
                # moment a batch load pushes the server into critical must not
                # get an immediate 429 before the bucket has had time to fill.
                self._tokens = float(burst)
                self._initialized = True
            else:
                self._tokens = min(float(burst), self._tokens + (now - self._last) * rate)
            self._last = now
            if self._tokens < 1.0:
                return False
            self._tokens -= 1.0
            return True

    def reset(self) -> None:
        with self._lock:
            self._tokens = 0.0
            self._initialized = False
            self._last = time.monotonic()


class AdaptiveLoadGate:
    """Samples host CPU and decides whether a gated API request may proceed."""

    def __init__(self, interval: float = 1.0, min_dwell: float = 10.0) -> None:
        self.interval = interval
        self._min_dwell = min_dwell
        self._state_lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._cpu = 0.0
        self._load1 = 0.0
        self._level = NORMAL
        self._pending_level = NORMAL
        self._pending_count = 0
        self._active = 0
        self._active_browser = 0
        self._bucket = _TokenBucket()
        self._browser_bucket = _TokenBucket()
        self._last_total: Optional[int] = None
        self._last_idle: Optional[int] = None
        # One-second CPU readings are noisy on a 2-core host. Keep a short
        # average for display, but require consecutive samples and a minimum
        # dwell time before changing the active level.
        self._samples: list[float] = []
        self._window = 5
        self._last_change = 0.0

    # ---- sampling -----------------------------------------------------
    @staticmethod
    def _read_proc_stat() -> Optional[tuple]:
        try:
            with open('/proc/stat', 'r', encoding='ascii') as f:
                line = f.readline()
        except OSError:
            return None
        parts = line.split()
        if not parts or parts[0] != 'cpu' or len(parts) < 5:
            return None
        try:
            values = [int(v) for v in parts[1:]]
        except ValueError:
            return None
        # idle + iowait count as not busy
        idle = values[3] + (values[4] if len(values) > 4 else 0)
        return sum(values), idle

    def _sample_cpu(self) -> Optional[float]:
        sample = self._read_proc_stat()
        if sample is not None:
            total, idle = sample
            if self._last_total is not None and total > self._last_total:
                dt = total - self._last_total
                di = idle - (self._last_idle or 0)
                self._last_total, self._last_idle = total, idle
                return max(0.0, min(100.0, 100.0 * (dt - di) / dt))
            self._last_total, self._last_idle = total, idle
        # /proc/stat should always exist in the container; load average is the
        # fallback when it does not.
        try:
            load1 = os.getloadavg()[0]
            cores = os.cpu_count() or 1
            return max(0.0, min(100.0, load1 / cores * 100.0))
        except (OSError, AttributeError):
            return None

    @staticmethod
    def _read_load1() -> float:
        try:
            return float(os.getloadavg()[0])
        except (OSError, AttributeError):
            return 0.0

    def _apply_cpu(self, cpu: float) -> None:
        with self._state_lock:
            self._cpu = cpu
            proposed = classify(cpu)
            current_rank = _ORDER[self._level]
            proposed_rank = _ORDER[proposed]
            if proposed_rank > current_rank:
                target = proposed
                needed = 2  # two 3-second averages above a threshold
            elif proposed_rank < current_rank:
                # Require a lower band and more confirmation before recovering.
                target = _down_target(cpu)
                needed = 3
            else:
                self._pending_level = self._level
                self._pending_count = 0
                return

            if target == self._level:
                self._pending_count = 0
                return
            if target == self._pending_level:
                self._pending_count += 1
            else:
                self._pending_level = target
                self._pending_count = 1
            if self._pending_count >= needed:
                now = time.monotonic()
                # A minimum dwell time prevents a noisy 2-core host from
                # oscillating between normal and critical every few seconds.
                if self._min_dwell <= 0 or now - self._last_change >= self._min_dwell:
                    self._level = target
                    self._last_change = now
                    self._pending_count = 0
                    logger.warning('Adaptive load level -> %s (CPU %.1f%%)', target, cpu)

    def sample_now(self) -> None:
        cpu = self._sample_cpu()
        if cpu is None:
            self._load1 = self._read_load1()
            return
        with self._state_lock:
            self._samples.append(cpu)
            if len(self._samples) > self._window:
                del self._samples[:-self._window]
            # Display the short average, but evaluate the live sample so a
            # sustained >90% load is acted on within two seconds instead of
            # waiting for a long averaging window.
            self._cpu = sum(self._samples) / len(self._samples)
        self._apply_cpu(cpu)
        self._load1 = self._read_load1()

    def _loop(self) -> None:
        while not self._stop.wait(self.interval):
            try:
                self.sample_now()
            except Exception as exc:  # never kill the guard thread
                logger.warning('Adaptive load sampler error: %s', exc)

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self.sample_now()
        self._thread = threading.Thread(target=self._loop, name='adaptive-load',
                                        daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    # ---- admission ----------------------------------------------------
    def admit(self, browser: bool = False) -> Optional[tuple]:
        """Return (status_code, retry_after_seconds) when a request is refused."""
        with self._state_lock:
            policy = (BROWSER_POLICIES if browser else POLICIES)[self._level]
            active = self._active_browser if browser else self._active
            if policy.max_active and active >= policy.max_active:
                return 503, 2
            # The token bucket has its own lock; take it after releasing the
            # state lock so sampling never waits behind a burst.
        bucket = self._browser_bucket if browser else self._bucket
        if policy.rate_per_second > 0 and not bucket.take(
                policy.rate_per_second, policy.burst):
            return 429, 1
        with self._state_lock:
            # Re-check after the bucket wait: another thread may have filled
            # the concurrency budget in the meantime.
            policy = (BROWSER_POLICIES if browser else POLICIES)[self._level]
            if browser:
                if policy.max_active and self._active_browser >= policy.max_active:
                    return 503, 2
                self._active_browser += 1
            else:
                if policy.max_active and self._active >= policy.max_active:
                    return 503, 2
                self._active += 1
        return None

    def release(self, browser: bool = False) -> None:
        with self._state_lock:
            if browser:
                if self._active_browser > 0:
                    self._active_browser -= 1
            elif self._active > 0:
                self._active -= 1

    def snapshot(self) -> dict:
        with self._state_lock:
            policy = POLICIES[self._level]
            browser_policy = BROWSER_POLICIES[self._level]
            return {
                'cpu_percent': round(self._cpu, 1),
                'load1': round(self._load1, 2),
                'level': self._level,
                'active_requests': self._active + self._active_browser,
                'active_browser': self._active_browser,
                'active_other': self._active,
                'policy': {
                    'rate_per_second': policy.rate_per_second,
                    'burst': policy.burst,
                    'max_active': policy.max_active,
                },
                'browser_policy': {
                    'rate_per_second': browser_policy.rate_per_second,
                    'burst': browser_policy.burst,
                    'max_active': browser_policy.max_active,
                },
            }

    def reset_for_tests(self) -> None:
        with self._state_lock:
            self._level = NORMAL
            self._pending_level = NORMAL
            self._pending_count = 0
            self._cpu = 0.0
            self._load1 = 0.0
            self._active = 0
            self._active_browser = 0
            self._samples.clear()
            self._last_change = 0.0
        self._bucket.reset()
        self._browser_bucket.reset()


gate = AdaptiveLoadGate()
