"""Helper personal access token (`vrp_`): format token, hash, dan status."""

from __future__ import annotations

import datetime
import re

from cti_api.personal_tokens import PAT_PREFIX, READ_METHODS, generate_pat, hash_pat, pat_status
from cti_core.db.models.auth import PersonalAccessToken

_NOW = datetime.datetime(2026, 12, 18, 12, 0, tzinfo=datetime.UTC)


def _row(*, expires_in: datetime.timedelta, revoked: bool = False) -> PersonalAccessToken:
    return PersonalAccessToken(
        expires_at=_NOW + expires_in,
        revoked_at=_NOW - datetime.timedelta(hours=1) if revoked else None,
    )


def test_generate_pat_format() -> None:
    token = generate_pat()
    assert PAT_PREFIX == "vrp_"
    assert token.startswith("vrp_")
    assert len(token) >= 40
    assert generate_pat() != token


def test_hash_pat_is_deterministic_sha256_hex() -> None:
    digest = hash_pat("vrp_abc")
    assert re.fullmatch(r"[0-9a-f]{64}", digest)
    assert hash_pat("vrp_abc") == digest
    assert hash_pat("vrp_abd") != digest


def test_pat_status() -> None:
    assert pat_status(_row(expires_in=datetime.timedelta(days=1)), _NOW) == "active"
    assert pat_status(_row(expires_in=datetime.timedelta(0)), _NOW) == "expired"
    assert pat_status(_row(expires_in=datetime.timedelta(days=1), revoked=True), _NOW) == "revoked"


def test_pat_status_revoked_wins_over_expired() -> None:
    row = _row(expires_in=-datetime.timedelta(days=1), revoked=True)
    assert pat_status(row, _NOW) == "revoked"


def test_read_methods() -> None:
    assert frozenset({"GET", "HEAD"}) == READ_METHODS
