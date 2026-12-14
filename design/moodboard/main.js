import './style.css';
import studies from './studies.json';
import { assetUrl } from '../../src/app/deploy';

/** A study's `public/moodboard` image under the build's base path. */
const imageUrl = study => assetUrl(import.meta.env.BASE_URL, study.image);

const KEY = 'dots-visual-studies-v1';
const ids = new Set(studies.map(s => s.id));
const latestRound = Math.max(...studies.map(s => s.round || 1));
let state = { selected: [], notes: {}, direction: '' };
try {
  const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
  if (saved && typeof saved === 'object') {
    state.selected = Array.isArray(saved.selected) ? [...new Set(saved.selected.filter(id => ids.has(id)))] : [];
    state.notes = Object.fromEntries(Object.entries(saved.notes || {}).filter(([id, note]) => ids.has(id) && typeof note === 'string'));
    state.direction = typeof saved.direction === 'string' ? saved.direction : '';
  }
} catch { /* A corrupt or unavailable store should not prevent selection. */ }
let category = 'New studies';
let boardOnly = false;
let previewId = null;
const $ = id => document.getElementById(id);
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); $('save-status').textContent = 'Saved in this browser. Export to share.'; }
  catch { $('save-status').textContent = 'Browser storage unavailable. Export to keep your choices.'; }
}
function toggle(id) {
  state.selected = state.selected.includes(id) ? state.selected.filter(x => x !== id) : [...state.selected, id];
  save(); render(); updatePreviewPin();
}
function updatePreviewPin() {
  const pinned = state.selected.includes(previewId);
  $('preview-pin').textContent = pinned ? '✓ Pinned to board' : '+ Pin to board';
  $('preview-pin').setAttribute('aria-pressed', String(pinned));
}
function preview(study) {
  previewId = study.id;
  $('preview-image').src = imageUrl(study);
  $('preview-image').alt = study.description;
  $('preview-title').textContent = study.title;
  $('preview-medium').textContent = `${study.category} · ${study.medium}`;
  updatePreviewPin();
  $('preview').showModal();
}
for (const name of ['New studies', 'All studies', ...new Set(studies.map(s => s.category)), 'Archived studies']) {
  const button = document.createElement('button'); button.textContent = name;
  button.addEventListener('click', () => { category = name; render(); });
  $('filters').append(button);
}
function render() {
  for (const button of $('filters').children) button.setAttribute('aria-pressed', String(button.textContent === category));
  $('board-toggle').setAttribute('aria-pressed', String(boardOnly));
  $('count').textContent = String(state.selected.length);
  const visible = studies.filter(s => {
    if (boardOnly) return state.selected.includes(s.id) && (category === 'All studies' || s.category === category);
    if (category === 'Archived studies') return s.archived === true;
    return !s.archived && (category === 'All studies' || (category === 'New studies' ? s.round === latestRound : s.category === category));
  });
  $('gallery').replaceChildren();
  $('empty').hidden = visible.length > 0;
  for (const study of visible) {
    const pinned = state.selected.includes(study.id);
    const card = document.createElement('article'); card.className = `card${pinned ? ' pinned' : ''}`;
    // Only static, repository-authored fields enter this template. User notes use .value.
    card.innerHTML = `<button class="image-button" aria-label="Enlarge ${study.title}"><img src="${imageUrl(study)}" alt="${study.description}" loading="lazy"><span class="zoom">↗ INSPECT</span></button><div class="card-head"><div><h2>${study.title}</h2><p class="meta">${study.id.slice(0,2)} / ${study.medium}</p></div><button class="pin" aria-pressed="${pinned}" aria-label="${pinned ? 'Unpin' : 'Pin'} ${study.title}">${pinned ? '✓ Pinned' : '+ Pin'}</button></div><label for="note-${study.id}">What works / what to change</label><textarea id="note-${study.id}" rows="2" placeholder="Keep the linework, simplify the silhouettes…"></textarea>`;
    card.querySelector('.image-button').addEventListener('click', () => preview(study));
    card.querySelector('.pin').addEventListener('click', () => {
      toggle(study.id);
      const replacement = document.getElementById(`note-${study.id}`)?.closest('.card')?.querySelector('.pin');
      (replacement || $('board-toggle')).focus();
    });
    const note = card.querySelector('textarea'); note.value = state.notes[study.id] || '';
    note.addEventListener('input', () => { state.notes[study.id] = note.value; save(); });
    $('gallery').append(card);
  }
  $('selection-list').replaceChildren();
  for (const id of state.selected) {
    const study = studies.find(s => s.id === id);
    const button = document.createElement('button');
    button.innerHTML = `<span>${id.slice(0,2)}</span>${study.title} ↗`;
    button.addEventListener('click', () => preview(study));
    $('selection-list').append(button);
  }
}
$('board-toggle').addEventListener('click', () => { boardOnly = !boardOnly; if (boardOnly) category = 'All studies'; render(); });
$('shallow-reference').addEventListener('click', () => preview(studies.find(s => s.id === '14-map-shallow')));
$('baseline').addEventListener('click', () => preview(studies.find(s => s.id === '06-hud-blueprint')));
$('direction').value = state.direction;
$('direction').addEventListener('input', () => { state.direction = $('direction').value; save(); });
$('close-preview').addEventListener('click', () => $('preview').close());
$('preview-pin').addEventListener('click', () => toggle(previewId));
$('preview').addEventListener('click', event => { if (event.target === $('preview')) { const r = $('preview').getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) $('preview').close(); } });
$('export').addEventListener('click', () => {
  const chosen = studies.filter(s => state.selected.includes(s.id));
  const content = ['# DOTS — Visual direction', '', state.direction || '(No overall direction added yet.)', '', `## Selected studies (${chosen.length})`, '', ...chosen.flatMap(s => [`### ${s.id} — ${s.title}`, `Medium: ${s.medium}`, `Artwork: public${s.image}`, `Notes: ${state.notes[s.id] || '(No notes)'}`, '']), '## Other study notes', '', ...studies.filter(s => !state.selected.includes(s.id) && state.notes[s.id]?.trim()).flatMap(s => [`### ${s.id} — ${s.title}`, state.notes[s.id], ''])].join('\n');
  const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown' }));
  const link = document.createElement('a'); link.href = url; link.download = 'dots-visual-direction.md'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $('save-status').textContent = 'Brief exported. Artwork stays in public/moodboard.';
});
render();
