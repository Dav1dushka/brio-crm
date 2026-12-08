"""Settings from environment variables, with defaults that work for local development."""

import os
from dataclasses import dataclass, field


def _list(name: str, default: str) -> list[str]:
    return [v.strip() for v in os.environ.get(name, default).split(",") if v.strip()]


@dataclass(frozen=True)
class Settings:
    database_url: str = field(default_factory=lambda: os.environ.get("DATABASE_URL", "postgresql://brio:brio@localhost:5432/brio"))
    jwt_secret: str = field(default_factory=lambda: os.environ.get("JWT_SECRET", "dev-only-secret-change-me-in-production-please"))
    access_ttl_seconds: int = int(os.environ.get("ACCESS_TTL_SECONDS", 15 * 60))
    refresh_ttl_days: int = int(os.environ.get("REFRESH_TTL_DAYS", 30))
    invite_ttl_days: int = int(os.environ.get("INVITE_TTL_DAYS", 7))
    cors_origins: list[str] = field(default_factory=lambda: _list("CORS_ORIGINS", "http://localhost:5173"))
    rate_limits: bool = os.environ.get("RATE_LIMITS", "on") != "off"
    web_dir: str | None = os.environ.get("WEB_DIR")


settings = Settings()
