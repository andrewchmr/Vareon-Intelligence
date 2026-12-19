"""Autentikasi personal access token (`vrp_`) di `get_current_user`: token bertindak sebagai
user pemiliknya dengan role/permission/client yang dibaca live tiap request."""

from __future__ import annotations

import datetime
import secrets
from collections.abc import Callable

import pytest
from cti_api.personal_tokens import generate_pat, hash_pat
from cti_api.security import hash_password
from cti_api.services.roles import ensure_system_roles
from cti_core.db.models.auth import PersonalAccessToken, User
from cti_core.db.repositories.auth import AsyncClientRepo, AsyncPersonalTokenRepo, AsyncUserRepo
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

pytestmark = pytest.mark.asyncio

_INVALID = "Invalid or expired token"


async def _seed(
    session: AsyncSession,
    *,
    username: str = "pat-user",
    role: str = "analyst",
    access: str = "full",
    client_ids: list[str] | None = None,
    expires_in: datetime.timedelta = datetime.timedelta(days=30),
) -> tuple[User, PersonalAccessToken, str]:
    await ensure_system_roles(session)
    await AsyncClientRepo(session).ensure_default()
    user = await AsyncUserRepo(session).create(
        username=username,
        password_hash=hash_password("Aa1!" + secrets.token_urlsafe(16)),
        role_name=role,
        client_ids=["default"] if client_ids is None else client_ids,
    )
    token = generate_pat()
    row = await AsyncPersonalTokenRepo(session).create(
        user_id=user.id,
        name="script",
        token_prefix=token[:12],
        token_hash=hash_pat(token),
        access=access,
        expires_at=datetime.datetime.now(datetime.UTC) + expires_in,
    )
    await session.flush()
    return user, row, token


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def test_pat_full_reads_and_writes(
    api_client: AsyncClient, api_session: AsyncSession
) -> None:
    _, row, token = await _seed(api_session)
    r = await api_client.get("/api/auth/me", headers=_bearer(token))
    assert r.status_code == 200
    body = r.json()
    assert body["username"] == "pat-user"
    assert body["role"] == "analyst"
    assert body["client_ids"] == ["default"]
    assert body["signed_in_at"] is None
    assert "via" not in body

    r = await api_client.post(
        "/api/rfi", headers=_bearer(token), json={"requester": "soc", "question": "apa?"}
    )
    assert r.status_code not in (401, 403), r.text
    assert r.status_code == 200

    # last_used_at diisi oleh request pertama.
    await api_session.refresh(row)
    assert row.last_used_at is not None


async def test_pat_read_only_blocks_post(
    api_client: AsyncClient, api_session: AsyncSession
) -> None:
    _, _, token = await _seed(api_session, access="read")
    assert (await api_client.get("/api/auth/me", headers=_bearer(token))).status_code == 200
    r = await api_client.post(
        "/api/rfi", headers=_bearer(token), json={"requester": "soc", "question": "apa?"}
    )
    assert r.status_code == 403
    assert r.json()["detail"] == "Read-only token"
    # Review Focus 4: POST yang hanya membaca tetap ditolak untuk token read (disengaja).
    r = await api_client.post("/api/cve/cisa-lookup", headers=_bearer(token))
    assert r.status_code == 403
    assert r.json()["detail"] == "Read-only token"


async def test_pat_revoked_expired_unknown_401(
    api_client: AsyncClient, api_session: AsyncSession
) -> None:
    _, row, revoked = await _seed(api_session, username="pat-revoked")
    await AsyncPersonalTokenRepo(api_session).revoke(row, by="admin")
    _, _, expired = await _seed(
        api_session, username="pat-expired", expires_in=-datetime.timedelta(seconds=1)
    )
    unknown = generate_pat()
    for token in (revoked, expired, unknown):
        r = await api_client.get("/api/auth/me", headers=_bearer(token))
        assert r.status_code == 401, token[:12]
        assert r.json()["detail"] == _INVALID


async def test_pat_user_deleted_401(api_client: AsyncClient, api_session: AsyncSession) -> None:
    user, _, token = await _seed(api_session)
    await api_session.delete(user)
    await api_session.flush()
    r = await api_client.get("/api/auth/me", headers=_bearer(token))
    assert r.status_code == 401
    assert r.json()["detail"] == _INVALID


async def test_pat_role_change_applies_live(
    api_client: AsyncClient, api_session: AsyncSession
) -> None:
    user, _, token = await _seed(api_session)
    r = await api_client.get("/api/auth/users", headers=_bearer(token))
    assert r.status_code == 403
    assert r.json()["detail"] == "Missing permission: manage_users"

    user.role_name = "admin"
    await api_session.flush()
    r = await api_client.get("/api/auth/users", headers=_bearer(token))
    assert r.status_code == 200

    user.role_name = "analyst"
    await api_session.flush()
    r = await api_client.get("/api/auth/users", headers=_bearer(token))
    assert r.status_code == 403


async def test_pat_user_without_clients_falls_back(
    api_client: AsyncClient, api_session: AsyncSession
) -> None:
    user, _, token = await _seed(api_session, client_ids=[])
    assert user.clients == []
    r = await api_client.get("/api/auth/me", headers=_bearer(token))
    assert r.status_code == 200
    # Aturan yang sama dengan login (`_user_client_ids`): tanpa baris `user_clients` -> default.
    assert r.json()["client_ids"] == ["default"]


async def test_pat_whitespace_and_garbage(
    api_client: AsyncClient, api_session: AsyncSession
) -> None:
    _, _, token = await _seed(api_session)
    r = await api_client.get("/api/auth/me", headers={"Authorization": f"Bearer  {token}\n"})
    assert r.status_code == 200

    for value in (
        "Bearer  vrp_x\n",
        "Bearer  vrp_x ",
        "Bearer vrp_",
        "Bearer  vrp_x\t",
        "Bearer garbage",
    ):
        r = await api_client.get("/api/auth/me", headers={"Authorization": value})
        assert r.status_code == 401, value
        assert r.json()["detail"] == _INVALID


async def test_pat_force_pw_change_restricted(
    api_client: AsyncClient, api_session: AsyncSession
) -> None:
    user, _, token = await _seed(api_session)
    user.force_pw_change = True
    await api_session.flush()
    r = await api_client.get("/api/articles", headers=_bearer(token))
    assert r.status_code == 403
    assert r.json()["detail"] == "Password change required"
    r = await api_client.get("/api/auth/me", headers=_bearer(token))
    assert r.status_code == 200
    assert r.json()["force_pw_change"] is True


async def test_pat_value_not_stored(api_session: AsyncSession) -> None:
    _, _, token = await _seed(api_session)
    rows = (await api_session.execute(select(PersonalAccessToken))).unique().scalars().all()
    assert all(token not in (r.token_hash, r.token_prefix, r.name) for r in rows)


async def test_jwt_path_unchanged(
    api_client: AsyncClient, auth_header: Callable[..., dict[str, str]]
) -> None:
    r = await api_client.get("/api/auth/me", headers=auth_header())
    assert r.status_code == 200
    body = r.json()
    assert body["username"] == "tester"
    assert body["signed_in_at"] is not None
    assert "via" not in body
