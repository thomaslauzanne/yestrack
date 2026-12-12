const F = YTFormat;
const $ = (s) => document.querySelector(s);
const DEFAULTS = { intervalHours: 6, notifyDrops: true, period: 'all', serverUrl: 'https://thomaslauzanne.github.io/yestrack/' };

const send = (msg) =>
  new Promise((resolve, reject) =>
    chrome.runtime.sendMessage(msg, (r) => (r && r.ok ? resolve(r.result) : reject(new Error((r && r.error) || 'Erreur'))))
  );

let all = {};

async function load() {
  all = await chrome.storage.local.get(null);
  const s = { ...DEFAULTS, ...(all.settings || {}) };
  $('#interval').value = String(s.intervalHours);
  $('#notify').checked = s.notifyDrops;
  if (document.activeElement !== $('#serverUrl')) $('#serverUrl').value = s.serverUrl || '';
  $('#explorer').href = s.serverUrl || '#';
  $('#explorer').hidden = !s.serverUrl;
  const lr = all.lastRun;
  $('#status').textContent = lr
    ? `Dernière vérification auto ${F.ago(lr.t)} · ${lr.ok} OK${lr.failed ? `, ${lr.failed} en échec` : ''}`
    : 'Les produits que vous consultez sont suivis automatiquement.';
  renderList();
}

function renderList() {
  const q = $('#search').value.trim().toLowerCase();
  const products = Object.keys(all)
    .filter((k) => k.startsWith('p:'))
    .map((k) => all[k])
    .filter((p) => !q || `${p.brand} ${p.name} ${p.option}`.toLowerCase().includes(q))
    .sort((a, b) => (b.tracked - a.tracked) || (b.lastChange || b.created) - (a.lastChange || a.created));

  const list = $('#list');
  list.textContent = '';
  if (!products.length) {
    list.innerHTML = q
      ? '<div class="empty">Aucun résultat.</div>'
      : '<div class="empty">Aucun produit suivi pour l’instant.<br>Ouvrez une page produit sur YesStyle : le suivi démarre tout seul.</div>';
    return;
  }

  for (const p of products) {
    const series = F.currentSeries(p);
    const cur = series[series.length - 1];
    if (!cur) continue;
    const st = F.stats(series, 0, Date.now());
    const ch = F.lastChange(series);

    const item = document.createElement('div');
    item.className = 'item' + (p.tracked ? '' : ' untracked');
    item.innerHTML = `
      <img alt="">
      <div><div class="brandname"></div><div class="name"></div><div class="target"></div></div>
      <div class="right">
        <div class="price"></div>
        <div class="delta"></div>
        <div class="spark"></div>
        <div class="low"></div>
        <div class="actions">
          <button data-a="track"></button>
          <button data-a="del">Supprimer</button>
        </div>
      </div>`;
    item.querySelector('img').src = p.image || 'icons/48.png';
    item.querySelector('.brandname').textContent = p.brand || '';
    item.querySelector('.name').textContent = p.name + (p.option ? ` (${p.option})` : '');
    item.querySelector('.target').textContent = p.target != null ? `🎯 Alerte ≤ ${F.money(p.target, cur.c)}` : '';
    item.querySelector('.price').textContent = cur.a ? F.money(cur.p, cur.c) : 'Indisponible';
    if (ch) {
      const d = item.querySelector('.delta');
      const pct = Math.round((ch.to / ch.from - 1) * 100);
      d.className = 'delta ' + (ch.to < ch.from ? 'down' : 'up');
      d.textContent = `${ch.to < ch.from ? '▼' : '▲'} ${Math.abs(pct)} % ${F.ago(ch.t)}`;
    }
    item.querySelector('.low').textContent = series.length > 1 ? `min ${F.money(st.min, cur.c)} · max ${F.money(st.max, cur.c)}` : `suivi ${F.ago(p.created)}`;
    const trackBtn = item.querySelector('[data-a="track"]');
    trackBtn.textContent = p.tracked ? 'Arrêter le suivi' : 'Reprendre le suivi';

    item.addEventListener('click', async (e) => {
      const a = e.target.dataset && e.target.dataset.a;
      if (a === 'track') {
        await send({ type: 'update', pid: p.pid, patch: { tracked: !p.tracked } });
        return load();
      }
      if (a === 'del') {
        if (confirm(`Supprimer « ${p.name} » et tout son historique ?`)) {
          await send({ type: 'remove', pid: p.pid });
          load();
        }
        return;
      }
      chrome.tabs.create({ url: p.url });
    });

    list.appendChild(item);
    const now = Date.now();
    const first = series[0].t;
    YTChart.render(item.querySelector('.spark'), {
      history: series, from: Math.min(first, now - 7 * F.DAY), to: now, currency: cur.c, compact: true, width: 110, height: 34,
    });
  }
}

$('#search').addEventListener('input', renderList);

$('#check').addEventListener('click', async () => {
  const b = $('#check');
  b.disabled = true;
  b.textContent = 'Vérification…';
  try {
    const r = await send({ type: 'checkAll' });
    b.textContent = `✓ ${r.ok} vérifié${r.ok > 1 ? 's' : ''}${r.failed ? `, ${r.failed} échec` : ''}`;
  } catch (e) {
    b.textContent = 'Erreur';
  }
  setTimeout(() => { b.disabled = false; b.textContent = 'Vérifier maintenant'; }, 2500);
  load();
});

async function saveSettings(patch) {
  const { settings } = await chrome.storage.local.get('settings');
  await chrome.storage.local.set({ settings: { ...DEFAULTS, ...(settings || {}), ...patch } });
}
$('#interval').addEventListener('change', (e) => saveSettings({ intervalHours: +e.target.value }));
$('#notify').addEventListener('change', (e) => saveSettings({ notifyDrops: e.target.checked }));
$('#serverUrl').addEventListener('change', (e) => saveSettings({ serverUrl: e.target.value.trim() }));

$('#export').addEventListener('click', async () => {
  const data = await chrome.storage.local.get(null);
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `yestrack-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
});
$('#import').addEventListener('click', () => $('#importFile').click());
$('#importFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const n = await send({ type: 'importData', data: JSON.parse(await f.text()) });
    $('#status').textContent = `${n} produit(s) importé(s).`;
    all = await chrome.storage.local.get(null);
    renderList();
  } catch (err) {
    $('#status').textContent = 'Fichier invalide.';
  }
});

chrome.storage.onChanged.addListener(() => load());
load();
