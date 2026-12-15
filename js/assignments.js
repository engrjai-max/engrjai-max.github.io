import { state } from './state.js?v=8';
import { supabaseClient } from './storage.js?v=8';

const byId = id => document.getElementById(id);
const clean = name => name.trim().replace(/\s+/g, ' ');
const key = name => clean(name).toLowerCase();
const localRoster = 'punchlist_subcontractors_v1';

function namesInUse() {
  return state.punchItems.flatMap(item => item.subcontractors || []);
}

function directory(names) {
  const result = new Map();
  for (const name of names) {
    if (name && key(name) && !result.has(key(name))) result.set(key(name), clean(name));
  }
  return result;
}

function sorted(names) {
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

// Include previously used names even when no current item is tagged.
async function loadDirectory() {
  if (state.currentMode === 'offline') {
    return JSON.parse(localStorage.getItem(localRoster) || '[]');
  }
  const { data, error } = await supabaseClient.from('punch_subcontractors').select('name').order('name');
  if (error) throw error;
  return data.map(row => row.name);
}

export function rememberLocalNames(names) {
  if (!names?.length) return;
  try {
    const previous = JSON.parse(localStorage.getItem(localRoster) || '[]');
    localStorage.setItem(localRoster, JSON.stringify(sorted(directory([...previous, ...names]))));
  } catch (error) {
    console.warn('Offline subcontractor directory unavailable', error);
  }
}

const forms = new Map();

export function openAssignments(prefix, item = {}) {
  const host = byId(prefix + '-assignments');
  if (!host) return;
  host.replaceChildren(byId('assignment-fields').content.cloneNode(true));
  const discipline = host.querySelector('.discipline');
  const roster = host.querySelector('.roster');
  const input = host.querySelector('input');
  const list = host.querySelector('.tag-list');
  const note = host.querySelector('small');
  discipline.value = item.discipline || '';
  const selected = directory(item.subcontractors || []);
  let names = directory(namesInUse());

  function draw() {
    roster.options.length = 1;
    for (const name of sorted(names)) {
      if (!selected.has(key(name))) roster.add(new Option(name, name));
    }
    roster.value = '';
    list.replaceChildren();
    for (const [id, name] of selected) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'badge contractor';
      remove.textContent = name + '  ×';
      remove.setAttribute('aria-label', 'Remove ' + name);
      remove.onclick = () => {
        selected.delete(id);
        draw();
      };
      list.append(remove);
    }
  }
  function add(value) {
    const id = key(value);
    if (!id) return;
    selected.set(id, names.get(id) || selected.get(id) || clean(value));
    draw();
  }
  function addTyped() {
    add(input.value);
    input.value = '';
  }
  roster.onchange = () => add(roster.value);
  host.querySelector('.new-tag button').onclick = () => { addTyped(); input.focus(); };
  input.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      addTyped();
    }
  };
  forms.set(prefix, () => {
    addTyped();
    const fields = {};
    const tags = [...selected.values()];
    // Avoid overwriting someone else's assignments when editing other fields.
    if (!item.id || (item.discipline || '') !== discipline.value) fields.discipline = discipline.value || null;
    if (!item.id || JSON.stringify(item.subcontractors || []) !== JSON.stringify(tags)) fields.subcontractors = tags;
    return fields;
  });
  draw();
  note.textContent = 'Loading subcontractors…';
  loadDirectory().then(saved => {
    names = directory([...saved, ...names.values()]);
    note.textContent = '';
    draw();
  }).catch(() => {
    note.textContent = 'Directory unavailable. Showing names from current items.';
  });
}

export function readAssignments(prefix) {
  return forms.get(prefix)?.() || {};
}

const trade = byId('filter-discipline');
const company = byId('filter-subcontractor');
const clear = byId('clear-assignments');
let previousMode;

export function setupAssignmentFilters(render) {
  if (!trade || !company) return;
  function apply() {
    state.selectedSet.clear();
    render();
  }
  trade.onchange = company.onchange = apply;
  clear.onclick = () => {
    trade.value = company.value = '';
    apply();
  };
}

export function refreshAssignmentFilters() {
  if (!company) return;
  if (previousMode !== state.currentMode) {
    trade.value = company.value = '';
    previousMode = state.currentMode;
  }
  const current = company.value;
  const options = directory(namesInUse());
  // Keep a filter active if the last matching tag was just removed.
  if (current.startsWith('tag:') && !options.has(current.slice(4))) {
    options.set(current.slice(4), company.selectedOptions[0].text);
  }
  company.options.length = 2;
  for (const name of sorted(options)) company.add(new Option(name, 'tag:' + key(name)));
  company.value = current;
  trade.classList.toggle('active', !!trade.value);
  company.classList.toggle('active', !!company.value);
  clear.hidden = !trade.value && !company.value;
}

export function visibleItems() {
  const discipline = trade?.value;
  const contractor = company?.value;
  return state.punchItems.filter(item => {
    if (state.currentFilter !== 'all' && item.status !== state.currentFilter) return false;
    if (discipline && (item.discipline || 'none') !== discipline) return false;
    const tags = item.subcontractors || [];
    if (contractor === 'none') return !tags.length;
    return !contractor || tags.some(tag => 'tag:' + key(tag) === contractor);
  });
}
