'use strict';
/* Shared busy-state helper for submit buttons (e.g. "Post Comment") that hit the network. */
function setBtnLoading(btn, loading, loadingText) {
  if (!btn) return;
  if (loading) {
    if (btn.dataset.loading === '1') return;
    btn.dataset.loading  = '1';
    btn.dataset.origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="btn-inline-spinner"></span>${loadingText || ''}`;
  } else {
    if (btn.dataset.loading !== '1') return;
    btn.disabled  = false;
    btn.innerHTML = btn.dataset.origHtml;
    delete btn.dataset.loading;
    delete btn.dataset.origHtml;
  }
}
