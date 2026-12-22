"""The round runner waits for a condition, not for a fixed time. No network, no Holochain."""
import io
import urllib.error

import pytest

import ai_validator


@pytest.fixture
def clock(monkeypatch):
    """Fake time: sleep() advances it, and every sleep is recorded."""
    state = {'now': 0.0, 'sleeps': []}

    def sleep(s):
        state['sleeps'].append(s)
        state['now'] += s
    monkeypatch.setattr(ai_validator.time, 'sleep', sleep)
    monkeypatch.setattr(ai_validator.time, 'monotonic', lambda: state['now'])
    return state


def _answers(monkeypatch, values):
    it = iter(values)
    monkeypatch.setattr(ai_validator, '_node_progress', lambda *a: next(it))


def test_returns_at_once_when_already_visible(monkeypatch, clock):
    _answers(monkeypatch, [3])
    assert ai_validator._wait_until_seen('u', 'commitments', 3, 'h', old_pause=30) is True
    assert clock['sleeps'] == []


def test_keeps_asking_until_enough_are_visible(monkeypatch, clock):
    _answers(monkeypatch, [0, 1, 2])
    assert ai_validator._wait_until_seen('u', 'commitments', 2, 'h', old_pause=30) is True
    assert clock['sleeps'] == [1.0, 1.0]


def test_old_node_image_keeps_the_old_fixed_pause(monkeypatch, clock):
    _answers(monkeypatch, [None])
    assert ai_validator._wait_until_seen('u', 'commitments', 2, 'h', old_pause=30) is False
    assert clock['sleeps'] == [30]


def test_gives_up_after_max_wait_and_says_so(monkeypatch, clock, capsys):
    monkeypatch.setattr(ai_validator, '_node_progress', lambda *a: 1)
    assert ai_validator._wait_until_seen('u', 'commitments', 2, 'h', old_pause=30, max_wait=5) is False
    assert clock['now'] == 5
    assert 'WARNING: u sees 1 of 2 commitments' in capsys.readouterr().out


@pytest.mark.parametrize('code,expected', [(404, None), (502, 0)])
def test_progress_tells_missing_endpoint_from_failed_read(monkeypatch, code, expected):
    def urlopen(url, timeout):
        raise urllib.error.HTTPError(url, code, 'x', {}, io.BytesIO(b'{}'))
    monkeypatch.setattr(ai_validator.urllib.request, 'urlopen', urlopen)
    assert ai_validator._node_progress('http://n', 'commitments', 'h') is expected


def test_every_commit_waits_for_all_earlier_commitments(monkeypatch, clock):
    """If the last validator cannot see the others when it commits, the reveal phase never opens."""
    log = []
    urls = [f'v{i}' for i in range(1, 5)]
    monkeypatch.setattr(ai_validator, 'VALIDATOR_URLS', urls)
    monkeypatch.setattr(ai_validator, 'VALIDATOR_1_URL', urls[0])
    monkeypatch.setattr(ai_validator, 'RESEARCHER_URL', 'r')
    monkeypatch.setattr(ai_validator, '_wait_for_nodes', lambda: None)
    monkeypatch.setattr(ai_validator, '_node_get', lambda url: {'phase': 'RevealOpen'})

    def post(url, payload):
        log.append(('post', url))
        return {'external_hash_b64': 'uHash', 'harmony_record_hash': 'uRec'}

    def progress(url, what, h=None):
        log.append((what, url))
        return 99
    monkeypatch.setattr(ai_validator, '_node_post', post)
    monkeypatch.setattr(ai_validator, '_node_progress', progress)

    waits = []
    real = ai_validator._wait_until_seen

    def spy(url, what, need, *a, **k):
        waits.append((url, what, need))
        return real(url, what, need, *a, **k)
    monkeypatch.setattr(ai_validator, '_wait_until_seen', spy)

    verdict = {'outcome': 'Reproduced', 'confidence': 'High', 'reasoning': 'ok'}
    ai_validator.run_decentralised_protocol('ab', [], [verdict] * 4)

    assert [w for w in waits if w[1] == 'commitments'] == [
        ('v2', 'commitments', 1), ('v3', 'commitments', 2), ('v4', 'commitments', 3)]
    for v in urls[1:]:
        assert log.index(('commitments', v)) < log.index(('post', f'{v}/commit'))
    # The record is written only after validator 1 can see all four reveals.
    assert ('v1', 'attestations', 4) in waits
    assert log.index(('post', 'v1/create-harmony-record')) > max(
        i for i, e in enumerate(log) if e == ('attestations', 'v1'))
    assert clock['sleeps'] == []
