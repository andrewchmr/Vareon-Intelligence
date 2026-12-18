"""Manajemen personal access token (`vrp_`): user membuat/mencabut token miliknya sendiri
(`/api/auth/tokens`), admin (`manage_users`) melihat dan mencabut token siapa pun
(`/api/admin/personal-tokens`). Nilai token hanya muncul di respons POST dan tidak pernah masuk
log atau audit. Semua route di sini menolak caller PAT: token tidak boleh membuat atau mencabut
token lain."""

from __future__ import annotations

import datetime
from collections.abc import Awaitable, Callable
from typing import Any

from cti_core.db.models.auth import PersonalAccessToken
from cti_core.db.repositories.auth import (
    AsyncAuditLogRepo,
    AsyncPersonalTokenRepo,
    AsyncUserRepo,
)
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from cti_api.deps import (
    AuthedUser,
    get_db,
    request_ip,
    require_permission,
    require_session_auth,
)
from cti_api.personal_tokens import generate_pat, hash_pat, pat_status
from cti_api.schemas.personal_token import (
    AdminPersonalTokenOut,
    PersonalTokenCreate,
    PersonalTokenCreated,
    PersonalTokenOut,
)

MAX_ACTIVE_TOKENS = 20

own_router = APIRouter(prefix="/api/auth/tokens", tags=["personal-tokens"])
admin_router = APIRouter(prefix="/api/admin/personal-tokens", tags=["personal-tokens"])


def _require_permission_session_only(permission: str) -> Callable[..., Awaitable[AuthedUser]]:
    """`require_permission` + tolak caller PAT. Dibungkus (bukan ditumpuk dua dependency) supaya
    atribut `.permission` tetap terbaca test cakupan permission route."""
    inner = require_permission(permission)

    async def dependency(user: AuthedUser = Depends(inner)) -> AuthedUser:
        if user.get("via") == "pat":
            raise HTTPException(status_code=403, detail="Not allowed with a personal access token")
        return user

    dependency.permission = permission  # type: ignore[attr-defined]
    dependency.__name__ = f"session_only_{permission}"
    return dependency


def _out(row: PersonalAccessToken) -> dict[str, Any]:
    data = {c: getattr(row, c) for c in PersonalTokenOut.model_fields if c != "status"}
    data["status"] = pat_status(row, datetime.datetime.now(datetime.UTC))
    return data


def _admin_out(row: PersonalAccessToken) -> dict[str, Any]:
    return {**_out(row), "username": row.user.username, "revoked_by": row.revoked_by}


@own_router.get("", response_model=list[PersonalTokenOut])
async def list_own_tokens(
    session: AsyncSession = Depends(get_db),
    user: AuthedUser = Depends(require_session_auth),
) -> list[dict[str, Any]]:
    owner = await AsyncUserRepo(session).get_by_username(user["username"])
    if owner is None:
        raise HTTPException(status_code=404, detail="User not found")
    return [_out(r) for r in await AsyncPersonalTokenRepo(session).list_for_user(owner.id)]


@own_router.post("", response_model=PersonalTokenCreated, status_code=201)
async def create_own_token(
    body: PersonalTokenCreate,
    request: Request,
    session: AsyncSession = Depends(get_db),
    user: AuthedUser = Depends(require_session_auth),
) -> dict[str, Any]:
    owner = await AsyncUserRepo(session).get_by_username(user["username"])
    if owner is None:
        raise HTTPException(status_code=404, detail="User not found")
    repo = AsyncPersonalTokenRepo(session)
    now = datetime.datetime.now(datetime.UTC)
    if await repo.count_active(owner.id, now) >= MAX_ACTIVE_TOKENS:
        raise HTTPException(
            status_code=409, detail=f"Token limit reached ({MAX_ACTIVE_TOKENS} active)"
        )
    token = generate_pat()
    expires_at = now + datetime.timedelta(days=body.expires_in_days)
    row = await repo.create(
        user_id=owner.id,
        name=body.name,
        token_prefix=token[:12],
        token_hash=hash_pat(token),
        access=body.access,
        expires_at=expires_at,
    )
    await AsyncAuditLogRepo(session).write(
        username=user["username"],
        action="pat_create",
        target_id=str(row.id),
        detail={
            "name": body.name,
            "access": body.access,
            "expires_at": expires_at.isoformat(),
        },
        ip_address=request_ip(request),
    )
    await session.commit()
    await session.refresh(row)
    return {**_out(row), "token": token}


@own_router.delete("/{token_id}", response_model=PersonalTokenOut)
async def revoke_own_token(
    token_id: int,
    request: Request,
    session: AsyncSession = Depends(get_db),
    user: AuthedUser = Depends(require_session_auth),
) -> dict[str, Any]:
    owner = await AsyncUserRepo(session).get_by_username(user["username"])
    repo = AsyncPersonalTokenRepo(session)
    row = await repo.get(token_id)
    # token milik user lain diperlakukan sama seperti tidak ada (tidak membocorkan id)
    if owner is None or row is None or row.user_id != owner.id:
        raise HTTPException(status_code=404, detail="Token not found")
    await repo.revoke(row, by=user["username"])
    await AsyncAuditLogRepo(session).write(
        username=user["username"],
        action="pat_revoke",
        target_id=str(row.id),
        detail={"name": row.name},
        ip_address=request_ip(request),
    )
    await session.commit()
    await session.refresh(row)
    return _out(row)


@admin_router.get("", response_model=list[AdminPersonalTokenOut])
async def list_all_tokens(
    session: AsyncSession = Depends(get_db),
    _admin: AuthedUser = Depends(_require_permission_session_only("manage_users")),
) -> list[dict[str, Any]]:
    return [_admin_out(r) for r in await AsyncPersonalTokenRepo(session).list_all()]


@admin_router.delete("/{token_id}", response_model=AdminPersonalTokenOut)
async def admin_revoke_token(
    token_id: int,
    request: Request,
    session: AsyncSession = Depends(get_db),
    admin: AuthedUser = Depends(_require_permission_session_only("manage_users")),
) -> dict[str, Any]:
    repo = AsyncPersonalTokenRepo(session)
    row = await repo.get(token_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Token not found")
    # aturan yang sama dengan `_forbid_admin_touching_superadmin`: non-superadmin tidak boleh
    # menyentuh token milik superadmin
    if admin["role"] != "superadmin" and row.user.role_name == "superadmin":
        raise HTTPException(status_code=403, detail="Only superadmin can modify a superadmin")
    await repo.revoke(row, by=admin["username"])
    await AsyncAuditLogRepo(session).write(
        username=admin["username"],
        action="pat_revoke",
        target_id=str(row.id),
        detail={"name": row.name, "owner": row.user.username},
        ip_address=request_ip(request),
    )
    await session.commit()
    await session.refresh(row)
    return _admin_out(row)
