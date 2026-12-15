// ============================================================
// ui.js — Toast, sheet controls, select-all, delete selected
// ============================================================

import { state, getLastInspectionDate, todayISO } from './state.js?v=8';
import { openAssignments, readAssignments, visibleItems } from './assignments.js?v=11';
import { deleteOnlineItems, deleteOfflineItems, getOfflineItems, updateOnlineItem, updateOfflineItem } from './database.js?v=8';
import { loadOnlineDataAndRender } from './auth.js?v=8';
import { verifyCurrentUserPassword } from './auth.js?v=8';
import { renderAll, updateSelectAllUI, refreshData, escapeHtml } from './render.js?v=8';
import { fetchAuditEntries } from './audit.js?v=8';
import { openBulkEdit } from './bulk-edit.js?v=12';

// Safe DOM helpers — never throw if an element is missing (e.g. stale cached HTML)
function $(id) { return document.getElementById(id); }
function setVal(id, val) { const el = $(id); if (el) el.value = val; }

// ── Toast ─────────────────────────────────────────────────
export function showToast(msg) {
  const t = document.getElementById('toastMsg');
  t.innerText     = msg;
  t.style.opacity = '1';
  setTimeout(() => (t.style.opacity = '0'), 2500);
}

// ── Add Sheet ─────────────────────────────────────────────
export function openAdd() {
  openAssignments('f');
  setVal('f-date', getLastInspectionDate() || todayISO());
  document.getElementById('add-backdrop').classList.add('open');
  document.getElementById('add-sheet').classList.add('open');
}

export function closeAdd() {
  document.getElementById('add-backdrop').classList.remove('open');
  document.getElementById('add-sheet').classList.remove('open');
  document.getElementById('f-photo-in').value = '';
  document.getElementById('photo-in-preview').innerHTML = '';
}

// ── Edit Sheet ────────────────────────────────────────────
export function openEditSheet() {
  try {
    const ids = Array.from(state.selectedSet);
    if (!ids.length) return alert('Select an item to edit.');
    if (ids.length > 1) return openBulkEdit();
    const item = state.punchItems.find(i => String(i.id) === String(ids[0]));
    if (!item) {
      alert('Could not find the selected item. Try refreshing and selecting again.');
      return;
    }

    state.editingId = item.id;
    openAssignments('e', item);
    setVal('e-desc',  item.desc || '');
    setVal('e-loc',   item.location || '');
    setVal('e-date',  (item.inspectionDate || '').slice(0, 10));
    setVal('e-notes', item.remarks || '');

    if (!$('e-date')) {
      console.warn('e-date field not found — the deployed index.html may be out of date. Hard-refresh the page.');
    }

    document.getElementById('edit-backdrop').classList.add('open');
    document.getElementById('edit-sheet').classList.add('open');
  } catch (e) {
    console.error('openEditSheet failed:', e);
    alert('❌ Edit failed to open: ' + e.message);
  }
}

export function closeEdit() {
  state.editingId = null;
  document.getElementById('edit-backdrop').classList.remove('open');
  document.getElementById('edit-sheet').classList.remove('open');
}

export async function saveEdit() {
  const id = state.editingId;
  if (!id) return;

  const desc    = ($('e-desc')?.value || '').trim();
  const loc     = ($('e-loc')?.value || '').trim();
  const dateEl  = $('e-date');
  const date    = dateEl ? dateEl.value : '';
  const notes   = ($('e-notes')?.value || '').trim();

  if (!desc || !loc || (dateEl && !date)) {
    alert('Description, location and inspection date are required.');
    return;
  }

  const btn = document.getElementById('saveEditBtn');
  btn.disabled  = true;
  btn.innerText = 'Saving…';

  try {
    const assignments = readAssignments('e');
    const updates = { desc, location: loc, remarks: notes, ...assignments };
    if (dateEl) updates.inspectionDate = date; // only touch date if the field actually exists on this page

    if (state.currentMode === 'online') {
      const onlineUpdates = { description: desc, location: loc, remarks: notes, ...assignments };
      if (dateEl) onlineUpdates.inspection_date = date;
      await updateOnlineItem(id, onlineUpdates);
    } else {
      await updateOfflineItem(id, updates);
    }
    closeEdit();
    state.selectedSet.clear();
    await refreshData();
    showToast('✓ Item updated');
  } catch (e) {
    alert('❌ Error: ' + e.message);
  } finally {
    btn.disabled  = false;
    btn.innerText = 'Save Changes';
  }
}

// ── Export Sheet ──────────────────────────────────────────
export function openExportSheet() {
  document.getElementById('exp-backdrop').classList.add('open');
  document.getElementById('exp-sheet').classList.add('open');
  document.getElementById('exp-date').valueAsDate = new Date();
}

export function closeExport() {
  document.getElementById('exp-backdrop').classList.remove('open');
  document.getElementById('exp-sheet').classList.remove('open');
}

// ── Preview Modal ─────────────────────────────────────────
export function closePreviewModal() {
  document.getElementById('preview-modal').classList.remove('open');
}

// ── Select-all toggle ─────────────────────────────────────
export function selectAllToggle() {
  const { selectedSet } = state;
  const filtered = visibleItems();
  const allSelected = filtered.length && filtered.every(i => selectedSet.has(i.id));
  filtered.forEach(i => allSelected ? selectedSet.delete(i.id) : selectedSet.add(i.id));
  renderAll();
}

// ── Delete selected ───────────────────────────────────────
export async function deleteSelected() {
  const ids = Array.from(state.selectedSet);
  if (!ids.length) { alert('No items selected'); return; }
  if (ids.length > 5) {
    if (state.currentMode !== 'online') {
      alert('Mass deletion is unavailable in offline mode because the team password cannot be verified without connecting to the team account. Delete up to five local review items at a time.');
      return;
    }
    $('mass-delete-count').innerText = String(ids.length);
    $('mass-delete-name').value = state.actorName;
    $('mass-delete-password').value = '';
    $('mass-delete-backdrop').classList.add('open');
    $('mass-delete-sheet').classList.add('open');
    $('mass-delete-name').focus();
    return;
  }
  if (!confirm(`Delete ${ids.length} item(s)?`)) return;
  await performDelete(ids);
}

export async function confirmMassDelete() {
  const ids = Array.from(state.selectedSet);
  const statedName = ($('mass-delete-name').value || '').trim().replace(/\s+/g, ' ');
  const password = $('mass-delete-password').value;
  if (ids.length <= 5) return;
  if (!state.actorName || statedName !== state.actorName) {
    alert('State your name exactly as it appears in this session.');
    return;
  }
  try {
    await verifyCurrentUserPassword(password);
    await performDelete(ids);
    closeMassDelete();
  } catch (e) {
    alert('❌ ' + e.message);
  }
}

export function closeMassDelete() {
  $('mass-delete-backdrop').classList.remove('open');
  $('mass-delete-sheet').classList.remove('open');
  $('mass-delete-password').value = '';
}

// ── Change log ───────────────────────────────────────────
export async function openAuditLog() {
  const list = $('audit-list');
  $('audit-backdrop').classList.add('open');
  $('audit-sheet').classList.add('open');
  list.innerHTML = '<div class="empty">Loading change log…</div>';
  try {
    const entries = await fetchAuditEntries();
    if (!entries.length) {
      list.innerHTML = '<div class="empty">No changes have been recorded yet.</div>';
      return;
    }
    list.innerHTML = entries.map(entry => {
      const details = entry.details || {};
      const description = details.description || (details.descriptions || []).join(', ') || `Item ${entry.item_id || ''}`;
      const changes = Object.entries(details.changes || {}).map(([field, values]) => {
        const readableField = field.replaceAll('_', ' ');
        if (/photo|path/i.test(field)) return readableField;
        const format = value => Array.isArray(value) ? value.join(', ') || '—' : value ?? '—';
        const before = format(values?.from);
        const after = format(values?.to);
        return `${readableField}: ${before} → ${after}`;
      });
      const action = String(entry.action || 'update').replaceAll('_', ' ');
      return `<article class="audit-entry">
        <div class="audit-entry-head"><strong>${escapeHtml(entry.actor_name || 'Unknown user')}</strong><time>${escapeHtml(new Date(entry.created_at).toLocaleString('en-PH'))}</time></div>
        <div><span class="audit-action">${escapeHtml(action)}</span> ${escapeHtml(description)}</div>
        ${changes.length ? `<div class="audit-fields">${escapeHtml(changes.join(' · '))}</div>` : ''}
      </article>`;
    }).join('');
  } catch (e) {
    list.innerHTML = `<div class="empty">Could not load the change log: ${escapeHtml(e.message)}</div>`;
  }
}

export function closeAuditLog() {
  $('audit-backdrop').classList.remove('open');
  $('audit-sheet').classList.remove('open');
}

async function performDelete(ids) {
  try {
    if (state.currentMode === 'online') {
      await deleteOnlineItems(ids, state.punchItems);
      await loadOnlineDataAndRender();
    } else {
      await deleteOfflineItems(ids);
      state.punchItems = await getOfflineItems();
      renderAll();
    }
    state.selectedSet.clear();
    renderAll();
    showToast('✓ Item(s) deleted');
  } catch (e) {
    alert('❌ Error: ' + e.message);
  }
}
