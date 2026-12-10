'use strict';

let _hdDescEditor = null;
let _ceHdPendingIdVal = null;
function _ceHdPendingId() {
  if (!_ceHdPendingIdVal) _ceHdPendingIdVal = 'pending-' + Math.random().toString(36).slice(2, 10);
  return _ceHdPendingIdVal;
}
function authHeaders() {
  try {
    const s = JSON.parse(localStorage.getItem('rgmc_gateway_session'));
    return { 'X-Gateway-Username': s?.username || '' };
  } catch { return {}; }
}

function _esc(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

/* ── Priority computation ─────────────────────────────────────────────────── */

const PRIORITY_META = {
  P1: { label: 'P1 — Critical / Show Stopper', cls: 'p1' },
  P2: { label: 'P2 — High Risk',               cls: 'p2' },
  P3: { label: 'P3 — Medium Risk',             cls: 'p3' },
  P4: { label: 'P4 — Low Risk',                cls: 'p4' },
};

const PRIORITY_NOTES = {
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

function _computePriority(impact, urgency) {
  if (!impact || !urgency) return null;
  if (impact === 'high'   && urgency === 'high')   return 'P1';
  if (impact === 'high'   && urgency === 'medium')  return 'P2';
  if (impact === 'medium' && urgency === 'high')    return 'P2';
  if (impact === 'medium' && urgency === 'medium')  return 'P3';
  return 'P4';
}

function hdComputePriority() {
  const impact  = document.getElementById('hdBusinessImpact').value;
  const urgency = document.getElementById('hdUrgency').value;
  const p       = _computePriority(impact, urgency);

  const emptyEl  = document.getElementById('hdPriorityEmpty');
  const badgeEl  = document.getElementById('hdPriorityBadge');
  const subEl    = document.getElementById('hdPrioritySub');
  const hiddenEl = document.getElementById('hdPriorityValue');

  const noteEl = document.getElementById('hdPriorityNote');

  if (!p) {
    emptyEl.style.display = '';
    badgeEl.style.display = 'none';
    subEl.style.display   = 'none';
    hiddenEl.value        = '';
    noteEl.style.display  = 'none';
    return;
  }

  const meta = PRIORITY_META[p];
  emptyEl.style.display  = 'none';
  badgeEl.className      = `hd-priority-badge ${meta.cls}`;
  badgeEl.textContent    = p;
  badgeEl.style.display  = '';
  subEl.textContent      = meta.label.split('—')[1]?.trim() || meta.label;
  subEl.style.display    = '';
  hiddenEl.value         = p;

  const note = PRIORITY_NOTES[p];
  noteEl.className   = `hd-priority-note ${note.mod}`;
  noteEl.innerHTML   = `${note.icon}<div><strong>${_esc(note.title)}</strong><p>${_esc(note.body)}</p></div>`;
  noteEl.style.display = '';
}

/* ── Known-issue detection ────────────────────────────────────────────────── */

let _hdDetectTimer    = null;
let _hdLastDetectKey  = null;

function hdScheduleDetect() {
  clearTimeout(_hdDetectTimer);
  _hdDetectTimer = setTimeout(_hdRunDetect, 500);
}

async function _hdRunDetect() {
  const title       = document.getElementById('hdTitle').value.trim();
  const description = (_hdDescEditor ? _hdDescEditor.getValue() : document.getElementById('hdDescription').value).trim();
  const banner      = document.getElementById('hdRecognizedBanner');
  const key         = `${title}${description}`;
  if (key === _hdLastDetectKey) return;
  _hdLastDetectKey = key;

  if (!title && !description) { banner.style.display = 'none'; return; }

  try {
    const res = await fetch('/api/common-fixes/detect', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, description }),
    });
    if (!res.ok) { banner.style.display = 'none'; return; }
    const data = await res.json();
    if (data.matched) {
      document.getElementById('hdRecognizedFixName').textContent = data.fix_name || 'a known issue';
      banner.style.display = 'flex';
      if (data.business_impact) document.getElementById('hdBusinessImpact').value = data.business_impact;
      if (data.urgency)         document.getElementById('hdUrgency').value        = data.urgency;
      hdComputePriority();
    } else {
      banner.style.display = 'none';
    }
  } catch { /* detection is a UX nicety — fail silently */ }
}

/* ── Ticket type radio styling ────────────────────────────────────────────── */

function hdOnTicketType(input) {
  document.querySelectorAll('.hd-ticket-option').forEach(el => el.classList.remove('selected'));
  const parent = input.closest('.hd-ticket-option');
  if (parent) parent.classList.add('selected');
}

/* ── File attachments ─────────────────────────────────────────────────────── */

let _hdFiles = [];
let _hdObjectUrls = [];

const _FILE_ICONS = {
  pdf:  { color: '#f87171', svg: `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>` },
  word: { color: '#60a5fa', svg: `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><line x1="10" y1="9" x2="8" y2="9"/></svg>` },
  txt:  { color: '#a3a3a3', svg: `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>` },
};

function _fileIcon(name) {
  if (/\.pdf$/i.test(name))                return _FILE_ICONS.pdf;
  if (/\.(doc|docx)$/i.test(name))         return _FILE_ICONS.word;
  return _FILE_ICONS.txt;
}

const HD_MAX_FILE_BYTES = 10 * 1024 * 1024;

function _hdAcceptFile(f) {
  if (f.size > HD_MAX_FILE_BYTES) {
    alert(`"${f.name}" is larger than 10 MB and was not added.`);
    return false;
  }
  return true;
}

function hdUpdateFiles(input) {
  const incoming = Array.from(input.files).filter(_hdAcceptFile);
  const slots    = 5 - _hdFiles.length;
  incoming.slice(0, slots).forEach(f => {
    _hdFiles.push(f);
    _hdObjectUrls.push(f.type.startsWith('image/') ? URL.createObjectURL(f) : null);
  });
  input.value = '';
  _renderHdPreviews();
}

function hdRemoveFile(idx) {
  if (_hdObjectUrls[idx]) URL.revokeObjectURL(_hdObjectUrls[idx]);
  _hdFiles.splice(idx, 1);
  _hdObjectUrls.splice(idx, 1);
  _renderHdPreviews();
}

function _hdClearFiles() {
  _hdObjectUrls.forEach(u => u && URL.revokeObjectURL(u));
  _hdFiles = [];
  _hdObjectUrls = [];
  _renderHdPreviews();
}

function _renderHdPreviews() {
  const container = document.getElementById('hdFilePreviews');
  const label     = document.getElementById('hdFileLabel');
  if (!_hdFiles.length) {
    container.innerHTML    = '';
    container.style.display = 'none';
    label.textContent = 'Click to attach files or drag & drop';
    return;
  }
  const remaining = 5 - _hdFiles.length;
  label.textContent = remaining > 0
    ? `${_hdFiles.length} file${_hdFiles.length > 1 ? 's' : ''} selected — ${remaining} slot${remaining > 1 ? 's' : ''} remaining`
    : '5 files selected (maximum reached)';

  container.innerHTML = _hdFiles.map((f, i) => {
    const isImg = f.type.startsWith('image/');
    const objUrl = _hdObjectUrls[i];
    const shortName = f.name.length > 18 ? f.name.slice(0, 15) + '…' : f.name;
    if (isImg && objUrl) {
      return `<div class="hd-file-preview hd-file-preview--img">
        <button type="button" class="hd-file-remove" onclick="hdRemoveFile(${i})" title="Remove">&times;</button>
        <img class="hd-file-thumb" src="${_esc(objUrl)}" alt="${_esc(f.name)}">
        <div class="hd-file-name">${_esc(shortName)}</div>
      </div>`;
    }
    const icon = _fileIcon(f.name);
    return `<div class="hd-file-preview hd-file-preview--doc">
      <button type="button" class="hd-file-remove" onclick="hdRemoveFile(${i})" title="Remove">&times;</button>
      <div class="hd-file-icon" style="color:${icon.color};">${icon.svg}</div>
      <div class="hd-file-name">${_esc(shortName)}</div>
    </div>`;
  }).join('');
  container.style.display = '';
}

/* ── Companies dropdown ───────────────────────────────────────────────────── */

async function _loadCompanies() {
  try {
    const res  = await fetch('/api/companies');
    const list = await res.json();
    const sel  = document.getElementById('hdCompany');
    list.forEach(c => {
      const opt = document.createElement('option');
      opt.value = c.name;
      opt.textContent = `${c.company_code} — ${c.name}`;
      sel.appendChild(opt);
    });
  } catch { /* non-fatal */ }
}

/* ── Departments dropdowns ────────────────────────────────────────────────── */

async function _loadDepartments() {
  try {
    const res   = await fetch('/api/departments');
    const depts = await res.json();
    const sel   = document.getElementById('hdDepartment');
    if (!sel) return;
    depts.forEach(d => {
      const opt = document.createElement('option');
      opt.value = d.department_name;
      opt.textContent = `${d.department_code} — ${d.department_name}`;
      sel.appendChild(opt);
    });
    deptOtherInit('hdDepartment', 'hdDepartment-other-input', 'hdDepartment-other-wrap');
  } catch { /* non-fatal */ }
}

/* ── Categories dropdown ──────────────────────────────────────────────────── */

async function _loadCategories() {
  try {
    const res  = await fetch('/api/helpdesk/categories');
    const list = await res.json();
    const sel  = document.getElementById('hdCategory');
    list.forEach(c => {
      const opt = document.createElement('option');
      opt.value = c.category_name;
      opt.textContent = c.category_name;
      sel.appendChild(opt);
    });
  } catch { /* non-fatal */ }
}

/* ── Subcategories + Request Types (driven by category) ──────────────────── */

const HD_SOFTWARE_CATEGORY = 'Software/Application';
let _hdTypeDefaults = {};

function hdSetImpactUrgency(businessImpact, urgency) {
  document.getElementById('hdBusinessImpact').value = businessImpact || '';
  document.getElementById('hdUrgency').value        = urgency || '';
  hdComputePriority();
}

const HD_FEATURE_PROPOSAL_TYPE = 'Feature Proposal';
const HD_TITLE_DEFAULT_LABEL       = 'Short Description of the Issue';
const HD_TITLE_FEATURE_LABEL       = 'Short Description of the Feature';
const HD_TITLE_DEFAULT_PLACEHOLDER = 'e.g. Cannot log in to the system';
const HD_TITLE_FEATURE_PLACEHOLDER = 'e.g. Add bulk export to the Issues list';
const HD_DESC_DEFAULT_LABEL        = 'Specific Issues / Concerns';
const HD_DESC_FEATURE_LABEL        = 'Specific Issues / Concerns that can be solved on this Feature';
const HD_DESC_DEFAULT_PLACEHOLDER  = 'Describe the issue in detail — when it started, what you were doing, any error messages…';
const HD_DESC_FEATURE_PLACEHOLDER  =
`Suggested format — fill in what applies:

Goal: What problem does this feature solve, or what value does it add?
Current Behavior: What happens today (if anything like this already exists)?
Proposed Behavior: What should happen instead?
Screen(s) Affected: Which specific screen/page/module is this for? (e.g. "Admin Panel > Issues tab", "Dev Board > Epic modal") — please be specific here.
Additional Notes: Mockups, examples, or anything else we should know.`;

function _hdApplyFeatureProposalMode(isFeature) {
  const titleLabel = document.getElementById('hdTitleLabelText');
  const titleHint  = document.getElementById('hdTitleHint');
  const titleReq   = document.getElementById('hdTitleRequiredMark');
  const titleInput = document.getElementById('hdTitle');
  const descLabel  = document.getElementById('hdDescLabelText');
  const descInput  = document.getElementById('hdDescription');

  if (titleLabel) titleLabel.textContent = isFeature ? HD_TITLE_FEATURE_LABEL : HD_TITLE_DEFAULT_LABEL;
  if (titleHint)  titleHint.style.display = isFeature ? 'none' : '';
  if (titleReq)   titleReq.style.display  = isFeature ? '' : 'none';
  if (titleInput) titleInput.placeholder  = isFeature ? HD_TITLE_FEATURE_PLACEHOLDER : HD_TITLE_DEFAULT_PLACEHOLDER;
  if (descLabel)  descLabel.textContent   = isFeature ? HD_DESC_FEATURE_LABEL : HD_DESC_DEFAULT_LABEL;
  if (descInput)  descInput.placeholder   = isFeature ? HD_DESC_FEATURE_PLACEHOLDER : HD_DESC_DEFAULT_PLACEHOLDER;
}

function hdOnRequestTypeChange() {
  const typeSel  = document.getElementById('hdRequestType');
  const defaults = _hdTypeDefaults[typeSel.value];
  hdSetImpactUrgency(defaults?.business_impact, defaults?.urgency);
  _hdApplyFeatureProposalMode(typeSel.value === HD_FEATURE_PROPOSAL_TYPE);
}

let _hdSubItems = [];

function _hdResetSubDropdown(placeholder) {
  document.getElementById('hdSubcategory').value = '';
  const label = document.getElementById('hdSubcategoryLabel');
  label.textContent = placeholder;
  label.classList.add('is-placeholder');
  document.getElementById('hdSubcategoryDropdown').innerHTML = '';
  document.getElementById('hdSubcategoryTrigger').disabled = true;
  closeHdSubDropdown();
}

async function hdOnCategoryChange() {
  const category  = document.getElementById('hdCategory').value;
  const typeSel   = document.getElementById('hdRequestType');

  _hdSubItems = [];
  _hdResetSubDropdown('Loading…');
  typeSel.innerHTML = '<option value="">Loading…</option>';
  typeSel.disabled  = true;
  _hdTypeDefaults = {};
  hdSetImpactUrgency('', '');
  _hdApplyFeatureProposalMode(false);

  if (!category) {
    _hdResetSubDropdown('— Select category first —');
    typeSel.innerHTML = '<option value="">— Select category first —</option>';
    return;
  }

  const isSoftware = category === HD_SOFTWARE_CATEGORY;
  const subUrl = `/api/helpdesk/subcategories?category=${encodeURIComponent(category)}`
    + (isSoftware ? '&grouped=true' : '');

  // Load subcategories and request types in parallel
  const [subItems, typeItems] = await Promise.all([
    fetch(subUrl).then(r => r.json()).catch(() => []),
    fetch(`/api/helpdesk/request-types?category=${encodeURIComponent(category)}`).then(r => r.json()).catch(() => []),
  ]);

  _hdSubItems = subItems;
  document.getElementById('hdSubcategoryDropdown').innerHTML = subItems.map(item => `
    <div class="sys-multi-item" onclick="_hdSelectSubItem('${_esc(item.value)}')"
         onmouseenter="_hdShowPreview(this,'${_esc(item.value)}')" onmouseleave="_hdHidePreview()">
      ${item.icon ? `<img src="${_esc(item.icon)}" alt="" class="site-card-icon">` : ''}
      <span>${_esc(item.label)}</span>
    </div>`).join('');
  document.getElementById('hdSubcategoryTrigger').disabled = subItems.length === 0;
  const label = document.getElementById('hdSubcategoryLabel');
  label.textContent = '— Select sub-category —';
  label.classList.add('is-placeholder');

  typeSel.innerHTML = '<option value="">— Select request type —</option>';
  typeItems.forEach(item => {
    const opt = document.createElement('option');
    opt.value = item.request_type;
    opt.textContent = item.request_type;
    typeSel.appendChild(opt);
    _hdTypeDefaults[item.request_type] = { business_impact: item.business_impact, urgency: item.urgency };
  });
  typeSel.disabled = typeItems.length === 0;
}

function toggleHdSubDropdown() {
  const dropdown = document.getElementById('hdSubcategoryDropdown');
  const wrap     = document.getElementById('hdSubcategoryWrap');
  if (!dropdown || document.getElementById('hdSubcategoryTrigger').disabled) return;
  const opening = !dropdown.classList.contains('open');
  dropdown.classList.toggle('open', opening);
  wrap?.classList.toggle('is-open', opening);
}

function closeHdSubDropdown() {
  document.getElementById('hdSubcategoryDropdown')?.classList.remove('open');
  document.getElementById('hdSubcategoryWrap')?.classList.remove('is-open');
  _hdHidePreview();
}

let _hdPreviewTimer = null;
let _hdPreviewIdx   = 0;

function _hdShowPreview(el, value) {
  const item = _hdSubItems.find(i => i.value === value);
  const pop  = document.getElementById('hdSysPreviewPopover');
  if (!pop) return;
  clearInterval(_hdPreviewTimer);
  if (!item || !item.previews || !item.previews.length) { pop.style.display = 'none'; return; }

  const slides = item.previews;
  _hdPreviewIdx = 0;
  pop.innerHTML = `
    <div class="sys-preview-stage">${slides.map((src, i) =>
      `<img class="${i === 0 ? 'active' : ''}" src="${_esc(src)}" alt="">`).join('')}</div>
    ${slides.length > 1 ? `<div class="sys-preview-dots">${slides.map((_, i) =>
      `<span class="${i === 0 ? 'active' : ''}"></span>`).join('')}</div>` : ''}
  `;

  const rect = el.getBoundingClientRect();
  pop.style.display = 'block';
  pop.style.top  = `${rect.top}px`;
  pop.style.left = `${Math.max(8, rect.left - 248)}px`;

  if (slides.length > 1) {
    _hdPreviewTimer = setInterval(() => {
      const imgs = pop.querySelectorAll('.sys-preview-stage img');
      const dots = pop.querySelectorAll('.sys-preview-dots span');
      imgs[_hdPreviewIdx]?.classList.remove('active');
      dots[_hdPreviewIdx]?.classList.remove('active');
      _hdPreviewIdx = (_hdPreviewIdx + 1) % slides.length;
      imgs[_hdPreviewIdx]?.classList.add('active');
      dots[_hdPreviewIdx]?.classList.add('active');
    }, 2200);
  }
}

function _hdHidePreview() {
  clearInterval(_hdPreviewTimer);
  const pop = document.getElementById('hdSysPreviewPopover');
  if (pop) pop.style.display = 'none';
}

function _hdSelectSubItem(value) {
  const item = _hdSubItems.find(i => i.value === value);
  if (!item) return;
  document.getElementById('hdSubcategory').value = value;
  const label = document.getElementById('hdSubcategoryLabel');
  label.textContent = item.label;
  label.classList.remove('is-placeholder');
  closeHdSubDropdown();
}

function hdGetSubcategoryValue() {
  return document.getElementById('hdSubcategory').value;
}

function hdSetSubcategoryValue(value) {
  if (_hdSubItems.some(i => i.value === value)) _hdSelectSubItem(value);
}

/* ── Pre-fill from URL params ─────────────────────────────────────────────── */

async function _applyUrlParams() {
  const params   = new URLSearchParams(window.location.search);
  const system   = params.get('system');
  const ticketType = params.get('ticket_type');
  const category = params.get('request_category');
  const subcategory = params.get('request_subcategory');
  const reqType  = params.get('request_type');

  if (ticketType) {
    const radio = document.querySelector(`input[name="ticket_type"][value="${CSS.escape(ticketType)}"]`);
    if (radio) { radio.checked = true; hdOnTicketType(radio); }
  }

  // Coming from a system card: pre-fill Software/Application + system
  if (system) {
    const catSel = document.getElementById('hdCategory');
    catSel.value = HD_SOFTWARE_CATEGORY;
    await hdOnCategoryChange();

    // Pre-fill the sub-category if `system` matches one of the loaded options
    hdSetSubcategoryValue(system);

    // Default to Incident/Problem for system redirects
    if (!ticketType) {
      const radio = document.querySelector('input[name="ticket_type"][value="incident_problem"]');
      if (radio) { radio.checked = true; hdOnTicketType(radio); }
    }

    // Pre-select Bug Fix
    const typeSel = document.getElementById('hdRequestType');
    const bugOpt  = typeSel.querySelector('option[value="Bug Fix"]');
    if (bugOpt) typeSel.value = 'Bug Fix';

    return;
  }

  if (category) {
    const catSel = document.getElementById('hdCategory');
    catSel.value = category;
    await hdOnCategoryChange();
  }

  if (subcategory) {
    hdSetSubcategoryValue(subcategory);
  }

  if (reqType) {
    const typeSel = document.getElementById('hdRequestType');
    const opt = typeSel.querySelector(`option[value="${CSS.escape(reqType)}"]`);
    if (opt) typeSel.value = reqType;
  }
}

/* ── Form submission ──────────────────────────────────────────────────────── */

async function hdSubmit(e) {
  e.preventDefault();

  const ticketType = document.querySelector('input[name="ticket_type"]:checked');
  if (!ticketType) {
    const el = document.getElementById('hdTicketTypes');
    el.style.outline = '2px solid var(--error)';
    el.style.borderRadius = '12px';
    setTimeout(() => { el.style.outline = ''; }, 1800);
    return;
  }

  if (document.getElementById('hdRequestType').value === HD_FEATURE_PROPOSAL_TYPE
      && !document.getElementById('hdTitle').value.trim()) {
    const el = document.getElementById('hdTitle');
    el.classList.add('input-shake');
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => el.classList.remove('input-shake'), 400);
    return;
  }

  const anydeskId = document.getElementById('hdAnydeskId').value.trim();
  if (anydeskId && !/^\d{9}$/.test(anydeskId)) {
    document.getElementById('hdError').style.display    = 'flex';
    document.getElementById('hdErrorMsg').textContent   = 'AnyDesk ID must be exactly 9 digits.';
    return;
  }

  const descHtml = _hdDescEditor ? _hdDescEditor.getValue() : document.getElementById('hdDescription').value.trim();
  if (!descHtml) {
    const editorWrap = _hdDescEditor?._wrap || document.getElementById('hdDescription');
    editorWrap.classList.add('input-shake');
    editorWrap.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => editorWrap.classList.remove('input-shake'), 400);
    return;
  }

  document.getElementById('hdFormActions').style.display = 'none';
  document.getElementById('hdLoading').style.display     = 'flex';
  document.getElementById('hdSuccess').style.display     = 'none';
  document.getElementById('hdError').style.display       = 'none';
  document.getElementById('hdTeamsConnect').style.display = 'none';

  const wantsTeamsNotify = !!document.getElementById('hdTeamsOptIn')?.checked;
  const teamsAppId       = document.getElementById('hdForm').dataset.teamsAppId;

  const fd = new FormData(document.getElementById('hdForm'));
  _hdFiles.forEach(f => fd.append('attachments', f));
  fd.set('description', descHtml);

  const resolvedDept = await deptOtherResolve('hdDepartment', 'hdDepartment-other-input');
  fd.set('department', resolvedDept);
  fd.set('request_subcategory', hdGetSubcategoryValue());
  fd.set('business_impact', document.getElementById('hdBusinessImpact').value);
  fd.set('urgency', document.getElementById('hdUrgency').value);

  try {
    const res  = await fetch('/api/helpdesk', { method: 'POST', body: fd });
    const data = await res.json().catch(() => ({
      success: false,
      error: res.status === 413 ? 'Attachments are too large — please remove some and try again.' : 'An unexpected error occurred.',
    }));

    document.getElementById('hdLoading').style.display = 'none';

    if (data.success) {
      const baseMsg = data.message || 'Your ticket has been submitted.';
      document.getElementById('hdSuccessMsg').textContent = data.matched_fix
        ? `${baseMsg} We recognized this as a known issue (${data.matched_fix.fix_name}), so it's already linked to our fix records.`
        : baseMsg;
      document.getElementById('hdSuccess').style.display  = 'flex';
      if (wantsTeamsNotify && teamsAppId && data.ticket_number) {
        const msg = encodeURIComponent(`follow ${data.ticket_number}`);
        document.getElementById('hdTeamsConnectLink').href = `https://teams.microsoft.com/l/chat/0/0?users=28:${teamsAppId}&message=${msg}`;
        document.getElementById('hdTeamsConnect').style.display = 'flex';
      }
      document.getElementById('hdForm').reset();
      // Reset UI state after form reset
      document.querySelectorAll('.hd-ticket-option').forEach(el => el.classList.remove('selected'));
      _hdSubItems = [];
      _hdResetSubDropdown('— Select category first —');
      document.getElementById('hdRequestType').innerHTML = '<option value="">— Select category first —</option>';
      document.getElementById('hdRequestType').disabled  = true;
      _hdApplyFeatureProposalMode(false);
      hdComputePriority();
      _hdClearFiles();
    } else {
      document.getElementById('hdFormActions').style.display = 'flex';
      document.getElementById('hdError').style.display       = 'flex';
      document.getElementById('hdErrorMsg').textContent      = data.error || 'An unexpected error occurred.';
    }
  } catch {
    document.getElementById('hdLoading').style.display     = 'none';
    document.getElementById('hdFormActions').style.display = 'flex';
    document.getElementById('hdError').style.display       = 'flex';
    document.getElementById('hdErrorMsg').textContent      = 'Network error — please try again.';
  }
}

/* ── Bootstrap ────────────────────────────────────────────────────────────── */

document.addEventListener('DOMContentLoaded', async () => {
  _hdDescEditor = initCommentEditor('hdDescription', { uploadEntityType: 'issue', getEntityId: () => _ceHdPendingId() });
  document.getElementById('hdForm').addEventListener('reset', () => {
    _hdDescEditor?.setValue('');
    document.getElementById('hdRecognizedBanner').style.display = 'none';
    _hdLastDetectKey = null;
  });
  document.getElementById('hdTitle').addEventListener('input', hdScheduleDetect);
  document.getElementById('hdDescription').addEventListener('input', hdScheduleDetect);
  document.addEventListener('click', e => {
    if (!e.target.closest('#hdSubcategoryWrap')) closeHdSubDropdown();
  });

  await Promise.all([_loadCompanies(), _loadCategories(), _loadDepartments()]);
  await _applyUrlParams();
  hidePageLoader();

  initUserSearch('hdName', {
    email:      'hdEmail',
    viber:      'hdPhone',
    company:    'hdCompany',
    department: 'hdDepartment',
  });

  const zone = document.getElementById('hdDropZone');
  if (zone) {
    zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragover'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', e => {
      e.preventDefault();
      zone.classList.remove('dragover');
      const dt = e.dataTransfer;
      if (dt?.files?.length) {
        const slots = 5 - _hdFiles.length;
        Array.from(dt.files).filter(_hdAcceptFile).slice(0, slots).forEach(f => {
          _hdFiles.push(f);
          _hdObjectUrls.push(f.type.startsWith('image/') ? URL.createObjectURL(f) : null);
        });
        _renderHdPreviews();
      }
    });
  }
});
