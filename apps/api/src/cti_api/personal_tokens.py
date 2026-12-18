"""Helper personal access token (`vrp_`): token yang bertindak SEBAGAI user pemiliknya (role,
permission, client dibaca live dari `users` tiap request oleh `deps.get_current_user`). Beda
dengan token mesin `vrn_` (`machine_auth.py`) yang punya scope/TLP sendiri.

Sengaja tidak mengimpor `cti_api.deps`: `deps` yang mengimpor modul ini (cabang PAT di
`get_current_user`), jadi impor balik akan membuat siklus."""

from __future__ import annotations

import datetime
import hashlib
import secrets
from typing import Literal

from cti_core.db.models.auth import PersonalAccessToken, User

PAT_PREFIX = "vrp_"
READ_METHODS = frozenset({"GET", "HEAD"})
"""Method yang boleh dipakai token `access == "read"`. POST yang hanya membaca (mis.
`/api/cve/cisa-lookup`) tetap ditolak: aturannya per method, bukan per efek endpoint."""


def generate_pat() -> str:
    return PAT_PREFIX + secrets.token_urlsafe(32)


def hash_pat(token: str) -> str:
    """sha256 hex; hanya nilai ini yang disimpan (`personal_access_tokens.token_hash`)."""
    return hashlib.sha256(token.encode()).hexdigest()


def pat_status(
    row: PersonalAccessToken, now: datetime.datetime
) -> Literal["active", "expired", "revoked"]:
    """`revoked` menang atas `expired` kalau keduanya berlaku (sama dengan `token_status`)."""
    if row.revoked_at is not None:
        return "revoked"
    if row.expires_at <= now:
        return "expired"
    return "active"


def user_client_ids(user: User) -> list[str]:
    """Client yang boleh diakses user; tanpa baris `user_clients` jatuh ke `default`. Dipakai
    login (`routers/auth.py`) dan cabang PAT `get_current_user` supaya aturannya satu."""
    return [uc.client_id for uc in user.clients] or ["default"]
