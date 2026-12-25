import { readGps } from './exif.js';

const $ = (id) => document.getElementById(id);
const LABEL = { tag: 'Tag', autocollant: 'Autocollant', pochoir: 'Pochoir', affiche: 'Affiche', autre: 'Autre' };

let mine = {}; // id -> clé de suppression, gardée seulement dans ce navigateur
try { mine = JSON.parse(localStorage.getItem('mine')) || {}; } catch { /* stockage indisponible */ }
const saveMine = () => { try { localStorage.setItem('mine', JSON.stringify(mine)); } catch { /* idem */ } };

function toast(text) {
  // Une boîte modale recouvre le reste de la page : le message doit être dedans.
  (document.querySelector('dialog[open]') || document.body).append($('toast'));
  $('toast').textContent = text;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => ($('toast').textContent = ''), 4500);
}

async function api(url, body) {
  let res;
  try {
    res = await fetch(url, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch { throw new Error('Pas de connexion. Réessaie quand tu auras du réseau.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Le serveur ne répond pas correctement.');
  return data;
}

function position() {
  return new Promise((ok, fail) => {
    if (!navigator.geolocation) return fail(new Error('Géolocalisation indisponible.'));
    navigator.geolocation.getCurrentPosition(
      (p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => fail(new Error('Position introuvable ou refusée.')),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
  });
}

for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();
$('openAbout').onclick = () => $('about').showModal();

// ---------- Carte ----------
const tiles = () => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
});
const map = L.map('map', { worldCopyJump: true, minZoom: 2 }).setView([30, 8], innerWidth < 700 ? 2 : 3);
tiles().addTo(map);
const layer = L.layerGroup().addTo(map);
let spots = [];

const avg = (list, k) => list.reduce((n, s) => n + s[k], 0) / list.length;

function visible() {
  const t = $('filter').value;
  return t ? spots.filter((s) => s.type === t) : spots;
}

// Regroupe les points proches à l'écran.
function draw() {
  layer.clearLayers();
  const zoom = map.getZoom();
  const cells = new Map();
  for (const s of visible()) {
    const p = map.project([s.lat, s.lng], zoom);
    const key = Math.floor(p.x / 70) + ':' + Math.floor(p.y / 50);
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(s);
  }
  const bounds = map.getBounds().pad(0.3);
  for (const group of cells.values()) {
    const at = [avg(group, 'lat'), avg(group, 'lng')];
    if (!bounds.contains(at)) continue;
    const one = group.length === 1;
    const icon = L.divIcon({
      className: one ? 'pin' + (parseInt(group[0].id[0], 16) % 2 ? ' odd' : '') : 'group',
      html: `<span>${one ? 'ACAB' : group.length}</span>`, iconSize: [0, 0],
    });
    const title = one ? LABEL[group[0].type] : group.length + ' ACAB';
    L.marker(at, { icon, title, alt: title }).addTo(layer).on('click', () => {
      if (one || zoom >= 18) show(group);
      else map.fitBounds(L.latLngBounds(group.map((s) => [s.lat, s.lng])), { maxZoom: 18, padding: [70, 70] });
    });
  }
}

async function load() {
  try {
    spots = await api('/api/spots');
    refresh();
  } catch (e) { $('count').textContent = e.message; }
}
function refresh() {
  const n = visible().length;
  $('count').textContent = n + (n > 1 ? ' trouvailles' : ' trouvaille');
  $('empty').hidden = spots.length > 0;
  draw();
}
map.on('moveend', draw);
$('filter').onchange = refresh;
$('locate').onclick = async () => {
  try { map.setView(await position(), 15); } catch (e) { toast(e.message); }
};

// ---------- Fiches ----------
function el(tag, props = {}, ...children) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...children);
  return n;
}
function show(group) {
  $('viewTitle').textContent = group.length > 1 ? group.length + ' ACAB ici' : LABEL[group[0].type];
  $('cards').replaceChildren(...group.map((s) => {
    const day = new Date(s.day + 'T12:00').toLocaleDateString('fr', { day: 'numeric', month: 'long', year: 'numeric' });
    const card = el('article', {},
      el('img', { src: `/photos/${s.id}.jpg`, alt: `${LABEL[s.type]} ACAB`, loading: 'lazy' }));
    if (s.note) card.append(el('p', { textContent: s.note }));
    card.append(el('p', { className: 'meta', textContent: `${LABEL[s.type]}, ajouté le ${day}` }));
    const row = el('div', { className: 'row' });
    if (mine[s.id]) {
      row.append(el('button', {
        className: 'plain', textContent: 'Supprimer mon ajout',
        onclick: async () => {
          if (!confirm('Supprimer définitivement cette photo de la carte ?')) return;
          try { await removeMine(s.id); $('view').close(); toast('Ajout supprimé.'); load(); } catch (e) { toast(e.message); }
        },
      }));
    } else {
      row.append(el('button', {
        className: 'plain', textContent: 'Signaler un problème',
        onclick: async (ev) => {
          const b = ev.currentTarget;
          b.disabled = true;
          try { await api(`/api/spots/${s.id}/report`, {}); b.textContent = 'Signalé, merci'; }
          catch (e) { b.textContent = e.message; b.disabled = false; }
        },
      }));
    }
    card.append(row);
    return card;
  }));
  $('view').showModal();
}
async function removeMine(id) {
  await api(`/api/spots/${id}/delete`, { key: mine[id] });
  delete mine[id];
  saveMine();
}

// ---------- Ajout ----------
const canvas = $('photo');
const ctx = canvas.getContext('2d');
let original = null, pickMap = null, located = false, masking = false, lastId = null, draft = 0;

$('openAdd').onclick = () => {
  if (!$('done').hidden) resetForm();
  $('add').showModal();
};

function resetForm() {
  draft++;
  $('form').reset();
  original = null;
  located = false;
  setMasking(false);
  $('unmask').hidden = true;
  $('error').textContent = '';
  $('form').hidden = $('pick').hidden = false;
  $('details').hidden = $('done').hidden = true;
}

// Le sélecteur de photos d'Android retire souvent le GPS, le sélecteur de fichiers beaucoup moins.
$('fileLabel').hidden = $('fileHelp').hidden = !/Android/i.test(navigator.userAgent);

$('camera').onchange = $('gallery').onchange = $('file').onchange = async (ev) => {
  const fresh = ev.target.id === 'camera';
  const file = ev.target.files[0];
  if (!file) return;
  let image, gps;
  try {
    gps = readGps(await file.arrayBuffer());
    image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return toast('Cette photo ne peut pas être lue. Essaie avec un JPEG ou un PNG.');
  } finally { ev.target.value = ''; }
  const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  original = image;
  redraw();
  $('pick').hidden = true;
  $('details').hidden = false;
  $('add').scrollTop = 0;
  setupPicker(gps, fresh);
};
function redraw() {
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(original, 0, 0, canvas.width, canvas.height);
}
$('retake').onclick = resetForm;

// Masquage : remplace la zone touchée par quelques gros pixels.
function setMasking(on) {
  masking = on;
  canvas.classList.toggle('masking', on);
  $('mask').setAttribute('aria-pressed', on);
  $('maskHelp').hidden = !on;
}
$('mask').onclick = () => setMasking(!masking);
$('unmask').onclick = () => { redraw(); $('unmask').hidden = true; };
const tiny = Object.assign(document.createElement('canvas'), { width: 3, height: 3 });
function blot(ev) {
  if (!masking || !ev.buttons) return;
  const r = canvas.getBoundingClientRect();
  const size = Math.round(Math.max(canvas.width, canvas.height) / 11);
  const x = Math.round((ev.clientX - r.left) * canvas.width / r.width - size / 2);
  const y = Math.round((ev.clientY - r.top) * canvas.height / r.height - size / 2);
  const t = tiny.getContext('2d');
  t.fillStyle = '#888';
  t.fillRect(0, 0, 3, 3);
  t.drawImage(canvas, x, y, size, size, 0, 0, 3, 3);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tiny, x, y, size, size);
  ctx.imageSmoothingEnabled = true;
  $('unmask').hidden = false;
}
canvas.onpointerdown = canvas.onpointermove = blot;

// Position : GPS de la photo, sinon téléphone si elle vient d'être prise, sinon à la main.
function setupPicker(gps, fresh) {
  if (!pickMap) {
    pickMap = L.map('pickMap', { worldCopyJump: true });
    tiles().addTo(pickMap);
    pickMap.on('dragend', () => { if (pickMap.getZoom() >= 13) placed('Emplacement choisi sur la carte.'); else zoomMore(); });
    pickMap.on('zoomend', () => { if (!located) zoomMore(); });
  }
  pickMap.invalidateSize();
  pickMap.setView(map.getCenter(), map.getZoom(), { animate: false });
  if (gps) {
    pickMap.setView(gps, 17, { animate: false });
    placed('Position trouvée dans la photo. Déplace la carte pour corriger.');
  } else if (fresh) locateMe();
  else {
    zoomMore();
    $('where').textContent = 'Pas de position dans cette photo. ' + $('where').textContent;
  }
}
function placed(text) { located = true; $('where').textContent = text; $('error').textContent = ''; }
function zoomMore() {
  located = false;
  $('where').textContent = pickMap.getZoom() >= 13
    ? 'Déplace la carte pour amener la pointe sur le bon mur.'
    : 'Zoome jusqu\'à la rue, puis place la pointe sur le bon mur.';
}
async function locateMe() {
  const current = draft;
  located = false;
  $('where').textContent = 'Recherche de ta position…';
  try {
    const p = await position();
    if (current !== draft || located) return; // photo changée ou lieu déjà choisi à la main
    pickMap.setView(p, 17, { animate: false });
    placed('Ta position actuelle. Déplace la carte pour corriger.');
  } catch {
    if (current !== draft || located) return;
    zoomMore();
    $('where').textContent = 'Position indisponible. ' + $('where').textContent;
  }
}
$('here').onclick = locateMe;

$('form').onsubmit = async (ev) => {
  ev.preventDefault();
  if (!original) return;
  $('error').textContent = '';
  if (!located) {
    $('error').textContent = 'Il manque le lieu : zoome et déplace la petite carte jusqu\'au bon mur.';
    return;
  }
  const button = $('submit');
  button.disabled = true;
  button.textContent = 'Envoi…';
  try {
    const { lat, lng } = pickMap.getCenter().wrap();
    const { id, deleteKey } = await api('/api/spots', {
      lat, lng, note: $('note').value,
      type: new FormData($('form')).get('type'),
      photo: canvas.toDataURL('image/jpeg', 0.82).split(',')[1],
    });
    mine[id] = deleteKey;
    saveMine();
    lastId = id;
    $('form').hidden = true;
    $('done').hidden = false;
    $('add').scrollTop = 0;
  } catch (e) {
    $('error').textContent = e.message;
  } finally {
    button.disabled = false;
    button.textContent = 'Envoyer';
  }
};
$('undo').onclick = async () => {
  try { await removeMine(lastId); $('add').close(); toast('Envoi annulé, photo supprimée.'); }
  catch (e) { toast(e.message); }
};

load();
