const STORAGE_KEYS = {
  completed: 'es_completed_map_v1',
  lastWatched: 'es_last_watched_v1',
  bookmarks: 'es_bookmarks_v1',
  customCourses: 'es_admin_courses_v1',
  customLectures: 'es_admin_lectures_v1',
  customTests: 'es_admin_tests_v1',
  monetization: 'es_admin_monetization_v1',
  passExpiry: 'es_global_pass_expiry_v1',
  pendingUnlock: 'es_pending_global_unlock_v1',
};

const state = {
  catalog: null,
  testsData: null,
  batchCache: new Map(),
  activeView: 'batches',
  activeTag: 'All',
  activeCourse: null,
  activeBatchData: null,
  activeSubjectId: null,
  activeTestFolderId: null,
  isAdmin: false,
  hls: null,
  currentVideo: null,
  countdownTimer: null,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeUrl(raw) {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('//')) return false;
  try {
    const parsed = new URL(trimmed, window.location.origin);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function readJsonStore(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStore(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // ignore storage quota errors
  }
}

function showToast(msg) {
  const wrap = $('toastRegion');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

// --- PROGRESS & BOOKMARKS ---
function getCompletedMap() {
  return readJsonStore(STORAGE_KEYS.completed, {});
}

function isLectureCompleted(courseId, lectureId) {
  const map = getCompletedMap();
  return Boolean(map[courseId]?.[lectureId]);
}

function getCourseCompletedCount(courseId) {
  const map = getCompletedMap();
  return Object.keys(map[courseId] || {}).filter((k) => map[courseId][k]).length;
}

function toggleLectureComplete(courseId, lectureId) {
  const map = getCompletedMap();
  if (!map[courseId]) map[courseId] = {};
  const next = !map[courseId][lectureId];
  if (next) {
    map[courseId][lectureId] = true;
  } else {
    delete map[courseId][lectureId];
  }
  writeJsonStore(STORAGE_KEYS.completed, map);
  showToast(next ? 'Marked lecture completed!' : 'Marked lecture incomplete');
  renderCourses();
  if (state.activeCourse?.id === courseId) {
    renderDetailHeader();
    renderChapters();
  }
  return next;
}

function getBookmarks() {
  return readJsonStore(STORAGE_KEYS.bookmarks, []);
}

function isBookmarked(lectureId) {
  return getBookmarks().some((b) => b.lectureId === lectureId);
}

function toggleBookmark(item) {
  let list = getBookmarks();
  const exists = list.some((b) => b.lectureId === item.lectureId);
  if (exists) {
    list = list.filter((b) => b.lectureId !== item.lectureId);
    showToast('Removed from Saved Lectures');
  } else {
    list.unshift(item);
    showToast('Saved to Bookmarks ★');
  }
  writeJsonStore(STORAGE_KEYS.bookmarks, list);
  if (state.activeCourse) renderChapters();
  if (state.activeView === 'bookmarks') renderBookmarksView();
  return !exists;
}

function renderProgressRing(percent) {
  const pct = Math.max(0, Math.min(100, Math.round(percent)));
  const r = 19;
  const circ = 2 * Math.PI * r;
  const offset = circ - (pct / 100) * circ;
  return `
    <div class="progress-ring" title="${pct}% completed">
      <svg viewBox="0 0 48 48" aria-hidden="true">
        <circle class="ring-bg" cx="24" cy="24" r="${r}"></circle>
        <circle class="ring-fg" cx="24" cy="24" r="${r}" stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"></circle>
      </svg>
      <span class="ring-label">${pct}%</span>
    </div>
  `;
}

// --- NAVIGATION ---
function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll('.nav-pill, .bnav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === viewName);
  });
  document.querySelectorAll('.view-panel').forEach((p) => p.classList.remove('active'));

  if (viewName === 'batches') {
    $('view-batches').classList.add('active');
    renderContinueBanner();
    renderCourses();
  } else if (viewName === 'course-detail') {
    $('view-course-detail').classList.add('active');
  } else if (viewName === 'tests') {
    $('view-tests').classList.add('active');
    renderTestsView();
  } else if (viewName === 'bookmarks') {
    $('view-bookmarks').classList.add('active');
    renderBookmarksView();
  } else if (viewName === 'search') {
    $('view-search').classList.add('active');
    runGlobalSearch();
  } else if (viewName === 'admin') {
    $('view-admin').classList.add('active');
    syncAdminForms();
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// --- DATA LOADING & ADMIN MERGE ---
function getMergedCourses() {
  const base = state.catalog?.courses || [];
  const custom = readJsonStore(STORAGE_KEYS.customCourses, []);
  const customLectures = readJsonStore(STORAGE_KEYS.customLectures, {});
  return [...custom, ...base].map((c) => {
    const extraCount = (customLectures[c.id] || []).length;
    return { ...c, lectureCount: (c.lectureCount || 0) + extraCount };
  });
}

function getMergedTests() {
  const base = state.testsData?.tests || [];
  const custom = readJsonStore(STORAGE_KEYS.customTests, []);
  return [...custom, ...base];
}

async function loadBatchData(course) {
  if (state.batchCache.has(course.id)) {
    return mergeCustomLectures(course.id, state.batchCache.get(course.id));
  }
  let baseData = { courseId: course.id, subjects: [] };
  if (course.dataFile) {
    const res = await fetch(course.dataFile);
    if (res.ok) baseData = await res.json();
  }
  state.batchCache.set(course.id, baseData);
  return mergeCustomLectures(course.id, baseData);
}

function mergeCustomLectures(courseId, batchData) {
  const customMap = readJsonStore(STORAGE_KEYS.customLectures, {});
  const extras = customMap[courseId] || [];
  if (extras.length === 0) return batchData;

  const clone = structuredClone(batchData);
  if (clone.subjects.length === 0) {
    clone.subjects.push({ id: `sub_custom_${courseId}`, title: 'Main Lectures', chapters: [] });
  }
  const targetSub = clone.subjects[0];
  for (const lec of extras) {
    let ch = targetSub.chapters.find((x) => x.title.toLowerCase() === (lec.chapter || 'General').toLowerCase());
    if (!ch) {
      ch = { title: lec.chapter || 'General', sheets: [], lectures: [] };
      targetSub.chapters.push(ch);
    }
    ch.lectures.push(lec);
  }
  return clone;
}

// --- GLOBAL 24-HOUR PASS & MONETIZATION ---
function getMonetizationConfig() {
  const base = state.catalog?.config?.monetization || {
    enabled: false,
    adLink: '',
    durationHours: 24,
  };
  const override = readJsonStore(STORAGE_KEYS.monetization, null);
  return override ? { ...base, ...override } : base;
}

function getPassExpiryMs() {
  const cfg = getMonetizationConfig();
  const maxDurationMs = Math.max(1, Number(cfg.durationHours) || 24) * 60 * 60 * 1000;
  const raw = localStorage.getItem(STORAGE_KEYS.passExpiry);
  const exp = Number(raw);
  if (!raw || Number.isNaN(exp) || exp <= Date.now() || exp - Date.now() > maxDurationMs + 60000) {
    if (raw) localStorage.removeItem(STORAGE_KEYS.passExpiry);
    return 0;
  }
  return exp;
}

function isGlobalUnlocked() {
  if (state.isAdmin) return true;
  const cfg = getMonetizationConfig();
  if (!cfg.enabled) return true;
  return getPassExpiryMs() > Date.now();
}

function grantGlobalPass() {
  const cfg = getMonetizationConfig();
  const durationMs = Math.max(1, Number(cfg.durationHours) || 24) * 60 * 60 * 1000;
  const expiry = Date.now() + durationMs;
  localStorage.setItem(STORAGE_KEYS.passExpiry, String(expiry));
  localStorage.removeItem(STORAGE_KEYS.pendingUnlock);
  updateAccessBadge();
  renderCourses();
  renderContinueBanner();
  if (state.activeView === 'tests') renderTestsView();
}

function handleReturnFromShortlink() {
  const params = new URLSearchParams(window.location.search);
  const hash = window.location.hash || '';
  const hasUnlockParam =
    params.get('unlock_pass') === '1' ||
    params.get('ad_success') === '1' ||
    hash.includes('unlock_pass=1');

  if (!hasUnlockParam) return;

  const pendingAt = Number(localStorage.getItem(STORAGE_KEYS.pendingUnlock) || 0);
  const withinWindow = pendingAt > 0 && Date.now() - pendingAt <= 2 * 60 * 60 * 1000;
  if (withinWindow) {
    grantGlobalPass();
    showToast('🎉 24-Hour All-Access Pass Activated!');
  } else {
    showToast('Please click "Activate 24h Free Pass" inside the site first.');
  }

  params.delete('unlock_pass');
  params.delete('ad_success');
  const cleanSearch = params.toString();
  const cleanUrl = window.location.pathname + (cleanSearch ? `?${cleanSearch}` : '');
  window.history.replaceState({}, '', cleanUrl);
}

function openPassUnlockModal() {
  const cfg = getMonetizationConfig();
  const isPlaceholder = !cfg.adLink || cfg.adLink.includes('your-shortlink-here.example');
  $('demoUnlockWrap').classList.toggle('hidden', !isPlaceholder);
  $('passUnlockDialog').showModal();
}

function updateAccessBadge() {
  clearInterval(state.countdownTimer);
  const badge = $('accessBadge');
  const cfg = getMonetizationConfig();

  badge.classList.remove('admin', 'locked');
  badge.onclick = null;

  if (state.isAdmin) {
    badge.textContent = '🛡️ ADMIN MODE';
    badge.classList.add('admin');
    return;
  }

  if (!cfg.enabled) {
    badge.textContent = '✦ UNLOCKED';
    return;
  }

  const expiry = getPassExpiryMs();
  if (expiry > Date.now()) {
    const tick = () => {
      const diff = Math.max(0, expiry - Date.now());
      if (diff <= 0) {
        clearInterval(state.countdownTimer);
        localStorage.removeItem(STORAGE_KEYS.passExpiry);
        updateAccessBadge();
        renderCourses();
        renderContinueBanner();
        if (state.activeView === 'tests') renderTestsView();
        showToast('24h Pass expired. Unlock again to continue.');
        return;
      }
      const h = String(Math.floor(diff / 3600000)).padStart(2, '0');
      const m = String(Math.floor((diff % 3600000) / 60000)).padStart(2, '0');
      const s = String(Math.floor((diff % 60000) / 1000)).padStart(2, '0');
      badge.textContent = `🔓 ${h}:${m}:${s}`;
    };
    tick();
    state.countdownTimer = setInterval(tick, 1000);
  } else {
    badge.textContent = '🔒 LOCKED • 24h Pass';
    badge.classList.add('locked');
    badge.onclick = openPassUnlockModal;
  }
}

// --- CONTINUE WATCHING & BATCHES ---
function renderContinueBanner() {
  const last = readJsonStore(STORAGE_KEYS.lastWatched, null);
  const banner = $('continueBanner');
  if (!last || !last.url) {
    banner.classList.add('hidden');
    return;
  }
  const locked = !isGlobalUnlocked();
  banner.classList.remove('hidden');
  banner.innerHTML = `
    <div class="continue-info">
      <small>▶ Continue Watching</small>
      <strong>${escapeHtml(last.title)}</strong>
      <span>${escapeHtml(last.courseTitle || '')}${last.chapterTitle ? ` · ${escapeHtml(last.chapterTitle)}` : ''}</span>
    </div>
    <button type="button" id="resumeLastBtn" class="btn btn-primary btn-sm">${locked ? '🔓 Unlock to Resume' : 'Resume Lecture ▶'}</button>
  `;
  $('resumeLastBtn').addEventListener('click', () => {
    if (!isGlobalUnlocked()) {
      openPassUnlockModal();
      return;
    }
    openVideoPlayer(last);
  });
}

function renderTagChips() {
  const courses = getMergedCourses();
  const tags = ['All', ...new Set(courses.map((c) => c.tag).filter(Boolean))];
  const wrap = $('batchCategoryChips');
  wrap.innerHTML = tags
    .map((t) => `<button type="button" class="chip ${state.activeTag === t ? 'active' : ''}" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`)
    .join('');
  wrap.querySelectorAll('.chip').forEach((b) => {
    b.addEventListener('click', () => {
      state.activeTag = b.dataset.tag;
      renderTagChips();
      renderCourses();
    });
  });
}

function renderCourses() {
  const courses = getMergedCourses();
  const filtered = courses.filter((c) => state.activeTag === 'All' || c.tag === state.activeTag);
  const grid = $('coursesGrid');

  if (filtered.length === 0) {
    grid.innerHTML = '<div class="empty-state">No batches found in this category.</div>';
    return;
  }

  const locked = !isGlobalUnlocked();
  grid.innerHTML = filtered
    .map((c) => {
      const done = getCourseCompletedCount(c.id);
      const total = c.lectureCount || 0;
      const pct = total > 0 ? Math.round((done / total) * 100) : 0;
      const thumbSrc = isSafeUrl(c.thumb) ? c.thumb : 'images/studyzax-logo.jpg';
      const isSoon = Boolean(c.comingSoon);
      return `
      <article class="glass-card course-card ${isSoon ? 'is-soon' : ''}">
        <div class="thumb-wrap ${locked && !isSoon ? 'locked' : ''}">
          <img src="${escapeHtml(thumbSrc)}" alt="${escapeHtml(c.title)}" loading="lazy">
          <span class="thumb-tag ${isSoon ? 'soon' : ''}">${isSoon ? '⏳ Coming Soon' : escapeHtml(c.tag || 'Batch')}</span>
          ${locked && !isSoon ? '<div class="lock-overlay"><span class="lock-pill">🔒 24h Free Pass</span></div>' : ''}
        </div>
        <div class="course-body">
          <div class="course-top-row">
            <div>
              <h3 class="course-title">${escapeHtml(c.title)}</h3>
              <p class="course-sub">${escapeHtml(c.subtitle || '')}</p>
            </div>
            ${renderProgressRing(pct)}
          </div>
          <div class="course-meta">
            <span>📚 ${c.subjectCount || 1} Subject${(c.subjectCount || 1) > 1 ? 's' : ''}</span>
            <span>🎥 ${done}/${total} Completed</span>
          </div>
          ${
            isSoon
              ? '<button type="button" class="btn btn-ghost btn-soon" disabled>⏳ Launching Soon</button>'
              : `<button type="button" class="btn ${locked ? 'btn-emerald' : 'btn-primary'}" data-open-batch="${escapeHtml(c.id)}">${locked ? '🔓 Unlock All Access (24h Pass)' : 'Start Learning ▶'}</button>`
          }
        </div>
      </article>`;
    })
    .join('');

  grid.querySelectorAll('[data-open-batch]').forEach((btn) => {
    btn.addEventListener('click', () => openCourse(btn.dataset.openBatch));
  });
}

async function openCourse(courseId) {
  const course = getMergedCourses().find((c) => c.id === courseId);
  if (course?.comingSoon) {
    showToast('⏳ Yeh batch jald hi launch hoga!');
    return;
  }
  if (!isGlobalUnlocked()) {
    openPassUnlockModal();
    return;
  }
  if (!course) {
    showToast('Batch not found.');
    return;
  }
  state.activeCourse = course;
  $('chaptersContainer').innerHTML = '<div class="empty-state">Loading batch chapters...</div>';
  switchView('course-detail');

  try {
    const batchData = await loadBatchData(course);
    state.activeBatchData = batchData;
    state.activeSubjectId = batchData.subjects[0]?.id || null;
    $('chapterSearchInput').value = '';
    renderDetailHeader();
    renderSubjectPills();
    renderChapters();
  } catch (err) {
    $('chaptersContainer').innerHTML = `<div class="empty-state">Failed to load batch: ${escapeHtml(err.message)}</div>`;
  }
}

function renderDetailHeader() {
  const c = state.activeCourse;
  if (!c) return;
  const done = getCourseCompletedCount(c.id);
  const total = c.lectureCount || 0;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  $('detailSubjectBanner').innerHTML = `
    <div>
      <strong style="font-size:17px;">${escapeHtml(c.title)}</strong>
      <div class="course-sub">${done} of ${total} lectures completed</div>
    </div>
    ${renderProgressRing(pct)}
  `;
}

function renderSubjectPills() {
  const subs = state.activeBatchData?.subjects || [];
  const wrap = $('subjectPills');
  if (subs.length <= 1) {
    wrap.innerHTML = '';
    return;
  }
  wrap.innerHTML = subs
    .map(
      (s) => `<button type="button" class="chip ${s.id === state.activeSubjectId ? 'active' : ''}" data-sub-id="${escapeHtml(s.id)}">${escapeHtml(s.title)}</button>`
    )
    .join('');
  wrap.querySelectorAll('[data-sub-id]').forEach((b) => {
    b.addEventListener('click', () => {
      state.activeSubjectId = b.dataset.subId;
      renderSubjectPills();
      renderChapters();
    });
  });
}

function renderChapters() {
  const container = $('chaptersContainer');
  const subs = state.activeBatchData?.subjects || [];
  const activeSub = subs.find((s) => s.id === state.activeSubjectId) || subs[0];
  if (!activeSub || !activeSub.chapters || activeSub.chapters.length === 0) {
    container.innerHTML = '<div class="empty-state">No chapters available in this subject yet.</div>';
    return;
  }

  const filter = ($('chapterSearchInput').value || '').trim().toLowerCase();
  const courseId = state.activeCourse.id;
  const chapters = activeSub.chapters;
  let renderedCount = 0;

  container.innerHTML = chapters
    .map((ch, idx) => {
      const matchingLectures = filter
        ? ch.lectures.filter((l) => l.title.toLowerCase().includes(filter) || ch.title.toLowerCase().includes(filter))
        : ch.lectures;
      if (filter && matchingLectures.length === 0) return '';
      renderedCount++;

      const doneInChap = ch.lectures.filter((l) => isLectureCompleted(courseId, l.id)).length;
      const openByDefault = Boolean(filter) || idx === 0;
      const sheets = ch.sheets || [];

      return `
      <details class="glass-card chapter-box" ${openByDefault ? 'open' : ''}>
        <summary class="chapter-summary">
          <div class="chapter-title-wrap">
            <strong>📂 ${escapeHtml(ch.title)}</strong>
            <small>${doneInChap}/${ch.lectures.length} completed</small>
          </div>
          <div class="chapter-actions">
            ${sheets.length > 0 ? `<button type="button" class="btn btn-ghost btn-sm" data-open-sheets="${idx}">📄 Chapter PDFs (${sheets.length})</button>` : ''}
          </div>
        </summary>
        <div class="chapter-lectures">
          ${matchingLectures
            .map((lec) => {
              const done = isLectureCompleted(courseId, lec.id);
              const saved = isBookmarked(lec.id);
              const notesCount = (lec.notes || []).length;
              return `
              <div class="lecture-item">
                <div class="lecture-info">
                  <strong>${escapeHtml(lec.title)}</strong>
                  <small>${escapeHtml((lec.type || 'video').toUpperCase())}</small>
                </div>
                <div class="lecture-controls">
                  <button type="button" class="btn btn-ghost btn-sm" data-bm="${escapeHtml(lec.id)}" title="Bookmark">${saved ? '★' : '☆'}</button>
                  <button type="button" class="btn btn-sm ${done ? 'btn-emerald' : 'btn-ghost'}" data-done="${escapeHtml(lec.id)}">${done ? '✓ Done' : '○ Done'}</button>
                  ${notesCount > 0 ? `<button type="button" class="btn btn-ghost btn-sm" data-lec-notes="${escapeHtml(lec.id)}">📄 Notes${notesCount > 1 ? ` (${notesCount})` : ''}</button>` : ''}
                  <button type="button" class="btn btn-primary btn-sm" data-play="${escapeHtml(lec.id)}">▶ Play</button>
                </div>
              </div>`;
            })
            .join('')}
        </div>
      </details>`;
    })
    .join('');

  if (renderedCount === 0) {
    container.innerHTML = '<div class="empty-state">No chapters or lectures match your search.</div>';
    return;
  }

  const allLecturesMap = new Map();
  chapters.forEach((ch) => {
    ch.lectures.forEach((lec) => allLecturesMap.set(lec.id, { ...lec, chapterTitle: ch.title }));
  });

  container.querySelectorAll('[data-open-sheets]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const ch = chapters[Number(btn.dataset.openSheets)];
      if (ch) openSheetsModal(`${ch.title} — PDFs & Practice Sheets`, ch.sheets);
    });
  });

  container.querySelectorAll('[data-play]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const lec = allLecturesMap.get(btn.dataset.play);
      if (lec) {
        openVideoPlayer({
          courseId,
          courseTitle: state.activeCourse.title,
          chapterTitle: lec.chapterTitle,
          lectureId: lec.id,
          title: lec.title,
          url: lec.url,
          type: lec.type,
          notes: lec.notes || [],
        });
      }
    });
  });

  container.querySelectorAll('[data-done]').forEach((btn) => {
    btn.addEventListener('click', () => toggleLectureComplete(courseId, btn.dataset.done));
  });

  container.querySelectorAll('[data-bm]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const lec = allLecturesMap.get(btn.dataset.bm);
      if (lec) {
        toggleBookmark({
          courseId,
          courseTitle: state.activeCourse.title,
          chapterTitle: lec.chapterTitle,
          lectureId: lec.id,
          title: lec.title,
          url: lec.url,
          type: lec.type,
          notes: lec.notes || [],
        });
      }
    });
  });

  container.querySelectorAll('[data-lec-notes]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const lec = allLecturesMap.get(btn.dataset.lecNotes);
      if (!lec || !lec.notes?.length) return;
      if (lec.notes.length === 1 && isSafeUrl(lec.notes[0].url)) {
        window.open(lec.notes[0].url, '_blank', 'noopener,noreferrer');
      } else {
        openSheetsModal(`${lec.title} — Notes`, lec.notes);
      }
    });
  });
}

// --- VIDEO PLAYER MODAL (HLS + Quality + Speed + Embeds) ---
function loadHlsScript() {
  if (window.Hls) return Promise.resolve(window.Hls);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.15/dist/hls.min.js';
    s.onload = () => resolve(window.Hls);
    s.onerror = () => reject(new Error('Unable to load HLS player'));
    document.head.appendChild(s);
  });
}

function cleanupPlayer() {
  if (state.hls) {
    state.hls.destroy();
    state.hls = null;
  }
  $('playerStage').innerHTML = '';
  $('hlsControls').classList.add('hidden');
}

async function openVideoPlayer(item) {
  if (!isGlobalUnlocked()) {
    openPassUnlockModal();
    return;
  }
  if (!isSafeUrl(item.url)) {
    showToast('Invalid video URL.');
    return;
  }
  cleanupPlayer();
  state.currentVideo = item;
  writeJsonStore(STORAGE_KEYS.lastWatched, { ...item, timestamp: Date.now() });

  $('playerTitle').textContent = item.title;
  $('playerBadge').textContent = (item.type || 'STREAM').toUpperCase();
  $('playerExternalLink').href = item.url;

  const updateBtnStates = () => {
    const done = isLectureCompleted(item.courseId, item.lectureId);
    const saved = isBookmarked(item.lectureId);
    $('playerCompleteBtn').textContent = done ? '✓ Completed' : '✓ Mark Done';
    $('playerBookmarkBtn').textContent = saved ? '★ Saved' : '☆ Save';
  };
  updateBtnStates();

  $('playerCompleteBtn').onclick = () => {
    toggleLectureComplete(item.courseId, item.lectureId);
    updateBtnStates();
  };
  $('playerBookmarkBtn').onclick = () => {
    toggleBookmark(item);
    updateBtnStates();
  };

  const stage = $('playerStage');
  $('videoDialog').showModal();

  const lower = item.url.toLowerCase();
  const isHls = item.type === 'hls' || lower.includes('.m3u8');
  const isMp4 = item.type === 'mp4' || lower.includes('.mp4') || lower.includes('.webm');

  if (isHls || isMp4) {
    const video = document.createElement('video');
    video.controls = true;
    video.playsInline = true;
    stage.appendChild(video);

    $('hlsControls').classList.remove('hidden');
    const speedSelect = $('playbackSpeedSelect');
    const qSelect = $('hlsQualitySelect');
    speedSelect.value = '1';
    speedSelect.onchange = () => {
      video.playbackRate = Number(speedSelect.value) || 1;
    };

    if (isMp4) {
      qSelect.classList.add('hidden');
      video.src = item.url;
      video.play().catch(() => {});
      return;
    }

    qSelect.classList.remove('hidden');
    qSelect.innerHTML = '<option value="-1">Quality: Auto</option>';

    try {
      const Hls = await loadHlsScript();
      if (Hls && Hls.isSupported()) {
        const hls = new Hls();
        state.hls = hls;
        hls.loadSource(item.url);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, (_, data) => {
          const levels = data.levels || [];
          qSelect.innerHTML = '<option value="-1">Quality: Auto</option>';
          levels.forEach((lvl, i) => {
            const label = lvl.height ? `${lvl.height}p` : `Stream ${i + 1}`;
            const opt = document.createElement('option');
            opt.value = String(i);
            opt.textContent = `Quality: ${label}`;
            qSelect.appendChild(opt);
          });
          video.play().catch(() => {});
        });
        qSelect.onchange = () => {
          hls.currentLevel = Number(qSelect.value);
        };
        return;
      }
    } catch {
      // Fallback to native HLS (Safari / mobile)
    }

    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = item.url;
      video.play().catch(() => {});
    }
    return;
  }

  let embedUrl = item.url;
  if (embedUrl.includes('drive.google.com')) {
    embedUrl = embedUrl.replace(/\/view.*/, '/preview');
  }
  const iframe = document.createElement('iframe');
  iframe.src = embedUrl;
  iframe.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
  iframe.allowFullscreen = true;
  stage.appendChild(iframe);
}

// --- SHEETS MODAL ---
function openSheetsModal(title, sheets) {
  $('sheetsModalTitle').textContent = title;
  const body = $('sheetsModalBody');
  if (!sheets || sheets.length === 0) {
    body.innerHTML = '<div class="empty-state">No PDFs attached here.</div>';
  } else {
    body.innerHTML = sheets
      .filter((s) => isSafeUrl(s.url))
      .map(
        (s) => `
      <div class="sheet-row">
        <strong>📄 ${escapeHtml(s.title || 'PDF Document')}</strong>
        <a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm">Open PDF ↗</a>
      </div>`
      )
      .join('');
  }
  $('sheetsDialog').showModal();
}

// --- MOCK TESTS VIEW ---
function renderTestsView() {
  const container = $('testsContainer');
  const backBtn = $('backToTestFoldersBtn');
  const folders = state.testsData?.folders || [];
  const allTests = getMergedTests();
  const unlocked = isGlobalUnlocked();

  if (!state.activeTestFolderId) {
    backBtn.classList.add('hidden');
    $('testsHeading').textContent = 'Mock Test Series';
    $('testsSubHeading').textContent = 'Select a subject folder to view all practice tests.';

    container.innerHTML = folders
      .map((f) => {
        const count = allTests.filter((t) => t.subjectId === f.id).length;
        return `
        <article class="glass-card test-card">
          <span class="hero-tag">${escapeHtml(f.badge || 'Test Series')}</span>
          <h3>📁 ${escapeHtml(f.title)}</h3>
          <p class="course-sub">${count} Mock Tests Ready</p>
          <button type="button" class="btn btn-primary" style="margin-top:auto;" data-open-tfolder="${escapeHtml(f.id)}">${unlocked ? 'Open Folder ▶' : '🔓 Unlock 24h Pass'}</button>
        </article>`;
      })
      .join('');

    container.querySelectorAll('[data-open-tfolder]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!isGlobalUnlocked()) {
          openPassUnlockModal();
          return;
        }
        state.activeTestFolderId = btn.dataset.openTfolder;
        renderTestsView();
      });
    });
    return;
  }

  const folder = folders.find((f) => f.id === state.activeTestFolderId);
  backBtn.classList.remove('hidden');
  $('testsHeading').textContent = folder ? folder.title : 'Mock Tests';
  $('testsSubHeading').textContent = 'Tap Start Test to launch the interactive quiz engine.';

  const list = allTests.filter((t) => t.subjectId === state.activeTestFolderId);
  if (list.length === 0) {
    container.innerHTML = '<div class="empty-state">No tests in this folder yet.</div>';
    return;
  }

  container.innerHTML = list
    .map(
      (t) => `
    <article class="glass-card test-card">
      <span class="hero-tag">📅 ${escapeHtml(t.date || 'Available')}</span>
      <h3>${escapeHtml(t.title)}</h3>
      <a href="${isSafeUrl(t.link) ? escapeHtml(t.link) : '#'}" data-gated-test="1" class="btn btn-primary" style="margin-top:auto;">${unlocked ? 'Start Test 📝' : '🔓 Unlock to Start'}</a>
    </article>`
    )
    .join('');
}

// --- BOOKMARKS VIEW ---
function renderBookmarksView() {
  const list = getBookmarks();
  const wrap = $('bookmarksContainer');
  if (list.length === 0) {
    wrap.innerHTML = '<div class="empty-state">No saved lectures yet. Tap ☆ on any class to save it here!</div>';
    return;
  }
  wrap.innerHTML = list
    .map(
      (b) => `
    <div class="glass-card lecture-item">
      <div class="lecture-info">
        <strong>${escapeHtml(b.title)}</strong>
        <small>${escapeHtml(b.courseTitle || '')}${b.chapterTitle ? ` · ${escapeHtml(b.chapterTitle)}` : ''}</small>
      </div>
      <div class="lecture-controls">
        <button type="button" class="btn btn-danger btn-sm" data-rm-bm="${escapeHtml(b.lectureId)}">Remove</button>
        <button type="button" class="btn btn-primary btn-sm" data-play-bm="${escapeHtml(b.lectureId)}">▶ Watch</button>
      </div>
    </div>`
    )
    .join('');

  wrap.querySelectorAll('[data-rm-bm]').forEach((btn) => {
    btn.addEventListener('click', () => toggleBookmark({ lectureId: btn.dataset.rmBm }));
  });
  wrap.querySelectorAll('[data-play-bm]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = list.find((x) => x.lectureId === btn.dataset.playBm);
      if (item) openVideoPlayer(item);
    });
  });
}

// --- GLOBAL SEARCH ---
async function runGlobalSearch() {
  const query = ($('globalSearchInput').value || '').trim().toLowerCase();
  const out = $('globalSearchResults');
  if (query.length < 2) {
    out.innerHTML = '<div class="empty-state">Type at least 2 characters to search across all 531+ lectures and 55 mock tests.</div>';
    return;
  }

  out.innerHTML = '<div class="empty-state">Searching across all batches...</div>';
  const courses = getMergedCourses();
  await Promise.all(courses.map((c) => loadBatchData(c).catch(() => null)));

  const results = [];
  for (const c of courses) {
    const bData = mergeCustomLectures(c.id, state.batchCache.get(c.id) || { subjects: [] });
    for (const sub of bData.subjects || []) {
      for (const ch of sub.chapters || []) {
        for (const lec of ch.lectures || []) {
          if (
            lec.title.toLowerCase().includes(query) ||
            ch.title.toLowerCase().includes(query) ||
            c.title.toLowerCase().includes(query)
          ) {
            results.push({
              kind: 'lecture',
              courseId: c.id,
              courseTitle: c.title,
              chapterTitle: ch.title,
              lecture: lec,
            });
          }
          if (results.length >= 40) break;
        }
        if (results.length >= 40) break;
      }
      if (results.length >= 40) break;
    }
  }

  const testHits = getMergedTests()
    .filter((t) => t.title.toLowerCase().includes(query))
    .slice(0, 15);

  if (results.length === 0 && testHits.length === 0) {
    out.innerHTML = '<div class="empty-state">No lectures or tests found matching that query.</div>';
    return;
  }

  out.innerHTML =
    results
      .map(
        (r, i) => `
      <div class="glass-card lecture-item">
        <div class="lecture-info">
          <strong>🎥 ${escapeHtml(r.lecture.title)}</strong>
          <small>${escapeHtml(r.courseTitle)} · ${escapeHtml(r.chapterTitle)}</small>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-s-lec="${i}">▶ Play</button>
      </div>`
      )
      .join('') +
    testHits
      .map(
        (t) => `
      <div class="glass-card lecture-item">
        <div class="lecture-info">
          <strong>📝 ${escapeHtml(t.title)}</strong>
          <small>Mock Test • ${escapeHtml(t.date || '')}</small>
        </div>
        <a href="${isSafeUrl(t.link) ? escapeHtml(t.link) : '#'}" data-gated-test="1" class="btn btn-emerald btn-sm">${isGlobalUnlocked() ? 'Start Test ↗' : '🔓 Unlock Test'}</a>
      </div>`
      )
      .join('');

  out.querySelectorAll('[data-s-lec]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const r = results[Number(btn.dataset.sLec)];
      if (r) {
        openVideoPlayer({
          courseId: r.courseId,
          courseTitle: r.courseTitle,
          chapterTitle: r.chapterTitle,
          lectureId: r.lecture.id,
          title: r.lecture.title,
          url: r.lecture.url,
          type: r.lecture.type,
          notes: r.lecture.notes || [],
        });
      }
    });
  });
}

// --- HIDDEN ADMIN STUDIO (5 Taps on ES Logo) ---
let tapCount = 0;
let tapTimer = null;

function setAdminMode(enabled) {
  state.isAdmin = enabled;
  $('desktopAdminNav').classList.toggle('hidden', !enabled);
  $('mobileAdminNav')?.classList.toggle('hidden', !enabled);
  $('exitAdminBtn').classList.toggle('hidden', !enabled);
  if (!enabled && state.activeView === 'admin') {
    switchView('batches');
  }
  updateAccessBadge();
  if (state.catalog) {
    renderContinueBanner();
    renderCourses();
  }
  if (state.testsData) {
    renderTestsView();
  }
}

function syncAdminForms() {
  const courses = getMergedCourses();
  $('adminLectureCourse').innerHTML = courses
    .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.title)}</option>`)
    .join('');

  const folders = state.testsData?.folders || [];
  $('adminTestFolder').innerHTML = folders
    .map((f) => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.title)}</option>`)
    .join('');

  const cfg = getMonetizationConfig();
  if ($('setMonetizationEnabled')) $('setMonetizationEnabled').checked = cfg.enabled !== false;
  if ($('setAdLinkInput')) $('setAdLinkInput').value = cfg.adLink || '';
  if ($('setPassHoursInput')) $('setPassHoursInput').value = String(cfg.durationHours || 24);
  const destEl = $('destinationUrlPreview');
  if (destEl) {
    const destUrl = `${window.location.origin}/?unlock_pass=1`;
    if (destEl.tagName === 'INPUT') {
      destEl.value = destUrl;
    } else {
      destEl.textContent = destUrl;
    }
  }
}

function downloadJsonFile(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function setupAdmin() {
  $('secretLogoTap').addEventListener('click', (e) => {
    tapCount++;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => {
      tapCount = 0;
    }, 2000);
    if (tapCount >= 5) {
      e.stopPropagation();
      tapCount = 0;
      $('adminLoginErr').classList.add('hidden');
      $('adminLoginDialog').showModal();
    }
  });

  $('adminLoginForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const entered = $('adminPassField').value;
    const expectedB64 = state.catalog?.config?.adminPass || 'Uml0aWtAMjAwMQ==';
    if (btoa(entered) === expectedB64) {
      $('adminLoginDialog').close();
      $('adminLoginForm').reset();
      setAdminMode(true);
      showToast('Admin Studio Unlocked!');
      switchView('admin');
    } else {
      $('adminLoginErr').textContent = 'Incorrect password.';
      $('adminLoginErr').classList.remove('hidden');
    }
  });

  $('exitAdminBtn').addEventListener('click', () => {
    setAdminMode(false);
    showToast('Exited Admin Mode');
  });

  $('adminAddCourseForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const list = readJsonStore(STORAGE_KEYS.customCourses, []);
    list.unshift({
      id: `crs_${Date.now()}`,
      title: String(fd.get('title')).trim(),
      subtitle: String(fd.get('subtitle') || '').trim(),
      tag: String(fd.get('tag') || 'Special').trim(),
      thumb: String(fd.get('thumb') || 'images/screenshot2.png').trim(),
      dataFile: '',
      subjectCount: 1,
      lectureCount: 0,
    });
    writeJsonStore(STORAGE_KEYS.customCourses, list);
    e.target.reset();
    showToast('New batch saved!');
    updateStats();
    renderTagChips();
    renderCourses();
    syncAdminForms();
  });

  $('adminAddLectureForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const courseId = String(fd.get('courseId'));
    const url = String(fd.get('url')).trim();
    if (!isSafeUrl(url)) return showToast('Enter a valid http/https URL.');
    const notesUrl = String(fd.get('notesUrl') || '').trim();
    const map = readJsonStore(STORAGE_KEYS.customLectures, {});
    if (!map[courseId]) map[courseId] = [];
    map[courseId].push({
      id: `cls_custom_${Date.now()}`,
      chapter: String(fd.get('chapter')).trim(),
      title: String(fd.get('title')).trim(),
      url,
      type: url.toLowerCase().includes('.m3u8') ? 'hls' : url.toLowerCase().includes('.mp4') ? 'mp4' : 'iframe',
      notes: isSafeUrl(notesUrl) ? [{ title: 'Class Notes PDF', url: notesUrl }] : [],
    });
    writeJsonStore(STORAGE_KEYS.customLectures, map);
    e.target.reset();
    showToast('Lecture added to batch!');
    updateStats();
    renderCourses();
  });

  $('adminAddTestForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const link = String(fd.get('link')).trim();
    if (!isSafeUrl(link)) return showToast('Enter a valid test URL or /test/... path.');
    const list = readJsonStore(STORAGE_KEYS.customTests, []);
    list.unshift({
      id: `tst_${Date.now()}`,
      subjectId: String(fd.get('subjectId')),
      title: String(fd.get('title')).trim(),
      link,
      date: String(fd.get('date') || 'Available').trim(),
    });
    writeJsonStore(STORAGE_KEYS.customTests, list);
    e.target.reset();
    showToast('Mock test added!');
    updateStats();
  });

  document.addEventListener('click', (e) => {
    const gated = e.target.closest('[data-gated-test]');
    if (gated && !isGlobalUnlocked()) {
      e.preventDefault();
      openPassUnlockModal();
    }
  });

  $('confirmGlobalUnlockBtn')?.addEventListener('click', () => {
    const cfg = getMonetizationConfig();
    const adLink = String(cfg.adLink || '').trim();
    if (!adLink || adLink.includes('your-shortlink-here.example') || !isSafeUrl(adLink)) {
      showToast('Admin Studio me valid shortlink URL set karein (ya Demo Unlock use karein).');
      return;
    }
    localStorage.setItem(STORAGE_KEYS.pendingUnlock, String(Date.now()));
    window.location.href = adLink;
  });

  $('demoGlobalUnlockBtn')?.addEventListener('click', () => {
    $('passUnlockDialog')?.close();
    grantGlobalPass();
    updateAccessBadge();
    renderContinueBanner();
    renderCourses();
    renderTestsView();
    const hours = getMonetizationConfig().durationHours || 24;
    showToast(`🎉 Demo ${hours}h Pass Activated!`);
  });

  $('copyDestUrlBtn')?.addEventListener('click', async () => {
    const destEl = $('destinationUrlPreview');
    const text = destEl
      ? destEl.tagName === 'INPUT'
        ? destEl.value
        : destEl.textContent
      : `${window.location.origin}/?unlock_pass=1`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        showToast('Destination URL copied!');
      } else {
        showToast(`Copy URL: ${text}`);
      }
    } catch {
      showToast(`Copy URL: ${text}`);
    }
  });

  $('adminMonetizationForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const enabled = Boolean($('setMonetizationEnabled')?.checked);
    const adLink = String($('setAdLinkInput')?.value || '').trim();
    const hoursRaw = Number($('setPassHoursInput')?.value);
    const durationHours =
      Number.isFinite(hoursRaw) && hoursRaw >= 1 && hoursRaw <= 720 ? Math.round(hoursRaw) : 24;
    if (adLink && !isSafeUrl(adLink)) {
      showToast('Invalid URL! https:// link dalein.');
      return;
    }
    localStorage.setItem(
      STORAGE_KEYS.monetization,
      JSON.stringify({ enabled, adLink, durationHours })
    );
    syncAdminForms();
    updateAccessBadge();
    renderContinueBanner();
    renderCourses();
    renderTestsView();
    showToast('Monetization settings saved!');
  });

  $('exportCatalogBtn').addEventListener('click', () => {
    downloadJsonFile('catalog.json', {
      ...state.catalog,
      config: {
        ...(state.catalog?.config || {}),
        monetization: getMonetizationConfig(),
      },
      courses: getMergedCourses(),
    });
    showToast('Exported catalog.json');
  });

  $('exportTestsBtn').addEventListener('click', () => {
    downloadJsonFile('tests.json', { ...state.testsData, tests: getMergedTests() });
    showToast('Exported tests.json');
  });

  $('resetCustomAdminBtn').addEventListener('click', () => {
    localStorage.removeItem(STORAGE_KEYS.customCourses);
    localStorage.removeItem(STORAGE_KEYS.customLectures);
    localStorage.removeItem(STORAGE_KEYS.customTests);
    localStorage.removeItem(STORAGE_KEYS.monetization);
    showToast('Reset local admin edits.');
    updateStats();
    updateAccessBadge();
    renderContinueBanner();
    renderTagChips();
    renderCourses();
    renderTestsView();
    syncAdminForms();
  });
}

// --- BOOTSTRAP ---
function updateStats() {
  const courses = getMergedCourses();
  const totalLecs = courses.reduce((acc, c) => acc + (c.lectureCount || 0), 0);
  $('statCourses').textContent = courses.length;
  $('statLectures').textContent = totalLecs;
  $('statTests').textContent = getMergedTests().length;
}

function setupDialogs() {
  document.querySelectorAll('dialog.modal').forEach((dlg) => {
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
  });
  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = $(btn.getAttribute('data-close-dialog'));
      if (target) target.close();
    });
  });
  $('videoDialog').addEventListener('close', cleanupPlayer);
}

function setupEvents() {
  document.querySelectorAll('.nav-pill, .bnav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  $('brandHomeTrigger').addEventListener('click', () => switchView('batches'));
  $('backFromDetailBtn').addEventListener('click', () => switchView('batches'));
  $('backToTestFoldersBtn').addEventListener('click', () => {
    state.activeTestFolderId = null;
    renderTestsView();
  });
  $('chapterSearchInput').addEventListener('input', renderChapters);
  $('globalSearchInput').addEventListener('input', () => {
    clearTimeout(window.__esSearchTimer);
    window.__esSearchTimer = setTimeout(runGlobalSearch, 180);
  });
}

async function init() {
  setupDialogs();
  setupEvents();
  setupAdmin();

  const [catRes, tstRes] = await Promise.all([
    fetch('data/catalog.json'),
    fetch('data/tests.json'),
  ]);
  state.catalog = await catRes.json();
  state.testsData = await tstRes.json();

  handleReturnFromShortlink();
  updateAccessBadge();
  updateStats();
  renderContinueBanner();
  renderTagChips();
  renderCourses();

  const params = new URLSearchParams(window.location.search);
  const targetCourse = params.get('course');
  if (targetCourse) {
    openCourse(targetCourse);
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init().catch((err) => showToast(`Startup error: ${err.message}`));
