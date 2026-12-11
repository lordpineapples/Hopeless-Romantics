import sqlite3
import os
import hashlib
import hmac
import base64
import secrets
import json

try:
    from argon2 import PasswordHasher
    from argon2.exceptions import VerifyMismatchError, InvalidHashError
    _ARGON2_HASHER = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=4)
except ImportError:
    _ARGON2_HASHER = None
    VerifyMismatchError = Exception
    InvalidHashError = Exception

try:
    from cryptography.fernet import Fernet, InvalidToken
except ImportError:
    Fernet = None
    InvalidToken = Exception

DB_PATH = os.environ.get("DB_PATH") or os.path.join(os.path.dirname(__file__), "..", "data", "hplr.db")
DEFAULT_ACTOR_PHOTO = "/images/default-actor.png"
DEFAULT_ACTRESS_PHOTO = "/images/default-actress.png"

def normalize_actor_gender(gender_val) -> str:
    """Normalize TMDB numeric gender codes (1=female, 2=male) or string labels."""
    if gender_val in (1, "1", "female", "actress", "Female", "Actress", "F", "f"):
        return "female"
    if gender_val in (2, "2", "male", "actor", "Male", "Actor", "M", "m"):
        return "male"
    return ""

def default_actor_photo(gender_val="") -> str:
    return DEFAULT_ACTRESS_PHOTO if normalize_actor_gender(gender_val) == "female" else DEFAULT_ACTOR_PHOTO

ZODIAC_RANGES = [
    ((1, 1), (1, 19), "Capricorn \u2651\ufe0e"),
    ((1, 20), (2, 18), "Aquarius \u2652\ufe0e"),
    ((2, 19), (3, 20), "Pisces \u2653\ufe0e"),
    ((3, 21), (4, 19), "Aries \u2648\ufe0e"),
    ((4, 20), (5, 20), "Taurus \u2649\ufe0e"),
    ((5, 21), (6, 20), "Gemini \u264a\ufe0e"),
    ((6, 21), (7, 22), "Cancer \u264b\ufe0e"),
    ((7, 23), (8, 22), "Leo \u264c\ufe0e"),
    ((8, 23), (9, 22), "Virgo \u264d\ufe0e"),
    ((9, 23), (10, 22), "Libra \u264e\ufe0e"),
    ((10, 23), (11, 21), "Scorpio \u264f\ufe0e"),
    ((11, 22), (12, 21), "Sagittarius \u2650\ufe0e"),
    ((12, 22), (12, 31), "Capricorn \u2651\ufe0e"),
]

ACTOR_SEED_BIRTHDAYS = {
    "Glen Powell": "1988-10-21",
    "Sydney Sweeney": "1997-09-12",
    "Son Ye-jin": "1982-01-11",
    "Hyun Bin": "1982-09-25",
    "Ryan Gosling": "1980-11-12",
    "Rachel McAdams": "1978-11-17",
    "Meg Ryan": "1961-11-19",
    "Hugh Grant": "1960-09-09",
    "Julia Roberts": "1967-10-28",
    "Park Seo-joon": "1988-12-16",
    "Ayo Edebiri": "1995-10-03",
    "Henry Golding": "1987-02-05",
    "Constance Wu": "1982-03-22",
}

def compute_zodiac_sign(birth_date_str: str) -> str:
    if not birth_date_str or "-" not in birth_date_str:
        return ""
    parts = birth_date_str.strip().split("-")
    if len(parts) < 3:
        return ""
    try:
        m = int(parts[1])
        d = int(parts[2][:2])
    except ValueError:
        return ""
    md = (m, d)
    for start, end, sign in ZODIAC_RANGES:
        if start <= md <= end:
            return sign
    return ""

def get_db():
    conn = sqlite3.connect(DB_PATH, timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn

def _get_crypto_keys() -> tuple[bytes, bytes]:
    """Load PII HMAC & Fernet keys from env vars, or persist per-instance keys beside DB_PATH."""
    hash_secret_env = os.environ.get("PII_HASH_SECRET", "").strip()
    enc_key_env = os.environ.get("PII_ENCRYPTION_KEY", "").strip()

    if hash_secret_env and enc_key_env:
        hash_secret = hash_secret_env.encode("utf-8")
        try:
            # Accept either a standard 44-char Fernet key or derive one safely
            if Fernet:
                Fernet(enc_key_env.encode("utf-8"))
            enc_key = enc_key_env.encode("utf-8")
        except Exception:
            enc_key = base64.urlsafe_b64encode(hashlib.sha256(enc_key_env.encode("utf-8")).digest())
        return hash_secret, enc_key

    key_dir = os.path.dirname(os.path.abspath(DB_PATH))
    os.makedirs(key_dir, exist_ok=True)
    key_file = os.path.join(key_dir, ".hplr_keys.json")
    stored = {}
    if os.path.exists(key_file):
        try:
            with open(key_file, "r", encoding="utf-8") as f:
                stored = json.load(f)
        except Exception:
            stored = {}

    changed = False
    if not hash_secret_env:
        if not stored.get("pii_hash_secret"):
            stored["pii_hash_secret"] = secrets.token_hex(32)
            changed = True
        hash_secret_env = stored["pii_hash_secret"]

    if not enc_key_env:
        if not stored.get("pii_encryption_key"):
            raw_key = Fernet.generate_key().decode("utf-8") if Fernet else base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("utf-8")
            stored["pii_encryption_key"] = raw_key
            changed = True
        enc_key_env = stored["pii_encryption_key"]

    if changed:
        try:
            with open(key_file, "w", encoding="utf-8") as f:
                json.dump(stored, f)
            os.chmod(key_file, 0o600)
        except Exception:
            pass

    hash_secret = hash_secret_env.encode("utf-8")
    try:
        if Fernet:
            Fernet(enc_key_env.encode("utf-8"))
        enc_key = enc_key_env.encode("utf-8")
    except Exception:
        enc_key = base64.urlsafe_b64encode(hashlib.sha256(enc_key_env.encode("utf-8")).digest())
    return hash_secret, enc_key

def hash_email_lookup(email: str) -> str:
    """Return a keyed HMAC-SHA256 blind index for exact email lookups without storing plaintext."""
    clean = (email or "").strip().lower()
    if not clean:
        return ""
    hash_secret, _ = _get_crypto_keys()
    return hmac.new(hash_secret, clean.encode("utf-8"), hashlib.sha256).hexdigest()

def encrypt_pii(value: str) -> str:
    """Encrypt reversible PII (like email) at rest with Fernet (AES-CBC + HMAC-SHA256)."""
    clean = (value or "").strip()
    if not clean:
        return ""
    if Fernet is None:
        return clean
    _, enc_key = _get_crypto_keys()
    return "fernet:" + Fernet(enc_key).encrypt(clean.encode("utf-8")).decode("utf-8")

def decrypt_pii(token: str) -> str:
    """Decrypt stored PII ciphertext for authorized owner views."""
    val = (token or "").strip()
    if not val:
        return ""
    if val.startswith("fernet:"):
        if Fernet is None:
            return ""
        _, enc_key = _get_crypto_keys()
        try:
            return Fernet(enc_key).decrypt(val[7:].encode("utf-8")).decode("utf-8")
        except Exception:
            return ""
    return val

def hash_session_token(raw_token: str) -> str:
    """One-way SHA-256 hash for bearer session tokens stored in SQLite."""
    tok = (raw_token or "").strip()
    return hashlib.sha256(tok.encode("utf-8")).hexdigest() if tok else ""

def hash_password(password: str, salt: str = None) -> tuple[str, str]:
    if _ARGON2_HASHER is not None and salt is None:
        return _ARGON2_HASHER.hash(password), "argon2id"
    if not salt:
        salt = secrets.token_hex(16)
    iterations = 600000
    hashed = hashlib.pbkdf2_hmac(
        'sha256',
        password.encode('utf-8'),
        salt.encode('utf-8'),
        iterations
    ).hex()
    return f"pbkdf2_sha256${iterations}${hashed}", salt

def verify_password(password: str, hashed: str, salt: str) -> bool:
    if not hashed:
        return False
    if hashed.startswith("$argon2"):
        if _ARGON2_HASHER is None:
            return False
        try:
            return _ARGON2_HASHER.verify(hashed, password)
        except (VerifyMismatchError, InvalidHashError, Exception):
            return False
    if hashed.startswith("pbkdf2_sha256$"):
        try:
            _, iters_str, expected_hex = hashed.split("$", 2)
            iters = int(iters_str)
        except ValueError:
            return False
        test_hex = hashlib.pbkdf2_hmac(
            'sha256',
            password.encode('utf-8'),
            (salt or "").encode('utf-8'),
            iters
        ).hex()
        return hmac.compare_digest(test_hex, expected_hex)
    # Legacy 100,000-iteration PBKDF2 hash
    legacy_hex = hashlib.pbkdf2_hmac(
        'sha256',
        password.encode('utf-8'),
        (salt or "").encode('utf-8'),
        100000
    ).hex()
    return hmac.compare_digest(legacy_hex, hashed)

def needs_password_rehash(hashed: str) -> bool:
    if not hashed:
        return True
    if _ARGON2_HASHER is not None:
        if not hashed.startswith("$argon2"):
            return True
        try:
            return _ARGON2_HASHER.check_needs_rehash(hashed)
        except Exception:
            return True
    return not hashed.startswith("pbkdf2_sha256$600000$")

def init_db():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = get_db()
    cur = conn.cursor()

    cur.executescript("""
    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user', -- 'user', 'moderator', 'admin'
        avatar_url TEXT DEFAULT '',
        banner_url TEXT DEFAULT '',
        bio TEXT DEFAULT '',
        is_banned INTEGER DEFAULT 0,
        ban_reason TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS actors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        photo_url TEXT DEFAULT '',
        birth_year INTEGER,
        bio TEXT DEFAULT '',
        notable_works TEXT DEFAULT '',
        added_by INTEGER REFERENCES users(id),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS media_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        type TEXT NOT NULL, -- 'movie' or 'tv'
        poster_url TEXT DEFAULT '',
        banner_url TEXT DEFAULT '',
        release_year INTEGER,
        runtime_or_episodes TEXT DEFAULT '',
        country TEXT DEFAULT 'USA',
        director TEXT DEFAULT '',
        synopsis TEXT DEFAULT '',
        tropes TEXT DEFAULT '', -- comma separated
        added_by INTEGER REFERENCES users(id),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS media_cast (
        media_id INTEGER REFERENCES media_items(id) ON DELETE CASCADE,
        actor_id INTEGER REFERENCES actors(id) ON DELETE CASCADE,
        character_name TEXT DEFAULT '',
        is_lead INTEGER DEFAULT 0,
        PRIMARY KEY (media_id, actor_id)
    );

    CREATE TABLE IF NOT EXISTS user_media_ratings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        media_id INTEGER REFERENCES media_items(id) ON DELETE CASCADE,
        score INTEGER NOT NULL, -- 1 to 10
        status TEXT DEFAULT 'completed', -- 'to_be_watched', 'watching', 'completed', 'dropped'
        review_title TEXT DEFAULT '',
        review_text TEXT DEFAULT '',
        is_spoiler INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (user_id, media_id)
    );

    CREATE TABLE IF NOT EXISTS discussion_categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT UNIQUE NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        icon TEXT DEFAULT 'sparkles',
        color TEXT DEFAULT '#ec4899',
        display_order INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS forum_threads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category_id INTEGER REFERENCES discussion_categories(id) ON DELETE CASCADE,
        author_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        media_id INTEGER REFERENCES media_items(id) ON DELETE SET NULL,
        is_pinned INTEGER DEFAULT 0,
        is_locked INTEGER DEFAULT 0,
        views_count INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS thread_comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id INTEGER REFERENCES forum_threads(id) ON DELETE CASCADE,
        author_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        parent_comment_id INTEGER REFERENCES thread_comments(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS feed_posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        author_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        media_id INTEGER REFERENCES media_items(id) ON DELETE SET NULL,
        image_url TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS feed_post_comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        post_id INTEGER REFERENCES feed_posts(id) ON DELETE CASCADE,
        author_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS likes (
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        target_type TEXT NOT NULL, -- 'feed_post', 'thread', 'comment', 'pitch'
        target_id INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, target_type, target_id)
    );

    CREATE TABLE IF NOT EXISTS custom_pitches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        author_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        tagline TEXT DEFAULT '',
        format TEXT DEFAULT 'Movie', -- 'Movie', 'Limited Series', 'K-Drama', 'Holiday Special'
        setting TEXT DEFAULT '',
        synopsis TEXT NOT NULL,
        tropes TEXT DEFAULT '',
        soundtrack_vibe TEXT DEFAULT '',
        lead1_actor_id INTEGER REFERENCES actors(id) ON DELETE SET NULL,
        lead1_role_name TEXT DEFAULT '',
        lead2_actor_id INTEGER REFERENCES actors(id) ON DELETE SET NULL,
        lead2_role_name TEXT DEFAULT '',
        supporting_cast_json TEXT DEFAULT '[]',
        banner_url TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS pitch_comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pitch_id INTEGER REFERENCES custom_pitches(id) ON DELETE CASCADE,
        author_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS user_follows (
        follower_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        following_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (follower_id, following_id)
    );

    CREATE TABLE IF NOT EXISTS user_blocks (
        blocker_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        blocked_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (blocker_id, blocked_id)
    );

    CREATE TABLE IF NOT EXISTS conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        is_group INTEGER DEFAULT 0,
        title TEXT DEFAULT '',
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS conversation_members (
        conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (conversation_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS direct_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
        sender_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS moderation_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        moderator_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        action TEXT NOT NULL, -- 'delete_post', 'delete_thread', 'delete_comment', 'ban_user', 'unban_user', 'delete_user', 'change_role'
        target_info TEXT NOT NULL,
        reason TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS media_comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        media_id INTEGER REFERENCES media_items(id) ON DELETE CASCADE,
        author_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS actor_comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_id INTEGER REFERENCES actors(id) ON DELETE CASCADE,
        author_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        actor_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        type TEXT NOT NULL, -- 'like', 'comment', 'message', 'mention'
        target_type TEXT NOT NULL, -- 'feed_post', 'pitch', 'thread', 'media', 'actor', 'conversation'
        target_id INTEGER NOT NULL,
        message TEXT NOT NULL,
        is_read INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS user_lists (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT DEFAULT '',
        cover_url TEXT DEFAULT '',
        is_public INTEGER DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS user_list_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        list_id INTEGER REFERENCES user_lists(id) ON DELETE CASCADE,
        media_id INTEGER REFERENCES media_items(id) ON DELETE CASCADE,
        note TEXT DEFAULT '',
        added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (list_id, media_id)
    );

    CREATE TABLE IF NOT EXISTS quizzes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT DEFAULT '',
        topic_type TEXT DEFAULT 'custom', -- 'media', 'actor', 'tag', 'custom'
        topic_label TEXT DEFAULT '',
        media_id INTEGER REFERENCES media_items(id) ON DELETE SET NULL,
        actor_id INTEGER REFERENCES actors(id) ON DELETE SET NULL,
        cover_image_url TEXT DEFAULT '',
        plays_count INTEGER DEFAULT 0,
        is_edited INTEGER DEFAULT 0,
        edited_at TIMESTAMP DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS quiz_questions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
        question_order INTEGER NOT NULL DEFAULT 0,
        question_text TEXT NOT NULL,
        image_url TEXT DEFAULT '',
        options_json TEXT NOT NULL,
        correct_index INTEGER NOT NULL DEFAULT 0,
        explanation TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS quiz_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        score INTEGER NOT NULL,
        total_questions INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS quiz_comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
        author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        is_edited INTEGER DEFAULT 0,
        edited_at TIMESTAMP DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS user_music_links (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider TEXT NOT NULL, -- 'spotify', 'apple_music', 'youtube_music'
        account_label TEXT DEFAULT '',
        profile_url TEXT DEFAULT '',
        is_connected INTEGER DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (user_id, provider)
    );

    CREATE TABLE IF NOT EXISTS user_music_playlists (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider TEXT NOT NULL, -- 'spotify', 'apple_music', 'youtube_music'
        title TEXT NOT NULL,
        playlist_url TEXT NOT NULL,
        embed_url TEXT NOT NULL,
        is_active INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)

    # Weekly Spotlights (Romantic Movie of the Week & Romantic Drama of the Week)
    cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='weekly_spotlights'")
    spotlights_existed = cur.fetchone() is not None
    cur.execute("""
    CREATE TABLE IF NOT EXISTS weekly_spotlights (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slot TEXT UNIQUE NOT NULL, -- 'movie' or 'drama'
        media_id INTEGER REFERENCES media_items(id) ON DELETE SET NULL,
        custom_title TEXT DEFAULT '',
        custom_subtitle TEXT DEFAULT '',
        custom_blurb TEXT DEFAULT '',
        custom_image_url TEXT DEFAULT '',
        updated_by INTEGER REFERENCES users(id),
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
    """)

    if not spotlights_existed:
        cur.execute("SELECT id, poster_url FROM media_items WHERE title = 'When Harry Met Sally...'")
        m_row = cur.fetchone()
        if m_row:
            cur.execute("""
                INSERT OR IGNORE INTO weekly_spotlights (slot, media_id, custom_title, custom_subtitle, custom_blurb, custom_image_url)
                VALUES (?, ?, ?, ?, ?, ?)
            """, (
                "movie",
                m_row["id"],
                "When Harry Met Sally...",
                "1989 • Classic Movie",
                '"Can men and women ever just be friends?" The timeless debate that defined romantic comedy screenwriting.',
                "https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=600&q=80"
            ))
        cur.execute("SELECT id, poster_url FROM media_items WHERE title = 'Crash Landing on You'")
        d_row = cur.fetchone()
        if d_row:
            cur.execute("""
                INSERT OR IGNORE INTO weekly_spotlights (slot, media_id, custom_title, custom_subtitle, custom_blurb, custom_image_url)
                VALUES (?, ?, ?, ?, ?, ?)
            """, (
                "drama",
                d_row["id"],
                "Crash Landing on You",
                "2019 • 16-Episode K-Drama",
                "A paragliding mishap, unforgettable slow-burn longing, and one of television's greatest romantic comedy pairings.",
                "https://images.unsplash.com/photo-1516589178581-6cd7833ae3b2?auto=format&fit=crop&w=600&q=80"
            ))

    # Safe column migrations for user settings & security
    cur.execute("PRAGMA table_info(users)")
    existing_user_cols = {row[1] for row in cur.fetchall()}
    user_migrations = [
        ("email", "TEXT DEFAULT ''"),
        ("notifications_enabled", "INTEGER DEFAULT 1"),
        ("notif_likes", "INTEGER DEFAULT 1"),
        ("notif_comments", "INTEGER DEFAULT 1"),
        ("notif_messages", "INTEGER DEFAULT 1"),
        ("notif_mentions", "INTEGER DEFAULT 1"),
        ("private_profile", "INTEGER DEFAULT 0"),
        ("show_online_status", "INTEGER DEFAULT 1"),
        ("zodiac_sign", "TEXT DEFAULT ''"),
        ("bio_bg_color", "TEXT DEFAULT ''"),
        ("auth_provider", "TEXT DEFAULT 'email'"),
        ("provider_subject", "TEXT DEFAULT ''"),
        ("email_hash", "TEXT DEFAULT ''"),
        ("email_encrypted", "TEXT DEFAULT ''"),
        ("music_autoplay", "INTEGER DEFAULT 1"),
    ]
    for col_name, col_def in user_migrations:
        if col_name not in existing_user_cols:
            cur.execute(f"ALTER TABLE users ADD COLUMN {col_name} {col_def}")

    cur.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_hash ON users(email_hash) WHERE email_hash != ''")

    # Migrate any existing plaintext emails into blind-index email_hash + encrypted email_encrypted
    cur.execute("SELECT id, email, email_hash, email_encrypted FROM users")
    for uid, plain_em, cur_eh, cur_ee in cur.fetchall():
        plain_em = (plain_em or "").strip()
        if plain_em:
            new_eh = cur_eh or hash_email_lookup(plain_em)
            new_ee = cur_ee or encrypt_pii(plain_em)
            cur.execute(
                "UPDATE users SET email_hash = ?, email_encrypted = ?, email = '' WHERE id = ?",
                (new_eh, new_ee, uid)
            )

    # Hash any legacy raw session tokens stored in sessions table
    cur.execute("SELECT token FROM sessions WHERE LENGTH(token) != 64")
    for (raw_tok,) in cur.fetchall():
        hashed_tok = hash_session_token(raw_tok)
        if hashed_tok:
            cur.execute("UPDATE OR IGNORE sessions SET token = ? WHERE token = ?", (hashed_tok, raw_tok))

    # Safe column migrations for edited posts & comments tracking
    editable_tables = (
        "feed_posts", "forum_threads", "custom_pitches",
        "feed_post_comments", "thread_comments", "pitch_comments",
        "media_comments", "actor_comments",
    )
    for tbl in editable_tables:
        cur.execute(f"PRAGMA table_info({tbl})")
        cols = {row[1] for row in cur.fetchall()}
        if "is_edited" not in cols:
            cur.execute(f"ALTER TABLE {tbl} ADD COLUMN is_edited INTEGER DEFAULT 0")
        if "edited_at" not in cols:
            cur.execute(f"ALTER TABLE {tbl} ADD COLUMN edited_at TIMESTAMP DEFAULT NULL")

    # Safe column migrations for actors full birthday + star sign + TMDB ID + gender
    cur.execute("PRAGMA table_info(actors)")
    existing_actor_cols = {row[1] for row in cur.fetchall()}
    for col_name, col_def in [
        ("birth_date", "TEXT DEFAULT ''"),
        ("zodiac_sign", "TEXT DEFAULT ''"),
        ("tmdb_id", "INTEGER DEFAULT NULL"),
        ("gender", "TEXT DEFAULT ''"),
    ]:
        if col_name not in existing_actor_cols:
            cur.execute(f"ALTER TABLE actors ADD COLUMN {col_name} {col_def}")
    cur.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_actors_tmdb ON actors(tmdb_id) WHERE tmdb_id IS NOT NULL")

    # Safe column migrations for media_items TMDB ID + type
    cur.execute("PRAGMA table_info(media_items)")
    existing_media_cols = {row[1] for row in cur.fetchall()}
    for col_name, col_def in [("tmdb_id", "INTEGER DEFAULT NULL"), ("tmdb_type", "TEXT DEFAULT ''")]:
        if col_name not in existing_media_cols:
            cur.execute(f"ALTER TABLE media_items ADD COLUMN {col_name} {col_def}")
    cur.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_media_tmdb ON media_items(tmdb_type, tmdb_id) WHERE tmdb_id IS NOT NULL")

    # Backfill full birthdays & star signs for existing seeded actors
    for a_name, b_date in ACTOR_SEED_BIRTHDAYS.items():
        z_sign = compute_zodiac_sign(b_date)
        cur.execute("""
            UPDATE actors
            SET birth_date = ?, zodiac_sign = ?, birth_year = COALESCE(birth_year, ?)
            WHERE name = ? AND (birth_date IS NULL OR birth_date = '')
        """, (b_date, z_sign, int(b_date[:4]), a_name))

    # Strip legacy emojis from existing seeded DB text so UI shows crisp symbols cleanly
    cat_replacements = {
        "💖 General Rom-Com Banter": "\u2665\ufe0e General Rom-Com Banter",
        "📼 90s & 2000s Golden Era": "\u25a3 90s & 2000s Golden Era",
        "🌸 K-Drama & Asian Romances": "\u2740 K-Drama & Asian Romances",
        "🔥 The Tropes Debate": "\u2726 The Tropes Debate",
        "💡 Pitch Room Workshops": "\u270e Pitch Room Workshops",
        "🎭 Casting & Chemistry Lounge": "\u2605 Casting & Chemistry Lounge",
        "💔 Unpopular Opinions": "\u2661 Unpopular Opinions",
    }
    for old_t, new_t in cat_replacements.items():
        cur.execute("UPDATE discussion_categories SET title = ? WHERE title = ?", (new_t, old_t))

    emoji_scrubs = [
        ("users", "bio"),
        ("feed_posts", "content"),
        ("conversations", "title"),
        ("direct_messages", "content"),
        ("user_lists", "title"),
    ]
    emoji_map = [
        ("✈️💐", "\u2727 \u2665\ufe0e"), ("☀️🌧️", "\u2600\ufe0e / \u2602\ufe0e"),
        ("💕📚", "\u2665\ufe0e \u2726"), ("🎬✨", "\u25a3 \u2726"),
        ("☔🌸", "\u2602\ufe0e \u2740"), ("💖🎆", "\u2665\ufe0e \u2727"),
        ("🎬☕", "\u25a3 \u2615\ufe0e"), ("👑☔", "\u2654 \u2602\ufe0e"),
        ("😍", "\u2665\ufe0e"), ("🍿 ", "\u266b "),
        ("🍕", "\u2726"), ("☔💖", "\u2665\ufe0e"),
        ("🔒", "\u26bf"),
    ]
    for tbl, col in emoji_scrubs:
        cur.execute(f"SELECT id, {col} FROM {tbl} WHERE {col} IS NOT NULL")
        for r_id, val in cur.fetchall():
            new_val = val
            for old_s, new_s in emoji_map:
                new_val = new_val.replace(old_s, new_s)
            if new_val != val:
                cur.execute(f"UPDATE {tbl} SET {col} = ? WHERE id = ?", (new_val, r_id))

    # Ensure dedicated owner admin account exists on existing databases
    owner_email = "owner@hopelessromantics.club"
    owner_eh = hash_email_lookup(owner_email)
    cur.execute("SELECT id FROM users WHERE username = 'hplr_admin' OR email_hash = ? OR LOWER(email) = ?", (owner_eh, owner_email))
    if not cur.fetchone():
        cur.execute("SELECT COUNT(*) FROM users")
        if cur.fetchone()[0] > 0:
            ah, asalt = hash_password("HplrAdmin!2026")
            cur.execute("""
                INSERT INTO users (username, password_hash, salt, display_name, role, email, email_hash, email_encrypted, avatar_url, banner_url, bio, auth_provider)
                VALUES (?, ?, ?, ?, 'admin', '', ?, ?, ?, ?, ?, 'email')
            """, (
                "hplr_admin", ah, asalt, "Site Administrator", owner_eh, encrypt_pii(owner_email),
                "https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=400&q=80",
                "https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=1200&q=80",
                "Hopeless Romantics Club Administrator. \u2654 \u2665\ufe0e"
            ))

    # Populate starter quizzes on existing DBs if none exist yet
    _seed_sample_quizzes(cur)

    conn.commit()
    conn.close()

def seed_db():
    conn = get_db()
    cur = conn.cursor()

    # Check if seed has already run
    cur.execute("SELECT COUNT(*) FROM users")
    if cur.fetchone()[0] > 0:
        conn.close()
        return

    print("Seeding initial HPLR database...")

    # 1. Users
    users_data = [
        ("admin", "password123", "Chief Rom-Com Officer", "admin", "admin@hplr.local",
         "https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=400&q=80",
         "https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=1200&q=80",
         "Founder of Hopeless Romantics (HPLR). Proud defender of the 1999-2004 rom-com renaissance. Always waiting for someone to run through an airport for me. \u2727 \u2665\ufe0e\n\n![Nora Ephron Quote](https://images.unsplash.com/photo-1516589178581-6cd7833ae3b2?auto=format&fit=crop&w=600&q=80)"),

        ("hplr_admin", "HplrAdmin!2026", "Site Administrator", "admin", "owner@hopelessromantics.club",
         "https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=400&q=80",
         "https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=1200&q=80",
         "Hopeless Romantics Club Administrator. \u2654 \u2665\ufe0e"),

        ("mod_cupid", "password123", "Cupid In Moderation", "moderator", "mod@hplr.local",
         "https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=400&q=80",
         "https://images.unsplash.com/photo-1492684223066-81342ee5ff30?auto=format&fit=crop&w=1200&q=80",
         "Official HPLR Community Moderator. Keeping the banter flirty and the comments respectful! Favorite trope: Grumpy x Sunshine. \u2600\ufe0e / \u2602\ufe0e"),

        ("charlotte_hearts", "password123", "Charlotte Brooks", "user", "charlotte@hplr.local",
         "https://images.unsplash.com/photo-1494790108377-be9c29b29330?auto=format&fit=crop&w=400&q=80",
         "https://images.unsplash.com/photo-1507525428034-b723cf961d3e?auto=format&fit=crop&w=1200&q=80",
         "Hopeless romantic since *When Harry Met Sally*. Watching rom-coms with peppermint tea and cozy blankets. Obsessed with enemies-to-lovers slow burns! \u2665\ufe0e \u2726"),

        ("romcom_king", "password123", "Leo Valentine", "user", "leo@hplr.local",
         "https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=400&q=80",
         "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?auto=format&fit=crop&w=1200&q=80",
         "Screenwriter at heart. Cataloging every single fake dating and forced proximity trope in cinematic history. Currently drafting three pitches in the Studio! \u25a3 \u2726"),

        ("kdrama_queen", "password123", "Min-ji Park", "user", "minji@hplr.local",
         "https://images.unsplash.com/photo-1517841905240-472988babdf9?auto=format&fit=crop&w=400&q=80",
         "https://images.unsplash.com/photo-1513151233558-d860c5398176?auto=format&fit=crop&w=1200&q=80",
         "Living for umbrella scenes, piggyback rides, and heart-fluttering K-Drama sound effects. Crash Landing on You changed my brain chemistry forever. \u2602\ufe0e \u2740")
    ]

    user_ids = {}
    for username, pwd, dname, role, email, avatar, banner, bio in users_data:
        h, s = hash_password(pwd)
        cur.execute("""
            INSERT INTO users (username, password_hash, salt, display_name, role, email, email_hash, email_encrypted, avatar_url, banner_url, bio, auth_provider)
            VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, 'email')
        """, (username, h, s, dname, role, hash_email_lookup(email), encrypt_pii(email), avatar, banner, bio))
        user_ids[username] = cur.lastrowid

    # 2. Discussion Boards / Categories
    categories_data = [
        ("general-banter", "\u2665\ufe0e General Rom-Com Banter", "Casual chats, daily thoughts, memes, and celebration of all things romantic comedy.", "sparkles", "#ec4899", 1),
        ("classics-90s-2000s", "\u25a3 90s & 2000s Golden Era", "Deep dives into Hugh Grant, Julia Roberts, Meg Ryan, and the films that defined the genre.", "film", "#a855f7", 2),
        ("asian-romance", "\u2740 K-Drama & Asian Romances", "Chaebol heirs, contract marriages, workplace rom-coms, and heart-melting Asian dramas.", "heart", "#38bdf8", 3),
        ("tropes-deep-dive", "\u2726 The Tropes Debate", "Enemies to lovers, fake dating, one bed, childhood sweethearts, and airport chases.", "flame", "#f43f5e", 4),
        ("dream-pitches-feedback", "\u270e Pitch Room Workshops", "Share and get community feedback on your custom romantic comedy pitches from the Studio.", "edit-3", "#8b5cf6", 5),
        ("casting-chemistry", "\u2605 Casting & Chemistry Lounge", "Who should star together next? Fan-castings, dream pairings, and undeniable screen presence.", "users", "#60a5fa", 6),
        ("unpopular-opinions", "\u2661 Unpopular Opinions", "Hot takes, misunderstood rom-coms, and spicy debates in a safe space.", "zap", "#e11d48", 7)
    ]

    cat_ids = {}
    for slug, title, desc, icon, color, order in categories_data:
        cur.execute("""
            INSERT INTO discussion_categories (slug, title, description, icon, color, display_order)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (slug, title, desc, icon, color, order))
        cat_ids[slug] = cur.lastrowid

    # 3. Actors Library
    actors_data = [
        ("Glen Powell", "https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?auto=format&fit=crop&w=400&q=80", 1988, "1988-10-21",
         "Charismatic American actor known for *Anyone But You* and *Set It Up*. The modern king of smirks and witty comedic banter.",
         "Anyone But You, Set It Up, Hit Man"),

        ("Sydney Sweeney", "https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=400&q=80", 1997, "1997-09-12",
         "American actress acclaimed for revitalizing the theatrical romantic comedy box office in *Anyone But You*.",
         "Anyone But You, Euphoria, The White Lotus"),

        ("Son Ye-jin", "https://images.unsplash.com/photo-1544005313-94ddf0286df2?auto=format&fit=crop&w=400&q=80", 1982, "1982-01-11",
         "Beloved South Korean queen of melodrama and romantic comedies. Internationally adored for *Crash Landing on You* and *Something in the Rain*.",
         "Crash Landing on You, The Classic, Something in the Rain"),

        ("Hyun Bin", "https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=400&q=80", 1982, "1982-09-25",
         "South Korean superstar with unparalleled swoon-factor and dry comedic delivery. Star of *Crash Landing on You* and *Secret Garden*.",
         "Crash Landing on You, Secret Garden, Memories of the Alhambra"),

        ("Ryan Gosling", "https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=400&q=80", 1980, "1980-11-12",
         "Iconic leading man who perfected the romantic comedy transition with *Crazy, Stupid, Love*, *La La Land*, and *Barbie*.",
         "Crazy Stupid Love, La La Land, The Notebook"),

        ("Rachel McAdams", "https://images.unsplash.com/photo-1524504388940-b1c1722653e1?auto=format&fit=crop&w=400&q=80", 1978, "1978-11-17",
         "The undisputed sweetheart of modern romance, bringing depth, radiant charm, and comedic brilliance to every scene.",
         "About Time, Mean Girls, Midnight in Paris, The Notebook"),

        ("Meg Ryan", "https://images.unsplash.com/photo-1580489944761-15a19d654956?auto=format&fit=crop&w=400&q=80", 1961, "1961-11-19",
         "The eternal reigning sovereign of 90s romantic comedies. Defined the genre alongside Nora Ephron.",
         "When Harry Met Sally, You've Got Mail, Sleepless in Seattle"),

        ("Hugh Grant", "https://images.unsplash.com/photo-1472099645785-5658abf4ff4e?auto=format&fit=crop&w=400&q=80", 1960, "1960-09-09",
         "Quintessential British charm, self-deprecating wit, and flustered perfection.",
         "Notting Hill, Four Weddings and a Funeral, Love Actually"),

        ("Julia Roberts", "https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&w=400&q=80", 1967, "1967-10-28",
         "Global superstar with the most dazzling smile in Hollywood history, defining rom-com greatness for decades.",
         "Notting Hill, Pretty Woman, My Best Friend's Wedding, Ticket to Paradise"),

        ("Park Seo-joon", "https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?auto=format&fit=crop&w=400&q=80", 1988, "1988-12-16",
         "The master of workplace romance and arrogant-boss-with-a-soft-heart characters in K-Drama history.",
         "What's Wrong with Secretary Kim, Fight for My Way, She Was Pretty"),

        ("Ayo Edebiri", "https://images.unsplash.com/photo-1531746020798-e6953c6e8e04?auto=format&fit=crop&w=400&q=80", 1995, "1995-10-03",
         "Golden Globe and Emmy winning sensation known for electric comedic timing, vulnerability, and magnetic chemistry.",
         "The Bear, Bottoms, Inside Out 2"),

        ("Henry Golding", "https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?auto=format&fit=crop&w=400&q=80", 1987, "1987-02-05",
         "Dashing and gracious leading man who broke onto the scene in the era-defining romantic comedy *Crazy Rich Asians*.",
         "Crazy Rich Asians, Last Christmas"),

        ("Constance Wu", "https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=400&q=80", 1982, "1982-03-22",
         "Sharp, charming, and deeply relatable actress who carried *Crazy Rich Asians* to blockbuster glory.",
         "Crazy Rich Asians, Fresh Off the Boat, Hustlers")
    ]

    actor_ids = {}
    for name, photo, year, bdate, bio, works in actors_data:
        cur.execute("""
            INSERT INTO actors (name, photo_url, birth_year, birth_date, zodiac_sign, bio, notable_works, added_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (name, photo, year, bdate, compute_zodiac_sign(bdate), bio, works, user_ids["admin"]))
        actor_ids[name] = cur.lastrowid

    # 4. Media Items (Movies and TV Shows)
    media_data = [
        ("When Harry Met Sally...", "movie",
         "https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=600&q=80",
         "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?auto=format&fit=crop&w=1200&q=80",
         1989, "1h 36m", "USA", "Rob Reiner",
         "Harry and Sally have known each other for years, and are very good friends, but they fear sex would ruin the friendship. The gold standard for friendship-to-lovers discussions in autumnal New York.",
         "Friends to Lovers, Slow Burn, New York Romance, Banter Heavy",
         [("Meg Ryan", "Sally Albright", 1)]),

        ("Crash Landing on You", "tv",
         "https://images.unsplash.com/photo-1516589178581-6cd7833ae3b2?auto=format&fit=crop&w=600&q=80",
         "https://images.unsplash.com/photo-1492684223066-81342ee5ff30?auto=format&fit=crop&w=1200&q=80",
         2019, "16 Episodes", "South Korea", "Lee Jeong-hyo",
         "A South Korean heiress accidentally paraglides into North Korea and collides straight into the arms of an army captain who decides to help her hide. A monumental romantic comedy-drama phenomenon.",
         "Forced Proximity, Forbidden Love, Fish Out of Water, Slow Burn",
         [("Son Ye-jin", "Yoon Se-ri", 1), ("Hyun Bin", "Ri Jeong-hyeok", 1)]),

        ("10 Things I Hate About You", "movie",
         "https://images.unsplash.com/photo-1485846234645-a62644f84728?auto=format&fit=crop&w=600&q=80",
         "https://images.unsplash.com/photo-1507525428034-b723cf961d3e?auto=format&fit=crop&w=1200&q=80",
         1999, "1h 37m", "USA", "Gil Junger",
         "A modernized adaptation of Shakespeare's *The Taming of the Shrew*, featuring bad-boy Patrick Verona being paid to woo fierce, cynical Kat Stratford.",
         "Enemies to Lovers, Fake Dating, High School, Paintball Date",
         []),

        ("Anyone But You", "movie",
         "https://images.unsplash.com/photo-1534447677768-be436bb09401?auto=format&fit=crop&w=600&q=80",
         "https://images.unsplash.com/photo-1506744038136-46273834b3fb?auto=format&fit=crop&w=1200&q=80",
         2023, "1h 43m", "USA", "Will Gluck",
         "After an amazing first date turns sour, Bea and Ben unexpectedly reunite at a destination wedding in Sydney, Australia. They decide to pretend to be a couple for their own selfish reasons.",
         "Fake Dating, Enemies to Lovers, Destination Wedding, Much Ado About Nothing",
         [("Glen Powell", "Ben", 1), ("Sydney Sweeney", "Bea", 1)]),

        ("Crazy Rich Asians", "movie",
         "https://images.unsplash.com/photo-1509198397868-475647b2a1e5?auto=format&fit=crop&w=600&q=80",
         "https://images.unsplash.com/photo-1513151233558-d860c5398176?auto=format&fit=crop&w=1200&q=80",
         2018, "2h 00m", "USA / Singapore", "Jon M. Chu",
         "New Yorker Rachel Chu travels with her boyfriend Nick to Singapore for his best friend's wedding, only to discover Nick belongs to one of Asia's wealthiest dynasties.",
         "Cinderella Story, Meet the Family, Luxurious Setting, Mahjong Showdown",
         [("Constance Wu", "Rachel Chu", 1), ("Henry Golding", "Nick Young", 1)]),

        ("What's Wrong with Secretary Kim", "tv",
         "https://images.unsplash.com/photo-1497215728101-856f4ea42174?auto=format&fit=crop&w=600&q=80",
         "https://images.unsplash.com/photo-1486406146926-c627a92ad1ab?auto=format&fit=crop&w=1200&q=80",
         2018, "16 Episodes", "South Korea", "Park Joon-hwa",
         "A narcissistic vice chairman of a major company is shaken to his core when his capable secretary of nine years abruptly announces her resignation.",
         "Boss and Secretary, Workplace Romance, Childhood Connection, Grumpy x Sunshine",
         [("Park Seo-joon", "Lee Young-joon", 1)]),

        ("Set It Up", "movie",
         "https://images.unsplash.com/photo-1522071820081-009f0129c71c?auto=format&fit=crop&w=600&q=80",
         "https://images.unsplash.com/photo-1517245386807-bb43f82c33c4?auto=format&fit=crop&w=1200&q=80",
         2018, "1h 45m", "USA", "Claire Scanlon",
         "Two overworked and underpaid executive assistants in New York team up to trick their demanding bosses into falling in love with each other.",
         "Matchmakers Fall in Love, Workplace, Rooftop Pizza Date, High Banter",
         [("Glen Powell", "Charlie Young", 1)]),

        ("About Time", "movie",
         "https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=600&q=80",
         "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?auto=format&fit=crop&w=1200&q=80",
         2013, "2h 03m", "UK", "Richard Curtis",
         "At the age of 21, Tim discovers he can travel in time and change what happens and has happened in his own life. His decision to make his world a better place by getting a girlfriend turns out not to be so easy.",
         "Time Travel Romance, Heartfelt, London Romance, British Charm",
         [("Rachel McAdams", "Mary", 1)]),

        ("Notting Hill", "movie",
         "https://images.unsplash.com/photo-1469854523086-cc02fe5d8800?auto=format&fit=crop&w=600&q=80",
         "https://images.unsplash.com/photo-1477959858617-67f30bc75b82?auto=format&fit=crop&w=1200&q=80",
         1999, "2h 04m", "UK", "Roger Michell",
         "The life of a simple travel bookstore owner changes forever when he meets the most famous film star in the world in his charming London shop.",
         "Ordinary Meets Celebrity, Bookshop Setting, London, Blue Door",
         [("Julia Roberts", "Anna Scott", 1), ("Hugh Grant", "William Thacker", 1)])
    ]

    media_ids = {}
    for title, mtype, poster, banner, year, runtime, country, director, syn, tropes, cast_list in media_data:
        cur.execute("""
            INSERT INTO media_items (title, type, poster_url, banner_url, release_year, runtime_or_episodes, country, director, synopsis, tropes, added_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (title, mtype, poster, banner, year, runtime, country, director, syn, tropes, user_ids["admin"]))
        m_id = cur.lastrowid
        media_ids[title] = m_id

        for actor_name, char_name, is_lead in cast_list:
            if actor_name in actor_ids:
                cur.execute("""
                    INSERT INTO media_cast (media_id, actor_id, character_name, is_lead)
                    VALUES (?, ?, ?, ?)
                """, (m_id, actor_ids[actor_name], char_name, is_lead))

    # 5. User Ratings & Watchlist entries
    ratings_data = [
        ("charlotte_hearts", "When Harry Met Sally...", 10, "completed",
         "The Pinnacle of Screenwriting & Autumn Nostalgia",
         "Nora Ephron and Rob Reiner crafted an absolute masterpiece. Meg Ryan and Billy Crystal have banter that literally flows like poetry. If you haven't watched this during October with a warm cup of cider, you're missing out on peak romance.", 0),

        ("charlotte_hearts", "Crash Landing on You", 10, "completed",
         "Will ruin your emotional stability in the best way possible",
         "Son Ye-jin and Hyun Bin's real-life chemistry is palpable in every single frame. The border crossing scene had me weeping into my pillow at 3 AM. A 10/10 recommendation.", 0),

        ("charlotte_hearts", "Anyone But You", 8, "completed",
         "Pure infectious fun! Glen and Sydney deliver",
         "Felt so refreshing to see a modern, unapologetically chaotic rom-com in movie theaters again. The koala scene had the whole theater howling.", 0),

        ("romcom_king", "10 Things I Hate About You", 10, "completed",
         "Can't Take My Eyes Off You on the Bleachers!",
         "Heath Ledger and Julia Stiles set the standard for 90s teen angst and enemies-to-lovers. Patrick singing on the bleachers with the marching band remains unmatched in cinema.", 0),

        ("romcom_king", "Set It Up", 9, "completed",
         "The rooftop pizza scene alone proves rom-coms are art",
         "Zoey Deutch and Glen Powell possess chemistry that money simply cannot buy. Fast, sharp, hilarious script.", 0),

        ("kdrama_queen", "Crash Landing on You", 10, "completed",
         "The undisputed masterpiece of romantic television",
         "I have rewatched this series four times. The supporting squad of soldiers brings so much warmth, and Captain Ri is the standard all men will be measured against.", 0),

        ("kdrama_queen", "What's Wrong with Secretary Kim", 9, "completed",
         "Park Seo-joon's comedic timing is chef's kiss",
         "Hilarious, glamorous, and the confession scenes are legendary. Classic Korean romantic comedy bliss.", 0),

        ("charlotte_hearts", "About Time", 9, "to_be_watched", "", "", 0),
        ("romcom_king", "Notting Hill", 9, "to_be_watched", "", "", 0),
        ("kdrama_queen", "Anyone But You", 8, "to_be_watched", "", "", 0),
    ]

    for uname, mtitle, score, status, r_title, r_text, spoiler in ratings_data:
        if uname in user_ids and mtitle in media_ids:
            cur.execute("""
                INSERT INTO user_media_ratings (user_id, media_id, score, status, review_title, review_text, is_spoiler)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            """, (user_ids[uname], media_ids[mtitle], score, status, r_title, r_text, spoiler))

    # 6. Forum Threads & Comments
    threads_data = [
        ("tropes-deep-dive", "charlotte_hearts", "Defending 'Enemies to Lovers' as the undisputed GOAT trope",
         "Let's be completely honest: no trope builds anticipation, tension, and banter like true enemies to lovers. When they finally stop bickering and have that breathless realization in the rain, nothing compares!\n\nWhat are your favorite enemies-to-lovers moments? For me, it's Kat and Patrick in *10 Things I Hate About You*.",
         media_ids.get("10 Things I Hate About You"), 1, 0, 142),

        ("classics-90s-2000s", "romcom_king", "Why 1999 was the greatest year for romantic comedy cinema",
         "Think about it: *Notting Hill*, *10 Things I Hate About You*, *She's All That*, *Runaway Bride*, *Drive Me Crazy*. The sheer density of iconic dialogue, soundtrack needle drops, and charismatic stars was unmatched. Are we ever going to get an era like this again?",
         media_ids.get("Notting Hill"), 0, 0, 98),

        ("asian-romance", "kdrama_queen", "The Art of the K-Drama Umbrella Scene: An Analysis ☔",
         "Is there any visual motif more romantic than a character running in the pouring rain to hold an umbrella over their love interest? The gentle tilt of the umbrella, sacrificing one shoulder to the rain... pure cinematic poetry!\n\nLet's compile a masterlist of the best umbrella moments across Korean rom-coms!",
         media_ids.get("Crash Landing on You"), 1, 0, 215),

        ("casting-chemistry", "admin", "Dream Duo: Who should Glen Powell and Ayo Edebiri star with next?",
         "Glen Powell brought back the classic theatrical rom-com smirk, and Ayo Edebiri has the sharpest wit in modern television. Who would you pair them with? Or should we just cast them opposite each other in an architectural rivals rom-com?",
         media_ids.get("Anyone But You"), 0, 0, 110)
    ]

    thread_ids = {}
    for c_slug, a_name, title, content, m_id, pinned, locked, views in threads_data:
        cur.execute("""
            INSERT INTO forum_threads (category_id, author_id, title, content, media_id, is_pinned, is_locked, views_count)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (cat_ids[c_slug], user_ids[a_name], title, content, m_id, pinned, locked, views))
        thread_ids[title] = cur.lastrowid

    # Comments for threads
    thread1_id = thread_ids.get("Defending 'Enemies to Lovers' as the undisputed GOAT trope")
    if thread1_id:
        cur.execute("""
            INSERT INTO thread_comments (thread_id, author_id, content)
            VALUES (?, ?, ?)
        """, (thread1_id, user_ids["romcom_king"], "1000% agree! The key is that the banter has to be genuine intellectual sparring, not just mean-spiritedness. When both characters are equally matched in wit, it's electric."))

        cur.execute("""
            INSERT INTO thread_comments (thread_id, author_id, content)
            VALUES (?, ?, ?)
        """, (thread1_id, user_ids["kdrama_queen"], "Enemies to lovers combined with forced proximity (snowstorm / elevator) is the supreme combination. You cannot convince me otherwise!"))

    # 7. Feed Posts (General Social Feed)
    feed_data = [
        ("charlotte_hearts", "Rewatching *When Harry Met Sally* for the 100th time. The way they both look at each other during the New Year's Eve party... my heart literally melts every single time! \u2665\ufe0e \u2727",
         media_ids.get("When Harry Met Sally..."), "https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=800&q=80"),

        ("romcom_king", "Just submitted a new pitch in the Dream Rom-Com Studio! It's an enemies-to-lovers bookstore competition set in Seattle with Rachel McAdams and Ryan Gosling reunited. Check it out and let me know your thoughts! \u25a3 \u2726",
         None, ""),

        ("kdrama_queen", "PSA: If your partner doesn't shield you from puddles when cars drive past like Captain Ri does in *Crash Landing on You*, please raise your standards immediately. \u2654 \u2602\ufe0e",
         media_ids.get("Crash Landing on You"), "")
    ]

    for u_name, content, m_id, img_url in feed_data:
        cur.execute("""
            INSERT INTO feed_posts (author_id, content, media_id, image_url)
            VALUES (?, ?, ?, ?)
        """, (user_ids[u_name], content, m_id, img_url))

    # 8. Custom Pitches ("Create Your Own Rom-Com" Studio)
    pitches_data = [
        ("romcom_king", "Between the Shelves",
         "Two rival independent bookstore owners. One rainy Seattle block. Zero chill.",
         "Movie", "Pioneer Square, Seattle during autumn",
         "Nora runs 'Chapter & Verse', an eclectic antique book haven passed down from her grandmother. Julian is an ambitious entrepreneur opening a sleek modern literary lounge right across the cobblestone street. When a city redevelopment plan threatens to demolish their entire historic block for a high-rise mall, the two bitter adversaries must stage a joint festival to save their street—only to discover that their heated arguments over paper quality and espresso beans mask an overwhelming mutual attraction.",
         "Rival Business Owners, Enemies to Lovers, Forced Proximity, Rainy City Aesthetic",
         "Acoustic indie folk, cozy vinyl jazz, Bon Iver & Norah Jones",
         actor_ids.get("Ryan Gosling"), "Julian Vance",
         actor_ids.get("Rachel McAdams"), "Nora Hayes",
         json.dumps([
             {"actor_id": actor_ids.get("Ayo Edebiri"), "role_name": "Maya (Nora's chaotic barista bestie)", "archetype": "Loyal Wingwoman"},
             {"actor_id": actor_ids.get("Hugh Grant"), "role_name": "Lord Sterling (The eccentric antique collector)", "archetype": "Quirky Mentor"}
         ]),
         "https://images.unsplash.com/photo-1507842229458-577002623d24?auto=format&fit=crop&w=1200&q=80"),

        ("charlotte_hearts", "The Secret Recipe for Falling",
         "She reviews restaurants anonymously. He's the chef whose pasta made her cry. Then came the reality TV contract.",
         "Limited Series", "Tuscany & Florence, Italy during grape harvest",
         "Gemma is the food world's most feared anonymous culinary critic, writing ruthless yet poetic reviews under the alias 'The Palate'. Leo is a passionate Michelin-starred chef whose newest venture Gemma savagely panned. When they are both hired as blind celebrity judges on a prestigious Italian cooking contest, neither knows the other's real identity. Stranded in a picturesque Tuscan villa with only one functioning kitchen, every culinary face-off turns into simmering emotional tension.",
         "Secret Identity, Grumpy Chef x Sunshine Critic, Italy Destination, One Kitchen",
         "Classic Italian pop, romantic accordion, acoustic guitar melodies",
         actor_ids.get("Glen Powell"), "Chef Leo Rossi",
         actor_ids.get("Son Ye-jin"), "Gemma Vance",
         json.dumps([
             {"actor_id": actor_ids.get("Park Seo-joon"), "role_name": "Min-ho (The suave sommelier rival)", "archetype": "Charismatic Rival"},
             {"actor_id": actor_ids.get("Julia Roberts"), "role_name": "Contessa Beatrice (The demanding estate owner)", "archetype": "Wise Matchmaker"}
         ]),
         "https://images.unsplash.com/photo-1516483638261-f4dbaf036963?auto=format&fit=crop&w=1200&q=80")
    ]

    for author, title, tagline, fmt, setting, syn, tropes, music, l1_id, l1_role, l2_id, l2_role, supp, banner in pitches_data:
        cur.execute("""
            INSERT INTO custom_pitches (
                author_id, title, tagline, format, setting, synopsis, tropes, soundtrack_vibe,
                lead1_actor_id, lead1_role_name, lead2_actor_id, lead2_role_name,
                supporting_cast_json, banner_url
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            user_ids[author], title, tagline, fmt, setting, syn, tropes, music,
            l1_id, l1_role, l2_id, l2_role, supp, banner
        ))
        p_id = cur.lastrowid

        # Comments on the pitch
        cur.execute("""
            INSERT INTO pitch_comments (pitch_id, author_id, content)
            VALUES (?, ?, ?)
        """, (p_id, user_ids["admin"], "This needs a Hollywood bidding war right now. The cast pairing is sublime!"))

    # 9. Follows
    follows_data = [
        ("charlotte_hearts", "romcom_king"),
        ("charlotte_hearts", "kdrama_queen"),
        ("romcom_king", "charlotte_hearts"),
        ("kdrama_queen", "charlotte_hearts"),
        ("admin", "mod_cupid"),
        ("mod_cupid", "admin")
    ]
    for follower, following in follows_data:
        cur.execute("""
            INSERT INTO user_follows (follower_id, following_id)
            VALUES (?, ?)
        """, (user_ids[follower], user_ids[following]))

    # 10. Direct Messages and Group Chats
    # 1-on-1 between charlotte and romcom_king
    cur.execute("""
        INSERT INTO conversations (is_group, title, created_by)
        VALUES (0, '', ?)
    """, (user_ids["charlotte_hearts"],))
    conv_dm = cur.lastrowid
    cur.execute("INSERT INTO conversation_members (conversation_id, user_id) VALUES (?, ?)", (conv_dm, user_ids["charlotte_hearts"]))
    cur.execute("INSERT INTO conversation_members (conversation_id, user_id) VALUES (?, ?)", (conv_dm, user_ids["romcom_king"]))

    dm_msgs = [
        ("charlotte_hearts", "Hey Leo! Did you see the new pitch room updates?"),
        ("romcom_king", "Yes! I just uploaded my Seattle bookstore pitch! Can't wait for your thoughts."),
        ("charlotte_hearts", "Just read it\u2014Ryan Gosling and Rachel McAdams reunited?! You are a genius! \u2665\ufe0e")
    ]
    for s_name, msg in dm_msgs:
        cur.execute("INSERT INTO direct_messages (conversation_id, sender_id, content) VALUES (?, ?, ?)", (conv_dm, user_ids[s_name], msg))

    # Group chat: "Hopeless Romantics Watch Club"
    cur.execute("""
        INSERT INTO conversations (is_group, title, created_by)
        VALUES (1, '\u266b Rom-Com Friday Watch Club', ?)
    """, (user_ids["admin"],))
    conv_grp = cur.lastrowid
    for u in ["admin", "mod_cupid", "charlotte_hearts", "romcom_king", "kdrama_queen"]:
        cur.execute("INSERT INTO conversation_members (conversation_id, user_id) VALUES (?, ?)", (conv_grp, user_ids[u]))

    grp_msgs = [
        ("admin", "Welcome to the official Hopeless Romantics Watch Club! Every Friday night we vote on a classic."),
        ("kdrama_queen", "Can we vote between Crash Landing on You or Set It Up this week?!"),
        ("mod_cupid", "I am definitely voting for Set It Up, rooftop pizza is unbeatable! \u2726")
    ]
    for s_name, msg in grp_msgs:
        cur.execute("INSERT INTO direct_messages (conversation_id, sender_id, content) VALUES (?, ?, ?)", (conv_grp, user_ids[s_name], msg))

    # 11. Sample Media & Actor Comments
    if "When Harry Met Sally..." in media_ids:
        cur.execute("INSERT INTO media_comments (media_id, author_id, content) VALUES (?, ?, ?)",
                    (media_ids["When Harry Met Sally..."], user_ids["charlotte_hearts"], "That New Year's Eve speech still gives me butterflies! @romcom_king do you agree?"))
    if "Glen Powell" in actor_ids:
        cur.execute("INSERT INTO actor_comments (actor_id, author_id, content) VALUES (?, ?, ?)",
                    (actor_ids["Glen Powell"], user_ids["charlotte_hearts"], "Singlehandedly brought back theatrical rom-com smirks!"))

    # 12. Sample Custom Playlists / Lists
    cur.execute("""
        INSERT INTO user_lists (user_id, title, description, cover_url, is_public)
        VALUES (?, ?, ?, ?, ?)
    """, (
        user_ids["charlotte_hearts"],
        "Rainy Day Comfort Rom-Coms \u2665\ufe0e",
        "My ultimate cozy marathon list for autumn afternoons with tea and blankets.",
        "https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=600&q=80",
        1
    ))
    list1_id = cur.lastrowid
    for m_title, note in [("When Harry Met Sally...", "Peak autumn vibes"), ("Notting Hill", "Blue door magic"), ("About Time", "Always brings happy tears")]:
        if m_title in media_ids:
            cur.execute("INSERT INTO user_list_items (list_id, media_id, note) VALUES (?, ?, ?)", (list1_id, media_ids[m_title], note))

    cur.execute("""
        INSERT INTO user_lists (user_id, title, description, cover_url, is_public)
        VALUES (?, ?, ?, ?, ?)
    """, (
        user_ids["charlotte_hearts"],
        "Secret Guilty Pleasure Watchlist \u26bf",
        "Private list of cheesy rom-coms I watch on repeat.",
        "",
        0
    ))
    list2_id = cur.lastrowid
    if "Anyone But You" in media_ids:
        cur.execute("INSERT INTO user_list_items (list_id, media_id, note) VALUES (?, ?, ?)", (list2_id, media_ids["Anyone But You"], "Pure chaos"))

    # 13. Weekly Spotlights (Movie & Drama of the Week)
    if "When Harry Met Sally..." in media_ids:
        cur.execute("""
            INSERT OR IGNORE INTO weekly_spotlights (slot, media_id, custom_title, custom_subtitle, custom_blurb, custom_image_url, updated_by)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (
            "movie",
            media_ids["When Harry Met Sally..."],
            "When Harry Met Sally...",
            "1989 • Classic Movie",
            '"Can men and women ever just be friends?" The timeless debate that defined romantic comedy screenwriting.',
            "https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=600&q=80",
            user_ids["admin"]
        ))
    if "Crash Landing on You" in media_ids:
        cur.execute("""
            INSERT OR IGNORE INTO weekly_spotlights (slot, media_id, custom_title, custom_subtitle, custom_blurb, custom_image_url, updated_by)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (
            "drama",
            media_ids["Crash Landing on You"],
            "Crash Landing on You",
            "2019 • 16-Episode K-Drama",
            "A paragliding mishap, unforgettable slow-burn longing, and one of television's greatest romantic comedy pairings.",
            "https://images.unsplash.com/photo-1516589178581-6cd7833ae3b2?auto=format&fit=crop&w=600&q=80",
            user_ids["admin"]
        ))

    # 14. Seed Sample Community Quizzes for Games Page
    _seed_sample_quizzes(cur, user_ids, media_ids, actor_ids)

    conn.commit()
    conn.close()
    print("Database seeding completed successfully!")

def _seed_sample_quizzes(cur, user_ids=None, media_ids=None, actor_ids=None):
    cur.execute("SELECT COUNT(*) FROM quizzes")
    if cur.fetchone()[0] > 0:
        return
    if not user_ids:
        cur.execute("SELECT id, username FROM users LIMIT 10")
        user_ids = {r["username"]: r["id"] for r in cur.fetchall()}
    author_id = user_ids.get("charlotte_hearts") or user_ids.get("admin") or next(iter(user_ids.values()), None)
    if not author_id:
        return
    if not media_ids:
        cur.execute("SELECT id, title FROM media_items LIMIT 20")
        media_ids = {r["title"]: r["id"] for r in cur.fetchall()}

    harry_id = media_ids.get("When Harry Met Sally...")
    cur.execute("""
        INSERT INTO quizzes (author_id, title, description, topic_type, topic_label, media_id, cover_image_url)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (
        author_id,
        "Golden Era Rom-Com Quote & Scene Challenge",
        "Test your memory on iconic 90s and 2000s romantic comedy moments, New Year's confessions, and bookstore meet-cutes!",
        "media" if harry_id else "custom",
        "When Harry Met Sally..." if harry_id else "Classic Rom-Coms",
        harry_id,
        "https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=800&q=80"
    ))
    q1_id = cur.lastrowid
    q1_questions = [
        (
            0,
            "Which holiday brings Harry and Sally together for his famous speech about wanting the rest of your life to start as soon as possible?",
            "https://images.unsplash.com/photo-1467810563316-b5476525c0f9?auto=format&fit=crop&w=700&q=80",
            json.dumps(["Thanksgiving Eve", "New Year's Eve", "Valentine's Day", "Christmas Eve"]),
            1,
            "Harry sprints across Manhattan on New Year's Eve to confess his love!"
        ),
        (
            1,
            "In Notting Hill, Anna Scott famously stands in William Thacker's bookshop and says: 'I'm also just a girl, standing in front of a boy...'",
            "https://images.unsplash.com/photo-1507842217343-583bb7270b66?auto=format&fit=crop&w=700&q=80",
            json.dumps(["...waiting for rain.", "...asking him to love her.", "...buying a travel guide.", "...looking for coffee."]),
            1,
            "One of the most quoted lines in British romantic comedy history."
        ),
        (
            2,
            "Which flower-themed poem does Kat Stratford read through tears in '10 Things I Hate About You'?",
            "https://images.unsplash.com/photo-1455390582262-044cdead277a?auto=format&fit=crop&w=700&q=80",
            json.dumps(["A Shakespearean sonnet adaptation", "A French haiku", "An acoustic song", "A breakup letter"]),
            0,
            "Inspired by Sonnet 141, Kat reads her poem right in English class."
        ),
    ]
    for order_i, q_txt, img_u, opts_j, c_idx, expl in q1_questions:
        cur.execute("""
            INSERT INTO quiz_questions (quiz_id, question_order, question_text, image_url, options_json, correct_index, explanation)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (q1_id, order_i, q_txt, img_u, opts_j, c_idx, expl))

    cur.execute("""
        INSERT INTO quizzes (author_id, title, description, topic_type, topic_label, cover_image_url)
        VALUES (?, ?, ?, 'tag', ?, ?)
    """, (
        user_ids.get("kdrama_queen") or author_id,
        "How Well Do You Know Enemies to Lovers & K-Drama Tropes?",
        "From rainy umbrella rescues to fake dating contracts — see if you're a certified Hopeless Romantic.",
        "Enemies to Lovers",
        "https://images.unsplash.com/photo-1516589178581-6cd7833ae3b2?auto=format&fit=crop&w=800&q=80"
    ))
    q2_id = cur.lastrowid
    q2_questions = [
        (
            0,
            "What classic rom-com weather event almost guarantees a coat-sharing or umbrella-tilt moment?",
            "https://images.unsplash.com/photo-1515694346937-94d85e41e6f0?auto=format&fit=crop&w=700&q=80",
            json.dumps(["Sudden downpour", "Light fog", "Afternoon breeze", "Heatwave"]),
            0,
            "Sudden rainstorms practically power half of all K-drama romance cinematography."
        ),
        (
            1,
            "When two characters sign a fake relationship agreement, which rule is ALWAYS broken by episode 6?",
            "https://images.unsplash.com/photo-1511988617509-a57c8a288659?auto=format&fit=crop&w=700&q=80",
            json.dumps(["No catching real feelings", "No splitting dessert", "No texting after midnight", "No borrowing playlists"]),
            0,
            "'Rule #1: Do not fall in love' never survives past the midpoint."
        ),
    ]
    for order_i, q_txt, img_u, opts_j, c_idx, expl in q2_questions:
        cur.execute("""
            INSERT INTO quiz_questions (quiz_id, question_order, question_text, image_url, options_json, correct_index, explanation)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (q2_id, order_i, q_txt, img_u, opts_j, c_idx, expl))

if __name__ == "__main__":
    init_db()
    seed_db()
