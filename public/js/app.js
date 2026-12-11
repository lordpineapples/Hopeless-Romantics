/* ==========================================================================
   Hopeless Romantics (HPLR) - Frontend Application
   Romantic Comedy Community & Database
   ========================================================================== */

const API_BASE = '/api';

class HPLRApp {
  constructor() {
    this.token = localStorage.getItem('hplr_token') || null;
    this.currentUser = null;
    this.currentView = 'feed';
    this._editableCache = {};
    this._editingTarget = null;

    // Catalog state
    this.catalogItems = [];
    this.catalogType = 'all';
    this.catalogTrope = '';
    this.catalogSort = 'rating';
    this.catalogSearch = '';
    this.catalogViewMode = 'grid';
    this.searchDebounceTimer = null;

    // Actors directory state
    this.actors = [];
    this.actorsSearch = '';
    this.actorsViewMode = 'grid';
    this.actorsDebounceTimer = null;

    // Global search state
    this.searchQuery = '';
    this.searchTab = 'all';
    this.searchViewMode = 'grid';
    this.searchResults = { media: [], actors: [] };
    this.searchPageDebounceTimer = null;

    // Boards & Threads state
    this.boards = [];
    this.currentBoard = null;
    this.currentThread = null;

    // Chat state
    this.conversations = [];
    this.activeConvoId = null;

    // Games / Quiz state
    this.quizTopicFilter = 'all';
    this.quizDraftQuestions = [];
    this.activeQuizPlay = null;
    this.currentPageMusic = null;
    this.chatPollInterval = null;

    // Rating modal state
    this.ratingMediaId = null;
    this.ratingScore = 10;

    // Profile state
    this.viewingUsername = null;
    this.profileTab = 'watchlist';
    this.profileWatchlistFilter = 'all';

    // Pitches state
    this.pitchesSort = 'newest';
    this.pitchCast = [];
    this.selectedPitchActorId = null;

    // Notifications & Mentions state
    this.notifications = [];
    this.unreadNotifsCount = 0;
    this.notifPollInterval = null;
    this.allUsersCache = [];
    this.activeMentionEl = null;
    this.mentionStartIdx = -1;

    // Admin state
    this.adminCurrentTab = 'users';

    // Theme state
    this.theme = localStorage.getItem('hplr_theme') || 'dark';

    this.init();
  }

  async init() {
    this.applyTheme(this.theme);
    await this.fetchCurrentUser();
    await this.loadActors();
    await this.loadUsersForMentions();
    this.setupMentionAutocomplete();
    this.setupNotificationsClickOutside();
    this.setupRoutes();
    this.updateHeaderUI();
    this.navigateFromHash();

    if (this.currentUser) {
      this.loadNotifications();
      this.startNotificationPolling();
    }

    window.addEventListener('hashchange', () => this.navigateFromHash());
  }

  applyTheme(theme) {
    this.theme = theme === 'light' ? 'light' : 'dark';
    if (this.theme === 'light') {
      document.documentElement.setAttribute('data-theme', 'light');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    localStorage.setItem('hplr_theme', this.theme);
    const btn = document.getElementById('theme-toggle-btn');
    if (btn) {
      btn.innerHTML = this.theme === 'light' ? '☾ Dark Mode' : '☀︎︎ Pastel Light';
    }
    const sw = document.getElementById('drawer-darkmode-switch');
    const lbl = document.getElementById('drawer-darkmode-label');
    const row = document.getElementById('drawer-darkmode-row');
    const isDark = this.theme === 'dark';
    if (sw) sw.classList.toggle('on', isDark);
    if (lbl) lbl.innerText = isDark ? 'ON' : 'OFF';
    if (row) row.setAttribute('aria-checked', isDark ? 'true' : 'false');
  }

  toggleTheme() {
    const next = this.theme === 'light' ? 'dark' : 'light';
    this.applyTheme(next);
    this.showToast(next === 'light' ? 'Switched to Pastel Ombre Light Mode ✧' : 'Switched to Twilight Dark Mode ☾');
  }

  // ==========================================
  // API Helper
  // ==========================================
  async request(endpoint, options = {}) {
    const headers = options.headers || {};
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    if (options.body && typeof options.body === 'object' && !(options.body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(options.body);
    }
    options.headers = headers;

    try {
      const res = await fetch(`${API_BASE}${endpoint}`, options);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Error ${res.status}`);
      }
      return data;
    } catch (err) {
      console.error(`API Error on ${endpoint}:`, err);
      throw err;
    }
  }

  // ==========================================
  // Auth & User Management
  // ==========================================
  async fetchCurrentUser() {
    if (!this.token) {
      this.currentUser = null;
      return;
    }
    try {
      const data = await this.request('/auth/me');
      this.currentUser = data.user;
    } catch (err) {
      console.warn('Session expired or invalid, logging out.');
      this.token = null;
      localStorage.removeItem('hplr_token');
      this.currentUser = null;
    }
  }

  updateHeaderUI() {
    const container = document.getElementById('header-user-section');
    const drawerAdminBtn = document.getElementById('drawer-admin-btn');

    if (this.currentUser) {
      const roleBadge = this.currentUser.role === 'admin' 
        ? `<span class="role-badge admin">♔ Admin</span>`
        : this.currentUser.role === 'moderator'
        ? `<span class="role-badge moderator">♜ Mod</span>`
        : `<span class="role-badge user">♥︎ Member</span>`;

      const avatar = this.currentUser.avatar_url || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=150&q=80';
      const badgeText = this.unreadNotifsCount > 99 ? '99+' : String(this.unreadNotifsCount || 0);
      const badgeShow = (this.unreadNotifsCount || 0) > 0 ? 'flex' : 'none';

      container.innerHTML = `
        <div class="user-menu-pill" onclick="app.toggleProfileSidebar()" title="Open Account Sidebar">
          <div class="avatar-notif-wrap">
            <img src="${this.escapeHtml(avatar)}" class="user-avatar-sm" alt="Avatar">
            <span id="header-avatar-notif-badge" class="avatar-corner-badge" style="display: ${badgeShow};">${badgeText}</span>
          </div>
          <span class="user-pill-name">${this.escapeHtml(this.currentUser.display_name || this.currentUser.username)}</span>
          <span style="font-size: 0.7rem; color: var(--text-dim);">▾</span>
        </div>
      `;

      const drawerSummary = document.getElementById('drawer-user-summary');
      if (drawerSummary) {
        drawerSummary.innerHTML = `
          <img src="${this.escapeHtml(avatar)}" class="profile-drawer-avatar" alt="Avatar">
          <div style="min-width: 0;">
            <div style="font-weight: 800; font-size: 0.96rem; color: var(--text-heading); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
              ${this.escapeHtml(this.currentUser.display_name || this.currentUser.username)}
            </div>
            <div style="font-size: 0.78rem; color: var(--pink-soft);">@${this.escapeHtml(this.currentUser.username)}</div>
            <div style="margin-top: 0.2rem;">${roleBadge}</div>
          </div>
        `;
      }

      if (drawerAdminBtn) {
        drawerAdminBtn.style.display = (this.currentUser.role === 'admin' || this.currentUser.role === 'moderator') ? 'flex' : 'none';
      }

      this.loadNotifications();
      this.startNotificationPolling();
    } else {
      this.closeProfileSidebar();
      if (drawerAdminBtn) drawerAdminBtn.style.display = 'none';
      if (this.notifPollInterval) {
        clearInterval(this.notifPollInterval);
        this.notifPollInterval = null;
      }
      container.innerHTML = `
        <button class="btn btn-secondary btn-sm" onclick="app.openAuthModal('login')">Log In</button>
        <button class="btn btn-primary btn-sm" onclick="app.openAuthModal('register')">Sign Up ♥︎</button>
      `;
    }
    if (this.currentView === 'feed') {
      this.loadWeeklySpotlights();
    }
  }

  openAuthModal(mode = 'login') {
    const modal = document.getElementById('modal-auth');
    this.authMode = mode;
    this.cancelOAuthFlow();
    const form = document.getElementById('auth-form');
    if (form) form.reset();
    this.toggleAuthMode(mode);
    modal.showModal();
  }

  toggleAuthMode(mode) {
    this.authMode = mode;
    this.cancelOAuthFlow();
    const title = document.getElementById('auth-modal-title');
    const submitBtn = document.getElementById('auth-submit-btn');
    const toggleText = document.getElementById('auth-toggle-text');
    const emailGroup = document.getElementById('auth-email-group');
    const emailInput = document.getElementById('auth-email');
    const dnameGroup = document.getElementById('auth-display-name-group');
    const userLabel = document.getElementById('auth-username-label');
    const userInput = document.getElementById('auth-username');
    const pwRules = document.getElementById('auth-password-rules');
    const pwInput = document.getElementById('auth-password');
    const gLabel = document.getElementById('auth-google-label');
    const aLabel = document.getElementById('auth-apple-label');
    const errorBox = document.getElementById('auth-error-msg');
    if (errorBox) errorBox.style.display = 'none';

    if (mode === 'register') {
      title.innerText = 'Join Hopeless Romantics ♥︎';
      submitBtn.innerText = 'Sign Up with Email ✦';
      if (emailGroup) emailGroup.style.display = 'block';
      if (emailInput) emailInput.required = true;
      if (dnameGroup) dnameGroup.style.display = 'block';
      if (userLabel) userLabel.innerText = 'Username';
      if (userInput) userInput.placeholder = 'Choose a unique username (min 3 chars)';
      if (pwRules) pwRules.style.display = 'flex';
      if (gLabel) gLabel.innerText = 'Sign up with Google';
      if (aLabel) aLabel.innerText = 'Sign up with Apple';
      this.updatePasswordChecklist(pwInput ? pwInput.value : '');
      toggleText.innerHTML = `Already have an account? <a href="javascript:void(0)" onclick="app.toggleAuthMode('login')" style="color: var(--pink-primary); font-weight: 700;">Log In</a>`;
    } else {
      title.innerText = 'Welcome Back, Romantic!';
      submitBtn.innerText = 'Log In with Email ♥︎';
      if (emailGroup) emailGroup.style.display = 'none';
      if (emailInput) emailInput.required = false;
      if (dnameGroup) dnameGroup.style.display = 'none';
      if (userLabel) userLabel.innerText = 'Email or Username';
      if (userInput) userInput.placeholder = 'Enter your email or username';
      if (pwRules) pwRules.style.display = 'none';
      if (gLabel) gLabel.innerText = 'Continue with Google';
      if (aLabel) aLabel.innerText = 'Continue with Apple';
      toggleText.innerHTML = `Don't have an account? <a href="javascript:void(0)" onclick="app.toggleAuthMode('register')" style="color: var(--pink-primary); font-weight: 700;">Create one now</a>`;
    }
  }

  validatePasswordClient(pw) {
    return {
      hasLen: (pw || '').length >= 8,
      hasNum: /\d/.test(pw || ''),
      hasSpecial: /[^A-Za-z0-9\s]/.test(pw || '')
    };
  }

  updatePasswordChecklist(pw) {
    const checks = this.validatePasswordClient(pw);
    const rules = [
      ['pw-rule-len', checks.hasLen, 'At least 8 characters'],
      ['pw-rule-num', checks.hasNum, 'At least 1 number (0–9)'],
      ['pw-rule-special', checks.hasSpecial, 'At least 1 special character (!@#$%^&*)']
    ];
    for (const [id, ok, label] of rules) {
      const el = document.getElementById(id);
      if (el) {
        el.classList.toggle('met', ok);
        el.innerText = `${ok ? '✓' : '○'} ${label}`;
      }
    }
  }

  async handleAuthSubmit(e) {
    e.preventDefault();
    const email = document.getElementById('auth-email') ? document.getElementById('auth-email').value.trim() : '';
    const identifier = document.getElementById('auth-username').value.trim();
    const password = document.getElementById('auth-password').value;
    const displayName = document.getElementById('auth-display-name').value.trim();
    const errorBox = document.getElementById('auth-error-msg');

    errorBox.style.display = 'none';

    try {
      if (this.authMode === 'register') {
        const checks = this.validatePasswordClient(password);
        if (!checks.hasLen || !checks.hasNum || !checks.hasSpecial) {
          throw new Error('Password must be at least 8 characters and include at least 1 number and 1 special character.');
        }
      }

      const endpoint = this.authMode === 'register' ? '/auth/register' : '/auth/login';
      const payload = this.authMode === 'register'
        ? { email, username: identifier, password, display_name: displayName || identifier }
        : { identifier, password };

      const res = await this.request(endpoint, {
        method: 'POST',
        body: payload
      });

      this.token = res.token;
      localStorage.setItem('hplr_token', res.token);
      this.currentUser = res.user;

      this.closeModal('modal-auth');
      this.updateHeaderUI();
      this.showToast(`Welcome ${this.currentUser.display_name || this.currentUser.username}! ♥︎`);
      this.refreshCurrentView();
    } catch (err) {
      errorBox.innerText = err.message || 'Authentication failed';
      errorBox.style.display = 'block';
    }
  }

  startOAuthFlow(provider) {
    const mainPanel = document.getElementById('auth-main-panel');
    const oauthPanel = document.getElementById('auth-oauth-panel');
    const provInput = document.getElementById('oauth-provider-name');
    const titleEl = document.getElementById('oauth-panel-title');
    const subEl = document.getElementById('oauth-panel-subtitle');
    const emailLabel = document.getElementById('oauth-email-label');
    const emailInput = document.getElementById('oauth-email');
    const submitBtn = document.getElementById('oauth-submit-btn');
    const errEl = document.getElementById('oauth-error-msg');
    if (!mainPanel || !oauthPanel) return;

    const isGoogle = provider === 'google';
    const actionWord = this.authMode === 'register' ? 'Sign up' : 'Continue';
    provInput.value = provider;
    titleEl.innerText = isGoogle ? `${actionWord} with Google` : `${actionWord} with Apple`;
    subEl.innerText = isGoogle
      ? 'Enter your Google account email to sign in or create your Hopeless Romantics Club account.'
      : 'Enter your Apple ID email to sign in or create your Hopeless Romantics Club account.';
    emailLabel.innerText = isGoogle ? 'Google Email Address *' : 'Apple ID Email Address *';
    emailInput.placeholder = isGoogle ? 'you@gmail.com' : 'you@icloud.com';
    submitBtn.innerText = isGoogle ? `${actionWord} with Google ♥︎` : `${actionWord} with Apple ♥︎`;
    if (errEl) errEl.style.display = 'none';

    mainPanel.style.display = 'none';
    oauthPanel.style.display = 'block';
  }

  cancelOAuthFlow() {
    const mainPanel = document.getElementById('auth-main-panel');
    const oauthPanel = document.getElementById('auth-oauth-panel');
    const errEl = document.getElementById('oauth-error-msg');
    if (mainPanel) mainPanel.style.display = 'block';
    if (oauthPanel) oauthPanel.style.display = 'none';
    if (errEl) errEl.style.display = 'none';
  }

  async submitOAuthFlow(e) {
    e.preventDefault();
    const provider = document.getElementById('oauth-provider-name').value;
    const email = document.getElementById('oauth-email').value.trim();
    const display_name = document.getElementById('oauth-display-name').value.trim();
    const username = document.getElementById('oauth-username').value.trim();
    const errEl = document.getElementById('oauth-error-msg');
    if (errEl) errEl.style.display = 'none';

    try {
      const res = await this.request('/auth/oauth', {
        method: 'POST',
        body: { provider, email, display_name, username }
      });
      this.token = res.token;
      localStorage.setItem('hplr_token', res.token);
      this.currentUser = res.user;
      this.closeModal('modal-auth');
      this.cancelOAuthFlow();
      this.updateHeaderUI();
      this.showToast(`Welcome ${this.currentUser.display_name || this.currentUser.username}! ♥︎`);
      this.refreshCurrentView();
    } catch (err) {
      if (errEl) {
        errEl.innerText = err.message || 'Sign-in failed';
        errEl.style.display = 'block';
      }
    }
  }

  async logout() {
    try {
      await this.request('/auth/logout', { method: 'POST' });
    } catch (err) {}
    this.token = null;
    localStorage.removeItem('hplr_token');
    this.currentUser = null;
    this.updateHeaderUI();
    this.showToast('Logged out. See you soon! ✉︎');
    this.navigate('feed');
  }

  // ==========================================
  // Navigation & Views
  // ==========================================
  setupRoutes() {
    // Basic setup
  }

  navigateFromHash() {
    const hash = window.location.hash.slice(1) || 'feed';
    if (hash.startsWith('profile/')) {
      const uname = hash.replace('profile/', '');
      this.viewProfile(uname);
    } else {
      this.navigate(hash, false);
    }
  }

  navigate(viewName, updateHash = true) {
    if (viewName === 'movies-tv') viewName = 'rankings';
    if (viewName === 'admin' && (!this.currentUser || (this.currentUser.role !== 'admin' && this.currentUser.role !== 'moderator'))) {
      this.showToast('Staff credentials required.');
      return;
    }

    this.currentView = viewName;
    if (updateHash) {
      window.location.hash = viewName;
    }

    // Toggle active nav styling
    document.querySelectorAll('.nav-link').forEach(el => el.classList.remove('active'));
    const navEl = document.getElementById(`nav-${viewName}`);
    if (navEl) navEl.classList.add('active');

    // Toggle page views
    document.querySelectorAll('.page-view').forEach(el => el.classList.remove('active'));
    const viewEl = document.getElementById(`view-${viewName}`);
    if (viewEl) viewEl.classList.add('active');

    // Clear chat polling if not on messages view
    if (viewName !== 'messages' && this.chatPollInterval) {
      clearInterval(this.chatPollInterval);
      this.chatPollInterval = null;
    }

    // View specific initialization
    if (viewName === 'feed') this.loadFeed();
    if (viewName === 'rankings') this.loadCatalog();
    if (viewName === 'actors') this.loadActorsDirectory();
    if (viewName === 'search') this.performGlobalSearch(this.searchQuery);
    if (viewName === 'boards') this.loadBoards();
    if (viewName === 'studio') this.loadPitches();
    if (viewName === 'games') this.loadQuizzes();
    if (viewName === 'messages') this.loadConversations();
    if (viewName === 'admin') this.loadAdminHub();
  }

  refreshCurrentView() {
    this.navigate(this.currentView, false);
  }

  closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) modal.close();
  }

  showToast(msg) {
    const toast = document.createElement('div');
    toast.style.cssText = `
      position: fixed;
      bottom: 2rem;
      right: 2rem;
      background: var(--grad-romance);
      color: white;
      padding: 0.85rem 1.4rem;
      border-radius: 9999px;
      font-weight: 700;
      font-size: 0.9rem;
      box-shadow: 0 10px 25px var(--pink-glow);
      z-index: 9999;
      animation: fadeIn 0.3s ease;
    `;
    toast.innerText = msg;
    document.body.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.5s ease';
      setTimeout(() => toast.remove(), 500);
    }, 3000);
  }

  escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  formatRichText(text) {
    if (!text) return '';
    let escaped = this.escapeHtml(text);
    // Convert markdown image embeds: ![alt](https://... or /uploads/...)
    escaped = escaped.replace(
      /!\[(.*?)\]\(((?:https?:\/\/|\/uploads\/)[^\s)]+)\)/g,
      '<div style="margin: 0.75rem 0;"><img src="$2" alt="$1" style="max-width: 100%; max-height: 380px; border-radius: 8px; border: 1px solid var(--border-subtle);" /></div>'
    );
    // Convert standalone image/gif URLs (external or /uploads/)
    escaped = escaped.replace(
      /(^|[\s>])((?:https?:\/\/|\/uploads\/)[^\s<]+\.(?:png|jpg|jpeg|gif|webp))/gi,
      '$1<div style="margin: 0.75rem 0;"><img src="$2" style="max-width: 100%; max-height: 380px; border-radius: 8px; border: 1px solid var(--border-subtle);" /></div>'
    );
    // Highlight @username tags outside HTML tags
    escaped = escaped.split(/(<[^>]+>)/g).map(part => {
      if (part.startsWith('<')) return part;
      return part.replace(
        /@([A-Za-z0-9_]+)/g,
        '<a href="javascript:void(0)" class="user-mention" onclick="event.stopPropagation(); app.viewProfile(\'$1\')">@$1</a>'
      );
    }).join('');
    // Convert linebreaks
    escaped = escaped.replace(/\n/g, '<br>');
    return escaped;
  }

  // ==========================================
  // IMAGE UPLOAD & MENTION AUTOCOMPLETE HELPERS
  // ==========================================
  async uploadFile(file) {
    if (!this.currentUser) {
      this.openAuthModal('login');
      throw new Error('Please log in to upload images.');
    }
    const formData = new FormData();
    formData.append('file', file);
    const res = await this.request('/upload', {
      method: 'POST',
      body: formData
    });
    return res.url;
  }

  async uploadImageIntoInput(fileInput, targetInputId) {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    try {
      this.showToast('Uploading image... ...');
      const url = await this.uploadFile(file);
      const target = document.getElementById(targetInputId);
      if (target) target.value = url;
      this.showToast('Image uploaded! ▣');
    } catch (err) {
      alert(err.message);
    } finally {
      fileInput.value = '';
    }
  }

  renderEditedTagHtml(item) {
    if (!item || !item.is_edited) return '';
    const tip = item.edited_at ? `Edited ${new Date(item.edited_at).toLocaleString()}` : 'Edited';
    return `<span class="edited-badge" title="${this.escapeHtml(tip)}">Edited</span>`;
  }

  registerEditableItem(kind, id, data) {
    this._editableCache[`${kind}:${id}`] = { kind, id, ...data };
  }

  openEditContentModal(kind, id) {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    const item = this._editableCache[`${kind}:${id}`];
    if (!item) return;
    this._editingTarget = item;

    const modal = document.getElementById('modal-edit-content');
    const titleHeader = document.getElementById('edit-content-modal-title');
    const titleGroup = document.getElementById('edit-content-title-group');
    const titleInput = document.getElementById('edit-content-title');
    const taglineGroup = document.getElementById('edit-content-tagline-group');
    const taglineInput = document.getElementById('edit-content-tagline');
    const bodyLabel = document.getElementById('edit-content-body-label');
    const textarea = document.getElementById('edit-content-textarea');
    const imgGroup = document.getElementById('edit-content-image-group');
    const imgInput = document.getElementById('edit-content-image');

    const labelMap = {
      feed_post: '✎ Edit Post',
      thread: '✎ Edit Discussion Thread',
      pitch: '✎ Edit Rom-Com Pitch',
      feed_comment: '✎ Edit Comment',
      thread_comment: '✎ Edit Reply',
      pitch_comment: '✎ Edit Feedback Comment',
      media_comment: '✎ Edit Comment',
      actor_comment: '✎ Edit Fan Comment',
      quiz_comment: '✎ Edit Quiz Comment'
    };
    titleHeader.innerText = labelMap[kind] || '✎ Edit';

    const showTitle = kind === 'thread' || kind === 'pitch';
    titleGroup.style.display = showTitle ? 'block' : 'none';
    titleInput.required = showTitle;
    titleInput.value = item.title || '';

    const showTagline = kind === 'pitch';
    taglineGroup.style.display = showTagline ? 'block' : 'none';
    taglineInput.value = item.tagline || '';

    const showImg = kind === 'feed_post';
    imgGroup.style.display = showImg ? 'block' : 'none';
    imgInput.value = item.image_url || '';

    bodyLabel.innerText = kind === 'pitch' ? 'Synopsis *' : 'Content *';
    textarea.value = item.content || '';
    modal.showModal();
  }

  async submitEditContent(e) {
    e.preventDefault();
    const t = this._editingTarget;
    if (!t) return;

    const content = document.getElementById('edit-content-textarea').value.trim();
    const title = document.getElementById('edit-content-title').value.trim();
    const tagline = document.getElementById('edit-content-tagline').value.trim();
    const image_url = document.getElementById('edit-content-image').value.trim();
    if (!content) return alert('Content cannot be empty.');

    const routeMap = {
      feed_post: { url: `/feed/${t.id}`, body: { content, image_url } },
      thread: { url: `/threads/${t.id}`, body: { title, content } },
      pitch: { url: `/pitches/${t.id}`, body: { title, tagline, synopsis: content } },
      feed_comment: { url: `/feed_comments/${t.id}`, body: { content } },
      thread_comment: { url: `/comments/${t.id}`, body: { content } },
      pitch_comment: { url: `/pitch_comments/${t.id}`, body: { content } },
      media_comment: { url: `/media_comments/${t.id}`, body: { content } },
      actor_comment: { url: `/actor_comments/${t.id}`, body: { content } },
      quiz_comment: { url: `/quiz_comments/${t.id}`, body: { content } },
    };
    const cfg = routeMap[t.kind];
    if (!cfg) return;

    try {
      await this.request(cfg.url, { method: 'PUT', body: cfg.body });
      this.closeModal('modal-edit-content');
      this.showToast('Updated! ✓');

      if (t.kind === 'feed_post' || t.kind === 'feed_comment') {
        await this.loadFeed();
      } else if (t.kind === 'thread') {
        await this.openThreadDetail(t.id);
      } else if (t.kind === 'thread_comment') {
        await this.openThreadDetail(t.parentId);
      } else if (t.kind === 'media_comment') {
        await this.showMediaDetail(t.parentId);
      } else if (t.kind === 'actor_comment') {
        await this.showActorDetail(t.parentId);
      } else if (t.kind === 'pitch') {
        if (document.getElementById('modal-media-detail').open) {
          await this.viewPitchDetail(t.id);
        }
        await this.loadPitches(this.pitchesSort);
      } else if (t.kind === 'pitch_comment') {
        await this.viewPitchDetail(t.parentId);
      } else if (t.kind === 'quiz_comment') {
        await this.openPlayQuizModal(t.parentId);
      }
    } catch (err) {
      alert(err.message);
    }
  }

  formatRichBioHtml(raw) {
    if (!raw) return '<span style="color: var(--text-dim); font-style: italic;">No bio written yet.</span>';
    const hasHtml = /<(?:b|strong|i|em|u|s|strike|h[1-6]|p|div|ul|ol|li|blockquote|font|span|br|img)\b/i.test(raw);
    let sanitized = '';

    if (hasHtml) {
      const doc = new DOMParser().parseFromString(raw, 'text/html');
      const allowedTags = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'H1', 'H2', 'H3', 'H4', 'P', 'DIV', 'BR', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'FONT', 'SPAN', 'IMG']);
      const cleanNode = (node) => {
        if (node.nodeType === 3) return this.escapeHtml(node.textContent);
        if (node.nodeType !== 1) return '';
        const tag = node.tagName.toUpperCase();
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IFRAME') return '';
        const children = Array.from(node.childNodes).map(cleanNode).join('');
        if (!allowedTags.has(tag)) return children;
        if (tag === 'BR') return '<br>';
        if (tag === 'IMG') {
          const src = node.getAttribute('src') || '';
          if (/^(?:https?:\/\/|\/uploads\/)/i.test(src)) {
            return `<div style="margin: 0.65rem 0;"><img src="${this.escapeHtml(src)}" alt="Bio media" style="max-width: 100%; max-height: 360px; border-radius: 8px; border: 1px solid var(--border-subtle);" /></div>`;
          }
          return '';
        }
        let attrs = '';
        if (tag === 'FONT' && node.getAttribute('color')) {
          const col = node.getAttribute('color').trim();
          if (/^#[0-9a-f]{3,8}$|^rgb\(/i.test(col)) attrs += ` color="${this.escapeHtml(col)}"`;
        }
        if (node.style && node.style.color) {
          const col = node.style.color.trim();
          if (/^#[0-9a-f]{3,8}$|^rgb\(/i.test(col)) attrs += ` style="color: ${this.escapeHtml(col)};"`;
        }
        return `<${tag.toLowerCase()}${attrs}>${children}</${tag.toLowerCase()}>`;
      };
      sanitized = Array.from(doc.body.childNodes).map(cleanNode).join('');
      // Highlight @username outside HTML tags
      sanitized = sanitized.split(/(<[^>]+>)/g).map(part => {
        if (part.startsWith('<')) return part;
        return part.replace(/@([A-Za-z0-9_]+)/g, '<a href="javascript:void(0)" class="user-mention" onclick="event.stopPropagation(); app.viewProfile(\'$1\')">@$1</a>');
      }).join('');
      return sanitized;
    }

    return this.formatRichText(raw);
  }

  rteCmd(cmd, value = null) {
    const editor = document.getElementById('edit-profile-bio-editor');
    if (!editor) return;
    editor.focus();
    document.execCommand(cmd, false, value);
  }

  previewBioBgColor(color) {
    const valInput = document.getElementById('edit-profile-bio-bg-value');
    const picker = document.getElementById('edit-profile-bio-bg-color');
    const editor = document.getElementById('edit-profile-bio-editor');
    if (valInput) valInput.value = color || '';
    if (picker && color && /^#[0-9a-f]{6}$/i.test(color)) picker.value = color;
    if (editor) {
      editor.style.backgroundColor = color || '';
      editor.style.color = color ? this.getContrastTextColor(color) : '';
    }
  }

  getContrastTextColor(hex) {
    if (!hex || !hex.startsWith('#') || (hex.length !== 7 && hex.length !== 4)) return '';
    let clean = hex.slice(1);
    if (clean.length === 3) clean = clean.split('').map(c => c + c).join('');
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.6 ? '#1e133b' : '#f8fafc';
  }

  async uploadImageIntoBio(fileInput) {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    try {
      this.showToast('Uploading image for bio... ...');
      const url = await this.uploadFile(file);
      const editor = document.getElementById('edit-profile-bio-editor');
      if (editor) {
        editor.focus();
        const imgHtml = `<div><img src="${this.escapeHtml(url)}" alt="Bio media" style="max-width: 100%; max-height: 260px; border-radius: 8px; margin: 6px 0;" /></div>`;
        document.execCommand('insertHTML', false, imgHtml);
      }
      this.showToast('Image inserted into biography! ♥︎');
    } catch (err) {
      alert(err.message);
    } finally {
      fileInput.value = '';
    }
  }

  insertBioImageUrlPrompt() {
    const url = prompt('Paste an image or GIF URL to insert into your biography:');
    if (!url || !url.trim()) return;
    const editor = document.getElementById('edit-profile-bio-editor');
    if (editor) {
      editor.focus();
      const imgHtml = `<div><img src="${this.escapeHtml(url.trim())}" alt="Bio media" style="max-width: 100%; max-height: 260px; border-radius: 8px; margin: 6px 0;" /></div>`;
      document.execCommand('insertHTML', false, imgHtml);
    }
  }

  async loadUsersForMentions() {
    try {
      const res = await this.request('/users');
      this.allUsersCache = res.users || [];
    } catch (err) {}
  }

  setupMentionAutocomplete() {
    const popup = document.getElementById('mention-popup');
    if (!popup) return;

    document.addEventListener('input', (e) => {
      const el = e.target;
      if (!el || (el.tagName !== 'TEXTAREA' && (el.tagName !== 'INPUT' || el.type !== 'text'))) {
        popup.style.display = 'none';
        return;
      }
      // Enable on any field marked data-mentions or comment/reply inputs
      const isMentionable = el.dataset.mentions === 'true' || (el.id && el.id.includes('comment')) || (el.id && el.id.includes('reply')) || (el.id && el.id.includes('feedback'));
      if (!isMentionable) {
        popup.style.display = 'none';
        return;
      }

      const pos = el.selectionStart || 0;
      const before = el.value.slice(0, pos);
      const match = before.match(/(?:^|\s)@([A-Za-z0-9_]*)$/);
      if (!match) {
        popup.style.display = 'none';
        return;
      }

      const query = match[1].toLowerCase();
      const matches = (this.allUsersCache || []).filter(u =>
        u.username.toLowerCase().includes(query) || (u.display_name || '').toLowerCase().includes(query)
      ).slice(0, 6);

      if (matches.length === 0) {
        popup.style.display = 'none';
        return;
      }

      this.activeMentionEl = el;
      this.mentionStartIdx = pos - match[1].length - 1;

      const rect = el.getBoundingClientRect();
      popup.style.left = `${Math.min(rect.left + 12, window.innerWidth - 240)}px`;
      popup.style.top = `${Math.min(rect.bottom + 4, window.innerHeight - 210)}px`;
      popup.innerHTML = matches.map(u => `
        <div class="mention-option" onmousedown="event.preventDefault(); app.insertMentionUsername('${this.escapeHtml(u.username)}')">
          <img src="${this.escapeHtml(u.avatar_url || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=80&q=80')}" style="width: 24px; height: 24px; border-radius: 50%; object-fit: cover;">
          <div>
            <strong style="color: var(--pink-soft);">@${this.escapeHtml(u.username)}</strong>
            <div style="font-size: 0.72rem; color: var(--text-dim);">${this.escapeHtml(u.display_name || '')}</div>
          </div>
        </div>
      `).join('');
      popup.style.display = 'block';
    });

    document.addEventListener('click', (e) => {
      if (!popup.contains(e.target) && e.target !== this.activeMentionEl) {
        popup.style.display = 'none';
      }
    });
  }

  insertMentionUsername(username) {
    const el = this.activeMentionEl;
    const popup = document.getElementById('mention-popup');
    if (!el || this.mentionStartIdx < 0) return;

    const pos = el.selectionStart || 0;
    const before = el.value.slice(0, this.mentionStartIdx);
    const after = el.value.slice(pos);
    const inserted = `@${username} `;
    el.value = before + inserted + after;
    const newPos = before.length + inserted.length;
    el.focus();
    el.setSelectionRange(newPos, newPos);
    if (popup) popup.style.display = 'none';
  }

  // ==========================================
  // NOTIFICATIONS SYSTEM
  // ==========================================
  startNotificationPolling() {
    if (this.notifPollInterval) clearInterval(this.notifPollInterval);
    this.notifPollInterval = setInterval(() => {
      if (this.currentUser) this.loadNotifications();
    }, 10000);
  }

  setupNotificationsClickOutside() {
    document.addEventListener('click', (e) => {
      const wrap = document.getElementById('notif-wrapper');
      const dropdown = document.getElementById('notif-dropdown');
      if (wrap && dropdown && !wrap.contains(e.target)) {
        dropdown.classList.remove('open');
      }
    });
  }

  toggleNotificationsDropdown() {
    const dropdown = document.getElementById('notif-dropdown');
    if (!dropdown) return;
    dropdown.classList.toggle('open');
    if (dropdown.classList.contains('open')) {
      this.loadNotifications();
    }
  }

  async loadNotifications() {
    if (!this.currentUser) return;
    try {
      const res = await this.request('/notifications');
      this.notifications = res.notifications || [];
      this.unreadNotifsCount = res.unread_count || 0;

      const avatarCornerBadge = document.getElementById('header-avatar-notif-badge');
      const drawerBadge = document.getElementById('drawer-notif-badge');
      const modalBadge = document.getElementById('notif-modal-count');
      const countText = this.unreadNotifsCount > 99 ? '99+' : String(this.unreadNotifsCount);
      if (avatarCornerBadge) {
        if (this.unreadNotifsCount > 0) {
          avatarCornerBadge.innerText = countText;
          avatarCornerBadge.style.display = 'flex';
        } else {
          avatarCornerBadge.style.display = 'none';
        }
      }
      if (drawerBadge) {
        if (this.unreadNotifsCount > 0) {
          drawerBadge.innerText = countText;
          drawerBadge.style.display = 'inline-block';
        } else {
          drawerBadge.style.display = 'none';
        }
      }
      if (modalBadge) {
        if (this.unreadNotifsCount > 0) {
          modalBadge.innerText = `${countText} unread`;
          modalBadge.style.display = 'inline-block';
        } else {
          modalBadge.style.display = 'none';
        }
      }

      const listEl = document.getElementById('notif-modal-list');
      if (!listEl) return;
      if (this.notifications.length === 0) {
        listEl.innerHTML = `<p style="padding: 1.75rem; text-align: center; color: var(--text-dim); font-size: 0.86rem;">No notifications yet. Interact with the community! \u2665\ufe0e</p>`;
        return;
      }

      const iconMap = { like: '\u2665\ufe0e', comment: '\u275d', message: '\u2709\ufe0e', mention: '@' };
      listEl.innerHTML = this.notifications.map(n => `
        <div class="notif-item ${n.is_read ? '' : 'unread'}" onclick="app.handleNotificationClick(${n.id}, '${this.escapeHtml(n.target_type)}', ${n.target_id})">
          <div style="font-size: 1.1rem; font-weight: 800; color: var(--pink-primary); flex-shrink: 0; width: 24px; text-align: center;">${iconMap[n.type] || '\u2691'}</div>
          <div style="flex: 1;">
            <div style="color: var(--text-main); line-height: 1.35;">${this.escapeHtml(n.message)}</div>
            <div style="font-size: 0.72rem; color: var(--text-dim); margin-top: 0.2rem;">${n.created_at ? new Date(n.created_at).toLocaleString() : ''}</div>
          </div>
          ${!n.is_read ? `<span style="width: 8px; height: 8px; border-radius: 50%; background: var(--pink-primary); flex-shrink: 0; margin-top: 4px;"></span>` : ''}
        </div>
      `).join('');
    } catch (err) {}
  }

  async markAllNotificationsRead() {
    try {
      await this.request('/notifications/read', { method: 'POST', body: { all: true } });
      await this.loadNotifications();
    } catch (err) {}
  }

  async handleNotificationClick(notifId, targetType, targetId) {
    try {
      await this.request('/notifications/read', { method: 'POST', body: { notification_id: notifId } });
    } catch (err) {}
    this.closeModal('modal-notifications');
    this.loadNotifications();

    if (targetType === 'feed_post') {
      this.navigate('feed');
    } else if (targetType === 'pitch') {
      this.navigate('studio');
      this.viewPitchDetail(targetId);
    } else if (targetType === 'thread') {
      this.navigate('boards');
      this.openThreadDetail(targetId);
    } else if (targetType === 'media') {
      this.showMediaDetail(targetId);
    } else if (targetType === 'actor') {
      this.showActorDetail(targetId);
    } else if (targetType === 'quiz') {
      this.navigate('games');
      this.openPlayQuizModal(targetId);
    } else if (targetType === 'conversation') {
      this.activeConvoId = targetId;
      this.navigate('messages');
    }
  }

  // ==========================================
  // VIEW 1: FEED & WEEKLY SPOTLIGHTS
  // ==========================================
  async loadFeed() {
    this.loadWeeklySpotlights();
    const container = document.getElementById('feed-posts-stream');
    try {
      const res = await this.request('/feed');
      const posts = res.feed;

      // Populate media selector in composer
      await this.ensureCatalogLoaded();
      const mediaSelect = document.getElementById('feed-post-media-select');
      if (mediaSelect && mediaSelect.options.length <= 1) {
        this.catalogItems.forEach(item => {
          const opt = document.createElement('option');
          opt.value = item.id;
          opt.innerText = `Tag: ${item.title} (${item.release_year})`;
          mediaSelect.appendChild(opt);
        });
      }

      if (!posts || posts.length === 0) {
        container.innerHTML = `<div style="text-align: center; color: var(--text-dim); padding: 3rem;">No posts yet. Be the first to share your rom-com thoughts! ♥︎</div>`;
        return;
      }

      container.innerHTML = posts.map(p => this.renderFeedPostHtml(p)).join('');
    } catch (err) {
      container.innerHTML = `<p style="color: var(--text-danger);">Failed to load feed: ${err.message}</p>`;
    }
  }

  async loadWeeklySpotlights() {
    const container = document.getElementById('feed-spotlights-container');
    if (!container) return;
    try {
      const res = await this.request('/spotlights');
      this.weeklySpotlights = res.spotlights || { movie: null, drama: null };
      const movieHtml = this.renderSpotlightCardHtml('movie', 'Romantic Movie of the Week', 'var(--pink-primary)', this.weeklySpotlights.movie);
      const dramaHtml = this.renderSpotlightCardHtml('drama', 'Romantic Drama of the Week', 'var(--purple-primary)', this.weeklySpotlights.drama);
      container.innerHTML = movieHtml + dramaHtml;
    } catch (err) {
      container.innerHTML = '';
    }
  }

  renderSpotlightCardHtml(slot, label, accentColor, spot) {
    const isModOrAdmin = this.currentUser && (this.currentUser.role === 'admin' || this.currentUser.role === 'moderator');
    const isAdmin = this.currentUser && this.currentUser.role === 'admin';
    const iconSym = slot === 'movie' ? '\u25a3' : '\u2726';

    if (!spot) {
      if (!isModOrAdmin) return '';
      return `
        <div style="background: var(--bg-card); border: 1px dashed var(--border-subtle); border-radius: var(--radius-md); padding: 1.1rem; margin-bottom: 1.25rem; box-shadow: var(--shadow-card);">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem;">
            <h4 style="color: ${accentColor}; font-size: 0.92rem;">${iconSym} ${this.escapeHtml(label)}</h4>
            <button class="btn btn-primary btn-sm" onclick="app.openEditSpotlightModal('${slot}')">+ Set Pick</button>
          </div>
          <p style="font-size: 0.78rem; color: var(--text-dim); margin-top: 0.4rem;">Currently hidden (deleted). Click "+ Set Pick" to feature one.</p>
        </div>
      `;
    }

    const title = spot.custom_title || spot.media_title || 'Featured Pick';
    const image = spot.custom_image_url || spot.media_banner || spot.media_poster || 'https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=600&q=80';
    const subParts = [];
    if (spot.custom_subtitle) {
      subParts.push(spot.custom_subtitle);
    } else if (spot.media_year) {
      subParts.push(String(spot.media_year));
    }
    if (spot.avg_score) subParts.push(`Rating: ${spot.avg_score} / 10`);
    const subtitle = subParts.join(' • ');
    const blurb = spot.custom_blurb || (spot.media_synopsis ? spot.media_synopsis.slice(0, 130) + '...' : '');

    return `
      <div style="background: var(--bg-card); border: 1px solid var(--border-subtle); border-radius: var(--radius-md); padding: 1.25rem; margin-bottom: 1.25rem; box-shadow: var(--shadow-card);">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.45rem; margin-bottom: 0.65rem;">
          <h4 style="color: ${accentColor}; font-size: 0.95rem;">${iconSym} ${this.escapeHtml(label)}</h4>
          ${isModOrAdmin ? `
            <div style="display: flex; gap: 0.3rem; flex-shrink: 0;">
              <button class="btn btn-secondary btn-sm" style="padding: 0.2rem 0.5rem; font-size: 0.72rem;" onclick="app.openEditSpotlightModal('${slot}')">\u270e Edit</button>
              ${isAdmin ? `<button class="btn btn-danger btn-sm" style="padding: 0.2rem 0.5rem; font-size: 0.72rem;" onclick="app.deleteSpotlight('${slot}')" title="Delete Spotlight">✕</button>` : ''}
            </div>
          ` : ''}
        </div>
        <div style="position: relative; border-radius: var(--radius-sm); overflow: hidden; margin-bottom: 0.75rem; cursor: ${spot.media_id ? 'pointer' : 'default'};" ${spot.media_id ? `onclick="app.showMediaDetail(${spot.media_id})"` : ''}>
          <img src="${this.escapeHtml(image)}" style="width: 100%; height: 140px; object-fit: cover;" alt="${this.escapeHtml(title)}">
          <div style="position: absolute; bottom: 0; left: 0; right: 0; padding: 0.6rem; background: var(--grad-dark-overlay);">
            <div style="font-weight: 700; font-size: 0.95rem; color: #fff;">${this.escapeHtml(title)}</div>
            ${subtitle ? `<div style="font-size: 0.75rem; color: var(--pink-soft);">${this.escapeHtml(subtitle)}</div>` : ''}
          </div>
        </div>
        ${blurb ? `<p style="font-size: 0.8rem; color: var(--text-muted); line-height: 1.45; margin-bottom: 0.75rem;">${this.escapeHtml(blurb)}</p>` : ''}
        ${spot.media_id ? `<button class="btn btn-secondary btn-sm" style="width: 100%;" onclick="app.showMediaDetail(${spot.media_id})">View Full Details &amp; Reviews</button>` : ''}
      </div>
    `;
  }

  async openEditSpotlightModal(slot) {
    if (!this.currentUser || (this.currentUser.role !== 'admin' && this.currentUser.role !== 'moderator')) return;
    await this.ensureCatalogLoaded();
    const modal = document.getElementById('modal-edit-spotlight');
    const titleHeader = document.getElementById('spotlight-modal-title');
    const sel = document.getElementById('spotlight-media-select');
    const spot = (this.weeklySpotlights && this.weeklySpotlights[slot]) || {};

    document.getElementById('spotlight-slot-input').value = slot;
    if (titleHeader) {
      titleHeader.innerText = slot === 'movie' ? '\u270e Edit Romantic Movie of the Week' : '\u270e Edit Romantic Drama of the Week';
    }

    const filtered = this.catalogItems.filter(m => slot === 'movie' ? m.type === 'movie' : m.type === 'tv');
    const others = this.catalogItems.filter(m => slot === 'movie' ? m.type !== 'movie' : m.type !== 'tv');
    sel.innerHTML = `<option value="">Choose from Catalog (Optional)...</option>` +
      filtered.map(m => `<option value="${m.id}">${this.escapeHtml(m.title)} (${m.release_year})</option>`).join('') +
      (others.length ? `<optgroup label="Other Catalog Titles">${others.map(m => `<option value="${m.id}">${this.escapeHtml(m.title)} (${m.release_year})</option>`).join('')}</optgroup>` : '');

    sel.value = spot.media_id ? String(spot.media_id) : '';
    document.getElementById('spotlight-title-input').value = spot.custom_title || spot.media_title || '';
    document.getElementById('spotlight-subtitle-input').value = spot.custom_subtitle || (spot.media_year ? `${spot.media_year} • ${spot.media_type === 'tv' ? 'Romantic Drama' : 'Romantic Movie'}` : '');
    document.getElementById('spotlight-image-input').value = spot.custom_image_url || '';
    document.getElementById('spotlight-blurb-input').value = spot.custom_blurb || '';

    modal.showModal();
  }

  onSpotlightMediaChange() {
    const mediaId = Number(document.getElementById('spotlight-media-select').value);
    if (!mediaId) return;
    const m = (this.catalogItems || []).find(x => x.id === mediaId);
    if (!m) return;
    document.getElementById('spotlight-title-input').value = m.title || '';
    document.getElementById('spotlight-subtitle-input').value = `${m.release_year} • ${m.type === 'tv' ? 'Romantic Drama' : 'Romantic Movie'}`;
    document.getElementById('spotlight-image-input').value = m.banner_url || m.poster_url || '';
    document.getElementById('spotlight-blurb-input').value = m.synopsis ? m.synopsis.slice(0, 180) : '';
  }

  async submitSpotlightEdit(e) {
    e.preventDefault();
    const slot = document.getElementById('spotlight-slot-input').value;
    const media_id = document.getElementById('spotlight-media-select').value || null;
    const custom_title = document.getElementById('spotlight-title-input').value.trim();
    const custom_subtitle = document.getElementById('spotlight-subtitle-input').value.trim();
    const custom_image_url = document.getElementById('spotlight-image-input').value.trim();
    const custom_blurb = document.getElementById('spotlight-blurb-input').value.trim();

    try {
      await this.request(`/spotlights/${slot}`, {
        method: 'PUT',
        body: { media_id, custom_title, custom_subtitle, custom_image_url, custom_blurb }
      });
      this.closeModal('modal-edit-spotlight');
      this.showToast(`Updated ${slot === 'movie' ? 'Romantic Movie' : 'Romantic Drama'} of the Week! ★︎`);
      await this.loadWeeklySpotlights();
    } catch (err) {
      alert(err.message);
    }
  }

  async deleteSpotlight(slot) {
    const name = slot === 'movie' ? 'Romantic Movie of the Week' : 'Romantic Drama of the Week';
    if (!confirm(`Delete "${name}" spotlight?`)) return;
    try {
      await this.request(`/spotlights/${slot}`, { method: 'DELETE' });
      this.showToast(`${name} deleted.`);
      await this.loadWeeklySpotlights();
    } catch (err) {
      alert(err.message);
    }
  }

  renderFeedPostHtml(p) {
    const authorAvatar = p.author_avatar || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=150&q=80';
    const authorRoleBadge = p.author_role === 'admin' 
      ? `<span class="role-badge admin">♔ Admin</span>`
      : p.author_role === 'moderator'
      ? `<span class="role-badge moderator">♜ Mod</span>`
      : '';

    const isAuthor = this.currentUser && this.currentUser.id === p.author_id;
    const canDelete = this.currentUser && (isAuthor || this.currentUser.role === 'admin' || this.currentUser.role === 'moderator');
    if (isAuthor) {
      this.registerEditableItem('feed_post', p.id, { content: p.content, image_url: p.image_url || '' });
    }
    const postActionBtns = (isAuthor || canDelete) ? `
      <div style="display: flex; align-items: center; gap: 0.4rem;">
        ${isAuthor ? `<button class="action-btn" style="color: var(--pink-soft); font-size: 0.78rem;" onclick="app.openEditContentModal('feed_post', ${p.id})">✎ Edit</button>` : ''}
        ${canDelete ? `<button class="action-btn" style="color: var(--text-danger); font-size: 0.78rem;" onclick="app.deleteFeedPost(${p.id})">✕ Delete</button>` : ''}
      </div>
    ` : '';

    const mediaTag = p.media_title ? `
      <div style="display: inline-flex; align-items: center; gap: 0.4rem; background: rgba(56, 189, 248, 0.15); border: 1px solid rgba(56, 189, 248, 0.3); border-radius: var(--radius-full); padding: 0.2rem 0.65rem; font-size: 0.75rem; color: var(--blue-primary); margin-bottom: 0.6rem; cursor: pointer;" onclick="app.showMediaDetail(${p.media_id})">
        <span>▣</span> <strong>${this.escapeHtml(p.media_title)}</strong>
      </div>
    ` : '';

    const postImg = p.image_url ? `
      <img src="${this.escapeHtml(p.image_url)}" class="post-image-preview" alt="Post attachment">
    ` : '';

    const commentsList = (p.comments || []).map(c => {
      const isCAuthor = this.currentUser && this.currentUser.id === c.author_id;
      const canDelC = this.currentUser && (isCAuthor || this.currentUser.role === 'admin' || this.currentUser.role === 'moderator');
      if (isCAuthor) {
        this.registerEditableItem('feed_comment', c.id, { content: c.content, parentId: p.id });
      }
      return `
        <div style="background: var(--bg-surface-subtle); border-radius: var(--radius-sm); padding: 0.5rem 0.75rem; margin-top: 0.4rem; font-size: 0.85rem; display: flex; justify-content: space-between; align-items: flex-start; gap: 0.5rem;">
          <div>
            <strong style="color: var(--pink-soft); cursor: pointer;" onclick="app.viewProfile('${this.escapeHtml(c.author_username)}')">@${this.escapeHtml(c.author_username)}:</strong>
            <span style="color: var(--text-main); margin-left: 0.3rem;">${this.formatRichText(c.content)}</span>
            ${this.renderEditedTagHtml(c)}
          </div>
          <div style="display: flex; align-items: center; gap: 0.3rem; flex-shrink: 0;">
            ${isCAuthor ? `<button class="action-btn" style="color: var(--pink-soft); font-size: 0.72rem;" title="Edit comment" onclick="app.openEditContentModal('feed_comment', ${c.id})">✎</button>` : ''}
            ${canDelC ? `<button class="action-btn" style="color: var(--text-danger); font-size: 0.72rem;" title="Delete comment" onclick="app.deleteFeedComment(${c.id})">✕</button>` : ''}
          </div>
        </div>
      `;
    }).join('');

    return `
      <div class="post-card" id="feed-post-${p.id}">
        <div class="post-header">
          <div class="post-author-info">
            <img src="${this.escapeHtml(authorAvatar)}" style="width: 44px; height: 44px; border-radius: 50%; object-fit: cover; cursor: pointer;" onclick="app.viewProfile('${this.escapeHtml(p.author_username)}')" alt="Avatar">
            <div>
              <div style="display: flex; align-items: center; gap: 0.4rem;">
                <strong style="cursor: pointer; color: var(--text-heading);" onclick="app.viewProfile('${this.escapeHtml(p.author_username)}')">${this.escapeHtml(p.author_name || p.author_username)}</strong>
                ${authorRoleBadge}
              </div>
              <span style="font-size: 0.75rem; color: var(--text-dim); display: inline-flex; align-items: center; gap: 0.4rem;">@${this.escapeHtml(p.author_username)} • ${p.created_at ? new Date(p.created_at).toLocaleDateString() : ''} ${this.renderEditedTagHtml(p)}</span>
            </div>
          </div>
          ${postActionBtns}
        </div>

        ${mediaTag}
        <div class="post-content">${this.formatRichText(p.content)}</div>
        ${postImg}

        <div class="post-actions-bar">
          <button class="action-btn ${p.is_liked ? 'active' : ''}" onclick="app.toggleLike('feed_post', ${p.id}, this)">
            <span>${p.is_liked ? '♥︎' : '♡'}</span> <span>${p.likes_count || 0}</span>
          </button>
          <button class="action-btn" onclick="app.togglePostComments(${p.id})">
            <span>❝</span> <span>${(p.comments || []).length} Comments</span>
          </button>
        </div>

        <!-- Comments Section -->
        <div id="post-comments-section-${p.id}" style="margin-top: 0.85rem; padding-top: 0.75rem; border-top: 1px solid var(--border-row); display: none;">
          <div id="post-comments-list-${p.id}">${commentsList}</div>
          <div style="display: flex; gap: 0.5rem; margin-top: 0.6rem;">
            <input type="text" id="post-comment-input-${p.id}" class="form-control" style="font-size: 0.82rem; padding: 0.4rem 0.75rem;" placeholder="Leave a sweet reply...">
            <button class="btn btn-primary btn-sm" onclick="app.submitPostComment(${p.id})">Reply</button>
          </div>
        </div>
      </div>
    `;
  }

  togglePostComments(postId) {
    const el = document.getElementById(`post-comments-section-${postId}`);
    if (el) {
      el.style.display = el.style.display === 'none' ? 'block' : 'none';
    }
  }

  async submitFeedPost() {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    const textEl = document.getElementById('feed-post-text');
    const content = textEl.value.trim();
    if (!content) return;

    const mediaId = document.getElementById('feed-post-media-select').value || null;
    const imageUrl = document.getElementById('feed-post-image-url').value.trim();

    try {
      await this.request('/feed', {
        method: 'POST',
        body: { content, media_id: mediaId, image_url: imageUrl }
      });
      textEl.value = '';
      document.getElementById('feed-post-image-url').value = '';
      this.showToast('Post shared to the community! ♥︎');
      this.loadFeed();
    } catch (err) {
      alert(err.message);
    }
  }

  async submitPostComment(postId) {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    const input = document.getElementById(`post-comment-input-${postId}`);
    const content = input.value.trim();
    if (!content) return;

    try {
      await this.request(`/feed/${postId}/comments`, {
        method: 'POST',
        body: { content }
      });
      input.value = '';
      this.loadFeed();
    } catch (err) {
      alert(err.message);
    }
  }

  async deleteFeedComment(commentId) {
    if (!confirm('Delete this comment?')) return;
    try {
      await this.request(`/feed_comments/${commentId}`, { method: 'DELETE' });
      this.showToast('Comment deleted.');
      this.loadFeed();
    } catch (err) {
      alert(err.message);
    }
  }

  async deleteFeedPost(postId) {
    if (!confirm('Are you sure you want to delete this post?')) return;
    try {
      await this.request(`/feed/${postId}`, { method: 'DELETE' });
      this.showToast('Post deleted.');
      this.loadFeed();
    } catch (err) {
      alert(err.message);
    }
  }

  async toggleLike(targetType, targetId, btnEl) {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    try {
      const res = await this.request('/likes/toggle', {
        method: 'POST',
        body: { target_type: targetType, target_id: targetId }
      });
      if (btnEl) {
        if (res.is_liked) {
          btnEl.classList.add('active');
          btnEl.innerHTML = `<span>♥︎</span> <span>${res.likes_count}</span>`;
        } else {
          btnEl.classList.remove('active');
          btnEl.innerHTML = `<span>♡</span> <span>${res.likes_count}</span>`;
        }
      }
    } catch (err) {
      console.error(err);
    }
  }

  // ==========================================
  // VIEW 2: RANKINGS & MEDIA CATALOG (MyDramaList style)
  // ==========================================
  async ensureCatalogLoaded() {
    if (this.catalogItems.length === 0) {
      const res = await this.request('/media');
      this.catalogItems = res.media;
    }
  }

  async loadCatalogTags() {
    const sel = document.getElementById('catalog-trope-filter');
    if (!sel) return;
    try {
      const res = await this.request('/tags');
      const tags = res.tags || [];
      const currentVal = this.catalogTrope || sel.value || '';
      sel.innerHTML = `<option value="">All Tags</option>` +
        tags.map(t => `<option value="${this.escapeHtml(t)}">${this.escapeHtml(t)}</option>`).join('');
      if (currentVal) sel.value = currentVal;
    } catch (err) {}
  }

  async loadCatalog() {
    this.loadCatalogTags();
    const grid = document.getElementById('catalog-media-grid');
    grid.className = this.catalogViewMode === 'list' ? 'media-list' : 'media-grid';
    grid.innerHTML = `<p style="color: var(--text-dim); grid-column: 1 / -1; text-align: center; padding: 3rem;">Loading catalog...</p>`;

    try {
      const params = new URLSearchParams({
        type: this.catalogType,
        tag: this.catalogTrope,
        sort: this.catalogSort,
        search: this.catalogSearch
      });
      const res = await this.request(`/media?${params.toString()}`);
      this.catalogItems = res.media;

      if (!this.catalogItems || this.catalogItems.length === 0) {
        grid.innerHTML = `<div style="grid-column: 1 / -1; text-align: center; color: var(--text-dim); padding: 4rem;">No romantic comedies found matching your filters. Try adjusting your search! ▣</div>`;
        return;
      }

      if (this.catalogViewMode === 'list') {
        grid.innerHTML = this.catalogItems.map((item, index) => this.renderMediaListRowHtml(item, index + 1)).join('');
      } else {
        grid.innerHTML = this.catalogItems.map((item, index) => this.renderMediaCardHtml(item, index + 1)).join('');
      }
    } catch (err) {
      grid.innerHTML = `<p style="color: var(--text-danger); grid-column: 1 / -1;">Failed to load catalog: ${err.message}</p>`;
    }
  }

  setCatalogViewMode(mode) {
    this.catalogViewMode = mode;
    document.getElementById('catalog-view-grid-btn')?.classList.toggle('active', mode === 'grid');
    document.getElementById('catalog-view-list-btn')?.classList.toggle('active', mode === 'list');
    this.loadCatalog();
  }

  setCatalogType(type, btnEl) {
    this.catalogType = type;
    document.querySelectorAll('[data-type]').forEach(el => el.classList.remove('active'));
    if (btnEl) btnEl.classList.add('active');
    this.loadCatalog();
  }

  setCatalogTrope(trope) {
    this.catalogTrope = trope;
    this.loadCatalog();
  }

  setCatalogSort(sort) {
    this.catalogSort = sort;
    this.loadCatalog();
  }

  debounceCatalogSearch() {
    clearTimeout(this.searchDebounceTimer);
    this.searchDebounceTimer = setTimeout(() => {
      this.catalogSearch = document.getElementById('catalog-search-input').value.trim();
      this.loadCatalog();
    }, 300);
  }

  renderTbwHoverControlHtml(mediaId, currentStatus, fullWidth = false) {
    const labelMap = {
      to_be_watched: '✓ To Be Watched',
      watching: '▶︎ Currently Watching',
      completed: '✓ Completed',
      dropped: '✕ Never Finished'
    };
    const btnLabel = labelMap[currentStatus] || '+ To Be Watched';
    const activeCls = currentStatus ? 'btn-outline-pink' : 'btn-secondary';
    const statuses = [
      { key: 'watching', label: '▶︎ Currently Watching' },
      { key: 'dropped', label: '✕ Never Finished' },
      { key: 'completed', label: '✓ Completed' },
      { key: 'to_be_watched', label: '♡ To Be Watched' }
    ];
    return `
      <div class="tbw-hover-wrap" style="${fullWidth ? 'width:100%; margin-bottom:0.5rem;' : ''}">
        <button type="button" class="btn ${activeCls} btn-sm" onclick="app.setWatchlistStatus(${mediaId}, 'to_be_watched')">
          ${btnLabel} ▾
        </button>
        <div class="tbw-hover-menu">
          ${statuses.map(s => `
            <button type="button" class="tbw-hover-item ${currentStatus === s.key ? 'active' : ''}" onclick="app.setWatchlistStatus(${mediaId}, '${s.key}')">
              <span>${s.label}</span>
              ${currentStatus === s.key ? '<span>✓</span>' : ''}
            </button>
          `).join('')}
          ${currentStatus ? `
            <button type="button" class="tbw-hover-item" style="color: var(--text-danger); border-top: 1px solid var(--border-subtle); margin-top: 0.2rem; padding-top: 0.45rem;" onclick="event.stopPropagation(); app.removeFromWatchlist(${mediaId})">
              <span>✕ Remove from List</span>
            </button>
          ` : ''}
        </div>
      </div>
    `;
  }

  renderMediaCardHtml(item, rankNum) {
    const poster = item.poster_url || 'https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=600&q=80';
    const scoreText = item.avg_score ? `${item.avg_score}` : 'NR';
    const typeLabel = item.type === 'tv' ? 'TV Show' : 'Movie';

    const tropesList = (item.tropes || '').split(',').map(t => t.trim()).filter(Boolean);
    const tropesHtml = tropesList.slice(0, 3).map(t => `<span class="trope-tag">${this.escapeHtml(t)}</span>`).join('');
    const tbwControl = this.renderTbwHoverControlHtml(item.id, item.user_status, false);

    return `
      <div class="media-card" id="media-card-${item.id}">
        <div class="media-poster-container" onclick="app.showMediaDetail(${item.id})">
          <img src="${this.escapeHtml(poster)}" class="media-poster-img" alt="${this.escapeHtml(item.title)}">
          <span class="media-rank-badge">#${rankNum}</span>
          <span class="media-score-badge">★︎ ${scoreText}</span>
          <span class="media-type-badge">${typeLabel}</span>
        </div>

        <div class="media-card-body">
          <h3 class="media-card-title" onclick="app.showMediaDetail(${item.id})">${this.escapeHtml(item.title)}</h3>
          <div class="media-card-meta">
            <span>✧ ${item.release_year}</span>
            <span>•</span>
            <span>◷ ${this.escapeHtml(item.runtime_or_episodes || '')}</span>
            <span>•</span>
            <span>◈ ${this.escapeHtml(item.country || 'USA')}</span>
          </div>

          <div class="media-tropes-tags">${tropesHtml}</div>
          <p class="media-card-synopsis">${this.escapeHtml(item.synopsis || '')}</p>

          <div class="media-card-actions">
            ${tbwControl}
            <button class="btn btn-secondary btn-sm" title="Add to Custom List" onclick="app.openAddToListModal(${item.id})">≡ List</button>
            <button class="btn btn-primary btn-sm" onclick="app.openRateModal(${item.id})">★︎ Rate</button>
          </div>
        </div>
      </div>
    `;
  }

  renderMediaListRowHtml(item, rankNum) {
    const poster = item.poster_url || 'https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=600&q=80';
    const scoreText = item.avg_score ? `${item.avg_score}` : 'NR';
    const typeLabel = item.type === 'tv' ? 'TV Show' : 'Movie';
    const tropesHtml = (item.tropes || '').split(',').map(t => t.trim()).filter(Boolean).slice(0, 4)
      .map(t => `<span class="trope-tag">${this.escapeHtml(t)}</span>`).join('');
    const tbwControl = this.renderTbwHoverControlHtml(item.id, item.user_status, true);

    return `
      <div class="media-list-row" id="media-row-${item.id}">
        <span style="font-size: 1.05rem; font-weight: 800; color: var(--pink-primary); min-width: 32px;">#${rankNum}</span>
        <img src="${this.escapeHtml(poster)}" class="media-list-thumb" onclick="app.showMediaDetail(${item.id})" alt="${this.escapeHtml(item.title)}">
        <div style="flex: 1; min-width: 200px;">
          <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; margin-bottom: 0.25rem;">
            <h3 class="media-card-title" style="margin-bottom: 0;" onclick="app.showMediaDetail(${item.id})">${this.escapeHtml(item.title)}</h3>
            <span class="trope-tag">${typeLabel}</span>
            <span style="font-size: 0.8rem; font-weight: 800; color: var(--pink-primary);">★︎ ${scoreText}</span>
          </div>
          <div class="media-card-meta" style="margin-bottom: 0.4rem;">
            <span>✧ ${item.release_year}</span>
            <span>•</span>
            <span>◷ ${this.escapeHtml(item.runtime_or_episodes || '')}</span>
            <span>•</span>
            <span>◈ ${this.escapeHtml(item.country || 'USA')}</span>
          </div>
          <div class="media-tropes-tags" style="margin-bottom: 0.35rem;">${tropesHtml}</div>
          <p style="font-size: 0.82rem; color: var(--text-muted); line-height: 1.35;">${this.escapeHtml((item.synopsis || '').slice(0, 140))}${(item.synopsis || '').length > 140 ? '...' : ''}</p>
        </div>
        <div style="display: flex; flex-direction: column; gap: 0.4rem; min-width: 155px;">
          ${tbwControl}
          <div style="display: flex; gap: 0.35rem;">
            <button class="btn btn-secondary btn-sm" style="flex:1;" onclick="app.openAddToListModal(${item.id})">≡ List</button>
            <button class="btn btn-primary btn-sm" style="flex:1;" onclick="app.openRateModal(${item.id})">★︎ Rate</button>
          </div>
        </div>
      </div>
    `;
  }

  // ==========================================
  // VIEW 2B: ACTORS DIRECTORY & DETAIL PAGE
  // ==========================================
  async loadActorsDirectory() {
    const container = document.getElementById('actors-directory-container');
    if (!container) return;
    container.className = this.actorsViewMode === 'list' ? 'actors-list' : 'actors-grid';
    container.innerHTML = `<p style="color: var(--text-dim); padding: 3rem; text-align: center;">Loading actors...</p>`;

    const addShortcut = document.getElementById('actors-add-shortcut-btn');
    if (addShortcut) {
      addShortcut.style.display = (this.currentUser && (this.currentUser.role === 'admin' || this.currentUser.role === 'moderator')) ? 'inline-flex' : 'none';
    }

    try {
      const qs = this.actorsSearch ? `?search=${encodeURIComponent(this.actorsSearch)}` : '';
      const res = await this.request(`/actors${qs}`);
      const actors = res.actors || [];
      if (!this.actorsSearch) this.actors = actors;

      if (actors.length === 0) {
        container.innerHTML = `<div style="grid-column: 1 / -1; text-align: center; color: var(--text-dim); padding: 3rem;">No actors found matching your search. ✦</div>`;
        return;
      }

      if (this.actorsViewMode === 'list') {
        container.innerHTML = actors.map(a => this.renderActorListRowHtml(a)).join('');
      } else {
        container.innerHTML = actors.map(a => this.renderActorCardHtml(a)).join('');
      }
    } catch (err) {
      container.innerHTML = `<p style="color: var(--text-danger);">Failed to load actors: ${err.message}</p>`;
    }
  }

  setActorsViewMode(mode) {
    this.actorsViewMode = mode;
    document.getElementById('actors-view-grid-btn')?.classList.toggle('active', mode === 'grid');
    document.getElementById('actors-view-list-btn')?.classList.toggle('active', mode === 'list');
    this.loadActorsDirectory();
  }

  debounceActorsSearch() {
    clearTimeout(this.actorsDebounceTimer);
    this.actorsDebounceTimer = setTimeout(() => {
      this.actorsSearch = document.getElementById('actors-search-input').value.trim();
      this.loadActorsDirectory();
    }, 250);
  }

  getZodiacSign(birthDateStr) {
    if (!birthDateStr || !birthDateStr.includes('-')) return '';
    const parts = birthDateStr.split('-');
    if (parts.length < 3) return '';
    const m = Number(parts[1]);
    const d = Number(parts[2].slice(0, 2));
    if (!m || !d) return '';
    if ((m === 1 && d >= 20) || (m === 2 && d <= 18)) return 'Aquarius \u2652\ufe0e';
    if ((m === 2 && d >= 19) || (m === 3 && d <= 20)) return 'Pisces \u2653\ufe0e';
    if ((m === 3 && d >= 21) || (m === 4 && d <= 19)) return 'Aries \u2648\ufe0e';
    if ((m === 4 && d >= 20) || (m === 5 && d <= 20)) return 'Taurus \u2649\ufe0e';
    if ((m === 5 && d >= 21) || (m === 6 && d <= 20)) return 'Gemini \u264a\ufe0e';
    if ((m === 6 && d >= 21) || (m === 7 && d <= 22)) return 'Cancer \u264b\ufe0e';
    if ((m === 7 && d >= 23) || (m === 8 && d <= 22)) return 'Leo \u264c\ufe0e';
    if ((m === 8 && d >= 23) || (m === 9 && d <= 22)) return 'Virgo \u264d\ufe0e';
    if ((m === 9 && d >= 23) || (m === 10 && d <= 22)) return 'Libra \u264e\ufe0e';
    if ((m === 10 && d >= 23) || (m === 11 && d <= 21)) return 'Scorpio \u264f\ufe0e';
    if ((m === 11 && d >= 22) || (m === 12 && d <= 21)) return 'Sagittarius \u2650\ufe0e';
    return 'Capricorn \u2651\ufe0e';
  }

  formatActorBirthday(birthDate, birthYear) {
    if (birthDate && birthDate.includes('-')) {
      const parts = birthDate.split('-');
      if (parts.length >= 3) {
        const y = Number(parts[0]);
        const m = Number(parts[1]) - 1;
        const d = Number(parts[2].slice(0, 2));
        const dt = new Date(y, m, d);
        if (!isNaN(dt.getTime())) {
          return dt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
        }
      }
      return birthDate;
    }
    return birthYear ? String(birthYear) : '';
  }

  syncActorZodiac(dateInputId, zodiacInputId) {
    const dateVal = document.getElementById(dateInputId)?.value || '';
    const zEl = document.getElementById(zodiacInputId);
    if (zEl && dateVal) {
      zEl.value = this.getZodiacSign(dateVal);
    }
  }

  getActorPhotoUrl(actor) {
    if (actor && actor.photo_url) return actor.photo_url;
    if (actor && actor.actor_photo) return actor.actor_photo;
    const g = (actor && actor.gender ? String(actor.gender) : '').toLowerCase();
    return (g === 'female' || g === 'actress' || g === '1')
      ? '/images/default-actress.png'
      : '/images/default-actor.png';
  }

  renderActorCardHtml(a) {
    const photo = this.getActorPhotoUrl(a);
    const bday = this.formatActorBirthday(a.birth_date, a.birth_year);
    const sign = a.zodiac_sign || this.getZodiacSign(a.birth_date);
    return `
      <div class="actor-card" onclick="app.showActorDetail(${a.id})">
        <img src="${this.escapeHtml(photo)}" class="actor-card-photo" alt="${this.escapeHtml(a.name)}">
        <div class="media-card-body">
          <h3 class="media-card-title">${this.escapeHtml(a.name)}</h3>
          <div class="media-card-meta">
            ${bday ? `<span>\u2727 ${this.escapeHtml(bday)}</span>` : '<span>\u2605\ufe0e Star Library</span>'}
            ${sign ? `<span class="trope-tag" style="padding: 0.1rem 0.45rem; font-size: 0.7rem;">${this.escapeHtml(sign)}</span>` : ''}
          </div>
          ${a.notable_works ? `<p style="font-size: 0.78rem; color: var(--pink-soft); margin-bottom: 0.5rem;">\u25a3 ${this.escapeHtml(a.notable_works)}</p>` : ''}
          <p class="media-card-synopsis">${this.escapeHtml(a.bio || 'Romantic comedy star.')}</p>
        </div>
      </div>
    `;
  }

  renderActorListRowHtml(a) {
    const photo = this.getActorPhotoUrl(a);
    const bday = this.formatActorBirthday(a.birth_date, a.birth_year);
    const sign = a.zodiac_sign || this.getZodiacSign(a.birth_date);
    return `
      <div class="actor-list-row" onclick="app.showActorDetail(${a.id})" style="cursor: pointer;">
        <img src="${this.escapeHtml(photo)}" class="actor-list-thumb" alt="${this.escapeHtml(a.name)}">
        <div style="flex: 1; min-width: 180px;">
          <div style="display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.25rem; flex-wrap: wrap;">
            <h3 class="media-card-title" style="margin-bottom: 0;">${this.escapeHtml(a.name)}</h3>
            ${bday ? `<span class="trope-tag">\u2727 ${this.escapeHtml(bday)}</span>` : ''}
            ${sign ? `<span class="trope-tag">${this.escapeHtml(sign)}</span>` : ''}
          </div>
          ${a.notable_works ? `<div style="font-size: 0.8rem; color: var(--pink-soft); margin-bottom: 0.3rem;">\u25a3 ${this.escapeHtml(a.notable_works)}</div>` : ''}
          <p style="font-size: 0.82rem; color: var(--text-muted);">${this.escapeHtml((a.bio || '').slice(0, 150))}${(a.bio || '').length > 150 ? '...' : ''}</p>
        </div>
        <button class="btn btn-outline-pink btn-sm">View Page →</button>
      </div>
    `;
  }

  async showActorDetail(actorId) {
    const modal = document.getElementById('modal-actor-detail');
    const body = document.getElementById('actor-detail-body');
    const titleEl = document.getElementById('actor-detail-title');

    body.innerHTML = `<p style="text-align: center; color: var(--text-dim); padding: 3rem;">Loading actor profile...</p>`;
    modal.showModal();

    try {
      const res = await this.request(`/actors/${actorId}`);
      const a = res.actor;
      titleEl.innerText = a.name;

      const photo = this.getActorPhotoUrl(a);
      const isModOrAdmin = this.currentUser && (this.currentUser.role === 'admin' || this.currentUser.role === 'moderator');
      const isAdmin = this.currentUser && this.currentUser.role === 'admin';

      const staffControls = isModOrAdmin ? `
        <div style="display: flex; gap: 0.5rem; margin-top: 0.75rem; flex-wrap: wrap;">
          <button class="btn btn-secondary btn-sm" onclick="app.closeModal('modal-actor-detail'); app.openEditActorModal(${a.id})">✎ Edit Actor</button>
          ${isAdmin ? `<button class="btn btn-danger btn-sm" onclick="app.deleteActor(${a.id}, true)">✕ Delete Actor</button>` : ''}
        </div>
      ` : '';

      const filmoHtml = (a.filmography || []).map(f => `
        <div class="surface-subtle" style="display: flex; align-items: center; gap: 0.75rem; padding: 0.55rem 0.75rem; cursor: pointer;" onclick="app.closeModal('modal-actor-detail'); app.showMediaDetail(${f.id})">
          <img src="${this.escapeHtml(f.poster_url || 'https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=120&q=80')}" style="width: 38px; height: 54px; object-fit: cover; border-radius: 4px;">
          <div>
            <div style="font-weight: 700; font-size: 0.88rem; color: var(--text-heading);">${this.escapeHtml(f.title)} (${f.release_year})</div>
            <div style="font-size: 0.75rem; color: var(--pink-soft);">${this.escapeHtml(f.character_name || (f.is_lead ? 'Lead Role' : 'Cast'))} • ${f.type === 'tv' ? 'TV Show' : 'Movie'}</div>
          </div>
        </div>
      `).join('') || `<p style="color: var(--text-dim); font-size: 0.85rem;">No catalog credits linked yet.</p>`;

      const commentsHtml = (a.comments || []).map(c => {
        const isCAuthor = this.currentUser && this.currentUser.id === c.author_id;
        const canDel = this.currentUser && (isCAuthor || isModOrAdmin);
        if (isCAuthor) {
          this.registerEditableItem('actor_comment', c.id, { content: c.content, parentId: a.id });
        }
        return `
          <div class="surface-subtle" style="padding: 0.75rem 1rem; margin-bottom: 0.6rem;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.3rem;">
              <div style="display: flex; align-items: center; gap: 0.45rem;">
                <img src="${this.escapeHtml(c.author_avatar || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=100&q=80')}" style="width: 24px; height: 24px; border-radius: 50%; object-fit: cover;">
                <strong style="color: var(--pink-soft); font-size: 0.85rem; cursor: pointer;" onclick="app.closeModal('modal-actor-detail'); app.viewProfile('${this.escapeHtml(c.author_username)}')">@${this.escapeHtml(c.author_username)}</strong>
              </div>
              <div style="display: flex; align-items: center; gap: 0.45rem;">
                ${this.renderEditedTagHtml(c)}
                <span style="font-size: 0.72rem; color: var(--text-dim);">${c.created_at ? new Date(c.created_at).toLocaleDateString() : ''}</span>
                ${isCAuthor ? `<button class="action-btn" style="color: var(--pink-soft); font-size: 0.72rem;" title="Edit comment" onclick="app.openEditContentModal('actor_comment', ${c.id})">✎</button>` : ''}
                ${canDel ? `<button class="action-btn" style="color: var(--text-danger); font-size: 0.72rem;" title="Delete comment" onclick="app.deleteActorComment(${c.id}, ${a.id})">✕</button>` : ''}
              </div>
            </div>
            <div style="font-size: 0.88rem; color: var(--text-main); line-height: 1.45;">${this.formatRichText(c.content)}</div>
          </div>
        `;
      }).join('') || `<p style="color: var(--text-dim); font-size: 0.85rem;">No fan comments yet. Leave the first appreciation note!</p>`;

      body.innerHTML = `
        <div style="display: flex; gap: 1.5rem; margin-bottom: 1.5rem; flex-wrap: wrap;">
          <img src="${this.escapeHtml(photo)}" style="width: 170px; height: 220px; object-fit: cover; border-radius: var(--radius-md); box-shadow: var(--shadow-card);">
          <div style="flex: 1; min-width: 240px;">
            <h2 style="font-size: 1.75rem; font-weight: 800; color: var(--text-heading); margin-bottom: 0.35rem;">${this.escapeHtml(a.name)}</h2>
            <div style="display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; font-size: 0.85rem; color: var(--text-dim); margin-bottom: 0.75rem;">
              ${this.formatActorBirthday(a.birth_date, a.birth_year) ? `<span class="trope-tag">\u2727 Birthday: ${this.escapeHtml(this.formatActorBirthday(a.birth_date, a.birth_year))}</span>` : ''}
              ${(a.zodiac_sign || this.getZodiacSign(a.birth_date)) ? `<span class="trope-tag">\u2605\ufe0e Star Sign: ${this.escapeHtml(a.zodiac_sign || this.getZodiacSign(a.birth_date))}</span>` : ''}
            </div>
            ${a.notable_works ? `<div style="margin-bottom: 0.75rem;"><strong style="color: var(--pink-soft); font-size: 0.85rem;">Notable Works:</strong> <span style="font-size: 0.88rem; color: var(--text-main);">${this.escapeHtml(a.notable_works)}</span></div>` : ''}
            <p style="font-size: 0.9rem; color: var(--text-muted); line-height: 1.6;">${this.escapeHtml(a.bio || 'No biography added yet.')}</p>
            ${staffControls}
          </div>
        </div>

        <div style="margin-bottom: 1.5rem;">
          <h4 style="font-size: 1rem; color: var(--pink-soft); margin-bottom: 0.65rem;">▣ Filmography in Catalog</h4>
          <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 0.65rem;">
            ${filmoHtml}
          </div>
        </div>

        <hr style="border: none; border-top: 1px solid var(--border-subtle); margin: 1.25rem 0;">

        <div>
          <h4 style="font-size: 1.05rem; color: var(--text-heading); margin-bottom: 0.75rem;">❝ Fan Comments (${(a.comments || []).length})</h4>
          <div>${commentsHtml}</div>
          <div style="display: flex; gap: 0.5rem; margin-top: 0.85rem;">
            <input type="text" id="actor-comment-input-${a.id}" class="form-control" data-mentions="true" placeholder="Comment on ${this.escapeHtml(a.name)} (use @username to tag friends)...">
            <button class="btn btn-primary btn-sm" onclick="app.submitActorComment(${a.id})">Post ❝</button>
          </div>
        </div>
      `;
    } catch (err) {
      body.innerHTML = `<p style="color: var(--text-danger);">Error loading actor: ${err.message}</p>`;
    }
  }

  async submitActorComment(actorId) {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    const input = document.getElementById(`actor-comment-input-${actorId}`);
    const content = input ? input.value.trim() : '';
    if (!content) return;
    try {
      await this.request(`/actors/${actorId}/comments`, { method: 'POST', body: { content } });
      this.showToast('Comment posted! ❝');
      this.showActorDetail(actorId);
    } catch (err) {
      alert(err.message);
    }
  }

  async deleteActorComment(commentId, actorId) {
    if (!confirm('Delete this comment?')) return;
    try {
      await this.request(`/actor_comments/${commentId}`, { method: 'DELETE' });
      this.showToast('Comment deleted.');
      this.showActorDetail(actorId);
    } catch (err) {
      alert(err.message);
    }
  }

  // ==========================================
  // VIEW 2C: GLOBAL SEARCH (Actors + Movies/TV Shows)
  // ==========================================
  handleGlobalSearch(e) {
    if (e) e.preventDefault();
    const input = document.getElementById('global-search-input');
    this.searchQuery = input ? input.value.trim() : '';
    const pageInput = document.getElementById('search-page-input');
    if (pageInput) pageInput.value = this.searchQuery;
    this.navigate('search');
  }

  debounceSearchPageInput() {
    clearTimeout(this.searchPageDebounceTimer);
    this.searchPageDebounceTimer = setTimeout(() => {
      const pageInput = document.getElementById('search-page-input');
      this.searchQuery = pageInput ? pageInput.value.trim() : '';
      const hdrInput = document.getElementById('global-search-input');
      if (hdrInput) hdrInput.value = this.searchQuery;
      this.performGlobalSearch(this.searchQuery);
    }, 250);
  }

  setSearchTab(tab, btnEl) {
    this.searchTab = tab;
    document.querySelectorAll('#view-search .filter-pill').forEach(el => el.classList.remove('active'));
    if (btnEl) btnEl.classList.add('active');
    this.renderSearchResults();
  }

  setSearchViewMode(mode) {
    this.searchViewMode = mode;
    document.getElementById('search-view-grid-btn')?.classList.toggle('active', mode === 'grid');
    document.getElementById('search-view-list-btn')?.classList.toggle('active', mode === 'list');
    this.renderSearchResults();
  }

  async performGlobalSearch(q) {
    const container = document.getElementById('search-results-container');
    const heading = document.getElementById('search-results-heading');
    if (!container) return;
    if (heading) {
      heading.innerText = q ? `⌕ Search Results for "${q}"` : '⌕ Explore All Movies, TV Shows & Actors';
    }
    container.innerHTML = `<p style="color: var(--text-dim); text-align: center; padding: 3rem;">Searching catalog & stars...</p>`;
    try {
      const res = await this.request(`/search?q=${encodeURIComponent(q || '')}`);
      this.searchResults = { media: res.media || [], actors: res.actors || [] };
      this.renderSearchResults();
    } catch (err) {
      container.innerHTML = `<p style="color: var(--text-danger);">Search failed: ${err.message}</p>`;
    }
  }

  renderSearchResults() {
    const container = document.getElementById('search-results-container');
    if (!container) return;
    const { media, actors } = this.searchResults;
    const isList = this.searchViewMode === 'list';

    let html = '';
    if (this.searchTab === 'all' || this.searchTab === 'media') {
      html += `<h2 style="font-size: 1.25rem; font-weight: 800; color: var(--text-heading); margin-bottom: 1rem;">▣ Movies & TV Shows (${media.length})</h2>`;
      if (media.length === 0) {
        html += `<p style="color: var(--text-dim); margin-bottom: 2rem;">No matching movies or TV shows found.</p>`;
      } else {
        html += `<div class="${isList ? 'media-list' : 'media-grid'}" style="margin-bottom: 2.25rem;">
          ${media.map((item, idx) => isList ? this.renderMediaListRowHtml(item, idx + 1) : this.renderMediaCardHtml(item, idx + 1)).join('')}
        </div>`;
      }
    }

    if (this.searchTab === 'all' || this.searchTab === 'actors') {
      html += `<h2 style="font-size: 1.25rem; font-weight: 800; color: var(--text-heading); margin-bottom: 1rem;">✦ Actors & Stars (${actors.length})</h2>`;
      if (actors.length === 0) {
        html += `<p style="color: var(--text-dim);">No matching actors found.</p>`;
      } else {
        html += `<div class="${isList ? 'actors-list' : 'actors-grid'}">
          ${actors.map(a => isList ? this.renderActorListRowHtml(a) : this.renderActorCardHtml(a)).join('')}
        </div>`;
      }
    }

    container.innerHTML = html;
  }

  async setWatchlistStatus(mediaId, status = 'to_be_watched') {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    const labels = {
      watching: 'Currently Watching',
      dropped: 'Never Finished',
      completed: 'Completed',
      to_be_watched: 'To Be Watched'
    };
    try {
      await this.request(`/media/${mediaId}/status`, {
        method: 'POST',
        body: { status }
      });
      this.showToast(`Saved as "${labels[status] || status}"! ✓`);
      const detailModal = document.getElementById('modal-media-detail');
      if (detailModal && detailModal.open) {
        this.showMediaDetail(mediaId);
      }
      if (this.currentView === 'rankings') this.loadCatalog();
      if (this.currentView === 'search') this.performGlobalSearch(this.searchQuery);
    } catch (err) {
      alert(err.message);
    }
  }

  async removeFromWatchlist(mediaId, modalStatusFilter = null, modalTitle = null) {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    try {
      await this.request(`/media/${mediaId}/status`, { method: 'DELETE' });
      this.showToast('Removed from your Watchlist.');
      const detailModal = document.getElementById('modal-media-detail');
      if (detailModal && detailModal.open) {
        this.showMediaDetail(mediaId);
      }
      if (this.currentView === 'rankings') this.loadCatalog();
      if (this.currentView === 'search') this.performGlobalSearch(this.searchQuery);
      if (this.currentView === 'profile' && this.viewingUsername === this.currentUser.username) {
        await this.loadProfileWatchlist(this.watchlistStatusFilter || '');
      }
      const listModal = document.getElementById('modal-profile-list');
      if (listModal && listModal.open && modalStatusFilter) {
        await this.openProfileWatchedModal(this.currentUser.username, modalStatusFilter, modalTitle || '≡ Watched Lists');
      }
    } catch (err) {
      alert(err.message);
    }
  }

  // Media Detail Modal (Full MyDramaList style view)
  async showMediaDetail(mediaId) {
    const modal = document.getElementById('modal-media-detail');
    const body = document.getElementById('media-detail-body');
    const titleEl = document.getElementById('media-detail-title');

    body.innerHTML = `<p style="text-align: center; color: var(--text-dim); padding: 3rem;">Loading details...</p>`;
    modal.showModal();

    try {
      const res = await this.request(`/media/${mediaId}`);
      const m = res.media;
      titleEl.innerText = `${m.title} (${m.release_year})`;

      const isModOrAdmin = this.currentUser && (this.currentUser.role === 'admin' || this.currentUser.role === 'moderator');
      if (isModOrAdmin && (!this.actors || this.actors.length === 0)) {
        try { await this.loadActors(); } catch (e) {}
      }

      const banner = m.banner_url || m.poster_url;
      const castHtml = (m.cast || []).map(c => `
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.65rem; background: var(--bg-surface-subtle); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 0.5rem 0.75rem;">
          <div style="display: flex; align-items: center; gap: 0.75rem; min-width: 0; cursor: pointer;" onclick="app.closeModal('modal-media-detail'); app.showActorDetail(${c.id})">
            <img src="${this.escapeHtml(this.getActorPhotoUrl(c))}" style="width: 44px; height: 44px; border-radius: 50%; object-fit: cover; flex-shrink: 0;">
            <div style="min-width: 0;">
              <div style="font-weight: 700; font-size: 0.88rem; color: var(--text-heading); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${this.escapeHtml(c.name)}</div>
              <div style="font-size: 0.75rem; color: var(--pink-soft); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${this.escapeHtml(c.character_name || (c.is_lead ? 'Main Character' : 'Supporting'))}</div>
            </div>
          </div>
          ${isModOrAdmin ? `<button type="button" class="action-btn" style="color: var(--text-danger); font-size: 0.78rem; padding: 0.2rem 0.45rem; flex-shrink: 0;" title="Remove from cast" onclick="event.stopPropagation(); app.removeCastFromMedia(${m.id}, ${c.id})">✕</button>` : ''}
        </div>
      `).join('') || `<p style="color: var(--text-dim); font-size: 0.85rem;">No cast members listed yet.</p>`;

      const actorSelectOptions = (this.actors || []).map(a => `<option value="${a.id}">${this.escapeHtml(a.name)}</option>`).join('');
      const manageCastBox = isModOrAdmin ? `
        <div style="background: var(--bg-surface-subtle); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 0.85rem; margin-bottom: 1.5rem;">
          <div style="font-size: 0.84rem; font-weight: 800; color: var(--text-heading); margin-bottom: 0.6rem;">+ Manage Cast (Admin &amp; Mod)</div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0.55rem; margin-bottom: 0.55rem;">
            <select id="media-cast-actor-select" class="form-control" onchange="app.toggleMediaCastNewFields(this.value)">
              <option value="">+ Add New Actor Name...</option>
              ${actorSelectOptions}
            </select>
            <select id="media-cast-is-lead" class="form-control">
              <option value="1">Lead Role</option>
              <option value="0">Supporting Cast</option>
            </select>
          </div>
          <div id="media-cast-new-actor-fields" style="display: grid; grid-template-columns: 1fr 1fr; gap: 0.55rem; margin-bottom: 0.55rem;">
            <input type="text" id="media-cast-custom-name" class="form-control" placeholder="New actor name...">
            <div style="display: flex; gap: 0.35rem;">
              <input type="text" id="media-cast-custom-photo" class="form-control" placeholder="Photo URL (optional)">
              <label class="upload-btn-label" style="white-space: nowrap;">&#x2295; Upload<input type="file" accept="image/*,.heif,.heic,.jpeg,.jpg,.png,.gif,.webp" style="display:none;" onchange="app.uploadImageIntoInput(this, 'media-cast-custom-photo')"></label>
            </div>
          </div>
          <div style="display: flex; gap: 0.55rem; flex-wrap: wrap;">
            <input type="text" id="media-cast-character" class="form-control" style="flex: 1; min-width: 180px;" placeholder="Character / role name (e.g. Sally Albright)">
            <button type="button" class="btn btn-primary btn-sm" onclick="app.addCastToMedia(${m.id})">+ Add Cast Member</button>
          </div>
        </div>
      ` : '';

      const reviewsHtml = (m.reviews || []).map(r => `
        <div style="background: var(--bg-surface-subtle); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 1rem; margin-bottom: 0.75rem;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem;">
            <div style="display: flex; align-items: center; gap: 0.5rem;">
              <img src="${this.escapeHtml(r.avatar_url || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=100&q=80')}" style="width: 28px; height: 28px; border-radius: 50%; object-fit: cover;">
              <strong style="font-size: 0.88rem; color: var(--text-heading); cursor: pointer;" onclick="app.closeModal('modal-media-detail'); app.viewProfile('${this.escapeHtml(r.username)}')">${this.escapeHtml(r.display_name || r.username)}</strong>
            </div>
            <span style="font-size: 0.9rem; font-weight: 800; color: var(--pink-primary);">★︎ ${r.score} / 10</span>
          </div>
          ${r.review_title ? `<h4 style="font-size: 0.95rem; color: var(--pink-soft); margin-bottom: 0.35rem;">${this.escapeHtml(r.review_title)}</h4>` : ''}
          ${r.is_spoiler ? `<div style="font-size: 0.75rem; color: var(--text-warning); margin-bottom: 0.3rem;">△ Warning: Contains Spoilers</div>` : ''}
          <p style="font-size: 0.85rem; color: var(--text-muted); line-height: 1.45;">${this.formatRichText(r.review_text)}</p>
        </div>
      `).join('') || `<p style="color: var(--text-dim); font-size: 0.85rem;">No reviews yet. Be the first to review!</p>`;

      const mediaCommentsHtml = (m.comments || []).map(c => {
        const isCAuthor = this.currentUser && this.currentUser.id === c.author_id;
        const canDel = this.currentUser && (isCAuthor || isModOrAdmin);
        if (isCAuthor) {
          this.registerEditableItem('media_comment', c.id, { content: c.content, parentId: m.id });
        }
        return `
          <div class="surface-subtle" style="padding: 0.75rem 1rem; margin-bottom: 0.6rem;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.3rem;">
              <div style="display: flex; align-items: center; gap: 0.45rem;">
                <img src="${this.escapeHtml(c.author_avatar || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=100&q=80')}" style="width: 24px; height: 24px; border-radius: 50%; object-fit: cover;">
                <strong style="color: var(--pink-soft); font-size: 0.85rem; cursor: pointer;" onclick="app.closeModal('modal-media-detail'); app.viewProfile('${this.escapeHtml(c.author_username)}')">@${this.escapeHtml(c.author_username)}</strong>
              </div>
              <div style="display: flex; align-items: center; gap: 0.45rem;">
                ${this.renderEditedTagHtml(c)}
                <span style="font-size: 0.72rem; color: var(--text-dim);">${c.created_at ? new Date(c.created_at).toLocaleDateString() : ''}</span>
                ${isCAuthor ? `<button class="action-btn" style="color: var(--pink-soft); font-size: 0.72rem;" title="Edit comment" onclick="app.openEditContentModal('media_comment', ${c.id})">✎</button>` : ''}
                ${canDel ? `<button class="action-btn" style="color: var(--text-danger); font-size: 0.72rem;" title="Delete comment" onclick="app.deleteMediaComment(${c.id}, ${m.id})">✕</button>` : ''}
              </div>
            </div>
            <div style="font-size: 0.88rem; color: var(--text-main); line-height: 1.45;">${this.formatRichText(c.content)}</div>
          </div>
        `;
      }).join('') || `<p style="color: var(--text-dim); font-size: 0.85rem;">No comments yet. Start a discussion about this title!</p>`;

      const isAdmin = this.currentUser && this.currentUser.role === 'admin';
      const adminMediaControls = isAdmin ? `
        <div style="margin-top: 0.75rem; padding-top: 0.75rem; border-top: 1px solid var(--border-subtle); display: flex; flex-direction: column; gap: 0.45rem;">
          <button class="btn btn-secondary btn-sm" style="width: 100%;" onclick="app.closeModal('modal-media-detail'); app.openEditMediaModal(${m.id})">✎ Edit Title (Admin)</button>
          <button class="btn btn-danger btn-sm" style="width: 100%;" onclick="app.deleteMedia(${m.id}, true)">✕ Delete Title (Admin)</button>
        </div>
      ` : '';

      body.innerHTML = `
        <div style="position: relative; height: 200px; border-radius: var(--radius-md); overflow: hidden; margin-bottom: 1.5rem;">
          <img src="${this.escapeHtml(banner)}" style="width: 100%; height: 100%; object-fit: cover;">
          <div style="position: absolute; inset: 0; background: var(--grad-dark-overlay);"></div>
          <div style="position: absolute; bottom: 1rem; left: 1.5rem; display: flex; align-items: center; gap: 1rem;">
            <div style="font-size: 1.8rem; font-weight: 800; color: #fff;">${this.escapeHtml(m.title)}</div>
            <span style="background: var(--pink-primary); color: white; padding: 0.2rem 0.65rem; border-radius: 9999px; font-weight: 800; font-size: 0.9rem;">★︎ ${m.avg_score || 'NR'}</span>
          </div>
        </div>

        <div style="display: flex; gap: 1.5rem; margin-bottom: 1.5rem; flex-wrap: wrap;">
          <div style="flex: 2; min-width: 260px;">
            <h4 style="font-size: 1rem; margin-bottom: 0.5rem; color: var(--pink-soft);">Synopsis</h4>
            <p style="font-size: 0.9rem; color: var(--text-muted); line-height: 1.6; margin-bottom: 1.25rem;">${this.escapeHtml(m.synopsis)}</p>

            <h4 style="font-size: 1rem; margin-bottom: 0.65rem; color: var(--pink-soft);">Key Tags</h4>
            <div style="display: flex; flex-wrap: wrap; gap: 0.4rem; margin-bottom: 1.25rem;">
              ${(m.tropes || '').split(',').map(t => `<span class="trope-tag">${this.escapeHtml(t.trim())}</span>`).join('')}
            </div>

            <h4 style="font-size: 1rem; margin-bottom: 0.75rem; color: var(--pink-soft);">Starring Cast</h4>
            <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 0.75rem; margin-bottom: 1rem;">
              ${castHtml}
            </div>
            ${manageCastBox}
          </div>

          <div style="flex: 1; min-width: 210px; background: var(--bg-surface-subtle); border: 1px solid var(--border-subtle); border-radius: var(--radius-md); padding: 1rem;">
            <h4 style="font-size: 0.95rem; margin-bottom: 0.75rem; color: var(--text-heading);">Information</h4>
            <div style="font-size: 0.82rem; color: var(--text-dim); display: flex; flex-direction: column; gap: 0.5rem; margin-bottom: 1.25rem;">
              <div><strong>Format:</strong> <span style="color: var(--text-heading);">${m.type === 'tv' ? 'TV Drama' : 'Movie'}</span></div>
              <div><strong>Release Year:</strong> <span style="color: var(--text-heading);">${m.release_year}</span></div>
              <div><strong>Duration:</strong> <span style="color: var(--text-heading);">${this.escapeHtml(m.runtime_or_episodes)}</span></div>
              <div><strong>Country:</strong> <span style="color: var(--text-heading);">${this.escapeHtml(m.country)}</span></div>
              <div><strong>Director:</strong> <span style="color: var(--text-heading);">${this.escapeHtml(m.director || 'N/A')}</span></div>
            </div>

            <button class="btn btn-primary btn-sm" style="width: 100%; margin-bottom: 0.5rem;" onclick="app.closeModal('modal-media-detail'); app.openRateModal(${m.id})">★︎ Rate & Review</button>
            ${this.renderTbwHoverControlHtml(m.id, m.user_rating ? m.user_rating.status : null, true)}
            <button class="btn btn-outline-pink btn-sm" style="width: 100%;" onclick="app.openAddToListModal(${m.id})">≡ Save to Custom List</button>
            ${adminMediaControls}
          </div>
        </div>

        <div style="margin-bottom: 1.75rem;">
          <h3 style="font-size: 1.15rem; margin-bottom: 1rem; color: var(--text-heading);">Community Reviews & Ratings (${(m.reviews || []).length})</h3>
          <div>${reviewsHtml}</div>
        </div>

        <hr style="border: none; border-top: 1px solid var(--border-subtle); margin: 1.25rem 0;">

        <div>
          <h3 style="font-size: 1.15rem; margin-bottom: 0.85rem; color: var(--text-heading);">❝ Discussion Comments (${(m.comments || []).length})</h3>
          <div>${mediaCommentsHtml}</div>
          <div style="display: flex; gap: 0.5rem; margin-top: 0.85rem;">
            <input type="text" id="media-comment-input-${m.id}" class="form-control" data-mentions="true" placeholder="Leave a comment about ${this.escapeHtml(m.title)} (use @username to tag)...">
            <button class="btn btn-primary btn-sm" onclick="app.submitMediaComment(${m.id})">Post ❝</button>
          </div>
        </div>
      `;
    } catch (err) {
      body.innerHTML = `<p style="color: var(--text-danger);">Error loading details: ${err.message}</p>`;
    }
  }

  async submitMediaComment(mediaId) {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    const input = document.getElementById(`media-comment-input-${mediaId}`);
    const content = input ? input.value.trim() : '';
    if (!content) return;
    try {
      await this.request(`/media/${mediaId}/comments`, { method: 'POST', body: { content } });
      this.showToast('Comment posted! ❝');
      this.showMediaDetail(mediaId);
    } catch (err) {
      alert(err.message);
    }
  }

  async deleteMediaComment(commentId, mediaId) {
    if (!confirm('Delete this comment?')) return;
    try {
      await this.request(`/media_comments/${commentId}`, { method: 'DELETE' });
      this.showToast('Comment deleted.');
      this.showMediaDetail(mediaId);
    } catch (err) {
      alert(err.message);
    }
  }

  toggleMediaCastNewFields(val) {
    const box = document.getElementById('media-cast-new-actor-fields');
    if (box) box.style.display = val ? 'none' : 'grid';
  }

  async addCastToMedia(mediaId) {
    const sel = document.getElementById('media-cast-actor-select');
    const actorId = sel && sel.value ? Number(sel.value) : null;
    const customName = document.getElementById('media-cast-custom-name') ? document.getElementById('media-cast-custom-name').value.trim() : '';
    const photoUrl = document.getElementById('media-cast-custom-photo') ? document.getElementById('media-cast-custom-photo').value.trim() : '';
    const characterName = document.getElementById('media-cast-character') ? document.getElementById('media-cast-character').value.trim() : '';
    const isLead = document.getElementById('media-cast-is-lead') ? Number(document.getElementById('media-cast-is-lead').value) === 1 : true;

    if (!actorId && !customName) {
      return alert('Please choose an actor or type an actor name.');
    }

    try {
      const res = await this.request(`/admin/media/${mediaId}/cast`, {
        method: 'POST',
        body: {
          actor_id: actorId,
          actor_name: customName,
          photo_url: photoUrl,
          character_name: characterName,
          is_lead: isLead
        }
      });
      if (res.created_actor) {
        await this.loadActors();
      }
      this.showToast('Cast updated! ✦');
      this.showMediaDetail(mediaId);
    } catch (err) {
      alert(err.message);
    }
  }

  async removeCastFromMedia(mediaId, actorId) {
    if (!confirm('Remove this actor from the cast?')) return;
    try {
      await this.request(`/admin/media/${mediaId}/cast/${actorId}`, { method: 'DELETE' });
      this.showToast('Cast member removed.');
      this.showMediaDetail(mediaId);
    } catch (err) {
      alert(err.message);
    }
  }

  // Rate & Review Modal
  async openRateModal(mediaId) {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    this.ratingMediaId = mediaId;
    const modal = document.getElementById('modal-rate');
    const infoContainer = document.getElementById('rate-media-info');
    const picker = document.getElementById('rate-hearts-picker');
    const scoreDisplay = document.getElementById('rate-score-display');

    await this.ensureCatalogLoaded();
    const item = this.catalogItems.find(x => x.id === mediaId);

    if (item) {
      infoContainer.innerHTML = `
        <img src="${this.escapeHtml(item.poster_url)}" style="width: 50px; height: 75px; object-fit: cover; border-radius: 4px;">
        <div>
          <h4 style="font-size: 1.05rem; color: var(--text-heading);">${this.escapeHtml(item.title)}</h4>
          <span style="font-size: 0.78rem; color: var(--text-dim);">${item.release_year} • ${item.type === 'tv' ? 'TV Show' : 'Movie'}</span>
        </div>
      `;
    }

    // Default or existing rating
    this.ratingScore = (item && item.user_score) ? item.user_score : 10;
    scoreDisplay.innerText = `${this.ratingScore} / 10`;

    // Render 10 hearts
    picker.innerHTML = '';
    for (let i = 1; i <= 10; i++) {
      const heart = document.createElement('span');
      heart.className = `rating-heart ${i <= this.ratingScore ? 'filled' : ''}`;
      heart.innerText = '♥︎';
      heart.dataset.score = i;

      heart.addEventListener('mouseenter', () => {
        picker.querySelectorAll('.rating-heart').forEach(h => {
          h.classList.toggle('hovered', Number(h.dataset.score) <= i);
        });
        scoreDisplay.innerText = `${i} / 10`;
      });

      heart.addEventListener('mouseleave', () => {
        picker.querySelectorAll('.rating-heart').forEach(h => {
          h.classList.remove('hovered');
          h.classList.toggle('filled', Number(h.dataset.score) <= this.ratingScore);
        });
        scoreDisplay.innerText = `${this.ratingScore} / 10`;
      });

      heart.addEventListener('click', () => {
        this.ratingScore = i;
        picker.querySelectorAll('.rating-heart').forEach(h => {
          h.classList.toggle('filled', Number(h.dataset.score) <= i);
        });
        scoreDisplay.innerText = `${i} / 10`;
      });

      picker.appendChild(heart);
    }

    document.getElementById('rate-review-title').value = (item && item.user_review_title) ? item.user_review_title : '';
    document.getElementById('rate-review-text').value = '';
    modal.showModal();
  }

  async submitRating() {
    if (!this.ratingMediaId || !this.currentUser) return;
    const score = this.ratingScore;
    const review_title = document.getElementById('rate-review-title').value.trim();
    const review_text = document.getElementById('rate-review-text').value.trim();
    const is_spoiler = document.getElementById('rate-is-spoiler').checked;

    try {
      await this.request(`/media/${this.ratingMediaId}/rate`, {
        method: 'POST',
        body: { score, review_title, review_text, is_spoiler }
      });
      this.closeModal('modal-rate');
      this.showToast('Rating and review saved! ♥︎');
      this.loadCatalog();
    } catch (err) {
      alert(err.message);
    }
  }

  // ==========================================
  // VIEW 3: DISCUSSION BOARDS
  // ==========================================
  async loadBoards() {
    this.showBoardsCategoryList();
    const container = document.getElementById('boards-grid-container');
    container.innerHTML = `<p style="color: var(--text-dim); padding: 2rem;">Loading discussion boards...</p>`;

    try {
      const res = await this.request('/boards');
      this.boards = res.boards;

      container.innerHTML = this.boards.map(b => `
        <div class="board-card" onclick="app.openBoard('${b.slug}')">
          <div class="board-icon-box" style="background: linear-gradient(135deg, ${b.color} 0%, #6366f1 100%);">
            ${b.title.slice(0, 2)}
          </div>
          <div class="board-card-info">
            <h3 class="board-card-title">${this.escapeHtml(b.title)}</h3>
            <p class="board-card-desc">${this.escapeHtml(b.description)}</p>
            <div class="board-card-stats">
              <span>❝ ${b.threads_count || 0} Discussions</span>
              <span>❝ ${b.comments_count || 0} Replies</span>
            </div>
          </div>
        </div>
      `).join('');
    } catch (err) {
      container.innerHTML = `<p style="color: var(--text-danger);">Failed to load boards: ${err.message}</p>`;
    }
  }

  showBoardsCategoryList() {
    document.getElementById('boards-category-list-view').style.display = 'block';
    document.getElementById('board-threads-view').style.display = 'none';
    document.getElementById('thread-detail-view').style.display = 'none';
  }

  async openBoard(slug) {
    document.getElementById('boards-category-list-view').style.display = 'none';
    document.getElementById('board-threads-view').style.display = 'block';
    document.getElementById('thread-detail-view').style.display = 'none';

    const header = document.getElementById('board-threads-header');
    const container = document.getElementById('board-threads-container');
    container.innerHTML = `<p style="color: var(--text-dim); padding: 2rem;">Loading discussions...</p>`;

    try {
      const res = await this.request(`/boards/${slug}`);
      this.currentBoard = res.board;

      header.innerHTML = `
        <h1 class="page-header-title">${this.escapeHtml(this.currentBoard.title)}</h1>
        <p class="page-header-desc">${this.escapeHtml(this.currentBoard.description)}</p>
      `;

      const threads = this.currentBoard.threads || [];
      if (threads.length === 0) {
        container.innerHTML = `<div style="text-align: center; color: var(--text-dim); padding: 3rem;">No discussions in this board yet. Start the conversation! ❝</div>`;
        return;
      }

      container.innerHTML = threads.map(t => `
        <div class="thread-item" onclick="app.openThreadDetail(${t.id})">
          <div class="thread-item-main">
            <h4 class="thread-title">
              ${t.is_pinned ? '<span class="thread-tag-pinned">◈ Pinned</span>' : ''}
              ${t.is_locked ? '<span class="thread-tag-locked">⚿ Locked</span>' : ''}
              ${this.escapeHtml(t.title)}
            </h4>
            <div class="thread-meta">
              <span>By <strong style="color: var(--text-heading);">@${this.escapeHtml(t.author_username)}</strong></span>
              <span>•</span>
              <span>${t.created_at ? new Date(t.created_at).toLocaleDateString() : ''}</span>
              ${this.renderEditedTagHtml(t)}
              ${t.media_title ? `<span>•</span><span style="color: var(--blue-primary);">▣ ${this.escapeHtml(t.media_title)}</span>` : ''}
            </div>
          </div>
          <div style="display: flex; gap: 1.25rem; font-size: 0.85rem; color: var(--text-dim); font-weight: 700;">
            <span>❝ ${t.comments_count || 0}</span>
            <span>♥︎ ${t.likes_count || 0}</span>
            <span>◉ ${t.views_count || 0}</span>
          </div>
        </div>
      `).join('');
    } catch (err) {
      container.innerHTML = `<p style="color: var(--text-danger);">Failed to load discussions: ${err.message}</p>`;
    }
  }

  async openThreadDetail(threadId) {
    document.getElementById('board-threads-view').style.display = 'none';
    document.getElementById('thread-detail-view').style.display = 'block';

    const container = document.getElementById('thread-detail-content');
    container.innerHTML = `<p style="color: var(--text-dim); padding: 2rem;">Loading discussion...</p>`;

    try {
      const res = await this.request(`/threads/${threadId}`);
      this.currentThread = res.thread;
      const t = this.currentThread;

      const isModOrAdmin = this.currentUser && (this.currentUser.role === 'admin' || this.currentUser.role === 'moderator');
      const isAuthor = this.currentUser && this.currentUser.id === t.author_id;
      if (isAuthor) {
        this.registerEditableItem('thread', t.id, { title: t.title, content: t.content });
      }

      const modControls = (isModOrAdmin || isAuthor) ? `
        <div style="display: flex; gap: 0.5rem; margin-top: 0.5rem; flex-wrap: wrap;">
          ${isAuthor ? `<button class="btn btn-secondary btn-sm" onclick="app.openEditContentModal('thread', ${t.id})">✎ Edit Thread</button>` : ''}
          ${isModOrAdmin ? `<button class="btn btn-secondary btn-sm" onclick="app.toggleThreadPin(${t.id})">${t.is_pinned ? 'Unpin' : '◈ Pin'}</button>` : ''}
          ${isModOrAdmin ? `<button class="btn btn-secondary btn-sm" onclick="app.toggleThreadLock(${t.id})">${t.is_locked ? 'Unlock' : '⚿ Lock'}</button>` : ''}
          <button class="btn btn-danger btn-sm" onclick="app.deleteThread(${t.id})">✕ Delete Thread</button>
        </div>
      ` : '';

      const commentsHtml = (t.comments || []).map(c => {
        const isCAuthor = this.currentUser && this.currentUser.id === c.author_id;
        if (isCAuthor) {
          this.registerEditableItem('thread_comment', c.id, { content: c.content, parentId: t.id });
        }
        return `
        <div style="background: var(--bg-surface-subtle); border: 1px solid var(--border-subtle); border-radius: var(--radius-md); padding: 1.15rem; margin-bottom: 0.85rem;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem;">
            <div style="display: flex; align-items: center; gap: 0.5rem;">
              <img src="${this.escapeHtml(c.author_avatar || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=100&q=80')}" style="width: 32px; height: 32px; border-radius: 50%; object-fit: cover;">
              <strong style="color: var(--text-heading); cursor: pointer;" onclick="app.viewProfile('${this.escapeHtml(c.author_username)}')">@${this.escapeHtml(c.author_username)}</strong>
              ${c.author_role === 'admin' ? '<span class="role-badge admin">Admin</span>' : (c.author_role === 'moderator' ? '<span class="role-badge moderator">Mod</span>' : '')}
            </div>
            <div style="display: flex; align-items: center; gap: 0.5rem;">
              ${this.renderEditedTagHtml(c)}
              <span style="font-size: 0.75rem; color: var(--text-dim);">${c.created_at ? new Date(c.created_at).toLocaleString() : ''}</span>
              ${isCAuthor ? `<button class="action-btn" style="color: var(--pink-soft); font-size: 0.75rem;" title="Edit reply" onclick="app.openEditContentModal('thread_comment', ${c.id})">✎</button>` : ''}
              ${(isModOrAdmin || isCAuthor) ? `<button class="action-btn" style="color: var(--text-danger); font-size: 0.75rem;" title="Delete reply" onclick="app.deleteComment(${c.id})">✕</button>` : ''}
            </div>
          </div>
          <div style="font-size: 0.92rem; color: var(--text-main); line-height: 1.5;">${this.formatRichText(c.content)}</div>
        </div>
      `;
      }).join('');

      container.innerHTML = `
        <div style="background: var(--bg-card); border: 1px solid var(--border-subtle); border-radius: var(--radius-md); padding: 1.75rem; margin-bottom: 1.75rem; box-shadow: var(--shadow-card);">
          <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 1rem;">
            <div>
              <div style="font-size: 0.8rem; color: var(--pink-soft); font-weight: 700; text-transform: uppercase; margin-bottom: 0.25rem;">Board: ${this.escapeHtml(t.category_title)}</div>
              <h1 style="font-size: 1.75rem; font-weight: 800; color: var(--text-heading); line-height: 1.3;">${this.escapeHtml(t.title)}</h1>
            </div>
            ${modControls}
          </div>

          <div style="display: flex; align-items: center; gap: 0.75rem; margin-bottom: 1.25rem; font-size: 0.85rem; color: var(--text-dim);">
            <img src="${this.escapeHtml(t.author_avatar || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=120&q=80')}" style="width: 38px; height: 38px; border-radius: 50%; object-fit: cover;">
            <div>
              <div>By <strong style="color: var(--text-heading); cursor: pointer;" onclick="app.viewProfile('${this.escapeHtml(t.author_username)}')">${this.escapeHtml(t.author_name || t.author_username)}</strong> (@${this.escapeHtml(t.author_username)})</div>
              <span style="display: inline-flex; align-items: center; gap: 0.45rem;">${t.created_at ? new Date(t.created_at).toLocaleString() : ''} ${this.renderEditedTagHtml(t)}</span>
            </div>
          </div>

          <div style="font-size: 1.05rem; line-height: 1.7; color: var(--text-main); margin-bottom: 1.5rem; word-break: break-word;">
            ${this.formatRichText(t.content)}
          </div>

          <div style="display: flex; align-items: center; gap: 1rem; border-top: 1px solid var(--border-subtle); padding-top: 1rem;">
            <button class="btn btn-secondary btn-sm ${t.is_liked ? 'active' : ''}" onclick="app.toggleLike('thread', ${t.id}, this)">
              <span>${t.is_liked ? '♥︎' : '♡'}</span> <span>${t.likes_count || 0} Upvotes</span>
            </button>
            <span style="font-size: 0.85rem; color: var(--text-dim);">◉ ${t.views_count} Views</span>
          </div>
        </div>

        <!-- Replies Section -->
        <div>
          <h3 style="font-size: 1.3rem; margin-bottom: 1rem; color: var(--text-heading);">Replies (${(t.comments || []).length})</h3>
          <div>${commentsHtml}</div>

          <!-- Add reply form -->
          ${t.is_locked && !isModOrAdmin ? `
            <div style="background: rgba(234, 179, 8, 0.15); border: 1px solid rgba(234, 179, 8, 0.3); border-radius: var(--radius-sm); padding: 1rem; color: var(--text-warning); text-align: center;">
              ⚿ This discussion has been locked by a moderator. No further replies can be posted.
            </div>
          ` : `
            <div style="background: var(--bg-card); border: 1px solid var(--border-subtle); border-radius: var(--radius-md); padding: 1.25rem; margin-top: 1.5rem;">
              <h4 style="font-size: 0.95rem; margin-bottom: 0.5rem; color: var(--pink-soft);">Write a Reply</h4>
              <textarea id="thread-reply-input" class="form-control" style="min-height: 100px; margin-bottom: 0.75rem;" placeholder="Share your thoughtful reply, gifs, and perspective..."></textarea>
              <button class="btn btn-primary" onclick="app.submitThreadReply(${t.id})">Post Reply ❝</button>
            </div>
          `}
        </div>
      `;
    } catch (err) {
      container.innerHTML = `<p style="color: var(--text-danger);">Failed to load thread: ${err.message}</p>`;
    }
  }

  backToCurrentBoard() {
    if (this.currentBoard && this.currentBoard.slug) {
      this.openBoard(this.currentBoard.slug);
    } else {
      this.showBoardsCategoryList();
    }
  }

  async openNewThreadModal() {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    const modal = document.getElementById('modal-new-thread');
    const catSelect = document.getElementById('new-thread-cat-select');
    const mediaSelect = document.getElementById('new-thread-media-select');

    catSelect.innerHTML = this.boards.map(b => `
      <option value="${b.id}" ${this.currentBoard && this.currentBoard.id === b.id ? 'selected' : ''}>${this.escapeHtml(b.title)}</option>
    `).join('');

    await this.ensureCatalogLoaded();
    mediaSelect.innerHTML = `<option value="">None (General Discussion)</option>` + this.catalogItems.map(m => `
      <option value="${m.id}">${this.escapeHtml(m.title)} (${m.release_year})</option>
    `).join('');

    modal.showModal();
  }

  async submitThread(e) {
    e.preventDefault();
    const category_id = document.getElementById('new-thread-cat-select').value;
    const title = document.getElementById('new-thread-title').value.trim();
    const content = document.getElementById('new-thread-content').value.trim();
    const media_id = document.getElementById('new-thread-media-select').value || null;

    try {
      const res = await this.request('/threads', {
        method: 'POST',
        body: { category_id, title, content, media_id }
      });
      this.closeModal('modal-new-thread');
      this.showToast('Thread created! ❝');
      this.openThreadDetail(res.thread_id);
    } catch (err) {
      alert(err.message);
    }
  }

  async submitThreadReply(threadId) {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    const input = document.getElementById('thread-reply-input');
    const content = input.value.trim();
    if (!content) return;

    try {
      await this.request(`/threads/${threadId}/comments`, {
        method: 'POST',
        body: { content }
      });
      input.value = '';
      this.openThreadDetail(threadId);
    } catch (err) {
      alert(err.message);
    }
  }

  async toggleThreadPin(threadId) {
    try {
      await this.request(`/threads/${threadId}/pin`, { method: 'POST' });
      this.showToast('Thread pin updated.');
      this.openThreadDetail(threadId);
    } catch (err) {
      alert(err.message);
    }
  }

  async toggleThreadLock(threadId) {
    try {
      await this.request(`/threads/${threadId}/lock`, { method: 'POST' });
      this.showToast('Thread lock updated.');
      this.openThreadDetail(threadId);
    } catch (err) {
      alert(err.message);
    }
  }

  async deleteThread(threadId) {
    if (!confirm('Are you sure you want to delete this thread?')) return;
    try {
      await this.request(`/threads/${threadId}`, { method: 'DELETE' });
      this.showToast('Thread deleted.');
      this.backToCurrentBoard();
    } catch (err) {
      alert(err.message);
    }
  }

  async deleteComment(commentId) {
    if (!confirm('Are you sure you want to delete this comment?')) return;
    try {
      await this.request(`/comments/${commentId}`, { method: 'DELETE' });
      this.showToast('Comment deleted.');
      if (this.currentThread) {
        this.openThreadDetail(this.currentThread.id);
      }
    } catch (err) {
      alert(err.message);
    }
  }

  // ==========================================
  // VIEW 4: DREAM ROM-COM STUDIO ("Create Your Own Rom-Com")
  // ==========================================
  async loadActors() {
    try {
      const res = await this.request('/actors');
      this.actors = res.actors || [];
    } catch (err) {
      console.error('Failed to load actors:', err);
    }
  }

  async ensureActorsLoaded() {
    if (!this.actors || this.actors.length === 0) {
      await this.loadActors();
    }
  }

  async loadPitches(sort = 'newest') {
    this.pitchesSort = sort;
    document.getElementById('btn-pitches-newest').classList.toggle('active', sort === 'newest');
    document.getElementById('btn-pitches-top').classList.toggle('active', sort === 'top');

    const container = document.getElementById('pitches-grid-container');
    container.innerHTML = `<p style="color: var(--text-dim); padding: 2rem;">Loading community pitches...</p>`;

    try {
      const res = await this.request(`/pitches?sort=${sort}`);
      const pitches = res.pitches || [];

      if (pitches.length === 0) {
        container.innerHTML = `<div style="grid-column: 1 / -1; text-align: center; color: var(--text-dim); padding: 4rem;">No dream rom-coms pitched yet. Be the first to create one! ▣✦</div>`;
        return;
      }

      container.innerHTML = pitches.map(p => this.renderPitchCardHtml(p)).join('');
    } catch (err) {
      container.innerHTML = `<p style="color: var(--text-danger);">Failed to load pitches: ${err.message}</p>`;
    }
  }

  renderPitchCardHtml(p) {
    const banner = p.banner_url || 'https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=800&q=80';
    const l1Photo = p.lead1_photo || this.getActorPhotoUrl({ gender: p.lead1_gender });
    const l2Photo = p.lead2_photo || this.getActorPhotoUrl({ gender: p.lead2_gender });

    const tropesList = (p.tropes || '').split(',').map(t => t.trim()).filter(Boolean);
    const tropesHtml = tropesList.slice(0, 3).map(t => `<span class="trope-tag">${this.escapeHtml(t)}</span>`).join('');

    const isPitchAuthor = this.currentUser && this.currentUser.id === p.author_id;
    const canDelete = this.currentUser && (isPitchAuthor || this.currentUser.role === 'admin' || this.currentUser.role === 'moderator');
    if (isPitchAuthor) {
      this.registerEditableItem('pitch', p.id, { title: p.title, tagline: p.tagline || '', content: p.synopsis });
    }
    const pitchActionBtns = (isPitchAuthor || canDelete) ? `
      <div style="display: flex; align-items: center; gap: 0.35rem; flex-shrink: 0;">
        ${isPitchAuthor ? `<button class="action-btn" style="color: var(--pink-soft); font-size: 0.75rem;" onclick="app.openEditContentModal('pitch', ${p.id})">✎ Edit</button>` : ''}
        ${canDelete ? `<button class="action-btn" style="color: var(--text-danger); font-size: 0.75rem;" onclick="app.deletePitch(${p.id})">✕ Delete</button>` : ''}
      </div>
    ` : '';

    return `
      <div class="pitch-card" id="pitch-card-${p.id}">
        <img src="${this.escapeHtml(banner)}" class="pitch-banner-img" alt="Pitch Poster">

        <!-- Leads Casting Showcase -->
        <div class="pitch-casting-showcase">
          <div class="pitch-lead-actor">
            <img src="${this.escapeHtml(l1Photo)}" class="pitch-lead-avatar" alt="Lead 1">
            <div class="pitch-lead-name">${this.escapeHtml(p.lead1_name || 'Lead Actor 1')}</div>
            <div class="pitch-lead-role">${this.escapeHtml(p.lead1_role_name || 'Protagonist')}</div>
          </div>

          <div class="pitch-heart-link">♥︎</div>

          <div class="pitch-lead-actor">
            <img src="${this.escapeHtml(l2Photo)}" class="pitch-lead-avatar" alt="Lead 2">
            <div class="pitch-lead-name">${this.escapeHtml(p.lead2_name || 'Lead Actor 2')}</div>
            <div class="pitch-lead-role">${this.escapeHtml(p.lead2_role_name || 'Love Interest')}</div>
          </div>
        </div>

        <div class="pitch-card-body">
          <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 0.4rem;">
            <div>
              <span style="font-size: 0.72rem; color: var(--blue-primary); text-transform: uppercase; font-weight: 700;">Format: ${this.escapeHtml(p.format)}</span>
              <h3 style="font-size: 1.25rem; font-weight: 800; color: var(--text-heading); display: flex; align-items: center; gap: 0.45rem; flex-wrap: wrap;">${this.escapeHtml(p.title)} ${this.renderEditedTagHtml(p)}</h3>
            </div>
            ${pitchActionBtns}
          </div>

          ${p.tagline ? `<div class="pitch-tagline">"${this.escapeHtml(p.tagline)}"</div>` : ''}

          <div style="display: flex; flex-wrap: wrap; gap: 0.35rem; margin-bottom: 0.75rem;">
            ${tropesHtml}
            ${p.cast_members && p.cast_members.length > 0 ? `<span class="trope-tag" style="background: rgba(96, 165, 250, 0.16); color: var(--blue-primary);">✦ ${p.cast_members.length} Cast</span>` : ''}
          </div>

          <p class="pitch-synopsis-snippet">${this.formatRichText(p.synopsis)}</p>

          <div style="margin-top: auto; border-top: 1px solid var(--border-subtle); padding-top: 0.75rem; display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap;">
            <div style="font-size: 0.78rem; color: var(--text-dim);">
              Pitched by <strong style="color: var(--text-heading); cursor: pointer;" onclick="app.viewProfile('${this.escapeHtml(p.author_username)}')">@${this.escapeHtml(p.author_username)}</strong>
            </div>
            <div style="display: flex; gap: 0.45rem; align-items: center;">
              <button class="btn btn-secondary btn-sm ${p.is_liked ? 'active' : ''}" onclick="app.toggleLike('pitch', ${p.id}, this)">
                <span>${p.is_liked ? '♥︎' : '♡'}</span> <span>${p.likes_count || 0}</span>
              </button>
              <button class="btn btn-secondary btn-sm" onclick="app.viewPitchDetail(${p.id})">❝ ${p.comments_count || 0}</button>
              <button class="btn btn-outline-pink btn-sm" onclick="app.viewPitchDetail(${p.id})">Read Pitch ▣</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  async openCreatePitchModal() {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    const modal = document.getElementById('modal-create-pitch');
    const form = modal.querySelector('form');
    if (form) form.reset();

    this.pitchCast = [];
    this.selectedPitchActorId = null;
    this.cancelPitchAddActorBox();
    this.renderPitchCastBuilder();

    await this.loadActors();
    modal.showModal();
  }

  renderPitchCastBuilder() {
    const listEl = document.getElementById('pitch-cast-builder-list');
    const countBadge = document.getElementById('pitch-cast-count-badge');
    const addBtn = document.getElementById('pitch-add-actor-btn');
    if (!listEl) return;

    const count = this.pitchCast.length;
    if (countBadge) countBadge.innerText = `${count} / 10 Actors`;

    if (addBtn) {
      if (count >= 10) {
        addBtn.disabled = true;
        addBtn.innerText = 'Max 10 Actors Reached';
      } else {
        addBtn.disabled = false;
        addBtn.innerText = '+ Add Actor';
      }
    }

    if (count === 0) {
      listEl.innerHTML = `<p style="font-size: 0.84rem; color: var(--text-dim); font-style: italic;">No actors added yet. Click "Add Actor" below to cast your rom-com!</p>`;
      return;
    }

    listEl.innerHTML = this.pitchCast.map((member, idx) => {
      const photo = this.getActorPhotoUrl(member);
      return `
        <div class="cast-member-chip">
          <div style="display: flex; align-items: center; gap: 0.7rem;">
            <img src="${this.escapeHtml(photo)}" style="width: 40px; height: 40px; border-radius: 50%; object-fit: cover;">
            <div>
              <div style="font-weight: 700; font-size: 0.9rem; color: var(--text-heading);">
                ${this.escapeHtml(member.actor_name)}
                ${member.is_custom ? `<span class="trope-tag" style="margin-left: 0.35rem; font-size: 0.65rem;">✦ Custom Star</span>` : ''}
              </div>
              <div style="font-size: 0.78rem; color: var(--text-muted);">
                ${this.escapeHtml(member.role_type || 'Cast')}${member.role_name ? ` • as "${this.escapeHtml(member.role_name)}"` : ''}
              </div>
            </div>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" onclick="app.removePitchCastMember(${idx})">✕ Remove</button>
        </div>
      `;
    }).join('');
  }

  openPitchAddActorBox() {
    if (this.pitchCast.length >= 10) {
      alert('You can add up to 10 actors in a pitch.');
      return;
    }
    this.selectedPitchActorId = null;
    const box = document.getElementById('pitch-add-actor-box');
    const addBtn = document.getElementById('pitch-add-actor-btn');
    const nameInput = document.getElementById('pitch-actor-name-input');
    const roleInput = document.getElementById('pitch-actor-role-input');
    const typeSelect = document.getElementById('pitch-actor-type-select');
    const customPhoto = document.getElementById('pitch-actor-custom-photo');
    const suggestions = document.getElementById('pitch-actor-suggestions');
    const photoPrompt = document.getElementById('pitch-unfamiliar-actor-photo-prompt');

    if (nameInput) nameInput.value = '';
    if (roleInput) roleInput.value = '';
    if (customPhoto) customPhoto.value = '';
    if (typeSelect) {
      typeSelect.value = this.pitchCast.length === 0 ? 'Lead' : (this.pitchCast.length === 1 ? 'Love Interest' : 'Supporting');
    }
    if (suggestions) suggestions.style.display = 'none';
    if (photoPrompt) photoPrompt.style.display = 'none';
    if (box) box.style.display = 'block';
    if (addBtn) addBtn.style.display = 'none';
    if (nameInput) nameInput.focus();
  }

  cancelPitchAddActorBox() {
    this.selectedPitchActorId = null;
    const box = document.getElementById('pitch-add-actor-box');
    const addBtn = document.getElementById('pitch-add-actor-btn');
    const suggestions = document.getElementById('pitch-actor-suggestions');
    const photoPrompt = document.getElementById('pitch-unfamiliar-actor-photo-prompt');
    if (box) box.style.display = 'none';
    if (addBtn) addBtn.style.display = 'inline-flex';
    if (suggestions) suggestions.style.display = 'none';
    if (photoPrompt) photoPrompt.style.display = 'none';
  }

  onPitchActorNameInput() {
    const nameInput = document.getElementById('pitch-actor-name-input');
    const suggestionsEl = document.getElementById('pitch-actor-suggestions');
    const photoPrompt = document.getElementById('pitch-unfamiliar-actor-photo-prompt');
    const labelEl = document.getElementById('pitch-unfamiliar-name-label');
    if (!nameInput || !suggestionsEl || !photoPrompt) return;

    const val = nameInput.value.trim();
    if (!val) {
      this.selectedPitchActorId = null;
      suggestionsEl.style.display = 'none';
      photoPrompt.style.display = 'none';
      return;
    }

    const q = val.toLowerCase();
    const exactMatch = this.actors.find(a => a.name.toLowerCase() === q);
    if (exactMatch) {
      this.selectedPitchActorId = exactMatch.id;
      photoPrompt.style.display = 'none';
      suggestionsEl.style.display = 'none';
      return;
    }

    this.selectedPitchActorId = null;
    const matches = this.actors.filter(a => a.name.toLowerCase().includes(q)).slice(0, 6);
    if (matches.length > 0) {
      suggestionsEl.innerHTML = matches.map(a => {
        const photo = this.getActorPhotoUrl(a);
        return `
          <div class="actor-suggestion-item" onclick="app.selectCatalogActorForPitch(${a.id})">
            <img src="${this.escapeHtml(photo)}" style="width: 26px; height: 26px; border-radius: 50%; object-fit: cover;">
            <span><strong>${this.escapeHtml(a.name)}</strong></span>
          </div>
        `;
      }).join('');
      suggestionsEl.style.display = 'block';
    } else {
      suggestionsEl.style.display = 'none';
    }

    // Prompt user to add a photo for unfamiliar actors not matching catalog
    if (labelEl) labelEl.innerText = val;
    photoPrompt.style.display = 'block';
  }

  selectCatalogActorForPitch(actorId) {
    const actor = this.actors.find(a => a.id === actorId);
    if (!actor) return;
    this.selectedPitchActorId = actor.id;
    const nameInput = document.getElementById('pitch-actor-name-input');
    const suggestionsEl = document.getElementById('pitch-actor-suggestions');
    const photoPrompt = document.getElementById('pitch-unfamiliar-actor-photo-prompt');
    if (nameInput) nameInput.value = actor.name;
    if (suggestionsEl) suggestionsEl.style.display = 'none';
    if (photoPrompt) photoPrompt.style.display = 'none';
  }

  confirmPitchActor() {
    if (this.pitchCast.length >= 10) {
      alert('You can add up to 10 actors in a pitch.');
      return;
    }
    const nameInput = document.getElementById('pitch-actor-name-input');
    const roleInput = document.getElementById('pitch-actor-role-input');
    const typeSelect = document.getElementById('pitch-actor-type-select');
    const customPhotoInput = document.getElementById('pitch-actor-custom-photo');

    const rawName = (nameInput ? nameInput.value : '').trim();
    if (!rawName) {
      alert('Please enter an actor name.');
      return;
    }

    let catalogActor = null;
    if (this.selectedPitchActorId) {
      catalogActor = this.actors.find(a => a.id === this.selectedPitchActorId) || null;
    }
    if (!catalogActor) {
      catalogActor = this.actors.find(a => a.name.toLowerCase() === rawName.toLowerCase()) || null;
    }

    const roleName = (roleInput ? roleInput.value : '').trim();
    const roleType = (typeSelect ? typeSelect.value : 'Cast') || 'Cast';

    if (catalogActor) {
      this.pitchCast.push({
        actor_id: catalogActor.id,
        actor_name: catalogActor.name,
        photo_url: catalogActor.photo_url || '',
        role_name: roleName || roleType,
        role_type: roleType,
        is_custom: false
      });
    } else {
      const customPhoto = (customPhotoInput ? customPhotoInput.value : '').trim();
      this.pitchCast.push({
        actor_id: null,
        actor_name: rawName,
        photo_url: customPhoto,
        role_name: roleName || roleType,
        role_type: roleType,
        is_custom: true
      });
    }

    this.cancelPitchAddActorBox();
    this.renderPitchCastBuilder();
  }

  removePitchCastMember(idx) {
    this.pitchCast.splice(idx, 1);
    this.renderPitchCastBuilder();
  }

  async submitCustomPitch(e) {
    e.preventDefault();
    const title = document.getElementById('pitch-title').value.trim();
    const tagline = document.getElementById('pitch-tagline').value.trim();
    const format = document.getElementById('pitch-format').value;
    const setting = document.getElementById('pitch-setting').value.trim();
    const tropes = document.getElementById('pitch-tropes').value.trim();
    const soundtrack_vibe = document.getElementById('pitch-soundtrack').value.trim();
    const banner_url = document.getElementById('pitch-banner').value.trim();
    const synopsis = document.getElementById('pitch-synopsis').value.trim();

    try {
      await this.request('/pitches', {
        method: 'POST',
        body: {
          title, tagline, format, setting, tropes, soundtrack_vibe, banner_url, synopsis,
          cast: this.pitchCast
        }
      });
      this.closeModal('modal-create-pitch');
      this.showToast('Your dream rom-com pitch is live! ▣♥︎');
      this.loadPitches('newest');
    } catch (err) {
      alert(err.message);
    }
  }

  async viewPitchDetail(pitchId) {
    try {
      const res = await this.request(`/pitches/${pitchId}`);
      const p = res.pitch;

      const castMembers = (p.cast_members && p.cast_members.length > 0) ? p.cast_members : [];
      const extraCast = castMembers.slice(2);

      const extraCastHtml = extraCast.map(s => {
        const photo = this.getActorPhotoUrl(s);
        const clickable = s.actor_id ? `style="cursor:pointer;" onclick="app.showActorDetail(${s.actor_id})"` : '';
        return `
          <div ${clickable} style="display: flex; align-items: center; gap: 0.6rem; background: var(--bg-surface-subtle); padding: 0.45rem 0.75rem; border-radius: var(--radius-sm); border: 1px solid var(--border-subtle);">
            <img src="${this.escapeHtml(photo)}" style="width: 36px; height: 36px; border-radius: 50%; object-fit: cover;">
            <div>
              <div style="font-weight: 700; font-size: 0.85rem; color: var(--text-heading);">${this.escapeHtml(s.actor_name)}</div>
              <div style="font-size: 0.75rem; color: var(--pink-soft);">${this.escapeHtml(s.role_type ? `${s.role_type}: ` : '')}${this.escapeHtml(s.role_name || 'Cast')}</div>
            </div>
          </div>
        `;
      }).join('');

      const isPitchAuthor = this.currentUser && this.currentUser.id === p.author_id;
      if (isPitchAuthor) {
        this.registerEditableItem('pitch', p.id, { title: p.title, tagline: p.tagline || '', content: p.synopsis });
      }

      const commentsHtml = (p.comments || []).map(c => {
        const isCAuthor = this.currentUser && this.currentUser.id === c.author_id;
        const canDel = this.currentUser && (isCAuthor || this.currentUser.role === 'admin' || this.currentUser.role === 'moderator');
        if (isCAuthor) {
          this.registerEditableItem('pitch_comment', c.id, { content: c.content, parentId: p.id });
        }
        return `
          <div style="background: var(--bg-surface-subtle); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 0.75rem; margin-top: 0.5rem;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.25rem;">
              <strong style="color: var(--pink-soft); font-size: 0.85rem; cursor: pointer;" onclick="app.viewProfile('${this.escapeHtml(c.author_username)}')">@${this.escapeHtml(c.author_username)}</strong>
              <div style="display: flex; align-items: center; gap: 0.5rem;">
                ${this.renderEditedTagHtml(c)}
                <span style="font-size: 0.72rem; color: var(--text-dim);">${c.created_at ? new Date(c.created_at).toLocaleDateString() : ''}</span>
                ${isCAuthor ? `<button class="btn btn-secondary btn-sm" style="padding:0.15rem 0.4rem; font-size:0.7rem;" title="Edit comment" onclick="app.openEditContentModal('pitch_comment', ${c.id})">✎</button>` : ''}
                ${canDel ? `<button class="btn btn-secondary btn-sm" style="padding:0.15rem 0.4rem; font-size:0.7rem;" title="Delete comment" onclick="app.deletePitchComment(${c.id}, ${p.id})">✕</button>` : ''}
              </div>
            </div>
            <p style="font-size: 0.85rem; color: var(--text-main);">${this.formatRichText(c.content)}</p>
          </div>
        `;
      }).join('') || `<p style="color: var(--text-dim); font-size: 0.85rem;">No feedback comments yet. Share your thoughts!</p>`;

      const l1Click = castMembers[0] && castMembers[0].actor_id ? `style="text-align:center; cursor:pointer;" onclick="app.showActorDetail(${castMembers[0].actor_id})"` : `style="text-align:center;"`;
      const l2Click = castMembers[1] && castMembers[1].actor_id ? `style="text-align:center; cursor:pointer;" onclick="app.showActorDetail(${castMembers[1].actor_id})"` : `style="text-align:center;"`;

      const detailContent = `
        <div style="margin-bottom: 1.5rem;">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
            <span style="font-size: 0.78rem; color: var(--blue-primary); font-weight: 800; text-transform: uppercase;">Format: ${this.escapeHtml(p.format)}</span>
            ${isPitchAuthor ? `<button class="btn btn-secondary btn-sm" onclick="app.openEditContentModal('pitch', ${p.id})">✎ Edit Pitch</button>` : ''}
          </div>
          <h2 style="font-size: 1.8rem; font-weight: 800; color: var(--text-heading); margin-bottom: 0.25rem; display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">${this.escapeHtml(p.title)} ${this.renderEditedTagHtml(p)}</h2>
          ${p.tagline ? `<div style="font-style: italic; color: var(--pink-soft); font-size: 1rem; margin-bottom: 1rem;">"${this.formatRichText(p.tagline)}"</div>` : ''}

          <!-- Leads comparison -->
          <div style="display: flex; align-items: center; justify-content: space-around; background: rgba(244, 114, 182, 0.08); border: 1px solid var(--border-pink); border-radius: var(--radius-md); padding: 1.25rem; margin-bottom: 1.25rem;">
            <div ${l1Click}>
              <img src="${this.escapeHtml(p.lead1_photo || this.getActorPhotoUrl({ gender: p.lead1_gender }))}" style="width: 80px; height: 80px; border-radius: 50%; object-fit: cover; margin-bottom: 0.4rem;">
              <div style="font-weight: 800; color: var(--text-heading);">${this.escapeHtml(p.lead1_name || 'Lead 1')}</div>
              <div style="font-size: 0.8rem; color: var(--text-dim); font-style: italic;">As "${this.escapeHtml(p.lead1_role_name || 'Lead')}"</div>
            </div>

            <div style="font-size: 2.2rem; color: var(--pink-primary); animation: pulseHeart 2s infinite ease-in-out;">♥︎</div>

            <div ${l2Click}>
              <img src="${this.escapeHtml(p.lead2_photo || this.getActorPhotoUrl({ gender: p.lead2_gender }))}" style="width: 80px; height: 80px; border-radius: 50%; object-fit: cover; margin-bottom: 0.4rem;">
              <div style="font-weight: 800; color: var(--text-heading);">${this.escapeHtml(p.lead2_name || 'Lead 2')}</div>
              <div style="font-size: 0.8rem; color: var(--text-dim); font-style: italic;">As "${this.escapeHtml(p.lead2_role_name || 'Love Interest')}"</div>
            </div>
          </div>

          ${extraCastHtml ? `
            <div style="margin-bottom: 1.25rem;">
              <h4 style="font-size: 0.95rem; color: var(--pink-soft); margin-bottom: 0.5rem;">Full Supporting Cast (${castMembers.length} Total Cast)</h4>
              <div style="display: flex; flex-wrap: wrap; gap: 0.5rem;">${extraCastHtml}</div>
            </div>
          ` : ''}

          <div style="margin-bottom: 1rem; font-size: 0.88rem; color: var(--text-muted); display: grid; grid-template-columns: 1fr 1fr; gap: 0.75rem;">
            <div><strong>Setting:</strong> <span style="color: var(--text-heading);">${this.escapeHtml(p.setting || 'Not specified')}</span></div>
            <div><strong>Soundtrack Vibe:</strong> <span style="color: var(--text-heading);">${this.escapeHtml(p.soundtrack_vibe || 'Not specified')}</span></div>
          </div>

          <h4 style="font-size: 1rem; color: var(--pink-soft); margin-bottom: 0.5rem;">The Rom-Com Synopsis</h4>
          <p style="font-size: 0.92rem; line-height: 1.65; color: var(--text-main); margin-bottom: 1.5rem; white-space: pre-line;">${this.formatRichText(p.synopsis)}</p>

          <hr style="border: none; border-top: 1px solid var(--border-subtle); margin: 1.5rem 0;">

          <!-- Comments on pitch -->
          <h4 style="font-size: 1.05rem; color: var(--text-heading); margin-bottom: 0.75rem;">Pitch Feedback & Greenlight Discussions (${(p.comments || []).length})</h4>
          <div id="pitch-feedback-list">${commentsHtml}</div>

          <div style="display: flex; gap: 0.5rem; margin-top: 1rem;">
            <input type="text" id="pitch-feedback-input" data-mentions="true" class="form-control" placeholder="Comment or @tag a friend about this pitch...">
            <button class="btn btn-primary btn-sm" onclick="app.submitPitchComment(${p.id})">Send Feedback ✉︎</button>
          </div>
        </div>
      `;

      const modal = document.getElementById('modal-media-detail');
      document.getElementById('media-detail-title').innerText = `Pitch: ${p.title}`;
      document.getElementById('media-detail-body').innerHTML = detailContent;
      modal.showModal();
    } catch (err) {
      alert(err.message);
    }
  }

  async submitPitchComment(pitchId) {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    const input = document.getElementById('pitch-feedback-input');
    const content = input.value.trim();
    if (!content) return;

    try {
      await this.request(`/pitches/${pitchId}/comments`, {
        method: 'POST',
        body: { content }
      });
      input.value = '';
      this.showToast('Feedback sent! ♥︎');
      this.viewPitchDetail(pitchId);
      this.loadPitches(this.pitchesSort);
    } catch (err) {
      alert(err.message);
    }
  }

  async deletePitchComment(commentId, pitchId) {
    if (!confirm('Delete this pitch comment?')) return;
    try {
      await this.request(`/pitch_comments/${commentId}`, { method: 'DELETE' });
      this.showToast('Comment removed.');
      this.viewPitchDetail(pitchId);
      this.loadPitches(this.pitchesSort);
    } catch (err) {
      alert(err.message);
    }
  }

  async deletePitch(pitchId) {
    if (!confirm('Are you sure you want to delete this romantic pitch?')) return;
    try {
      await this.request(`/pitches/${pitchId}`, { method: 'DELETE' });
      this.showToast('Pitch removed.');
      this.loadPitches(this.pitchesSort);
    } catch (err) {
      alert(err.message);
    }
  }

  // ==========================================
  // VIEW 5: MESSAGES (DMs & Group Chats)
  // ==========================================
  async loadConversations() {
    if (!this.currentUser) {
      document.getElementById('convos-list-container').innerHTML = `
        <li style="padding: 2rem; text-align: center; color: var(--text-dim);">
          <p style="margin-bottom: 0.75rem;">Log in to access your direct messages and group chats!</p>
          <button class="btn btn-primary btn-sm" onclick="app.openAuthModal('login')">Log In ♥︎</button>
        </li>
      `;
      return;
    }

    try {
      const res = await this.request('/conversations');
      this.conversations = res.conversations || [];
      const listEl = document.getElementById('convos-list-container');

      if (this.conversations.length === 0) {
        listEl.innerHTML = `<li style="padding: 2rem; text-align: center; color: var(--text-dim); font-size: 0.85rem;">No active chats yet. Start a 1-on-1 DM or group chat above! ✉︎</li>`;
        return;
      }

      listEl.innerHTML = this.conversations.map(c => {
        const title = c.is_group ? c.title : (c.other_user ? (c.other_user.display_name || c.other_user.username) : 'Direct Message');
        const avatar = c.is_group
          ? 'https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=150&q=80'
          : (c.other_user ? (c.other_user.avatar_url || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=150&q=80') : '');

        const isActive = this.activeConvoId === c.id;

        return `
          <li class="convo-item ${isActive ? 'active' : ''}" onclick="app.selectConversation(${c.id})">
            <img src="${this.escapeHtml(avatar)}" style="width: 40px; height: 40px; border-radius: 50%; object-fit: cover;">
            <div style="flex: 1; overflow: hidden;">
              <div style="font-weight: 700; font-size: 0.88rem; color: var(--text-heading); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                ${c.is_group ? '◉ ' : ''}${this.escapeHtml(title)}
              </div>
              <div style="font-size: 0.75rem; color: var(--text-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                ${this.escapeHtml(c.last_message || 'No messages yet')}
              </div>
            </div>
          </li>
        `;
      }).join('');

      // Auto select first conversation if none selected
      if (!this.activeConvoId && this.conversations.length > 0) {
        this.selectConversation(this.conversations[0].id);
      }
    } catch (err) {
      console.error(err);
    }
  }

  async selectConversation(convoId) {
    this.activeConvoId = convoId;
    document.querySelectorAll('.convo-item').forEach(el => el.classList.remove('active'));

    const convo = this.conversations.find(c => c.id === convoId);
    if (convo) {
      const title = convo.is_group ? convo.title : (convo.other_user ? (convo.other_user.display_name || convo.other_user.username) : 'Direct Message');
      document.getElementById('chat-active-title').innerText = title;
      document.getElementById('chat-active-subtitle').innerText = convo.is_group ? `${convo.members.length} members in room` : `@${convo.other_user ? convo.other_user.username : ''}`;
      document.getElementById('chat-send-form').style.display = 'flex';
    }

    await this.fetchMessages(convoId);

    // Set polling for real-time live messages
    if (this.chatPollInterval) clearInterval(this.chatPollInterval);
    this.chatPollInterval = setInterval(() => {
      if (this.currentView === 'messages' && this.activeConvoId) {
        this.fetchMessages(this.activeConvoId, true);
      }
    }, 3000);
  }

  async fetchMessages(convoId, isPoll = false) {
    const container = document.getElementById('chat-messages-container');
    try {
      const res = await this.request(`/conversations/${convoId}/messages`);
      const messages = res.messages || [];

      if (messages.length === 0) {
        container.innerHTML = `<div style="text-align: center; color: var(--text-dim); padding: 3rem;">No messages here yet. Say hi and start the conversation! ❝♥︎</div>`;
        return;
      }

      const prevCount = container.children.length;
      container.innerHTML = messages.map(m => {
        const isSelf = this.currentUser && m.sender_id === this.currentUser.id;
        const avatar = m.sender_avatar || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=100&q=80';
        return `
          <div class="chat-bubble-wrapper ${isSelf ? 'outgoing' : 'incoming'}">
            ${!isSelf ? `<img src="${this.escapeHtml(avatar)}" style="width: 30px; height: 30px; border-radius: 50%; object-fit: cover;">` : ''}
            <div>
              ${!isSelf ? `<div style="font-size: 0.72rem; color: var(--pink-soft); margin-bottom: 0.15rem; font-weight: 700;">@${this.escapeHtml(m.sender_username)}</div>` : ''}
              <div class="chat-bubble ${isSelf ? 'outgoing' : 'incoming'}">
                ${this.escapeHtml(m.content)}
              </div>
              <div class="chat-time">${m.created_at ? new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</div>
            </div>
          </div>
        `;
      }).join('');

      if (!isPoll || messages.length !== prevCount) {
        container.scrollTop = container.scrollHeight;
      }
    } catch (err) {
      if (!isPoll) {
        container.innerHTML = `<p style="color: var(--text-danger);">Failed to load messages: ${err.message}</p>`;
      }
    }
  }

  async sendChatMessage(e) {
    e.preventDefault();
    if (!this.activeConvoId || !this.currentUser) return;
    const input = document.getElementById('chat-message-input');
    const content = input.value.trim();
    if (!content) return;

    try {
      input.value = '';
      await this.request(`/conversations/${this.activeConvoId}/messages`, {
        method: 'POST',
        body: { content }
      });
      await this.fetchMessages(this.activeConvoId);
      this.loadConversations();
    } catch (err) {
      alert(err.message);
    }
  }

  async openNewChatModal(isGroup = false) {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    this.isCreatingGroupChat = isGroup;
    const modal = document.getElementById('modal-new-chat');
    const titleGroup = document.getElementById('new-chat-group-title-group');
    const modalTitle = document.getElementById('new-chat-modal-title');
    const usersList = document.getElementById('new-chat-users-list');

    modalTitle.innerText = isGroup ? '◉ Create Rom-Com Group Chat' : '✉︎ New Direct Message';
    titleGroup.style.display = isGroup ? 'block' : 'none';

    try {
      const res = await this.request('/users');
      const allUsers = (res.users || []).filter(u => u.id !== this.currentUser.id);

      usersList.innerHTML = allUsers.map(u => `
        <label style="display: flex; align-items: center; gap: 0.75rem; padding: 0.4rem; cursor: pointer; border-radius: 4px; transition: background 0.2s;">
          <input type="${isGroup ? 'checkbox' : 'radio'}" name="new-chat-member" value="${u.id}">
          <img src="${this.escapeHtml(u.avatar_url || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=100&q=80')}" style="width: 26px; height: 26px; border-radius: 50%; object-fit: cover;">
          <span style="font-size: 0.85rem; color: var(--text-main);">${this.escapeHtml(u.display_name || u.username)} (@${this.escapeHtml(u.username)})</span>
        </label>
      `).join('');

      modal.showModal();
    } catch (err) {
      alert(err.message);
    }
  }

  async submitCreateChat(e) {
    e.preventDefault();
    const isGroup = this.isCreatingGroupChat;
    const title = document.getElementById('new-chat-group-title').value.trim();
    const initial_message = document.getElementById('new-chat-initial-message').value.trim();

    const selectedInputs = document.querySelectorAll('input[name="new-chat-member"]:checked');
    const member_ids = Array.from(selectedInputs).map(x => Number(x.value));

    if (member_ids.length === 0) {
      alert('Please select at least one recipient.');
      return;
    }
    if (isGroup && !title) {
      alert('Please enter a group chat name.');
      return;
    }

    try {
      const res = await this.request('/conversations', {
        method: 'POST',
        body: {
          is_group: isGroup ? 1 : 0,
          title: isGroup ? title : '',
          member_ids,
          initial_message
        }
      });
      this.closeModal('modal-new-chat');
      this.showToast('Chat opened! ✉︎');
      this.activeConvoId = res.conversation_id;
      this.navigate('messages');
    } catch (err) {
      alert(err.message);
    }
  }

  // ==========================================
  // VIEW 6: USER PROFILE & WATCHLIST
  // ==========================================
  async viewProfile(username) {
    this.viewingUsername = username;
    this.navigate('profile', false);
    window.location.hash = `profile/${username}`;

    const container = document.getElementById('profile-container');
    container.innerHTML = `<p style="color: var(--text-dim); padding: 3rem; text-align: center;">Loading profile...</p>`;

    try {
      const res = await this.request(`/users/${encodeURIComponent(username)}`);
      const u = res.user;

      const isOwnProfile = this.currentUser && this.currentUser.id === u.id;
      const banner = u.banner_url || 'https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=1200&q=80';
      const avatar = u.avatar_url || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=250&q=80';

      const roleBadge = u.role === 'admin'
        ? `<span class="role-badge admin">♔ Administrator</span>`
        : u.role === 'moderator'
        ? `<span class="role-badge moderator">♜ Moderator</span>`
        : `<span class="role-badge user">♥︎ Enthusiast</span>`;

      // Actions bar
      let actionsHtml = '';
      if (isOwnProfile) {
        actionsHtml = `
          <button class="btn btn-secondary btn-sm" onclick="app.openEditProfileModal()">✎ Edit Profile</button>
          <button class="btn btn-outline-pink btn-sm" onclick="app.openSettingsModal('music')">♫ Page Music</button>
        `;
      } else if (this.currentUser) {
        actionsHtml = `
          <button class="btn ${u.is_following ? 'btn-secondary' : 'btn-primary'} btn-sm" onclick="app.toggleFollow(${u.id}, this)">
            ${u.is_following ? '✓ Following' : '+ Follow ♥︎'}
          </button>
          <button class="btn btn-secondary btn-sm" onclick="app.startDirectMessageWithUser(${u.id})">❝ Message</button>
          <button class="btn ${u.is_blocked ? 'btn-danger' : 'btn-secondary'} btn-sm" onclick="app.toggleBlock(${u.id}, this)">
            ${u.is_blocked ? '⊘ Unblock' : 'Block User'}
          </button>
        `;
      }

      const bioBgStyle = u.bio_bg_color
        ? `background-color: ${this.escapeHtml(u.bio_bg_color)}; color: ${this.getContrastTextColor(u.bio_bg_color)};`
        : '';

      const zodiacHtml = u.zodiac_sign
        ? `<span class="badge-pill" style="background: rgba(255,255,255,0.16); border: 1px solid rgba(255,255,255,0.28); color: #fff; font-size: 0.72rem; padding: 0.18rem 0.6rem;">☆ ${this.escapeHtml(u.zodiac_sign)}</span>`
        : '';

      const safeUserAttr = this.escapeHtml(u.username).replace(/'/g, "\\'");
      const activePlaylist = u.active_music_playlist || null;
      const connectedApps = u.connected_music_apps || [];
      const providerLabels = { spotify: 'Spotify', apple_music: 'Apple Music', youtube_music: 'YouTube Music' };
      const connectedNames = connectedApps.map(a => providerLabels[a.provider] || a.provider).join(' • ');

      const profileMusicHtml = activePlaylist ? `
        <div class="profile-music-bar">
          <span style="color: var(--pink-primary); font-weight: 800;">♫ ${this.escapeHtml(providerLabels[activePlaylist.provider] || activePlaylist.provider)}</span>
          <span style="font-weight: 700;">${this.escapeHtml(activePlaylist.title)}</span>
          <button type="button" class="btn btn-primary btn-sm" style="padding: 0.16rem 0.55rem; font-size: 0.72rem;" onclick="app.playUserPageMusic('${safeUserAttr}')">▶︎ Play</button>
          <button type="button" class="btn btn-secondary btn-sm" style="padding: 0.16rem 0.5rem; font-size: 0.72rem;" onclick="app.closeBackgroundMusicDock()">❚❚ Stop</button>
          ${isOwnProfile ? `<button type="button" class="btn btn-secondary btn-sm" style="padding: 0.16rem 0.5rem; font-size: 0.72rem;" onclick="app.openSettingsModal('music')">Change</button>` : ''}
        </div>
      ` : (isOwnProfile ? `
        <div class="profile-music-bar" style="opacity: 0.88;">
          <span>♫ ${connectedNames ? `Linked: ${this.escapeHtml(connectedNames)} —` : 'No page soundtrack set —'}</span>
          <button type="button" class="btn btn-outline-pink btn-sm" style="padding: 0.15rem 0.55rem; font-size: 0.72rem;" onclick="app.openSettingsModal('music')">+ Link Music &amp; Choose Playlist</button>
        </div>
      ` : '');

      this._lastProfileMusicPayload = activePlaylist ? {
        username: u.username,
        display_name: u.display_name || u.username,
        autoplay: u.music_autoplay !== false,
        playlist: activePlaylist
      } : null;

      container.innerHTML = `
        <div class="profile-hero-card">
          <div class="profile-banner-container">
            <div class="profile-banner-bg-clip">
              <img src="${this.escapeHtml(banner)}" class="profile-banner-img" alt="Banner">
              <div class="profile-banner-scrim"></div>
            </div>
            <div class="profile-banner-foreground">
              <div style="flex-shrink: 0;">
                <img src="${this.escapeHtml(avatar)}" class="profile-avatar-large" alt="Avatar">
              </div>
              <div class="profile-banner-info">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 0.75rem;">
                  <div>
                    <div style="display: flex; align-items: center; gap: 0.55rem; flex-wrap: wrap;">
                      <h1 style="font-size: 1.7rem; font-weight: 800; color: #fff; text-shadow: 0 2px 10px rgba(0,0,0,0.6);">${this.escapeHtml(u.display_name || u.username)}</h1>
                      ${roleBadge}
                      ${zodiacHtml}
                    </div>
                    <span style="font-size: 0.84rem; color: rgba(255,255,255,0.85); text-shadow: 0 1px 4px rgba(0,0,0,0.6);">@${this.escapeHtml(u.username)} • Joined ${u.created_at ? new Date(u.created_at).toLocaleDateString() : ''}</span>
                  </div>
                  <div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">${actionsHtml}</div>
                </div>

                <div class="profile-banner-stats">
                  <button type="button" class="profile-banner-stat-btn" onclick="app.openFollowListModal('${safeUserAttr}', 'followers')">
                    <span class="profile-stat-num" id="profile-followers-count">${u.followers_count || 0}</span>
                    <span class="profile-stat-label">Followers</span>
                  </button>
                  <button type="button" class="profile-banner-stat-btn" onclick="app.openFollowListModal('${safeUserAttr}', 'following')">
                    <span class="profile-stat-num">${u.following_count || 0}</span>
                    <span class="profile-stat-label">Following</span>
                  </button>
                  <button type="button" class="profile-banner-stat-btn" onclick="app.openProfileWatchedModal('${safeUserAttr}', 'rated', '★︎ Rated Movies & TV Shows')">
                    <span class="profile-stat-num">${u.ratings_count || 0}</span>
                    <span class="profile-stat-label">Rated</span>
                  </button>
                  <div class="tbw-hover-wrap">
                    <button type="button" class="profile-banner-stat-btn" onclick="app.openProfileWatchedModal('${safeUserAttr}', 'all', '≡ Watched Lists')">
                      <span class="profile-stat-num">${u.watched_total_count || 0}</span>
                      <span class="profile-stat-label">Watched Lists ▾</span>
                    </button>
                    <div class="tbw-hover-menu">
                      <button type="button" class="tbw-hover-item" onclick="app.selectProfileWatchedCategory('${safeUserAttr}', 'watching', '▶︎ Currently Watching')">▶︎ Currently Watching (${u.watching_count || 0})</button>
                      <button type="button" class="tbw-hover-item" onclick="app.selectProfileWatchedCategory('${safeUserAttr}', 'dropped', '✕ Never Finished')">✕ Never Finished (${u.dropped_count || 0})</button>
                      <button type="button" class="tbw-hover-item" onclick="app.selectProfileWatchedCategory('${safeUserAttr}', 'completed', '✓ Completed')">✓ Completed (${u.completed_count || 0})</button>
                      <button type="button" class="tbw-hover-item" onclick="app.selectProfileWatchedCategory('${safeUserAttr}', 'to_be_watched', '♡ To Be Watched')">♡ To Be Watched (${u.tbw_count || 0})</button>
                    </div>
                  </div>
                </div>
                ${profileMusicHtml}
              </div>
            </div>
          </div>

          <div class="profile-bio-connected" style="${bioBgStyle}">
            ${u.bio ? this.formatRichBioHtml(u.bio) : '<span style="opacity: 0.72; font-style: italic;">No bio written yet.</span>'}
          </div>
        </div>

        <!-- Profile Tabs -->
        <div class="profile-tabs-nav">
          <button class="profile-tab-btn active" onclick="app.switchProfileTab('watchlist', this)">≡ Watchlist & Catalog</button>
          <button class="profile-tab-btn" onclick="app.switchProfileTab('lists', this)">≡ Custom Lists</button>
          <button class="profile-tab-btn" onclick="app.switchProfileTab('pitches', this)">✦ Dream Rom-Coms (${u.pitches_count || 0})</button>
        </div>

        <div id="profile-tab-content">
          <!-- Rendered dynamically -->
        </div>
      `;

      if (activePlaylist && u.music_autoplay !== false) {
        this.showBackgroundMusicDock(u.display_name || u.username, u.username, activePlaylist, true);
      }
      this.switchProfileTab('watchlist');
    } catch (err) {
      container.innerHTML = `<p style="color: var(--text-danger);">Failed to load user profile: ${err.message}</p>`;
    }
  }

  async switchProfileTab(tab, btnEl) {
    this.profileTab = tab;
    document.querySelectorAll('.profile-tab-btn').forEach(el => el.classList.remove('active'));
    if (btnEl) btnEl.classList.add('active');

    const container = document.getElementById('profile-tab-content');
    container.innerHTML = `<p style="color: var(--text-dim); padding: 2rem;">Loading...</p>`;

    if (tab === 'watchlist') {
      await this.loadProfileWatchlist();
    } else if (tab === 'lists') {
      await this.loadProfileLists();
    } else if (tab === 'pitches') {
      await this.loadProfilePitches();
    }
  }

  // ==========================================
  // Spotify-Style Custom Lists / Playlists
  // ==========================================
  async loadProfileLists() {
    const container = document.getElementById('profile-tab-content');
    const isOwnProfile = this.currentUser && this.currentUser.username === this.viewingUsername;
    try {
      const res = await this.request(`/users/${encodeURIComponent(this.viewingUsername)}/lists`);
      const lists = res.lists || [];

      const headerBar = `
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1.25rem; flex-wrap: wrap; gap: 0.75rem;">
          <div>
            <h3 style="font-size: 1.15rem; font-weight: 800; color: var(--text-heading);">≡ Custom Rom-Com Lists</h3>
            <p style="font-size: 0.82rem; color: var(--text-dim);">Curated movie & TV playlists (${isOwnProfile ? 'public or private' : 'public lists'})</p>
          </div>
          ${isOwnProfile ? `<button class="btn btn-primary btn-sm" onclick="app.openListFormModal()">+ Create New List</button>` : ''}
        </div>
      `;

      if (lists.length === 0) {
        container.innerHTML = headerBar + `
          <div class="glass-card" style="text-align: center; padding: 3rem; color: var(--text-dim);">
            ${isOwnProfile ? 'No custom playlists yet. Create your first curated rom-com list!' : 'No public custom lists shared yet.'}
          </div>
        `;
        return;
      }

      const cardsHtml = lists.map(l => {
        let coverHtml = '';
        if (l.cover_url) {
          coverHtml = `<img src="${this.escapeHtml(l.cover_url)}" style="width:100%; height:100%; object-fit:cover;">`;
        } else if (l.preview_posters && l.preview_posters.length > 0) {
          const imgs = [];
          for (let i = 0; i < 4; i++) {
            imgs.push(`<img src="${this.escapeHtml(l.preview_posters[i % l.preview_posters.length])}">`);
          }
          coverHtml = `<div class="playlist-cover-collage">${imgs.join('')}</div>`;
        } else {
          coverHtml = `<div style="width:100%; height:100%; display:flex; align-items:center; justify-content:center; font-size:2.5rem; background: var(--grad-glow);">≡▣</div>`;
        }

        return `
          <div class="playlist-card" onclick="app.openListDetailModal(${l.id})">
            <div class="playlist-cover-box">
              ${coverHtml}
              <span class="playlist-privacy-badge">${l.is_public ? '◉ Public' : '⚿ Private'}</span>
            </div>
            <div style="padding: 1rem; display: flex; flex-direction: column; gap: 0.35rem; flex: 1;">
              <h4 style="font-size: 1rem; font-weight: 800; color: var(--text-heading);">${this.escapeHtml(l.title)}</h4>
              <p style="font-size: 0.8rem; color: var(--text-muted); line-height: 1.4; flex: 1;">${this.escapeHtml((l.description || 'Curated rom-com collection').slice(0, 90))}</p>
              <div style="font-size: 0.76rem; color: var(--pink-soft); font-weight: 700; margin-top: 0.35rem;">
                ${l.items_count || 0} title${l.items_count === 1 ? '' : 's'}
              </div>
            </div>
          </div>
        `;
      }).join('');

      container.innerHTML = headerBar + `<div class="playlists-grid">${cardsHtml}</div>`;
    } catch (err) {
      container.innerHTML = `<p style="color: var(--text-danger);">Failed to load lists: ${err.message}</p>`;
    }
  }

  async openListFormModal(listId = null) {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    const modal = document.getElementById('modal-list-form');
    const titleEl = document.getElementById('list-form-modal-title');
    document.getElementById('list-form-id').value = listId || '';

    if (listId) {
      titleEl.innerText = '✎ Edit Custom List';
      try {
        const res = await this.request(`/lists/${listId}`);
        const l = res.list;
        document.getElementById('list-form-title').value = l.title || '';
        document.getElementById('list-form-desc').value = l.description || '';
        document.getElementById('list-form-cover').value = l.cover_url || '';
        document.getElementById('list-form-visibility').value = l.is_public ? '1' : '0';
      } catch (err) {
        return alert(err.message);
      }
    } else {
      titleEl.innerText = '≡ Create Custom List';
      document.getElementById('list-form-title').value = '';
      document.getElementById('list-form-desc').value = '';
      document.getElementById('list-form-cover').value = '';
      document.getElementById('list-form-visibility').value = '1';
    }

    modal.showModal();
  }

  async submitListForm(e) {
    e.preventDefault();
    const listId = document.getElementById('list-form-id').value;
    const payload = {
      title: document.getElementById('list-form-title').value.trim(),
      description: document.getElementById('list-form-desc').value.trim(),
      cover_url: document.getElementById('list-form-cover').value.trim(),
      is_public: Number(document.getElementById('list-form-visibility').value) === 1
    };

    try {
      if (listId) {
        await this.request(`/lists/${listId}`, { method: 'PUT', body: payload });
        this.showToast('Custom list updated! ≡');
        this.closeModal('modal-list-form');
        if (document.getElementById('modal-list-detail').open) {
          this.openListDetailModal(Number(listId));
        }
      } else {
        await this.request('/lists', { method: 'POST', body: payload });
        this.showToast('Custom list created! ≡♥︎');
        this.closeModal('modal-list-form');
      }
      if (this.currentView === 'profile' && this.profileTab === 'lists') {
        await this.loadProfileLists();
      }
    } catch (err) {
      alert(err.message);
    }
  }

  async openListDetailModal(listId) {
    try {
      const res = await this.request(`/lists/${listId}`);
      const l = res.list;
      const isOwner = this.currentUser && this.currentUser.id === l.user_id;

      if (isOwner && (!this.catalogItems || this.catalogItems.length === 0)) {
        const mRes = await this.request('/media?sort=title');
        this.catalogItems = mRes.media || [];
      }

      const items = l.items || [];
      const existingIds = new Set(items.map(i => i.id));
      const availableMedia = (this.catalogItems || []).filter(m => !existingIds.has(m.id));

      const rowsHtml = items.map((m, idx) => `
        <div class="playlist-track-row">
          <span style="width: 24px; color: var(--text-dim); font-weight: 700; font-size: 0.85rem;">${idx + 1}</span>
          <img src="${this.escapeHtml(m.poster_url)}" style="width: 44px; height: 62px; object-fit: cover; border-radius: 6px; cursor: pointer;" onclick="app.showMediaDetail(${m.id})">
          <div style="flex: 1; cursor: pointer;" onclick="app.showMediaDetail(${m.id})">
            <div style="font-weight: 800; color: var(--text-heading); font-size: 0.94rem;">${this.escapeHtml(m.title)}</div>
            <div style="font-size: 0.78rem; color: var(--text-dim);">${m.release_year} • ${m.type === 'tv' ? 'TV Series' : 'Movie'} • ★︎ ${m.avg_score || 'New'}</div>
            ${m.note ? `<div style="font-size: 0.78rem; color: var(--pink-soft); font-style: italic; margin-top: 0.15rem;">"${this.escapeHtml(m.note)}"</div>` : ''}
          </div>
          ${isOwner ? `<button class="btn btn-secondary btn-sm" onclick="app.removeMediaItemFromList(${l.id}, ${m.id})">Remove</button>` : ''}
        </div>
      `).join('') || `<p style="padding: 1.5rem; text-align: center; color: var(--text-dim);">This playlist has no movies or TV shows yet.</p>`;

      const bodyHtml = `
        <div style="display: flex; gap: 1.25rem; align-items: flex-start; margin-bottom: 1.25rem; flex-wrap: wrap;">
          <div style="width: 120px; height: 120px; border-radius: var(--radius-sm); overflow: hidden; background: var(--grad-glow); flex-shrink: 0; border: 1px solid var(--border-subtle);">
            ${l.cover_url
              ? `<img src="${this.escapeHtml(l.cover_url)}" style="width:100%; height:100%; object-fit:cover;">`
              : (items.length > 0 ? `<img src="${this.escapeHtml(items[0].poster_url)}" style="width:100%; height:100%; object-fit:cover;">` : `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-size:2.5rem;">≡</div>`)
            }
          </div>
          <div style="flex: 1; min-width: 220px;">
            <span class="trope-tag">${l.is_public ? '◉ Public Playlist' : '⚿ Private Playlist'}</span>
            <h2 style="font-size: 1.6rem; font-weight: 800; color: var(--text-heading); margin: 0.35rem 0 0.25rem 0;">${this.escapeHtml(l.title)}</h2>
            <p style="font-size: 0.88rem; color: var(--text-muted); margin-bottom: 0.6rem;">${this.escapeHtml(l.description || 'Curated by @' + l.owner_username)}</p>
            <div style="font-size: 0.8rem; color: var(--text-dim);">
              Curated by <strong style="color: var(--pink-soft); cursor: pointer;" onclick="app.closeModal('modal-list-detail'); app.viewProfile('${this.escapeHtml(l.owner_username)}')">@${this.escapeHtml(l.owner_username)}</strong> • ${items.length} titles
            </div>
            ${isOwner ? `
              <div style="display: flex; gap: 0.5rem; margin-top: 0.85rem; flex-wrap: wrap;">
                <button class="btn btn-secondary btn-sm" onclick="app.openListFormModal(${l.id})">✎ Edit Details / Privacy</button>
                <button class="btn btn-danger btn-sm" onclick="app.deleteList(${l.id})">✕ Delete List</button>
              </div>
            ` : ''}
          </div>
        </div>

        ${isOwner ? `
          <div style="background: var(--bg-surface-subtle); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 0.85rem; margin-bottom: 1rem;">
            <div style="font-size: 0.82rem; font-weight: 700; color: var(--text-heading); margin-bottom: 0.5rem;">+ Add Movie or TV Show to this Playlist</div>
            <div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">
              <select id="list-add-media-select" class="form-control" style="flex: 2; min-width: 180px;">
                <option value="">Choose a title...</option>
                ${availableMedia.map(m => `<option value="${m.id}">${this.escapeHtml(m.title)} (${m.release_year})</option>`).join('')}
              </select>
              <input type="text" id="list-add-media-note" class="form-control" style="flex: 1.5; min-width: 140px;" placeholder="Optional note...">
              <button class="btn btn-primary btn-sm" onclick="app.addMediaItemToCurrentList(${l.id})">Add</button>
            </div>
          </div>
        ` : ''}

        <div style="border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); overflow: hidden;">
          ${rowsHtml}
        </div>
      `;

      document.getElementById('list-detail-modal-title').innerText = `≡ ${l.title}`;
      document.getElementById('list-detail-body').innerHTML = bodyHtml;
      document.getElementById('modal-list-detail').showModal();
    } catch (err) {
      alert(err.message);
    }
  }

  async addMediaItemToCurrentList(listId) {
    const sel = document.getElementById('list-add-media-select');
    const noteEl = document.getElementById('list-add-media-note');
    const mediaId = sel ? Number(sel.value) : 0;
    if (!mediaId) return alert('Choose a movie or TV show first!');
    try {
      await this.request(`/lists/${listId}/items`, {
        method: 'POST',
        body: { media_id: mediaId, note: noteEl ? noteEl.value.trim() : '' }
      });
      this.showToast('Added to custom list! ≡');
      await this.openListDetailModal(listId);
      if (this.currentView === 'profile' && this.profileTab === 'lists') {
        this.loadProfileLists();
      }
    } catch (err) {
      alert(err.message);
    }
  }

  async removeMediaItemFromList(listId, mediaId) {
    try {
      await this.request(`/lists/${listId}/items/${mediaId}`, { method: 'DELETE' });
      this.showToast('Removed from playlist.');
      await this.openListDetailModal(listId);
      if (this.currentView === 'profile' && this.profileTab === 'lists') {
        this.loadProfileLists();
      }
    } catch (err) {
      alert(err.message);
    }
  }

  async deleteList(listId) {
    if (!confirm('Delete this custom playlist?')) return;
    try {
      await this.request(`/lists/${listId}`, { method: 'DELETE' });
      this.showToast('Custom list deleted.');
      this.closeModal('modal-list-detail');
      if (this.currentView === 'profile' && this.profileTab === 'lists') {
        this.loadProfileLists();
      }
    } catch (err) {
      alert(err.message);
    }
  }

  async openAddToListModal(mediaId) {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    const body = document.getElementById('add-to-list-body');
    const modal = document.getElementById('modal-add-to-list');
    body.innerHTML = `<p style="color: var(--text-dim);">Loading your lists...</p>`;
    modal.showModal();

    try {
      const res = await this.request(`/users/${encodeURIComponent(this.currentUser.username)}/lists`);
      const lists = res.lists || [];

      const listChecks = await Promise.all(lists.map(async l => {
        try {
          const d = await this.request(`/lists/${l.id}`);
          const hasItem = (d.list.items || []).some(it => it.id === mediaId);
          return { ...l, hasItem };
        } catch (e) {
          return { ...l, hasItem: false };
        }
      }));

      if (listChecks.length === 0) {
        body.innerHTML = `
          <p style="color: var(--text-muted); margin-bottom: 1rem;">You don't have any custom lists yet!</p>
          <button class="btn btn-primary" style="width: 100%;" onclick="app.closeModal('modal-add-to-list'); app.openListFormModal();">≡ Create Your First Custom List</button>
        `;
        return;
      }

      body.innerHTML = `
        <div style="display: flex; flex-direction: column; gap: 0.55rem; margin-bottom: 1rem;">
          ${listChecks.map(l => `
            <div style="display: flex; align-items: center; justify-content: space-between; padding: 0.65rem 0.85rem; background: var(--bg-surface-subtle); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm);">
              <div>
                <div style="font-weight: 700; color: var(--text-heading); font-size: 0.9rem;">${this.escapeHtml(l.title)}</div>
                <div style="font-size: 0.74rem; color: var(--text-dim);">${l.is_public ? '◉ Public' : '⚿ Private'} • ${l.items_count || 0} items</div>
              </div>
              <button class="btn ${l.hasItem ? 'btn-secondary' : 'btn-primary'} btn-sm" title="${l.hasItem ? 'Remove from this custom list' : 'Add to this custom list'}" onclick="app.toggleMediaInList(${l.id}, ${mediaId}, ${!l.hasItem})">
                ${l.hasItem ? '✓ Added • Remove' : '+ Add'}
              </button>
            </div>
          `).join('')}
        </div>
        <button class="btn btn-outline-pink btn-sm" style="width: 100%;" onclick="app.closeModal('modal-add-to-list'); app.openListFormModal();">+ New Custom List</button>
      `;
    } catch (err) {
      body.innerHTML = `<p style="color: var(--text-danger);">${err.message}</p>`;
    }
  }

  async toggleMediaInList(listId, mediaId, isAdding) {
    try {
      if (isAdding) {
        await this.request(`/lists/${listId}/items`, { method: 'POST', body: { media_id: mediaId } });
        this.showToast('Saved to custom list! ≡');
      } else {
        await this.request(`/lists/${listId}/items/${mediaId}`, { method: 'DELETE' });
        this.showToast('Removed from custom list.');
      }
      await this.openAddToListModal(mediaId);
    } catch (err) {
      alert(err.message);
    }
  }

  formatWatchStatusLabel(status) {
    if (status === 'to_be_watched') return '♡ To Be Watched';
    if (status === 'watching') return '▶︎ Currently Watching';
    if (status === 'completed') return '✓ Completed';
    if (status === 'dropped') return '✕ Never Finished';
    return status || 'Watchlist';
  }

  async loadProfileWatchlist(status = '') {
    this.watchlistStatusFilter = status;
    const container = document.getElementById('profile-tab-content');
    const isOwnProfile = this.currentUser && this.currentUser.username === this.viewingUsername;
    try {
      const res = await this.request(`/users/${encodeURIComponent(this.viewingUsername)}/watchlist?status=${encodeURIComponent(status)}`);
      const items = res.watchlist || [];

      const statusFilterBar = `
        <div style="display: flex; gap: 0.5rem; margin-bottom: 1.25rem; flex-wrap: wrap;">
          <button class="filter-pill ${status === '' ? 'active' : ''}" onclick="app.loadProfileWatchlist('')">All (${items.length})</button>
          <button class="filter-pill ${status === 'watching' ? 'active' : ''}" onclick="app.loadProfileWatchlist('watching')">▶︎ Currently Watching</button>
          <button class="filter-pill ${status === 'dropped' ? 'active' : ''}" onclick="app.loadProfileWatchlist('dropped')">✕ Never Finished</button>
          <button class="filter-pill ${status === 'completed' ? 'active' : ''}" onclick="app.loadProfileWatchlist('completed')">✓ Completed</button>
          <button class="filter-pill ${status === 'to_be_watched' ? 'active' : ''}" onclick="app.loadProfileWatchlist('to_be_watched')">♡ To Be Watched</button>
        </div>
      `;

      if (items.length === 0) {
        container.innerHTML = statusFilterBar + `<div style="text-align: center; color: var(--text-dim); padding: 3rem;">No titles in this list yet. Browse the catalog to add some! ▣</div>`;
        return;
      }

      const gridHtml = `
        <div class="media-grid">
          ${items.map(m => `
            <div class="media-card" onclick="app.showMediaDetail(${m.media_id})">
              <div class="media-poster-container" style="height: 300px;">
                <img src="${this.escapeHtml(m.poster_url)}" class="media-poster-img">
                ${m.score > 0 ? `<span class="media-score-badge">★︎ ${m.score} / 10</span>` : ''}
                <span class="media-type-badge">${this.formatWatchStatusLabel(m.status)}</span>
              </div>
              <div class="media-card-body">
                <h4 class="media-card-title">${this.escapeHtml(m.title)}</h4>
                <div class="media-card-meta">
                  <span>${m.release_year}</span>
                  <span>•</span>
                  <span>${this.escapeHtml(m.type === 'tv' ? 'TV' : 'Movie')}</span>
                </div>
                ${m.review_text ? `<p style="font-size: 0.8rem; color: var(--text-muted); font-style: italic;">"${this.escapeHtml(m.review_text.slice(0, 80))}..."</p>` : ''}
                ${isOwnProfile ? `
                  <div style="margin-top: 0.65rem;">
                    <button type="button" class="btn btn-secondary btn-sm" style="width: 100%; color: var(--text-danger);" onclick="event.stopPropagation(); app.removeFromWatchlist(${m.media_id})">✕ Remove from List</button>
                  </div>
                ` : ''}
              </div>
            </div>
          `).join('')}
        </div>
      `;

      container.innerHTML = statusFilterBar + gridHtml;
    } catch (err) {
      container.innerHTML = `<p style="color: var(--text-danger);">Failed to load watchlist: ${err.message}</p>`;
    }
  }

  async loadProfilePitches() {
    const container = document.getElementById('profile-tab-content');
    try {
      const res = await this.request(`/users/${encodeURIComponent(this.viewingUsername)}/pitches`);
      const pitches = res.pitches || [];

      if (pitches.length === 0) {
        container.innerHTML = `<div style="text-align: center; color: var(--text-dim); padding: 3rem;">No pitches authored yet.</div>`;
        return;
      }

      container.innerHTML = `
        <div class="pitches-grid">
          ${pitches.map(p => this.renderPitchCardHtml(p)).join('')}
        </div>
      `;
    } catch (err) {
      container.innerHTML = `<p style="color: var(--text-danger);">Failed to load pitches: ${err.message}</p>`;
    }
  }

  async openFollowListModal(username, kind) {
    const modal = document.getElementById('modal-profile-list');
    const titleEl = document.getElementById('profile-list-modal-title');
    const bodyEl = document.getElementById('profile-list-modal-body');

    titleEl.innerText = kind === 'followers' ? `♥︎ @${username}'s Followers` : `♥︎ @${username} Following`;
    bodyEl.innerHTML = `<p style="color: var(--text-dim); text-align: center; padding: 2rem;">Loading...</p>`;
    modal.showModal();

    try {
      const res = await this.request(`/users/${encodeURIComponent(username)}/${kind}`);
      const list = res.users || res[kind] || [];
      if (list.length === 0) {
        bodyEl.innerHTML = `<p style="color: var(--text-dim); text-align: center; padding: 2rem;">No ${kind} yet.</p>`;
        return;
      }
      bodyEl.innerHTML = `
        <div style="display: flex; flex-direction: column; gap: 0.65rem;">
          ${list.map(u => `
            <div style="display: flex; align-items: center; justify-content: space-between; padding: 0.65rem 0.9rem; background: var(--bg-surface-subtle); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); cursor: pointer;" onclick="app.closeModal('modal-profile-list'); app.viewProfile('${this.escapeHtml(u.username)}')">
              <div style="display: flex; align-items: center; gap: 0.7rem;">
                <img src="${this.escapeHtml(u.avatar_url || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=100&q=80')}" style="width: 38px; height: 38px; border-radius: 50%; object-fit: cover;">
                <div>
                  <div style="font-weight: 700; color: var(--text-heading); font-size: 0.92rem;">${this.escapeHtml(u.display_name || u.username)}</div>
                  <div style="font-size: 0.76rem; color: var(--text-dim);">@${this.escapeHtml(u.username)}${u.zodiac_sign ? ' • ☆ ' + this.escapeHtml(u.zodiac_sign) : ''}</div>
                </div>
              </div>
              <span style="font-size: 0.75rem; color: var(--pink-soft); font-weight: 600;">View →</span>
            </div>
          `).join('')}
        </div>
      `;
    } catch (err) {
      bodyEl.innerHTML = `<p style="color: var(--text-danger);">${err.message}</p>`;
    }
  }

  async selectProfileWatchedCategory(username, statusFilter, modalTitle) {
    // Also sync the watchlist tab if looking at the profile, AND open the list view
    if (this.currentView === 'profile' && this.viewingUsername === username) {
      this.profileTab = 'watchlist';
      document.querySelectorAll('.profile-tab-btn').forEach((el, idx) => {
        el.classList.toggle('active', idx === 0);
      });
      this.loadProfileWatchlist(statusFilter);
    }
    await this.openProfileWatchedModal(username, statusFilter, modalTitle);
  }

  async openProfileWatchedModal(username, statusFilter = 'all', modalTitle = '≡ Watched Lists') {
    const modal = document.getElementById('modal-profile-list');
    const titleEl = document.getElementById('profile-list-modal-title');
    const bodyEl = document.getElementById('profile-list-modal-body');

    titleEl.innerText = `${modalTitle} — @${username}`;
    bodyEl.innerHTML = `<p style="color: var(--text-dim); text-align: center; padding: 2rem;">Loading...</p>`;
    modal.showModal();

    try {
      const url = (statusFilter === 'all' || statusFilter === 'rated')
        ? `/users/${encodeURIComponent(username)}/watchlist`
        : `/users/${encodeURIComponent(username)}/watchlist?status=${encodeURIComponent(statusFilter)}`;
      const res = await this.request(url);
      let items = res.watchlist || [];
      if (statusFilter === 'rated') {
        items = items.filter(m => Number(m.score) > 0);
      }

      if (items.length === 0) {
        bodyEl.innerHTML = `<p style="color: var(--text-dim); text-align: center; padding: 2rem;">No titles in this category yet.</p>`;
        return;
      }

      const isOwnModal = this.currentUser && this.currentUser.username === username;
      const safeTitleAttr = this.escapeHtml(modalTitle).replace(/'/g, "\\'");

      bodyEl.innerHTML = `
        <div style="display: flex; flex-direction: column; gap: 0.65rem;">
          ${items.map(m => `
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; padding: 0.6rem 0.85rem; background: var(--bg-surface-subtle); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); cursor: pointer;" onclick="app.closeModal('modal-profile-list'); app.showMediaDetail(${m.media_id})">
              <div style="display: flex; align-items: center; gap: 0.75rem; min-width: 0; flex: 1;">
                <img src="${this.escapeHtml(m.poster_url)}" style="width: 44px; height: 62px; border-radius: 6px; object-fit: cover; flex-shrink: 0;">
                <div style="min-width: 0;">
                  <div style="font-weight: 700; color: var(--text-heading); font-size: 0.92rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${this.escapeHtml(m.title)}</div>
                  <div style="font-size: 0.76rem; color: var(--text-dim);">${m.release_year} • ${m.type === 'tv' ? 'TV Drama' : 'Movie'} • ${this.formatWatchStatusLabel(m.status)}</div>
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 0.45rem; flex-shrink: 0;">
                ${m.score > 0 ? `<span class="badge-pill" style="background: rgba(242,22,246,0.12); color: var(--pink-soft); font-weight: 700;">★︎ ${m.score}/10</span>` : ''}
                ${isOwnModal ? `<button type="button" class="btn btn-secondary btn-sm" style="color: var(--text-danger); padding: 0.25rem 0.55rem;" title="Remove from Watchlist" onclick="event.stopPropagation(); app.removeFromWatchlist(${m.media_id}, '${this.escapeHtml(statusFilter)}', '${safeTitleAttr}')">✕ Remove</button>` : ''}
              </div>
            </div>
          `).join('')}
        </div>
      `;
    } catch (err) {
      bodyEl.innerHTML = `<p style="color: var(--text-danger);">${err.message}</p>`;
    }
  }

  async toggleFollow(targetId, btnEl) {
    try {
      const res = await this.request(`/users/${targetId}/follow`, { method: 'POST' });
      if (res.is_following) {
        btnEl.innerText = '✓ Following';
        btnEl.className = 'btn btn-secondary btn-sm';
        this.showToast('Following! ♥︎');
      } else {
        btnEl.innerText = '+ Follow ♥︎';
        btnEl.className = 'btn btn-primary btn-sm';
        this.showToast('Unfollowed.');
      }
      const countEl = document.getElementById('profile-followers-count');
      if (countEl) countEl.innerText = res.followers_count;
    } catch (err) {
      alert(err.message);
    }
  }

  async toggleBlock(targetId, btnEl) {
    if (!confirm('Are you sure you want to toggle block for this user?')) return;
    try {
      const res = await this.request(`/users/${targetId}/block`, { method: 'POST' });
      if (res.is_blocked) {
        btnEl.innerText = '⊘ Unblock';
        btnEl.className = 'btn btn-danger btn-sm';
        this.showToast('User blocked.');
      } else {
        btnEl.innerText = 'Block User';
        btnEl.className = 'btn btn-secondary btn-sm';
        this.showToast('User unblocked.');
      }
    } catch (err) {
      alert(err.message);
    }
  }

  async startDirectMessageWithUser(targetUserId) {
    try {
      const res = await this.request('/conversations', {
        method: 'POST',
        body: {
          is_group: 0,
          member_ids: [targetUserId]
        }
      });
      this.activeConvoId = res.conversation_id;
      this.navigate('messages');
    } catch (err) {
      alert(err.message);
    }
  }

  openEditProfileModal() {
    if (!this.currentUser) return;
    const modal = document.getElementById('modal-edit-profile');
    document.getElementById('edit-profile-display-name').value = this.currentUser.display_name || '';
    const zodiacEl = document.getElementById('edit-profile-zodiac');
    if (zodiacEl) zodiacEl.value = this.currentUser.zodiac_sign || '';
    document.getElementById('edit-profile-avatar-url').value = this.currentUser.avatar_url || '';
    document.getElementById('edit-profile-banner-url').value = this.currentUser.banner_url || '';
    this.previewBioBgColor(this.currentUser.bio_bg_color || '');
    const editorEl = document.getElementById('edit-profile-bio-editor');
    if (editorEl) {
      editorEl.innerHTML = this.currentUser.bio ? this.formatRichBioHtml(this.currentUser.bio) : '';
    }
    modal.showModal();
  }

  async saveProfile(e) {
    e.preventDefault();
    const display_name = document.getElementById('edit-profile-display-name').value.trim();
    const zodiac_sign = document.getElementById('edit-profile-zodiac') ? document.getElementById('edit-profile-zodiac').value : '';
    const avatar_url = document.getElementById('edit-profile-avatar-url').value.trim();
    const banner_url = document.getElementById('edit-profile-banner-url').value.trim();
    const bio_bg_color = document.getElementById('edit-profile-bio-bg-value') ? document.getElementById('edit-profile-bio-bg-value').value.trim() : '';
    const editorEl = document.getElementById('edit-profile-bio-editor');
    const rawHtml = editorEl ? editorEl.innerHTML.trim() : '';
    const isEmpty = !editorEl || (!editorEl.textContent.trim() && !editorEl.querySelector('img'));
    const bio = isEmpty ? '' : rawHtml;

    try {
      const res = await this.request('/auth/profile', {
        method: 'PUT',
        body: { display_name, avatar_url, banner_url, bio, zodiac_sign, bio_bg_color }
      });
      this.currentUser = res.user;
      this.closeModal('modal-edit-profile');
      this.updateHeaderUI();
      this.showToast('Profile updated! ♥︎');
      this.viewProfile(this.currentUser.username);
    } catch (err) {
      alert(err.message);
    }
  }

  // ==========================================
  // VIEW 7: MODERATION & ADMIN DASHBOARD
  // ==========================================
  async loadAdminHub() {
    if (!this.currentUser || (this.currentUser.role !== 'admin' && this.currentUser.role !== 'moderator')) {
      this.navigate('feed');
      return;
    }

    // Both Admins and Moderators can access Catalog & Actor tabs (Moderators can add; Admins can add, edit & delete)
    document.getElementById('admin-tab-media-btn').style.display = 'inline-block';
    document.getElementById('admin-tab-actors-btn').style.display = 'inline-block';

    this.switchAdminTab(this.adminCurrentTab);
  }

  switchAdminTab(tab, btnEl) {
    this.adminCurrentTab = tab;
    document.querySelectorAll('#view-admin .profile-tabs-nav .profile-tab-btn').forEach(b => b.classList.remove('active'));
    if (btnEl) {
      btnEl.classList.add('active');
    } else {
      const targetBtn = document.querySelector(`#view-admin .profile-tabs-nav button[onclick*="'${tab}'"]`);
      if (targetBtn) targetBtn.classList.add('active');
    }

    document.getElementById('admin-subtab-users').style.display = tab === 'users' ? 'block' : 'none';
    document.getElementById('admin-subtab-media').style.display = tab === 'media' ? 'block' : 'none';
    document.getElementById('admin-subtab-actors').style.display = tab === 'actors' ? 'block' : 'none';
    document.getElementById('admin-subtab-logs').style.display = tab === 'logs' ? 'block' : 'none';

    if (tab === 'users') this.loadAdminUsers();
    if (tab === 'media') this.loadAdminMedia();
    if (tab === 'actors') this.loadAdminActors();
    if (tab === 'logs') this.loadAdminLogs();
  }

  async loadAdminUsers() {
    const tbody = document.getElementById('admin-users-tbody');
    tbody.innerHTML = `<tr><td colspan="5" style="padding: 1.5rem; text-align: center; color: var(--text-dim);">Loading accounts...</td></tr>`;

    try {
      const res = await this.request('/admin/users');
      const users = res.users || [];
      const isAdmin = this.currentUser.role === 'admin';

      tbody.innerHTML = users.map(u => {
        const isBanned = u.is_banned === 1;
        const banBadge = isBanned 
          ? `<span style="color: var(--text-danger); font-weight: 700;">Suspended (${this.escapeHtml(u.ban_reason || 'Guidelines')})</span>` 
          : `<span style="color: var(--text-success); font-weight: 600;">Active</span>`;

        const roleBadge = u.role === 'admin'
          ? `<span class="role-badge admin">Admin</span>`
          : u.role === 'moderator'
          ? `<span class="role-badge moderator">Moderator</span>`
          : `<span class="role-badge user">Member</span>`;

        let roleActions = '';
        if (isAdmin && u.id !== this.currentUser.id && u.role !== 'admin') {
          roleActions = `
            <select class="form-control" style="width: auto; display: inline-block; padding: 0.2rem 0.5rem; font-size: 0.78rem;" onchange="app.changeUserRole(${u.id}, this.value)">
              <option value="user" ${u.role === 'user' ? 'selected' : ''}>Role: User</option>
              <option value="moderator" ${u.role === 'moderator' ? 'selected' : ''}>Role: Moderator</option>
              <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Role: Admin</option>
            </select>
          `;
        }

        // Moderators can ban/unban users, but ONLY Admins can delete user accounts
        const banAction = (u.id !== this.currentUser.id && u.role !== 'admin') ? `
          <button class="btn ${isBanned ? 'btn-secondary' : 'btn-danger'} btn-sm" onclick="app.toggleBanUser(${u.id}, ${isBanned ? 0 : 1})">
            ${isBanned ? 'Unban Account' : 'Ban User'}
          </button>
          ${isAdmin ? `<button class="btn btn-danger btn-sm" onclick="app.deleteUserAccount(${u.id})">Delete User</button>` : ''}
        ` : '';

        return `
          <tr style="border-bottom: 1px solid var(--border-row);">
            <td style="padding: 0.75rem;">
              <div style="display: flex; align-items: center; gap: 0.6rem;">
                <img src="${this.escapeHtml(u.avatar_url || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=100&q=80')}" style="width: 32px; height: 32px; border-radius: 50%; object-fit: cover;">
                <div>
                  <strong style="color: var(--text-heading); cursor: pointer;" onclick="app.viewProfile('${this.escapeHtml(u.username)}')">${this.escapeHtml(u.display_name || u.username)}</strong>
                  <div style="font-size: 0.75rem; color: var(--text-dim);">@${this.escapeHtml(u.username)}</div>
                </div>
              </div>
            </td>
            <td style="padding: 0.75rem;">${roleBadge}</td>
            <td style="padding: 0.75rem;">${banBadge}</td>
            <td style="padding: 0.75rem; font-size: 0.8rem; color: var(--text-dim);">${u.created_at ? new Date(u.created_at).toLocaleDateString() : ''}</td>
            <td style="padding: 0.75rem;">
              <div style="display: flex; align-items: center; flex-wrap: wrap; gap: 0.4rem;">
                ${roleActions}
                ${banAction}
              </div>
            </td>
          </tr>
        `;
      }).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="5" style="color: var(--text-danger); padding: 1rem;">${err.message}</td></tr>`;
    }
  }

  async changeUserRole(targetId, newRole) {
    try {
      await this.request(`/admin/users/${targetId}/role`, {
        method: 'POST',
        body: { role: newRole }
      });
      this.showToast(`Updated user role to ${newRole}.`);
      this.loadAdminUsers();
    } catch (err) {
      alert(err.message);
    }
  }

  async toggleBanUser(targetId, shouldBan) {
    const reason = shouldBan ? prompt('Enter reason for suspension (violated community guidelines):', 'Violated Hopeless Romantics guidelines') : '';
    if (shouldBan && reason === null) return;

    try {
      await this.request(`/admin/users/${targetId}/ban`, {
        method: 'POST',
        body: { ban: shouldBan, reason }
      });
      this.showToast(shouldBan ? 'User account suspended.' : 'User unsuspended.');
      this.loadAdminUsers();
    } catch (err) {
      alert(err.message);
    }
  }

  async deleteUserAccount(targetId) {
    if (!confirm('Permanent Action: Are you sure you want to delete this user account and all their content?')) return;
    try {
      await this.request(`/admin/users/${targetId}`, { method: 'DELETE' });
      this.showToast('User account deleted.');
      this.loadAdminUsers();
    } catch (err) {
      alert(err.message);
    }
  }

  async loadAdminMedia() {
    const tbody = document.getElementById('admin-media-tbody');
    const permNote = document.getElementById('admin-media-perm-note');
    const actionsTh = document.getElementById('admin-media-actions-th');
    if (!tbody) return;

    const isAdmin = this.currentUser && this.currentUser.role === 'admin';
    const isModOrAdmin = this.currentUser && (this.currentUser.role === 'admin' || this.currentUser.role === 'moderator');
    if (permNote) {
      permNote.innerText = isAdmin ? '♔ Admin: Add, Edit, Cast & Delete' : '♜ Moderator: Add & Manage Cast';
    }
    if (actionsTh) {
      actionsTh.style.display = isModOrAdmin ? 'table-cell' : 'none';
    }

    tbody.innerHTML = `<tr><td colspan="4" style="padding: 1.5rem; text-align: center; color: var(--text-dim);">Loading catalog...</td></tr>`;
    try {
      const res = await this.request('/media?sort=title');
      const items = res.media || [];
      this.catalogItems = items;

      if (items.length === 0) {
        tbody.innerHTML = `<tr><td colspan="4" style="padding: 1.5rem; text-align: center; color: var(--text-dim);">No movies or shows in catalog yet.</td></tr>`;
        return;
      }

      tbody.innerHTML = items.map(m => `
        <tr style="border-bottom: 1px solid var(--border-row);">
          <td style="padding: 0.65rem;">
            <div style="display: flex; align-items: center; gap: 0.6rem;">
              <img src="${this.escapeHtml(m.poster_url || 'https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=100&q=80')}" style="width: 30px; height: 42px; object-fit: cover; border-radius: 4px;">
              <strong style="color: var(--text-heading); cursor: pointer;" onclick="app.showMediaDetail(${m.id})">${this.escapeHtml(m.title)}</strong>
            </div>
          </td>
          <td style="padding: 0.65rem;"><span class="trope-tag">${m.type === 'tv' ? 'TV Show' : 'Movie'}</span></td>
          <td style="padding: 0.65rem; color: var(--text-muted);">${m.release_year || '-'}</td>
          ${isModOrAdmin ? `
            <td style="padding: 0.65rem;">
              <div style="display: flex; gap: 0.35rem; flex-wrap: wrap;">
                <button class="btn btn-secondary btn-sm" onclick="app.showMediaDetail(${m.id})">✦ Cast</button>
                ${isAdmin ? `<button class="btn btn-secondary btn-sm" onclick="app.openEditMediaModal(${m.id})">✎ Edit</button>` : ''}
                ${isAdmin ? `<button class="btn btn-danger btn-sm" onclick="app.deleteMedia(${m.id})">✕ Delete</button>` : ''}
              </div>
            </td>
          ` : ''}
        </tr>
      `).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="4" style="color: var(--text-danger); padding: 1rem;">${err.message}</td></tr>`;
    }
  }

  async searchTmdbCatalog(e, page = 1) {
    if (e) e.preventDefault();
    const input = document.getElementById('tmdb-search-input');
    const typeSel = document.getElementById('tmdb-search-type');
    const resultsBox = document.getElementById('tmdb-search-results');
    const btn = document.getElementById('tmdb-search-btn');
    const q = input ? input.value.trim() : '';
    const type = typeSel ? typeSel.value : 'all';
    if (!resultsBox) return;
    if (!q) {
      resultsBox.innerHTML = `<p style="color: var(--pink-soft); font-size: 0.86rem;">Please type a movie or TV show title before clicking Search TMDB.</p>`;
      if (input) input.focus();
      return;
    }

    if (btn) btn.disabled = true;
    resultsBox.innerHTML = `<p style="color: var(--text-dim); font-size: 0.86rem;">Searching all TMDB movies &amp; TV shows...</p>`;

    try {
      const res = await this.request(`/admin/tmdb/search?q=${encodeURIComponent(q)}&type=${encodeURIComponent(type)}&page=${page}`);
      const items = res.results || [];
      if (items.length === 0) {
        resultsBox.innerHTML = `<p style="color: var(--text-dim); font-size: 0.86rem;">No matching movies or TV shows found on TMDB for "${this.escapeHtml(q)}"${page > 1 ? ` on page ${page}` : ''}.</p>`;
        return;
      }

      resultsBox.innerHTML = `
        <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 0.85rem;">
          ${items.map(it => {
            const poster = it.poster_url || 'https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=300&q=80';
            const label = it.tmdb_type === 'tv' ? 'TV Show / Drama' : 'Movie';
            return `
              <div style="display: flex; gap: 0.75rem; background: var(--bg-surface-subtle); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 0.75rem;">
                <img src="${this.escapeHtml(poster)}" style="width: 56px; height: 82px; object-fit: cover; border-radius: 6px; flex-shrink: 0;">
                <div style="flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: space-between;">
                  <div>
                    <div style="font-weight: 800; color: var(--text-heading); font-size: 0.9rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${this.escapeHtml(it.title)}</div>
                    <div style="font-size: 0.74rem; color: var(--pink-soft); margin-bottom: 0.3rem;">${label} • ${it.release_year || 'TBA'}${it.original_language ? ` • ${it.original_language.toUpperCase()}` : ''}</div>
                    <p style="font-size: 0.76rem; color: var(--text-dim); line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;">${this.escapeHtml(it.overview || 'No overview available.')}</p>
                  </div>
                  <div style="margin-top: 0.5rem;">
                    <button type="button" class="btn ${it.already_in_catalog ? 'btn-secondary' : 'btn-primary'} btn-sm" style="width: 100%;" onclick="app.importTmdbItem('${it.tmdb_type}', ${it.tmdb_id}, this)">
                      ${it.already_in_catalog ? '↻ Sync / Update Cast' : '+ Import Title & Cast'}
                    </button>
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
        <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 0.85rem; gap: 0.5rem;">
          <span style="font-size: 0.8rem; color: var(--text-dim);">Showing ${items.length} results • Page ${page}</span>
          <div style="display: flex; gap: 0.5rem;">
            ${page > 1 ? `<button type="button" class="btn btn-secondary btn-sm" onclick="app.searchTmdbCatalog(null, ${page - 1})">← Prev Page</button>` : ''}
            ${items.length >= 20 ? `<button type="button" class="btn btn-secondary btn-sm" onclick="app.searchTmdbCatalog(null, ${page + 1})">Next Page →</button>` : ''}
          </div>
        </div>
      `;
    } catch (err) {
      resultsBox.innerHTML = `<p style="color: var(--text-danger); font-size: 0.86rem;">${this.escapeHtml(err.message)}</p>`;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async importTmdbItem(tmdbType, tmdbId, btnEl) {
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.innerText = 'Importing...';
    }
    try {
      const res = await this.request('/admin/tmdb/import', {
        method: 'POST',
        body: { tmdb_type: tmdbType, tmdb_id: tmdbId }
      });
      this.catalogItems = [];
      this.actors = [];
      this.loadCatalogTags();
      this.loadAdminMedia();
      this.showToast(`Imported "${res.title}" (+${res.actors_added} new actors, ${res.cast_linked} cast)!`);
      if (btnEl) {
        btnEl.className = 'btn btn-secondary btn-sm';
        btnEl.innerText = '✓ Imported';
      }
    } catch (err) {
      alert(err.message);
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.innerText = '+ Import Title & Cast';
      }
    }
  }

  async searchTmdbActors(e, page = 1) {
    if (e) e.preventDefault();
    const input = document.getElementById('tmdb-actor-search-input');
    const resultsBox = document.getElementById('tmdb-actor-search-results');
    const btn = document.getElementById('tmdb-actor-search-btn');
    const q = input ? input.value.trim() : '';
    if (!resultsBox) return;
    if (!q) {
      resultsBox.innerHTML = `<p style="color: var(--pink-soft); font-size: 0.86rem;">Please type an actor or actress name before clicking Search TMDB.</p>`;
      if (input) input.focus();
      return;
    }

    if (btn) btn.disabled = true;
    resultsBox.innerHTML = `<p style="color: var(--text-dim); font-size: 0.86rem;">Searching all TMDB actors &amp; actresses...</p>`;

    try {
      const res = await this.request(`/admin/tmdb/actors/search?q=${encodeURIComponent(q)}&page=${page}`);
      const people = res.results || [];
      if (people.length === 0) {
        resultsBox.innerHTML = `<p style="color: var(--text-dim); font-size: 0.86rem;">No matching actors found on TMDB for "${this.escapeHtml(q)}"${page > 1 ? ` on page ${page}` : ''}.</p>`;
        return;
      }

      resultsBox.innerHTML = `
        <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 0.85rem;">
          ${people.map(p => {
            const photo = this.getActorPhotoUrl(p);
            const knownRaw = Array.isArray(p.known_for_titles) ? p.known_for_titles.join(', ') : (p.known_for_titles || '');
            const known = knownRaw || 'Notable works fetched on import';
            return `
              <div style="display: flex; gap: 0.75rem; background: var(--bg-surface-subtle); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 0.75rem;">
                <img src="${this.escapeHtml(photo)}" style="width: 56px; height: 76px; object-fit: cover; border-radius: 6px; flex-shrink: 0;">
                <div style="flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: space-between;">
                  <div>
                    <div style="font-weight: 800; color: var(--text-heading); font-size: 0.9rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${this.escapeHtml(p.name)}</div>
                    <div style="font-size: 0.74rem; color: var(--pink-soft); margin-bottom: 0.25rem;">${this.escapeHtml(p.known_for_department || 'Acting')}</div>
                    <p style="font-size: 0.76rem; color: var(--text-dim); line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;">Known for: ${this.escapeHtml(known)}</p>
                  </div>
                  <div style="margin-top: 0.5rem;">
                    <button type="button" class="btn ${p.already_in_catalog ? 'btn-secondary' : 'btn-primary'} btn-sm" style="width: 100%;" onclick="app.importTmdbActor(${p.tmdb_id}, this)">
                      ${p.already_in_catalog ? '↻ Update Actor' : '+ Import Actor'}
                    </button>
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
        <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 0.85rem; gap: 0.5rem;">
          <span style="font-size: 0.8rem; color: var(--text-dim);">Showing ${people.length} actors • Page ${page}</span>
          <div style="display: flex; gap: 0.5rem;">
            ${page > 1 ? `<button type="button" class="btn btn-secondary btn-sm" onclick="app.searchTmdbActors(null, ${page - 1})">← Prev Page</button>` : ''}
            ${people.length >= 20 ? `<button type="button" class="btn btn-secondary btn-sm" onclick="app.searchTmdbActors(null, ${page + 1})">Next Page →</button>` : ''}
          </div>
        </div>
      `;
    } catch (err) {
      resultsBox.innerHTML = `<p style="color: var(--text-danger); font-size: 0.86rem;">${this.escapeHtml(err.message)}</p>`;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async importTmdbActor(tmdbId, btnEl) {
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.innerText = 'Importing...';
    }
    try {
      const res = await this.request('/admin/tmdb/actors/import', {
        method: 'POST',
        body: { tmdb_id: tmdbId }
      });
      this.actors = [];
      this.loadActors();
      this.loadAdminActors();
      const signNote = res.zodiac_sign ? ` (${res.zodiac_sign})` : '';
      const linkNote = res.cast_links_added ? `, linked ${res.cast_links_added} catalog credit(s)` : '';
      this.showToast(`Imported "${res.name}"${signNote}${linkNote}!`);
      if (btnEl) {
        btnEl.className = 'btn btn-secondary btn-sm';
        btnEl.innerText = '✓ Imported';
      }
    } catch (err) {
      alert(err.message);
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.innerText = '+ Import Actor';
      }
    }
  }

  async openEditMediaModal(mediaId) {
    if (!this.currentUser || this.currentUser.role !== 'admin') return;
    try {
      const res = await this.request(`/media/${mediaId}`);
      const m = res.media;
      document.getElementById('edit-media-id').value = m.id;
      document.getElementById('edit-media-title').value = m.title || '';
      document.getElementById('edit-media-type').value = m.type || 'movie';
      document.getElementById('edit-media-year').value = m.release_year || 2024;
      document.getElementById('edit-media-runtime').value = m.runtime_or_episodes || '';
      document.getElementById('edit-media-country').value = m.country || '';
      document.getElementById('edit-media-director').value = m.director || '';
      document.getElementById('edit-media-tropes').value = m.tropes || '';
      document.getElementById('edit-media-poster').value = m.poster_url || '';
      document.getElementById('edit-media-banner').value = m.banner_url || '';
      document.getElementById('edit-media-synopsis').value = m.synopsis || '';
      document.getElementById('modal-edit-media').showModal();
    } catch (err) {
      alert(err.message);
    }
  }

  async submitEditMedia(e) {
    e.preventDefault();
    const id = document.getElementById('edit-media-id').value;
    const payload = {
      title: document.getElementById('edit-media-title').value.trim(),
      type: document.getElementById('edit-media-type').value,
      release_year: Number(document.getElementById('edit-media-year').value),
      runtime_or_episodes: document.getElementById('edit-media-runtime').value.trim(),
      country: document.getElementById('edit-media-country').value.trim(),
      director: document.getElementById('edit-media-director').value.trim(),
      tropes: document.getElementById('edit-media-tropes').value.trim(),
      poster_url: document.getElementById('edit-media-poster').value.trim(),
      banner_url: document.getElementById('edit-media-banner').value.trim(),
      synopsis: document.getElementById('edit-media-synopsis').value.trim()
    };

    try {
      await this.request(`/admin/media/${id}`, {
        method: 'PUT',
        body: payload
      });
      this.closeModal('modal-edit-media');
      this.showToast(`Updated "${payload.title}"! ♥︎`);
      this.catalogItems = [];
      this.loadCatalogTags();
      if (this.currentView === 'admin') this.loadAdminMedia();
      if (this.currentView === 'rankings') this.loadCatalog();
    } catch (err) {
      alert(err.message);
    }
  }

  async deleteMedia(mediaId, fromDetailModal = false) {
    if (!confirm('Are you sure you want to delete this movie/TV show from the catalog?')) return;
    try {
      await this.request(`/admin/media/${mediaId}`, { method: 'DELETE' });
      if (fromDetailModal) this.closeModal('modal-media-detail');
      this.showToast('Title deleted from catalog.');
      this.catalogItems = [];
      if (this.currentView === 'admin') this.loadAdminMedia();
      if (this.currentView === 'rankings') this.loadCatalog();
    } catch (err) {
      alert(err.message);
    }
  }

  async submitNewMedia(e) {
    e.preventDefault();
    const title = document.getElementById('admin-media-title').value.trim();
    const type = document.getElementById('admin-media-type').value;
    const release_year = Number(document.getElementById('admin-media-year').value);
    const runtime_or_episodes = document.getElementById('admin-media-runtime').value.trim();
    const country = document.getElementById('admin-media-country').value.trim();
    const director = document.getElementById('admin-media-director').value.trim();
    const tropes = document.getElementById('admin-media-tropes').value.trim();
    const poster_url = document.getElementById('admin-media-poster').value.trim();
    const banner_url = document.getElementById('admin-media-banner').value.trim();
    const synopsis = document.getElementById('admin-media-synopsis').value.trim();

    try {
      await this.request('/admin/media', {
        method: 'POST',
        body: {
          title, type, release_year, runtime_or_episodes, country,
          director, tropes, poster_url, banner_url, synopsis
        }
      });
      this.showToast(`Added "${title}" to the catalog! ▣`);
      e.target.reset();
      this.catalogItems = []; // clear cache
      this.loadCatalogTags();
      this.loadAdminMedia();
    } catch (err) {
      alert(err.message);
    }
  }

  async loadAdminActors() {
    const tbody = document.getElementById('admin-actors-tbody');
    const permNote = document.getElementById('admin-actors-perm-note');
    const actionsTh = document.getElementById('admin-actors-actions-th');
    if (!tbody) return;

    const isAdmin = this.currentUser && this.currentUser.role === 'admin';
    const canEdit = this.currentUser && (this.currentUser.role === 'admin' || this.currentUser.role === 'moderator');
    if (permNote) {
      permNote.innerText = isAdmin ? '♔ Admin: Add, Edit & Delete' : '♜ Moderator: Add & Edit';
    }
    if (actionsTh) {
      actionsTh.style.display = canEdit ? 'table-cell' : 'none';
    }

    tbody.innerHTML = `<tr><td colspan="3" style="padding: 1.5rem; text-align: center; color: var(--text-dim);">Loading actors...</td></tr>`;
    try {
      await this.loadActors();
      if (this.actors.length === 0) {
        tbody.innerHTML = `<tr><td colspan="3" style="padding: 1.5rem; text-align: center; color: var(--text-dim);">No actors in library yet.</td></tr>`;
        return;
      }

      tbody.innerHTML = this.actors.map(a => {
        const bday = this.formatActorBirthday(a.birth_date, a.birth_year);
        const sign = a.zodiac_sign || this.getZodiacSign(a.birth_date);
        return `
        <tr style="border-bottom: 1px solid var(--border-row);">
          <td style="padding: 0.65rem;">
            <div style="display: flex; align-items: center; gap: 0.6rem;">
              <img src="${this.escapeHtml(this.getActorPhotoUrl(a))}" style="width: 34px; height: 34px; border-radius: 50%; object-fit: cover;">
              <div>
                <strong style="color: var(--text-heading); cursor: pointer;" onclick="app.showActorDetail(${a.id})">${this.escapeHtml(a.name)}</strong>
                ${a.notable_works ? `<div style="font-size: 0.74rem; color: var(--text-dim);">${this.escapeHtml(a.notable_works)}</div>` : ''}
              </div>
            </div>
          </td>
          <td style="padding: 0.65rem; color: var(--text-muted); font-size: 0.8rem;">
            ${bday || '-'}${sign ? `<div style="color: var(--pink-soft); font-size: 0.74rem;">${this.escapeHtml(sign)}</div>` : ''}
          </td>
          ${canEdit ? `
            <td style="padding: 0.65rem;">
              <div style="display: flex; gap: 0.35rem;">
                <button class="btn btn-secondary btn-sm" onclick="app.openEditActorModal(${a.id})">\u270e Edit</button>
                ${isAdmin ? `<button class="btn btn-danger btn-sm" onclick="app.deleteActor(${a.id})">✕ Delete</button>` : ''}
              </div>
            </td>
          ` : ''}
        </tr>
      `;
      }).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="3" style="color: var(--text-danger); padding: 1rem;">${err.message}</td></tr>`;
    }
  }

  openEditActorModal(actorId) {
    if (!this.currentUser || (this.currentUser.role !== 'admin' && this.currentUser.role !== 'moderator')) return;
    const a = this.actors.find(x => x.id === actorId);
    if (!a) return;
    document.getElementById('edit-actor-id').value = a.id;
    document.getElementById('edit-actor-name').value = a.name || '';
    if (document.getElementById('edit-actor-gender')) {
      document.getElementById('edit-actor-gender').value = a.gender || '';
    }
    document.getElementById('edit-actor-birth-date').value = a.birth_date || '';
    document.getElementById('edit-actor-zodiac').value = a.zodiac_sign || this.getZodiacSign(a.birth_date) || '';
    document.getElementById('edit-actor-photo').value = a.photo_url || '';
    document.getElementById('edit-actor-works').value = a.notable_works || '';
    document.getElementById('edit-actor-bio').value = a.bio || '';
    document.getElementById('modal-edit-actor').showModal();
  }

  async submitEditActor(e) {
    e.preventDefault();
    const id = document.getElementById('edit-actor-id').value;
    const birth_date = document.getElementById('edit-actor-birth-date').value.trim();
    const zodiac_sign = document.getElementById('edit-actor-zodiac').value.trim() || this.getZodiacSign(birth_date);
    const payload = {
      name: document.getElementById('edit-actor-name').value.trim(),
      gender: document.getElementById('edit-actor-gender') ? document.getElementById('edit-actor-gender').value : '',
      birth_date,
      zodiac_sign,
      birth_year: birth_date && birth_date.length >= 4 ? Number(birth_date.slice(0, 4)) : null,
      photo_url: document.getElementById('edit-actor-photo').value.trim(),
      notable_works: document.getElementById('edit-actor-works').value.trim(),
      bio: document.getElementById('edit-actor-bio').value.trim()
    };

    try {
      await this.request(`/admin/actors/${id}`, {
        method: 'PUT',
        body: payload
      });
      this.closeModal('modal-edit-actor');
      this.showToast(`Updated ${payload.name}! \u2605\ufe0e`);
      await this.loadAdminActors();
    } catch (err) {
      alert(err.message);
    }
  }

  async deleteActor(actorId) {
    if (!confirm('Are you sure you want to delete this actor from the Star Library?')) return;
    try {
      await this.request(`/admin/actors/${actorId}`, { method: 'DELETE' });
      this.showToast('Actor removed from library.');
      await this.loadAdminActors();
    } catch (err) {
      alert(err.message);
    }
  }

  async submitNewActor(e) {
    e.preventDefault();
    const name = document.getElementById('admin-actor-name').value.trim();
    const gender = document.getElementById('admin-actor-gender') ? document.getElementById('admin-actor-gender').value : '';
    const birth_date = document.getElementById('admin-actor-birth-date').value.trim();
    const zodiac_sign = document.getElementById('admin-actor-zodiac').value.trim() || this.getZodiacSign(birth_date);
    const birth_year = birth_date && birth_date.length >= 4 ? Number(birth_date.slice(0, 4)) : null;
    const photo_url = document.getElementById('admin-actor-photo').value.trim();
    const notable_works = document.getElementById('admin-actor-works').value.trim();
    const bio = document.getElementById('admin-actor-bio').value.trim();

    try {
      await this.request('/admin/actors', {
        method: 'POST',
        body: { name, gender, birth_year, birth_date, zodiac_sign, photo_url, notable_works, bio }
      });
      this.showToast(`Added ${name} to Actor Library! \u2605\ufe0e`);
      e.target.reset();
      await this.loadAdminActors();
    } catch (err) {
      alert(err.message);
    }
  }

  async loadAdminLogs() {
    const tbody = document.getElementById('admin-logs-tbody');
    tbody.innerHTML = `<tr><td colspan="5" style="padding: 1.5rem; text-align: center; color: var(--text-dim);">Loading logs...</td></tr>`;

    try {
      const res = await this.request('/admin/logs');
      const logs = res.logs || [];

      if (logs.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" style="padding: 2rem; text-align: center; color: var(--text-dim);">No moderation actions logged yet.</td></tr>`;
        return;
      }

      tbody.innerHTML = logs.map(l => `
        <tr style="border-bottom: 1px solid var(--border-row); font-size: 0.82rem;">
          <td style="padding: 0.65rem; color: var(--text-dim);">${l.created_at ? new Date(l.created_at).toLocaleString() : ''}</td>
          <td style="padding: 0.65rem; color: var(--text-heading); font-weight: 700;">@${this.escapeHtml(l.mod_username || 'System')}</td>
          <td style="padding: 0.65rem;"><span class="trope-tag">${this.escapeHtml(l.action)}</span></td>
          <td style="padding: 0.65rem; color: var(--text-main);">${this.escapeHtml(l.target_info)}</td>
          <td style="padding: 0.65rem; color: var(--text-muted);">${this.escapeHtml(l.reason || '-')}</td>
        </tr>
      `).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="5" style="color: var(--text-danger); padding: 1rem;">${err.message}</td></tr>`;
    }
  }

  // ==========================================
  // Vertical Profile Sidebar Drawer, Friends & Settings
  // ==========================================
  toggleProfileSidebar() {
    const drawer = document.getElementById('profile-sidebar-drawer');
    if (!drawer) return;
    if (drawer.classList.contains('open')) {
      this.closeProfileSidebar();
    } else {
      this.openProfileSidebar();
    }
  }

  openProfileSidebar() {
    if (!this.currentUser) return;
    const drawer = document.getElementById('profile-sidebar-drawer');
    const backdrop = document.getElementById('profile-sidebar-backdrop');
    if (drawer) {
      drawer.classList.add('open');
      drawer.setAttribute('aria-hidden', 'false');
    }
    if (backdrop) backdrop.classList.add('open');
    this.applyTheme(this.theme);
  }

  closeProfileSidebar() {
    const drawer = document.getElementById('profile-sidebar-drawer');
    const backdrop = document.getElementById('profile-sidebar-backdrop');
    if (drawer) {
      drawer.classList.remove('open');
      drawer.setAttribute('aria-hidden', 'true');
    }
    if (backdrop) backdrop.classList.remove('open');
  }

  viewOwnProfileFromSidebar() {
    this.closeProfileSidebar();
    if (this.currentUser) {
      this.viewProfile(this.currentUser.username);
    }
  }

  openNotificationsFromSidebar() {
    this.closeProfileSidebar();
    const modal = document.getElementById('modal-notifications');
    if (modal) {
      this.loadNotifications();
      modal.showModal();
    }
  }

  async openFriendsModal() {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    const modal = document.getElementById('modal-friends');
    const body = document.getElementById('friends-modal-body');
    body.innerHTML = `<p style="text-align: center; padding: 2rem; color: var(--text-dim);">Loading your mutual friends...</p>`;
    modal.showModal();

    try {
      const res = await this.request('/friends');
      const friends = res.friends || [];

      if (friends.length === 0) {
        body.innerHTML = `
          <div style="text-align: center; padding: 2.5rem 1rem; color: var(--text-muted);">
            <div style="font-size: 2.4rem; margin-bottom: 0.6rem;">◉♥︎</div>
            <h4 style="color: var(--text-heading); margin-bottom: 0.4rem;">No mutual friends yet</h4>
            <p style="font-size: 0.86rem; color: var(--text-dim);">Users become Friends when you follow each other back! Follow members from the feed or discussion boards to connect.</p>
          </div>
        `;
        return;
      }

      body.innerHTML = `
        <p style="font-size: 0.82rem; color: var(--text-dim); margin-bottom: 0.9rem;">
          People you follow who follow you back (${friends.length})
        </p>
        <div>
          ${friends.map(f => {
            const avatar = f.avatar_url || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=100&q=80';
            return `
              <div class="friend-card-row">
                <div style="display: flex; align-items: center; gap: 0.75rem; cursor: pointer;" onclick="app.closeModal('modal-friends'); app.viewProfile('${this.escapeHtml(f.username)}')">
                  <img src="${this.escapeHtml(avatar)}" style="width: 44px; height: 44px; border-radius: 50%; object-fit: cover;">
                  <div>
                    <div style="font-weight: 800; color: var(--text-heading); font-size: 0.92rem;">${this.escapeHtml(f.display_name || f.username)}</div>
                    <div style="font-size: 0.78rem; color: var(--pink-soft);">@${this.escapeHtml(f.username)}</div>
                  </div>
                </div>
                <div style="display: flex; gap: 0.45rem;">
                  <button class="btn btn-primary btn-sm" onclick="app.closeModal('modal-friends'); app.startDirectMessageWithUser(${f.id})">✉︎ Message</button>
                  <button class="btn btn-secondary btn-sm" onclick="app.closeModal('modal-friends'); app.viewProfile('${this.escapeHtml(f.username)}')">Profile</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    } catch (err) {
      body.innerHTML = `<p style="color: var(--text-danger); padding: 1rem;">Failed to load friends: ${err.message}</p>`;
    }
  }

  openSettingsModal(tab = 'account') {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    this.settingsTab = tab;
    const modal = document.getElementById('modal-settings');
    const tabs = modal.querySelectorAll('.settings-tab-btn');
    const tabMap = ['account', 'general', 'notifications', 'music', 'security'];
    tabs.forEach((btn, idx) => {
      btn.classList.toggle('active', tabMap[idx] === tab);
    });
    this.renderSettingsTab();
    modal.showModal();
  }

  switchSettingsTab(tab, btnEl) {
    this.settingsTab = tab;
    const modal = document.getElementById('modal-settings');
    modal.querySelectorAll('.settings-tab-btn').forEach(b => b.classList.remove('active'));
    if (btnEl) btnEl.classList.add('active');
    this.renderSettingsTab();
  }

  renderSettingsTab() {
    const body = document.getElementById('settings-tab-body');
    const u = this.currentUser;
    if (!body || !u) return;

    if (this.settingsTab === 'account') {
      const zodiacSigns = ['', 'Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo', 'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces'];
      const zodiacOpts = zodiacSigns.map(s => `<option value="${s}" ${(u.zodiac_sign || '') === s ? 'selected' : ''}>${s || 'Select Star Sign (Optional)'}</option>`).join('');
      body.innerHTML = `
        <form onsubmit="app.saveSettingsAccount(event)">
          <div class="form-group">
            <label class="form-label">Username</label>
            <input type="text" id="settings-username" class="form-control" value="${this.escapeHtml(u.username)}" required>
            <span style="font-size: 0.74rem; color: var(--text-dim);">Letters, numbers, and underscores only (used for @tagging).</span>
          </div>
          <div class="form-group">
            <label class="form-label">Display Name</label>
            <input type="text" id="settings-display-name" class="form-control" value="${this.escapeHtml(u.display_name || '')}" required>
          </div>
          <div class="form-group">
            <label class="form-label">Star Sign ☆</label>
            <select id="settings-zodiac" class="form-control">${zodiacOpts}</select>
          </div>
          <div class="form-group">
            <label class="form-label">Account Email</label>
            <input type="email" id="settings-account-email" class="form-control" value="${this.escapeHtml(u.email || '')}" placeholder="you@example.com">
          </div>
          <div style="display: flex; gap: 0.65rem; flex-wrap: wrap;">
            <button type="submit" class="btn btn-primary" style="flex: 1;">Save Account Details ✓</button>
            <button type="button" class="btn btn-secondary" onclick="app.closeModal('modal-settings'); app.openEditProfileModal();">✎ Edit Avatar, Banner & Bio</button>
          </div>
        </form>
      `;
    } else if (this.settingsTab === 'general') {
      const isDark = this.theme === 'dark';
      const priv = Boolean(u.private_profile);
      const online = u.show_online_status !== false;
      body.innerHTML = `
        <div>
          <div class="settings-toggle-row">
            <div>
              <div style="font-weight: 700; color: var(--text-heading);">☾ Dark Mode</div>
              <div style="font-size: 0.78rem; color: var(--text-dim);">Switch between Twilight Dark Mode and Pastel Ombre Light Mode</div>
            </div>
            <button type="button" class="switch-pill ${isDark ? 'on' : ''}" onclick="app.toggleTheme(); app.renderSettingsTab();"></button>
          </div>
          <div class="settings-toggle-row">
            <div>
              <div style="font-weight: 700; color: var(--text-heading);">⚿ Private Watchlist Activity</div>
              <div style="font-size: 0.78rem; color: var(--text-dim);">Keep general profile activity details more discreet</div>
            </div>
            <button type="button" class="switch-pill ${priv ? 'on' : ''}" onclick="app.toggleSettingPref('private_profile', ${!priv}, 'general')"></button>
          </div>
          <div class="settings-toggle-row">
            <div>
              <div style="font-weight: 700; color: var(--text-heading);">● Show Active Status</div>
              <div style="font-size: 0.78rem; color: var(--text-dim);">Let mutual friends know when you are around</div>
            </div>
            <button type="button" class="switch-pill ${online ? 'on' : ''}" onclick="app.toggleSettingPref('show_online_status', ${!online}, 'general')"></button>
          </div>
          <div style="margin-top: 1.25rem; padding-top: 1rem; border-top: 1px solid var(--border-subtle);">
            <h4 style="font-size: 0.95rem; font-weight: 800; color: var(--text-heading); margin-bottom: 0.35rem;">⊘ Blocked Users</h4>
            <p style="font-size: 0.78rem; color: var(--text-dim); margin-bottom: 0.75rem;">Only visible to you. Blocked members cannot send you direct messages or view your direct chats.</p>
            <div id="settings-blocked-users-list"><p style="font-size: 0.82rem; color: var(--text-dim);">Loading...</p></div>
          </div>
        </div>
      `;
      this.loadSettingsBlockedUsers();
    } else if (this.settingsTab === 'notifications') {
      const master = u.notifications_enabled !== false;
      const likes = u.notif_likes !== false;
      const comments = u.notif_comments !== false;
      const msgs = u.notif_messages !== false;
      const mentions = u.notif_mentions !== false;
      body.innerHTML = `
        <div>
          <div class="settings-toggle-row" style="border-color: var(--border-pink);">
            <div>
              <div style="font-weight: 800; color: var(--text-heading);">⚑ Notifications Master Toggle</div>
              <div style="font-size: 0.78rem; color: var(--text-dim);">Turn all incoming HPLR notifications On or Off</div>
            </div>
            <button type="button" class="switch-pill ${master ? 'on' : ''}" onclick="app.toggleSettingPref('notifications_enabled', ${!master}, 'notifications')"></button>
          </div>

          <div style="opacity: ${master ? '1' : '0.55'}; transition: opacity 0.2s;">
            <div class="settings-toggle-row">
              <div>
                <div style="font-weight: 700; color: var(--text-heading);">♥︎ Likes</div>
                <div style="font-size: 0.78rem; color: var(--text-dim);">Notify when someone likes your posts or rom-com pitches</div>
              </div>
              <button type="button" class="switch-pill ${likes ? 'on' : ''}" ${master ? '' : 'disabled'} onclick="app.toggleSettingPref('notif_likes', ${!likes}, 'notifications')"></button>
            </div>
            <div class="settings-toggle-row">
              <div>
                <div style="font-weight: 700; color: var(--text-heading);">❝ Comments & Replies</div>
                <div style="font-size: 0.78rem; color: var(--text-dim);">Notify when someone comments on your posts, pitches, or threads</div>
              </div>
              <button type="button" class="switch-pill ${comments ? 'on' : ''}" ${master ? '' : 'disabled'} onclick="app.toggleSettingPref('notif_comments', ${!comments}, 'notifications')"></button>
            </div>
            <div class="settings-toggle-row">
              <div>
                <div style="font-weight: 700; color: var(--text-heading);">✉︎ Messages & Group Chats</div>
                <div style="font-size: 0.78rem; color: var(--text-dim);">Notify when someone sends you a DM or group message</div>
              </div>
              <button type="button" class="switch-pill ${msgs ? 'on' : ''}" ${master ? '' : 'disabled'} onclick="app.toggleSettingPref('notif_messages', ${!msgs}, 'notifications')"></button>
            </div>
            <div class="settings-toggle-row">
              <div>
                <div style="font-weight: 700; color: var(--text-heading);">@ @Mentions</div>
                <div style="font-size: 0.78rem; color: var(--text-dim);">Notify when another member tags @${this.escapeHtml(u.username)}</div>
              </div>
              <button type="button" class="switch-pill ${mentions ? 'on' : ''}" ${master ? '' : 'disabled'} onclick="app.toggleSettingPref('notif_mentions', ${!mentions}, 'notifications')"></button>
            </div>
          </div>
        </div>
      `;
    } else if (this.settingsTab === 'music') {
      body.innerHTML = `<p style="color: var(--text-dim); padding: 1.5rem; text-align: center;">Loading linked music apps &amp; playlists...</p>`;
      this.renderMusicSettingsTab();
    } else if (this.settingsTab === 'security') {
      body.innerHTML = `
        <form onsubmit="app.saveSettingsSecurity(event)">
          <div style="background: var(--bg-surface-subtle); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 0.85rem; margin-bottom: 1rem; font-size: 0.82rem; color: var(--text-muted);">
            ⚿ Verify your current password below to update/reset your email address or account password.
          </div>
          <div class="form-group">
            <label class="form-label">Current Password *</label>
            <input type="password" id="sec-current-password" class="form-control" placeholder="Enter current password..." required>
          </div>
          <div class="form-group">
            <label class="form-label">Reset / Update Email Address</label>
            <input type="email" id="sec-new-email" class="form-control" value="${this.escapeHtml(u.email || '')}" placeholder="new-email@example.com">
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0.75rem;">
            <div class="form-group">
              <label class="form-label">New Password (Optional)</label>
              <input type="password" id="sec-new-password" class="form-control" placeholder="8+ chars, 1 number, 1 special char">
            </div>
            <div class="form-group">
              <label class="form-label">Confirm New Password</label>
              <input type="password" id="sec-confirm-password" class="form-control" placeholder="Repeat new password...">
            </div>
          </div>
          <button type="submit" class="btn btn-primary" style="width: 100%;">Update Security Credentials ⚿</button>
        </form>
      `;
    }
  }

  async loadSettingsBlockedUsers() {
    const container = document.getElementById('settings-blocked-users-list');
    if (!container) return;
    try {
      const res = await this.request('/users_blocked/list');
      const blocked = res.blocked_users || [];
      if (blocked.length === 0) {
        container.innerHTML = `<div style="font-size: 0.84rem; color: var(--text-dim); padding: 0.6rem 0;">You have not blocked any users. ♥︎</div>`;
        return;
      }
      container.innerHTML = `
        <div style="display: flex; flex-direction: column; gap: 0.55rem;">
          ${blocked.map(b => `
            <div style="display: flex; align-items: center; justify-content: space-between; background: var(--bg-surface-subtle); padding: 0.5rem 0.85rem; border-radius: var(--radius-sm); border: 1px solid var(--border-subtle);">
              <div style="display: flex; align-items: center; gap: 0.6rem;">
                <img src="${this.escapeHtml(b.avatar_url || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=100&q=80')}" style="width: 30px; height: 30px; border-radius: 50%; object-fit: cover;">
                <span style="font-weight: 700; color: var(--text-heading); font-size: 0.88rem;">@${this.escapeHtml(b.username)}</span>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" onclick="app.unblockUserFromSettings(${b.id})">Unblock</button>
            </div>
          `).join('')}
        </div>
      `;
    } catch (err) {
      container.innerHTML = `<p style="color: var(--text-danger); font-size: 0.82rem;">${err.message}</p>`;
    }
  }

  async unblockUserFromSettings(targetId) {
    try {
      await this.request(`/users/${targetId}/block`, { method: 'POST' });
      this.showToast('User unblocked.');
      this.loadSettingsBlockedUsers();
    } catch (err) {
      alert(err.message);
    }
  }

  async saveSettingsAccount(e) {
    e.preventDefault();
    const username = document.getElementById('settings-username').value.trim();
    const display_name = document.getElementById('settings-display-name').value.trim();
    const zodiac_sign = document.getElementById('settings-zodiac') ? document.getElementById('settings-zodiac').value : '';
    const email = document.getElementById('settings-account-email').value.trim();
    try {
      const res = await this.request('/auth/settings', {
        method: 'PUT',
        body: { section: 'account', username, display_name, email, zodiac_sign }
      });
      this.currentUser = { ...this.currentUser, ...res.user };
      this.updateHeaderUI();
      this.showToast('Account details saved! ♥︎');
      this.renderSettingsTab();
    } catch (err) {
      alert(err.message);
    }
  }

  async toggleSettingPref(field, newVal, section) {
    try {
      const res = await this.request('/auth/settings', {
        method: 'PUT',
        body: { section, [field]: newVal }
      });
      this.currentUser = { ...this.currentUser, ...res.user };
      this.renderSettingsTab();
      this.showToast('Preference updated ✓');
    } catch (err) {
      alert(err.message);
    }
  }

  async saveSettingsSecurity(e) {
    e.preventDefault();
    const current_password = document.getElementById('sec-current-password').value;
    const email = document.getElementById('sec-new-email').value.trim();
    const new_password = document.getElementById('sec-new-password').value;
    const confirm_pw = document.getElementById('sec-confirm-password').value;

    if (new_password) {
      if (new_password !== confirm_pw) {
        return alert('New passwords do not match!');
      }
      const checks = this.validatePasswordClient(new_password);
      if (!checks.hasLen || !checks.hasNum || !checks.hasSpecial) {
        return alert('New password must be at least 8 characters and include at least 1 number and 1 special character.');
      }
    }

    try {
      const res = await this.request('/auth/security', {
        method: 'PUT',
        body: { current_password, email, new_password }
      });
      this.currentUser = { ...this.currentUser, ...res.user };
      this.showToast('Security credentials updated! ⚿✦');
      this.renderSettingsTab();
    } catch (err) {
      alert(err.message);
    }
  }

  // ==========================================================================
  // GAMES & CUSTOM QUIZZES PAGE
  // ==========================================================================
  setQuizTopicFilter(topicType, btnEl) {
    this.quizTopicFilter = topicType;
    document.querySelectorAll('[data-qtopic]').forEach(b => b.classList.remove('active'));
    if (btnEl) btnEl.classList.add('active');
    this.loadQuizzes();
  }

  async loadQuizzes() {
    const container = document.getElementById('quizzes-grid-container');
    if (!container) return;
    const q = (document.getElementById('quizzes-search-input')?.value || '').trim();
    const sort = document.getElementById('quizzes-sort-select')?.value || 'newest';
    try {
      const res = await this.request(`/quizzes?topic_type=${encodeURIComponent(this.quizTopicFilter)}&q=${encodeURIComponent(q)}&sort=${encodeURIComponent(sort)}`);
      const quizzes = res.quizzes || [];
      if (quizzes.length === 0) {
        container.innerHTML = `
          <div class="glass-card" style="grid-column: 1 / -1; text-align: center; padding: 3rem;">
            <div style="font-size: 2.2rem; color: var(--pink-primary); margin-bottom: 0.5rem;">✪</div>
            <h3 style="color: var(--text-heading); margin-bottom: 0.35rem;">No quizzes matched yet</h3>
            <p style="color: var(--text-dim); margin-bottom: 1rem;">Create the first community quiz on any movie, actor, tag, or romantic topic!</p>
            <button class="btn btn-primary btn-sm" onclick="app.openQuizBuilderModal()">Create a Quiz ✎</button>
          </div>
        `;
        return;
      }

      const typeNames = { media: 'Movie / TV', actor: 'Actor', tag: 'Tag', custom: 'Topic' };
      container.innerHTML = quizzes.map(qz => {
        const cover = qz.cover_image_url || 'https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=600&q=80';
        const topicText = qz.topic_label || qz.media_title || qz.actor_name || typeNames[qz.topic_type] || 'Custom Quiz';
        const isOwner = this.currentUser && this.currentUser.id === qz.author_id;
        const canEdit = isOwner || (this.currentUser && this.currentUser.role === 'admin');
        const canDel = isOwner || (this.currentUser && (this.currentUser.role === 'admin' || this.currentUser.role === 'moderator'));
        const safeAuthor = this.escapeHtml(qz.author_username || '').replace(/'/g, "\\'");

        return `
          <div class="quiz-card">
            <div class="quiz-cover-box" style="cursor: pointer;" onclick="app.openPlayQuizModal(${qz.id})">
              <img src="${this.escapeHtml(cover)}" class="quiz-cover-img" alt="${this.escapeHtml(qz.title)}">
              <span class="quiz-topic-badge">${this.escapeHtml(typeNames[qz.topic_type] || 'Topic')}: ${this.escapeHtml(topicText)}</span>
            </div>
            <div style="padding: 1rem; display: flex; flex-direction: column; gap: 0.5rem; flex: 1;">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.4rem;">
                <span style="font-size: 0.74rem; color: var(--text-dim); cursor: pointer;" onclick="app.viewProfile('${safeAuthor}')">
                  By <strong style="color: var(--pink-soft);">@${this.escapeHtml(qz.author_username)}</strong>
                </span>
                <span style="font-size: 0.74rem; color: var(--text-dim);">${qz.question_count || 0} Qs • ${qz.plays_count || 0} plays</span>
              </div>
              <h3 style="font-size: 1.05rem; font-weight: 800; color: var(--text-heading); cursor: pointer;" onclick="app.openPlayQuizModal(${qz.id})">
                ${this.escapeHtml(qz.title)} ${this.renderEditedTagHtml(qz)}
              </h3>
              <p style="font-size: 0.82rem; color: var(--text-muted); line-height: 1.45; flex: 1;">
                ${this.formatRichText((qz.description || 'Test your knowledge!').slice(0, 140))}
              </p>
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; padding-top: 0.55rem; border-top: 1px solid var(--border-subtle); flex-wrap: wrap;">
                <div style="display: flex; align-items: center; gap: 0.4rem;">
                  <button type="button" class="action-btn ${qz.user_liked ? 'active' : ''}" onclick="app.toggleLike('quiz', ${qz.id}, this)">
                    <span>${qz.user_liked ? '♥︎' : '♡'}</span> <span>${qz.likes_count || 0}</span>
                  </button>
                  <span style="font-size: 0.78rem; color: var(--text-dim);">❝ ${qz.comments_count || 0}</span>
                </div>
                <div style="display: flex; gap: 0.4rem; align-items: center;">
                  ${canEdit ? `<button type="button" class="btn btn-secondary btn-sm" onclick="app.openQuizBuilderModal(${qz.id})">✎ Edit</button>` : ''}
                  ${canDel ? `<button type="button" class="btn btn-danger btn-sm" onclick="app.deleteQuiz(${qz.id})">✕</button>` : ''}
                  <button type="button" class="btn btn-primary btn-sm" onclick="app.openPlayQuizModal(${qz.id})">Play Quiz ▶︎</button>
                </div>
              </div>
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      container.innerHTML = `<p style="color: var(--text-danger);">Failed to load quizzes: ${this.escapeHtml(err.message)}</p>`;
    }
  }

  async openQuizBuilderModal(quizId = null) {
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    try { await this.ensureCatalogLoaded(); } catch (e) {}
    try { await this.ensureActorsLoaded(); } catch (e) {}
    try {
      const tagsRes = await this.request('/tags');
      this._cachedQuizTags = tagsRes.tags || [];
    } catch (e) {
      this._cachedQuizTags = this._cachedQuizTags || [];
    }

    document.getElementById('quiz-edit-id').value = quizId || '';
    const titleEl = document.getElementById('quiz-builder-modal-title');
    const submitBtn = document.getElementById('quiz-builder-submit-btn');

    if (quizId) {
      titleEl.innerText = '✎ Edit Quiz';
      submitBtn.innerText = 'Save Quiz Changes ✓';
      try {
        const res = await this.request(`/quizzes/${quizId}?include_answers=1`);
        const qz = res.quiz;
        document.getElementById('quiz-title-input').value = qz.title || '';
        document.getElementById('quiz-desc-input').value = qz.description || '';
        document.getElementById('quiz-cover-input').value = qz.cover_image_url || '';
        document.getElementById('quiz-topic-type').value = qz.topic_type || 'custom';
        this.onQuizTopicTypeChange(qz);
        this.quizDraftQuestions = (res.questions || []).map(q => ({
          question_text: q.question_text || '',
          image_url: q.image_url || '',
          options: (q.options && q.options.length >= 2) ? [...q.options] : ['', '', '', ''],
          correct_index: Number.isInteger(q.correct_index) ? q.correct_index : 0,
          explanation: q.explanation || ''
        }));
      } catch (err) {
        return alert(err.message);
      }
    } else {
      titleEl.innerText = '✪ Create a Community Quiz';
      submitBtn.innerText = 'Publish Quiz to Games ✪';
      document.getElementById('quiz-title-input').value = '';
      document.getElementById('quiz-desc-input').value = '';
      document.getElementById('quiz-cover-input').value = '';
      document.getElementById('quiz-topic-type').value = 'custom';
      this.onQuizTopicTypeChange();
      this.quizDraftQuestions = [
        { question_text: '', image_url: '', options: ['', '', '', ''], correct_index: 0, explanation: '' },
        { question_text: '', image_url: '', options: ['', '', '', ''], correct_index: 0, explanation: '' }
      ];
    }

    this.renderQuizDraftQuestions();
    document.getElementById('modal-quiz-builder').showModal();
  }

  onQuizTopicTypeChange(existingQuiz = null) {
    const tType = document.getElementById('quiz-topic-type')?.value || 'custom';
    const wrap = document.getElementById('quiz-topic-dynamic-wrap');
    if (!wrap) return;

    if (tType === 'media') {
      const selId = existingQuiz ? existingQuiz.media_id : '';
      const opts = (this.catalogItems || []).map(m =>
        `<option value="${m.id}" ${Number(selId) === Number(m.id) ? 'selected' : ''}>${this.escapeHtml(m.title)} (${m.release_year || ''})</option>`
      ).join('');
      wrap.innerHTML = `
        <label class="form-label">Select Movie / TV Show *</label>
        <select id="quiz-topic-media-select" class="form-control">
          <option value="">Choose title from catalog...</option>
          ${opts}
        </select>
      `;
    } else if (tType === 'actor') {
      const selId = existingQuiz ? existingQuiz.actor_id : '';
      const opts = (this.actors || []).map(a =>
        `<option value="${a.id}" ${Number(selId) === Number(a.id) ? 'selected' : ''}>${this.escapeHtml(a.name)}</option>`
      ).join('');
      wrap.innerHTML = `
        <label class="form-label">Select Actor / Actress *</label>
        <select id="quiz-topic-actor-select" class="form-control">
          <option value="">Choose actor...</option>
          ${opts}
        </select>
      `;
    } else if (tType === 'tag') {
      const curLabel = existingQuiz ? (existingQuiz.topic_label || '') : '';
      const dlOpts = (this._cachedQuizTags || []).map(t => `<option value="${this.escapeHtml(t)}">`).join('');
      wrap.innerHTML = `
        <label class="form-label">Tag / Trope *</label>
        <input type="text" id="quiz-topic-custom-input" list="quiz-tags-datalist" class="form-control" value="${this.escapeHtml(curLabel)}" placeholder="Pick or type any tag (e.g. Enemies to Lovers)">
        <datalist id="quiz-tags-datalist">${dlOpts}</datalist>
      `;
    } else {
      const curLabel = existingQuiz ? (existingQuiz.topic_label || '') : '';
      wrap.innerHTML = `
        <label class="form-label">Custom Topic *</label>
        <input type="text" id="quiz-topic-custom-input" class="form-control" value="${this.escapeHtml(curLabel)}" placeholder="e.g. Iconic Rain Kisses, 2000s Soundtracks...">
      `;
    }
  }

  addQuizQuestionDraft() {
    if (this.quizDraftQuestions.length >= 30) {
      return alert('Maximum 30 questions per quiz.');
    }
    this.quizDraftQuestions.push({
      question_text: '',
      image_url: '',
      options: ['', '', '', ''],
      correct_index: 0,
      explanation: ''
    });
    this.renderQuizDraftQuestions();
  }

  removeQuizQuestionDraft(qIdx) {
    if (this.quizDraftQuestions.length <= 1) {
      return alert('A quiz needs at least 1 question.');
    }
    this.quizDraftQuestions.splice(qIdx, 1);
    this.renderQuizDraftQuestions();
  }

  updateQuizDraftField(qIdx, field, val) {
    if (!this.quizDraftQuestions[qIdx]) return;
    this.quizDraftQuestions[qIdx][field] = val;
    if (field === 'image_url') {
      const prev = document.getElementById(`quiz-q-img-preview-${qIdx}`);
      if (prev) {
        if (val.trim()) {
          prev.src = val.trim();
          prev.style.display = 'block';
        } else {
          prev.style.display = 'none';
        }
      }
    }
  }

  updateQuizDraftOption(qIdx, oIdx, val) {
    if (!this.quizDraftQuestions[qIdx]) return;
    this.quizDraftQuestions[qIdx].options[oIdx] = val;
  }

  addQuizDraftOption(qIdx) {
    const q = this.quizDraftQuestions[qIdx];
    if (!q || q.options.length >= 6) return;
    q.options.push('');
    this.renderQuizDraftQuestions();
  }

  removeQuizDraftOption(qIdx, oIdx) {
    const q = this.quizDraftQuestions[qIdx];
    if (!q || q.options.length <= 2) return;
    q.options.splice(oIdx, 1);
    if (q.correct_index >= q.options.length) q.correct_index = 0;
    this.renderQuizDraftQuestions();
  }

  async uploadQuizQuestionImage(fileInput, qIdx) {
    const file = fileInput && fileInput.files && fileInput.files[0];
    if (!file) return;
    const formData = new FormData();
    formData.append('file', file);
    try {
      this.showToast(`Uploading question ${qIdx + 1} picture...`);
      const res = await this.request('/upload', { method: 'POST', body: formData });
      this.quizDraftQuestions[qIdx].image_url = res.url;
      this.renderQuizDraftQuestions();
      this.showToast(`Uploaded picture for Question ${qIdx + 1}! ♥︎`);
    } catch (err) {
      alert(err.message);
    } finally {
      fileInput.value = '';
    }
  }

  renderQuizDraftQuestions() {
    const container = document.getElementById('quiz-questions-builder-list');
    if (!container) return;
    container.innerHTML = this.quizDraftQuestions.map((q, qIdx) => {
      const optsHtml = q.options.map((optVal, oIdx) => `
        <div style="display: flex; align-items: center; gap: 0.45rem; margin-bottom: 0.4rem;">
          <input type="radio" name="quiz-correct-${qIdx}" ${q.correct_index === oIdx ? 'checked' : ''} onchange="app.updateQuizDraftField(${qIdx}, 'correct_index', ${oIdx})" title="Mark as correct answer">
          <input type="text" class="form-control" style="flex: 1; padding: 0.42rem 0.65rem; font-size: 0.84rem;" value="${this.escapeHtml(optVal)}" oninput="app.updateQuizDraftOption(${qIdx}, ${oIdx}, this.value)" placeholder="Answer choice ${oIdx + 1}${q.correct_index === oIdx ? ' (Correct Answer)' : ''}">
          ${q.options.length > 2 ? `<button type="button" class="btn btn-secondary btn-sm" onclick="app.removeQuizDraftOption(${qIdx}, ${oIdx})" title="Remove option">✕</button>` : ''}
        </div>
      `).join('');

      return `
        <div class="quiz-question-draft">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.6rem;">
            <strong style="color: var(--pink-soft); font-size: 0.92rem;">Question ${qIdx + 1}</strong>
            <button type="button" class="btn btn-danger btn-sm" onclick="app.removeQuizQuestionDraft(${qIdx})">Remove</button>
          </div>
          <div class="form-group" style="margin-bottom: 0.65rem;">
            <input type="text" class="form-control" value="${this.escapeHtml(q.question_text)}" oninput="app.updateQuizDraftField(${qIdx}, 'question_text', this.value)" placeholder="Type your quiz question here..." required>
          </div>
          <div class="form-group" style="margin-bottom: 0.7rem;">
            <label class="form-label" style="font-size: 0.78rem;">Question Picture (Different image per question — URL or upload .jpeg, .png, .heif)</label>
            <div class="image-input-row">
              <input type="text" class="form-control" style="font-size: 0.82rem;" value="${this.escapeHtml(q.image_url)}" oninput="app.updateQuizDraftField(${qIdx}, 'image_url', this.value)" placeholder="Paste image/GIF URL or upload a file...">
              <label class="upload-btn-label">&#x2295; Upload<input type="file" accept="image/*,.heif,.heic,.jpeg,.jpg,.png,.gif,.webp" style="display:none;" onchange="app.uploadQuizQuestionImage(this, ${qIdx})"></label>
              ${q.image_url ? `<button type="button" class="btn btn-secondary btn-sm" onclick="app.updateQuizDraftField(${qIdx}, 'image_url', ''); app.renderQuizDraftQuestions();">Clear</button>` : ''}
            </div>
            <img id="quiz-q-img-preview-${qIdx}" src="${this.escapeHtml(q.image_url)}" class="quiz-draft-img-preview" style="display: ${q.image_url ? 'block' : 'none'};" alt="Question ${qIdx + 1} preview">
          </div>
          <div style="margin-bottom: 0.55rem;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.35rem;">
              <label class="form-label" style="font-size: 0.78rem; margin: 0;">Answer Options (select radio button for correct answer)</label>
              ${q.options.length < 6 ? `<button type="button" class="btn btn-secondary btn-sm" onclick="app.addQuizDraftOption(${qIdx})">+ Add Option</button>` : ''}
            </div>
            ${optsHtml}
          </div>
          <div>
            <input type="text" class="form-control" style="font-size: 0.8rem; padding: 0.38rem 0.65rem;" value="${this.escapeHtml(q.explanation || '')}" oninput="app.updateQuizDraftField(${qIdx}, 'explanation', this.value)" placeholder="Optional fun fact / explanation shown after answering...">
          </div>
        </div>
      `;
    }).join('');
  }

  async submitQuizForm(e) {
    e.preventDefault();
    const editId = document.getElementById('quiz-edit-id').value;
    const title = document.getElementById('quiz-title-input').value.trim();
    const description = document.getElementById('quiz-desc-input').value.trim();
    const cover_image_url = document.getElementById('quiz-cover-input').value.trim();
    const topic_type = document.getElementById('quiz-topic-type').value;

    let topic_label = '';
    let media_id = null;
    let actor_id = null;
    if (topic_type === 'media') {
      const sel = document.getElementById('quiz-topic-media-select');
      media_id = sel && sel.value ? parseInt(sel.value, 10) : null;
      const found = (this.catalogItems || []).find(m => m.id === media_id);
      topic_label = found ? found.title : '';
      if (!media_id) return alert('Please select a movie or TV show.');
    } else if (topic_type === 'actor') {
      const sel = document.getElementById('quiz-topic-actor-select');
      actor_id = sel && sel.value ? parseInt(sel.value, 10) : null;
      const found = (this.actors || []).find(a => a.id === actor_id);
      topic_label = found ? found.name : '';
      if (!actor_id) return alert('Please select an actor.');
    } else {
      topic_label = (document.getElementById('quiz-topic-custom-input')?.value || '').trim();
      if (!topic_label) return alert('Please enter a topic or tag for your quiz.');
    }

    const questions = this.quizDraftQuestions.map(q => ({
      question_text: (q.question_text || '').trim(),
      image_url: (q.image_url || '').trim(),
      options: (q.options || []).map(o => o.trim()).filter(Boolean),
      correct_index: q.correct_index || 0,
      explanation: (q.explanation || '').trim()
    }));

    try {
      if (editId) {
        await this.request(`/quizzes/${editId}`, {
          method: 'PUT',
          body: { title, description, cover_image_url, topic_type, topic_label, media_id, actor_id, questions }
        });
        this.showToast('Quiz updated! ✓');
      } else {
        await this.request('/quizzes', {
          method: 'POST',
          body: { title, description, cover_image_url, topic_type, topic_label, media_id, actor_id, questions }
        });
        this.showToast('Quiz published to Games! ✪♥︎');
      }
      this.closeModal('modal-quiz-builder');
      this.loadQuizzes();
    } catch (err) {
      alert(err.message);
    }
  }

  async deleteQuiz(quizId) {
    if (!confirm('Delete this quiz permanently?')) return;
    try {
      await this.request(`/quizzes/${quizId}`, { method: 'DELETE' });
      this.showToast('Quiz deleted.');
      this.loadQuizzes();
    } catch (err) {
      alert(err.message);
    }
  }

  async openPlayQuizModal(quizId) {
    const modal = document.getElementById('modal-play-quiz');
    const body = document.getElementById('play-quiz-modal-body');
    const titleEl = document.getElementById('play-quiz-modal-title');
    body.innerHTML = `<p style="padding: 2rem; text-align: center; color: var(--text-dim);">Loading quiz...</p>`;
    modal.showModal();

    try {
      const res = await this.request(`/quizzes/${quizId}`);
      this.activeQuizPlay = {
        quiz: res.quiz,
        questions: res.questions || [],
        comments: res.comments || [],
        answers: {},
        result: null
      };
      titleEl.innerText = `✪ ${res.quiz.title}`;
      this.renderPlayQuizModal();
    } catch (err) {
      body.innerHTML = `<p style="color: var(--text-danger);">${this.escapeHtml(err.message)}</p>`;
    }
  }

  selectQuizOption(qId, optIdx) {
    if (!this.activeQuizPlay || this.activeQuizPlay.result) return;
    this.activeQuizPlay.answers[qId] = optIdx;
    this.renderPlayQuizModal();
  }

  async submitPlayQuiz() {
    if (!this.activeQuizPlay) return;
    const { quiz, questions, answers } = this.activeQuizPlay;
    if (Object.keys(answers).length < questions.length) {
      if (!confirm(`You answered ${Object.keys(answers).length} of ${questions.length} questions. Submit anyway?`)) return;
    }
    try {
      const res = await this.request(`/quizzes/${quiz.id}/submit`, {
        method: 'POST',
        body: { answers }
      });
      this.activeQuizPlay.result = res;
      this.renderPlayQuizModal();
      this.loadQuizzes();
    } catch (err) {
      alert(err.message);
    }
  }

  replayActiveQuiz() {
    if (!this.activeQuizPlay) return;
    this.activeQuizPlay.answers = {};
    this.activeQuizPlay.result = null;
    this.renderPlayQuizModal();
  }

  renderPlayQuizModal() {
    const state = this.activeQuizPlay;
    const body = document.getElementById('play-quiz-modal-body');
    if (!state || !body) return;
    const { quiz, questions, comments, answers, result } = state;

    const resultBanner = result ? `
      <div class="quiz-score-banner">
        <div style="font-size: 2rem; font-weight: 800; color: var(--pink-primary);">${result.score} / ${result.total} (${result.percentage}%)</div>
        <div style="font-size: 1.15rem; font-weight: 800; color: var(--text-heading); margin-top: 0.25rem;">${this.escapeHtml(result.verdict)}</div>
        <div style="margin-top: 0.85rem; display: flex; gap: 0.6rem; justify-content: center; flex-wrap: wrap;">
          <button type="button" class="btn btn-primary btn-sm" onclick="app.replayActiveQuiz()">↻ Play Again</button>
        </div>
      </div>
    ` : '';

    const resMap = {};
    if (result && result.results) {
      result.results.forEach(r => { resMap[r.question_id] = r; });
    }

    const qHtml = questions.map((q, idx) => {
      const rInfo = resMap[q.id];
      const chosen = answers[q.id];
      const optsHtml = (q.options || []).map((opt, oIdx) => {
        let cls = 'quiz-option-btn';
        if (rInfo) {
          if (oIdx === rInfo.correct_index) cls += ' correct';
          else if (oIdx === rInfo.selected_index && !rInfo.is_correct) cls += ' wrong';
        } else if (chosen === oIdx) {
          cls += ' selected';
        }
        return `
          <button type="button" class="${cls}" ${rInfo ? 'disabled' : ''} onclick="app.selectQuizOption(${q.id}, ${oIdx})">
            <span style="width: 22px; text-align: center; font-weight: 800; color: var(--pink-primary);">${String.fromCharCode(65 + oIdx)}.</span>
            <span>${this.escapeHtml(opt)}</span>
          </button>
        `;
      }).join('');

      return `
        <div class="surface-card" style="margin-bottom: 1rem;">
          <div style="font-size: 0.78rem; font-weight: 800; color: var(--pink-soft); text-transform: uppercase; margin-bottom: 0.35rem;">Question ${idx + 1} of ${questions.length}</div>
          <h4 style="font-size: 1.05rem; color: var(--text-heading); line-height: 1.4;">${this.escapeHtml(q.question_text)}</h4>
          ${q.image_url ? `<img src="${this.escapeHtml(q.image_url)}" class="quiz-play-q-img" alt="Question ${idx + 1} visual">` : ''}
          <div style="display: flex; flex-direction: column; gap: 0.5rem; margin-top: 0.8rem;">
            ${optsHtml}
          </div>
          ${rInfo && rInfo.explanation ? `<div style="margin-top: 0.75rem; padding: 0.65rem 0.85rem; border-radius: var(--radius-sm); background: var(--bg-surface-subtle); font-size: 0.84rem; color: var(--text-muted);">✦ ${this.escapeHtml(rInfo.explanation)}</div>` : ''}
        </div>
      `;
    }).join('');

    const commentsHtml = (comments || []).map(c => {
      const isAuthor = this.currentUser && this.currentUser.id === c.author_id;
      const canDel = isAuthor || (this.currentUser && (this.currentUser.role === 'admin' || this.currentUser.role === 'moderator'));
      if (isAuthor) {
        this.registerEditableItem('quiz_comment', c.id, { content: c.content, parentId: quiz.id });
      }
      return `
        <div class="comment-row" style="padding: 0.65rem 0; border-bottom: 1px solid var(--border-subtle);">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem;">
            <strong style="font-size: 0.84rem; color: var(--text-heading);">@${this.escapeHtml(c.author_username)} ${this.renderEditedTagHtml(c)}</strong>
            <div style="display: flex; gap: 0.35rem;">
              ${isAuthor ? `<button type="button" class="btn btn-secondary btn-sm" onclick="app.openEditContentModal('quiz_comment', ${c.id})">✎</button>` : ''}
              ${canDel ? `<button type="button" class="btn btn-danger btn-sm" onclick="app.deleteQuizComment(${c.id}, ${quiz.id})">✕</button>` : ''}
            </div>
          </div>
          <div style="font-size: 0.86rem; color: var(--text-main); margin-top: 0.25rem;">${this.formatRichText(c.content)}</div>
        </div>
      `;
    }).join('');

    body.innerHTML = `
      <div style="margin-bottom: 1rem;">
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 0.5rem;">
          <span class="trope-tag">${this.escapeHtml(quiz.topic_label || quiz.media_title || quiz.actor_name || 'Quiz')}</span>
          <button type="button" class="action-btn ${quiz.user_liked ? 'active' : ''}" onclick="app.toggleLike('quiz', ${quiz.id}, this)">
            <span>${quiz.user_liked ? '♥︎' : '♡'}</span> <span>${quiz.likes_count || 0}</span>
          </button>
        </div>
        ${quiz.description ? `<p style="font-size: 0.9rem; color: var(--text-muted);">${this.formatRichText(quiz.description)}</p>` : ''}
      </div>
      ${resultBanner}
      ${qHtml}
      ${!result ? `<button type="button" class="btn btn-primary" style="width: 100%; margin-bottom: 1.5rem;" onclick="app.submitPlayQuiz()">Submit Quiz Answers ✪</button>` : ''}
      <div style="margin-top: 1.25rem; padding-top: 1rem; border-top: 1px solid var(--border-subtle);">
        <h4 style="font-size: 0.95rem; color: var(--text-heading); margin-bottom: 0.65rem;">❝ Quiz Comments (${comments.length})</h4>
        <form onsubmit="app.submitQuizComment(event, ${quiz.id})" style="display: flex; gap: 0.5rem; margin-bottom: 0.85rem;">
          <input type="text" id="quiz-comment-input" class="form-control" data-mentions="true" placeholder="Share your score or tag friends (@username)..." required>
          <button type="submit" class="btn btn-primary btn-sm">Comment</button>
        </form>
        <div>${commentsHtml || `<p style="font-size: 0.82rem; color: var(--text-dim);">No comments yet. Share your score!</p>`}</div>
      </div>
    `;
  }

  async submitQuizComment(e, quizId) {
    e.preventDefault();
    if (!this.currentUser) {
      this.openAuthModal('login');
      return;
    }
    const input = document.getElementById('quiz-comment-input');
    const content = input ? input.value.trim() : '';
    if (!content) return;
    try {
      await this.request(`/quizzes/${quizId}/comments`, { method: 'POST', body: { content } });
      await this.openPlayQuizModal(quizId);
      this.loadQuizzes();
    } catch (err) {
      alert(err.message);
    }
  }

  async deleteQuizComment(commentId, quizId) {
    try {
      await this.request(`/quiz_comments/${commentId}`, { method: 'DELETE' });
      await this.openPlayQuizModal(quizId);
      this.loadQuizzes();
    } catch (err) {
      alert(err.message);
    }
  }

  // ==========================================================================
  // LINKED MUSIC APPS & BACKGROUND PAGE PLAYER
  // ==========================================================================
  async renderMusicSettingsTab() {
    const body = document.getElementById('settings-tab-body');
    if (!body) return;
    try {
      const res = await this.request('/music/me');
      const links = res.links || [];
      const playlists = res.playlists || [];
      const autoplay = res.music_autoplay !== false;
      const meta = {
        spotify: { name: 'Spotify', icon: '♫', placeholder: 'Spotify display name / handle', urlHint: 'https://open.spotify.com/playlist/...' },
        apple_music: { name: 'Apple Music', icon: '', placeholder: 'Apple Music @handle or name', urlHint: 'https://music.apple.com/us/playlist/...' },
        youtube_music: { name: 'YouTube Music', icon: '▶︎', placeholder: 'YouTube Music channel / handle', urlHint: 'https://music.youtube.com/playlist?list=...' }
      };

      const providersHtml = links.map(lk => {
        const m = meta[lk.provider] || { name: lk.provider, icon: '♫', placeholder: 'Account handle' };
        const linked = Boolean(lk.is_connected);
        return `
          <div class="music-provider-card ${linked ? 'connected' : ''}">
            <div style="display: flex; justify-content: space-between; align-items: center;">
              <strong style="color: var(--text-heading); font-size: 0.92rem;">${m.icon} ${m.name}</strong>
              <span class="trope-tag" style="font-size: 0.68rem;">${linked ? '✓ Linked' : 'Not Linked'}</span>
            </div>
            <input type="text" id="music-link-label-${lk.provider}" class="form-control" style="padding: 0.38rem 0.6rem; font-size: 0.8rem;" value="${this.escapeHtml(lk.account_label || '')}" placeholder="${m.placeholder}">
            <input type="url" id="music-link-url-${lk.provider}" class="form-control" style="padding: 0.38rem 0.6rem; font-size: 0.8rem;" value="${this.escapeHtml(lk.profile_url || '')}" placeholder="Account URL (optional)">
            <div style="display: flex; gap: 0.4rem;">
              <button type="button" class="btn btn-primary btn-sm" style="flex: 1;" onclick="app.linkMusicProvider('${lk.provider}')">${linked ? 'Update Link' : 'Link Account'}</button>
              ${linked ? `<button type="button" class="btn btn-secondary btn-sm" onclick="app.unlinkMusicProvider('${lk.provider}')">Unlink</button>` : ''}
            </div>
          </div>
        `;
      }).join('');

      const playlistsHtml = playlists.length > 0 ? playlists.map(pl => {
        const pname = (meta[pl.provider] && meta[pl.provider].name) || pl.provider;
        const active = Boolean(pl.is_active);
        return `
          <div class="music-playlist-row ${active ? 'active-track' : ''}">
            <div style="min-width: 0; flex: 1;">
              <div style="font-weight: 800; color: var(--text-heading); font-size: 0.9rem;">${this.escapeHtml(pl.title)}</div>
              <div style="font-size: 0.76rem; color: var(--text-dim);">${pname}${active ? ' • Playing on your page ♥︎' : ''}</div>
            </div>
            <div style="display: flex; gap: 0.4rem; flex-wrap: wrap;">
              ${active
                ? `<button type="button" class="btn btn-secondary btn-sm" onclick="app.stopOwnPageMusic()">❚❚ Clear Active</button>`
                : `<button type="button" class="btn btn-primary btn-sm" onclick="app.activateMusicPlaylist(${pl.id})">▶︎ Set on My Page</button>`
              }
              <button type="button" class="btn btn-danger btn-sm" onclick="app.deleteMusicPlaylist(${pl.id})">✕</button>
            </div>
          </div>
        `;
      }).join('') : `<p style="font-size: 0.82rem; color: var(--text-dim);">No playlists saved yet. Add a playlist from Spotify, Apple Music, or YouTube Music below!</p>`;

      body.innerHTML = `
        <div>
          <h4 style="font-size: 0.95rem; font-weight: 800; color: var(--text-heading); margin-bottom: 0.35rem;">1. Link Your Music App Accounts</h4>
          <p style="font-size: 0.78rem; color: var(--text-dim); margin-bottom: 0.75rem;">Connect your Spotify, Apple Music, or YouTube Music account to showcase your romantic soundtrack on your profile page.</p>
          <div class="music-provider-grid">${providersHtml}</div>

          <h4 style="font-size: 0.95rem; font-weight: 800; color: var(--text-heading); margin-bottom: 0.45rem;">2. Add a Playlist for Page Background Music</h4>
          <form onsubmit="app.saveMusicPlaylist(event)" style="background: var(--bg-surface-subtle); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 0.85rem; margin-bottom: 1rem;">
            <div style="display: grid; grid-template-columns: 0.9fr 1.3fr; gap: 0.65rem; margin-bottom: 0.6rem;">
              <div>
                <label class="form-label" style="font-size: 0.78rem;">Music App *</label>
                <select id="music-playlist-provider" class="form-control" style="font-size: 0.82rem;">
                  <option value="spotify">Spotify</option>
                  <option value="apple_music">Apple Music</option>
                  <option value="youtube_music">YouTube Music</option>
                </select>
              </div>
              <div>
                <label class="form-label" style="font-size: 0.78rem;">Playlist / Vibe Title *</label>
                <input type="text" id="music-playlist-title" class="form-control" style="font-size: 0.82rem;" placeholder="e.g. Rainy Day Slow Burn" required>
              </div>
            </div>
            <div class="form-group" style="margin-bottom: 0.6rem;">
              <label class="form-label" style="font-size: 0.78rem;">Playlist / Album / Track Link *</label>
              <input type="url" id="music-playlist-url" class="form-control" style="font-size: 0.82rem;" placeholder="https://open.spotify.com/playlist/... or music.apple.com/... or music.youtube.com/playlist?list=..." required>
            </div>
            <button type="submit" class="btn btn-primary btn-sm" style="width: 100%;">Save &amp; Set as My Page Soundtrack ♫</button>
          </form>

          <h4 style="font-size: 0.95rem; font-weight: 800; color: var(--text-heading); margin-bottom: 0.45rem;">3. Your Saved Playlists (${playlists.length})</h4>
          <div style="display: flex; flex-direction: column; gap: 0.5rem; margin-bottom: 1rem;">${playlistsHtml}</div>

          <div class="settings-toggle-row">
            <div>
              <div style="font-weight: 700; color: var(--text-heading);">♫ Auto-Load Soundtrack on My Page</div>
              <div style="font-size: 0.76rem; color: var(--text-dim);">Automatically open the background player when members visit your profile page</div>
            </div>
            <button type="button" class="switch-pill ${autoplay ? 'on' : ''}" onclick="app.toggleMusicAutoplay(${!autoplay})"></button>
          </div>
        </div>
      `;
    } catch (err) {
      body.innerHTML = `<p style="color: var(--text-danger);">${this.escapeHtml(err.message)}</p>`;
    }
  }

  async linkMusicProvider(provider) {
    const account_label = (document.getElementById(`music-link-label-${provider}`)?.value || '').trim();
    const profile_url = (document.getElementById(`music-link-url-${provider}`)?.value || '').trim();
    try {
      await this.request('/music/links', { method: 'POST', body: { provider, account_label, profile_url } });
      this.showToast('Music account linked! ♫♥︎');
      this.renderMusicSettingsTab();
      if (this.currentView === 'profile' && this.viewingUsername === this.currentUser?.username) {
        this.viewProfile(this.currentUser.username);
      }
    } catch (err) {
      alert(err.message);
    }
  }

  async unlinkMusicProvider(provider) {
    try {
      await this.request(`/music/links/${provider}`, { method: 'DELETE' });
      this.showToast('Music account unlinked.');
      this.renderMusicSettingsTab();
      if (this.currentView === 'profile' && this.viewingUsername === this.currentUser?.username) {
        this.viewProfile(this.currentUser.username);
      }
    } catch (err) {
      alert(err.message);
    }
  }

  async saveMusicPlaylist(e) {
    e.preventDefault();
    const provider = document.getElementById('music-playlist-provider').value;
    const title = document.getElementById('music-playlist-title').value.trim();
    const playlist_url = document.getElementById('music-playlist-url').value.trim();
    try {
      const res = await this.request('/music/playlists', {
        method: 'POST',
        body: { provider, title, playlist_url, activate: true }
      });
      this.showToast(`"${res.playlist.title}" is now set as your page soundtrack! ♫`);
      await this.renderMusicSettingsTab();
      if (this.currentUser) {
        this.showBackgroundMusicDock(this.currentUser.display_name || this.currentUser.username, this.currentUser.username, res.playlist, true);
        if (this.currentView === 'profile' && this.viewingUsername === this.currentUser.username) {
          this.viewProfile(this.currentUser.username);
        }
      }
    } catch (err) {
      alert(err.message);
    }
  }

  async activateMusicPlaylist(plId) {
    try {
      const res = await this.request(`/music/playlists/${plId}/activate`, { method: 'PUT' });
      this.showToast(`Now playing "${res.playlist.title}" on your page! ♫`);
      await this.renderMusicSettingsTab();
      if (this.currentUser) {
        this.showBackgroundMusicDock(this.currentUser.display_name || this.currentUser.username, this.currentUser.username, res.playlist, true);
        if (this.currentView === 'profile' && this.viewingUsername === this.currentUser.username) {
          this.viewProfile(this.currentUser.username);
        }
      }
    } catch (err) {
      alert(err.message);
    }
  }

  async stopOwnPageMusic() {
    try {
      await this.request('/music/stop', { method: 'POST' });
      this.closeBackgroundMusicDock();
      this.showToast('Cleared active page soundtrack.');
      await this.renderMusicSettingsTab();
      if (this.currentView === 'profile' && this.viewingUsername === this.currentUser?.username) {
        this.viewProfile(this.currentUser.username);
      }
    } catch (err) {
      alert(err.message);
    }
  }

  async deleteMusicPlaylist(plId) {
    try {
      await this.request(`/music/playlists/${plId}`, { method: 'DELETE' });
      this.showToast('Playlist removed.');
      await this.renderMusicSettingsTab();
      if (this.currentView === 'profile' && this.viewingUsername === this.currentUser?.username) {
        this.viewProfile(this.currentUser.username);
      }
    } catch (err) {
      alert(err.message);
    }
  }

  async toggleMusicAutoplay(newVal) {
    try {
      await this.request('/music/preferences', { method: 'PUT', body: { music_autoplay: newVal } });
      if (this.currentUser) this.currentUser.music_autoplay = newVal;
      this.showToast(`Page music auto-load ${newVal ? 'enabled' : 'disabled'} ✓`);
      this.renderMusicSettingsTab();
    } catch (err) {
      alert(err.message);
    }
  }

  playUserPageMusic(username) {
    if (this._lastProfileMusicPayload && this._lastProfileMusicPayload.username === username) {
      const p = this._lastProfileMusicPayload;
      this.showBackgroundMusicDock(p.display_name, p.username, p.playlist, true);
    }
  }

  showBackgroundMusicDock(displayName, username, playlist, tryAutoplay = false) {
    const dock = document.getElementById('bg-music-dock');
    if (!dock || !playlist || !playlist.embed_url) return;

    let src = playlist.embed_url;
    if (tryAutoplay && playlist.provider === 'youtube_music' && !src.includes('autoplay=')) {
      src += (src.includes('?') ? '&' : '?') + 'autoplay=1';
    } else if (tryAutoplay && playlist.provider === 'apple_music' && !src.includes('autoplay=')) {
      src += (src.includes('?') ? '&' : '?') + 'autoplay=true';
    }

    const provNames = { spotify: 'Spotify', apple_music: 'Apple Music', youtube_music: 'YouTube Music' };
    const height = playlist.provider === 'apple_music' ? 175 : 152;
    this.currentPageMusic = { username, playlist };

    dock.classList.remove('minimized');
    dock.style.display = 'block';
    dock.innerHTML = `
      <div class="bg-music-dock-header">
        <div style="min-width: 0; flex: 1;">
          <div style="font-size: 0.72rem; font-weight: 800; color: var(--pink-soft);">♫ ${this.escapeHtml(provNames[playlist.provider] || playlist.provider)} • @${this.escapeHtml(username)}'s Page</div>
          <div style="font-size: 0.84rem; font-weight: 700; color: var(--text-heading); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${this.escapeHtml(playlist.title)}</div>
        </div>
        <div style="display: flex; gap: 0.3rem; flex-shrink: 0;">
          <a href="${this.escapeHtml(playlist.playlist_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm" style="padding: 0.2rem 0.45rem;" title="Open in ${this.escapeHtml(provNames[playlist.provider] || 'Music App')}">↗</a>
          <button type="button" class="btn btn-secondary btn-sm" style="padding: 0.2rem 0.45rem;" onclick="document.getElementById('bg-music-dock').classList.toggle('minimized')" title="Minimize / Expand">▾</button>
          <button type="button" class="btn btn-secondary btn-sm" style="padding: 0.2rem 0.45rem;" onclick="app.closeBackgroundMusicDock()" title="Stop & Close">✕</button>
        </div>
      </div>
      <div class="bg-music-dock-frame-wrap">
        <iframe
          src="${this.escapeHtml(src)}"
          width="100%"
          height="${height}"
          frameborder="0"
          allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
          loading="lazy"
          style="border-radius: 10px; background: rgba(0,0,0,0.2);"></iframe>
      </div>
    `;
  }

  closeBackgroundMusicDock() {
    const dock = document.getElementById('bg-music-dock');
    if (dock) {
      dock.style.display = 'none';
      dock.innerHTML = '';
    }
    this.currentPageMusic = null;
  }
}

// Global App Instance
window.app = new HPLRApp();
