# auth.py — MySQL login + JWT tokens
# ALL values come strictly from .env — no fallbacks, no hardcoding.
# If any required key is missing in .env, server will refuse to start.

from fastapi import HTTPException, Security
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
import mysql.connector
import jwt
import os
import sys
from datetime import datetime, timedelta
from dotenv import load_dotenv

load_dotenv()


def _require(key: str) -> str:
    """Read env var — crash immediately if missing."""
    val = os.getenv(key)
    if not val:
        print(f"[FATAL] .env-la '{key}' set pannala — server start agadhu!", flush=True)
        sys.exit(1)
    return val


MYSQL_HOST   = _require("MYSQL_HOST")
MYSQL_PORT   = _require("MYSQL_PORT")
MYSQL_USER   = _require("MYSQL_USER")
MYSQL_PASS   = _require("MYSQL_PASS")
MYSQL_DB     = _require("MYSQL_DB")
JWT_SECRET   = _require("JWT_SECRET")
JWT_EXPIRE_H = int(_require("JWT_EXPIRE_H"))

bearer = HTTPBearer()


def get_mysql():
    return mysql.connector.connect(
        host=MYSQL_HOST,
        port=MYSQL_PORT,
        user=MYSQL_USER,
        password=MYSQL_PASS,
        database=MYSQL_DB
    )


def hash_password(plain: str) -> str:
    return plain   # no hashing (plain text — matches existing DB)

def verify_password(plain: str, hashed: str) -> bool:
    return plain == hashed


def create_token(username: str) -> str:
    payload = {
        "sub": username,
        "exp": datetime.utcnow() + timedelta(hours=JWT_EXPIRE_H)
    }
    return jwt.encode(payload, JWT_SECRET, algorithm="HS256")


def get_current_user(creds: HTTPAuthorizationCredentials = Security(bearer)) -> str:
    """FastAPI dependency — returns username from JWT, raises 401 if invalid."""
    try:
        payload = jwt.decode(creds.credentials, JWT_SECRET, algorithms=["HS256"])
        return payload["sub"]
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
