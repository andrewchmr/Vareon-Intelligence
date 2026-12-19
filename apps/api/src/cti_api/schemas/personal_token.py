"""Skema personal access token (`vrp_`). `token` hanya ada di respons pembuatan."""

from __future__ import annotations

import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints


class PersonalTokenCreate(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    access: Literal["read", "full"]
    expires_in_days: int = Field(default=90, ge=1, le=365)


class PersonalTokenOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    token_prefix: str
    access: Literal["read", "full"]
    created_at: datetime.datetime
    expires_at: datetime.datetime
    last_used_at: datetime.datetime | None
    revoked_at: datetime.datetime | None
    status: Literal["active", "expired", "revoked"]


class PersonalTokenCreated(PersonalTokenOut):
    token: str


class AdminPersonalTokenOut(PersonalTokenOut):
    username: str
    revoked_by: str | None
