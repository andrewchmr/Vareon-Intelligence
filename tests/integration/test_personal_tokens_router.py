"""API manajemen personal access token: buat (token tampil sekali), batas, cabut, pembatasan
caller PAT, pencabutan saat ganti/reset password, dan audit tanpa nilai token."""

from __future__ import annotations

import datetime
import json
import secrets
from collections.abc import Callable

import pytest
from cti_api.personal_tokens import generate_pat, hash_pat
from cti_api.security import hash_password, verify_password
from cti_api.services.roles import ensure_system_roles
from cti_core.db.models.auth import AuditLogEntry, PersonalAccessToken, User
from cti_core.db.repositories.auth import AsyncClientRepo, AsyncPersonalTokenRepo, AsyncUserRepo
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

pytestmark = pytest.mark.asyncio

URL = "/api/auth/tokens"
ADMIN_URL = "/api/admin/personal-tokens"
# Password uji dibangkitkan saat runtime (bukan literal) supaya pemindai secret tidak menandainya.
_PASSWORD = "Aa1!" + secrets.token_urlsafe(16)
_NEW_PASSWORD = "Bb2@" + secrets.token_urlsafe(16)
_FORBIDDEN = "Not allowed with a personal access token"


async def _user(session: AsyncSession, username: str = "alice", role: str = "analyst") -> User:
    await ensure_system_roles(session)
    await AsyncClientRepo(session).ensure_default()
    user = await AsyncUserRepo(session).get_by_username(username)
    if user is None:
        user = await AsyncUserRepo(session).create(
            username=username,
            password_hash=hash_password(_PASSWORD),
            role_name=role,
            client_ids=["default"],
        )
        await session.flush()
    return user


async def _pat(
    session: AsyncSession, user: User, access: str = "full"
) -> tuple[PersonalAccessToken, str]:
    token = generate_pat()
    row = await AsyncPersonalTokenRepo(session).create(
        user_id=user.id,
        name="seed",
        token_prefix=token[:12],
        token_hash=hash_pat(token),
        access=access,
        expires_at=datetime.datetime.now(datetime.UTC) + datetime.timedelta(days=30),
    )
    await session.flush()
    return row, token


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def test_create_returns_token_once(
    api_client: AsyncClient,
    api_session: AsyncSession,
    auth_header: Callable[..., dict[str, str]],
) -> None:
    await _user(api_session)
    h = auth_header(username="alice", role="analyst")
    r = await api_client.post(URL, headers=h, json={"name": "ci", "access": "read"})
    assert r.status_code == 201
    body = r.json()
    assert body["token"].startswith("vrp_")
    assert body["token_prefix"] == body["token"][:12]
    assert body["status"] == "active"
    rows = (await api_client.get(URL, headers=h)).json()
    assert len(rows) == 1
    assert "token" not in rows[0] and "token_hash" not in rows[0]
    assert body["token"] not in json.dumps(rows)


async def test_create_defaults_90_days_read_required_field(
    api_client: AsyncClient,
    api_session: AsyncSession,
    auth_header: Callable[..., dict[str, str]],
) -> None:
    await _user(api_session)
    h = auth_header(username="alice", role="analyst")
    r = await api_client.post(URL, headers=h, json={"name": "ci", "access": "full"})
    assert r.status_code == 201
    body = r.json()
    delta = datetime.datetime.fromisoformat(body["expires_at"]) - datetime.datetime.fromisoformat(
        body["created_at"]
    )
    assert 89 <= delta.days <= 90
    assert (await api_client.post(URL, headers=h, json={"name": "ci"})).status_code == 422


@pytest.mark.parametrize("days", [0, 366])
async def test_expires_bounds(
    api_client: AsyncClient,
    api_session: AsyncSession,
    auth_header: Callable[..., dict[str, str]],
    days: int,
) -> None:
    await _user(api_session)
    r = await api_client.post(
        URL,
        headers=auth_header(username="alice", role="analyst"),
        json={"name": "ci", "access": "read", "expires_in_days": days},
    )
    assert r.status_code == 422


async def test_limit_20_active(
    api_client: AsyncClient,
    api_session: AsyncSession,
    auth_header: Callable[..., dict[str, str]],
) -> None:
    await _user(api_session)
    h = auth_header(username="alice", role="analyst")
    ids = []
    for i in range(20):
        r = await api_client.post(URL, headers=h, json={"name": f"t{i}", "access": "read"})
        assert r.status_code == 201
        ids.append(r.json()["id"])
    r = await api_client.post(URL, headers=h, json={"name": "t21", "access": "read"})
    assert r.status_code == 409
    assert r.json()["detail"] == "Token limit reached (20 active)"
    assert (await api_client.delete(f"{URL}/{ids[0]}", headers=h)).status_code == 200
    r = await api_client.post(URL, headers=h, json={"name": "t21", "access": "read"})
    assert r.status_code == 201


async def test_revoke_own_only(
    api_client: AsyncClient,
    api_session: AsyncSession,
    auth_header: Callable[..., dict[str, str]],
) -> None:
    alice = await _user(api_session)
    await _user(api_session, "bob")
    row, _ = await _pat(api_session, alice)
    r = await api_client.delete(
        f"{URL}/{row.id}", headers=auth_header(username="bob", role="analyst")
    )
    assert r.status_code == 404
    r = await api_client.delete(
        f"{URL}/{row.id}", headers=auth_header(username="alice", role="analyst")
    )
    assert r.status_code == 200
    assert r.json()["status"] == "revoked"


async def test_pat_cannot_manage_tokens(api_client: AsyncClient, api_session: AsyncSession) -> None:
    admin = await _user(api_session, "root-admin", role="admin")
    row, token = await _pat(api_session, admin)
    h = _bearer(token)
    calls = [
        ("GET", URL, None),
        ("POST", URL, {"name": "x", "access": "read"}),
        ("DELETE", f"{URL}/{row.id}", None),
        ("GET", ADMIN_URL, None),
        ("DELETE", f"{ADMIN_URL}/{row.id}", None),
    ]
    for method, url, body in calls:
        r = await api_client.request(method, url, headers=h, json=body)
        assert r.status_code == 403, (method, url)
        assert r.json()["detail"] == _FORBIDDEN, (method, url)


async def test_pat_cannot_change_password_or_logout(
    api_client: AsyncClient, api_session: AsyncSession
) -> None:
    user = await _user(api_session)
    _, token = await _pat(api_session, user)
    r = await api_client.post(
        "/api/auth/change-password",
        headers=_bearer(token),
        json={"current_password": _PASSWORD, "new_password": _NEW_PASSWORD},
    )
    assert r.status_code == 403
    assert r.json()["detail"] == _FORBIDDEN
    r = await api_client.post("/api/auth/logout", headers=_bearer(token))
    assert r.status_code == 403
    assert r.json()["detail"] == _FORBIDDEN


async def test_change_password_revokes_pats(
    api_client: AsyncClient,
    api_session: AsyncSession,
    auth_header: Callable[..., dict[str, str]],
) -> None:
    user = await _user(api_session)
    row, token = await _pat(api_session, user)
    row_id = row.id
    r = await api_client.post(
        "/api/auth/change-password",
        headers=auth_header(username="alice", role="analyst"),
        json={"current_password": _PASSWORD, "new_password": _NEW_PASSWORD},
    )
    assert r.status_code == 200
    api_session.expire_all()
    assert (await AsyncPersonalTokenRepo(api_session).get(row_id)).revoked_at is not None
    r = await api_client.get("/api/auth/me", headers=_bearer(token))
    assert r.status_code == 401


async def test_admin_reset_revokes_pats(
    api_client: AsyncClient,
    api_session: AsyncSession,
    auth_header: Callable[..., dict[str, str]],
) -> None:
    user = await _user(api_session)
    row, token = await _pat(api_session, user)
    row_id = row.id
    r = await api_client.post(
        "/api/auth/users/alice/reset-password",
        headers=auth_header(role="admin"),
        json={"new_password": _NEW_PASSWORD},
    )
    assert r.status_code == 200
    api_session.expire_all()
    assert (await AsyncPersonalTokenRepo(api_session).get(row_id)).revoked_at is not None
    assert (await api_client.get("/api/auth/me", headers=_bearer(token))).status_code == 401


async def test_admin_list_and_revoke(
    api_client: AsyncClient,
    api_session: AsyncSession,
    auth_header: Callable[..., dict[str, str]],
) -> None:
    alice = await _user(api_session)
    row, _ = await _pat(api_session, alice)
    h = auth_header(username="boss", role="admin")
    rows = (await api_client.get(ADMIN_URL, headers=h)).json()
    assert [(x["id"], x["username"]) for x in rows] == [(row.id, "alice")]
    r = await api_client.delete(f"{ADMIN_URL}/{row.id}", headers=h)
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "revoked"
    assert body["revoked_by"] == "boss"
    # analyst tidak punya manage_users
    r = await api_client.get(ADMIN_URL, headers=auth_header(username="alice", role="analyst"))
    assert r.status_code == 403


async def test_admin_cannot_revoke_superadmin_token(
    api_client: AsyncClient,
    api_session: AsyncSession,
    auth_header: Callable[..., dict[str, str]],
) -> None:
    sa = await _user(api_session, "sa", role="superadmin")
    row, _ = await _pat(api_session, sa)
    r = await api_client.delete(f"{ADMIN_URL}/{row.id}", headers=auth_header(role="admin"))
    assert r.status_code == 403
    r = await api_client.delete(f"{ADMIN_URL}/{row.id}", headers=auth_header(role="superadmin"))
    assert r.status_code == 200


async def test_audit_has_no_token_value(
    api_client: AsyncClient,
    api_session: AsyncSession,
    auth_header: Callable[..., dict[str, str]],
) -> None:
    await _user(api_session)
    h = auth_header(username="alice", role="analyst")
    body = (await api_client.post(URL, headers=h, json={"name": "ci", "access": "read"})).json()
    await api_client.delete(f"{URL}/{body['id']}", headers=h)
    rows = (
        (
            await api_session.execute(
                select(AuditLogEntry).where(AuditLogEntry.action.in_(["pat_create", "pat_revoke"]))
            )
        )
        .scalars()
        .all()
    )
    assert sorted(r.action for r in rows) == ["pat_create", "pat_revoke"]
    for r in rows:
        assert r.target_id == str(body["id"])
        assert body["token"] not in json.dumps(r.detail)
        assert body["token"] not in r.target_id


async def test_pat_cannot_reset_password(
    api_client: AsyncClient, api_session: AsyncSession
) -> None:
    admin = await _user(api_session, "root-admin", role="admin")
    _, token = await _pat(api_session, admin)
    admin_id = admin.id
    r = await api_client.post(
        "/api/auth/users/root-admin/reset-password",
        headers=_bearer(token),
        json={"new_password": _NEW_PASSWORD},
    )
    assert r.status_code == 403
    assert r.json()["detail"] == _FORBIDDEN
    api_session.expire_all()
    stored = await api_session.get(User, admin_id)
    assert stored is not None
    assert verify_password(_PASSWORD, stored.password_hash)


async def test_password_lockout_revokes_pats(
    api_client: AsyncClient,
    api_session: AsyncSession,
    auth_header: Callable[..., dict[str, str]],
) -> None:
    from cti_api.rate_limit import PASSWORD_FAILURE_LIMIT

    user = await _user(api_session)
    row, _ = await _pat(api_session, user)
    row_id = row.id
    await api_session.commit()
    for _ in range(PASSWORD_FAILURE_LIMIT):
        r = await api_client.post(
            "/api/auth/change-password",
            headers=auth_header(username="alice", role="analyst"),
            json={"current_password": "wrong-password", "new_password": _NEW_PASSWORD},
        )
        assert r.status_code == 400
    api_session.expire_all()
    revoked = await AsyncPersonalTokenRepo(api_session).get(row_id)
    assert revoked is not None
    assert revoked.revoked_at is not None
    assert revoked.revoked_by == "password-lockout"
