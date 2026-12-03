/**
 * NEXTFOUND – business idea proposal community. Single-file app for file:// compatibility.
 * No ES modules: works when opening index.html directly.
 */

(function () {
  "use strict";

  // --- State ---
  const userState = {
    isAuthenticated: false,
    name: "",
    role: null,
    email: "",
    username: "",
    verification_status: ""
  };

  const API = (window.API_BASE || "") + "/api";

  function apiCall(path, options) {
    var token = localStorage.getItem("nextfound_token");
    var headers = options && options.headers || {};
    if (token) headers["Authorization"] = "Bearer " + token;
    if (options && options.body && typeof options.body === "object" && !(options.body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
    }
    var init = { headers: Object.assign({}, headers) };
    if (options) {
      if (options.method) init.method = options.method;
      if (options.body) init.body = options.body instanceof FormData ? options.body : JSON.stringify(options.body);
    }
    return fetch(API + path, init).then(function (r) {
      if (!r.ok) return r.json().then(function (j) { throw new Error(j.error || "Request failed"); });
      return r.json();
    });
  }

  function loginFromApiUser(u) {
    userState.isAuthenticated = true;
    userState.name = u.name || "";
    userState.role = u.role || null;
    userState.email = u.email || "";
    userState.username = u.username || "";
    userState.verification_status = u.verification_status || "";
  }

  function restoreSession() {
    var token = localStorage.getItem("nextfound_token");
    if (!token) return Promise.resolve(false);
    return apiCall("/auth/me").then(function (user) {
      loginFromApiUser(user);
      return Promise.all([loadSpaces(), loadFeed()]);
    }).then(function () {
      startNotifPolling();
      return true;
    }).catch(function () {
      localStorage.removeItem("nextfound_token");
      return false;
    });
  }

  const ANONYMOUS_SECTION = "Anonymous Ideas";
  const FEEDBACK_SECTION = "Feedback & Questions";

  const SECTION_CONFIG = {
    "Idea Pitches": { membersOnly: false },
    "Feedback & Questions": { membersOnly: false },
    "Anonymous Ideas": { membersOnly: true }
  };

  const ALL_SECTIONS = ["Idea Pitches", FEEDBACK_SECTION, ANONYMOUS_SECTION];

  // Cache loaded from API
  let spaces = [];
  let posts = [];   // posts for current space/section
  let homeFeed = []; // posts for home tab

  function loadSpaces() {
    return apiCall("/spaces").then(function (data) {
      spaces = data.map(function (s) {
        var sections = (s.sections && s.sections.length) ? s.sections : ALL_SECTIONS;
        return Object.assign({}, s, { sections: sections });
      });
    }).catch(function () {});
  }

  function loadPosts(spaceId, section) {
    var path = "/posts?spaceId=" + encodeURIComponent(spaceId);
    if (section) path += "&section=" + encodeURIComponent(section);
    return apiCall(path).then(function (data) {
      posts = data.map(normalizePost);
    }).catch(function () { posts = []; });
  }

  function loadFeed() {
    return apiCall("/posts/feed").then(function (data) {
      homeFeed = data.map(normalizePost);
    }).catch(function () { homeFeed = []; });
  }

  // Normalize server snake_case to camelCase for rendering
  function normalizePost(p) {
    return {
      id: p.id,
      spaceId: p.space_id,
      section: p.section,
      title: p.title,
      content: p.content,
      authorName: p.author_name,
      // Present only in responses to admins
      realAuthorName: p.real_author_name || null,
      authorIp: p.author_ip || null,
      authorRole: p.author_role,
      isAnonymous: !!p.is_anonymous,
      createdAt: p.created_at
    };
  }

  function logout() {
    localStorage.removeItem("nextfound_token");
    userState.isAuthenticated = false;
    userState.name = "";
    userState.role = null;
    userState.email = "";
    userState.username = "";
    userState.verification_status = "";
  }

  function canUserPostInSection(sectionName) {
    const config = SECTION_CONFIG[sectionName];
    if (!config || !config.membersOnly) return true;
    return userState.role !== "mentor";
  }

  function isMembersOnlySection(sectionName) {
    return (SECTION_CONFIG[sectionName] && SECTION_CONFIG[sectionName].membersOnly) || false;
  }

  function createPost(payload) {
    return apiCall("/posts", {
      method: "POST",
      body: {
        spaceId: payload.spaceId,
        section: payload.section,
        title: payload.title,
        content: payload.content,
        isAnonymous: payload.isAnonymous
      }
    }).then(function (post) {
      var normalized = normalizePost(post);
      posts.unshift(normalized);
      homeFeed.unshift(normalized);
      appViewState.justPostedId = normalized.id;
      setTimeout(function () { appViewState.justPostedId = null; }, 800);
      return normalized;
    });
  }

  function getSpacesForUser() {
    return spaces;
  }

  function defaultSectionForSpace(space) {
    return (space && space.sections && space.sections.length) ? space.sections[0] : ALL_SECTIONS[0];
  }

  function getPostsForSpace() {
    return posts;
  }

  function getHomeFeed() {
    return homeFeed;
  }

  function getFeedbackFeed() {
    return homeFeed.filter(function (p) {
      return p.section === FEEDBACK_SECTION || p.section === ANONYMOUS_SECTION;
    });
  }

  // --- App ---
  const appRoot = document.getElementById("app-root");
  const appViewState = {
    activeTab: "home",
    activeSpaceId: null,
    activeSection: ALL_SECTIONS[0],
    notifications: [],
    unreadCount: 0,
    pendingGoogleAccount: null,
    useDevForm: false,
    authScreen: "choose",
    authProvider: null,
    adminFilter: "all",
    adminTab: "users",
    adminUsers: [],
    adminUserSearch: "",
    adminPostSearch: "",
    showCreateBoardForm: false,
    expandedComments: {},   // postId -> true/false
    commentsByPost: {}      // postId -> comment[]
  };

  let notifPollTimer = null;

  function pushNotification(msg) {
    const t = new Date().toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    appViewState.notifications.unshift({ message: msg, timestamp: t });
    if (appViewState.notifications.length > 20) appViewState.notifications.pop();
  }

  function loadNotifications() {
    return apiCall("/notifications").then(function (data) {
      appViewState.notifications = data;
      appViewState.unreadCount = data.filter(function (n) { return !n.is_read; }).length;
    }).catch(function () {});
  }

  function markNotificationRead(id) {
    return apiCall("/notifications/" + id + "/read", { method: "PATCH" }).then(function () {
      appViewState.notifications.forEach(function (n) {
        if (n.id === id) n.is_read = 1;
      });
      appViewState.unreadCount = appViewState.notifications.filter(function (n) { return !n.is_read; }).length;
    }).catch(function () {});
  }

  function markAllNotificationsRead() {
    return apiCall("/notifications/read-all", { method: "PATCH" }).then(function () {
      appViewState.notifications.forEach(function (n) { n.is_read = 1; });
      appViewState.unreadCount = 0;
    }).catch(function () {});
  }

  function startNotifPolling() {
    if (notifPollTimer) return;
    loadNotifications().then(render);
    notifPollTimer = setInterval(function () {
      if (!userState.isAuthenticated) return stopNotifPolling();
      var before = appViewState.unreadCount;
      loadNotifications().then(function () {
        // Re-render the tab badge without full re-render
        var badge = document.querySelector(".notif-badge");
        if (badge) {
          badge.textContent = appViewState.unreadCount > 0 ? String(appViewState.unreadCount) : "";
          badge.style.display = appViewState.unreadCount > 0 ? "inline-block" : "none";
          if (appViewState.unreadCount > before) {
            badge.classList.remove("bump");
            void badge.offsetWidth;
            badge.classList.add("bump");
          }
        }
      });
    }, 15000);
  }

  function stopNotifPolling() {
    if (notifPollTimer) { clearInterval(notifPollTimer); notifPollTimer = null; }
  }

  function loadComments(postId) {
    return apiCall("/posts/" + postId + "/comments").then(function (data) {
      appViewState.commentsByPost[postId] = data;
    }).catch(function () { appViewState.commentsByPost[postId] = []; });
  }

  function submitComment(postId, content, isAnonymous, onDone) {
    return apiCall("/posts/" + postId + "/comments", {
      method: "POST",
      body: { content: content, isAnonymous: isAnonymous }
    }).then(function (comment) {
      if (!appViewState.commentsByPost[postId]) appViewState.commentsByPost[postId] = [];
      appViewState.commentsByPost[postId].push(comment);
      if (onDone) onDone();
    }).catch(function (e) {
      alert(e.message || "Failed to post comment");
    });
  }

  function setActiveTab(tab) {
    appViewState.activeTab = tab;
    if (tab === "notifications") {
      loadNotifications().then(render);
    } else {
      render();
    }
  }

  function setActiveSpace(spaceId) {
    var space = spaces.filter(function (s) { return s.id === spaceId; })[0];
    appViewState.activeSpaceId = spaceId;
    appViewState.activeSection = defaultSectionForSpace(space);
    appViewState.activeTab = "spaces";
    posts = [];
    render();
    loadPosts(spaceId, appViewState.activeSection).then(render);
  }

  function setActiveSection(section) {
    appViewState.activeSection = section;
    posts = [];
    render();
    if (appViewState.activeSpaceId) {
      loadPosts(appViewState.activeSpaceId, section).then(render);
    }
  }

  var THEME_STORAGE_KEY = "nextfound_theme";

  function getStoredTheme() {
    try { return localStorage.getItem(THEME_STORAGE_KEY); } catch (e) { return null; }
  }

  function systemPrefersDark() {
    return typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  function isDarkActive() {
    var stored = getStoredTheme();
    if (stored === "dark") return true;
    if (stored === "light") return false;
    return systemPrefersDark();
  }

  function setTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    try { localStorage.setItem(THEME_STORAGE_KEY, theme); } catch (e) {}
    applyAccent(getStoredAccent());
  }

  function clearThemeOverride() {
    document.documentElement.removeAttribute("data-theme");
    try { localStorage.removeItem(THEME_STORAGE_KEY); } catch (e) {}
    applyAccent(getStoredAccent());
  }

  function handleThemeToggleClick() {
    setTheme(isDarkActive() ? "light" : "dark");
    render();
  }

  var ACCENT_STORAGE_KEY = "nextfound_accent";
  var ACCENT_PRESETS = {
    violet: { label: "Violet", light: { primary: "#6c4dff", hover: "#4b2fd6", light: "#ece8ff" }, dark: { primary: "#8d74ff", hover: "#a793ff", light: "rgba(141,116,255,0.2)" } },
    coral:  { label: "Coral",  light: { primary: "#e8452f", hover: "#c23420", light: "#ffe9e5" }, dark: { primary: "#ff8573", hover: "#ffa093", light: "rgba(255,133,115,0.18)" } },
    green:  { label: "Green",  light: { primary: "#0f9d73", hover: "#0b7a55", light: "#dcf8ec" }, dark: { primary: "#4be8b5", hover: "#7ff0c9", light: "rgba(75,232,181,0.16)" } },
    blue:   { label: "Blue",   light: { primary: "#2563eb", hover: "#1d4ed8", light: "#e3ecff" }, dark: { primary: "#6f9bff", hover: "#93b2ff", light: "rgba(111,155,255,0.2)" } },
    ink:    { label: "Ink",    light: { primary: "#1e1b3a", hover: "#000000", light: "#ece8ff" }, dark: { primary: "#c9c4ff", hover: "#e3e0ff", light: "rgba(201,196,255,0.2)" } }
  };

  function getStoredAccent() {
    try { return localStorage.getItem(ACCENT_STORAGE_KEY) || "violet"; } catch (e) { return "violet"; }
  }

  function applyAccent(id) {
    var preset = ACCENT_PRESETS[id] || ACCENT_PRESETS.violet;
    var vals = preset[isDarkActive() ? "dark" : "light"];
    var root = document.documentElement.style;
    root.setProperty("--color-primary", vals.primary);
    root.setProperty("--color-primary-hover", vals.hover);
    root.setProperty("--color-primary-light", vals.light);
    root.setProperty("--color-on-primary", (id === "ink" && isDarkActive()) ? "#12102a" : "#ffffff");
  }

  function setAccent(id) {
    try { localStorage.setItem(ACCENT_STORAGE_KEY, id); } catch (e) {}
    applyAccent(id);
  }

  function showFormError(form, message) {
    var banner = form.querySelector(".form-error-banner");
    if (!banner) {
      banner = el("div", "form-error-banner");
      form.insertBefore(banner, form.firstChild);
    }
    banner.textContent = message;
  }

  function clearFormError(form) {
    var banner = form.querySelector(".form-error-banner");
    if (banner) banner.parentNode.removeChild(banner);
  }

  function markFieldError(field) {
    if (!field) return;
    var wrap = field.closest && field.closest(".form-field");
    if (wrap) wrap.classList.add("has-error");
  }

  function attachFieldErrorClearing(form) {
    form.addEventListener("input", function (e) {
      var wrap = e.target.closest && e.target.closest(".form-field");
      if (wrap) wrap.classList.remove("has-error");
      clearFormError(form);
    });
  }

  function handleLoginSubmit(ev) {
    ev.preventDefault();
    var f = ev.target;
    clearFormError(f);
    var login = (f.login && f.login.value || f.email && f.email.value || "").trim();
    var password = f.password && f.password.value;

    if (!login || !password) {
      if (!login) markFieldError(f.login);
      if (!password) markFieldError(f.password);
      showFormError(f, "Email or username and password required.");
      return;
    }

    apiCall("/auth/login", { method: "POST", body: { login: login, password: password } })
      .then(function (res) {
        localStorage.setItem("nextfound_token", res.token);
        loginFromApiUser(res.user);
        appViewState.authScreen = "choose";
        appViewState.activeTab = "home";
        return Promise.all([loadSpaces(), loadFeed()]);
      }).then(function () {
        var ds = getSpacesForUser()[0];
        appViewState.activeSpaceId = ds ? ds.id : null;
        appViewState.activeSection = defaultSectionForSpace(ds);
        startNotifPolling();
        render();
      })
      .catch(function (e) {
        showFormError(f, e.message || "Login failed");
      });
  }

  function handleSignupSubmit(ev) {
    ev.preventDefault();
    var f = ev.target;
    clearFormError(f);
    var email = (f.email && f.email.value || "").trim();
    var password = f.password && f.password.value;
    var name = (f.name && f.name.value || "").trim();
    var role = f.role && f.role.value;
    var username = (f.username && f.username.value || "").trim();

    if (!email || !password || !name || !role) {
      if (!email) markFieldError(f.email);
      if (!password) markFieldError(f.password);
      if (!name) markFieldError(f.name);
      if (!role) markFieldError(f.role);
      showFormError(f, "Please fill in all required fields.");
      return;
    }
    if (!(f.acceptTerms && f.acceptTerms.checked)) {
      showFormError(f, "Please confirm you are 13 or older and agree to the Terms of Service and Privacy Policy.");
      return;
    }

    var body = { email: email, password: password, name: name, role: role, acceptTerms: true };
    if (username) body.username = username;

    apiCall("/auth/signup", { method: "POST", body: body })
      .then(function (res) {
        localStorage.setItem("nextfound_token", res.token);
        loginFromApiUser(res.user);
        appViewState.authScreen = "choose";
        appViewState.activeTab = "home";
        if (res.message) pushNotification(res.message);
        return Promise.all([loadSpaces(), loadFeed()]);
      }).then(function () {
        var ds = getSpacesForUser()[0];
        appViewState.activeSpaceId = ds ? ds.id : null;
        appViewState.activeSection = defaultSectionForSpace(ds);
        startNotifPolling();
        render();
      })
      .catch(function (e) {
        showFormError(f, e.message || "Signup failed");
      });
  }

  function decodeJwtPayload(token) {
    try {
      var base64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      var json = decodeURIComponent(atob(base64).split("").map(function (c) {
        return "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2);
      }).join(""));
      return JSON.parse(json);
    } catch (e) {
      return {};
    }
  }

  function handleGoogleCredentialResponse(response) {
    var idToken = response && response.credential;
    if (!idToken) return;
    var claims = decodeJwtPayload(idToken);
    apiCall("/auth/google", { method: "POST", body: { id_token: idToken } })
      .then(function (res) {
        localStorage.setItem("nextfound_token", res.token);
        loginFromApiUser(res.user);
        appViewState.authScreen = "choose";
        appViewState.activeTab = "home";
        return Promise.all([loadSpaces(), loadFeed()]);
      }).then(function () {
        var ds = getSpacesForUser()[0];
        appViewState.activeSpaceId = ds ? ds.id : null;
        appViewState.activeSection = defaultSectionForSpace(ds);
        startNotifPolling();
        render();
      })
      .catch(function (e) {
        if (e.message && e.message.indexOf("New user") !== -1) {
          appViewState.pendingGoogleAccount = { name: claims.name || "User", email: claims.email || "", token: idToken };
          render();
        } else {
          alert(e.message || "Google sign-in failed");
        }
      });
  }

  function handleCompleteGoogleProfileSubmit(ev) {
    ev.preventDefault();
    var f = ev.target;
    var pending = appViewState.pendingGoogleAccount;
    if (!pending || !pending.token) { alert("Session expired. Please try again."); render(); return; }
    clearFormError(f);

    var role = f.role && f.role.value;
    var username = (f.username && f.username.value || "").trim();

    if (!role) {
      markFieldError(f.role);
      showFormError(f, "Please choose a role.");
      return;
    }
    if (!(f.acceptTerms && f.acceptTerms.checked)) {
      showFormError(f, "Please confirm you are 13 or older and agree to the Terms of Service and Privacy Policy.");
      return;
    }

    var body = { id_token: pending.token, name: pending.name || "", role: role, acceptTerms: true };
    if (username) body.username = username;

    apiCall("/auth/google", { method: "POST", body: body })
      .then(function (res) {
        localStorage.setItem("nextfound_token", res.token);
        loginFromApiUser(res.user);
        appViewState.pendingGoogleAccount = null;
        appViewState.authScreen = "choose";
        appViewState.activeTab = "home";
        if (res.message) pushNotification(res.message);
        return Promise.all([loadSpaces(), loadFeed()]);
      }).then(function () {
        var ds = getSpacesForUser()[0];
        appViewState.activeSpaceId = ds ? ds.id : null;
        appViewState.activeSection = defaultSectionForSpace(ds);
        startNotifPolling();
        render();
      })
      .catch(function (e) {
        showFormError(f, e.message || "Signup failed");
      });
  }

  function initGoogleButton(containerId, attempt) {
    attempt = attempt || 0;
    var ac = window.AUTH_CONFIG || {};
    if (!ac.googleClientId) return;
    var G = window.google;
    if (!G || !G.accounts || !G.accounts.id) {
      if (attempt < 10) setTimeout(function () { initGoogleButton(containerId, attempt + 1); }, 300);
      return;
    }
    var container = document.getElementById(containerId);
    if (!container) return;
    G.accounts.id.initialize({ client_id: ac.googleClientId, callback: handleGoogleCredentialResponse });
    G.accounts.id.renderButton(container, { theme: "outline", size: "large", width: 280, locale: "en" });
  }

  function handleLogoutClick() {
    stopNotifPolling();
    logout();
    appViewState.pendingGoogleAccount = null;
    appViewState.activeTab = "home";
    appViewState.activeSpaceId = null;
    appViewState.notifications = [];
    appViewState.unreadCount = 0;
    appViewState.expandedComments = {};
    appViewState.commentsByPost = {};
    render();
  }

  function handleCreatePost(ev) {
    ev.preventDefault();
    const f = ev.target;
    const title = (f.title && f.title.value || "").trim();
    const content = (f.content && f.content.value || "").trim();
    const isAnonymous = f.isAnonymous && f.isAnonymous.checked;

    if (!title || !content) {
      alert("Please enter title and content.");
      return;
    }
    if (!appViewState.activeSpaceId) {
      alert("Please select a board first.");
      return;
    }
    if (!canUserPostInSection(appViewState.activeSection)) {
      alert("Mentors cannot post in members-only sections.");
      return;
    }

    createPost({
      spaceId: appViewState.activeSpaceId,
      section: appViewState.activeSection,
      title: title,
      content: content,
      isAnonymous: isAnonymous
    }).then(function (post) {
      pushNotification("New post: [" + post.section + "] " + post.title);
      f.reset();
      render();
    }).catch(function (e) {
      alert(e.message || "Failed to create post");
    });
  }

  function fmtDate(d) {
    return new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  // Relative "3m ago" style timestamp for recent items, falling back to an
  // absolute date once something is more than a week old (Everytime-style
  // feed readability — exact time is still available via a title tooltip).
  function timeAgo(d) {
    var diffSec = Math.floor((Date.now() - new Date(d).getTime()) / 1000);
    if (diffSec < 5) return "just now";
    if (diffSec < 60) return diffSec + "s ago";
    var diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return diffMin + "m ago";
    var diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return diffHr + "h ago";
    var diffDay = Math.floor(diffHr / 24);
    if (diffDay < 7) return diffDay + "d ago";
    return fmtDate(d);
  }

  function renderPostCard(post, opts) {
    opts = opts || {};
    var isAdmin = userState.role === "admin";
    var commentList = appViewState.commentsByPost[post.id] || [];
    var expanded = !!appViewState.expandedComments[post.id];

    var article = el("article", "post-card" + (post.isAnonymous ? " is-anonymous" : "") + (post.id === appViewState.justPostedId ? " pop-in" : ""));

    // Top row: badge + title + comment count
    var row = el("div", "post-card-row");
    var badgeClass = "post-section-badge";
    if (post.section === FEEDBACK_SECTION) badgeClass += " post-section-badge--questions";
    else if (post.section === ANONYMOUS_SECTION) badgeClass += " post-section-badge--anonymous";
    var badge = el("span", badgeClass);
    badge.textContent = opts.showSpace
      ? (opts.spaceLabel || "Board") + " · " + post.section.split(" ")[0]
      : post.section.split(" ")[0];
    row.appendChild(badge);

    var title = el("span", "post-title");
    title.textContent = post.title;
    row.appendChild(title);

    var cc = el("span", "post-comment-count");
    cc.textContent = "[" + commentList.length + "]";
    row.appendChild(cc);
    article.appendChild(row);

    // Excerpt
    var ex = el("p", "post-excerpt");
    ex.textContent = post.content.length > 80 ? post.content.slice(0, 80) + "…" : post.content;
    article.appendChild(ex);

    // Meta row: author · date
    var meta = el("div", "post-meta-row");
    var authorSpan = document.createElement("span");
    authorSpan.textContent = post.authorName;
    var dateSpan = document.createElement("span");
    dateSpan.textContent = timeAgo(post.createdAt);
    dateSpan.title = fmtDate(post.createdAt);
    meta.appendChild(authorSpan);
    meta.appendChild(dateSpan);
    article.appendChild(meta);

    // Admin reveal: real author + IP for anonymous posts
    if (isAdmin && post.isAnonymous) {
      var reveal = el("span", "admin-reveal");
      reveal.textContent = "\uD83D\uDD0D " + (post.realAuthorName || "Unknown account") + " · IP: " + (post.authorIp || "unknown");
      article.appendChild(reveal);
    }

    // Comment area
    var commentArea = el("div", "comment-area");

    var toggleBtn = el("button", "comment-toggle-btn");
    toggleBtn.textContent = commentList.length + " comment" + (commentList.length !== 1 ? "s" : "") + (expanded ? " ▲" : " ▼");
    toggleBtn.addEventListener("click", function () {
      appViewState.expandedComments[post.id] = !appViewState.expandedComments[post.id];
      appViewState.justExpanded = appViewState.expandedComments[post.id] ? post.id : null;
      setTimeout(function () { appViewState.justExpanded = null; }, 800);
      if (appViewState.expandedComments[post.id] && !appViewState.commentsByPost[post.id]) {
        loadComments(post.id).then(render);
        return;
      }
      render();
    });
    commentArea.appendChild(toggleBtn);

    if (expanded) {
      var commentSection = el("div", "comment-section" + (appViewState.justExpanded === post.id ? " expanding" : ""));

      if (commentList.length > 0) {
        commentList.forEach(function (c) {
          var ci = el("div", "comment-item");
          var ca = el("span", "comment-author");
          ca.textContent = c.author_name;
          var ct = el("p", "comment-text");
          ct.textContent = c.content;
          var cd = el("span", "comment-date");
          cd.textContent = timeAgo(c.created_at);
          cd.title = fmtDate(c.created_at);
          // Admin reveal for anonymous comments
          if (isAdmin && c.is_anonymous) {
            var cr = el("span", "admin-reveal");
            cr.textContent = "\uD83D\uDD0D " + (c.real_author_name || "Unknown account") + " · IP: " + (c.author_ip || "unknown");
            ci.appendChild(ca);
            ci.appendChild(ct);
            ci.appendChild(cd);
            ci.appendChild(cr);
          } else {
            ci.appendChild(ca);
            ci.appendChild(ct);
            ci.appendChild(cd);
          }
          commentSection.appendChild(ci);
        });
      } else {
        var noC = el("p", "muted");
        noC.textContent = "No comments yet.";
        commentSection.appendChild(noC);
      }

      if (userState.isAuthenticated) {
        var cForm = el("form", "comment-form");
        var isAnonSection = post.section === ANONYMOUS_SECTION;
        cForm.innerHTML =
          '<textarea name="content" rows="2" placeholder="Write a comment…" maxlength="3000" required></textarea>' +
          (isAnonSection ? '<label class="checkbox-inline"><input type="checkbox" name="isAnonymous" checked /> Anonymous</label>' : '') +
          '<button type="submit" class="primary-button small">Reply</button>';
        cForm.addEventListener("submit", function (ev) {
          ev.preventDefault();
          var content = (cForm.content && cForm.content.value || "").trim();
          var isAnon = cForm.isAnonymous ? cForm.isAnonymous.checked : false;
          if (!content) return;
          var submitBtn = cForm.querySelector("button[type=submit]");
          submitBtn.disabled = true;
          submitComment(post.id, content, isAnon, function () {
            cForm.reset();
            submitBtn.disabled = false;
            render();
          });
        });
        commentSection.appendChild(cForm);
      }

      commentArea.appendChild(commentSection);
    }

    article.appendChild(commentArea);
    return article;
  }

  function clearRoot() {
    while (appRoot.firstChild) appRoot.removeChild(appRoot.firstChild);
  }

  function el(tag, cls) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    return e;
  }

  function renderLoadingIndicator() {
    var wrap = el("div", "loading-row");
    wrap.appendChild(el("span", "spinner"));
    var label = el("span", "muted");
    label.textContent = "Loading…";
    wrap.appendChild(label);
    return wrap;
  }

  function renderEmptyState(icon, text) {
    var wrap = el("div", "empty-state");
    var iconEl = el("div", "empty-state-icon");
    iconEl.textContent = icon;
    var textEl = el("p", "empty-state-text");
    textEl.textContent = text;
    wrap.appendChild(iconEl);
    wrap.appendChild(textEl);
    return wrap;
  }

  function renderNavbar(container) {
    var nav = el("nav", "top-navbar");

    var logo = el("div", "navbar-logo");
    logo.innerHTML = '<span class="logo-mark" aria-hidden="true"></span><span class="logo-word">NEXTFOUND</span>';
    logo.addEventListener("click", function () { setActiveTab("home"); });
    nav.appendChild(logo);

    if (userState.isAuthenticated) {
      var tabsEl = el("div", "navbar-tabs");
      tabsEl.setAttribute("data-slide", "nav");
      tabsEl.appendChild(el("span", "tab-indicator"));
      var tabs = [
        { id: "home", label: "Home" },
        { id: "spaces", label: "Boards" },
        { id: "feedback", label: "Feedback" },
        { id: "notifications", label: "Notifications" },
        { id: "settings", label: "Settings" }
      ];
      if (userState.role === "admin") tabs.push({ id: "admin", label: "Admin" });
      tabs.forEach(function (tab) {
        var btn = el("button", "navbar-tab" + (appViewState.activeTab === tab.id ? " active" : ""));
        btn.textContent = tab.label;
        if (tab.id === "notifications" && appViewState.unreadCount > 0) {
          var badge = el("span", "notif-badge");
          badge.textContent = String(appViewState.unreadCount);
          btn.appendChild(badge);
        }
        btn.addEventListener("click", function () { setActiveTab(tab.id); });
        tabsEl.appendChild(btn);
      });
      nav.appendChild(tabsEl);
    }

    var right = el("div", "navbar-right");
    var dark = isDarkActive();
    var themeBtn = el("button", "theme-toggle-btn");
    themeBtn.type = "button";
    themeBtn.textContent = dark ? "☀️" : "🌙";
    themeBtn.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
    themeBtn.title = themeBtn.getAttribute("aria-label");
    themeBtn.addEventListener("click", handleThemeToggleClick);
    right.appendChild(themeBtn);

    if (userState.isAuthenticated) {
      var roleLabel = prettyRole(userState.role);
      var userInfo = el("span", "navbar-user");
      userInfo.textContent = userState.name + " · " + roleLabel;
      var logoutBtn = el("button", "ghost-button small");
      logoutBtn.textContent = "Sign out";
      logoutBtn.addEventListener("click", handleLogoutClick);
      right.appendChild(userInfo);
      right.appendChild(logoutBtn);
    }
    nav.appendChild(right);

    container.appendChild(nav);

    if (userState.isAuthenticated && userState.verification_status && userState.verification_status !== "approved") {
      var wrap = el("div", "app-wrapper");
      var banner = el("div", "account-status-banner");
      banner.textContent = userState.verification_status === "rejected"
        ? "Your account has been suspended. You can read boards but cannot post or comment."
        : "Your account is awaiting approval. You can read boards but cannot post or comment yet.";
      wrap.appendChild(banner);
      container.appendChild(wrap);
    }
  }

  function prettyRole(role) {
    return role === "admin" ? "Admin" : (role === "mentor" ? "Mentor" : "Member");
  }

  function esc(s) { return String(s || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

  function renderCompleteProfileCard(pending, providerLabel, submitHandler, onBack) {
    var card = el("section", "login-card");
    var steps = el("span", "auth-steps");
    steps.textContent = "Step 2 of 2";
    var title = el("h2");
    title.textContent = "Complete your profile";
    var desc = el("p", "muted");
    desc.textContent = "Signed in with " + providerLabel + ". Choose how you want to join.";
    var form = el("form", "form-grid");
    form.noValidate = true;
    form.innerHTML = '<div class="form-field"><label>Name</label><input type="text" value="' + esc(pending.name) + '" readonly disabled /></div>' +
      '<div class="form-field"><label>Email</label><input type="text" value="' + esc(pending.email) + '" readonly disabled /></div>' +
      '<div class="form-field"><label for="username">Username (optional)</label><input id="username" name="username" type="text" placeholder="Login with email or username" /></div>' +
      '<div class="form-field"><label for="role">Role</label><select id="role" name="role" required><option value="">Select</option><option value="member">Member</option><option value="mentor">Mentor</option></select></div>' +
      '<label class="checkbox-inline terms-check"><input type="checkbox" name="acceptTerms" /> <span>I am 13 or older and agree to the <a href="/terms" target="_blank" rel="noopener">Terms of Service</a> and <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>.</span></label>' +
      '<p class="privacy-note">Your IP address is saved with each post and comment. Admins can see it, along with who wrote anonymous items.</p>' +
      '<div class="form-actions"><button type="submit" class="primary-button">Continue</button><button type="button" class="ghost-button" id="complete-back-btn">Use different account</button></div>';
    form.addEventListener("submit", submitHandler);
    attachFieldErrorClearing(form);
    var backBtn = form.querySelector("#complete-back-btn");
    if (backBtn) backBtn.addEventListener("click", onBack);
    card.appendChild(steps);
    card.appendChild(title);
    card.appendChild(desc);
    card.appendChild(form);
    return card;
  }

  function renderLogin(container) {
    var page = el("div", "auth-page");
    var brand = el("div", "auth-brand");
    brand.innerHTML =
      '<h1 class="auth-headline"><span>Pitch it.</span> <span>Pressure-test it.</span> <span>Build it.</span></h1>' +
      '<p class="auth-brand-tagline">Post a business idea, get straight answers from people who would actually use it, and watch it get sharper.</p>' +
      '<svg class="auth-squiggle" viewBox="0 0 150 28" aria-hidden="true"><path d="M3 14 C17 -4 33 32 49 14 C65 -4 81 -4 97 14 C113 32 129 32 145 14" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"/></svg>' +
      '<div class="idea-bubbles" aria-hidden="true">' +
        '<div class="idea-bubble" style="--x:0px;--y:30px;--w:310px;--depth:14"><div class="idea-bubble-inner" style="--rot:-3deg;--dur:7s"><strong>A tool library on every street?</strong><span class="idea-bubble-chip" style="--chip:var(--color-mint)">Idea Pitches</span></div></div>' +
        '<div class="idea-bubble" style="--x:340px;--y:0px;--w:290px;--depth:-10"><div class="idea-bubble-inner" style="--rot:2.5deg;--dur:8.5s;--delay:-2s"><strong>Resume reviews from retired hiring managers</strong><span class="idea-bubble-chip" style="--chip:var(--color-coral)">Anonymous Ideas</span></div></div>' +
        '<div class="idea-bubble" style="--x:130px;--y:160px;--w:330px;--depth:20"><div class="idea-bubble-inner" style="--rot:-1.5deg;--dur:6.5s;--delay:-4s"><strong>Would you pay for a plant-sitter app?</strong><span class="idea-bubble-chip" style="--chip:var(--color-primary)">Feedback &amp; Questions</span></div></div>' +
        '<span class="spark" style="left:520px;top:190px"></span>' +
      '</div>';
    if (window.matchMedia && window.matchMedia("(pointer: fine)").matches && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      page.addEventListener("mousemove", function (ev) {
        var r = page.getBoundingClientRect();
        brand.style.setProperty("--mx", (((ev.clientX - r.left) / r.width - 0.5) * 2).toFixed(3));
        brand.style.setProperty("--my", (((ev.clientY - r.top) / r.height - 0.5) * 2).toFixed(3));
      });
    }
    page.appendChild(brand);

    var formPanel = el("div", "auth-form-panel");
    page.appendChild(formPanel);
    container.appendChild(page);

    var pendingG = appViewState.pendingGoogleAccount;
    if (pendingG && pendingG.token) {
      formPanel.appendChild(renderCompleteProfileCard(pendingG, "Google", handleCompleteGoogleProfileSubmit, function () { appViewState.pendingGoogleAccount = null; render(); }));
      return;
    }

    var screen = appViewState.authScreen;
    var ac = window.AUTH_CONFIG || {};
    var googleReady = !!(ac && ac.googleClientId);

    var card = el("section", "login-card");

    if (screen === "choose") {
      var t = el("h2");
      t.textContent = "Welcome";
      t.style.color = "var(--color-primary)";
      var d = el("p", "login-sub");
      d.textContent = "A community for business ideas";
      var logBtn = el("button", "primary-button");
      logBtn.textContent = "Log in";
      logBtn.addEventListener("click", function () { appViewState.authScreen = "login"; render(); });
      var signBtn = el("button", "ghost-button");
      signBtn.textContent = "Sign up";
      signBtn.addEventListener("click", function () { appViewState.authScreen = "signup"; render(); });
      var btnWrap = el("div", "form-actions");
      btnWrap.appendChild(logBtn);
      btnWrap.appendChild(signBtn);
      card.appendChild(t);
      card.appendChild(d);
      card.appendChild(btnWrap);
      formPanel.appendChild(card);
      return;
    }

    if (screen === "login") {
      var back = el("a");
      back.href = "#";
      back.className = "muted";
      back.textContent = "← Back";
      back.style.display = "block";
      back.style.marginBottom = "0.5rem";
      back.addEventListener("click", function (e) { e.preventDefault(); appViewState.authScreen = "choose"; render(); });
      var t2 = el("h2");
      t2.textContent = "Log in";
      card.appendChild(back);
      card.appendChild(t2);

      var oauthGroup = el("div", "auth-oauth-group");
      if (googleReady) {
        var gWrap = el("div", "google-signin-wrap");
        gWrap.id = "google-signin-btn-login";
        oauthGroup.appendChild(gWrap);
      }
      if (oauthGroup.children.length) {
        card.appendChild(oauthGroup);
        var divider = el("div", "auth-divider");
        divider.textContent = "or continue with email";
        card.appendChild(divider);
      }

      var form = el("form", "form-grid");
      form.noValidate = true;
      form.innerHTML = '<div class="form-field"><label>Email or username</label><input name="login" type="text" placeholder="Email or username" required /></div>' +
        '<div class="form-field"><label>Password</label><input name="password" type="password" required /></div>' +
        '<div class="form-actions"><button type="submit" class="primary-button">Log in</button></div>';
      form.addEventListener("submit", handleLoginSubmit);
      attachFieldErrorClearing(form);
      card.appendChild(form);

      formPanel.appendChild(card);
      if (googleReady) setTimeout(function () { initGoogleButton("google-signin-btn-login"); }, 0);
      return;
    }

    if (screen === "signup") {
      var back2 = el("a");
      back2.href = "#";
      back2.className = "muted";
      back2.textContent = "← Back";
      back2.style.display = "block";
      back2.style.marginBottom = "0.5rem";
      back2.addEventListener("click", function (e) { e.preventDefault(); appViewState.authScreen = "choose"; render(); });
      var t3 = el("h2");
      t3.textContent = "Sign up";
      card.appendChild(back2);
      card.appendChild(t3);

      var oauthGroupS = el("div", "auth-oauth-group");
      if (googleReady) {
        var gWrapSignup = el("div", "google-signin-wrap");
        gWrapSignup.id = "google-signin-btn-signup";
        oauthGroupS.appendChild(gWrapSignup);
      }
      if (oauthGroupS.children.length) {
        card.appendChild(oauthGroupS);
        var dividerS = el("div", "auth-divider");
        dividerS.textContent = "or continue with email";
        card.appendChild(dividerS);
      }

      var signupForm = el("form", "form-grid");
      signupForm.noValidate = true;
      signupForm.innerHTML = '<div class="form-field"><label>Email</label><input name="email" type="email" required /></div>' +
        '<div class="form-field"><label>Username (optional)</label><input name="username" type="text" placeholder="Login with email or username" /></div>' +
        '<div class="form-field"><label>Password</label><input name="password" type="password" minlength="8" maxlength="72" placeholder="At least 8 characters" required /></div>' +
        '<div class="form-field"><label>Name</label><input name="name" maxlength="60" required /></div>' +
        '<div class="form-field"><label>Role</label><select name="role" required><option value="">Select</option><option value="member">Member</option><option value="mentor">Mentor</option></select></div>' +
        '<label class="checkbox-inline terms-check"><input type="checkbox" name="acceptTerms" /> <span>I am 13 or older and agree to the <a href="/terms" target="_blank" rel="noopener">Terms of Service</a> and <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>.</span></label>' +
        '<p class="privacy-note">Your IP address is saved with each post and comment. Admins can see it, along with who wrote anonymous items.</p>' +
        '<div class="form-actions"><button type="submit" class="primary-button">Sign up</button></div>';
      signupForm.addEventListener("submit", handleSignupSubmit);
      attachFieldErrorClearing(signupForm);
      card.appendChild(signupForm);

      formPanel.appendChild(card);
      if (googleReady) setTimeout(function () { initGoogleButton("google-signin-btn-signup"); }, 0);
    }
  }

  function renderHome(container) {
    var wrap = el("div", "app-wrapper");
    var layout = el("div", "home-layout");
    var left = el("div", "home-left");
    var right = el("div", "home-right");

    var guideCard = el("section", "card");
    var guideTitle = el("h2");
    guideTitle.textContent = "Pitch checklist";
    guideCard.appendChild(guideTitle);
    var guideList = el("ol", "pitch-checklist");
    [
      "What problem are you solving?",
      "Who has this problem?",
      "What is your solution?",
      "How could it make money?",
      "What feedback do you need?"
    ].forEach(function (text) {
      var item = document.createElement("li");
      item.textContent = text;
      guideList.appendChild(item);
    });
    guideCard.appendChild(guideList);
    left.appendChild(guideCard);

    var spCard = el("section", "card");
    var spH2 = el("h2");
    spH2.textContent = "My boards";
    spCard.appendChild(spH2);
    var userSpaces = getSpacesForUser();
    if (userSpaces.length === 0) {
      var p = el("p", "muted");
      p.textContent = "No boards available yet.";
      spCard.appendChild(p);
    } else {
      var list = el("div", "space-list");
      userSpaces.forEach(function (space) {
        var item = el("button", "space-pill");
        item.textContent = space.name;
        item.addEventListener("click", function () { setActiveSpace(space.id); });
        list.appendChild(item);
      });
      spCard.appendChild(list);
    }
    left.appendChild(spCard);

    var feedCard = el("section", "card");
    var feedTitle = el("h2");
    feedTitle.textContent = "Recent from your boards";
    feedCard.appendChild(feedTitle);
    var feed = getHomeFeed();
    if (feed.length === 0) {
      feedCard.appendChild(renderEmptyState("📭", "No posts yet. Be the first to post."));
    } else {
      var fl = el("div", "post-list");
      feed.forEach(function (post) {
        var sn = spaces.filter(function (s) { return s.id === post.spaceId; })[0];
        fl.appendChild(renderPostCard(post, { showSpace: true, spaceLabel: sn ? sn.name : "Board" }));
      });
      feedCard.appendChild(fl);
    }
    right.appendChild(feedCard);

    layout.appendChild(left);
    layout.appendChild(right);
    wrap.appendChild(layout);
    container.appendChild(wrap);
  }

  function renderSpaces(container) {
    var wrap = el("div", "app-wrapper");
    var layout = el("div", "layout");
    var sidebarEl = el("aside", "layout-sidebar");
    var mainEl = el("div", "layout-main");

    var userSpaces = getSpacesForUser();
    var spacesToUse = userSpaces.length ? userSpaces : spaces;
    if (!appViewState.activeSpaceId && spacesToUse.length) appViewState.activeSpaceId = spacesToUse[0].id;

    // Group spaces by type
    var groups = { industry: [], theme: [], community: [] };
    spacesToUse.forEach(function (s) { if (groups[s.type]) groups[s.type].push(s); });
    var groupLabels = { industry: "Industries", theme: "Themes", community: "Community" };

    Object.keys(groups).forEach(function (type) {
      if (!groups[type].length) return;
      var sec = el("div", "sidebar-section");
      var title = el("div", "sidebar-title");
      title.textContent = groupLabels[type];
      sec.appendChild(title);
      groups[type].forEach(function (space) {
        var btn = el("button", "sidebar-item" + (space.id === appViewState.activeSpaceId ? " active" : ""));
        btn.textContent = space.name;
        btn.addEventListener("click", function () { setActiveSpace(space.id); });
        sec.appendChild(btn);
      });
      sidebarEl.appendChild(sec);
    });

    var activeSpace = spacesToUse.filter(function (s) { return s.id === appViewState.activeSpaceId; })[0];

    if (!activeSpace) {
      var mp = el("p", "muted");
      mp.textContent = "Select a board from the sidebar.";
      mainEl.appendChild(mp);
    } else {
      // Section tabs
      var st = el("div", "section-tabs");
      st.setAttribute("data-slide", "sections");
      st.appendChild(el("span", "tab-indicator"));
      activeSpace.sections.forEach(function (section) {
        var btn = el("button", "section-tab" + (section === appViewState.activeSection ? " active" : ""));
        btn.textContent = section + (isMembersOnlySection(section) ? " 🔒" : "");
        btn.title = isMembersOnlySection(section) ? "Members-only section" : "";
        btn.addEventListener("click", function () { setActiveSection(section); });
        st.appendChild(btn);
      });
      mainEl.appendChild(st);

      if (userState.isAuthenticated && canUserPostInSection(appViewState.activeSection)) {
        var composer = el("div", "composer");
        var defAnon = appViewState.activeSection === ANONYMOUS_SECTION;
        var composerTitle = el("p", "composer-title");
        composerTitle.textContent = activeSpace.name + " · " + appViewState.activeSection;
        composer.appendChild(composerTitle);
        var form = el("form");
        var hasTemplate = !!(activeSpace.post_template && activeSpace.post_template.trim());
        form.innerHTML =
          '<div class="form-field" style="margin-bottom:0.5rem"><input name="title" placeholder="Title" maxlength="150" required /></div>' +
          '<div class="form-field"><textarea name="content" rows="3" placeholder="Write your post…" maxlength="10000" required></textarea></div>' +
          (hasTemplate ? '<button type="button" class="ghost-button tiny" data-action="use-template" style="margin-top:0.4rem">Use Template</button>' : '') +
          '<div class="composer-row"><label class="checkbox-inline"><input type="checkbox" name="isAnonymous" ' + (defAnon ? "checked" : "") + ' /> Anonymous</label>' +
          '<button type="submit" class="primary-button small">Post</button></div>' +
          '<p class="privacy-note">Anonymous hides your name from other users. Admins can still see who posted.</p>';
        form.addEventListener("submit", handleCreatePost);
        if (hasTemplate) {
          var useTemplateBtn = form.querySelector('[data-action="use-template"]');
          useTemplateBtn.addEventListener("click", function () {
            var textarea = form.elements["content"];
            var draft = textarea.value.trim();
            if (draft && draft !== activeSpace.post_template.trim()) {
              if (!confirm("Replace your current draft with this board's template?")) return;
            }
            textarea.value = activeSpace.post_template;
            textarea.focus();
          });
        }
        composer.appendChild(form);
        mainEl.appendChild(composer);
      } else if (userState.isAuthenticated && !canUserPostInSection(appViewState.activeSection)) {
        var notice = el("div", "members-only-notice");
        notice.textContent = "This is a members-only section. Mentors can read but not post here.";
        mainEl.appendChild(notice);
      }

      var postsInSpace = getPostsForSpace(appViewState.activeSpaceId, appViewState.activeSection);
      var postListEl = el("div", "post-list");
      var listHeader = el("div", "post-list-header");
      var listTitle = el("span", "post-list-title");
      listTitle.textContent = appViewState.activeSection;
      listHeader.appendChild(listTitle);
      postListEl.appendChild(listHeader);

      if (postsInSpace.length === 0) {
        postListEl.appendChild(renderEmptyState("📭", "No posts yet."));
      } else {
        postsInSpace.forEach(function (post) {
          postListEl.appendChild(renderPostCard(post, { showSpace: false }));
        });
      }
      mainEl.appendChild(postListEl);
    }

    layout.appendChild(sidebarEl);
    layout.appendChild(mainEl);
    wrap.appendChild(layout);
    container.appendChild(wrap);
  }

  function renderFeedback(container) {
    var wrap = el("div", "app-wrapper");
    var feed = getFeedbackFeed();
    var listEl = el("div", "post-list");
    var lh = el("div", "post-list-header");
    var lt = el("span", "post-list-title"); lt.textContent = "Feedback & Anonymous Ideas";
    lh.appendChild(lt); listEl.appendChild(lh);
    if (feed.length === 0) {
      listEl.appendChild(renderEmptyState("💬", "No posts yet."));
    } else {
      feed.forEach(function (post) {
        var sn = spaces.filter(function (s) { return s.id === post.spaceId; })[0];
        listEl.appendChild(renderPostCard(post, { showSpace: true, spaceLabel: sn ? sn.name : "Board" }));
      });
    }
    wrap.appendChild(listEl);
    container.appendChild(wrap);
  }

  function renderNotifications(container) {
    var wrap = el("div", "app-wrapper");
    var card = el("section", "card");
    var header = el("div", "notif-header");
    var t = el("h2"); t.textContent = "Notifications";
    header.appendChild(t);
    if (appViewState.notifications.some(function (n) { return !n.is_read; })) {
      var markAllBtn = el("button", "ghost-button small");
      markAllBtn.textContent = "Mark all read";
      markAllBtn.addEventListener("click", function () { markAllNotificationsRead().then(render); });
      header.appendChild(markAllBtn);
    }
    card.appendChild(header);

    var notifs = appViewState.notifications;
    if (notifs.length === 0) {
      card.appendChild(renderEmptyState("🔔", "No notifications yet."));
    } else {
      var today = new Date();
      today.setHours(0, 0, 0, 0);
      var todayStart = today.getTime();
      var groups = [
        { label: "Today", items: [] },
        { label: "Earlier", items: [] }
      ];
      notifs.forEach(function (n) {
        var isToday = new Date(n.created_at).getTime() >= todayStart;
        groups[isToday ? 0 : 1].items.push(n);
      });

      groups.forEach(function (group) {
        if (!group.items.length) return;
        var groupLabel = el("div", "notif-group-label");
        groupLabel.textContent = group.label;
        card.appendChild(groupLabel);

        var ul = el("ul", "notification-list");
        group.items.forEach(function (n) {
          var li = el("li", "notif-item" + (n.is_read ? "" : " notif-unread"));
          var msg = el("span", "notif-message"); msg.textContent = n.message;
          var ts = el("span", "notif-time");
          ts.textContent = timeAgo(n.created_at);
          ts.title = fmtDate(n.created_at);
          li.appendChild(msg); li.appendChild(ts);
          if (!n.is_read) {
            var readBtn = el("button", "ghost-button tiny");
            readBtn.textContent = "Mark read";
            readBtn.addEventListener("click", function () { markNotificationRead(n.id).then(render); });
            li.appendChild(readBtn);
          }
          ul.appendChild(li);
        });
        card.appendChild(ul);
      });
    }
    wrap.appendChild(card);
    container.appendChild(wrap);
  }

  function renderSettings(container) {
    var wrap = el("div", "app-wrapper");
    var card = el("section", "card");
    var t = el("h2");
    t.textContent = "Settings";
    card.appendChild(t);

    if (!userState.isAuthenticated) {
      var p = el("p", "muted");
      p.textContent = "Sign in to view your settings.";
      card.appendChild(p);
      wrap.appendChild(card);
      container.appendChild(wrap);
      return;
    }

    // --- Account ---
    var accountSection = el("div", "settings-section");
    var accountTitle = el("div", "settings-section-title");
    accountTitle.textContent = "Account";
    accountSection.appendChild(accountTitle);

    var info = el("dl", "profile-dl");
    var rows = [["Name", userState.name], ["Email", userState.email], ["Role", prettyRole(userState.role)]];
    if (userState.username) rows.splice(3, 0, ["Username", userState.username]);
    rows.forEach(function (kv) {
      var dt = document.createElement("dt");
      dt.textContent = kv[0];
      var dd = document.createElement("dd");
      dd.textContent = kv[1] || "—";
      info.appendChild(dt);
      info.appendChild(dd);
    });
    accountSection.appendChild(info);

    if (userState.role !== "admin") {
      var statusMap = {
        pending:  { label: "Pending approval", cls: "badge-pending" },
        approved: { label: "Active",           cls: "badge-approved" },
        rejected: { label: "Suspended",        cls: "badge-rejected" }
      };
      var vs = userState.verification_status || "pending";
      var sm = statusMap[vs] || statusMap["pending"];
      var badge = el("span", "status-badge " + sm.cls);
      badge.textContent = sm.label;
      accountSection.appendChild(badge);
    }
    card.appendChild(accountSection);

    // --- Appearance ---
    var appearanceSection = el("div", "settings-section");
    var appearanceTitle = el("div", "settings-section-title");
    appearanceTitle.textContent = "Appearance";
    appearanceSection.appendChild(appearanceTitle);

    var dark = isDarkActive();
    var switchRow = el("label", "switch-row");
    var switchLabelText = el("span");
    switchLabelText.textContent = "Dark mode";
    var switchWrap = el("span", "switch");
    var switchInput = document.createElement("input");
    switchInput.type = "checkbox";
    switchInput.checked = dark;
    switchInput.addEventListener("change", function () {
      setTheme(switchInput.checked ? "dark" : "light");
      render();
    });
    var switchTrack = el("span", "switch-track");
    var switchThumb = el("span", "switch-thumb");
    switchTrack.appendChild(switchThumb);
    switchWrap.appendChild(switchInput);
    switchWrap.appendChild(switchTrack);
    switchRow.appendChild(switchLabelText);
    switchRow.appendChild(switchWrap);
    appearanceSection.appendChild(switchRow);

    if (getStoredTheme()) {
      var resetBtn = el("button", "ghost-button tiny");
      resetBtn.type = "button";
      resetBtn.textContent = "Match device setting";
      resetBtn.style.marginTop = "0.5rem";
      resetBtn.addEventListener("click", function () {
        clearThemeOverride();
        render();
      });
      appearanceSection.appendChild(resetBtn);
    }

    var accentLabel = el("p", "muted");
    accentLabel.style.margin = "1rem 0 0.5rem";
    accentLabel.textContent = "Accent color";
    appearanceSection.appendChild(accentLabel);

    var currentAccent = getStoredAccent();
    var swatchRow = el("div", "accent-swatch-row");
    Object.keys(ACCENT_PRESETS).forEach(function (id) {
      var preset = ACCENT_PRESETS[id];
      var swatch = el("button", "accent-swatch" + (id === currentAccent ? " active" : ""));
      swatch.type = "button";
      swatch.style.background = preset.light.primary;
      swatch.setAttribute("aria-label", preset.label);
      swatch.title = preset.label;
      swatch.addEventListener("click", function () {
        setAccent(id);
        render();
      });
      swatchRow.appendChild(swatch);
    });
    appearanceSection.appendChild(swatchRow);

    card.appendChild(appearanceSection);

    // --- Sign out ---
    var lb = el("button", "ghost-button");
    lb.textContent = "Sign out";
    lb.style.marginTop = "0.5rem";
    lb.addEventListener("click", handleLogoutClick);
    card.appendChild(lb);

    wrap.appendChild(card);
    container.appendChild(wrap);
  }

  function renderCreateBoardForm() {
    var wrap = el("div", "composer");
    var title = el("p", "composer-title");
    title.textContent = "Create a new board";
    wrap.appendChild(title);

    var form = el("form", "form-grid");
    form.noValidate = true;

    var nameField = el("div", "form-field");
    nameField.innerHTML = '<label for="board-name">Board name</label><input id="board-name" name="name" type="text" placeholder="e.g. Health Tech" />';
    form.appendChild(nameField);

    var typeField = el("div", "form-field");
    typeField.innerHTML = '<label for="board-type">Type</label><select id="board-type" name="type"><option value="industry">Industry</option><option value="theme">Theme</option><option value="community">Community</option></select>';
    form.appendChild(typeField);

    var typeSelect = typeField.querySelector("select");

    var catField = el("div", "form-field");
    var catLabel = document.createElement("label");
    catLabel.textContent = "Categories";
    catField.appendChild(catLabel);
    var catList = el("div", "category-list");
    catField.appendChild(catList);

    function addCategoryRow(value) {
      var row = el("div", "category-row");
      var input = document.createElement("input");
      input.type = "text";
      input.value = value;
      input.placeholder = "Category name";
      var removeBtn = el("button", "ghost-button tiny");
      removeBtn.type = "button";
      removeBtn.textContent = "✕";
      removeBtn.addEventListener("click", function () { catList.removeChild(row); });
      row.appendChild(input);
      row.appendChild(removeBtn);
      catList.appendChild(row);
    }
    ALL_SECTIONS.forEach(function (s) { addCategoryRow(s); });

    var addCatBtn = el("button", "ghost-button tiny");
    addCatBtn.type = "button";
    addCatBtn.textContent = "+ Add category";
    addCatBtn.style.marginTop = "0.4rem";
    addCatBtn.addEventListener("click", function () { addCategoryRow(""); });
    catField.appendChild(addCatBtn);
    form.appendChild(catField);

    var templateField = el("div", "form-field");
    templateField.innerHTML =
      '<label for="board-template">Post template (optional)</label>' +
      '<textarea id="board-template" name="postTemplate" rows="3" placeholder="Pre-filled text writers can start from — leave blank for none"></textarea>';
    form.appendChild(templateField);

    var actions = el("div", "form-actions");
    var submitBtn = el("button", "primary-button");
    submitBtn.type = "submit";
    submitBtn.textContent = "Create board";
    actions.appendChild(submitBtn);
    form.appendChild(actions);

    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      clearFormError(form);
      var name = form.elements["name"].value.trim();
      var type = typeSelect.value;
      var sections = [];
      catList.querySelectorAll("input").forEach(function (inp) {
        var v = inp.value.trim();
        if (v) sections.push(v);
      });

      if (!name) {
        markFieldError(form.elements["name"]);
        showFormError(form, "Board name is required.");
        return;
      }
      if (!sections.length) {
        showFormError(form, "Add at least one category.");
        return;
      }

      var postTemplate = form.elements["postTemplate"].value.trim();

      submitBtn.disabled = true;
      apiCall("/admin/spaces", {
        method: "POST",
        body: { name: name, type: type, sections: sections, postTemplate: postTemplate || null }
      }).then(function () {
        appViewState.showCreateBoardForm = false;
        render();
      }).catch(function (e) {
        submitBtn.disabled = false;
        showFormError(form, e.message || "Failed to create board");
      });
    });
    attachFieldErrorClearing(form);

    wrap.appendChild(form);
    return wrap;
  }

  function renderAdmin(container) {
    var wrap = el("div", "app-wrapper");
    var card = el("section", "card");

    // Admin sub-tabs
    if (!appViewState.adminTab) appViewState.adminTab = "users";
    var tabBar = el("div", "admin-tabs");
    [{ id: "users", label: "Users" }, { id: "posts", label: "Posts" }, { id: "spaces", label: "Boards & Mentors" }].forEach(function (t) {
      var btn = el("button", "admin-tab-btn" + (appViewState.adminTab === t.id ? " active" : ""));
      btn.textContent = t.label;
      btn.addEventListener("click", function () { appViewState.adminTab = t.id; render(); });
      tabBar.appendChild(btn);
    });
    card.appendChild(tabBar);

    if (appViewState.adminTab === "users") {
      var filterWrap = el("div", "admin-filter");
      ["all", "pending", "approved", "rejected"].forEach(function (status) {
        var btn = el("button", (appViewState.adminFilter === status ? "primary-button" : "ghost-button") + " small");
        btn.textContent = { all: "All", pending: "Pending", approved: "Active", rejected: "Suspended" }[status];
        btn.addEventListener("click", function () {
          appViewState.adminFilter = status;
          loadAdminUsers().then(render);
        });
        filterWrap.appendChild(btn);
      });
      card.appendChild(filterWrap);

      var userTbody = null;
      var userEmptyMsg = null;
      function applyUserSearchFilter() {
        var q = (appViewState.adminUserSearch || "").trim().toLowerCase();
        var visibleCount = 0;
        if (userTbody) {
          Array.prototype.forEach.call(userTbody.rows, function (row) {
            var match = !q || (row.getAttribute("data-search") || "").indexOf(q) !== -1;
            row.style.display = match ? "" : "none";
            if (match) visibleCount++;
          });
        }
        if (userEmptyMsg) userEmptyMsg.style.display = (q && visibleCount === 0) ? "" : "none";
      }

      var userSearchInput = document.createElement("input");
      userSearchInput.type = "text";
      userSearchInput.className = "admin-search-input";
      userSearchInput.placeholder = "Search by name, email, role, status…";
      userSearchInput.value = appViewState.adminUserSearch || "";
      userSearchInput.addEventListener("input", function () {
        appViewState.adminUserSearch = userSearchInput.value;
        applyUserSearchFilter();
      });
      card.appendChild(userSearchInput);

      var tableWrap = el("div", "admin-table-wrap");
      var loading = renderLoadingIndicator();
      tableWrap.appendChild(loading);
      card.appendChild(tableWrap);

      loadAdminUsers().then(function () {
        while (tableWrap.firstChild) tableWrap.removeChild(tableWrap.firstChild);
        if (!appViewState.adminUsers.length) {
          var emp = el("p", "muted"); emp.textContent = "No users found."; tableWrap.appendChild(emp); return;
        }
        var table = el("table", "admin-table");
        table.innerHTML = "<thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead>";
        var tbody = document.createElement("tbody");
        appViewState.adminUsers.forEach(function (u) {
          var tr = document.createElement("tr");
          tr.id = "admin-user-row-" + u.id;
          tr.setAttribute("data-search", [u.name, u.email, u.role, statusLabel(u.verification_status)].join(" ").toLowerCase());
          var statusCls = u.verification_status === "approved" ? "badge-approved" : (u.verification_status === "rejected" ? "badge-rejected" : "badge-pending");
          tr.innerHTML = "<td>" + esc(u.name) + "</td><td>" + esc(u.email) + "</td><td></td><td><span class='status-badge " + statusCls + "'>" + esc(statusLabel(u.verification_status)) + "</span></td><td></td>";

          var roleSelect = document.createElement("select");
          roleSelect.className = "admin-inline-select";
          ["member", "mentor", "admin"].forEach(function (r) {
            var opt = document.createElement("option");
            opt.value = r;
            opt.textContent = r.charAt(0).toUpperCase() + r.slice(1);
            if (r === u.role) opt.selected = true;
            roleSelect.appendChild(opt);
          });
          tr.cells[2].appendChild(roleSelect);

          var ac = tr.cells[4];
          var saveBtn = el("button", "ghost-button admin-action-btn");
          saveBtn.textContent = "Save";
          saveBtn.addEventListener("click", function () {
            handleAdminEditUser(u.id, roleSelect.value, tr);
          });
          ac.appendChild(saveBtn);

          if (u.verification_status !== "approved") {
            var ab = el("button", "primary-button admin-action-btn"); ab.textContent = "Approve";
            ab.addEventListener("click", function () { handleAdminVerify(u.id, "approved", tr); }); ac.appendChild(ab);
          }
          if (u.verification_status !== "rejected") {
            var rb = el("button", "ghost-button admin-action-btn"); rb.textContent = "Suspend";
            rb.addEventListener("click", function () { handleAdminVerify(u.id, "rejected", tr); }); ac.appendChild(rb);
          }
          tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        tableWrap.appendChild(table);
        userEmptyMsg = el("p", "muted");
        userEmptyMsg.style.padding = "0.75rem 0 0";
        userEmptyMsg.style.display = "none";
        userEmptyMsg.textContent = "No users match your search.";
        tableWrap.appendChild(userEmptyMsg);
        userTbody = tbody;
        applyUserSearchFilter();
      });
    }

    if (appViewState.adminTab === "posts") {
      var postTbody = null;
      var postEmptyMsg = null;
      function applyPostSearchFilter() {
        var q = (appViewState.adminPostSearch || "").trim().toLowerCase();
        var visibleCount = 0;
        if (postTbody) {
          Array.prototype.forEach.call(postTbody.rows, function (row) {
            var match = !q || (row.getAttribute("data-search") || "").indexOf(q) !== -1;
            row.style.display = match ? "" : "none";
            if (match) visibleCount++;
          });
        }
        if (postEmptyMsg) postEmptyMsg.style.display = (q && visibleCount === 0) ? "" : "none";
      }

      var postSearchInput = document.createElement("input");
      postSearchInput.type = "text";
      postSearchInput.className = "admin-search-input";
      postSearchInput.placeholder = "Search by title, author, space, section…";
      postSearchInput.value = appViewState.adminPostSearch || "";
      postSearchInput.addEventListener("input", function () {
        appViewState.adminPostSearch = postSearchInput.value;
        applyPostSearchFilter();
      });
      card.appendChild(postSearchInput);

      var postsWrap = el("div", "admin-table-wrap");
      var postsLoading = renderLoadingIndicator();
      postsWrap.appendChild(postsLoading);
      card.appendChild(postsWrap);

      apiCall("/admin/posts?limit=100").then(function (data) {
        while (postsWrap.firstChild) postsWrap.removeChild(postsWrap.firstChild);
        if (!data.length) { var ep = el("p", "muted"); ep.textContent = "No posts found."; postsWrap.appendChild(ep); return; }
        var tbl = el("table", "admin-table");
        tbl.innerHTML = "<thead><tr><th>#</th><th>Space</th><th>Section</th><th>Title</th><th>Author (real)</th><th>IP</th><th>Anon</th><th>Date</th><th>Actions</th></tr></thead>";
        var tb = document.createElement("tbody");
        data.forEach(function (p) {
          var tr = document.createElement("tr");
          tr.setAttribute("data-search", [p.id, p.space_id, p.section, p.title, p.real_author_name || p.author_name, p.author_ip].join(" ").toLowerCase());
          tr.innerHTML = "<td>" + p.id + "</td><td>" + esc(p.space_id) + "</td><td>" + esc(p.section.split(" ")[0]) + "</td><td>" + esc(p.title.slice(0, 30)) + "</td><td>" + esc(p.real_author_name || p.author_name) + "</td><td>" + esc(p.author_ip || "—") + "</td><td>" + (p.is_anonymous ? "✓" : "") + "</td><td>" + fmtDate(p.created_at) + "</td><td></td>";
          var dc = tr.cells[8];
          var delBtn = el("button", "ghost-button admin-action-btn"); delBtn.textContent = "Delete";
          delBtn.addEventListener("click", function () {
            if (!confirm("Delete this post?")) return;
            apiCall("/admin/posts/" + p.id, { method: "DELETE" }).then(function () {
              tr.remove();
            }).catch(function (e) { alert(e.message || "Delete failed"); });
          });
          dc.appendChild(delBtn);
          tb.appendChild(tr);
        });
        tbl.appendChild(tb);
        postsWrap.appendChild(tbl);
        postEmptyMsg = el("p", "muted");
        postEmptyMsg.style.padding = "0.75rem 0 0";
        postEmptyMsg.style.display = "none";
        postEmptyMsg.textContent = "No posts match your search.";
        postsWrap.appendChild(postEmptyMsg);
        postTbody = tb;
        applyPostSearchFilter();
      }).catch(function () {
        while (postsWrap.firstChild) postsWrap.removeChild(postsWrap.firstChild);
        var ep2 = el("p", "muted"); ep2.textContent = "Failed to load"; postsWrap.appendChild(ep2);
      });
    }

    if (appViewState.adminTab === "spaces") {
      var createBtnRow = el("div");
      createBtnRow.style.marginBottom = "0.75rem";
      var createBoardBtn = el("button", "primary-button small");
      createBoardBtn.type = "button";
      createBoardBtn.textContent = appViewState.showCreateBoardForm ? "Cancel" : "+ Create board";
      createBoardBtn.addEventListener("click", function () {
        appViewState.showCreateBoardForm = !appViewState.showCreateBoardForm;
        render();
      });
      createBtnRow.appendChild(createBoardBtn);
      card.appendChild(createBtnRow);

      if (appViewState.showCreateBoardForm) {
        card.appendChild(renderCreateBoardForm());
      }

      var spacesWrap = el("div", "admin-table-wrap");
      var spacesLoading = renderLoadingIndicator();
      spacesWrap.appendChild(spacesLoading);
      card.appendChild(spacesWrap);

      Promise.all([
        apiCall("/admin/spaces"),
        apiCall("/admin/users?status=all")
      ]).then(function (results) {
        var spaceData = results[0];
        var allUsers = results[1].filter(function (u) { return u.role === "mentor"; });
        while (spacesWrap.firstChild) spacesWrap.removeChild(spacesWrap.firstChild);

        spaceData.forEach(function (sp) {
          var row = el("div", "card space-assign-card");

          var header = el("div", "space-assign-header");
          var rowTitle = el("strong");
          rowTitle.textContent = sp.name;
          var typeBadge = el("span", "space-type-badge");
          typeBadge.textContent = sp.type;
          header.appendChild(rowTitle);
          header.appendChild(typeBadge);
          row.appendChild(header);

          var chipRow = el("div", "mentor-chip-row");
          if (sp.mentors && sp.mentors.length) {
            sp.mentors.forEach(function (t) {
              var chip = el("span", "mentor-chip");
              var chipLabel = document.createElement("span");
              chipLabel.textContent = t.name;
              var removeBtn = el("button", "mentor-chip-remove");
              removeBtn.type = "button";
              removeBtn.textContent = "✕";
              removeBtn.setAttribute("aria-label", "Remove " + t.name);
              removeBtn.addEventListener("click", function () {
                apiCall("/admin/spaces/" + sp.id + "/mentors/" + t.id, { method: "DELETE" }).then(function () {
                  appViewState.adminTab = "spaces"; render();
                }).catch(function (e) { alert(e.message || "Remove failed"); });
              });
              chip.appendChild(chipLabel);
              chip.appendChild(removeBtn);
              chipRow.appendChild(chip);
            });
          } else {
            var noMentors = el("span", "muted");
            noMentors.textContent = "No mentors assigned";
            chipRow.appendChild(noMentors);
          }
          row.appendChild(chipRow);

          var assignRow = el("div", "mentor-assign-row");
          var sel = document.createElement("select");
          sel.className = "admin-inline-select";
          var opt0 = document.createElement("option"); opt0.value = ""; opt0.textContent = "Select a mentor…"; sel.appendChild(opt0);
          allUsers.forEach(function (u) {
            var opt = document.createElement("option"); opt.value = u.id; opt.textContent = u.name + " (" + u.email + ")"; sel.appendChild(opt);
          });
          var assignBtn = el("button", "primary-button small"); assignBtn.textContent = "Assign";
          assignBtn.addEventListener("click", function () {
            if (!sel.value) return;
            apiCall("/admin/spaces/" + sp.id + "/mentors/" + sel.value, { method: "PUT" }).then(function () {
              appViewState.adminTab = "spaces"; render();
            }).catch(function (e) { alert(e.message || "Assignment failed"); });
          });
          assignRow.appendChild(sel);
          assignRow.appendChild(assignBtn);
          row.appendChild(assignRow);

          var templateRow = el("div", "space-template-row");
          var templateLabel = document.createElement("label");
          templateLabel.textContent = "Post template";
          templateLabel.setAttribute("for", "template-" + sp.id);
          templateRow.appendChild(templateLabel);
          var templateInput = document.createElement("textarea");
          templateInput.id = "template-" + sp.id;
          templateInput.rows = 2;
          templateInput.placeholder = "No template — writers won't see a “Use Template” button";
          templateInput.value = sp.post_template || "";
          templateRow.appendChild(templateInput);
          var templateSaveBtn = el("button", "ghost-button small");
          templateSaveBtn.type = "button";
          templateSaveBtn.textContent = "Save template";
          templateSaveBtn.addEventListener("click", function () {
            var val = templateInput.value.trim();
            templateSaveBtn.disabled = true;
            apiCall("/admin/spaces/" + sp.id + "/template", {
              method: "PATCH",
              body: { template: val || null }
            }).then(function () {
              templateSaveBtn.disabled = false;
              templateSaveBtn.textContent = "Saved ✓";
              setTimeout(function () { templateSaveBtn.textContent = "Save template"; }, 1500);
            }).catch(function (e) {
              templateSaveBtn.disabled = false;
              alert(e.message || "Failed to save template");
            });
          });
          templateRow.appendChild(templateSaveBtn);
          row.appendChild(templateRow);

          spacesWrap.appendChild(row);
        });
      }).catch(function () {
        while (spacesWrap.firstChild) spacesWrap.removeChild(spacesWrap.firstChild);
        var ep3 = el("p", "muted"); ep3.textContent = "Failed to load"; spacesWrap.appendChild(ep3);
      });
    }

    wrap.appendChild(card);
    container.appendChild(wrap);
  }

  function loadAdminUsers() {
    var filter = appViewState.adminFilter || "all";
    return apiCall("/admin/users?status=" + encodeURIComponent(filter)).then(function (users) {
      appViewState.adminUsers = users;
    }).catch(function () { appViewState.adminUsers = []; });
  }

  function statusLabel(status) {
    return { pending: "Pending", approved: "Active", rejected: "Suspended" }[status] || status;
  }

  function handleAdminVerify(userId, status, tr) {
    // Disable all action buttons in this row while request is in flight
    var btns = tr.cells[4].querySelectorAll("button");
    btns.forEach(function (b) { b.disabled = true; });

    apiCall("/admin/users/" + userId + "/verify", { method: "PATCH", body: { status: status } })
      .then(function () {
        // Update just this row's status cell and action cell
        var statusCls = status === "approved" ? "badge-approved" : "badge-rejected";
        tr.cells[3].innerHTML = '<span class="status-badge ' + statusCls + '">' + esc(statusLabel(status)) + "</span>";
        var actionCell = tr.cells[4];
        while (actionCell.firstChild) actionCell.removeChild(actionCell.firstChild);
        var roleSel = tr.cells[2].querySelector("select");
        var saveBtn = el("button", "ghost-button admin-action-btn");
        saveBtn.textContent = "Save";
        saveBtn.addEventListener("click", function () {
          handleAdminEditUser(userId, roleSel.value, tr);
        });
        actionCell.appendChild(saveBtn);
        if (status !== "approved") {
          var approveBtn = el("button", "primary-button admin-action-btn");
          approveBtn.textContent = "Approve";
          approveBtn.addEventListener("click", function () { handleAdminVerify(userId, "approved", tr); });
          actionCell.appendChild(approveBtn);
        }
        if (status !== "rejected") {
          var rejectBtn = el("button", "ghost-button admin-action-btn");
          rejectBtn.textContent = "Suspend";
          rejectBtn.addEventListener("click", function () { handleAdminVerify(userId, "rejected", tr); });
          actionCell.appendChild(rejectBtn);
        }
        // Update cached list too
        if (appViewState.adminUsers) {
          var u = appViewState.adminUsers.filter(function (u) { return u.id === userId; })[0];
          if (u) u.verification_status = status;
        }
      })
      .catch(function (e) {
        btns.forEach(function (b) { b.disabled = false; });
        alert(e.message || "Failed to update status");
      });
  }

  function handleAdminEditUser(userId, role, tr) {
    var btns = tr.cells[4].querySelectorAll("button");
    btns.forEach(function (b) { b.disabled = true; });

    apiCall("/admin/users/" + userId, { method: "PATCH", body: { role: role } })
      .then(function () {
        btns.forEach(function (b) { b.disabled = false; });
        if (appViewState.adminUsers) {
          var u = appViewState.adminUsers.filter(function (u) { return u.id === userId; })[0];
          if (u) u.role = role;
        }
      })
      .catch(function (e) {
        btns.forEach(function (b) { b.disabled = false; });
        alert(e.message || "Failed to update user");
      });
  }

  // The page is rebuilt on every render, so a CSS transition has nothing to animate
  // from. Remember where each indicator was and slide it from there to its new tab.
  var indicatorMemory = {};
  function slideIndicators() {
    var groups = appRoot.querySelectorAll("[data-slide]");
    Array.prototype.forEach.call(groups, function (group) {
      var key = group.getAttribute("data-slide");
      var ind = group.querySelector(".tab-indicator");
      var active = group.querySelector(".active");
      if (!ind || !active) return;
      var target = { x: active.offsetLeft, w: active.offsetWidth };
      var prev = indicatorMemory[key];
      function place(p) { ind.style.width = p.w + "px"; ind.style.transform = "translateX(" + p.x + "px)"; }
      ind.classList.remove("is-animated");
      place(prev || target);
      if (prev && (prev.x !== target.x || prev.w !== target.w)) {
        void ind.offsetWidth; // commit the starting position before animating
        ind.classList.add("is-animated");
        place(target);
      }
      indicatorMemory[key] = target;
    });
  }
  function resetIndicators() { indicatorMemory = {}; slideIndicators(); }
  window.addEventListener("resize", resetIndicators);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(resetIndicators);

  function renderAmbient() {
    var amb = el("div", "ambient");
    amb.setAttribute("aria-hidden", "true");
    ["a1", "a2", "a3", "a4"].forEach(function (c) { amb.appendChild(el("span", c)); });
    return amb;
  }

  function renderFooter(container) {
    var foot = el("footer", "site-footer");
    foot.innerHTML =
      '<svg viewBox="0 0 1440 64" preserveAspectRatio="none" aria-hidden="true"><path d="M0 34 C180 4 360 66 540 36 C720 4 900 6 1080 38 C1260 70 1320 64 1440 30 L1440 64 L0 64 Z" fill="currentColor"/></svg>' +
      '<div class="site-footer-body">' +
        '<nav class="site-footer-links" aria-label="Legal">' +
          '<a href="/terms">Terms of Service</a><a href="/privacy">Privacy Policy</a><a href="/cookies">Cookies</a>' +
        '</nav>' +
        '<span class="site-footer-copy">\u00A9 ' + new Date().getFullYear() + ' NEXTFOUND</span>' +
      '</div>';
    container.appendChild(foot);
  }

  function render() {
    clearRoot();
    appRoot.appendChild(renderAmbient());
    var page = el("div", "page");

    if (!userState.isAuthenticated) {
      renderNavbar(page);
      renderLogin(page);
    } else {
      renderNavbar(page);
      var content = el("main");
      switch (appViewState.activeTab) {
        case "home":          renderHome(content); break;
        case "spaces":        renderSpaces(content); break;
        case "feedback":      renderFeedback(content); break;
        case "notifications": renderNotifications(content); break;
        case "settings":      renderSettings(content); break;
        case "admin":         renderAdmin(content); break;
        default:              renderHome(content);
      }
      page.appendChild(content);
    }
    renderFooter(page);
    appRoot.appendChild(page);
    slideIndicators();
  }

  applyAccent(getStoredAccent());

  restoreSession().then(function (restored) {
    render();
  }).catch(function () {
    render();
  });
})();
