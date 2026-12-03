'use strict';

let _riDescEditor = null;
let _ceRiPendingIdVal = null;
function _ceRiPendingId() {
  if (!_ceRiPendingIdVal) _ceRiPendingIdVal = 'pending-' + Math.random().toString(36).slice(2, 10);
  return _ceRiPendingIdVal;
}
function authHeaders() {
  try {
    const s = JSON.parse(localStorage.getItem('rgmc_gateway_session'));
    return { 'X-Gateway-Username': s?.username || '' };
  } catch { return {}; }
}

function _esc(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* ── Companies dropdown ───────────────────────────────────── */

async function _fetchAndPopulateCompanies() {
  try {
    const res  = await fetch('/api/companies');
    const list = await res.json();
    const sel  = document.getElementById('riCompanyName');
    if (!sel) return;
    list.forEach(c => {
      const opt = document.createElement('option');
      opt.value = c.name;
      opt.textContent = `${c.company_code} — ${c.name}`;
      sel.appendChild(opt);
    });
  } catch { /* non-fatal */ }
}

/* ── Departments dropdown ─────────────────────────────────── */

async function _fetchAndPopulateDepartments() {
  const sel = document.getElementById('riDepartment');
  if (!sel) return;
  try {
    const res  = await fetch('/api/departments');
    const list = await res.json();
    list.forEach(d => {
      const opt = document.createElement('option');
      opt.value       = d.department_name;
      opt.textContent = d.department_name;
      sel.appendChild(opt);
    });
    deptOtherInit('riDepartment', 'riDepartment-other-input', 'riDepartment-other-wrap');
  } catch { /* non-fatal */ }
}

/* ── Priority (computed from Business Impact × Urgency — same as the IT Helpdesk form) ── */

const RI_PRIORITY_META = {
  P1: { label: 'P1 — Critical / Show Stopper', cls: 'p1' },
  P2: { label: 'P2 — High Risk',               cls: 'p2' },
  P3: { label: 'P3 — Medium Risk',             cls: 'p3' },
  P4: { label: 'P4 — Low Risk',                cls: 'p4' },
};

const RI_PRIORITY_NOTES = {
  P1: {
    mod:   'hd-priority-note--p1',
    icon:  `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
    title: 'P1 — Critical Priority',
    body:  'Reserved for company-wide outages where all operations are halted. Confirm this truly affects the entire company and cannot wait before submitting.',
  },
  P2: {
    mod:   'hd-priority-note--p2',
    icon:  `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`,
    title: 'P2 — High Risk',
    body:  'Major disruption affecting multiple teams or departments. The IT team will prioritize this promptly.',
  },
  P3: {
    mod:   'hd-priority-note--p3',
    icon:  `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`,
    title: 'P3 — Medium Risk',
    body:  'Moderate impact on a small group or individual. Will be addressed within 1 business day.',
  },
  P4: {
    mod:   'hd-priority-note--p4',
    icon:  `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`,
    title: 'P4 — Low Risk',
    body:  'Minor issue with minimal business impact. Will be resolved in the normal queue.',
  },
};

function _riComputePriority(impact, urgency) {
  if (!impact || !urgency) return null;
  if (impact === 'high'   && urgency === 'high')   return 'P1';
  if (impact === 'high'   && urgency === 'medium') return 'P2';
  if (impact === 'medium' && urgency === 'high')   return 'P2';
  if (impact === 'medium' && urgency === 'medium') return 'P3';
  return 'P4';
}

function riComputePriority() {
  const impact  = document.getElementById('riBusinessImpact').value;
  const urgency = document.getElementById('riUrgency').value;
  const p       = _riComputePriority(impact, urgency);

  const emptyEl  = document.getElementById('riPriorityEmpty');
  const badgeEl  = document.getElementById('riPriorityBadge');
  const subEl    = document.getElementById('riPrioritySub');
  const hiddenEl = document.getElementById('riPriorityValue');
  const noteEl   = document.getElementById('riPriorityNote');

  if (!p) {
    emptyEl.style.display = '';
    badgeEl.style.display = 'none';
    subEl.style.display   = 'none';
    hiddenEl.value        = '';
    noteEl.style.display  = 'none';
    return;
  }

  const meta = RI_PRIORITY_META[p];
  emptyEl.style.display  = 'none';
  badgeEl.className      = `hd-priority-badge ${meta.cls}`;
  badgeEl.textContent    = p;
  badgeEl.style.display  = '';
  subEl.textContent      = meta.label.split('—')[1]?.trim() || meta.label;
  subEl.style.display    = '';
  hiddenEl.value         = p;

  const note = RI_PRIORITY_NOTES[p];
  noteEl.className     = `hd-priority-note ${note.mod}`;
  noteEl.innerHTML     = `${note.icon}<div><strong>${_esc(note.title)}</strong><p>${_esc(note.body)}</p></div>`;
  noteEl.style.display = '';
}

/* ── Category + Subcategory dropdowns ─────────────────────── */

async function _fetchAndPopulateCategories() {
  const sel = document.getElementById('riCategory');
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
    // Default to Software/Application
    const sw = [...sel.options].find(o => o.value === 'Software/Application');
    if (sw) sw.selected = true;
    else if (sel.options.length) sel.options[0].selected = true;
  } catch {
    sel.innerHTML = '<option value="Software/Application">Software/Application</option>';
  }
}

async function _fetchAndPopulateSubcategories(category) {
  const sel   = document.getElementById('riSubcategory');
  const label = document.getElementById('riSubcategoryLabel');
  if (!sel) return;

  // Clear immediately so a stale value can't sneak through while the fetch is in flight
  document.getElementById('riSiteName').value = '';

  const isSoftware = category === 'Software/Application';
  if (label) {
    label.innerHTML = (isSoftware ? 'Affected System' : 'Item / Subcategory')
      + ' <span class="required">*</span>';
  }

  sel.innerHTML = '<option value="" disabled selected>Loading…</option>';
  try {
    const res   = await fetch(`/api/helpdesk/subcategories?category=${encodeURIComponent(category)}`);
    const items = await res.json();
    sel.innerHTML = `<option value="" disabled selected>Select ${isSoftware ? 'system' : 'item'}…</option>`;
    items.forEach(item => {
      const opt = document.createElement('option');
      opt.value = item.label;
      opt.textContent = item.label;
      sel.appendChild(opt);
    });
  } catch {
    sel.innerHTML = '<option value="" disabled selected>Failed to load</option>';
  }
}

function riOnCategoryChange() {
  const cat = document.getElementById('riCategory').value;
  if (cat) _fetchAndPopulateSubcategories(cat);
}

function riOnSubcategoryChange() {
  const val = document.getElementById('riSubcategory').value;
  document.getElementById('riSiteName').value = val;
  const errEl = document.getElementById('riSubcategoryError');
  if (errEl) errEl.style.display = 'none';
}

/* ── Fallback system picker ───────────────────────────────── */

let _riAllSystems = [];

async function riShowSystemFallback() {
  const fallback = document.getElementById('riSystemFallback');
  if (!fallback) return;
  fallback.style.display = 'block';

  if (!_riAllSystems.length) {
    const sel = document.getElementById('riSystemFallbackSelect');
    try {
      const res = await fetch('/api/helpdesk/subcategories?category=Software%2FApplication');
      _riAllSystems = await res.json();
    } catch {
      _riAllSystems = [];
      if (sel) sel.innerHTML = '<option value="" disabled>Failed to load — please refresh the page.</option>';
      return;
    }
    riFilterSystems();
  }

  fallback.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  setTimeout(() => document.getElementById('riSystemSearch')?.focus(), 320);
}

function riFilterSystems() {
  const query    = (document.getElementById('riSystemSearch')?.value || '').toLowerCase().trim();
  const sel      = document.getElementById('riSystemFallbackSelect');
  if (!sel) return;
  const filtered = query
    ? _riAllSystems.filter(s => s.label.toLowerCase().includes(query))
    : _riAllSystems;
  if (!filtered.length) {
    sel.innerHTML = '<option value="" disabled>No systems match your search</option>';
    return;
  }
  sel.innerHTML = filtered.map(s => `<option value="${_esc(s.label)}">${_esc(s.label)}</option>`).join('');
}

function riSelectFallbackSystem() {
  const val = document.getElementById('riSystemFallbackSelect')?.value;
  if (!val) return;
  document.getElementById('riSiteName').value            = val;
  document.getElementById('riSystemName').textContent    = val;
  document.getElementById('riSystemStrip').style.display = 'flex';
  document.getElementById('riError').style.display       = 'none';
  document.getElementById('riSystemFallback').style.display = 'none';
}

/* ── Payload help modal ───────────────────────────────────── */

function riOpenPayloadHelp() {
  document.getElementById('riPayloadHelpOverlay').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function riClosePayloadHelp() {
  document.getElementById('riPayloadHelpOverlay').classList.remove('open');
  document.body.style.overflow = '';
}

/* ── Form submission ──────────────────────────────────────── */

async function riSubmit(e) {
  e.preventDefault();

  const siteName      = document.getElementById('riSiteName').value.trim();
  const subGroup      = document.getElementById('riSubcategoryGroup');
  const subGroupShown = subGroup && subGroup.style.display !== 'none';

  if (!siteName) {
    if (subGroupShown) {
      const subSel = document.getElementById('riSubcategory');
      const errEl  = document.getElementById('riSubcategoryError');
      if (errEl) errEl.style.display = 'block';
      subSel.scrollIntoView({ behavior: 'smooth', block: 'center' });
      subSel.focus();
      subSel.classList.add('input-shake');
      setTimeout(() => subSel.classList.remove('input-shake'), 400);
    } else {
      document.getElementById('riError').style.display   = 'flex';
      document.getElementById('riErrorMsg').textContent  = 'Could not determine the affected system. Please select it from the list below.';
      riShowSystemFallback();
    }
    return;
  }

  const descHtml = _riDescEditor ? _riDescEditor.getValue() : document.getElementById('riDescription').value.trim();
  if (!descHtml) {
    const editorWrap = _riDescEditor?._wrap || document.getElementById('riDescription');
    editorWrap.classList.add('input-shake');
    editorWrap.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => editorWrap.classList.remove('input-shake'), 400);
    document.getElementById('riError').style.display  = 'flex';
    document.getElementById('riErrorMsg').textContent = 'Please fill in the Problem Description field.';
    return;
  }

  document.getElementById('riError').style.display       = 'none';
  document.getElementById('riFormActions').style.display = 'none';
  document.getElementById('riLoading').style.display     = 'flex';
  document.getElementById('riSuccess').style.display     = 'none';
  document.getElementById('riTeamsConnect').style.display = 'none';

  const wantsTeamsNotify = !!document.getElementById('riTeamsOptIn')?.checked;

  const form = document.getElementById('riForm');
  const teamsAppId = form.dataset.teamsAppId;
  const fd   = new FormData(form);

  const fileInput = document.getElementById('riAttachments');
  const files = Array.from(fileInput.files).slice(0, 5);
  fd.delete('attachments');
  files.forEach(f => fd.append('attachments', f));

  fd.set('site_name', siteName);
  fd.set('description', descHtml);

  const resolvedDept = await deptOtherResolve('riDepartment', 'riDepartment-other-input');
  fd.set('department', resolvedDept);

  try {
    const res  = await fetch('/api/issues', { method: 'POST', body: fd });
    const data = await res.json();

    document.getElementById('riLoading').style.display = 'none';

    if (data.success) {
      document.getElementById('riSuccessMsg').textContent = data.message || 'Your report has been submitted.';
      document.getElementById('riSuccess').style.display = 'flex';
      if (wantsTeamsNotify && teamsAppId && data.ticket_number) {
        const msg = encodeURIComponent(`follow ${data.ticket_number}`);
        document.getElementById('riTeamsConnectLink').href = `https://teams.microsoft.com/l/chat/0/0?users=28:${teamsAppId}&message=${msg}`;
        document.getElementById('riTeamsConnect').style.display = 'flex';
      }
      document.getElementById('riAccountSuggestion').style.display = 'flex';
      form.reset();
      document.getElementById('riSiteName').value = siteName;
      document.getElementById('riFileLabel').textContent = 'Click to attach files or drag & drop';
    } else {
      document.getElementById('riFormActions').style.display = 'flex';
      document.getElementById('riError').style.display       = 'flex';
      document.getElementById('riErrorMsg').textContent      = data.error || 'An unexpected error occurred.';
    }
  } catch {
    document.getElementById('riLoading').style.display     = 'none';
    document.getElementById('riFormActions').style.display = 'flex';
    document.getElementById('riError').style.display       = 'flex';
    document.getElementById('riErrorMsg').textContent      = 'Network error — please try again.';
  }
}

/* ── File list update ─────────────────────────────────────── */

function riUpdateFiles(input) {
  const files = Array.from(input.files);
  const label = document.getElementById('riFileLabel');
  if (!files.length) {
    label.textContent = 'Click to attach, drag & drop, or paste (Ctrl+V)';
  } else {
    label.textContent = files.slice(0, 5).map(f => f.name).join(', ');
    if (files.length > 5) label.textContent += ` (+${files.length - 5} ignored — max 5)`;
  }
}

/* ── Pre-fill from an active Gateway session ─────────────────
   If the reporter is logged into the Gateway (same browser), skip having
   them retype identity fields we already have on file. ── */

const RI_SESSION_KEY = 'rgmc_gateway_session';

function _riLoadSession() {
  try { return JSON.parse(localStorage.getItem(RI_SESSION_KEY)); } catch { return null; }
}

async function _riPrefillFromSession() {
  const session = _riLoadSession();
  if (!session?.username) return;

  let profile = null;
  try {
    const res = await fetch('/api/profile', { headers: { 'X-Gateway-Username': session.username } });
    if (res.ok) profile = await res.json();
  } catch { /* fall back to the cached session fields below */ }

  const fullName = (profile && [profile.first_name, profile.last_name].filter(Boolean).join(' '))
    || session.fullName || session.firstName || session.username;
  const email      = profile?.email        || session.email      || '';
  const viber      = profile?.viber_number || '';
  const company    = profile?.company      || session.company    || '';
  const department = profile?.department   || session.department || '';

  const nameEl = document.getElementById('riEmployeeName');
  if (nameEl && !nameEl.value && fullName) nameEl.value = fullName;

  const emailEl = document.getElementById('riEmail');
  if (emailEl && !emailEl.value && email) emailEl.value = email;

  const viberEl = document.getElementById('riViberNumber');
  if (viberEl && !viberEl.value && viber) viberEl.value = viber;

  const companySel = document.getElementById('riCompanyName');
  if (companySel && !companySel.value && company) companySel.value = company;

  const deptSel = document.getElementById('riDepartment');
  if (deptSel && !deptSel.value && department) {
    deptSel.value = department;
    deptSel.dispatchEvent(new Event('change', { bubbles: true }));
  }

  if (fullName) _riShowAccountBadge();
}

function _riShowAccountBadge() {
  const input  = document.getElementById('riEmployeeName');
  const parent = input?.parentElement;
  if (!parent) return;
  parent.classList.add('us-wrap');
  parent.querySelectorAll('.us-filled-badge').forEach(b => b.remove());
  const badge = document.createElement('div');
  badge.className = 'us-filled-badge';
  badge.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg> Filled from your account`;
  parent.appendChild(badge);
  setTimeout(() => badge.remove(), 4000);
}

/* ── Bootstrap ────────────────────────────────────────────── */

document.addEventListener('DOMContentLoaded', async () => {
  _riDescEditor = initCommentEditor('riDescription', { uploadEntityType: 'issue', getEntityId: () => _ceRiPendingId() });
  document.getElementById('riForm').addEventListener('reset', () => _riDescEditor?.setValue(''));

  const companiesReady   = _fetchAndPopulateCompanies();
  const departmentsReady = _fetchAndPopulateDepartments();

  initUserSearch('riEmployeeName', {
    email:      'riEmail',
    viber:      'riViberNumber',
    company:    'riCompanyName',
    department: 'riDepartment',
  });

  // Parse ?system=, ?error=, ?payload=, and ?description= query params
  const params      = new URLSearchParams(window.location.search);
  const system      = (params.get('system')      || '').trim();
  const errorCode   = (params.get('error')       || '').trim();
  const payload     = (params.get('payload')     || '').trim();
  const description = (params.get('description') || '').trim();

  // Set subcategory group visibility immediately (before async fetches) so the
  // form is never in a state where it silently rejects submission because the
  // group is still hidden while categories are loading.
  if (system) {
    document.getElementById('riSiteName').value              = system;
    document.getElementById('riSystemName').textContent      = system;
    document.getElementById('riSystemStrip').style.display   = 'flex';
    document.getElementById('riSubcategoryGroup').style.display = 'none';
  } else {
    document.getElementById('riSystemStrip').style.display      = 'none';
    document.getElementById('riSubcategoryGroup').style.display = 'flex';
  }

  // Load categories (and then subcategories for the default category)
  await _fetchAndPopulateCategories();

  if (!system) {
    const defaultCat = document.getElementById('riCategory').value;
    if (defaultCat) await _fetchAndPopulateSubcategories(defaultCat);
  }

  if (errorCode) {
    document.getElementById('riErrorCode').value = errorCode;
  }

  if (payload) {
    document.getElementById('riUserPayload').value = payload;
  }

  if (description) {
    _riDescEditor?.setValue(description);
  }

  // Pre-fill the reporter's own details if they're logged into the Gateway —
  // avoids re-typing name/email/viber/company/department they already have on file.
  // Waits for the company/department dropdowns to finish populating first, otherwise
  // setting .value on them before their <option>s exist would silently no-op.
  await Promise.all([companiesReady, departmentsReady]);
  await _riPrefillFromSession();

  // Close payload help modal on ESC
  document.addEventListener('keydown', e => { if (e.key === 'Escape') riClosePayloadHelp(); });

  // Drag & drop feedback on the file zone
  const zone = document.getElementById('riDropZone');
  if (zone) {
    zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragover'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', () => zone.classList.remove('dragover'));
  }

  // Ctrl+V paste-to-upload
  document.addEventListener('paste', e => {
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.contentEditable === 'true')) return;

    const images = Array.from(e.clipboardData?.items || [])
      .filter(i => i.kind === 'file' && i.type.startsWith('image/'))
      .map(i => i.getAsFile()).filter(Boolean);
    if (!images.length) return;

    const input = document.getElementById('riAttachments');
    if (!input) return;
    const dt = new DataTransfer();
    Array.from(input.files).forEach(f => dt.items.add(f));
    images.forEach(f => { if (dt.files.length < 5) dt.items.add(f); });
    input.files = dt.files;
    riUpdateFiles(input);
    e.preventDefault();
  });
});
