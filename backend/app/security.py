"""Passwords, access tokens (JWT, 15 minutes) and refresh tokens (random, stored hashed, rotated)."""

import hashlib
import hmac
import secrets
import time
from uuid import UUID

import jwt

from .config import settings

SCRYPT = {"n": 2**14, "r": 8, "p": 1}


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, **SCRYPT)
    return f"scrypt${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, salt_hex, digest_hex = stored.split("$")
    except ValueError:
        return False
    if scheme != "scrypt":
        return False
    digest = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt_hex), **SCRYPT)
    return hmac.compare_digest(digest.hex(), digest_hex)


# a real hash to compare against when the email is unknown, so a wrong email and a
# wrong password take the same time and an attacker can't tell which accounts exist
DUMMY_HASH = hash_password(secrets.token_hex(8))


def create_access_token(user_id: UUID, org_id: UUID, role: str) -> str:
    now = int(time.time())
    claims = {"sub": str(user_id), "org": str(org_id), "role": role, "iat": now, "exp": now + settings.access_ttl_seconds, "typ": "access"}
    return jwt.encode(claims, settings.jwt_secret, algorithm="HS256")


def decode_access_token(token: str) -> dict | None:
    try:
        claims = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"])
    except jwt.PyJWTError:
        return None
    return claims if claims.get("typ") == "access" else None


def new_secret_token() -> tuple[str, str]:
    """A random token for the client and its sha256 for the database."""
    token = secrets.token_urlsafe(32)
    return token, token_hash(token)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()
