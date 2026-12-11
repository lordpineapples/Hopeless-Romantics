"""
TMDB (The Movie Database) client, batch rom-com importer, and on-demand lookup/import helpers
for Hopeless Romantics Club (HPLR).
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db import (
    DEFAULT_ACTOR_PHOTO, DEFAULT_ACTRESS_PHOTO,
    compute_zodiac_sign, default_actor_photo, get_db, init_db,
    normalize_actor_gender, seed_db
)

TMDB_API_BASE = "https://api.themoviedb.org/3"
TMDB_IMG_POSTER = "https://image.tmdb.org/t/p/w500"
TMDB_IMG_BANNER = "https://image.tmdb.org/t/p/w1280"

COUNTRY_MAP = {
    "US": "USA",
    "GB": "UK",
    "KR": "South Korea",
    "CN": "China",
    "TW": "Taiwan",
    "HK": "Hong Kong",
    "JP": "Japan",
    "CA": "Canada",
    "AU": "Australia",
    "FR": "France",
    "ES": "Spain",
    "DE": "Germany",
    "IT": "Italy",
    "IN": "India",
    "TH": "Thailand",
    "PH": "Philippines",
}

LANG_COUNTRY_FALLBACK = {
    "en": "USA",
    "ko": "South Korea",
    "zh": "China",
    "ja": "Japan",
    "fr": "France",
    "es": "Spain",
    "hi": "India",
    "th": "Thailand",
}

NOISE_KEYWORDS = {
    "woman director",
    "aftercreditsstinger",
    "duringcreditsstinger",
    "based on novel or book",
    "remake",
    "sequel",
    "anthology",
}


def _load_tmdb_credentials() -> tuple[str, str]:
    read_token = os.environ.get("TMDB_READ_TOKEN", "").strip()
    api_key = os.environ.get("TMDB_API_KEY", "").strip()
    if read_token or api_key:
        return read_token, api_key

    env_path = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".env"))
    if os.path.exists(env_path):
        with open(env_path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip()
                v = v.strip().strip('"').strip("'")
                if k == "TMDB_READ_TOKEN" and not read_token:
                    read_token = v
                elif k == "TMDB_API_KEY" and not api_key:
                    api_key = v
    return read_token, api_key


def is_tmdb_configured() -> bool:
    tok, key = _load_tmdb_credentials()
    return bool(tok or key)


def tmdb_get(path: str, params: dict | None = None, delay: float = 0.035) -> dict:
    """Perform a throttled, retry-safe GET request against TMDB API v3."""
    read_token, api_key = _load_tmdb_credentials()
    if not read_token and not api_key:
        raise RuntimeError("TMDB credentials are not configured (set TMDB_READ_TOKEN or TMDB_API_KEY).")

    q = dict(params or {})
    if not read_token and api_key:
        q["api_key"] = api_key
    qs = urllib.parse.urlencode({k: v for k, v in q.items() if v is not None and v != ""})
    url = f"{TMDB_API_BASE}{path}" + (f"?{qs}" if qs else "")

    headers = {"Accept": "application/json", "User-Agent": "HPLR-Club/1.0"}
    if read_token:
        headers["Authorization"] = f"Bearer {read_token}"

    for attempt in range(3):
        if delay > 0:
            time.sleep(delay)
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 429 and attempt < 2:
                retry_after = float(e.headers.get("Retry-After", "2") or 2)
                time.sleep(min(retry_after, 10))
                continue
            raise RuntimeError(f"TMDB API error HTTP {e.code} on {path}") from e
        except Exception as e:
            if attempt < 2:
                time.sleep(1.0)
                continue
            raise RuntimeError(f"TMDB request failed on {path}: {e}") from e
    return {}


def search_tmdb(query: str, media_type: str = "all", page: int = 1) -> list[dict]:
    """Search the entire TMDB database for any movie and/or TV show (no genre/language restrictions)."""
    q = (query or "").strip()
    if not q:
        return []

    mt = (media_type or "all").lower()
    endpoint = "/search/movie" if mt == "movie" else ("/search/tv" if mt == "tv" else "/search/multi")
    data = tmdb_get(endpoint, {"query": q, "page": page, "include_adult": "false", "language": "en-US"}, delay=0.0)
    raw_results = data.get("results", [])

    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT tmdb_type, tmdb_id, LOWER(title) as ltitle FROM media_items")
    existing_tmdb = set()
    existing_titles = set()
    for r in cur.fetchall():
        if r["tmdb_id"]:
            existing_tmdb.add((r["tmdb_type"] or "", int(r["tmdb_id"])))
        if r["ltitle"]:
            existing_titles.add(r["ltitle"])
    conn.close()

    items = []
    for r in raw_results:
        item_type = mt if mt in ("movie", "tv") else r.get("media_type", "")
        if item_type not in ("movie", "tv"):
            continue
        tid = int(r["id"])
        title = (r.get("title") or r.get("name") or "").strip()
        if not title:
            continue
        date_str = r.get("release_date") or r.get("first_air_date") or ""
        year = int(date_str[:4]) if len(date_str) >= 4 and date_str[:4].isdigit() else None
        poster = f"{TMDB_IMG_POSTER}{r['poster_path']}" if r.get("poster_path") else ""
        items.append({
            "tmdb_id": tid,
            "tmdb_type": item_type,
            "title": title,
            "original_title": r.get("original_title") or r.get("original_name") or "",
            "release_year": year,
            "original_language": r.get("original_language") or "",
            "poster_url": poster,
            "overview": (r.get("overview") or "").strip(),
            "vote_average": round(float(r.get("vote_average") or 0), 1),
            "already_in_catalog": ((item_type, tid) in existing_tmdb) or (title.lower() in existing_titles),
        })
    return items


def search_tmdb_actors(query: str, page: int = 1) -> list[dict]:
    """Search the entire TMDB database for any actor/person without genre or catalog limitations."""
    q = (query or "").strip()
    if not q:
        return []

    data = tmdb_get("/search/person", {"query": q, "page": page, "include_adult": "false", "language": "en-US"}, delay=0.0)
    raw_results = data.get("results", [])

    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT tmdb_id, LOWER(name) as lname FROM actors")
    existing_tmdb_ids = set()
    existing_names = set()
    for r in cur.fetchall():
        if r["tmdb_id"]:
            existing_tmdb_ids.add(int(r["tmdb_id"]))
        if r["lname"]:
            existing_names.add(r["lname"])
    conn.close()

    items = []
    for r in raw_results:
        pid = int(r["id"])
        name = (r.get("name") or "").strip()
        if not name:
            continue
        known_titles = []
        for kf in (r.get("known_for") or []):
            kt = (kf.get("title") or kf.get("name") or "").strip()
            if kt and kt not in known_titles:
                known_titles.append(kt)
        gender_str = normalize_actor_gender(r.get("gender"))
        photo = f"{TMDB_IMG_POSTER}{r['profile_path']}" if r.get("profile_path") else default_actor_photo(gender_str)
        items.append({
            "tmdb_id": pid,
            "name": name,
            "gender": gender_str,
            "photo_url": photo,
            "known_for_department": r.get("known_for_department") or "Acting",
            "known_for_titles": ", ".join(known_titles[:4]),
            "popularity": round(float(r.get("popularity") or 0), 1),
            "already_in_catalog": (pid in existing_tmdb_ids) or (name.lower() in existing_names),
        })
    return items


def import_tmdb_actor(tmdb_person_id: int, conn=None, added_by: int | None = None) -> dict:
    """Import or update any actor from TMDB by person ID, linking matching catalog credits."""
    pid = int(tmdb_person_id)
    det = tmdb_get(f"/person/{pid}", {"append_to_response": "combined_credits", "language": "en-US"}, delay=0.0)
    name = (det.get("name") or "").strip()
    if not name:
        raise ValueError(f"TMDB person/{pid} has no name")

    profile_path = det.get("profile_path") or ""
    gender_str = normalize_actor_gender(det.get("gender"))
    photo_url = f"{TMDB_IMG_POSTER}{profile_path}" if profile_path else default_actor_photo(gender_str)
    birth_date = (det.get("birthday") or "").strip()
    birth_year = int(birth_date[:4]) if len(birth_date) >= 4 and birth_date[:4].isdigit() else None
    zodiac = compute_zodiac_sign(birth_date) if birth_date else ""
    bio = (det.get("biography") or "").strip()

    raw_credits = det.get("combined_credits", {}).get("cast", []) or []
    sorted_credits = sorted(raw_credits, key=lambda c: float(c.get("popularity") or 0), reverse=True)
    notable_titles = []
    seen_titles = set()
    for c in sorted_credits:
        t = (c.get("title") or c.get("name") or "").strip()
        if t and t.lower() not in seen_titles:
            seen_titles.add(t.lower())
            notable_titles.append(t)
        if len(notable_titles) >= 6:
            break

    owns_conn = conn is None
    if owns_conn:
        conn = get_db()
    cur = conn.cursor()

    try:
        cur.execute("SELECT * FROM actors WHERE tmdb_id = ? OR LOWER(name) = LOWER(?)", (pid, name))
        existing = cur.fetchone()
        created = False

        if existing:
            actor_id = existing["id"]
            existing_works = [w.strip() for w in (existing["notable_works"] or "").split(",") if w.strip()]
            for t in notable_titles:
                if t not in existing_works:
                    existing_works.append(t)
            merged_works = ", ".join(existing_works[:6])
            cur.execute("""
                UPDATE actors
                SET tmdb_id = COALESCE(tmdb_id, ?),
                    gender = CASE WHEN (gender IS NULL OR gender = '') THEN ? ELSE gender END,
                    photo_url = CASE
                        WHEN (photo_url IS NULL OR photo_url = '' OR photo_url IN (?, ?)) THEN ?
                        ELSE photo_url
                    END,
                    birth_date = CASE WHEN (birth_date IS NULL OR birth_date = '') THEN ? ELSE birth_date END,
                    birth_year = COALESCE(birth_year, ?),
                    zodiac_sign = CASE WHEN (zodiac_sign IS NULL OR zodiac_sign = '') THEN ? ELSE zodiac_sign END,
                    bio = CASE WHEN (bio IS NULL OR bio = '') THEN ? ELSE bio END,
                    notable_works = ?
                WHERE id = ?
            """, (pid, gender_str, DEFAULT_ACTOR_PHOTO, DEFAULT_ACTRESS_PHOTO, photo_url, birth_date, birth_year, zodiac, bio, merged_works, actor_id))
        else:
            created = True
            cur.execute("""
                INSERT INTO actors (name, photo_url, gender, birth_year, birth_date, zodiac_sign, bio, notable_works, tmdb_id, added_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (name, photo_url, gender_str, birth_year, birth_date, zodiac, bio, ", ".join(notable_titles), pid, added_by))
            actor_id = cur.lastrowid

        # Automatically link any existing catalog movies/dramas matching this actor's TMDB credits
        cast_links_added = 0
        for c in sorted_credits:
            c_tid = c.get("id")
            c_type = (c.get("media_type") or "").lower()
            c_title = (c.get("title") or c.get("name") or "").strip()
            if not c_tid or c_type not in ("movie", "tv"):
                continue
            cur.execute(
                "SELECT id FROM media_items WHERE (tmdb_type = ? AND tmdb_id = ?) OR (LOWER(title) = LOWER(?) AND type = ?)",
                (c_type, int(c_tid), c_title, c_type),
            )
            m_row = cur.fetchone()
            if m_row:
                char_name = (c.get("character") or "").strip()
                cur.execute("""
                    INSERT INTO media_cast (media_id, actor_id, character_name, is_lead)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(media_id, actor_id) DO UPDATE SET
                        character_name = CASE WHEN excluded.character_name != '' THEN excluded.character_name ELSE media_cast.character_name END
                """, (m_row["id"], actor_id, char_name, 0))
                cast_links_added += 1

        if owns_conn:
            conn.commit()

        return {
            "actor_id": actor_id,
            "name": name,
            "created": created,
            "birth_date": birth_date,
            "zodiac_sign": zodiac,
            "cast_links_added": cast_links_added,
        }
    finally:
        if owns_conn:
            conn.close()


def _resolve_country(det: dict) -> str:
    origin = det.get("origin_country") or []
    for code in origin:
        if code in COUNTRY_MAP:
            return COUNTRY_MAP[code]
    prod = det.get("production_countries") or []
    for p in prod:
        iso = p.get("iso_3166_1", "")
        if iso in COUNTRY_MAP:
            return COUNTRY_MAP[iso]
        if p.get("name"):
            return p["name"]
    lang = det.get("original_language", "")
    return LANG_COUNTRY_FALLBACK.get(lang, origin[0] if origin else "International")


def _extract_tags(det: dict, tmdb_type: str) -> str:
    tags = []
    seen = set()

    def add_tag(label: str):
        clean = " ".join((label or "").strip().split())
        if not clean:
            return
        key = clean.lower()
        if key not in seen:
            seen.add(key)
            tags.append(clean)

    lang = det.get("original_language", "")
    if lang == "ko":
        add_tag("Korean")
    elif lang == "zh":
        add_tag("Chinese")

    genres = [g.get("name", "") for g in det.get("genres", [])]
    if "Romance" in genres or "Comedy" in genres:
        add_tag("Rom-Com" if ("Romance" in genres and "Comedy" in genres) else ("Romance" if "Romance" in genres else "Comedy"))
    for g in genres:
        if g not in ("Comedy", "Romance"):
            add_tag(g)

    kw_block = det.get("keywords", {})
    raw_kws = kw_block.get("keywords") if tmdb_type == "movie" else kw_block.get("results")
    kw_names = [(k.get("name") or "").strip().lower() for k in (raw_kws or []) if (k.get("name") or "").strip()]
    if "Romance" in genres or "romance" in kw_names:
        add_tag("Romance")
    for name in kw_names:
        if name in NOISE_KEYWORDS:
            continue
        pretty = "Rom-Com" if name == "romcom" else name.title()
        add_tag(pretty)
        if len(tags) >= 6:
            break

    return ", ".join(tags[:6])


def _upsert_actor_from_cast(
    cur,
    cast_entry: dict,
    media_title: str,
    fetch_details: bool,
    person_cache: dict,
    added_by: int | None,
) -> tuple[int, bool]:
    tmdb_pid = int(cast_entry["id"])
    name = (cast_entry.get("name") or "").strip()
    if not name:
        return 0, False

    cur.execute("SELECT * FROM actors WHERE tmdb_id = ? OR LOWER(name) = LOWER(?)", (tmdb_pid, name))
    existing = cur.fetchone()

    need_person_fetch = fetch_details and (
        existing is None
        or not (existing["birth_date"] or "").strip()
        or not (existing["bio"] or "").strip()
    )

    p_det = {}
    if need_person_fetch:
        if tmdb_pid in person_cache:
            p_det = person_cache[tmdb_pid]
        else:
            try:
                p_det = tmdb_get(f"/person/{tmdb_pid}", {"language": "en-US"})
            except Exception:
                p_det = {}
            person_cache[tmdb_pid] = p_det

    profile_path = p_det.get("profile_path") or cast_entry.get("profile_path") or ""
    gender_str = normalize_actor_gender(p_det.get("gender") or cast_entry.get("gender"))
    photo_url = f"{TMDB_IMG_POSTER}{profile_path}" if profile_path else default_actor_photo(gender_str)
    birth_date = (p_det.get("birthday") or "").strip()
    birth_year = int(birth_date[:4]) if len(birth_date) >= 4 and birth_date[:4].isdigit() else None
    zodiac = compute_zodiac_sign(birth_date) if birth_date else ""
    bio = (p_det.get("biography") or "").strip()

    if existing:
        existing_works = [w.strip() for w in (existing["notable_works"] or "").split(",") if w.strip()]
        if media_title and media_title not in existing_works:
            existing_works.append(media_title)
        merged_works = ", ".join(existing_works[:6])
        cur.execute("""
            UPDATE actors
            SET tmdb_id = COALESCE(tmdb_id, ?),
                gender = CASE WHEN (gender IS NULL OR gender = '') THEN ? ELSE gender END,
                photo_url = CASE
                    WHEN (photo_url IS NULL OR photo_url = '' OR photo_url IN (?, ?)) THEN ?
                    ELSE photo_url
                END,
                birth_date = CASE WHEN (birth_date IS NULL OR birth_date = '') THEN ? ELSE birth_date END,
                birth_year = COALESCE(birth_year, ?),
                zodiac_sign = CASE WHEN (zodiac_sign IS NULL OR zodiac_sign = '') THEN ? ELSE zodiac_sign END,
                bio = CASE WHEN (bio IS NULL OR bio = '') THEN ? ELSE bio END,
                notable_works = ?
            WHERE id = ?
        """, (tmdb_pid, gender_str, DEFAULT_ACTOR_PHOTO, DEFAULT_ACTRESS_PHOTO, photo_url, birth_date, birth_year, zodiac, bio, merged_works, existing["id"]))
        return existing["id"], False

    cur.execute("""
        INSERT INTO actors (name, photo_url, gender, birth_year, birth_date, zodiac_sign, bio, notable_works, tmdb_id, added_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (name, photo_url, gender_str, birth_year, birth_date, zodiac, bio, media_title, tmdb_pid, added_by))
    return cur.lastrowid, True


def import_tmdb_title(
    tmdb_type: str,
    tmdb_id: int,
    max_cast: int = 8,
    fetch_actor_details: bool = True,
    conn=None,
    added_by: int | None = None,
    person_cache: dict | None = None,
) -> dict:
    """Fetch a TMDB movie or TV show plus its top billed cast and upsert into HPLR SQLite."""
    mt = (tmdb_type or "").lower()
    if mt not in ("movie", "tv"):
        raise ValueError("tmdb_type must be 'movie' or 'tv'")

    append = "credits,keywords" if mt == "movie" else "credits,aggregate_credits,keywords"
    det = tmdb_get(f"/{mt}/{int(tmdb_id)}", {"append_to_response": append, "language": "en-US"})
    title = (det.get("title") or det.get("name") or "").strip()
    if not title:
        raise ValueError(f"TMDB {mt}/{tmdb_id} has no title")

    date_str = det.get("release_date") or det.get("first_air_date") or ""
    release_year = int(date_str[:4]) if len(date_str) >= 4 and date_str[:4].isdigit() else None
    poster_url = f"{TMDB_IMG_POSTER}{det['poster_path']}" if det.get("poster_path") else ""
    banner_url = f"{TMDB_IMG_BANNER}{det['backdrop_path']}" if det.get("backdrop_path") else poster_url
    synopsis = (det.get("overview") or "").strip()
    country = _resolve_country(det)
    tropes = _extract_tags(det, mt)

    if mt == "movie":
        runtime = det.get("runtime")
        runtime_or_episodes = f"{runtime} mins" if runtime else "Feature Film"
        crew = det.get("credits", {}).get("crew", [])
        directors = [c.get("name", "") for c in crew if c.get("job") == "Director" and c.get("name")]
        director = ", ".join(directors[:2])
        raw_cast = det.get("credits", {}).get("cast", [])
    else:
        eps = det.get("number_of_episodes")
        seasons = det.get("number_of_seasons")
        if eps and seasons and seasons > 1:
            runtime_or_episodes = f"{seasons} Seasons ({eps} Episodes)"
        elif eps:
            runtime_or_episodes = f"{eps} Episodes"
        else:
            runtime_or_episodes = "TV Series"
        creators = [c.get("name", "") for c in det.get("created_by", []) if c.get("name")]
        director = ", ".join(creators[:2])
        agg_cast = det.get("aggregate_credits", {}).get("cast", [])
        raw_cast = agg_cast if agg_cast else det.get("credits", {}).get("cast", [])

    owns_conn = conn is None
    if owns_conn:
        conn = get_db()
    if person_cache is None:
        person_cache = {}
    cur = conn.cursor()

    try:
        cur.execute(
            "SELECT * FROM media_items WHERE (tmdb_type = ? AND tmdb_id = ?) OR (LOWER(title) = LOWER(?) AND type = ?)",
            (mt, int(tmdb_id), title, mt),
        )
        existing_media = cur.fetchone()
        media_created = False

        if existing_media:
            media_id = existing_media["id"]
            cur.execute("""
                UPDATE media_items
                SET tmdb_id = COALESCE(tmdb_id, ?),
                    tmdb_type = CASE WHEN (tmdb_type IS NULL OR tmdb_type = '') THEN ? ELSE tmdb_type END,
                    poster_url = CASE WHEN (poster_url IS NULL OR poster_url = '') THEN ? ELSE poster_url END,
                    banner_url = CASE WHEN (banner_url IS NULL OR banner_url = '') THEN ? ELSE banner_url END,
                    release_year = COALESCE(release_year, ?),
                    runtime_or_episodes = CASE WHEN (runtime_or_episodes IS NULL OR runtime_or_episodes = '') THEN ? ELSE runtime_or_episodes END,
                    country = CASE WHEN (country IS NULL OR country = '') THEN ? ELSE country END,
                    director = CASE WHEN (director IS NULL OR director = '') THEN ? ELSE director END,
                    synopsis = CASE WHEN (synopsis IS NULL OR synopsis = '') THEN ? ELSE synopsis END,
                    tropes = CASE WHEN (tropes IS NULL OR tropes = '') THEN ? ELSE tropes END
                WHERE id = ?
            """, (
                int(tmdb_id), mt, poster_url, banner_url, release_year,
                runtime_or_episodes, country, director, synopsis, tropes, media_id
            ))
        else:
            media_created = True
            cur.execute("""
                INSERT INTO media_items (title, type, poster_url, banner_url, release_year, runtime_or_episodes, country, director, synopsis, tropes, tmdb_id, tmdb_type, added_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                title, mt, poster_url, banner_url, release_year,
                runtime_or_episodes, country, director, synopsis, tropes,
                int(tmdb_id), mt, added_by
            ))
            media_id = cur.lastrowid

        actors_added = 0
        cast_linked = 0
        for idx, c in enumerate(raw_cast[:max_cast]):
            if not c.get("id") or not c.get("name"):
                continue
            char_name = (c.get("character") or "").strip()
            if not char_name and c.get("roles"):
                char_name = (c["roles"][0].get("character") or "").strip()
            actor_id, created = _upsert_actor_from_cast(
                cur, c, title, fetch_actor_details, person_cache, added_by
            )
            if not actor_id:
                continue
            if created:
                actors_added += 1
            cur.execute("""
                INSERT INTO media_cast (media_id, actor_id, character_name, is_lead)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(media_id, actor_id) DO UPDATE SET
                    character_name = CASE WHEN excluded.character_name != '' THEN excluded.character_name ELSE media_cast.character_name END,
                    is_lead = MAX(media_cast.is_lead, excluded.is_lead)
            """, (media_id, actor_id, char_name, 1 if idx < 2 else 0))
            cast_linked += 1

        if owns_conn:
            conn.commit()

        return {
            "media_id": media_id,
            "title": title,
            "type": mt,
            "created": media_created,
            "actors_added": actors_added,
            "cast_linked": cast_linked,
        }
    finally:
        if owns_conn:
            conn.close()


DISCOVERY_BUCKETS = [
    ("English Rom-Com Movies", "movie", {"with_genres": "35,10749", "without_genres": "16", "with_original_language": "en", "vote_count.gte": 150, "sort_by": "vote_count.desc"}),
    ("Korean Rom-Com Movies", "movie", {"with_genres": "35,10749", "without_genres": "16", "with_original_language": "ko", "vote_count.gte": 10, "sort_by": "popularity.desc"}),
    ("Chinese Rom-Com Movies", "movie", {"with_genres": "35,10749", "without_genres": "16", "with_original_language": "zh", "vote_count.gte": 10, "sort_by": "popularity.desc"}),
    ("English TV Rom-Coms", "tv", {"with_genres": "35", "without_genres": "16,10767,10764", "with_keywords": "9799|9840|389245|165301", "with_original_language": "en", "vote_count.gte": 40, "sort_by": "popularity.desc"}),
    ("Korean Rom-Com Dramas", "tv", {"with_genres": "35|18", "without_genres": "16,10767,10764", "with_keywords": "9799|9840|389245|157303", "with_original_language": "ko", "vote_count.gte": 15, "sort_by": "popularity.desc"}),
    ("Chinese Rom-Com Dramas", "tv", {"with_genres": "35|18", "without_genres": "16,10767,10764", "with_keywords": "9799|9840|389245|157303", "with_original_language": "zh", "vote_count.gte": 5, "sort_by": "popularity.desc"}),
]


ROMANCE_BUCKETS = [
    ("Top Classic & Iconic Romance Movies", "movie", {"with_genres": "10749", "without_genres": "16", "vote_count.gte": 400, "sort_by": "vote_count.desc"}),
    ("Popular Romance Movies", "movie", {"with_genres": "10749", "without_genres": "16", "vote_count.gte": 120, "sort_by": "popularity.desc"}),
    ("Korean Romance Movies", "movie", {"with_genres": "10749", "without_genres": "16", "with_original_language": "ko", "vote_count.gte": 10, "sort_by": "popularity.desc"}),
    ("Chinese Romance Movies", "movie", {"with_genres": "10749", "without_genres": "16", "with_original_language": "zh", "vote_count.gte": 5, "sort_by": "popularity.desc"}),
    ("English Romance TV Shows & Series", "tv", {"with_keywords": "9840", "without_genres": "16,10767,10764,99", "with_original_language": "en", "vote_count.gte": 40, "sort_by": "popularity.desc"}),
    ("Top-Rated English Romance Dramas", "tv", {"with_genres": "18", "with_keywords": "9840", "without_genres": "16,10767,10764,99", "with_original_language": "en", "vote_count.gte": 80, "sort_by": "vote_count.desc"}),
    ("Korean Romance Dramas", "tv", {"with_keywords": "9840", "without_genres": "16,10767,10764,99", "with_original_language": "ko", "vote_count.gte": 10, "sort_by": "popularity.desc"}),
    ("Chinese Romance Dramas", "tv", {"with_keywords": "9840", "without_genres": "16,10767,10764,99", "with_original_language": "zh", "vote_count.gte": 5, "sort_by": "popularity.desc"}),
    ("Japanese & Global Romance Dramas", "tv", {"with_keywords": "9840", "without_genres": "16,10767,10764,99", "with_original_language": "ja|es|tr|fr|th", "vote_count.gte": 15, "sort_by": "popularity.desc"}),
]


def run_batch_sync(
    pages_per_bucket: int = 2,
    max_cast: int = 8,
    fetch_actor_details: bool = True,
    mode: str = "romcom",
    skip_existing: bool = True,
) -> dict:
    """Batch-discover and import rom-coms and/or romance titles + cast from TMDB."""
    init_db()
    seed_db()
    conn = get_db()
    person_cache = {}
    stats = {"media_created": 0, "media_updated": 0, "skipped_existing": 0, "actors_added": 0, "cast_links": 0, "errors": 0}

    buckets = (
        DISCOVERY_BUCKETS if mode == "romcom" else
        ROMANCE_BUCKETS if mode == "romance" else
        DISCOVERY_BUCKETS + ROMANCE_BUCKETS
    )

    existing_keys = set()
    if skip_existing:
        cur = conn.cursor()
        cur.execute("""
            SELECT m.tmdb_type, m.tmdb_id
            FROM media_items m
            WHERE m.tmdb_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM media_cast mc WHERE mc.media_id = m.id)
        """)
        existing_keys = {(r["tmdb_type"] or "", int(r["tmdb_id"])) for r in cur.fetchall()}

    try:
        for bucket_name, mt, params in buckets:
            print(f"\n==> Syncing: {bucket_name} ({pages_per_bucket} page(s))...")
            for page in range(1, pages_per_bucket + 1):
                q = {**params, "page": page, "include_adult": "false", "language": "en-US"}
                try:
                    res = tmdb_get(f"/discover/{mt}", q)
                except Exception as e:
                    print(f"   [warn] page {page} failed: {e}")
                    stats["errors"] += 1
                    continue

                results = res.get("results", [])
                if not results:
                    break
                for item in results:
                    if not item.get("poster_path") or not (item.get("overview") or "").strip():
                        continue
                    tid = int(item["id"])
                    if skip_existing and (mt, tid) in existing_keys:
                        stats["skipped_existing"] += 1
                        continue
                    try:
                        out = import_tmdb_title(
                            mt,
                            tid,
                            max_cast=max_cast,
                            fetch_actor_details=fetch_actor_details,
                            conn=conn,
                            person_cache=person_cache,
                        )
                        existing_keys.add((mt, tid))
                        if out["created"]:
                            stats["media_created"] += 1
                        else:
                            stats["media_updated"] += 1
                        stats["actors_added"] += out["actors_added"]
                        stats["cast_links"] += out["cast_linked"]
                    except Exception as e:
                        print(f"   [warn] failed {mt}/{item.get('id')}: {e}")
                        stats["errors"] += 1
                conn.commit()
                if page >= int(res.get("total_pages") or 1):
                    break
    finally:
        conn.close()

    return stats


def backfill_missing_actor_photos(delay: float = 0.03) -> dict:
    """Populate gender & gender-appropriate default photos for actors missing a photo_url."""
    init_db()
    conn = get_db()
    cur = conn.cursor()
    cur.execute("""
        SELECT id, name, tmdb_id, gender, photo_url
        FROM actors
        WHERE photo_url IS NULL OR photo_url = '' OR photo_url IN (?, ?)
    """, (DEFAULT_ACTOR_PHOTO, DEFAULT_ACTRESS_PHOTO))
    rows = cur.fetchall()
    updated = 0
    tmdb_fetched = 0
    has_creds = is_tmdb_configured()
    try:
        for row in rows:
            cur_photo = (row["photo_url"] or "").strip()
            cur_gender = normalize_actor_gender(row["gender"])
            new_photo = cur_photo
            new_gender = cur_gender

            if has_creds and row["tmdb_id"] and (not cur_gender or not cur_photo):
                try:
                    det = tmdb_get(f"/person/{int(row['tmdb_id'])}", {"language": "en-US"}, delay=delay)
                    tmdb_fetched += 1
                    g = normalize_actor_gender(det.get("gender"))
                    if g and not new_gender:
                        new_gender = g
                    if (not new_photo) and det.get("profile_path"):
                        new_photo = f"{TMDB_IMG_POSTER}{det['profile_path']}"
                except Exception:
                    pass

            if not new_photo or new_photo in (DEFAULT_ACTOR_PHOTO, DEFAULT_ACTRESS_PHOTO):
                new_photo = default_actor_photo(new_gender)

            if new_photo != cur_photo or new_gender != (row["gender"] or ""):
                cur.execute("UPDATE actors SET photo_url = ?, gender = ? WHERE id = ?", (new_photo, new_gender, row["id"]))
                updated += 1
        conn.commit()
    finally:
        conn.close()
    return {"checked": len(rows), "tmdb_fetched": tmdb_fetched, "updated": updated}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Batch sync rom-coms & cast from TMDB into HPLR.")
    parser.add_argument("--pages", type=int, default=2, help="TMDB discovery pages per category bucket (20 titles/page)")
    parser.add_argument("--cast", type=int, default=8, help="Max top billed cast members to link per title")
    parser.add_argument("--mode", choices=["romcom", "romance", "all"], default="romcom", help="Discovery bucket preset")
    parser.add_argument("--refresh-existing", action="store_true", help="Re-fetch titles already in catalog")
    parser.add_argument("--skip-actor-details", action="store_true", help="Skip individual /person/{id} birthday/bio lookups")
    parser.add_argument("--backfill-photos", action="store_true", help="Backfill gender & default photos for existing actors missing photos")
    args = parser.parse_args()

    if args.backfill_photos:
        print(json.dumps(backfill_missing_actor_photos(), indent=2))
    else:
        summary = run_batch_sync(
            pages_per_bucket=args.pages,
            max_cast=args.cast,
            fetch_actor_details=not args.skip_actor_details,
            mode=args.mode,
            skip_existing=not args.refresh_existing,
        )
        print("\n=== TMDB Batch Sync Complete ===")
        print(json.dumps(summary, indent=2))
