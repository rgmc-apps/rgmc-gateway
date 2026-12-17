'use strict';

/* ── Session ── */
const SESSION_KEY = 'rgmc_gateway_session';
function loadSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { return null; }
}
function clearSession() { localStorage.removeItem(SESSION_KEY); }
function taskSignOut() { clearSession(); location.href = '/'; }
function authHeaders() {
  const s = loadSession();
  return { 'X-Gateway-Username': s?.username || '' };
}

/* ── Toast ── */
function showToast(msg, duration = 3500) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), duration);
}

/* ── Helpers ── */
function escHtml(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function _descPreview(raw, max = 110) {
  if (!raw) return '';
  const tmp = document.createElement('div');
  tmp.innerHTML = raw;
  const text = (tmp.innerText || tmp.textContent || '').trim().replace(/\s+/g, ' ');
  return text.length > max ? text.slice(0, max) + '…' : text;
}
function fmtDate(iso) {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return new Date(+y, +m - 1, +d).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
}
function fmtDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function daysElapsed(task) {
  if (!task.start_date) return null;
  const start = new Date(task.start_date + 'T00:00:00');
  const end   = task.actual_end_date
    ? new Date(task.actual_end_date + 'T00:00:00')
    : new Date();
  const diff  = Math.floor((end - start) / 86400000);
  return diff >= 0 ? diff : 0;
}

/* ── Number roll animation ── */
const _rm = window.matchMedia('(prefers-reduced-motion: reduce)');
function rollNumber(el, from, to, ms = 480) {
  if (_rm.matches || from === to) { el.textContent = to; return; }
  const t0 = performance.now();
  (function step(now) {
    const p = Math.min(1, (now - t0) / ms);
    const e = 1 - Math.pow(1 - p, 3);
    el.textContent = Math.round(from + (to - from) * e);
    if (p < 1) requestAnimationFrame(step);
  })(t0);
}

/* ── State ── */
let _taskStatuses = [];

function _taskStatusSlugs() { return _taskStatuses.map(s => s.slug); }
function _isTerminal(slug)   { return !!_taskStatuses.find(s => s.slug === slug)?.is_terminal; }
function _statusLabel(slug)  { return _taskStatuses.find(s => s.slug === slug)?.label ?? slug; }
function _statusColor(slug)  { return _taskStatuses.find(s => s.slug === slug)?.color ?? '#6b7280'; }
function _initialStatus()    { return _taskStatuses.find(s => s.is_initial) ?? _taskStatuses[0]; }

const _DEFAULT_STATUSES = [
  { slug: 'open',    label: 'Open',    color: '#6b7280', sort_order: 0, is_initial: true,  is_terminal: false, is_system: true },
  { slug: 'ongoing', label: 'Ongoing', color: '#f59e0b', sort_order: 1, is_initial: false, is_terminal: false, is_system: true },
  { slug: 'done',    label: 'Done',    color: '#22c55e', sort_order: 2, is_initial: false, is_terminal: true,  is_system: true },
];

let _tasks              = [];
let _members            = {};
let _taskEditingId      = null;
let _taskFilter         = 'all';
let _taskViewMode       = 'kanban';
let _taskDoneRemarksCallback = null;
let _taskActionsCache        = null;
let _taskResPendingFiles     = [];

function setTaskFilter(f) {
  _taskFilter = f;
  document.querySelectorAll('.dev-filter-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.filter === f);
  });
  renderTaskBoard();
}

function setTaskViewMode(mode) {
  _taskViewMode = mode;
  document.querySelectorAll('[data-task-view]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.taskView === mode);
  });
  const kanbanWrap = document.getElementById('task-kanban-wrap');
  const listView   = document.getElementById('task-list-view');
  if (kanbanWrap) kanbanWrap.style.display = mode === 'kanban' ? '' : 'none';
  if (listView)   listView.style.display   = mode === 'list'   ? '' : 'none';
  if (mode === 'list') renderTaskListView();
}

/* ── Profile dropdown ── */
function toggleProfileMenu(e) {
  if (e) e.stopPropagation();
  const trigger = document.getElementById('profileTrigger');
  const menu    = document.getElementById('profileMenu');
  if (!trigger || !menu) return;
  if (menu.classList.contains('open')) {
    closeProfileMenu();
  } else {
    trigger.classList.add('open');
    menu.classList.add('open');
  }
}
function closeProfileMenu() {
  document.getElementById('profileTrigger')?.classList.remove('open');
  document.getElementById('profileMenu')?.classList.remove('open');
}

/* ── Init ── */
/* ── Rich editor instance ─────────────────────────────────── */
let _taskDescEditor = null;
let _cePendingTaskIdVal = null;
function _cePendingTaskId() {
  if (!_cePendingTaskIdVal) _cePendingTaskIdVal = 'pending-' + Math.random().toString(36).slice(2, 10);
  return _cePendingTaskIdVal;
}

document.addEventListener('DOMContentLoaded', () => {
  const session = loadSession();
  if (!session || !session.username || (!session.isAdmin && !session.isManagement)) {
    location.href = '/';
    return;
  }

  _taskDescEditor = initCommentEditor('taskDesc', { uploadEntityType: 'task', getEntityId: () => _taskEditingId || _cePendingTaskId() });
  initCommentEditor('taskResNotes', {});
  initCommentEditor('taskDoneRemarksText', {});
  initCommentEditor('taskLogMessage', { uploadEntityType: 'task', getEntityId: () => _taskEditingId });

  // Build profile dropdown
  const container = document.getElementById('tasksHeaderUser');
  if (container) {
    const initial     = escHtml((session.firstName || session.username).charAt(0).toUpperCase());
    const displayName = escHtml(session.displayName || session.firstName || session.username);
    const fullName    = escHtml(session.fullName  || session.username);
    const username    = escHtml(session.username);
    const av          = session.avatarUrl && (session.avatarUrl.startsWith('data:') || session.avatarUrl.startsWith('https://')) ? session.avatarUrl : '';

    const avatarSmHtml = av
      ? `<div class="profile-avatar-sm"><img src="${av}" class="profile-avatar-img" alt="${initial}"></div>`
      : `<div class="profile-avatar-sm">${initial}</div>`;
    const avatarLgHtml = av
      ? `<div class="profile-avatar-lg"><img src="${av}" class="profile-avatar-img" alt="${initial}"></div>`
      : `<div class="profile-avatar-lg">${initial}</div>`;

    const navItems = [
      `<a href="/profile" class="profile-menu-item">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
        My Profile
      </a>`,
      `<a href="/" class="profile-menu-item">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
        Portal
      </a>`,
      `<a href="/helpdesk" class="profile-menu-item">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        IT Helpdesk
      </a>`,
      `<a href="/general-helpdesk" class="profile-menu-item">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1" ry="1"/></svg>
        General Helpdesk
      </a>`,
      `<a href="/workspace" class="profile-menu-item">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>
        My Team Workspace
      </a>`,
    ];
    if (session.isDeveloper || session.isAdmin) {
      navItems.push(`<a href="/developer" class="profile-menu-item">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
        Dev Board
      </a>`);
    }
    if (session.isAdmin || session.isManagement) {
      navItems.push(`<a href="/admin" class="profile-menu-item">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>
        Admin Panel
      </a>`);
    }
    if (session.isAdmin || session.isManagement || session.isDepartmentHead) {
      navItems.push(`<a href="/issues" class="profile-menu-item">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        Issues
      </a>`);
    }

    container.innerHTML = `
      <div class="profile-trigger" id="profileTrigger" onclick="toggleProfileMenu(event)">
        ${avatarSmHtml}
        <span class="profile-trigger-name">${displayName}</span>
        <svg class="profile-chevron" xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
      </div>
      <div class="profile-menu" id="profileMenu">
        <div class="profile-menu-head">
          ${avatarLgHtml}
          <div class="profile-menu-info">
            <div class="profile-menu-fullname">${fullName}</div>
            <div class="profile-menu-handle">@${username}</div>
          </div>
        </div>
        <div class="profile-menu-divider"></div>
        <div class="profile-menu-section">${navItems.join('')}</div>
        <div class="profile-menu-divider"></div>
        <div class="profile-menu-section">
          <button class="profile-menu-item profile-menu-item--danger" onclick="taskSignOut()">
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
            Sign Out
          </button>
        </div>
      </div>`;
  }

  initPhysicsDrag();
  loadTaskStatuses().then(() => {
    initColArcs();
    return loadTaskMembers();
  }).then(() => loadTasks()).then(() => {
    hidePageLoader();
    const taskParam = new URLSearchParams(window.location.search).get('task');
    if (taskParam) openTaskDetailModal(taskParam);
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closeTaskDoneRemarksModal(); closeTaskDetailModal(); closeProfileMenu(); }
  });
  document.addEventListener('click', () => closeProfileMenu());

  document.getElementById('taskType').addEventListener('change', function () {
    const othersGroup = document.getElementById('taskTypeOthersGroup');
    othersGroup.style.display = this.value === 'Others' ? '' : 'none';
    if (this.value !== 'Others') document.getElementById('taskTypeOthers').value = '';
  });
});

/* ── Per-creator card color palette ── */
const DEV_PALETTE = [
  'rgba(125,211,252,0.60)',
  'rgba(249,168,212,0.60)',
  'rgba(134,239,172,0.60)',
  'rgba(253,224,71,0.55)',
  'rgba(196,181,253,0.60)',
  'rgba(251,146,60,0.60)',
  'rgba(103,232,249,0.60)',
  'rgba(248,113,113,0.60)',
];

function devColor(username) {
  if (!username) return DEV_PALETTE[0];
  let h = 5381;
  for (let i = 0; i < username.length; i++) h = (h * 33 ^ username.charCodeAt(i)) >>> 0;
  return DEV_PALETTE[h % DEV_PALETTE.length];
}

/* ── Task statuses (dynamic) ── */
async function loadTaskStatuses() {
  try {
    const res = await fetch('/api/admin/task-statuses', { headers: authHeaders() });
    if (res.ok) {
      const data = await res.json();
      _taskStatuses = Array.isArray(data) && data.length ? data : _DEFAULT_STATUSES;
    } else {
      _taskStatuses = _DEFAULT_STATUSES;
    }
  } catch {
    _taskStatuses = _DEFAULT_STATUSES;
  }
  _buildAdminKanbanCols();
  _buildAdminStatsBar();
  _populateTaskStatusSelect();
}

function _buildAdminKanbanCols() {
  const board = document.getElementById('kanbanBoard');
  if (!board) return;
  board.innerHTML = _taskStatuses.map(s =>
    `<div class="kanban-col" id="col-${escHtml(s.slug)}" data-status="${escHtml(s.slug)}">
      <div class="kanban-col-header">
        <span class="kanban-col-dot" style="background:${escHtml(s.color)};"></span>
        ${escHtml(s.label)}
        <span class="kanban-count" id="count-${escHtml(s.slug)}">0</span>
      </div>
      <div class="kanban-cards" id="cards-${escHtml(s.slug)}"></div>
    </div>`
  ).join('');
}

function _buildAdminStatsBar() {
  const bar = document.getElementById('taskStatsBar');
  if (!bar) return;
  bar.innerHTML = _taskStatuses.map(s =>
    `<div class="dev-stat-pill">
      <span class="dev-stat-dot" style="background:${escHtml(s.color)};"></span>
      <span class="dev-stat-count" id="stat-count-${escHtml(s.slug)}">—</span>
      <span class="dev-stat-label">${escHtml(s.label)}</span>
    </div>`
  ).join('');
}

function _populateTaskStatusSelect(currentSlug) {
  const sel = document.getElementById('taskStatus');
  if (!sel) return;
  const slug = currentSlug ?? sel.value ?? _initialStatus()?.slug ?? '';
  sel.innerHTML = _taskStatuses.map(s =>
    `<option value="${escHtml(s.slug)}"${s.slug === slug ? ' selected' : ''}>${escHtml(s.label)}</option>`
  ).join('');
}

/* ── Members (avatars for cards) ── */
async function loadTaskMembers() {
  try {
    const res = await fetch('/api/dev/members', { headers: authHeaders() });
    const data = await res.json();
    _members = {};
    (Array.isArray(data) ? data : []).forEach(m => {
      _members[m.username] = {
        displayName: m.display_name || m.first_name || m.username,
        avatarUrl:   m.avatar_url && (m.avatar_url.startsWith('data:') || m.avatar_url.startsWith('https://')) ? m.avatar_url : '',
      };
    });
  } catch { /* fallback: show initials only */ }
}

function authorBubble(username) {
  const m       = _members[username] || {};
  const name    = m.displayName || username;
  const initial = escHtml((name.charAt(0) || '?').toUpperCase());
  const label   = escHtml(name);
  if (m.avatarUrl) {
    return `<img src="${m.avatarUrl}" class="kcard-avatar" alt="${initial}" title="${label}">`;
  }
  return `<div class="kcard-avatar kcard-avatar-initial" title="${label}">${initial}</div>`;
}

/* ── Column arcs ── */
const ARC_R = 10;
const ARC_C = +(2 * Math.PI * ARC_R).toFixed(1);

function initColArcs() {
  _taskStatuses.forEach(s => {
    const header = document.querySelector(`#col-${s.slug} .kanban-col-header`);
    if (!header || header.querySelector('.col-arc')) return;
    const ns  = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class',   'col-arc');
    svg.setAttribute('viewBox', '0 0 26 26');
    svg.setAttribute('aria-hidden', 'true');
    const bg   = document.createElementNS(ns, 'circle');
    bg.setAttribute('class', 'col-arc-bg');
    bg.setAttribute('cx', '13'); bg.setAttribute('cy', '13');
    bg.setAttribute('r', String(ARC_R));
    const fill = document.createElementNS(ns, 'circle');
    fill.setAttribute('class', 'col-arc-fill');
    fill.setAttribute('cx', '13'); fill.setAttribute('cy', '13');
    fill.setAttribute('r', String(ARC_R));
    fill.setAttribute('stroke-dasharray', String(ARC_C));
    fill.setAttribute('stroke-dashoffset', String(ARC_C));
    svg.appendChild(bg);
    svg.appendChild(fill);
    header.appendChild(svg);
  });
}

function updateColArcs(counts) {
  const max = Math.max(...Object.values(counts), 1);
  _taskStatuses.forEach(s => {
    const fill = document.querySelector(`#col-${s.slug} .col-arc-fill`);
    if (!fill) return;
    const offset = ARC_C * (1 - (counts[s.slug] || 0) / max);
    fill.style.strokeDashoffset = offset.toFixed(2);
  });
}

/* ── Task type badge ── */
const TASK_TYPE_CLASS = {
  'General':       'ktype-feature',
  'Follow-up':     'ktype-improvement',
  'Investigation': 'ktype-admin',
  'Bug Fix':       'ktype-bugfix',
  'Improvement':   'ktype-improvement',
  'Admin Task':    'ktype-admin',
};

function taskTypeBadge(taskType) {
  if (!taskType) return '';
  const display = taskType.startsWith('Others: ') ? taskType.slice('Others: '.length) : taskType;
  const baseType = taskType.startsWith('Others: ') ? 'Others' : taskType;
  const cls = TASK_TYPE_CLASS[baseType] || 'ktype-others';
  return `<span class="kcard-type-badge ${cls}" title="${escHtml(taskType)}">${escHtml(display)}</span>`;
}

/* ── Skeleton loader ── */
function _showSkeletons() {
  const shapes = [
    ['82%', '54%', true ],
    ['70%', null,  false],
    ['88%', '60%', true ],
    ['65%', '43%', false],
    ['75%', '50%', true ],
    ['78%', null,  false],
  ];
  _taskStatuses.forEach((s, colIdx) => {
    const col = document.getElementById(`cards-${s.slug}`);
    if (!col) return;
    const n = colIdx === 0 ? 3 : 2;
    col.innerHTML = Array.from({ length: n }, (_, i) => {
      const [w1, w2, hasTag] = shapes[(colIdx * 2 + i) % shapes.length];
      const delay = colIdx * 50 + i * 85;
      return `<div class="kanban-skel" style="animation-delay:${delay}ms;border-left-color:${s.color}44">
        ${hasTag ? '<div class="skel-bar skel-tag"></div>' : ''}
        <div class="skel-bar skel-title" style="--sw:${w1}"></div>
        ${w2 ? `<div class="skel-bar skel-title" style="--sw:${w2}"></div>` : ''}
        <div class="skel-footer">
          <div class="skel-date"></div>
          <div class="skel-avatar-dot"></div>
        </div>
      </div>`;
    }).join('');
  });
}

/* ── Load & render board ── */
async function loadTasks() {
  const board = document.getElementById('kanbanBoard');
  board.classList.add('loading');
  _showSkeletons();

  try {
    const res = await fetch('/api/tasks', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    _tasks = await res.json();
    renderTaskBoard();
  } catch (err) {
    _taskStatuses.forEach(s => {
      const col = document.getElementById(`cards-${s.slug}`);
      if (col) col.innerHTML = `<div class="admin-error" style="margin:8px;">Failed to load: ${escHtml(err.message)}</div>`;
    });
  } finally {
    board.classList.remove('loading');
  }
}

function renderTaskBoard() {
  const counts  = {};
  const slugs   = _taskStatusSlugs();
  const me      = loadSession()?.username || '';
  const visible = _taskFilter === 'mine' ? _tasks.filter(t => t.created_by === me) : _tasks;

  // Bucket tasks by status; tasks with unrecognised status go to first column
  const byStatus = {};
  slugs.forEach(slug => { byStatus[slug] = []; counts[slug] = 0; });
  visible.forEach(task => {
    const slot = slugs.includes(task.status) ? task.status : (slugs[0] ?? '');
    if (slot) byStatus[slot].push(task);
  });

  slugs.forEach(slug => {
    const col   = document.getElementById(`cards-${slug}`);
    if (!col) return;
    const items = byStatus[slug];
    const count = items.length;
    counts[slug] = count;

    const countEl = document.getElementById(`count-${slug}`);
    if (countEl) {
      const prevCol = parseInt(countEl.textContent, 10);
      rollNumber(countEl, isNaN(prevCol) ? 0 : prevCol, count);
    }

    const statEl = document.getElementById(`stat-count-${slug}`);
    if (statEl) {
      const prevStat = parseInt(statEl.textContent, 10);
      rollNumber(statEl, isNaN(prevStat) ? 0 : prevStat, count);
    }

    col.innerHTML = count
      ? items.map((task, idx) => renderTaskCard(task, idx)).join('')
      : `<div class="kanban-empty">
           <svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>
           ${_taskFilter === 'mine' ? 'None assigned to you' : 'No tasks'}
         </div>`;
  });
  updateColArcs(counts);
  if (_taskViewMode === 'list') renderTaskListView();
}

function _taskListFiltered() {
  const me     = loadSession()?.username || '';
  const search = (document.getElementById('taskListSearch')?.value || '').toLowerCase().trim();
  let visible = _taskFilter === 'mine' ? _tasks.filter(t => t.created_by === me) : _tasks.slice();
  if (search) visible = visible.filter(t =>
    (t.task_name || '').toLowerCase().includes(search) ||
    (t.task_type || '').toLowerCase().includes(search));
  return visible;
}

function renderTaskListView() {
  const tbody = document.getElementById('taskListBody');
  if (!tbody) return;
  const tasks = _taskListFiltered();
  if (!tasks.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="dlt-empty">No tasks match the current filters.</td></tr>';
    return;
  }
  tbody.innerHTML = tasks.map(t => {
    const id     = escHtml(t.id);
    const color  = _statusColor(t.status);
    return `<tr class="dlt-row" onclick="openTaskDetailModal('${id}')" style="cursor:pointer;" title="Edit task">
      <td class="dlt-td dlt-th-title">
        <span class="ut-list-title">${escHtml(t.task_name)}</span>
        ${t.description ? `<span class="ut-list-desc">${escHtml(_descPreview(t.description, 60))}</span>` : ''}
      </td>
      <td class="dlt-td">
        <span class="ut-list-status-dot" style="background:${escHtml(color)};width:7px;height:7px;border-radius:50%;display:inline-block;margin-right:4px;vertical-align:middle;"></span>
        <span class="ut-list-status-label">${escHtml(_statusLabel(t.status))}</span>
      </td>
      <td class="dlt-td">${t.task_type ? escHtml(t.task_type) : '—'}</td>
      <td class="dlt-td">${t.created_by ? escHtml(t.created_by) : '—'}</td>
      <td class="dlt-td">${t.start_date ? escHtml(fmtDate(t.start_date)) : '—'}</td>
      <td class="dlt-td">${t.estimated_end_date ? escHtml(fmtDate(t.estimated_end_date)) : '—'}</td>
    </tr>`;
  }).join('');
}

function taskListExportPDF() {
  const tasks  = _taskListFiltered();
  const search = (document.getElementById('taskListSearch')?.value || '').trim();
  const now    = new Date();
  const reportDate = now.toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  const rows = tasks.map((t, i) => {
    const color = _statusColor(t.status);
    return `<tr style="background:${i % 2 === 0 ? '#fff' : '#f9fafb'}">
      <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;font-size:12px;max-width:260px">${escHtml(t.task_name || '—')}</td>
      <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;text-align:center">
        <span style="display:inline-block;padding:2px 8px;border-radius:9px;font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;background:${color}20;color:${color}">${escHtml(_statusLabel(t.status))}</span>
      </td>
      <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;font-size:11px;white-space:nowrap">${escHtml(t.task_type || '—')}</td>
      <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;font-size:11px;white-space:nowrap">${escHtml(t.created_by || '—')}</td>
      <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;font-size:11px;white-space:nowrap;color:#6b7280">${t.start_date ? escHtml(fmtDate(t.start_date)) : '—'}</td>
      <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;font-size:11px;white-space:nowrap;color:#6b7280">${t.estimated_end_date ? escHtml(fmtDate(t.estimated_end_date)) : '—'}</td>
    </tr>`;
  }).join('');

  const html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8">
<title>Tasks Board Report — RGMC Group</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Inter', sans-serif; color: #111827; background: #fff; padding: 32px 40px; }
  @media print { body { padding: 16px 20px; } .no-print { display: none; } }
</style>
</head><body>
<div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #c8a84b;padding-bottom:18px;margin-bottom:24px">
  <div>
    <div style="font-size:10px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#c8a84b;margin-bottom:4px">RGMC Group</div>
    <h1 style="font-size:22px;font-weight:700;color:#111827">Tasks Board Report</h1>
    <div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px">
      ${_taskFilter === 'mine' ? '<span style="display:inline-block;padding:2px 9px;background:#f3f0e8;border:1px solid #c8a84b40;border-radius:9px;font-size:10px;font-weight:600;color:#7a6830">My Tasks</span>' : ''}
      ${search ? `<span style="display:inline-block;padding:2px 9px;background:#f3f0e8;border:1px solid #c8a84b40;border-radius:9px;font-size:10px;font-weight:600;color:#7a6830">Search: "${escHtml(search)}"</span>` : ''}
    </div>
  </div>
  <div style="text-align:right">
    <div style="font-size:11px;color:#6b7280">Generated</div>
    <div style="font-size:12px;font-weight:600;color:#374151">${reportDate}</div>
    <div style="font-size:11px;color:#6b7280;margin-top:4px">${tasks.length} task${tasks.length !== 1 ? 's' : ''} total</div>
  </div>
</div>
<table style="width:100%;border-collapse:collapse;font-size:12px">
  <thead>
    <tr style="background:#f9fafb">
      <th style="padding:9px 10px;text-align:left;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b7280;border-bottom:2px solid #e5e7eb">Task Name</th>
      <th style="padding:9px 10px;text-align:center;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b7280;border-bottom:2px solid #e5e7eb">Status</th>
      <th style="padding:9px 10px;text-align:left;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b7280;border-bottom:2px solid #e5e7eb">Type</th>
      <th style="padding:9px 10px;text-align:left;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b7280;border-bottom:2px solid #e5e7eb">Created By</th>
      <th style="padding:9px 10px;text-align:left;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b7280;border-bottom:2px solid #e5e7eb">Start</th>
      <th style="padding:9px 10px;text-align:left;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b7280;border-bottom:2px solid #e5e7eb">Est. End</th>
    </tr>
  </thead>
  <tbody>${rows}</tbody>
</table>
${tasks.length === 0 ? '<div style="text-align:center;padding:40px;color:#9ca3af;font-size:14px">No tasks match the current filters.</div>' : ''}
<div style="margin-top:32px;padding-top:14px;border-top:1px solid #e5e7eb;display:flex;justify-content:space-between;align-items:center">
  <div style="font-size:10px;color:#9ca3af">RGMC Group — Confidential</div>
  <button class="no-print" onclick="window.print()" style="padding:8px 18px;background:#c8a84b;color:#fff;border:none;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer">Print / Save PDF</button>
</div>
</body></html>`;

  const win = window.open('', '_blank');
  win.document.write(html);
  win.document.close();
  setTimeout(() => win.print(), 600);
}

function renderTaskCard(task, idx = 0) {
  const elapsed   = daysElapsed(task);
  const overdue   = task.estimated_end_date && !task.actual_end_date &&
                    new Date(task.estimated_end_date + 'T00:00:00') < new Date();
  const slugs     = _taskStatusSlugs();
  const statusIdx = slugs.indexOf(task.status);
  const devClr    = devColor(task.created_by);
  const archived  = task.is_active === false;

  const topRow = task.task_type ? `<div class="kcard-top-row">
      ${taskTypeBadge(task.task_type)}
      ${archived ? '<span class="kcard-type-badge ktype-others" style="margin-left:auto;">Archived</span>' : ''}
    </div>` : (archived ? `<div class="kcard-top-row"><span class="kcard-type-badge ktype-others" style="margin-left:auto;">Archived</span></div>` : '');

  return `<div class="kanban-card${archived ? ' kanban-card--archived' : ''}" id="card-${escHtml(task.id)}"
               style="animation-delay:${idx * 55}ms;--dev-clr:${devClr}${archived ? ';opacity:0.6' : ''}">
    ${topRow}
    <div class="kcard-title">${escHtml(task.task_name)}</div>
    ${task.description ? `<div class="kcard-desc">${escHtml(_descPreview(task.description))}</div>` : ''}
    <div class="kcard-meta">
      <div class="kcard-dates">
        ${task.start_date ? `<span class="kcard-date-item">
          <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
          Start: ${fmtDate(task.start_date)}
        </span>` : ''}
        ${task.estimated_end_date ? `<span class="kcard-date-item ${overdue ? 'kcard-overdue' : ''}">
          <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
          Est: ${fmtDate(task.estimated_end_date)}${overdue ? ' ⚠' : ''}
        </span>` : ''}
        ${task.actual_end_date ? `<span class="kcard-date-item kcard-actual">
          <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
          Done: ${fmtDate(task.actual_end_date)}
        </span>` : ''}
        ${elapsed !== null ? `<span class="kcard-elapsed">
          <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
          ${elapsed} day${elapsed !== 1 ? 's' : ''} elapsed
        </span>` : ''}
      </div>
      ${authorBubble(task.created_by)}
    </div>
    <div class="kcard-actions">
      ${statusIdx > 0
        ? `<button class="kcard-btn" onclick="moveTask('${escHtml(task.id)}','${escHtml(slugs[statusIdx-1])}')" title="Move left">
             <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
           </button>`
        : '<span class="kcard-btn-placeholder"></span>'}
      <div class="kcard-actions-center">
        <button class="kcard-btn" onclick="openTaskDetailModal('${escHtml(task.id)}')" title="Details &amp; Activity">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
        </button>
      </div>
      ${statusIdx < slugs.length - 1
        ? `<button class="kcard-btn" onclick="moveTask('${escHtml(task.id)}','${escHtml(slugs[statusIdx+1])}')" title="Move right">
             <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
           </button>`
        : '<span class="kcard-btn-placeholder"></span>'}
    </div>
  </div>`;
}

/* ── Move task (arrow buttons) ── */
async function moveTask(id, newStatus) {
  const task = _tasks.find(t => t.id === id);
  if (!task) return;
  if (_isTerminal(newStatus) && !_isTerminal(task.status)) {
    openTaskDoneRemarksModal((remarks, actionIds, files) => _execMoveTask(id, newStatus, remarks, actionIds, files));
    return;
  }
  await _execMoveTask(id, newStatus, null, [], []);
}

async function _execMoveTask(id, newStatus, remarks, actionIds = [], files = []) {
  const task = _tasks.find(t => t.id === id);
  if (!task) return;
  const isTerminal = _isTerminal(newStatus);
  const patch = { status: newStatus };
  if (isTerminal && !task.actual_end_date) {
    patch.actual_end_date = new Date().toISOString().slice(0, 10);
  }
  if (!isTerminal) {
    patch.actual_end_date = null;
  }
  if (isTerminal) {
    if (remarks) patch.resolution_notes = remarks;
    if (actionIds.length) patch.resolution_action_ids = actionIds;
    if (files.length) {
      const urls = [];
      for (const file of files) {
        const fd = new FormData();
        fd.append('entity_type', 'task');
        fd.append('entity_id',   id);
        fd.append('file',        file);
        try {
          const r = await fetch('/api/upload/resolution', { method: 'POST', headers: authHeaders(), body: fd });
          const d = await r.json();
          if (d.url) urls.push(d.url);
        } catch {}
      }
      if (urls.length) patch.resolution_attachment_urls = urls;
    }
  }
  try {
    const res = await fetch(`/api/tasks/${encodeURIComponent(id)}`, {
      method:  'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify(patch),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Failed');
    const updated = await res.json();
    const idx = _tasks.findIndex(t => t.id === id);
    if (idx !== -1) _tasks[idx] = { ..._tasks[idx], ...updated };
    renderTaskBoard();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* ── Physics drag-and-drop ── */
const SPRING_K    = 0.16;
const SPRING_D    = 0.70;
const MAX_TILT    = 8;
const TILT_FACTOR = 0.55;

let _drag = null;

function initPhysicsDrag() {
  document.getElementById('kanbanBoard').addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const card = e.target.closest('.kanban-card');
    if (!card || e.target.closest('button, a')) return;
    e.preventDefault();
    _startDrag(e, card);
  });
}

function _startDrag(e, card) {
  const rect = card.getBoundingClientRect();
  const offX = e.clientX - rect.left;
  const offY = e.clientY - rect.top;
  const id   = card.id.replace('card-', '');

  const ghost = document.createElement('div');
  ghost.className    = 'drag-ghost';
  ghost.style.width  = rect.width  + 'px';
  ghost.style.height = rect.height + 'px';
  card.parentNode.insertBefore(ghost, card);

  card.classList.add('dragging-physics');
  card.style.width = rect.width + 'px';
  document.body.appendChild(card);
  document.body.classList.add('is-dragging');

  const initX = rect.left;
  const initY = rect.top;
  card.style.transform = `translate(${initX}px,${initY}px) scale(1.03)`;

  _drag = { id, el: card, ghost, x: initX, y: initY, vx: 0, vy: 0,
            tx: initX, ty: initY, offX, offY, activeCol: null, raf: null };

  document.addEventListener('pointermove', _onDragMove);
  document.addEventListener('pointerup',     _onDragRelease);
  document.addEventListener('pointercancel', _onDragRelease);
  _drag.raf = requestAnimationFrame(_physicsLoop);
}

function _onDragMove(e) {
  if (!_drag) return;
  e.preventDefault();
  _drag.tx = e.clientX - _drag.offX;
  _drag.ty = e.clientY - _drag.offY;
  const col = _getColAt(e.clientX, e.clientY);
  if (col !== _drag.activeCol) {
    document.querySelectorAll('.kanban-col').forEach(c => c.classList.remove('drag-over'));
    if (col) col.classList.add('drag-over');
    _drag.activeCol = col;
  }
}

function _physicsLoop() {
  if (!_drag) return;
  if (_rm.matches) {
    _drag.x = _drag.tx; _drag.y = _drag.ty;
    _drag.el.style.transform = `translate(${_drag.x}px,${_drag.y}px) scale(1.02)`;
  } else {
    const ax = (_drag.tx - _drag.x) * SPRING_K;
    const ay = (_drag.ty - _drag.y) * SPRING_K;
    _drag.vx = (_drag.vx + ax) * SPRING_D;
    _drag.vy = (_drag.vy + ay) * SPRING_D;
    _drag.x += _drag.vx;
    _drag.y += _drag.vy;
    const tilt = Math.max(-MAX_TILT, Math.min(MAX_TILT, _drag.vx * TILT_FACTOR));
    _drag.el.style.transform = `translate(${_drag.x}px,${_drag.y}px) rotate(${tilt.toFixed(2)}deg) scale(1.03)`;
  }
  _drag.raf = requestAnimationFrame(_physicsLoop);
}

function _getColAt(x, y) {
  for (const col of document.querySelectorAll('.kanban-col')) {
    const r = col.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return col;
  }
  return null;
}

async function _onDragRelease() {
  if (!_drag) return;
  cancelAnimationFrame(_drag.raf);
  document.removeEventListener('pointermove', _onDragMove);
  document.removeEventListener('pointerup',     _onDragRelease);
  document.removeEventListener('pointercancel', _onDragRelease);
  document.querySelectorAll('.kanban-col').forEach(c => c.classList.remove('drag-over'));
  document.body.classList.remove('is-dragging');

  const { el, ghost, id, activeCol } = _drag;
  _drag = null;

  const task      = _tasks.find(t => t.id === id);
  const newStatus = activeCol?.dataset.status;

  const gr = ghost.getBoundingClientRect();
  if (!_rm.matches) {
    el.style.transition = 'transform 0.28s cubic-bezier(0.16,1,0.3,1), box-shadow 0.28s ease';
    el.style.boxShadow  = '';
  }
  el.style.transform = `translate(${gr.left}px,${gr.top}px) rotate(0deg) scale(1)`;
  await new Promise(r => setTimeout(r, _rm.matches ? 0 : 260));

  el.classList.remove('dragging-physics');
  el.style.cssText = '';
  el.remove();
  ghost.remove();

  if (task && newStatus && newStatus !== task.status) {
    await moveTask(id, newStatus);
  } else {
    renderTaskBoard();
  }
}

/* ── Delete ── */
async function deleteTask(id) {
  const task = _tasks.find(t => t.id === id);
  const name = task?.task_name || id;
  if (!await showConfirm({ title: 'Delete Task', message: `Delete "${name}"?`, detail: 'This also removes all activity logs and cannot be undone.', confirmText: 'Delete', danger: true })) return;
  try {
    const res = await fetch(`/api/tasks/${encodeURIComponent(id)}`, {
      method:  'DELETE',
      headers: authHeaders(),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Failed');
    _tasks = _tasks.filter(t => t.id !== id);
    renderTaskBoard();
    showToast('Task deleted.');
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* ── Task detail modal ── */
function openTaskDetailModal(idOrNull) {
  const task = idOrNull ? _tasks.find(t => t.id === idOrNull) : null;
  _taskEditingId = task?.id ?? null;

  document.getElementById('taskDetailModalTitle').textContent = task ? 'Edit Task' : 'New Task';
  document.getElementById('taskDetailModalMeta').textContent  = task
    ? `Created by ${task.created_by}`
    : 'Fill in the details below';
  document.getElementById('taskEditId').value      = task?.id ?? '';
  document.getElementById('taskName').value        = task?.task_name ?? '';
  document.getElementById('taskDesc').value        = task?.description ?? '';
  document.getElementById('taskStart').value       = task?.start_date ?? '';
  document.getElementById('taskEstEnd').value      = task?.estimated_end_date ?? '';
  document.getElementById('taskIsActive').checked  = task ? (task.is_active !== false) : true;

  // Populate status select dynamically
  const currentStatus = task?.status ?? _initialStatus()?.slug ?? '';
  _populateTaskStatusSelect(currentStatus);

  // Task type — handle "Others: ..." case
  const savedType   = task?.task_type ?? '';
  const knownTypes  = ['General','Follow-up','Investigation','Bug Fix','Improvement','Admin Task','Others'];
  const typeSelect  = document.getElementById('taskType');
  const othersGroup = document.getElementById('taskTypeOthersGroup');
  const othersInput = document.getElementById('taskTypeOthers');
  if (savedType.startsWith('Others: ')) {
    typeSelect.value   = 'Others';
    othersInput.value  = savedType.slice('Others: '.length);
    othersGroup.style.display = '';
  } else {
    typeSelect.value   = knownTypes.includes(savedType) ? savedType : '';
    othersInput.value  = '';
    othersGroup.style.display = 'none';
  }

  const body      = document.getElementById('taskDetailBody');
  const logPane   = document.getElementById('taskDetailLogPane');
  const deleteBtn = document.getElementById('taskDetailDeleteBtn');

  // Resolution notes — show only when status is terminal
  const resNotesGroup = document.getElementById('taskResNotesGroup');
  const resNotesEl    = document.getElementById('taskResNotes');
  if (task && _isTerminal(task.status)) {
    if (resNotesEl)    resNotesEl.value    = task.resolution_notes ?? '';
    if (resNotesGroup) resNotesGroup.style.display = '';
  } else {
    if (resNotesEl)    resNotesEl.value    = '';
    if (resNotesGroup) resNotesGroup.style.display = 'none';
  }

  if (task) {
    body.classList.remove('detail-new');
    logPane.style.display   = '';
    deleteBtn.style.display = '';
    // Show date started if set
    const dsRow = document.getElementById('taskDateStartedRow');
    const dsVal = document.getElementById('taskDateStartedVal');
    if (task.start_date && dsRow && dsVal) {
      dsVal.textContent   = fmtDate(task.start_date);
      dsRow.style.display = '';
    } else if (dsRow) {
      dsRow.style.display = 'none';
    }
    refreshTaskLogs();
  } else {
    body.classList.add('detail-new');
    logPane.style.display   = 'none';
    deleteBtn.style.display = 'none';
    const dsRow = document.getElementById('taskDateStartedRow');
    if (dsRow) dsRow.style.display = 'none';
  }

  resetTaskForm();
  document.getElementById('taskDetailModal').classList.add('open');
  document.body.style.overflow = 'hidden';
  setTimeout(() => document.getElementById('taskName').focus(), 60);
}

function closeTaskDetailModal() {
  document.getElementById('taskDetailModal').classList.remove('open');
  document.body.style.overflow = '';
  _taskEditingId = null;
}

function _toggleTaskResNotesGroup(status) {
  const group = document.getElementById('taskResNotesGroup');
  if (!group) return;
  group.style.display = _isTerminal(status) ? '' : 'none';
}

function overlayCloseTaskDetail(e) {
  if (e.target === document.getElementById('taskDetailModal')) closeTaskDetailModal();
}

/* ── Resolution helpers (actions checklist + image attachments) ── */
async function _taskLoadActions() {
  if (_taskActionsCache) return;
  try {
    const r = await fetch('/api/actions');
    _taskActionsCache = r.ok ? await r.json() : [];
  } catch { _taskActionsCache = []; }
}

function _taskRenderActionsGrid() {
  const grid = document.getElementById('taskActionsGrid');
  if (!grid) return;
  const actions = _taskActionsCache || [];
  if (!actions.length) {
    grid.innerHTML = '<span class="res-actions-empty">No actions configured.</span>';
    return;
  }
  grid.innerHTML = actions.map(a =>
    `<label class="res-action-item" title="${escHtml(a.action_desc || '')}">
      <input type="checkbox" value="${a.action_id}" onchange="this.closest('.res-action-item').classList.toggle('checked',this.checked)">
      ${escHtml(a.action_name)}
    </label>`
  ).join('');
}

function _taskGetCheckedActionIds() {
  const grid = document.getElementById('taskActionsGrid');
  if (!grid) return [];
  return Array.from(grid.querySelectorAll('input[type="checkbox"]:checked'))
    .map(cb => parseInt(cb.value, 10));
}

function taskResAttachChange(input) {
  const remaining = 5 - _taskResPendingFiles.length;
  _taskResPendingFiles.push(...Array.from(input.files).slice(0, remaining));
  input.value = '';
  _taskRenderResAttachPreviews();
}

function _taskRenderResAttachPreviews() {
  const wrap   = document.getElementById('taskResAttachPreviews');
  const addBtn = document.getElementById('taskResAttachAddBtn');
  if (!wrap) return;
  if (addBtn) addBtn.style.display = _taskResPendingFiles.length >= 5 ? 'none' : '';
  wrap.innerHTML = _taskResPendingFiles.map((f, i) =>
    `<div class="res-attach-thumb">
      <img src="${URL.createObjectURL(f)}" alt="${escHtml(f.name)}">
      <button type="button" class="res-attach-remove" onclick="taskResRemovePending(${i})" title="Remove">&times;</button>
    </div>`
  ).join('');
}

function taskResRemovePending(i) {
  _taskResPendingFiles.splice(i, 1);
  _taskRenderResAttachPreviews();
}

/* ── Mark-Done remarks modal ── */
async function openTaskDoneRemarksModal(onConfirm) {
  _taskDoneRemarksCallback = onConfirm;
  _taskResPendingFiles     = [];
  document.getElementById('taskDoneRemarksText').value = '';
  await _taskLoadActions();
  _taskRenderActionsGrid();
  _taskRenderResAttachPreviews();
  document.getElementById('taskDoneRemarksModal').classList.add('open');
  document.body.style.overflow = 'hidden';
  setTimeout(() => document.getElementById('taskDoneRemarksText').focus(), 60);
}

function closeTaskDoneRemarksModal() {
  document.getElementById('taskDoneRemarksModal').classList.remove('open');
  const detailOpen = document.getElementById('taskDetailModal').classList.contains('open');
  if (!detailOpen) document.body.style.overflow = '';
  _taskDoneRemarksCallback = null;
}

function overlayCloseTaskDoneRemarks(e) {
  if (e.target === document.getElementById('taskDoneRemarksModal')) closeTaskDoneRemarksModal();
}

function confirmTaskMarkDone() {
  const remarks   = document.getElementById('taskDoneRemarksText').value.trim();
  const actionIds = _taskGetCheckedActionIds();
  const files     = _taskResPendingFiles.slice();
  const cb = _taskDoneRemarksCallback;
  closeTaskDoneRemarksModal();
  if (cb) cb(remarks, actionIds, files);
}

async function deleteTaskFromDetail() {
  if (!_taskEditingId) return;
  const id = _taskEditingId;
  closeTaskDetailModal();
  await deleteTask(id);
}

function resetTaskForm() {
  document.getElementById('taskFormActions').style.display = '';
  document.getElementById('taskFormLoading').style.display = 'none';
  document.getElementById('taskFormError').style.display   = 'none';
  document.getElementById('taskSubmitBtn').disabled        = false;
}

async function saveTask(e) {
  e.preventDefault();
  const taskName = document.getElementById('taskName').value.trim();
  if (!taskName) {
    document.getElementById('taskFormError').style.display = '';
    document.getElementById('taskErrorMsg').textContent    = 'Task name is required.';
    return;
  }

  const newStatus = document.getElementById('taskStatus').value;
  const prevTask  = _taskEditingId ? _tasks.find(t => t.id === _taskEditingId) : null;

  if (_isTerminal(newStatus) && !_isTerminal(prevTask?.status)) {
    openTaskDoneRemarksModal((remarks, actionIds, files) => _execSaveTask(remarks, actionIds, files));
    return;
  }
  await _execSaveTask(null, [], []);
}

async function _execSaveTask(remarks, actionIds = [], files = []) {
  const taskName = document.getElementById('taskName').value.trim();
  if (!taskName) return;

  const newStatus  = document.getElementById('taskStatus').value;
  const prevTask   = _taskEditingId ? _tasks.find(t => t.id === _taskEditingId) : null;
  const isTerminal = _isTerminal(newStatus);

  let actual_end_date = prevTask?.actual_end_date ?? null;
  if (isTerminal && !actual_end_date) {
    actual_end_date = new Date().toISOString().slice(0, 10);
  } else if (!isTerminal) {
    actual_end_date = null;
  }

  const typeVal    = document.getElementById('taskType').value;
  const othersText = document.getElementById('taskTypeOthers').value.trim();
  const taskType   = typeVal === 'Others'
    ? (othersText ? `Others: ${othersText}` : 'Others')
    : (typeVal || null);

  const payload = {
    task_name:          taskName,
    task_type:          taskType,
    description:        document.getElementById('taskDesc').value.trim() || null,
    status:             newStatus,
    is_active:          document.getElementById('taskIsActive').checked,
    start_date:         document.getElementById('taskStart').value || null,
    estimated_end_date: document.getElementById('taskEstEnd').value || null,
    actual_end_date,
  };
  if (isTerminal) {
    // remarks = from Done modal on transition; fall back to form field when editing already-done task
    const notesVal = (remarks !== null && remarks !== undefined)
      ? remarks
      : (document.getElementById('taskResNotes')?.value?.trim() ?? '');
    if (notesVal) payload.resolution_notes = notesVal;
    if (actionIds.length) payload.resolution_action_ids = actionIds;
    if (files.length) {
      const entityId = _taskEditingId || 'new';
      const urls = [];
      for (const file of files) {
        const fd = new FormData();
        fd.append('entity_type', 'task');
        fd.append('entity_id',   entityId);
        fd.append('file',        file);
        try {
          const r = await fetch('/api/upload/resolution', { method: 'POST', headers: authHeaders(), body: fd });
          const d = await r.json();
          if (d.url) urls.push(d.url);
        } catch {}
      }
      if (urls.length) payload.resolution_attachment_urls = urls;
    }
  }

  document.getElementById('taskFormActions').style.display = 'none';
  document.getElementById('taskFormLoading').style.display = '';

  try {
    let res;
    if (_taskEditingId) {
      res = await fetch(`/api/tasks/${encodeURIComponent(_taskEditingId)}`, {
        method:  'PATCH',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body:    JSON.stringify(payload),
      });
    } else {
      res = await fetch('/api/tasks', {
        method:  'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body:    JSON.stringify(payload),
      });
    }
    if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
    const saved = await res.json();
    if (_taskEditingId) {
      const idx = _tasks.findIndex(t => t.id === _taskEditingId);
      if (idx !== -1) _tasks[idx] = saved;
      // Refresh date started display if start_date was auto-set
      const dsRow = document.getElementById('taskDateStartedRow');
      const dsVal = document.getElementById('taskDateStartedVal');
      if (saved.start_date && dsRow && dsVal) {
        dsVal.textContent   = fmtDate(saved.start_date);
        dsRow.style.display = '';
      }
      // Also sync the form field
      if (saved.start_date) document.getElementById('taskStart').value = saved.start_date;
      // Sync resolution notes field
      const resNotesEl = document.getElementById('taskResNotes');
      if (resNotesEl) resNotesEl.value = saved.resolution_notes ?? '';
      // Refresh logs to show movement comment
      await refreshTaskLogs();
    } else {
      _tasks.push(saved);
    }
    renderTaskBoard();
    closeTaskDetailModal();
    showToast(`Task ${_taskEditingId ? 'updated' : 'created'}.`);
  } catch (err) {
    document.getElementById('taskFormLoading').style.display = 'none';
    document.getElementById('taskFormActions').style.display = '';
    document.getElementById('taskFormError').style.display   = '';
    document.getElementById('taskErrorMsg').textContent      = err.message;
  }
}

/* ── Activity log (inside detail pane) ── */
function fmtHours(h) {
  if (h == null) return '';
  const n = parseFloat(h);
  if (!n) return '';
  return n % 1 === 0 ? `${n}h` : `${n.toFixed(2).replace(/\.?0+$/, '')}h`;
}

async function refreshTaskLogs() {
  if (!_taskEditingId) return;
  const list    = document.getElementById('taskLogList');
  const totalEl = document.getElementById('taskLogTotalHours');
  list.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const res  = await fetch(`/api/tasks/${encodeURIComponent(_taskEditingId)}/logs`, { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    const logs = await res.json();

    // Compute total hours (logs may not have hours_spent — keep for compatibility)
    const total = logs.reduce((sum, l) => sum + (parseFloat(l.hours_spent) || 0), 0);
    if (total > 0) {
      const display = total % 1 === 0 ? `${total}` : total.toFixed(2).replace(/\.?0+$/, '');
      totalEl.textContent   = `${display} hrs total`;
      totalEl.style.display = '';
    } else {
      totalEl.style.display = 'none';
    }

    if (logs.length === 0) {
      list.innerHTML = '<div class="activity-log-empty">No activity yet. Be the first to log something.</div>';
      return;
    }
    list.innerHTML = logs.map(log => {
      const hrs        = fmtHours(log.hours_spent);
      const isMovement = /^Status: .+ → .+$/.test(log.message);
      if (isMovement) {
        const parts   = log.message.slice('Status: '.length).split(' → ');
        const fromLbl = escHtml(parts[0] || '');
        const toLbl   = escHtml(parts[1] || '');
        return `
      <div class="activity-log-entry activity-log-movement">
        <div class="log-movement-row">
          <span class="log-movement-badge log-movement-from">${fromLbl}</span>
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
          <span class="log-movement-badge log-movement-to">${toLbl}</span>
        </div>
        <div class="log-meta log-meta-movement">
          <span class="log-author">${userRef(log.username, log.username)}</span>
          <span class="log-time">${fmtDateTime(log.created_at)}</span>
        </div>
      </div>`;
      }
      return `
      <div class="activity-log-entry">
        <div class="log-meta">
          <span class="log-author">${userRef(log.username, log.username)}</span>
          ${hrs ? `<span class="log-hours-badge">${escHtml(hrs)}</span>` : ''}
          <span class="log-time">${fmtDateTime(log.created_at)}</span>
        </div>
        <div class="log-message">${renderCommentPreview(log.message)}</div>
      </div>`;
    }).join('');
    list.scrollTop = list.scrollHeight;
  } catch (err) {
    list.innerHTML = `<div class="admin-error">Failed to load: ${escHtml(err.message)}</div>`;
  }
}

async function addTaskLog() {
  if (!_taskEditingId) return;
  const message = document.getElementById('taskLogMessage').value.trim();
  document.getElementById('taskLogAddError').style.display = 'none';
  if (!message) {
    document.getElementById('taskLogAddError').style.display    = '';
    document.getElementById('taskLogAddErrorMsg').textContent   = 'Message cannot be empty.';
    return;
  }
  const rawHours    = document.getElementById('taskLogHours').value.trim();
  const hours_spent = rawHours !== '' && parseFloat(rawHours) >= 0 ? parseFloat(rawHours) : null;
  try {
    const res = await fetch(`/api/tasks/${encodeURIComponent(_taskEditingId)}/logs`, {
      method:  'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ message, hours_spent }),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Failed');
    document.getElementById('taskLogMessage').value = '';
    document.getElementById('taskLogHours').value   = '';
    await refreshTaskLogs();
  } catch (err) {
    document.getElementById('taskLogAddError').style.display  = '';
    document.getElementById('taskLogAddErrorMsg').textContent = err.message;
  }
}

/* ── Ctrl+V paste-to-upload ── */
document.addEventListener('paste', e => {
  const ae = document.activeElement;
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.contentEditable === 'true')) return;

  const images = Array.from(e.clipboardData?.items || [])
    .filter(i => i.kind === 'file' && i.type.startsWith('image/'))
    .map(i => i.getAsFile()).filter(Boolean);
  if (!images.length) return;

  if (document.getElementById('taskDoneRemarksModal')?.classList.contains('open')) {
    const remaining = 5 - _taskResPendingFiles.length;
    _taskResPendingFiles.push(...images.slice(0, remaining));
    _taskRenderResAttachPreviews();
    e.preventDefault();
  }
});
