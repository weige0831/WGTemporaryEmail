"""Tests for the CPU-driven adaptive global admission controller."""

from app import adaptive


def test_classify_thresholds():
    assert adaptive.classify(10) == adaptive.NORMAL
    assert adaptive.classify(79.9) == adaptive.NORMAL
    assert adaptive.classify(80) == adaptive.ELEVATED
    assert adaptive.classify(84.9) == adaptive.ELEVATED
    assert adaptive.classify(85) == adaptive.HIGH
    assert adaptive.classify(89.9) == adaptive.HIGH
    assert adaptive.classify(90) == adaptive.CRITICAL
    # A different start threshold shifts all three stages.
    assert adaptive.classify(84.9, 85) == adaptive.NORMAL
    assert adaptive.classify(85, 85) == adaptive.ELEVATED
    assert adaptive.classify(90, 85) == adaptive.HIGH
    assert adaptive.classify(95, 85) == adaptive.CRITICAL


def test_normal_level_has_no_global_limit():
    gate = adaptive.AdaptiveLoadGate(min_dwell=0)
    gate.reset_for_tests()
    gate._apply_cpu(10)
    admissions = [gate.admit() for _ in range(500)]
    assert all(result is None for result in admissions)
    for _ in admissions:
        gate.release()
    assert gate.snapshot()['level'] == adaptive.NORMAL
    assert gate.snapshot()['policy']['rate_per_second'] == 0


def test_upward_transition_is_immediate_and_downward_has_hysteresis():
    gate = adaptive.AdaptiveLoadGate(min_dwell=0)
    gate.reset_for_tests()
    gate._apply_cpu(95)
    assert gate.snapshot()['level'] == adaptive.NORMAL
    gate._apply_cpu(95)
    assert gate.snapshot()['level'] == adaptive.CRITICAL

    # 84% is below critical but inside the recovery band; two samples stay
    # critical, the third consecutive sample drops to high.
    for _ in range(2):
        gate._apply_cpu(84)
    assert gate.snapshot()['level'] == adaptive.CRITICAL
    gate._apply_cpu(84)
    assert gate.snapshot()['level'] == adaptive.HIGH

    # At high, 80% is still the elevated band; it takes three samples to
    # recover there.
    for _ in range(2):
        gate._apply_cpu(80)
    assert gate.snapshot()['level'] == adaptive.HIGH
    gate._apply_cpu(80)
    assert gate.snapshot()['level'] == adaptive.ELEVATED

    # Crossing below the start threshold (80%) targets normal.
    for _ in range(2):
        gate._apply_cpu(79)
    assert gate.snapshot()['level'] == adaptive.ELEVATED
    gate._apply_cpu(79)
    assert gate.snapshot()['level'] == adaptive.NORMAL


def test_critical_first_request_uses_burst():
    gate = adaptive.AdaptiveLoadGate(min_dwell=0)
    gate.reset_for_tests()
    gate._apply_cpu(95)
    gate._apply_cpu(95)
    # A browser/API client arriving exactly at the threshold gets the configured
    # burst, not an immediate 429 before the bucket can fill.
    assert gate.admit() is None
    gate.release()


def test_snapshot_fields():
    gate = adaptive.AdaptiveLoadGate(min_dwell=0)
    gate.reset_for_tests()
    snapshot = gate.snapshot()
    assert snapshot['level'] == adaptive.NORMAL
    assert 'cpu_percent' in snapshot
    assert 'active_requests' in snapshot
    assert snapshot['enabled'] is True
    assert snapshot['start_cpu_percent'] == 80
    assert snapshot['policy']['max_active'] == 0


def test_dynamic_gate_can_be_disabled_live(monkeypatch):
    from app.config import settings

    monkeypatch.setattr(settings, 'ADAPTIVE_ENABLED', False)
    gate = adaptive.AdaptiveLoadGate(min_dwell=0)
    gate.reset_for_tests()
    gate._apply_cpu(95)
    gate._apply_cpu(95)
    snap = gate.snapshot()
    assert snap['enabled'] is False
    assert snap['level'] == adaptive.NORMAL
    assert snap['policy']['rate_per_second'] == 0
    # Disabled means no adaptive refusal even at critical-looking CPU.
    assert gate.admit() is None
    gate.release()


def test_start_threshold_is_live(monkeypatch):
    from app.config import settings

    monkeypatch.setattr(settings, 'ADAPTIVE_ENABLED', True)
    monkeypatch.setattr(settings, 'ADAPTIVE_START_CPU', 85)
    gate = adaptive.AdaptiveLoadGate(min_dwell=0)
    gate.reset_for_tests()
    gate._apply_cpu(84)
    assert gate.snapshot()['level'] == adaptive.NORMAL
    gate._apply_cpu(85)
    gate._apply_cpu(85)
    assert gate.snapshot()['level'] == adaptive.ELEVATED
    assert gate.snapshot()['start_cpu_percent'] == 85


def test_browser_user_agent_detection():
    assert adaptive.is_browser('Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36')
    assert adaptive.is_browser('Mozilla/5.0 (X11; Linux) Firefox/128.0')
    assert not adaptive.is_browser('python-requests/2.34.2')
    assert not adaptive.is_browser('')
    assert not adaptive.is_browser('-')
    assert not adaptive.is_browser('curl/8.5.0')


def test_browser_lane_has_reserved_policy():
    gate = adaptive.AdaptiveLoadGate(min_dwell=0)
    gate.reset_for_tests()
    gate._apply_cpu(95)
    gate._apply_cpu(95)
    snapshot = gate.snapshot()
    assert snapshot['level'] == adaptive.CRITICAL
    assert snapshot['browser_policy']['rate_per_second'] > snapshot['policy']['rate_per_second']
    assert snapshot['browser_policy']['max_active'] > snapshot['policy']['max_active']
