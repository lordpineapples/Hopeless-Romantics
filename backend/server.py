import http.server
import json
import os
import re
import mimetypes
import urllib.parse
import urllib.request
from datetime import datetime, timezone
import secrets
import sys
import subprocess
import uuid
import email.parser
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db import (
    DEFAULT_ACTOR_PHOTO, DEFAULT_ACTRESS_PHOTO,
    get_db, hash_password, verify_password, needs_password_rehash,
    init_db, seed_db, compute_zodiac_sign, normalize_actor_gender, default_actor_photo,
    hash_email_lookup, encrypt_pii, decrypt_pii, hash_session_token
)
from tmdb_sync import search_tmdb, search_tmdb_actors, import_tmdb_title, import_tmdb_actor, is_tmdb_configured

PORT = 8080
PUBLIC_DIR = os.path.join(os.path.dirname(__file__), "..", "public")
UPLOAD_DIR = os.environ.get("UPLOAD_DIR") or os.path.join(PUBLIC_DIR, "uploads")
ALLOWED_UPLOAD_EXTS = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".heif", ".heic", ".avif", ".bmp"}
MAX_UPLOAD_BYTES = 15 * 1024 * 1024  # 15 MB
MUSIC_PROVIDERS = {"spotify", "apple_music", "youtube_music"}

def normalize_music_embed(provider: str, raw_url: str) -> tuple[str, str]:
    """Validate and normalize Spotify, Apple Music, or YouTube Music URLs to safe official HTTPS embed URLs."""
    provider = (provider or "").strip().lower()
    url_str = (raw_url or "").strip()
    if provider not in MUSIC_PROVIDERS:
        raise ValueError("Unsupported music provider. Choose spotify, apple_music, or youtube_music.")
    if not url_str:
        raise ValueError("Playlist or track URL is required.")
    if not url_str.startswith(("http://", "https://")):
        url_str = "https://" + url_str
    parsed = urllib.parse.urlparse(url_str)
    host = (parsed.netloc or "").lower()

    if provider == "spotify":
        if "spotify.com" not in host:
            raise ValueError("Please enter a valid Spotify URL (e.g. https://open.spotify.com/playlist/...)")
        path_parts = [p for p in parsed.path.split("/") if p and not p.startswith("intl-")]
        if path_parts and path_parts[0] == "embed":
            path_parts = path_parts[1:]
        if len(path_parts) < 2 or path_parts[0] not in ("playlist", "album", "track", "artist", "show", "episode"):
            raise ValueError("Spotify link must point to a playlist, album, track, or artist.")
        kind, item_id = path_parts[0], re.sub(r"[^A-Za-z0-9_-]", "", path_parts[1])
        if not item_id:
            raise ValueError("Invalid Spotify ID.")
        return f"https://open.spotify.com/{kind}/{item_id}", f"https://open.spotify.com/embed/{kind}/{item_id}?utm_source=generator"

    if provider == "apple_music":
        if "music.apple.com" not in host:
            raise ValueError("Please enter a valid Apple Music URL (e.g. https://music.apple.com/us/playlist/...)")
        clean_path = parsed.path or "/"
        if len(clean_path.strip("/").split("/")) < 2:
            raise ValueError("Apple Music link must point to a playlist, album, or station.")
        return f"https://music.apple.com{clean_path}", f"https://embed.music.apple.com{clean_path}"

    if not any(d in host for d in ("youtube.com", "youtu.be")):
        raise ValueError("Please enter a valid YouTube Music or YouTube URL (e.g. https://music.youtube.com/playlist?list=...)")
    qs = urllib.parse.parse_qs(parsed.query)
    list_id = re.sub(r"[^A-Za-z0-9_-]", "", (qs.get("list") or [""])[0])
    vid_id = re.sub(r"[^A-Za-z0-9_-]", "", (qs.get("v") or [""])[0])
    if not vid_id and "youtu.be" in host:
        vid_id = re.sub(r"[^A-Za-z0-9_-]", "", parsed.path.strip("/").split("/")[0])
    if list_id and not vid_id:
        return (
            f"https://music.youtube.com/playlist?list={list_id}",
            f"https://www.youtube.com/embed/videoseries?list={list_id}&loop=1"
        )
    if vid_id:
        clean_u = f"https://music.youtube.com/watch?v={vid_id}" + (f"&list={list_id}" if list_id else "")
        emb_u = f"https://www.youtube.com/embed/{vid_id}?loop=1&playlist={vid_id}" + (f"&list={list_id}" if list_id else "")
        return clean_u, emb_u
    raise ValueError("YouTube Music link must contain a playlist (?list=...) or track/video ID (?v=...).")

def row_to_dict(row):
    if row is None:
        return None
    return dict(row)

def rows_to_list(rows):
    return [dict(r) for r in rows]

def validate_password_strength(password: str):
    if not password or len(password) < 8:
        return "Password must be at least 8 characters long"
    if not re.search(r"\d", password):
        return "Password must contain at least 1 number"
    if not re.search(r"[^A-Za-z0-9\s]", password):
        return "Password must contain at least 1 special character (e.g. !@#$%^&*)"
    return None

class HPLRRequestHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PUBLIC_DIR, **kwargs)

    def log_message(self, format, *args):
        # Concise logging
        # print(f"[{datetime.now().strftime('%H:%M:%S')}] {args[0]}")
        pass

    def send_json(self, data, status=200):
        body = json.dumps(data, default=str).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, message, status=400):
        self.send_json({"error": message, "status": status}, status=status)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.end_headers()

    def get_auth_token(self):
        auth_header = self.headers.get("Authorization", "")
        if auth_header.startswith("Bearer "):
            return auth_header[7:].strip()
        # Fallback to cookie
        cookie_header = self.headers.get("Cookie", "")
        for item in cookie_header.split(";"):
            item = item.strip()
            if item.startswith("token="):
                return item[6:]
        return None

    def get_current_user(self):
        token = self.get_auth_token()
        if not token:
            return None
        hashed_tok = hash_session_token(token)
        conn = get_db()
        cur = conn.cursor()
        cur.execute("""
            SELECT u.* FROM users u
            JOIN sessions s ON u.id = s.user_id
            WHERE (s.token = ? OR s.token = ?) AND u.is_banned = 0
        """, (hashed_tok, token))
        user = cur.fetchone()
        conn.close()
        return dict(user) if user else None

    def parse_body_json(self):
        content_length = int(self.headers.get("Content-Length", 0))
        if content_length == 0:
            return {}
        raw = self.rfile.read(content_length).decode("utf-8")
        try:
            return json.loads(raw)
        except Exception:
            return {}

    def log_moderation(self, mod_id, action, target_info, reason="", conn=None):
        owns_conn = conn is None
        if owns_conn:
            conn = get_db()
        conn.execute("""
            INSERT INTO moderation_logs (moderator_id, action, target_info, reason)
            VALUES (?, ?, ?, ?)
        """, (mod_id, action, target_info, reason))
        if owns_conn:
            conn.commit()
            conn.close()

    def user_safe_payload(self, row, stats=None):
        u = dict(row)
        payload = {
            "id": u["id"],
            "username": u["username"],
            "display_name": u["display_name"],
            "role": u["role"],
            "email": decrypt_pii(u.get("email_encrypted") or "") or (u.get("email") or ""),
            "auth_provider": u.get("auth_provider") or "email",
            "avatar_url": u.get("avatar_url") or "",
            "banner_url": u.get("banner_url") or "",
            "bio": u.get("bio") or "",
            "zodiac_sign": u.get("zodiac_sign") or "",
            "bio_bg_color": u.get("bio_bg_color") or "",
            "notifications_enabled": bool(u.get("notifications_enabled", 1)),
            "notif_likes": bool(u.get("notif_likes", 1)),
            "notif_comments": bool(u.get("notif_comments", 1)),
            "notif_messages": bool(u.get("notif_messages", 1)),
            "notif_mentions": bool(u.get("notif_mentions", 1)),
            "private_profile": bool(u.get("private_profile", 0)),
            "show_online_status": bool(u.get("show_online_status", 1)),
            "music_autoplay": bool(u.get("music_autoplay", 1)),
            "created_at": u.get("created_at")
        }
        if stats is not None:
            payload["stats"] = stats
        return payload

    def create_notification(self, conn, recipient_id, actor_id, notif_type, target_type, target_id, message):
        if not recipient_id or not actor_id or recipient_id == actor_id:
            return
        cur = conn.cursor()
        cur.execute("""
            SELECT notifications_enabled, notif_likes, notif_comments, notif_messages, notif_mentions
            FROM users WHERE id = ?
        """, (recipient_id,))
        prefs = cur.fetchone()
        if prefs:
            if not prefs["notifications_enabled"]:
                return
            pref_col = {
                "like": "notif_likes",
                "comment": "notif_comments",
                "message": "notif_messages",
                "mention": "notif_mentions",
            }.get(notif_type)
            if pref_col and not prefs[pref_col]:
                return
        conn.execute("""
            INSERT INTO notifications (user_id, actor_id, type, target_type, target_id, message)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (recipient_id, actor_id, notif_type, target_type, target_id, message))

    def notify_mentions(self, conn, text, actor_user, target_type, target_id, context_label):
        if not text or not actor_user:
            return
        usernames = set(re.findall(r"@([A-Za-z0-9_]+)", text))
        if not usernames:
            return
        cur = conn.cursor()
        for uname in usernames:
            cur.execute("SELECT id, username FROM users WHERE username = ? AND is_banned = 0", (uname,))
            target = cur.fetchone()
            if target and target["id"] != actor_user["id"]:
                self.create_notification(
                    conn,
                    target["id"],
                    actor_user["id"],
                    "mention",
                    target_type,
                    target_id,
                    f"@{actor_user['username']} tagged you in {context_label}"
                )

    def handle_file_upload(self, user):
        if not user:
            self.send_error_json("Unauthorized", 401)
            return
        content_length = int(self.headers.get("Content-Length", 0))
        if content_length <= 0 or content_length > MAX_UPLOAD_BYTES:
            self.send_error_json("File must be between 1 byte and 15 MB", 400)
            return
        content_type = self.headers.get("Content-Type", "")
        raw_body = self.rfile.read(content_length)

        file_bytes = None
        orig_filename = "upload.png"

        if "multipart/form-data" in content_type:
            header_bytes = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("utf-8")
            msg = email.parser.BytesParser().parsebytes(header_bytes + raw_body)
            if msg.is_multipart():
                for part in msg.get_payload():
                    disp = part.get("Content-Disposition", "")
                    if "filename=" in disp or part.get_filename():
                        orig_filename = part.get_filename() or "upload.png"
                        file_bytes = part.get_payload(decode=True)
                        break
        else:
            self.send_error_json("Expected multipart/form-data upload", 400)
            return

        if not file_bytes:
            self.send_error_json("No file data received", 400)
            return

        ext = os.path.splitext(orig_filename)[1].lower()
        if ext not in ALLOWED_UPLOAD_EXTS:
            self.send_error_json(f"Unsupported image type '{ext}'. Allowed: {', '.join(sorted(ALLOWED_UPLOAD_EXTS))}", 400)
            return

        os.makedirs(UPLOAD_DIR, exist_ok=True)
        unique_id = uuid.uuid4().hex[:16]
        saved_name = f"{unique_id}{ext}"
        saved_path = os.path.join(UPLOAD_DIR, saved_name)
        with open(saved_path, "wb") as f:
            f.write(file_bytes)

        # Convert HEIF/HEIC to JPEG via macOS sips so all browsers display it cleanly
        if ext in (".heif", ".heic"):
            jpg_name = f"{unique_id}.jpg"
            jpg_path = os.path.join(UPLOAD_DIR, jpg_name)
            try:
                subprocess.run(
                    ["sips", "-s", "format", "jpeg", saved_path, "--out", jpg_path],
                    check=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL
                )
                os.remove(saved_path)
                saved_name = jpg_name
            except Exception:
                # Keep original file if sips conversion fails
                pass

        self.send_json({"url": f"/uploads/{saved_name}", "success": True})

    def enrich_pitch_cast(self, cur, p_dict):
        raw_list = []
        try:
            raw_list = json.loads(p_dict.get("supporting_cast_json") or "[]")
        except Exception:
            raw_list = []

        cast_members = []
        for entry in raw_list:
            if isinstance(entry, dict):
                item = dict(entry)
                if item.get("actor_id"):
                    cur.execute("SELECT name, photo_url, gender FROM actors WHERE id = ?", (item["actor_id"],))
                    act_row = cur.fetchone()
                    if act_row:
                        item["actor_name"] = act_row["name"]
                        item["gender"] = act_row["gender"] or ""
                        item["photo_url"] = act_row["photo_url"] or item.get("photo_url") or default_actor_photo(act_row["gender"])
                        item["actor_photo"] = item["photo_url"]
                else:
                    item["actor_photo"] = item.get("photo_url", "")
                cast_members.append(item)

        # Backwards-compat for legacy pitches that put leads in columns and only extras in supporting_cast_json
        legacy_leads = []
        if p_dict.get("lead1_name") and not any(c.get("actor_id") == p_dict.get("lead1_actor_id") and p_dict.get("lead1_actor_id") for c in cast_members):
            legacy_leads.append({
                "actor_id": p_dict.get("lead1_actor_id"),
                "actor_name": p_dict.get("lead1_name"),
                "photo_url": p_dict.get("lead1_photo", ""),
                "actor_photo": p_dict.get("lead1_photo", ""),
                "role_name": p_dict.get("lead1_role_name", "Lead 1"),
                "role_type": "Lead",
                "is_custom": False
            })
        if p_dict.get("lead2_name") and not any(c.get("actor_id") == p_dict.get("lead2_actor_id") and p_dict.get("lead2_actor_id") for c in cast_members):
            legacy_leads.append({
                "actor_id": p_dict.get("lead2_actor_id"),
                "actor_name": p_dict.get("lead2_name"),
                "photo_url": p_dict.get("lead2_photo", ""),
                "actor_photo": p_dict.get("lead2_photo", ""),
                "role_name": p_dict.get("lead2_role_name", "Lead 2"),
                "role_type": "Lead",
                "is_custom": False
            })

        full_cast = legacy_leads + cast_members
        p_dict["cast_members"] = full_cast[:10]
        p_dict["supporting_cast"] = cast_members

        # Populate lead1/lead2 display fields even when lead actors are custom (not in catalog)
        if not p_dict.get("lead1_name") and len(full_cast) > 0:
            p_dict["lead1_name"] = full_cast[0].get("actor_name", "Lead 1")
            p_dict["lead1_gender"] = full_cast[0].get("gender", "")
            p_dict["lead1_photo"] = full_cast[0].get("photo_url", "")
            p_dict["lead1_role_name"] = full_cast[0].get("role_name", "")
        if not p_dict.get("lead2_name") and len(full_cast) > 1:
            p_dict["lead2_name"] = full_cast[1].get("actor_name", "Lead 2")
            p_dict["lead2_gender"] = full_cast[1].get("gender", "")
            p_dict["lead2_photo"] = full_cast[1].get("photo_url", "")
            p_dict["lead2_role_name"] = full_cast[1].get("role_name", "")
        return p_dict

    # ==========================================
    # GET Endpoints
    # ==========================================
    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        if path.startswith("/api/"):
            self.handle_api_get(path, query)
        elif path.startswith("/uploads/"):
            fname = os.path.basename(urllib.parse.unquote(path[len("/uploads/"):]))
            candidate = os.path.join(UPLOAD_DIR, fname) if fname else ""
            if not candidate or not os.path.isfile(candidate):
                candidate = os.path.join(PUBLIC_DIR, "uploads", fname) if fname else ""
            if candidate and os.path.isfile(candidate):
                ctype, _ = mimetypes.guess_type(candidate)
                with open(candidate, "rb") as f:
                    raw = f.read()
                self.send_response(200)
                self.send_header("Content-Type", ctype or "application/octet-stream")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Cache-Control", "public, max-age=86400")
                self.end_headers()
                self.wfile.write(raw)
            else:
                self.send_error_json("File not found", 404)
        else:
            # Serve static files, fallback to index.html for SPA client-side routes
            requested_file = os.path.join(PUBLIC_DIR, path.lstrip("/"))
            if os.path.exists(requested_file) and not os.path.isdir(requested_file):
                super().do_GET()
            else:
                # Return index.html
                index_path = os.path.join(PUBLIC_DIR, "index.html")
                if os.path.exists(index_path):
                    self.send_response(200)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Cache-Control", "no-cache")
                    with open(index_path, "rb") as f:
                        data = f.read()
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                else:
                    self.send_error_json("Not found", 404)

    def handle_api_get(self, path, query):
        user = self.get_current_user()
        conn = get_db()
        cur = conn.cursor()

        try:
            # 1. /api/auth/me
            if path == "/api/auth/me":
                if not user:
                    self.send_json({"user": None})
                    return
                # Get user stats
                cur.execute("SELECT COUNT(*) FROM user_media_ratings WHERE user_id = ?", (user["id"],))
                ratings_count = cur.fetchone()[0]
                cur.execute("SELECT COUNT(*) FROM user_media_ratings WHERE user_id = ? AND status = 'to_be_watched'", (user["id"],))
                tbw_count = cur.fetchone()[0]
                cur.execute("SELECT COUNT(*) FROM custom_pitches WHERE author_id = ?", (user["id"],))
                pitches_count = cur.fetchone()[0]
                cur.execute("SELECT COUNT(*) FROM user_follows WHERE following_id = ?", (user["id"],))
                followers_count = cur.fetchone()[0]
                cur.execute("SELECT COUNT(*) FROM user_follows WHERE follower_id = ?", (user["id"],))
                following_count = cur.fetchone()[0]

                user_safe = self.user_safe_payload(user, {
                    "ratings_count": ratings_count,
                    "tbw_count": tbw_count,
                    "pitches_count": pitches_count,
                    "followers_count": followers_count,
                    "following_count": following_count
                })
                self.send_json({"user": user_safe})
                return

            # 1a. /api/auth/providers
            if path == "/api/auth/providers":
                self.send_json({
                    "google": {
                        "client_id": os.environ.get("GOOGLE_CLIENT_ID", ""),
                        "oauth_configured": bool(os.environ.get("GOOGLE_CLIENT_ID"))
                    },
                    "apple": {
                        "client_id": os.environ.get("APPLE_CLIENT_ID", ""),
                        "oauth_configured": bool(os.environ.get("APPLE_CLIENT_ID"))
                    }
                })
                return

            # 1b. /api/friends (Mutual follows: users who follow you and you follow back)
            if path == "/api/friends":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                cur.execute("""
                    SELECT u.id, u.username, u.display_name, u.role, u.avatar_url, u.bio, u.show_online_status
                    FROM users u
                    JOIN user_follows f_out ON f_out.following_id = u.id AND f_out.follower_id = ?
                    JOIN user_follows f_in ON f_in.follower_id = u.id AND f_in.following_id = ?
                    WHERE u.is_banned = 0
                      AND u.id != ?
                      AND NOT EXISTS (
                          SELECT 1 FROM user_blocks b
                          WHERE (b.blocker_id = ? AND b.blocked_id = u.id)
                             OR (b.blocker_id = u.id AND b.blocked_id = ?)
                      )
                    ORDER BY u.display_name ASC, u.username ASC
                """, (user["id"], user["id"], user["id"], user["id"], user["id"]))
                friends = rows_to_list(cur.fetchall())
                self.send_json({"friends": friends})
                return

            # 2. /api/users
            if path == "/api/users":
                search = query.get("search", [""])[0].strip()
                sql = "SELECT id, username, display_name, role, avatar_url, bio FROM users WHERE is_banned = 0"
                params = []
                if search:
                    sql += " AND (username LIKE ? OR display_name LIKE ?)"
                    params.extend([f"%{search}%", f"%{search}%"])
                sql += " ORDER BY username ASC LIMIT 50"
                cur.execute(sql, params)
                users = rows_to_list(cur.fetchall())
                self.send_json({"users": users})
                return

            # 3. /api/users/<username>
            m_user = re.match(r"^/api/users/([^/]+)$", path)
            if m_user:
                username = urllib.parse.unquote(m_user.group(1))
                cur.execute("SELECT id, username, display_name, role, avatar_url, banner_url, bio, zodiac_sign, bio_bg_color, music_autoplay, is_banned, created_at FROM users WHERE username = ?", (username,))
                u = cur.fetchone()
                if not u:
                    self.send_error_json("User not found", 404)
                    return
                u_dict = dict(u)
                u_dict["music_autoplay"] = bool(u_dict.get("music_autoplay", 1))

                cur.execute("""
                    SELECT provider, account_label, profile_url
                    FROM user_music_links
                    WHERE user_id = ? AND is_connected = 1
                    ORDER BY provider ASC
                """, (u_dict["id"],))
                u_dict["connected_music_apps"] = rows_to_list(cur.fetchall())

                cur.execute("""
                    SELECT id, provider, title, playlist_url, embed_url
                    FROM user_music_playlists
                    WHERE user_id = ? AND is_active = 1
                    ORDER BY id DESC LIMIT 1
                """, (u_dict["id"],))
                active_pl = cur.fetchone()
                u_dict["active_music_playlist"] = dict(active_pl) if active_pl else None

                # Stats
                cur.execute("SELECT COUNT(*) FROM user_media_ratings WHERE user_id = ? AND score > 0", (u_dict["id"],))
                u_dict["ratings_count"] = cur.fetchone()[0]
                cur.execute("SELECT COUNT(*) FROM user_media_ratings WHERE user_id = ?", (u_dict["id"],))
                u_dict["watched_total_count"] = cur.fetchone()[0]
                cur.execute("SELECT COUNT(*) FROM user_media_ratings WHERE user_id = ? AND status = 'to_be_watched'", (u_dict["id"],))
                u_dict["tbw_count"] = cur.fetchone()[0]
                cur.execute("SELECT COUNT(*) FROM user_media_ratings WHERE user_id = ? AND status = 'watching'", (u_dict["id"],))
                u_dict["watching_count"] = cur.fetchone()[0]
                cur.execute("SELECT COUNT(*) FROM user_media_ratings WHERE user_id = ? AND status = 'completed'", (u_dict["id"],))
                u_dict["completed_count"] = cur.fetchone()[0]
                cur.execute("SELECT COUNT(*) FROM user_media_ratings WHERE user_id = ? AND status = 'dropped'", (u_dict["id"],))
                u_dict["dropped_count"] = cur.fetchone()[0]
                cur.execute("SELECT COUNT(*) FROM custom_pitches WHERE author_id = ?", (u_dict["id"],))
                u_dict["pitches_count"] = cur.fetchone()[0]
                cur.execute("SELECT COUNT(*) FROM user_follows WHERE following_id = ?", (u_dict["id"],))
                u_dict["followers_count"] = cur.fetchone()[0]
                cur.execute("SELECT COUNT(*) FROM user_follows WHERE follower_id = ?", (u_dict["id"],))
                u_dict["following_count"] = cur.fetchone()[0]

                # Check if current user is following or blocked
                u_dict["is_following"] = False
                u_dict["is_blocked"] = False
                if user:
                    cur.execute("SELECT 1 FROM user_follows WHERE follower_id = ? AND following_id = ?", (user["id"], u_dict["id"]))
                    u_dict["is_following"] = bool(cur.fetchone())
                    cur.execute("SELECT 1 FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?", (user["id"], u_dict["id"]))
                    u_dict["is_blocked"] = bool(cur.fetchone())

                self.send_json({"user": u_dict})
                return

            # 3b. /api/users/<username>/followers & /api/users/<username>/following
            m_ufollows = re.match(r"^/api/users/([^/]+)/(followers|following)$", path)
            if m_ufollows:
                username = urllib.parse.unquote(m_ufollows.group(1))
                kind = m_ufollows.group(2)
                cur.execute("SELECT id FROM users WHERE username = ?", (username,))
                target_u = cur.fetchone()
                if not target_u:
                    self.send_error_json("User not found", 404)
                    return
                if kind == "followers":
                    cur.execute("""
                        SELECT u.id, u.username, u.display_name, u.avatar_url, u.role, u.zodiac_sign
                        FROM user_follows f
                        JOIN users u ON f.follower_id = u.id
                        WHERE f.following_id = ? AND u.is_banned = 0
                        ORDER BY u.display_name ASC, u.username ASC
                    """, (target_u["id"],))
                else:
                    cur.execute("""
                        SELECT u.id, u.username, u.display_name, u.avatar_url, u.role, u.zodiac_sign
                        FROM user_follows f
                        JOIN users u ON f.following_id = u.id
                        WHERE f.follower_id = ? AND u.is_banned = 0
                        ORDER BY u.display_name ASC, u.username ASC
                    """, (target_u["id"],))
                self.send_json({"users": rows_to_list(cur.fetchall())})
                return

            # 4. /api/users/<username>/watchlist
            m_wl = re.match(r"^/api/users/([^/]+)/watchlist$", path)
            if m_wl:
                username = urllib.parse.unquote(m_wl.group(1))
                cur.execute("SELECT id FROM users WHERE username = ?", (username,))
                u = cur.fetchone()
                if not u:
                    self.send_error_json("User not found", 404)
                    return
                u_id = u["id"]
                status_filter = query.get("status", [""])[0]

                sql = """
                    SELECT r.*, m.title, m.type, m.poster_url, m.release_year, m.runtime_or_episodes, m.tropes
                    FROM user_media_ratings r
                    JOIN media_items m ON r.media_id = m.id
                    WHERE r.user_id = ?
                """
                params = [u_id]
                if status_filter:
                    sql += " AND r.status = ?"
                    params.append(status_filter)
                sql += " ORDER BY r.updated_at DESC"
                cur.execute(sql, params)
                items = rows_to_list(cur.fetchall())
                self.send_json({"watchlist": items})
                return

            # 5. /api/users/<username>/pitches
            m_upitches = re.match(r"^/api/users/([^/]+)/pitches$", path)
            if m_upitches:
                username = urllib.parse.unquote(m_upitches.group(1))
                cur.execute("SELECT id FROM users WHERE username = ?", (username,))
                u = cur.fetchone()
                if not u:
                    self.send_error_json("User not found", 404)
                    return
                cur.execute("""
                    SELECT p.*, u.username as author_username, u.display_name as author_name, u.avatar_url as author_avatar,
                           a1.name as lead1_name, a1.photo_url as lead1_photo, a1.gender as lead1_gender,
                           a2.name as lead2_name, a2.photo_url as lead2_photo, a2.gender as lead2_gender,
                           (SELECT COUNT(*) FROM likes WHERE target_type = 'pitch' AND target_id = p.id) as likes_count,
                           (SELECT COUNT(*) FROM pitch_comments WHERE pitch_id = p.id) as comments_count
                    FROM custom_pitches p
                    JOIN users u ON p.author_id = u.id
                    LEFT JOIN actors a1 ON p.lead1_actor_id = a1.id
                    LEFT JOIN actors a2 ON p.lead2_actor_id = a2.id
                    WHERE p.author_id = ?
                    ORDER BY p.created_at DESC
                """, (u["id"],))
                pitches = rows_to_list(cur.fetchall())
                for p in pitches:
                    self.enrich_pitch_cast(cur, p)
                self.send_json({"pitches": pitches})
                return

            # 6. /api/users/blocked
            if path == "/api/users_blocked/list":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                cur.execute("""
                    SELECT u.id, u.username, u.display_name, u.avatar_url
                    FROM user_blocks b
                    JOIN users u ON b.blocked_id = u.id
                    WHERE b.blocker_id = ?
                """, (user["id"],))
                blocked = rows_to_list(cur.fetchall())
                self.send_json({"blocked_users": blocked})
                return

            # 7. /api/tags (Distinct searchable tags across all media items)
            if path == "/api/tags":
                cur.execute("SELECT tropes FROM media_items WHERE tropes IS NOT NULL AND tropes != ''")
                seen = {}
                for r in cur.fetchall():
                    for raw_t in r["tropes"].split(","):
                        clean = raw_t.strip()
                        if clean and clean.lower() not in seen:
                            seen[clean.lower()] = clean
                tags = sorted(seen.values(), key=lambda x: x.lower())
                self.send_json({"tags": tags})
                return

            # 7b. /api/media (Catalog & Rankings)
            if path == "/api/media":
                m_type = query.get("type", ["all"])[0]
                trope = query.get("tag", query.get("trope", [""]))[0]
                sort = query.get("sort", ["rating"])[0]
                search = query.get("search", [""])[0].strip()

                sql = """
                    SELECT m.*,
                           ROUND(AVG(NULLIF(r.score, 0)), 1) as avg_score,
                           COUNT(NULLIF(r.score, 0)) as reviews_count
                    FROM media_items m
                    LEFT JOIN user_media_ratings r ON m.id = r.media_id
                    WHERE 1=1
                """
                params = []
                if m_type in ("movie", "tv"):
                    sql += " AND m.type = ?"
                    params.append(m_type)
                if trope:
                    sql += " AND m.tropes LIKE ?"
                    params.append(f"%{trope}%")
                if search:
                    sql += " AND (m.title LIKE ? OR m.director LIKE ? OR m.synopsis LIKE ?)"
                    params.extend([f"%{search}%", f"%{search}%", f"%{search}%"])

                sql += " GROUP BY m.id"

                if sort == "rating":
                    sql += " ORDER BY avg_score DESC NULLS LAST, reviews_count DESC, m.release_year DESC"
                elif sort == "popular":
                    sql += " ORDER BY reviews_count DESC, avg_score DESC NULLS LAST"
                elif sort == "newest":
                    sql += " ORDER BY m.release_year DESC, m.id DESC"
                elif sort == "title":
                    sql += " ORDER BY m.title ASC"
                else:
                    sql += " ORDER BY avg_score DESC NULLS LAST"

                cur.execute(sql, params)
                items = rows_to_list(cur.fetchall())

                # If logged in, get user's status for each item
                if user:
                    cur.execute("SELECT media_id, score, status FROM user_media_ratings WHERE user_id = ?", (user["id"],))
                    user_ratings = {r["media_id"]: dict(r) for r in cur.fetchall()}
                    for item in items:
                        if item["id"] in user_ratings:
                            item["user_score"] = user_ratings[item["id"]]["score"]
                            item["user_status"] = user_ratings[item["id"]]["status"]
                        else:
                            item["user_score"] = None
                            item["user_status"] = None

                self.send_json({"media": items})
                return

            # 8. /api/media/<id>
            m_media_detail = re.match(r"^/api/media/(\d+)$", path)
            if m_media_detail:
                media_id = int(m_media_detail.group(1))
                cur.execute("""
                    SELECT m.*,
                           ROUND(AVG(NULLIF(r.score, 0)), 1) as avg_score,
                           COUNT(NULLIF(r.score, 0)) as reviews_count
                    FROM media_items m
                    LEFT JOIN user_media_ratings r ON m.id = r.media_id
                    WHERE m.id = ?
                    GROUP BY m.id
                """, (media_id,))
                item = cur.fetchone()
                if not item:
                    self.send_error_json("Media item not found", 404)
                    return
                item_dict = dict(item)

                # Fetch cast
                cur.execute("""
                    SELECT a.id, a.name, a.photo_url, a.gender, mc.character_name, mc.is_lead
                    FROM media_cast mc
                    JOIN actors a ON mc.actor_id = a.id
                    WHERE mc.media_id = ?
                    ORDER BY mc.is_lead DESC, a.name ASC
                """, (media_id,))
                item_dict["cast"] = rows_to_list(cur.fetchall())

                # Fetch reviews
                cur.execute("""
                    SELECT r.*, u.username, u.display_name, u.avatar_url, u.role
                    FROM user_media_ratings r
                    JOIN users u ON r.user_id = u.id
                    WHERE r.media_id = ? AND (r.review_text != '' OR r.review_title != '')
                    ORDER BY r.updated_at DESC
                """, (media_id,))
                item_dict["reviews"] = rows_to_list(cur.fetchall())

                # Fetch general comments on this movie/TV show
                cur.execute("""
                    SELECT mc.*, u.username as author_username, u.display_name as author_name, u.avatar_url as author_avatar, u.role as author_role
                    FROM media_comments mc
                    JOIN users u ON mc.author_id = u.id
                    WHERE mc.media_id = ?
                    ORDER BY mc.created_at ASC
                """, (media_id,))
                item_dict["comments"] = rows_to_list(cur.fetchall())

                # Current user rating
                item_dict["user_rating"] = None
                if user:
                    cur.execute("SELECT * FROM user_media_ratings WHERE user_id = ? AND media_id = ?", (user["id"], media_id))
                    ur = cur.fetchone()
                    if ur:
                        item_dict["user_rating"] = dict(ur)

                self.send_json({"media": item_dict})
                return

            # 8b. /api/search (Unified search across movies/shows and actors)
            if path == "/api/search":
                q = query.get("q", [""])[0].strip()
                media_sql = """
                    SELECT m.*,
                           ROUND(AVG(NULLIF(r.score, 0)), 1) as avg_score,
                           COUNT(NULLIF(r.score, 0)) as reviews_count
                    FROM media_items m
                    LEFT JOIN user_media_ratings r ON m.id = r.media_id
                    WHERE 1=1
                """
                media_params = []
                if q:
                    media_sql += """ AND (
                        m.title LIKE ? OR m.director LIKE ? OR m.tropes LIKE ? OR m.synopsis LIKE ?
                        OR EXISTS (
                            SELECT 1 FROM media_cast mc
                            JOIN actors a ON mc.actor_id = a.id
                            WHERE mc.media_id = m.id AND a.name LIKE ?
                        )
                    )"""
                    media_params.extend([f"%{q}%", f"%{q}%", f"%{q}%", f"%{q}%", f"%{q}%"])
                media_sql += " GROUP BY m.id ORDER BY avg_score DESC NULLS LAST, m.release_year DESC"
                cur.execute(media_sql, media_params)
                media_results = rows_to_list(cur.fetchall())

                if user:
                    cur.execute("SELECT media_id, score, status FROM user_media_ratings WHERE user_id = ?", (user["id"],))
                    user_ratings = {r["media_id"]: dict(r) for r in cur.fetchall()}
                    for item in media_results:
                        if item["id"] in user_ratings:
                            item["user_score"] = user_ratings[item["id"]]["score"]
                            item["user_status"] = user_ratings[item["id"]]["status"]
                        else:
                            item["user_score"] = None
                            item["user_status"] = None

                actor_sql = "SELECT * FROM actors WHERE 1=1"
                actor_params = []
                if q:
                    actor_sql += " AND (name LIKE ? OR notable_works LIKE ? OR bio LIKE ?)"
                    actor_params.extend([f"%{q}%", f"%{q}%", f"%{q}%"])
                actor_sql += " ORDER BY name ASC"
                cur.execute(actor_sql, actor_params)
                actor_results = rows_to_list(cur.fetchall())

                self.send_json({"media": media_results, "actors": actor_results, "query": q})
                return

            # 9. /api/actors
            if path == "/api/actors":
                search = query.get("search", [""])[0].strip()
                sql = "SELECT * FROM actors WHERE 1=1"
                params = []
                if search:
                    sql += " AND (name LIKE ? OR notable_works LIKE ?)"
                    params.extend([f"%{search}%", f"%{search}%"])
                sql += " ORDER BY name ASC"
                cur.execute(sql, params)
                actors = rows_to_list(cur.fetchall())
                self.send_json({"actors": actors})
                return

            # 10. /api/actors/<id>
            m_act = re.match(r"^/api/actors/(\d+)$", path)
            if m_act:
                act_id = int(m_act.group(1))
                cur.execute("SELECT * FROM actors WHERE id = ?", (act_id,))
                act = cur.fetchone()
                if not act:
                    self.send_error_json("Actor not found", 404)
                    return
                act_dict = dict(act)
                # Associated media
                cur.execute("""
                    SELECT m.id, m.title, m.type, m.poster_url, m.release_year, mc.character_name, mc.is_lead
                    FROM media_cast mc
                    JOIN media_items m ON mc.media_id = m.id
                    WHERE mc.actor_id = ?
                    ORDER BY m.release_year DESC
                """, (act_id,))
                act_dict["filmography"] = rows_to_list(cur.fetchall())

                # Actor page comments
                cur.execute("""
                    SELECT ac.*, u.username as author_username, u.display_name as author_name, u.avatar_url as author_avatar, u.role as author_role
                    FROM actor_comments ac
                    JOIN users u ON ac.author_id = u.id
                    WHERE ac.actor_id = ?
                    ORDER BY ac.created_at ASC
                """, (act_id,))
                act_dict["comments"] = rows_to_list(cur.fetchall())

                self.send_json({"actor": act_dict})
                return

            # 11. /api/boards
            if path == "/api/boards":
                cur.execute("""
                    SELECT c.*,
                           COUNT(DISTINCT t.id) as threads_count,
                           COUNT(DISTINCT tc.id) as comments_count
                    FROM discussion_categories c
                    LEFT JOIN forum_threads t ON c.id = t.category_id
                    LEFT JOIN thread_comments tc ON t.id = tc.thread_id
                    GROUP BY c.id
                    ORDER BY c.display_order ASC
                """)
                boards = rows_to_list(cur.fetchall())
                self.send_json({"boards": boards})
                return

            # 12. /api/boards/<slug>
            m_bslug = re.match(r"^/api/boards/([^/]+)$", path)
            if m_bslug:
                slug = m_bslug.group(1)
                cur.execute("SELECT * FROM discussion_categories WHERE slug = ?", (slug,))
                cat = cur.fetchone()
                if not cat:
                    self.send_error_json("Board not found", 404)
                    return
                cat_dict = dict(cat)

                cur.execute("""
                    SELECT t.*,
                           u.username as author_username, u.display_name as author_name, u.avatar_url as author_avatar, u.role as author_role,
                           m.title as media_title,
                           (SELECT COUNT(*) FROM thread_comments WHERE thread_id = t.id) as comments_count,
                           (SELECT COUNT(*) FROM likes WHERE target_type = 'thread' AND target_id = t.id) as likes_count
                    FROM forum_threads t
                    JOIN users u ON t.author_id = u.id
                    LEFT JOIN media_items m ON t.media_id = m.id
                    WHERE t.category_id = ?
                    ORDER BY t.is_pinned DESC, t.created_at DESC
                """, (cat_dict["id"],))
                threads = rows_to_list(cur.fetchall())
                cat_dict["threads"] = threads
                self.send_json({"board": cat_dict})
                return

            # 13. /api/threads/<id>
            m_thread = re.match(r"^/api/threads/(\d+)$", path)
            if m_thread:
                thread_id = int(m_thread.group(1))
                # Increment view count
                conn.execute("UPDATE forum_threads SET views_count = views_count + 1 WHERE id = ?", (thread_id,))
                conn.commit()

                cur.execute("""
                    SELECT t.*, c.title as category_title, c.slug as category_slug,
                           u.username as author_username, u.display_name as author_name, u.avatar_url as author_avatar, u.role as author_role,
                           m.title as media_title, m.poster_url as media_poster,
                           (SELECT COUNT(*) FROM likes WHERE target_type = 'thread' AND target_id = t.id) as likes_count
                    FROM forum_threads t
                    JOIN discussion_categories c ON t.category_id = c.id
                    JOIN users u ON t.author_id = u.id
                    LEFT JOIN media_items m ON t.media_id = m.id
                    WHERE t.id = ?
                """, (thread_id,))
                t = cur.fetchone()
                if not t:
                    self.send_error_json("Thread not found", 404)
                    return
                t_dict = dict(t)

                if user:
                    cur.execute("SELECT 1 FROM likes WHERE user_id = ? AND target_type = 'thread' AND target_id = ?", (user["id"], thread_id))
                    t_dict["is_liked"] = bool(cur.fetchone())

                # Comments
                cur.execute("""
                    SELECT tc.*, u.username as author_username, u.display_name as author_name, u.avatar_url as author_avatar, u.role as author_role,
                           (SELECT COUNT(*) FROM likes WHERE target_type = 'comment' AND target_id = tc.id) as likes_count
                    FROM thread_comments tc
                    JOIN users u ON tc.author_id = u.id
                    WHERE tc.thread_id = ?
                    ORDER BY tc.created_at ASC
                """, (thread_id,))
                comments = rows_to_list(cur.fetchall())
                if user:
                    cur.execute("SELECT target_id FROM likes WHERE user_id = ? AND target_type = 'comment'", (user["id"],))
                    liked_comments = {r[0] for r in cur.fetchall()}
                    for c in comments:
                        c["is_liked"] = c["id"] in liked_comments
                t_dict["comments"] = comments

                self.send_json({"thread": t_dict})
                return

            # 14. /api/feed (Social Feed)
            if path == "/api/feed":
                cur.execute("""
                    SELECT p.*,
                           u.username as author_username, u.display_name as author_name, u.avatar_url as author_avatar, u.role as author_role,
                           m.title as media_title, m.poster_url as media_poster,
                           (SELECT COUNT(*) FROM likes WHERE target_type = 'feed_post' AND target_id = p.id) as likes_count,
                           (SELECT COUNT(*) FROM feed_post_comments WHERE post_id = p.id) as comments_count
                    FROM feed_posts p
                    JOIN users u ON p.author_id = u.id
                    LEFT JOIN media_items m ON p.media_id = m.id
                    ORDER BY p.created_at DESC
                    LIMIT 40
                """)
                posts = rows_to_list(cur.fetchall())
                if user:
                    cur.execute("SELECT target_id FROM likes WHERE user_id = ? AND target_type = 'feed_post'", (user["id"],))
                    liked_posts = {r[0] for r in cur.fetchall()}
                    for p in posts:
                        p["is_liked"] = p["id"] in liked_posts

                # Comments for each post
                for p in posts:
                    cur.execute("""
                        SELECT c.*, u.username as author_username, u.display_name as author_name, u.avatar_url as author_avatar
                        FROM feed_post_comments c
                        JOIN users u ON c.author_id = u.id
                        WHERE c.post_id = ?
                        ORDER BY c.created_at ASC
                    """, (p["id"],))
                    p["comments"] = rows_to_list(cur.fetchall())

                self.send_json({"feed": posts})
                return

            # 15. /api/pitches ("Create Your Own Rom-Com" Pitch Studio)
            if path == "/api/pitches":
                sort = query.get("sort", ["newest"])[0]
                sql = """
                    SELECT p.*,
                           u.username as author_username, u.display_name as author_name, u.avatar_url as author_avatar, u.role as author_role,
                           a1.name as lead1_name, a1.photo_url as lead1_photo, a1.gender as lead1_gender,
                           a2.name as lead2_name, a2.photo_url as lead2_photo, a2.gender as lead2_gender,
                           (SELECT COUNT(*) FROM likes WHERE target_type = 'pitch' AND target_id = p.id) as likes_count,
                           (SELECT COUNT(*) FROM pitch_comments WHERE pitch_id = p.id) as comments_count
                    FROM custom_pitches p
                    JOIN users u ON p.author_id = u.id
                    LEFT JOIN actors a1 ON p.lead1_actor_id = a1.id
                    LEFT JOIN actors a2 ON p.lead2_actor_id = a2.id
                """
                if sort == "top":
                    sql += " ORDER BY likes_count DESC, p.created_at DESC"
                else:
                    sql += " ORDER BY p.created_at DESC"

                cur.execute(sql)
                pitches = rows_to_list(cur.fetchall())
                for p in pitches:
                    self.enrich_pitch_cast(cur, p)
                if user:
                    cur.execute("SELECT target_id FROM likes WHERE user_id = ? AND target_type = 'pitch'", (user["id"],))
                    liked_pitches = {r[0] for r in cur.fetchall()}
                    for p in pitches:
                        p["is_liked"] = p["id"] in liked_pitches
                self.send_json({"pitches": pitches})
                return

            # 16. /api/pitches/<id>
            m_pitch = re.match(r"^/api/pitches/(\d+)$", path)
            if m_pitch:
                p_id = int(m_pitch.group(1))
                cur.execute("""
                    SELECT p.*,
                           u.username as author_username, u.display_name as author_name, u.avatar_url as author_avatar, u.role as author_role,
                           a1.name as lead1_name, a1.photo_url as lead1_photo, a1.gender as lead1_gender,
                           a2.name as lead2_name, a2.photo_url as lead2_photo, a2.gender as lead2_gender,
                           (SELECT COUNT(*) FROM likes WHERE target_type = 'pitch' AND target_id = p.id) as likes_count
                    FROM custom_pitches p
                    JOIN users u ON p.author_id = u.id
                    LEFT JOIN actors a1 ON p.lead1_actor_id = a1.id
                    LEFT JOIN actors a2 ON p.lead2_actor_id = a2.id
                    WHERE p.id = ?
                """, (p_id,))
                p = cur.fetchone()
                if not p:
                    self.send_error_json("Pitch not found", 404)
                    return
                p_dict = dict(p)
                self.enrich_pitch_cast(cur, p_dict)

                if user:
                    cur.execute("SELECT 1 FROM likes WHERE user_id = ? AND target_type = 'pitch' AND target_id = ?", (user["id"], p_id))
                    p_dict["is_liked"] = bool(cur.fetchone())

                # Pitch comments
                cur.execute("""
                    SELECT pc.*, u.username as author_username, u.display_name as author_name, u.avatar_url as author_avatar, u.role as author_role
                    FROM pitch_comments pc
                    JOIN users u ON pc.author_id = u.id
                    WHERE pc.pitch_id = ?
                    ORDER BY pc.created_at ASC
                """, (p_id,))
                p_dict["comments"] = rows_to_list(cur.fetchall())
                self.send_json({"pitch": p_dict})
                return

            # 17. /api/conversations (DMs & Group Chats)
            if path == "/api/conversations":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                cur.execute("""
                    SELECT c.id, c.is_group, c.title, c.created_at,
                           (SELECT content FROM direct_messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1) as last_message,
                           (SELECT created_at FROM direct_messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1) as last_message_at
                    FROM conversations c
                    JOIN conversation_members cm ON c.id = cm.conversation_id
                    WHERE cm.user_id = ?
                    ORDER BY last_message_at DESC NULLS LAST, c.created_at DESC
                """, (user["id"],))
                convs = rows_to_list(cur.fetchall())

                for c in convs:
                    # Get members of this conversation
                    cur.execute("""
                        SELECT u.id, u.username, u.display_name, u.avatar_url
                        FROM conversation_members cm
                        JOIN users u ON cm.user_id = u.id
                        WHERE cm.conversation_id = ?
                    """, (c["id"],))
                    members = rows_to_list(cur.fetchall())
                    c["members"] = members
                    # If 1-on-1, determine the "other" user
                    if not c["is_group"]:
                        other_users = [m for m in members if m["id"] != user["id"]]
                        c["other_user"] = other_users[0] if other_users else members[0]
                    else:
                        c["other_user"] = None

                self.send_json({"conversations": convs})
                return

            # 18. /api/conversations/<id>/messages
            m_conv = re.match(r"^/api/conversations/(\d+)/messages$", path)
            if m_conv:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                c_id = int(m_conv.group(1))
                # Verify membership
                cur.execute("SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?", (c_id, user["id"]))
                if not cur.fetchone():
                    self.send_error_json("Access denied to conversation", 403)
                    return

                # Exclude messages from users that current user blocked
                cur.execute("""
                    SELECT m.*, u.username as sender_username, u.display_name as sender_name, u.avatar_url as sender_avatar
                    FROM direct_messages m
                    JOIN users u ON m.sender_id = u.id
                    WHERE m.conversation_id = ?
                      AND m.sender_id NOT IN (SELECT blocked_id FROM user_blocks WHERE blocker_id = ?)
                    ORDER BY m.id ASC
                """, (c_id, user["id"]))
                messages = rows_to_list(cur.fetchall())
                self.send_json({"messages": messages})
                return

            # 19. /api/admin/users
            if path == "/api/admin/users":
                if not user or user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Forbidden", 403)
                    return
                cur.execute("SELECT id, username, display_name, role, avatar_url, is_banned, ban_reason, created_at FROM users ORDER BY id ASC")
                users = rows_to_list(cur.fetchall())
                self.send_json({"users": users})
                return

            # 20. /api/admin/logs
            if path == "/api/admin/logs":
                if not user or user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Forbidden", 403)
                    return
                cur.execute("""
                    SELECT l.*, u.username as mod_username, u.display_name as mod_name
                    FROM moderation_logs l
                    LEFT JOIN users u ON l.moderator_id = u.id
                    ORDER BY l.id DESC LIMIT 100
                """)
                logs = rows_to_list(cur.fetchall())
                self.send_json({"logs": logs})
                return

            # 21. /api/notifications
            if path == "/api/notifications":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                cur.execute("""
                    SELECT n.*, u.username as actor_username, u.display_name as actor_name, u.avatar_url as actor_avatar
                    FROM notifications n
                    LEFT JOIN users u ON n.actor_id = u.id
                    WHERE n.user_id = ?
                    ORDER BY n.id DESC
                    LIMIT 50
                """, (user["id"],))
                notifs = rows_to_list(cur.fetchall())
                cur.execute("SELECT COUNT(*) FROM notifications WHERE user_id = ? AND is_read = 0", (user["id"],))
                unread_count = cur.fetchone()[0]
                self.send_json({"notifications": notifs, "unread_count": unread_count})
                return

            # 22. /api/users/<username>/lists (Custom Playlists)
            m_ulists = re.match(r"^/api/users/([^/]+)/lists$", path)
            if m_ulists:
                username = urllib.parse.unquote(m_ulists.group(1))
                cur.execute("SELECT id, username, display_name FROM users WHERE username = ?", (username,))
                target_u = cur.fetchone()
                if not target_u:
                    self.send_error_json("User not found", 404)
                    return
                is_owner = user and user["id"] == target_u["id"]
                sql = """
                    SELECT l.*,
                           (SELECT COUNT(*) FROM user_list_items WHERE list_id = l.id) as items_count
                    FROM user_lists l
                    WHERE l.user_id = ?
                """
                if not is_owner:
                    sql += " AND l.is_public = 1"
                sql += " ORDER BY l.updated_at DESC, l.id DESC"
                cur.execute(sql, (target_u["id"],))
                lists = rows_to_list(cur.fetchall())
                for lst in lists:
                    cur.execute("""
                        SELECT m.poster_url
                        FROM user_list_items li
                        JOIN media_items m ON li.media_id = m.id
                        WHERE li.list_id = ?
                        ORDER BY li.id DESC
                        LIMIT 4
                    """, (lst["id"],))
                    lst["preview_posters"] = [r["poster_url"] for r in cur.fetchall() if r["poster_url"]]
                self.send_json({"lists": lists})
                return

            # 23. /api/lists/<id> (Single Custom Playlist details)
            m_list_detail = re.match(r"^/api/lists/(\d+)$", path)
            if m_list_detail:
                list_id = int(m_list_detail.group(1))
                cur.execute("""
                    SELECT l.*, u.username as owner_username, u.display_name as owner_name, u.avatar_url as owner_avatar
                    FROM user_lists l
                    JOIN users u ON l.user_id = u.id
                    WHERE l.id = ?
                """, (list_id,))
                lst = cur.fetchone()
                if not lst:
                    self.send_error_json("List not found", 404)
                    return
                lst_dict = dict(lst)
                if not lst_dict["is_public"] and (not user or user["id"] != lst_dict["user_id"]):
                    self.send_error_json("This list is private", 403)
                    return

                cur.execute("""
                    SELECT li.id as item_id, li.note, li.added_at, m.*,
                           ROUND(AVG(NULLIF(r.score, 0)), 1) as avg_score
                    FROM user_list_items li
                    JOIN media_items m ON li.media_id = m.id
                    LEFT JOIN user_media_ratings r ON m.id = r.media_id
                    WHERE li.list_id = ?
                    GROUP BY m.id
                    ORDER BY li.id DESC
                """, (list_id,))
                lst_dict["items"] = rows_to_list(cur.fetchall())
                self.send_json({"list": lst_dict})
                return

            # 24. /api/spotlights (Romantic Movie of the Week & Romantic Drama of the Week)
            if path == "/api/spotlights":
                cur.execute("""
                    SELECT s.*,
                           m.title as media_title, m.type as media_type, m.release_year as media_year,
                           m.poster_url as media_poster, m.banner_url as media_banner, m.synopsis as media_synopsis,
                           (SELECT ROUND(AVG(NULLIF(r.score, 0)), 1) FROM user_media_ratings r WHERE r.media_id = s.media_id) as avg_score
                    FROM weekly_spotlights s
                    LEFT JOIN media_items m ON s.media_id = m.id
                """)
                rows = rows_to_list(cur.fetchall())
                spotlights = {"movie": None, "drama": None}
                for row in rows:
                    if row["slot"] in ("movie", "drama"):
                        spotlights[row["slot"]] = row
                self.send_json({"spotlights": spotlights})
                return

            # 25. /api/admin/tmdb/search & /api/admin/tmdb/actors/search (Admin & Moderator search full TMDB database)
            if path in ("/api/admin/tmdb/search", "/api/admin/tmdb/actors/search"):
                if not user or user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Moderator or Admin privileges required", 403)
                    return
                if not is_tmdb_configured():
                    self.send_error_json("TMDB API credentials are not configured on the server", 503)
                    return
                q = query.get("q", [""])[0].strip()
                m_type = "person" if path == "/api/admin/tmdb/actors/search" else query.get("type", ["all"])[0].strip().lower()
                page = int(query.get("page", ["1"])[0] or 1)
                if not q:
                    self.send_json({"results": [], "configured": True})
                    return
                try:
                    if m_type in ("person", "actor", "actors"):
                        results = search_tmdb_actors(q, page=page)
                    else:
                        results = search_tmdb(q, media_type=m_type, page=page)
                    self.send_json({"results": results, "configured": True, "page": page})
                except Exception as e:
                    self.send_error_json(str(e), 502)
                return

            # 26. /api/quizzes (List & filter community quizzes)
            if path == "/api/quizzes":
                q = query.get("q", [""])[0].strip().lower()
                topic_type = query.get("topic_type", ["all"])[0].strip().lower()
                sort_by = query.get("sort", ["newest"])[0].strip().lower()
                uid = user["id"] if user else -1

                sql = """
                    SELECT qz.*,
                           u.username as author_username, u.display_name as author_display_name, u.avatar_url as author_avatar,
                           m.title as media_title, a.name as actor_name,
                           (SELECT COUNT(*) FROM quiz_questions qq WHERE qq.quiz_id = qz.id) as question_count,
                           (SELECT COUNT(*) FROM likes l WHERE l.target_type = 'quiz' AND l.target_id = qz.id) as likes_count,
                           (SELECT COUNT(*) FROM quiz_comments qc WHERE qc.quiz_id = qz.id) as comments_count,
                           EXISTS(SELECT 1 FROM likes l WHERE l.user_id = ? AND l.target_type = 'quiz' AND l.target_id = qz.id) as user_liked
                    FROM quizzes qz
                    JOIN users u ON qz.author_id = u.id
                    LEFT JOIN media_items m ON qz.media_id = m.id
                    LEFT JOIN actors a ON qz.actor_id = a.id
                    WHERE 1=1
                """
                params = [uid]
                if topic_type and topic_type != "all":
                    sql += " AND qz.topic_type = ?"
                    params.append(topic_type)
                if q:
                    like_q = f"%{q}%"
                    sql += " AND (LOWER(qz.title) LIKE ? OR LOWER(qz.description) LIKE ? OR LOWER(qz.topic_label) LIKE ? OR LOWER(COALESCE(m.title,'')) LIKE ? OR LOWER(COALESCE(a.name,'')) LIKE ?)"
                    params.extend([like_q, like_q, like_q, like_q, like_q])
                sql += " ORDER BY qz.plays_count DESC, qz.id DESC" if sort_by == "popular" else " ORDER BY qz.created_at DESC, qz.id DESC"
                cur.execute(sql, params)
                self.send_json({"quizzes": rows_to_list(cur.fetchall())})
                return

            # 27. /api/quizzes/<id> (Single quiz + ordered questions + comments)
            m_quiz = re.match(r"^/api/quizzes/(\d+)$", path)
            if m_quiz:
                qz_id = int(m_quiz.group(1))
                uid = user["id"] if user else -1
                include_answers = query.get("include_answers", ["0"])[0] == "1"
                cur.execute("""
                    SELECT qz.*,
                           u.username as author_username, u.display_name as author_display_name, u.avatar_url as author_avatar,
                           m.title as media_title, a.name as actor_name,
                           (SELECT COUNT(*) FROM likes l WHERE l.target_type = 'quiz' AND l.target_id = qz.id) as likes_count,
                           EXISTS(SELECT 1 FROM likes l WHERE l.user_id = ? AND l.target_type = 'quiz' AND l.target_id = qz.id) as user_liked
                    FROM quizzes qz
                    JOIN users u ON qz.author_id = u.id
                    LEFT JOIN media_items m ON qz.media_id = m.id
                    LEFT JOIN actors a ON qz.actor_id = a.id
                    WHERE qz.id = ?
                """, (uid, qz_id))
                qz = cur.fetchone()
                if not qz:
                    self.send_error_json("Quiz not found", 404)
                    return
                qz_dict = dict(qz)
                can_see_answers = include_answers and user and (user["id"] == qz_dict["author_id"] or user["role"] == "admin")

                cur.execute("""
                    SELECT id, question_order, question_text, image_url, options_json, correct_index, explanation
                    FROM quiz_questions
                    WHERE quiz_id = ?
                    ORDER BY question_order ASC, id ASC
                """, (qz_id,))
                questions = []
                for qr in cur.fetchall():
                    qd = dict(qr)
                    try:
                        qd["options"] = json.loads(qd.pop("options_json") or "[]")
                    except Exception:
                        qd["options"] = []
                    if not can_see_answers:
                        qd.pop("correct_index", None)
                        qd.pop("explanation", None)
                    questions.append(qd)

                cur.execute("""
                    SELECT qc.*, u.username as author_username, u.display_name as author_display_name,
                           u.avatar_url as author_avatar, u.role as author_role
                    FROM quiz_comments qc
                    JOIN users u ON qc.author_id = u.id
                    WHERE qc.quiz_id = ?
                    ORDER BY qc.created_at ASC, qc.id ASC
                """, (qz_id,))
                comments = rows_to_list(cur.fetchall())
                self.send_json({"quiz": qz_dict, "questions": questions, "comments": comments})
                return

            # 28. /api/music/me (Linked music accounts + playlists + autoplay setting)
            if path == "/api/music/me":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                cur.execute("SELECT * FROM user_music_links WHERE user_id = ? ORDER BY provider ASC", (user["id"],))
                links_by_p = {r["provider"]: dict(r) for r in cur.fetchall()}
                links = []
                for p in ("spotify", "apple_music", "youtube_music"):
                    links.append(links_by_p.get(p, {
                        "provider": p,
                        "account_label": "",
                        "profile_url": "",
                        "is_connected": 0
                    }))
                cur.execute("SELECT * FROM user_music_playlists WHERE user_id = ? ORDER BY is_active DESC, id DESC", (user["id"],))
                playlists = rows_to_list(cur.fetchall())
                self.send_json({
                    "links": links,
                    "playlists": playlists,
                    "music_autoplay": bool(user.get("music_autoplay", 1))
                })
                return

            self.send_error_json("Not found", 404)
        finally:
            conn.close()

    # ==========================================
    # POST Endpoints
    # ==========================================
    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        user = self.get_current_user()

        # Multipart file upload must be read before parse_body_json()
        if path == "/api/upload":
            self.handle_file_upload(user)
            return

        body = self.parse_body_json()
        conn = get_db()
        cur = conn.cursor()

        try:
            # 1. /api/auth/register (Email Sign Up)
            if path == "/api/auth/register":
                email = body.get("email", "").strip()
                username = body.get("username", "").strip()
                password = body.get("password", "")
                display_name = body.get("display_name", "").strip() or username

                if not email or not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
                    self.send_error_json("Please enter a valid email address")
                    return
                if not username or len(username) < 3 or not re.match(r"^[A-Za-z0-9_.-]+$", username):
                    self.send_error_json("Username must be at least 3 characters (letters, numbers, _, ., - only)")
                    return

                pw_err = validate_password_strength(password)
                if pw_err:
                    self.send_error_json(pw_err)
                    return

                email_hash = hash_email_lookup(email)
                cur.execute("SELECT id FROM users WHERE email_hash = ? OR (email != '' AND LOWER(email) = LOWER(?))", (email_hash, email))
                if cur.fetchone():
                    self.send_error_json("An account with this email already exists")
                    return

                cur.execute("SELECT id FROM users WHERE username = ?", (username,))
                if cur.fetchone():
                    self.send_error_json("Username is already taken")
                    return

                h, s = hash_password(password)
                cur.execute("""
                    INSERT INTO users (username, password_hash, salt, display_name, role, email, email_hash, email_encrypted, auth_provider)
                    VALUES (?, ?, ?, ?, 'user', '', ?, ?, 'email')
                """, (username, h, s, display_name, email_hash, encrypt_pii(email)))
                user_id = cur.lastrowid

                token = secrets.token_hex(24)
                cur.execute("INSERT INTO sessions (token, user_id) VALUES (?, ?)", (hash_session_token(token), user_id))
                conn.commit()

                cur.execute("SELECT * FROM users WHERE id = ?", (user_id,))
                new_row = cur.fetchone()
                self.send_json({
                    "token": token,
                    "user": self.user_safe_payload(new_row)
                })
                return

            # 2. /api/auth/login (Email or Username + Password)
            if path == "/api/auth/login":
                identifier = (body.get("identifier") or body.get("email") or body.get("username") or "").strip()
                password = body.get("password", "")

                if not identifier or not password:
                    self.send_error_json("Email/username and password are required", 400)
                    return

                id_email_hash = hash_email_lookup(identifier) if "@" in identifier else ""
                cur.execute(
                    "SELECT * FROM users WHERE username = ? OR (email_hash != '' AND email_hash = ?) OR (email != '' AND LOWER(email) = LOWER(?))",
                    (identifier, id_email_hash, identifier)
                )
                row = cur.fetchone()
                if not row or not verify_password(password, row["password_hash"], row["salt"]):
                    self.send_error_json("Invalid email/username or password", 401)
                    return

                if row["is_banned"]:
                    self.send_error_json(f"Account suspended: {row['ban_reason'] or 'Violated community guidelines'}", 403)
                    return

                if needs_password_rehash(row["password_hash"]):
                    new_h, new_s = hash_password(password)
                    cur.execute("UPDATE users SET password_hash = ?, salt = ? WHERE id = ?", (new_h, new_s, row["id"]))

                token = secrets.token_hex(24)
                cur.execute("INSERT INTO sessions (token, user_id) VALUES (?, ?)", (hash_session_token(token), row["id"]))
                conn.commit()

                self.send_json({
                    "token": token,
                    "user": self.user_safe_payload(row)
                })
                return

            # 2b. /api/auth/oauth (Sign Up or Log In with Google or Apple)
            if path == "/api/auth/oauth":
                provider = body.get("provider", "").strip().lower()
                if provider not in ("google", "apple"):
                    self.send_error_json("Unsupported sign-in provider", 400)
                    return

                email = body.get("email", "").strip()
                display_name = body.get("display_name", "").strip()
                desired_username = body.get("username", "").strip()
                id_token = body.get("id_token", "").strip()
                provider_subject = body.get("provider_subject", "").strip()
                avatar_url = ""

                google_client_id = os.environ.get("GOOGLE_CLIENT_ID", "")
                if provider == "google" and id_token and google_client_id:
                    try:
                        verify_url = f"https://oauth2.googleapis.com/tokeninfo?id_token={urllib.parse.quote(id_token)}"
                        with urllib.request.urlopen(verify_url, timeout=6) as resp:
                            tinfo = json.loads(resp.read().decode("utf-8"))
                        if tinfo.get("aud") != google_client_id:
                            self.send_error_json("Google token audience mismatch", 401)
                            return
                        email = tinfo.get("email", "").strip()
                        display_name = tinfo.get("name", "").strip() or display_name
                        provider_subject = tinfo.get("sub", "").strip()
                        avatar_url = tinfo.get("picture", "").strip()
                    except Exception:
                        self.send_error_json("Unable to verify Google Sign-In token", 401)
                        return

                if not email or not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
                    self.send_error_json("Valid account email is required")
                    return

                email_hash = hash_email_lookup(email)
                row = None
                if provider_subject:
                    cur.execute(
                        "SELECT * FROM users WHERE auth_provider = ? AND provider_subject = ?",
                        (provider, provider_subject)
                    )
                    row = cur.fetchone()
                if not row:
                    cur.execute(
                        "SELECT * FROM users WHERE email_hash = ? OR (email != '' AND LOWER(email) = LOWER(?))",
                        (email_hash, email)
                    )
                    row = cur.fetchone()

                is_new = False
                if row:
                    if row["is_banned"]:
                        self.send_error_json(f"Account suspended: {row['ban_reason'] or 'Violated community guidelines'}", 403)
                        return
                    if provider_subject and not row["provider_subject"]:
                        cur.execute(
                            "UPDATE users SET provider_subject = ?, auth_provider = ? WHERE id = ?",
                            (provider_subject, provider, row["id"])
                        )
                else:
                    is_new = True
                    base_name = desired_username or email.split("@")[0]
                    clean_base = re.sub(r"[^A-Za-z0-9_]", "_", base_name).strip("_") or "romantic"
                    if len(clean_base) < 3:
                        clean_base = f"{clean_base}_member"
                    candidate = clean_base[:24]
                    suffix = 1
                    while True:
                        cur.execute("SELECT id FROM users WHERE username = ?", (candidate,))
                        if not cur.fetchone():
                            break
                        candidate = f"{clean_base[:20]}_{suffix}"
                        suffix += 1

                    final_display = display_name or email.split("@")[0].replace(".", " ").title()
                    rand_pw = secrets.token_hex(24) + "!1"
                    h, s = hash_password(rand_pw)
                    cur.execute("""
                        INSERT INTO users (username, password_hash, salt, display_name, role, email, email_hash, email_encrypted, avatar_url, auth_provider, provider_subject)
                        VALUES (?, ?, ?, ?, 'user', '', ?, ?, ?, ?, ?)
                    """, (candidate, h, s, final_display, email_hash, encrypt_pii(email), avatar_url, provider, provider_subject))
                    user_id = cur.lastrowid
                    cur.execute("SELECT * FROM users WHERE id = ?", (user_id,))
                    row = cur.fetchone()

                token = secrets.token_hex(24)
                cur.execute("INSERT INTO sessions (token, user_id) VALUES (?, ?)", (hash_session_token(token), row["id"]))
                conn.commit()
                self.send_json({
                    "token": token,
                    "user": self.user_safe_payload(row),
                    "is_new": is_new
                })
                return

            # 3. /api/auth/logout
            if path == "/api/auth/logout":
                token = self.get_auth_token()
                if token:
                    cur.execute("DELETE FROM sessions WHERE token = ? OR token = ?", (hash_session_token(token), token))
                    conn.commit()
                self.send_json({"success": True})
                return

            # 4. /api/media/<id>/rate (Add or update rating & review; preserves watchlist status unless specified)
            m_rate = re.match(r"^/api/media/(\d+)/rate$", path)
            if m_rate:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                media_id = int(m_rate.group(1))
                score = max(1, min(10, int(body.get("score", 10))))
                cur.execute("SELECT status FROM user_media_ratings WHERE user_id = ? AND media_id = ?", (user["id"], media_id))
                existing_row = cur.fetchone()
                status = body.get("status") or (existing_row["status"] if existing_row else "completed")
                review_title = body.get("review_title", "").strip()
                review_text = body.get("review_text", "").strip()
                is_spoiler = 1 if body.get("is_spoiler") else 0

                cur.execute("""
                    INSERT INTO user_media_ratings (user_id, media_id, score, status, review_title, review_text, is_spoiler, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                    ON CONFLICT(user_id, media_id) DO UPDATE SET
                        score = excluded.score,
                        status = excluded.status,
                        review_title = excluded.review_title,
                        review_text = excluded.review_text,
                        is_spoiler = excluded.is_spoiler,
                        updated_at = CURRENT_TIMESTAMP
                """, (user["id"], media_id, score, status, review_title, review_text, is_spoiler))
                conn.commit()
                self.send_json({"success": True, "status": status})
                return

            # 4b. /api/media/<id>/status (Update watchlist status only without overwriting score/review)
            m_status = re.match(r"^/api/media/(\d+)/status$", path)
            if m_status:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                media_id = int(m_status.group(1))
                status = (body.get("status") or "").strip()
                if status in ("", "remove", "none"):
                    cur.execute("DELETE FROM user_media_ratings WHERE user_id = ? AND media_id = ?", (user["id"], media_id))
                    conn.commit()
                    self.send_json({"success": True, "status": None})
                    return
                if status not in ("to_be_watched", "watching", "completed", "dropped"):
                    self.send_error_json("Invalid watchlist status")
                    return
                cur.execute("SELECT id FROM user_media_ratings WHERE user_id = ? AND media_id = ?", (user["id"], media_id))
                if cur.fetchone():
                    cur.execute("""
                        UPDATE user_media_ratings
                        SET status = ?, updated_at = CURRENT_TIMESTAMP
                        WHERE user_id = ? AND media_id = ?
                    """, (status, user["id"], media_id))
                else:
                    cur.execute("""
                        INSERT INTO user_media_ratings (user_id, media_id, score, status)
                        VALUES (?, ?, 0, ?)
                    """, (user["id"], media_id, status))
                conn.commit()
                self.send_json({"success": True, "status": status})
                return

            # 5. /api/threads (Create new thread)
            if path == "/api/threads":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                cat_id = body.get("category_id")
                title = body.get("title", "").strip()
                content = body.get("content", "").strip()
                media_id = body.get("media_id") or None

                if not cat_id or not title or not content:
                    self.send_error_json("Category, title, and content are required")
                    return

                cur.execute("""
                    INSERT INTO forum_threads (category_id, author_id, title, content, media_id)
                    VALUES (?, ?, ?, ?, ?)
                """, (cat_id, user["id"], title, content, media_id))
                t_id = cur.lastrowid
                self.notify_mentions(conn, f"{title} {content}", user, "thread", t_id, f"discussion '{title}'")
                conn.commit()
                self.send_json({"thread_id": t_id, "success": True})
                return

            # 6. /api/threads/<id>/comments
            m_tcomm = re.match(r"^/api/threads/(\d+)/comments$", path)
            if m_tcomm:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                thread_id = int(m_tcomm.group(1))
                content = body.get("content", "").strip()
                parent_id = body.get("parent_comment_id") or None

                if not content:
                    self.send_error_json("Comment content cannot be empty")
                    return

                # Check if locked
                cur.execute("SELECT is_locked, author_id, title FROM forum_threads WHERE id = ?", (thread_id,))
                t = cur.fetchone()
                if not t:
                    self.send_error_json("Thread not found", 404)
                    return
                if t["is_locked"] and user["role"] not in ("admin", "moderator"):
                    self.send_error_json("This thread has been locked by a moderator", 403)
                    return

                cur.execute("""
                    INSERT INTO thread_comments (thread_id, author_id, parent_comment_id, content)
                    VALUES (?, ?, ?, ?)
                """, (thread_id, user["id"], parent_id, content))
                c_id = cur.lastrowid
                self.create_notification(
                    conn, t["author_id"], user["id"], "comment", "thread", thread_id,
                    f"@{user['username']} commented on your discussion '{t['title']}'"
                )
                self.notify_mentions(conn, content, user, "thread", thread_id, f"a comment on '{t['title']}'")
                conn.commit()
                self.send_json({"comment_id": c_id, "success": True})
                return

            # 7. /api/threads/<id>/pin (Mod/Admin)
            m_tpin = re.match(r"^/api/threads/(\d+)/pin$", path)
            if m_tpin:
                if not user or user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Forbidden", 403)
                    return
                thread_id = int(m_tpin.group(1))
                cur.execute("UPDATE forum_threads SET is_pinned = NOT is_pinned WHERE id = ?", (thread_id,))
                conn.commit()
                self.send_json({"success": True})
                return

            # 8. /api/threads/<id>/lock (Mod/Admin)
            m_tlock = re.match(r"^/api/threads/(\d+)/lock$", path)
            if m_tlock:
                if not user or user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Forbidden", 403)
                    return
                thread_id = int(m_tlock.group(1))
                cur.execute("UPDATE forum_threads SET is_locked = NOT is_locked WHERE id = ?", (thread_id,))
                conn.commit()
                self.send_json({"success": True})
                return

            # 9. /api/feed (Post to Social Feed)
            if path == "/api/feed":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                content = body.get("content", "").strip()
                media_id = body.get("media_id") or None
                image_url = body.get("image_url", "").strip()

                if not content:
                    self.send_error_json("Post content cannot be empty")
                    return

                cur.execute("""
                    INSERT INTO feed_posts (author_id, content, media_id, image_url)
                    VALUES (?, ?, ?, ?)
                """, (user["id"], content, media_id, image_url))
                p_id = cur.lastrowid
                self.notify_mentions(conn, content, user, "feed_post", p_id, "a feed post")
                conn.commit()
                self.send_json({"post_id": p_id, "success": True})
                return

            # 10. /api/feed/<id>/comments
            m_fcomm = re.match(r"^/api/feed/(\d+)/comments$", path)
            if m_fcomm:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                post_id = int(m_fcomm.group(1))
                content = body.get("content", "").strip()
                if not content:
                    self.send_error_json("Comment cannot be empty")
                    return

                cur.execute("SELECT author_id FROM feed_posts WHERE id = ?", (post_id,))
                post_row = cur.fetchone()
                if not post_row:
                    self.send_error_json("Post not found", 404)
                    return

                cur.execute("""
                    INSERT INTO feed_post_comments (post_id, author_id, content)
                    VALUES (?, ?, ?)
                """, (post_id, user["id"], content))
                c_id = cur.lastrowid
                self.create_notification(
                    conn, post_row["author_id"], user["id"], "comment", "feed_post", post_id,
                    f"@{user['username']} commented on your feed post"
                )
                self.notify_mentions(conn, content, user, "feed_post", post_id, "a feed post comment")
                conn.commit()
                self.send_json({"comment_id": c_id, "success": True})
                return

            # 11. /api/pitches (Create custom romantic comedy pitch with up to 10 cast members)
            if path == "/api/pitches":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                title = body.get("title", "").strip()
                synopsis = body.get("synopsis", "").strip()
                if not title or not synopsis:
                    self.send_error_json("Title and Synopsis are required")
                    return

                tagline = body.get("tagline", "").strip()
                fmt = body.get("format", "Movie")
                setting = body.get("setting", "").strip()
                tropes = body.get("tropes", "").strip()
                soundtrack = body.get("soundtrack_vibe", "").strip()
                banner = body.get("banner_url", "").strip()

                # Accept dynamic cast array (max 10 actors, catalog or custom)
                raw_cast = body.get("cast")
                if isinstance(raw_cast, list):
                    if len(raw_cast) > 10:
                        self.send_error_json("A pitch cast can have at most 10 actors")
                        return
                    cleaned_cast = []
                    for member in raw_cast[:10]:
                        a_id = member.get("actor_id") or None
                        a_name = str(member.get("actor_name", "")).strip()
                        a_photo = str(member.get("photo_url", "")).strip()
                        r_name = str(member.get("role_name", "")).strip()
                        r_type = str(member.get("role_type", "Cast")).strip()
                        is_custom = bool(member.get("is_custom", not a_id))
                        if not a_name and not a_id:
                            continue
                        cleaned_cast.append({
                            "actor_id": int(a_id) if a_id else None,
                            "actor_name": a_name,
                            "photo_url": a_photo,
                            "role_name": r_name,
                            "role_type": r_type,
                            "is_custom": is_custom
                        })
                    lead1_id = cleaned_cast[0]["actor_id"] if len(cleaned_cast) > 0 and cleaned_cast[0]["actor_id"] else None
                    lead1_role = cleaned_cast[0]["role_name"] if len(cleaned_cast) > 0 else ""
                    lead2_id = cleaned_cast[1]["actor_id"] if len(cleaned_cast) > 1 and cleaned_cast[1]["actor_id"] else None
                    lead2_role = cleaned_cast[1]["role_name"] if len(cleaned_cast) > 1 else ""
                    supp_json = json.dumps(cleaned_cast)
                else:
                    lead1_id = body.get("lead1_actor_id") or None
                    lead1_role = body.get("lead1_role_name", "").strip()
                    lead2_id = body.get("lead2_actor_id") or None
                    lead2_role = body.get("lead2_role_name", "").strip()
                    supp_json = json.dumps(body.get("supporting_cast", [])[:10])

                cur.execute("""
                    INSERT INTO custom_pitches (
                        author_id, title, tagline, format, setting, synopsis, tropes,
                        soundtrack_vibe, lead1_actor_id, lead1_role_name, lead2_actor_id, lead2_role_name,
                        supporting_cast_json, banner_url
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (user["id"], title, tagline, fmt, setting, synopsis, tropes, soundtrack,
                      lead1_id, lead1_role, lead2_id, lead2_role, supp_json, banner))
                p_id = cur.lastrowid
                self.notify_mentions(conn, f"{tagline} {synopsis}", user, "pitch", p_id, f"rom-com pitch '{title}'")
                conn.commit()
                self.send_json({"pitch_id": p_id, "success": True})
                return

            # 12. /api/pitches/<id>/comments
            m_pcomm = re.match(r"^/api/pitches/(\d+)/comments$", path)
            if m_pcomm:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                pitch_id = int(m_pcomm.group(1))
                content = body.get("content", "").strip()
                if not content:
                    self.send_error_json("Comment content cannot be empty")
                    return
                cur.execute("SELECT author_id, title FROM custom_pitches WHERE id = ?", (pitch_id,))
                pitch_row = cur.fetchone()
                if not pitch_row:
                    self.send_error_json("Pitch not found", 404)
                    return
                cur.execute("""
                    INSERT INTO pitch_comments (pitch_id, author_id, content)
                    VALUES (?, ?, ?)
                """, (pitch_id, user["id"], content))
                c_id = cur.lastrowid
                self.create_notification(
                    conn, pitch_row["author_id"], user["id"], "comment", "pitch", pitch_id,
                    f"@{user['username']} commented on your pitch '{pitch_row['title']}'"
                )
                self.notify_mentions(conn, content, user, "pitch", pitch_id, f"a comment on pitch '{pitch_row['title']}'")
                conn.commit()
                self.send_json({"comment_id": c_id, "success": True})
                return

            # 12b. /api/media/<id>/comments
            m_mcomm = re.match(r"^/api/media/(\d+)/comments$", path)
            if m_mcomm:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                media_id = int(m_mcomm.group(1))
                content = body.get("content", "").strip()
                if not content:
                    self.send_error_json("Comment content cannot be empty")
                    return
                cur.execute("SELECT title FROM media_items WHERE id = ?", (media_id,))
                m_row = cur.fetchone()
                if not m_row:
                    self.send_error_json("Media item not found", 404)
                    return
                cur.execute("""
                    INSERT INTO media_comments (media_id, author_id, content)
                    VALUES (?, ?, ?)
                """, (media_id, user["id"], content))
                c_id = cur.lastrowid
                self.notify_mentions(conn, content, user, "media", media_id, f"a comment on '{m_row['title']}'")
                conn.commit()
                self.send_json({"comment_id": c_id, "success": True})
                return

            # 12c. /api/actors/<id>/comments
            m_acomm = re.match(r"^/api/actors/(\d+)/comments$", path)
            if m_acomm:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                actor_id = int(m_acomm.group(1))
                content = body.get("content", "").strip()
                if not content:
                    self.send_error_json("Comment content cannot be empty")
                    return
                cur.execute("SELECT name FROM actors WHERE id = ?", (actor_id,))
                a_row = cur.fetchone()
                if not a_row:
                    self.send_error_json("Actor not found", 404)
                    return
                cur.execute("""
                    INSERT INTO actor_comments (actor_id, author_id, content)
                    VALUES (?, ?, ?)
                """, (actor_id, user["id"], content))
                c_id = cur.lastrowid
                self.notify_mentions(conn, content, user, "actor", actor_id, f"a comment on {a_row['name']}'s page")
                conn.commit()
                self.send_json({"comment_id": c_id, "success": True})
                return

            # 13. /api/likes/toggle
            if path == "/api/likes/toggle":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                target_type = body.get("target_type")
                target_id = body.get("target_id")
                if not target_type or not target_id:
                    self.send_error_json("Missing target")
                    return

                cur.execute("SELECT 1 FROM likes WHERE user_id = ? AND target_type = ? AND target_id = ?", (user["id"], target_type, target_id))
                exists = cur.fetchone()
                if exists:
                    cur.execute("DELETE FROM likes WHERE user_id = ? AND target_type = ? AND target_id = ?", (user["id"], target_type, target_id))
                    is_liked = False
                else:
                    cur.execute("INSERT INTO likes (user_id, target_type, target_id) VALUES (?, ?, ?)", (user["id"], target_type, target_id))
                    is_liked = True
                    # Send like notification to target owner
                    owner_id = None
                    notif_msg = ""
                    if target_type == "feed_post":
                        cur.execute("SELECT author_id FROM feed_posts WHERE id = ?", (target_id,))
                        r = cur.fetchone()
                        if r:
                            owner_id = r["author_id"]
                            notif_msg = f"@{user['username']} liked your feed post \u2665\ufe0e"
                    elif target_type == "pitch":
                        cur.execute("SELECT author_id, title FROM custom_pitches WHERE id = ?", (target_id,))
                        r = cur.fetchone()
                        if r:
                            owner_id = r["author_id"]
                            notif_msg = f"@{user['username']} liked your pitch '{r['title']}' \u2665\ufe0e"
                    elif target_type == "thread":
                        cur.execute("SELECT author_id, title FROM forum_threads WHERE id = ?", (target_id,))
                        r = cur.fetchone()
                        if r:
                            owner_id = r["author_id"]
                            notif_msg = f"@{user['username']} upvoted your discussion '{r['title']}' \u2665\ufe0e"
                    elif target_type == "comment":
                        cur.execute("SELECT author_id FROM thread_comments WHERE id = ?", (target_id,))
                        r = cur.fetchone()
                        if r:
                            owner_id = r["author_id"]
                            notif_msg = f"@{user['username']} liked your comment \u2665\ufe0e"
                    elif target_type == "quiz":
                        cur.execute("SELECT author_id, title FROM quizzes WHERE id = ?", (target_id,))
                        r = cur.fetchone()
                        if r:
                            owner_id = r["author_id"]
                            notif_msg = f"@{user['username']} liked your quiz '{r['title']}' \u2665\ufe0e"
                    if owner_id:
                        self.create_notification(conn, owner_id, user["id"], "like", target_type, int(target_id), notif_msg)

                cur.execute("SELECT COUNT(*) FROM likes WHERE target_type = ? AND target_id = ?", (target_type, target_id))
                count = cur.fetchone()[0]
                conn.commit()
                self.send_json({"is_liked": is_liked, "likes_count": count})
                return

            # 14. /api/users/<id>/follow
            m_follow = re.match(r"^/api/users/(\d+)/follow$", path)
            if m_follow:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                target_id = int(m_follow.group(1))
                if target_id == user["id"]:
                    self.send_error_json("Cannot follow yourself")
                    return

                cur.execute("SELECT 1 FROM user_follows WHERE follower_id = ? AND following_id = ?", (user["id"], target_id))
                exists = cur.fetchone()
                if exists:
                    cur.execute("DELETE FROM user_follows WHERE follower_id = ? AND following_id = ?", (user["id"], target_id))
                    is_following = False
                else:
                    cur.execute("INSERT INTO user_follows (follower_id, following_id) VALUES (?, ?)", (user["id"], target_id))
                    is_following = True

                cur.execute("SELECT COUNT(*) FROM user_follows WHERE following_id = ?", (target_id,))
                followers_count = cur.fetchone()[0]
                conn.commit()
                self.send_json({"is_following": is_following, "followers_count": followers_count})
                return

            # 15. /api/users/<id>/block
            m_block = re.match(r"^/api/users/(\d+)/block$", path)
            if m_block:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                target_id = int(m_block.group(1))
                if target_id == user["id"]:
                    self.send_error_json("Cannot block yourself")
                    return

                cur.execute("SELECT 1 FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?", (user["id"], target_id))
                exists = cur.fetchone()
                if exists:
                    cur.execute("DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?", (user["id"], target_id))
                    is_blocked = False
                else:
                    cur.execute("INSERT INTO user_blocks (blocker_id, blocked_id) VALUES (?, ?)", (user["id"], target_id))
                    # Also remove mutual follows if any
                    cur.execute("DELETE FROM user_follows WHERE (follower_id = ? AND following_id = ?) OR (follower_id = ? AND following_id = ?)",
                                (user["id"], target_id, target_id, user["id"]))
                    is_blocked = True
                conn.commit()
                self.send_json({"is_blocked": is_blocked})
                return

            # 16. /api/conversations (Start new 1-on-1 or group chat)
            if path == "/api/conversations":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                is_group = 1 if body.get("is_group") else 0
                title = body.get("title", "").strip()
                member_ids = body.get("member_ids", [])

                if not is_group and len(member_ids) != 1:
                    self.send_error_json("Direct message requires exactly one other member")
                    return
                if is_group and not title:
                    self.send_error_json("Group chat title is required")
                    return

                target_user_id = member_ids[0] if member_ids else None

                # For 1-on-1, check if blocked in either direction
                if not is_group and target_user_id:
                    cur.execute("""
                        SELECT 1 FROM user_blocks
                        WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)
                    """, (user["id"], target_user_id, target_user_id, user["id"]))
                    if cur.fetchone():
                        self.send_error_json("Cannot message this user due to a block", 403)
                        return

                    # Check if 1-on-1 conversation already exists
                    cur.execute("""
                        SELECT c.id FROM conversations c
                        JOIN conversation_members m1 ON c.id = m1.conversation_id AND m1.user_id = ?
                        JOIN conversation_members m2 ON c.id = m2.conversation_id AND m2.user_id = ?
                        WHERE c.is_group = 0
                    """, (user["id"], target_user_id))
                    existing = cur.fetchone()
                    if existing:
                        self.send_json({"conversation_id": existing["id"]})
                        return

                cur.execute("INSERT INTO conversations (is_group, title, created_by) VALUES (?, ?, ?)", (is_group, title, user["id"]))
                c_id = cur.lastrowid

                # Add creator
                cur.execute("INSERT INTO conversation_members (conversation_id, user_id) VALUES (?, ?)", (c_id, user["id"]))
                # Add others
                for m_id in member_ids:
                    if m_id != user["id"]:
                        cur.execute("INSERT OR IGNORE INTO conversation_members (conversation_id, user_id) VALUES (?, ?)", (c_id, m_id))

                initial_message = body.get("initial_message", "").strip()
                if initial_message:
                    cur.execute("INSERT INTO direct_messages (conversation_id, sender_id, content) VALUES (?, ?, ?)", (c_id, user["id"], initial_message))
                    for m_id in member_ids:
                        if m_id != user["id"]:
                            self.create_notification(
                                conn, m_id, user["id"], "message", "conversation", c_id,
                                f"@{user['username']} sent you a message" + (f" in '{title}'" if is_group else "")
                            )

                conn.commit()
                self.send_json({"conversation_id": c_id, "success": True})
                return

            # 17. /api/conversations/<id>/messages
            m_smsg = re.match(r"^/api/conversations/(\d+)/messages$", path)
            if m_smsg:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                c_id = int(m_smsg.group(1))
                content = body.get("content", "").strip()
                if not content:
                    self.send_error_json("Message cannot be empty")
                    return

                # Check membership
                cur.execute("SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?", (c_id, user["id"]))
                if not cur.fetchone():
                    self.send_error_json("Forbidden", 403)
                    return

                cur.execute("INSERT INTO direct_messages (conversation_id, sender_id, content) VALUES (?, ?, ?)", (c_id, user["id"], content))
                msg_id = cur.lastrowid

                # Notify other conversation members who haven't blocked sender
                cur.execute("SELECT is_group, title FROM conversations WHERE id = ?", (c_id,))
                conv_info = cur.fetchone()
                cur.execute("SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ?", (c_id, user["id"]))
                for rec in cur.fetchall():
                    cur.execute("SELECT 1 FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?", (rec["user_id"], user["id"]))
                    if not cur.fetchone():
                        label = f" in '{conv_info['title']}'" if conv_info and conv_info["is_group"] else ""
                        self.create_notification(
                            conn, rec["user_id"], user["id"], "message", "conversation", c_id,
                            f"@{user['username']} sent you a message{label} \u2709\ufe0e"
                        )

                conn.commit()

                cur.execute("""
                    SELECT m.*, u.username as sender_username, u.display_name as sender_name, u.avatar_url as sender_avatar
                    FROM direct_messages m
                    JOIN users u ON m.sender_id = u.id
                    WHERE m.id = ?
                """, (msg_id,))
                msg_dict = dict(cur.fetchone())
                self.send_json({"message": msg_dict})
                return

            # 18. /api/admin/media (Add new Movie/Show - Admin & Moderator)
            if path == "/api/admin/media":
                if not user or user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Moderator or Admin privileges required", 403)
                    return
                title = body.get("title", "").strip()
                m_type = body.get("type", "movie")
                poster = body.get("poster_url", "").strip()
                banner = body.get("banner_url", "").strip()
                year = int(body.get("release_year", 2024))
                runtime = body.get("runtime_or_episodes", "").strip()
                country = body.get("country", "USA").strip()
                director = body.get("director", "").strip()
                synopsis = body.get("synopsis", "").strip()
                tropes = body.get("tropes", "").strip()
                cast_list = body.get("cast", []) # list of { actor_id, character_name, is_lead }

                if not title:
                    self.send_error_json("Title is required")
                    return

                cur.execute("""
                    INSERT INTO media_items (title, type, poster_url, banner_url, release_year, runtime_or_episodes, country, director, synopsis, tropes, added_by)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (title, m_type, poster, banner, year, runtime, country, director, synopsis, tropes, user["id"]))
                m_id = cur.lastrowid

                for c in cast_list:
                    if c.get("actor_id"):
                        cur.execute("""
                            INSERT INTO media_cast (media_id, actor_id, character_name, is_lead)
                            VALUES (?, ?, ?, ?)
                        """, (m_id, c["actor_id"], c.get("character_name", ""), 1 if c.get("is_lead") else 0))

                self.log_moderation(user["id"], "add_media", f"Added media: {title} (ID {m_id})", conn=conn)
                conn.commit()
                self.send_json({"media_id": m_id, "success": True})
                return

            # 18b. /api/admin/media/<id>/cast (Add/update cast member on movie/drama - Admin & Moderator)
            m_add_cast = re.match(r"^/api/admin/media/(\d+)/cast$", path)
            if m_add_cast:
                if not user or user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Moderator or Admin privileges required", 403)
                    return
                m_id = int(m_add_cast.group(1))
                cur.execute("SELECT id, title FROM media_items WHERE id = ?", (m_id,))
                m_row = cur.fetchone()
                if not m_row:
                    self.send_error_json("Media item not found", 404)
                    return

                actor_id = body.get("actor_id")
                actor_name = body.get("actor_name", "").strip()
                photo_url = body.get("photo_url", "").strip()
                character_name = body.get("character_name", "").strip()
                is_lead = 1 if body.get("is_lead") else 0

                created_actor = False
                if actor_id:
                    actor_id = int(actor_id)
                    cur.execute("SELECT id, name FROM actors WHERE id = ?", (actor_id,))
                    a_row = cur.fetchone()
                    if not a_row:
                        self.send_error_json("Actor not found", 404)
                        return
                    actor_name = a_row["name"]
                elif actor_name:
                    cur.execute("SELECT id, name FROM actors WHERE LOWER(name) = LOWER(?)", (actor_name,))
                    a_row = cur.fetchone()
                    if a_row:
                        actor_id = a_row["id"]
                        actor_name = a_row["name"]
                    else:
                        gender_str = normalize_actor_gender(body.get("gender"))
                        resolved_photo = photo_url or default_actor_photo(gender_str)
                        cur.execute(
                            "INSERT INTO actors (name, photo_url, gender, added_by) VALUES (?, ?, ?, ?)",
                            (actor_name, resolved_photo, gender_str, user["id"])
                        )
                        actor_id = cur.lastrowid
                        created_actor = True
                else:
                    self.send_error_json("Select an actor or enter an actor name")
                    return

                cur.execute("""
                    INSERT INTO media_cast (media_id, actor_id, character_name, is_lead)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(media_id, actor_id) DO UPDATE SET
                        character_name = excluded.character_name,
                        is_lead = excluded.is_lead
                """, (m_id, actor_id, character_name, is_lead))
                self.log_moderation(
                    user["id"],
                    "add_media_cast",
                    f"Added {actor_name} to cast of {m_row['title']} (Media ID {m_id})",
                    conn=conn
                )
                conn.commit()
                cur.execute("""
                    SELECT a.id, a.name, a.photo_url, a.gender, mc.character_name, mc.is_lead
                    FROM media_cast mc
                    JOIN actors a ON mc.actor_id = a.id
                    WHERE mc.media_id = ?
                    ORDER BY mc.is_lead DESC, a.name ASC
                """, (m_id,))
                self.send_json({
                    "success": True,
                    "actor_id": actor_id,
                    "created_actor": created_actor,
                    "cast": rows_to_list(cur.fetchall())
                })
                return

            # 19. /api/admin/actors (Add new Actor - Admin & Moderator)
            if path == "/api/admin/actors":
                if not user or user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Moderator or Admin privileges required", 403)
                    return
                name = body.get("name", "").strip()
                gender_str = normalize_actor_gender(body.get("gender"))
                photo = body.get("photo_url", "").strip() or default_actor_photo(gender_str)
                birth_date = body.get("birth_date", "").strip()
                zodiac_sign = body.get("zodiac_sign", "").strip()
                year = body.get("birth_year") or None
                if not year and len(birth_date) >= 4 and birth_date[:4].isdigit():
                    year = int(birth_date[:4])
                if not zodiac_sign and birth_date:
                    zodiac_sign = compute_zodiac_sign(birth_date)
                bio = body.get("bio", "").strip()
                works = body.get("notable_works", "").strip()

                if not name:
                    self.send_error_json("Actor name is required")
                    return

                cur.execute("""
                    INSERT INTO actors (name, photo_url, gender, birth_year, birth_date, zodiac_sign, bio, notable_works, added_by)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (name, photo, gender_str, year, birth_date, zodiac_sign, bio, works, user["id"]))
                a_id = cur.lastrowid
                self.log_moderation(user["id"], "add_actor", f"Added actor: {name} (ID {a_id})", conn=conn)
                conn.commit()
                self.send_json({"actor_id": a_id, "success": True})
                return

            # 20. /api/admin/users/<id>/role (Admin Only: promote/demote)
            m_urole = re.match(r"^/api/admin/users/(\d+)/role$", path)
            if m_urole:
                if not user or user["role"] != "admin":
                    self.send_error_json("Only admins can modify user roles", 403)
                    return
                target_id = int(m_urole.group(1))
                new_role = body.get("role", "user")
                if new_role not in ("user", "moderator", "admin"):
                    self.send_error_json("Invalid role")
                    return

                cur.execute("UPDATE users SET role = ? WHERE id = ?", (new_role, target_id))
                self.log_moderation(user["id"], "change_role", f"Changed user {target_id} role to {new_role}", conn=conn)
                conn.commit()
                self.send_json({"success": True})
                return

            # 21. /api/admin/users/<id>/ban (Mod/Admin)
            m_uban = re.match(r"^/api/admin/users/(\d+)/ban$", path)
            if m_uban:
                if not user or user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Forbidden", 403)
                    return
                target_id = int(m_uban.group(1))
                is_banned = 1 if body.get("ban") else 0
                reason = body.get("reason", "Violated Hopeless Romantics community guidelines")

                # Cannot ban admin if not admin
                cur.execute("SELECT role, username FROM users WHERE id = ?", (target_id,))
                target_u = cur.fetchone()
                if not target_u:
                    self.send_error_json("User not found", 404)
                    return
                if target_u["role"] == "admin":
                    self.send_error_json("Cannot ban an administrator", 403)
                    return

                cur.execute("UPDATE users SET is_banned = ?, ban_reason = ? WHERE id = ?", (is_banned, reason if is_banned else "", target_id))
                # Invalidate sessions if banned
                if is_banned:
                    cur.execute("DELETE FROM sessions WHERE user_id = ?", (target_id,))
                action_name = "ban_user" if is_banned else "unban_user"
                self.log_moderation(user["id"], action_name, f"{action_name} for {target_u['username']} (ID {target_id})", reason, conn=conn)
                conn.commit()
                self.send_json({"success": True, "is_banned": is_banned})
                return

            # 22. /api/notifications/read
            if path == "/api/notifications/read":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                n_id = body.get("notification_id")
                if n_id:
                    cur.execute("UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?", (int(n_id), user["id"]))
                else:
                    cur.execute("UPDATE notifications SET is_read = 1 WHERE user_id = ?", (user["id"],))
                conn.commit()
                self.send_json({"success": True})
                return

            # 23. /api/lists (Create Custom Playlist)
            if path == "/api/lists":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                title = body.get("title", "").strip()
                if not title:
                    self.send_error_json("List name is required")
                    return
                description = body.get("description", "").strip()
                cover_url = body.get("cover_url", "").strip()
                is_public = 1 if body.get("is_public", True) else 0
                cur.execute("""
                    INSERT INTO user_lists (user_id, title, description, cover_url, is_public)
                    VALUES (?, ?, ?, ?, ?)
                """, (user["id"], title, description, cover_url, is_public))
                l_id = cur.lastrowid
                conn.commit()
                self.send_json({"list_id": l_id, "success": True})
                return

            # 24. /api/lists/<id>/items (Add movie/TV show to Custom Playlist)
            m_ladd = re.match(r"^/api/lists/(\d+)/items$", path)
            if m_ladd:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                list_id = int(m_ladd.group(1))
                cur.execute("SELECT user_id FROM user_lists WHERE id = ?", (list_id,))
                lst = cur.fetchone()
                if not lst:
                    self.send_error_json("List not found", 404)
                    return
                if lst["user_id"] != user["id"]:
                    self.send_error_json("Only the list owner can edit this list", 403)
                    return
                media_id = body.get("media_id")
                if not media_id:
                    self.send_error_json("media_id is required")
                    return
                note = body.get("note", "").strip()
                cur.execute("""
                    INSERT INTO user_list_items (list_id, media_id, note)
                    VALUES (?, ?, ?)
                    ON CONFLICT(list_id, media_id) DO UPDATE SET note = excluded.note
                """, (list_id, int(media_id), note))
                cur.execute("UPDATE user_lists SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", (list_id,))
                conn.commit()
                self.send_json({"success": True})
                return

            # 26. /api/admin/tmdb/import (Admin & Moderator import movie/drama + full cast from TMDB)
            if path == "/api/admin/tmdb/import":
                if not user or user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Moderator or Admin privileges required", 403)
                    return
                if not is_tmdb_configured():
                    self.send_error_json("TMDB API credentials are not configured on the server", 503)
                    return
                tmdb_id = body.get("tmdb_id")
                tmdb_type = (body.get("tmdb_type") or "").strip().lower()
                if not tmdb_id or tmdb_type not in ("movie", "tv"):
                    self.send_error_json("Valid tmdb_id and tmdb_type ('movie' or 'tv') are required")
                    return
                try:
                    result = import_tmdb_title(
                        tmdb_type,
                        int(tmdb_id),
                        max_cast=10,
                        fetch_actor_details=True,
                        conn=conn,
                        added_by=user["id"],
                    )
                    self.log_moderation(
                        user["id"],
                        "import_tmdb",
                        f"Imported {tmdb_type}/{tmdb_id}: {result['title']} (+{result['actors_added']} actors)",
                        conn=conn,
                    )
                    conn.commit()
                    self.send_json({"success": True, **result})
                except Exception as e:
                    self.send_error_json(str(e), 502)
                return

            # 27. /api/admin/tmdb/actors/import (Admin & Moderator import any actor from TMDB)
            if path == "/api/admin/tmdb/actors/import":
                if not user or user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Moderator or Admin privileges required", 403)
                    return
                if not is_tmdb_configured():
                    self.send_error_json("TMDB API credentials are not configured on the server", 503)
                    return
                tmdb_id = body.get("tmdb_id")
                if not tmdb_id:
                    self.send_error_json("Valid tmdb_id is required")
                    return
                try:
                    result = import_tmdb_actor(int(tmdb_id), conn=conn, added_by=user["id"])
                    self.log_moderation(
                        user["id"],
                        "import_tmdb_actor",
                        f"Imported actor {result['name']} (TMDB person/{tmdb_id})",
                        conn=conn,
                    )
                    conn.commit()
                    self.send_json({"success": True, **result})
                except Exception as e:
                    self.send_error_json(str(e), 502)
                return

            # 28. /api/quizzes (Create a custom community quiz with per-question images)
            if path == "/api/quizzes":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                title = (body.get("title") or "").strip()
                description = (body.get("description") or "").strip()
                topic_type = (body.get("topic_type") or "custom").strip().lower()
                if topic_type not in ("media", "actor", "tag", "custom"):
                    topic_type = "custom"
                topic_label = (body.get("topic_label") or "").strip()
                media_id = body.get("media_id") or None
                actor_id = body.get("actor_id") or None
                cover_image_url = (body.get("cover_image_url") or "").strip()
                questions = body.get("questions") or []

                if not title:
                    self.send_error_json("Quiz title is required")
                    return
                if not isinstance(questions, list) or len(questions) == 0:
                    self.send_error_json("Please add at least 1 question to your quiz")
                    return
                if len(questions) > 30:
                    self.send_error_json("Maximum 30 questions per quiz")
                    return

                clean_qs = []
                for idx, q_obj in enumerate(questions):
                    q_txt = (q_obj.get("question_text") or "").strip()
                    q_img = (q_obj.get("image_url") or "").strip()
                    q_expl = (q_obj.get("explanation") or "").strip()
                    opts = [str(o).strip() for o in (q_obj.get("options") or []) if str(o).strip()]
                    if not q_txt:
                        self.send_error_json(f"Question {idx + 1} text is required")
                        return
                    if len(opts) < 2:
                        self.send_error_json(f"Question {idx + 1} needs at least 2 answer options")
                        return
                    try:
                        c_idx = int(q_obj.get("correct_index", 0))
                    except (ValueError, TypeError):
                        c_idx = 0
                    c_idx = max(0, min(c_idx, len(opts) - 1))
                    clean_qs.append((idx, q_txt, q_img, json.dumps(opts), c_idx, q_expl))

                cur.execute("""
                    INSERT INTO quizzes (author_id, title, description, topic_type, topic_label, media_id, actor_id, cover_image_url)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """, (user["id"], title, description, topic_type, topic_label, media_id, actor_id, cover_image_url))
                qz_id = cur.lastrowid
                for order_i, q_txt, q_img, opts_j, c_idx, q_expl in clean_qs:
                    cur.execute("""
                        INSERT INTO quiz_questions (quiz_id, question_order, question_text, image_url, options_json, correct_index, explanation)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                    """, (qz_id, order_i, q_txt, q_img, opts_j, c_idx, q_expl))

                self.notify_mentions(conn, f"{title} {description}", user, "quiz", qz_id, f"quiz '{title}'")
                conn.commit()
                self.send_json({"quiz_id": qz_id, "success": True})
                return

            # 29. /api/quizzes/<id>/submit (Grade answers & record attempt)
            m_qsub = re.match(r"^/api/quizzes/(\d+)/submit$", path)
            if m_qsub:
                qz_id = int(m_qsub.group(1))
                cur.execute("SELECT id, title FROM quizzes WHERE id = ?", (qz_id,))
                qz_row = cur.fetchone()
                if not qz_row:
                    self.send_error_json("Quiz not found", 404)
                    return
                cur.execute("""
                    SELECT id, correct_index, explanation
                    FROM quiz_questions
                    WHERE quiz_id = ?
                    ORDER BY question_order ASC, id ASC
                """, (qz_id,))
                q_rows = cur.fetchall()
                if not q_rows:
                    self.send_error_json("Quiz has no questions")
                    return

                raw_answers = body.get("answers")
                answers_map = {}
                if isinstance(raw_answers, dict):
                    for k, v in raw_answers.items():
                        try:
                            answers_map[int(k)] = int(v)
                        except (ValueError, TypeError):
                            pass
                elif isinstance(raw_answers, list):
                    for idx, qr in enumerate(q_rows):
                        if idx < len(raw_answers) and raw_answers[idx] is not None:
                            try:
                                answers_map[qr["id"]] = int(raw_answers[idx])
                            except (ValueError, TypeError):
                                pass

                score = 0
                results = []
                for qr in q_rows:
                    sel = answers_map.get(qr["id"], -1)
                    is_ok = (sel == qr["correct_index"])
                    if is_ok:
                        score += 1
                    results.append({
                        "question_id": qr["id"],
                        "selected_index": sel,
                        "correct_index": qr["correct_index"],
                        "is_correct": is_ok,
                        "explanation": qr["explanation"] or ""
                    })

                total = len(q_rows)
                pct = round((score / total) * 100) if total else 0
                verdict = (
                    "True Rom-Com Royalty \u265b" if pct >= 90 else
                    "Hopeless Romantic Expert \u2665\ufe0e" if pct >= 70 else
                    "Sweet Meet-Cute Enthusiast \u2726" if pct >= 50 else
                    "Time for a Cozy Marathon! \u2727"
                )
                cur.execute("UPDATE quizzes SET plays_count = COALESCE(plays_count, 0) + 1 WHERE id = ?", (qz_id,))
                cur.execute(
                    "INSERT INTO quiz_attempts (quiz_id, user_id, score, total_questions) VALUES (?, ?, ?, ?)",
                    (qz_id, user["id"] if user else None, score, total)
                )
                conn.commit()
                self.send_json({
                    "success": True,
                    "score": score,
                    "total": total,
                    "percentage": pct,
                    "verdict": verdict,
                    "results": results
                })
                return

            # 30. /api/quizzes/<id>/comments
            m_qc = re.match(r"^/api/quizzes/(\d+)/comments$", path)
            if m_qc:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                qz_id = int(m_qc.group(1))
                content = (body.get("content") or "").strip()
                if not content:
                    self.send_error_json("Comment cannot be empty")
                    return
                cur.execute("SELECT author_id, title FROM quizzes WHERE id = ?", (qz_id,))
                q_row = cur.fetchone()
                if not q_row:
                    self.send_error_json("Quiz not found", 404)
                    return
                cur.execute("INSERT INTO quiz_comments (quiz_id, author_id, content) VALUES (?, ?, ?)", (qz_id, user["id"], content))
                c_id = cur.lastrowid
                self.create_notification(
                    conn, q_row["author_id"], user["id"], "comment", "quiz", qz_id,
                    f"@{user['username']} commented on your quiz '{q_row['title']}'"
                )
                self.notify_mentions(conn, content, user, "quiz", qz_id, f"quiz '{q_row['title']}'")
                conn.commit()
                self.send_json({"comment_id": c_id, "success": True})
                return

            # 31. /api/music/links (Connect Spotify, Apple Music, or YouTube Music account)
            if path == "/api/music/links":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                provider = (body.get("provider") or "").strip().lower()
                if provider not in MUSIC_PROVIDERS:
                    self.send_error_json("Provider must be spotify, apple_music, or youtube_music")
                    return
                account_label = (body.get("account_label") or "").strip() or user["username"]
                profile_url = (body.get("profile_url") or "").strip()
                cur.execute("""
                    INSERT INTO user_music_links (user_id, provider, account_label, profile_url, is_connected)
                    VALUES (?, ?, ?, ?, 1)
                    ON CONFLICT(user_id, provider) DO UPDATE SET
                        account_label = excluded.account_label,
                        profile_url = excluded.profile_url,
                        is_connected = 1
                """, (user["id"], provider, account_label, profile_url))
                conn.commit()
                self.send_json({"success": True, "provider": provider, "account_label": account_label, "profile_url": profile_url})
                return

            # 32. /api/music/playlists (Save a playlist from linked music account)
            if path == "/api/music/playlists":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                provider = (body.get("provider") or "").strip().lower()
                title = (body.get("title") or "").strip()
                raw_url = (body.get("playlist_url") or "").strip()
                activate = bool(body.get("activate", True))
                if not title:
                    self.send_error_json("Playlist name is required")
                    return
                try:
                    clean_url, embed_url = normalize_music_embed(provider, raw_url)
                except ValueError as ve:
                    self.send_error_json(str(ve))
                    return

                cur.execute("""
                    INSERT OR IGNORE INTO user_music_links (user_id, provider, account_label, is_connected)
                    VALUES (?, ?, ?, 1)
                """, (user["id"], provider, user["username"]))
                cur.execute("UPDATE user_music_links SET is_connected = 1 WHERE user_id = ? AND provider = ?", (user["id"], provider))

                if activate:
                    cur.execute("UPDATE user_music_playlists SET is_active = 0 WHERE user_id = ?", (user["id"],))
                cur.execute("""
                    INSERT INTO user_music_playlists (user_id, provider, title, playlist_url, embed_url, is_active)
                    VALUES (?, ?, ?, ?, ?, ?)
                """, (user["id"], provider, title, clean_url, embed_url, 1 if activate else 0))
                pl_id = cur.lastrowid
                conn.commit()
                self.send_json({
                    "success": True,
                    "playlist": {
                        "id": pl_id,
                        "provider": provider,
                        "title": title,
                        "playlist_url": clean_url,
                        "embed_url": embed_url,
                        "is_active": 1 if activate else 0
                    }
                })
                return

            # 33. /api/music/stop (Clear active background music playlist on own page)
            if path == "/api/music/stop":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                cur.execute("UPDATE user_music_playlists SET is_active = 0 WHERE user_id = ?", (user["id"],))
                conn.commit()
                self.send_json({"success": True})
                return

            self.send_error_json("Not found", 404)
        finally:
            conn.close()

    # ==========================================
    # PUT Endpoints
    # ==========================================
    def do_PUT(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        body = self.parse_body_json()
        user = self.get_current_user()
        conn = get_db()
        cur = conn.cursor()

        try:
            # 1. /api/auth/profile (Update own profile)
            if path == "/api/auth/profile":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                display_name = body.get("display_name", user["display_name"]).strip()
                avatar_url = body.get("avatar_url", user["avatar_url"]).strip()
                banner_url = body.get("banner_url", user["banner_url"]).strip()
                bio = body.get("bio", user["bio"])
                zodiac_sign = body.get("zodiac_sign", user.get("zodiac_sign") or "").strip()
                bio_bg_color = body.get("bio_bg_color", user.get("bio_bg_color") or "").strip()

                cur.execute("""
                    UPDATE users
                    SET display_name = ?, avatar_url = ?, banner_url = ?, bio = ?, zodiac_sign = ?, bio_bg_color = ?
                    WHERE id = ?
                """, (display_name, avatar_url, banner_url, bio, zodiac_sign, bio_bg_color, user["id"]))
                conn.commit()
                cur.execute("SELECT * FROM users WHERE id = ?", (user["id"],))
                updated_row = cur.fetchone()

                self.send_json({
                    "success": True,
                    "user": self.user_safe_payload(updated_row)
                })
                return

            # 1b. /api/auth/settings (Account Details, General & Notification Preferences)
            if path == "/api/auth/settings":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return

                section = body.get("section", "all")
                new_username = user["username"]
                new_display_name = user["display_name"]
                new_email_hash = user.get("email_hash") or ""
                new_email_enc = user.get("email_encrypted") or ""
                new_zodiac = user.get("zodiac_sign") or ""
                new_notif_enabled = 1 if user.get("notifications_enabled", 1) else 0
                new_notif_likes = 1 if user.get("notif_likes", 1) else 0
                new_notif_comments = 1 if user.get("notif_comments", 1) else 0
                new_notif_messages = 1 if user.get("notif_messages", 1) else 0
                new_notif_mentions = 1 if user.get("notif_mentions", 1) else 0
                new_private_profile = 1 if user.get("private_profile", 0) else 0
                new_show_online = 1 if user.get("show_online_status", 1) else 0

                if section in ("account", "all"):
                    req_username = body.get("username", user["username"]).strip()
                    if not re.match(r"^[A-Za-z0-9_]{3,30}$", req_username):
                        self.send_error_json("Username must be 3-30 characters (letters, numbers, underscores only)")
                        return
                    if req_username.lower() != user["username"].lower():
                        cur.execute("SELECT id FROM users WHERE username = ? AND id != ?", (req_username, user["id"]))
                        if cur.fetchone():
                            self.send_error_json("Username is already taken")
                            return
                    new_username = req_username
                    new_display_name = body.get("display_name", user["display_name"]).strip() or new_username
                    if "zodiac_sign" in body:
                        new_zodiac = str(body.get("zodiac_sign", "")).strip()
                    if "email" in body:
                        req_email = body.get("email", "").strip()
                        if req_email and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", req_email):
                            self.send_error_json("Please enter a valid email address")
                            return
                        cand_hash = hash_email_lookup(req_email)
                        if cand_hash:
                            cur.execute("SELECT id FROM users WHERE email_hash = ? AND id != ?", (cand_hash, user["id"]))
                            if cur.fetchone():
                                self.send_error_json("An account with this email already exists")
                                return
                        new_email_hash = cand_hash
                        new_email_enc = encrypt_pii(req_email)

                if section in ("general", "all"):
                    if "private_profile" in body:
                        new_private_profile = 1 if body.get("private_profile") else 0
                    if "show_online_status" in body:
                        new_show_online = 1 if body.get("show_online_status") else 0

                if section in ("notifications", "all"):
                    if "notifications_enabled" in body:
                        new_notif_enabled = 1 if body.get("notifications_enabled") else 0
                    if "notif_likes" in body:
                        new_notif_likes = 1 if body.get("notif_likes") else 0
                    if "notif_comments" in body:
                        new_notif_comments = 1 if body.get("notif_comments") else 0
                    if "notif_messages" in body:
                        new_notif_messages = 1 if body.get("notif_messages") else 0
                    if "notif_mentions" in body:
                        new_notif_mentions = 1 if body.get("notif_mentions") else 0

                cur.execute("""
                    UPDATE users
                    SET username = ?, display_name = ?, email = '', email_hash = ?, email_encrypted = ?, zodiac_sign = ?,
                        notifications_enabled = ?, notif_likes = ?, notif_comments = ?,
                        notif_messages = ?, notif_mentions = ?,
                        private_profile = ?, show_online_status = ?
                    WHERE id = ?
                """, (
                    new_username, new_display_name, new_email_hash, new_email_enc, new_zodiac,
                    new_notif_enabled, new_notif_likes, new_notif_comments,
                    new_notif_messages, new_notif_mentions,
                    new_private_profile, new_show_online, user["id"]
                ))
                conn.commit()
                cur.execute("SELECT * FROM users WHERE id = ?", (user["id"],))
                updated_row = cur.fetchone()
                self.send_json({"success": True, "user": self.user_safe_payload(updated_row)})
                return

            # 1c. /api/auth/security (Reset Email & Reset Password)
            if path == "/api/auth/security":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                current_pw = body.get("current_password", "")
                if not current_pw or not verify_password(current_pw, user["password_hash"], user["salt"]):
                    self.send_error_json("Current password is incorrect", 403)
                    return

                updates = []
                params = []
                if "email" in body:
                    new_email = body.get("email", "").strip()
                    if new_email and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", new_email):
                        self.send_error_json("Please enter a valid email address")
                        return
                    cand_hash = hash_email_lookup(new_email)
                    if cand_hash:
                        cur.execute("SELECT id FROM users WHERE email_hash = ? AND id != ?", (cand_hash, user["id"]))
                        if cur.fetchone():
                            self.send_error_json("An account with this email already exists")
                            return
                    updates.extend(["email = ''", "email_hash = ?", "email_encrypted = ?"])
                    params.extend([cand_hash, encrypt_pii(new_email)])

                new_pw = body.get("new_password", "")
                if new_pw:
                    pw_err = validate_password_strength(new_pw)
                    if pw_err:
                        self.send_error_json(pw_err)
                        return
                    new_hash, new_salt = hash_password(new_pw)
                    updates.extend(["password_hash = ?", "salt = ?"])
                    params.extend([new_hash, new_salt])

                if not updates:
                    self.send_error_json("Provide a new email or new password to update")
                    return

                params.append(user["id"])
                cur.execute(f"UPDATE users SET {', '.join(updates)} WHERE id = ?", params)
                conn.commit()
                cur.execute("SELECT * FROM users WHERE id = ?", (user["id"],))
                updated_row = cur.fetchone()
                self.send_json({"success": True, "user": self.user_safe_payload(updated_row)})
                return

            # 2. /api/admin/media/<id> (Admin edit media item)
            m_med = re.match(r"^/api/admin/media/(\d+)$", path)
            if m_med:
                if not user or user["role"] != "admin":
                    self.send_error_json("Admin privileges required", 403)
                    return
                m_id = int(m_med.group(1))
                cur.execute("SELECT id FROM media_items WHERE id = ?", (m_id,))
                if not cur.fetchone():
                    self.send_error_json("Media item not found", 404)
                    return
                title = body.get("title", "").strip()
                if not title:
                    self.send_error_json("Title is required")
                    return
                year_val = body.get("release_year", 2024)
                try:
                    year_int = int(year_val) if year_val not in (None, "") else 2024
                except (ValueError, TypeError):
                    year_int = 2024

                cur.execute("""
                    UPDATE media_items
                    SET title = ?, type = ?, poster_url = ?, banner_url = ?, release_year = ?,
                        runtime_or_episodes = ?, country = ?, director = ?, synopsis = ?, tropes = ?
                    WHERE id = ?
                """, (
                    title,
                    body.get("type", "movie"),
                    body.get("poster_url", "").strip(),
                    body.get("banner_url", "").strip(),
                    year_int,
                    body.get("runtime_or_episodes", "").strip(),
                    body.get("country", "USA").strip(),
                    body.get("director", "").strip(),
                    body.get("synopsis", "").strip(),
                    body.get("tropes", "").strip(),
                    m_id
                ))
                self.log_moderation(user["id"], "edit_media", f"Edited media: {title} (ID {m_id})", conn=conn)
                conn.commit()
                self.send_json({"success": True})
                return

            # 3. /api/admin/actors/<id> (Admin & Moderator edit actor)
            m_act = re.match(r"^/api/admin/actors/(\d+)$", path)
            if m_act:
                if not user or user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Moderator or Admin privileges required", 403)
                    return
                a_id = int(m_act.group(1))
                cur.execute("SELECT id FROM actors WHERE id = ?", (a_id,))
                if not cur.fetchone():
                    self.send_error_json("Actor not found", 404)
                    return
                name = body.get("name", "").strip()
                if not name:
                    self.send_error_json("Actor name is required")
                    return
                cur.execute("SELECT gender FROM actors WHERE id = ?", (a_id,))
                cur_act = cur.fetchone()
                gender_str = normalize_actor_gender(body.get("gender")) if "gender" in body else normalize_actor_gender(cur_act["gender"] if cur_act else "")
                photo_val = body.get("photo_url", "").strip() or default_actor_photo(gender_str)
                birth_date = body.get("birth_date", "").strip()
                zodiac_sign = body.get("zodiac_sign", "").strip()
                birth_val = body.get("birth_year")
                try:
                    birth_int = int(birth_val) if birth_val not in (None, "") else None
                except (ValueError, TypeError):
                    birth_int = None
                if not birth_int and len(birth_date) >= 4 and birth_date[:4].isdigit():
                    birth_int = int(birth_date[:4])
                if not zodiac_sign and birth_date:
                    zodiac_sign = compute_zodiac_sign(birth_date)

                cur.execute("""
                    UPDATE actors
                    SET name = ?, photo_url = ?, gender = ?, birth_year = ?, birth_date = ?, zodiac_sign = ?, bio = ?, notable_works = ?
                    WHERE id = ?
                """, (
                    name,
                    photo_val,
                    gender_str,
                    birth_int,
                    birth_date,
                    zodiac_sign,
                    body.get("bio", "").strip(),
                    body.get("notable_works", "").strip(),
                    a_id
                ))
                self.log_moderation(user["id"], "edit_actor", f"Edited actor: {name} (ID {a_id})", conn=conn)
                conn.commit()
                self.send_json({"success": True})
                return

            # 4. /api/lists/<id> (Owner edit custom playlist)
            m_elist = re.match(r"^/api/lists/(\d+)$", path)
            if m_elist:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                list_id = int(m_elist.group(1))
                cur.execute("SELECT user_id FROM user_lists WHERE id = ?", (list_id,))
                lst = cur.fetchone()
                if not lst:
                    self.send_error_json("List not found", 404)
                    return
                if lst["user_id"] != user["id"]:
                    self.send_error_json("Only the list owner can edit this list", 403)
                    return
                title = body.get("title", "").strip()
                if not title:
                    self.send_error_json("List name is required")
                    return
                description = body.get("description", "").strip()
                cover_url = body.get("cover_url", "").strip()
                is_public = 1 if body.get("is_public", True) else 0
                cur.execute("""
                    UPDATE user_lists
                    SET title = ?, description = ?, cover_url = ?, is_public = ?, updated_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                """, (title, description, cover_url, is_public, list_id))
                conn.commit()
                self.send_json({"success": True})
                return

            # 5. /api/spotlights/<slot> (Admin & Moderator edit Romantic Movie/Drama of the Week)
            m_spot_put = re.match(r"^/api/spotlights/(movie|drama)$", path)
            if m_spot_put:
                if not user or user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Moderator or Admin privileges required", 403)
                    return
                slot = m_spot_put.group(1)
                media_id_raw = body.get("media_id")
                media_id = int(media_id_raw) if media_id_raw not in (None, "", 0) else None
                custom_title = body.get("custom_title", "").strip()
                custom_subtitle = body.get("custom_subtitle", "").strip()
                custom_blurb = body.get("custom_blurb", "").strip()
                custom_image_url = body.get("custom_image_url", "").strip()

                if not media_id and not custom_title:
                    self.send_error_json("Select a title or provide a spotlight title")
                    return

                if media_id and not custom_title:
                    cur.execute("SELECT title FROM media_items WHERE id = ?", (media_id,))
                    mr = cur.fetchone()
                    if mr:
                        custom_title = mr["title"]

                cur.execute("""
                    INSERT INTO weekly_spotlights (slot, media_id, custom_title, custom_subtitle, custom_blurb, custom_image_url, updated_by, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                    ON CONFLICT(slot) DO UPDATE SET
                        media_id = excluded.media_id,
                        custom_title = excluded.custom_title,
                        custom_subtitle = excluded.custom_subtitle,
                        custom_blurb = excluded.custom_blurb,
                        custom_image_url = excluded.custom_image_url,
                        updated_by = excluded.updated_by,
                        updated_at = CURRENT_TIMESTAMP
                """, (slot, media_id, custom_title, custom_subtitle, custom_blurb, custom_image_url, user["id"]))
                self.log_moderation(user["id"], "edit_spotlight", f"Updated {slot} of the week: {custom_title}", conn=conn)
                conn.commit()
                self.send_json({"success": True})
                return

            # 6. /api/feed/<id> (Author edit feed post)
            m_put_feed = re.match(r"^/api/feed/(\d+)$", path)
            if m_put_feed:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                p_id = int(m_put_feed.group(1))
                cur.execute("SELECT author_id, image_url FROM feed_posts WHERE id = ?", (p_id,))
                row = cur.fetchone()
                if not row:
                    self.send_error_json("Post not found", 404)
                    return
                if row["author_id"] != user["id"]:
                    self.send_error_json("Only the author can edit this post", 403)
                    return
                content = body.get("content", "").strip()
                if not content:
                    self.send_error_json("Post content cannot be empty")
                    return
                image_url = body["image_url"].strip() if "image_url" in body else (row["image_url"] or "")
                cur.execute("""
                    UPDATE feed_posts
                    SET content = ?, image_url = ?, is_edited = 1, edited_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                """, (content, image_url, p_id))
                self.notify_mentions(conn, content, user, "feed_post", p_id, "their post")
                conn.commit()
                self.send_json({"success": True, "is_edited": True})
                return

            # 7. /api/threads/<id> (Author edit discussion thread)
            m_put_thread = re.match(r"^/api/threads/(\d+)$", path)
            if m_put_thread:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                t_id = int(m_put_thread.group(1))
                cur.execute("SELECT author_id FROM forum_threads WHERE id = ?", (t_id,))
                row = cur.fetchone()
                if not row:
                    self.send_error_json("Thread not found", 404)
                    return
                if row["author_id"] != user["id"]:
                    self.send_error_json("Only the author can edit this thread", 403)
                    return
                title = body.get("title", "").strip()
                content = body.get("content", "").strip()
                if not title or not content:
                    self.send_error_json("Title and content are required")
                    return
                cur.execute("""
                    UPDATE forum_threads
                    SET title = ?, content = ?, is_edited = 1, edited_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                """, (title, content, t_id))
                self.notify_mentions(conn, f"{title} {content}", user, "thread", t_id, f"discussion '{title}'")
                conn.commit()
                self.send_json({"success": True, "is_edited": True})
                return

            # 8. /api/pitches/<id> (Author edit pitch post)
            m_put_pitch = re.match(r"^/api/pitches/(\d+)$", path)
            if m_put_pitch:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                p_id = int(m_put_pitch.group(1))
                cur.execute("SELECT * FROM custom_pitches WHERE id = ?", (p_id,))
                row = cur.fetchone()
                if not row:
                    self.send_error_json("Pitch not found", 404)
                    return
                if row["author_id"] != user["id"]:
                    self.send_error_json("Only the author can edit this pitch", 403)
                    return
                title = body.get("title", row["title"]).strip()
                synopsis = body.get("synopsis", row["synopsis"]).strip()
                tagline = body.get("tagline", row["tagline"] or "").strip()
                if not title or not synopsis:
                    self.send_error_json("Title and synopsis are required")
                    return
                cur.execute("""
                    UPDATE custom_pitches
                    SET title = ?, tagline = ?, synopsis = ?, is_edited = 1, edited_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                """, (title, tagline, synopsis, p_id))
                self.notify_mentions(conn, f"{tagline} {synopsis}", user, "pitch", p_id, f"rom-com pitch '{title}'")
                conn.commit()
                self.send_json({"success": True, "is_edited": True})
                return

            # 9. Shared author-edit handler for all 5 comment tables
            edit_comment_map = [
                (r"^/api/comments/(\d+)$", "thread_comments", "thread_id", "thread", "a discussion reply"),
                (r"^/api/feed_comments/(\d+)$", "feed_post_comments", "post_id", "feed_post", "a post comment"),
                (r"^/api/pitch_comments/(\d+)$", "pitch_comments", "pitch_id", "pitch", "a pitch comment"),
                (r"^/api/media_comments/(\d+)$", "media_comments", "media_id", "media", "a title comment"),
                (r"^/api/actor_comments/(\d+)$", "actor_comments", "actor_id", "actor", "an actor comment"),
                (r"^/api/quiz_comments/(\d+)$", "quiz_comments", "quiz_id", "quiz", "a quiz comment"),
            ]
            for pattern, table, parent_col, target_type, label in edit_comment_map:
                m_ec = re.match(pattern, path)
                if m_ec:
                    if not user:
                        self.send_error_json("Unauthorized", 401)
                        return
                    cid = int(m_ec.group(1))
                    cur.execute(f"SELECT author_id, {parent_col} FROM {table} WHERE id = ?", (cid,))
                    row = cur.fetchone()
                    if not row:
                        self.send_error_json("Comment not found", 404)
                        return
                    if row["author_id"] != user["id"]:
                        self.send_error_json("Only the author can edit this comment", 403)
                        return
                    content = body.get("content", "").strip()
                    if not content:
                        self.send_error_json("Comment cannot be empty")
                        return
                    cur.execute(
                        f"UPDATE {table} SET content = ?, is_edited = 1, edited_at = CURRENT_TIMESTAMP WHERE id = ?",
                        (content, cid)
                    )
                    self.notify_mentions(conn, content, user, target_type, row[parent_col], label)
                    conn.commit()
                    self.send_json({"success": True, "is_edited": True})
                    return

            # 10. /api/quizzes/<id> (Author or Admin edit quiz & questions)
            m_qedit = re.match(r"^/api/quizzes/(\d+)$", path)
            if m_qedit:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                qz_id = int(m_qedit.group(1))
                cur.execute("SELECT author_id FROM quizzes WHERE id = ?", (qz_id,))
                qz_row = cur.fetchone()
                if not qz_row:
                    self.send_error_json("Quiz not found", 404)
                    return
                if qz_row["author_id"] != user["id"] and user["role"] != "admin":
                    self.send_error_json("Only the quiz creator or admin can edit this quiz", 403)
                    return

                title = (body.get("title") or "").strip()
                description = (body.get("description") or "").strip()
                topic_type = (body.get("topic_type") or "custom").strip().lower()
                if topic_type not in ("media", "actor", "tag", "custom"):
                    topic_type = "custom"
                topic_label = (body.get("topic_label") or "").strip()
                media_id = body.get("media_id") or None
                actor_id = body.get("actor_id") or None
                cover_image_url = (body.get("cover_image_url") or "").strip()
                questions = body.get("questions") or []
                if not title or not isinstance(questions, list) or len(questions) == 0:
                    self.send_error_json("Quiz title and at least 1 question are required")
                    return

                clean_qs = []
                for idx, q_obj in enumerate(questions):
                    q_txt = (q_obj.get("question_text") or "").strip()
                    q_img = (q_obj.get("image_url") or "").strip()
                    q_expl = (q_obj.get("explanation") or "").strip()
                    opts = [str(o).strip() for o in (q_obj.get("options") or []) if str(o).strip()]
                    if not q_txt or len(opts) < 2:
                        self.send_error_json(f"Question {idx + 1} requires text and at least 2 answer choices")
                        return
                    try:
                        c_idx = int(q_obj.get("correct_index", 0))
                    except (ValueError, TypeError):
                        c_idx = 0
                    c_idx = max(0, min(c_idx, len(opts) - 1))
                    clean_qs.append((idx, q_txt, q_img, json.dumps(opts), c_idx, q_expl))

                cur.execute("""
                    UPDATE quizzes
                    SET title = ?, description = ?, topic_type = ?, topic_label = ?,
                        media_id = ?, actor_id = ?, cover_image_url = ?,
                        is_edited = 1, edited_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                """, (title, description, topic_type, topic_label, media_id, actor_id, cover_image_url, qz_id))
                cur.execute("DELETE FROM quiz_questions WHERE quiz_id = ?", (qz_id,))
                for order_i, q_txt, q_img, opts_j, c_idx, q_expl in clean_qs:
                    cur.execute("""
                        INSERT INTO quiz_questions (quiz_id, question_order, question_text, image_url, options_json, correct_index, explanation)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                    """, (qz_id, order_i, q_txt, q_img, opts_j, c_idx, q_expl))
                conn.commit()
                self.send_json({"success": True, "is_edited": True})
                return

            # 11. /api/music/playlists/<id>/activate (Set active background playlist on user's page)
            m_pl_act = re.match(r"^/api/music/playlists/(\d+)/activate$", path)
            if m_pl_act:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                pl_id = int(m_pl_act.group(1))
                cur.execute("SELECT * FROM user_music_playlists WHERE id = ? AND user_id = ?", (pl_id, user["id"]))
                pl = cur.fetchone()
                if not pl:
                    self.send_error_json("Playlist not found", 404)
                    return
                cur.execute("UPDATE user_music_playlists SET is_active = 0 WHERE user_id = ?", (user["id"],))
                cur.execute("UPDATE user_music_playlists SET is_active = 1 WHERE id = ? AND user_id = ?", (pl_id, user["id"]))
                conn.commit()
                pl_dict = dict(pl)
                pl_dict["is_active"] = 1
                self.send_json({"success": True, "playlist": pl_dict})
                return

            # 12. /api/music/preferences (Toggle page background music autoplay preference)
            if path == "/api/music/preferences":
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                autoplay = 1 if body.get("music_autoplay", True) else 0
                cur.execute("UPDATE users SET music_autoplay = ? WHERE id = ?", (autoplay, user["id"]))
                conn.commit()
                self.send_json({"success": True, "music_autoplay": bool(autoplay)})
                return

            self.send_error_json("Not found", 404)
        finally:
            conn.close()

    # ==========================================
    # DELETE Endpoints
    # ==========================================
    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        user = self.get_current_user()
        conn = get_db()
        cur = conn.cursor()

        try:
            # 1. /api/threads/<id> (Author or Mod/Admin)
            m_del_thread = re.match(r"^/api/threads/(\d+)$", path)
            if m_del_thread:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                t_id = int(m_del_thread.group(1))
                cur.execute("SELECT author_id, title FROM forum_threads WHERE id = ?", (t_id,))
                t = cur.fetchone()
                if not t:
                    self.send_error_json("Thread not found", 404)
                    return
                if t["author_id"] != user["id"] and user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Permission denied", 403)
                    return

                cur.execute("DELETE FROM forum_threads WHERE id = ?", (t_id,))
                if user["role"] in ("admin", "moderator"):
                    self.log_moderation(user["id"], "delete_thread", f"Deleted thread: {t['title']} (ID {t_id})", conn=conn)
                conn.commit()
                self.send_json({"success": True})
                return

            # 2. /api/comments/<id> (Author or Mod/Admin)
            m_del_comm = re.match(r"^/api/comments/(\d+)$", path)
            if m_del_comm:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                c_id = int(m_del_comm.group(1))
                cur.execute("SELECT author_id, content FROM thread_comments WHERE id = ?", (c_id,))
                c = cur.fetchone()
                if not c:
                    self.send_error_json("Comment not found", 404)
                    return
                if c["author_id"] != user["id"] and user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Permission denied", 403)
                    return

                cur.execute("DELETE FROM thread_comments WHERE id = ?", (c_id,))
                if user["role"] in ("admin", "moderator"):
                    self.log_moderation(user["id"], "delete_comment", f"Deleted comment ID {c_id}: {c['content'][:40]}", conn=conn)
                conn.commit()
                self.send_json({"success": True})
                return

            # 3. /api/feed/<id> (Author or Mod/Admin)
            m_del_feed = re.match(r"^/api/feed/(\d+)$", path)
            if m_del_feed:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                p_id = int(m_del_feed.group(1))
                cur.execute("SELECT author_id, content FROM feed_posts WHERE id = ?", (p_id,))
                p = cur.fetchone()
                if not p:
                    self.send_error_json("Post not found", 404)
                    return
                if p["author_id"] != user["id"] and user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Permission denied", 403)
                    return

                cur.execute("DELETE FROM feed_posts WHERE id = ?", (p_id,))
                if user["role"] in ("admin", "moderator"):
                    self.log_moderation(user["id"], "delete_feed_post", f"Deleted feed post ID {p_id}: {p['content'][:40]}", conn=conn)
                conn.commit()
                self.send_json({"success": True})
                return

            # 4. /api/pitches/<id> (Author or Mod/Admin)
            m_del_pitch = re.match(r"^/api/pitches/(\d+)$", path)
            if m_del_pitch:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                p_id = int(m_del_pitch.group(1))
                cur.execute("SELECT author_id, title FROM custom_pitches WHERE id = ?", (p_id,))
                p = cur.fetchone()
                if not p:
                    self.send_error_json("Pitch not found", 404)
                    return
                if p["author_id"] != user["id"] and user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Permission denied", 403)
                    return

                cur.execute("DELETE FROM custom_pitches WHERE id = ?", (p_id,))
                if user["role"] in ("admin", "moderator"):
                    self.log_moderation(user["id"], "delete_pitch", f"Deleted pitch: {p['title']} (ID {p_id})", conn=conn)
                conn.commit()
                self.send_json({"success": True})
                return

            # 5. /api/admin/media/<id>/cast/<actor_id> (Remove cast member from movie/drama - Admin & Moderator)
            m_del_cast = re.match(r"^/api/admin/media/(\d+)/cast/(\d+)$", path)
            if m_del_cast:
                if not user or user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Moderator or Admin privileges required", 403)
                    return
                m_id = int(m_del_cast.group(1))
                a_id = int(m_del_cast.group(2))
                cur.execute("SELECT title FROM media_items WHERE id = ?", (m_id,))
                m_row = cur.fetchone()
                cur.execute("SELECT name FROM actors WHERE id = ?", (a_id,))
                a_row = cur.fetchone()
                cur.execute("DELETE FROM media_cast WHERE media_id = ? AND actor_id = ?", (m_id, a_id))
                if cur.rowcount == 0:
                    self.send_error_json("Cast member not found on this title", 404)
                    return
                self.log_moderation(
                    user["id"],
                    "remove_media_cast",
                    f"Removed {a_row['name'] if a_row else f'Actor {a_id}'} from {m_row['title'] if m_row else f'Media {m_id}'}",
                    conn=conn
                )
                conn.commit()
                cur.execute("""
                    SELECT a.id, a.name, a.photo_url, a.gender, mc.character_name, mc.is_lead
                    FROM media_cast mc
                    JOIN actors a ON mc.actor_id = a.id
                    WHERE mc.media_id = ?
                    ORDER BY mc.is_lead DESC, a.name ASC
                """, (m_id,))
                self.send_json({"success": True, "cast": rows_to_list(cur.fetchall())})
                return

            # 5b. /api/admin/media/<id> (Admin only)
            m_del_media = re.match(r"^/api/admin/media/(\d+)$", path)
            if m_del_media:
                if not user or user["role"] != "admin":
                    self.send_error_json("Admin privileges required", 403)
                    return
                m_id = int(m_del_media.group(1))
                cur.execute("SELECT title FROM media_items WHERE id = ?", (m_id,))
                m = cur.fetchone()
                if m:
                    cur.execute("DELETE FROM media_items WHERE id = ?", (m_id,))
                    self.log_moderation(user["id"], "delete_media", f"Deleted media: {m['title']} (ID {m_id})", conn=conn)
                    conn.commit()
                self.send_json({"success": True})
                return

            # 6. /api/admin/actors/<id> (Admin only)
            m_del_actor = re.match(r"^/api/admin/actors/(\d+)$", path)
            if m_del_actor:
                if not user or user["role"] != "admin":
                    self.send_error_json("Admin privileges required", 403)
                    return
                a_id = int(m_del_actor.group(1))
                cur.execute("SELECT name FROM actors WHERE id = ?", (a_id,))
                a = cur.fetchone()
                if a:
                    cur.execute("DELETE FROM actors WHERE id = ?", (a_id,))
                    self.log_moderation(user["id"], "delete_actor", f"Deleted actor: {a['name']} (ID {a_id})", conn=conn)
                    conn.commit()
                self.send_json({"success": True})
                return

            # 7. /api/admin/users/<id> (Admin only delete user account)
            m_del_user = re.match(r"^/api/admin/users/(\d+)$", path)
            if m_del_user:
                if not user or user["role"] != "admin":
                    self.send_error_json("Only administrators can delete user accounts", 403)
                    return
                target_id = int(m_del_user.group(1))
                cur.execute("SELECT username, role FROM users WHERE id = ?", (target_id,))
                target_u = cur.fetchone()
                if not target_u:
                    self.send_error_json("User not found", 404)
                    return
                if target_u["role"] == "admin":
                    self.send_error_json("Cannot delete an administrator account", 403)
                    return

                cur.execute("DELETE FROM users WHERE id = ?", (target_id,))
                self.log_moderation(user["id"], "delete_user", f"Deleted account for user {target_u['username']} (ID {target_id})", conn=conn)
                conn.commit()
                self.send_json({"success": True})
                return

            # 8. Comment deletions for feed_comments, pitch_comments, media_comments, actor_comments
            comment_table_map = [
                (r"^/api/feed_comments/(\d+)$", "feed_post_comments", "delete_feed_comment"),
                (r"^/api/pitch_comments/(\d+)$", "pitch_comments", "delete_pitch_comment"),
                (r"^/api/media_comments/(\d+)$", "media_comments", "delete_media_comment"),
                (r"^/api/actor_comments/(\d+)$", "actor_comments", "delete_actor_comment"),
                (r"^/api/quiz_comments/(\d+)$", "quiz_comments", "delete_quiz_comment"),
            ]
            for pattern, table, log_act in comment_table_map:
                m_dc = re.match(pattern, path)
                if m_dc:
                    if not user:
                        self.send_error_json("Unauthorized", 401)
                        return
                    cid = int(m_dc.group(1))
                    cur.execute(f"SELECT author_id, content FROM {table} WHERE id = ?", (cid,))
                    row = cur.fetchone()
                    if not row:
                        self.send_error_json("Comment not found", 404)
                        return
                    if row["author_id"] != user["id"] and user["role"] not in ("admin", "moderator"):
                        self.send_error_json("Permission denied", 403)
                        return
                    cur.execute(f"DELETE FROM {table} WHERE id = ?", (cid,))
                    if user["role"] in ("admin", "moderator"):
                        self.log_moderation(user["id"], log_act, f"Deleted {table} ID {cid}: {row['content'][:40]}", conn=conn)
                    conn.commit()
                    self.send_json({"success": True})
                    return

            # 9. /api/lists/<id> (Owner delete custom list)
            m_dlist = re.match(r"^/api/lists/(\d+)$", path)
            if m_dlist:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                list_id = int(m_dlist.group(1))
                cur.execute("SELECT user_id FROM user_lists WHERE id = ?", (list_id,))
                lst = cur.fetchone()
                if not lst:
                    self.send_error_json("List not found", 404)
                    return
                if lst["user_id"] != user["id"]:
                    self.send_error_json("Only the list owner can delete this list", 403)
                    return
                cur.execute("DELETE FROM user_lists WHERE id = ?", (list_id,))
                conn.commit()
                self.send_json({"success": True})
                return

            # 10. /api/lists/<id>/items/<media_id> (Owner remove item from custom list)
            m_dlistitem = re.match(r"^/api/lists/(\d+)/items/(\d+)$", path)
            if m_dlistitem:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                list_id = int(m_dlistitem.group(1))
                media_id = int(m_dlistitem.group(2))
                cur.execute("SELECT user_id FROM user_lists WHERE id = ?", (list_id,))
                lst = cur.fetchone()
                if not lst:
                    self.send_error_json("List not found", 404)
                    return
                if lst["user_id"] != user["id"]:
                    self.send_error_json("Only the list owner can edit this list", 403)
                    return
                cur.execute("DELETE FROM user_list_items WHERE list_id = ? AND media_id = ?", (list_id, media_id))
                cur.execute("UPDATE user_lists SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", (list_id,))
                conn.commit()
                self.send_json({"success": True})
                return

            # 11. /api/spotlights/<slot> (Admin ONLY delete Weekly Spotlight)
            m_spot_del = re.match(r"^/api/spotlights/(movie|drama)$", path)
            if m_spot_del:
                if not user or user["role"] != "admin":
                    self.send_error_json("Only Admins can delete Weekly Spotlights", 403)
                    return
                slot = m_spot_del.group(1)
                cur.execute("DELETE FROM weekly_spotlights WHERE slot = ?", (slot,))
                self.log_moderation(user["id"], "delete_spotlight", f"Deleted {slot} of the week spotlight", conn=conn)
                conn.commit()
                self.send_json({"success": True})
                return

            # 12. /api/quizzes/<id> (Author or Mod/Admin delete quiz)
            m_qdel = re.match(r"^/api/quizzes/(\d+)$", path)
            if m_qdel:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                qz_id = int(m_qdel.group(1))
                cur.execute("SELECT author_id, title FROM quizzes WHERE id = ?", (qz_id,))
                qz = cur.fetchone()
                if not qz:
                    self.send_error_json("Quiz not found", 404)
                    return
                if qz["author_id"] != user["id"] and user["role"] not in ("admin", "moderator"):
                    self.send_error_json("Permission denied", 403)
                    return
                cur.execute("DELETE FROM quizzes WHERE id = ?", (qz_id,))
                if user["role"] in ("admin", "moderator") and qz["author_id"] != user["id"]:
                    self.log_moderation(user["id"], "delete_quiz", f"Deleted quiz '{qz['title']}' (ID {qz_id})", conn=conn)
                conn.commit()
                self.send_json({"success": True})
                return

            # 13. /api/music/links/<provider> (Unlink Spotify / Apple Music / YouTube Music)
            m_mlink_del = re.match(r"^/api/music/links/(spotify|apple_music|youtube_music)$", path)
            if m_mlink_del:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                prov = m_mlink_del.group(1)
                cur.execute("UPDATE user_music_links SET is_connected = 0, profile_url = '' WHERE user_id = ? AND provider = ?", (user["id"], prov))
                cur.execute("UPDATE user_music_playlists SET is_active = 0 WHERE user_id = ? AND provider = ?", (user["id"], prov))
                conn.commit()
                self.send_json({"success": True})
                return

            # 14. /api/music/playlists/<id> (Delete saved playlist)
            m_mpl_del = re.match(r"^/api/music/playlists/(\d+)$", path)
            if m_mpl_del:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                pl_id = int(m_mpl_del.group(1))
                cur.execute("DELETE FROM user_music_playlists WHERE id = ? AND user_id = ?", (pl_id, user["id"]))
                conn.commit()
                self.send_json({"success": True})
                return

            # 15. /api/media/<id>/status or /api/watchlist/<id> (Remove movie/TV show from user's watchlist)
            m_wl_del = re.match(r"^/api/(?:media/(\d+)/status|watchlist/(\d+))$", path)
            if m_wl_del:
                if not user:
                    self.send_error_json("Unauthorized", 401)
                    return
                media_id = int(m_wl_del.group(1) or m_wl_del.group(2))
                cur.execute("DELETE FROM user_media_ratings WHERE user_id = ? AND media_id = ?", (user["id"], media_id))
                conn.commit()
                self.send_json({"success": True})
                return

            self.send_error_json("Not found", 404)
        finally:
            conn.close()

def run_server(port=None):
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    init_db()
    seed_db()
    env_port = os.environ.get("PORT")
    selected_port = port or (int(env_port) if env_port else 8080)
    http.server.ThreadingHTTPServer.allow_reuse_address = True

    max_attempts = 1 if env_port else 10
    for attempt_port in range(selected_port, selected_port + max_attempts):
        try:
            server_address = ("0.0.0.0", attempt_port)
            httpd = http.server.ThreadingHTTPServer(server_address, HPLRRequestHandler)
            print(f"\n=======================================================")
            print(f"\u2665\ufe0e Hopeless Romantics Club (HPLR) Server is LIVE!")
            print(f"-> Listening on http://0.0.0.0:{attempt_port} (http://localhost:{attempt_port})")
            print(f"=======================================================\n")
            try:
                httpd.serve_forever()
            except KeyboardInterrupt:
                print("\nShutting down server...")
                httpd.server_close()
            return
        except OSError as e:
            if e.errno == 48 and not env_port:
                print(f"Notice: Port {attempt_port} is busy, checking port {attempt_port + 1}...")
                continue
            raise e

if __name__ == "__main__":
    run_server()
