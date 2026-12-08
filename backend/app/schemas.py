"""Request bodies. Pydantic validates them before any SQL runs."""

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, EmailStr, Field, field_validator

Role = Literal["owner", "admin", "manager", "rep"]
ActivityKind = Literal["call", "meeting", "email", "task", "note"]


class Strict(BaseModel):
    model_config = {"extra": "forbid", "str_strip_whitespace": True}


# -- auth -------------------------------------------------------------------------------


class RegisterIn(Strict):
    org_name: str = Field(min_length=1, max_length=80)
    name: str = Field(min_length=1, max_length=80)
    email: EmailStr
    password: str = Field(min_length=8, max_length=200)


class LoginIn(Strict):
    email: EmailStr
    password: str = Field(min_length=1, max_length=200)


class RefreshIn(Strict):
    refresh_token: str = Field(min_length=10, max_length=200)


class AcceptInviteIn(Strict):
    token: str = Field(min_length=10, max_length=200)
    name: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=8, max_length=200)


# -- team & org -------------------------------------------------------------------------


class InviteIn(Strict):
    email: EmailStr
    role: Literal["admin", "manager", "rep"] = "rep"


class MemberPatch(Strict):
    role: Role | None = None
    active: bool | None = None


class OrgPatch(Strict):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    currency: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")


# -- companies & contacts ---------------------------------------------------------------


class CompanyIn(Strict):
    name: str = Field(min_length=1, max_length=120)
    domain: str | None = Field(default=None, max_length=120)
    industry: str | None = Field(default=None, max_length=60)
    city: str | None = Field(default=None, max_length=60)
    owner_id: UUID | None = None


class CompanyPatch(Strict):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    domain: str | None = Field(default=None, max_length=120)
    industry: str | None = Field(default=None, max_length=60)
    city: str | None = Field(default=None, max_length=60)
    owner_id: UUID | None = None


class ContactIn(Strict):
    first_name: str = Field(min_length=1, max_length=60)
    last_name: str = Field(default="", max_length=60)
    email: EmailStr | None = None
    phone: str | None = Field(default=None, max_length=40)
    title: str | None = Field(default=None, max_length=80)
    company_id: UUID | None = None
    owner_id: UUID | None = None


class ContactPatch(Strict):
    first_name: str | None = Field(default=None, min_length=1, max_length=60)
    last_name: str | None = Field(default=None, max_length=60)
    email: EmailStr | None = None
    phone: str | None = Field(default=None, max_length=40)
    title: str | None = Field(default=None, max_length=80)
    company_id: UUID | None = None
    owner_id: UUID | None = None


# -- deals ------------------------------------------------------------------------------


class DealIn(Strict):
    title: str = Field(min_length=1, max_length=120)
    value_cents: int = Field(default=0, ge=0, le=10**13)
    stage_id: UUID | None = None  # defaults to the first stage
    company_id: UUID | None = None
    contact_id: UUID | None = None
    owner_id: UUID | None = None  # defaults to the caller
    expected_close: date | None = None


class DealPatch(Strict):
    version: int = Field(ge=1, description="the version you edited; a newer one on the server means someone else changed it")
    title: str | None = Field(default=None, min_length=1, max_length=120)
    value_cents: int | None = Field(default=None, ge=0, le=10**13)
    company_id: UUID | None = None
    contact_id: UUID | None = None
    owner_id: UUID | None = None
    expected_close: date | None = None


class DealMove(Strict):
    version: int = Field(ge=1)
    stage_id: UUID
    position: float = Field(ge=-1e12, le=1e12)
    lost_reason: str | None = Field(default=None, max_length=200)


# -- activities -------------------------------------------------------------------------


class ActivityIn(Strict):
    kind: ActivityKind
    subject: str = Field(min_length=1, max_length=200)
    body: str = Field(default="", max_length=5000)
    due_at: datetime | None = None
    deal_id: UUID | None = None
    contact_id: UUID | None = None
    company_id: UUID | None = None
    assignee_id: UUID | None = None


class ActivityPatch(Strict):
    subject: str | None = Field(default=None, min_length=1, max_length=200)
    body: str | None = Field(default=None, max_length=5000)
    due_at: datetime | None = None
    done: bool | None = None
    assignee_id: UUID | None = None

    @field_validator("subject")
    @classmethod
    def not_blank(cls, v: str | None) -> str | None:
        if v is not None and not v.strip():
            raise ValueError("subject can't be empty")
        return v
