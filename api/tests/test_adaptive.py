"""Tests for the CPU-driven adaptive global admission controller."""

from app import adaptive


def test_classify_thresholds():
    assert adaptive.classify(10) == adaptive.NORMAL
    assert adaptive.classify(65) == adaptive.ELEVATED
    assert adaptive.classify(79.9) == adaptive.ELEVATED
    assert adaptive.classify(80) == adaptive.HIGH
    assert adaptive.classify(89.9) == adaptive.HIGH
    assert adaptive.classify(90) == adaptive.CRITICAL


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

    # At high, 70% is elevated; it takes three samples to recover.
    for _ in range(2):
        gate._apply_cpu(70)
    assert gate.snapshot()['level'] == adaptive.HIGH
    gate._apply_cpu(70)
    assert gate.snapshot()['level'] == adaptive.ELEVATED


def test_critical_rate_and_concurrency_are_strict():
    gate = adaptive.AdaptiveLoadGate(min_dwell=0)
    gate.reset_for_tests()
    gate._apply_cpu(95)
    gate._apply_cpu(95)
    # A fresh bucket has no tokens; the first request must be shed.
    assert gate.admit() is not None


def test_snapshot_fields():
    gate = adaptive.AdaptiveLoadGate(min_dwell=0)
    gate.reset_for_tests()
    snapshot = gate.snapshot()
    assert snapshot['level'] == adaptive.NORMAL
    assert 'cpu_percent' in snapshot
    assert 'active_requests' in snapshot
    assert snapshot['policy']['max_active'] == 0
