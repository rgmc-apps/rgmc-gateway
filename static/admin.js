'use strict';

/* ── Session helpers (mirrors script.js) ── */
const SESSION_KEY = 'rgmc_gateway_session';

function loadSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { return null; }
}
function clearSession() { localStorage.removeItem(SESSION_KEY); }

function adminSignOut() {
  clearSession();
  location.href = '/';
}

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

/* ── Microsoft Teams quick-message ── */
function _teamsMsgBtnHtml(onclickFn) {
  return `<button type="button" onclick="${onclickFn}()" title="Message on Microsoft Teams"
    style="display:inline-flex;align-items:center;gap:4px;padding:2px 10px;background:var(--gold-dim);
    border:1px solid var(--gold-border);border-radius:var(--radius-pill);color:var(--gold);
    font-size:11px;font-weight:600;cursor:pointer;line-height:1.6;">
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
      stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
    Teams</button>`;
}

function _openTeamsChat(upn) {
  if (!upn) { showToast('No email on file to message on Teams'); return; }
  window.open(`https://teams.microsoft.com/l/chat/0/0?users=${encodeURIComponent(upn)}`, '_blank', 'noopener');
}

function messageIssueReporterOnTeams() {
  const issue = _issuesCache.find(i => i.id === _editingIssueId);
  if (!issue) return;
  _openTeamsChat(issue.reporter_teams_upn || issue.email);
}

async function editIssueTeamsUpn() {
  const issue = _issuesCache.find(i => i.id === _editingIssueId);
  if (!issue) return;
  const current = issue.reporter_teams_upn || '';
  const value   = prompt('Teams email/UPN for this reporter (leave blank to use their ticket email):', current);
  if (value === null) return;
  const upn = value.trim() || null;
  try {
    const res  = await fetch(`/api/admin/issues/${issue.id}`, {
      method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ reporter_teams_upn: upn }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to save');
    issue.reporter_teams_upn = upn;
    showToast('Teams UPN updated');
  } catch (exc) {
    showToast(exc.message || 'Failed to save Teams UPN');
  }
}

function messageUserOnTeams(username) {
  const user = _usersCache.find(u => u.username === username);
  if (!user) return;
  _openTeamsChat(user.teams_upn || user.email);
}

function _stripHtml(html) {
  if (!html) return '';
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  return (tmp.textContent || tmp.innerText || '').trim();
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
  const d = new Date(iso);
  return d.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
}
function fmtDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/* ── State ── */
let currentTab          = 'issues';
let currentStatus       = 'pending';
let _requestsCache      = [];
let _rejectingId        = null;
let _usersCache         = [];
let _systemsCache       = [];
let _editingUserSystems = null;
let _editingUsername    = null;
let _adminCompanies     = [];
let _issuesCache        = [];
let _currentIssueStatus = 'all';
let _issPage            = 1;
let _issPerPage         = 25;
let _editingIssueId     = null;
let _adminIsAdmin       = false;
let _developersCache    = [];
let _devPerfCache       = [];
let _devPerfSelected    = null;
let _issFilteredRows    = [];
let _linkedTargetIds    = new Set(); // IDs that other issues point to (reverse-link detection)
let _userTaskCodeCache  = {};        // user_task id -> task_code

/* ── Discussions state ── */
let _discussionsCache   = [];
let _editingDiscId      = null;
let _discComments       = [];
let _discDeptId         = null;
let _discDeptName       = '';
let _discDeptsCache     = null;
let _discCreateItemsMode = null;     // 'dev' | 'task'

/* ── Common Fixes state ── */
let _cfCache              = null;
let _editingFixId         = null;
let _cfProblemEditor      = null;
let _cfFixEditor          = null;
let _cfFiles              = [];
let _cfExistingAttachments = [];
let _cfSearchQuery        = '';
let _cfIssueLinkCache     = [];
let _cfLightboxUrls       = [];
let _cfLightboxIdx        = 0;
const _cfBlobUrls         = new WeakMap();

let _lastAdminVisit     = null;
let _pollInterval       = null;
let _pollLastFetch      = null;
let _liveTimeInterval   = null;

let _currentConfigTab   = 'companies';
let _cfgCompaniesCache  = [];
let _cfgCategoriesCache = [];
let _cfgTypesCache      = [];
let _cfgNsiCache        = [];
let _cfgBrandsCache     = [];
let _cfgDeptsCache          = [];
let _cfgDevItemTypesCache   = [];
let _cfgDevItemTypeEditId   = null;
let _cfgTaskStatusesCache   = [];
let _cfgTaskStatusEditId    = null;
let _cfgTaskStatusDeptFilter = '';
let _cfgTsDeptNamesCache     = null;
let _cfgCompanyEditCode = null;
let _cfgCategoryEditId  = null;
let _cfgTypeEditId      = null;
let _cfgNsiEditId       = null;
let _cfgBrandEditCode   = null;
let _cfgDeptEditId      = null;
let _cfgActionsCache    = [];
let _cfgActionEditId    = null;
let _cfgAutoAssignCache     = [];
let _cfgAaTree              = [];
let _cfgAaEligibleUsers     = [];
let _cfgAaEditUsername      = null;
let _cfgAaSelectedUsername  = null;

let _adminDepartments   = [];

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
/* ── Rich editor instances ────────────────────────────────── */
let _resNotesEditor = null;
let _cePendingIdVal = null;
function _cePendingId() {
  if (!_cePendingIdVal) _cePendingIdVal = 'pending-' + Math.random().toString(36).slice(2, 10);
  return _cePendingIdVal;
}

document.addEventListener('DOMContentLoaded', () => {
  const session = loadSession();
  if (!session || !session.username || (!session.isAdmin && !session.isManagement)) {
    location.href = '/';
    return;
  }
  _adminIsAdmin = !!session.isAdmin;

  _resNotesEditor = initCommentEditor('issueResolutionNotes', {});
  initCommentEditor('issueResolutionRemarks', {});
  initCommentEditor('issueCommentInput', { uploadEntityType: 'issue', getEntityId: () => _editingIssueId });
  initCommentEditor('rejectRemarks', { uploadEntityType: 'access_request', getEntityId: () => _rejectingId });
  initCommentEditor('outageNotesText', { uploadEntityType: 'outage', getEntityId: () => _editingOutageId });
  initCommentEditor('qrResolutionNotes', { uploadEntityType: 'issue', getEntityId: () => _editingIssueId });
  initCommentEditor('promoteDevDesc', { uploadEntityType: 'dev_item', getEntityId: () => _cePendingId() });

  // Common Fixes editors
  _cfProblemEditor = initCommentEditor('cfProblemDescEditor', { uploadEntityType: 'common_fix', getEntityId: () => _editingFixId || _cePendingId() });
  _cfFixEditor     = initCommentEditor('cfFixDescEditor', { uploadEntityType: 'common_fix', getEntityId: () => _editingFixId || _cePendingId() });

  // Common Fixes drop zone wiring
  const dz = document.getElementById('cfDropZone');
  if (dz) {
    dz.addEventListener('dragover',  e => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop',      e => { e.preventDefault(); dz.classList.remove('dragover'); cfAddFiles(e.dataTransfer.files); });
    dz.addEventListener('click',     e => { if (e.target.tagName !== 'LABEL') document.getElementById('cfFileInput').click(); });
  }

  // Build profile dropdown
  const container = document.getElementById('adminHeaderUser');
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
      navItems.push(`<a href="/tasks" class="profile-menu-item">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
        Tasks Board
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
          <button class="profile-menu-item profile-menu-item--danger" onclick="adminSignOut()">
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
            Sign Out
          </button>
        </div>
      </div>`;
  }

  const _urlIssue = new URLSearchParams(window.location.search).get('issue');
  if (_urlIssue && !window._OPEN_ISSUE_ID) window._OPEN_ISSUE_ID = _urlIssue;

  loadIssues();
  _loadAdminCompanies();
  _loadAdminDepartments();
  setTimeout(hidePageLoader, 600);

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape')      { closeLinkedItemModal(); closeLightbox(); closeSystemModal(); closeRejectModal(); closeEditSystemsModal(); closeEditUserModal(); closeIssueModal(); closeProfileMenu(); closeCfgCompanyModal(); closeCfgCategoryModal(); closeCfgTypeModal(); closeCfgNsiModal(); closeCfgBrandModal(); closeCfgDeptModal(); closeCfgDevItemTypeModal(); closeCfgAutoAssignModal(); closeAddUserModal(); closeAllRowActionsMenus(); _closeIssActionsMenu(); closePromoteEpicModal(); closeIssueImportModal(); }
    if (e.key === 'ArrowLeft')   lightboxNav(-1);
    if (e.key === 'ArrowRight')  lightboxNav(1);
  });
  document.addEventListener('click', e => {
    closeProfileMenu();
    closeAllRowActionsMenus();
    if (_issActionsOpen && !document.getElementById('issActionsWrap')?.contains(e.target)) _closeIssActionsMenu();
    if (_putDeptOpen && !document.getElementById('putDeptWrap')?.contains(e.target)) _closePutDeptDropdown();
    if (_putUserOpen && !document.getElementById('putUserWrap')?.contains(e.target)) _closePutUserDropdown();
  });

  // Show/hide resolution fields when status changes
  document.getElementById('issueStatusSelect').addEventListener('change', function () {
    _toggleIssueResolution(this.value);
    // Auto-fill resolved_by from the selected assignee when switching to a terminal status
    if (this.value === 'resolved' || this.value === 'closed') {
      const resolvedByInput = document.getElementById('issueResolvedBy');
      if (!resolvedByInput.value.trim()) {
        const sel = document.getElementById('issueAssignedTo');
        const opt = sel.options[sel.selectedIndex];
        if (opt && opt.value) {
          const label = opt.textContent.trim().replace(/\s*\(@[^)]+\)\s*$/, '').trim();
          resolvedByInput.value = label;
        }
      }
    }
  });
});

/* ── Tab switching ── */
function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll('.admin-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.admin-panel').forEach(p => p.classList.toggle('active', p.id === `panel-${tab}`));

  if (tab === 'requests') loadRequests(currentStatus);
  if (tab === 'users')      loadUsers();
  if (tab === 'systems')    loadSystems();
  if (tab === 'issues')     loadIssues(_currentIssueStatus);
  if (tab === 'commonissues') loadCommonIssues();
  if (tab === 'commonfix')  loadCommonFixes();
  if (tab === 'devperf')    loadDevPerf();
  if (tab === 'config')     _loadCurrentConfigSub();
  if (tab === 'outages')    loadOutages();
  if (tab === 'discussions') loadDiscussions();
}

function switchStatus(status) {
  currentStatus = status;
  document.querySelectorAll('.status-tab').forEach(b => b.classList.toggle('active', b.dataset.status === status));
  loadRequests(status);
}

/* ── Requests ── */
async function loadRequests(status) {
  const wrap = document.getElementById('requests-body');
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';

  try {
    const res = await fetch(`/api/admin/requests?status=${status}`, { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    const rows = await res.json();
    _requestsCache = rows;

    // Update pending badge
    if (status === 'pending') {
      const badge = document.getElementById('pendingCount');
      badge.textContent = rows.length || '';
      badge.style.display = rows.length ? '' : 'none';
    }

    if (rows.length === 0) {
      wrap.innerHTML = `<div class="admin-empty">No ${status} requests.</div>`;
      return;
    }

    wrap.innerHTML = `
      <table class="admin-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Company</th>
            <th>Department</th>
            <th>Position</th>
            <th>Email</th>
            <th>Systems</th>
            ${status === 'approved' ? '<th>Username</th>' : ''}
            <th>${status === 'pending' ? 'Requested' : status === 'approved' ? 'Approved' : 'Rejected'}</th>
            ${status === 'rejected' ? '<th>Reason</th>' : ''}
            ${status === 'pending'  ? '<th>Actions</th>' : ''}
          </tr>
        </thead>
        <tbody>
          ${rows.map(r => renderRequestRow(r, status)).join('')}
        </tbody>
      </table>`;
  } catch (err) {
    wrap.innerHTML = `<div class="admin-error">Failed to load requests: ${escHtml(err.message)}</div>`;
  }
}

function renderRequestRow(r, status) {
  const mi = r.middle_initial ? ` ${r.middle_initial}.` : '';
  const name = `${escHtml(r.first_name)}${escHtml(mi)} ${escHtml(r.last_name)}`;
  const systems = (r.systems || []).map(s => `<span class="sys-pill">${escHtml(s)}</span>`).join('');
  const date = status === 'pending' ? fmtDateTime(r.created_at) : fmtDateTime(r.processed_at);
  const usernameCol  = status === 'approved' ? `<td><code class="mono-val">${escHtml(r.username || '—')}</code></td>` : '';
  const remarkCol    = status === 'rejected'
    ? `<td class="date-cell">${r.rejection_remarks ? escHtml(r.rejection_remarks) : '<span class="text-muted">—</span>'}</td>` : '';
  const actionCol    = status === 'pending'
    ? `<td class="action-cell">
        <button class="btn-tbl-approve" onclick="approveRequest('${r.id}')">Approve</button>
        <button class="btn-tbl-danger"  onclick="openRejectModal('${r.id}')">Reject</button>
       </td>` : '';
  return `<tr>
    <td><span class="user-name">${name}</span></td>
    <td>${escHtml(r.company)}</td>
    <td>${escHtml(r.department)}</td>
    <td>${escHtml(r.position)}</td>
    <td><a href="mailto:${escHtml(r.email)}" class="tbl-link">${escHtml(r.email)}</a></td>
    <td><div class="sys-pills">${systems || '—'}</div></td>
    ${usernameCol}
    <td class="date-cell">${date}</td>
    ${remarkCol}
    ${actionCol}
  </tr>`;
}

/* ── Request actions (approve / reject) ── */

async function approveRequest(id) {
  const r = _requestsCache.find(x => x.id === id);
  const name = r ? `${r.first_name} ${r.last_name}`.trim() : id;
  if (!await showConfirm({ title: 'Approve Request', message: `Approve the access request from ${name}?`, detail: 'This will generate a username and send a notification email.', confirmText: 'Approve' })) return;

  try {
    const res = await fetch(`/api/admin/requests/${encodeURIComponent(id)}/approve`, {
      method: 'POST', headers: authHeaders(),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Approval failed');
    showToast(`Request approved. Username: ${data.username || '—'}`);
    loadRequests(currentStatus);
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

function openRejectModal(id) {
  const r = _requestsCache.find(x => x.id === id);
  if (!r) return;
  _rejectingId = id;
  const name = `${r.first_name} ${r.last_name}`.trim();
  document.getElementById('rejectModalName').textContent = name;
  document.getElementById('rejectSystems').textContent = (r.systems || []).join(', ') || '—';
  document.getElementById('rejectRemarks').value = '';
  resetRejectModal();
  document.getElementById('rejectModal').classList.add('open');
  document.body.style.overflow = 'hidden';
  setTimeout(() => document.getElementById('rejectRemarks').focus(), 60);
}

function closeRejectModal() {
  document.getElementById('rejectModal').classList.remove('open');
  document.body.style.overflow = '';
  _rejectingId = null;
}

function overlayCloseReject(e) {
  if (e.target === document.getElementById('rejectModal')) closeRejectModal();
}

function resetRejectModal() {
  document.getElementById('rejectFormActions').style.display = '';
  document.getElementById('rejectFormLoading').style.display = 'none';
  document.getElementById('rejectFormError').style.display   = 'none';
}

async function confirmReject() {
  if (!_rejectingId) return;
  const remarks = document.getElementById('rejectRemarks').value.trim() || null;

  document.getElementById('rejectFormActions').style.display = 'none';
  document.getElementById('rejectFormLoading').style.display = '';
  document.getElementById('rejectFormError').style.display   = 'none';

  try {
    const res = await fetch(`/api/admin/requests/${encodeURIComponent(_rejectingId)}/reject`, {
      method:  'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ remarks }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Rejection failed');
    closeRejectModal();
    showToast('Request rejected. Notification sent to user.');
    loadRequests(currentStatus);
  } catch (err) {
    document.getElementById('rejectFormLoading').style.display = 'none';
    document.getElementById('rejectFormActions').style.display = '';
    document.getElementById('rejectFormError').style.display   = '';
    document.getElementById('rejectErrorMsg').textContent = err.message;
  }
}

/* ── Users ── */
async function loadUsers() {
  const wrap = document.getElementById('users-body');
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';

  try {
    const res = await fetch('/api/admin/users', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    const rows = await res.json();
    _usersCache = rows;

    if (rows.length === 0) {
      wrap.innerHTML = '<div class="admin-empty">No users found. Run the migration SQL to seed users from existing approved requests.</div>';
      return;
    }

    wrap.innerHTML = `
      <table class="admin-table">
        <thead>
          <tr>
            <th style="width:44px;"></th>
            <th>Username</th>
            <th>Name</th>
            <th>Company</th>
            <th>Department</th>
            <th>Email</th>
            <th>Systems</th>
            <th>Role</th>
            <th>GitHub</th>
            <th>Joined</th>
            <th style="width:36px;"></th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(u => renderUserRow(u)).join('')}
        </tbody>
      </table>`;
  } catch (err) {
    wrap.innerHTML = `<div class="admin-error">Failed to load users: ${escHtml(err.message)}</div>`;
  }
}

const GH_ICON_SVG = '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>';

function _renderGithubCell(u) {
  if (!u.is_developer) return '<span class="text-muted">—</span>';
  if (!u.github_username) return '<span class="text-muted">Not linked</span>';
  const login = escHtml(u.github_username);
  return `<span class="gh-cell">
    <a href="https://github.com/${login}" target="_blank" rel="noopener" class="gh-badge">${GH_ICON_SVG}@${login}</a>
    <button type="button" class="gh-unlink-btn" title="Unlink GitHub account" onclick="adminUnlinkGithub('${escHtml(u.username)}')">&times;</button>
  </span>`;
}

async function adminUnlinkGithub(uname) {
  if (!await showConfirm({ title: 'Unlink GitHub Account', message: `Unlink GitHub account for "${uname}"?`, confirmText: 'Unlink', danger: true })) return;
  try {
    const res = await fetch(`/api/admin/users/${encodeURIComponent(uname)}`, {
      method:  'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ github_username: null }),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Failed to unlink');
    showToast(`GitHub account unlinked for ${uname}.`);
    loadUsers();
  } catch (err) {
    showToast(err.message);
  }
}

function renderUserRow(u) {
  const name    = `${escHtml(u.first_name)} ${escHtml(u.last_name)}`.trim();
  const systems = (u.systems || []).length;
  const initial = escHtml((u.first_name || u.username || '?').charAt(0).toUpperCase());
  const av      = u.avatar_url && u.avatar_url.startsWith('https://') ? u.avatar_url : '';
  const avatarHtml = av
    ? `<div class="tbl-avatar"><img src="${escHtml(av)}" class="tbl-avatar-img" alt="${initial}"></div>`
    : `<div class="tbl-avatar tbl-avatar-initial">${initial}</div>`;

  const adminBadge    = u.is_admin
    ? '<span class="badge-admin">Admin</span>'
    : '<span class="badge-user">User</span>';
  const devBadge      = u.is_developer      ? '<span class="badge-dev">Dev</span>'  : '';
  const mgmtBadge     = u.is_management     ? '<span class="badge-admin" style="background:var(--accent-muted,#78350f);color:#fef9c3;">Mgmt</span>' : '';
  const deptHeadBadge = u.is_department_head ? '<span class="badge-admin" style="background:rgba(14,165,233,0.18);color:#38bdf8;border:1px solid rgba(56,189,248,0.3);">Dept Head</span>' : '';
  const toggleAdminLabel    = u.is_admin           ? 'Revoke Admin'    : 'Make Admin';
  const toggleDevLabel      = u.is_developer       ? 'Revoke Dev'      : 'Make Dev';
  const toggleMgmtLabel     = u.is_management      ? 'Revoke Mgmt'     : 'Make Mgmt';
  const toggleDeptHeadLabel = u.is_department_head ? 'Revoke Dept Head' : 'Make Dept Head';
  const uname = escHtml(u.username);

  const dropId = `udrop-${uname}`;
  return `<tr id="user-row-${uname}" oncontextmenu="return openRowContextMenu(event,'${dropId}')">
    <td style="padding:6px 8px 6px 16px;">${avatarHtml}</td>
    <td><code class="mono-val">${uname}</code></td>
    <td><span class="user-name">${name || '—'}</span></td>
    <td>${escHtml(u.company || '')}</td>
    <td>${escHtml(u.department || '')}</td>
    <td><a href="mailto:${escHtml(u.email)}" class="tbl-link">${escHtml(u.email)}</a></td>
    <td><span class="systems-count">${systems} system${systems !== 1 ? 's' : ''}</span></td>
    <td>${adminBadge} ${devBadge} ${mgmtBadge} ${deptHeadBadge}</td>
    <td>${_renderGithubCell(u)}</td>
    <td class="date-cell">${fmtDate(u.created_at)}</td>
    <td class="action-cell action-cell--compact">
      <div class="row-actions-dropdown">
        <button class="row-actions-trigger" onclick="toggleRowActionsMenu('${dropId}',event)" title="Actions (or right-click the row)">···</button>
        <div class="row-actions-menu" id="${dropId}">
          <div class="row-actions-menu-section">
            <button class="row-actions-item" onclick="closeAllRowActionsMenus();openEditUserModal('${uname}')">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              Edit User
            </button>
            <button class="row-actions-item" onclick="closeAllRowActionsMenus();openEditSystemsModal('${uname}')">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
              Manage Systems
            </button>
            <button class="row-actions-item" onclick="closeAllRowActionsMenus();messageUserOnTeams('${uname}')">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
              Message on Teams
            </button>
          </div>
          <div class="row-actions-menu-section">
            <button class="row-actions-item" onclick="closeAllRowActionsMenus();toggleAdmin('${uname}',${u.is_admin})">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
              ${toggleAdminLabel}
            </button>
            <button class="row-actions-item" onclick="closeAllRowActionsMenus();toggleDeveloper('${uname}',${u.is_developer})">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
              ${toggleDevLabel}
            </button>
            <button class="row-actions-item" onclick="closeAllRowActionsMenus();toggleManagement('${uname}',${u.is_management})">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
              ${toggleMgmtLabel}
            </button>
            <button class="row-actions-item" onclick="closeAllRowActionsMenus();toggleDeptHead('${uname}',${u.is_department_head})">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M6 20v-2a6 6 0 0 1 12 0v2"/><polyline points="9 11 12 14 15 11"/></svg>
              ${toggleDeptHeadLabel}
            </button>
          </div>
          <div class="row-actions-menu-section">
            <button class="row-actions-item is-danger" onclick="closeAllRowActionsMenus();deleteUser('${uname}')">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>
              Delete User
            </button>
          </div>
        </div>
      </div>
    </td>
  </tr>`;
}

/* ── Row action dropdown / right-click context menu ──
   Shared by the Users and Systems tables: a compact trigger button opens
   the menu below itself, while right-clicking anywhere on the row opens
   the same menu at the cursor — no need to scroll to a wide actions column. */
function _positionRowActionsMenu(menu, x, y, alignRight) {
  menu.style.left = '0px';
  menu.style.top  = '0px';
  menu.classList.add('open');
  const rect = menu.getBoundingClientRect();
  const vw = window.innerWidth, vh = window.innerHeight;
  let left = alignRight ? x - rect.width : x;
  let top  = y;
  if (left < 8) left = 8;
  if (left + rect.width > vw - 8) left = Math.max(8, vw - rect.width - 8);
  if (top + rect.height > vh - 8) top = Math.max(8, y - rect.height);
  menu.style.left = left + 'px';
  menu.style.top  = top + 'px';
}

function toggleRowActionsMenu(id, e) {
  e.stopPropagation();
  const menu   = document.getElementById(id);
  const isOpen = menu.classList.contains('open');
  closeAllRowActionsMenus();
  if (isOpen) return;
  const rect = e.currentTarget.getBoundingClientRect();
  _positionRowActionsMenu(menu, rect.right, rect.bottom + 4, true);
}

function openRowContextMenu(e, id) {
  if (e.target.closest('a, button, input, textarea')) return true; // let native menu / controls work
  e.preventDefault();
  e.stopPropagation();
  const menu   = document.getElementById(id);
  const isOpen = menu.classList.contains('open');
  closeAllRowActionsMenus();
  if (!isOpen) _positionRowActionsMenu(menu, e.clientX, e.clientY, false);
  return false;
}

function closeAllRowActionsMenus() {
  document.querySelectorAll('.row-actions-menu.open').forEach(m => m.classList.remove('open'));
}

async function toggleAdmin(username, currentIsAdmin) {
  const newVal = !currentIsAdmin;
  const label  = newVal ? 'grant admin to' : 'revoke admin from';
  if (!await showConfirm({ title: 'Change Role', message: `Are you sure you want to ${label} "${username}"?`, confirmText: 'Confirm', danger: !newVal })) return;

  try {
    const res = await fetch(`/api/admin/users/${encodeURIComponent(username)}`, {
      method:  'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ is_admin: newVal }),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Failed');
    showToast(`Admin ${newVal ? 'granted to' : 'revoked from'} ${username}`);
    loadUsers();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

async function toggleDeveloper(username, currentIsDev) {
  const newVal = !currentIsDev;
  const label  = newVal ? 'grant developer access to' : 'revoke developer access from';
  if (!await showConfirm({ title: 'Change Role', message: `Are you sure you want to ${label} "${username}"?`, confirmText: 'Confirm', danger: !newVal })) return;

  try {
    const res = await fetch(`/api/admin/users/${encodeURIComponent(username)}`, {
      method:  'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ is_developer: newVal }),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Failed');
    showToast(`Developer access ${newVal ? 'granted to' : 'revoked from'} ${username}`);
    loadUsers();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

async function toggleManagement(username, currentIsMgmt) {
  const newVal = !currentIsMgmt;
  const label  = newVal ? 'grant management access to' : 'revoke management access from';
  if (!await showConfirm({ title: 'Change Role', message: `Are you sure you want to ${label} "${username}"?`, confirmText: 'Confirm', danger: !newVal })) return;

  try {
    const res = await fetch(`/api/admin/users/${encodeURIComponent(username)}`, {
      method:  'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ is_management: newVal }),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Failed');
    showToast(`Management access ${newVal ? 'granted to' : 'revoked from'} ${username}`);
    loadUsers();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

async function toggleDeptHead(username, currentIsDeptHead) {
  const newVal = !currentIsDeptHead;
  const label  = newVal ? 'grant department head access to' : 'revoke department head access from';
  if (!await showConfirm({ title: 'Change Role', message: `Are you sure you want to ${label} "${username}"?`, confirmText: 'Confirm', danger: !newVal })) return;

  try {
    const res = await fetch(`/api/admin/users/${encodeURIComponent(username)}`, {
      method:  'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ is_department_head: newVal }),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Failed');
    showToast(`Department head ${newVal ? 'granted to' : 'revoked from'} ${username}`);
    loadUsers();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

async function deleteUser(username) {
  if (!await showConfirm({ title: 'Delete User', message: `Delete user "${username}"?`, detail: 'This cannot be undone. They will lose portal access.', confirmText: 'Delete', danger: true })) return;
  try {
    const res = await fetch(`/api/admin/users/${encodeURIComponent(username)}`, {
      method:  'DELETE',
      headers: authHeaders(),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Failed');
    showToast(`User ${username} deleted`);
    loadUsers();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* ── Add User ── */
let _auSearchTimer    = null;
let _auSuggestTimer   = null;
let _auUsernameManual = false;

async function openAddUserModal() {
  document.getElementById('addUserForm').reset();
  document.getElementById('auSuggestions').style.display = 'none';
  document.getElementById('auFormActions').style.display = '';
  document.getElementById('auFormLoading').style.display = 'none';
  document.getElementById('auFormError').style.display   = 'none';
  document.getElementById('auSendEmail').checked = true;
  _auUsernameManual = false;
  _fillCompanySelect('auCompany', '');
  _fillDeptSelect('auDepartment', '');
  document.getElementById('addUserModal').classList.add('open');
  document.body.style.overflow = 'hidden';
  setTimeout(() => document.getElementById('auFirstName').focus(), 60);

  await _ensureSystemsCache();
  document.getElementById('auSystemsGrid').innerHTML = _systemsGridHtml([]);
}

function auMarkUsernameManual() {
  _auUsernameManual = true;
}

function auSuggestUsernameDebounced() {
  clearTimeout(_auSuggestTimer);
  _auSuggestTimer = setTimeout(auSuggestUsername, 400);
}

async function auSuggestUsername() {
  if (_auUsernameManual) return;
  const first = document.getElementById('auFirstName').value.trim();
  const last  = document.getElementById('auLastName').value.trim();
  const mi    = document.getElementById('auMiddleInitial').value.trim();
  if (!first || !last) return;
  try {
    const res  = await fetch(`/api/admin/users/suggest-username?first=${encodeURIComponent(first)}&last=${encodeURIComponent(last)}&mi=${encodeURIComponent(mi)}`, { headers: authHeaders() });
    const data = await res.json();
    if (data.username && !_auUsernameManual) {
      document.getElementById('auUsername').value = data.username;
    }
  } catch { /* silent */ }
}

function generateAddUserPassword() {
  const upper   = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower   = 'abcdefghijkmnpqrstuvwxyz';
  const digits  = '23456789';
  const special = '!@#$%&*';
  const all = upper + lower + digits + special;
  let pw = upper[Math.floor(Math.random() * upper.length)]
         + lower[Math.floor(Math.random() * lower.length)]
         + digits[Math.floor(Math.random() * digits.length)]
         + special[Math.floor(Math.random() * special.length)];
  for (let i = 4; i < 12; i++) pw += all[Math.floor(Math.random() * all.length)];
  pw = pw.split('').sort(() => Math.random() - 0.5).join('');
  const field = document.getElementById('auPassword');
  field.value = pw;
  navigator.clipboard.writeText(pw).then(
    () => showToast('Password generated and copied to clipboard'),
    () => showToast('Password generated — copy it from the field'),
  );
}

function closeAddUserModal() {
  document.getElementById('addUserModal').classList.remove('open');
  document.body.style.overflow = '';
  document.getElementById('auSuggestions').style.display = 'none';
  clearTimeout(_auSuggestTimer);
  _auUsernameManual = false;
}

function overlayCloseAddUser(e) {
  if (e.target === document.getElementById('addUserModal')) closeAddUserModal();
}

function onAuNameSearch(val) {
  const box = document.getElementById('auSuggestions');
  clearTimeout(_auSearchTimer);
  if (val.trim().length < 2) { box.style.display = 'none'; return; }
  _auSearchTimer = setTimeout(async () => {
    try {
      const res  = await fetch(`/api/admin/users/search?q=${encodeURIComponent(val.trim())}`, { headers: authHeaders() });
      const data = await res.json();
      if (!Array.isArray(data) || data.length === 0) {
        box.innerHTML = '<div class="au-sug-no-results">No matching names found in access requests</div>';
        box.style.display = '';
        return;
      }
      box.innerHTML = data.map((r, i) => {
        const name = [r.first_name, r.middle_initial ? r.middle_initial + '.' : '', r.last_name].filter(Boolean).join(' ');
        const meta = [r.company, r.department, r.email].filter(Boolean).join(' · ');
        return `<div class="au-suggestion-item" onclick="auSelectSuggestion(${i})" data-idx="${i}">${
          `<span class="au-sug-name">${escHtml(name)}</span>` +
          (meta ? `<span class="au-sug-meta">${escHtml(meta)}</span>` : '')
        }</div>`;
      }).join('');
      box.dataset.results = JSON.stringify(data);
      box.style.display = '';
    } catch { box.style.display = 'none'; }
  }, 300);
}

async function auSelectSuggestion(idx) {
  const box  = document.getElementById('auSuggestions');
  const data = JSON.parse(box.dataset.results || '[]');
  const r    = data[idx];
  if (!r) return;
  document.getElementById('auFirstName').value      = r.first_name      || '';
  document.getElementById('auMiddleInitial').value  = r.middle_initial  || '';
  document.getElementById('auLastName').value       = r.last_name       || '';
  document.getElementById('auEmail').value          = r.email           || '';
  _fillCompanySelect('auCompany', r.company || '');
  _fillDeptSelect('auDepartment', r.department || '');
  document.getElementById('auPosition').value       = r.position        || '';
  const fullName = [r.first_name, r.middle_initial, r.last_name].filter(Boolean).join(' ');
  document.getElementById('auNameSearch').value = fullName;
  box.style.display = 'none';
  // Use the backend suggest endpoint for a unique, properly formatted username
  _auUsernameManual = false;
  await auSuggestUsername();
  document.getElementById('auUsername').focus();
}

async function submitAddUser(e) {
  e.preventDefault();
  document.getElementById('auFormActions').style.display = 'none';
  document.getElementById('auFormError').style.display   = 'none';
  document.getElementById('auFormLoading').style.display = '';

  const auPasswordVal = document.getElementById('auPassword').value.trim();
  const auSystems = Array.from(document.querySelectorAll('#auSystemsGrid input[name="sys"]'))
    .filter(cb => cb.checked).map(cb => cb.value);
  const payload = {
    username:       document.getElementById('auUsername').value.trim().toLowerCase(),
    first_name:     document.getElementById('auFirstName').value.trim(),
    middle_initial: document.getElementById('auMiddleInitial').value.trim(),
    last_name:      document.getElementById('auLastName').value.trim(),
    display_name:   document.getElementById('auDisplayName').value.trim(),
    email:          document.getElementById('auEmail').value.trim(),
    company:        document.getElementById('auCompany').value.trim(),
    department:     document.getElementById('auDepartment').value.trim(),
    position:       document.getElementById('auPosition').value.trim(),
    is_admin:            document.getElementById('auIsAdmin').checked,
    is_developer:        document.getElementById('auIsDeveloper').checked,
    is_management:       document.getElementById('auIsManagement').checked,
    is_department_head:  document.getElementById('auIsDepartmentHead').checked,
    systems:             auSystems,
    send_email:          document.getElementById('auSendEmail').checked,
  };
  if (auPasswordVal) payload.password = auPasswordVal;

  try {
    const res = await fetch('/api/admin/users', {
      method:  'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to create user');
    closeAddUserModal();
    showToast(`User "${payload.username}" created`);
    loadUsers();
  } catch (err) {
    document.getElementById('auFormLoading').style.display = 'none';
    document.getElementById('auFormActions').style.display = '';
    document.getElementById('auFormError').style.display   = '';
    document.getElementById('auErrorMsg').textContent = err.message;
  }
}

// Close suggestions when clicking outside
document.addEventListener('click', e => {
  const box = document.getElementById('auSuggestions');
  if (box && !box.contains(e.target) && e.target.id !== 'auNameSearch') {
    box.style.display = 'none';
  }
});

/* ── Systems ── */
let _editingSystemId  = null;
let _sysTagsList      = [];
let _pingResults      = {};
let _sysSearchQuery   = '';
let _winPendingFiles  = { launcher: null, manifest: null };
let _sysSelectedIds   = new Set();

async function loadSystems() {
  const wrap = document.getElementById('systems-body');
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const res = await fetch('/api/admin/systems', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    _systemsCache = await res.json();
    _sysSelectedIds.forEach(id => { if (!_systemsCache.some(s => s.id === id)) _sysSelectedIds.delete(id); });
    _renderSystemsTable();
  } catch (err) {
    wrap.innerHTML = `<div class="admin-error">Failed to load systems: ${escHtml(err.message)}</div>`;
  }
}

function _filteredSystems() {
  const q = _sysSearchQuery.toLowerCase().trim();
  return q
    ? _systemsCache.filter(s =>
        (s.name            || '').toLowerCase().includes(q) ||
        (s.category        || '').toLowerCase().includes(q) ||
        (s.system_sub_category || '').toLowerCase().includes(q) ||
        (s.tags            || '').toLowerCase().includes(q) ||
        (s.primary_url     || '').toLowerCase().includes(q) ||
        (s.git_link        || '').toLowerCase().includes(q) ||
        (s.is_task ? 'task' : 'system').includes(q)
      )
    : _systemsCache;
}

function _renderSystemsTable() {
  const wrap = document.getElementById('systems-body');
  if (!wrap) return;

  const rows = _filteredSystems();

  if (_systemsCache.length === 0) {
    wrap.innerHTML = '<div class="admin-empty">No systems found. Add one above.</div>';
    return;
  }
  if (rows.length === 0) {
    wrap.innerHTML = `<div class="admin-empty">No systems match <strong>"${escHtml(_sysSearchQuery)}"</strong>.</div>`;
    return;
  }

  const n = _sysSelectedIds.size;
  const bulkBar = n ? `
    <div class="admin-bulk-bar">
      <span>${n} selected</span>
      <button type="button" class="btn-admin-secondary" onclick="openSysBulkEditModal()">Bulk Edit…</button>
      <button type="button" class="btn-admin-secondary" onclick="clearSysSelection()">Clear</button>
    </div>` : '';
  const allChecked = rows.length > 0 && rows.every(s => _sysSelectedIds.has(s.id));

  wrap.innerHTML = `
    ${bulkBar}
    <table class="admin-table">
      <thead>
        <tr>
          <th style="width:28px;"><input type="checkbox" ${allChecked ? 'checked' : ''} onchange="toggleSysSelectAll(this.checked)" aria-label="Select all"></th>
          <th>Name</th><th>Type</th><th>Category</th><th>Sub-category</th><th>Visible</th>
          <th>Primary URL</th><th>Label</th><th>Backup URL</th>
          <th>Git</th><th>Tags</th><th>Status</th><th>Order</th><th style="width:36px;"></th>
        </tr>
      </thead>
      <tbody>${rows.map(s => renderSystemRow(s)).join('')}</tbody>
    </table>`;
}

function sysSearch(val) {
  _sysSearchQuery = val;
  const clearBtn = document.getElementById('sysSearchClear');
  if (clearBtn) clearBtn.style.display = val ? '' : 'none';
  _renderSystemsTable();
}

function sysClearSearch() {
  _sysSearchQuery = '';
  const input = document.getElementById('sysSearchInput');
  const clearBtn = document.getElementById('sysSearchClear');
  if (input)    { input.value = ''; input.focus(); }
  if (clearBtn) clearBtn.style.display = 'none';
  _renderSystemsTable();
}

/* ── Bulk select + bulk edit ── */

function toggleSysRowSelect(id, checked) {
  if (checked) _sysSelectedIds.add(id); else _sysSelectedIds.delete(id);
  _renderSystemsTable();
}

function toggleSysSelectAll(checked) {
  _filteredSystems().forEach(s => checked ? _sysSelectedIds.add(s.id) : _sysSelectedIds.delete(s.id));
  _renderSystemsTable();
}

function clearSysSelection() {
  _sysSelectedIds.clear();
  _renderSystemsTable();
}

function onSysBulkToggle(checkboxId, fieldId) {
  document.getElementById(fieldId).disabled = !document.getElementById(checkboxId).checked;
}

function openSysBulkEditModal() {
  const n = _sysSelectedIds.size;
  if (!n) return;

  document.getElementById('sysBulkEditCount').textContent =
    `Applies to ${n} selected system${n === 1 ? '' : 's'}.`;
  document.getElementById('sysBulkSubmitCount').textContent = n;

  document.getElementById('sysBulkApplySubCategory').checked = false;
  document.getElementById('sysBulkSubCategory').value = '';
  document.getElementById('sysBulkSubCategory').disabled = true;
  document.getElementById('sysBulkApplyHelpdeskVisible').checked = false;
  document.getElementById('sysBulkHelpdeskVisible').value = 'true';
  document.getElementById('sysBulkHelpdeskVisible').disabled = true;
  document.getElementById('sysBulkApplyVisible').checked = false;
  document.getElementById('sysBulkVisible').value = 'true';
  document.getElementById('sysBulkVisible').disabled = true;

  document.getElementById('sysBulkEditActions').style.display = '';
  document.getElementById('sysBulkEditLoading').style.display = 'none';
  document.getElementById('sysBulkEditError').style.display   = 'none';

  document.getElementById('sysBulkEditModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeSysBulkEditModal() {
  document.getElementById('sysBulkEditModal').classList.remove('open');
  document.body.style.overflow = '';
}

function overlayCloseSysBulkEdit(e) {
  if (e.target === document.getElementById('sysBulkEditModal')) closeSysBulkEditModal();
}

async function submitSysBulkEdit() {
  const patch = {};
  if (document.getElementById('sysBulkApplySubCategory').checked) {
    patch.system_sub_category = document.getElementById('sysBulkSubCategory').value.trim() || null;
  }
  if (document.getElementById('sysBulkApplyHelpdeskVisible').checked) {
    patch.is_helpdesk_visible = document.getElementById('sysBulkHelpdeskVisible').value === 'true';
  }
  if (document.getElementById('sysBulkApplyVisible').checked) {
    patch.is_visible = document.getElementById('sysBulkVisible').value === 'true';
  }

  const errEl = document.getElementById('sysBulkEditError');
  if (!Object.keys(patch).length) {
    errEl.style.display = '';
    document.getElementById('sysBulkEditErrorMsg').textContent = 'Select at least one field to update.';
    return;
  }

  document.getElementById('sysBulkEditActions').style.display  = 'none';
  document.getElementById('sysBulkEditLoading').style.display  = '';
  errEl.style.display = 'none';

  const ids = [..._sysSelectedIds];
  try {
    const results = await Promise.all(ids.map(id =>
      fetch(`/api/admin/systems/${encodeURIComponent(id)}`, {
        method:  'PATCH',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body:    JSON.stringify(patch),
      })
    ));
    const failed = results.filter(r => !r.ok).length;
    closeSysBulkEditModal();
    clearSysSelection();
    await loadSystems();
    showToast(failed
      ? `Updated ${ids.length - failed} of ${ids.length} systems — ${failed} failed.`
      : `Updated ${ids.length} system${ids.length === 1 ? '' : 's'}.`);
  } catch (err) {
    document.getElementById('sysBulkEditLoading').style.display = 'none';
    document.getElementById('sysBulkEditActions').style.display = '';
    errEl.style.display = '';
    document.getElementById('sysBulkEditErrorMsg').textContent = err.message;
  }
}

function renderSystemRow(s) {
  const catClass = { RGMC: 'label-rgmc', SBIC: 'label-sbic', 'NAV Sites': 'label-nav' }[s.category] || 'label-rgmc';
  const visibleBadge = s.is_visible !== false
    ? '<span class="badge-visible">Visible</span>'
    : '<span class="badge-hidden">Hidden</span>';
  const typeBadge = s.is_task
    ? '<span class="badge-item-task">Task</span>'
    : s.is_windows_based
      ? '<span class="badge-item-windows">Windows</span>'
      : '<span class="badge-item-system">System</span>';
  const primaryUrlCell = s.primary_url
    ? `<a href="${escHtml(s.primary_url)}" target="_blank" rel="noopener" class="tbl-link url-cell" title="${escHtml(s.primary_url)}">${escHtml(truncUrl(s.primary_url))}</a>`
    : '<span class="text-muted">—</span>';
  const dropId = `sdrop-${s.id}`;
  return `<tr oncontextmenu="return openRowContextMenu(event,'${dropId}')">
    <td><input type="checkbox" class="sys-row-chk" ${_sysSelectedIds.has(s.id) ? 'checked' : ''} onchange="toggleSysRowSelect('${escHtml(s.id)}', this.checked)" aria-label="Select ${escHtml(s.name)}"></td>
    <td><span class="user-name">${escHtml(s.name)}</span></td>
    <td>${typeBadge}</td>
    <td><span class="label-badge ${catClass}">${escHtml(s.category)}</span></td>
    <td>${s.system_sub_category ? escHtml(s.system_sub_category) : '<span class="text-muted">—</span>'}</td>
    <td>${visibleBadge}</td>
    <td>${primaryUrlCell}</td>
    <td>${escHtml(s.primary_label || '—')}</td>
    <td>${s.backup_url ? `<a href="${escHtml(s.backup_url)}" target="_blank" rel="noopener" class="tbl-link url-cell" title="${escHtml(s.backup_url)}">${escHtml(truncUrl(s.backup_url))}</a>` : '<span class="text-muted">—</span>'}</td>
    <td>${s.git_link ? `<a href="${escHtml(s.git_link)}" target="_blank" rel="noopener" class="tbl-link url-cell" title="${escHtml(s.git_link)}"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px;margin-right:3px;"><path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/></svg>${escHtml(truncUrl(s.git_link))}</a>` : '<span class="text-muted">—</span>'}</td>
    <td>${s.tags ? s.tags.split(',').map(t => `<span class="sys-tag-chip" style="font-size:11px;">${escHtml(t.trim())}</span>`).join(' ') : '<span class="text-muted">—</span>'}</td>
    <td id="ping-cell-${escHtml(s.id)}">${_pingBadgeHtml(_pingResults[s.id])}</td>
    <td class="date-cell">${s.sort_order}</td>
    <td class="action-cell action-cell--compact">
      <div class="row-actions-dropdown">
        <button class="row-actions-trigger" onclick="toggleRowActionsMenu('${dropId}',event)" title="Actions (or right-click the row)">···</button>
        <div class="row-actions-menu" id="${dropId}">
          <div class="row-actions-menu-section">
            <button class="row-actions-item" onclick='closeAllRowActionsMenus();openSystemModal(${JSON.stringify(s)})'>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              Edit
            </button>
            <button class="row-actions-item" onclick="closeAllRowActionsMenus();pingSystem('${escHtml(s.id)}')">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>
              Ping Now
            </button>
            ${(s.primary_url || s.backup_url) ? `<button class="row-actions-item" onclick='closeAllRowActionsMenus();openSysShareModal(${JSON.stringify(s)})'>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
              Share / QR Code
            </button>` : ''}
            ${s.git_link ? `<button class="row-actions-item" onclick="closeAllRowActionsMenus();window.open('${escHtml(s.git_link)}','_blank','noopener')">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/></svg>
              Open Git Repo
            </button>` : ''}
          </div>
          <div class="row-actions-menu-section">
            <button class="row-actions-item is-danger" onclick="closeAllRowActionsMenus();deleteSystem('${escHtml(s.id)}')">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>
              Delete
            </button>
          </div>
        </div>
      </div>
    </td>
  </tr>`;
}

function truncUrl(url) {
  try {
    const u = new URL(url);
    const path = u.pathname.length > 20 ? u.pathname.slice(0, 18) + '…' : u.pathname;
    return u.hostname + path;
  } catch {
    return url.length > 40 ? url.slice(0, 38) + '…' : url;
  }
}

function openSystemModal(system) {
  _editingSystemId = system ? system.id : null;
  const isTask    = system ? !!system.is_task : false;
  const isWindows = system ? (!!system.is_windows_based && !isTask) : false;

  document.getElementById('systemModalTitle').textContent = system ? `Edit ${isTask ? 'Task' : 'System'}` : 'Add System / Task';

  const idField = document.getElementById('sysId');
  idField.value    = system?.id ?? '';
  idField.disabled = !!system;

  document.getElementById('sysTypeSystem').checked  = !isTask && !isWindows;
  document.getElementById('sysTypeWindows').checked = isWindows;
  document.getElementById('sysTypeTask').checked    = isTask;
  document.getElementById('sysName').value          = system?.name          ?? '';
  document.getElementById('sysCategory').value      = system?.category      ?? 'RGMC';
  document.getElementById('sysPrimaryUrl').value   = system?.primary_url   ?? '';
  document.getElementById('sysPrimaryLabel').value = system?.primary_label ?? 'Open';
  document.getElementById('sysBackupUrl').value    = system?.backup_url    ?? '';
  document.getElementById('sysBackupLabel').value  = system?.backup_label  ?? '';
  document.getElementById('sysGitLink').value      = system?.git_link      ?? '';
  document.getElementById('sysSubCategory').value  = system?.system_sub_category ?? '';
  document.getElementById('sysSortOrder').value    = system?.sort_order    ?? 0;
  document.getElementById('sysIsVisible').checked  = system ? (system.is_visible !== false) : true;
  document.getElementById('sysIsHelpdeskVisible').checked = system ? (system.is_helpdesk_visible !== false) : true;

  _sysTagsList = (system?.tags || '').split(',').map(t => t.trim()).filter(Boolean);
  _renderSysTags();
  document.getElementById('sysTagsField').value = '';

  // Reset Windows file state
  _winPendingFiles = { launcher: null, manifest: null };
  document.getElementById('sysWinLauncherInput').value = '';
  document.getElementById('sysWinManifestInput').value = '';
  document.getElementById('sysWinLauncherLabel').textContent = 'Choose launcher file…';
  document.getElementById('sysWinManifestLabel').textContent = 'Choose manifest file…';
  document.getElementById('sysWinLauncherZone').classList.remove('has-file');
  document.getElementById('sysWinManifestZone').classList.remove('has-file');
  _renderWinCurrentFile('launcher', system?.windows_launcher_url);
  _renderWinCurrentFile('manifest', system?.windows_manifest_url);

  _applySysTypeUi(isTask, isWindows);
  resetSysForm();
  document.getElementById('systemModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function onSysTypeChange() {
  const isTask    = document.getElementById('sysTypeTask').checked;
  const isWindows = document.getElementById('sysTypeWindows').checked;
  _applySysTypeUi(isTask, isWindows);
}

function _applySysTypeUi(isTask, isWindows) {
  document.getElementById('sysUrlSection').style.display     = isTask ? 'none' : '';
  document.getElementById('sysWindowsSection').style.display = isWindows ? '' : 'none';
  document.getElementById('sysTypeSystemOpt').classList.toggle('active', !isTask && !isWindows);
  document.getElementById('sysTypeWindowsOpt').classList.toggle('active', !!isWindows);
  document.getElementById('sysTypeTaskOpt').classList.toggle('active', isTask);
  if (isTask) {
    document.getElementById('sysPrimaryUrl').value   = '';
    document.getElementById('sysPrimaryLabel').value = '';
    document.getElementById('sysBackupUrl').value    = '';
    document.getElementById('sysBackupLabel').value  = '';
  }
}

function _renderWinCurrentFile(type, url) {
  const cap = type.charAt(0).toUpperCase() + type.slice(1);
  const el  = document.getElementById(`sysWin${cap}Current`);
  if (!el) return;
  if (!url) { el.style.display = 'none'; el.innerHTML = ''; return; }
  const filename = url.split('/').pop().replace(/^[a-f0-9]{8}_/, '');
  el.style.display = '';
  el.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
    Current: <a href="${escHtml(url)}" target="_blank" rel="noopener" class="win-file-link" title="${escHtml(url)}">${escHtml(filename)}</a>`;
}

function onWinFileSelect(input, type) {
  const file = input.files[0];
  if (!file) return;
  _winPendingFiles[type] = file;
  const cap     = type.charAt(0).toUpperCase() + type.slice(1);
  const labelEl = document.getElementById(`sysWin${cap}Label`);
  const zoneEl  = document.getElementById(`sysWin${cap}Zone`);
  if (labelEl) labelEl.textContent = file.name;
  if (zoneEl)  zoneEl.classList.add('has-file');
}

async function _uploadWinFile(systemId, type, file) {
  const fd = new FormData();
  fd.append('file_type', type);
  fd.append('file', file);
  const res = await fetch(`/api/admin/systems/${encodeURIComponent(systemId)}/upload`, {
    method:  'POST',
    headers: authHeaders(),
    body:    fd,
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error || `${type} upload failed`);
  }
  return res.json();
}

function closeSystemModal() {
  document.getElementById('systemModal').classList.remove('open');
  document.body.style.overflow = '';
  _editingSystemId = null;
}

function overlayCloseSystem(e) {
  if (e.target === document.getElementById('systemModal')) closeSystemModal();
}

function _renderSysTags() {
  document.getElementById('sysTagsChips').innerHTML = _sysTagsList.map((t, i) =>
    `<span class="sys-tag-chip">${escHtml(t)}<button type="button" class="sys-tag-remove" onclick="removeSysTag(${i})" aria-label="Remove">&times;</button></span>`
  ).join('');
}

function _addSysTag(raw) {
  const tag = raw.trim();
  if (!tag || _sysTagsList.some(t => t.toLowerCase() === tag.toLowerCase())) return;
  _sysTagsList.push(tag);
  _renderSysTags();
}

function onSysTagKeydown(e) {
  if (e.key === 'Enter' || e.key === ',') {
    e.preventDefault();
    const val = e.target.value.replace(/,/g, '').trim();
    if (val) { _addSysTag(val); e.target.value = ''; }
  } else if (e.key === 'Backspace' && !e.target.value && _sysTagsList.length) {
    _sysTagsList.pop();
    _renderSysTags();
  }
}

function onSysTagBlur() {
  const input = document.getElementById('sysTagsField');
  const val = input.value.replace(/,/g, '').trim();
  if (val) { _addSysTag(val); input.value = ''; }
}

function removeSysTag(i) {
  _sysTagsList.splice(i, 1);
  _renderSysTags();
}

function resetSysForm() {
  document.getElementById('sysFormActions').style.display = '';
  document.getElementById('sysFormLoading').style.display = 'none';
  document.getElementById('sysFormError').style.display   = 'none';
  document.getElementById('sysSubmitBtn').disabled = false;
}

async function saveSystem(e) {
  e.preventDefault();

  const isTask    = document.getElementById('sysTypeTask').checked;
  const isWindows = document.getElementById('sysTypeWindows').checked;
  const id          = document.getElementById('sysId').value.trim();
  const name        = document.getElementById('sysName').value.trim();
  const category    = document.getElementById('sysCategory').value;
  const primaryUrl  = document.getElementById('sysPrimaryUrl').value.trim() || null;
  const primaryLabel= document.getElementById('sysPrimaryLabel').value.trim() || null;
  const backupUrl   = document.getElementById('sysBackupUrl').value.trim() || null;
  const backupLabel = document.getElementById('sysBackupLabel').value.trim() || null;
  const gitLink     = document.getElementById('sysGitLink').value.trim() || null;
  const subCategory = document.getElementById('sysSubCategory').value.trim() || null;
  const sortOrder   = parseInt(document.getElementById('sysSortOrder').value, 10) || 0;
  const isVisible   = document.getElementById('sysIsVisible').checked;
  const isHelpdeskVisible = document.getElementById('sysIsHelpdeskVisible').checked;
  const tags        = _sysTagsList.join(',');

  if (!_editingSystemId && !id) {
    showSysError('ID is required.');
    return;
  }
  if (!name) {
    showSysError('Name is required.');
    return;
  }
  if (!isTask && !isWindows && (!primaryUrl || !primaryLabel)) {
    showSysError('Primary URL and Primary Label are required for systems.');
    return;
  }

  document.getElementById('sysFormActions').style.display = 'none';
  document.getElementById('sysFormLoading').style.display = '';

  const payload = { name, category, is_task: isTask, is_windows_based: isWindows, primary_url: primaryUrl, primary_label: primaryLabel, backup_url: backupUrl, backup_label: backupLabel, git_link: gitLink, system_sub_category: subCategory, sort_order: sortOrder, is_visible: isVisible, is_helpdesk_visible: isHelpdeskVisible, tags };

  try {
    let res, savedId;
    if (_editingSystemId) {
      res = await fetch(`/api/admin/systems/${encodeURIComponent(_editingSystemId)}`, {
        method:  'PATCH',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body:    JSON.stringify(payload),
      });
      savedId = _editingSystemId;
    } else {
      res = await fetch('/api/admin/systems', {
        method:  'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body:    JSON.stringify({ id, ...payload }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Save failed');
      }
      const d = await res.json();
      savedId = d.id || id;
      res = { ok: true };
    }
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Save failed');
    }
    // Upload Windows files if selected
    if (isWindows && savedId) {
      const uploads = [];
      if (_winPendingFiles.launcher) uploads.push(_uploadWinFile(savedId, 'launcher', _winPendingFiles.launcher));
      if (_winPendingFiles.manifest) uploads.push(_uploadWinFile(savedId, 'manifest', _winPendingFiles.manifest));
      if (uploads.length) await Promise.all(uploads);
    }
    const kind = isTask ? 'Task' : isWindows ? 'Windows App' : 'System';
    closeSystemModal();
    showToast(`${kind} ${_editingSystemId ? 'updated' : 'added'} successfully.`);
    loadSystems();
  } catch (err) {
    document.getElementById('sysFormLoading').style.display = 'none';
    document.getElementById('sysFormActions').style.display = '';
    showSysError(err.message);
  }
}

function showSysError(msg) {
  document.getElementById('sysFormError').style.display = '';
  document.getElementById('sysErrorMsg').textContent = msg;
}

async function deleteSystem(id) {
  if (!await showConfirm({ title: 'Delete System', message: `Delete system "${id}"?`, detail: 'Users will lose access to it on next sign-in.', confirmText: 'Delete', danger: true })) return;
  try {
    const res = await fetch(`/api/admin/systems/${encodeURIComponent(id)}`, {
      method:  'DELETE',
      headers: authHeaders(),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Failed');
    showToast(`System "${id}" deleted.`);
    loadSystems();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* ── System ping / health check ── */

function _pingBadgeHtml(result) {
  if (!result) return '<span class="text-muted">—</span>';
  if (result.status === 'ok')      return `<span class="badge-ping-ok"><span class="ping-dot ping-dot-ok"></span>${result.http_status} · ${result.latency_ms}ms</span>`;
  if (result.status === 'timeout') return `<span class="badge-ping-timeout"><span class="ping-dot ping-dot-timeout"></span>Timeout</span>`;
  if (result.status === 'no_url')  return `<span class="text-muted">No URL</span>`;
  return `<span class="badge-ping-error"><span class="ping-dot ping-dot-error"></span>${result.http_status ? result.http_status + ' · ' : ''}Down</span>`;
}

async function pingSystem(id) {
  const cell = document.getElementById(`ping-cell-${id}`);
  if (cell) cell.innerHTML = '<div class="spinner" style="width:14px;height:14px;border-width:2px;"></div>';
  try {
    const res  = await fetch(`/api/admin/systems/${encodeURIComponent(id)}/ping`, { headers: authHeaders() });
    const data = await res.json();
    _pingResults[id] = data;
    if (cell) cell.innerHTML = _pingBadgeHtml(data);
  } catch {
    _pingResults[id] = { status: 'down' };
    if (cell) cell.innerHTML = _pingBadgeHtml(_pingResults[id]);
  }
}

async function pingAllSystems() {
  const btn = document.getElementById('checkAllBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
  await Promise.allSettled(_systemsCache.filter(s => !s.is_task).map(s => pingSystem(s.id)));
  if (btn) {
    btn.disabled = false;
    btn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg> Check All`;
  }
}

/* ── Companies helpers ── */

async function _loadAdminCompanies() {
  try {
    const res = await fetch('/api/companies');
    _adminCompanies = await res.json();
  } catch { _adminCompanies = []; }
}

function _fillCompanySelect(selId, selectedName) {
  const sel = document.getElementById(selId);
  if (!sel) return;
  const placeholder = sel.options[0];
  sel.innerHTML = '';
  sel.appendChild(placeholder);
  _adminCompanies.forEach(c => {
    const opt = document.createElement('option');
    opt.value = c.name;
    opt.textContent = `${c.company_code} — ${c.name}`;
    if (c.name === selectedName) opt.selected = true;
    sel.appendChild(opt);
  });
}

async function _loadAdminDepartments() {
  try {
    const res = await fetch('/api/departments');
    _adminDepartments = await res.json();
  } catch { _adminDepartments = []; }
}

function _fillDeptSelect(selId, selectedVal, byId = false) {
  const sel = document.getElementById(selId);
  if (!sel) return;
  const placeholder = sel.options[0];
  sel.innerHTML = '';
  sel.appendChild(placeholder);
  _adminDepartments.forEach(d => {
    const opt = document.createElement('option');
    opt.value = byId ? d.department_id : d.department_name;
    opt.textContent = `${d.department_code} — ${d.department_name}`;
    if (byId ? String(d.department_id) === String(selectedVal) : d.department_name === selectedVal) opt.selected = true;
    sel.appendChild(opt);
  });
}

// Auto-check (and un-check) the create-user system-access boxes to match the
// selected department's configured "systems_needed" — same convention as the
// public access-request form's arDeptChanged(), but replaces the whole
// checkbox state each time so switching departments doesn't leave stale checks.
function auDeptChanged(deptName) {
  const dept   = _adminDepartments.find(d => d.department_name === deptName);
  const needed = new Set((dept?.systems_needed || []).map(n => n.toLowerCase()));
  document.querySelectorAll('#auSystemsGrid input[name="sys"]').forEach(cb => {
    cb.checked = needed.has((cb.value || '').toLowerCase());
  });
}

/* ── Edit User modal ── */

function openEditUserModal(username) {
  const user = _usersCache.find(u => u.username === username);
  if (!user) return;
  _editingUsername = username;

  document.getElementById('editUserSubtitle').textContent = `@${username}`;
  document.getElementById('euFirstName').value      = user.first_name      || '';
  document.getElementById('euMiddleInitial').value  = user.middle_initial  || '';
  document.getElementById('euLastName').value       = user.last_name       || '';
  document.getElementById('euDisplayName').value    = user.display_name    || '';
  document.getElementById('euPosition').value     = user.position      || '';
  document.getElementById('euEmail').value        = user.email         || '';
  document.getElementById('euViberNumber').value  = user.viber_number  || '';
  document.getElementById('euAnydeskId').value    = user.anydesk_id   || '';
  document.getElementById('euTeamsUpn').value     = user.teams_upn    || '';
  document.getElementById('euNewPassword').value  = '';
  document.getElementById('euShiftStart').value   = user.shift_start  || '';
  document.getElementById('euShiftEnd').value     = user.shift_end    || '';
  const euShiftDays = user.shift_days || [];
  document.querySelectorAll('#euShiftDaysGrid input[type="checkbox"]').forEach(cb => {
    const checked = euShiftDays.includes(cb.value);
    cb.checked = checked;
    cb.closest('.res-action-item').classList.toggle('checked', checked);
  });
  _fillCompanySelect('euCompany', user.company || '');
  _fillDeptSelect('euDepartment', user.department || '');

  document.getElementById('euFormActions').style.display = '';
  document.getElementById('euFormLoading').style.display = 'none';
  document.getElementById('euFormError').style.display   = 'none';

  document.getElementById('editUserModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeEditUserModal() {
  document.getElementById('editUserModal').classList.remove('open');
  document.body.style.overflow = '';
  _editingUsername = null;
}

function overlayCloseEditUser(e) {
  if (e.target === document.getElementById('editUserModal')) closeEditUserModal();
}

function generateUserPassword() {
  const upper  = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower  = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const special = '!@#$%&*';
  const all = upper + lower + digits + special;
  let pw = upper[Math.floor(Math.random() * upper.length)]
         + lower[Math.floor(Math.random() * lower.length)]
         + digits[Math.floor(Math.random() * digits.length)]
         + special[Math.floor(Math.random() * special.length)];
  for (let i = 4; i < 12; i++) pw += all[Math.floor(Math.random() * all.length)];
  pw = pw.split('').sort(() => Math.random() - 0.5).join('');
  const field = document.getElementById('euNewPassword');
  field.value = pw;
  navigator.clipboard.writeText(pw).then(
    () => showToast('Password generated and copied to clipboard'),
    () => showToast('Password generated — copy it from the field'),
  );
}

async function saveEditUser(e) {
  e.preventDefault();
  if (!_editingUsername) return;

  document.getElementById('euFormActions').style.display = 'none';
  document.getElementById('euFormLoading').style.display = 'flex';
  document.getElementById('euFormError').style.display   = 'none';

  const patch = {
    first_name:      document.getElementById('euFirstName').value.trim(),
    middle_initial:  document.getElementById('euMiddleInitial').value.trim(),
    last_name:       document.getElementById('euLastName').value.trim(),
    display_name: document.getElementById('euDisplayName').value.trim()   || null,
    company:      document.getElementById('euCompany').value              || '',
    department:   document.getElementById('euDepartment').value.trim()    || '',
    position:     document.getElementById('euPosition').value.trim()      || '',
    email:        document.getElementById('euEmail').value.trim(),
    viber_number: document.getElementById('euViberNumber').value.trim()   || null,
    anydesk_id:   document.getElementById('euAnydeskId').value.trim()     || null,
    teams_upn:    document.getElementById('euTeamsUpn').value.trim()      || null,
    shift_days:   Array.from(document.querySelectorAll('#euShiftDaysGrid input[type="checkbox"]:checked')).map(cb => cb.value),
    shift_start:  document.getElementById('euShiftStart').value           || null,
    shift_end:    document.getElementById('euShiftEnd').value             || null,
  };
  const newPw = document.getElementById('euNewPassword').value.trim();
  if (newPw) patch.password = newPw;

  try {
    const res = await fetch(`/api/admin/users/${encodeURIComponent(_editingUsername)}`, {
      method:  'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to save');
    showToast(`User ${_editingUsername} updated`);
    closeEditUserModal();
    loadUsers();
  } catch (err) {
    document.getElementById('euFormActions').style.display = '';
    document.getElementById('euFormLoading').style.display = 'none';
    document.getElementById('euFormError').style.display   = 'flex';
    document.getElementById('euErrorMsg').textContent = err.message;
  }
}

/* ── Edit User Systems modal ── */

async function openEditSystemsModal(username) {
  const user = _usersCache.find(u => u.username === username);
  if (!user) return;
  _editingUserSystems = username;

  document.getElementById('editSystemsUser').textContent = `${user.first_name} ${user.last_name}`.trim() || username;

  await _ensureSystemsCache();
  renderEditSystemsGrid(user.systems || []);
  resetEditSystemsModal();
  document.getElementById('editSystemsModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeEditSystemsModal() {
  document.getElementById('editSystemsModal').classList.remove('open');
  document.body.style.overflow = '';
  _editingUserSystems = null;
}

function overlayCloseEditSystems(e) {
  if (e.target === document.getElementById('editSystemsModal')) closeEditSystemsModal();
}

function resetEditSystemsModal() {
  document.getElementById('editSystemsActions').style.display = '';
  document.getElementById('editSystemsLoading').style.display = 'none';
  document.getElementById('editSystemsError').style.display   = 'none';
}

function _systemsGridHtml(currentSystems) {
  const checked = new Set(currentSystems || []);

  const categories = ['RGMC', 'SBIC', 'NAV Sites'];
  const grouped = {};
  categories.forEach(c => { grouped[c] = []; });
  _systemsCache.forEach(s => {
    if (grouped[s.category]) grouped[s.category].push(s);
    else grouped['RGMC'].push(s);
  });

  let html = '';
  categories.forEach(cat => {
    const systems = grouped[cat];
    if (!systems.length) return;
    html += `<div class="edit-systems-group">
      <div class="edit-systems-cat-label">${escHtml(cat)}</div>
      <div class="edit-systems-checks">
        ${systems.map(s => `
          <label class="edit-systems-item">
            <input type="checkbox" name="sys" value="${escHtml(s.name)}" ${checked.has(s.name) ? 'checked' : ''}>
            <span>${escHtml(s.name)}</span>
          </label>`).join('')}
      </div>
    </div>`;
  });

  return html || '<p class="text-muted">No systems defined yet.</p>';
}

function renderEditSystemsGrid(currentSystems) {
  document.getElementById('editSystemsGrid').innerHTML = _systemsGridHtml(currentSystems);
}

async function _ensureSystemsCache() {
  if (_systemsCache.length > 0) return;
  try {
    const res = await fetch('/api/admin/systems', { headers: authHeaders() });
    if (res.ok) _systemsCache = await res.json();
  } catch { /* non-fatal — grid will be empty */ }
}

async function saveUserSystems() {
  if (!_editingUserSystems) return;

  const checkboxes = document.querySelectorAll('#editSystemsGrid input[name="sys"]');
  const systems = Array.from(checkboxes).filter(cb => cb.checked).map(cb => cb.value);

  document.getElementById('editSystemsActions').style.display = 'none';
  document.getElementById('editSystemsLoading').style.display = '';
  document.getElementById('editSystemsError').style.display   = 'none';

  try {
    const res = await fetch(`/api/admin/users/${encodeURIComponent(_editingUserSystems)}`, {
      method:  'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ systems }),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
    closeEditSystemsModal();
    showToast(`Systems updated for ${_editingUserSystems}.`);
    loadUsers();
  } catch (err) {
    document.getElementById('editSystemsLoading').style.display = 'none';
    document.getElementById('editSystemsActions').style.display = '';
    document.getElementById('editSystemsError').style.display   = '';
    document.getElementById('editSystemsErrorMsg').textContent  = err.message;
  }
}

/* ── Issues ── */

function switchIssueStatus(status) {
  _currentIssueStatus = status;
  document.querySelectorAll('#issueStatusTabs .status-tab').forEach(b =>
    b.classList.toggle('active', b.dataset.istatus === status)
  );
  if (_issuesCache.length > 0) {
    issApplyFilters();
  } else {
    loadIssues(status);
  }
}

const ISSUE_STATUS_LABELS = { open: 'Open', in_progress: 'In Progress', resolved: 'Resolved', closed: 'Closed' };
const ISSUE_STATUS_CLASS  = { open: 'badge-issue-open', in_progress: 'badge-issue-progress', resolved: 'badge-issue-resolved', closed: 'badge-issue-closed' };

async function loadIssues() {
  const wrap = document.getElementById('issues-body');
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading issues…</span></div>';

  // Read last-visit timestamp before updating it
  _lastAdminVisit = localStorage.getItem('rgmc_admin_last_visit') || null;
  const now = new Date().toISOString();
  localStorage.setItem('rgmc_admin_last_visit', now);
  _pollLastFetch = now;
  _updateLiveTime();

  try {
    const res = await fetch('/api/admin/issues', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    const all = await res.json();
    _issuesCache = all;
    await _ensureAllUsers();

    if (window._OPEN_ISSUE_ID) {
      const targetId = window._OPEN_ISSUE_ID;
      window._OPEN_ISSUE_ID = null;
      _currentIssueStatus = 'all';
      document.querySelectorAll('#issueStatusTabs .status-tab').forEach(b =>
        b.classList.toggle('active', b.dataset.istatus === 'all')
      );
      setTimeout(() => openIssueModal(targetId), 0);
    }

    const newCount = _lastAdminVisit
      ? all.filter(i => i.created_at && i.created_at > _lastAdminVisit).length
      : 0;
    _showNewIssuesBanner(newCount, _lastAdminVisit);

    _renderIssueKpis(all, newCount);
    _populateIssueCompanyFilter(all);
    _renderIssueAnalytics(all);
    _renderIssuePriorityPanels(all);
    issApplyFilters();
    _startIssuePoller();
  } catch (err) {
    document.getElementById('issues-body').innerHTML = `<div class="admin-error">Failed to load issues: ${escHtml(err.message)}</div>`;
  }
}

function _showNewIssuesBanner(count, since) {
  const el = document.getElementById('newIssuesBanner');
  if (!el) return;
  if (!count || !since) { el.style.display = 'none'; return; }
  el.innerHTML = `
    <span class="new-issues-banner-dot"></span>
    <span class="new-issues-banner-text">
      ${count} new issue${count !== 1 ? 's' : ''} since your last visit
      <span class="new-issues-banner-sub">(last seen ${fmtDateTime(since)})</span>
    </span>
    <button class="new-issues-banner-dismiss" onclick="dismissNewBanner()" aria-label="Dismiss">&times;</button>
  `;
  el.style.display = 'flex';
}

function dismissNewBanner() {
  const el = document.getElementById('newIssuesBanner');
  if (el) el.style.display = 'none';
}

function _updateLiveTime() {
  const el = document.getElementById('issLiveTime');
  if (!el || !_pollLastFetch) return;
  const diff = Math.round((Date.now() - new Date(_pollLastFetch).getTime()) / 1000);
  if (diff < 60) el.textContent = `${diff}s ago`;
  else if (diff < 3600) el.textContent = `${Math.floor(diff / 60)}m ago`;
  else el.textContent = fmtDateTime(_pollLastFetch);
}

function issManualRefresh() {
  const btn = document.getElementById('issLiveRefreshBtn');
  if (btn) { btn.classList.add('spinning'); setTimeout(() => btn.classList.remove('spinning'), 500); }
  _dismissLiveToast();
  // Treat this refresh as the new "last visit" so already-seen issues don't re-flag as new
  _lastAdminVisit = _pollLastFetch;
  localStorage.setItem('rgmc_admin_last_visit', _lastAdminVisit || new Date().toISOString());
  loadIssues(_currentIssueStatus);
}

function _startIssuePoller() {
  if (_pollInterval) return;
  if (_liveTimeInterval) clearInterval(_liveTimeInterval);
  _liveTimeInterval = setInterval(_updateLiveTime, 15000);
  _pollInterval = setInterval(async () => {
    if (document.hidden) return;
    try {
      const res = await fetch('/api/admin/issues', { headers: authHeaders() });
      if (!res.ok) return;
      const fresh = await res.json();
      const newer = fresh.filter(i => i.created_at && _pollLastFetch && i.created_at > _pollLastFetch);
      if (newer.length > 0) _showLivePollToast(newer.length);
    } catch { /* silent */ }
  }, 90000);
}

function _showLivePollToast(count) {
  _dismissLiveToast();
  const toast = document.createElement('div');
  toast.id = 'liveIssuesToast';
  toast.className = 'live-issues-toast';
  toast.innerHTML = `
    <span class="live-toast-dot"></span>
    <span class="live-toast-text">${count} new issue${count !== 1 ? 's' : ''} received</span>
    <button class="live-toast-refresh-btn" onclick="issManualRefresh()">Refresh</button>
    <button class="live-toast-close" onclick="_dismissLiveToast()" aria-label="Dismiss">&times;</button>
  `;
  document.body.appendChild(toast);
  setTimeout(_dismissLiveToast, 30000);
}

function _dismissLiveToast() {
  const el = document.getElementById('liveIssuesToast');
  if (el) el.remove();
}

function _renderIssueKpiCounts(rows) {
  const open     = rows.filter(i => i.status === 'open').length;
  const progress = rows.filter(i => i.status === 'in_progress').length;
  const terminal = rows.filter(i => ['resolved','closed'].includes(i.status));
  const nc       = _lastAdminVisit ? rows.filter(i => i.created_at && i.created_at > _lastAdminVisit).length : 0;
  _setText('issKpiTotal',     rows.length);
  _setText('issKpiOpen',      open);
  _setText('issKpiProgress',  progress);
  _setText('issKpiResolved',  terminal.length);
  _setText('issKpiDevItem',   rows.filter(i => i.dev_item_id).length);
  _setText('issKpiTask',      rows.filter(i => i.task_id).length);
  _setText('issKpiUserTask',  rows.filter(i => i.user_task_id).length);
  _setText('issKpiEpic',      rows.filter(i => i.epic_id).length);
  _setText('issKpiConfirmed', terminal.filter(i => i.confirmed_fix).length);
  _setText('issKpiAwaiting',  terminal.filter(i => !i.confirmed_fix).length);
  _setText('issKpiResolvedTask', terminal.filter(i => i.task_id || i.user_task_id).length);
  _setText('issKpiNew',       nc);
  const newCard = document.getElementById('issKpiNewCard');
  if (newCard) newCard.style.display = nc > 0 ? '' : 'none';
}

function _renderIssueKpis(all, newCount) {
  const total     = all.length;
  const open      = all.filter(i => i.status === 'open').length;
  const progress  = all.filter(i => i.status === 'in_progress').length;
  const resolved  = all.filter(i => ['resolved','closed'].includes(i.status)).length;
  const devItem   = all.filter(i => i.dev_item_id).length;
  const task      = all.filter(i => i.task_id).length;
  const userTask  = all.filter(i => i.user_task_id).length;
  const epic      = all.filter(i => i.epic_id).length;
  const terminal  = all.filter(i => ['resolved','closed'].includes(i.status));
  const confirmed = terminal.filter(i => i.confirmed_fix).length;
  const awaiting  = terminal.filter(i => !i.confirmed_fix).length;
  _setText('issKpiTotal',     total);
  _setText('issKpiOpen',      open);
  _setText('issKpiProgress',  progress);
  _setText('issKpiResolved',  resolved);
  _setText('issKpiDevItem',   devItem);
  _setText('issKpiTask',      task);
  _setText('issKpiUserTask',  userTask);
  _setText('issKpiEpic',      epic);
  _setText('issKpiConfirmed', confirmed);
  _setText('issKpiAwaiting',  awaiting);
  _setText('issKpiResolvedTask', terminal.filter(i => i.task_id || i.user_task_id).length);

  // "New" KPI card — only shown when there are new issues
  const nc = newCount ?? (_lastAdminVisit ? all.filter(i => i.created_at && i.created_at > _lastAdminVisit).length : 0);
  _setText('issKpiNew', nc);
  const newCard = document.getElementById('issKpiNewCard');
  if (newCard) newCard.style.display = nc > 0 ? '' : 'none';

  // Sidebar open badge
  const badge = document.getElementById('openIssuesCount');
  if (badge) { badge.textContent = open || ''; badge.style.display = open ? '' : 'none'; }

  // Sidebar new badge
  const newBadge = document.getElementById('newIssuesCount');
  if (newBadge) { newBadge.textContent = nc || ''; newBadge.style.display = nc > 0 ? '' : 'none'; }
}
function _setText(id, val) { const el = document.getElementById(id); if (el) el.textContent = val; }

function _populateIssueCompanyFilter(all) {
  const sel = document.getElementById('issFilterCompany');
  if (!sel) return;
  const current = sel.value;
  const companies = [...new Set(all.map(i => i.company_name).filter(Boolean))].sort();
  sel.innerHTML = '<option value="">All Companies</option>' +
    companies.map(c => `<option value="${escHtml(c)}"${c === current ? ' selected' : ''}>${escHtml(c)}</option>`).join('');
}


function _renderIssueAnalytics(all) {
  _renderIssRing(all);
  _renderIssBars('issCategoryBars', all, i => i.request_category || 'Uncategorized');
  _renderIssBars('issCompanyBars',  all, i => i.company_name     || 'Unknown');
  const resolvedByOthers = all.filter(i => ['resolved', 'closed'].includes(i.status) && i.resolved_by);
  _renderIssBars('issResolverBars', resolvedByOthers, i => i.resolved_by);
}

function _renderIssRing(all) {
  const counts = {
    open:        all.filter(i => i.status === 'open').length,
    in_progress: all.filter(i => i.status === 'in_progress').length,
    resolved:    all.filter(i => i.status === 'resolved').length,
    closed:      all.filter(i => i.status === 'closed').length,
  };
  const total    = all.length || 1;
  const resolved = counts.resolved + counts.closed;
  const pct      = Math.round((resolved / total) * 100);
  const pctEl = document.getElementById('issRingPct');
  if (pctEl) pctEl.textContent = pct + '%';

  const svg    = document.getElementById('issRingChart');
  if (!svg) return;
  const cx = 70, cy = 70, r = 54, stroke = 10;
  const circ = 2 * Math.PI * r;
  const colors = { open: '#f87171', in_progress: '#facc15', resolved: '#4ade80', closed: '#94a3b8' };
  const labels = { open: 'Open', in_progress: 'In Progress', resolved: 'Resolved', closed: 'Closed' };
  let offset = 0;
  const segs = Object.entries(counts).map(([key, val]) => {
    const dash = (val / total) * circ;
    const seg  = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${colors[key]}" stroke-width="${stroke}" stroke-dasharray="${dash} ${circ}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${cx} ${cy})" opacity="0.88"/>`;
    offset += dash;
    return seg;
  }).join('');
  svg.innerHTML = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(255,255,255,0.05)" stroke-width="${stroke}"/>${segs}`;

  const legend = document.getElementById('issRingLegend');
  if (legend) legend.innerHTML = Object.entries(counts).map(([key, val]) =>
    `<div class="iss-legend-item"><span class="iss-legend-dot" style="background:${colors[key]}"></span><span class="iss-legend-label">${labels[key]}</span><span class="iss-legend-val">${val}</span></div>`
  ).join('');
}

function _renderIssBars(containerId, all, keyFn) {
  const el = document.getElementById(containerId);
  if (!el) return;
  const counts = {};
  all.forEach(i => { const k = keyFn(i); counts[k] = (counts[k] || 0) + 1; });
  const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8);
  if (!sorted.length) { el.innerHTML = '<div class="iss-bars-empty">No data</div>'; return; }
  const max = sorted[0][1];
  el.innerHTML = sorted.map(([label, val]) => {
    const pct = Math.max(4, Math.round((val / max) * 100));
    return `<div class="iss-bar-row">
      <div class="iss-bar-label" title="${escHtml(label)}">${escHtml(label)}</div>
      <div class="iss-bar-track"><div class="iss-bar-fill" style="width:${pct}%"></div></div>
      <div class="iss-bar-val">${val}</div>
    </div>`;
  }).join('');
}

function issApplyFilters() {
  const search   = (document.getElementById('issFilterSearch')?.value   || '').toLowerCase().trim();
  const from     = document.getElementById('issFilterFrom')?.value   || '';
  const to       = document.getElementById('issFilterTo')?.value     || '';
  const priority = document.getElementById('issFilterPriority')?.value || '';
  const company  = document.getElementById('issFilterCompany')?.value  || '';
  const clearBtn = document.getElementById('issFilterSearchClear');
  if (clearBtn) clearBtn.style.display = search ? '' : 'none';

  let rows = _currentIssueStatus === 'all'
    ? _issuesCache
    : _issuesCache.filter(i => i.status === _currentIssueStatus);

  if (search) rows = rows.filter(i =>
    (i.ticket_number || '').toLowerCase().includes(search) ||
    (i.title         || '').toLowerCase().includes(search) ||
    (i.description   || '').toLowerCase().includes(search) ||
    (i.employee_name || '').toLowerCase().includes(search) ||
    (i.company_name  || '').toLowerCase().includes(search)
  );
  if (from)     rows = rows.filter(i => i.created_at && i.created_at.slice(0,10) >= from);
  if (to)       rows = rows.filter(i => i.created_at && i.created_at.slice(0,10) <= to);
  if (priority) rows = rows.filter(i => (i.priority || '').toLowerCase() === priority);
  if (company)  rows = rows.filter(i => i.company_name === company);

  _issPage = 1;
  _issFilteredRows = rows;
  _renderIssueTable(rows);
  _renderIssueAnalytics(rows);
  _renderIssueKpiCounts(rows);
}

function issClearSearch() {
  const inp = document.getElementById('issFilterSearch');
  if (inp) inp.value = '';
  const clearBtn = document.getElementById('issFilterSearchClear');
  if (clearBtn) clearBtn.style.display = 'none';
  issApplyFilters();
}

function issSetDatePreset(preset) {
  const today  = new Date();
  const fmt    = d => d.toISOString().slice(0, 10);
  const fromEl = document.getElementById('issFilterFrom');
  const toEl   = document.getElementById('issFilterTo');
  const customRange = document.getElementById('issCustomRange');

  // Fixed presets toggle off when re-clicked
  const fixedPresets = ['today', '1month', 'year'];
  const active = document.querySelector('.iss-date-preset.active')?.dataset.preset;
  if (fixedPresets.includes(preset) && active === preset) {
    document.querySelectorAll('.iss-date-preset').forEach(b => b.classList.remove('active'));
    if (customRange) customRange.style.display = 'none';
    if (fromEl) fromEl.value = '';
    if (toEl)   toEl.value   = '';
    issApplyFilters();
    return;
  }

  document.querySelectorAll('.iss-date-preset').forEach(b => b.classList.remove('active'));
  if (customRange) customRange.style.display = 'none';
  const btn = document.querySelector(`.iss-date-preset[data-preset="${preset}"]`);
  if (btn) btn.classList.add('active');

  if (preset === 'today') {
    const t = fmt(today);
    if (fromEl) fromEl.value = t;
    if (toEl)   toEl.value   = t;
  } else if (preset === 'weeks') {
    const n = Math.max(1, parseInt(document.getElementById('issDateWeeks')?.value || '1', 10) || 1);
    const from = new Date(today); from.setDate(from.getDate() - n * 7);
    if (fromEl) fromEl.value = fmt(from);
    if (toEl)   toEl.value   = fmt(today);
  } else if (preset === '1month') {
    const from = new Date(today); from.setMonth(from.getMonth() - 1);
    if (fromEl) fromEl.value = fmt(from);
    if (toEl)   toEl.value   = fmt(today);
  } else if (preset === 'months') {
    const n = Math.max(1, parseInt(document.getElementById('issDateMonths')?.value || '3', 10) || 3);
    const from = new Date(today); from.setMonth(from.getMonth() - n);
    if (fromEl) fromEl.value = fmt(from);
    if (toEl)   toEl.value   = fmt(today);
  } else if (preset === 'year') {
    if (fromEl) fromEl.value = `${today.getFullYear()}-01-01`;
    if (toEl)   toEl.value   = fmt(today);
  } else if (preset === 'custom') {
    if (customRange) customRange.style.display = 'flex';
    return; // Wait for user to set dates
  }

  issApplyFilters();
}

function issCustomDateChanged() {
  // Ensure 'custom' preset stays active when user edits the date inputs
  document.querySelectorAll('.iss-date-preset').forEach(b =>
    b.classList.toggle('active', b.dataset.preset === 'custom')
  );
  issApplyFilters();
}

function issSetPage(page) {
  _issPage = page;
  issApplyFilters_noReset();
}

function issSetPerPage(n) {
  _issPerPage = Number(n);
  _issPage = 1;
  issApplyFilters_noReset();
}

function issApplyFilters_noReset() {
  const search   = (document.getElementById('issFilterSearch')?.value   || '').toLowerCase().trim();
  const from     = document.getElementById('issFilterFrom')?.value   || '';
  const to       = document.getElementById('issFilterTo')?.value     || '';
  const priority = document.getElementById('issFilterPriority')?.value || '';
  const company  = document.getElementById('issFilterCompany')?.value  || '';

  let rows = _currentIssueStatus === 'all'
    ? _issuesCache
    : _issuesCache.filter(i => i.status === _currentIssueStatus);

  if (search)   rows = rows.filter(i =>
    (i.ticket_number || '').toLowerCase().includes(search) ||
    (i.title         || '').toLowerCase().includes(search) ||
    (i.description   || '').toLowerCase().includes(search) ||
    (i.employee_name || '').toLowerCase().includes(search) ||
    (i.company_name  || '').toLowerCase().includes(search)
  );
  if (from)     rows = rows.filter(i => i.created_at && i.created_at.slice(0,10) >= from);
  if (to)       rows = rows.filter(i => i.created_at && i.created_at.slice(0,10) <= to);
  if (priority) rows = rows.filter(i => (i.priority || '').toLowerCase() === priority);
  if (company)  rows = rows.filter(i => i.company_name === company);

  _issFilteredRows = rows;
  _renderIssueTable(rows);
  _renderIssueAnalytics(rows);
  _renderIssueKpiCounts(rows);
}

/* ── Issue Import (legacy helpdesk export) ── */
let _issueImportFile  = null;
let _issueImportReady = false;

function openIssueImportModal() {
  _issueImportFile  = null;
  _issueImportReady = false;
  document.getElementById('issueImportFile').value = '';
  document.getElementById('issueImportSummary').style.display = 'none';
  document.getElementById('issueImportSummary').innerHTML      = '';
  document.getElementById('issueImportLoading').style.display  = 'none';
  document.getElementById('issueImportError').style.display    = 'none';
  const btn = document.getElementById('issueImportConfirmBtn');
  btn.disabled = true;
  document.getElementById('issueImportConfirmLabel').textContent = 'Select a file to begin';
  document.getElementById('issueImportModal').classList.add('open');
}

function closeIssueImportModal() {
  document.getElementById('issueImportModal').classList.remove('open');
}

function issueImportFileChange(input) {
  const file = input.files?.[0];
  if (!file) return;
  _issueImportFile  = file;
  _issueImportReady = false;
  _runIssueImportPreview();
}

async function _runIssueImportPreview() {
  if (!_issueImportFile) return;
  const btn = document.getElementById('issueImportConfirmBtn');
  btn.disabled = true;
  document.getElementById('issueImportConfirmLabel').textContent = 'Select a file to begin';
  document.getElementById('issueImportSummary').style.display = 'none';
  document.getElementById('issueImportError').style.display   = 'none';
  document.getElementById('issueImportLoadingText').textContent = 'Analyzing file…';
  document.getElementById('issueImportLoading').style.display   = '';

  try {
    const fd = new FormData();
    fd.append('file', _issueImportFile);
    fd.append('dry_run', 'true');
    const res = await fetch('/api/admin/issues/import', { method: 'POST', headers: authHeaders(), body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not read this file.');
    document.getElementById('issueImportLoading').style.display = 'none';
    _renderIssueImportSummary(data, false);
    _issueImportReady = data.ready > 0;
    btn.disabled = !_issueImportReady;
    document.getElementById('issueImportConfirmLabel').textContent =
      _issueImportReady ? `Import ${data.ready} Ticket${data.ready === 1 ? '' : 's'}` : 'Nothing to import';
  } catch (err) {
    document.getElementById('issueImportLoading').style.display = 'none';
    document.getElementById('issueImportError').style.display   = '';
    document.getElementById('issueImportErrorMsg').textContent  = err.message;
  }
}

async function confirmIssueImport() {
  if (!_issueImportFile || !_issueImportReady) return;
  const btn = document.getElementById('issueImportConfirmBtn');
  btn.disabled = true;
  document.getElementById('issueImportError').style.display   = 'none';
  document.getElementById('issueImportLoadingText').textContent = 'Importing tickets…';
  document.getElementById('issueImportLoading').style.display   = '';

  try {
    const fd = new FormData();
    fd.append('file', _issueImportFile);
    fd.append('dry_run', 'false');
    const res = await fetch('/api/admin/issues/import', { method: 'POST', headers: authHeaders(), body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Import failed.');
    document.getElementById('issueImportLoading').style.display = 'none';
    _renderIssueImportSummary(data, true);
    document.getElementById('issueImportConfirmLabel').textContent = 'Done';
    showToast(`Imported ${data.imported} ticket${data.imported === 1 ? '' : 's'}.`);
    loadIssues(_currentIssueStatus);
    if (data.error) {
      document.getElementById('issueImportError').style.display  = '';
      document.getElementById('issueImportErrorMsg').textContent = data.error;
    }
  } catch (err) {
    btn.disabled = false;
    document.getElementById('issueImportLoading').style.display = 'none';
    document.getElementById('issueImportError').style.display   = '';
    document.getElementById('issueImportErrorMsg').textContent  = err.message;
  }
}

function _renderIssueImportSummary(data, committed) {
  const wrap = document.getElementById('issueImportSummary');
  wrap.style.display = '';

  const stats = `
    <div class="iss-import-stats">
      <div class="iss-import-stat iss-import-stat--ready">
        <div class="iss-import-stat-val">${committed ? data.imported : data.ready}</div>
        <div class="iss-import-stat-label">${committed ? 'Imported' : 'Ready'}</div>
      </div>
      <div class="iss-import-stat iss-import-stat--dup">
        <div class="iss-import-stat-val">${data.duplicate}</div>
        <div class="iss-import-stat-label">Already Imported</div>
      </div>
      <div class="iss-import-stat iss-import-stat--skipped">
        <div class="iss-import-stat-val">${data.skipped}</div>
        <div class="iss-import-stat-label">Skipped</div>
      </div>
      <div class="iss-import-stat iss-import-stat--warn">
        <div class="iss-import-stat-val">${data.status_warning_count}</div>
        <div class="iss-import-stat-label">Status Defaulted</div>
      </div>
    </div>`;

  const notes = [];
  if (data.skipped_reasons?.length) {
    notes.push(`
      <details class="iss-import-note-group">
        <summary>Skipped rows (missing required fields)${data.skipped > data.skipped_reasons.length ? ` — showing first ${data.skipped_reasons.length}` : ''}</summary>
        <ul class="iss-import-note-list">${data.skipped_reasons.map(r => `<li>${escHtml(r)}</li>`).join('')}</ul>
      </details>`);
  }
  if (data.status_warnings?.length) {
    notes.push(`
      <details class="iss-import-note-group">
        <summary>Rows with an unrecognized status${data.status_warning_count > data.status_warnings.length ? ` — showing first ${data.status_warnings.length}` : ''}</summary>
        <ul class="iss-import-note-list">${data.status_warnings.map(r => `<li>${escHtml(r)}</li>`).join('')}</ul>
      </details>`);
  }

  let preview = '';
  if (!committed && data.preview?.length) {
    preview = `
      <div class="iss-import-preview-wrap">
        <div class="iss-import-preview-title">Preview (first ${data.preview.length} of ${data.ready} ready to import)</div>
        <table class="admin-table">
          <thead><tr><th>Legacy #</th><th>Title</th><th>Reporter</th><th>Company</th><th>Status</th><th>Priority</th></tr></thead>
          <tbody>${data.preview.map(r => `<tr>
            <td><code class="mono-val">${escHtml(r.legacy_ticket_id || '—')}</code></td>
            <td class="issue-desc-cell">${escHtml(r.title || '')}</td>
            <td>${escHtml(r.employee_name || '')}</td>
            <td>${escHtml(r.company_name || '')}</td>
            <td>${escHtml((r.status || '').replace('_',' '))}</td>
            <td>${escHtml(r.priority || '—')}</td>
          </tr>`).join('')}</tbody>
        </table>
      </div>`;
  }

  const successBanner = committed
    ? `<div class="iss-import-success">
         <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
         Imported ${data.imported} ticket${data.imported === 1 ? '' : 's'} from the legacy export.
       </div>`
    : '';

  wrap.innerHTML = successBanner + stats + (notes.length ? `<div class="iss-import-notes">${notes.join('')}</div>` : '') + preview;
}

function issExportPDF() {
  const rows = _issFilteredRows.length ? _issFilteredRows : _issuesCache;

  const search   = (document.getElementById('issFilterSearch')?.value   || '').trim();
  const from     = document.getElementById('issFilterFrom')?.value   || '';
  const to       = document.getElementById('issFilterTo')?.value     || '';
  const priority = document.getElementById('issFilterPriority')?.value || '';
  const company  = document.getElementById('issFilterCompany')?.value  || '';
  const activePreset = document.querySelector('.iss-date-preset.active')?.textContent?.trim() || '';

  const filterParts = [];
  if (_currentIssueStatus !== 'all') filterParts.push(`Status: ${_currentIssueStatus.replace(/_/g,' ')}`);
  if (search)   filterParts.push(`Search: "${search}"`);
  if (priority) filterParts.push(`Priority: ${priority.charAt(0).toUpperCase()+priority.slice(1)}`);
  if (company)  filterParts.push(`Company: ${company}`);
  if (from || to) {
    if (activePreset && activePreset !== 'Custom') filterParts.push(`Period: ${activePreset}`);
    else if (from && to) filterParts.push(`Date: ${from} – ${to}`);
    else if (from) filterParts.push(`From: ${from}`);
    else filterParts.push(`To: ${to}`);
  }
  const groupBy = document.getElementById('issGroupBy')?.value || '';
  const GROUP_LABELS = { quarter: 'Year / Quarter', month: 'Year / Month', week: 'Year / Week' };
  if (groupBy) filterParts.push(`Grouped by: ${GROUP_LABELS[groupBy]}`);

  const counts = { new: 0, open: 0, in_progress: 0, resolved: 0, closed: 0 };
  rows.forEach(r => { const s = (r.status||'new').toLowerCase(); if (s in counts) counts[s]++; });
  const priorityCounts = { P1: 0, P2: 0, P3: 0, P4: 0 };
  rows.forEach(r => { const p = (r.priority||'').toUpperCase(); if (p in priorityCounts) priorityCounts[p]++; });

  const now = new Date();
  const reportDate = now.toLocaleDateString('en-PH', { year:'numeric', month:'long', day:'numeric', hour:'2-digit', minute:'2-digit' });

  const priorityColor = p => ({ P1:'#ef4444', P2:'#f97316', P3:'#f59e0b', P4:'#22c55e' }[p] || '#888');
  const statusLabel = s => ({ new:'New', open:'Open', in_progress:'In Progress', resolved:'Resolved', closed:'Closed' }[s] || s);
  const statusColor = s => ({ new:'#6b7280', open:'#3b82f6', in_progress:'#f59e0b', resolved:'#22c55e', closed:'#8b5cf6' }[s] || '#888');

  const _issPdfRowHtml = (r, i) => `
    <tr style="background:${i%2===0?'#fff':'#f9fafb'}">
      <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;font-size:11px;color:#6b7280;white-space:nowrap">${escHtml(r.ticket_number||'—')}</td>
      <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;font-size:12px;max-width:260px">${escHtml(r.title||'—')}</td>
      <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;font-size:11px;white-space:nowrap">${escHtml(r.company_name||'—')}</td>
      <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;font-size:11px;white-space:nowrap">${escHtml(r.employee_name||'—')}</td>
      <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;font-size:11px;white-space:nowrap">${escHtml(r.assigned_to ? _fullNameForUsername(r.assigned_to) : '—')}</td>
      <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;text-align:center">
        <span style="display:inline-block;padding:2px 8px;border-radius:9px;font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;background:${priorityColor((r.priority||'').toUpperCase())}20;color:${priorityColor((r.priority||'').toUpperCase())}">${escHtml(r.priority||'—')}</span>
      </td>
      <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;text-align:center">
        <span style="display:inline-block;padding:2px 8px;border-radius:9px;font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;background:${statusColor((r.status||'new').toLowerCase())}20;color:${statusColor((r.status||'new').toLowerCase())}">${statusLabel((r.status||'new').toLowerCase())}</span>
      </td>
      <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;font-size:11px;white-space:nowrap;color:#6b7280">${fmtDate(r.created_at)}</td>
    </tr>`;

  const issPdfGroups = dgGroupItems(rows, groupBy, 'created_at');
  const tableRows = issPdfGroups
    ? issPdfGroups.map(g => dgPdfGroupHeaderRowHtml(8, g.label, g.items.length) + g.items.map(_issPdfRowHtml).join('')).join('')
    : rows.map(_issPdfRowHtml).join('');

  const html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8">
<title>Issues Report — RGMC Group</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Inter', sans-serif; color: #111827; background: #fff; padding: 32px 40px; }
  @media print {
    body { padding: 16px 20px; }
    .no-print { display: none; }
  }
</style>
</head><body>
<div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #c8a84b;padding-bottom:18px;margin-bottom:24px">
  <div>
    <div style="font-size:10px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#c8a84b;margin-bottom:4px">RGMC Group</div>
    <h1 style="font-size:22px;font-weight:700;color:#111827">Issues Report</h1>
    ${filterParts.length ? `<div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px">${filterParts.map(f=>`<span style="display:inline-block;padding:2px 9px;background:#f3f0e8;border:1px solid #c8a84b40;border-radius:9px;font-size:10px;font-weight:600;color:#7a6830">${escHtml(f)}</span>`).join('')}</div>` : ''}
  </div>
  <div style="text-align:right">
    <div style="font-size:11px;color:#6b7280">Generated</div>
    <div style="font-size:12px;font-weight:600;color:#374151">${reportDate}</div>
    <div style="font-size:11px;color:#6b7280;margin-top:4px">${rows.length} issue${rows.length!==1?'s':''} total</div>
  </div>
</div>

<div style="display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin-bottom:24px">
  ${[['New',counts.new,'#6b7280'],['Open',counts.open,'#3b82f6'],['In Progress',counts.in_progress,'#f59e0b'],['Resolved',counts.resolved,'#22c55e'],['Closed',counts.closed,'#8b5cf6']].map(([label,count,color])=>`
  <div style="border:1px solid #e5e7eb;border-top:3px solid ${color};border-radius:8px;padding:12px 14px">
    <div style="font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#6b7280;margin-bottom:6px">${label}</div>
    <div style="font-size:22px;font-weight:700;color:${color}">${count}</div>
  </div>`).join('')}
</div>

<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:24px">
  ${[['P1 — Critical',priorityCounts.P1,'#ef4444'],['P2 — High',priorityCounts.P2,'#f97316'],['P3 — Medium',priorityCounts.P3,'#f59e0b'],['P4 — Low',priorityCounts.P4,'#22c55e']].map(([label,count,color])=>`
  <div style="border:1px solid #e5e7eb;border-radius:8px;padding:12px 14px;display:flex;justify-content:space-between;align-items:center">
    <div>
      <div style="font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#6b7280;margin-bottom:2px">${label}</div>
      <div style="font-size:18px;font-weight:700;color:${color}">${count}</div>
    </div>
    <div style="width:36px;height:36px;border-radius:50%;background:${color}20;display:flex;align-items:center;justify-content:center">
      <div style="width:14px;height:14px;border-radius:50%;background:${color}"></div>
    </div>
  </div>`).join('')}
</div>

<table style="width:100%;border-collapse:collapse;font-size:12px">
  <thead>
    <tr style="background:#f9fafb">
      <th style="padding:9px 10px;text-align:left;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b7280;border-bottom:2px solid #e5e7eb">Ticket</th>
      <th style="padding:9px 10px;text-align:left;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b7280;border-bottom:2px solid #e5e7eb">Title</th>
      <th style="padding:9px 10px;text-align:left;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b7280;border-bottom:2px solid #e5e7eb">Company</th>
      <th style="padding:9px 10px;text-align:left;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b7280;border-bottom:2px solid #e5e7eb">Reporter</th>
      <th style="padding:9px 10px;text-align:left;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b7280;border-bottom:2px solid #e5e7eb">Assigned To</th>
      <th style="padding:9px 10px;text-align:center;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b7280;border-bottom:2px solid #e5e7eb">Priority</th>
      <th style="padding:9px 10px;text-align:center;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b7280;border-bottom:2px solid #e5e7eb">Status</th>
      <th style="padding:9px 10px;text-align:left;font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b7280;border-bottom:2px solid #e5e7eb">Submitted</th>
    </tr>
  </thead>
  <tbody>${tableRows}</tbody>
</table>

${rows.length === 0 ? '<div style="text-align:center;padding:40px;color:#9ca3af;font-size:14px">No issues match the current filter.</div>' : ''}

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

/* ── Priority alert panels ── */

let _issUrgentCollapsed  = false;
let _issStalledCollapsed = false;

function _daysSince(dateStr) {
  if (!dateStr) return 0;
  return Math.floor((Date.now() - new Date(dateStr).getTime()) / 86400000);
}

function _shiftAgeDays(issue) {
  if (issue && issue.shift_age_days != null) return Math.floor(issue.shift_age_days);
  return _daysSince(issue?.created_at);
}

function _renderIssuePriorityPanels(all) {
  const urgent  = (all || _issuesCache)
    .filter(i => i.status === 'open' && ['p1','p2'].includes((i.priority || '').toLowerCase()))
    .sort((a, b) => {
      const pa = (a.priority || '').toLowerCase(), pb = (b.priority || '').toLowerCase();
      if (pa !== pb) return pa < pb ? -1 : 1;
      return new Date(a.created_at) - new Date(b.created_at);
    });

  const stalled = (all || _issuesCache)
    .filter(i => i.status === 'in_progress' && _shiftAgeDays(i) > 7)
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

  _renderUrgentPanel(urgent);
  _renderStalledPanel(stalled);
}

function _agePill(issue, urgentColor) {
  const days = _shiftAgeDays(issue);
  const cls  = urgentColor ? 'iss-age-pill--urgent' : days > 14 ? 'iss-age-pill--critical' : 'iss-age-pill--warn';
  const label = days === 0 ? 'today' : days === 1 ? '1 day' : `${days}d`;
  return `<span class="iss-age-pill ${cls}">${label}</span>`;
}

function _renderUrgentPanel(issues) {
  const panel    = document.getElementById('issUrgentPanel');
  const countEl  = document.getElementById('issUrgentCount');
  const bodyEl   = document.getElementById('issUrgentBody');
  if (!panel) return;

  panel.style.display = issues.length ? '' : 'none';
  if (countEl) countEl.textContent = issues.length;
  if (!bodyEl) return;

  if (_issUrgentCollapsed) { bodyEl.style.display = 'none'; return; }
  bodyEl.style.display = '';

  if (!issues.length) { bodyEl.innerHTML = ''; return; }

  bodyEl.innerHTML = `
    <table class="iss-alert-table">
      <thead><tr>
        <th>Ticket / System</th>
        <th>Reporter</th>
        <th>Description</th>
        <th>Priority</th>
        <th>Age</th>
        <th></th>
      </tr></thead>
      <tbody>${issues.map(i => {
        const prio  = (i.priority || '').toLowerCase();
        const badge = PRIORITY_BADGE[prio] || `<span class="iss-prio-badge">${escHtml(i.priority || '—')}</span>`;
        const _d1   = _stripHtml(i.description || '');
        const title = i.title || (_d1.length > 60 ? _d1.slice(0, 60) + '…' : _d1);
        return `<tr class="iss-alert-row" onclick="openIssueModal('${escHtml(i.id)}')">
          <td>
            ${i.ticket_number ? `<code class="mono-val" style="font-size:10.5px;">${escHtml(i.ticket_number)}</code><br>` : ''}
            <span class="iss-alert-site">${escHtml(i.site_name || '')}</span>
          </td>
          <td>${escHtml(i.employee_name || '—')}<br><small class="text-muted">${escHtml(i.company_name || '')}</small></td>
          <td class="iss-alert-desc">${escHtml(title.slice(0, 80))}${title.length > 80 ? '…' : ''}</td>
          <td>${badge}</td>
          <td>${_agePill(i, true)}</td>
          <td onclick="event.stopPropagation()"><button class="iss-alert-open-btn" onclick="openIssueModal('${escHtml(i.id)}')">Open</button></td>
        </tr>`;
      }).join('')}</tbody>
    </table>`;
}

function _renderStalledPanel(issues) {
  const panel   = document.getElementById('issStalledPanel');
  const countEl = document.getElementById('issStalledCount');
  const bodyEl  = document.getElementById('issStalledBody');
  if (!panel) return;

  panel.style.display = issues.length ? '' : 'none';
  if (countEl) countEl.textContent = issues.length;
  if (!bodyEl) return;

  if (_issStalledCollapsed) { bodyEl.style.display = 'none'; return; }
  bodyEl.style.display = '';

  if (!issues.length) { bodyEl.innerHTML = ''; return; }

  bodyEl.innerHTML = `
    <table class="iss-alert-table">
      <thead><tr>
        <th>Ticket / System</th>
        <th>Reporter</th>
        <th>Description</th>
        <th>Assigned To</th>
        <th>Age</th>
        <th></th>
      </tr></thead>
      <tbody>${issues.map(i => {
        const _d2   = _stripHtml(i.description || '');
        const title = i.title || (_d2.length > 60 ? _d2.slice(0, 60) + '…' : _d2);
        return `<tr class="iss-alert-row" onclick="openIssueModal('${escHtml(i.id)}')">
          <td>
            ${i.ticket_number ? `<code class="mono-val" style="font-size:10.5px;">${escHtml(i.ticket_number)}</code><br>` : ''}
            <span class="iss-alert-site">${escHtml(i.site_name || '')}</span>
          </td>
          <td>${escHtml(i.employee_name || '—')}<br><small class="text-muted">${escHtml(i.company_name || '')}</small></td>
          <td class="iss-alert-desc">${escHtml(title.slice(0, 80))}${title.length > 80 ? '…' : ''}</td>
          <td>${i.assigned_to ? `<code class="mono-val" style="font-size:11px;">${escHtml(i.assigned_to)}</code>` : '<span class="text-muted">Unassigned</span>'}</td>
          <td>${_agePill(i, false)}</td>
          <td onclick="event.stopPropagation()"><button class="iss-alert-open-btn iss-alert-open-btn--stalled" onclick="openIssueModal('${escHtml(i.id)}')">Open</button></td>
        </tr>`;
      }).join('')}</tbody>
    </table>`;
}

function toggleIssAlertPanel(type) {
  if (type === 'urgent') {
    _issUrgentCollapsed = !_issUrgentCollapsed;
    const chevron = document.getElementById('issUrgentChevron');
    if (chevron) chevron.style.transform = _issUrgentCollapsed ? 'rotate(-90deg)' : '';
    _renderIssuePriorityPanels();
  } else {
    _issStalledCollapsed = !_issStalledCollapsed;
    const chevron = document.getElementById('issStalledChevron');
    if (chevron) chevron.style.transform = _issStalledCollapsed ? 'rotate(-90deg)' : '';
    _renderIssuePriorityPanels();
  }
}

function _renderIssueTable(rows) {
  const wrap = document.getElementById('issues-body');
  if (!wrap) return;

  const total = rows.length;
  if (!total) {
    wrap.innerHTML = '<div class="admin-empty">No issues match the current filters.</div>';
    return;
  }

  // Pre-compute all issue IDs that are referenced by other issues (for reverse-link badge)
  _linkedTargetIds = new Set();
  for (const i of _issuesCache) {
    for (const id of (i.linked_issue_ids || [])) _linkedTargetIds.add(id);
    if (i.linked_issue_id) _linkedTargetIds.add(i.linked_issue_id);
  }

  const groupBy = document.getElementById('issGroupBy')?.value || '';
  const groups  = dgGroupItems(rows, groupBy, 'created_at');

  const thead = `
        <tr>
          <th>Ticket / System</th>
          <th>Reporter</th>
          <th>Description</th>
          <th>Priority</th>
          <th>Status</th>
          <th>Confirmed</th>
          <th>Connected</th>
          <th>Assigned To</th>
          <th>Reported</th>
        </tr>`;

  if (groups) {
    // Grouping overrides pagination — show every matching row, bucketed under date headers.
    const body = groups.map(g =>
      dgGroupHeaderRowHtml(9, g.label, g.items.length) + g.items.map(renderIssueRow).join('')
    ).join('');
    wrap.innerHTML = `
    <table class="admin-table">
      <thead>${thead}</thead>
      <tbody>${body}</tbody>
    </table>`;
    return;
  }

  const perPage = _issPerPage === 0 ? total : _issPerPage;
  const pages   = perPage > 0 ? Math.ceil(total / perPage) : 1;
  if (_issPage > pages) _issPage = Math.max(1, pages);
  const start   = (_issPage - 1) * perPage;
  const end     = perPage > 0 ? Math.min(start + perPage, total) : total;
  const pageRows = rows.slice(start, end);

  wrap.innerHTML = `
    <table class="admin-table">
      <thead>${thead}</thead>
      <tbody>${pageRows.map(renderIssueRow).join('')}</tbody>
    </table>
    ${_renderIssPagination(total, start, end, pages)}`;
}

function _renderIssPagination(total, start, end, pages) {
  const perPageOpts = [10, 25, 50, 100, 0];
  const perPageSel = perPageOpts.map(n =>
    `<option value="${n}"${_issPerPage === n ? ' selected' : ''}>${n === 0 ? 'All' : n}</option>`
  ).join('');

  let pageButtons = '';
  const maxVisible = 7;
  if (pages <= maxVisible) {
    for (let i = 1; i <= pages; i++) {
      pageButtons += `<button class="iss-page-btn${i === _issPage ? ' active' : ''}" onclick="issSetPage(${i})">${i}</button>`;
    }
  } else {
    const left  = Math.max(2, _issPage - 2);
    const right = Math.min(pages - 1, _issPage + 2);
    pageButtons += `<button class="iss-page-btn${_issPage === 1 ? ' active' : ''}" onclick="issSetPage(1)">1</button>`;
    if (left > 2) pageButtons += `<span class="iss-page-ellipsis">…</span>`;
    for (let i = left; i <= right; i++) {
      pageButtons += `<button class="iss-page-btn${i === _issPage ? ' active' : ''}" onclick="issSetPage(${i})">${i}</button>`;
    }
    if (right < pages - 1) pageButtons += `<span class="iss-page-ellipsis">…</span>`;
    pageButtons += `<button class="iss-page-btn${_issPage === pages ? ' active' : ''}" onclick="issSetPage(${pages})">${pages}</button>`;
  }

  return `<div class="iss-pagination">
    <span class="iss-page-info">Showing ${start + 1}–${end} of ${total}</span>
    <div class="iss-page-controls">
      <button class="iss-page-nav" onclick="issSetPage(${_issPage - 1})" ${_issPage === 1 ? 'disabled' : ''}>
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
      </button>
      ${pageButtons}
      <button class="iss-page-nav" onclick="issSetPage(${_issPage + 1})" ${_issPage === pages ? 'disabled' : ''}>
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
      </button>
    </div>
    <div class="iss-page-size">
      <label class="iss-page-size-label">Per page:</label>
      <select class="iss-page-size-sel" onchange="issSetPerPage(this.value)">${perPageSel}</select>
    </div>
  </div>`;
}

/* ── Lightbox ── */
let _lbUrls = [];
let _lbIdx  = 0;

function openLightbox(issueId, idx) {
  const issue = _issuesCache.find(i => i.id === issueId);
  _lbUrls = issue ? (issue.attachment_urls || []) : [];
  _lbIdx  = idx;
  _renderLightbox();
  document.getElementById('lightboxOverlay').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function _renderLightbox() {
  const url   = _lbUrls[_lbIdx];
  const name  = decodeURIComponent(url.split('/').pop().replace(/^\d+_/, ''));
  const isImg = /\.(jpg|jpeg|png|gif|webp)$/i.test(name);
  const isPdf = /\.pdf$/i.test(name);
  const multi = _lbUrls.length > 1;

  const content = document.getElementById('lightboxContent');
  if (isImg) {
    content.innerHTML = `<img src="${escHtml(url)}" class="lightbox-img" alt="${escHtml(name)}">`;
  } else if (isPdf) {
    content.innerHTML = `<iframe src="${escHtml(url)}" class="lightbox-pdf" title="${escHtml(name)}"></iframe>`;
  } else {
    content.innerHTML = `<div class="lightbox-other">
      <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
      <p>${escHtml(name)}</p>
      <a href="${escHtml(url)}" target="_blank" rel="noopener" class="lightbox-download-btn">Download file</a>
    </div>`;
  }

  document.getElementById('lightboxPrev').style.display    = multi ? '' : 'none';
  document.getElementById('lightboxNext').style.display    = multi ? '' : 'none';
  document.getElementById('lightboxCounter').textContent   = multi ? `${_lbIdx + 1} / ${_lbUrls.length}` : '';
  document.getElementById('lightboxCounter').style.display = multi ? '' : 'none';
}

function closeLightbox() {
  const overlay = document.getElementById('lightboxOverlay');
  if (!overlay) return;
  overlay.classList.remove('open');
  document.body.style.overflow = '';
}

function lightboxOverlayClick(e) {
  if (e.target === document.getElementById('lightboxOverlay')) closeLightbox();
}

function lightboxNav(dir) {
  if (!_lbUrls.length) return;
  _lbIdx = (_lbIdx + dir + _lbUrls.length) % _lbUrls.length;
  _renderLightbox();
}

function _renderAttachPreviews(issueId, urls) {
  if (!urls || !urls.length) return '<span class="text-muted">—</span>';
  const shown = urls.slice(0, 3);
  const extra = urls.length - shown.length;
  const items = shown.map((u, i) => {
    const name  = decodeURIComponent(u.split('/').pop().replace(/^\d+_/, ''));
    const isImg = /\.(jpg|jpeg|png|gif|webp)$/i.test(name);
    const isPdf = /\.pdf$/i.test(name);
    if (isImg) {
      return `<button class="attach-thumb" title="${escHtml(name)}" onclick="openLightbox('${escHtml(issueId)}',${i})"><img src="${escHtml(u)}" alt="${escHtml(name)}" loading="lazy"></button>`;
    }
    if (isPdf) {
      return `<button class="attach-thumb attach-thumb-pdf" title="${escHtml(name)}" onclick="openLightbox('${escHtml(issueId)}',${i})"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg><span>PDF</span></button>`;
    }
    return `<a href="${escHtml(u)}" target="_blank" rel="noopener" class="attach-thumb attach-thumb-file" title="${escHtml(name)}"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg></a>`;
  });
  if (extra > 0) items.push(`<span class="attach-thumb-more">+${extra}</span>`);
  return `<div class="attach-thumb-row">${items.join('')}</div>`;
}

const PRIORITY_BADGE = {
  p1: '<span class="iss-prio-badge iss-prio--critical">P1</span>',
  p2: '<span class="iss-prio-badge iss-prio--high">P2</span>',
  p3: '<span class="iss-prio-badge iss-prio--medium">P3</span>',
  p4: '<span class="iss-prio-badge iss-prio--low">P4</span>',
  critical: '<span class="iss-prio-badge iss-prio--critical">Critical</span>',
  high:     '<span class="iss-prio-badge iss-prio--high">High</span>',
  medium:   '<span class="iss-prio-badge iss-prio--medium">Medium</span>',
  low:      '<span class="iss-prio-badge iss-prio--low">Low</span>',
};

/* Ticket type — free-text column; "incident_problem" is what the plain
   report-issue form is defaulted to server-side (no type picker there). */
const TICKET_TYPE_LABELS = {
  service_request:  'Service Request',
  incident_problem: 'Incident / Problem',
  change_request:   'Change Request',
  request:          'Request',
  incident_report:  'Incident Report',
};
const TICKET_TYPE_CLASS = {
  service_request:  'iss-type--service',
  incident_problem: 'iss-type--incident',
  change_request:   'iss-type--change',
  request:          'iss-type--request',
  incident_report:  'iss-type--incident',
};
function _typeBadge(issue) {
  const type = (issue.ticket_type || '').trim();
  if (!type) return '<span class="iss-type-badge iss-type--general">General Report</span>';
  const label = TICKET_TYPE_LABELS[type] || type.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  const cls   = TICKET_TYPE_CLASS[type] || 'iss-type--general';
  return `<span class="iss-type-badge ${cls}">${escHtml(label)}</span>`;
}

function renderIssueRow(issue) {
  const isNew         = _lastAdminVisit && issue.created_at && issue.created_at > _lastAdminVisit;
  const statusBadge   = `<span class="label-badge ${ISSUE_STATUS_CLASS[issue.status] || 'label-rgmc'}">${ISSUE_STATUS_LABELS[issue.status] || issue.status}</span>`;
  const prioBadge     = PRIORITY_BADGE[(issue.priority || '').toLowerCase()] || '<span class="text-muted">—</span>';
  const _rawDesc      = _stripHtml(issue.description || '');
  const titleText     = issue.title ? issue.title : (_rawDesc.length > 60 ? _rawDesc.slice(0, 58) + '…' : _rawDesc);
  const newBadge      = isNew ? '<span class="badge-iss-new"><span class="badge-iss-new-dot"></span>New</span>' : '';
  const importedBadge = issue.imported_from
    ? `<span class="badge-imported" title="Imported from ${escHtml(issue.imported_from)}${issue.legacy_ticket_id ? ' — legacy #' + escHtml(issue.legacy_ticket_id) : ''}">Imported</span>`
    : '';
  const ticketRef     = issue.ticket_number
    ? `<code class="mono-val mono-val--ticket">${escHtml(issue.ticket_number)}</code>${newBadge}${importedBadge}<br>`
    : (newBadge || importedBadge) ? `${newBadge}${importedBadge}<br>` : '';
  const devBadge      = issue.dev_item_id  ? '<span class="badge-dev"   title="Linked to dev item">Dev Item</span>' : '';
  const taskBadge     = issue.task_id      ? '<span class="badge-task"  title="Linked to task">Task</span>'         : '';
  const userTaskBadge = issue.user_task_id ? '<span class="badge-user-task" title="Linked to user task">User Task</span>' : '';
  const epicBadge     = issue.epic_id      ? '<span class="badge-epic"  title="Promoted to epic">Epic</span>'       : '';
  const hasOutgoing   = (issue.linked_issue_ids || []).length > 0 || !!issue.linked_issue_id;
  const hasIncoming   = _linkedTargetIds.has(issue.id);
  const linkedBadge   = issue.is_duplicate
    ? '<span class="badge-duplicate">Duplicate</span>'
    : (hasOutgoing || hasIncoming) ? '<span class="badge-linked">Linked</span>' : '';
  const connectedHtml = [devBadge, taskBadge, userTaskBadge, epicBadge, linkedBadge].filter(Boolean).join(' ') || '<span class="text-muted">—</span>';

  const isTerminalStatus = ['resolved', 'closed'].includes((issue.status || '').toLowerCase());
  const confirmedCell    = isTerminalStatus
    ? (issue.confirmed_fix
        ? `<span class="iss-confirmed-badge" title="Reporter confirmed fix${issue.confirmed_fix_at ? ' on ' + fmtDate(issue.confirmed_fix_at) : ''}"><svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg> Yes</span>`
        : `<span class="iss-unconfirmed-note">Pending</span>`)
    : '<span class="text-muted">—</span>';

  const safeId   = escHtml(issue.id);
  const rowClass = isNew ? 'iss-row-clickable iss-row-new' : 'iss-row-clickable';
  return `<tr class="${rowClass}" onclick="openIssueModal('${safeId}')">
    <td>${ticketRef}<span class="user-name">${escHtml(issue.site_name || '')}</span><br>${_typeBadge(issue)}</td>
    <td>${escHtml(issue.employee_name || '')}<br><small class="text-muted">${escHtml(issue.company_name || '')}</small></td>
    <td class="issue-desc-cell">${escHtml(titleText)}</td>
    <td>${prioBadge}</td>
    <td>${statusBadge}</td>
    <td>${confirmedCell}</td>
    <td class="iss-connected-cell" onclick="event.stopPropagation()">${connectedHtml}</td>
    <td>${issue.assigned_to ? escHtml(_fullNameForUsername(issue.assigned_to)) : '<span class="text-muted">—</span>'}</td>
    <td class="date-cell">${fmtDateTime(issue.created_at)}</td>
  </tr>`;
}

async function _ensureDevelopers() {
  if (_developersCache.length > 0) return;
  try {
    const res = await fetch('/api/admin/users', { headers: authHeaders() });
    if (res.ok) {
      const all = await res.json();
      _developersCache = all.filter(u => u.is_developer);
    }
  } catch { /* non-fatal */ }
}

async function _ensureAllUsers() {
  if (_usersCache.length > 0) return _usersCache;
  try {
    const res = await fetch('/api/admin/users', { headers: authHeaders() });
    _usersCache = res.ok ? await res.json() : [];
  } catch { _usersCache = []; }
  return _usersCache;
}

function _fullNameForUsername(username) {
  if (!username) return '';
  const u = _usersCache.find(x => x.username === username);
  if (!u) return username;
  return u.display_name || `${u.first_name || ''} ${u.last_name || ''}`.trim() || username;
}

/* Populates the "Legacy Ticket Details" block shown for issues brought in
   via the bulk importer (issue.imported_from). `ids` maps logical slots to
   this page's actual element ids, so admin.html and issues_page.html can
   share the exact same rendering logic despite their "ip"-prefixed ids. */
function _renderIssueLegacySection(issue, ids) {
  const group = document.getElementById(ids.group);
  if (!group) return;
  if (!issue.imported_from) {
    group.style.display = 'none';
    return;
  }
  group.style.display = '';

  const ticketField = document.getElementById(ids.ticketField);
  if (issue.legacy_ticket_id) {
    ticketField.style.display = '';
    document.getElementById(ids.ticketId).textContent = issue.legacy_ticket_id;
  } else {
    ticketField.style.display = 'none';
  }

  const assigneeField = document.getElementById(ids.assigneeField);
  if (issue.legacy_assignee_name) {
    assigneeField.style.display = '';
    document.getElementById(ids.assignee).textContent = issue.legacy_assignee_name;
  } else {
    assigneeField.style.display = 'none';
  }

  document.getElementById(ids.source).textContent     = issue.imported_from;
  document.getElementById(ids.importedAt).textContent = issue.imported_at ? fmtDateTime(issue.imported_at) : '—';

  const rawToggle = document.getElementById(ids.rawToggle);
  const rawEntries = issue.legacy_raw_data && typeof issue.legacy_raw_data === 'object'
    ? Object.entries(issue.legacy_raw_data).filter(([, v]) => v !== null && v !== '')
    : [];
  if (rawEntries.length) {
    rawToggle.style.display = '';
    document.getElementById(ids.rawBody).innerHTML = rawEntries
      .map(([k, v]) => `<tr><td>${escHtml(k)}</td><td>${escHtml(String(v))}</td></tr>`)
      .join('');
  } else {
    rawToggle.style.display = 'none';
  }
}

async function openIssueModal(id) {
  const issue = _issuesCache.find(i => i.id === id);
  if (!issue) return;
  _editingIssueId = id;

  const titleRef = issue.ticket_number
    ? `[${issue.ticket_number}] ${issue.site_name}`
    : `Issue: ${issue.site_name}`;
  document.getElementById('issueModalTitle').textContent  = titleRef;
  document.getElementById('issueModalMeta').textContent   = `Submitted ${fmtDateTime(issue.created_at)}`;
  document.getElementById('issueTitleInput').value        = issue.title || '';
  document.getElementById('issueReporter').textContent     = issue.employee_name;
  document.getElementById('issueCompany').textContent     = issue.company_name;
  document.getElementById('issueViberNumber').textContent = issue.viber_number || '—';
  document.getElementById('issueEmail').innerHTML         = `<a href="mailto:${escHtml(issue.email)}" class="tbl-link">${escHtml(issue.email)}</a>${_teamsMsgBtnHtml('messageIssueReporterOnTeams')}<button type="button" onclick="editIssueTeamsUpn()" title="Correct Teams email if different" style="background:none;border:none;color:var(--text-muted);cursor:pointer;font-size:12px;padding:0 2px;">✎</button>`;
  const deptRow = document.getElementById('issueDepartmentRow');
  if (issue.department) {
    document.getElementById('issueDepartment').textContent = issue.department;
    deptRow.style.display = '';
  } else {
    deptRow.style.display = 'none';
  }
  document.getElementById('issueDescription').innerHTML = renderCommentPreview(issue.description || '');
  document.getElementById('issueType').innerHTML = _typeBadge(issue);

  const ecGroup = document.getElementById('issueErrorCodeGroup');
  const ecEl    = document.getElementById('issueErrorCode');
  if (issue.error_code) {
    ecEl.textContent        = issue.error_code;
    ecGroup.style.display   = '';
  } else {
    ecGroup.style.display   = 'none';
    ecEl.textContent        = '';
  }
  document.getElementById('issueStatusSelect').value     = issue.status;
  _toggleIssueResolution(issue.status);

  // Attachments
  const urls = issue.attachment_urls || [];
  const attGroup = document.getElementById('issueAttachmentsGroup');
  const attList  = document.getElementById('issueAttachmentsList');
  if (urls.length > 0) {
    attGroup.style.display = '';
    attList.innerHTML = urls.map((u, i) => {
      const name  = decodeURIComponent(u.split('/').pop().replace(/^\d+_/, ''));
      const isImg = /\.(jpg|jpeg|png|gif|webp)$/i.test(name);
      const isPdf = /\.pdf$/i.test(name);
      if (isImg) {
        return `<button class="attach-thumb attach-thumb-modal" title="${escHtml(name)}" onclick="openLightbox('${escHtml(issue.id)}',${i})"><img src="${escHtml(u)}" alt="${escHtml(name)}" loading="lazy"></button>`;
      }
      if (isPdf) {
        return `<button class="attach-thumb attach-thumb-pdf attach-thumb-modal" title="${escHtml(name)}" onclick="openLightbox('${escHtml(issue.id)}',${i})"><svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg><span>${escHtml(name)}</span></button>`;
      }
      return `<a href="${escHtml(u)}" target="_blank" rel="noopener" class="attach-link"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>${escHtml(name)}</a>`;
    }).join('');
  } else {
    attGroup.style.display = 'none';
  }

  // Dev item link
  const devGroup = document.getElementById('issueDevItemGroup');
  if (issue.dev_item_id) {
    devGroup.style.display = '';
    document.getElementById('issueDevItemId').textContent = issue.dev_item_id.slice(0, 8) + '…';
    const devBtn = document.getElementById('issueDevItemBtn');
    devBtn.onclick = () => openLinkedItemModal('dev_item', issue.dev_item_id);
  } else {
    devGroup.style.display = 'none';
  }

  // Task link
  const taskGroup = document.getElementById('issueTaskGroup');
  if (issue.task_id) {
    taskGroup.style.display = '';
    document.getElementById('issueTaskId').textContent = issue.task_id.slice(0, 8) + '…';
    const taskBtn = document.getElementById('issueTaskBtn');
    taskBtn.onclick = () => openLinkedItemModal('task', issue.task_id);
  } else {
    taskGroup.style.display = 'none';
  }

  // User task link
  const userTaskGroup = document.getElementById('issueUserTaskGroup');
  if (issue.user_task_id) {
    userTaskGroup.style.display = '';
    const userTaskIdEl = document.getElementById('issueUserTaskId');
    const cachedCode = _userTaskCodeCache[issue.user_task_id];
    userTaskIdEl.textContent = cachedCode || issue.user_task_id.slice(0, 8) + '…';
    if (!cachedCode) {
      _fetchUserTaskCode(issue.user_task_id).then(code => {
        if (code) userTaskIdEl.textContent = code;
      });
    }
    const userTaskBtn = document.getElementById('issueUserTaskBtn');
    userTaskBtn.onclick = () => openLinkedItemModal('user_task', issue.user_task_id);
  } else {
    userTaskGroup.style.display = 'none';
  }

  // Epic link
  const epicGroup = document.getElementById('issueEpicGroup');
  if (issue.epic_id && epicGroup) {
    epicGroup.style.display = '';
    const epicNameEl = document.getElementById('issueEpicName');
    const epicBtn    = document.getElementById('issueEpicBtn');
    const cached = _epicNameCache[issue.epic_id];
    epicNameEl.textContent = cached || String(issue.epic_id);
    epicBtn.onclick = () => openLinkedItemModal('epic', issue.epic_id);
    if (!cached) {
      _fetchEpicName(issue.epic_id).then(name => {
        if (name) epicNameEl.textContent = name;
      });
    }
  } else if (epicGroup) {
    epicGroup.style.display = 'none';
  }

  // Linked issues display (multi-link via linked_issue_ids array)
  const linkGroup   = document.getElementById('issueLinkGroup');
  const linkLabel   = document.getElementById('issueLinkLabel');
  const linkDisplay = document.getElementById('issueLinkDisplay');
  const allLinkedIds = Array.from(new Set([
    ...(issue.linked_issue_ids || []),
    ...(issue.linked_issue_id ? [issue.linked_issue_id] : []),
  ]));
  if (allLinkedIds.length) {
    linkGroup.style.display = '';
    linkLabel.textContent   = issue.is_duplicate ? 'Duplicate of' : `Linked Issues (${allLinkedIds.length})`;
    linkDisplay.innerHTML = allLinkedIds.map(lid => {
      const linked   = _issuesCache.find(i => i.id === lid);
      const ticket   = linked?.ticket_number || lid.slice(0, 8);
      const title    = linked?.title || _descPreview(linked?.description, 80) || '';
      const isDup    = issue.is_duplicate && lid === issue.linked_issue_id;
      const badge    = isDup ? '<span class="badge-duplicate">Duplicate</span>' : '<span class="badge-linked">Linked</span>';
      return `<div style="margin-bottom:4px;">${badge} <span class="iss-link-ref">#${escHtml(ticket)}</span>${title ? ` — <span class="iss-link-ref-title">${escHtml(title)}</span>` : ''}</div>`;
    }).join('');
  } else {
    linkGroup.style.display = 'none';
    linkDisplay.innerHTML   = '';
  }

  // Issues that reference this issue (reverse links — from any issue's linked_issue_ids)
  const refByGroup = document.getElementById('issueReferencedByGroup');
  const refByList  = document.getElementById('issueReferencedByList');
  if (refByGroup && refByList) {
    const referencers = _issuesCache.filter(i =>
      (i.linked_issue_ids || []).includes(issue.id) || i.linked_issue_id === issue.id
    );
    if (referencers.length) {
      refByGroup.style.display = '';
      refByList.innerHTML = referencers.map(ref => {
        const tk    = ref.ticket_number ? `#${escHtml(ref.ticket_number)}` : escHtml(ref.id.slice(0, 8)) + '…';
        const ttl   = escHtml(ref.title || _descPreview(ref.description, 80));
        const isDup = ref.is_duplicate && ref.linked_issue_id === issue.id;
        const badge = isDup ? '<span class="badge-duplicate">Duplicate</span>' : '<span class="badge-linked">Linked</span>';
        return `<div style="margin-bottom:4px;">${badge} <span class="iss-link-ref">${tk}</span>${ttl ? ` — <span class="iss-link-ref-title">${ttl}</span>` : ''}</div>`;
      }).join('');
    } else {
      refByGroup.style.display = 'none';
    }
  }

  _renderIssueLegacySection(issue, {
    group: 'issueLegacyGroup', ticketField: 'issueLegacyTicketField', ticketId: 'issueLegacyTicketId',
    assigneeField: 'issueLegacyAssigneeField', assignee: 'issueLegacyAssignee',
    source: 'issueLegacySource', importedAt: 'issueLegacyImportedAt',
    rawToggle: 'issueLegacyRawToggle', rawBody: 'issueLegacyRawBody',
  });

  // Resolution remarks — visible only when the issue has no linked board item
  const isLinked = !!(issue.dev_item_id || issue.task_id || issue.user_task_id);
  const remarksGroup = document.getElementById('issueRemarksGroup');
  if (remarksGroup) {
    remarksGroup.style.display = isLinked ? 'none' : '';
    document.getElementById('issueResolutionRemarks').value = issue.resolution_remarks || '';
  }

  // Actions submenu state: hide all promote options once any promotion exists
  const anyPromoted = !!(issue.dev_item_id || issue.task_id || issue.user_task_id || issue.epic_id || issue.discussion_id);
  ['issPromoteDevBtn', 'issPromoteTaskBtn', 'issPromoteUserTaskBtn', 'issPromoteEpicBtn', 'issPromoteDiscBtn'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = anyPromoted ? 'none' : '';
  });
  const promotedNote = document.getElementById('issPromotedNote');
  if (promotedNote) promotedNote.style.display = anyPromoted ? '' : 'none';

  // Quick resolve hidden if already terminal
  const isTerminal  = issue.status === 'resolved' || issue.status === 'closed';
  const resolveItem = document.getElementById('issQuickResolveItem');
  if (resolveItem) resolveItem.style.display = isTerminal ? 'none' : '';

  _closeIssActionsMenu();

  // Populate assigned-to dropdown
  await _ensureDevelopers();
  const sel = document.getElementById('issueAssignedTo');
  sel.innerHTML = '<option value="">— Unassigned —</option>' +
    _developersCache.map(u => {
      const label = `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.username;
      const selected = u.username === issue.assigned_to ? ' selected' : '';
      return `<option value="${escHtml(u.username)}"${selected}>${escHtml(label)} (@${escHtml(u.username)})</option>`;
    }).join('');

  // Populate assigned-department dropdown
  _fillDeptSelect('issueReqDept', issue.request_to_department_id || '', true);

  // Resolution fields
  document.getElementById('issueResolutionNotes').value = issue.resolution_notes || '';
  document.getElementById('issueResolvedBy').value      = issue.resolved_by      || '';

  // Confirmed fix (read-only indicator)
  const cfGroup   = document.getElementById('issueConfirmedFixGroup');
  const cfDisplay = document.getElementById('issueConfirmedFixDisplay');
  if (isTerminal && cfGroup && cfDisplay) {
    cfGroup.style.display = '';
    if (issue.confirmed_fix) {
      const dt = issue.confirmed_fix_at ? ' on ' + fmtDate(issue.confirmed_fix_at) : '';
      cfDisplay.innerHTML = `<span class="iss-confirmed-badge"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg> Reporter confirmed fix${escHtml(dt)}</span>`;
    } else {
      cfDisplay.innerHTML = `<span class="iss-unconfirmed-note"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg> Awaiting reporter confirmation</span>`;
    }
  } else if (cfGroup) {
    cfGroup.style.display = 'none';
  }

  // Resolution actions + attachments
  _issResExistingUrls = Array.isArray(issue.resolution_attachment_urls) ? issue.resolution_attachment_urls.filter(Boolean) : [];
  _issResPendingFiles = [];
  await _loadActionsCache();
  const selectedActionIds = Array.isArray(issue.resolution_action_ids) ? issue.resolution_action_ids : [];
  _renderActionsGrid('issueActionsGrid', selectedActionIds);
  _renderResAttachPreviews('issueResAttachPreviews', _issResExistingUrls, _issResPendingFiles);

  renderIssueAck(issue);
  document.getElementById('issueViewersGroup').style.display = _adminIsAdmin ? '' : 'none';
  if (_adminIsAdmin) loadIssueViewers(id);

  resetIssueModal();
  document.getElementById('issueCommentInput').value = '';
  document.getElementById('issueModal').classList.add('open');
  document.body.style.overflow = 'hidden';
  _cfIssueLinkCache = [];
  loadIssueActivity(id);
  loadIssueCfLinks(id);
  fetch(`/api/issues/${encodeURIComponent(id)}/view`, { method: 'POST', headers: authHeaders() }).catch(() => {});
}

function closeIssueModal() {
  document.getElementById('issueModal').classList.remove('open');
  document.body.style.overflow = '';
  _editingIssueId = null;
}

/* ── Acknowledged (admins / management) ── */
function renderIssueAck(issue) {
  const btn = document.getElementById('issueAckToggle');
  if (!btn) return;
  document.getElementById('issueAckGroup').style.display = '';
  if (issue.acknowledged) {
    btn.className   = 'iss-ack-toggle iss-ack-toggle--yes';
    btn.textContent = `✓ Acknowledged${issue.acknowledged_by ? ' by ' + issue.acknowledged_by : ''}`;
  } else {
    btn.className   = 'iss-ack-toggle iss-ack-toggle--no';
    btn.textContent = 'Mark as Acknowledged';
  }
}

async function toggleIssueAck() {
  if (!_editingIssueId) return;
  const issue = _issuesCache.find(i => i.id === _editingIssueId);
  if (!issue) return;
  const next = !issue.acknowledged;
  try {
    const res = await fetch(`/api/admin/issues/${encodeURIComponent(_editingIssueId)}/acknowledge`, {
      method:  'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ acknowledged: next }),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Failed to update');
    const saved = await res.json();
    const idx = _issuesCache.findIndex(i => i.id === _editingIssueId);
    if (idx !== -1) _issuesCache[idx] = saved;
    renderIssueAck(saved);
    loadIssueActivity(_editingIssueId);
    showToast(next ? 'Issue acknowledged.' : 'Acknowledgement removed.');
  } catch (err) {
    showToast(`Failed: ${err.message}`);
  }
}

/* ── Seen by (admins only) ── */
async function loadIssueViewers(id) {
  const list = document.getElementById('issueViewersList');
  if (!list) return;
  list.innerHTML = '<span class="iss-viewers-empty">Loading…</span>';
  try {
    const res = await fetch(`/api/admin/issues/${encodeURIComponent(id)}/viewers`, { headers: authHeaders() });
    if (!res.ok) throw new Error('Failed to load viewers');
    const viewers = await res.json();
    if (!viewers.length) {
      list.innerHTML = '<span class="iss-viewers-empty">No one has opened this issue yet.</span>';
      return;
    }
    list.innerHTML = viewers.map(v => {
      const initials = (v.display_name || v.username || '?').replace(/[^a-zA-Z]/g, '').slice(0, 2).toUpperCase() || '?';
      const avatar = v.avatar_url
        ? `<div class="iss-viewer-avatar"><img src="${escHtml(v.avatar_url)}" alt=""></div>`
        : `<div class="iss-viewer-avatar">${escHtml(initials)}</div>`;
      return `<div class="iss-viewer-row">${avatar}<span>${escHtml(v.display_name || v.username)}</span><span class="iss-viewer-time">${fmtDateTime(v.viewed_at)}</span></div>`;
    }).join('');
  } catch (_) {
    list.innerHTML = '<span class="iss-viewers-empty">Failed to load viewers.</span>';
  }
}

function overlayCloseIssue(e) {
  if (e.target === document.getElementById('issueModal')) closeIssueModal();
}

/* ── Linked item preview modal ── */
const _linkedItemTypeLabels = {
  dev_item:  { title: 'Dev Board Item',  endpoint: id => `/api/admin/linked/dev-item/${id}`  },
  task:      { title: 'Task Board Item', endpoint: id => `/api/admin/linked/task/${id}`       },
  user_task: { title: 'User Task',       endpoint: id => `/api/admin/linked/user-task/${id}`  },
  epic:      { title: 'Developer Board Epic', endpoint: id => `/api/admin/linked/epic/${id}`  },
};

const _epicNameCache = {};

async function _fetchEpicName(id) {
  if (_epicNameCache[id]) return _epicNameCache[id];
  try {
    const res = await fetch(`/api/admin/linked/epic/${encodeURIComponent(id)}`, { headers: authHeaders() });
    if (!res.ok) return null;
    const item = await res.json();
    const name = item.epic_name || null;
    if (name) _epicNameCache[id] = name;
    return name;
  } catch { return null; }
}

async function _fetchUserTaskCode(id) {
  if (_userTaskCodeCache[id]) return _userTaskCodeCache[id];
  try {
    const res = await fetch(`/api/admin/linked/user-task/${encodeURIComponent(id)}`, { headers: authHeaders() });
    if (!res.ok) return null;
    const item = await res.json();
    const code = item.task_code || null;
    if (code) _userTaskCodeCache[id] = code;
    return code;
  } catch { return null; }
}

async function openLinkedItemModal(type, id) {
  const meta  = _linkedItemTypeLabels[type];
  document.getElementById('linkedItemModalTitle').textContent = meta?.title || 'Linked Item';
  document.getElementById('linkedItemModalMeta').textContent  = '';
  document.getElementById('linkedItemModalBody').innerHTML    =
    '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  document.getElementById('linkedItemModal').classList.add('open');

  try {
    const res = await fetch(meta.endpoint(id), { headers: authHeaders() });
    if (!res.ok) throw new Error((await res.json()).error || 'Failed to load');
    const item = await res.json();
    document.getElementById('linkedItemModalBody').innerHTML = _renderLinkedItemBody(type, item);
    document.getElementById('linkedItemModalMeta').textContent = _linkedItemCode(type, item);
  } catch (err) {
    document.getElementById('linkedItemModalBody').innerHTML =
      `<div class="admin-error">${escHtml(err.message)}</div>`;
  }
}

function _linkedItemCode(type, item) {
  if (type === 'dev_item') return item.dev_item_code || '';
  if (type === 'task')     return item.task_code     || '';
  if (type === 'user_task') return item.task_code    || '';
  if (type === 'epic')     return item.epic_id ? item.epic_id.slice(0, 8) + '…' : '';
  return '';
}

function _linkedItemStatusCls(status) {
  const map = {
    pending: 'status-pending', ongoing: 'status-ongoing', coding: 'status-coding',
    testing: 'status-testing', done: 'status-done',
    open: 'status-open', in_progress: 'status-in-progress',
    resolved: 'status-resolved', closed: 'status-closed',
  };
  return map[status] || '';
}

function _fmtLinkedDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
}

function _renderLinkedItemBody(type, item) {
  const rows = [];

  const statusHtml = item.status
    ? `<span class="linked-status-badge linked-status-${escHtml(item.status.replace('_','-'))}">${escHtml(item.status.replace('_',' '))}</span>`
    : '—';

  if (type === 'dev_item') {
    const name = escHtml(item.title || '—');
    const desc = item.description || '';
    rows.push(
      `<div class="form-group form-group-full"><label class="form-label">Title</label><p class="modal-detail-val">${name}</p></div>`,
      `<div class="form-row">` +
        `<div class="form-group"><label class="form-label">Status</label><p class="modal-detail-val">${statusHtml}</p></div>` +
        `<div class="form-group"><label class="form-label">Type</label><p class="modal-detail-val">${escHtml(item.dev_item_type || '—')}</p></div>` +
      `</div>`,
      `<div class="form-row">` +
        `<div class="form-group"><label class="form-label">Start Date</label><p class="modal-detail-val">${_fmtLinkedDate(item.start_date)}</p></div>` +
        `<div class="form-group"><label class="form-label">Est. End Date</label><p class="modal-detail-val">${_fmtLinkedDate(item.estimated_end_date)}</p></div>` +
      `</div>`,
    );
    if (item.actual_end_date) rows.push(
      `<div class="form-group"><label class="form-label">Completed</label><p class="modal-detail-val">${_fmtLinkedDate(item.actual_end_date)}</p></div>`
    );
    if (item.created_by) rows.push(
      `<div class="form-group"><label class="form-label">Created by</label><p class="modal-detail-val">${escHtml(item.created_by)}</p></div>`
    );
    if (desc) rows.push(
      `<div class="form-group form-group-full"><label class="form-label">Description</label><p class="modal-detail-val linked-item-desc">${renderCommentPreview(desc)}</p></div>`
    );

  } else if (type === 'task') {
    const name = escHtml(item.task_name || '—');
    const desc = item.description || '';
    rows.push(
      `<div class="form-group form-group-full"><label class="form-label">Task Name</label><p class="modal-detail-val">${name}</p></div>`,
      `<div class="form-row">` +
        `<div class="form-group"><label class="form-label">Status</label><p class="modal-detail-val">${statusHtml}</p></div>` +
        `<div class="form-group"><label class="form-label">Type</label><p class="modal-detail-val">${escHtml(item.task_type || '—')}</p></div>` +
      `</div>`,
      `<div class="form-row">` +
        `<div class="form-group"><label class="form-label">Start Date</label><p class="modal-detail-val">${_fmtLinkedDate(item.start_date)}</p></div>` +
        `<div class="form-group"><label class="form-label">Est. End Date</label><p class="modal-detail-val">${_fmtLinkedDate(item.estimated_end_date)}</p></div>` +
      `</div>`,
    );
    if (item.assigned_to) rows.push(
      `<div class="form-group"><label class="form-label">Assigned To</label><p class="modal-detail-val">${escHtml(item.assigned_to)}</p></div>`
    );
    if (item.created_by) rows.push(
      `<div class="form-group"><label class="form-label">Created by</label><p class="modal-detail-val">${escHtml(item.created_by)}</p></div>`
    );
    if (desc) rows.push(
      `<div class="form-group form-group-full"><label class="form-label">Description</label><p class="modal-detail-val linked-item-desc">${renderCommentPreview(desc)}</p></div>`
    );

  } else if (type === 'user_task') {
    const name = escHtml(item.title || '—');
    const desc = item.description || '';
    rows.push(
      `<div class="form-group form-group-full"><label class="form-label">Title</label><p class="modal-detail-val">${name}</p></div>`,
      `<div class="form-row">` +
        `<div class="form-group"><label class="form-label">Status</label><p class="modal-detail-val">${statusHtml}</p></div>` +
        (item.department_name ? `<div class="form-group"><label class="form-label">Department</label><p class="modal-detail-val">${escHtml(item.department_name)}</p></div>` : '') +
      `</div>`,
    );
    if (item.created_by) rows.push(
      `<div class="form-group"><label class="form-label">Created by</label><p class="modal-detail-val">${escHtml(item.created_by)}</p></div>`
    );
    if (desc) rows.push(
      `<div class="form-group form-group-full"><label class="form-label">Description</label><p class="modal-detail-val linked-item-desc">${renderCommentPreview(desc)}</p></div>`
    );

  } else { // epic
    const epicStatusHtml = item.epic_status
      ? `<span class="linked-status-badge linked-status-${escHtml((item.epic_status || '').replace('_','-'))}">${escHtml((item.epic_status || '').replace('_',' '))}</span>`
      : '—';
    const name = escHtml(item.epic_name || '—');
    const desc = item.epic_description || '';
    rows.push(
      `<div class="form-group form-group-full"><label class="form-label">Epic Name</label><p class="modal-detail-val">${name}</p></div>`,
      `<div class="form-group"><label class="form-label">Status</label><p class="modal-detail-val">${epicStatusHtml}</p></div>`,
    );
    if (desc) rows.push(
      `<div class="form-group form-group-full"><label class="form-label">Description</label><p class="modal-detail-val linked-item-desc">${renderCommentPreview(desc)}</p></div>`
    );

    const devItems = item.dev_items || [];
    const devLabel = `Dev Items${devItems.length ? ` (${devItems.length})` : ''}`;
    if (devItems.length) {
      const devHtml = devItems.map(di => {
        const code  = di.dev_item_code ? escHtml(di.dev_item_code) : escHtml(di.id.slice(0, 8) + '…');
        const title = escHtml(di.title || '—');
        const stCls = _linkedItemStatusCls(di.status);
        const stBadge = di.status
          ? `<span class="linked-status-badge ${stCls}">${escHtml(di.status.replace('_',' '))}</span>`
          : '';
        return `<div class="epic-dev-item-row"><span class="linked-item-ref">${code}</span><span class="epic-dev-item-title">${title}</span>${stBadge}</div>`;
      }).join('');
      rows.push(`<div class="form-group form-group-full"><label class="form-label">${devLabel}</label><div class="epic-dev-items-list">${devHtml}</div></div>`);
    } else {
      rows.push(`<div class="form-group form-group-full"><label class="form-label">Dev Items</label><p class="modal-detail-val" style="color:var(--text-muted);font-style:italic;">No dev items yet</p></div>`);
    }
  }

  return rows.join('');
}

function closeLinkedItemModal() {
  document.getElementById('linkedItemModal').classList.remove('open');
}

function overlayCloseLinkedItem(e) {
  if (e.target === document.getElementById('linkedItemModal')) closeLinkedItemModal();
}

function _toggleIssueResolution(status) {
  const isTerminal = status === 'resolved' || status === 'closed';
  ['issueResolutionGroup', 'issueResolvedByGroup', 'issueActionsGroup', 'issueResAttachGroup', 'issueConfirmedFixGroup'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = isTerminal ? '' : 'none';
  });
}

function resetIssueModal() {
  document.getElementById('issueModalActions').style.display = '';
  document.getElementById('issueModalLoading').style.display = 'none';
  document.getElementById('issueModalError').style.display   = 'none';
}

/* ── Read-only rendering of attachment_urls saved by the old, pre-inline-image
   comment attach grid (kept so legacy issue comments still display) ── */
function _renderCommentAttachments(urls) {
  if (!urls || !urls.length) return '';
  return `<div class="comment-attach-grid">${urls.map(u =>
    `<button type="button" class="comment-attach-thumb" onclick="openImageLightbox('${escHtml(u)}')"><img src="${escHtml(u)}" alt="attachment" loading="lazy"></button>`
  ).join('')}</div>`;
}

/* ── Issue Activity & Comments ── */

function _renderIssueActivityEntries(entries) {
  const list = document.getElementById('issueActivityList');
  if (!entries || entries.length === 0) {
    list.innerHTML = '<div class="iss-activity-empty">No activity yet. Be the first to comment.</div>';
    return;
  }
  list.innerHTML = entries.map(e => {
    const time = fmtDateTime(e.created_at);
    const name = e.display_name || e.username || '?';
    const initial = escHtml((name.charAt(0) || '?').toUpperCase());
    const avatar  = e.avatar_url
      ? `<img src="${escHtml(e.avatar_url)}" alt="${initial}">`
      : initial;
    let tag = '', body = '';
    if (e.type === 'comment') {
      tag  = '<span class="iss-act-tag iss-act-tag--comment">Comment</span>';
      body = `<div class="iss-act-text">${renderCommentPreview(e.text || '')}</div>${_renderCommentAttachments(e.attachment_urls)}`;
    } else if (e.type === 'moved') {
      const src = e.source === 'dev' ? 'Dev' : 'Task';
      tag  = `<span class="iss-act-tag iss-act-tag--moved">Moved · ${src}</span>`;
      body = `<div class="iss-act-text">${escHtml(e.from || 'None')}<span class="iss-act-arrow">→</span>${escHtml(e.to || '')}</div>`;
    } else {
      const src = e.source === 'dev' ? 'Dev' : 'Task';
      tag  = `<span class="iss-act-tag iss-act-tag--note">Note · ${src}</span>`;
      body = `<div class="iss-act-text">${renderCommentPreview(e.text || '')}</div>`;
    }
    return `<div class="iss-act-entry">
      <div class="iss-act-avatar">${avatar}</div>
      <div class="iss-act-body">
        <div class="iss-act-meta">${tag}<span class="iss-act-user">${userRef(e.username, name)}</span><span class="iss-act-time">${time}</span></div>
        ${body}
      </div>
    </div>`;
  }).join('');
}

async function loadIssueActivity(issueId) {
  const list = document.getElementById('issueActivityList');
  if (!list || !issueId) return;
  list.innerHTML = '<div class="iss-activity-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const res  = await fetch(`/api/issues/${encodeURIComponent(issueId)}/activity`, { headers: authHeaders() });
    const data = res.ok ? await res.json() : [];
    _renderIssueActivityEntries(data);
  } catch {
    list.innerHTML = '<div class="iss-activity-empty">Failed to load activity.</div>';
  }
}

function refreshIssueActivity() { loadIssueActivity(_editingIssueId); }

async function postIssueComment() {
  const input   = document.getElementById('issueCommentInput');
  const comment = (input?.value || '').trim();
  if (!comment || !_editingIssueId) return;

  const btn = document.querySelector('#issueModal .iss-comment-submit');
  setBtnLoading(btn, true, 'Posting…');
  try {
    const res = await fetch(`/api/issues/${encodeURIComponent(_editingIssueId)}/comments`, {
      method:  'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ comment }),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Failed to post comment');
    input.value = '';
    await loadIssueActivity(_editingIssueId);
  } catch (err) {
    showToast(err.message);
  } finally {
    setBtnLoading(btn, false);
  }
}

async function saveIssuePatch() {
  if (!_editingIssueId) return;
  const status     = document.getElementById('issueStatusSelect').value;
  const assignedTo = document.getElementById('issueAssignedTo').value || null;

  document.getElementById('issueModalActions').style.display = 'none';
  document.getElementById('issueModalLoading').style.display = '';
  document.getElementById('issueModalError').style.display   = 'none';

  try {
    const isTerminal  = status === 'resolved' || status === 'closed';
    const reqDeptRaw  = document.getElementById('issueReqDept').value;

    // Upload pending resolution attachments before patching
    let resAttachUrls = undefined;
    if (isTerminal) {
      resAttachUrls = await _uploadIssResFiles(_editingIssueId);
    }

    const body = {
      status,
      assigned_to:              assignedTo,
      title:                    document.getElementById('issueTitleInput').value.trim() || null,
      request_to_department_id: reqDeptRaw ? parseInt(reqDeptRaw, 10) : null,
      resolution_notes:           isTerminal ? (document.getElementById('issueResolutionNotes').value.trim() || null) : undefined,
      resolved_by:                isTerminal ? (document.getElementById('issueResolvedBy').value.trim() || null)      : undefined,
      resolution_action_ids:      isTerminal ? _getCheckedActionIds('issueActionsGrid')                               : undefined,
      resolution_attachment_urls: isTerminal ? resAttachUrls                                                          : undefined,
      resolution_remarks:         document.getElementById('issueRemarksGroup')?.style.display !== 'none'
                                    ? (document.getElementById('issueResolutionRemarks').value.trim() || null)
                                    : undefined,
    };
    // Strip undefined keys so they don't get sent as "undefined"
    Object.keys(body).forEach(k => body[k] === undefined && delete body[k]);

    const res = await fetch(`/api/admin/issues/${encodeURIComponent(_editingIssueId)}`, {
      method:  'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify(body),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
    closeIssueModal();
    showToast('Issue updated.');
    loadIssues(_currentIssueStatus);
  } catch (err) {
    document.getElementById('issueModalLoading').style.display = 'none';
    document.getElementById('issueModalActions').style.display = '';
    document.getElementById('issueModalError').style.display   = '';
    document.getElementById('issueModalErrorMsg').textContent  = err.message;
  }
}

/* ── Promote Modal ── */
let _promoteType        = null;
let _promoteSystemsData = [];
let _promoteSystemsAllData = [];

async function openPromoteModal(type) {
  if (!_editingIssueId) return;
  _closeIssActionsMenu();
  _promoteType = type;

  const titles = { dev: 'Promote to Dev Item', task: 'Promote to Admin Task' };
  const subs   = { dev: 'A dev board item will be created linked to this issue.', task: 'An admin task will be created linked to this issue.' };
  document.getElementById('promoteModalTitle').textContent = titles[type] || 'Promote Issue';
  document.getElementById('promoteModalSub').textContent   = subs[type]  || '';

  await _ensureDevelopers();
  const sel = document.getElementById('promoteAssigneeSelect');
  sel.innerHTML = '<option value="">— Unassigned —</option>' +
    _developersCache.map(u => {
      const label = `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.username;
      return `<option value="${escHtml(u.username)}">${escHtml(label)} (@${escHtml(u.username)})</option>`;
    }).join('');

  const devFields = document.getElementById('promoteDevFields');
  if (devFields) devFields.style.display = type === 'dev' ? '' : 'none';

  if (type === 'dev') {
    const issue = _issuesCache.find(i => i.id === _editingIssueId);
    if (issue) {
      const _pd       = _stripHtml(issue.description || '');
      const autoTitle = issue.title ||
        `[${issue.site_name}] ${_pd.slice(0, 80)}${_pd.length > 80 ? '…' : ''}`;
      document.getElementById('promoteDevTitle').value = autoTitle;

      const dept = issue.department ? `, ${issue.department}` : '';
      const autoDesc = `Reported by ${issue.employee_name} (${issue.company_name || ''}${dept})\nEmail: ${issue.email}\n\n${_stripHtml(issue.description || '')}`;
      document.getElementById('promoteDevDesc').value = autoDesc;

      await _loadPromoteSystems(issue.site_name);
    }
  }

  document.getElementById('promoteModal').classList.add('open');
}

async function _loadPromoteSystems(preSelectSiteName) {
  const listEl = document.getElementById('promoteSystemsList');
  if (!listEl) return;
  listEl.innerHTML = '<div class="promote-systems-msg">Loading systems…</div>';

  try {
    if (!_systemsCache || !_systemsCache.length) {
      const res = await fetch('/api/admin/systems', { headers: authHeaders() });
      if (res.ok) _systemsCache = await res.json();
    }
    _promoteSystemsAllData = (_systemsCache || []).filter(s => !s.is_task);
  } catch {
    _promoteSystemsAllData = [];
  }

  // Helpdesk tickets store the chosen sub-category in site_name — narrow the
  // picker to systems in that group when any match, so the admin doesn't have
  // to hunt through every system to find the one actually affected.
  const bySubCategory = preSelectSiteName
    ? _promoteSystemsAllData.filter(s => (s.system_sub_category || '').toLowerCase() === preSelectSiteName.toLowerCase())
    : [];
  _promoteSystemsData = bySubCategory.length ? bySubCategory : _promoteSystemsAllData;

  const hint = document.getElementById('promoteSystemsFilterHint');
  if (hint) {
    if (bySubCategory.length) {
      hint.innerHTML = `Showing systems in "${escHtml(preSelectSiteName)}" — <a href="#" onclick="event.preventDefault();showAllPromoteSystems()">show all</a>`;
      hint.style.display = '';
    } else {
      hint.style.display = 'none';
    }
  }

  _renderPromoteSystems(preSelectSiteName);
}

function showAllPromoteSystems() {
  _promoteSystemsData = _promoteSystemsAllData;
  const hint = document.getElementById('promoteSystemsFilterHint');
  if (hint) hint.style.display = 'none';
  _renderPromoteSystems(null);
}

function _renderPromoteSystems(preSelectSiteName) {
  const listEl = document.getElementById('promoteSystemsList');
  if (!listEl) return;
  const q = (document.getElementById('promoteSystemSearch')?.value || '').toLowerCase().trim();
  const filtered = q
    ? _promoteSystemsData.filter(s => (s.name || '').toLowerCase().includes(q))
    : _promoteSystemsData;

  if (!filtered.length) {
    listEl.innerHTML = '<div class="promote-systems-msg">No systems match your search</div>';
    return;
  }
  listEl.innerHTML = filtered.map(s => {
    const checked = preSelectSiteName &&
      (s.name || '').toLowerCase() === (preSelectSiteName || '').toLowerCase() ? 'checked' : '';
    return `<label class="promote-system-item">
      <input type="checkbox" class="promote-system-chk" value="${escHtml(s.id)}" ${checked}>
      <span>${escHtml(s.name)}</span>
    </label>`;
  }).join('');
}

function filterPromoteSystems() { _renderPromoteSystems(null); }

function closePromoteModal(e) {
  if (e && e.target !== document.getElementById('promoteModal')) return;
  document.getElementById('promoteModal').classList.remove('open');
}

async function submitPromote() {
  if (!_editingIssueId || !_promoteType) return;
  const assignee = document.getElementById('promoteAssigneeSelect').value.trim();
  const endpoint = _promoteType === 'dev' ? 'promote' : 'promote-task';
  const toastMsg = _promoteType === 'dev' ? 'Issue promoted to dev board item.' : 'Issue promoted to task board.';

  const body = { assigned_to: assignee || null };

  if (_promoteType === 'dev') {
    const title      = (document.getElementById('promoteDevTitle')?.value || '').trim();
    const desc       = (document.getElementById('promoteDevDesc')?.value || '').trim();
    const systemIds  = Array.from(document.querySelectorAll('.promote-system-chk:checked')).map(c => c.value);
    if (title)            body.title       = title;
    if (desc)             body.description = desc;
    if (systemIds.length) body.system_ids  = systemIds;
  }

  document.getElementById('promoteModal').classList.remove('open');
  document.getElementById('issueModalActions').style.display = 'none';
  document.getElementById('issueModalLoading').style.display = '';
  document.getElementById('issueModalError').style.display   = 'none';

  try {
    const res = await fetch(`/api/admin/issues/${encodeURIComponent(_editingIssueId)}/${endpoint}`, {
      method:  'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Promote failed');
    closeIssueModal();
    showToast(toastMsg);
    loadIssues(_currentIssueStatus);
  } catch (err) {
    document.getElementById('issueModalLoading').style.display = 'none';
    document.getElementById('issueModalActions').style.display = '';
    document.getElementById('issueModalError').style.display   = '';
    document.getElementById('issueModalErrorMsg').textContent  = err.message;
  }
}

function onIssueAssigneeChange() {
  const assignee = document.getElementById('issueAssignedTo').value;
  if (!assignee) return;
  const statusSel = document.getElementById('issueStatusSelect');
  if (statusSel && (statusSel.value === 'open' || statusSel.value === 'new')) {
    statusSel.value = 'in_progress';
    _toggleIssueResolution('in_progress');
  }
}

async function promoteIssueToDevItem()  { openPromoteModal('dev');  }
async function promoteIssueToTask()     { openPromoteModal('task'); }

async function promoteIssueToEpic() {
  if (!_editingIssueId) return;
  _closeIssActionsMenu();
  openPromoteEpicModal();
}

function openPromoteEpicModal() {
  const issue = _issuesCache.find(i => i.id === _editingIssueId);
  const defaultName = issue?.title || '';
  const nameEl = document.getElementById('promoteEpicName');
  if (nameEl) nameEl.value = defaultName;
  const errEl = document.getElementById('promoteEpicError');
  if (errEl) errEl.style.display = 'none';
  const submitBtn = document.getElementById('promoteEpicSubmitBtn');
  if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Promote'; }
  document.getElementById('promoteEpicModal').classList.add('open');
  setTimeout(() => nameEl?.focus(), 80);
}

function closePromoteEpicModal() {
  document.getElementById('promoteEpicModal').classList.remove('open');
}

async function submitPromoteEpic() {
  if (!_editingIssueId) return;
  const nameEl    = document.getElementById('promoteEpicName');
  const errEl     = document.getElementById('promoteEpicError');
  const submitBtn = document.getElementById('promoteEpicSubmitBtn');
  const epicName  = (nameEl?.value || '').trim();

  if (errEl) errEl.style.display = 'none';
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Promoting…'; }

  try {
    const res = await fetch(`/api/admin/issues/${encodeURIComponent(_editingIssueId)}/promote-epic`, {
      method:  'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ epic_name: epicName }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Promote failed');
    closePromoteEpicModal();
    closeIssueModal();
    showToast('Issue promoted to epic.');
    loadIssues(_currentIssueStatus);
  } catch (err) {
    if (errEl) { errEl.textContent = err.message; errEl.style.display = ''; }
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Promote'; }
  }
}

async function promoteIssueToDiscussion() {
  if (!_editingIssueId) return;
  _closeIssActionsMenu();
  await _ensureAllUsers();
  const issue = _issuesCache.find(i => i.id === _editingIssueId);
  const nameEl = document.getElementById('promoteDiscTitle');
  if (nameEl) nameEl.value = issue?.title || '';
  const errEl = document.getElementById('promoteDiscError');
  if (errEl) errEl.style.display = 'none';
  const submitBtn = document.getElementById('promoteDiscSubmitBtn');
  if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Promote'; }
  const preselect = issue?.assigned_to ? [issue.assigned_to] : [];
  _buildPromoteDiscParticipantsChecklist(preselect);
  document.getElementById('promoteDiscModal').classList.add('open');
  setTimeout(() => nameEl?.focus(), 80);
}

function closePromoteDiscModal() {
  document.getElementById('promoteDiscModal').classList.remove('open');
}

function _buildPromoteDiscParticipantsChecklist(selectedUsernames = []) {
  const dropdown = document.getElementById('promoteDiscParticipantsDropdown');
  if (!dropdown) return;
  const users = _usersCache || [];
  dropdown.innerHTML = users.length
    ? users.map(u => {
        const checked = selectedUsernames.includes(u.username);
        return `<label class="sys-multi-item${checked ? ' checked' : ''}">
          <input type="checkbox" value="${escHtml(u.username)}" ${checked ? 'checked' : ''}
                 onchange="this.closest('.sys-multi-item').classList.toggle('checked',this.checked);_updatePromoteDiscParticipantsLabel()">
          <span>${escHtml(_fullNameForUsername(u.username))}</span>
        </label>`;
      }).join('')
    : '<div class="sys-multi-empty">No users available.</div>';
  _updatePromoteDiscParticipantsLabel(selectedUsernames);
}

function _getSelectedPromoteDiscParticipants() {
  const dropdown = document.getElementById('promoteDiscParticipantsDropdown');
  if (!dropdown) return [];
  return Array.from(dropdown.querySelectorAll('input[type="checkbox"]:checked')).map(cb => cb.value);
}

function _updatePromoteDiscParticipantsLabel(usernames) {
  const label = document.getElementById('promoteDiscParticipantsLabel');
  if (!label) return;
  const selected = usernames !== undefined ? usernames : _getSelectedPromoteDiscParticipants();
  if (!selected.length) {
    label.textContent = '— None —';
    label.classList.add('is-placeholder');
    return;
  }
  label.textContent = selected.map(u => _fullNameForUsername(u)).join(', ');
  label.classList.remove('is-placeholder');
}

function togglePromoteDiscParticipantsDropdown() {
  document.getElementById('promoteDiscParticipantsDropdown')?.classList.toggle('open');
  document.getElementById('promoteDiscParticipantsWrap')?.classList.toggle('is-open');
}

async function submitPromoteDiscussion() {
  if (!_editingIssueId) return;
  const title       = (document.getElementById('promoteDiscTitle')?.value || '').trim();
  const errEl        = document.getElementById('promoteDiscError');
  const submitBtn     = document.getElementById('promoteDiscSubmitBtn');
  const participants = _getSelectedPromoteDiscParticipants();

  if (errEl) errEl.style.display = 'none';
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Promoting…'; }

  try {
    const res = await fetch(`/api/admin/issues/${encodeURIComponent(_editingIssueId)}/promote-discussion`, {
      method:  'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ title: title || undefined, participants }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Promote failed');
    closePromoteDiscModal();
    closeIssueModal();
    showToast('Issue promoted to discussion.');
    loadIssues(_currentIssueStatus);
  } catch (err) {
    if (errEl) { errEl.textContent = err.message; errEl.style.display = ''; }
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Promote'; }
  }
}

/* ── Promote to User Task Modal ── */
let _putDeptId       = null;
let _putDeptName     = '';
let _putUsername     = '';
let _putUserDispName = '';
let _putDeptOpen     = false;
let _putUserOpen     = false;
let _putDeptsCache   = null;
let _putUsersCache   = null;

async function promoteIssueToUserTask() {
  if (!_editingIssueId) return;
  _closeIssActionsMenu();

  // Reset selections
  _putDeptId       = null;
  _putDeptName     = '';
  _putUsername     = '';
  _putUserDispName = '';
  _setText('putDeptLabel', '— Any Department —');
  _setText('putUserLabel', '— Unassigned —');
  document.getElementById('putDeptDropdown')?.classList.remove('open');
  document.getElementById('putDeptWrap')?.classList.remove('open');
  document.getElementById('putUserDropdown')?.classList.remove('open');
  document.getElementById('putUserWrap')?.classList.remove('open');

  // Load data in background
  _ensurePutDataLoaded();

  document.getElementById('promoteUserTaskModal').classList.add('open');
}

function closePromoteUserTaskModal() {
  document.getElementById('promoteUserTaskModal').classList.remove('open');
  _closePutDeptDropdown();
  _closePutUserDropdown();
}

async function _ensurePutDataLoaded() {
  const deptPromise = _putDeptsCache
    ? Promise.resolve()
    : fetch('/api/admin/config/departments', { headers: authHeaders() })
        .then(r => r.ok ? r.json() : [])
        .then(d => { _putDeptsCache = d; })
        .catch(() => { _putDeptsCache = []; });

  const userPromise = _putUsersCache
    ? Promise.resolve()
    : fetch('/api/admin/users', { headers: authHeaders() })
        .then(r => r.ok ? r.json() : [])
        .then(d => { _putUsersCache = d; })
        .catch(() => { _putUsersCache = []; });

  await Promise.all([deptPromise, userPromise]);
}

/* -- Department dropdown -- */
function putDeptToggle() {
  _putDeptOpen ? _closePutDeptDropdown() : _openPutDeptDropdown();
}
async function _openPutDeptDropdown() {
  _closePutUserDropdown();
  await _ensurePutDataLoaded();
  _putDeptOpen = true;
  document.getElementById('putDeptWrap').classList.add('open');
  document.getElementById('putDeptDropdown').classList.add('open');
  const search = document.getElementById('putDeptSearch');
  if (search) { search.value = ''; }
  _buildPutDeptList('');
  setTimeout(() => document.getElementById('putDeptSearch')?.focus(), 30);
}
function _closePutDeptDropdown() {
  _putDeptOpen = false;
  document.getElementById('putDeptWrap')?.classList.remove('open');
  document.getElementById('putDeptDropdown')?.classList.remove('open');
}
function putDeptFilter(val) { _buildPutDeptList(val); }
function putDeptKeydown(e)  { if (e.key === 'Escape') _closePutDeptDropdown(); }

function _buildPutDeptList(q) {
  const list = document.getElementById('putDeptList');
  if (!list) return;
  const depts = (_putDeptsCache || []).filter(d => {
    if (!q) return true;
    return (d.department_name || '').toLowerCase().includes(q.toLowerCase());
  });
  const rows = [];
  rows.push(`<div class="put-sd-opt${!_putDeptId ? ' selected' : ''}" onclick="putDeptSelect(null,'')">
    <span class="put-sd-opt-name" style="color:var(--text-muted);">— Any Department —</span>
  </div>`);
  depts.forEach(d => {
    const sel = _putDeptId == d.department_id ? ' selected' : '';
    rows.push(`<div class="put-sd-opt${sel}" onclick="putDeptSelect(${d.department_id},${escHtml(JSON.stringify(d.department_name))})">
      <div>
        <div class="put-sd-opt-name">${escHtml(d.department_name)}</div>
        ${d.department_code ? `<div class="put-sd-opt-meta">${escHtml(d.department_code)}</div>` : ''}
      </div>
    </div>`);
  });
  list.innerHTML = rows.length > 1 ? rows.join('') : rows[0] + `<div class="put-sd-empty">No departments found</div>`;
}

function putDeptSelect(id, name) {
  _putDeptId   = id || null;
  _putDeptName = name || '';
  _setText('putDeptLabel', name || '— Any Department —');
  _closePutDeptDropdown();
  // Reset user selection when dept changes and rebuild user list
  _putUsername     = '';
  _putUserDispName = '';
  _setText('putUserLabel', '— Unassigned —');
  if (document.getElementById('putUserDropdown')?.classList.contains('open')) {
    _buildPutUserList(document.getElementById('putUserSearch')?.value || '');
  }
}

/* -- User dropdown -- */
function putUserToggle() {
  _putUserOpen ? _closePutUserDropdown() : _openPutUserDropdown();
}
async function _openPutUserDropdown() {
  _closePutDeptDropdown();
  await _ensurePutDataLoaded();
  _putUserOpen = true;
  document.getElementById('putUserWrap').classList.add('open');
  document.getElementById('putUserDropdown').classList.add('open');
  const search = document.getElementById('putUserSearch');
  if (search) { search.value = ''; }
  _buildPutUserList('');
  setTimeout(() => document.getElementById('putUserSearch')?.focus(), 30);
}
function _closePutUserDropdown() {
  _putUserOpen = false;
  document.getElementById('putUserWrap')?.classList.remove('open');
  document.getElementById('putUserDropdown')?.classList.remove('open');
}
function putUserFilter(val) { _buildPutUserList(val); }
function putUserKeydown(e)  { if (e.key === 'Escape') _closePutUserDropdown(); }

function _buildPutUserList(q) {
  const list = document.getElementById('putUserList');
  if (!list) return;
  let users = _putUsersCache || [];
  if (_putDeptName) {
    users = users.filter(u => (u.department || '').toLowerCase() === _putDeptName.toLowerCase());
  }
  if (q) {
    const lq = q.toLowerCase();
    users = users.filter(u => {
      const name = `${u.first_name || ''} ${u.last_name || ''}`.trim().toLowerCase();
      return name.includes(lq) || (u.username || '').toLowerCase().includes(lq);
    });
  }
  const rows = [];
  rows.push(`<div class="put-sd-opt${!_putUsername ? ' selected' : ''}" onclick="putUserSelect('','')">
    <span class="put-sd-opt-avatar put-sd-opt-avatar--empty">—</span>
    <span class="put-sd-opt-name" style="color:var(--text-muted);">— Unassigned —</span>
  </div>`);
  users.forEach(u => {
    const name     = u.display_name || `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.username;
    const initials = name.split(' ').filter(Boolean).map(w => w[0]).join('').slice(0, 2).toUpperCase();
    const sel      = _putUsername === u.username ? ' selected' : '';
    const avatar   = u.avatar_url
      ? `<span class="put-sd-opt-avatar"><img src="${escHtml(u.avatar_url)}" alt="" style="width:100%;height:100%;border-radius:50%;object-fit:cover;"></span>`
      : `<span class="put-sd-opt-avatar put-sd-opt-avatar--initials">${initials}</span>`;
    const meta = [u.position, u.department].filter(Boolean).join(' · ');
    rows.push(`<div class="put-sd-opt${sel}" onclick="putUserSelect(${escHtml(JSON.stringify(u.username))},${escHtml(JSON.stringify(name))})">
      ${avatar}
      <div>
        <div class="put-sd-opt-name">${escHtml(name)}</div>
        ${meta ? `<div class="put-sd-opt-meta">${escHtml(meta)}</div>` : ''}
      </div>
    </div>`);
  });
  list.innerHTML = rows.length > 1
    ? rows.join('')
    : rows[0] + `<div class="put-sd-empty">No users found${_putDeptName ? ' in this department' : ''}</div>`;
}

function putUserSelect(username, displayName) {
  _putUsername     = username || '';
  _putUserDispName = displayName || '';
  _setText('putUserLabel', displayName || '— Unassigned —');
  _closePutUserDropdown();
}

async function submitPromoteUserTask() {
  if (!_editingIssueId) return;
  document.getElementById('promoteUserTaskModal').classList.remove('open');
  document.getElementById('issueModalActions').style.display = 'none';
  document.getElementById('issueModalLoading').style.display = '';
  document.getElementById('issueModalError').style.display   = 'none';
  const body = {};
  if (_putUsername)  body.assigned_to     = _putUsername;
  if (_putDeptId)    body.department_id   = _putDeptId;
  if (_putDeptName)  body.department_name = _putDeptName;
  try {
    const res = await fetch(`/api/admin/issues/${encodeURIComponent(_editingIssueId)}/promote-user-task`, {
      method:  'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Promote failed');
    closeIssueModal();
    showToast('Issue promoted to user task.');
    loadIssues(_currentIssueStatus);
  } catch (err) {
    document.getElementById('issueModalLoading').style.display = 'none';
    document.getElementById('issueModalActions').style.display = '';
    document.getElementById('issueModalError').style.display   = '';
    document.getElementById('issueModalErrorMsg').textContent  = err.message;
    document.getElementById('promoteUserTaskModal').classList.add('open');
  }
}

/* ── Discussions ── */
async function loadDiscussions() {
  const wrap = document.getElementById('discussions-body');
  if (!wrap) return;
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading discussions…</span></div>';
  try {
    const res = await fetch('/api/discussions', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    _discussionsCache = await res.json();
    await _ensureAllUsers();
    _renderDiscussionsTable();
  } catch (err) {
    wrap.innerHTML = `<div class="admin-error">Failed to load discussions: ${escHtml(err.message)}</div>`;
  }
}

async function _fetchDiscussion(id) {
  try {
    const res = await fetch('/api/discussions', { headers: authHeaders() });
    if (!res.ok) return null;
    _discussionsCache = await res.json();
    return _discussionsCache.find(d => d.id === id) || null;
  } catch { return null; }
}

function _renderDiscussionsTable() {
  const wrap = document.getElementById('discussions-body');
  if (!wrap) return;
  const rows = _discussionsCache;
  if (!rows.length) {
    wrap.innerHTML = '<div class="admin-empty">No discussions yet.</div>';
    return;
  }
  wrap.innerHTML = `
    <table class="admin-table">
      <thead>
        <tr>
          <th>Code</th>
          <th>Title</th>
          <th>Status</th>
          <th>Scheduled</th>
          <th>Participants</th>
          <th>Department</th>
        </tr>
      </thead>
      <tbody>${rows.map(_discRowHtml).join('')}</tbody>
    </table>`;
}

function _discRowHtml(d) {
  const status = d.status || 'pending';
  const label  = status.charAt(0).toUpperCase() + status.slice(1);
  const count  = (d.participants || []).length;
  return `<tr class="iss-row-clickable" onclick="openDiscModal('${escHtml(d.id)}')">
    <td><code class="mono-val" style="font-size:11px;">${escHtml(d.discussion_code || '—')}</code></td>
    <td>${escHtml(d.title || '')}</td>
    <td><span class="disc-status-badge disc-status-${status}">${escHtml(label)}</span></td>
    <td>${d.scheduled_at ? fmtDateTime(d.scheduled_at) : '<span class="text-muted">—</span>'}</td>
    <td>${count || '<span class="text-muted">—</span>'}</td>
    <td>${d.department_name ? escHtml(d.department_name) : '<span class="text-muted">—</span>'}</td>
  </tr>`;
}

/* ── Discussion detail/new modal ── */
async function openDiscModal(id) {
  await _ensureAllUsers();
  await _ensureDiscDeptsLoaded();
  const d = id ? _discussionsCache.find(x => x.id === id) : null;
  _editingDiscId = d?.id ?? null;

  document.getElementById('discModalTitle').textContent = d ? 'Edit Discussion' : 'New Discussion';
  document.getElementById('discModalMeta').textContent = d
    ? `${d.discussion_code ? d.discussion_code + ' · ' : ''}Created by ${_fullNameForUsername(d.created_by)}`
    : 'Fill in the details below';
  document.getElementById('discTitle').value = d?.title ?? '';
  document.getElementById('discDesc').value  = d?.description ?? '';
  document.getElementById('discScheduledAt').value = d?.scheduled_at ? d.scheduled_at.slice(0, 16) : '';

  _buildDiscParticipantsChecklist(d?.participants || []);

  _discDeptId   = d?.department_id || null;
  _discDeptName = d?.department_name || '';
  _setText('discDeptLabel', _discDeptName || '— None —');

  const statusRow    = document.getElementById('discStatusRow');
  const schedGroup   = document.getElementById('discScheduleAtGroup');
  const promoteRow   = document.getElementById('discPromoteRow');
  const createRow    = document.getElementById('discCreateItemsRow');
  const commentsPane = document.getElementById('discCommentsPane');
  const deleteBtn    = document.getElementById('discDeleteBtn');
  const devItemsBtn  = document.getElementById('discCreateDevItemsBtn');

  if (d) {
    statusRow.style.display    = '';
    schedGroup.style.display   = 'none';
    promoteRow.style.display   = '';
    createRow.style.display    = '';
    commentsPane.style.display = '';
    deleteBtn.style.display    = '';
    _renderDiscStatusActions(d);
    _renderDiscPromoteButtons(d);
    _loadDiscComments(d.id);
  } else {
    statusRow.style.display    = 'none';
    schedGroup.style.display   = '';
    promoteRow.style.display   = 'none';
    createRow.style.display    = 'none';
    commentsPane.style.display = 'none';
    deleteBtn.style.display    = 'none';
  }
  if (devItemsBtn) devItemsBtn.style.display = loadSession()?.isDeveloper ? '' : 'none';
  closeDiscSchedulePanel();

  const errEl = document.getElementById('discFormError');
  if (errEl) errEl.style.display = 'none';

  document.getElementById('discDetailModal').classList.add('open');
  document.body.style.overflow = 'hidden';
  setTimeout(() => document.getElementById('discTitle')?.focus(), 60);
}

function closeDiscModal() {
  document.getElementById('discDetailModal').classList.remove('open');
  const anyOpen = document.querySelector('.modal-overlay.open:not(#discDetailModal)');
  if (!anyOpen) document.body.style.overflow = '';
  _editingDiscId = null;
  closeDiscParticipantsDropdown();
  _closeDiscDeptDropdown();
}

async function saveDiscussion() {
  const title     = (document.getElementById('discTitle')?.value || '').trim();
  const errEl     = document.getElementById('discFormError');
  const loadingEl = document.getElementById('discFormLoading');
  if (errEl) errEl.style.display = 'none';
  if (!title) {
    if (errEl) { errEl.style.display = ''; errEl.textContent = 'Title is required.'; }
    return;
  }
  const body = {
    title,
    description:     document.getElementById('discDesc')?.value.trim() || '',
    participants:     _getSelectedDiscParticipants(),
    department_name:  _discDeptName || '',
  };
  if (!_editingDiscId) {
    const scheduledAt = document.getElementById('discScheduledAt')?.value || '';
    if (scheduledAt) body.scheduled_at = new Date(scheduledAt).toISOString();
  }
  if (loadingEl) loadingEl.style.display = '';
  try {
    const res = await fetch(
      _editingDiscId ? `/api/discussions/${encodeURIComponent(_editingDiscId)}` : '/api/discussions',
      {
        method:  _editingDiscId ? 'PATCH' : 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body:    JSON.stringify(body),
      }
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Save failed');
    const wasNew = !_editingDiscId;
    closeDiscModal();
    showToast(wasNew ? 'Discussion created.' : 'Discussion updated.');
    loadDiscussions();
  } catch (err) {
    if (errEl) { errEl.style.display = ''; errEl.textContent = err.message; }
  } finally {
    if (loadingEl) loadingEl.style.display = 'none';
  }
}

async function deleteCurrentDiscussion() {
  if (!_editingDiscId) return;
  const id = _editingDiscId;
  const d  = _discussionsCache.find(x => x.id === id);
  if (!await showConfirm({
    title:       'Delete Discussion',
    message:     `Delete "${d?.title || 'this discussion'}"?`,
    detail:      'This cannot be undone.',
    confirmText: 'Delete',
    danger:      true,
  })) return;
  try {
    const res = await fetch(`/api/discussions/${encodeURIComponent(id)}`, { method: 'DELETE', headers: authHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed');
    closeDiscModal();
    _discussionsCache = _discussionsCache.filter(x => x.id !== id);
    _renderDiscussionsTable();
    showToast('Discussion deleted.');
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* -- Participants checklist (mirrors epic participants picker) -- */
function _buildDiscParticipantsChecklist(selectedUsernames = []) {
  const dropdown = document.getElementById('discParticipantsDropdown');
  if (!dropdown) return;
  const users = _usersCache || [];
  dropdown.innerHTML = users.length
    ? users.map(u => {
        const checked = selectedUsernames.includes(u.username);
        return `<label class="sys-multi-item${checked ? ' checked' : ''}">
          <input type="checkbox" value="${escHtml(u.username)}" ${checked ? 'checked' : ''}
                 onchange="this.closest('.sys-multi-item').classList.toggle('checked',this.checked);_updateDiscParticipantsLabel()">
          <span>${escHtml(_fullNameForUsername(u.username))}</span>
        </label>`;
      }).join('')
    : '<div class="sys-multi-empty">No users available.</div>';
  _updateDiscParticipantsLabel(selectedUsernames);
}

function _getSelectedDiscParticipants() {
  const dropdown = document.getElementById('discParticipantsDropdown');
  if (!dropdown) return [];
  return Array.from(dropdown.querySelectorAll('input[type="checkbox"]:checked')).map(cb => cb.value);
}

function _updateDiscParticipantsLabel(usernames) {
  const label = document.getElementById('discParticipantsLabel');
  if (!label) return;
  const selected = usernames !== undefined ? usernames : _getSelectedDiscParticipants();
  if (!selected.length) {
    label.textContent = '— None —';
    label.classList.add('is-placeholder');
    return;
  }
  label.textContent = selected.map(u => _fullNameForUsername(u)).join(', ');
  label.classList.remove('is-placeholder');
}

function toggleDiscParticipantsDropdown() {
  const dropdown = document.getElementById('discParticipantsDropdown');
  const wrap     = document.getElementById('discParticipantsWrap');
  if (!dropdown) return;
  const opening = !dropdown.classList.contains('open');
  dropdown.classList.toggle('open', opening);
  wrap?.classList.toggle('is-open', opening);
}

function closeDiscParticipantsDropdown() {
  document.getElementById('discParticipantsDropdown')?.classList.remove('open');
  document.getElementById('discParticipantsWrap')?.classList.remove('is-open');
}

/* -- Department dropdown (mirrors #promoteUserTaskModal's department picker) -- */
async function _ensureDiscDeptsLoaded() {
  if (_discDeptsCache) return;
  try {
    const res = await fetch('/api/admin/config/departments', { headers: authHeaders() });
    _discDeptsCache = res.ok ? await res.json() : [];
  } catch { _discDeptsCache = []; }
}

function discDeptToggle() {
  document.getElementById('discDeptDropdown')?.classList.contains('open')
    ? _closeDiscDeptDropdown() : _openDiscDeptDropdown();
}
async function _openDiscDeptDropdown() {
  await _ensureDiscDeptsLoaded();
  document.getElementById('discDeptWrap')?.classList.add('open');
  document.getElementById('discDeptDropdown')?.classList.add('open');
  const search = document.getElementById('discDeptSearch');
  if (search) search.value = '';
  _buildDiscDeptList('');
  setTimeout(() => document.getElementById('discDeptSearch')?.focus(), 30);
}
function _closeDiscDeptDropdown() {
  document.getElementById('discDeptWrap')?.classList.remove('open');
  document.getElementById('discDeptDropdown')?.classList.remove('open');
}
function discDeptFilter(val) { _buildDiscDeptList(val); }
function discDeptKeydown(e)  { if (e.key === 'Escape') _closeDiscDeptDropdown(); }

function _buildDiscDeptList(q) {
  const list = document.getElementById('discDeptList');
  if (!list) return;
  const depts = (_discDeptsCache || []).filter(d => !q || (d.department_name || '').toLowerCase().includes(q.toLowerCase()));
  const rows = [`<div class="put-sd-opt${!_discDeptId ? ' selected' : ''}" onclick="discDeptSelect(null,'')">
    <span class="put-sd-opt-name" style="color:var(--text-muted);">— None —</span>
  </div>`];
  depts.forEach(d => {
    const sel = _discDeptId == d.department_id ? ' selected' : '';
    rows.push(`<div class="put-sd-opt${sel}" onclick="discDeptSelect(${d.department_id},${escHtml(JSON.stringify(d.department_name))})">
      <div class="put-sd-opt-name">${escHtml(d.department_name)}</div>
    </div>`);
  });
  list.innerHTML = rows.length > 1 ? rows.join('') : rows[0] + `<div class="put-sd-empty">No departments found</div>`;
}

function discDeptSelect(id, name) {
  _discDeptId   = id || null;
  _discDeptName = name || '';
  _setText('discDeptLabel', name || '— None —');
  _closeDiscDeptDropdown();
}

/* -- Status badge + schedule/postpone/cancel/finish actions -- */
let _discScheduleMode = 'schedule';

function _renderDiscStatusActions(d) {
  const badge     = document.getElementById('discStatusBadge');
  const schedLbl  = document.getElementById('discScheduledLabel');
  const actions   = document.getElementById('discStatusActions');
  if (!badge || !actions) return;
  const status = d.status || 'pending';
  badge.textContent = status.charAt(0).toUpperCase() + status.slice(1);
  badge.className   = `disc-status-badge disc-status-${status}`;
  if (schedLbl) schedLbl.textContent = d.scheduled_at ? `Scheduled for ${fmtDateTime(d.scheduled_at)}` : '';

  let html = '';
  if (status === 'pending') {
    html += `<button type="button" class="disc-action-btn disc-action-btn--primary" onclick="toggleDiscSchedulePanel('schedule')">Schedule</button>`;
    html += `<button type="button" class="disc-action-btn disc-action-btn--danger" onclick="discCancel()">Cancel</button>`;
  } else if (status === 'scheduled') {
    html += `<button type="button" class="disc-action-btn disc-action-btn--primary" onclick="toggleDiscSchedulePanel('postpone')">Postpone</button>`;
    html += `<button type="button" class="disc-action-btn" onclick="discFinish()">Finish</button>`;
    html += `<button type="button" class="disc-action-btn disc-action-btn--danger" onclick="discCancel()">Cancel</button>`;
  }
  actions.innerHTML = html;
}

function toggleDiscSchedulePanel(mode) {
  _discScheduleMode = mode || _discScheduleMode;
  const panel = document.getElementById('discSchedulePanel');
  if (!panel) return;
  const willOpen = panel.style.display === 'none';
  panel.style.display = willOpen ? '' : 'none';
  if (willOpen) {
    const input = document.getElementById('discSchedulePanelInput');
    const d = _discussionsCache.find(x => x.id === _editingDiscId);
    if (input) input.value = d?.scheduled_at ? d.scheduled_at.slice(0, 16) : '';
  }
}
function closeDiscSchedulePanel() {
  const panel = document.getElementById('discSchedulePanel');
  if (panel) panel.style.display = 'none';
}

async function confirmDiscSchedule() {
  if (!_editingDiscId) return;
  const input = document.getElementById('discSchedulePanelInput');
  const raw = input?.value || '';
  if (!raw) return;
  const scheduled_at = new Date(raw).toISOString();
  const endpoint = _discScheduleMode === 'postpone' ? 'postpone' : 'schedule';
  try {
    const res = await fetch(`/api/discussions/${encodeURIComponent(_editingDiscId)}/${endpoint}`, {
      method:  'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ scheduled_at }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed');
    closeDiscSchedulePanel();
    _applyDiscUpdate(data);
    showToast(_discScheduleMode === 'postpone' ? 'Discussion postponed.' : 'Discussion scheduled.');
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

async function discCancel() {
  if (!_editingDiscId) return;
  try {
    const res = await fetch(`/api/discussions/${encodeURIComponent(_editingDiscId)}/cancel`, { method: 'POST', headers: authHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed');
    _applyDiscUpdate(data);
    showToast('Discussion cancelled.');
  } catch (err) { showToast(`Error: ${err.message}`); }
}

async function discFinish() {
  if (!_editingDiscId) return;
  try {
    const res = await fetch(`/api/discussions/${encodeURIComponent(_editingDiscId)}/finish`, { method: 'POST', headers: authHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed');
    _applyDiscUpdate(data);
    showToast('Discussion marked as finished.');
  } catch (err) { showToast(`Error: ${err.message}`); }
}

function _applyDiscUpdate(updated) {
  if (!updated || !updated.id) return;
  const idx = _discussionsCache.findIndex(d => d.id === updated.id);
  if (idx >= 0) _discussionsCache[idx] = updated; else _discussionsCache.unshift(updated);
  if (_editingDiscId === updated.id) {
    _renderDiscStatusActions(updated);
    _renderDiscPromoteButtons(updated);
    const schedGroup = document.getElementById('discScheduleAtGroup');
    if (schedGroup) schedGroup.style.display = 'none';
    _loadDiscComments(updated.id);
  }
  _renderDiscussionsTable();
}

/* -- Promote to Epic / Dev Item / Task -- */
function _renderDiscPromoteButtons(d) {
  [
    ['discPromoteEpicBtn', 'promoted_epic_id',     'Promote to Epic'],
    ['discPromoteDevBtn',  'promoted_dev_item_id',  'Promote to Dev Item'],
    ['discPromoteTaskBtn', 'promoted_task_id',      'Promote to Task'],
  ].forEach(([id, field, label]) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    const promoted = !!d[field];
    btn.disabled = promoted;
    btn.textContent = promoted ? 'Already promoted' : label;
  });
}

async function _discPromote(endpoint, toastMsg) {
  if (!_editingDiscId) return;
  try {
    const res = await fetch(`/api/discussions/${encodeURIComponent(_editingDiscId)}/${endpoint}`, {
      method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed');
    showToast(toastMsg);
    const fresh = await _fetchDiscussion(_editingDiscId);
    if (fresh) _applyDiscUpdate(fresh);
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}
async function discPromoteEpic()    { await _discPromote('promote-epic', 'Promoted to epic.'); }
async function discPromoteDevItem() { await _discPromote('promote-dev-item', 'Promoted to dev item.'); }
async function discPromoteTask()    { await _discPromote('promote-task', 'Promoted to task.'); }

/* -- Create dev item / task per participant -- */
function openDiscCreateItemsModal(mode) {
  if (!_editingDiscId) return;
  _discCreateItemsMode = mode;
  const d = _discussionsCache.find(x => x.id === _editingDiscId);
  const participants = d?.participants || [];
  document.getElementById('discCreateItemsTitle').textContent =
    mode === 'dev' ? 'Create Dev Item per Participant' : 'Create Task per Participant';
  const list = document.getElementById('discCreateItemsList');
  list.innerHTML = participants.length
    ? participants.map(u => `<label class="sys-multi-item checked">
        <input type="checkbox" value="${escHtml(u)}" checked onchange="this.closest('.sys-multi-item').classList.toggle('checked',this.checked)">
        <span>${escHtml(_fullNameForUsername(u))}</span>
      </label>`).join('')
    : '<div class="sys-multi-empty">This discussion has no participants.</div>';
  document.getElementById('discCreateItemsModal').classList.add('open');
}
function closeDiscCreateItemsModal() {
  document.getElementById('discCreateItemsModal').classList.remove('open');
}
async function submitDiscCreateItems() {
  if (!_editingDiscId || !_discCreateItemsMode) return;
  const usernames = Array.from(document.querySelectorAll('#discCreateItemsList input[type="checkbox"]:checked')).map(cb => cb.value);
  if (!usernames.length) { showToast('Select at least one participant.'); return; }
  const endpoint = _discCreateItemsMode === 'dev' ? 'create-dev-items' : 'create-tasks';
  try {
    const res = await fetch(`/api/discussions/${encodeURIComponent(_editingDiscId)}/${endpoint}`, {
      method:  'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ usernames }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed');
    closeDiscCreateItemsModal();
    showToast(`Created ${(data.created || []).length} item(s).`);
    const fresh = await _fetchDiscussion(_editingDiscId);
    if (fresh) _applyDiscUpdate(fresh);
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* -- Comments (mirrors _renderEpicComments, simplified to a single kind) -- */
async function _loadDiscComments(id) {
  const list = document.getElementById('discCommentsList');
  if (!list) return;
  list.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const res = await fetch(`/api/discussions/${encodeURIComponent(id)}/comments`, { headers: authHeaders() });
    if (!res.ok) throw new Error('Failed');
    _discComments = await res.json();
    _renderDiscComments();
  } catch {
    list.innerHTML = '<div class="epic-comments-empty">Failed to load comments.</div>';
  }
}

function _renderDiscComments() {
  const list    = document.getElementById('discCommentsList');
  const countEl = document.getElementById('discCommentCount');
  if (!list) return;
  if (countEl) countEl.textContent = _discComments.length || '';
  if (!_discComments.length) {
    list.innerHTML = '<div class="epic-comments-empty">No comments yet. Start the discussion below.</div>';
    return;
  }
  list.innerHTML = _discComments.map(c => {
    const name = _fullNameForUsername(c.username);
    const init = (name.charAt(0) || '?').toUpperCase();
    const u    = (_usersCache || []).find(x => x.username === c.username);
    const avatar = u?.avatar_url
      ? `<img src="${escHtml(u.avatar_url)}" alt="${escHtml(init)}">`
      : escHtml(init);
    return `<div class="epic-comment-entry">
      <div class="epic-comment-avatar">${avatar}</div>
      <div class="epic-comment-body">
        <div class="epic-comment-meta">
          <span class="epic-comment-author">${escHtml(name)}</span>
          <span class="epic-comment-time">${fmtDateTime(c.created_at)}</span>
        </div>
        <div class="epic-comment-text">${renderCommentPreview(c.comment)}</div>
      </div>
    </div>`;
  }).join('');
  list.scrollTop = list.scrollHeight;
}

async function postDiscComment() {
  if (!_editingDiscId) return;
  const input   = document.getElementById('discCommentInput');
  const errEl   = document.getElementById('discCommentError');
  const errMsg  = document.getElementById('discCommentErrorMsg');
  const comment = (input?.value || '').trim();
  if (errEl) errEl.style.display = 'none';
  if (!comment) {
    if (errEl) { errEl.style.display = ''; errMsg.textContent = 'Comment cannot be empty.'; }
    return;
  }
  const btn = document.getElementById('discCommentSubmitBtn');
  setBtnLoading(btn, true, 'Posting…');
  try {
    const res = await fetch(`/api/discussions/${encodeURIComponent(_editingDiscId)}/comments`, {
      method:  'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ comment }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed');
    if (input) input.value = '';
    await _loadDiscComments(_editingDiscId);
  } catch (err) {
    if (errEl) { errEl.style.display = ''; errMsg.textContent = err.message; }
  } finally {
    setBtnLoading(btn, false);
  }
}

/* ── Common Issues ── */
/* ── Issue Link / Duplicate Modal ── */
let _linkTab           = 'issue';
let _linkSelectedId    = null;
let _linkSelectedLabel = '';
let _linkIssuesCache   = null;  // all issues for searching
let _linkTasksCache    = null;
let _linkDevCache      = null;
let _linkSearchTimers  = {};

function openIssueLinkModal() {
  _closeIssActionsMenu();
  _linkTab           = 'issue';
  _linkSelectedId    = null;
  _linkSelectedLabel = '';
  // Reset UI
  document.querySelectorAll('.iss-link-tab').forEach(b =>
    b.classList.toggle('active', b.dataset.ltab === 'issue')
  );
  document.querySelectorAll('.iss-link-tab-panel').forEach(p => p.style.display = 'none');
  document.getElementById('issueLinkTabIssue').style.display = '';
  document.getElementById('issueLinkIsDuplicate').checked    = false;
  document.getElementById('issueLinkDevIsDuplicate').checked = false;
  document.getElementById('issueLinkIssueSearch').value   = '';
  document.getElementById('issueLinkTaskSearch').value    = '';
  document.getElementById('issueLinkDevSearch').value     = '';
  _issueLinkClearResults();
  _issueLinkUpdateSelected();
  _issueLinkUpdateConfirmBtn();
  document.getElementById('issueLinkLoading').style.display = 'none';
  document.getElementById('issueLinkError').style.display   = 'none';
  document.getElementById('issueLinkModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeIssueLinkModal() {
  document.getElementById('issueLinkModal').classList.remove('open');
  // don't restore overflow — issue modal is still open behind it
}

function overlayCloseIssueLink(e) {
  if (e.target === document.getElementById('issueLinkModal')) closeIssueLinkModal();
}

function setIssueLinkTab(tab) {
  _linkTab        = tab;
  _linkSelectedId = null;
  document.querySelectorAll('.iss-link-tab').forEach(b =>
    b.classList.toggle('active', b.dataset.ltab === tab)
  );
  document.querySelectorAll('.iss-link-tab-panel').forEach(p => p.style.display = 'none');
  document.getElementById(`issueLinkTab${tab === 'issue' ? 'Issue' : tab === 'task' ? 'Task' : 'Dev'}`).style.display = '';
  _issueLinkUpdateSelected();
  _issueLinkUpdateConfirmBtn();
}

function issueLinkDupChange() {
  _issueLinkUpdateConfirmBtn();
}

function _issueLinkClearResults() {
  ['issueLinkIssueResults', 'issueLinkTaskResults', 'issueLinkDevResults'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = '<div class="iss-link-hint">Type to search…</div>';
  });
}

function _issueLinkUpdateSelected() {
  const el    = document.getElementById('issueLinkSelected');
  const label = document.getElementById('issueLinkSelectedLabel');
  if (_linkSelectedId) {
    el.style.display   = '';
    label.textContent  = _linkSelectedLabel;
  } else {
    el.style.display   = 'none';
  }
}

function _issueLinkUpdateConfirmBtn() {
  const btn      = document.getElementById('issueLinkConfirmBtn');
  const labelEl  = document.getElementById('issueLinkConfirmLabel');
  const isIssueTab = _linkTab === 'issue';
  const isDevTab   = _linkTab === 'dev_item';
  const isDup      = isIssueTab
    ? document.getElementById('issueLinkIsDuplicate')?.checked
    : isDevTab
      ? document.getElementById('issueLinkDevIsDuplicate')?.checked
      : false;
  const enabled  = !!_linkSelectedId;
  btn.disabled   = !enabled;
  if (isDup && (isIssueTab || isDevTab)) {
    labelEl.textContent = isIssueTab ? 'Mark Duplicate & Resolve' : 'Mark Duplicate & Track';
    btn.classList.add('btn-modal-danger');
  } else {
    labelEl.textContent = 'Link';
    btn.classList.remove('btn-modal-danger');
  }
}

function issueLinkDeselect() {
  _linkSelectedId    = null;
  _linkSelectedLabel = '';
  _issueLinkUpdateSelected();
  _issueLinkUpdateConfirmBtn();
}

function issueLinkSearch(tab, q) {
  clearTimeout(_linkSearchTimers[tab]);
  _linkSearchTimers[tab] = setTimeout(() => _doIssueLinkSearch(tab, q.trim()), 280);
}

async function _doIssueLinkSearch(tab, q) {
  const resultsId = tab === 'issue' ? 'issueLinkIssueResults'
    : tab === 'task' ? 'issueLinkTaskResults' : 'issueLinkDevResults';
  const wrap = document.getElementById(resultsId);
  if (!wrap) return;

  if (!q) {
    wrap.innerHTML = '<div class="iss-link-hint">Type to search…</div>';
    return;
  }

  wrap.innerHTML = '<div class="iss-link-hint"><div class="spinner" style="width:14px;height:14px;margin-right:6px;display:inline-block;vertical-align:middle"></div>Searching…</div>';

  try {
    let items = [];
    if (tab === 'issue') {
      // exclude the currently-editing issue
      const res = await fetch(`/api/admin/issues/search?q=${encodeURIComponent(q)}`, { headers: authHeaders() });
      const all = res.ok ? await res.json() : [];
      // Exclude this issue itself and any already-linked issues
      const editingIssue    = _issuesCache.find(i => i.id === _editingIssueId);
      const alreadyLinked   = new Set([
        ...(editingIssue?.linked_issue_ids || []),
        ...(editingIssue?.linked_issue_id ? [editingIssue.linked_issue_id] : []),
      ]);
      items = all.filter(i => i.id !== _editingIssueId && !alreadyLinked.has(i.id));
    } else if (tab === 'task') {
      if (!_linkTasksCache) {
        const res = await fetch('/api/tasks', { headers: authHeaders() });
        _linkTasksCache = res.ok ? await res.json() : [];
      }
      const ql = q.toLowerCase();
      items = _linkTasksCache.filter(t =>
        (t.task_name || '').toLowerCase().includes(ql) ||
        (t.description || '').toLowerCase().includes(ql)
      ).slice(0, 20);
    } else {
      if (!_linkDevCache) {
        const res = await fetch('/api/dev/items', { headers: authHeaders() });
        _linkDevCache = res.ok ? await res.json() : [];
      }
      const ql = q.toLowerCase();
      items = _linkDevCache.filter(d =>
        (d.title || '').toLowerCase().includes(ql) ||
        (d.description || '').toLowerCase().includes(ql)
      ).slice(0, 20);
    }

    if (!items.length) {
      wrap.innerHTML = '<div class="iss-link-hint">No results found.</div>';
      return;
    }

    wrap.innerHTML = items.map(item => {
      let id, primary, secondary, statusText;
      if (tab === 'issue') {
        const _ld  = _stripHtml(item.description || '');
        id         = item.id;
        primary    = escHtml(item.ticket_number ? `#${item.ticket_number}` : item.id.slice(0, 8));
        secondary  = escHtml(item.title || (_ld.length > 80 ? _ld.slice(0, 80) + '…' : _ld));
        statusText = `<span class="iss-link-status iss-link-status--${(item.status||'').replace('_','-')}">${escHtml(item.status || '')}</span>`;
      } else if (tab === 'task') {
        const _ld  = _stripHtml(item.description || '');
        id         = item.id;
        primary    = escHtml(item.task_name || 'Untitled');
        secondary  = _ld ? escHtml(_ld.length > 80 ? _ld.slice(0, 80) + '…' : _ld) : '';
        statusText = `<span class="iss-link-status">${escHtml(item.status || '')}</span>`;
      } else {
        const _ld  = _stripHtml(item.description || '');
        id         = item.id;
        primary    = escHtml(item.title || 'Untitled');
        secondary  = _ld ? escHtml(_ld.length > 80 ? _ld.slice(0, 80) + '…' : _ld) : '';
        statusText = `<span class="iss-link-status">${escHtml(item.status || '')}</span>`;
      }
      const isSelected = id === _linkSelectedId;
      return `<div class="iss-link-item${isSelected ? ' selected' : ''}" onclick='_selectLinkItem(${JSON.stringify(id)}, ${JSON.stringify(primary + (secondary ? ' — ' + (item.title || item.task_name || _descPreview(item.description, 60)) : ''))})'>
        <div class="iss-link-item-primary">${primary} ${statusText}</div>
        ${secondary ? `<div class="iss-link-item-secondary">${secondary}</div>` : ''}
      </div>`;
    }).join('');

  } catch (err) {
    wrap.innerHTML = `<div class="iss-link-hint">Search failed: ${escHtml(err.message)}</div>`;
  }
}

function _selectLinkItem(id, label) {
  _linkSelectedId    = id;
  _linkSelectedLabel = label;
  // Mark selected in results
  document.querySelectorAll('.iss-link-item').forEach(el => {
    el.classList.toggle('selected', el.getAttribute('onclick').includes(JSON.stringify(id)));
  });
  _issueLinkUpdateSelected();
  _issueLinkUpdateConfirmBtn();
}

async function confirmIssueLink() {
  if (!_linkSelectedId || !_editingIssueId) return;
  const isIssueTab = _linkTab === 'issue';
  const isDevTab   = _linkTab === 'dev_item';
  const isDup      = isIssueTab
    ? document.getElementById('issueLinkIsDuplicate').checked
    : isDevTab
      ? document.getElementById('issueLinkDevIsDuplicate').checked
      : false;
  const loadEl  = document.getElementById('issueLinkLoading');
  const errEl   = document.getElementById('issueLinkError');
  const actEl   = document.getElementById('issueLinkConfirmBtn');
  loadEl.style.display = '';
  errEl.style.display  = 'none';
  actEl.disabled       = true;
  try {
    const res = await fetch(`/api/admin/issues/${encodeURIComponent(_editingIssueId)}/link`, {
      method:  'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ link_type: _linkTab, target_id: _linkSelectedId, is_duplicate: isDup }),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Link failed');
    closeIssueLinkModal();
    showToast(
      isDup && isIssueTab ? 'Marked as duplicate and resolved.' :
      isDup && isDevTab   ? 'Marked as duplicate — status will follow the dev item.' :
      'Issue linked.'
    );
    // Reload issues and re-open modal with fresh data
    await loadIssues(_currentIssueStatus);
    setTimeout(() => openIssueModal(_editingIssueId), 0);
  } catch (err) {
    loadEl.style.display = 'none';
    actEl.disabled       = false;
    errEl.style.display  = '';
    document.getElementById('issueLinkErrorMsg').textContent = err.message;
  }
}

let _ciData      = null;   // { by_system: [...], by_category: [...] }
let _ciGroupBy   = 'system';
let _ciSearch    = '';
let _ciExpanded  = new Set();
let _ciShowCharts = true;
let _ciMetric     = 'volume'; // 'volume' | 'open_age' | 'res_time'
let _ciFilter     = 'all';    // 'all' | 'dev_item' | 'task' | 'quick' | 'duplicate'
let _ciKeywordOpen = new Set(); // `${group}::${keyword}` — expanded keyword-cluster panels

async function loadCommonIssues(force = false) {
  if (_ciData && !force) { _renderCommonIssues(); return; }
  document.getElementById('ci-body').innerHTML =
    '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const res = await fetch('/api/admin/common-issues', { headers: authHeaders() });
    if (!res.ok) throw new Error((await res.json()).error || 'Failed');
    _ciData = await res.json();
    _ciExpanded.clear();
    _renderCommonIssues();
  } catch (err) {
    document.getElementById('ci-body').innerHTML =
      `<div class="admin-empty">Failed to load: ${escHtml(err.message)}</div>`;
  }
}

function ciSetGroupBy(mode) {
  _ciGroupBy = mode;
  _ciExpanded.clear();
  _ciKeywordOpen.clear();
  document.getElementById('ciToggleSystem').classList.toggle('active', mode === 'system');
  document.getElementById('ciToggleCategory').classList.toggle('active', mode === 'category');
  _renderCommonIssues();
}

function ciToggleKeyword(group, keyword) {
  const key = `${group}::${keyword}`;
  if (_ciKeywordOpen.has(key)) _ciKeywordOpen.delete(key);
  else _ciKeywordOpen.add(key);
  _renderCommonIssues();
}

function _renderCiKeywordClusters(g) {
  const clusters = g.keyword_clusters || [];
  if (!clusters.length) return '';

  const pills = clusters.map(c => {
    const open = _ciKeywordOpen.has(`${g.group}::${c.keyword}`);
    return `<button type="button" class="ci-kw-pill${open ? ' active' : ''}" onclick='ciToggleKeyword(${JSON.stringify(g.group)},${JSON.stringify(c.keyword)})'>
      ${escHtml(c.keyword)}<span class="ci-kw-count">${c.count}</span>
    </button>`;
  }).join('');

  const panels = clusters
    .filter(c => _ciKeywordOpen.has(`${g.group}::${c.keyword}`))
    .map(c => `
      <div class="ci-kw-issues">
        <div class="ci-kw-issues-label">Issues matching "${escHtml(c.keyword)}"</div>
        ${c.issues.map(it => {
          const st = (it.status || '').replace('_', '-');
          return `<div class="ci-kw-issue-row">
            <span class="ci-res-ticket">${escHtml(it.ticket_number || '—')}</span>
            <span class="ci-kw-issue-title">${escHtml(it.title || '(untitled)')}</span>
            <span class="linked-status-badge linked-status-${escHtml(st)}">${escHtml((it.status || '').replace('_',' '))}</span>
          </div>`;
        }).join('')}
      </div>`)
    .join('');

  return `<div class="ci-kw-section">
    <div class="ci-kw-label">Common Keywords <span class="ci-kw-hint">— recurring terms across this group's issues</span></div>
    <div class="ci-kw-pills">${pills}</div>
    ${panels}
  </div>`;
}

function ciSetFilter(f) {
  _ciFilter = f;
  _ciExpanded.clear();
  document.querySelectorAll('.ci-filter-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.filter === f)
  );
  _renderCommonIssues();
}

function ciToggleCharts() {
  _ciShowCharts = !_ciShowCharts;
  const el  = document.getElementById('ci-analytics');
  const btn = document.getElementById('ciAnalyticsBtn');
  if (el)  el.hidden = !_ciShowCharts;
  if (btn) btn.classList.toggle('active', _ciShowCharts);
  if (_ciShowCharts) _renderCiCharts();
}

function ciSetMetric(m) {
  _ciMetric = m;
  document.querySelectorAll('.ci-metric-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.metric === m)
  );
  _ciDrawBars((_ciGroupBy === 'system' ? _ciData?.by_system : _ciData?.by_category) || []);
}

function _renderCiCharts() {
  if (!_ciData || !_ciShowCharts) return;
  const groups   = (_ciGroupBy === 'system' ? _ciData.by_system : _ciData.by_category) || [];
  const gs       = _ciData.global_stats || {};
  const total    = gs.total    ?? groups.reduce((s, g) => s + g.total,    0);
  const resolved = gs.resolved ?? groups.reduce((s, g) => s + g.resolved, 0);
  const open     = gs.open     ?? groups.reduce((s, g) => s + g.open,     0);

  // Extended stat chips
  const devCount   = gs.via_dev_item   ?? 0;
  const taskCount  = gs.via_task       ?? 0;
  const quickCount = gs.quick_resolved ?? 0;
  const dupCount   = gs.duplicates     ?? 0;
  const avgAge = gs.avg_open_age_days != null
    ? `<span class="ci-stat ci-stat--age"><span class="ci-stat-num">${gs.avg_open_age_days}</span> avg open days</span>`
    : '';
  const avgRes = gs.avg_resolution_days != null
    ? `<span class="ci-stat ci-stat--res"><span class="ci-stat-num">${gs.avg_resolution_days}</span> avg res. days</span>`
    : '';
  const fastRes = gs.min_resolution_days != null
    ? `<span class="ci-stat ci-stat--fast"><span class="ci-stat-num">${gs.min_resolution_days}</span> fastest res.</span>`
    : '';
  document.getElementById('ciStats').innerHTML =
    `<span class="ci-stat"><span class="ci-stat-num">${total}</span> total</span>` +
    `<span class="ci-stat ci-stat--resolved"><span class="ci-stat-num">${resolved}</span> resolved</span>` +
    `<span class="ci-stat ci-stat--open"><span class="ci-stat-num">${open}</span> open</span>` +
    `<span class="ci-stat ci-stat-sep"></span>` +
    `<span class="ci-stat ci-stat--dev" title="Resolved by creating a dev item"><span class="ci-stat-num">${devCount}</span> via dev item</span>` +
    `<span class="ci-stat ci-stat--task" title="Resolved by creating a task"><span class="ci-stat-num">${taskCount}</span> via task</span>` +
    `<span class="ci-stat ci-stat--quick" title="Resolved immediately without a dev item or task"><span class="ci-stat-num">${quickCount}</span> quick fix</span>` +
    `<span class="ci-stat ci-stat--dup" title="Marked as duplicate"><span class="ci-stat-num">${dupCount}</span> duplicate</span>` +
    avgAge + avgRes + fastRes;

  _ciDrawRing(resolved, open, total);
  _ciDrawBars(groups);
}

function _ciDrawRing(resolved, open, total) {
  const svg      = document.getElementById('ciRingChart');
  const pctEl    = document.getElementById('ciRingPct');
  const legendEl = document.getElementById('ciRingLegend');
  if (!svg || !pctEl || !legendEl) return;

  const R    = 62, cx = 80, cy = 80, sw = 15;
  const circ = 2 * Math.PI * R;
  const resPct  = total > 0 ? resolved / total : 0;
  const openPct = total > 0 ? open / total : 0;
  const resArc  = circ * resPct;
  const openArc = circ * openPct;
  const startOff = circ * 0.25; // 12 o'clock

  svg.innerHTML = `
    <circle cx="${cx}" cy="${cy}" r="${R}" fill="none"
      stroke="rgba(255,255,255,0.05)" stroke-width="${sw}"/>
    <circle cx="${cx}" cy="${cy}" r="${R}" fill="none"
      stroke="rgba(212,150,50,0.28)" stroke-width="${sw}"
      stroke-dasharray="0 ${circ}"
      stroke-dashoffset="${startOff}"
      stroke-linecap="round"
      class="ci-ring-arc" id="ciOpenArc"/>
    <circle cx="${cx}" cy="${cy}" r="${R}" fill="none"
      stroke="#C4972A" stroke-width="${sw}"
      stroke-dasharray="0 ${circ}"
      stroke-dashoffset="${startOff}"
      stroke-linecap="round"
      class="ci-ring-arc" id="ciResArc"/>`;

  pctEl.textContent = total > 0 ? Math.round(resPct * 100) + '%' : '—';

  legendEl.innerHTML = `
    <div class="ci-legend-row">
      <div class="ci-legend-dot" style="background:#C4972A"></div>
      <span>Resolved</span><span class="ci-legend-val">${resolved}</span>
    </div>
    <div class="ci-legend-row">
      <div class="ci-legend-dot" style="background:rgba(212,150,50,0.4)"></div>
      <span>Open</span><span class="ci-legend-val">${open}</span>
    </div>
    <div class="ci-legend-row">
      <div class="ci-legend-dot" style="background:rgba(255,255,255,0.07);outline:1px solid rgba(255,255,255,0.12)"></div>
      <span>Total</span><span class="ci-legend-val">${total}</span>
    </div>`;

  // Animate arcs after paint
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const resEl  = document.getElementById('ciResArc');
    const openEl = document.getElementById('ciOpenArc');
    if (resEl)  resEl.setAttribute('stroke-dasharray',  `${resArc} ${circ - resArc}`);
    if (openEl && open > 0) {
      openEl.setAttribute('stroke-dasharray',  `${openArc} ${circ - openArc}`);
      openEl.setAttribute('stroke-dashoffset', startOff - resArc);
    }
  }));
}

function _ciAvg(arr) {
  const vals = (arr || []).filter(v => v != null);
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

function _ciDrawBars(groups) {
  const wrap     = document.getElementById('ciBarsChart');
  const subLabel = document.getElementById('ciBarsSubLabel');
  if (!wrap) return;

  // Sort by the active metric so highest-value groups appear first
  let sorted;
  if (_ciMetric === 'open_age') {
    sorted = [...groups]
      .map(g => ({ ...g, _val: _ciAvg(g.open_ages_days) }))
      .filter(g => g._val != null)
      .sort((a, b) => b._val - a._val)
      .slice(0, 10);
  } else if (_ciMetric === 'res_time') {
    sorted = [...groups]
      .map(g => ({ ...g, _val: _ciAvg(g.resolutions.map(r => r.resolution_days)) }))
      .filter(g => g._val != null)
      .sort((a, b) => b._val - a._val)
      .slice(0, 10);
  } else {
    sorted = groups.slice(0, 10).map(g => ({ ...g, _val: g.total }));
  }

  if (subLabel) {
    const total = groups.length;
    const shown = sorted.length;
    const metricLabel = _ciMetric === 'open_age' ? 'with open issues'
      : _ciMetric === 'res_time' ? 'with resolution data' : '';
    subLabel.textContent = shown < total
      ? `top ${shown} of ${total}${metricLabel ? ' · ' + metricLabel : ''}`
      : `${total} group${total !== 1 ? 's' : ''}${metricLabel ? ' · ' + metricLabel : ''}`;
  }

  if (!sorted.length) {
    const msg = _ciMetric === 'open_age' ? 'No open issues to show aging data.'
      : _ciMetric === 'res_time' ? 'No resolved issues with timing data.'
      : 'No data.';
    wrap.innerHTML = `<div style="color:var(--text-muted);font-size:12px;padding:12px 0">${msg}</div>`;
    return;
  }

  const maxVal = Math.max(...sorted.map(g => g._val), 0.1);

  if (_ciMetric === 'volume') {
    wrap.innerHTML = sorted.map(g => {
      const totalW = (g.total / maxVal) * 100;
      const resW   = g.total > 0 ? (g.resolved / g.total) * totalW : 0;
      const resPct = g.total > 0 ? Math.round((g.resolved / g.total) * 100) : 0;
      const label  = escHtml(g.group.length > 22 ? g.group.slice(0, 20) + '…' : g.group);
      return `
        <div class="ci-bar-row">
          <div class="ci-bar-label" title="${escHtml(g.group)}">${label}</div>
          <div class="ci-bar-track">
            <div class="ci-bar-total" style="width:${totalW}%"></div>
            <div class="ci-bar-res" data-w="${resW}%" style="width:0%">
              ${resPct > 0 ? `<span class="ci-bar-pct">${resPct}%</span>` : ''}
            </div>
          </div>
          <div class="ci-bar-num">${g.total}</div>
        </div>`;
    }).join('');

  } else if (_ciMetric === 'open_age') {
    wrap.innerHTML = sorted.map(g => {
      const val    = g._val;
      const w      = (val / maxVal) * 100;
      const label  = escHtml(g.group.length > 22 ? g.group.slice(0, 20) + '…' : g.group);
      // Color: green <7d, amber 7–30d, red >30d
      const color  = val < 7 ? '#52A870' : val < 30 ? '#D49632' : '#D85858';
      const dispVal = val < 1 ? '<1' : Math.round(val);
      return `
        <div class="ci-bar-row">
          <div class="ci-bar-label" title="${escHtml(g.group)}">${label}</div>
          <div class="ci-bar-track">
            <div class="ci-bar-res ci-bar-age" data-w="${w}%" data-color="${color}" style="width:0%;background:${color}">
              <span class="ci-bar-pct">${dispVal}d</span>
            </div>
          </div>
          <div class="ci-bar-num ci-bar-num--days">${dispVal}<span class="ci-bar-unit">d</span></div>
        </div>`;
    }).join('');

  } else { // res_time
    wrap.innerHTML = sorted.map(g => {
      const val    = g._val;
      const w      = (val / maxVal) * 100;
      const label  = escHtml(g.group.length > 22 ? g.group.slice(0, 20) + '…' : g.group);
      const color  = val < 1 ? '#52A870' : val < 7 ? '#C4972A' : '#D85858';
      const dispVal = val < 1 ? '<1' : Math.round(val);
      const count  = g.resolutions.length;
      return `
        <div class="ci-bar-row">
          <div class="ci-bar-label" title="${escHtml(g.group)}">${label}</div>
          <div class="ci-bar-track">
            <div class="ci-bar-res ci-bar-restime" data-w="${w}%" data-color="${color}" style="width:0%;background:${color}">
              <span class="ci-bar-pct">${dispVal}d</span>
            </div>
          </div>
          <div class="ci-bar-num ci-bar-num--days">${dispVal}<span class="ci-bar-unit">d</span>
            <span class="ci-bar-count-sub">${count} res.</span>
          </div>
        </div>`;
    }).join('');
  }

  requestAnimationFrame(() => {
    wrap.querySelectorAll('[data-w]').forEach(el => { el.style.width = el.dataset.w; });
  });
}

function ciSearch(q) {
  _ciSearch = q.trim().toLowerCase();
  document.getElementById('ciSearchClear').style.display = q ? '' : 'none';
  _renderCommonIssues();
}

function ciClearSearch() {
  document.getElementById('ciSearchInput').value = '';
  ciSearch('');
}

function ciToggleGroup(groupKey) {
  if (_ciExpanded.has(groupKey)) _ciExpanded.delete(groupKey);
  else _ciExpanded.add(groupKey);
  _renderCommonIssues();
}

function _renderCommonIssues() {
  if (!_ciData) return;
  let groups = (_ciGroupBy === 'system' ? _ciData.by_system : _ciData.by_category) || [];

  // Apply search filter on group names
  if (_ciSearch) groups = groups.filter(g => g.group.toLowerCase().includes(_ciSearch));

  // Apply resolution type filter — narrows the resolutions shown per group
  let displayGroups = groups;
  if (_ciFilter !== 'all') {
    displayGroups = groups.map(g => {
      const filteredRes = (g.resolutions || []).filter(r => r.res_type === _ciFilter);
      if (!filteredRes.length) return null;
      return { ...g, resolutions: filteredRes };
    }).filter(Boolean);
  }

  // Always show global stats (not filtered so numbers stay consistent)
  _renderCiCharts();

  if (!displayGroups.length) {
    document.getElementById('ci-body').innerHTML =
      '<div class="admin-empty">No groups found.</div>';
    return;
  }

  document.getElementById('ci-body').innerHTML = displayGroups.map(g => _renderCiGroup(g)).join('');
}

function _renderCiGroup(g) {
  const key      = escHtml(g.group);
  const expanded = _ciExpanded.has(g.group);
  const hasRes   = g.resolutions && g.resolutions.length > 0;

  const resolvedPct = g.total > 0 ? Math.round((g.resolved / g.total) * 100) : 0;

  return `<div class="ci-group-card${expanded ? ' expanded' : ''}">
    <div class="ci-group-header" onclick='ciToggleGroup(${JSON.stringify(g.group)})'>
      <div class="ci-group-title-row">
        <svg class="ci-chevron" xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
        <span class="ci-group-name">${key}</span>
        <span class="ci-badge-total">${g.total}</span>
      </div>
      <div class="ci-group-meta">
        <span class="ci-meta-resolved">${g.resolved} resolved</span>
        <span class="ci-meta-open">${g.open} open</span>
        <div class="ci-pct-bar"><div class="ci-pct-fill" style="width:${resolvedPct}%"></div></div>
      </div>
    </div>
    <div class="ci-group-body">
      ${_renderCiKeywordClusters(g)}
      ${hasRes ? g.resolutions.map(_renderCiResolution).join('') : '<p class="ci-no-res">No resolutions recorded yet.</p>'}
    </div>
  </div>`;
}

const _ciResTypeLabels = {
  dev_item:  { label: 'Dev Item',  cls: 'ci-res-type--dev_item'  },
  task:      { label: 'Task',      cls: 'ci-res-type--task'      },
  quick:     { label: 'Quick Fix', cls: 'ci-res-type--quick'     },
  duplicate: { label: 'Duplicate', cls: 'ci-res-type--duplicate' },
};

function _renderCiResolution(r) {
  const _rdesc   = _stripHtml(r.description || '');
  const title    = escHtml(r.title || (_rdesc.slice(0, 80) + (_rdesc.length > 80 ? '…' : '')));
  const desc     = _rdesc ? escHtml(_rdesc.slice(0, 160)) + (_rdesc.length > 160 ? '…' : '') : '';
  const date     = r.resolved_at ? new Date(r.resolved_at).toLocaleDateString('en-PH', { year:'numeric', month:'short', day:'numeric' }) : '';
  const resolver = r.resolved_by ? `<span class="ci-res-by">by ${escHtml(r.resolved_by)}</span>` : '';
  const ticket   = r.ticket_number ? `<span class="ci-res-ticket">${escHtml(r.ticket_number)}</span>` : '';
  const reporter = r.employee_name ? `<span class="ci-res-reporter">${escHtml(r.employee_name)}${r.company_name ? ` · ${escHtml(r.company_name)}` : ''}</span>` : '';

  const rtMeta   = _ciResTypeLabels[r.res_type];
  const typeBadge = rtMeta
    ? `<span class="ci-res-type ${rtMeta.cls}">${rtMeta.label}</span>`
    : '';

  const noteHtml = r.resolution_notes
    ? `<div class="ci-res-notes">${renderCommentPreview(r.resolution_notes)}</div>`
    : '';

  const actionHtml = (r.resolution_action_names || []).length
    ? `<div class="ci-res-actions">${r.resolution_action_names.map(n =>
        `<span class="ci-action-pill">&#10003;&nbsp;${escHtml(n)}</span>`).join('')}</div>`
    : '';

  const thumbHtml = (r.resolution_attachment_urls || []).length
    ? `<div class="ci-res-thumbs">${r.resolution_attachment_urls.map(u =>
        `<a href="${escHtml(u)}" target="_blank" rel="noopener"><img src="${escHtml(u)}" class="ci-thumb" alt="attachment"></a>`
      ).join('')}</div>`
    : '';

  const statusCls = r.status === 'resolved' ? 'ci-status-resolved' : 'ci-status-closed';

  return `<div class="ci-resolution-item">
    <div class="ci-res-header">
      <div class="ci-res-title-row">
        ${ticket}
        <span class="ci-res-title">${title}</span>
        ${typeBadge}
        <span class="ci-res-status ${statusCls}">${r.status}</span>
      </div>
      <div class="ci-res-meta">${reporter}${date ? `<span class="ci-res-date">${date}</span>` : ''}${resolver}</div>
    </div>
    ${desc ? `<p class="ci-res-desc">${desc}</p>` : ''}
    ${noteHtml}
    ${actionHtml}
    ${thumbHtml}
  </div>`;
}

/* ── Resolution: actions checklist + image attachments ── */
let _actionsCache        = null;
let _issResExistingUrls  = [];
let _issResPendingFiles  = [];

async function _loadActionsCache() {
  if (_actionsCache) return _actionsCache;
  try {
    const r = await fetch('/api/actions');
    _actionsCache = r.ok ? await r.json() : [];
  } catch { _actionsCache = []; }
  return _actionsCache;
}

function _renderActionsGrid(gridId, selectedIds = []) {
  const grid = document.getElementById(gridId);
  if (!grid) return;
  const actions = _actionsCache || [];
  if (!actions.length) {
    grid.innerHTML = '<span class="res-actions-empty">No actions configured.</span>';
    return;
  }
  grid.innerHTML = actions.map(a => {
    const checked = selectedIds.includes(a.action_id) ? ' checked' : '';
    const cls     = selectedIds.includes(a.action_id) ? ' checked' : '';
    return `<label class="res-action-item${cls}" title="${escHtml(a.action_desc || '')}">
      <input type="checkbox" value="${a.action_id}"${checked} onchange="this.closest('.res-action-item').classList.toggle('checked',this.checked)">
      ${escHtml(a.action_name)}
    </label>`;
  }).join('');
}

function _getCheckedActionIds(gridId) {
  const grid = document.getElementById(gridId);
  if (!grid) return [];
  return Array.from(grid.querySelectorAll('input[type="checkbox"]:checked'))
    .map(cb => parseInt(cb.value, 10));
}

function _renderResAttachPreviews(previewsId, existingUrls, pendingFiles) {
  const wrap = document.getElementById(previewsId);
  if (!wrap) return;
  const totalCount = existingUrls.length + pendingFiles.length;
  const addBtn = document.getElementById(previewsId.replace('Previews', 'AddBtn'));
  if (addBtn) addBtn.style.display = totalCount >= 5 ? 'none' : '';

  let html = existingUrls.map((url, i) => `
    <div class="res-attach-thumb" data-index="${i}" data-type="existing">
      <img src="${escHtml(url)}" alt="attachment">
      <button type="button" class="res-attach-remove" onclick="issResRemoveExisting(${i})" title="Remove">&times;</button>
    </div>`).join('');
  html += pendingFiles.map((f, i) => `
    <div class="res-attach-thumb" data-index="${i}" data-type="pending">
      <img src="${escHtml(URL.createObjectURL(f))}" alt="${escHtml(f.name)}">
      <button type="button" class="res-attach-remove" onclick="issResRemovePending(${i})" title="Remove">&times;</button>
    </div>`).join('');
  wrap.innerHTML = html;
}

function issResAttachChange(input) {
  const remaining = 5 - _issResExistingUrls.length - _issResPendingFiles.length;
  const files = Array.from(input.files).slice(0, remaining);
  _issResPendingFiles.push(...files);
  input.value = '';
  _renderResAttachPreviews('issueResAttachPreviews', _issResExistingUrls, _issResPendingFiles);
}

function issResRemoveExisting(i) {
  _issResExistingUrls.splice(i, 1);
  _renderResAttachPreviews('issueResAttachPreviews', _issResExistingUrls, _issResPendingFiles);
}

function issResRemovePending(i) {
  _issResPendingFiles.splice(i, 1);
  _renderResAttachPreviews('issueResAttachPreviews', _issResExistingUrls, _issResPendingFiles);
}

async function _uploadIssResFiles(issueId) {
  const urls = [];
  for (const file of _issResPendingFiles) {
    const fd = new FormData();
    fd.append('entity_type', 'issue');
    fd.append('entity_id',   issueId);
    fd.append('file',        file);
    try {
      const r = await fetch('/api/upload/resolution', { method: 'POST', headers: authHeaders(), body: fd });
      const d = await r.json();
      if (d.url) urls.push(d.url);
    } catch {}
  }
  return [..._issResExistingUrls, ...urls];
}

/* ── Issue Actions submenu ── */
let _issActionsOpen = false;

function toggleIssActionsMenu(e) {
  if (e) e.stopPropagation();
  _issActionsOpen ? _closeIssActionsMenu() : _openIssActionsMenu();
}

function _openIssActionsMenu() {
  _issActionsOpen = true;
  document.getElementById('issActionsMenu')?.classList.add('open');
  document.getElementById('issActionsWrap')?.classList.add('open');
}

function _closeIssActionsMenu() {
  _issActionsOpen = false;
  document.getElementById('issActionsMenu')?.classList.remove('open');
  document.getElementById('issActionsWrap')?.classList.remove('open');
}

function quickResolveIssue() {
  if (!_editingIssueId) return;
  _closeIssActionsMenu();
  const session = loadSession();
  const fullName = (session?.fullName || session?.firstName || session?.username || '').trim();
  document.getElementById('qrResolvedBy').value       = fullName;
  document.getElementById('qrResolutionNotes').value  = '';
  document.getElementById('quickResolveOverlay').classList.add('open');
}

function closeQuickResolveModal() {
  document.getElementById('quickResolveOverlay').classList.remove('open');
}

function overlayCloseQuickResolve(event) {
  if (event.target === document.getElementById('quickResolveOverlay')) closeQuickResolveModal();
}

async function submitQuickResolve() {
  if (!_editingIssueId) return;
  const resolvedBy      = document.getElementById('qrResolvedBy').value.trim();
  const resolutionNotes = document.getElementById('qrResolutionNotes').value.trim();
  closeQuickResolveModal();
  document.getElementById('issueModalActions').style.display = 'none';
  document.getElementById('issueModalLoading').style.display = '';
  document.getElementById('issueModalError').style.display   = 'none';
  try {
    const res = await fetch(`/api/admin/issues/${encodeURIComponent(_editingIssueId)}`, {
      method:  'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body:    JSON.stringify({
        status:           'resolved',
        resolved_by:      resolvedBy || undefined,
        resolution_notes: resolutionNotes || undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to resolve issue');
    closeIssueModal();
    showToast('Issue marked as resolved.');
    loadIssues(_currentIssueStatus);
  } catch (err) {
    document.getElementById('issueModalLoading').style.display = 'none';
    document.getElementById('issueModalActions').style.display = '';
    document.getElementById('issueModalError').style.display   = '';
    document.getElementById('issueModalErrorMsg').textContent  = err.message;
  }
}

/* ── Developer Performance Tab ──────────────────────────────────────── */

const DP_STATUSES = ['pending', 'ongoing', 'coding', 'testing', 'done'];
const DP_STAT_LABEL = { pending: 'Pending', ongoing: 'Ongoing', coding: 'Coding', testing: 'Testing', done: 'Done' };
const DP_STAT_COLOR = { pending: '#6b7280', ongoing: '#a855f7', coding: '#3b82f6', testing: '#f59e0b', done: '#22c55e' };
const DP_STAT_BG    = { pending: '#f3f4f6', ongoing: '#f3e8ff', coding: '#eff6ff', testing: '#fffbeb', done: '#f0fdf4' };
const DP_ITEM_STATUS_CLS = { pending: 'dp-s-pending', ongoing: 'dp-s-ongoing', coding: 'dp-s-coding', testing: 'dp-s-testing', done: 'dp-s-done' };

async function loadDevPerf() {
  const body = document.getElementById('devperf-body');
  if (!body) return;

  const skelCell = () => `<td class="dp-stat-td"><span class="dp-skel dp-skel-stat"></span></td>`;
  const skelRow  = (delay) => `
    <tr class="dp-row" style="pointer-events:none;opacity:${0.4 + delay * 0.15};">
      <td class="dp-avatar-td">
        <div class="dp-avatar"><span class="dp-skel dp-skel-avatar" style="animation-delay:${delay * 0.12}s"></span></div>
        <div class="dp-dev-info">
          <span class="dp-skel dp-skel-name" style="animation-delay:${delay * 0.12}s"></span>
          <span class="dp-skel dp-skel-org"  style="animation-delay:${delay * 0.12 + 0.06}s"></span>
        </div>
      </td>
      ${Array(6).fill(0).map(() => skelCell()).join('')}
    </tr>`;

  body.innerHTML = `
    <table class="dp-table">
      <thead>
        <tr>
          <th>Developer</th>
          <th class="dp-th-stat">Pending</th>
          <th class="dp-th-stat">Ongoing</th>
          <th class="dp-th-stat">Coding</th>
          <th class="dp-th-stat">Testing</th>
          <th class="dp-th-stat">Done</th>
          <th class="dp-th-stat dp-total-th">Total</th>
        </tr>
      </thead>
      <tbody>${[0,1,2,3,4].map(skelRow).join('')}</tbody>
    </table>`;

  try {
    const res  = await fetch('/api/admin/dev-performance', { headers: authHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed');
    _devPerfCache = data;
    _renderDevPerfTable(data);
  } catch (err) {
    body.innerHTML = `<p class="error-text">Error: ${escHtml(err.message)}</p>`;
  }
}

function _renderDevPerfTable(devs) {
  const body = document.getElementById('devperf-body');
  if (!devs.length) {
    body.innerHTML = '<p class="empty-text">No developer data found.</p>';
    return;
  }
  const rows = devs.map(d => _renderDevPerfRow(d)).join('');
  body.innerHTML = `
    <table class="dp-table">
      <thead>
        <tr>
          <th>Developer</th>
          <th class="dp-th-stat">Pending</th>
          <th class="dp-th-stat">Ongoing</th>
          <th class="dp-th-stat">Coding</th>
          <th class="dp-th-stat">Testing</th>
          <th class="dp-th-stat">Done</th>
          <th class="dp-th-stat dp-total-th">Total</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function _renderDevPerfRow(dev) {
  const fullName = [dev.first_name, dev.last_name].filter(Boolean).join(' ') || dev.username;
  const displayName = dev.display_name || fullName;
  const av = dev.avatar_url;
  const initial = (dev.first_name || dev.username || '?')[0].toUpperCase();

  const avatarHtml = av
    ? `<img class="dp-avatar-img" src="${escHtml(av)}" alt="" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">`
    + `<span class="dp-avatar-initials" style="display:none">${escHtml(initial)}</span>`
    : `<span class="dp-avatar-initials">${escHtml(initial)}</span>`;

  const badges = [
    dev.is_admin     ? '<span class="dp-badge dp-badge-admin">Admin</span>'  : '',
    dev.is_developer ? '<span class="dp-badge dp-badge-dev">Developer</span>' : '',
  ].join('');

  const orgParts = [dev.company, dev.department, dev.position].filter(Boolean);
  const orgHtml  = orgParts.length ? `<span class="dp-org">${escHtml(orgParts.join(' · '))}</span>` : '';

  const statCells = DP_STATUSES.map(s => {
    const n = dev.counts[s] || 0;
    return `<td class="dp-stat-td"><span class="dp-stat-pill ${n ? '' : 'dp-stat-zero'}" style="color:${DP_STAT_COLOR[s]};background:${DP_STAT_BG[s]}">${n}</span></td>`;
  }).join('');

  return `<tr class="dp-row" onclick="openDevPerfModal('${escHtml(dev.username)}')" title="View details">
    <td class="dp-avatar-td">
      <div class="dp-avatar">${avatarHtml}</div>
      <div class="dp-dev-info">
        <span class="dp-dev-name">${escHtml(displayName)}</span>
        <span class="dp-badge-row">${badges}</span>
        ${orgHtml}
      </div>
    </td>
    ${statCells}
    <td class="dp-stat-td"><span class="dp-total">${dev.counts.total}</span></td>
  </tr>`;
}

function setDpPdfPreset(preset) {
  const today   = new Date();
  const fmt     = d => d.toISOString().slice(0, 10);
  const fromEl  = document.getElementById('dpPdfFrom');
  const toEl    = document.getElementById('dpPdfTo');

  if (preset === '30d') {
    const from = new Date(today); from.setDate(from.getDate() - 30);
    if (fromEl) fromEl.value = fmt(from);
    if (toEl)   toEl.value   = fmt(today);
  } else if (preset === '90d') {
    const from = new Date(today); from.setDate(from.getDate() - 90);
    if (fromEl) fromEl.value = fmt(from);
    if (toEl)   toEl.value   = fmt(today);
  } else if (preset === 'year') {
    if (fromEl) fromEl.value = `${today.getFullYear()}-01-01`;
    if (toEl)   toEl.value   = fmt(today);
  }
  // 'custom' keeps whatever the inputs currently hold

  document.querySelectorAll('.dp-pdf-preset').forEach(btn =>
    btn.classList.toggle('active', btn.dataset.preset === preset)
  );
}

function openDevPerfModal(username) {
  const dev = _devPerfCache.find(d => d.username === username);
  if (!dev) return;
  _devPerfSelected = dev;

  const fullName    = [dev.first_name, dev.last_name].filter(Boolean).join(' ') || dev.username;
  const displayName = dev.display_name || fullName;
  const av          = dev.avatar_url;
  const initial     = (dev.first_name || dev.username || '?')[0].toUpperCase();

  document.getElementById('devPerfModalContent').innerHTML =
    _buildDevPerfModalHtml(dev, av, initial, displayName);

  if (dev.github_username) _loadDevPerfGithub(dev.github_username);

  setDpPdfPreset('year');

  const overlay = document.getElementById('devPerfModal');
  overlay.style.display = 'flex';
  requestAnimationFrame(() => overlay.classList.add('modal-open'));
}

function closeDevPerfModal() {
  const overlay = document.getElementById('devPerfModal');
  overlay.classList.remove('modal-open');
  setTimeout(() => { overlay.style.display = 'none'; }, 220);
}

function overlayCloseDevPerf(e) {
  if (e.target === document.getElementById('devPerfModal')) closeDevPerfModal();
}

async function _loadDevPerfGithub(login) {
  const section = document.getElementById('dpGithubSection');
  if (!section) return;
  try {
    const res  = await fetch(`/api/admin/github-profile/${encodeURIComponent(login)}`, { headers: authHeaders() });
    const data = await res.json();
    // Guard against the modal having been reopened for a different developer while this was in flight
    const current = document.getElementById('dpGithubSection');
    if (!current || current.dataset.login !== login) return;
    if (!res.ok) throw new Error(data.error || 'Failed to load GitHub profile');

    // Cache the fetched profile onto the selected developer so the plain-text
    // activity report (downloadDevPerfPdf) can include the same metrics.
    if (_devPerfSelected && _devPerfSelected.github_username === login) {
      _devPerfSelected.github_profile = data;
    }

    const isDark     = (typeof _getTheme === 'function') && _getTheme() === 'dark';
    const statsTheme = isDark ? 'dark' : 'default';
    const chartColor = isDark ? 'C4972A' : 'b8862a';

    const stats = [
      { n: data.public_repos, lbl: 'Repos' },
      { n: data.followers,    lbl: 'Followers' },
      { n: data.following,    lbl: 'Following' },
    ].map(s => `<div class="dp-gh-stat"><span class="dp-gh-stat-n">${s.n ?? '—'}</span><span class="dp-gh-stat-lbl">${s.lbl}</span></div>`).join('');

    current.innerHTML = `
      <div class="dp-section-title">GitHub</div>
      <div class="dp-gh-card">
        <img class="dp-gh-avatar" src="${escHtml(data.avatar_url || '')}" alt="${escHtml(data.login)}">
        <div class="dp-gh-info">
          <a class="dp-gh-name" href="${escHtml(data.html_url)}" target="_blank" rel="noopener">${GH_ICON_SVG} ${escHtml(data.name || data.login)}</a>
          <span class="dp-gh-handle">@${escHtml(data.login)}</span>
          ${data.bio ? `<p class="dp-gh-bio">${escHtml(data.bio)}</p>` : ''}
          ${data.company || data.location ? `<span class="dp-gh-meta">${[data.company, data.location].filter(Boolean).map(escHtml).join(' · ')}</span>` : ''}
        </div>
        <div class="dp-gh-stats">${stats}</div>
      </div>
      <img class="dp-gh-widget" src="https://github-readme-stats.vercel.app/api?username=${encodeURIComponent(data.login)}&show_icons=true&hide_title=true&theme=${statsTheme}" alt="${escHtml(data.login)} GitHub stats" loading="lazy" onerror="this.style.display='none'">
      <div class="dp-gh-contrib-label">Contribution Activity</div>
      <img class="dp-gh-widget" src="https://github-readme-streak-stats.herokuapp.com/?user=${encodeURIComponent(data.login)}&theme=${statsTheme}&hide_border=true" alt="${escHtml(data.login)} contribution streak stats" loading="lazy" onerror="this.style.display='none'">
      <div class="dp-gh-heatmap-wrap">
        <img class="dp-gh-heatmap" src="https://ghchart.rshah.org/${chartColor}/${encodeURIComponent(data.login)}" alt="${escHtml(data.login)} contribution heatmap" loading="lazy" onerror="this.closest('.dp-gh-heatmap-wrap').style.display='none'">
      </div>`;
  } catch (err) {
    const current = document.getElementById('dpGithubSection');
    if (!current || current.dataset.login !== login) return;
    current.innerHTML = `<div class="dp-section-title">GitHub</div><span class="dp-no-data">Could not load GitHub profile for @${escHtml(login)}.</span>`;
  }
}

function _buildDevPerfModalHtml(dev, av, initial, displayName) {
  const avatarHtml = av
    ? `<img class="dp-modal-avatar-img" src="${escHtml(av)}" alt="" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">`
    + `<span class="dp-modal-avatar-initials" style="display:none">${escHtml(initial)}</span>`
    : `<span class="dp-modal-avatar-initials">${escHtml(initial)}</span>`;

  const badges = [
    dev.is_admin     ? '<span class="dp-badge dp-badge-admin">Admin</span>'  : '',
    dev.is_developer ? '<span class="dp-badge dp-badge-dev">Developer</span>' : '',
  ].join('');

  const infoFields = [
    { label: 'Email',      value: dev.email      },
    { label: 'Company',    value: dev.company     },
    { label: 'Department', value: dev.department  },
    { label: 'Position',   value: dev.position    },
  ].filter(f => f.value).map(f =>
    `<div class="dp-info-field"><span class="dp-info-label">${escHtml(f.label)}</span><span>${escHtml(f.value)}</span></div>`
  ).join('');

  const metricsHtml = DP_STATUSES.map(s => {
    const n = dev.counts[s] || 0;
    return `<div class="dp-metric-card" style="border-color:${DP_STAT_COLOR[s]}20">
      <span class="dp-metric-n" style="color:${DP_STAT_COLOR[s]}">${n}</span>
      <span class="dp-metric-lbl">${DP_STAT_LABEL[s]}</span>
    </div>`;
  }).join('');

  const systemsHtml = dev.systems.length
    ? dev.systems.map(s => `<span class="dp-sys-tag">${escHtml(s)}</span>`).join('')
    : '<span class="dp-no-data">None recorded</span>';

  const itemsHtml = dev.items.length ? `
    <div class="dp-items-wrap">
      <table class="dp-items-table">
        <thead><tr>
          <th>#</th><th>Title</th><th>Type</th><th>System</th>
          <th>Status</th><th>Started</th><th>Est. End</th><th>Actual End</th>
        </tr></thead>
        <tbody>${dev.items.map((it, i) => {
          const cls = DP_ITEM_STATUS_CLS[it.status] || '';
          const fmtDate = d => d ? d.slice(0, 10) : '—';
          const typeLabel = it.dev_item_type
            ? (it.dev_item_type.startsWith('Others: ') ? it.dev_item_type : it.dev_item_type)
            : '—';
          return `<tr>
            <td class="dp-item-num">${i + 1}</td>
            <td class="dp-item-title">${escHtml(it.title || '—')}</td>
            <td>${escHtml(typeLabel)}</td>
            <td>${escHtml(it.system_name || '—')}</td>
            <td><span class="dp-item-status ${cls}">${escHtml(it.status || '—')}</span></td>
            <td>${fmtDate(it.start_date)}</td>
            <td>${fmtDate(it.estimated_end_date)}</td>
            <td>${fmtDate(it.actual_end_date)}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>
    </div>` : '<span class="dp-no-data">No items assigned.</span>';

  const githubSectionHtml = dev.github_username
    ? `<div class="dp-section" id="dpGithubSection" data-login="${escHtml(dev.github_username)}">
        <div class="dp-section-title">GitHub</div>
        <div class="dp-gh-loading"><div class="spinner"></div><span>Loading GitHub profile…</span></div>
      </div>`
    : `<div class="dp-section">
        <div class="dp-section-title">GitHub</div>
        <span class="dp-no-data">Not linked. The developer can connect their GitHub account from their profile page.</span>
      </div>`;

  return `
    <div class="dp-profile-section">
        <div class="dp-modal-avatar">${avatarHtml}</div>
        <div class="dp-profile-info">
          <div class="dp-modal-name">${escHtml(displayName)}</div>
          <div class="dp-badge-row">${badges}</div>
          <div class="dp-info-grid">${infoFields}</div>
        </div>
      </div>

      ${githubSectionHtml}

      <div class="dp-metrics-strip">
        <div class="dp-metrics-label">Performance Metrics</div>
        <div class="dp-metrics-grid">${metricsHtml}
          <div class="dp-metric-card dp-metric-total">
            <span class="dp-metric-n">${dev.counts.total}</span>
            <span class="dp-metric-lbl">Total</span>
          </div>
        </div>
      </div>

      <div class="dp-section">
        <div class="dp-section-title">Systems Handled <span class="dp-section-count">${dev.systems.length}</span></div>
        <div class="dp-systems">${systemsHtml}</div>
      </div>

      <div class="dp-section">
        <div class="dp-section-title">Dev Items <span class="dp-section-count">${dev.items.length}</span></div>
        ${itemsHtml}
      </div>

      <div class="dp-section">
        <div class="dp-section-title">Tasks <span class="dp-section-count">${(dev.tasks || []).length}</span></div>
        ${(dev.tasks || []).length ? `
        <div class="dp-items-wrap">
          <table class="dp-items-table">
            <thead><tr>
              <th>#</th><th>Task Name</th><th>Type</th>
              <th>Status</th><th>Started</th><th>Est. End</th><th>Actual End</th>
            </tr></thead>
            <tbody>${(dev.tasks || []).map((t, i) => {
              const fmtDate = d => d ? String(d).slice(0, 10) : '—';
              const TASK_CLS = { completed: 'dp-status-done', 'in-progress': 'dp-status-ongoing', pending: 'dp-status-pending', cancelled: 'dp-status-cancelled' };
              return `<tr>
                <td class="dp-item-num">${i + 1}</td>
                <td class="dp-item-title">${escHtml(t.task_name || '—')}</td>
                <td>${escHtml(t.task_type || '—')}</td>
                <td><span class="dp-item-status ${TASK_CLS[t.status] || ''}">${escHtml(t.status || '—')}</span></td>
                <td>${fmtDate(t.start_date)}</td>
                <td>${fmtDate(t.estimated_end_date)}</td>
                <td>${fmtDate(t.actual_end_date)}</td>
              </tr>`;
            }).join('')}</tbody>
          </table>
        </div>` : '<span class="dp-no-data">No tasks assigned.</span>'}
      </div>

      <div class="dp-section dp-section-last">
        <div class="dp-section-title">Issues <span class="dp-section-count">${(dev.issues || []).length}</span></div>
        ${(dev.issues || []).length ? `
        <div class="dp-items-wrap">
          <table class="dp-items-table">
            <thead><tr>
              <th>#</th><th>Ticket #</th><th>Title</th><th>System</th>
              <th>Category</th><th>Priority</th><th>Status</th>
            </tr></thead>
            <tbody>${(dev.issues || []).map((iss, i) => {
              const PRIO_CLS = { p1: 'dp-prio-high', p2: 'dp-prio-high', p3: 'dp-prio-medium', p4: 'dp-prio-low', high: 'dp-prio-high', medium: 'dp-prio-medium', low: 'dp-prio-low' };
              const STAT_CLS = { resolved: 'dp-status-done', open: 'dp-status-pending', 'in-progress': 'dp-status-ongoing', closed: 'dp-status-cancelled' };
              return `<tr>
                <td class="dp-item-num">${i + 1}</td>
                <td style="white-space:nowrap">${escHtml(iss.ticket_number || '—')}</td>
                <td class="dp-item-title">${escHtml(iss.title || '—')}</td>
                <td>${escHtml(iss.site_name || '—')}</td>
                <td>${escHtml(iss.request_category || '—')}</td>
                <td><span class="dp-item-status ${PRIO_CLS[(iss.priority || '').toLowerCase()] || ''}">${escHtml(iss.priority || '—')}</span></td>
                <td><span class="dp-item-status ${STAT_CLS[(iss.status || '').toLowerCase()] || ''}">${escHtml(iss.status || '—')}</span></td>
              </tr>`;
            }).join('')}</tbody>
          </table>
        </div>` : '<span class="dp-no-data">No issues assigned.</span>'}
      </div>`;
}

function downloadDevPerfPdf() {
  if (!_devPerfSelected) return;

  const dateFrom        = document.getElementById('dpPdfFrom')?.value    || '';
  const dateTo          = document.getElementById('dpPdfTo')?.value      || '';
  const includeHeader   = document.getElementById('dpPdfHeader')?.checked   !== false;
  const includeBranding = document.getElementById('dpPdfBranding')?.checked !== false;

  const filterByDate = (arr, field) => {
    if (!dateFrom && !dateTo) return arr || [];
    return (arr || []).filter(item => {
      const d = (item[field] || '').slice(0, 10);
      if (!d) return true;
      if (dateFrom && d < dateFrom) return false;
      if (dateTo   && d > dateTo  ) return false;
      return true;
    });
  };

  const filtered = {
    ..._devPerfSelected,
    items:  filterByDate(_devPerfSelected.items,  'start_date'),
    tasks:  filterByDate(_devPerfSelected.tasks,  'start_date'),
    issues: filterByDate(_devPerfSelected.issues, 'created_at'),
  };

  const printArea = document.getElementById('devPerfPrintArea');
  printArea.innerHTML = _buildPrintHtml(filtered, { includeHeader, includeBranding, dateFrom, dateTo });
  window.print();
  setTimeout(() => { printArea.innerHTML = ''; }, 1000);
}

/* ── Configurations Tab ─────────────────────────────────────────────────── */

function switchConfigTab(ctab) {
  _currentConfigTab = ctab;
  document.querySelectorAll('#configSubTabs .status-tab').forEach(b =>
    b.classList.toggle('active', b.dataset.ctab === ctab)
  );
  document.querySelectorAll('.config-sub-panel').forEach(p => {
    p.style.display = (p.id === `config-panel-${ctab}`) ? '' : 'none';
  });
  _loadCurrentConfigSub();
}

function _loadCurrentConfigSub() {
  if (_currentConfigTab === 'companies')          loadCfgCompanies();
  if (_currentConfigTab === 'request-categories') loadCfgCategories();
  if (_currentConfigTab === 'request-types')      loadCfgTypes();
  if (_currentConfigTab === 'non-software-items') loadCfgNsi();
  if (_currentConfigTab === 'brands')             loadCfgBrands();
  if (_currentConfigTab === 'departments')        loadCfgDepts();
  if (_currentConfigTab === 'actions')            loadCfgActions();
  if (_currentConfigTab === 'dev-item-types')     loadCfgDevItemTypes();
  if (_currentConfigTab === 'task-statuses')      loadCfgTaskStatuses();
  if (_currentConfigTab === 'auto-assign')        loadCfgAutoAssign();
  if (_currentConfigTab === 'automation')         loadCfgAutomation();
}

/* ── Auto-Assign ── */

async function loadCfgAutoAssign() {
  const wrap = document.getElementById('config-auto-assign-body');
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const [assignRes, treeRes] = await Promise.all([
      fetch('/api/admin/config/auto-assign', { headers: authHeaders() }),
      fetch('/api/admin/config/auto-assign/tree', { headers: authHeaders() }),
    ]);
    if (!assignRes.ok) throw new Error(await assignRes.text());
    if (!treeRes.ok) throw new Error(await treeRes.text());
    _cfgAutoAssignCache = await assignRes.json();
    _cfgAaTree          = await treeRes.json();
    _renderCfgAutoAssign();
  } catch (err) {
    wrap.innerHTML = `<div class="admin-error">Failed: ${escHtml(err.message)}</div>`;
  }
}

function _cfgAaDeptLabel(group) {
  if (!group) return '';
  if (group === 'IT' || group === 'General') return group;
  const d = _adminDepartments.find(d => d.department_code === group);
  return d ? d.department_name : group;
}

function _cfgAaCategoryLabel(cat) {
  const dept = _cfgAaDeptLabel(cat.category_group);
  return dept ? `${cat.category_name} (${dept})` : cat.category_name;
}

function _cfgAaPersonName(p) {
  return p.display_name || `${p.first_name || ''} ${p.last_name || ''}`.trim() || p.username;
}

const _CFGAA_ITEM_PREFIX = { request_type: 'Type: ', non_software_item: 'Item: ', system: 'System: ' };
function _cfgAaItemBadgeLabel(item) {
  return `${_CFGAA_ITEM_PREFIX[item.item_type] || ''}${item.label}`;
}

function _renderCfgAutoAssign() {
  const wrap = document.getElementById('config-auto-assign-body');
  if (!_cfgAutoAssignCache.length) {
    wrap.innerHTML = '<div class="admin-empty">No auto-assign mappings. Add one above.</div>';
    return;
  }
  wrap.innerHTML = `
    <table class="admin-table">
      <thead><tr><th>Name</th><th>Email</th><th>Mobile</th><th>Assigned Items</th><th></th></tr></thead>
      <tbody>${_cfgAutoAssignCache.map(p => {
        const items = p.items.map(it =>
          `<span class="badge-user" style="margin:2px 4px 2px 0;">${escHtml(_cfgAaItemBadgeLabel(it))}</span>`
        ).join('');
        return `
        <tr>
          <td>${escHtml(_cfgAaPersonName(p))}</td>
          <td>${p.email ? `<a href="mailto:${escHtml(p.email)}" class="tbl-link">${escHtml(p.email)}</a>` : '—'}</td>
          <td>${escHtml(p.viber_number || '—')}</td>
          <td>${items || '—'}</td>
          <td class="action-cell">
            <button class="btn-tbl-secondary" onclick='openCfgAutoAssignModal(${JSON.stringify(p)})'>Edit</button>
            <button class="btn-tbl-danger" onclick="deleteCfgAutoAssign('${escHtml(p.username)}')">Delete</button>
          </td>
        </tr>`;
      }).join('')}</tbody>
    </table>`;
}

/* ── Category/request-type/sub-category checkbox tree ── */

function _cfgAaOwnerFor(itemType, itemId, ownerUsername) {
  for (const p of _cfgAutoAssignCache) {
    if (p.username === ownerUsername) continue;
    if (p.items.some(it => it.item_type === itemType && String(it.item_id) === String(itemId))) return p;
  }
  return null;
}

function _cfgAaCheckboxHtml(itemType, itemId, label, selectedKeys, ownerUsername) {
  const key      = `${itemType}:${itemId}`;
  const checked  = selectedKeys.has(key);
  const owner    = _cfgAaOwnerFor(itemType, itemId, ownerUsername);
  const disabled = !!owner && !checked;
  const tip      = disabled ? ` title="Already assigned to ${escHtml(_cfgAaPersonName(owner))}"` : '';
  return `
    <label class="edit-systems-item${disabled ? ' cfgaa-item-disabled' : ''}"${tip} onclick="event.stopPropagation()">
      <input type="checkbox" class="cfgaa-item" data-type="${itemType}" data-id="${escHtml(String(itemId))}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
      <span>${escHtml(label)}</span>
    </label>`;
}

function _cfgAaTreeHtml(selectedKeys, ownerUsername) {
  if (!_cfgAaTree.length) return '<p class="text-muted">No request categories defined yet.</p>';
  return _cfgAaTree.map(cat => {
    const catLabel    = _cfgAaCategoryLabel(cat);
    const catCheckbox = _cfgAaCheckboxHtml('category', cat.category_id, catLabel, selectedKeys, ownerUsername);
    const hasChildren = (cat.request_types.length + cat.subcategories.length) > 0;
    if (!hasChildren) {
      return `<div class="cfgaa-tree-leaf">${catCheckbox}</div>`;
    }

    const groups = [];
    if (cat.request_types.length) {
      groups.push(`
        <div class="cfgaa-tree-group-label">Request Types</div>
        <div class="edit-systems-checks cfgaa-tree-indent">
          ${cat.request_types.map(rt => _cfgAaCheckboxHtml('request_type', rt.id, rt.label, selectedKeys, ownerUsername)).join('')}
        </div>`);
    }
    if (cat.subcategories.length) {
      const subLabel = cat.subcategory_type === 'system' ? 'Systems' : 'Sub-categories';
      groups.push(`
        <div class="cfgaa-tree-group-label">${subLabel}</div>
        <div class="edit-systems-checks cfgaa-tree-indent">
          ${cat.subcategories.map(s => _cfgAaCheckboxHtml(cat.subcategory_type, s.id, s.label, selectedKeys, ownerUsername)).join('')}
        </div>`);
    }

    const anySelectedInside =
      selectedKeys.has(`category:${cat.category_id}`) ||
      cat.request_types.some(rt => selectedKeys.has(`request_type:${rt.id}`)) ||
      cat.subcategories.some(s => selectedKeys.has(`${cat.subcategory_type}:${s.id}`));

    return `
      <details class="cfgaa-tree-node"${anySelectedInside ? ' open' : ''}>
        <summary class="cfgaa-tree-summary">${catCheckbox}</summary>
        <div class="cfgaa-tree-children">${groups.join('')}</div>
      </details>`;
  }).join('');
}

function _cfgAaSelectedKeysFromGrid() {
  return new Set(
    Array.from(document.querySelectorAll('#cfgAaCategoriesGrid input.cfgaa-item:checked'))
      .map(cb => `${cb.dataset.type}:${cb.dataset.id}`)
  );
}

async function openCfgAutoAssignModal(person) {
  _cfgAaEditUsername     = person ? person.username : null;
  _cfgAaSelectedUsername = person ? person.username : null;
  document.getElementById('cfgAutoAssignModalTitle').textContent = _cfgAaEditUsername ? 'Edit Assignment' : 'Add Assignment';

  document.getElementById('cfgAaName').value   = person ? _cfgAaPersonName(person) : '';
  document.getElementById('cfgAaEmail').value  = person?.email ?? '';
  document.getElementById('cfgAaMobile').value = person?.viber_number ?? '';
  document.getElementById('cfgAaNameSuggest').style.display = 'none';

  if (!_cfgAaEligibleUsers.length) {
    try {
      const res = await fetch('/api/admin/config/auto-assign/eligible-users', { headers: authHeaders() });
      if (res.ok) _cfgAaEligibleUsers = await res.json();
    } catch { /* autocomplete just won't suggest anything yet */ }
  }

  const selectedKeys = new Set((person?.items || []).map(it => `${it.item_type}:${it.item_id}`));
  document.getElementById('cfgAaCategoriesGrid').innerHTML = _cfgAaTreeHtml(selectedKeys, _cfgAaEditUsername);

  _resetCfgModal('cfgAutoAssign');
  document.getElementById('cfgAutoAssignModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeCfgAutoAssignModal() {
  document.getElementById('cfgAutoAssignModal').classList.remove('open');
  document.body.style.overflow = '';
  _cfgAaEditUsername = null;
  _cfgAaSelectedUsername = null;
}

function overlayCfgAutoAssign(e) {
  if (e.target === document.getElementById('cfgAutoAssignModal')) closeCfgAutoAssignModal();
}

function _cfgAaNameInput() {
  const q   = document.getElementById('cfgAaName').value.trim().toLowerCase();
  const box = document.getElementById('cfgAaNameSuggest');
  _cfgAaSelectedUsername = null;
  if (!q) { box.style.display = 'none'; box.innerHTML = ''; return; }

  const matches = _cfgAaEligibleUsers.filter(u =>
    _cfgAaPersonName(u).toLowerCase().includes(q) || u.username.toLowerCase().includes(q)
  ).slice(0, 8);

  if (!matches.length) {
    box.innerHTML = '<div class="cfgaa-suggest-empty">No matching admin, department head, or developer.</div>';
    box.style.display = '';
    return;
  }

  box.innerHTML = matches.map(u => {
    const roles = [u.is_admin && 'Admin', u.is_department_head && 'Dept Head', u.is_developer && 'Dev'].filter(Boolean).join(' · ');
    return `<div class="cfgaa-suggest-item" onclick="_cfgAaPickUser('${escHtml(u.username)}')">
      <span class="cfgaa-suggest-name">${escHtml(_cfgAaPersonName(u))}</span>
      <span class="cfgaa-suggest-meta">${escHtml(roles)}</span>
    </div>`;
  }).join('');
  box.style.display = '';
}

function _cfgAaPickUser(username) {
  const u = _cfgAaEligibleUsers.find(x => x.username === username);
  if (!u) return;
  _cfgAaSelectedUsername = username;
  document.getElementById('cfgAaName').value   = _cfgAaPersonName(u);
  document.getElementById('cfgAaEmail').value  = u.email || '';
  document.getElementById('cfgAaMobile').value = u.viber_number || '';
  document.getElementById('cfgAaNameSuggest').style.display = 'none';

  const selectedKeys = _cfgAaSelectedKeysFromGrid();
  document.getElementById('cfgAaCategoriesGrid').innerHTML = _cfgAaTreeHtml(selectedKeys, _cfgAaEditUsername);
}

document.addEventListener('click', e => {
  const wrap = document.querySelector('.cfgaa-autocomplete-wrap');
  if (wrap && !wrap.contains(e.target)) {
    const box = document.getElementById('cfgAaNameSuggest');
    if (box) box.style.display = 'none';
  }
});

async function saveCfgAutoAssign(e) {
  e.preventDefault();
  if (!_cfgAaSelectedUsername) {
    _showCfgError('cfgAutoAssign', 'Pick a user from the suggestions list.');
    return;
  }
  const items = Array.from(document.querySelectorAll('#cfgAaCategoriesGrid input.cfgaa-item:checked')).map(cb => ({
    type: cb.dataset.type,
    id:   cb.dataset.type === 'system' ? cb.dataset.id : parseInt(cb.dataset.id, 10),
  }));
  if (!items.length) {
    _showCfgError('cfgAutoAssign', 'Select at least one category, request type, or sub-category.');
    return;
  }
  _setCfgLoading('cfgAutoAssign', true);
  try {
    let res;
    if (_cfgAaEditUsername) {
      res = await fetch(`/api/admin/config/auto-assign/${encodeURIComponent(_cfgAaEditUsername)}`, {
        method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: _cfgAaSelectedUsername, items }),
      });
    } else {
      res = await fetch('/api/admin/config/auto-assign', {
        method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: _cfgAaSelectedUsername, items }),
      });
    }
    if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
    const wasEdit = _cfgAaEditUsername;
    closeCfgAutoAssignModal();
    showToast(`Assignment ${wasEdit ? 'updated' : 'added'}.`);
    loadCfgAutoAssign();
  } catch (err) {
    _setCfgLoading('cfgAutoAssign', false);
    _showCfgError('cfgAutoAssign', err.message);
  }
}

async function deleteCfgAutoAssign(username) {
  if (!await showConfirm({ title: 'Delete Assignment', message: 'Unassign all items from this person?', detail: 'Those categories, request types, and sub-categories will stop auto-assigning until reconfigured.', confirmText: 'Delete', danger: true })) return;
  try {
    const res = await fetch(`/api/admin/config/auto-assign/${encodeURIComponent(username)}`, {
      method: 'DELETE', headers: authHeaders(),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Delete failed');
    showToast('Assignment deleted.');
    loadCfgAutoAssign();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* ── Automation ── */

async function loadCfgAutomation() {
  const statusEl = document.getElementById('cfgAutomationStatus');
  statusEl.textContent = '';
  try {
    const res = await fetch('/api/admin/config/automation', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    document.getElementById('cfgAutoConfirmDays').value = data.auto_confirm_days;
  } catch (err) {
    statusEl.textContent = `Failed to load: ${err.message}`;
    statusEl.style.color = 'var(--error)';
  }
}

async function saveCfgAutomation() {
  const statusEl = document.getElementById('cfgAutomationStatus');
  const days = parseInt(document.getElementById('cfgAutoConfirmDays').value, 10);
  if (!Number.isFinite(days) || days < 1) {
    statusEl.textContent = 'Enter a whole number of at least 1.';
    statusEl.style.color = 'var(--error)';
    return;
  }
  statusEl.textContent = 'Saving…';
  statusEl.style.color = '';
  try {
    const res = await fetch('/api/admin/config/automation', {
      method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ auto_confirm_days: days }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || await res.text());
    statusEl.textContent = 'Saved.';
    statusEl.style.color = 'var(--success)';
  } catch (err) {
    statusEl.textContent = `Failed to save: ${err.message}`;
    statusEl.style.color = 'var(--error)';
  }
}

/* shared modal helpers */
function _resetCfgModal(prefix) {
  document.getElementById(`${prefix}FormActions`).style.display = '';
  document.getElementById(`${prefix}FormLoading`).style.display = 'none';
  document.getElementById(`${prefix}FormError`).style.display   = 'none';
}
function _setCfgLoading(prefix, loading) {
  document.getElementById(`${prefix}FormActions`).style.display = loading ? 'none' : '';
  document.getElementById(`${prefix}FormLoading`).style.display = loading ? ''     : 'none';
}
function _showCfgError(prefix, msg) {
  document.getElementById(`${prefix}FormError`).style.display = '';
  document.getElementById(`${prefix}ErrorMsg`).textContent = msg;
}

/* ── Companies ── */

async function loadCfgCompanies() {
  const wrap = document.getElementById('config-companies-body');
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const res = await fetch('/api/admin/config/companies', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    _cfgCompaniesCache = await res.json();
    _renderCfgCompanies();
  } catch (err) {
    wrap.innerHTML = `<div class="admin-error">Failed: ${escHtml(err.message)}</div>`;
  }
}

function _renderCfgCompanies() {
  const wrap = document.getElementById('config-companies-body');
  if (!_cfgCompaniesCache.length) {
    wrap.innerHTML = '<div class="admin-empty">No companies. Add one above.</div>';
    return;
  }
  wrap.innerHTML = `
    <table class="admin-table">
      <thead><tr><th>Code</th><th>Name</th><th></th></tr></thead>
      <tbody>${_cfgCompaniesCache.map(c => `
        <tr>
          <td><code class="mono-val">${escHtml(c.company_code)}</code></td>
          <td>${escHtml(c.name)}</td>
          <td class="action-cell">
            <button class="btn-tbl-secondary" onclick='openCfgCompanyModal(${JSON.stringify(c)})'>Edit</button>
            <button class="btn-tbl-danger" onclick="deleteCfgCompany('${escHtml(c.company_code)}')">Delete</button>
          </td>
        </tr>`).join('')}
      </tbody>
    </table>`;
}

function openCfgCompanyModal(company) {
  _cfgCompanyEditCode = company ? company.company_code : null;
  document.getElementById('cfgCompanyModalTitle').textContent = _cfgCompanyEditCode ? 'Edit Company' : 'Add Company';
  const codeField = document.getElementById('cfgCompanyCode');
  codeField.value    = company?.company_code ?? '';
  codeField.disabled = !!_cfgCompanyEditCode;
  document.getElementById('cfgCompanyName').value = company?.name ?? '';
  _resetCfgModal('cfgCompany');
  document.getElementById('cfgCompanyModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeCfgCompanyModal() {
  document.getElementById('cfgCompanyModal').classList.remove('open');
  document.body.style.overflow = '';
  _cfgCompanyEditCode = null;
}

function overlayCfgCompany(e) {
  if (e.target === document.getElementById('cfgCompanyModal')) closeCfgCompanyModal();
}

async function saveCfgCompany(e) {
  e.preventDefault();
  const code = document.getElementById('cfgCompanyCode').value.trim().toUpperCase();
  const name = document.getElementById('cfgCompanyName').value.trim();
  if (!name) { _showCfgError('cfgCompany', 'Name is required.'); return; }
  if (!_cfgCompanyEditCode && !code) { _showCfgError('cfgCompany', 'Code is required.'); return; }
  _setCfgLoading('cfgCompany', true);
  try {
    let res;
    if (_cfgCompanyEditCode) {
      res = await fetch(`/api/admin/config/companies/${encodeURIComponent(_cfgCompanyEditCode)}`, {
        method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
    } else {
      res = await fetch('/api/admin/config/companies', {
        method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ company_code: code, name }),
      });
    }
    if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
    const wasEdit = _cfgCompanyEditCode;
    closeCfgCompanyModal();
    showToast(`Company ${wasEdit ? 'updated' : 'added'}.`);
    loadCfgCompanies();
    _loadAdminCompanies();
  } catch (err) {
    _setCfgLoading('cfgCompany', false);
    _showCfgError('cfgCompany', err.message);
  }
}

async function deleteCfgCompany(code) {
  if (!await showConfirm({ title: 'Delete Company', message: `Delete company "${code}"?`, detail: 'This cannot be undone.', confirmText: 'Delete', danger: true })) return;
  try {
    const res = await fetch(`/api/admin/config/companies/${encodeURIComponent(code)}`, {
      method: 'DELETE', headers: authHeaders(),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Delete failed');
    showToast('Company deleted.');
    loadCfgCompanies();
    _loadAdminCompanies();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* ── Request Categories ── */

async function loadCfgCategories() {
  const wrap = document.getElementById('config-categories-body');
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const res = await fetch('/api/admin/config/request-categories', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    _cfgCategoriesCache = await res.json();
    _renderCfgCategories();
  } catch (err) {
    wrap.innerHTML = `<div class="admin-error">Failed: ${escHtml(err.message)}</div>`;
  }
}

function _renderCfgCategories() {
  const wrap = document.getElementById('config-categories-body');
  if (!_cfgCategoriesCache.length) {
    wrap.innerHTML = '<div class="admin-empty">No request categories. Add one above.</div>';
    return;
  }
  wrap.innerHTML = `
    <table class="admin-table">
      <thead><tr><th>ID</th><th>Name</th><th>Group</th><th>Description</th><th></th></tr></thead>
      <tbody>${_cfgCategoriesCache.map(c => `
        <tr>
          <td><code class="mono-val">${c.category_id}</code></td>
          <td>${escHtml(c.category_name)}</td>
          <td>${escHtml(c.category_group || '—')}</td>
          <td class="issue-desc-cell">${escHtml(c.category_desc || '—')}</td>
          <td class="action-cell">
            <button class="btn-tbl-secondary" onclick='openCfgCategoryModal(${JSON.stringify(c)})'>Edit</button>
            <button class="btn-tbl-danger" onclick="deleteCfgCategory(${c.category_id})">Delete</button>
          </td>
        </tr>`).join('')}
      </tbody>
    </table>`;
}

function _fillCategoryGroupSelect(selectedGroup) {
  const sel = document.getElementById('cfgCategoryGroup');
  sel.innerHTML = '<option value="">— No group —</option>';
  [
    { value: 'IT',      label: 'IT — IT Helpdesk' },
    { value: 'General', label: 'General — Always visible' },
  ].forEach(({ value, label }) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    if (value === selectedGroup) opt.selected = true;
    sel.appendChild(opt);
  });
  _adminDepartments.forEach(d => {
    const opt = document.createElement('option');
    opt.value = d.department_code;
    opt.textContent = `${d.department_code} — ${d.department_name}`;
    if (d.department_code === selectedGroup) opt.selected = true;
    sel.appendChild(opt);
  });
}

function openCfgCategoryModal(cat) {
  _cfgCategoryEditId = cat ? cat.category_id : null;
  document.getElementById('cfgCategoryModalTitle').textContent = _cfgCategoryEditId ? 'Edit Category' : 'Add Category';
  document.getElementById('cfgCategoryName').value = cat?.category_name ?? '';
  document.getElementById('cfgCategoryDesc').value = cat?.category_desc ?? '';
  _fillCategoryGroupSelect(cat?.category_group ?? '');
  _resetCfgModal('cfgCategory');
  document.getElementById('cfgCategoryModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeCfgCategoryModal() {
  document.getElementById('cfgCategoryModal').classList.remove('open');
  document.body.style.overflow = '';
  _cfgCategoryEditId = null;
}

function overlayCfgCategory(e) {
  if (e.target === document.getElementById('cfgCategoryModal')) closeCfgCategoryModal();
}

async function saveCfgCategory(e) {
  e.preventDefault();
  const name  = document.getElementById('cfgCategoryName').value.trim();
  const group = document.getElementById('cfgCategoryGroup').value.trim() || null;
  const desc  = document.getElementById('cfgCategoryDesc').value.trim()  || null;
  if (!name) { _showCfgError('cfgCategory', 'Name is required.'); return; }
  _setCfgLoading('cfgCategory', true);
  try {
    let res;
    if (_cfgCategoryEditId) {
      res = await fetch(`/api/admin/config/request-categories/${_cfgCategoryEditId}`, {
        method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ category_name: name, category_group: group, category_desc: desc }),
      });
    } else {
      res = await fetch('/api/admin/config/request-categories', {
        method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ category_name: name, category_group: group, category_desc: desc }),
      });
    }
    if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
    const wasEdit = _cfgCategoryEditId;
    closeCfgCategoryModal();
    showToast(`Category ${wasEdit ? 'updated' : 'added'}.`);
    loadCfgCategories();
  } catch (err) {
    _setCfgLoading('cfgCategory', false);
    _showCfgError('cfgCategory', err.message);
  }
}

async function deleteCfgCategory(id) {
  if (!await showConfirm({ title: 'Delete Category', message: 'Delete this category?', detail: 'Request types that reference it may be affected.', confirmText: 'Delete', danger: true })) return;
  try {
    const res = await fetch(`/api/admin/config/request-categories/${id}`, {
      method: 'DELETE', headers: authHeaders(),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Delete failed');
    showToast('Category deleted.');
    loadCfgCategories();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* ── Request Types ── */

async function loadCfgTypes() {
  const wrap = document.getElementById('config-types-body');
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const res = await fetch('/api/admin/config/request-types', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    _cfgTypesCache = await res.json();
    _renderCfgTypes();
  } catch (err) {
    wrap.innerHTML = `<div class="admin-error">Failed: ${escHtml(err.message)}</div>`;
  }
}

function _renderCfgTypes() {
  const wrap = document.getElementById('config-types-body');
  if (!_cfgTypesCache.length) {
    wrap.innerHTML = '<div class="admin-empty">No request types. Add one above.</div>';
    return;
  }
  wrap.innerHTML = `
    <table class="admin-table">
      <thead><tr><th>ID</th><th>Category</th><th>Request Type</th><th>Business Impact</th><th>Urgency</th><th>Visible</th><th></th></tr></thead>
      <tbody>${_cfgTypesCache.map(t => `
        <tr>
          <td><code class="mono-val">${t.id}</code></td>
          <td>${escHtml(t.request_category)}</td>
          <td>${escHtml(t.request_type)}</td>
          <td>${t.business_impact ? escHtml(t.business_impact) : '—'}</td>
          <td>${t.urgency ? escHtml(t.urgency) : '—'}</td>
          <td>${t.is_visible !== false ? '<span class="badge-visible">Visible</span>' : '<span class="badge-hidden">Hidden</span>'}</td>
          <td class="action-cell">
            <button class="btn-tbl-secondary" onclick='openCfgTypeModal(${JSON.stringify(t)})'>Edit</button>
            <button class="btn-tbl-danger" onclick="deleteCfgType(${t.id})">Delete</button>
          </td>
        </tr>`).join('')}
      </tbody>
    </table>`;
}

async function openCfgTypeModal(type) {
  _cfgTypeEditId = type ? type.id : null;
  document.getElementById('cfgTypeModalTitle').textContent = _cfgTypeEditId ? 'Edit Request Type' : 'Add Request Type';

  if (_cfgCategoriesCache.length === 0) {
    try {
      const res = await fetch('/api/admin/config/request-categories', { headers: authHeaders() });
      if (res.ok) _cfgCategoriesCache = await res.json();
    } catch { /* non-fatal */ }
  }
  const catSel = document.getElementById('cfgTypeCategory');
  catSel.innerHTML = '<option value="">— Select category —</option>' +
    _cfgCategoriesCache.map(c =>
      `<option value="${escHtml(c.category_name)}"${type?.request_category === c.category_name ? ' selected' : ''}>${escHtml(c.category_name)}</option>`
    ).join('');

  document.getElementById('cfgTypeRequestType').value = type?.request_type ?? '';
  document.getElementById('cfgTypeBusinessImpact').value = type?.business_impact ?? '';
  document.getElementById('cfgTypeUrgency').value        = type?.urgency ?? '';
  document.getElementById('cfgTypeVisible').checked   = type ? (type.is_visible !== false) : true;
  _resetCfgModal('cfgType');
  document.getElementById('cfgTypeModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeCfgTypeModal() {
  document.getElementById('cfgTypeModal').classList.remove('open');
  document.body.style.overflow = '';
  _cfgTypeEditId = null;
}

function overlayCfgType(e) {
  if (e.target === document.getElementById('cfgTypeModal')) closeCfgTypeModal();
}

async function saveCfgType(e) {
  e.preventDefault();
  const category       = document.getElementById('cfgTypeCategory').value;
  const requestType    = document.getElementById('cfgTypeRequestType').value.trim();
  const businessImpact = document.getElementById('cfgTypeBusinessImpact').value;
  const urgency        = document.getElementById('cfgTypeUrgency').value;
  const isVisible      = document.getElementById('cfgTypeVisible').checked;
  if (!category)    { _showCfgError('cfgType', 'Category is required.'); return; }
  if (!requestType) { _showCfgError('cfgType', 'Request Type name is required.'); return; }
  _setCfgLoading('cfgType', true);
  const body = JSON.stringify({
    request_category: category, request_type: requestType, is_visible: isVisible,
    business_impact: businessImpact, urgency: urgency,
  });
  try {
    let res;
    if (_cfgTypeEditId) {
      res = await fetch(`/api/admin/config/request-types/${_cfgTypeEditId}`, {
        method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body,
      });
    } else {
      res = await fetch('/api/admin/config/request-types', {
        method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body,
      });
    }
    if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
    const wasEdit = _cfgTypeEditId;
    closeCfgTypeModal();
    showToast(`Request type ${wasEdit ? 'updated' : 'added'}.`);
    loadCfgTypes();
  } catch (err) {
    _setCfgLoading('cfgType', false);
    _showCfgError('cfgType', err.message);
  }
}

async function deleteCfgType(id) {
  if (!await showConfirm({ title: 'Delete Request Type', message: 'Delete this request type?', confirmText: 'Delete', danger: true })) return;
  try {
    const res = await fetch(`/api/admin/config/request-types/${id}`, {
      method: 'DELETE', headers: authHeaders(),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Delete failed');
    showToast('Request type deleted.');
    loadCfgTypes();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* ── Non-Software Items ── */

async function loadCfgNsi() {
  const wrap = document.getElementById('config-nsi-body');
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const res = await fetch('/api/admin/config/non-software-items', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    _cfgNsiCache = await res.json();
    _renderCfgNsi();
  } catch (err) {
    wrap.innerHTML = `<div class="admin-error">Failed: ${escHtml(err.message)}</div>`;
  }
}

function _renderCfgNsi() {
  const wrap = document.getElementById('config-nsi-body');
  if (!_cfgNsiCache.length) {
    wrap.innerHTML = '<div class="admin-empty">No non-software items. Add one above.</div>';
    return;
  }
  wrap.innerHTML = `
    <table class="admin-table">
      <thead><tr><th>ID</th><th>Category</th><th>Subcategory</th><th>Visible</th><th></th></tr></thead>
      <tbody>${_cfgNsiCache.map(n => `
        <tr>
          <td><code class="mono-val">${n.id}</code></td>
          <td>${escHtml(n.category)}</td>
          <td>${escHtml(n.subcategory)}</td>
          <td>${n.is_visible !== false ? '<span class="badge-visible">Visible</span>' : '<span class="badge-hidden">Hidden</span>'}</td>
          <td class="action-cell">
            <button class="btn-tbl-secondary" onclick='openCfgNsiModal(${JSON.stringify(n)})'>Edit</button>
            <button class="btn-tbl-danger" onclick="deleteCfgNsi(${n.id})">Delete</button>
          </td>
        </tr>`).join('')}
      </tbody>
    </table>`;
}

function openCfgNsiModal(item) {
  _cfgNsiEditId = item ? item.id : null;
  document.getElementById('cfgNsiModalTitle').textContent = _cfgNsiEditId ? 'Edit Item' : 'Add Item';
  document.getElementById('cfgNsiCategory').value    = item?.category    ?? 'Hardware';
  document.getElementById('cfgNsiSubcategory').value = item?.subcategory ?? '';
  document.getElementById('cfgNsiVisible').checked   = item ? (item.is_visible !== false) : true;
  _resetCfgModal('cfgNsi');
  document.getElementById('cfgNsiModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeCfgNsiModal() {
  document.getElementById('cfgNsiModal').classList.remove('open');
  document.body.style.overflow = '';
  _cfgNsiEditId = null;
}

function overlayCfgNsi(e) {
  if (e.target === document.getElementById('cfgNsiModal')) closeCfgNsiModal();
}

async function saveCfgNsi(e) {
  e.preventDefault();
  const category    = document.getElementById('cfgNsiCategory').value;
  const subcategory = document.getElementById('cfgNsiSubcategory').value.trim();
  const isVisible   = document.getElementById('cfgNsiVisible').checked;
  if (!subcategory) { _showCfgError('cfgNsi', 'Subcategory is required.'); return; }
  _setCfgLoading('cfgNsi', true);
  try {
    let res;
    if (_cfgNsiEditId) {
      res = await fetch(`/api/admin/config/non-software-items/${_cfgNsiEditId}`, {
        method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ category, subcategory, is_visible: isVisible }),
      });
    } else {
      res = await fetch('/api/admin/config/non-software-items', {
        method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ category, subcategory, is_visible: isVisible }),
      });
    }
    if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
    const wasEdit = _cfgNsiEditId;
    closeCfgNsiModal();
    showToast(`Item ${wasEdit ? 'updated' : 'added'}.`);
    loadCfgNsi();
  } catch (err) {
    _setCfgLoading('cfgNsi', false);
    _showCfgError('cfgNsi', err.message);
  }
}

async function deleteCfgNsi(id) {
  if (!await showConfirm({ title: 'Delete Item', message: 'Delete this item?', confirmText: 'Delete', danger: true })) return;
  try {
    const res = await fetch(`/api/admin/config/non-software-items/${id}`, {
      method: 'DELETE', headers: authHeaders(),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Delete failed');
    showToast('Item deleted.');
    loadCfgNsi();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* ── Brands ── */

async function loadCfgBrands() {
  const wrap = document.getElementById('config-brands-body');
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const res = await fetch('/api/admin/config/brands', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    _cfgBrandsCache = await res.json();
    _renderCfgBrands();
  } catch (err) {
    wrap.innerHTML = `<div class="admin-error">Failed: ${escHtml(err.message)}</div>`;
  }
}

function _renderCfgBrands() {
  const wrap = document.getElementById('config-brands-body');
  if (!_cfgBrandsCache.length) {
    wrap.innerHTML = '<div class="admin-empty">No brands. Add one above.</div>';
    return;
  }
  wrap.innerHTML = `
    <table class="admin-table">
      <thead><tr><th>Code</th><th>Initials</th><th>Name</th><th>Description</th><th></th></tr></thead>
      <tbody>${_cfgBrandsCache.map(b => `
        <tr>
          <td><code class="mono-val">${escHtml(b.brand_code)}</code></td>
          <td><code class="mono-val">${escHtml(b.brand_initial || '—')}</code></td>
          <td>${escHtml(b.brand_name)}</td>
          <td class="issue-desc-cell">${escHtml(b.brand_desc || '—')}</td>
          <td class="action-cell">
            <button class="btn-tbl-secondary" onclick='openCfgBrandModal(${JSON.stringify(b)})'>Edit</button>
            <button class="btn-tbl-danger" onclick="deleteCfgBrand('${escHtml(b.brand_code)}')">Delete</button>
          </td>
        </tr>`).join('')}
      </tbody>
    </table>`;
}

function openCfgBrandModal(brand) {
  _cfgBrandEditCode = brand ? brand.brand_code : null;
  document.getElementById('cfgBrandModalTitle').textContent = _cfgBrandEditCode ? 'Edit Brand' : 'Add Brand';
  const codeField = document.getElementById('cfgBrandCode');
  codeField.value    = brand?.brand_code ?? '';
  codeField.disabled = !!_cfgBrandEditCode;
  document.getElementById('cfgBrandInitials').value = brand?.brand_initial ?? '';
  document.getElementById('cfgBrandName').value     = brand?.brand_name    ?? '';
  document.getElementById('cfgBrandDesc').value     = brand?.brand_desc    ?? '';
  _resetCfgModal('cfgBrand');
  document.getElementById('cfgBrandModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeCfgBrandModal() {
  document.getElementById('cfgBrandModal').classList.remove('open');
  document.body.style.overflow = '';
  _cfgBrandEditCode = null;
}

function overlayCfgBrand(e) {
  if (e.target === document.getElementById('cfgBrandModal')) closeCfgBrandModal();
}

async function saveCfgBrand(e) {
  e.preventDefault();
  const code     = document.getElementById('cfgBrandCode').value.trim().toUpperCase();
  const initials = document.getElementById('cfgBrandInitials').value.trim().toUpperCase();
  const name     = document.getElementById('cfgBrandName').value.trim();
  const desc     = document.getElementById('cfgBrandDesc').value.trim();
  if (!name)     { _showCfgError('cfgBrand', 'Name is required.'); return; }
  if (!initials) { _showCfgError('cfgBrand', 'Initials are required.'); return; }
  if (!_cfgBrandEditCode && !code) { _showCfgError('cfgBrand', 'Brand Code is required.'); return; }
  _setCfgLoading('cfgBrand', true);
  try {
    let res;
    if (_cfgBrandEditCode) {
      res = await fetch(`/api/admin/config/brands/${encodeURIComponent(_cfgBrandEditCode)}`, {
        method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand_name: name, brand_initial: initials, brand_desc: desc }),
      });
    } else {
      res = await fetch('/api/admin/config/brands', {
        method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand_code: code, brand_name: name, brand_initial: initials, brand_desc: desc }),
      });
    }
    if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
    const wasEdit = _cfgBrandEditCode;
    closeCfgBrandModal();
    showToast(`Brand ${wasEdit ? 'updated' : 'added'}.`);
    loadCfgBrands();
  } catch (err) {
    _setCfgLoading('cfgBrand', false);
    _showCfgError('cfgBrand', err.message);
  }
}

async function deleteCfgBrand(code) {
  if (!await showConfirm({ title: 'Delete Brand', message: `Delete brand "${code}"?`, detail: 'This cannot be undone.', confirmText: 'Delete', danger: true })) return;
  try {
    const res = await fetch(`/api/admin/config/brands/${encodeURIComponent(code)}`, {
      method: 'DELETE', headers: authHeaders(),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Delete failed');
    showToast('Brand deleted.');
    loadCfgBrands();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* ── Departments ── */

async function loadCfgDepts() {
  const wrap = document.getElementById('config-depts-body');
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const res = await fetch('/api/admin/config/departments', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    _cfgDeptsCache = await res.json();
    _renderCfgDepts();
  } catch (err) {
    wrap.innerHTML = `<div class="admin-error">Failed: ${escHtml(err.message)}</div>`;
  }
}

function _renderCfgDepts() {
  const wrap = document.getElementById('config-depts-body');
  if (!_cfgDeptsCache.length) {
    wrap.innerHTML = '<div class="admin-empty">No departments. Add one above.</div>';
    return;
  }
  wrap.innerHTML = `
    <table class="admin-table">
      <thead><tr><th>ID</th><th>Code</th><th>Name</th><th>Description</th><th>Status</th><th></th></tr></thead>
      <tbody>${_cfgDeptsCache.map(d => `
        <tr>
          <td><code class="mono-val">${d.department_id}</code></td>
          <td><code class="mono-val">${escHtml(d.department_code)}</code></td>
          <td>${escHtml(d.department_name)}</td>
          <td class="issue-desc-cell">${escHtml(d.department_desc || '—')}</td>
          <td>${d.is_active !== false ? '<span class="badge-visible">Active</span>' : '<span class="badge-hidden">Inactive</span>'}</td>
          <td class="action-cell">
            <button class="btn-tbl-secondary" onclick="openCfgDeptModal(${d.department_id})">Edit</button>
            <button class="btn-tbl-danger" onclick="deleteCfgDept(${d.department_id})">Delete</button>
          </td>
        </tr>`).join('')}
      </tbody>
    </table>`;
}

function _renderCfgDeptSystemsGrid(currentSystems) {
  const grid = document.getElementById('cfgDeptSystemsGrid');
  if (!grid) return;
  const checked = new Set((currentSystems || []).map(n => n.toLowerCase()));
  const visible = (_systemsCache || []).filter(s => s.is_visible !== false && !s.is_task);
  if (!visible.length) {
    grid.innerHTML = '<span style="color:var(--text-muted);font-size:13px;">No systems configured yet.</span>';
    return;
  }
  const categories = ['RGMC', 'SBIC', 'NAV Sites'];
  const grouped = {};
  categories.forEach(c => { grouped[c] = []; });
  visible.forEach(s => {
    const cat = categories.includes(s.category) ? s.category : 'RGMC';
    grouped[cat].push(s);
  });
  grid.innerHTML = categories.filter(c => grouped[c].length).map(cat => `
    <div class="edit-systems-group" style="margin-bottom:10px;">
      <div class="edit-systems-cat-label" style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--text-muted);margin-bottom:4px;">${escHtml(cat)}</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px 14px;">
        ${grouped[cat].map(s => `
          <label class="edit-systems-item" style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:13px;">
            <input type="checkbox" name="dept_sys" value="${escHtml(s.name)}" ${checked.has(s.name.toLowerCase()) ? 'checked' : ''}>
            <span>${escHtml(s.name)}</span>
          </label>`).join('')}
      </div>
    </div>`).join('');
}

async function openCfgDeptModal(deptOrId) {
  const dept = typeof deptOrId === 'number'
    ? (_cfgDeptsCache.find(d => d.department_id === deptOrId) ?? null)
    : deptOrId;
  _cfgDeptEditId = dept ? dept.department_id : null;
  document.getElementById('cfgDeptModalTitle').textContent = _cfgDeptEditId ? 'Edit Department' : 'Add Department';
  const codeField = document.getElementById('cfgDeptCode');
  codeField.value    = dept?.department_code ?? '';
  codeField.disabled = !!_cfgDeptEditId;
  document.getElementById('cfgDeptName').value    = dept?.department_name ?? '';
  document.getElementById('cfgDeptDesc').value    = dept?.department_desc ?? '';
  document.getElementById('cfgDeptActive').checked = dept ? (dept.is_active !== false) : true;
  if (!_systemsCache || !_systemsCache.length) {
    try {
      const r = await fetch('/api/admin/systems', { headers: authHeaders() });
      if (r.ok) _systemsCache = await r.json();
    } catch { /* non-fatal */ }
  }
  _renderCfgDeptSystemsGrid(dept?.systems_needed ?? []);
  _resetCfgModal('cfgDept');
  document.getElementById('cfgDeptModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeCfgDeptModal() {
  document.getElementById('cfgDeptModal').classList.remove('open');
  document.body.style.overflow = '';
  _cfgDeptEditId = null;
}

function overlayCfgDept(e) {
  if (e.target === document.getElementById('cfgDeptModal')) closeCfgDeptModal();
}

async function saveCfgDept(e) {
  e.preventDefault();
  const code     = document.getElementById('cfgDeptCode').value.trim().toUpperCase();
  const name     = document.getElementById('cfgDeptName').value.trim();
  const desc     = document.getElementById('cfgDeptDesc').value.trim() || null;
  const isActive = document.getElementById('cfgDeptActive').checked;
  const systems_needed = Array.from(
    document.querySelectorAll('#cfgDeptSystemsGrid input[name="dept_sys"]:checked')
  ).map(cb => cb.value);
  if (!name) { _showCfgError('cfgDept', 'Name is required.'); return; }
  if (!_cfgDeptEditId && !code) { _showCfgError('cfgDept', 'Code is required.'); return; }
  _setCfgLoading('cfgDept', true);
  try {
    let res;
    if (_cfgDeptEditId) {
      res = await fetch(`/api/admin/config/departments/${_cfgDeptEditId}`, {
        method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ department_name: name, department_desc: desc, is_active: isActive, systems_needed }),
      });
    } else {
      res = await fetch('/api/admin/config/departments', {
        method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ department_code: code, department_name: name, department_desc: desc, is_active: isActive, systems_needed }),
      });
    }
    if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
    const wasEdit = _cfgDeptEditId;
    closeCfgDeptModal();
    showToast(`Department ${wasEdit ? 'updated' : 'added'}.`);
    loadCfgDepts();
    _loadAdminDepartments();
  } catch (err) {
    _setCfgLoading('cfgDept', false);
    _showCfgError('cfgDept', err.message);
  }
}

async function deleteCfgDept(id) {
  if (!await showConfirm({ title: 'Delete Department', message: 'Delete this department?', detail: 'Users with this department assigned may be affected.', confirmText: 'Delete', danger: true })) return;
  try {
    const res = await fetch(`/api/admin/config/departments/${id}`, {
      method: 'DELETE', headers: authHeaders(),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Delete failed');
    showToast('Department deleted.');
    loadCfgDepts();
    _loadAdminDepartments();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* ── Actions ── */

async function loadCfgActions() {
  const wrap = document.getElementById('config-actions-body');
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const res = await fetch('/api/admin/config/actions', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    _cfgActionsCache = await res.json();
    _renderCfgActions();
  } catch (err) {
    wrap.innerHTML = `<div class="admin-error">Failed: ${escHtml(err.message)}</div>`;
  }
}

function _renderCfgActions() {
  const wrap = document.getElementById('config-actions-body');
  if (!_cfgActionsCache.length) {
    wrap.innerHTML = '<div class="admin-empty">No actions defined. Add one above.</div>';
    return;
  }
  wrap.innerHTML = `
    <table class="admin-table">
      <thead><tr><th>ID</th><th>Code</th><th>Name</th><th>Description</th><th>Active</th><th></th></tr></thead>
      <tbody>${_cfgActionsCache.map(a => `
        <tr>
          <td><code class="mono-val">${a.action_id}</code></td>
          <td><code class="mono-val">${escHtml(a.action_code)}</code></td>
          <td>${escHtml(a.action_name)}</td>
          <td class="issue-desc-cell">${escHtml(a.action_desc || '—')}</td>
          <td>${a.is_active !== false ? '<span class="badge-visible">Active</span>' : '<span class="badge-hidden">Inactive</span>'}</td>
          <td class="action-cell">
            <button class="btn-tbl-secondary" onclick='openCfgActionModal(${JSON.stringify(a)})'>Edit</button>
            <button class="btn-tbl-danger" onclick="deleteCfgAction(${a.action_id})">Delete</button>
          </td>
        </tr>`).join('')}
      </tbody>
    </table>`;
}

function openCfgActionModal(action) {
  _cfgActionEditId = action ? action.action_id : null;
  document.getElementById('cfgActionModalTitle').textContent = _cfgActionEditId ? 'Edit Action' : 'Add Action';
  document.getElementById('cfgActionCode').value    = action?.action_code ?? '';
  document.getElementById('cfgActionName').value    = action?.action_name ?? '';
  document.getElementById('cfgActionDesc').value    = action?.action_desc ?? '';
  document.getElementById('cfgActionActive').checked = action ? (action.is_active !== false) : true;
  _resetCfgModal('cfgAction');
  document.getElementById('cfgActionModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeCfgActionModal() {
  document.getElementById('cfgActionModal').classList.remove('open');
  document.body.style.overflow = '';
  _cfgActionEditId = null;
}

function overlayCfgAction(e) {
  if (e.target === document.getElementById('cfgActionModal')) closeCfgActionModal();
}

async function saveCfgAction(e) {
  e.preventDefault();
  const code     = document.getElementById('cfgActionCode').value.trim().toUpperCase();
  const name     = document.getElementById('cfgActionName').value.trim();
  const desc     = document.getElementById('cfgActionDesc').value.trim() || null;
  const isActive = document.getElementById('cfgActionActive').checked;
  if (!name) { _showCfgError('cfgAction', 'Action name is required.'); return; }
  if (!code) { _showCfgError('cfgAction', 'Code is required.'); return; }
  _setCfgLoading('cfgAction', true);
  try {
    let res;
    if (_cfgActionEditId) {
      res = await fetch(`/api/admin/config/actions/${_cfgActionEditId}`, {
        method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ action_name: name, action_code: code, action_desc: desc, is_active: isActive }),
      });
    } else {
      res = await fetch('/api/admin/config/actions', {
        method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ action_name: name, action_code: code, action_desc: desc, is_active: isActive }),
      });
    }
    if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
    const wasEdit = _cfgActionEditId;
    closeCfgActionModal();
    showToast(`Action ${wasEdit ? 'updated' : 'added'}.`);
    loadCfgActions();
    _actionsCache = null; // invalidate resolution actions cache
  } catch (err) {
    _setCfgLoading('cfgAction', false);
    _showCfgError('cfgAction', err.message);
  }
}

async function deleteCfgAction(id) {
  if (!await showConfirm({ title: 'Delete Action', message: 'Delete this action?', detail: 'It will no longer appear in resolution checklists.', confirmText: 'Delete', danger: true })) return;
  try {
    const res = await fetch(`/api/admin/config/actions/${id}`, {
      method: 'DELETE', headers: authHeaders(),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Delete failed');
    showToast('Action deleted.');
    loadCfgActions();
    _actionsCache = null; // invalidate resolution actions cache
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

function _buildPrintHtml(dev, opts = {}) {
  const { includeHeader = true, includeBranding = true, dateFrom = '', dateTo = '' } = opts;
  const fullName    = [dev.first_name, dev.last_name].filter(Boolean).join(' ') || dev.username;
  const displayName = dev.display_name || fullName;
  const today       = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const dateRangeLabel = (dateFrom || dateTo)
    ? ` · ${dateFrom || '…'} to ${dateTo || '…'}`
    : '';

  const infoRows = [
    ['Email',      dev.email],
    ['Company',    dev.company],
    ['Department', dev.department],
    ['Position',   dev.position],
  ].filter(([, v]) => v).map(([l, v]) =>
    `<tr><td style="padding:4px 12px 4px 0;color:#64748b;font-weight:600;white-space:nowrap">${escHtml(l)}</td><td style="padding:4px 0">${escHtml(v)}</td></tr>`
  ).join('');

  const metricCells = [...DP_STATUSES.map(s => {
    const n = dev.counts[s] || 0;
    return `<td style="text-align:center;padding:8px 12px;border:1px solid #e2e8f0">
      <div style="font-size:22px;font-weight:700;color:${DP_STAT_COLOR[s]}">${n}</div>
      <div style="font-size:11px;color:#64748b;margin-top:2px">${DP_STAT_LABEL[s]}</div>
    </td>`;
  }), `<td style="text-align:center;padding:8px 12px;border:1px solid #e2e8f0;background:#f8fafc">
    <div style="font-size:22px;font-weight:700;color:#1e293b">${dev.counts.total}</div>
    <div style="font-size:11px;color:#64748b;margin-top:2px">Total</div>
  </td>`].join('');

  const systemsHtml = dev.systems.length
    ? dev.systems.map(s => `<span style="display:inline-block;background:#eff6ff;color:#2563eb;border-radius:4px;padding:2px 8px;margin:2px;font-size:12px">${escHtml(s)}</span>`).join('')
    : '<span style="color:#94a3b8">None recorded</span>';

  const fmtDate = d => d ? String(d).slice(0, 10) : '—';

  const _pBadge = (color, bg, text) =>
    `<span style="background:${bg};color:${color};padding:2px 8px;border-radius:12px;font-size:11px;font-weight:600;white-space:nowrap">${escHtml(text)}</span>`;

  const itemRows = dev.items.map((it, i) => {
    const clr = DP_STAT_COLOR[it.status] || '#6b7280';
    return `<tr style="border-bottom:1px solid #f1f5f9">
      <td style="padding:5px 8px;color:#94a3b8;font-size:12px">${i + 1}</td>
      <td style="padding:5px 8px;font-weight:500">${escHtml(it.title || '—')}</td>
      <td style="padding:5px 8px;color:#64748b;font-size:12px">${escHtml(it.dev_item_type || '—')}</td>
      <td style="padding:5px 8px;color:#64748b;font-size:12px">${escHtml(it.system_name || '—')}</td>
      <td style="padding:5px 8px">${_pBadge(clr, DP_STAT_BG[it.status] || '#f3f4f6', it.status || '—')}</td>
      <td style="padding:5px 8px;color:#64748b;font-size:12px">${fmtDate(it.start_date)}</td>
      <td style="padding:5px 8px;color:#64748b;font-size:12px">${fmtDate(it.estimated_end_date)}</td>
      <td style="padding:5px 8px;color:#64748b;font-size:12px">${fmtDate(it.actual_end_date)}</td>
    </tr>`;
  }).join('');

  const TASK_STATUS_COLOR = { completed: '#16a34a', 'in-progress': '#2563eb', pending: '#d97706', cancelled: '#dc2626' };
  const TASK_STATUS_BG    = { completed: '#f0fdf4', 'in-progress': '#eff6ff', pending: '#fffbeb', cancelled: '#fef2f2' };

  const taskRows = (dev.tasks || []).map((t, i) => {
    const clr = TASK_STATUS_COLOR[t.status] || '#6b7280';
    const bg  = TASK_STATUS_BG[t.status]    || '#f3f4f6';
    return `<tr style="border-bottom:1px solid #f1f5f9">
      <td style="padding:5px 8px;color:#94a3b8;font-size:12px">${i + 1}</td>
      <td style="padding:5px 8px;font-weight:500">${escHtml(t.task_name || '—')}</td>
      <td style="padding:5px 8px;color:#64748b;font-size:12px">${escHtml(t.task_type || '—')}</td>
      <td style="padding:5px 8px">${_pBadge(clr, bg, t.status || '—')}</td>
      <td style="padding:5px 8px;color:#64748b;font-size:12px">${fmtDate(t.start_date)}</td>
      <td style="padding:5px 8px;color:#64748b;font-size:12px">${fmtDate(t.estimated_end_date)}</td>
      <td style="padding:5px 8px;color:#64748b;font-size:12px">${fmtDate(t.actual_end_date)}</td>
    </tr>`;
  }).join('');

  const PRIORITY_COLOR = { high: '#dc2626', medium: '#d97706', low: '#2563eb' };
  const PRIORITY_BG    = { high: '#fef2f2', medium: '#fffbeb', low: '#eff6ff' };
  const ISSUE_STATUS_COLOR = { resolved: '#16a34a', open: '#d97706', closed: '#6b7280', 'in-progress': '#2563eb' };
  const ISSUE_STATUS_BG    = { resolved: '#f0fdf4', open: '#fffbeb', closed: '#f3f4f6', 'in-progress': '#eff6ff' };

  const issueRows = (dev.issues || []).map((iss, i) => {
    const pKey  = (iss.priority || '').toLowerCase();
    const sKey  = (iss.status   || '').toLowerCase();
    const pClr  = PRIORITY_COLOR[pKey]    || '#6b7280';
    const pBg   = PRIORITY_BG[pKey]       || '#f3f4f6';
    const sClr  = ISSUE_STATUS_COLOR[sKey] || '#6b7280';
    const sBg   = ISSUE_STATUS_BG[sKey]    || '#f3f4f6';
    return `<tr style="border-bottom:1px solid #f1f5f9">
      <td style="padding:5px 8px;color:#94a3b8;font-size:12px">${i + 1}</td>
      <td style="padding:5px 8px;color:#64748b;font-size:12px;white-space:nowrap">${escHtml(iss.ticket_number || '—')}</td>
      <td style="padding:5px 8px;font-weight:500">${escHtml(iss.title || '—')}</td>
      <td style="padding:5px 8px;color:#64748b;font-size:12px">${escHtml(iss.site_name || '—')}</td>
      <td style="padding:5px 8px;color:#64748b;font-size:12px">${escHtml(iss.request_category || '—')}</td>
      <td style="padding:5px 8px">${_pBadge(pClr, pBg, iss.priority || '—')}</td>
      <td style="padding:5px 8px">${_pBadge(sClr, sBg, iss.status   || '—')}</td>
      <td style="padding:5px 8px;color:#64748b;font-size:12px">${fmtDate(iss.created_at)}</td>
    </tr>`;
  }).join('');

  const badges = [
    dev.is_admin     ? '<span style="background:#fef2f2;color:#dc2626;padding:2px 8px;border-radius:12px;font-size:11px;font-weight:600;margin-right:4px">Admin</span>'  : '',
    dev.is_developer ? '<span style="background:#eff6ff;color:#2563eb;padding:2px 8px;border-radius:12px;font-size:11px;font-weight:600">Developer</span>' : '',
  ].join('');

  // GitHub metrics — plain text only (no widget images) so the report prints cleanly.
  let githubHtml = '';
  if (dev.github_username) {
    const gp = dev.github_profile || {};
    const ghRows = [
      ['GitHub Handle', `@${dev.github_username}`],
      ['Name',          gp.name],
      ['Bio',           gp.bio],
      ['Company',       gp.company],
      ['Location',      gp.location],
      ['Public Repos',  gp.public_repos != null ? String(gp.public_repos) : null],
      ['Followers',     gp.followers    != null ? String(gp.followers)    : null],
      ['Following',     gp.following    != null ? String(gp.following)    : null],
      ['Profile URL',   gp.html_url || `https://github.com/${dev.github_username}`],
    ].filter(([, v]) => v).map(([l, v]) =>
      `<tr><td style="padding:4px 12px 4px 0;color:#64748b;font-weight:600;white-space:nowrap;vertical-align:top">${escHtml(l)}</td><td style="padding:4px 0">${escHtml(v)}</td></tr>`
    ).join('');
    githubHtml = `<div style="margin-bottom:24px">
      <div style="font-size:13px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:10px">GitHub</div>
      <table>${ghRows}</table>
    </div>`;
  }

  return `<div style="font-family:Arial,sans-serif;max-width:900px;margin:0 auto;padding:32px 24px;color:#1e293b">
    ${includeHeader ? `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:24px;padding-bottom:16px;border-bottom:2px solid #e2e8f0">
      <div>
        <div style="font-size:22px;font-weight:700;margin-bottom:4px">${escHtml(displayName)}</div>
        <div style="margin-bottom:6px">${badges}</div>
        ${infoRows ? `<table style="margin-top:8px">${infoRows}</table>` : ''}
      </div>
      ${includeBranding ? `<div style="text-align:right;color:#94a3b8;font-size:12px">
        <div style="font-size:16px;font-weight:700;color:#1e293b;margin-bottom:4px">Performance Report</div>
        <div>Generated: ${today}${escHtml(dateRangeLabel)}</div>
        <div>RGMC Gateway</div>
      </div>` : `<div style="text-align:right;color:#94a3b8;font-size:12px">
        <div style="font-size:14px;font-weight:600;color:#1e293b">Performance Report</div>
        ${dateRangeLabel ? `<div>${escHtml(dateRangeLabel.replace(' · ', ''))}</div>` : ''}
      </div>`}
    </div>

    <div style="margin-bottom:24px">
      <div style="font-size:13px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:12px">Performance Metrics</div>
      <table style="border-collapse:collapse;width:auto"><tr>${metricCells}</tr></table>
    </div>

    <div style="margin-bottom:24px">
      <div style="font-size:13px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:10px">Systems Handled (${dev.systems.length})</div>
      <div>${systemsHtml}</div>
    </div>` : `
    <div style="margin-bottom:20px;padding-bottom:12px;border-bottom:2px solid #e2e8f0;display:flex;justify-content:space-between;align-items:baseline">
      <div style="font-size:18px;font-weight:700">${escHtml(displayName)}</div>
      <div style="font-size:12px;color:#94a3b8">${dateRangeLabel ? escHtml(dateRangeLabel.replace(' · ', '')) : 'Performance Report'}</div>
    </div>`}

    ${githubHtml}

    <div style="margin-bottom:24px">
      <div style="font-size:13px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:10px">Dev Items (${dev.items.length})</div>
      ${dev.items.length ? `<table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr style="border-bottom:2px solid #e2e8f0">
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">#</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Title</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Type</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">System</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Status</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Started</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Est. End</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Actual End</th>
        </tr></thead>
        <tbody>${itemRows}</tbody>
      </table>` : '<span style="color:#94a3b8">No items assigned.</span>'}
    </div>

    <div style="margin-bottom:24px">
      <div style="font-size:13px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:10px">Tasks (${(dev.tasks || []).length})</div>
      ${(dev.tasks || []).length ? `<table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr style="border-bottom:2px solid #e2e8f0">
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">#</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Task Name</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Type</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Status</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Started</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Est. End</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Actual End</th>
        </tr></thead>
        <tbody>${taskRows}</tbody>
      </table>` : '<span style="color:#94a3b8">No tasks assigned.</span>'}
    </div>

    <div>
      <div style="font-size:13px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:10px">Issues (${(dev.issues || []).length})</div>
      ${(dev.issues || []).length ? `<table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr style="border-bottom:2px solid #e2e8f0">
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">#</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Ticket #</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Title</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">System</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Category</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Priority</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Status</th>
          <th style="padding:6px 8px;text-align:left;color:#64748b;font-weight:600">Created</th>
        </tr></thead>
        <tbody>${issueRows}</tbody>
      </table>` : '<span style="color:#94a3b8">No issues assigned.</span>'}
    </div>
  </div>`;
}

/* ── Admin Tour ── */

const ADMIN_TOUR_SLIDES = 9;
/* ── Mobile sidebar toggle ── */
function toggleAdminSidebar() {
  const sidebar   = document.getElementById('adminSidebar');
  const backdrop  = document.getElementById('adminSidebarBackdrop');
  const isOpen    = sidebar?.classList.contains('mobile-open');
  sidebar?.classList.toggle('mobile-open');
  backdrop?.classList.toggle('active');
  document.body.style.overflow = isOpen ? '' : 'hidden';
}

function closeAdminSidebar() {
  document.getElementById('adminSidebar')?.classList.remove('mobile-open');
  document.getElementById('adminSidebarBackdrop')?.classList.remove('active');
  document.body.style.overflow = '';
}

/* Close sidebar when a nav item is clicked on mobile */
document.addEventListener('click', e => {
  const sidebar = document.getElementById('adminSidebar');
  if (!sidebar?.classList.contains('mobile-open')) return;
  if (e.target.closest('.admin-sb-item') && !e.target.closest('.admin-sb-mobile-close')) {
    closeAdminSidebar();
  }
});

const ADMIN_TOUR_KEY    = 'rgmc_admin_tour_done';
let   _adminTourSlide   = 0;
let   _adminTourEnterTimer = null;

function adminTourShow() {
  _adminTourSlide = 0;
  _adminTourRender();
  document.getElementById('adminTourOverlay')?.classList.add('open');
  document.body.style.overflow = 'hidden';
  _initAdminTourSwipe();
}

let _adminTourDragStart = null;

function _initAdminTourSwipe() {
  const vp = document.querySelector('#adminTourOverlay .tour-viewport');
  if (!vp || vp.dataset.swipeReady) return;
  vp.dataset.swipeReady = '1';

  vp.addEventListener('touchstart', e => {
    _adminTourDragStart = e.touches[0].clientX;
  }, { passive: true });
  vp.addEventListener('touchend', e => {
    if (_adminTourDragStart === null) return;
    const dx = e.changedTouches[0].clientX - _adminTourDragStart;
    if (Math.abs(dx) > 48) (dx < 0 ? adminTourGoNext : adminTourGoBack)();
    _adminTourDragStart = null;
  }, { passive: true });

  vp.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch') return;
    if (e.target.closest('button, a, input, select')) return;
    _adminTourDragStart = e.clientX;
    vp.setPointerCapture(e.pointerId);
  });
  vp.addEventListener('pointerup', e => {
    if (_adminTourDragStart === null || e.pointerType === 'touch') return;
    const dx = e.clientX - _adminTourDragStart;
    if (Math.abs(dx) > 48) (dx < 0 ? adminTourGoNext : adminTourGoBack)();
    _adminTourDragStart = null;
  });
}

function adminTourDismiss() {
  document.getElementById('adminTourOverlay')?.classList.remove('open');
  document.body.style.overflow = '';
}

function adminTourGoTo(index) {
  _adminTourSlide = Math.max(0, Math.min(ADMIN_TOUR_SLIDES - 1, index));
  _adminTourRender();
}

function adminTourGoNext() {
  if (_adminTourSlide < ADMIN_TOUR_SLIDES - 1) adminTourGoTo(_adminTourSlide + 1);
}

function adminTourGoBack() {
  if (_adminTourSlide > 0) adminTourGoTo(_adminTourSlide - 1);
}

function _adminTourRender() {
  const track = document.getElementById('adminTourTrack');
  if (track) {
    track.style.transform = `translateX(-${_adminTourSlide * 100}%)`;
    clearTimeout(_adminTourEnterTimer);
    track.querySelectorAll('.tour-slide').forEach(s => s.classList.remove('entering'));
    const incoming = track.children[_adminTourSlide];
    if (incoming) {
      _adminTourEnterTimer = setTimeout(() => incoming.classList.add('entering'), 40);
    }
  }

  const dotsEl = document.getElementById('adminTourDots');
  if (dotsEl) {
    dotsEl.innerHTML = Array.from({ length: ADMIN_TOUR_SLIDES }, (_, i) =>
      `<span class="tour-dot${i === _adminTourSlide ? ' active' : ''}" onclick="adminTourGoTo(${i})" aria-label="Slide ${i + 1}"></span>`
    ).join('');
  }

  const backBtn = document.getElementById('adminTourBack');
  if (backBtn) backBtn.classList.toggle('hidden', _adminTourSlide === 0);

  const nextBtn = document.getElementById('adminTourNext');
  if (nextBtn) {
    const isLast = _adminTourSlide === ADMIN_TOUR_SLIDES - 1;
    nextBtn.style.display = '';
    if (isLast) {
      nextBtn.innerHTML = 'Exit Tour <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="width:13px;height:13px;"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
      nextBtn.onclick = adminTourDismiss;
    } else {
      nextBtn.innerHTML = 'Next <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="width:13px;height:13px;"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
      nextBtn.onclick = adminTourGoNext;
    }
  }

  const skipBtn = document.getElementById('adminTourSkip');
  if (skipBtn) skipBtn.style.visibility = _adminTourSlide === ADMIN_TOUR_SLIDES - 1 ? 'hidden' : '';
}

document.addEventListener('keydown', e => {
  if (document.getElementById('adminTourOverlay')?.classList.contains('open')) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); adminTourGoNext(); return; }
    if (e.key === 'ArrowLeft'  || e.key === 'ArrowUp')   { e.preventDefault(); adminTourGoBack(); return; }
    if (e.key === 'Escape') { adminTourDismiss(); return; }
  }
});

/* ── Issue Share Modal ── */
function openIssueShareModal() {
  const issue = _issuesCache.find(i => i.id === _editingIssueId);
  if (!issue) return;

  const url    = window.location.origin + '/admin/issues/' + encodeURIComponent(issue.id);
  const ref    = issue.ticket_number || 'Ticket';
  const title  = issue.title || _descPreview(issue.description, 48);
  const sub    = ref + (title ? ' — ' + title : '');
  const msgTxt = ref + '\n' + url;

  document.getElementById('issShareModalSub').textContent = sub;
  document.getElementById('issShareLinkInput').value      = url;
  document.getElementById('issShareCopied').classList.remove('visible');
  document.getElementById('issShareCopyBtn').textContent  = 'Copy';

  document.getElementById('issShareWa').href        = 'https://api.whatsapp.com/send?text='       + encodeURIComponent(msgTxt);
  document.getElementById('issShareViber').href     = 'viber://forward?text='                     + encodeURIComponent(msgTxt);
  document.getElementById('issShareTg').href        = 'https://t.me/share/url?url='               + encodeURIComponent(url) + '&text=' + encodeURIComponent(ref);
  document.getElementById('issShareEmail').href     = 'mailto:?subject='                          + encodeURIComponent(ref) + '&body=' + encodeURIComponent('Ticket link:\n' + url);
  document.getElementById('issShareTeams').href     = 'https://teams.microsoft.com/share?href='   + encodeURIComponent(url) + '&msgText=' + encodeURIComponent(ref);
  document.getElementById('issShareMessenger').href = 'fb-messenger://share?link='                + encodeURIComponent(url);

  document.getElementById('issShareModal').classList.add('active');
  document.body.style.overflow = 'hidden';

  const _issQrEl = document.getElementById('issShareQr');
  if (_issQrEl) {
    try {
      const _qr = qrcode(0, 'M');
      _qr.addData(url);
      _qr.make();
      _issQrEl.innerHTML = _qr.createSvgTag(4, 4);
    } catch(_e) { _issQrEl.innerHTML = ''; }
  }

  navigator.clipboard.writeText(url).then(() => {
    document.getElementById('issShareCopied').classList.add('visible');
  }).catch(() => {});
}

function closeIssShareModal() {
  document.getElementById('issShareModal').classList.remove('active');
  document.body.style.overflow = '';
}

function copyIssShareLink() {
  const url = document.getElementById('issShareLinkInput').value;
  navigator.clipboard.writeText(url).then(() => {
    document.getElementById('issShareCopied').classList.add('visible');
    const btn = document.getElementById('issShareCopyBtn');
    btn.textContent = 'Copied!';
    setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
  }).catch(() => {
    const input = document.getElementById('issShareLinkInput');
    input.select();
    document.execCommand('copy');
  });
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closeIssShareModal(); closeCfShareModal(); closeSysShareModal(); }
});

/* ── System Share / QR Modal ── */
let _sysShareSystem  = null;
let _sysShareUrlKind = 'primary';

function openSysShareModal(system) {
  _sysShareSystem  = system;
  _sysShareUrlKind = system.primary_url ? 'primary' : 'backup';

  const hasBoth = !!(system.primary_url && system.backup_url);
  document.getElementById('sysShareUrlToggle').style.display      = hasBoth ? '' : 'none';
  document.getElementById('sysShareOptPrimary').style.display     = system.primary_url ? '' : 'none';
  document.getElementById('sysShareOptBackup').style.display      = system.backup_url  ? '' : 'none';
  document.getElementById('sysShareModalSub').textContent         = system.name || 'System';

  document.getElementById('sysShareModal').classList.add('active');
  document.body.style.overflow = 'hidden';
  _renderSysShare();
}

function setSysShareUrl(kind) {
  _sysShareUrlKind = kind;
  _renderSysShare();
}

function _renderSysShare() {
  const system = _sysShareSystem;
  if (!system) return;

  document.getElementById('sysShareOptPrimary').classList.toggle('active', _sysShareUrlKind === 'primary');
  document.getElementById('sysShareOptBackup').classList.toggle('active', _sysShareUrlKind === 'backup');

  const url    = (_sysShareUrlKind === 'backup' ? system.backup_url : system.primary_url) || '';
  const name   = system.name || 'System';
  const msgTxt = name + '\n' + url;

  document.getElementById('sysShareLinkInput').value     = url;
  document.getElementById('sysShareCopied').classList.remove('visible');
  document.getElementById('sysShareCopyBtn').textContent = 'Copy';

  document.getElementById('sysShareWa').href        = 'https://api.whatsapp.com/send?text='     + encodeURIComponent(msgTxt);
  document.getElementById('sysShareViber').href     = 'viber://forward?text='                   + encodeURIComponent(msgTxt);
  document.getElementById('sysShareTg').href        = 'https://t.me/share/url?url='             + encodeURIComponent(url) + '&text=' + encodeURIComponent(name);
  document.getElementById('sysShareEmail').href     = 'mailto:?subject='                        + encodeURIComponent(name) + '&body=' + encodeURIComponent('System link:\n' + url);
  document.getElementById('sysShareTeams').href     = 'https://teams.microsoft.com/share?href=' + encodeURIComponent(url) + '&msgText=' + encodeURIComponent(name);
  document.getElementById('sysShareMessenger').href = 'fb-messenger://share?link='              + encodeURIComponent(url);

  const qrEl = document.getElementById('sysShareQr');
  if (qrEl) {
    qrEl.innerHTML = '';
    if (url) {
      try {
        const qr = qrcode(0, 'M');
        qr.addData(url);
        qr.make();
        qrEl.innerHTML = qr.createSvgTag(4, 4);
      } catch (_e) { /* ignore — QR stays blank */ }
    }
  }

  if (url) {
    navigator.clipboard.writeText(url).then(() => {
      document.getElementById('sysShareCopied').classList.add('visible');
    }).catch(() => {});
  }
}

function closeSysShareModal() {
  document.getElementById('sysShareModal').classList.remove('active');
  document.body.style.overflow = '';
}

function copySysShareLink() {
  const url = document.getElementById('sysShareLinkInput').value;
  if (!url) return;
  navigator.clipboard.writeText(url).then(() => {
    document.getElementById('sysShareCopied').classList.add('visible');
    const btn = document.getElementById('sysShareCopyBtn');
    btn.textContent = 'Copied!';
    setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
  }).catch(() => {
    const input = document.getElementById('sysShareLinkInput');
    input.select();
    document.execCommand('copy');
  });
}

/* ── Common Fix Share Modal ── */
function openCfShareModal(fixId) {
  const fix = (_cfCache || []).find(f => f.fix_id === fixId);
  if (!fix) return;

  const url    = window.location.origin + '/fixes/' + encodeURIComponent(fix.fix_id);
  const label  = fix.fix_name || 'Common Fix';
  const system = fix.system_name ? fix.system_name + ' — ' : '';
  const sub    = system + label;
  const msgTxt = label + '\n' + url;

  document.getElementById('cfShareModalSub').textContent = sub;
  document.getElementById('cfShareLinkInput').value      = url;
  document.getElementById('cfShareCopied').classList.remove('visible');
  document.getElementById('cfShareCopyBtn').textContent  = 'Copy';

  document.getElementById('cfShareWa').href        = 'https://api.whatsapp.com/send?text='       + encodeURIComponent(msgTxt);
  document.getElementById('cfShareViber').href     = 'viber://forward?text='                     + encodeURIComponent(msgTxt);
  document.getElementById('cfShareTg').href        = 'https://t.me/share/url?url='               + encodeURIComponent(url) + '&text=' + encodeURIComponent(label);
  document.getElementById('cfShareEmail').href     = 'mailto:?subject='                          + encodeURIComponent(label) + '&body=' + encodeURIComponent('Common fix link:\n' + url);
  document.getElementById('cfShareTeams').href     = 'https://teams.microsoft.com/share?href='   + encodeURIComponent(url) + '&msgText=' + encodeURIComponent(label);
  document.getElementById('cfShareMessenger').href = 'fb-messenger://share?link='                + encodeURIComponent(url);

  document.getElementById('cfShareModal').classList.add('active');
  document.body.style.overflow = 'hidden';

  navigator.clipboard.writeText(url).then(() => {
    document.getElementById('cfShareCopied').classList.add('visible');
  }).catch(() => {});
}

function closeCfShareModal() {
  document.getElementById('cfShareModal').classList.remove('active');
  document.body.style.overflow = '';
}

function copyCfShareLink() {
  const url = document.getElementById('cfShareLinkInput').value;
  navigator.clipboard.writeText(url).then(() => {
    document.getElementById('cfShareCopied').classList.add('visible');
    const btn = document.getElementById('cfShareCopyBtn');
    btn.textContent = 'Copied!';
    setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
  }).catch(() => {
    const input = document.getElementById('cfShareLinkInput');
    input.select();
    document.execCommand('copy');
  });
}

/* ════════════════════════════════════════════════════════════════
   COMMON FIXES
   ════════════════════════════════════════════════════════════════ */

/* ── File type helpers ── */
function _cfIsImage(name) {
  return /\.(jpg|jpeg|png|gif|webp|svg|bmp)$/i.test(name);
}

function _cfFileExt(name) {
  return (name.split('.').pop() || '').toLowerCase();
}

function _cfFileIcon(ext) {
  const map = {
    pdf:  { color: '#ef4444', bg: '#ef444418' },
    doc:  { color: '#3b82f6', bg: '#3b82f618' },
    docx: { color: '#3b82f6', bg: '#3b82f618' },
    xls:  { color: '#22c55e', bg: '#22c55e18' },
    xlsx: { color: '#22c55e', bg: '#22c55e18' },
    csv:  { color: '#22c55e', bg: '#22c55e18' },
    ppt:  { color: '#f97316', bg: '#f9731618' },
    pptx: { color: '#f97316', bg: '#f9731618' },
    zip:  { color: '#a855f7', bg: '#a855f718' },
    rar:  { color: '#a855f7', bg: '#a855f718' },
    '7z': { color: '#a855f7', bg: '#a855f718' },
    txt:  { color: '#94a3b8', bg: '#94a3b818' },
    mp4:  { color: '#ec4899', bg: '#ec489918' },
    mov:  { color: '#ec4899', bg: '#ec489918' },
    mp3:  { color: '#8b5cf6', bg: '#8b5cf618' },
  };
  return map[ext] || { color: '#6b7280', bg: '#6b728018' };
}

function _cfBlobUrl(file) {
  if (!_cfBlobUrls.has(file)) _cfBlobUrls.set(file, URL.createObjectURL(file));
  return _cfBlobUrls.get(file);
}

function _cfCleanName(url) {
  return decodeURIComponent(url.split('/').pop().replace(/^\d+_/, ''));
}

/* ── Attachment card HTML builders ── */
function _cfImageCard({ src, name, removeOnclick, savedTag, clickOnclick }) {
  const zoomSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
  return `<div class="cf-attach-card cf-attach-card--image"${clickOnclick ? ` onclick="${clickOnclick}"` : ''} title="${escHtml(name)}">
    <div class="cf-attach-thumb" style="background-image:url('${escHtml(src)}')">
      ${savedTag ? '<span class="cf-attach-saved-tag">Saved</span>' : ''}
      <div class="cf-attach-zoom-icon">${zoomSvg}</div>
      ${removeOnclick ? `<button class="cf-attach-card-remove" type="button" onclick="event.stopPropagation();${removeOnclick}" title="Remove">&times;</button>` : ''}
    </div>
    <div class="cf-attach-card-name">${escHtml(name)}</div>
  </div>`;
}

function _cfFileCard({ ext, name, removeOnclick, savedTag, clickOnclick }) {
  const { color, bg } = _cfFileIcon(ext);
  const fileSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="${escHtml(color)}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><polyline points="13 2 13 9 20 9"/></svg>`;
  return `<div class="cf-attach-card cf-attach-card--file"${clickOnclick ? ` onclick="${clickOnclick}"` : ''} title="${escHtml(name)}" style="cursor:${clickOnclick ? 'pointer' : 'default'}">
    <div class="cf-attach-file-body" style="background:${escHtml(bg)}">
      ${savedTag ? '<span class="cf-attach-saved-tag">Saved</span>' : ''}
      ${fileSvg}
      <span class="cf-attach-file-ext" style="color:${escHtml(color)};background:${escHtml(color)}22">${escHtml(ext.toUpperCase() || 'FILE')}</span>
      ${removeOnclick ? `<button class="cf-attach-card-remove" type="button" onclick="event.stopPropagation();${removeOnclick}" title="Remove">&times;</button>` : ''}
    </div>
    <div class="cf-attach-card-name">${escHtml(name)}</div>
  </div>`;
}

/* ── Lightbox ── */
function openCfLightbox(urls, idx) {
  _cfLightboxUrls = Array.isArray(urls) ? urls : [];
  _cfLightboxIdx  = idx;
  _cfRenderLightbox();
  document.getElementById('cfLightbox').classList.add('active');
  document.body.style.overflow = 'hidden';
}

function openCfLightboxAt(idx) {
  _cfLightboxIdx = idx;
  _cfRenderLightbox();
  document.getElementById('cfLightbox').classList.add('active');
  document.body.style.overflow = 'hidden';
}

function closeCfLightbox() {
  document.getElementById('cfLightbox').classList.remove('active');
  document.body.style.overflow = '';
}

function _cfLightboxNav(dir) {
  _cfLightboxIdx = Math.max(0, Math.min(_cfLightboxUrls.length - 1, _cfLightboxIdx + dir));
  _cfRenderLightbox();
}

function _cfRenderLightbox() {
  const url  = _cfLightboxUrls[_cfLightboxIdx];
  const name = _cfCleanName(url);
  const n    = _cfLightboxUrls.length;
  document.getElementById('cfLightboxImg').src         = url;
  document.getElementById('cfLightboxCaption').textContent = name;
  document.getElementById('cfLightboxCounter').textContent = n > 1 ? `${_cfLightboxIdx + 1} / ${n}` : '';
  const prev = document.getElementById('cfLightboxPrev');
  const next = document.getElementById('cfLightboxNext');
  if (prev) prev.style.display = _cfLightboxIdx > 0 ? '' : 'none';
  if (next) next.style.display = _cfLightboxIdx < n - 1 ? '' : 'none';
}

document.addEventListener('keydown', e => {
  const lb = document.getElementById('cfLightbox');
  if (!lb?.classList.contains('active')) return;
  if (e.key === 'Escape')      closeCfLightbox();
  if (e.key === 'ArrowLeft')   _cfLightboxNav(-1);
  if (e.key === 'ArrowRight')  _cfLightboxNav(1);
});

/* ── Load & render list ── */
async function loadCommonFixes(force = false) {
  if (_cfCache && !force) { _renderCfTable(); return; }
  const wrap = document.getElementById('cfTableWrap');
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const res = await fetch('/api/admin/common-fixes', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    _cfCache = await res.json();
    _renderCfTable();
  } catch (err) {
    wrap.innerHTML = `<div class="admin-error">Failed to load common fixes: ${escHtml(err.message)}</div>`;
  }
}

function cfSearch(q) {
  _cfSearchQuery = q.trim().toLowerCase();
  const clear = document.getElementById('cfSearchClear');
  if (clear) clear.style.display = _cfSearchQuery ? '' : 'none';
  _renderCfTable();
}

function cfClearSearch() {
  _cfSearchQuery = '';
  const inp = document.getElementById('cfSearchInput');
  if (inp) inp.value = '';
  const clear = document.getElementById('cfSearchClear');
  if (clear) clear.style.display = 'none';
  _renderCfTable();
}

function _renderCfTable() {
  const wrap = document.getElementById('cfTableWrap');
  if (!_cfCache) return;
  let rows = _cfCache;
  if (_cfSearchQuery) {
    rows = rows.filter(f =>
      f.fix_name.toLowerCase().includes(_cfSearchQuery) ||
      (f.system_name || '').toLowerCase().includes(_cfSearchQuery)
    );
  }
  if (!rows.length) {
    wrap.innerHTML = `
      <div class="cf-empty">
        <div class="cf-empty-icon">
          <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>
        </div>
        <div class="cf-empty-title">${_cfSearchQuery ? 'No fixes match your search' : 'No common fixes yet'}</div>
        ${!_cfSearchQuery ? '<p>Click <strong>New Common Fix</strong> to add one.</p>' : ''}
      </div>`;
    return;
  }
  wrap.innerHTML = `
    <table class="cf-table">
      <thead>
        <tr>
          <th>Fix Name</th>
          <th>System</th>
          <th>Keywords</th>
          <th>Priority</th>
          <th>Problem Summary</th>
          <th>Linked Issues</th>
          <th></th>
        </tr>
      </thead>
      <tbody>${rows.map(renderCfRow).join('')}</tbody>
    </table>`;
}

function _cfKeywordsPreviewHtml(fix) {
  const kws = fix.keywords || [];
  if (!kws.length) return '<span class="text-muted">—</span>';
  const shown = kws.slice(0, 3).map(k => `<span class="badge-user" style="margin:1px 3px 1px 0;">${escHtml(k)}</span>`).join('');
  const more  = kws.length > 3 ? `<span class="text-muted">+${kws.length - 3}</span>` : '';
  return shown + more;
}

function _cfPriorityBadgeHtml(fix) {
  if (!fix.priority) return '<span class="text-muted">—</span>';
  const cls = fix.priority.toLowerCase();
  return `<span class="hd-priority-badge ${escHtml(cls)}">${escHtml(fix.priority)}</span>`;
}

function renderCfRow(fix) {
  const prob = (fix.problem_desc || '').replace(/<[^>]*>/g, '').slice(0, 80);
  const count = fix.linked_issue_count || 0;
  return `<tr onclick="openCfDetail('${escHtml(fix.fix_id)}')">
    <td><span class="cf-fix-name">${escHtml(fix.fix_name)}</span></td>
    <td>${fix.system_name ? `<span class="cf-system-badge">${escHtml(fix.system_name)}</span>` : '<span class="text-muted">—</span>'}</td>
    <td>${_cfKeywordsPreviewHtml(fix)}</td>
    <td>${_cfPriorityBadgeHtml(fix)}</td>
    <td><span class="cf-problem-preview">${escHtml(prob) || '—'}</span></td>
    <td>
      <span class="cf-link-count">
        <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
        <span class="cf-link-count-num">${count}</span> issue${count === 1 ? '' : 's'}
      </span>
    </td>
    <td>
      <div class="cf-row-actions" onclick="event.stopPropagation()">
        <button class="cf-btn-sm" onclick="openCfModal('${escHtml(fix.fix_id)}')">Edit</button>
        <button class="cf-btn-sm cf-btn-sm--delete" onclick="deleteCf('${escHtml(fix.fix_id)}')">Delete</button>
      </div>
    </td>
  </tr>`;
}

/* ── Detail view ── */
async function openCfDetail(fixId) {
  const fix = (_cfCache || []).find(f => f.fix_id === fixId);
  if (!fix) return;

  let linkedIssues = [];
  try {
    const res = await fetch(`/api/admin/common-fixes/${encodeURIComponent(fixId)}/issues`, { headers: authHeaders() });
    if (res.ok) linkedIssues = await res.json();
  } catch { /* non-fatal */ }

  const wrap = document.getElementById('cfTableWrap');
  const allAttachments = fix.fix_attachments || [];
  // Set global image URL array for lightbox before building cards
  _cfLightboxUrls = allAttachments.filter(u => _cfIsImage(_cfCleanName(u)));

  const attachHtml = allAttachments.map(u => {
    const name = _cfCleanName(u);
    if (_cfIsImage(name)) {
      const imgIdx = _cfLightboxUrls.indexOf(u);
      return _cfImageCard({ src: u, name, clickOnclick: `openCfLightboxAt(${imgIdx})` });
    }
    const ext = _cfFileExt(name);
    return _cfFileCard({ ext, name, clickOnclick: `window.open('${escHtml(u)}','_blank')` });
  }).join('');

  const issuesHtml = linkedIssues.length
    ? linkedIssues.map(i => `
        <div class="cf-detail-issue-row" onclick="openIssueModal('${escHtml(i.id)}')">
          <span class="cf-detail-issue-ticket">${escHtml(i.ticket_number || i.id.slice(0,8))}</span>
          <span class="cf-detail-issue-name">${escHtml(i.title || _stripHtml(i.description || '') || i.site_name || 'Untitled Issue')}</span>
          <button class="cf-detail-issue-unlink" onclick="event.stopPropagation();unlinkCfFromIssueViaDetail('${escHtml(i.id)}','${escHtml(fixId)}')" title="Unlink">&times;</button>
        </div>`).join('')
    : '<p style="font-size:12px;color:var(--text-muted);font-style:italic;">No linked issues.</p>';

  wrap.innerHTML = `
    <div class="cf-detail-wrap active">
      <button class="cf-detail-back" onclick="loadCommonFixes(true)">
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
        Back to list
      </button>
      <div class="cf-detail-card">
        <div class="cf-detail-title">${escHtml(fix.fix_name)}</div>
        <div class="cf-detail-meta">
          ${fix.system_name ? `<span class="cf-system-badge">${escHtml(fix.system_name)}</span>` : ''}
          ${_cfPriorityBadgeHtml(fix)}
        </div>
        ${(fix.keywords || []).length ? `
        <div class="cf-detail-section-label">Keywords</div>
        <div class="cf-detail-content">${fix.keywords.map(k => `<span class="badge-user" style="margin:2px 4px 2px 0;">${escHtml(k)}</span>`).join('')}</div>` : ''}
        <div class="cf-detail-actions">
          <button class="cf-detail-share-btn" onclick="openCfShareModal('${escHtml(fix.fix_id)}')">
            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
            Share
          </button>
          <button class="cf-detail-edit-btn" onclick="openCfModal('${escHtml(fix.fix_id)}')">
            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
            Edit
          </button>
          <button class="cf-detail-delete-btn" onclick="deleteCf('${escHtml(fix.fix_id)}')">
            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>
            Delete
          </button>
        </div>
        <div class="cf-detail-section-label">Problem Description</div>
        <div class="cf-detail-content">${fix.problem_desc ? renderCommentPreview(fix.problem_desc) : '<em>Not specified.</em>'}</div>
        <div class="cf-detail-section-label">Fix Description</div>
        <div class="cf-detail-content">${fix.fix_description ? renderCommentPreview(fix.fix_description) : '<em>Not specified.</em>'}</div>
        ${attachHtml ? `<div class="cf-detail-section-label">Attachments</div><div class="cf-detail-attach-row">${attachHtml}</div>` : ''}
      </div>
      <div class="cf-detail-card">
        <div class="cf-detail-issues-head">
          <span class="cf-detail-issues-title">Linked Issues</span>
        </div>
        ${issuesHtml}
      </div>
    </div>`;
}

async function unlinkCfFromIssueViaDetail(issueId, fixId) {
  try {
    await fetch(`/api/admin/issues/${encodeURIComponent(issueId)}/common-fixes/${encodeURIComponent(fixId)}`, {
      method: 'DELETE', headers: authHeaders(),
    });
    openCfDetail(fixId);
  } catch { showToast('Failed to unlink.'); }
}

/* ── Priority computation (mirrors the helpdesk forms' impact×urgency matrix) ── */
function _cfComputePriority() {
  const impact  = document.getElementById('cfBusinessImpact').value;
  const urgency = document.getElementById('cfUrgency').value;
  const emptyEl  = document.getElementById('cfPriorityEmpty');
  const badgeEl  = document.getElementById('cfPriorityBadge');
  const hiddenEl = document.getElementById('cfPriorityValue');

  let p = null;
  if (impact && urgency) {
    if      (impact === 'high'   && urgency === 'high')   p = 'P1';
    else if (impact === 'high'   && urgency === 'medium') p = 'P2';
    else if (impact === 'medium' && urgency === 'high')   p = 'P2';
    else if (impact === 'medium' && urgency === 'medium') p = 'P3';
    else p = 'P4';
  }

  if (!p) {
    emptyEl.style.display = '';
    badgeEl.style.display = 'none';
    hiddenEl.value = '';
    return;
  }
  emptyEl.style.display = 'none';
  badgeEl.className   = `hd-priority-badge p${p.slice(1)}`;
  badgeEl.textContent = p;
  badgeEl.style.display = '';
  hiddenEl.value = p;
}

/* ── Create / Edit modal ── */
async function openCfModal(fixId) {
  _editingFixId = fixId || null;
  _cfFiles = [];
  _cfExistingAttachments = [];

  const modal = document.getElementById('cfModal');
  const title = document.getElementById('cfModalTitle');
  title.textContent = fixId ? 'Edit Common Fix' : 'New Common Fix';

  document.getElementById('cfFixName').value = '';
  document.getElementById('cfSystemId').value = '';
  document.getElementById('cfKeywords').value = '';
  document.getElementById('cfBusinessImpact').value = '';
  document.getElementById('cfUrgency').value = '';
  _cfProblemEditor?.setValue('');
  _cfFixEditor?.setValue('');
  document.getElementById('cfAttachList').innerHTML = '';
  _cfComputePriority();

  _cfSetLoading(false);
  _cfSetError('');

  await _cfLoadSystemsSelect();

  if (fixId) {
    const fix = (_cfCache || []).find(f => f.fix_id === fixId);
    if (fix) {
      document.getElementById('cfFixName').value = fix.fix_name || '';
      document.getElementById('cfSystemId').value = fix.system_id || '';
      document.getElementById('cfKeywords').value = (fix.keywords || []).join(', ');
      document.getElementById('cfBusinessImpact').value = fix.business_impact || '';
      document.getElementById('cfUrgency').value = fix.urgency || '';
      _cfProblemEditor?.setValue(fix.problem_desc || '');
      _cfFixEditor?.setValue(fix.fix_description || '');
      _cfExistingAttachments = fix.fix_attachments || [];
      _cfRenderAttachList();
      _cfComputePriority();
    }
  }

  modal.classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeCfModal() {
  document.getElementById('cfModal').classList.remove('open');
  document.body.style.overflow = '';
}

function overlayCfModal(e) {
  if (e.target === document.getElementById('cfModal')) closeCfModal();
}

async function _cfLoadSystemsSelect() {
  const sel = document.getElementById('cfSystemId');
  const prevVal = sel.value;
  sel.innerHTML = '<option value="">— Select system —</option>';
  try {
    let systems = _systemsCache;
    if (!systems.length) {
      const res = await fetch('/api/admin/systems', { headers: authHeaders() });
      if (res.ok) systems = await res.json();
    }
    systems.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s.system_id || s.id;
      opt.textContent = s.system_name || s.name;
      sel.appendChild(opt);
    });
    if (prevVal) sel.value = prevVal;
  } catch { /* non-fatal */ }
}

function cfAddFiles(files) {
  for (const f of files) _cfFiles.push(f);
  _cfRenderAttachList();
}

/* ── Ctrl+V paste-to-upload ── */
document.addEventListener('paste', e => {
  const ae = document.activeElement;
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.contentEditable === 'true')) return;

  const images = Array.from(e.clipboardData?.items || [])
    .filter(i => i.kind === 'file' && i.type.startsWith('image/'))
    .map(i => i.getAsFile()).filter(Boolean);
  if (!images.length) return;

  if (document.getElementById('cfModal')?.classList.contains('open')) {
    cfAddFiles(images);
    e.preventDefault();
  } else if (
    document.getElementById('issueModal')?.classList.contains('open') &&
    document.getElementById('issueResAttachGroup')?.style.display !== 'none'
  ) {
    const remaining = 5 - _issResExistingUrls.length - _issResPendingFiles.length;
    images.slice(0, remaining).forEach(f => _issResPendingFiles.push(f));
    _renderResAttachPreviews('issueResAttachPreviews', _issResExistingUrls, _issResPendingFiles);
    e.preventDefault();
  }
});

function _cfRenderAttachList() {
  const list = document.getElementById('cfAttachList');
  if (!list) return;

  // Collect image URLs for the lightbox (existing + new images)
  const existingImgUrls = _cfExistingAttachments.filter(u => _cfIsImage(_cfCleanName(u)));
  const newImgBlobs     = _cfFiles.filter(f => _cfIsImage(f.name)).map(f => _cfBlobUrl(f));
  _cfLightboxUrls       = [...existingImgUrls, ...newImgBlobs];

  const existingCards = _cfExistingAttachments.map((url, i) => {
    const name = _cfCleanName(url);
    if (_cfIsImage(name)) {
      const imgIdx = _cfLightboxUrls.indexOf(url);
      return _cfImageCard({
        src: url, name, savedTag: true,
        removeOnclick: `cfRemoveExisting(${i})`,
        clickOnclick: `openCfLightboxAt(${imgIdx})`,
      });
    }
    const ext = _cfFileExt(name);
    return _cfFileCard({ ext, name, savedTag: true, removeOnclick: `cfRemoveExisting(${i})` });
  });

  const newCards = _cfFiles.map((f, i) => {
    const name = f.name;
    if (_cfIsImage(name)) {
      const blobSrc = _cfBlobUrl(f);
      const imgIdx  = _cfLightboxUrls.indexOf(blobSrc);
      return _cfImageCard({
        src: blobSrc, name,
        removeOnclick: `cfRemoveFile(${i})`,
        clickOnclick: `openCfLightboxAt(${imgIdx})`,
      });
    }
    const ext = _cfFileExt(name);
    return _cfFileCard({ ext, name, removeOnclick: `cfRemoveFile(${i})` });
  });

  list.innerHTML = [...existingCards, ...newCards].join('');
}

function cfRemoveExisting(i) {
  _cfExistingAttachments.splice(i, 1);
  _cfRenderAttachList();
}

function cfRemoveFile(i) {
  _cfFiles.splice(i, 1);
  _cfRenderAttachList();
}

function _cfSetLoading(on) {
  document.getElementById('cfFormActions').style.display = on ? 'none' : '';
  document.getElementById('cfFormLoading').style.display = on ? '' : 'none';
}

function _cfSetError(msg) {
  const el = document.getElementById('cfFormError');
  if (msg) { document.getElementById('cfFormErrorMsg').textContent = msg; el.style.display = ''; }
  else el.style.display = 'none';
}

async function saveCf(e) {
  e.preventDefault();
  const name     = document.getElementById('cfFixName').value.trim();
  const systemId = document.getElementById('cfSystemId').value;
  const prob     = _cfProblemEditor?.getValue() || '';
  const fix      = _cfFixEditor?.getValue() || '';
  if (!name)     { _cfSetError('Fix name is required.'); return; }
  if (!systemId) { _cfSetError('Please select a system.'); return; }

  _cfSetLoading(true);
  _cfSetError('');

  const keywords = document.getElementById('cfKeywords').value.split(',').map(s => s.trim()).filter(Boolean);

  try {
    const fd = new FormData();
    fd.append('fix_name', name);
    fd.append('system_id', systemId);
    fd.append('problem_desc', prob);
    fd.append('fix_description', fix);
    fd.append('keywords', JSON.stringify(keywords));
    fd.append('business_impact', document.getElementById('cfBusinessImpact').value);
    fd.append('urgency', document.getElementById('cfUrgency').value);
    fd.append('priority', document.getElementById('cfPriorityValue').value);
    fd.append('keep_attachments', JSON.stringify(_cfExistingAttachments));
    _cfFiles.forEach(f => fd.append('attachments', f));

    const url    = _editingFixId ? `/api/admin/common-fixes/${encodeURIComponent(_editingFixId)}` : '/api/admin/common-fixes';
    const method = _editingFixId ? 'PATCH' : 'POST';
    const res    = await fetch(url, { method, headers: authHeaders(), body: fd });
    if (!res.ok) throw new Error((await res.json()).error || 'Save failed');

    closeCfModal();
    showToast(_editingFixId ? 'Common fix updated.' : 'Common fix created.');
    _cfCache = null;
    loadCommonFixes();
  } catch (err) {
    _cfSetLoading(false);
    _cfSetError(err.message);
  }
}

/* ── Delete ── */
async function deleteCf(fixId) {
  const fix = (_cfCache || []).find(f => f.fix_id === fixId);
  if (!await showConfirm({
    title: 'Delete Common Fix',
    message: `Delete "${fix?.fix_name || fixId}"?`,
    detail: 'This will remove it and all links to issues. This cannot be undone.',
    confirmText: 'Delete',
    danger: true,
  })) return;
  try {
    const res = await fetch(`/api/admin/common-fixes/${encodeURIComponent(fixId)}`, {
      method: 'DELETE', headers: authHeaders(),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Delete failed');
    showToast('Common fix deleted.');
    _cfCache = null;
    loadCommonFixes();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* ── Linked fixes in issue modal ── */
async function loadIssueCfLinks(issueId) {
  const list = document.getElementById('issueCfList');
  if (!list) return;
  list.innerHTML = '<span class="cf-issue-link-empty">Loading…</span>';
  try {
    const res = await fetch(`/api/admin/issues/${encodeURIComponent(issueId)}/common-fixes`, { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    _cfIssueLinkCache = await res.json();
    renderIssueCfLinks(_cfIssueLinkCache);
  } catch {
    list.innerHTML = '<span class="cf-issue-link-empty">Could not load fixes.</span>';
  }
}

function renderIssueCfLinks(links) {
  const list = document.getElementById('issueCfList');
  if (!list) return;
  if (!links.length) {
    list.innerHTML = '<span class="cf-issue-link-empty">No common fixes linked.</span>';
    return;
  }
  list.innerHTML = links.map(fix => `
    <div class="cf-issue-link-row">
      <span class="cf-issue-link-row-name" onclick="switchTab('commonfix');closeIssueModal();openCfDetail('${escHtml(fix.fix_id)}')">${escHtml(fix.fix_name)}</span>
      ${fix.system_name ? `<span class="cf-issue-link-row-sys">${escHtml(fix.system_name)}</span>` : ''}
      <button class="cf-issue-unlink-btn" title="Unlink" onclick="unlinkCfFromIssue('${escHtml(fix.fix_id)}')">&times;</button>
    </div>`).join('');
}

async function unlinkCfFromIssue(fixId) {
  if (!_editingIssueId) return;
  try {
    await fetch(`/api/admin/issues/${encodeURIComponent(_editingIssueId)}/common-fixes/${encodeURIComponent(fixId)}`, {
      method: 'DELETE', headers: authHeaders(),
    });
    loadIssueCfLinks(_editingIssueId);
  } catch { showToast('Failed to unlink fix.'); }
}

/* ── CF Picker (link fix to current issue) ── */
async function openCfPickerForIssue() {
  const modal = document.getElementById('cfPickerModal');
  modal.classList.add('open');
  document.body.style.overflow = 'hidden';
  const inp = document.getElementById('cfPickerSearch');
  if (inp) inp.value = '';

  if (!_cfCache) {
    try {
      const res = await fetch('/api/admin/common-fixes', { headers: authHeaders() });
      if (res.ok) _cfCache = await res.json();
    } catch { /* non-fatal */ }
  }
  renderCfPickerList('');
}

function closeCfPicker() {
  document.getElementById('cfPickerModal').classList.remove('open');
  document.body.style.overflow = '';
}

function overlayCfPicker(e) {
  if (e.target === document.getElementById('cfPickerModal')) closeCfPicker();
}

function renderCfPickerList(query) {
  const list = document.getElementById('cfPickerList');
  const q = (query || '').toLowerCase();
  const alreadyLinked = new Set((_cfIssueLinkCache || []).map(f => f.fix_id));
  let items = (_cfCache || []);
  if (q) items = items.filter(f =>
    f.fix_name.toLowerCase().includes(q) ||
    (f.system_name || '').toLowerCase().includes(q)
  );
  if (!items.length) {
    list.innerHTML = `<div class="cf-picker-empty">${q ? 'No fixes match.' : 'No common fixes available.'}</div>`;
    return;
  }
  list.innerHTML = items.map(fix => {
    const linked = alreadyLinked.has(fix.fix_id);
    return `<div class="cf-picker-item" onclick="${linked ? '' : `linkCfToIssue('${escHtml(fix.fix_id)}')`}" style="${linked ? 'opacity:0.6;cursor:default;' : ''}">
      <div class="cf-picker-item-main">
        <div class="cf-picker-item-name">${escHtml(fix.fix_name)}</div>
        <div class="cf-picker-item-meta">${fix.system_name ? escHtml(fix.system_name) : 'No system'}</div>
      </div>
      ${linked ? '<span class="cf-picker-already">Linked</span>' : ''}
    </div>`;
  }).join('');
}

async function linkCfToIssue(fixId) {
  if (!_editingIssueId) return;
  try {
    const res = await fetch(`/api/admin/issues/${encodeURIComponent(_editingIssueId)}/common-fixes/${encodeURIComponent(fixId)}`, {
      method: 'POST', headers: authHeaders(),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Link failed');
    closeCfPicker();
    loadIssueCfLinks(_editingIssueId);
    showToast('Common fix linked.');
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}


/* ── Config: Dev Item Types ────────────────────────────────────────────────── */

async function loadCfgDevItemTypes() {
  const wrap = document.getElementById('config-dev-item-types-body');
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const res = await fetch('/api/dev/item-types', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    _cfgDevItemTypesCache = await res.json();
    _renderCfgDevItemTypes();
  } catch (err) {
    wrap.innerHTML = `<div class="admin-error">Failed: ${escHtml(err.message)}</div>`;
  }
}

function _renderCfgDevItemTypes() {
  const wrap = document.getElementById('config-dev-item-types-body');
  if (!_cfgDevItemTypesCache.length) {
    wrap.innerHTML = '<div class="admin-empty">No dev item types yet. Add one above.</div>';
    return;
  }
  wrap.innerHTML = `<table class="admin-table">
    <thead><tr>
      <th>Name</th>
      <th>Sort Order</th>
      <th>Freeform</th>
      <th>Status</th>
      <th class="action-cell">Actions</th>
    </tr></thead>
    <tbody>${_cfgDevItemTypesCache.map(t => {
      const color = t.color || '#a1a1aa';
      const r = parseInt(color.slice(1,3),16), g = parseInt(color.slice(3,5),16), b = parseInt(color.slice(5,7),16);
      const badgeStyle = `background:rgba(${r},${g},${b},0.15);border:1px solid rgba(${r},${g},${b},0.35);color:${color};`;
      return `
      <tr>
        <td><span class="kcard-type-badge" style="${badgeStyle};font-size:12px;padding:3px 9px;">${escHtml(t.name)}</span></td>
        <td>${t.sort_order ?? 0}</td>
        <td>${t.is_freeform ? '<span class="badge-visible">Yes</span>' : '<span style="color:var(--text-muted)">No</span>'}</td>
        <td>${t.is_active !== false ? '<span class="badge-visible">Active</span>' : '<span class="badge-hidden">Inactive</span>'}</td>
        <td class="action-cell">
          <button class="btn-tbl-secondary" onclick='openCfgDevItemTypeModal(${JSON.stringify(t)})'>Edit</button>
          <button class="btn-tbl-danger" onclick="deleteCfgDevItemType('${escHtml(t.id)}', '${escHtml(t.name)}')">Delete</button>
        </td>
      </tr>`;
    }).join('')}
    </tbody>
  </table>`;
}

function openCfgDevItemTypeModal(type) {
  _cfgDevItemTypeEditId = type ? type.id : null;
  document.getElementById('cfgDevItemTypeModalTitle').textContent = _cfgDevItemTypeEditId ? 'Edit Dev Item Type' : 'Add Dev Item Type';
  document.getElementById('cfgDevItemTypeName').value       = type?.name ?? '';
  document.getElementById('cfgDevItemTypeSortOrder').value  = type?.sort_order ?? '';
  document.getElementById('cfgDevItemTypeActive').checked   = type ? type.is_active !== false : true;
  document.getElementById('cfgDevItemTypeFreeform').checked = !!type?.is_freeform;
  document.getElementById('cfgDevItemTypeColor').value      = type?.color || '#a1a1aa';
  _resetCfgModal('cfgDevItemType');
  document.getElementById('cfgDevItemTypeModal').classList.add('open');
  document.body.style.overflow = 'hidden';
  setTimeout(() => document.getElementById('cfgDevItemTypeName').focus(), 60);
}

function closeCfgDevItemTypeModal() {
  document.getElementById('cfgDevItemTypeModal').classList.remove('open');
  document.body.style.overflow = '';
}

function overlayCfgDevItemType(e) {
  if (e.target === document.getElementById('cfgDevItemTypeModal')) closeCfgDevItemTypeModal();
}

async function saveCfgDevItemType(e) {
  e.preventDefault();
  const name      = document.getElementById('cfgDevItemTypeName').value.trim();
  const sortOrder = parseInt(document.getElementById('cfgDevItemTypeSortOrder').value, 10) || 0;
  const isActive   = document.getElementById('cfgDevItemTypeActive').checked;
  const isFreeform = document.getElementById('cfgDevItemTypeFreeform').checked;
  const color      = document.getElementById('cfgDevItemTypeColor').value || '#a1a1aa';
  if (!name) return;

  const isEdit = !!_cfgDevItemTypeEditId;
  const url    = isEdit ? `/api/dev/item-types/${encodeURIComponent(_cfgDevItemTypeEditId)}` : '/api/dev/item-types';
  const method = isEdit ? 'PATCH' : 'POST';

  _resetCfgModal('cfgDevItemType');
  document.getElementById('cfgDevItemTypeFormActions').style.display  = 'none';
  document.getElementById('cfgDevItemTypeFormLoading').style.display  = '';

  try {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ name, sort_order: sortOrder, is_active: isActive, is_freeform: isFreeform, color }),
    });
    if (!res.ok) {
      const msg = (await res.json()).error || 'Save failed';
      document.getElementById('cfgDevItemTypeFormActions').style.display  = '';
      document.getElementById('cfgDevItemTypeFormLoading').style.display  = 'none';
      document.getElementById('cfgDevItemTypeFormError').style.display    = '';
      document.getElementById('cfgDevItemTypeErrorMsg').textContent       = msg;
      return;
    }
    closeCfgDevItemTypeModal();
    showToast(`Dev item type ${isEdit ? 'updated' : 'added'}.`);
    loadCfgDevItemTypes();
  } catch (err) {
    document.getElementById('cfgDevItemTypeFormActions').style.display  = '';
    document.getElementById('cfgDevItemTypeFormLoading').style.display  = 'none';
    document.getElementById('cfgDevItemTypeFormError').style.display    = '';
    document.getElementById('cfgDevItemTypeErrorMsg').textContent       = err.message;
  }
}

async function deleteCfgDevItemType(id, name) {
  if (!await showConfirm({
    title: 'Delete Dev Item Type',
    message: `Delete "${name}"?`,
    detail: 'Existing dev items with this type will keep their current value.',
    confirmText: 'Delete',
    danger: true,
  })) return;
  try {
    const res = await fetch(`/api/dev/item-types/${encodeURIComponent(id)}`, {
      method: 'DELETE', headers: authHeaders(),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Delete failed');
    showToast('Dev item type deleted.');
    loadCfgDevItemTypes();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* ── Outages Tab ─────────────────────────────────────────────────── */

let _outagesCache      = [];
let _editingOutageId   = null;

const OUTAGE_STATUS_LABELS = { open: 'Open', ongoing: 'Ongoing', resolved: 'Resolved' };
const OUTAGE_STATUS_STYLES = {
  open:     'background:rgba(234,179,8,.15);color:#ca8a04;border:1px solid rgba(234,179,8,.3);',
  ongoing:  'background:rgba(239,68,68,.15);color:#dc2626;border:1px solid rgba(239,68,68,.3);',
  resolved: 'background:rgba(34,197,94,.12);color:#16a34a;border:1px solid rgba(34,197,94,.25);',
};

async function loadOutages() {
  const wrap   = document.getElementById('outages-body');
  const filter = (document.getElementById('outageStatusFilter')?.value || '').trim();
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading outages…</span></div>';
  try {
    const res  = await fetch('/api/admin/outages', { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    let rows = await res.json();
    _outagesCache = rows;

    if (filter) rows = rows.filter(r => r.status === filter);

    // Update sidebar badge
    const active = _outagesCache.filter(r => r.status === 'open' || r.status === 'ongoing').length;
    const badge  = document.getElementById('activeOutagesCount');
    if (badge) { badge.textContent = active || ''; badge.style.display = active ? '' : 'none'; }

    if (rows.length === 0) {
      wrap.innerHTML = `<div class="admin-empty"><div class="admin-empty-icon">&#x26A0;</div><div class="admin-empty-title">No outages${filter ? ' with this status' : ''}</div></div>`;
      return;
    }

    const table = document.createElement('table');
    table.className = 'admin-table';
    table.innerHTML = `
      <thead><tr>
        <th>System</th>
        <th>Error Code</th>
        <th>Status</th>
        <th>Reports</th>
        <th>Detected</th>
        <th>Resolved</th>
        <th>Notes</th>
        <th></th>
      </tr></thead>
      <tbody id="outages-tbody"></tbody>`;
    wrap.innerHTML = '';
    wrap.appendChild(table);

    const tbody = document.getElementById('outages-tbody');
    tbody.innerHTML = rows.map(o => {
      const statusStyle = OUTAGE_STATUS_STYLES[o.status] || '';
      const statusLabel = OUTAGE_STATUS_LABELS[o.status] || o.status;
      const count       = (o.issue_ids || []).length;
      const notes       = o.notes ? escHtml(_descPreview(o.notes, 60)) : '—';
      return `<tr>
        <td style="font-weight:600;">${escHtml(o.site_name)}</td>
        <td><code style="font-size:12px;color:var(--error);">${escHtml(o.error_code)}</code></td>
        <td><span style="padding:3px 10px;border-radius:20px;font-size:11.5px;font-weight:700;white-space:nowrap;${statusStyle}">${statusLabel}</span></td>
        <td style="color:var(--text-secondary);">${count}</td>
        <td style="color:var(--text-secondary);white-space:nowrap;">${fmtDateTime(o.triggered_at)}</td>
        <td style="color:var(--text-secondary);white-space:nowrap;">${o.resolved_at ? fmtDate(o.resolved_at) : '—'}</td>
        <td style="color:var(--text-secondary);max-width:200px;">${notes}</td>
        <td style="white-space:nowrap;">
          <button class="btn-tbl-secondary" onclick="openOutageNotesModal('${escHtml(o.id)}')">Edit</button>
          ${o.status !== 'resolved' ? `<button class="btn-tbl-danger" onclick="resolveOutage('${escHtml(o.id)}')">Resolve</button>` : ''}
        </td>
      </tr>`;
    }).join('');
  } catch (err) {
    wrap.innerHTML = `<div class="admin-empty"><div class="admin-empty-title">Failed to load outages</div><div class="admin-empty-sub">${escHtml(err.message)}</div></div>`;
  }
}

function openOutageNotesModal(id) {
  _editingOutageId = id;
  const o = _outagesCache.find(x => x.id === id);
  if (!o) return;
  document.getElementById('outageNotesTitle').textContent   = `Outage: ${o.site_name} — ${o.error_code}`;
  document.getElementById('outageNotesStatus').value        = o.status;
  document.getElementById('outageNotesText').value          = o.notes || '';
  const overlay = document.getElementById('outageNotesOverlay');
  overlay.style.display = 'flex';
}

function closeOutageNotesModal() {
  document.getElementById('outageNotesOverlay').style.display = 'none';
  _editingOutageId = null;
}

function overlayCloseOutageNotes(e) {
  if (e.target === document.getElementById('outageNotesOverlay')) closeOutageNotesModal();
}

async function saveOutageNotes() {
  if (!_editingOutageId) return;
  const status = document.getElementById('outageNotesStatus').value;
  const notes  = document.getElementById('outageNotesText').value.trim();
  try {
    const res = await fetch(`/api/admin/outages/${encodeURIComponent(_editingOutageId)}`, {
      method: 'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, notes }),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
    showToast('Outage updated.');
    closeOutageNotesModal();
    loadOutages();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

async function resolveOutage(id) {
  if (!await showConfirm({
    title: 'Resolve Outage',
    message: 'Mark this outage as resolved?',
    confirmText: 'Resolve',
  })) return;
  try {
    const res = await fetch(`/api/admin/outages/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'resolved' }),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Failed');
    showToast('Outage resolved.');
    loadOutages();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

/* ── Outage alert modal (admin page) ──────────────────────────── */

let _adminOutageAlertId    = null;
let _adminOutageAlertCount = 0;

function _outageSeenKey(id, count) {
  return `rgmc_outage_seen_${id}_${count}`;
}

function adminOutageDismiss() {
  if (_adminOutageAlertId) {
    localStorage.setItem(_outageSeenKey(_adminOutageAlertId, _adminOutageAlertCount), '1');
  }
  document.getElementById('outageAlertOverlay').style.display = 'none';
  _adminOutageAlertId    = null;
  _adminOutageAlertCount = 0;
}

function adminOutageViewTab() {
  adminOutageDismiss();
  switchTab('outages');
}

function _showAdminOutageAlert(o) {
  _adminOutageAlertId    = o.id;
  _adminOutageAlertCount = o.notification_count;
  const fmt = iso => {
    if (!iso) return '—';
    try { return new Date(iso).toLocaleString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
    catch { return iso; }
  };
  document.getElementById('oamSiteName').textContent   = o.site_name  || '—';
  document.getElementById('oamErrorCode').textContent  = o.error_code || '—';
  document.getElementById('oamIssueCount').textContent = `${(o.issue_ids || []).length} issue(s) with matching error code`;
  document.getElementById('oamTriggered').textContent  = fmt(o.triggered_at);
  document.getElementById('oamNotifNum').textContent   = `Notification ${o.notification_count} of 2`;
  const overlay = document.getElementById('outageAlertOverlay');
  overlay.style.display = 'flex';
}

async function _pollAdminOutages() {
  try {
    const res = await fetch('/api/outage-check', { headers: authHeaders() });
    if (!res.ok) return;
    const outages = await res.json();
    if (!Array.isArray(outages)) return;

    // Update sidebar badge
    const badge = document.getElementById('activeOutagesCount');
    if (badge) { badge.textContent = outages.length || ''; badge.style.display = outages.length ? '' : 'none'; }

    for (const o of outages) {
      if (!localStorage.getItem(_outageSeenKey(o.id, o.notification_count))) {
        _showAdminOutageAlert(o);
        break;
      }
    }
  } catch { /* silently ignore */ }
}

/* ── Task Statuses ── */

async function _ensureTsDeptNamesLoaded() {
  if (_cfgTsDeptNamesCache) return;
  try {
    const res = await fetch('/api/admin/config/departments', { headers: authHeaders() });
    _cfgTsDeptNamesCache = res.ok ? (await res.json()).map(d => d.department_name).filter(Boolean).sort() : [];
  } catch { _cfgTsDeptNamesCache = []; }
}

function _populateTsDeptFilter() {
  const sel = document.getElementById('cfgTsDeptFilter');
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = '<option value="">All Departments</option>' +
    (_cfgTsDeptNamesCache || []).map(n => `<option value="${escHtml(n)}"${n === prev ? ' selected' : ''}>${escHtml(n)}</option>`).join('');
  sel.value = _cfgTaskStatusDeptFilter || '';
}

async function loadCfgTaskStatuses() {
  const wrap = document.getElementById('config-task-statuses-body');
  wrap.innerHTML = '<div class="admin-loading"><div class="spinner"></div><span>Loading…</span></div>';
  await _ensureTsDeptNamesLoaded();
  _populateTsDeptFilter();
  try {
    const qs  = _cfgTaskStatusDeptFilter ? `?department_name=${encodeURIComponent(_cfgTaskStatusDeptFilter)}` : '';
    const res = await fetch(`/api/admin/task-statuses${qs}`, { headers: authHeaders() });
    if (!res.ok) throw new Error(await res.text());
    _cfgTaskStatusesCache = await res.json();
    _renderCfgTaskStatuses();
  } catch (err) {
    wrap.innerHTML = `<div class="admin-error">Failed: ${escHtml(err.message)}</div>`;
  }
}

function changeCfgTaskStatusDeptFilter(val) {
  _cfgTaskStatusDeptFilter = val || '';
  loadCfgTaskStatuses();
}

function _renderCfgTaskStatuses() {
  const wrap = document.getElementById('config-task-statuses-body');
  if (!wrap) return;
  if (!_cfgTaskStatusesCache.length) {
    wrap.innerHTML = '<div class="admin-empty">No statuses configured. Add one above.</div>';
    return;
  }
  const HANDLE_SVG  = `<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><circle cx="4" cy="2.5" r="1.1"/><circle cx="8" cy="2.5" r="1.1"/><circle cx="4" cy="6" r="1.1"/><circle cx="8" cy="6" r="1.1"/><circle cx="4" cy="9.5" r="1.1"/><circle cx="8" cy="9.5" r="1.1"/></svg>`;
  const EYE_SVG     = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
  const EYE_OFF_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;
  const deptActive  = !!_cfgTaskStatusDeptFilter;
  wrap.innerHTML = `<div class="ts-list" id="cfgTsList">${_cfgTaskStatusesCache.map(s => `
    <div class="ts-item${deptActive && s.hidden ? ' ts-item--hidden' : ''}" draggable="true" data-id="${escHtml(s.id)}">
      <span class="ts-drag-handle" title="Drag to reorder">${HANDLE_SVG}</span>
      <span class="ts-color-dot" style="background:${escHtml(s.color)};${deptActive && s.hidden ? 'opacity:0.4' : ''}"></span>
      <span class="ts-item-label">${escHtml(s.label)}</span>
      <span class="ts-item-slug">${escHtml(s.slug)}</span>
      <span class="ts-item-badges">
        ${s.is_terminal ? '<span class="badge-visible">Terminal</span>' : ''}
        ${s.department_name ? `<span class="badge-hidden">${escHtml(s.department_name)}</span>` : ''}
        ${s.is_system ? '<span class="badge-hidden">System</span>' : ''}
        ${deptActive && s.hidden ? '<span class="badge-ts-hidden">Hidden</span>' : ''}
      </span>
      <span class="ts-item-actions">
        ${deptActive ? `<button class="btn-tbl-icon ts-visibility-btn${s.hidden ? ' ts-visibility-btn--hidden' : ''}" title="${s.hidden ? 'Show on task board' : 'Hide from task board'}" onclick="event.stopPropagation();toggleCfgStatusVisibility('${escHtml(s.id)}',${!s.hidden})">${s.hidden ? EYE_OFF_SVG : EYE_SVG}</button>` : ''}
        <button class="btn-tbl-secondary" onclick='event.stopPropagation();openCfgTaskStatusModal(${escHtml(JSON.stringify(s))})'>Edit</button>
        ${!s.is_system ? `<button class="btn-tbl-danger" onclick="event.stopPropagation();deleteCfgTaskStatus('${escHtml(s.id)}')">Delete</button>` : ''}
      </span>
    </div>`).join('')}
  </div>`;
  _initStatusDrag(wrap.querySelector('#cfgTsList'), _cfgTaskStatusesCache, async newOrder => {
    const patches = newOrder
      .map((id, i) => ({ id, sort_order: i }))
      .filter(({ id, sort_order }) => {
        const old = _cfgTaskStatusesCache.find(s => s.id === id);
        return old && old.sort_order !== sort_order;
      });
    if (!patches.length) return;
    try {
      await Promise.all(patches.map(({ id, sort_order }) =>
        fetch(`/api/admin/task-statuses/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ sort_order }),
        })
      ));
      loadCfgTaskStatuses();
    } catch (err) {
      showToast(`Reorder failed: ${err.message}`);
      loadCfgTaskStatuses();
    }
  });
}

function _initStatusDrag(listEl, cache, onReorder) {
  if (!listEl) return;
  let dragging = null;

  listEl.addEventListener('dragstart', e => {
    const item = e.target.closest('[data-id]');
    if (!item) return;
    dragging = item;
    requestAnimationFrame(() => item.classList.add('dragging'));
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', item.dataset.id);
  });

  listEl.addEventListener('dragover', e => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const target = e.target.closest('[data-id]');
    if (!target || target === dragging) return;
    listEl.querySelectorAll('[data-id]').forEach(el => el.classList.remove('drag-over'));
    target.classList.add('drag-over');
    const rect = target.getBoundingClientRect();
    if (e.clientY < rect.top + rect.height / 2) {
      listEl.insertBefore(dragging, target);
    } else {
      listEl.insertBefore(dragging, target.nextSibling);
    }
  });

  listEl.addEventListener('dragleave', e => {
    if (!listEl.contains(e.relatedTarget)) {
      listEl.querySelectorAll('[data-id]').forEach(el => el.classList.remove('drag-over'));
    }
  });

  listEl.addEventListener('dragend', () => {
    if (dragging) dragging.classList.remove('dragging');
    listEl.querySelectorAll('[data-id]').forEach(el => el.classList.remove('drag-over'));
    const newOrder = [...listEl.querySelectorAll('[data-id]')].map(el => el.dataset.id);
    dragging = null;
    onReorder(newOrder);
  });
}

function _populateTsDeptSelect(currentDept, disabled) {
  const sel = document.getElementById('cfgTsDepartment');
  if (!sel) return;
  sel.innerHTML = '<option value="">All Departments</option>' +
    (_cfgTsDeptNamesCache || []).map(n => `<option value="${escHtml(n)}"${n === currentDept ? ' selected' : ''}>${escHtml(n)}</option>`).join('');
  sel.value    = currentDept || '';
  sel.disabled = !!disabled;
}

function openCfgTaskStatusModal(status) {
  _cfgTaskStatusEditId = status ? status.id : null;
  document.getElementById('cfgTaskStatusModalTitle').textContent = _cfgTaskStatusEditId ? 'Edit Status' : 'Add Status';
  document.getElementById('cfgTsLabel').value        = status?.label ?? '';
  document.getElementById('cfgTsColor').value        = status?.color ?? '#6b7280';
  document.getElementById('cfgTsIsTerminal').checked = !!status?.is_terminal;
  const deptDefault = status?.department_name ?? _cfgTaskStatusDeptFilter ?? '';
  _populateTsDeptSelect(deptDefault, !!_cfgTaskStatusEditId);
  document.getElementById('cfgTsDeptHint').style.display = _cfgTaskStatusEditId ? '' : 'none';
  const deleteBtn = document.getElementById('cfgTsDeleteBtn');
  deleteBtn.style.display = (_cfgTaskStatusEditId && !status?.is_system) ? '' : 'none';
  _resetCfgModal('cfgTaskStatus');
  document.getElementById('cfgTaskStatusModal').classList.add('open');
  document.body.style.overflow = 'hidden';
  setTimeout(() => document.getElementById('cfgTsLabel').focus(), 60);
}

function closeCfgTaskStatusModal() {
  document.getElementById('cfgTaskStatusModal').classList.remove('open');
  document.body.style.overflow = '';
}

function overlayCloseCfgTaskStatus(e) {
  if (e.target === document.getElementById('cfgTaskStatusModal')) closeCfgTaskStatusModal();
}

function syncTsColorPreview() { /* color picker updates itself natively */ }

async function saveCfgTaskStatus(e) {
  e.preventDefault();
  const label       = document.getElementById('cfgTsLabel').value.trim();
  const color       = document.getElementById('cfgTsColor').value;
  const is_terminal = document.getElementById('cfgTsIsTerminal').checked;
  const dept        = document.getElementById('cfgTsDepartment').value || null;
  if (!label) {
    document.getElementById('cfgTaskStatusFormError').style.display = '';
    document.getElementById('cfgTaskStatusErrorMsg').textContent = 'Label is required.';
    return;
  }
  _setCfgLoading('cfgTaskStatus', true);
  try {
    const payload = { label, color, is_terminal };
    if (!_cfgTaskStatusEditId) payload.department_name = dept;
    let res;
    if (_cfgTaskStatusEditId) {
      res = await fetch(`/api/admin/task-statuses/${encodeURIComponent(_cfgTaskStatusEditId)}`, {
        method: 'PATCH',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } else {
      res = await fetch('/api/admin/task-statuses', {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    }
    if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
    const wasEdit = _cfgTaskStatusEditId;
    closeCfgTaskStatusModal();
    showToast(`Status ${wasEdit ? 'updated' : 'added'}.`);
    if (!wasEdit && dept !== (_cfgTaskStatusDeptFilter || null)) {
      _cfgTaskStatusDeptFilter = dept || '';
      const filterSel = document.getElementById('cfgTsDeptFilter');
      if (filterSel) filterSel.value = _cfgTaskStatusDeptFilter;
    }
    loadCfgTaskStatuses();
  } catch (err) {
    _setCfgLoading('cfgTaskStatus', false);
    document.getElementById('cfgTaskStatusFormError').style.display = '';
    document.getElementById('cfgTaskStatusErrorMsg').textContent = err.message;
  }
}

async function deleteCfgTaskStatus(id) {
  const targetId = id ?? _cfgTaskStatusEditId;
  if (!targetId) return;
  if (!await showConfirm({ title: 'Delete Status', message: 'Delete this task status?', detail: 'Tasks with this status will remain but may appear uncategorised.', confirmText: 'Delete', danger: true })) return;
  closeCfgTaskStatusModal();
  try {
    const res = await fetch(`/api/admin/task-statuses/${encodeURIComponent(targetId)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Delete failed');
    showToast('Status deleted.');
    loadCfgTaskStatuses();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

async function toggleCfgStatusVisibility(id, hide) {
  if (!_cfgTaskStatusDeptFilter) return;
  try {
    const res = await fetch(
      `/api/admin/task-statuses/${encodeURIComponent(id)}/dept-visibility?department_name=${encodeURIComponent(_cfgTaskStatusDeptFilter)}`,
      {
        method: 'PUT',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ hidden: hide }),
      }
    );
    if (!res.ok) throw new Error((await res.json()).error || 'Failed');
    loadCfgTaskStatuses();
    showToast(hide ? 'Status hidden from that department\'s task board.' : 'Status shown on that department\'s task board.');
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}


// Start polling when admin page loads
document.addEventListener('DOMContentLoaded', () => {
  setTimeout(_pollAdminOutages, 2000);
  setInterval(_pollAdminOutages, 60000);
});
