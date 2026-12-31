from __future__ import annotations

import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import time
import uuid
from datetime import datetime, timezone
from email.parser import BytesParser
from email.policy import default
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, unquote

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
UPLOAD_DIR = STATIC_DIR / "uploads"
INSTANCE_DIR = BASE_DIR / "instance"
DB_PATH = Path(os.environ.get("DATABASE_PATH", str(INSTANCE_DIR / "studio.sqlite3"))).resolve()
MAX_BODY = 50 * 1024 * 1024
SESSION_SECONDS = 8 * 60 * 60
PBKDF2_ITERATIONS = 310_000

if not os.environ.get("VERCEL"):
    INSTANCE_DIR.mkdir(parents=True, exist_ok=True)
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

ALLOWED_IMAGE = {".jpg", ".jpeg", ".png", ".webp"}
ALLOWED_GALLERY = ALLOWED_IMAGE | {".mp4", ".mov"}
SESSIONS: dict[str, dict] = {}

SERVICES = [
    ("Engagement Look", "A thoughtfully refined makeup look for your engagement celebration, designed to complement your personal style and occasion."),
    ("Bridal Look", "A bespoke bridal makeup look created to enhance your features and bring a polished, camera-ready finish to your wedding day."),
    ("Party Look", "A beautifully balanced makeup look for parties and special celebrations, tailored to the mood and styling of your event."),
    ("Baby Shower Look", "A soft, occasion-ready makeup look for a baby shower, finished to feel graceful, fresh and comfortable."),
    ("Pre-Wedding Look", "A refined makeup look for pre-wedding celebrations and photography, planned to complement your outfit and setting."),
    ("Groom Makeup Look", "A natural, well-groomed finish designed to look polished in person and in photographs while retaining a fresh appearance."),
    ("Sider Makeup", "A coordinated makeup look for family members and accompanying guests, suited to the event and overall styling."),
    ("Model Shoot", "A camera-conscious makeup look for modelling and creative shoots, adapted to the brief, lighting and desired finish."),
]
CATEGORIES = [
    "Bridal Makeup", "Engagement Makeup", "Party Makeup", "Baby Shower Makeup",
    "Pre-Wedding Makeup", "Groom Makeup", "Sider Makeup", "Model Shoot", "Makeup Videos",
]


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")



class HybridRow(dict):
    """PostgreSQL row supporting both mapping and SQLite-style numeric access."""
    def __init__(self, names, values):
        super().__init__(zip(names, values))
        self._values = values
    def __getitem__(self, key):
        if isinstance(key, int):
            return self._values[key]
        return super().__getitem__(key)


def _pg_row_factory(cursor):
    # DDL and other commands (CREATE TABLE, CREATE INDEX, etc.) do not
    # produce a result set, so psycopg exposes cursor.description as None.
    description = cursor.description
    names = [column.name for column in description] if description is not None else []
    return lambda values: HybridRow(names, values)


class _EmptyCursor:
    def fetchone(self): return None
    def fetchall(self): return []
    def __iter__(self): return iter(())


class PostgresConnection:
    """Compatibility layer for the small subset of SQLite SQL used by this app."""
    def __init__(self, url):
        import psycopg
        self._con = psycopg.connect(
            url, row_factory=_pg_row_factory, connect_timeout=5,
            options="-c statement_timeout=10000 -c lock_timeout=3000",
            prepare_threshold=None,
        )
    @staticmethod
    def _sql(sql):
        sql = sql.strip()
        if sql.upper().startswith("PRAGMA "):
            return None
        sql = sql.replace("BEGIN IMMEDIATE", "BEGIN")
        ignore = bool(re.match(r"INSERT\s+OR\s+IGNORE\s+INTO", sql, flags=re.I))
        sql = re.sub(r"INSERT\s+OR\s+IGNORE\s+INTO", "INSERT INTO", sql, flags=re.I)
        sql = re.sub(r"INTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT", "BIGSERIAL PRIMARY KEY", sql, flags=re.I)
        sql = re.sub(r"INTEGER\s+PRIMARY\s+KEY", "BIGINT PRIMARY KEY", sql, flags=re.I)
        sql = sql.replace("?", "%s")
        if ignore:
            sql = sql.rstrip().rstrip(";") + " ON CONFLICT DO NOTHING"
        return sql
    def execute(self, sql, params=()):
        converted = self._sql(sql)
        if converted is None:
            return _EmptyCursor()
        return self._con.execute(converted, params)
    def executemany(self, sql, seq_of_params):
        converted = self._sql(sql)
        if converted is None:
            return _EmptyCursor()
        return self._con.cursor().executemany(converted, seq_of_params)
    def executescript(self, script):
        for statement in script.split(";"):
            if statement.strip():
                self.execute(statement)
    def commit(self): self._con.commit()
    def rollback(self): self._con.rollback()
    def close(self): self._con.close()


def db_conn():
    database_url = os.environ.get("DATABASE_URL")
    if database_url:
        return PostgresConnection(database_url)
    if os.environ.get("VERCEL"):
        raise RuntimeError("DATABASE_URL is missing. Add the Neon PostgreSQL connection string in Vercel Environment Variables.")
    con = sqlite3.connect(DB_PATH, timeout=30)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    con.execute("PRAGMA journal_mode = WAL")
    return con


def hash_password(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, encoded: str) -> bool:
    try:
        algorithm, iterations, salt_hex, digest_hex = encoded.split("$", 3)
        if algorithm != "pbkdf2_sha256":
            return False
        digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), int(iterations))
        return hmac.compare_digest(digest.hex(), digest_hex)
    except (ValueError, TypeError):
        return False


def json_load(value: str | None):
    if not value:
        return None
    try:
        return json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return None


def file_meta(filename: str) -> dict | None:
    path = UPLOAD_DIR / filename
    if not path.exists() or not path.is_file():
        return None
    return {
        "fileKey": f"/static/uploads/{filename}",
        "name": filename,
        "size": path.stat().st_size,
        "type": mimetypes.guess_type(filename)[0] or "application/octet-stream",
    }


def seed_database(con: sqlite3.Connection) -> None:
    stamp = now_iso()
    profile = file_meta("shamit-profile.jpeg")
    logo = file_meta("shamit-logo.jpeg")
    if con.execute("SELECT 1 FROM business_settings WHERE id=1").fetchone() is None:
        con.execute("""INSERT INTO business_settings
            (id,name,introduction,experience,years_experience,courses,academy,qualifications,email,phone,instagram,whatsapp,profile_photo,logo,created_at,updated_at)
            VALUES (1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (
                "Shamit Sunil Vangule",
                "Hello, I’m Shamit Sunil Vangule. I completed a Makeup & Hairstyle Course with Aturen Hair & Makeup Artist, Mumbai, on 7 June 2025. My portfolio showcases bridal, groom and occasion makeup looks. I create thoughtfully finished looks with the intention of enhancing your natural beauty.",
                "", None, "Makeup & Hairstyle Course", "Aturen Hair & Makeup Artist, Mumbai",
                "Certificate of Completion for Makeup & Hairstyle Course · 7 June 2025",
                "Shamitvangule5@gmail.com", "8591889120",
                "https://www.instagram.com/Shamit_makeup_artist_2708/", "8591889120",
                json.dumps(profile) if profile else None, json.dumps(logo) if logo else None, stamp, stamp,
            ))
    if con.execute("SELECT COUNT(*) FROM services").fetchone()[0] == 0:
        con.executemany(
            "INSERT INTO services(id,name,description,display_order,is_active,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
            [(f"service-{i+1}", name, desc, i+1, 1, stamp, stamp) for i, (name, desc) in enumerate(SERVICES)],
        )
    if con.execute("SELECT COUNT(*) FROM gallery_categories").fetchone()[0] == 0:
        con.executemany(
            "INSERT INTO gallery_categories(id,name,display_order,is_active,created_at,updated_at) VALUES(?,?,?,?,?,?)",
            [(f"category-{i+1}", name, i+1, 1, stamp, stamp) for i, name in enumerate(CATEGORIES)],
        )
    # Administrator accounts are created explicitly with reset_admin_password.py.
    # Never seed a public, predictable starter password.
    # The profile image is from document page 2 and logo from page 3.
    # The portfolio items are the actual supplied photos from pages 4–15 and 17–21.
    work_items = [
        (3, "Bridal Makeup", "Bridal Look 01"),
        (4, "Bridal Makeup", "Bridal Look 02"),
        (5, "Bridal Makeup", "Bridal Hairstyle Detail"),
        (6, "Bridal Makeup", "Bridal Look 03"),
        (7, "Groom Makeup", "Groom Look 01"),
        (8, "Groom Makeup", "Groom Look 02"),
        (9, "Groom Makeup", "Traditional Groom Look 01"),
        (10, "Groom Makeup", "Traditional Groom Look 02"),
        (11, "Bridal Makeup", "Traditional Bridal Look 01"),
        (12, "Bridal Makeup", "Traditional Bridal Look 02"),
        (13, "Bridal Makeup", "Traditional Bridal Look 03"),
        (15, "Bridal Makeup", "Green Saree Bridal Look 01"),
        (16, "Bridal Makeup", "Green Saree Bridal Look 02"),
        (17, "Bridal Makeup", "Traditional Saree Look 01"),
        (18, "Engagement Makeup", "Ceremony Look"),
        (19, "Bridal Makeup", "Traditional Saree Look 02"),
        (20, "Bridal Makeup", "Yellow Bridal Look"),
    ]
    if con.execute("SELECT COUNT(*) FROM gallery").fetchone()[0] == 0:
        category_lookup = {r["name"]: r["id"] for r in con.execute("SELECT id,name FROM gallery_categories")}
        rows = []
        order = 1
        for image_no, category, title in work_items:
            filename = f"image{image_no}.jpeg"
            meta = file_meta(filename)
            if not meta:
                continue
            rows.append((
                f"seed-gallery-{image_no}", title, "", category_lookup.get(category), json.dumps(meta),
                "Photo", 1, order, f"{filename}::{meta['size']}", stamp, stamp,
            ))
            order += 1
        con.executemany(
            """INSERT OR IGNORE INTO gallery(id,name,description,category_id,media,media_type,is_published,display_order,source_key,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?)""", rows,
        )
    con.commit()


def initialize_database() -> None:
    con = db_conn()
    con.executescript("""
    CREATE TABLE IF NOT EXISTS business_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1), name TEXT NOT NULL DEFAULT '', introduction TEXT NOT NULL DEFAULT '',
        experience TEXT NOT NULL DEFAULT '', years_experience INTEGER NULL, courses TEXT NOT NULL DEFAULT '',
        academy TEXT NOT NULL DEFAULT '', qualifications TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '', instagram TEXT NOT NULL DEFAULT '', whatsapp TEXT NOT NULL DEFAULT '',
        profile_photo TEXT NULL, logo TEXT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS services (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', display_order INTEGER NOT NULL DEFAULT 1,
        is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gallery_categories (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, display_order INTEGER NOT NULL DEFAULT 1,
        is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gallery (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', category_id TEXT NULL,
        media TEXT NOT NULL, media_type TEXT NOT NULL CHECK (media_type IN ('Photo','Video')),
        is_published INTEGER NOT NULL DEFAULT 0, display_order INTEGER NOT NULL DEFAULT 1,
        source_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        FOREIGN KEY(category_id) REFERENCES gallery_categories(id) ON UPDATE CASCADE ON DELETE SET NULL
    );
    CREATE TABLE IF NOT EXISTS reviews (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
        feedback TEXT NOT NULL, photo TEXT NULL, status TEXT NOT NULL CHECK (status IN ('Pending','Approved','Rejected')),
        review_date TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT 'Studio Admin', created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_gallery_published_order ON gallery(is_published, display_order);
    CREATE INDEX IF NOT EXISTS idx_reviews_status_date ON reviews(status, review_date);
    """)
    seed_database(con)
    con.close()


def settings_row(row: sqlite3.Row | None):
    if not row:
        return None
    out = dict(row)
    out["profile_photo"] = json_load(out.get("profile_photo"))
    out["logo"] = json_load(out.get("logo"))
    return out


def state_snapshot(admin: bool = False) -> dict:
    con = db_conn()
    settings = settings_row(con.execute("SELECT * FROM business_settings WHERE id=1").fetchone())
    services = [dict(r) for r in con.execute(
        "SELECT * FROM services" + ("" if admin else " WHERE is_active=1") + " ORDER BY display_order,id")]
    categories = [dict(r) for r in con.execute(
        "SELECT * FROM gallery_categories" + ("" if admin else " WHERE is_active=1") + " ORDER BY display_order,id")]
    gallery = [dict(r) for r in con.execute(
        "SELECT * FROM gallery" + ("" if admin else " WHERE is_published=1") + " ORDER BY display_order,id")]
    reviews = [dict(r) for r in con.execute(
        "SELECT * FROM reviews" + ("" if admin else " WHERE status='Approved'") + " ORDER BY review_date DESC,created_at DESC")]
    con.close()
    for row in services:
        row["is_active"] = bool(row["is_active"])
    for row in categories:
        row["is_active"] = bool(row["is_active"])
    for row in gallery:
        row["is_published"] = bool(row["is_published"])
        row["media"] = json_load(row["media"])
    for row in reviews:
        row["photo"] = json_load(row["photo"])
    return {"business_settings": [settings] if settings else [], "services": services,
            "gallery_categories": categories, "gallery": gallery, "reviews": reviews}


def replace_state(data: dict) -> None:
    con = db_conn()
    stamp = now_iso()
    try:
        con.execute("BEGIN IMMEDIATE")
        setting = (data.get("business_settings") or [{}])[0]
        con.execute("""INSERT INTO business_settings(id,name,introduction,experience,years_experience,courses,academy,qualifications,email,phone,instagram,whatsapp,profile_photo,logo,created_at,updated_at)
            VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
            name=excluded.name,introduction=excluded.introduction,experience=excluded.experience,years_experience=excluded.years_experience,
            courses=excluded.courses,academy=excluded.academy,qualifications=excluded.qualifications,email=excluded.email,phone=excluded.phone,
            instagram=excluded.instagram,whatsapp=excluded.whatsapp,profile_photo=excluded.profile_photo,logo=excluded.logo,updated_at=excluded.updated_at""",
            (str(setting.get("name", "")), str(setting.get("introduction", "")), str(setting.get("experience", "")), setting.get("years_experience"),
             str(setting.get("courses", "")), str(setting.get("academy", "")), str(setting.get("qualifications", "")), str(setting.get("email", "")),
             str(setting.get("phone", "")), str(setting.get("instagram", "")), str(setting.get("whatsapp", "")),
             json.dumps(setting.get("profile_photo")) if setting.get("profile_photo") else None,
             json.dumps(setting.get("logo")) if setting.get("logo") else None, setting.get("created_at", stamp), setting.get("updated_at", stamp)))
        # Clear children before parent rows, then re-insert the new snapshot atomically.
        con.execute("DELETE FROM gallery")
        con.execute("DELETE FROM reviews")
        con.execute("DELETE FROM services")
        con.execute("DELETE FROM gallery_categories")
        for row in data.get("services", []):
            con.execute("INSERT INTO services(id,name,description,display_order,is_active,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                (str(row.get("id") or uuid.uuid4()), str(row.get("name", "")), str(row.get("description", "")),
                 max(1, int(row.get("display_order") or 1)), 1 if row.get("is_active") else 0, row.get("created_at", stamp), row.get("updated_at", stamp)))
        for row in data.get("gallery_categories", []):
            con.execute("INSERT INTO gallery_categories(id,name,display_order,is_active,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                (str(row.get("id") or uuid.uuid4()), str(row.get("name", "")), max(1, int(row.get("display_order") or 1)),
                 1 if row.get("is_active") else 0, row.get("created_at", stamp), row.get("updated_at", stamp)))
        category_ids = {r[0] for r in con.execute("SELECT id FROM gallery_categories")}
        for row in data.get("gallery", []):
            media = row.get("media") or {}
            source_key = str(row.get("source_key") or f"{media.get('name','file')}::{media.get('size',0)}")
            category_id = row.get("category_id") if row.get("category_id") in category_ids else None
            media_type = "Video" if row.get("media_type") == "Video" else "Photo"
            con.execute("""INSERT INTO gallery(id,name,description,category_id,media,media_type,is_published,display_order,source_key,created_at,updated_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                (str(row.get("id") or uuid.uuid4()), str(row.get("name", "")), str(row.get("description", "")), category_id,
                 json.dumps(media), media_type, 1 if row.get("is_published") else 0, max(1, int(row.get("display_order") or 1)),
                 source_key, row.get("created_at", stamp), row.get("updated_at", stamp)))
        for row in data.get("reviews", []):
            status = row.get("status") if row.get("status") in {"Pending", "Approved", "Rejected"} else "Pending"
            rating = min(5, max(1, int(row.get("rating") or 5)))
            con.execute("INSERT INTO reviews(id,name,rating,feedback,photo,status,review_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
                (str(row.get("id") or uuid.uuid4()), str(row.get("name", "")), rating, str(row.get("feedback", "")),
                 json.dumps(row.get("photo")) if row.get("photo") else None, status, row.get("review_date", stamp),
                 row.get("created_at", stamp), row.get("updated_at", stamp)))
        con.commit()
    except Exception:
        con.rollback()
        raise
    finally:
        con.close()


def allowed_file(filename: str, allowed: set[str]) -> bool:
    return bool(filename) and Path(filename).suffix.lower() in allowed


def save_upload(filename: str, content: bytes, content_type: str, allowed: set[str]) -> dict:
    safe_name = Path(filename.replace("\\", "/")).name
    safe_name = re.sub(r"[^A-Za-z0-9._ -]", "_", safe_name).strip(" .") or "upload"
    if not allowed_file(safe_name, allowed):
        raise ValueError("Unsupported file type.")
    if not content:
        raise ValueError("The uploaded file is empty.")
    ext = Path(safe_name).suffix.lower()
    stored = f"{uuid.uuid4().hex}{ext}"
    mime = content_type or mimetypes.guess_type(safe_name)[0] or "application/octet-stream"
    if os.environ.get("VERCEL"):
        if not os.environ.get("BLOB_READ_WRITE_TOKEN"):
            raise ValueError("BLOB_READ_WRITE_TOKEN is required on Vercel for admin uploads.")
        from vercel.blob import sync as blob
        uploaded = blob.put_blob(f"studio-uploads/{stored}", content, access="public",
                                 content_type=mime, cache_control_max_age=31536000)
        file_key = uploaded.url
    else:
        target = UPLOAD_DIR / stored
        target.write_bytes(content)
        file_key = f"/static/uploads/{stored}"
    return {"fileKey": file_key, "name": filename, "size": len(content), "type": mime}


def safe_upload_path(file_key: str) -> Path | None:
    prefix = "/static/uploads/"
    if not isinstance(file_key, str) or not file_key.startswith(prefix):
        return None
    filename = file_key[len(prefix):]
    if not filename or Path(filename).name != filename:
        return None
    path = (UPLOAD_DIR / filename).resolve()
    try:
        path.relative_to(UPLOAD_DIR.resolve())
        return path
    except ValueError:
        return None


def parse_multipart(content_type: str, body: bytes) -> tuple[dict[str, str], dict[str, tuple[str, bytes, str]]]:
    message = BytesParser(policy=default).parsebytes(
        f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("ascii") + body
    )
    fields: dict[str, str] = {}
    files: dict[str, tuple[str, bytes, str]] = {}
    if not message.is_multipart():
        return fields, files
    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if not name:
            continue
        filename = part.get_filename()
        payload = part.get_payload(decode=True) or b""
        if filename is not None:
            files[name] = (filename, payload, part.get_content_type())
        else:
            charset = part.get_content_charset() or "utf-8"
            fields[name] = payload.decode(charset, errors="replace")
    return fields, files


class StudioHandler(BaseHTTPRequestHandler):
    server_version = "ShamitStudio/1.0"

    def log_message(self, fmt, *args):
        print(f"[{self.log_date_time_string()}] {self.address_string()} {fmt % args}")

    def _body(self) -> bytes:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length < 0 or length > MAX_BODY:
            raise ValueError("The request is too large (maximum 50 MB).")
        return self.rfile.read(length) if length else b""

    def _json(self, status: int, payload: dict):
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        self.end_headers()
        self.wfile.write(data)

    def _text(self, status: int, text: str):
        data = text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _cookie_id(self) -> str | None:
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
            morsel = cookie.get("studio_session")
            return morsel.value if morsel else None
        except Exception:
            return None

    def _session(self) -> dict | None:
        token = self._cookie_id()
        secret = os.environ.get("SESSION_SECRET", "")
        if not token or len(secret) < 32:
            return None
        try:
            encoded, signature = token.split(".", 1)
            expected = hmac.new(secret.encode(), encoded.encode(), hashlib.sha256).hexdigest()
            if not hmac.compare_digest(signature, expected):
                return None
            payload = json.loads(__import__("base64").urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
            if int(payload.get("expires", 0)) < int(time.time()):
                return None
            return payload
        except Exception:
            return None

    def _set_session_cookie(self, token: str):
        secure = "; Secure" if os.environ.get("COOKIE_SECURE", "0") == "1" or os.environ.get("VERCEL") else ""
        self.send_header("Set-Cookie", f"studio_session={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={SESSION_SECONDS}{secure}")

    def _clear_session_cookie(self):
        self.send_header("Set-Cookie", "studio_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0")

    def _admin(self) -> bool:
        return self._session() is not None

    def _origin_ok(self) -> bool:
        origin = self.headers.get("Origin")
        if not origin:
            return True
        parsed = urlparse(origin)
        host = self.headers.get("Host", "")
        return parsed.netloc.lower() == host.lower()

    def _serve_file(self, path: Path, head: bool = False):
        if not path.exists() or not path.is_file():
            self._json(404, {"error": "File not found."})
            return
        content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        size = path.stat().st_size
        start, end, status = 0, max(0, size - 1), 200
        range_header = self.headers.get("Range")
        if range_header and size:
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header.strip())
            if match:
                a, b = match.groups()
                if a:
                    start = int(a); end = int(b) if b else size - 1
                elif b:
                    length = int(b); start = max(0, size - length); end = size - 1
                if start >= size or end < start:
                    self.send_response(416); self.send_header("Content-Range", f"bytes */{size}"); self.end_headers(); return
                end = min(end, size - 1); status = 206
        length = max(0, end - start + 1)
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "public, max-age=3600")
        self.end_headers()
        if not head and length:
            with path.open("rb") as stream:
                stream.seek(start)
                remaining = length
                while remaining:
                    chunk = stream.read(min(1024 * 256, remaining))
                    if not chunk: break
                    self.wfile.write(chunk); remaining -= len(chunk)

    def do_HEAD(self):
        self.do_GET(head=True)

    def do_GET(self, head=False):
        path = unquote(urlparse(self.path).path)
        if path == "/api/health":
            con = db_conn(); con.execute("SELECT 1"); con.close()
            self._json(200, {"ok": True, "database": "Neon PostgreSQL" if os.environ.get("DATABASE_URL") else "SQLite (local development)"})
            return
        if path == "/api/auth/me":
            session = self._session()
            self._json(200, {"authenticated": bool(session), "email": session.get("email") if session else None})
            return
        if path == "/api/state":
            self._json(200, state_snapshot(admin=False)); return
        if path == "/api/admin/state":
            if not self._admin(): self._json(401, {"error": "Authentication required."}); return
            self._json(200, state_snapshot(admin=True)); return
        if path.startswith("/api/"):
            self._json(404, {"error": "API route not found."}); return
        if path.startswith("/static/"):
            relative = Path(path[len("/static/"):])
            target = (STATIC_DIR / relative).resolve()
            try:
                target.relative_to(STATIC_DIR.resolve())
            except ValueError:
                self._json(403, {"error": "Forbidden."}); return
            self._serve_file(target, head=head); return
        if path == "/" or not Path(path).suffix:
            self._serve_file(BASE_DIR / "index.html", head=head); return
        target = (BASE_DIR / path.lstrip("/ ")).resolve()
        try:
            target.relative_to(BASE_DIR.resolve())
        except ValueError:
            self._json(403, {"error": "Forbidden."}); return
        if target.is_file(): self._serve_file(target, head=head)
        else: self._serve_file(BASE_DIR / "index.html", head=head)

    def do_POST(self):
        path = unquote(urlparse(self.path).path)
        if not self._origin_ok(): self._json(403, {"error": "Cross-origin request blocked."}); return
        try:
            body = self._body()
        except ValueError as exc:
            self._json(413, {"error": str(exc)}); return
        if path == "/api/auth/setup":
            # One-time administrator bootstrap; refuses to run after the first admin.
            data = json.loads(body.decode("utf-8") or "{}") if body else {}
            setup_secret = os.environ.get("ADMIN_SETUP_TOKEN", "")
            supplied_secret = str(data.get("setup_token", ""))
            if len(setup_secret) < 32 or not hmac.compare_digest(supplied_secret, setup_secret):
                self._json(403, {"error": "Invalid or missing setup token."}); return
            email = str(data.get("email", "")).strip().lower()
            password = str(data.get("password", ""))
            if not email or "@" not in email or len(password) < 12:
                self._json(400, {"error": "Enter a valid email and a password of at least 12 characters."}); return
            con = db_conn()
            try:
                if con.execute("SELECT 1 FROM admin_users LIMIT 1").fetchone() is not None:
                    self._json(409, {"error": "An administrator already exists. Setup is disabled."}); return
                con.execute("INSERT INTO admin_users(email,password_hash,display_name,created_at) VALUES(?,?,?,?)",
                    (email, hash_password(password), "Studio Admin", now_iso()))
                con.commit()
            finally:
                con.close()
            self._json(201, {"ok": True, "message": "Administrator created. Remove ADMIN_SETUP_TOKEN from Vercel now."}); return
        if path == "/api/auth/login":
            data = json.loads(body.decode("utf-8") or "{}") if body else {}
            email = str(data.get("email", "")).strip().lower()
            password = str(data.get("password", ""))
            con = db_conn(); row = con.execute("SELECT * FROM admin_users WHERE email=?", (email,)).fetchone(); con.close()
            if not row or not verify_password(password, row["password_hash"]):
                self._json(401, {"error": "The email or password is incorrect."}); return
            secret = os.environ.get("SESSION_SECRET", "")
            if len(secret) < 32:
                self._json(503, {"error": "SESSION_SECRET must be set to a random value of at least 32 characters."}); return
            session_data = {"admin_id": row["id"], "email": row["email"], "expires": int(time.time()) + SESSION_SECONDS}
            encoded = __import__("base64").urlsafe_b64encode(json.dumps(session_data, separators=(",", ":")).encode()).decode().rstrip("=")
            signature = hmac.new(secret.encode(), encoded.encode(), hashlib.sha256).hexdigest()
            token = encoded + "." + signature
            payload = json.dumps({"ok": True, "email": row["email"]}).encode("utf-8")
            self.send_response(200); self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload))); self.send_header("Cache-Control", "no-store")
            self._set_session_cookie(token); self.end_headers(); self.wfile.write(payload); return
        if path == "/api/auth/logout":
            if not self._session(): self._json(401, {"error": "Authentication required."}); return
            payload = b'{"ok":true}'
            self.send_response(200); self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload))); self._clear_session_cookie(); self.end_headers(); self.wfile.write(payload); return
        if path == "/api/admin/uploads":
            if not self._admin(): self._json(401, {"error": "Authentication required."}); return
            fields, files = parse_multipart(self.headers.get("Content-Type", ""), body)
            uploaded = files.get("file")
            if not uploaded: self._json(400, {"error": "Choose a file to upload."}); return
            try:
                meta = save_upload(uploaded[0], uploaded[1], uploaded[2], ALLOWED_GALLERY)
            except ValueError as exc:
                self._json(400, {"error": str(exc)}); return
            self._json(200, meta); return
        if path == "/api/public/reviews":
            fields, files = parse_multipart(self.headers.get("Content-Type", ""), body)
            name = fields.get("name", "").strip(); feedback = fields.get("feedback", "").strip()
            try: rating = int(fields.get("rating", "5"))
            except ValueError: rating = 0
            if not name or not feedback or not 1 <= rating <= 5:
                self._json(400, {"error": "Please add your name, feedback and a rating from 1 to 5."}); return
            photo_meta = None
            photo = files.get("photo")
            if photo and photo[0]:
                try: photo_meta = save_upload(photo[0], photo[1], photo[2], ALLOWED_IMAGE)
                except ValueError as exc: self._json(400, {"error": str(exc)}); return
            stamp = now_iso(); con = db_conn()
            con.execute("INSERT INTO reviews(id,name,rating,feedback,photo,status,review_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
                (str(uuid.uuid4()), name, rating, feedback, json.dumps(photo_meta) if photo_meta else None,
                 "Pending", stamp, stamp, stamp))
            con.commit(); con.close()
            self._json(201, {"ok": True, "status": "Pending"}); return
        self._json(404, {"error": "API route not found."})

    def do_PUT(self):
        path = unquote(urlparse(self.path).path)
        if not self._origin_ok(): self._json(403, {"error": "Cross-origin request blocked."}); return
        if path != "/api/admin/state": self._json(404, {"error": "API route not found."}); return
        if not self._admin(): self._json(401, {"error": "Authentication required."}); return
        try:
            body = self._body(); data = json.loads(body.decode("utf-8"))
            if not isinstance(data, dict): raise ValueError("Invalid data payload.")
            replace_state(data)
        except sqlite3.IntegrityError as exc:
            self._json(400, {"error": f"A record could not be saved: {exc}"}); return
        except (ValueError, json.JSONDecodeError) as exc:
            self._json(400, {"error": str(exc) or "Invalid data payload."}); return
        except Exception as exc:
            print("Save failed:", repr(exc)); self._json(500, {"error": "Could not save the studio records."}); return
        self._json(200, {"ok": True})

    def do_DELETE(self):
        path = unquote(urlparse(self.path).path)
        if not self._origin_ok(): self._json(403, {"error": "Cross-origin request blocked."}); return
        if path != "/api/admin/uploads": self._json(404, {"error": "API route not found."}); return
        if not self._admin(): self._json(401, {"error": "Authentication required."}); return
        try: data = json.loads(self._body().decode("utf-8") or "{}")
        except Exception: data = {}
        file_key = data.get("fileKey", "")
        if isinstance(file_key, str) and file_key.startswith("https://") and os.environ.get("BLOB_READ_WRITE_TOKEN"):
            try:
                from urllib.parse import urlparse
                from vercel.blob import sync as blob
                pathname = urlparse(file_key).path.lstrip("/")
                if pathname.startswith("studio-uploads/"):
                    blob.delete_blob(pathname)
            except Exception as exc:
                print("Blob delete failed:", repr(exc))
                self._json(502, {"error": "Could not delete the stored upload."}); return
        else:
            target = safe_upload_path(file_key)
            if target and target.exists(): target.unlink()
        self._json(200, {"ok": True})


def main():
    initialize_database()
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer((host, port), StudioHandler)
    server.daemon_threads = True
    print("\nShamit Makeup Artist Studio")
    print(f"Website: http://{'127.0.0.1' if host == '0.0.0.0' else host}:{port}")
    print(f"Admin:   http://127.0.0.1:{port}/admin/login")
    print("Database:", DB_PATH)
    print("Press Ctrl+C to stop the server.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server…")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
