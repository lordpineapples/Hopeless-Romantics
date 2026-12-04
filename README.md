# 💖 Hopeless Romantics (HPLR)
> **The Premier Online Discussion Forum & Database for Romantic Comedy Movie & TV Show Enthusiasts**

Modeled with the community warmth, card layouts, and rating systems of *MyDramaList*, tailored for romantic comedies across Western cinema, K-Dramas, and worldwide romance.

---

## 🎨 Aesthetic & Design System
- **Light & Dark Modes**: Toggle between **Twilight Dark Mode** (deep cosmic violet with vibrant neon pink, purple, and blue hues) and **Pastel Light Mode** (soft blush, lavender, and baby blue pastels) while keeping the signature ombre gradient title.
- **Color Palette**: An assortment of pinks (`#ff4d88` / pastel `#f472b6`), purples (`#a855f7` / pastel `#c084fc`), and blues (`#38bdf8` / pastel `#60a5fa`).
- **Visuals**: Glassmorphism cards with frosted glow, animated heart badges, and responsive mobile/desktop layouts.

---

## 🌟 Key Features

### 1. 🏆 Rankings, Actors Directory & Global Search (MyDramaList Style)
- **Global Search Bar**: Search across both **Movies/TV Shows** and **Actors** from anywhere via the header search bar.
- **Grid & List View Options**: Toggle seamlessly between poster cards (Grid View) and detailed compact rows (List View) across Rankings, Actors Directory, and Search Results.
- **Dedicated Actor Pages**: Browse the Stars & Actors directory, view full actor biographies and filmography credits, and post or delete comments on actor pages.
- **Filter by Trope & Format**: *Enemies to Lovers*, *Fake Dating*, *Friends to Lovers*, *Slow Burn*, *Grumpy x Sunshine*, *Workplace*, *Forced Proximity*, Movies vs TV Shows & K-Dramas.
- **Full Media Pages**: Synopsis, directors, country, runtime/episodes, cast roster, community ratings & reviews, general comments section, 1-click **"+ To Be Watched"** button, and **"+ Save to Custom List"**.

### 2. ✨ "Create Your Own" Romantic Comedy (The Dream Rom-Com Studio)
- **Dynamic Cast Builder (Up to 10 Actors)**: Click **"+ Add Actor"** each time to cast up to 10 stars. Pick from the official **Actor Library** OR type an unfamiliar actor name to automatically reveal a photo upload/URL prompt for them.
- **Creative Elements & Tagging**: Format (Film, Limited Series, K-Drama, Holiday TV Movie), setting, soundtrack vibes, tropes, banner image upload/URL, and full synopsis supporting `@username` mentions.
- **Community Pitch Showcase**: Browse community pitches with side-by-side lead photos, full cast view, upvote/greenlight pitches, and interactive pitch comments.

### 3. 💬 Discussion Boards, `@Mentions` & Notifications
- Categorized topic boards (*General Rom-Com Banter*, *90s & 2000s Golden Era Classics*, *K-Drama & Asian Romances*, *The Tropes Debate*, *Pitch Room Workshops*, *Casting & Chemistry Lounge*, *Unpopular Opinions*).
- **Platform-Wide `@username` Tagging**: Mention other members across discussion boards, social feed posts, all comments, and rom-com pitch synopses with live autocomplete and clickable profile links.
- **Real-Time Notifications Bell**: Receive alerts for post/pitch likes, comments on your posts/pitches, direct/group messages, and `@username` mentions anywhere on the platform.

### 4. 📰 Community Social Feed & Image Uploads
- Micro-blogging timeline with rich text, `@username` tags, likes, and comment threads.
- **Direct Image File Uploads**: Upload `.jpeg`, `.png`, `.heif`/`.heic`, `.gif`, `.webp` files anywhere pictures are added (profile pictures, banners, bio images/GIFs, feed posts, pitches, media & actor libraries, and custom list covers). `.heif`/`.heic` images are automatically converted to `.jpg` for universal browser rendering.

### 5. 💌 Messaging, DMs & Group Chats
- **1-on-1 Direct Messages** and **Group Chats** with real-time polling and notifications.
- **Safety**: Automatically respects blocked users.

### 6. 👤 User Profiles & Spotify-Style Custom Lists
- Upload local files or paste URLs for **Avatar** and **Banner Background**, plus insert uploaded images/GIFs directly into **Biographies**.
- **Spotify-Style Custom Lists / Playlists**: Create, name, customize covers, add/remove movies & TV shows anytime, and toggle **🌐 Public** (visible to visitors) or **🔒 Private** (visible only to you).
- **Watchlist Tabs**: *To Be Watched*, *Currently Watching*, *Completed*, *Dropped*, plus Authored Pitches and Blocked Users.

### 7. 🛡️ Role-Based Access Control (Admin & Moderator Dashboard)
- **Regular Users**: Profiles, image uploads, custom lists, watchlist, ratings, comments, posts, pitches, follow, block, `@mentions`, and messaging.
- **Moderators**: Delete violating content across posts/comments/pitches, pin/lock threads, **Ban** users (cannot delete accounts), **Add** media items, and **Add & Edit** Actor pages (cannot delete actors).
- **Administrators**: Full Moderator capabilities plus **Add, Edit & Delete** Movies, TV Shows, Actors, and User accounts.

---

## 🔑 Authentication & Admin Access

Members can sign up or log in using **Google**, **Apple**, or **Email** (email sign-up enforces passwords with at least **8 characters**, **1 number**, and **1 special character**).

*(Quick Demo Logins have been disabled for production readiness; optionally set `GOOGLE_CLIENT_ID` and `APPLE_CLIENT_ID` environment variables for external OAuth verification.)*

---

## Running & Exporting the Application

The web app is powered by a zero-dependency Python backend (Python 3 standard library `ThreadingHTTPServer` and `sqlite3`), plus static HTML/CSS/JS under `public/`.

### 1. Run Locally:
```bash
cd /Users/leoramenelas/.gemini/antigravity/scratch/hplr-forum
python3 backend/server.py
```
Visit **`http://localhost:8080`** (or the fallback port printed in the console).

### 2. Deploy / Launch Online:
Deployment manifests are included at the project root:
- **`Procfile`** & **`requirements.txt`** for **Render**, **Railway**, or **Heroku**:
  - Start Command: `python3 backend/server.py`
  - Environment: reads `$PORT` automatically and binds `0.0.0.0:$PORT`.
- **`Dockerfile`** for **Docker**, **Fly.io**, or **Google Cloud Run**:
  ```bash
  docker build -t hopeless-romantics-club .
  docker run -p 8080:8080 -v $(pwd)/data:/app/data -v $(pwd)/public/uploads:/app/public/uploads hopeless-romantics-club
  ```
- **Persistent Data**: Mount `data/` (SQLite `hplr.db`) and `public/uploads/` (user-uploaded images) on a persistent volume in production.
