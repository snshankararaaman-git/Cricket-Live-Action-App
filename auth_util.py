"""Email-based access control: viewer (read) / writer (edit) / admin (manage users)."""

from __future__ import annotations

import functools
import re
import secrets
from typing import Callable

from flask import jsonify, redirect, request, session, url_for
from werkzeug.security import check_password_hash, generate_password_hash

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
ROLES = ("viewer", "writer", "admin")
WRITE_ROLES = frozenset({"writer", "admin"})
# ASK Captain Desk is private to this account only
ASK_DESK_EMAIL = "snshankararaaman@gmail.com"


def normalize_email(email: str) -> str:
    return (email or "").strip().lower()


def valid_email(email: str) -> bool:
    return bool(EMAIL_RE.match(normalize_email(email)))


def hash_password(password: str) -> str:
    return generate_password_hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    return check_password_hash(password_hash, password)


def make_temp_password(length: int = 10) -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
    return "".join(secrets.choice(alphabet) for _ in range(length))


def current_user() -> dict | None:
    uid = session.get("user_id")
    if not uid:
        return None
    return {
        "id": uid,
        "email": session.get("email"),
        "name": session.get("name"),
        "role": session.get("role"),
    }


def login_user(user_row) -> None:
    session.clear()
    session["user_id"] = user_row["id"]
    session["email"] = user_row["email"]
    session["name"] = user_row["name"]
    session["role"] = user_row["role"]
    session.permanent = True


def logout_user() -> None:
    session.clear()


def can_write(user: dict | None = None) -> bool:
    u = user or current_user()
    return bool(u and u.get("role") in WRITE_ROLES)


def is_admin(user: dict | None = None) -> bool:
    u = user or current_user()
    return bool(u and u.get("role") == "admin")


def can_access_ask(user: dict | None = None) -> bool:
    u = current_user() if user is None else user
    return bool(u and normalize_email(u.get("email") or "") == ASK_DESK_EMAIL)


def _wants_json() -> bool:
    if request.path.startswith("/api/"):
        return True
    accept = request.accept_mimetypes
    return accept.best == "application/json"


def require_login(view: Callable):
    @functools.wraps(view)
    def wrapped(*args, **kwargs):
        if not current_user():
            if _wants_json():
                return jsonify({"error": "Login required", "code": "auth_required"}), 401
            return redirect(url_for("login", next=request.path))
        return view(*args, **kwargs)

    return wrapped


def require_writer(view: Callable):
    @functools.wraps(view)
    def wrapped(*args, **kwargs):
        user = current_user()
        if not user:
            if _wants_json():
                return jsonify({"error": "Login required", "code": "auth_required"}), 401
            return redirect(url_for("login", next=request.path))
        if not can_write(user):
            if _wants_json():
                return jsonify(
                    {
                        "error": "Viewer access only — writers can change auction data",
                        "code": "forbidden",
                    }
                ), 403
            return jsonify({"error": "Forbidden"}), 403
        return view(*args, **kwargs)

    return wrapped


def require_admin(view: Callable):
    @functools.wraps(view)
    def wrapped(*args, **kwargs):
        user = current_user()
        if not user:
            if _wants_json():
                return jsonify({"error": "Login required", "code": "auth_required"}), 401
            return redirect(url_for("login", next=request.path))
        if not is_admin(user):
            if _wants_json():
                return jsonify({"error": "Admin only", "code": "forbidden"}), 403
            return redirect(url_for("index"))
        return view(*args, **kwargs)

    return wrapped


def require_ask_desk(view: Callable):
    """Restrict ASK desk page/APIs to ASK_DESK_EMAIL only."""

    @functools.wraps(view)
    def wrapped(*args, **kwargs):
        user = current_user()
        if not user:
            if _wants_json():
                return jsonify({"error": "Login required", "code": "auth_required"}), 401
            return redirect(url_for("login", next=request.path))
        if not can_access_ask(user):
            if _wants_json():
                return jsonify(
                    {
                        "error": "ASK Desk is private to the ASK captain account",
                        "code": "forbidden",
                    }
                ), 403
            return redirect(url_for("index"))
        return view(*args, **kwargs)

    return wrapped
