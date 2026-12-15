import { state } from './state.js?v=8';
import { openAssignments, readAssignments, visibleItems, rememberLocalNames } from './assignments.js?v=11';
import { supabaseClient, getOfflineItems, saveOfflineItems, getOfflineAudit, saveOfflineAudit } from './storage.js?v=8';
import { formatItemNumber, refreshData } from './render.js?v=8';
import { showToast } from './ui.js?v=8';

const $ = id => document.getElementById('bulk-' + id);
const labels = {
  discipline: 'Discipline', subcontractors: 'Subcontractors', priority: 'Priority',
  location: 'Location', inspection_date: 'Inspection date',
};
const localKey = field => field === 'inspection_date' ? 'inspectionDate' : field;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const key = name => name.trim().replace(/\s+/g, ' ').toLowerCase();
const valueOf = (item, field) => item[localKey(field)] ?? (field === 'subcontractors' ? [] : null);
const needsTags = action => ['add', 'remove', 'replace'].includes(action);

function changeTags(existing, action, tags) {
  if (action === 'clear') return [];
  const chosen = new Set(tags.map(key));
  if (action === 'remove') return existing.filter(name => !chosen.has(key(name)));
  const result = new Map();
  for (const name of [...(action === 'add' ? existing : []), ...tags]) {
    if (!result.has(key(name))) result.set(key(name), name);
  }
  return [...result.values()];
}

function review(items) {
  const discipline = $('discipline').value;
  const action = $('action').value;
  const date = $('date');
  if (!date.reportValidity()) return [];
  const tags = needsTags(action) ? readAssignments('bulk').subcontractors : [];
  if (needsTags(action) && !tags.length) throw new Error('Choose at least one subcontractor.');
  const fields = {};
  if (discipline) fields.discipline = discipline === 'clear' ? null : discipline;
  if ($('priority').value) fields.priority = $('priority').value;
  if ($('location').value.trim()) fields.location = $('location').value.trim();
  if (date.value) fields.inspection_date = date.value;
  const edits = [];
  for (const item of items) {
    const before = {}, after = {};
    const proposed = { ...fields };
    if (action) proposed.subcontractors = changeTags(item.subcontractors || [], action, tags);
    for (const [field, value] of Object.entries(proposed)) {
      const current = valueOf(item, field);
      if (same(current, value)) continue;
      before[field] = current;
      after[field] = value;
    }
    if (Object.keys(after).length) edits.push({ id: item.id, before, after });
  }
  if (!edits.length) throw new Error('No items would change. Choose a new value to continue.');
  return edits;
}

function display(value) {
  return Array.isArray(value) ? value.join(', ') || 'None' : value ?? 'Unassigned';
}

function preview(items, edits) {
  const list = $('preview');
  const byId = new Map(items.map(item => [item.id, item]));
  list.replaceChildren();
  for (const edit of edits) {
    const item = byId.get(edit.id);
    const row = document.createElement('article');
    const title = document.createElement('strong');
    title.textContent = formatItemNumber(item) + ' · ' + item.desc;
    row.append(title);
    for (const [field, value] of Object.entries(edit.after)) {
      const line = document.createElement('p');
      line.textContent = labels[field] + ' · ' + display(edit.before[field]) + ' → ' + display(value);
      row.append(line);
    }
    list.append(row);
  }
  list.scrollTop = 0;
}

async function saveOffline(edits) {
  return navigator.locks.request('punchlist-bulk-edit', async () => {
    const items = await getOfflineItems();
    const byId = new Map(items.map(item => [item.id, item]));
    const audit = await getOfflineAudit();
    const entries = [];
    for (const { id, before, after } of edits) {
      const item = byId.get(id);
      const changes = {};
      for (const [field, value] of Object.entries(after)) {
        if (!item || !same(valueOf(item, field), before[field])) {
          throw new Error('A selected item changed. Refresh and select again.');
        }
        changes[field] = { from: before[field], to: value };
        item[localKey(field)] = value;
      }
      entries.push({
        id: crypto.randomUUID(), action: 'bulk_update', item_id: id,
        actor_name: state.actorName, session_id: state.sessionId, created_at: new Date().toISOString(),
        details: { description: formatItemNumber(item) + ' ' + item.desc, changes },
      });
    }
    await saveOfflineItems(items);
    rememberLocalNames(edits.flatMap(edit => edit.after.subcontractors || []));
    try {
      await saveOfflineAudit([...entries, ...audit].slice(0, 500));
    } catch {
      alert('The items were saved, but the local change log could not be updated.');
    }
    return edits.length;
  });
}

async function applyEdits(edits) {
  if (!state.actorName) throw new Error('Enter your full name before editing.');
  if (state.currentMode === 'offline') return saveOffline(edits);
  const { data, error } = await supabaseClient.rpc('bulk_edit_punch_items', {
    edits, editor_name: state.actorName, editor_session: state.sessionId,
  });
  if (error) throw error;
  return data;
}

export function openBulkEdit() {
  const items = visibleItems().filter(item => state.selectedSet.has(item.id));
  if (items.length < 2 || items.length !== state.selectedSet.size) {
    return alert('The selection changed. Please select the items again.');
  }
  const dialog = $('edit');
  const save = $('save');
  const action = $('action');
  let edits = [];
  const selectedText = items.length + ' items selected';
  for (const field of ['discipline','priority','action','location','date']) $(field).value = '';
  action.onchange = () => {
    const host = $('assignments');
    host.hidden = !needsTags(action.value);
    if (host.hidden) return;
    openAssignments('bulk');
    host.querySelector('.discipline').closest('.field').hidden = true;
    host.querySelector('.new-tag').hidden = action.value === 'remove';
  };
  action.onchange();
  function showFields() {
    edits = [];
    $('count').textContent = selectedText + '. Blank fields keep their current values.';
    $('error').textContent = '';
    $('fields').hidden = false;
    $('back').hidden = $('preview').hidden = true;
    save.textContent = 'Review changes';
    dialog.scrollTop = 0;
  }
  $('back').onclick = showFields;
  $('cancel').onclick = () => dialog.close();
  dialog.oncancel = event => { if (save.disabled) event.preventDefault(); };
  save.onclick = async () => {
    if (save.disabled) return;
    $('error').textContent = '';
    try {
      if (!edits.length) {
        edits = review(items);
        if (!edits.length) return;
        preview(items, edits);
        $('count').textContent = edits.length + ' of ' + items.length + ' selected items will change.';
        $('fields').hidden = true;
        $('back').hidden = $('preview').hidden = false;
        save.textContent = 'Save ' + edits.length + (edits.length === 1 ? ' item' : ' items');
        dialog.scrollTop = 0;
        $('back').focus({ preventScroll: true });
        return;
      }
      const visible = new Set(visibleItems().map(item => item.id));
      if (items.some(item => !visible.has(item.id) || !state.selectedSet.has(item.id))) {
        throw new Error('The selection changed. Cancel and select the items again.');
      }
      save.disabled = $('back').disabled = $('cancel').disabled = true;
      save.textContent = 'Saving…';
      const count = await applyEdits(edits);
      state.selectedSet.clear();
      dialog.close();
      await refreshData();
      showToast(count + (count === 1 ? ' item updated' : ' items updated'));
    } catch (error) {
      $('error').textContent = error.message || 'Could not save. Refresh and check the selected items.';
      if (save.disabled) save.textContent = 'Retry save';
    } finally {
      save.disabled = $('back').disabled = $('cancel').disabled = false;
    }
  };
  showFields();
  dialog.showModal();
}
