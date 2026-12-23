'use strict';

/* ── Report Modal ── */

const _MODAL_PRIORITY_INFO = {
  P1: { color: '#D85858', desc: 'Severe impact — system down or entire company affected. Immediate response required.' },
  P2: { color: '#E8873A', desc: 'Significant impact — department or team affected. Urgent attention needed.' },
  P3: { color: '#D49632', desc: 'Moderate impact — single user or minor workflow disruption. Prompt action needed.' },
  P4: { color: '#52A870', desc: 'Minimal impact — cosmetic issue or minor inconvenience. No immediate urgency.' },
};

function updateModalPriorityHint() {
  const sel  = document.getElementById('modalPriority');
  const hint = document.getElementById('modalPriorityHint');
  if (!hint) return;
  const info = _MODAL_PRIORITY_INFO[sel.value];
  hint.innerHTML = info
    ? `<span class="ri-prio-dot" style="background:${info.color}"></span><span>${info.desc}</span>`
    : '';
}

async function _loadModalCategories() {
  const sel = document.getElementById('modalCategory');
  if (!sel) return;
  try {
    const res  = await fetch('/api/helpdesk/categories');
    const cats = await res.json();
    sel.innerHTML = '';
    cats.forEach(c => {
      const opt = document.createElement('option');
      opt.value = c.category_name;
      opt.textContent = c.category_name;
      sel.appendChild(opt);
    });
    const sw = [...sel.options].find(o => o.value === 'Software/Application');
    if (sw) sw.selected = true;
    else if (sel.options.length) sel.options[0].selected = true;
  } catch {
    sel.innerHTML = '<option value="Software/Application">Software/Application</option>';
  }
}

function openModalPayloadHelp() {
  document.getElementById('modalPayloadHelpOverlay').classList.add('open');
}

function closeModalPayloadHelp() {
  document.getElementById('modalPayloadHelpOverlay').classList.remove('open');
}

function openReport(siteName) {
  document.getElementById('siteNameField').value = siteName;
  document.getElementById('modalSiteName').textContent = siteName;
  resetFormState();

  const session = loadSession();
  if (session) {
    document.getElementById('employeeName').value = session.fullName   || '';
    document.getElementById('department').value   = session.department || '';
    document.getElementById('emailAddr').value    = session.email      || '';
    const cSel = document.getElementById('companyName');
    if (cSel && session.company) _selectCompanyOption(cSel, session.company);
  }

  document.getElementById('modalPriority').value = 'P4';
  updateModalPriorityHint();

  document.getElementById('reportModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeReport() {
  document.getElementById('reportModal').classList.remove('open');
  document.getElementById('modalPayloadHelpOverlay')?.classList.remove('open');
  document.body.style.overflow = '';
  document.getElementById('reportForm').reset();
  document.getElementById('fileLabel').textContent = 'Click to attach screenshots or drag & drop';
  document.getElementById('modalPriorityHint').innerHTML = '';
  const otherWrap = document.getElementById('department-other-wrap');
  if (otherWrap) otherWrap.style.display = 'none';
  resetFormState();
}

function overlayClose(e) {
  if (e.target === document.getElementById('reportModal')) closeReport();
}

function resetFormState() {
  show('formActions');
  hide('formLoading');
  hide('formSuccess');
  hide('formError');
  const btn = document.getElementById('submitBtn');
  if (btn) btn.disabled = false;
}

async function submitReport(e) {
  e.preventDefault();
  const form = document.getElementById('reportForm');

  hide('formActions');
  hide('formSuccess');
  hide('formError');
  show('formLoading');

  const formData = new FormData(form);

  // Limit to 5 attachments
  const fileInput = document.getElementById('attachments');
  const files = Array.from(fileInput.files).slice(0, 5);
  formData.delete('attachments');
  files.forEach(f => formData.append('attachments', f));

  // Resolve "Others" department — saves new entry to DB if needed
  const resolvedDept = await deptOtherResolve('department', 'department-other-input');
  formData.set('department', resolvedDept);

  try {
    const res = await fetch('/api/issues', { method: 'POST', body: formData });
    const data = await res.json();

    hide('formLoading');

    if (data.success) {
      show('formSuccess');
      document.getElementById('successMsg').textContent = data.message;
      // Close modal after 3s
      setTimeout(() => { closeReport(); showToast('Report submitted successfully.'); }, 3000);
    } else {
      show('formActions');
      show('formError');
      document.getElementById('errorMsg').textContent = data.error || 'An unexpected error occurred.';
    }
  } catch {
    hide('formLoading');
    show('formActions');
    show('formError');
    document.getElementById('errorMsg').textContent = 'Network error — please try again.';
  }
}

function updateFileList(input) {
  const files = Array.from(input.files);
  const label = document.getElementById('fileLabel');
  if (files.length === 0) {
    label.textContent = 'Click to attach, drag & drop, or paste (Ctrl+V)';
  } else {
    label.textContent = files.slice(0, 5).map(f => f.name).join(', ');
    if (files.length > 5) label.textContent += ` (+${files.length - 5} ignored — max 5)`;
  }
}

// Drag & drop visual feedback + Ctrl+V paste-to-upload
document.addEventListener('DOMContentLoaded', () => {
  const zone = document.getElementById('fileDropZone');
  if (zone) {
    zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragover'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', () => zone.classList.remove('dragover'));
  }

  document.addEventListener('paste', e => {
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.contentEditable === 'true')) return;

    const images = Array.from(e.clipboardData?.items || [])
      .filter(i => i.kind === 'file' && i.type.startsWith('image/'))
      .map(i => i.getAsFile()).filter(Boolean);
    if (!images.length) return;

    const input = document.getElementById('attachments');
    if (!input) return;
    const dt = new DataTransfer();
    Array.from(input.files).forEach(f => dt.items.add(f));
    images.forEach(f => { if (dt.files.length < 5) dt.items.add(f); });
    input.files = dt.files;
    updateFileList(input);
    e.preventDefault();
  });
});

/* ── Health Check ── */

let healthRefreshTimer = null;
let healthLoadTime = null;

async function refreshHealth() {
  const btn = document.getElementById('refreshBtn');
  btn.classList.add('spinning');
  btn.disabled = true;

  const grid = document.getElementById('healthGrid');
  grid.innerHTML = '<div class="health-loading"><div class="spinner"></div><span>Checking API status…</span></div>';

  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    renderHealth(data);
    healthLoadTime = new Date();
    updateLastUpdated();
  } catch {
    grid.innerHTML = '<div class="health-loading" style="color:#dc2626;">Failed to fetch health status. Please refresh.</div>';
  } finally {
    btn.classList.remove('spinning');
    btn.disabled = false;
  }
}

function renderHealth(apis) {
  const grid = document.getElementById('healthGrid');
  grid.innerHTML = '';

  apis.forEach(api => {
    const card = document.createElement('div');
    card.className = 'health-card';

    const overallOk = api.endpoints.every(ep => ep.status === 'ok');
    const overallStatus = api.endpoints.some(ep => ep.status === 'error') ? 'error'
                        : api.endpoints.some(ep => ep.status === 'timeout') ? 'timeout'
                        : 'ok';

    card.innerHTML = `
      <div class="health-card-header">
        <div class="health-card-title">${api.name}</div>
        <div class="health-overall">
          <div class="status-dot ${overallStatus}"></div>
          <span class="status-badge ${overallStatus}">${statusText(overallStatus)}</span>
        </div>
      </div>
      <div class="health-card-body">
        ${api.endpoints.map(ep => renderEndpoint(ep)).join('')}
      </div>`;

    grid.appendChild(card);
  });
}

function renderEndpoint(ep) {
  if (ep.connections) return renderConnections(ep);

  let detail = '';
  if (ep.error) {
    detail = `<div class="health-ep-error">${escapeHtml(ep.error)}</div>`;
  } else if (ep.response !== undefined) {
    const rendered    = renderJsonValue(ep.response);
    const lineCount   = (rendered.match(/\n/g) || []).length + 1;
    const needsToggle = lineCount > 7;
    const uid         = 'hj' + Math.random().toString(36).slice(2, 8);
    detail = `
      <div class="health-json-wrap">
        <pre class="health-json${needsToggle ? ' health-json--collapsed' : ''}" id="${uid}">${rendered}</pre>
        ${needsToggle ? `<button class="health-json-toggle" onclick="toggleHealthJson('${uid}',this)">Show more</button>` : ''}
      </div>`;
  }

  return `
    <div class="status-row">
      <div class="status-dot ${ep.status}"></div>
      <span class="status-label">${escapeHtml(ep.label)}</span>
      <span class="status-badge ${ep.status}">${statusText(ep.status)}</span>
    </div>
    ${detail}`;
}

function renderJsonValue(val, depth) {
  depth = depth || 0;
  if (val === null)             return '<span class="json-null">null</span>';
  if (typeof val === 'boolean') return `<span class="json-bool">${val}</span>`;
  if (typeof val === 'number')  return `<span class="json-num">${val}</span>`;
  if (typeof val === 'string')  return `<span class="json-str">&quot;${escapeHtml(val)}&quot;</span>`;
  if (Array.isArray(val)) {
    if (!val.length) return '[]';
    const pad   = '  '.repeat(depth + 1);
    const close = '  '.repeat(depth);
    return `[\n${val.map(v => pad + renderJsonValue(v, depth + 1)).join(',\n')}\n${close}]`;
  }
  if (typeof val === 'object') {
    const keys = Object.keys(val);
    if (!keys.length) return '{}';
    const pad   = '  '.repeat(depth + 1);
    const close = '  '.repeat(depth);
    return `{\n${keys.map(k =>
      `${pad}<span class="json-key">&quot;${escapeHtml(k)}&quot;</span>: ${renderJsonValue(val[k], depth + 1)}`
    ).join(',\n')}\n${close}}`;
  }
  return escapeHtml(String(val));
}

function toggleHealthJson(id, btn) {
  const pre = document.getElementById(id);
  if (!pre) return;
  const collapsed = pre.classList.toggle('health-json--collapsed');
  btn.textContent = collapsed ? 'Show more' : 'Show less';
}

function renderConnections(ep) {
  const conns = ep.connections || [];
  if (conns.length === 0) {
    return `<div class="status-row">
      <div class="status-dot ${ep.status}"></div>
      <span class="status-label">${ep.label}</span>
      <span class="status-badge ${ep.status}">${statusText(ep.status)}</span>
    </div>`;
  }

  const rows = conns.map(c => {
    const connected = c.connected === true || c.connected === 'true';
    const errorText = c.error && c.error !== null && c.error !== '' ? c.error : '—';
    return `<tr>
      <td class="conn-name">${escapeHtml(String(c.name || ''))}</td>
      <td class="${connected ? 'conn-status-ok' : 'conn-status-err'}">${connected ? '&#10003; Connected' : '&#10007; Disconnected'}</td>
      <td class="conn-error-text">${escapeHtml(String(errorText))}</td>
    </tr>`;
  }).join('');

  return `
    <div class="status-row" style="margin-bottom:4px;">
      <div class="status-dot ${ep.status}"></div>
      <span class="status-label">${ep.label}</span>
      <span class="status-badge ${ep.status}">${statusText(ep.status)}</span>
    </div>
    <table class="connections-table">
      <thead><tr><th>Database</th><th>Status</th><th>Error</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function statusText(s) {
  return { ok: 'OK', error: 'Error', timeout: 'Timeout', loading: 'Checking…' }[s] || s;
}

function updateLastUpdated() {
  const el = document.getElementById('lastUpdated');
  if (!healthLoadTime || !el) return;
  const secs = Math.round((Date.now() - healthLoadTime) / 1000);
  el.textContent = secs < 5 ? 'Updated just now' : `Updated ${secs}s ago`;
}

/* ── Toast ── */
function showToast(msg, duration = 3500) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), duration);
}

/* ── Helpers ── */
function show(id) { const el = document.getElementById(id); if (el) el.style.display = ''; }
function hide(id) { const el = document.getElementById(id); if (el) el.style.display = 'none'; }
function escapeHtml(s) { return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function escapeAttr(s) { return s.replace(/"/g, '&quot;'); }

/* ── Gate (authentication) ── */

const SESSION_KEY = 'rgmc_gateway_session';

function loadSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { return null; }
}

function saveSession(data) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(data));
}

function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}

function initGate() {
  const session = loadSession();
  if (session && session.username && Array.isArray(session.systems)) {
    applySession(session);
    _refreshSessionSilently(session.username);
  }
  // else: gate stays visible (default)
}

async function _refreshSessionSilently(username) {
  try {
    const form = new FormData();
    form.append('username', username);
    const res = await fetch('/verify-username', { method: 'POST', body: form });
    if (!res.ok) return;
    const data = await res.json();
    if (!data.success) return;

    const current = loadSession();
    if (!current) return;

    const freshSystems = data.systems || [];
    const oldSystems   = current.systems || [];

    const systemsChanged =
      freshSystems.length !== oldSystems.length ||
      freshSystems.some(s => !oldSystems.includes(s)) ||
      oldSystems.some(s => !freshSystems.includes(s));

    const updatedSession = {
      ...current,
      systems:          freshSystems,
      isAdmin:          data.is_admin           || false,
      isDeveloper:      data.is_developer       || false,
      isManagement:     data.is_management      || false,
      isDepartmentHead: data.is_department_head || false,
    };
    saveSession(updatedSession);

    if (!systemsChanged) return;

    // Re-apply card filtering with fresh system list
    filterSystems(freshSystems);

    // If compact view is active, update row visibility in place
    const main = document.getElementById('mainContent');
    if (main && main.classList.contains('is-compact')) {
      const approvedSet = new Set(freshSystems.map(s => s.toLowerCase()));
      document.querySelectorAll('.st-row').forEach(row => {
        const name    = (row.querySelector('.st-name')?.textContent || '').toLowerCase();
        const visible = approvedSet.has(name);
        row.dataset.approved = String(visible);
        row.style.display    = visible ? '' : 'none';
      });
      // Update section visibility for compact tables
      document.querySelectorAll('.section:not(.health-section)').forEach(section => {
        const hasVisible = Array.from(section.querySelectorAll('.st-row'))
          .some(r => r.dataset.approved !== 'false' && r.style.display !== 'none');
        section.style.display = hasVisible ? '' : 'none';
      });
    }
  } catch {
    // Non-fatal: silent background refresh failed
  }
}

function applySession(session) {
  // 1. Filter system cards while main is still invisible (prevents flash)
  filterSystems(session.systems);

  // 2. Reveal main content; restore saved view mode before paint
  const main = document.getElementById('mainContent');
  if (main) {
    const savedView = localStorage.getItem(VIEW_KEY) || 'compact';
    if (savedView === 'compact') {
      const approvedSet = new Set((session.systems || []).map(s => s.toLowerCase()));
      buildCompactTables(approvedSet);
      main.classList.add('is-compact');
      document.getElementById('vswCards')?.classList.remove('active');
      document.getElementById('vswCompact')?.classList.add('active');
    }
    main.style.visibility = 'visible';
  }

  // 3. Populate header profile dropdown
  const headerUser = document.getElementById('headerUser');
  if (headerUser) {
    const initial     = escapeHtml((session.firstName || session.username).charAt(0).toUpperCase());
    const displayName = escapeHtml(session.displayName || session.firstName || session.username);
    const fullName    = escapeHtml(session.fullName || session.username);
    const username    = escapeHtml(session.username);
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
      navItems.push(`
        <a href="/developer" class="profile-menu-item">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
          Dev Board
        </a>`);
    }
    if (session.isAdmin || session.isManagement) {
      navItems.push(`
        <a href="/tasks" class="profile-menu-item">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
          Tasks Board
        </a>`);
    }
    if (session.isAdmin || session.isManagement) {
      navItems.push(`
        <a href="/admin" class="profile-menu-item">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>
          Admin Panel
        </a>`);
    }
    if (session.isAdmin || session.isManagement || session.isDepartmentHead) {
      navItems.push(`
        <a href="/issues" class="profile-menu-item">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          Issues
        </a>`);
    }

    headerUser.innerHTML = `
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
          <button class="profile-menu-item" onclick="openAdditionalAccess(); closeProfileMenu()">
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
            Request Additional Access
          </button>
        </div>
        <div class="profile-menu-divider"></div>
        <div class="profile-menu-section">
          <button class="profile-menu-item profile-menu-item--danger" onclick="signOut()">
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
            Sign Out
          </button>
        </div>
      </div>`;
  }

  // 4. Dismiss gate with fade
  const gate = document.getElementById('gate');
  if (gate) {
    gate.classList.add('dismissing');
    setTimeout(() => { gate.style.display = 'none'; }, 260);
  }

  // 5. Staggered entrance — section labels then cards
  // Double rAF ensures the browser paints the initial (opacity:0) state first
  requestAnimationFrame(() => requestAnimationFrame(() => {
    let labelDelay = 0;
    document.querySelectorAll('.section:not(.health-section)').forEach(section => {
      if (section.style.display !== 'none') {
        setTimeout(() => section.querySelector('.section-label')?.classList.add('label-entered'), labelDelay);
        labelDelay += 90;
      }
    });

    let cardDelay = 60;
    document.querySelectorAll('.site-card').forEach(card => {
      if (card.style.display !== 'none') {
        setTimeout(() => card.classList.add('card-entered'), cardDelay);
        cardDelay += 52;
      }
    });
  }));

  // 6. Start health refresh (deferred until after authentication)
  refreshHealth();
  setInterval(refreshHealth, 60000);
  setInterval(updateLastUpdated, 10000);

  // 7. Show onboarding tour if not yet seen by this user
  _maybeShowTour(session);

  // 8. Render access overview sidebar
  buildAccessPanel(session);

  // 9. Load recent changelog
  loadChangelog(session);

  // 10. Restore collapsed section states
  _applySectionStates();

  // 11. Load My Dashboard tab (also covers Issues I Filed)
  loadDashboard(session);

  // 12. Load Developer Status sidebar widget (developers/admins only)
  loadDevStatus(session);

  // 13. Load Discussions (now part of My Dashboard tab)
  loadDiscussions(session);
}

/* ── My Dashboard tab ─────────────────────────────────────────────────────── */

const _MW_DEV_STATUS_COLOR = {
  pending: '#6b7280',
  ongoing: '#f59e0b',
  coding:  '#3b82f6',
  testing: '#8b5cf6',
  done:    '#22c55e',
};
const _MW_DEV_STATUS_LABEL = {
  pending: 'Pending', ongoing: 'Ongoing', coding: 'Coding', testing: 'Testing', done: 'Done',
};
const _MW_ISSUE_STATUS_COLOR = {
  new: '#6b7280', open: '#3b82f6', in_progress: '#f59e0b',
  resolved: '#22c55e', closed: '#6b7280', cancelled: '#ef4444',
};
const _MW_ISSUE_STATUS_LABEL = {
  new: 'New', open: 'Open', in_progress: 'In Progress',
  resolved: 'Resolved', closed: 'Closed', cancelled: 'Cancelled',
};

function _mwFormatDate(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const today = new Date();
  const diff  = Math.round((d - today) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  if (diff < 0) return `${Math.abs(diff)}d overdue`;
  if (diff <= 7) return `${diff}d left`;
  return d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' });
}

function _dashFmtDate(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '—';
  return d.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
}

let _mwTeamStatusMap  = {}; // slug -> {label, color}, from /api/user/task-statuses
let _mwAdminStatusMap = {}; // slug -> {label, color}, from /api/admin/task-statuses

function _mwStatusLabel(map, slug) {
  return map[slug]?.label || String(slug).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}
function _mwStatusColor(map, slug) {
  return map[slug]?.color || '#6b7280';
}

function _dashBadgeHtml(color, label) {
  return `<span class="cl-type-badge" style="background:${color}1f;color:${color};border:1px solid ${color}3d;">${escapeHtml(label)}</span>`;
}

const _DASH_PAGE_SIZE = 10;
const _dashPageState  = {}; // key -> { page, filter, allItems, items, kind, hrefFn, rowFn, bodyId, pagingId, colspan, emptyMsg, doneStatuses }

/* ── My Dashboard — empty states (what's missing, why, how to get started) ── */
const _DASH_EMPTY_ICON_TASK  = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/><path d="m9 16 2 2 4-4"/></svg>`;
const _DASH_EMPTY_ICON_DEV   = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`;
const _DASH_EMPTY_ICON_ISSUE = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;

const _DASH_EMPTY_CONFIG = {
  teamtasks:      { icon: _DASH_EMPTY_ICON_TASK,  text: 'No team tasks assigned to or created by you yet.',   cta: { label: 'Open Workspace',   href: '/workspace' } },
  admintasks:     { icon: _DASH_EMPTY_ICON_TASK,  text: 'No admin tasks assigned to or created by you yet.',  cta: { label: 'Open Tasks Board', href: '/tasks' } },
  devitems:       { icon: _DASH_EMPTY_ICON_DEV,   text: 'No dev items assigned to or created by you yet.',    cta: { label: 'Open Dev Board',   href: '/developer' } },
  issuesassigned: { icon: _DASH_EMPTY_ICON_ISSUE, text: 'No issues are currently assigned to you.',            cta: null },
  filedissues:    { icon: _DASH_EMPTY_ICON_ISSUE, text: "You haven't filed any issues yet.",                   cta: { label: 'Report an issue',  href: '/general-helpdesk' } },
};

function _dashShowAll(key) {
  _dashSetStatusFilter(key, 'all');
  const sel = document.querySelector(`select[onchange*="_dashSetStatusFilter('${key}'"]`);
  if (sel) sel.value = 'all';
}

function _dashEmptyRowHtml(key, colspan) {
  const st  = _dashPageState[key];
  const cfg = _DASH_EMPTY_CONFIG[key] || {};
  // Items exist but the "Open / In Progress" filter hid all of them — a
  // different message than "you have none of these at all".
  const filteredOut = st.filter !== 'all' && st.allItems.length > 0;
  const text = filteredOut
    ? `All caught up — ${st.allItems.length} completed item${st.allItems.length === 1 ? '' : 's'} hidden by the current filter.`
    : (cfg.text || st.emptyMsg);
  const cta = filteredOut
    ? `<button class="st-empty-request" onclick="_dashShowAll('${key}')">Show all</button>`
    : (cfg.cta ? `<a class="st-empty-request" href="${cfg.cta.href}" style="text-decoration:none;">${escapeHtml(cfg.cta.label)}</a>` : '');
  return `<tr class="st-empty-row"><td colspan="${colspan}" class="st-empty-cell">
    <div class="st-empty-inner">
      ${cfg.icon || ''}
      <span>${escapeHtml(text)}</span>
      ${cta}
    </div>
  </td></tr>`;
}

function _dashTrHtml(key, id, cells) {
  return `<tr onclick="_dashQuickView('${key}','${escapeHtml(String(id))}')" style="cursor:pointer;">${cells.map(c => `<td>${c}</td>`).join('')}</tr>`;
}

function _dashRenderCategory(key, opts) {
  const prev = _dashPageState[key];
  _dashPageState[key] = {
    bodyId: opts.bodyId, pagingId: opts.pagingId, countId: opts.countId,
    colspan: opts.colspan, kind: opts.kind, hrefFn: opts.hrefFn, rowFn: opts.rowFn,
    emptyMsg: opts.emptyMsg, doneStatuses: opts.doneStatuses || [],
    allItems: opts.items,
    page:   prev?.page   || 1,
    filter: prev?.filter || 'active',
  };
  _dashApplyFilter(key);
}

function _dashFilteredItems(st) {
  if (st.filter === 'all' || !st.doneStatuses.length) return st.allItems;
  return st.allItems.filter(i => !st.doneStatuses.includes(String(i.status || '').toLowerCase()));
}

function _dashApplyFilter(key) {
  const st = _dashPageState[key];
  if (!st) return;
  st.items = _dashFilteredItems(st);
  const count = document.getElementById(st.countId);
  if (count) {
    count.textContent   = String(st.items.length);
    count.style.display = st.items.length ? '' : 'none';
  }
  _dashRenderPage(key);
}

function _dashSetStatusFilter(key, value) {
  const st = _dashPageState[key];
  if (!st) return;
  st.filter = value;
  st.page   = 1;
  _dashApplyFilter(key);
}

function _dashRenderPage(key) {
  const st = _dashPageState[key];
  if (!st) return;
  const total = st.items.length;
  const pages = Math.max(1, Math.ceil(total / _DASH_PAGE_SIZE));
  st.page = Math.min(Math.max(st.page, 1), pages);
  const start = (st.page - 1) * _DASH_PAGE_SIZE;
  const end   = Math.min(start + _DASH_PAGE_SIZE, total);

  const body = document.getElementById(st.bodyId);
  if (body) {
    const pageItems = st.items.slice(start, end);
    body.innerHTML = pageItems.length
      ? pageItems.map(st.rowFn).join('')
      : _dashEmptyRowHtml(key, st.colspan);
  }
  const pagingEl = document.getElementById(st.pagingId);
  if (pagingEl) pagingEl.innerHTML = total > _DASH_PAGE_SIZE ? _dashPaginationHtml(key, total, start, end, pages, st.page) : '';
}

function _dashSetPage(key, page) {
  const st = _dashPageState[key];
  if (!st) return;
  st.page = page;
  _dashRenderPage(key);
}

function _dashPaginationHtml(key, total, start, end, pages, page) {
  let pageButtons = '';
  const maxVisible = 7;
  if (pages <= maxVisible) {
    for (let i = 1; i <= pages; i++) pageButtons += `<button class="iss-page-btn${i === page ? ' active' : ''}" onclick="_dashSetPage('${key}',${i})">${i}</button>`;
  } else {
    const left  = Math.max(2, page - 2);
    const right = Math.min(pages - 1, page + 2);
    pageButtons += `<button class="iss-page-btn${page === 1 ? ' active' : ''}" onclick="_dashSetPage('${key}',1)">1</button>`;
    if (left > 2) pageButtons += `<span class="iss-page-ellipsis">…</span>`;
    for (let i = left; i <= right; i++) pageButtons += `<button class="iss-page-btn${i === page ? ' active' : ''}" onclick="_dashSetPage('${key}',${i})">${i}</button>`;
    if (right < pages - 1) pageButtons += `<span class="iss-page-ellipsis">…</span>`;
    pageButtons += `<button class="iss-page-btn${page === pages ? ' active' : ''}" onclick="_dashSetPage('${key}',${pages})">${pages}</button>`;
  }
  return `<div class="iss-pagination">
    <span class="iss-page-info">Showing ${start + 1}–${end} of ${total}</span>
    <div class="iss-page-controls">
      <button class="iss-page-nav" onclick="_dashSetPage('${key}',${page - 1})" ${page === 1 ? 'disabled' : ''}>
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
      </button>
      ${pageButtons}
      <button class="iss-page-nav" onclick="_dashSetPage('${key}',${page + 1})" ${page === pages ? 'disabled' : ''}>
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
      </button>
    </div>
  </div>`;
}

/* ── Dashboard quick-view modal — pops up in place instead of navigating first ── */
function _dashQvRow(label, valueHtml) {
  return `<div class="dash-qv-row"><span class="dash-qv-label">${escapeHtml(label)}</span><span class="dash-qv-value">${valueHtml}</span></div>`;
}

function _dashQvContent(kind, item) {
  if (kind === 'teamtask') {
    const slug = item.status || 'open';
    return {
      title: item.title || 'Untitled task',
      meta:  item.task_code || '',
      rows: [
        _dashQvRow('Status', _dashBadgeHtml(_mwStatusColor(_mwTeamStatusMap, slug), _mwStatusLabel(_mwTeamStatusMap, slug))),
        item.due_date ? _dashQvRow('Due', escapeHtml(_mwFormatDate(item.due_date))) : '',
        item.description ? _dashQvRow('Description', escapeHtml(_clStripHtml(item.description))) : '',
      ].join(''),
    };
  }
  if (kind === 'admintask') {
    const slug = item.status || 'open';
    return {
      title: item.task_name || 'Untitled task',
      meta:  '',
      rows: [
        _dashQvRow('Status', _dashBadgeHtml(_mwStatusColor(_mwAdminStatusMap, slug), _mwStatusLabel(_mwAdminStatusMap, slug))),
        item.description ? _dashQvRow('Description', escapeHtml(_clStripHtml(item.description))) : '',
      ].join(''),
    };
  }
  if (kind === 'devitem') {
    const status = item.status || 'pending';
    const color  = _MW_DEV_STATUS_COLOR[status] || '#6b7280';
    const label  = _MW_DEV_STATUS_LABEL[status] || status;
    return {
      title: item.title || 'Untitled item',
      meta:  item.dev_item_code || '',
      rows: [
        _dashQvRow('Status', _dashBadgeHtml(color, label)),
        item.description ? _dashQvRow('Description', escapeHtml(_clStripHtml(item.description))) : '',
      ].join(''),
    };
  }
  // issue
  const status = item.status || 'open';
  const color   = _MW_ISSUE_STATUS_COLOR[status] || '#6b7280';
  const label   = _MW_ISSUE_STATUS_LABEL[status] || status;
  return {
    title: item.title || _clStripHtml(item.description) || 'Untitled issue',
    meta:  item.ticket_number || '',
    rows: [
      _dashQvRow('Status', _dashBadgeHtml(color, label)),
      item.priority ? _dashQvRow('Priority', escapeHtml(item.priority)) : '',
      _dashQvRow('Reported', _dashFmtDate(item.created_at)),
      item.description ? _dashQvRow('Description', escapeHtml(_clStripHtml(item.description).slice(0, 400))) : '',
    ].join(''),
  };
}

function _dashQuickView(key, id) {
  const st = _dashPageState[key];
  const item = st?.items.find(i => String(i.id) === id);
  if (!st || !item) return;
  const { title, meta, rows } = _dashQvContent(st.kind, item);
  document.getElementById('dashQvTitle').textContent   = title;
  document.getElementById('dashQvMeta').textContent    = meta;
  document.getElementById('dashQvBody').innerHTML      = rows;
  document.getElementById('dashQvOpenLink').href       = st.hrefFn(item);
  document.getElementById('dashQuickViewModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeDashQuickView() {
  document.getElementById('dashQuickViewModal').classList.remove('open');
  document.body.style.overflow = '';
}

function _dashStatTile(value, label) {
  return `<div class="dash-stat-tile"><div class="dash-stat-value" data-target="${value}">0</div><div class="dash-stat-label">${escapeHtml(label)}</div></div>`;
}

function _animateStatValue(el, target) {
  if (_rm.matches || !target) { el.textContent = target; return; }
  const duration = 500;
  const start    = performance.now();
  function tick(now) {
    const p      = Math.min((now - start) / duration, 1);
    const eased  = 1 - Math.pow(1 - p, 3);
    el.textContent = Math.round(target * eased);
    if (p < 1) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function _botAdDismissKey(username) { return `rgmc-bot-ad-dismissed_${username}`; }
function _isBotAdDismissed(username) { return !!localStorage.getItem(_botAdDismissKey(username)); }

function _dashBotAdTile() {
  return `<div class="dash-stat-tile dash-stat-tile--bot">
    <button type="button" class="dash-stat-dismiss" onclick="_dismissBotAdTile(event)" aria-label="Dismiss">&times;</button>
    <a class="dash-stat-bot-link" href="#" onclick="_openRgmcBotChat(event)">
      <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 0 2 2z"/></svg>
      <div class="dash-stat-label">RGMC Bot on Teams</div>
    </a>
  </div>`;
}

function _openRgmcBotChat(e) {
  e.preventDefault();
  const teamsAppId = document.getElementById('dashStats')?.dataset.teamsAppId;
  if (!teamsAppId) return;
  const msg = encodeURIComponent('Hi! Tell me about getting ticket updates here.');
  window.open(`https://teams.microsoft.com/l/chat/0/0?users=28:${teamsAppId}&message=${msg}`, '_blank', 'noopener');
}

function _dismissBotAdTile(e) {
  e.preventDefault();
  e.stopPropagation();
  const session = loadSession();
  if (session?.username) localStorage.setItem(_botAdDismissKey(session.username), '1');
  e.currentTarget.closest('.dash-stat-tile--bot')?.remove();
}

async function loadDashboard(session) {
  if (!session?.username) return;
  const headers   = { 'X-Gateway-Username': session.username };
  const showDev   = session.isDeveloper || session.isAdmin;
  const showAdmin = !!session.isAdmin;

  const devSection   = document.getElementById('dashDevItemsSection');
  const adminSection = document.getElementById('dashAdminTasksSection');
  if (devSection)   devSection.style.display   = showDev   ? '' : 'none';
  if (adminSection) adminSection.style.display = showAdmin ? '' : 'none';

  const [tasksRes, devRes, adminTasksRes, myIssuesRes, filedIssuesRes, teamStatusesRes, adminStatusesRes] = await Promise.allSettled([
    fetch('/api/user/tasks?scope=involved', { headers }),
    showDev   ? fetch('/api/dev/items', { headers }) : Promise.resolve(null),
    showAdmin ? fetch('/api/tasks', { headers })     : Promise.resolve(null),
    fetch('/api/user/issues/mine', { headers }),
    fetch('/api/user/issues/filed', { headers }),
    fetch('/api/user/task-statuses', { headers }),
    showAdmin ? fetch('/api/admin/task-statuses', { headers }) : Promise.resolve(null),
  ]);

  const tasks = tasksRes.status === 'fulfilled' && tasksRes.value?.ok
    ? await tasksRes.value.json().catch(() => []) : [];
  const devItemsAll = (devRes.status === 'fulfilled' && devRes.value?.ok)
    ? await devRes.value.json().catch(() => []) : [];
  const adminTasksAll = (adminTasksRes.status === 'fulfilled' && adminTasksRes.value?.ok)
    ? await adminTasksRes.value.json().catch(() => []) : [];
  const myIssues = myIssuesRes.status === 'fulfilled' && myIssuesRes.value?.ok
    ? await myIssuesRes.value.json().catch(() => []) : [];
  const filedIssues = filedIssuesRes.status === 'fulfilled' && filedIssuesRes.value?.ok
    ? await filedIssuesRes.value.json().catch(() => []) : [];
  const teamStatuses = (teamStatusesRes.status === 'fulfilled' && teamStatusesRes.value?.ok)
    ? await teamStatusesRes.value.json().catch(() => []) : [];
  const adminStatuses = (adminStatusesRes.status === 'fulfilled' && adminStatusesRes.value?.ok)
    ? await adminStatusesRes.value.json().catch(() => []) : [];
  _mwTeamStatusMap  = Object.fromEntries((Array.isArray(teamStatuses)  ? teamStatuses  : []).map(s => [s.slug, s]));
  _mwAdminStatusMap = Object.fromEntries((Array.isArray(adminStatuses) ? adminStatuses : []).map(s => [s.slug, s]));

  const devItems = Array.isArray(devItemsAll)
    ? devItemsAll.filter(d => d.assigned_to === session.username || d.created_by === session.username)
    : [];
  const adminTasks = Array.isArray(adminTasksAll)
    ? adminTasksAll.filter(t => t.assigned_to === session.username || t.created_by === session.username)
    : [];
  const tasksArr      = Array.isArray(tasks) ? tasks : [];
  const myIssuesArr   = Array.isArray(myIssues) ? myIssues : [];
  const filedArr      = Array.isArray(filedIssues) ? filedIssues : [];

  _dashRenderCategory('teamtasks', {
    bodyId: 'dashTeamTasksList', pagingId: 'dashTeamTasksPaging', countId: 'dashTeamTasksCount',
    colspan: 4, items: tasksArr, kind: 'teamtask', doneStatuses: ['done'],
    hrefFn: t => `/workspace?task=${encodeURIComponent(t.id)}`,
    emptyMsg: 'No team tasks assigned to or created by you.',
    rowFn: t => {
      const slug  = t.status || 'open';
      const color = _mwStatusColor(_mwTeamStatusMap, slug);
      const label = _mwStatusLabel(_mwTeamStatusMap, slug);
      return _dashTrHtml('teamtasks', t.id, [
        t.task_code ? escapeHtml(t.task_code) : '—',
        escapeHtml((t.title || 'Untitled').slice(0, 96)),
        _dashBadgeHtml(color, label),
        t.due_date ? escapeHtml(_mwFormatDate(t.due_date)) : '—',
      ]);
    },
  });

  if (showAdmin) {
    _dashRenderCategory('admintasks', {
      bodyId: 'dashAdminTasksList', pagingId: 'dashAdminTasksPaging', countId: 'dashAdminTasksCount',
      colspan: 2, items: adminTasks, kind: 'admintask', doneStatuses: ['done', 'closed'],
      hrefFn: t => `/tasks?task=${encodeURIComponent(t.id)}`,
      emptyMsg: 'No admin tasks assigned to or created by you.',
      rowFn: t => {
        const slug = t.status || 'open';
        return _dashTrHtml('admintasks', t.id, [
          escapeHtml((t.task_name || 'Untitled').slice(0, 96)),
          _dashBadgeHtml(_mwStatusColor(_mwAdminStatusMap, slug), _mwStatusLabel(_mwAdminStatusMap, slug)),
        ]);
      },
    });
  }

  if (showDev) {
    _dashRenderCategory('devitems', {
      bodyId: 'dashDevItemsList', pagingId: 'dashDevItemsPaging', countId: 'dashDevItemsCount',
      colspan: 3, items: devItems, kind: 'devitem', doneStatuses: ['done'],
      hrefFn: d => `/developer?item=${encodeURIComponent(d.id)}`,
      emptyMsg: 'No dev items assigned to or created by you.',
      rowFn: d => {
        const status = d.status || 'pending';
        const color  = _MW_DEV_STATUS_COLOR[status] || '#6b7280';
        const label  = _MW_DEV_STATUS_LABEL[status] || status;
        return _dashTrHtml('devitems', d.id, [
          d.dev_item_code ? escapeHtml(d.dev_item_code) : '—',
          escapeHtml((d.title || 'Untitled').slice(0, 96)),
          _dashBadgeHtml(color, label),
        ]);
      },
    });
  }

  _dashRenderCategory('issuesassigned', {
    bodyId: 'dashIssuesAssignedList', pagingId: 'dashIssuesAssignedPaging', countId: 'dashIssuesAssignedCount',
    colspan: 5, items: myIssuesArr, kind: 'issue', doneStatuses: ['resolved', 'closed', 'cancelled'],
    hrefFn: iss => `/admin/issues/${encodeURIComponent(iss.id)}`,
    emptyMsg: 'No issues currently assigned to you.',
    rowFn: iss => {
      const status = iss.status || 'open';
      const color   = _MW_ISSUE_STATUS_COLOR[status] || '#6b7280';
      const label   = _MW_ISSUE_STATUS_LABEL[status] || status;
      const title   = escapeHtml((iss.title || _clStripHtml(iss.description) || 'Untitled issue').slice(0, 96));
      return _dashTrHtml('issuesassigned', iss.id, [
        iss.ticket_number ? escapeHtml(iss.ticket_number) : '—',
        title,
        _dashBadgeHtml(color, label),
        iss.priority ? escapeHtml(iss.priority) : '—',
        _dashFmtDate(iss.created_at),
      ]);
    },
  });

  // Issues I Filed — dedicated table
  _dashRenderCategory('filedissues', {
    bodyId: 'filedIssuesBody', pagingId: 'filedIssuesPaging', countId: 'filedIssuesCount',
    colspan: 5, items: filedArr, kind: 'issue', doneStatuses: ['resolved', 'closed', 'cancelled'],
    hrefFn: iss => `/admin/issues/${encodeURIComponent(iss.id)}`,
    emptyMsg: "You haven't filed any issues yet.",
    rowFn: iss => {
      const status = iss.status || 'open';
      const color   = _MW_ISSUE_STATUS_COLOR[status] || '#6b7280';
      const label   = _MW_ISSUE_STATUS_LABEL[status] || status;
      const title   = escapeHtml((iss.title || _clStripHtml(iss.description) || 'Untitled issue').slice(0, 96));
      return _dashTrHtml('filedissues', iss.id, [
        iss.ticket_number ? escapeHtml(iss.ticket_number) : '—',
        title,
        _dashBadgeHtml(color, label),
        iss.priority ? escapeHtml(iss.priority) : '—',
        _dashFmtDate(iss.created_at),
      ]);
    },
  });

  // Summary analytics strip
  const statsEl = document.getElementById('dashStats');
  if (statsEl) {
    const tiles = [_dashStatTile(tasksArr.length, 'Team Tasks')];
    if (showAdmin) tiles.push(_dashStatTile(adminTasks.length, 'Admin Tasks'));
    if (showDev)   tiles.push(_dashStatTile(devItems.length, 'Dev Items'));
    tiles.push(_dashStatTile(myIssuesArr.length, 'Issues Assigned'));
    tiles.push(_dashStatTile(filedArr.length, 'Issues Filed'));
    if (statsEl.dataset.teamsAppId && !_isBotAdDismissed(session.username)) {
      tiles.push(_dashBotAdTile());
    }
    statsEl.innerHTML = tiles.join('');
    statsEl.querySelectorAll('.dash-stat-value[data-target]').forEach(el => {
      _animateStatValue(el, parseInt(el.dataset.target, 10) || 0);
    });
  }
}

/* ── Discussions tab ─────────────────────────────────────────────────────── */

const _DISC_STATUS_COLOR = {
  pending: '#6b7280', scheduled: '#3b82f6', cancelled: '#ef4444', finished: '#22c55e',
};
const _DISC_STATUS_LABEL = {
  pending: 'Pending', scheduled: 'Scheduled', cancelled: 'Cancelled', finished: 'Finished',
};
let _discSession   = null;
let _discCache     = [];
let _discViewId    = null;
let _discViewItems = [];

async function loadDiscussions(session) {
  const feed    = document.getElementById('discussionsFeed');
  const countEl = document.getElementById('discussionsCount');
  if (!feed || !session?.username) return;
  _discSession = session;

  try {
    const res  = await fetch('/api/user/discussions', { headers: { 'X-Gateway-Username': session.username } });
    const data = res.ok ? await res.json().catch(() => []) : [];
    _discCache = Array.isArray(data) ? data : [];

    if (countEl) {
      countEl.textContent   = String(_discCache.length);
      countEl.style.display = _discCache.length ? '' : 'none';
    }
    _renderDiscussions();
  } catch {
    feed.innerHTML = '<div class="changelog-empty">Couldn\'t load your discussions.</div>';
  }
}

function _renderDiscussions() {
  const feed = document.getElementById('discussionsFeed');
  if (!feed) return;
  if (!_discCache.length) {
    feed.innerHTML = '<div class="changelog-empty">You have no discussions yet.</div>';
    return;
  }
  feed.innerHTML = _discCache.map(_discEntryHtml).join('');
}

function _discEntryHtml(d) {
  const status  = d.status || 'pending';
  const color   = _DISC_STATUS_COLOR[status] || '#6b7280';
  const label   = _DISC_STATUS_LABEL[status] || status;
  const title   = escapeHtml((d.title || 'Untitled discussion').slice(0, 120));
  const sched   = d.scheduled_at ? `<span class="cl-sys-pill">${escapeHtml(_mwFormatDate(d.scheduled_at))}</span>` : '';
  const dept    = d.department_name ? `<span class="cl-sys-pill">${escapeHtml(d.department_name)}</span>` : '';
  const count   = (d.participants || []).length;
  const peopleStr = count ? `${count} participant${count !== 1 ? 's' : ''}` : 'No participants';

  return `
  <div class="cl-entry" onclick="openDiscViewModal('${escapeHtml(d.id)}')" style="cursor:pointer;">
    <div class="cl-icon" style="background:${color}1f;color:${color}">
      <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
    </div>
    <div class="cl-body">
      <div class="cl-top">
        <span class="cl-type-badge" style="background:${color}1f;color:${color};border:1px solid ${color}3d;">${escapeHtml(label)}</span>
        ${sched}
        ${dept}
      </div>
      <div class="cl-title" title="${title}">${title}</div>
      <div class="cl-meta">
        <span>${escapeHtml(peopleStr)}</span>
      </div>
    </div>
  </div>`;
}

function openDiscViewModal(id) {
  const d = _discCache.find(x => x.id === id);
  if (!d) return;
  _discViewId = id;
  document.getElementById('discViewTitle').textContent = d.title || 'Untitled discussion';
  const status = d.status || 'pending';
  const bits = [_DISC_STATUS_LABEL[status] || status];
  if (d.scheduled_at) bits.push(`Scheduled for ${_mwFormatDate(d.scheduled_at)}`);
  if (d.department_name) bits.push(d.department_name);
  document.getElementById('discViewMeta').textContent = bits.join(' · ');
  document.getElementById('discViewDesc').textContent = d.description || 'No description provided.';
  document.getElementById('discViewCommentInput').value = '';
  document.getElementById('discViewCommentError').style.display = 'none';
  _loadDiscViewComments(id);
  document.getElementById('discViewModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeDiscViewModal() {
  document.getElementById('discViewModal').classList.remove('open');
  document.body.style.overflow = '';
  _discViewId = null;
}

async function _loadDiscViewComments(id) {
  const list = document.getElementById('discViewCommentsList');
  if (!list || !_discSession?.username) return;
  list.innerHTML = '<div class="health-loading"><div class="spinner"></div><span>Loading…</span></div>';
  try {
    const res = await fetch(`/api/discussions/${encodeURIComponent(id)}/comments`, {
      headers: { 'X-Gateway-Username': _discSession.username },
    });
    if (!res.ok) throw new Error('Failed');
    _discViewItems = await res.json();
    _renderDiscViewComments();
  } catch {
    list.innerHTML = '<div class="epic-comments-empty">Failed to load comments.</div>';
  }
}

function _renderDiscViewComments() {
  const list    = document.getElementById('discViewCommentsList');
  const countEl = document.getElementById('discViewCommentCount');
  if (!list) return;
  if (countEl) countEl.textContent = _discViewItems.length || '';
  if (!_discViewItems.length) {
    list.innerHTML = '<div class="epic-comments-empty">No comments yet.</div>';
    return;
  }
  list.innerHTML = _discViewItems.map(c => {
    const name = escapeHtml(c.username || 'Unknown');
    const init = escapeHtml((c.username || '?').charAt(0).toUpperCase());
    return `<div class="epic-comment-entry">
      <div class="epic-comment-avatar">${init}</div>
      <div class="epic-comment-body">
        <div class="epic-comment-meta">
          <span class="epic-comment-author">${name}</span>
          <span class="epic-comment-time">${_clTimeAgo(c.created_at)}</span>
        </div>
        <div class="epic-comment-text">${escapeHtml(c.comment || '').replace(/\n/g, '<br>')}</div>
      </div>
    </div>`;
  }).join('');
  list.scrollTop = list.scrollHeight;
}

async function postDiscViewComment() {
  if (!_discViewId || !_discSession?.username) return;
  const input   = document.getElementById('discViewCommentInput');
  const errEl   = document.getElementById('discViewCommentError');
  const comment = (input?.value || '').trim();
  errEl.style.display = 'none';
  if (!comment) { errEl.textContent = 'Comment cannot be empty.'; errEl.style.display = ''; return; }
  const btn = document.getElementById('discViewCommentSubmitBtn');
  setBtnLoading(btn, true, 'Posting…');
  try {
    const res = await fetch(`/api/discussions/${encodeURIComponent(_discViewId)}/comments`, {
      method:  'POST',
      headers: { 'X-Gateway-Username': _discSession.username, 'Content-Type': 'application/json' },
      body:    JSON.stringify({ comment }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Failed to post comment');
    input.value = '';
    _loadDiscViewComments(_discViewId);
  } catch (err) {
    errEl.textContent = err.message;
    errEl.style.display = '';
  } finally {
    setBtnLoading(btn, false);
  }
}

function buildAccessPanel(session) {
  const panel = document.getElementById('accessPanel');
  if (!panel) return;

  const userSystems = new Set((session.systems || []).map(s => s.toLowerCase()));
  const allSites    = (typeof ALL_SITES !== 'undefined' ? ALL_SITES : []);

  const allRgmc = allSites.filter(s => s.category === 'RGMC'      && !s.is_windows_based && !s.is_task);
  const allSbic = allSites.filter(s => s.category === 'SBIC'      && !s.is_windows_based && !s.is_task);
  const allNav  = allSites.filter(s => s.category === 'NAV Sites' && !s.is_windows_based && !s.is_task);
  const allWin  = allSites.filter(s => s.is_windows_based && !s.is_task);
  const allTask = allSites.filter(s => s.is_task);

  const cnt = arr => arr.filter(s => userSystems.has(s.name.toLowerCase())).length;
  const uRgmc = cnt(allRgmc), uSbic = cnt(allSbic), uNav = cnt(allNav), uWin = cnt(allWin), uTask = cnt(allTask);
  const totalUser = userSystems.size;
  const totalAll  = allSites.length;
  const pct       = totalAll ? Math.min(100, Math.round(totalUser / totalAll * 100)) : 0;

  const rolesHtml = [
    session.isAdmin          && '<span class="ap-role ap-role-admin">Admin</span>',
    session.isDeveloper      && '<span class="ap-role ap-role-dev">Dev</span>',
    session.isManagement     && '<span class="ap-role ap-role-mgmt">Mgmt</span>',
    session.isDepartmentHead && '<span class="ap-role ap-role-depthead">Dept. Head</span>',
  ].filter(Boolean).join('');

  const chipHtml = (cls, label, user, total) => {
    if (total === 0) return '';
    const none = user === 0;
    return `
      <div class="ap-sys-chip ${cls}${none ? ' chip-none' : ''}">
        <span class="ap-sys-dot"></span>
        <span>${label}</span>
        <span class="ap-sys-count">${user}<span style="opacity:0.5">/${total}</span></span>
      </div>`;
  };

  const sysChips = [
    chipHtml('chip-rgmc', 'RGMC',    uRgmc, allRgmc.length),
    chipHtml('chip-sbic', 'SBIC',    uSbic, allSbic.length),
    chipHtml('chip-nav',  'NAV',     uNav,  allNav.length),
    chipHtml('chip-win',  'WIN',     uWin,  allWin.length),
    chipHtml('chip-task', 'TOOLS',   uTask, allTask.length),
  ].join('');

  const svgCheck = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
  const svgLock  = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
  const svgExt   = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;

  const featDefs = [
    {
      label: 'My Team Workspace',
      href:  '/workspace',
      icon: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>`,
      ok: true,
    },
    {
      label: 'IT Helpdesk',
      href:  '/helpdesk',
      icon: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
      ok: true,
    },
    {
      label: 'General Helpdesk',
      href:  '/general-helpdesk',
      icon: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/></svg>`,
      ok: true,
    },
    {
      label: 'Report Problem',
      icon: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
      ok: true,
      action: true,
    },
    {
      label: 'Tasks Board',
      href:  '/tasks',
      icon: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>`,
      ok: session.isAdmin || session.isManagement,
      gate: 'Admin',
      gateCls: 'gate-admin',
    },
    {
      label: 'Admin Panel',
      href:  '/admin',
      icon: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>`,
      ok: session.isAdmin || session.isManagement,
      gate: 'Admin',
      gateCls: 'gate-admin',
    },
    {
      label: 'Dev Board',
      href:  '/developer',
      icon: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`,
      ok: session.isDeveloper || session.isAdmin,
      gate: 'Dev',
      gateCls: 'gate-dev',
    },
  ];

  const featHtml = featDefs.map(f => {
    const locked  = !f.ok;
    const iconCls = locked ? 'icon-locked' : 'icon-available';
    const gateTag = f.gate ? `<span class="ap-feat-gate ${f.gateCls}">${f.gate}</span>` : '';
    const svgIcon = locked ? svgLock : (f.href ? svgExt : svgCheck);
    const tag     = f.href && !locked ? 'a' : 'div';
    const hrefAttr = f.href && !locked ? ` href="${f.href}"` : '';
    return `
      <${tag} class="ap-feature${locked ? ' feature-locked' : ''}"${hrefAttr}>
        <div class="ap-feat-icon ${iconCls}">${f.icon}</div>
        <div class="ap-feat-body">
          <div class="ap-feat-name">${f.label}</div>
        </div>
        ${gateTag}
      </${tag}>`;
  }).join('');

  const svgShield = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2 4 5v6c0 5 3.5 9.4 8 11 4.5-1.6 8-6 8-11V5l-8-3z"/><path d="M9 12l2 2 4-4"/></svg>`;
  const svgPlus  = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`;

  panel.innerHTML = `
    <div class="ap-gold-bar"></div>
    <div class="ap-inner">
      <div class="ap-header">
        <div class="ap-icon">${svgShield}</div>
        <div class="ap-header-text">
          <div class="ap-title">Your Access</div>
          <div class="ap-subtitle">Portal overview</div>
        </div>
        ${rolesHtml ? `<div class="ap-roles">${rolesHtml}</div>` : ''}
      </div>

      <div class="ap-divider"></div>

      <div class="ap-section">
        <div class="ap-section-label">Systems</div>
        <div class="ap-sys-chips">${sysChips}</div>
        <div class="ap-bar-row">
          <div class="ap-bar-track">
            <div class="ap-bar-fill" style="width:${pct}%"></div>
          </div>
          <span class="ap-bar-label">${totalUser} / ${totalAll}</span>
        </div>
      </div>

      <div class="ap-divider"></div>

      <div class="ap-section">
        <div class="ap-section-label">Features</div>
        <div class="ap-features">${featHtml}</div>
      </div>

      <div class="ap-divider"></div>

      <div class="ap-footer">
        <button class="ap-request-btn" onclick="openAdditionalAccess()">
          ${svgPlus}
          Request more access
        </button>
      </div>
    </div>`;

  requestAnimationFrame(() => panel.classList.add('ap-ready'));
}

/* ── Developer Status (compact sidebar widget) ── */

const _DSP_LEVEL_LABEL = { idle: 'Idle', busy: 'Busy', verybusy: 'Very Busy' };
const _DSP_LEVEL_COLOR = { idle: '#6b7280', busy: '#f59e0b', verybusy: '#ef4444' };

function _dspWorkloadLevel(count) {
  if (count === 0) return 'idle';
  if (count <= 3)  return 'busy';
  return 'verybusy';
}

async function loadDevStatus(session) {
  const panel = document.getElementById('devStatusPanel');
  if (!panel || !session?.username) return;

  // Same gate as the Dev Board / Dev Items endpoints (is_developer or is_admin)
  if (!(session.isDeveloper || session.isAdmin)) {
    panel.style.display = 'none';
    return;
  }

  const headers = { 'X-Gateway-Username': session.username };
  const [membersRes, itemsRes] = await Promise.allSettled([
    fetch('/api/dev/members', { headers }),
    fetch('/api/dev/items',   { headers }),
  ]);

  const members = membersRes.status === 'fulfilled' && membersRes.value?.ok
    ? await membersRes.value.json().catch(() => []) : [];
  const items = itemsRes.status === 'fulfilled' && itemsRes.value?.ok
    ? await itemsRes.value.json().catch(() => []) : [];

  if (!Array.isArray(members) || !members.length) {
    panel.style.display = 'none';
    return;
  }

  const activeCounts = {};
  (Array.isArray(items) ? items : []).forEach(it => {
    if (it.status === 'done' || !it.assigned_to) return;
    activeCounts[it.assigned_to] = (activeCounts[it.assigned_to] || 0) + 1;
  });

  const devs = members.map(m => {
    const count = activeCounts[m.username] || 0;
    return {
      name:  m.display_name || [m.first_name, m.last_name].filter(Boolean).join(' ') || m.username,
      count,
      level: _dspWorkloadLevel(count),
    };
  }).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const summary = { idle: 0, busy: 0, verybusy: 0 };
  devs.forEach(d => summary[d.level]++);

  const summaryHtml = ['idle', 'busy', 'verybusy'].map(level => `
    <span class="dsp-summary-chip">
      <span class="dsp-dot" style="background:${_DSP_LEVEL_COLOR[level]}"></span>${_DSP_LEVEL_LABEL[level]} <b>${summary[level]}</b>
    </span>`).join('');

  const rowsHtml = devs.map(d => `
    <div class="dsp-dev-row" title="${escapeHtml(d.name)} — ${_DSP_LEVEL_LABEL[d.level]} (${d.count} active dev item${d.count === 1 ? '' : 's'})">
      <span class="dsp-dev-dot" style="background:${_DSP_LEVEL_COLOR[d.level]}"></span>
      <span class="dsp-dev-name">${escapeHtml(d.name)}</span>
      <span class="dsp-dev-count">${d.count}</span>
    </div>`).join('');

  const svgPeople = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`;

  panel.innerHTML = `
    <div class="dsp-gold-bar"></div>
    <div class="dsp-inner">
      <div class="dsp-header">
        <div class="dsp-icon">${svgPeople}</div>
        <div class="dsp-header-text">
          <div class="dsp-title">Developer Status</div>
          <div class="dsp-subtitle">Team workload</div>
        </div>
      </div>
      <div class="dsp-divider"></div>
      <div class="dsp-section">
        <div class="dsp-summary-row">${summaryHtml}</div>
      </div>
      <div class="dsp-divider"></div>
      <div class="dsp-section dsp-list-section">
        <div class="dsp-list">${rowsHtml}</div>
      </div>
    </div>`;

  panel.style.display = '';
  requestAnimationFrame(() => panel.classList.add('dsp-ready'));
}

/* ── Changelog ── */

let _clAllData   = [];
let _clPage      = 0;
const _clPageSize = 10;
let _clDays      = 30;
let _clSession   = null;
const _CL_DAYS_KEY = 'rgmc-cl-days';

async function loadChangelog(session) {
  _clSession = session;
  _clDays    = parseInt(localStorage.getItem(_CL_DAYS_KEY) || '30', 10);
  const sel  = document.getElementById('clDaysSelect');
  if (sel) sel.value = String(_clDays);
  await _fetchChangelog();
}

async function _fetchChangelog() {
  const section = document.getElementById('changelogSection');
  const feed    = document.getElementById('changelogFeed');
  if (!section || !feed || !_clSession) return;

  feed.innerHTML = '<div class="health-loading"><div class="spinner"></div><span>Loading changes…</span></div>';
  const pgEl = document.getElementById('clPagination');
  if (pgEl) pgEl.style.display = 'none';

  try {
    const res  = await fetch(`/api/changelog?days=${_clDays}`, { headers: { 'X-Gateway-Username': _clSession.username } });
    const data = await res.json();

    _clAllData = Array.isArray(data) ? data : [];
    _clPage    = 0;
    _renderClPage();
    section.style.display = '';
    _animateChangelogLabel();
  } catch {
    // Silently omit the section on error
  }
}

function _renderClPage() {
  const feed    = document.getElementById('changelogFeed');
  const pgEl    = document.getElementById('clPagination');
  const prevBtn = document.getElementById('clPrevBtn');
  const nextBtn = document.getElementById('clNextBtn');
  const infoEl  = document.getElementById('clPageInfo');
  if (!feed) return;

  if (!_clAllData.length) {
    feed.innerHTML = '<div class="changelog-empty">No changes in this time range.</div>';
    if (pgEl) pgEl.style.display = 'none';
    return;
  }

  const totalPages = Math.ceil(_clAllData.length / _clPageSize);
  const start      = _clPage * _clPageSize;
  const slice      = _clAllData.slice(start, start + _clPageSize);

  feed.innerHTML = slice.map(_clEntryHtml).join('');

  if (pgEl) {
    if (totalPages > 1) {
      pgEl.style.display = '';
      if (prevBtn) prevBtn.disabled = _clPage === 0;
      if (nextBtn) nextBtn.disabled = _clPage >= totalPages - 1;
      if (infoEl) infoEl.textContent = `Page ${_clPage + 1} of ${totalPages}`;
    } else {
      pgEl.style.display = 'none';
    }
  }
}

function clGoPage(dir) {
  const totalPages = Math.ceil(_clAllData.length / _clPageSize);
  _clPage = Math.max(0, Math.min(totalPages - 1, _clPage + dir));
  _renderClPage();
  document.getElementById('changelogSection')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function clSetDays(n) {
  _clDays = n;
  localStorage.setItem(_CL_DAYS_KEY, String(n));
  _fetchChangelog();
}

function _animateChangelogLabel() {
  const label = document.getElementById('changelogLabel');
  if (!label) return;
  setTimeout(() => label.classList.add('label-entered'), 60);
}

function _clTypeInfo(type) {
  const t = (type || '').toLowerCase();
  if (t === 'bug' || t === 'bugfix' || t === 'fix')
    return { label: 'Fix',     iconCls: 'cl-icon-fix',     badgeCls: 'cl-type-fix',     svg: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>' };
  if (t === 'feature' || t === 'feat')
    return { label: 'Feature', iconCls: 'cl-icon-feature', badgeCls: 'cl-type-feature', svg: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>' };
  if (t === 'improvement' || t === 'improve' || t === 'enhancement')
    return { label: 'Update',  iconCls: 'cl-icon-improve', badgeCls: 'cl-type-improve', svg: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>' };
  if (t === 'task')
    return { label: 'Task',    iconCls: 'cl-icon-task',    badgeCls: 'cl-type-task',    svg: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>' };
  return { label: type || 'Done', iconCls: 'cl-icon-default', badgeCls: 'cl-type-default', svg: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>' };
}

function _clTimeAgo(isoStr) {
  if (!isoStr) return '';
  const diff = Date.now() - new Date(isoStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 2)   return 'just now';
  if (mins < 60)  return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24)   return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30)  return `${days}d ago`;
  const mo = Math.floor(days / 30);
  return `${mo}mo ago`;
}

function _clStripHtml(html) {
  if (!html) return '';
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  return (tmp.innerText || tmp.textContent || '').trim().replace(/\s+/g, ' ');
}

function _clEntryHtml(item) {
  const { label, iconCls, badgeCls, svg } = _clTypeInfo(item.type);
  const timeStr  = _clTimeAgo(item.actual_end_date || item.created_at);
  const title    = escapeHtml(item.title || '');
  const assignee = item.assigned_to ? `<span class="cl-assignee">@${escapeHtml(item.assigned_to)}</span>` : '';
  const sysPills = (item.systems || []).map(s =>
    `<span class="cl-sys-pill">${escapeHtml(s)}</span>`).join('');

  const plainDesc = _clStripHtml(item.description);
  const descHtml  = plainDesc
    ? `<div class="cl-desc">${linkifyText(plainDesc)}</div>`
    : '';

  const actionTags = (item.action_names || []).map(a =>
    `<span class="cl-action-tag">${escapeHtml(a)}</span>`).join('');
  const actionsHtml = actionTags
    ? `<div class="cl-actions">${actionTags}</div>`
    : '';

  return `
  <div class="cl-entry">
    <div class="cl-icon ${iconCls}">${svg}</div>
    <div class="cl-body">
      <div class="cl-top">
        <span class="cl-type-badge ${badgeCls}">${escapeHtml(label)}</span>
        ${sysPills ? `<div class="cl-systems">${sysPills}</div>` : ''}
      </div>
      <div class="cl-title" title="${title}">${title}</div>
      ${descHtml}
      ${actionsHtml}
      <div class="cl-meta">
        ${assignee}
        ${assignee && timeStr ? '<span class="cl-meta-sep">·</span>' : ''}
        ${timeStr ? `<span>${escapeHtml(timeStr)}</span>` : ''}
      </div>
    </div>
  </div>`;
}

function filterSystems(approvedSystems) {
  const approved = new Set((approvedSystems || []).map(s => s.toLowerCase()));

  document.querySelectorAll('.site-card').forEach(card => {
    const name = (card.querySelector('.site-card-name')?.textContent || '').trim();
    card.style.display = approved.has(name.toLowerCase()) ? '' : 'none';
  });

  // Hide entire section if it has no visible cards AND no compact empty state
  document.querySelectorAll('.section:not(.health-section)').forEach(section => {
    const hasVisible  = Array.from(section.querySelectorAll('.site-card')).some(c => c.style.display !== 'none');
    const hasEmptyRow = !!section.querySelector('.st-empty-row');
    section.style.display = (hasVisible || hasEmptyRow) ? '' : 'none';
  });
}

function _gateStepTransition(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('gate-step-anim');
  void el.offsetWidth; // restart the animation even if it was just played
  el.classList.add('gate-step-anim');
}

function showGateLogin() {
  hide('gateOptions');
  show('gateLogin');
  show('gateLoginActions');
  hide('gateLoading');
  hide('gateError');
  _gateStepTransition('gateLogin');
  const input = document.getElementById('gateUsername');
  if (input) { input.value = ''; input.focus(); }
}

function showGateOptions() {
  hide('gateLogin');
  show('gateOptions');
  _gateStepTransition('gateOptions');
}

function toggleGatePassword() {
  const inp = document.getElementById('gatePassword');
  if (!inp) return;
  inp.type = inp.type === 'password' ? 'text' : 'password';
}

function _gateShowError(msg) {
  document.getElementById('gateError').textContent = msg;
  show('gateError');
  const input = document.getElementById('gateUsername');
  if (input) {
    input.classList.remove('input-shake');
    void input.offsetWidth; // restart the animation even if it was just played
    input.classList.add('input-shake');
  }
}

async function signIn() {
  const username = (document.getElementById('gateUsername')?.value || '').trim();
  const password = (document.getElementById('gatePassword')?.value || '').trim();
  if (!username) {
    _gateShowError('Please enter your username or email.');
    return;
  }

  hide('gateError');
  hide('gateLoginActions');
  show('gateLoading');

  try {
    const form = new FormData();
    form.append('username', username);
    form.append('password', password);
    const res  = await fetch('/verify-username', { method: 'POST', body: form });
    const data = await res.json();

    if (data.success) {
      const session = {
        username:         data.username,
        firstName:        data.first_name,
        fullName:         data.full_name,
        displayName:      data.display_name || '',
        avatarUrl:        data.avatar_url   || '',
        company:          data.company,
        department:       data.department,
        email:            data.email,
        systems:          data.systems,
        isAdmin:          data.is_admin          || false,
        isDeveloper:      data.is_developer      || false,
        isManagement:     data.is_management     || false,
        isDepartmentHead: data.is_department_head || false,
      };

      if (data.needs_password_setup) {
        // Redirect to password setup — pass username via sessionStorage
        sessionStorage.setItem('setup_username', data.username);
        sessionStorage.setItem('setup_session', JSON.stringify(session));
        location.href = '/setup-password';
        return;
      }

      saveSession(session);
      applySession(session);
    } else {
      hide('gateLoading');
      show('gateLoginActions');
      _gateShowError(data.error || 'Username not found. Please request access.');
    }
  } catch {
    hide('gateLoading');
    show('gateLoginActions');
    _gateShowError('Network error — please try again.');
  }
}

function signOut() {
  clearSession();
  location.reload();
}

function toggleProfileMenu(e) {
  if (e) e.stopPropagation();
  const trigger = document.getElementById('profileTrigger');
  const menu = document.getElementById('profileMenu');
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

/* ── Access Request Modal ── */

function openAccessRequest() {
  resetAccessFormState();
  document.getElementById('accessModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeAccessRequest() {
  document.getElementById('accessModal').classList.remove('open');
  document.body.style.overflow = '';
  document.getElementById('accessRequestForm').reset();
  resetAccessFormState();
}

function overlayCloseAccess(e) {
  if (e.target === document.getElementById('accessModal')) closeAccessRequest();
}

function resetAccessFormState() {
  show('arFormActions');
  hide('arFormLoading');
  hide('arFormSuccess');
  hide('arFormError');
  hide('arSystemsError');
  hide('arEmailExistsNotice');
  const btn = document.getElementById('arSubmitBtn');
  if (btn) btn.disabled = false;
}

/* ── Access Request — "already registered" email prompt ── */

let _arEmailCheckTimer = null;

function arEmailInputChanged(value) {
  clearTimeout(_arEmailCheckTimer);
  _arEmailCheckTimer = setTimeout(() => arCheckEmailExists(value), 450);
}

async function arCheckEmailExists(value) {
  const notice = document.getElementById('arEmailExistsNotice');
  if (!notice) return;
  const email = (value || '').trim();
  if (!email || !email.includes('@')) { notice.style.display = 'none'; return; }
  try {
    const res  = await fetch(`/api/auth/check-email?email=${encodeURIComponent(email)}`);
    const data = await res.json();
    notice.style.display = data.exists ? '' : 'none';
  } catch { /* non-fatal — leave notice as-is on network errors */ }
}

function arSignInInstead() {
  const email = (document.getElementById('arEmail')?.value || '').trim();
  closeAccessRequest();
  showGateLogin();
  const userInput = document.getElementById('gateUsername');
  if (userInput) userInput.value = email;
  const pwInput = document.getElementById('gatePassword');
  if (pwInput) { pwInput.value = ''; pwInput.focus(); }
}

function arGoForgotPassword() {
  const email = (document.getElementById('arEmail')?.value || '').trim();
  location.href = '/forgot-password' + (email ? `?email=${encodeURIComponent(email)}` : '');
}

async function submitAccessRequest(e) {
  e.preventDefault();

  const checked = document.querySelectorAll('#accessRequestForm input[name="systems"]:checked');
  if (checked.length === 0) {
    document.getElementById('arSystemsError').style.display = '';
    return;
  }
  hide('arSystemsError');

  hide('arFormActions');
  hide('arFormSuccess');
  hide('arFormError');
  show('arFormLoading');

  const formData = new FormData(document.getElementById('accessRequestForm'));

  try {
    const res = await fetch('/access-request', { method: 'POST', body: formData });
    const data = await res.json();

    hide('arFormLoading');

    if (data.success) {
      show('arFormSuccess');
      document.getElementById('arSuccessMsg').textContent = data.message;
      setTimeout(() => { closeAccessRequest(); showToast('Access request submitted successfully.'); }, 3500);
    } else {
      show('arFormActions');
      show('arFormError');
      document.getElementById('arErrorMsg').textContent = data.error || 'An unexpected error occurred.';
    }
  } catch {
    hide('arFormLoading');
    show('arFormActions');
    show('arFormError');
    document.getElementById('arErrorMsg').textContent = 'Network error — please try again.';
  }
}

/* ── Additional Access Modal ── */

function openAdditionalAccess() {
  const session = loadSession();
  if (!session) return;

  const approved = new Set((session.systems || []).map(s => s.toLowerCase()));
  const available = (typeof ALL_SITES !== 'undefined' ? ALL_SITES : [])
    .filter(s => !approved.has((s.name || s).toLowerCase()));

  if (available.length === 0) {
    showToast('You already have access to all available systems.');
    return;
  }

  const grid = document.getElementById('additionalGrid');
  grid.innerHTML = available.map(s => {
    const name = s.name || s;
    return `
    <label class="check-item">
      <input type="checkbox" name="systems" value="${escapeAttr(name)}">
      <span>${escapeHtml(name)}</span>
    </label>`;
  }).join('');

  resetAdditionalFormState();
  document.getElementById('additionalModal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeAdditionalAccess() {
  document.getElementById('additionalModal').classList.remove('open');
  document.body.style.overflow = '';
  resetAdditionalFormState();
}

function overlayCloseAdditional(e) {
  if (e.target === document.getElementById('additionalModal')) closeAdditionalAccess();
}

function resetAdditionalFormState() {
  show('addlFormActions');
  hide('addlFormLoading');
  hide('addlFormSuccess');
  hide('addlFormError');
  hide('additionalSystemsError');
}

async function submitAdditionalAccess(e) {
  e.preventDefault();

  const checked = document.querySelectorAll('#additionalForm input[name="systems"]:checked');
  if (checked.length === 0) {
    document.getElementById('additionalSystemsError').style.display = '';
    return;
  }
  hide('additionalSystemsError');

  hide('addlFormActions');
  hide('addlFormSuccess');
  hide('addlFormError');
  show('addlFormLoading');

  const session = loadSession();
  const formData = new FormData();
  formData.append('username', session?.username || '');
  checked.forEach(cb => formData.append('systems', cb.value));

  try {
    const res = await fetch('/access-request/additional', { method: 'POST', body: formData });
    const data = await res.json();

    hide('addlFormLoading');

    if (data.success) {
      show('addlFormSuccess');
      document.getElementById('addlSuccessMsg').textContent = data.message;
      setTimeout(() => { closeAdditionalAccess(); showToast('Additional access request submitted.'); }, 3500);
    } else {
      show('addlFormActions');
      show('addlFormError');
      document.getElementById('addlErrorMsg').textContent = data.error || 'An unexpected error occurred.';
    }
  } catch {
    hide('addlFormLoading');
    show('addlFormActions');
    show('addlFormError');
    document.getElementById('addlErrorMsg').textContent = 'Network error — please try again.';
  }
}

/* ── Onboarding Tour ── */

const TOUR_KEY    = 'rgmc_tour_done';
const TOUR_SLIDES = 8;
let   _tourSlide  = 0;
let   _tourEnterTimer = null;

function _tourSeenKey(username) {
  return `${TOUR_KEY}_${username}`;
}

function _hasTourBeenSeen(username) {
  return !!localStorage.getItem(_tourSeenKey(username));
}

function _markTourSeen(username) {
  localStorage.setItem(_tourSeenKey(username), '1');
}

function _maybeShowTour(session) {
  if (!session?.username) return;
  if (_hasTourBeenSeen(session.username)) return;
  // Defer until after applySession finishes painting the portal
  setTimeout(() => showTour(session.username), 400);
}

function showTour(username) {
  _tourSlide = 0;
  _tourRenderSlide();
  document.getElementById('tourOverlay')?.classList.add('open');
  document.body.style.overflow = 'hidden';
  _initTourSwipe();
}

// ── Tour swipe / drag navigation ──────────────────────────────────
let _tourDragStart = null;

function _initTourSwipe() {
  const vp = document.querySelector('#tourOverlay .tour-viewport');
  if (!vp || vp.dataset.swipeReady) return;
  vp.dataset.swipeReady = '1';

  vp.addEventListener('touchstart', e => {
    _tourDragStart = e.touches[0].clientX;
  }, { passive: true });
  vp.addEventListener('touchend', e => {
    if (_tourDragStart === null) return;
    const dx = e.changedTouches[0].clientX - _tourDragStart;
    if (Math.abs(dx) > 48) (dx < 0 ? tourGoNext : tourGoBack)();
    _tourDragStart = null;
  }, { passive: true });

  vp.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch') return;
    if (e.target.closest('button, a, input, select, textarea, [onclick], [role="button"]')) return;
    _tourDragStart = e.clientX;
    vp.setPointerCapture(e.pointerId);
  });
  vp.addEventListener('pointerup', e => {
    if (_tourDragStart === null || e.pointerType === 'touch') return;
    const dx = e.clientX - _tourDragStart;
    if (Math.abs(dx) > 48) (dx < 0 ? tourGoNext : tourGoBack)();
    _tourDragStart = null;
  });
}

function tourDismiss() {
  const session = loadSession();
  if (session?.username) _markTourSeen(session.username);
  const overlay = document.getElementById('tourOverlay');
  if (overlay) overlay.classList.remove('open');
  document.body.style.overflow = '';
}

function tourGoTo(index) {
  _tourSlide = Math.max(0, Math.min(TOUR_SLIDES - 1, index));
  _tourRenderSlide();
}

function tourGoNext() {
  if (_tourSlide < TOUR_SLIDES - 1) tourGoTo(_tourSlide + 1);
}

function tourGoBack() {
  if (_tourSlide > 0) tourGoTo(_tourSlide - 1);
}

function _tourRenderSlide() {
  // Drive the slide track
  const track = document.getElementById('tourTrack');
  if (track) {
    track.style.transform = `translateX(-${_tourSlide * 100}%)`;

    // Stagger content in: clear any pending timer, strip class, re-add after tick
    clearTimeout(_tourEnterTimer);
    track.querySelectorAll('.tour-slide').forEach(s => s.classList.remove('entering'));
    const incoming = track.children[_tourSlide];
    if (incoming) {
      _tourEnterTimer = setTimeout(() => incoming.classList.add('entering'), 40);
    }
  }

  // Dots
  const dotsEl = document.getElementById('tourDots');
  if (dotsEl) {
    dotsEl.innerHTML = Array.from({ length: TOUR_SLIDES }, (_, i) =>
      `<span class="tour-dot${i === _tourSlide ? ' active' : ''}" onclick="tourGoTo(${i})" aria-label="Slide ${i + 1}"></span>`
    ).join('');
  }

  // Back button
  const backBtn = document.getElementById('tourBack');
  if (backBtn) backBtn.classList.toggle('hidden', _tourSlide === 0);

  // Next button — hide on last slide (it has its own CTA)
  const nextBtn = document.getElementById('tourNext');
  if (nextBtn) nextBtn.style.display = _tourSlide === TOUR_SLIDES - 1 ? 'none' : '';

  // Skip link — hide on last slide
  const skipBtn = document.getElementById('tourSkip');
  if (skipBtn) skipBtn.style.visibility = _tourSlide === TOUR_SLIDES - 1 ? 'hidden' : '';
}

/* ── Companies dropdown ── */

async function _loadCompanies() {
  try {
    const res = await fetch('/api/companies');
    return await res.json();
  } catch { return []; }
}

function _buildCompanyOptions(companies) {
  return companies.map(c =>
    `<option value="${c.name}">${c.company_code} — ${c.name}</option>`
  ).join('');
}

function _selectCompanyOption(sel, value) {
  for (const opt of sel.options) {
    if (opt.value === value) { sel.value = value; return; }
  }
}

/* ── Departments dropdown ── */

let _allDepts = [];

async function _loadDepartments() {
  try {
    const res = await fetch('/api/departments');
    _allDepts = await res.json();
    const opts = _allDepts.map(d =>
      `<option value="${d.department_name}">${d.department_code} — ${d.department_name}</option>`
    ).join('');
    ['department', 'arDepartment'].forEach(id => {
      const sel = document.getElementById(id);
      if (sel) sel.insertAdjacentHTML('beforeend', opts);
    });
    // Pre-fill from session
    const session = loadSession();
    if (session?.department) {
      ['department', 'arDepartment'].forEach(id => {
        const sel = document.getElementById(id);
        if (sel) sel.value = session.department;
      });
    }
    // Wire "Others" option for the report modal department select
    deptOtherInit('department', 'department-other-input', 'department-other-wrap');
  } catch { /* non-fatal */ }
}

function arDeptChanged(deptName) {
  const dept = _allDepts.find(d => d.department_name === deptName);
  const needed = dept?.systems_needed;
  if (!needed || !needed.length) return;
  const neededSet = new Set(needed.map(n => n.toLowerCase()));
  document.querySelectorAll('#accessRequestForm input[name="systems"]').forEach(cb => {
    cb.checked = neededSet.has((cb.value || '').toLowerCase());
  });
}

/* ── View Toggle (Cards / Compact) ── */
const VIEW_KEY = 'rgmc-view-mode';
let _compactBuilt = false;

function buildCompactTables(approvedSet) {
  const allSites = typeof ALL_SITES !== 'undefined' ? ALL_SITES : [];
  const svgExt  = `<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;
  const svgWarn = `<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;
  const svgWin  = `<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5.5L10.5 4v7H3z"/><path d="M21 3.5L10.5 5v6H21z"/><path d="M3 18.5L10.5 20V13H3z"/><path d="M21 20.5L10.5 19V13H21z"/></svg>`;
  const svgFile = `<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>`;

  document.querySelectorAll('.section:not(.health-section)').forEach(section => {
    if (section.querySelector('.systems-table-wrap')) return;

    const badge = (section.querySelector('.label-badge')?.textContent || '').trim().toUpperCase();

    let sites, isWindows = false, isTask = false, headers;

    if (badge === 'WIN') {
      sites = allSites.filter(s => s.is_windows_based && !s.is_task);
      isWindows = true;
      headers = '<th>App</th><th>Launcher</th><th>Manifest</th><th></th>';
    } else if (badge === 'TASK') {
      sites = allSites.filter(s => s.is_task);
      isTask = true;
      headers = '<th>Tool</th><th>Link</th><th></th><th></th>';
    } else {
      const catMap = { RGMC: 'RGMC', SBIC: 'SBIC', NAV: 'NAV Sites' };
      const catKey = catMap[badge] || badge;
      sites = allSites.filter(s => s.category === catKey && !s.is_windows_based && !s.is_task);
      headers = '<th>System</th><th>Primary Link</th><th>Backup</th><th></th>';
    }

    const rows = sites.map(site => {
      const visible  = !approvedSet || approvedSet.has((site.name || '').toLowerCase());
      const name     = escapeHtml(site.name || '');
      const safeCall = escapeAttr((site.name || '').replace(/'/g, "\\'"));

      let col2, col3;
      if (isWindows) {
        col2 = site.windows_launcher_url
          ? `<a href="${escapeAttr(site.windows_launcher_url)}" download class="st-link st-win-launch">${svgWin} Launcher</a>`
          : `<span class="st-none">—</span>`;
        col3 = site.windows_manifest_url
          ? `<a href="${escapeAttr(site.windows_manifest_url)}" download class="st-link st-win-manifest">${svgFile} Manifest</a>`
          : `<span class="st-none">—</span>`;
      } else {
        col2 = site.primary_url
          ? `<a href="${escapeAttr(site.primary_url)}" target="_blank" rel="noopener" class="st-link st-primary">${svgExt} ${escapeHtml(site.primary_label || 'Open')}</a>`
          : `<span class="st-none">—</span>`;
        col3 = site.backup_url
          ? `<a href="${escapeAttr(site.backup_url)}" target="_blank" rel="noopener" class="st-link st-backup">${svgExt} ${escapeHtml(site.backup_label || 'Backup')}</a>`
          : `<span class="st-none">—</span>`;
      }

      return `<tr class="st-row" data-approved="${visible}"${visible ? '' : ' style="display:none"'}>
        <td class="st-name">${name}</td>
        <td>${col2}</td>
        <td>${col3}</td>
        <td class="st-actions"><button class="btn btn-report" onclick="openReport('${safeCall}')">${svgWarn} Report</button></td>
      </tr>`;
    }).join('');

    const approvedCount = sites.filter(s => !approvedSet || approvedSet.has((s.name || '').toLowerCase())).length;
    const hasEmptyState = approvedCount === 0 && !!approvedSet;
    const emptyRow = hasEmptyState
      ? `<tr class="st-empty-row"><td colspan="4" class="st-empty-cell">
           <div class="st-empty-inner">
             <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
             <span>No ${badge} systems in your access list</span>
             <button class="st-empty-request" onclick="openAdditionalAccess()">Request access</button>
           </div>
         </td></tr>`
      : '';

    const wrap = document.createElement('div');
    wrap.className = 'systems-table-wrap';
    wrap.innerHTML = `<table class="systems-table"><thead><tr>${headers}</tr></thead><tbody>${rows}${emptyRow}</tbody></table>`;
    section.querySelector('.systems-grid')?.after(wrap);

    // Force section visible when it has an empty state (filterSystems may have hidden it)
    if (hasEmptyState) section.style.display = '';
  });

  _compactBuilt = true;
}

function filterCompact(query) {
  const q = (query || '').trim().toLowerCase();
  document.querySelectorAll('.section:not(.health-section)').forEach(section => {
    const rows = section.querySelectorAll('.st-row');
    if (!rows.length) return;
    let visibleCount = 0;
    rows.forEach(row => {
      if (row.dataset.approved === 'false') return;
      const name  = (row.querySelector('.st-name')?.textContent || '').toLowerCase();
      const match = !q || name.includes(q);
      row.style.display = match ? '' : 'none';
      if (match) visibleCount++;
    });
    const hasEmptyState = !!section.querySelector('.st-empty-row');
    section.style.display = (visibleCount === 0 && q && !hasEmptyState) ? 'none' : '';
  });
}

function setViewMode(mode) {
  const main = document.getElementById('mainContent');
  if (!main) return;

  if (mode === 'compact') {
    if (!_compactBuilt) {
      const session = loadSession();
      const approvedSet = session?.systems ? new Set(session.systems.map(s => s.toLowerCase())) : null;
      buildCompactTables(approvedSet);
    }
    main.classList.add('is-compact');
    document.getElementById('vswCards')?.classList.remove('active');
    document.getElementById('vswCompact')?.classList.add('active');
  } else {
    const searchInput = document.getElementById('compactSearchInput');
    if (searchInput) { searchInput.value = ''; filterCompact(''); }
    main.classList.remove('is-compact');
    document.getElementById('vswCards')?.classList.add('active');
    document.getElementById('vswCompact')?.classList.remove('active');
  }

  localStorage.setItem(VIEW_KEY, mode);
}

/* ── Section Collapse ── */

const _SEC_STATE_KEY = 'rgmc-section-states';

function _loadSecStates() {
  try { return JSON.parse(localStorage.getItem(_SEC_STATE_KEY) || '{}'); } catch { return {}; }
}

function _saveSecStates(states) {
  localStorage.setItem(_SEC_STATE_KEY, JSON.stringify(states));
}

function toggleSection(id) {
  const section = document.querySelector(`[data-sec="${id}"]`);
  if (!section) return;
  const isCollapsed = section.classList.toggle('sec-section-collapsed');
  const states = _loadSecStates();
  if (isCollapsed) states[id] = 'c'; else delete states[id];
  _saveSecStates(states);
}

function _applySectionStates() {
  const states = _loadSecStates();
  Object.entries(states).forEach(([id, val]) => {
    if (val === 'c') {
      const section = document.querySelector(`[data-sec="${id}"]`);
      if (section) section.classList.add('sec-section-collapsed');
    }
  });
}

/* ── Portal Tabs ── */

const _GW_TABS = ['dashboard', 'systems', 'health', 'changes', 'access'];

const _rm = window.matchMedia('(prefers-reduced-motion: reduce)');

function switchPortalTab(name) {
  if (!_GW_TABS.includes(name)) return;
  const apply = () => {
    _GW_TABS.forEach(t => {
      const active = t === name;
      const panel  = document.getElementById(`gwTabPanel-${t}`);
      const btn    = document.getElementById(`gwTabBtn-${t}`);
      if (panel) panel.hidden = !active;
      if (btn) {
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
      }
    });
  };
  if (!_rm.matches && document.startViewTransition) {
    document.body.classList.add('vt-switching');
    document.startViewTransition(apply).finished.finally(() => {
      document.body.classList.remove('vt-switching');
    });
  } else {
    apply();
  }
}

/* ── Init ── */
document.addEventListener('DOMContentLoaded', () => {
  // Check for existing session — shows gate or restores portal
  initGate();

  // Populate all company dropdowns
  _loadCompanies().then(companies => {
    const opts = _buildCompanyOptions(companies);
    ['companyName', 'arCompany'].forEach(id => {
      const sel = document.getElementById(id);
      if (sel) sel.insertAdjacentHTML('beforeend', opts);
    });
    // Auto-select for report modal if session already loaded
    const session = loadSession();
    if (session?.company) {
      const cSel = document.getElementById('companyName');
      if (cSel) _selectCompanyOption(cSel, session.company);
    }
  });

  // Populate department dropdowns
  _loadDepartments();

  // Populate category dropdown in report modal
  _loadModalCategories();

  // User search autocomplete on name field
  initUserSearch('employeeName', {
    email:      'emailAddr',
    viber:      'modalViberNumber',
    company:    'companyName',
    department: 'department',
  });

  // Enter key in gate username field
  document.getElementById('gateUsername')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') signIn();
  });

  // Keyboard: Esc closes modals and profile menu
  document.addEventListener('keydown', e => {
    const tourOpen = document.getElementById('tourOverlay')?.classList.contains('open');
    if (tourOpen) {
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); tourGoNext(); return; }
      if (e.key === 'ArrowLeft'  || e.key === 'ArrowUp')   { e.preventDefault(); tourGoBack(); return; }
      if (e.key === 'Escape') { tourDismiss(); return; }
    }
    if (e.key === 'Escape') {
      closeReport();
      closeAccessRequest();
      closeAdditionalAccess();
      closeProfileMenu();
    }
  });

  // Click outside closes profile menu
  document.addEventListener('click', () => closeProfileMenu());
});
