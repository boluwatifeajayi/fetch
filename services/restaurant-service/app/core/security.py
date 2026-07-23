import httpx
import jwt
from fastapi import Header, Request
from fastapi import FastAPI

from app.core.config import settings
from app.core.exceptions import UnauthorizedError
from app.core.retry import get_with_retry


class CurrentUser:
    def __init__(self, user_id: str, email: str):
        self.user_id = user_id
        self.email = email


async def load_public_key(app: FastAPI) -> None:
    """Fetch the RS256 public key from auth-service once, at startup, and
    cache it on app.state. Every request after that verifies JWTs locally
    against this cached key — no per-request call back to auth-service.

    Retries with backoff so a container-startup race (this service coming
    up before auth-service is ready) resolves itself instead of crashing —
    still fails fast after exhausting retries, since a service that can't
    verify tokens shouldn't come up half-working.
    """
    async with httpx.AsyncClient() as client:
        response = await get_with_retry(
            client, f"{settings.auth_service_url}/auth/public-key", retries=3, timeout=2.0, base_delay=0.2
        )
        response.raise_for_status()
        app.state.jwt_public_key = response.text


def get_current_user(request: Request, authorization: str | None = Header(default=None)) -> CurrentUser:
    """FastAPI dependency: this is our equivalent of "attach decoded user to
    the request context" — dependency injection is how FastAPI does that,
    versus mutating request.state directly."""
    if authorization is None or not authorization.startswith("Bearer "):
        raise UnauthorizedError("Missing or malformed Authorization header")

    token = authorization.removeprefix("Bearer ")
    public_key = getattr(request.app.state, "jwt_public_key", None)
    if public_key is None:
        raise UnauthorizedError("Auth verification is not ready yet")

    try:
        payload = jwt.decode(token, public_key, algorithms=["RS256"])
    except jwt.PyJWTError:
        raise UnauthorizedError("Invalid or expired token")

    user_id = payload.get("userId")
    email = payload.get("email")
    if not user_id or not email:
        raise UnauthorizedError("Token payload missing required claims")

    return CurrentUser(user_id=user_id, email=email)
