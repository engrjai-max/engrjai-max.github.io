// ============================================================
// database.js — Supabase CRUD, offline CRUD, realtime
// ============================================================

import { supabaseClient, uploadImage, deleteImage, getImageUrl, getOfflineItems, saveOfflineItems } from './storage.js?v=8';
import { rememberLocalNames } from './assignments.js?v=11';
import { state } from './state.js?v=8';
import { recordAudit } from './audit.js?v=8';
import { STORAGE_BUCKET } from './config.js?v=8';

// ── Sync indicator ────────────────────────────────────────
export function setSyncStatus(status) {
  const dot = document.getElementById('sync-dot');
  if (dot) dot.className = `sync-dot ${status}`;
}

// ── Online CRUD ───────────────────────────────────────────
export async function fetchOnlineItems(onItems) {
  setSyncStatus('syncing');
  const { data, error } = await supabaseClient
    .from('punch_items')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;

  const items = data.map(item => ({
    id:              item.id,
    itemNumber:      item.item_number,
    desc:            item.description,
    location:        item.location,
    priority:        item.priority,
    discipline:      item.discipline || null,
    subcontractors:  item.subcontractors || [],
    status:          item.status,
    remarks:         item.remarks,
    inspectionDate:  item.inspection_date,
    inspectionPhotoPath: item.inspection_photo_path,
    closeoutPhotoPath:   item.closeout_photo_path,
    inspectionPhoto: item.inspection_photo || '',
    closeoutPhoto: item.closeout_photo || '',
    createdAt:       item.created_at,
    closedAt:        item.closed_at,
  }));
  if (onItems) onItems(items);
  const paths = [...new Set(data.flatMap(item => [item.inspection_photo_path, item.closeout_photo_path]).filter(Boolean))];
  if (paths.length) {
    const { data: signed, error: photoError } = await supabaseClient.storage.from(STORAGE_BUCKET).createSignedUrls(paths, 3600);
    if (photoError) throw new Error('Items loaded, but photos could not load. Refresh to retry.');
    const urls = new Map((signed || []).filter(entry => entry.signedUrl).map(entry => [entry.path, entry.signedUrl]));
    for (const item of items) {
      item.inspectionPhoto = urls.get(item.inspectionPhotoPath) || item.inspectionPhoto;
      item.closeoutPhoto = urls.get(item.closeoutPhotoPath) || item.closeoutPhoto;
    }
  }
  setSyncStatus('online');
  return items;
}

export async function addOnlineItem(itemData, file) {
  setSyncStatus('syncing');
  let inspectionPhotoUrl = '', inspectionPhotoPath = '';

  if (file) {
    const { url, path } = await uploadImage(file, `inspections/${Date.now()}`);
    inspectionPhotoUrl = url;
    inspectionPhotoPath = path;
  }

  const { data, error } = await supabaseClient
    .from('punch_items')
    .insert({
      description:       itemData.desc,
      location:          itemData.location,
      priority:          itemData.priority,
      discipline:        itemData.discipline || null,
      subcontractors:    itemData.subcontractors || [],
      status:            itemData.status,
      remarks:           itemData.remarks || '',
      inspection_date:   itemData.inspectionDate || null,
      inspection_photo:  inspectionPhotoUrl,
      inspection_photo_path: inspectionPhotoPath,
      created_at:        new Date().toISOString(),
    })
    .select()
    .single();
  if (error) throw error;

  setSyncStatus('online');
  await recordAudit('create', data.id, { description: data.description, location: data.location });
  return {
    id:              data.id,
    itemNumber:      data.item_number,
    desc:            data.description,
    location:        data.location,
    priority:        data.priority,
    discipline:      data.discipline || null,
    subcontractors:  data.subcontractors || [],
    status:          data.status,
    remarks:         data.remarks,
    inspectionDate:  data.inspection_date,
    inspectionPhotoPath: data.inspection_photo_path,
    closeoutPhotoPath: data.closeout_photo_path,
    inspectionPhoto: await getImageUrl(data.inspection_photo_path, data.inspection_photo),
    closeoutPhoto: await getImageUrl(data.closeout_photo_path, data.closeout_photo),
    createdAt:       data.created_at,
    closedAt:        data.closed_at,
  };
}

export async function updateOnlineItem(id, updates) {
  const existing = state.punchItems.find(item => String(item.id) === String(id));
  const { data, error } = await supabaseClient
    .from('punch_items')
    .update(updates)
    .eq('id', id)
    .select();
  if (error) throw error;
  if (!data || data.length === 0) {
    // Supabase/PostgREST returns success with an empty array when a Row-Level
    // Security policy (or a trigger) silently blocks the write — it does NOT
    // report this as an error. Surface it explicitly so the caller doesn't
    // show a false "success" toast.
    throw new Error(
      `Update was accepted but changed 0 rows for item ${id}. ` +
      `This usually means a Supabase RLS policy or trigger on "punch_items" ` +
      `is blocking changes to one of these columns: ${Object.keys(updates).join(', ')}.`
    );
  }
  const changes = Object.fromEntries(Object.entries(updates).map(([field, value]) => [field, {
    from: existing ? (existing[field] ?? existing[{
      description: 'desc', inspection_date: 'inspectionDate', closeout_photo: 'closeoutPhoto',
      closeout_photo_path: 'closeoutPhotoPath', inspection_photo: 'inspectionPhoto',
      inspection_photo_path: 'inspectionPhotoPath', closed_at: 'closedAt',
    }[field]]) : null,
    to: value,
  }]));
  await recordAudit(updates.closeout_photo_path ? 'upload_closeout' : 'update', id, {
    description: existing?.desc || data[0].description || '',
    changes,
  });
  return data[0];
}

export async function deleteOnlineItems(ids, itemsList) {
  const selected = itemsList.filter(item => ids.includes(item.id));
  const { data, error } = await supabaseClient
    .from('punch_items')
    .delete()
    .in('id', ids)
    .select();
  if (error) throw error;
  if (!data || data.length === 0) {
    // Same PostgREST gotcha as updateOnlineItem: a missing/blocking RLS
    // DELETE policy returns success with 0 rows removed, not an error.
    throw new Error(
      `Delete was accepted but removed 0 rows (of ${ids.length} selected). ` +
      `This usually means "punch_items" has no DELETE policy for the authenticated role in Supabase RLS.`
    );
  }
  if (data.length < ids.length) {
    console.warn(`Only ${data.length} of ${ids.length} selected items were actually deleted in Supabase.`);
  }
  await Promise.all(selected.flatMap(item => [item.inspectionPhotoPath, item.closeoutPhotoPath]).filter(Boolean).map(deleteImage));
  await recordAudit(ids.length > 5 ? 'mass_delete' : 'delete', null, {
    itemIds: ids,
    count: ids.length,
    descriptions: selected.map(item => item.desc),
  });
}

// ── Offline CRUD ──────────────────────────────────────────
export async function addOfflineItem(itemData, base64Image) {
  const items = await getOfflineItems();
  const newId = `off_${Date.now()}_${Math.random().toString(36)}`;
  const newItem = {
    id:              newId,
    desc:            itemData.desc,
    location:        itemData.location,
    priority:        itemData.priority,
    discipline:      itemData.discipline || null,
    subcontractors:  itemData.subcontractors || [],
    status:          itemData.status,
    remarks:         itemData.remarks || '',
    inspectionDate:  itemData.inspectionDate || '',
    inspectionPhoto: base64Image,
    closeoutPhoto:   '',
    createdAt:       new Date().toISOString(),
    closedAt:        null,
  };
  items.unshift(newItem);
  await saveOfflineItems(items);
  rememberLocalNames(newItem.subcontractors);
  await recordAudit('create', newId, { description: newItem.desc, location: newItem.location });
  return newItem;
}

export async function updateOfflineItem(id, updates) {
  const items = await getOfflineItems();
  const idx   = items.findIndex(i => i.id === id);
  if (idx !== -1) {
    const previous = items[idx];
    const changes = Object.fromEntries(Object.entries(updates).map(([field, value]) => [field, { from: previous[field], to: value }]));
    items[idx] = { ...items[idx], ...updates };
    await saveOfflineItems(items);
    rememberLocalNames(updates.subcontractors);
    await recordAudit('update', id, { description: items[idx].desc, changes });
  }
}

export async function deleteOfflineItems(ids) {
  const allItems = await getOfflineItems();
  const removed = allItems.filter(i => ids.includes(i.id));
  await saveOfflineItems(allItems.filter(i => !ids.includes(i.id)));
  await recordAudit(ids.length > 5 ? 'mass_delete' : 'delete', null, {
    itemIds: ids,
    count: ids.length,
    descriptions: removed.map(i => i.desc),
  });
}

// ── Realtime subscription ─────────────────────────────────
export function subscribeToRealtime(onUpdate) {
  if (state.realtimeChannel) supabaseClient.removeChannel(state.realtimeChannel);
  // Supabase sends one event per row, including during a single bulk save.
  let pending;
  const scheduleRefresh = () => {
    clearTimeout(pending);
    pending = setTimeout(() => {
      if (state.currentMode === 'online' && state.realtimeChannel === channel) onUpdate();
    }, 400);
  };
  const channel = supabaseClient
    .channel('punch_items_changes')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'punch_items' }, scheduleRefresh)
    .subscribe();
  state.realtimeChannel = channel;
}

// re-export for other modules
export { getOfflineItems, saveOfflineItems };
