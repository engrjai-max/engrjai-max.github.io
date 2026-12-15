// ============================================================
// render.js — DOM rendering: list, stats, dynamic events
// ============================================================

import { state } from './state.js?v=8';
import { setupAssignmentFilters, refreshAssignmentFilters, visibleItems } from './assignments.js?v=11';
import { setSyncStatus, updateOnlineItem, updateOfflineItem, getOfflineItems } from './database.js?v=8';
import { uploadImage } from './storage.js?v=8';
import { loadOnlineDataAndRender } from './auth.js?v=8';
import { showToast } from './ui.js?v=8';

// ── Utilities ─────────────────────────────────────────────
export function formatDate(ts) {
  return ts ? new Date(ts).toLocaleDateString('en-PH') : '—';
}

export function formatItemNumber(item) {
  const number = String(item.itemNumber ?? '');
  return /^[1-9][0-9]*$/.test(number)
    ? `${String(item.id).startsWith('off_') ? 'LOCAL' : 'PL'}-${number.padStart(4, '0')}`
    : 'Number pending';
}

export function getExportItems() {
  const controls = [...document.querySelectorAll('input[name="export-status"]')];
  if (!controls.length) return state.punchItems;
  const statuses = new Set(controls.filter(cb => cb.checked).map(cb => cb.value));
  if (!statuses.size) { alert('Select at least one status to print/export.'); return null; }
  const items = state.punchItems.filter(item => statuses.has(item.status));
  if (!items.length) { alert('No items match the selected statuses.'); return null; }
  return items;
}

export function escapeHtml(str) {
  return String(str || '').replace(/[&<>]/g, m =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[m]
  );
}

export async function refreshData() {
  if (state.currentMode === 'online') {
    await loadOnlineDataAndRender();
  } else {
    state.punchItems = await getOfflineItems();
    renderAll();
  }
}

// ── Main render ───────────────────────────────────────────
setupAssignmentFilters(renderAll);

export function renderAll() {
  const { punchItems, selectedSet } = state;

  document.getElementById('cnt-open').innerText = punchItems.filter(i => i.status !== 'CLOSED' && i.status !== 'VOIDED').length;
  document.getElementById('cnt-verify').innerText = punchItems.filter(i => i.status === 'FOR VERIFICATION').length;
  document.getElementById('cnt-high').innerText = punchItems.filter(i => i.priority === 'H').length;
  document.getElementById('cnt-prog').innerText = punchItems.filter(i => i.status === 'IN PROGRESS').length;
  document.getElementById('cnt-done').innerText = punchItems.filter(i => i.status === 'CLOSED').length;

  refreshAssignmentFilters();
  const filtered = visibleItems();
  const ids = new Set(filtered.map(item => item.id));
  for (const id of selectedSet) if (!ids.has(id)) selectedSet.delete(id);
  const count = document.getElementById('match-count');
  if (count) count.textContent = filtered.length + ' of ' + punchItems.length;

  const container = document.getElementById('list');
  if (!filtered.length) {
    container.innerHTML = '<div class="empty">📋 No items</div>';
    updateSelectAllUI();
    return;
  }

  container.innerHTML = '';
  filtered.forEach(item => {
    const isChecked   = selectedSet.has(item.id);
    const statusClass = {
      OPEN: 'badge-open',
      'IN PROGRESS': 'badge-progress',
      CLOSED: 'badge-closed',
      VOIDED: 'badge-void',
      'FOR VERIFICATION': 'badge-progress',
    }[item.status] || 'badge-open';
    const priClass = { H: 'badge-critical', M: 'badge-medium', L: 'badge-low' }[item.priority] || 'badge-medium';
    const priLabel = { H: 'HIGH', M: 'MEDIUM', L: 'LOW' }[item.priority];

    const inspThumb = item.inspectionPhoto
      ? `<img src="${item.inspectionPhoto}" class="photo-thumb" onclick="window.open('${item.inspectionPhoto}')">`
      : `<div class="photo-thumb" style="background:var(--surface2);display:flex;align-items:center;justify-content:center">📷</div>`;

    const closeThumb = item.closeoutPhoto
      ? `<img src="${item.closeoutPhoto}" class="photo-thumb" onclick="window.open('${item.closeoutPhoto}')">`
      : `<div class="photo-thumb" style="background:var(--surface2);display:flex;align-items:center;justify-content:center">🔒</div>`;

    const div = document.createElement('div');
    div.className = 'item';
    div.innerHTML = `
      <div class="item-row">
        <div class="item-check"><input type="checkbox" data-id="${item.id}" ${isChecked ? 'checked' : ''}></div>
        <div class="item-details">
          <div class="item-desc"><span class="badge badge-gray">${formatItemNumber(item)}</span> ${escapeHtml(item.desc)}</div>
          <div class="item-meta">
            ${item.discipline ? `<span class="badge trade">${escapeHtml(item.discipline)}</span>` : ''}
            ${(item.subcontractors || []).map(name => `<span class="badge contractor">${escapeHtml(name)}</span>`).join('')}
            <span class="badge badge-gray">📍 ${escapeHtml(item.location)}</span>
            <span class="badge ${priClass}">⚠️ ${priLabel}</span>
            <span class="badge ${statusClass}">${item.status}</span>
            <span class="date-info">📅 ${formatDate(item.inspectionDate || item.createdAt)}${item.closedAt ? ' | ✅ ' + formatDate(item.closedAt) : ''}</span>
          </div>
          ${item.remarks ? `<div style="font-size:12px;color:var(--text2);margin-top:4px">📝 ${escapeHtml(item.remarks)}</div>` : ''}
        </div>
        <div class="status-pri-select">
          <select class="small-select" data-id="${item.id}" data-field="priority">
            <option value="H" ${item.priority === 'H' ? 'selected' : ''}>🔴 High</option>
            <option value="M" ${item.priority === 'M' ? 'selected' : ''}>🟡 Medium</option>
            <option value="L" ${item.priority === 'L' ? 'selected' : ''}>🟢 Low</option>
          </select>
          <select class="small-select" data-id="${item.id}" data-field="status">
            <option value="OPEN"             ${item.status === 'OPEN'             ? 'selected' : ''}>OPEN</option>
            <option value="IN PROGRESS"      ${item.status === 'IN PROGRESS'      ? 'selected' : ''}>IN PROGRESS</option>
            <option value="FOR VERIFICATION" ${item.status === 'FOR VERIFICATION' ? 'selected' : ''}>FOR VERIFICATION</option>
            <option value="CLOSED"           ${item.status === 'CLOSED'           ? 'selected' : ''}>CLOSED</option>
            <option value="VOIDED"           ${item.status === 'VOIDED'           ? 'selected' : ''}>VOIDED</option>
          </select>
        </div>
      </div>
      <div class="photo-strip">
        <div>📸 Insp:</div>${inspThumb}
        <div>🔒 Close-out:</div>${closeThumb}
        <button class="upload-btn-small" data-id="${item.id}" data-action="closeout">Upload Close-out</button>
        <button class="upload-btn-small" data-id="${item.id}" data-action="remarks">Edit Remarks</button>
      </div>`;
    container.appendChild(div);
  });

  attachDynamicEvents();
  updateSelectAllUI();
}

// ── Dynamic event attachment ──────────────────────────────
function attachDynamicEvents() {
  document.querySelectorAll('.item-check input').forEach(cb => {
    cb.addEventListener('change', () => {
      cb.checked ? state.selectedSet.add(cb.dataset.id) : state.selectedSet.delete(cb.dataset.id);
      updateSelectAllUI();
    });
  });

  document.querySelectorAll('.small-select[data-field="priority"]').forEach(sel => {
    sel.addEventListener('change', async () => {
      if (state.currentMode === 'online') await updateOnlineItem(sel.dataset.id, { priority: sel.value });
      else                                await updateOfflineItem(sel.dataset.id, { priority: sel.value });
      refreshData();
    });
  });

  document.querySelectorAll('.small-select[data-field="status"]').forEach(sel => {
    sel.addEventListener('change', async () => {
      const { id } = sel.dataset;
      const newStatus = sel.value;
      const item = state.punchItems.find(i => i.id === id);
      if (newStatus === 'CLOSED' && !item.closeoutPhoto) {
        alert('❌ Close-out photo required before closing.');
        refreshData();
        return;
      }
      const updates = { status: newStatus };
      if (newStatus === 'CLOSED' && item.status !== 'CLOSED') {
        const remark = prompt('Closing remarks:', item.remarks || '');
        if (remark !== null) updates.remarks = remark;
        updates.closed_at = new Date().toISOString();
      }
      if (state.currentMode === 'online') await updateOnlineItem(id, updates);
      else                                await updateOfflineItem(id, updates);
      refreshData();
    });
  });

  document.querySelectorAll('[data-action="closeout"]').forEach(btn => {
    btn.addEventListener('click', () => {
      const { id } = btn.dataset;
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.onchange = async (ev) => {
        const file = ev.target.files[0];
        if (!file) return;
        showToast('Uploading close-out…');
        try {
          if (state.currentMode === 'online') {
            setSyncStatus('syncing');
            const { url, path } = await uploadImage(file, `closeout/${id}`);
            await updateOnlineItem(id, { closeout_photo: url, closeout_photo_path: path });
          } else {
            const base64 = await new Promise(res => {
              const rd = new FileReader();
              rd.onload = () => res(rd.result);
              rd.readAsDataURL(file);
            });
            await updateOfflineItem(id, { closeoutPhoto: base64 });
          }
          showToast('✅ Close-out saved');
          refreshData();
        } catch (e) {
          showToast('❌ Upload failed: ' + e.message);
          setSyncStatus('error');
        }
      };
      input.click();
    });
  });

  document.querySelectorAll('[data-action="remarks"]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const { id } = btn.dataset;
      const item   = state.punchItems.find(i => i.id === id);
      const newRem = prompt('Edit remarks', item.remarks || '');
      if (newRem !== null) {
        if (state.currentMode === 'online') await updateOnlineItem(id, { remarks: newRem });
        else                                await updateOfflineItem(id, { remarks: newRem });
        refreshData();
      }
    });
  });
}

export function updateSelectAllUI() {
  const btn = document.getElementById('selectAllBtn');
  if (!btn) return;
  const { selectedSet } = state;
  const edit = document.getElementById('editSelectedBtn');
  if (edit) edit.textContent = selectedSet.size > 1 ? '✏️ Edit (' + selectedSet.size + ')' : '✏️ Edit';
  const filtered = visibleItems();
  const allSelected = filtered.length && filtered.every(i => selectedSet.has(i.id));
  btn.innerText = allSelected ? '☑ Deselect All' : '☐ Select All';
}
