// ============================================================
// EDIT THESE TWO VALUES WITH YOUR SUPABASE PROJECT DETAILS
// (Never put your service_role key here — ONLY the anon key!)
// ============================================================
export const SUPABASE_URL = 'https://kgbosaicjzrsfhptlwey.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_igvHlGMsZkOxLSdp3hp5Ew_hrFtv2GV';

// Branding (customize freely)
export const BRAND_NAME = 'Prem';
export const BRAND_TAGLINE = 'Timeless Wedding & Event Galleries';

// Storage & Face Recognition Constants
export const STORAGE_BUCKET = 'gallery';
export const FACE_MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.14/model';

// Helper to build permanent public Storage URLs from UUID paths
export function getPublicUrl(path) {
  if (!path) return '';
  const base = SUPABASE_URL.replace(/\/$/, '');
  return `${base}/storage/v1/object/public/${STORAGE_BUCKET}/${path}`;
}

// Escape HTML to prevent XSS on all user-supplied strings
export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Human-readable byte formatter
export function formatBytes(bytes = 0) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

// Toast notification helper
export function showToast(message, type = 'info') {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'fixed bottom-5 left-1/2 -translate-x-1/2 z-[120] flex flex-col gap-2 w-[92vw] max-w-sm pointer-events-none';
    document.body.appendChild(container);
  }
  const el = document.createElement('div');
  const accent =
    type === 'error'
      ? 'border-red-500/40 text-red-200'
      : type === 'success'
      ? 'border-[#d4af6a]/50 text-[#f3deb3]'
      : 'border-white/15 text-zinc-100';
  el.className = `toast-enter pointer-events-auto glass-card px-4 py-3 rounded-xl border ${accent} text-sm shadow-2xl flex items-center justify-between gap-3`;
  el.innerHTML = `<span>${escapeHtml(message)}</span>`;
  container.appendChild(el);
  setTimeout(() => {
    el.classList.add('toast-leave');
    setTimeout(() => el.remove(), 260);
  }, 3400);
}

// Register PWA service worker
export function registerPWA() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}
