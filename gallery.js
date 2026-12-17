import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import {
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  BRAND_NAME,
  getPublicUrl,
  escapeHtml,
  formatBytes,
  showToast,
  registerPWA
} from '/config.js';
import { extractSelfieDescriptor, euclideanDistance } from '/face.js';

registerPWA();

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const $ = (id) => document.getElementById(id);

// Gallery State
let shareToken = '';
let unlockedPassword = null;
let folderMeta = null;
let allPhotos = [];
let displayedPhotos = [];

// Selection State
let selectionMode = false;
const selectedIds = new Set();

// Face Filter State
let faceDistanceMap = null; // Map<photo_id, minDistance>
let selfieFile = null;

// Lightbox State
let lbIndex = 0;
let lbScale = 1;
let lbTx = 0;
let lbTy = 0;

// Batch Download State
let pendingBatchPhotos = [];
let batchCancelled = false;

// ============================================================
// TOKEN EXTRACTION & INITIALIZATION
// ============================================================
function extractTokenFromUrl() {
  const pathMatch = window.location.pathname.match(/\/g\/([^/?#]+)/);
  if (pathMatch) return decodeURIComponent(pathMatch[1]);
  const params = new URLSearchParams(window.location.search);
  return params.get('t') || '';
}

async function loadGallery(password = null) {
  shareToken = extractTokenFromUrl();
  if (!shareToken) {
    showStatus('&#128269;', 'Invalid Gallery Link', 'This link is missing a gallery code. Please ask the host for the full private link.');
    return;
  }

  const { data, error } = await supabase.rpc('get_gallery_by_token', {
    p_token: shareToken,
    p_password: password
  });

  $('gallery-loading').classList.add('hidden');

  if (error || !data) {
    showStatus('&#9888;&#65039;', 'Connection Error', 'Could not load this gallery right now. Please check your internet connection and refresh.');
    return;
  }

  switch (data.status) {
    case 'not_found':
      showStatus('&#128274;', 'Gallery Not Found', 'This private link does not exist or has been revoked by the host.');
      return;
    case 'disabled':
      showStatus('&#128274;', 'Gallery Paused', 'The host has temporarily disabled access to this gallery.');
      return;
    case 'expired':
      showStatus('&#8987;', 'Link Expired', 'This gallery link has expired. Contact the host for a fresh link.');
      return;
    case 'rate_limited':
      showStatus('&#128721;', 'Too Many Attempts', 'Too many incorrect password attempts. Please wait 15 minutes and try again.');
      return;
    case 'password_required':
    case 'invalid_password':
      showPasswordGate(
        data.folder_name || 'Private Gallery',
        data.status === 'invalid_password'
          ? `Incorrect password.${typeof data.attempts_remaining === 'number' ? ` (${data.attempts_remaining} attempts left)` : ''}`
          : ''
      );
      return;
    case 'ok':
      unlockedPassword = password;
      folderMeta = data.folder;
      allPhotos = Array.isArray(data.photos) ? data.photos : [];
      displayedPhotos = [...allPhotos];
      renderGalleryShell();
      renderMasonry();
      return;
    default:
      showStatus('&#128274;', 'Unavailable', 'This gallery cannot be opened right now.');
  }
}

function showStatus(iconHtml, title, message) {
  $('gallery-loading').classList.add('hidden');
  $('password-gate').classList.add('hidden');
  $('gallery-main').classList.add('hidden');
  $('status-icon').innerHTML = iconHtml;
  $('status-title').textContent = title;
  $('status-message').textContent = message;
  $('gallery-status').classList.remove('hidden');
}

function showPasswordGate(folderName, errorMsg = '') {
  $('gallery-status').classList.add('hidden');
  $('gallery-main').classList.add('hidden');
  $('gate-folder-name').textContent = folderName;
  const errEl = $('gate-error');
  if (errorMsg) {
    errEl.textContent = errorMsg;
    errEl.classList.remove('hidden');
  } else {
    errEl.classList.add('hidden');
  }
  $('password-gate').classList.remove('hidden');
  $('gate-password').focus();
}

$('gate-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = $('gate-password').value;
  if (!pw) return;
  const btn = $('gate-submit-btn');
  btn.disabled = true;
  btn.textContent = 'Unlocking…';
  await loadGallery(pw);
  btn.disabled = false;
  btn.textContent = 'Unlock Gallery';
});

// ============================================================
// RENDER HERO & MASONRY GRID
// ============================================================
function renderGalleryShell() {
  $('password-gate').classList.add('hidden');
  $('gallery-status').classList.add('hidden');
  $('gallery-main').classList.remove('hidden');

  document.title = `${folderMeta.name} — ${BRAND_NAME}`;
  $('hero-brand').textContent = BRAND_NAME;
  $('hero-folder-name').textContent = folderMeta.name;
  $('hero-photo-count').textContent = `${allPhotos.length} ${allPhotos.length === 1 ? 'Photo' : 'Photos'} · Original Quality`;

  if (folderMeta.cover_thumb_path) {
    $('hero-bg').src = getPublicUrl(folderMeta.cover_thumb_path);
  } else {
    $('hero-bg').classList.add('hidden');
  }

  $('btn-find-me').classList.toggle('hidden', !folderMeta.allow_face_search);
  $('btn-download-all').classList.toggle('hidden', !folderMeta.allow_downloads || allPhotos.length === 0);
  $('btn-toggle-select').classList.toggle('hidden', !folderMeta.allow_downloads || allPhotos.length === 0);
  $('lb-download-btn').classList.toggle('hidden', !folderMeta.allow_downloads);
}

function renderMasonry() {
  const grid = $('masonry-grid');
  const empty = $('gallery-empty');
  grid.innerHTML = '';

  if (!displayedPhotos.length) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  const frag = document.createDocumentFragment();

  displayedPhotos.forEach((photo, idx) => {
    const isSel = selectedIds.has(photo.id);
    const thumbUrl = getPublicUrl(photo.thumb_path);
    const aspectStyle =
      photo.width && photo.height ? `aspect-ratio: ${photo.width} / ${photo.height};` : 'min-height: 160px;';

    const card = document.createElement('div');
    card.className = `masonry-item group cursor-pointer ${isSel ? 'is-selected' : ''}`;
    card.dataset.id = photo.id;
    card.innerHTML = `
      <div class="relative w-full overflow-hidden bg-[#18181f]" style="${aspectStyle}">
        <img
          src="${escapeHtml(thumbUrl)}"
          alt="${escapeHtml(photo.original_filename)}"
          loading="lazy"
          decoding="async"
          class="blur-up w-full h-full object-cover block"
        />
        <div class="absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none"></div>

        ${
          folderMeta.allow_downloads
            ? `<button
                type="button"
                data-dl="1"
                aria-label="Download original"
                class="glass-pill absolute bottom-2.5 right-2.5 w-8 h-8 rounded-full flex items-center justify-center text-xs text-[#f3deb3] hover:border-[#d4af6a]/60 transition-transform active:scale-90 z-10"
              >&#8595;</button>`
            : ''
        }

        <div
          data-check="1"
          class="${selectionMode || isSel ? 'flex' : 'hidden'} absolute top-2.5 left-2.5 w-6 h-6 rounded-full items-center justify-center text-xs font-bold border transition-colors z-10 ${
            isSel
              ? 'bg-[#d4af6a] text-[#0b0b0d] border-[#d4af6a]'
              : 'bg-black/55 text-transparent border-white/50'
          }"
        >&#10003;</div>
      </div>
    `;

    const imgEl = card.querySelector('img');
    if (imgEl.complete) imgEl.classList.add('loaded');
    else imgEl.addEventListener('load', () => imgEl.classList.add('loaded'), { once: true });

    // Single photo original download
    const dlBtn = card.querySelector('[data-dl]');
    if (dlBtn) {
      dlBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        downloadOriginalPhoto(photo);
      });
    }

    // Long-press to start selection mode (mobile-friendly)
    let pressTimer = null;
    let longPressed = false;
    let startX = 0;
    let startY = 0;

    card.addEventListener('pointerdown', (e) => {
      if (e.target.closest('[data-dl]') || !folderMeta.allow_downloads) return;
      longPressed = false;
      startX = e.clientX;
      startY = e.clientY;
      pressTimer = setTimeout(() => {
        longPressed = true;
        if (!selectionMode) enterSelectionMode();
        toggleSelectPhoto(photo.id, card);
        if (navigator.vibrate) navigator.vibrate(18);
      }, 450);
    });

    card.addEventListener('pointermove', (e) => {
      if (!pressTimer) return;
      if (Math.hypot(e.clientX - startX, e.clientY - startY) > 10) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    });

    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => {
      card.addEventListener(ev, () => {
        if (pressTimer) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
      });
    });

    card.addEventListener('click', (e) => {
      if (e.target.closest('[data-dl]')) return;
      if (longPressed) {
        longPressed = false;
        return;
      }
      if (selectionMode) {
        toggleSelectPhoto(photo.id, card);
      } else {
        openLightbox(idx);
      }
    });

    frag.appendChild(card);
  });

  grid.appendChild(frag);
}

// ============================================================
// SELECTION MODE
// ============================================================
function enterSelectionMode() {
  selectionMode = true;
  $('selection-bar').classList.remove('hidden');
  $('btn-toggle-select').textContent = 'Done';
  document.querySelectorAll('[data-check]').forEach((el) => el.classList.remove('hidden'));
  document.querySelectorAll('[data-check]').forEach((el) => el.classList.add('flex'));
  updateSelectionBar();
}

function exitSelectionMode() {
  selectionMode = false;
  selectedIds.clear();
  $('selection-bar').classList.add('hidden');
  $('btn-toggle-select').textContent = 'Select';
  renderMasonry();
}

function toggleSelectPhoto(photoId, cardEl) {
  if (selectedIds.has(photoId)) selectedIds.delete(photoId);
  else selectedIds.add(photoId);

  const isSel = selectedIds.has(photoId);
  if (cardEl) {
    cardEl.classList.toggle('is-selected', isSel);
    const check = cardEl.querySelector('[data-check]');
    if (check) {
      check.className = `flex absolute top-2.5 left-2.5 w-6 h-6 rounded-full items-center justify-center text-xs font-bold border transition-colors z-10 ${
        isSel
          ? 'bg-[#d4af6a] text-[#0b0b0d] border-[#d4af6a]'
          : 'bg-black/55 text-transparent border-white/50'
      }`;
    }
  }
  updateSelectionBar();
}

function updateSelectionBar() {
  const count = selectedIds.size;
  $('selection-count').textContent = `${count} selected`;
  $('btn-download-selected').disabled = count === 0;
  const allVisibleSelected = displayedPhotos.length > 0 && displayedPhotos.every((p) => selectedIds.has(p.id));
  $('btn-select-all').textContent = allVisibleSelected ? 'Deselect all' : 'Select all';
}

$('btn-toggle-select').addEventListener('click', () => {
  if (selectionMode) exitSelectionMode();
  else enterSelectionMode();
});

$('btn-cancel-select').addEventListener('click', exitSelectionMode);

$('btn-select-all').addEventListener('click', () => {
  const allSelected = displayedPhotos.every((p) => selectedIds.has(p.id));
  if (allSelected) {
    displayedPhotos.forEach((p) => selectedIds.delete(p.id));
  } else {
    displayedPhotos.forEach((p) => selectedIds.add(p.id));
  }
  renderMasonry();
  updateSelectionBar();
});

// ============================================================
// ORIGINAL FILE DOWNLOAD & BATCH ZIP / ONE-BY-ONE
// ============================================================
async function downloadOriginalPhoto(photo) {
  if (!folderMeta?.allow_downloads) return;
  const url = getPublicUrl(photo.original_path);
  try {
    showToast(`Downloading ${photo.original_filename}…`);
    const res = await fetch(url);
    if (!res.ok) throw new Error('Download failed');
    const blob = await res.blob();
    triggerBlobDownload(blob, photo.original_filename);
  } catch {
    // Fallback direct open
    const a = document.createElement('a');
    a.href = url;
    a.download = photo.original_filename;
    a.target = '_blank';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
}

function triggerBlobDownload(blob, filename) {
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename || 'photo.jpg';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
}

function openBatchModal(photos, title) {
  if (!photos.length) return;
  pendingBatchPhotos = photos;
  batchCancelled = false;

  const totalBytes = photos.reduce((acc, p) => acc + (Number(p.size_bytes) || 0), 0);
  $('zip-modal-title').textContent = title;
  $('zip-modal-desc').textContent =
    `${photos.length} original ${photos.length === 1 ? 'photo' : 'photos'} (${formatBytes(totalBytes)} total).`;

  const isLargeForPhone = totalBytes > 120 * 1024 * 1024 || photos.length > 40;
  $('zip-warning-box').classList.toggle('hidden', !isLargeForPhone);
  $('zip-progress-wrap').classList.add('hidden');
  $('zip-progress-bar').style.width = '0%';
  $('zip-start-btn').disabled = false;
  $('zip-onebyone-btn').disabled = false;
  $('zip-modal').classList.remove('hidden');
}

$('btn-download-selected').addEventListener('click', () => {
  const list = displayedPhotos.filter((p) => selectedIds.has(p.id));
  openBatchModal(list, 'Download Selected');
});

$('btn-download-all').addEventListener('click', () => {
  openBatchModal(displayedPhotos, 'Download All Photos');
});

$('zip-cancel-btn').addEventListener('click', () => {
  batchCancelled = true;
  $('zip-modal').classList.add('hidden');
});

// Batch ZIP (chunked fetching of 4 at a time + STORE mode for fast mobile memory)
$('zip-start-btn').addEventListener('click', async () => {
  if (typeof window.JSZip === 'undefined') {
    showToast('ZIP library still loading — try again in a second.', 'error');
    return;
  }
  const photos = [...pendingBatchPhotos];
  batchCancelled = false;
  $('zip-start-btn').disabled = true;
  $('zip-onebyone-btn').disabled = true;
  $('zip-progress-wrap').classList.remove('hidden');

  try {
    const zip = new window.JSZip();
    const usedNames = new Set();
    let completed = 0;

    // Fetch in small chunks of 4 to avoid mobile RAM spikes
    const CHUNK_SIZE = 4;
    for (let i = 0; i < photos.length; i += CHUNK_SIZE) {
      if (batchCancelled) return;
      const chunk = photos.slice(i, i + CHUNK_SIZE);
      await Promise.all(
        chunk.map(async (p) => {
          const res = await fetch(getPublicUrl(p.original_path));
          if (!res.ok) throw new Error(`Failed to fetch ${p.original_filename}`);
          const buf = await res.arrayBuffer();

          // Deduplicate filenames inside the ZIP
          let name = p.original_filename || `${p.id}.jpg`;
          if (usedNames.has(name)) {
            const dot = name.lastIndexOf('.');
            const stem = dot > 0 ? name.slice(0, dot) : name;
            const ext = dot > 0 ? name.slice(dot) : '';
            let n = 2;
            while (usedNames.has(`${stem}_${n}${ext}`)) n++;
            name = `${stem}_${n}${ext}`;
          }
          usedNames.add(name);
          zip.file(name, buf, { compression: 'STORE' });

          completed++;
          const pct = Math.round((completed / photos.length) * 80);
          $('zip-progress-bar').style.width = `${pct}%`;
          $('zip-progress-text').textContent = `Fetching originals ${completed}/${photos.length}…`;
        })
      );
    }

    if (batchCancelled) return;
    $('zip-progress-text').textContent = 'Packaging ZIP file…';

    const zipBlob = await zip.generateAsync(
      { type: 'blob', compression: 'STORE' },
      (meta) => {
        const pct = 80 + Math.round(meta.percent * 0.2);
        $('zip-progress-bar').style.width = `${pct}%`;
      }
    );

    if (batchCancelled) return;
    const safeName = (folderMeta?.name || 'gallery').replace(/[^a-z0-9-_ ]/gi, '').trim() || 'gallery';
    triggerBlobDownload(zipBlob, `${safeName}_originals.zip`);
    $('zip-modal').classList.add('hidden');
    showToast('ZIP download started!', 'success');
    if (selectionMode) exitSelectionMode();
  } catch (err) {
    showToast(err.message || 'ZIP failed — try Download One by One.', 'error');
    $('zip-start-btn').disabled = false;
    $('zip-onebyone-btn').disabled = false;
  }
});

// One-by-one fallback (safest for huge original sets on Android)
$('zip-onebyone-btn').addEventListener('click', async () => {
  const photos = [...pendingBatchPhotos];
  batchCancelled = false;
  $('zip-start-btn').disabled = true;
  $('zip-onebyone-btn').disabled = true;
  $('zip-progress-wrap').classList.remove('hidden');

  for (let i = 0; i < photos.length; i++) {
    if (batchCancelled) return;
    const p = photos[i];
    $('zip-progress-text').textContent = `Downloading ${i + 1}/${photos.length}: ${p.original_filename}`;
    $('zip-progress-bar').style.width = `${Math.round(((i + 1) / photos.length) * 100)}%`;
    try {
      const res = await fetch(getPublicUrl(p.original_path));
      const blob = await res.blob();
      triggerBlobDownload(blob, p.original_filename);
    } catch {
      // continue to next file
    }
    await new Promise((r) => setTimeout(r, 650));
  }

  $('zip-modal').classList.add('hidden');
  showToast('Downloads finished!', 'success');
  if (selectionMode) exitSelectionMode();
});

// ============================================================
// LIGHTBOX (FULL ORIGINAL, SWIPE, PINCH-ZOOM, DOUBLE-TAP, KEYBOARD)
// ============================================================
function openLightbox(index) {
  lbIndex = Math.max(0, Math.min(index, displayedPhotos.length - 1));
  $('lightbox').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  showLightboxPhoto();
}

function closeLightbox() {
  $('lightbox').classList.add('hidden');
  document.body.style.overflow = '';
  resetLightboxTransform();
}

function resetLightboxTransform() {
  lbScale = 1;
  lbTx = 0;
  lbTy = 0;
  applyLightboxTransform();
  $('lb-zoom-reset').classList.add('hidden');
}

function applyLightboxTransform() {
  $('lb-img').style.transform = `translate3d(${lbTx}px, ${lbTy}px, 0) scale(${lbScale})`;
  $('lb-zoom-reset').classList.toggle('hidden', lbScale <= 1.05);
}

function showLightboxPhoto() {
  const photo = displayedPhotos[lbIndex];
  if (!photo) return;
  resetLightboxTransform();

  $('lb-counter').textContent = `${lbIndex + 1} / ${displayedPhotos.length}`;
  $('lb-filename').textContent = `${photo.original_filename} · ${formatBytes(photo.size_bytes)}`;

  const img = $('lb-img');
  const loader = $('lb-loader');
  loader.classList.remove('hidden');

  // Show fast thumbnail first, then swap seamlessly to full original
  img.src = getPublicUrl(photo.thumb_path);
  const fullUrl = getPublicUrl(photo.original_path);
  const pre = new Image();
  pre.onload = () => {
    if (displayedPhotos[lbIndex]?.id === photo.id) {
      img.src = fullUrl;
      loader.classList.add('hidden');
    }
  };
  pre.onerror = () => loader.classList.add('hidden');
  pre.src = fullUrl;
}

function stepLightbox(delta) {
  if (!displayedPhotos.length) return;
  lbIndex = (lbIndex + delta + displayedPhotos.length) % displayedPhotos.length;
  showLightboxPhoto();
}

$('lb-close-btn').addEventListener('click', closeLightbox);
$('lb-prev-btn').addEventListener('click', () => stepLightbox(-1));
$('lb-next-btn').addEventListener('click', () => stepLightbox(1));
$('lb-zoom-reset').addEventListener('click', resetLightboxTransform);
$('lb-download-btn').addEventListener('click', () => {
  const photo = displayedPhotos[lbIndex];
  if (photo) downloadOriginalPhoto(photo);
});

document.addEventListener('keydown', (e) => {
  if ($('lightbox').classList.contains('hidden')) return;
  if (e.key === 'Escape') closeLightbox();
  else if (e.key === 'ArrowLeft') stepLightbox(-1);
  else if (e.key === 'ArrowRight') stepLightbox(1);
});

// Touch gestures: pinch-zoom, pan when zoomed, swipe to navigate, double-tap zoom
const lbStage = $('lb-stage');
let touchMode = 'none';
let swipeStartX = 0;
let panStartX = 0;
let panStartY = 0;
let pinchStartDist = 0;
let pinchStartScale = 1;
let lastTapTime = 0;

lbStage.addEventListener('touchstart', (e) => {
  if (e.touches.length === 2) {
    touchMode = 'pinch';
    pinchStartDist = Math.hypot(
      e.touches[0].clientX - e.touches[1].clientX,
      e.touches[0].clientY - e.touches[1].clientY
    );
    pinchStartScale = lbScale;
  } else if (e.touches.length === 1) {
    const now = Date.now();
    if (now - lastTapTime < 280) {
      // Double-tap zoom toggle
      if (lbScale > 1.1) resetLightboxTransform();
      else {
        lbScale = 2.4;
        lbTx = 0;
        lbTy = 0;
        applyLightboxTransform();
      }
      lastTapTime = 0;
      return;
    }
    lastTapTime = now;

    if (lbScale > 1.05) {
      touchMode = 'pan';
      panStartX = e.touches[0].clientX - lbTx;
      panStartY = e.touches[0].clientY - lbTy;
    } else {
      touchMode = 'swipe';
      swipeStartX = e.touches[0].clientX;
    }
  }
}, { passive: true });

lbStage.addEventListener('touchmove', (e) => {
  if (touchMode === 'pinch' && e.touches.length === 2) {
    e.preventDefault();
    const dist = Math.hypot(
      e.touches[0].clientX - e.touches[1].clientX,
      e.touches[0].clientY - e.touches[1].clientY
    );
    lbScale = Math.max(1, Math.min(4.5, pinchStartScale * (dist / (pinchStartDist || 1))));
    if (lbScale <= 1.02) {
      lbTx = 0;
      lbTy = 0;
    }
    applyLightboxTransform();
  } else if (touchMode === 'pan' && e.touches.length === 1) {
    e.preventDefault();
    lbTx = e.touches[0].clientX - panStartX;
    lbTy = e.touches[0].clientY - panStartY;
    applyLightboxTransform();
  }
}, { passive: false });

lbStage.addEventListener('touchend', (e) => {
  if (touchMode === 'swipe' && e.changedTouches.length === 1) {
    const dx = e.changedTouches[0].clientX - swipeStartX;
    if (Math.abs(dx) > 55) {
      stepLightbox(dx < 0 ? 1 : -1);
    }
  }
  if (e.touches.length === 0) touchMode = 'none';
});

// ============================================================
// "FIND MY PHOTOS" — ON-DEVICE SELFIE FACE SEARCH
// ============================================================
$('btn-find-me').addEventListener('click', () => {
  selfieFile = null;
  $('face-preview-wrap').classList.add('hidden');
  $('face-scan-status').textContent = '';
  $('face-scan-progress').style.width = '0%';
  $('face-scan-btn').disabled = true;
  $('face-modal').classList.remove('hidden');
});

$('face-modal-close').addEventListener('click', () => {
  $('face-modal').classList.add('hidden');
});

function handleSelfieChosen(file) {
  if (!file) return;
  selfieFile = file;
  const previewUrl = URL.createObjectURL(file);
  $('face-preview-img').src = previewUrl;
  $('face-preview-wrap').classList.remove('hidden');
  $('face-scan-status').textContent = 'Ready to scan';
  $('face-scan-btn').disabled = false;
}

$('face-camera-input').addEventListener('change', (e) => {
  handleSelfieChosen(e.target.files?.[0]);
  e.target.value = '';
});

$('face-upload-input').addEventListener('change', (e) => {
  handleSelfieChosen(e.target.files?.[0]);
  e.target.value = '';
});

$('face-scan-btn').addEventListener('click', async () => {
  if (!selfieFile) return;
  const btn = $('face-scan-btn');
  btn.disabled = true;

  try {
    // 1. Extract selfie descriptor 100% locally on guest's device
    const selfieDesc = await extractSelfieDescriptor(selfieFile, (pct, msg) => {
      $('face-scan-progress').style.width = `${Math.round(pct * 0.75)}%`;
      $('face-scan-status').textContent = msg;
    });

    // 2. Fetch descriptors for THIS folder ONLY via token-checked RPC
    $('face-scan-progress').style.width = '85%';
    $('face-scan-status').textContent = 'Matching against this gallery…';

    const { data, error } = await supabase.rpc('get_folder_descriptors', {
      p_token: shareToken,
      p_password: unlockedPassword
    });
    if (error || data?.status !== 'ok') {
      throw new Error('Could not load face index for this gallery.');
    }

    const rows = data.descriptors || [];
    if (!rows.length) {
      throw new Error('No faces have been indexed in this folder yet.');
    }

    // 3. Compute minimum Euclidean distance per photo
    const distMap = new Map();
    for (const row of rows) {
      const d = euclideanDistance(selfieDesc, row.descriptor);
      const prev = distMap.get(row.photo_id);
      if (prev === undefined || d < prev) {
        distMap.set(row.photo_id, d);
      }
    }

    faceDistanceMap = distMap;
    $('face-scan-progress').style.width = '100%';
    $('face-modal').classList.add('hidden');
    $('face-filter-bar').classList.remove('hidden');

    applyFaceThresholdFilter();
    showToast('Face scan complete! Adjust the slider to fine-tune.', 'success');
  } catch (err) {
    $('face-scan-status').textContent = err.message || 'Face scan failed.';
    btn.disabled = false;
  }
});

function applyFaceThresholdFilter() {
  if (!faceDistanceMap) return;
  const threshold = parseFloat($('face-threshold-slider').value);
  $('face-threshold-value').textContent = threshold.toFixed(2);

  displayedPhotos = allPhotos
    .filter((p) => {
      const d = faceDistanceMap.get(p.id);
      return d !== undefined && d <= threshold;
    })
    .sort((a, b) => (faceDistanceMap.get(a.id) ?? 1) - (faceDistanceMap.get(b.id) ?? 1));

  $('face-match-count').textContent =
    `${displayedPhotos.length} matching ${displayedPhotos.length === 1 ? 'photo' : 'photos'} found`;

  renderMasonry();
  if (selectionMode) updateSelectionBar();
}

$('face-threshold-slider').addEventListener('input', applyFaceThresholdFilter);

$('btn-clear-face-filter').addEventListener('click', () => {
  faceDistanceMap = null;
  displayedPhotos = [...allPhotos];
  $('face-filter-bar').classList.add('hidden');
  renderMasonry();
  if (selectionMode) updateSelectionBar();
});

// Start!
loadGallery();
