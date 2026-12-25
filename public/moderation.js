const $ = (id) => document.getElementById(id);
let token = sessionStorage.getItem('moderation') || '';

const call = (url, method = 'GET') => fetch(url, { method, headers: { Authorization: 'Bearer ' + token } });
const el = (tag, props = {}, ...children) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...children);
  return n;
};

async function load() {
  const res = await call('/api/admin/queue');
  if (!res.ok) {
    sessionStorage.removeItem('moderation');
    $('login').hidden = false;
    $('status').textContent = (await res.json()).error;
    return;
  }
  sessionStorage.setItem('moderation', token);
  $('login').hidden = true;
  $('queue').replaceChildren(...(await res.json()).map(card));
  count();
}

function count() {
  const n = $('queue').children.length;
  $('status').textContent = n ? `${n} à vérifier` : 'Rien à vérifier, tout est à jour.';
}

function card(s) {
  const img = el('img', { alt: 'Photo à vérifier' });
  call(`/photos/${s.id}.jpg`).then((r) => r.blob()).then((b) => {
    img.onload = () => URL.revokeObjectURL(img.src);
    img.src = URL.createObjectURL(b);
  });
  const act = (action, label, className) => el('button', {
    className, textContent: label,
    onclick: async () => {
      if (action === 'remove' && !confirm('Supprimer définitivement cette photo ?')) return;
      const res = await call(`/api/admin/${s.id}/${action}`, 'POST');
      if (!res.ok && res.status !== 404) return ($('status').textContent = 'Action impossible, réessaie.');
      box.remove();
      count();
    },
  });
  const box = el('article', {}, img);
  if (s.reports) box.append(el('p', { className: 'flag', textContent: `Signalé ${s.reports} fois` }));
  if (s.note) box.append(el('p', { textContent: s.note }));
  box.append(
    el('p', { className: 'meta' }, `${s.type}, ${s.day}, `, el('a', {
      href: `https://www.openstreetmap.org/?mlat=${s.lat}&mlon=${s.lng}#map=18/${s.lat}/${s.lng}`,
      target: '_blank', rel: 'noreferrer', textContent: 'voir le lieu',
    })),
    el('div', { className: 'row', style: 'margin-top:12px' },
      act('approve', s.reports ? 'Garder' : 'Publier', 'white'), act('remove', 'Supprimer', 'plain')));
  return box;
}

$('login').onsubmit = (ev) => {
  ev.preventDefault();
  token = $('password').value.trim();
  $('password').value = '';
  load();
};
if (token) load();
