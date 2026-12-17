import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import {
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  STORAGE_BUCKET,
  getPublicUrl,
  escapeHtml,
  formatBytes,
  showToast,
  registerPWA
} from '/config.js';
import { extractAllFaceDescriptors } from '/face.js';

registerPWA();

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// State
let currentSession = null;
let folders = [];
let activeFolder = null;
let activePhotos = [];
let folderModalMode = 'create'; // 'create' | 'rename'
let movePhotoTargetId = null;

// Upload Queue State (3 parallel uploads, auto-retry, resume failed)
const MAX_CONCURRENT = 3;
const MAX_RETRIES = 3;
let uploadQueue = [];
let activeWorkers = 0;

// DOM Helpers
const $ = (id) => document.getElementById(id);

// Crypto token generator (32+ chars URL-safe)
function generateSecureToken(byteLength = 24) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function generateUUID() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return generateSecureToken(16);
}

function getFileExtension(filename = '', mime = '') {
  const clean = filename.split('?')[0].split('#')[0];
  const parts = clean.split('.');
  if (parts.length > 1) {
    const ext = parts.pop().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (ext && ext.length <= 6) return ext;
  }
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('heic')) return 'heic';
  return 'jpg';
}

// ============================================================
// AUTHENTICATION
// ============================================================
async function initAuth() {
  const { data: { session } } = await supabase.auth.getSession();
  handleSession(session);

  supabase.auth.onAuthStateChange((_event, session) => {
    handleSession(session);
  });
}

function handleSession(session) {
  currentSession = session;
  if (session) {
    $('login-view').classList.add('hidden');
    $('admin-view').classList.remove('hidden');
    $('admin-email-label').textContent = session.user.email || '';
    loadDashboard();
  } else {
    $('admin-view').classList.add('hidden');
    $('login-view').classList.remove('hidden');
  }
}

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('login-btn');
  const errEl = $('login-error');
  errEl.classList.add('hidden');
  btn.disabled = true;
  btn.textContent = 'Signing in…';

  try {
    const { error } = await supabase.auth.signInWithPassword({
      email: $('login-email').value.trim(),
      password: $('login-password').value
    });
    if (error) throw error;
    showToast('Welcome back!', 'success');
  } catch (err) {
    errEl.textContent = err.message || 'Invalid email or password.';
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign In';
  }
});

$('logout-btn').addEventListener('click', async () => {
  await supabase.auth.signOut();
  showToast('Signed out.');
});

// ============================================================
// DASHBOARD & FOLDERS
// ============================================================
async function loadDashboard() {
  const { data, error } = await supabase.rpc('admin_dashboard_stats');
  if (error) {
    showToast(`Failed to load dashboard: ${error.message}`, 'error');
    return;
  }

  $('stat-folders').textContent = data.total_folders ?? 0;
  $('stat-photos').textContent = data.total_photos ?? 0;
  $('stat-storage').textContent = formatBytes(data.total_storage_bytes ?? 0);
  $('stat-views').textContent = data.total_views ?? 0;

  folders = Array.isArray(data.folders) ? data.folders : [];
  renderFoldersGrid();

  // Keep activeFolder synced if currently open
  if (activeFolder) {
    const updated = folders.find((f) => f.id === activeFolder.id);
    if (updated) {
      activeFolder = updated;
      updateFolderDetailHeader();
    }
  }
}

function renderFoldersGrid() {
  const grid = $('folders-grid');
  const empty = $('folders-empty');
  grid.innerHTML = '';

  if (!folders.length) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  for (const folder of folders) {
    const coverUrl = folder.cover_thumb_path ? getPublicUrl(folder.cover_thumb_path) : '';
    const expired = folder.expires_at && new Date(folder.expires_at) < new Date();
    const statusBadge = !folder.is_active
      ? '<span class="px-2 py-0.5 rounded-full text-[10px] bg-red-500/20 text-red-300 border border-red-500/30">Disabled</span>'
      : expired
      ? '<span class="px-2 py-0.5 rounded-full text-[10px] bg-amber-500/20 text-amber-300 border border-amber-500/30">Expired</span>'
      : '<span class="px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">Live</span>';

    const lockBadge = folder.has_password
      ? '<span class="px-2 py-0.5 rounded-full text-[10px] bg-[#d4af6a]/15 text-[#f3deb3] border border-[#d4af6a]/30">Locked</span>'
      : '';

    const card = document.createElement('div');
    card.className = 'glass-card rounded-2xl overflow-hidden flex flex-col hover:border-[#d4af6a]/45 transition-colors cursor-pointer group';
    card.innerHTML = `
      <div class="relative h-40 bg-[#16161b] overflow-hidden">
        ${
          coverUrl
            ? `<img src="${escapeHtml(coverUrl)}" alt="" loading="lazy" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" />`
            : `<div class="w-full h-full flex items-center justify-center text-zinc-600 font-serif-luxury text-sm">No cover photo yet</div>`
        }
        <div class="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent"></div>
        <div class="absolute top-3 left-3 flex items-center gap-1.5">${statusBadge}${lockBadge}</div>
        <div class="absolute bottom-3 left-3 right-3">
          <h3 class="font-serif-luxury text-lg text-white truncate">${escapeHtml(folder.name)}</h3>
          <p class="text-[11px] text-zinc-300">${folder.photo_count} photos &middot; ${formatBytes(folder.storage_bytes)} &middot; ${folder.view_count} views</p>
        </div>
      </div>
      <div class="p-3 flex items-center justify-between gap-2 bg-black/25">
        <button data-action="open" class="text-xs text-[#f3deb3] hover:underline">Manage Photos &rarr;</button>
        <button data-action="share" class="btn-ghost px-3 py-1.5 rounded-lg text-xs">Share Link</button>
      </div>
    `;

    card.addEventListener('click', (e) => {
      if (e.target.closest('[data-action="share"]')) {
        e.stopPropagation();
        activeFolder = folder;
        openShareModal(folder);
        return;
      }
      openFolderDetail(folder);
    });

    grid.appendChild(card);
  }
}

// ============================================================
// FOLDER CREATE / RENAME / DELETE
// ============================================================
$('new-folder-btn').addEventListener('click', () => {
  folderModalMode = 'create';
  $('folder-modal-title').textContent = 'New Event Folder';
  $('folder-name-input').value = '';
  $('folder-modal').classList.remove('hidden');
  $('folder-name-input').focus();
});

$('detail-rename-btn').addEventListener('click', () => {
  if (!activeFolder) return;
  folderModalMode = 'rename';
  $('folder-modal-title').textContent = 'Rename Folder';
  $('folder-name-input').value = activeFolder.name;
  $('folder-modal').classList.remove('hidden');
  $('folder-name-input').focus();
});

$('folder-modal-close').addEventListener('click', () => {
  $('folder-modal').classList.add('hidden');
});

$('folder-modal-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('folder-name-input').value.trim();
  if (!name) return;

  const btn = $('folder-modal-save');
  btn.disabled = true;

  try {
    if (folderModalMode === 'create') {
      const { error } = await supabase.from('folders').insert({
        name,
        share_token: generateSecureToken(24)
      });
      if (error) throw error;
      showToast(`Created "${name}"`, 'success');
    } else if (activeFolder) {
      const { error } = await supabase
        .from('folders')
        .update({ name })
        .eq('id', activeFolder.id);
      if (error) throw error;
      activeFolder.name = name;
      updateFolderDetailHeader();
      showToast('Folder renamed', 'success');
    }
    $('folder-modal').classList.add('hidden');
    await loadDashboard();
  } catch (err) {
    showToast(err.message || 'Could not save folder', 'error');
  } finally {
    btn.disabled = false;
  }
});

$('detail-delete-folder-btn').addEventListener('click', async () => {
  if (!activeFolder) return;
  const ok = confirm(
    `Permanently delete "${activeFolder.name}" and ALL its photos? This cannot be undone.`
  );
  if (!ok) return;

  try {
    showToast('Deleting folder and stored files…');
    // Fetch all storage paths in this folder so we clean up Storage cleanly
    const { data: photoRows } = await supabase
      .from('photos')
      .select('original_path, thumb_path')
      .eq('folder_id', activeFolder.id);

    if (photoRows?.length) {
      const paths = [];
      for (const p of photoRows) {
        if (p.original_path) paths.push(p.original_path);
        if (p.thumb_path) paths.push(p.thumb_path);
      }
      // Supabase remove supports batches
      for (let i = 0; i < paths.length; i += 100) {
        await supabase.storage.from(STORAGE_BUCKET).remove(paths.slice(i, i + 100));
      }
    }

    const { error } = await supabase.from('folders').delete().eq('id', activeFolder.id);
    if (error) throw error;

    showToast('Folder deleted', 'success');
    activeFolder = null;
    $('folder-detail-view').classList.add('hidden');
    $('folders-view').classList.remove('hidden');
    await loadDashboard();
  } catch (err) {
    showToast(err.message || 'Delete failed', 'error');
  }
});

// ============================================================
// FOLDER DETAIL & PHOTO LIST
// ============================================================
function updateFolderDetailHeader() {
  if (!activeFolder) return;
  $('detail-folder-name').textContent = activeFolder.name;
  $('detail-folder-meta').textContent =
    `${activeFolder.photo_count ?? activePhotos.length} photos · ${formatBytes(activeFolder.storage_bytes ?? 0)} · ${activeFolder.view_count ?? 0} views`;
}

async function openFolderDetail(folder) {
  activeFolder = folder;
  $('folders-view').classList.add('hidden');
  $('folder-detail-view').classList.remove('hidden');
  updateFolderDetailHeader();
  await loadFolderPhotos();
}

$('back-to-folders-btn').addEventListener('click', async () => {
  activeFolder = null;
  $('folder-detail-view').classList.add('hidden');
  $('folders-view').classList.remove('hidden');
  await loadDashboard();
});

$('detail-share-btn').addEventListener('click', () => {
  if (activeFolder) openShareModal(activeFolder);
});

async function loadFolderPhotos() {
  if (!activeFolder) return;
  $('admin-photos-loading').classList.remove('hidden');
  $('admin-photos-grid').innerHTML = '';
  $('admin-photos-empty').classList.add('hidden');

  const { data, error } = await supabase
    .from('photos')
    .select('*')
    .eq('folder_id', activeFolder.id)
    .order('created_at', { ascending: false });

  $('admin-photos-loading').classList.add('hidden');

  if (error) {
    showToast(`Failed to load photos: ${error.message}`, 'error');
    return;
  }

  activePhotos = data || [];
  renderAdminPhotos();
}

function renderAdminPhotos() {
  const grid = $('admin-photos-grid');
  const empty = $('admin-photos-empty');
  grid.innerHTML = '';

  if (!activePhotos.length) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  for (const photo of activePhotos) {
    const isCover = activeFolder?.cover_photo_id === photo.id;
    const thumbUrl = getPublicUrl(photo.thumb_path);

    const card = document.createElement('div');
    card.className = 'glass-card rounded-2xl overflow-hidden flex flex-col';
    card.innerHTML = `
      <div class="relative aspect-[4/5] bg-[#16161b] overflow-hidden">
        <img src="${escapeHtml(thumbUrl)}" alt="" loading="lazy" class="w-full h-full object-cover" />
        ${
          isCover
            ? '<span class="absolute top-2 left-2 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#d4af6a] text-[#0b0b0d]">Cover</span>'
            : ''
        }
      </div>
      <div class="p-2.5 space-y-2">
        <div class="truncate text-[11px] text-zinc-300" title="${escapeHtml(photo.original_filename)}">${escapeHtml(photo.original_filename)}</div>
        <div class="text-[10px] text-zinc-500">${formatBytes(photo.size_bytes)}</div>
        <div class="grid grid-cols-3 gap-1 pt-0.5">
          <button data-act="cover" class="btn-ghost py-1 rounded-lg text-[10px] ${isCover ? 'text-[#d4af6a] border-[#d4af6a]/40' : ''}">Cover</button>
          <button data-act="move" class="btn-ghost py-1 rounded-lg text-[10px]">Move</button>
          <button data-act="delete" class="btn-ghost py-1 rounded-lg text-[10px] text-red-300">Del</button>
        </div>
      </div>
    `;

    card.querySelector('[data-act="cover"]').addEventListener('click', () => setCoverPhoto(photo.id));
    card.querySelector('[data-act="move"]').addEventListener('click', () => openMoveModal(photo.id));
    card.querySelector('[data-act="delete"]').addEventListener('click', () => deletePhoto(photo));

    grid.appendChild(card);
  }
}

async function setCoverPhoto(photoId) {
  if (!activeFolder) return;
  const { error } = await supabase
    .from('folders')
    .update({ cover_photo_id: photoId })
    .eq('id', activeFolder.id);
  if (error) {
    showToast(error.message, 'error');
    return;
  }
  activeFolder.cover_photo_id = photoId;
  renderAdminPhotos();
  showToast('Folder cover updated', 'success');
}

async function deletePhoto(photo) {
  if (!confirm(`Delete "${photo.original_filename}"?`)) return;
  try {
    await supabase.storage
      .from(STORAGE_BUCKET)
      .remove([photo.original_path, photo.thumb_path].filter(Boolean));
    const { error } = await supabase.from('photos').delete().eq('id', photo.id);
    if (error) throw error;
    activePhotos = activePhotos.filter((p) => p.id !== photo.id);
    renderAdminPhotos();
    await loadDashboard();
    showToast('Photo deleted', 'success');
  } catch (err) {
    showToast(err.message || 'Could not delete photo', 'error');
  }
}

function openMoveModal(photoId) {
  const others = folders.filter((f) => f.id !== activeFolder?.id);
  if (!others.length) {
    showToast('Create another folder first to move photos.', 'error');
    return;
  }
  movePhotoTargetId = photoId;
  const sel = $('move-target-select');
  sel.innerHTML = others
    .map((f) => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.name)}</option>`)
    .join('');
  $('move-modal').classList.remove('hidden');
}

$('move-modal-close').addEventListener('click', () => $('move-modal').classList.add('hidden'));

$('move-confirm-btn').addEventListener('click', async () => {
  const targetFolderId = $('move-target-select').value;
  if (!movePhotoTargetId || !targetFolderId) return;

  try {
    const { error: pErr } = await supabase
      .from('photos')
      .update({ folder_id: targetFolderId })
      .eq('id', movePhotoTargetId);
    if (pErr) throw pErr;

    // Keep face descriptors strictly scoped to the new folder
    await supabase
      .from('face_descriptors')
      .update({ folder_id: targetFolderId })
      .eq('photo_id', movePhotoTargetId);

    $('move-modal').classList.add('hidden');
    activePhotos = activePhotos.filter((p) => p.id !== movePhotoTargetId);
    renderAdminPhotos();
    await loadDashboard();
    showToast('Photo moved', 'success');
  } catch (err) {
    showToast(err.message || 'Move failed', 'error');
  }
});

// ============================================================
// SHARE SETTINGS MODAL
// ============================================================
function openShareModal(folder) {
  const shareUrl = `${window.location.origin}/g/${folder.share_token}`;
  $('share-link-input').value = shareUrl;
  $('open-share-link-btn').href = shareUrl;
  $('share-active-toggle').checked = !!folder.is_active;
  $('share-downloads-toggle').checked = !!folder.allow_downloads;
  $('share-face-toggle').checked = !!folder.allow_face_search;

  if (folder.expires_at) {
    const dt = new Date(folder.expires_at);
    const localIso = new Date(dt.getTime() - dt.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
    $('share-expiry-input').value = localIso;
  } else {
    $('share-expiry-input').value = '';
  }

  $('share-password-input').value = '';
  $('share-password-status').textContent = folder.has_password ? 'Password protected' : 'No password';
  $('share-modal').classList.remove('hidden');
}

$('share-modal-close').addEventListener('click', () => $('share-modal').classList.add('hidden'));

$('copy-share-link-btn').addEventListener('click', async () => {
  const val = $('share-link-input').value;
  try {
    await navigator.clipboard.writeText(val);
    showToast('Guest link copied!', 'success');
  } catch {
    $('share-link-input').select();
    document.execCommand('copy');
    showToast('Guest link copied!', 'success');
  }
});

$('regen-token-btn').addEventListener('click', async () => {
  if (!activeFolder) return;
  if (!confirm('Regenerate link? The old guest link will stop working immediately.')) return;

  const newToken = generateSecureToken(24);
  const { error } = await supabase
    .from('folders')
    .update({ share_token: newToken })
    .eq('id', activeFolder.id);
  if (error) {
    showToast(error.message, 'error');
    return;
  }
  activeFolder.share_token = newToken;
  const shareUrl = `${window.location.origin}/g/${newToken}`;
  $('share-link-input').value = shareUrl;
  $('open-share-link-btn').href = shareUrl;
  await loadDashboard();
  showToast('New link generated & old link revoked', 'success');
});

$('clear-password-btn').addEventListener('click', async () => {
  if (!activeFolder) return;
  const { error } = await supabase.rpc('admin_set_folder_password', {
    p_folder_id: activeFolder.id,
    p_password: ''
  });
  if (error) {
    showToast(error.message, 'error');
    return;
  }
  activeFolder.has_password = false;
  $('share-password-input').value = '';
  $('share-password-status').textContent = 'No password';
  await loadDashboard();
  showToast('Gallery password removed', 'success');
});

$('share-save-btn').addEventListener('click', async () => {
  if (!activeFolder) return;
  const btn = $('share-save-btn');
  btn.disabled = true;

  try {
    const expiryVal = $('share-expiry-input').value;
    const expires_at = expiryVal ? new Date(expiryVal).toISOString() : null;

    const { error } = await supabase
      .from('folders')
      .update({
        is_active: $('share-active-toggle').checked,
        allow_downloads: $('share-downloads-toggle').checked,
        allow_face_search: $('share-face-toggle').checked,
        expires_at
      })
      .eq('id', activeFolder.id);
    if (error) throw error;

    const newPw = $('share-password-input').value.trim();
    if (newPw) {
      const { error: pwErr } = await supabase.rpc('admin_set_folder_password', {
        p_folder_id: activeFolder.id,
        p_password: newPw
      });
      if (pwErr) throw pwErr;
      activeFolder.has_password = true;
    }

    $('share-modal').classList.add('hidden');
    await loadDashboard();
    showToast('Share settings saved', 'success');
  } catch (err) {
    showToast(err.message || 'Could not save settings', 'error');
  } finally {
    btn.disabled = false;
  }
});

// ============================================================
// UPLOAD QUEUE (3 PARALLEL, ORIGINAL UNTOUCHED + 600px WEBP THUMB + FACES)
// ============================================================
const dropZone = $('drop-zone');
const fileInput = $('file-input');

['dragenter', 'dragover'].forEach((ev) => {
  dropZone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropZone.classList.add('border-[#d4af6a]', 'bg-[#d4af6a]/10');
  });
});

['dragleave', 'drop'].forEach((ev) => {
  dropZone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropZone.classList.remove('border-[#d4af6a]', 'bg-[#d4af6a]/10');
  });
});

dropZone.addEventListener('drop', (e) => {
  const files = Array.from(e.dataTransfer?.files || []).filter((f) => f.type.startsWith('image/'));
  enqueueFiles(files);
});

fileInput.addEventListener('change', () => {
  const files = Array.from(fileInput.files || []).filter((f) => f.type.startsWith('image/'));
  fileInput.value = '';
  enqueueFiles(files);
});

function enqueueFiles(files) {
  if (!activeFolder || !files.length) return;
  const folderId = activeFolder.id;
  const indexFaces = $('face-index-toggle').checked;

  for (const file of files) {
    uploadQueue.push({
      id: generateUUID(),
      folderId,
      file,
      indexFaces,
      status: 'queued', // queued | working | done | failed
      stage: 'Queued',
      progress: 0,
      retries: 0,
      error: ''
    });
  }

  $('queue-panel').classList.remove('hidden');
  renderQueue();
  pumpQueue();
}

$('queue-resume-btn').addEventListener('click', () => {
  for (const item of uploadQueue) {
    if (item.status === 'failed') {
      item.status = 'queued';
      item.stage = 'Retrying…';
      item.retries = 0;
      item.progress = 0;
      item.error = '';
    }
  }
  renderQueue();
  pumpQueue();
});

$('queue-clear-btn').addEventListener('click', () => {
  uploadQueue = uploadQueue.filter((i) => i.status !== 'done');
  if (!uploadQueue.length) $('queue-panel').classList.add('hidden');
  renderQueue();
});

function renderQueue() {
  const total = uploadQueue.length;
  const done = uploadQueue.filter((i) => i.status === 'done').length;
  const failed = uploadQueue.filter((i) => i.status === 'failed').length;
  const working = uploadQueue.filter((i) => i.status === 'working').length;

  $('queue-summary').textContent =
    `Upload Queue: ${done}/${total} done` +
    (working ? ` · ${working} uploading` : '') +
    (failed ? ` · ${failed} failed` : '');

  $('queue-resume-btn').classList.toggle('hidden', failed === 0);

  // Show active, failed, and most recent items (keeps DOM light even with 200+ photos)
  const visible = [
    ...uploadQueue.filter((i) => i.status === 'working'),
    ...uploadQueue.filter((i) => i.status === 'failed'),
    ...uploadQueue.filter((i) => i.status === 'queued').slice(0, 12),
    ...uploadQueue.filter((i) => i.status === 'done').slice(-8)
  ];

  const list = $('queue-list');
  list.innerHTML = visible
    .map((item) => {
      const barColor =
        item.status === 'failed'
          ? 'bg-red-500'
          : item.status === 'done'
          ? 'bg-emerald-400'
          : 'bg-[#d4af6a]';
      return `
        <div class="rounded-xl bg-black/35 border border-white/10 px-3 py-2 text-xs">
          <div class="flex items-center justify-between gap-2">
            <span class="truncate text-zinc-200">${escapeHtml(item.file.name)}</span>
            <span class="shrink-0 text-[11px] ${item.status === 'failed' ? 'text-red-400' : 'text-zinc-400'}">${escapeHtml(item.stage)}</span>
          </div>
          <div class="w-full h-1.5 rounded-full bg-white/10 overflow-hidden mt-1.5">
            <div class="h-full ${barColor} transition-all duration-150" style="width:${item.progress}%"></div>
          </div>
          ${item.error ? `<div class="text-[10px] text-red-400 mt-1 truncate">${escapeHtml(item.error)}</div>` : ''}
        </div>
      `;
    })
    .join('');
}

function pumpQueue() {
  while (activeWorkers < MAX_CONCURRENT) {
    const next = uploadQueue.find((i) => i.status === 'queued');
    if (!next) break;
    next.status = 'working';
    activeWorkers++;
    processUploadItem(next).finally(() => {
      activeWorkers--;
      renderQueue();
      pumpQueue();
      if (activeWorkers === 0 && !uploadQueue.some((i) => i.status === 'queued')) {
        loadDashboard();
        if (activeFolder) loadFolderPhotos();
      }
    });
  }
}

// Generate ~600px WebP thumbnail client-side WITHOUT touching the original File
async function createThumbnailWebP(file, maxWidth = 600) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const width = img.naturalWidth || 0;
    const height = img.naturalHeight || 0;
    const scale = Math.min(1, maxWidth / Math.max(width || 1, height || 1));
    const tw = Math.max(1, Math.round(width * scale));
    const th = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, tw, th);

    const blob = await new Promise((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/webp', 0.82)
    );
    canvas.width = 0;
    canvas.height = 0;

    return { blob: blob || file, width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Raw binary upload via XHR for accurate per-file progress bar + untouched original EXIF
async function uploadBlobWithProgress(storagePath, blob, contentType, onPercent) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('Session expired. Please sign in again.');

  const endpoint = `${SUPABASE_URL.replace(/\/$/, '')}/storage/v1/object/${STORAGE_BUCKET}/${storagePath}`;

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', endpoint, true);
    xhr.setRequestHeader('Authorization', `Bearer ${session.access_token}`);
    xhr.setRequestHeader('apikey', SUPABASE_ANON_KEY);
    xhr.setRequestHeader('Content-Type', contentType || 'application/octet-stream');
    xhr.setRequestHeader('x-upsert', 'true');

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        onPercent(Math.round((e.loaded / e.total) * 100));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`Storage upload error (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.send(blob);
  });
}

async function processUploadItem(item) {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const uuid = generateUUID();
      const ext = getFileExtension(item.file.name, item.file.type);
      const originalPath = `${item.folderId}/${uuid}.${ext}`;
      const thumbPath = `${item.folderId}/thumbs/${uuid}.webp`;

      // 1. Generate 600px WebP thumbnail (original file stays 100% untouched)
      item.stage = 'Thumbnail…';
      item.progress = 8;
      renderQueue();
      const { blob: thumbBlob, width, height } = await createThumbnailWebP(item.file, 600);

      // 2. Upload thumbnail
      item.stage = 'Uploading thumb…';
      item.progress = 18;
      renderQueue();
      await uploadBlobWithProgress(thumbPath, thumbBlob, thumbBlob.type || 'image/webp', () => {});

      // 3. Upload UNTOUCHED ORIGINAL file (preserves full resolution & EXIF)
      item.stage = 'Uploading original…';
      renderQueue();
      await uploadBlobWithProgress(
        originalPath,
        item.file,
        item.file.type || 'image/jpeg',
        (pct) => {
          item.progress = 20 + Math.round(pct * 0.65);
          item.stage = `Original ${pct}%`;
          renderQueue();
        }
      );

      // 4. Save metadata in Postgres
      item.stage = 'Saving…';
      item.progress = 88;
      renderQueue();
      const { data: photoRow, error: dbErr } = await supabase
        .from('photos')
        .insert({
          folder_id: item.folderId,
          original_path: originalPath,
          thumb_path: thumbPath,
          original_filename: item.file.name,
          mime_type: item.file.type || 'image/jpeg',
          size_bytes: item.file.size,
          width,
          height
        })
        .select('id')
        .single();
      if (dbErr) throw dbErr;

      // 5. Extract & store face descriptors (in browser, non-fatal)
      if (item.indexFaces) {
        item.stage = 'Indexing faces…';
        item.progress = 94;
        renderQueue();
        try {
          const descriptors = await extractAllFaceDescriptors(item.file);
          if (descriptors.length) {
            const rows = descriptors.map((desc) => ({
              folder_id: item.folderId,
              photo_id: photoRow.id,
              descriptor: desc
            }));
            await supabase.from('face_descriptors').insert(rows);
          }
        } catch (faceErr) {
          console.warn('Face indexing skipped for', item.file.name, faceErr);
        }
      }

      item.status = 'done';
      item.stage = 'Done';
      item.progress = 100;
      item.error = '';
      renderQueue();
      return;
    } catch (err) {
      item.retries = attempt;
      item.error = err.message || 'Upload failed';
      if (attempt < MAX_RETRIES) {
        item.stage = `Retry ${attempt}/${MAX_RETRIES}…`;
        renderQueue();
        await new Promise((r) => setTimeout(r, 1200 * attempt));
      } else {
        item.status = 'failed';
        item.stage = 'Failed';
        renderQueue();
      }
    }
  }
}

initAuth();
