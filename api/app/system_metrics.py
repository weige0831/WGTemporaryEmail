"""Host and service usage for the admin overview.

The API container can read host CPU/memory/load and its own process stats
without Docker privileges. It deliberately does not mount the Docker socket;
per-container CPU/memory would otherwise turn the API into a host-root
capability. Database size/connection metrics are queried directly; application data comes from the existing stats overview cache.
"""

from __future__ import annotations

import os
import threading
import time
from typing import Optional

from sqlalchemy import text

from app import adaptive

_START = time.monotonic()
_PROC_LOCK = threading.Lock()
_LAST_PROC_CPU: Optional[tuple] = None
_DB_LOCK = threading.Lock()
_DB_CACHE: Optional[tuple] = None
_DB_CACHE_TTL = 5.0


def _read_meminfo() -> dict:
    info = {}
    try:
        with open('/proc/meminfo', 'r', encoding='ascii') as f:
            for line in f:
                key, _, rest = line.partition(':')
                if not rest:
                    continue
                value = rest.strip().split()[0]
                try:
                    info[key] = int(value) * 1024
                except ValueError:
                    continue
    except OSError:
        pass
    return info


def _read_uptime() -> int:
    try:
        with open('/proc/uptime', 'r', encoding='ascii') as f:
            return int(float(f.read().split()[0]))
    except (OSError, ValueError):
        return 0


def _read_proc_cpu() -> Optional[float]:
    """Current API process CPU percentage from /proc/self/stat."""
    global _LAST_PROC_CPU
    try:
        with open('/proc/self/stat', 'r', encoding='ascii') as f:
            raw = f.read()
        fields = raw[raw.rfind(')') + 2:].split()
        # fields[0] is state (stat field 3); utime/stime are fields 14/15.
        ticks = int(fields[11]) + int(fields[12])
    except (OSError, ValueError, IndexError):
        return None
    now = time.monotonic()
    with _PROC_LOCK:
        previous = _LAST_PROC_CPU
        _LAST_PROC_CPU = (ticks, now)
    if previous is None:
        return None
    old_ticks, old_time = previous
    elapsed = now - old_time
    if elapsed <= 0:
        return None
    hz = os.sysconf('SC_CLK_TCK') if hasattr(os, 'sysconf') else 100
    return max(0.0, min(100.0, 100.0 * (ticks - old_ticks) / hz / elapsed))


def _read_self_status() -> dict:
    values = {}
    try:
        with open('/proc/self/status', 'r', encoding='ascii') as f:
            for line in f:
                key, _, rest = line.partition(':')
                if key in ('VmRSS', 'Threads', 'VmSize'):
                    values[key] = rest.strip()
    except OSError:
        pass
    rss = values.get('VmRSS', '').split()
    vm = values.get('VmSize', '').split()
    threads = values.get('Threads', '').split()
    return {
        'rss_bytes': int(rss[0]) * 1024 if rss and rss[0].isdigit() else None,
        'virtual_bytes': int(vm[0]) * 1024 if vm and vm[0].isdigit() else None,
        'threads': int(threads[0]) if threads and threads[0].isdigit() else None,
    }


def _db_metrics(db) -> dict:
    """Database size/connection state, cached briefly.

    SQLite is used by the test suite; PostgreSQL-specific functions are skipped
    there so the admin overview remains usable on both backends.
    """
    global _DB_CACHE
    now = time.monotonic()
    if _DB_CACHE is not None and now - _DB_CACHE[0] < _DB_CACHE_TTL:
        return dict(_DB_CACHE[1])

    result = {
        'size_bytes': None,
        'connections': None,
        'active_connections': None,
    }
    try:
        dialect = db.get_bind().dialect.name
        if dialect == 'postgresql':
            size = db.execute(text('SELECT pg_database_size(current_database())')).scalar()
            conns = db.execute(text(
                "SELECT count(*), count(*) FILTER (WHERE state = 'active') "
                'FROM pg_stat_activity WHERE datname = current_database()'
            )).one()
            result['size_bytes'] = int(size or 0)
            result['connections'] = int(conns[0] or 0)
            result['active_connections'] = int(conns[1] or 0)
    except Exception:
        # Usage reporting must never break the admin page.
        pass
    with _DB_LOCK:
        _DB_CACHE = (now, dict(result))
    return result


def snapshot(db) -> dict:
    mem = _read_meminfo()
    mem_total = mem.get('MemTotal', 0)
    mem_available = mem.get('MemAvailable', 0)
    mem_used = max(0, mem_total - mem_available)
    swap_total = mem.get('SwapTotal', 0)
    swap_free = mem.get('SwapFree', 0)
    swap_used = max(0, swap_total - swap_free)

    try:
        disk = os.statvfs('/')
        disk_total = disk.f_blocks * disk.f_frsize
        disk_free = disk.f_bavail * disk.f_frsize
        disk_used = max(0, disk_total - disk_free)
    except OSError:
        disk_total = disk_free = disk_used = 0

    try:
        load1, load5, load15 = os.getloadavg()
    except (OSError, AttributeError):
        load1 = load5 = load15 = 0.0

    adaptive_state = adaptive.gate.snapshot()
    self_status = _read_self_status()
    proc_cpu = _read_proc_cpu()

    return {
        'server': {
            'cpu_percent': adaptive_state['cpu_percent'],
            'cpu_count': os.cpu_count() or 1,
            'load1': round(load1, 2),
            'load5': round(load5, 2),
            'load15': round(load15, 2),
            'uptime_seconds': _read_uptime(),
            'memory': {
                'total_bytes': mem_total,
                'used_bytes': mem_used,
                'available_bytes': mem_available,
                'percent': round(mem_used / mem_total * 100, 1) if mem_total else 0.0,
                'swap_total_bytes': swap_total,
                'swap_used_bytes': swap_used,
                'swap_percent': round(swap_used / swap_total * 100, 1) if swap_total else 0.0,
            },
            'disk': {
                'total_bytes': disk_total,
                'used_bytes': disk_used,
                'free_bytes': disk_free,
                'percent': round(disk_used / disk_total * 100, 1) if disk_total else 0.0,
            },
        },
        'adaptive': adaptive_state,
        'service': {
            'api': {
                'pid': os.getpid(),
                'cpu_percent': proc_cpu,
                'rss_bytes': self_status['rss_bytes'],
                'virtual_bytes': self_status['virtual_bytes'],
                'threads': self_status['threads'],
                'uptime_seconds': int(time.monotonic() - _START),
            },
            'database': _db_metrics(db),
        },
    }
