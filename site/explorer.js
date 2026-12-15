// Page Explorer : parcourt le résumé quotidien et affiche l'historique d'un produit.
const F = YTFormat;
const YS = 'https://www.yesstyle.com';
const PAGE = 60;
const $ = (s) => document.querySelector(s);

let all = [], filtered = [], shown = 0, currency = 'EUR';

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const pct = (a, b) => (a != null && b ? Math.round((a / b - 1) * 100) : null);

async function init() {
  const [summary, meta] = await Promise.all([
    fetch('data/summary.json', { cache: 'no-cache' }).then((r) => r.json()),
    fetch('data/meta.json', { cache: 'no-cache' }).then((r) => r.json()).catch(() => ({})),
  ]);
  currency = summary.currency || 'EUR';
  const idx = Object.fromEntries(summary.fields.map((f, i) => [f, i]));
  all = summary.products.map((r) => {
    const o = {};
    for (const f in idx) o[f] = r[idx[f]];
    o.available = o.price != null;
    o.drop = o.prev != null && o.price != null ? pct(o.price, o.prev) : null; // négatif = baisse
    o.atLow = o.available && o.min != null && o.max > o.min && o.price <= o.min;
    o.fromMax = o.available && o.max ? pct(o.price, o.max) : null;
    o.discount = o.list ? pct(o.price, o.list) : null;
    o.search = `${o.brand} ${o.name} ${o.variant}`.toLowerCase();
    return o;
  });

  const days = Math.max(1, Math.round((summary.run - Math.min(...all.map((p) => p.first))) / 86400) + 1);
  const last = meta.last || {};
  $('#meta').textContent =
    `Skin Care · ${all.length.toLocaleString('fr-FR')} produits suivis · prix ${summary.country || 'France'} en ${currency}` +
    ` · mis à jour ${F.ago(summary.run * 1000)} · ${days} jour${days > 1 ? 's' : ''} d'historique` +
    (meta.cursor && meta.cursor.page > 1 && last.total
      ? ` · relevé en cours (page ${meta.cursor.page}/${Math.ceil(last.total / 100)})`
      : '');

  const brands = {};
  all.forEach((p) => (brands[p.brand] = (brands[p.brand] || 0) + 1));
  Object.keys(brands).filter(Boolean).sort((a, b) => a.localeCompare(b)).forEach((b) => {
    const o = document.createElement('option');
    o.value = b;
    o.textContent = `${b} (${brands[b]})`;
    $('#brand').appendChild(o);
  });

  const params = new URLSearchParams(location.hash.slice(1));
  for (const id of ['q', 'brand', 'sort', 'pmin', 'pmax']) if (params.has(id)) $('#' + id).value = params.get(id);
  for (const id of ['atLow', 'dropped']) if (params.has(id)) $('#' + id).checked = true;

  ['q', 'brand', 'sort', 'atLow', 'dropped', 'pmin', 'pmax'].forEach((id) =>
    $('#' + id).addEventListener(id === 'q' || id.startsWith('p') ? 'input' : 'change', apply)
  );
  $('#more').addEventListener('click', () => renderMore());
  apply();
  if (params.has('pid')) openProduct(params.get('pid'));
}

function apply() {
  const q = $('#q').value.trim().toLowerCase();
  const brand = $('#brand').value;
  const atLow = $('#atLow').checked, dropped = $('#dropped').checked;
  const pmin = parseFloat($('#pmin').value), pmax = parseFloat($('#pmax').value);
  const sort = $('#sort').value;

  filtered = all.filter((p) =>
    p.available &&
    (!q || p.search.includes(q)) &&
    (!brand || p.brand === brand) &&
    (!atLow || p.atLow) &&
    (!dropped || (p.drop != null && p.drop < 0)) &&
    (isNaN(pmin) || p.price >= pmin) &&
    (isNaN(pmax) || p.price <= pmax)
  );
  const by = {
    drop: (a, b) => (a.drop ?? 0) - (b.drop ?? 0) || (b.changed ?? 0) - (a.changed ?? 0),
    low: (a, b) => (a.fromMax ?? 0) - (b.fromMax ?? 0),
    discount: (a, b) => (a.discount ?? 0) - (b.discount ?? 0),
    priceAsc: (a, b) => a.price - b.price,
    priceDesc: (a, b) => b.price - a.price,
    reviews: (a, b) => (b.reviews ?? 0) - (a.reviews ?? 0),
    new: (a, b) => b.first - a.first || Number(b.pid) - Number(a.pid),
  }[sort];
  filtered.sort(by);

  const state = new URLSearchParams();
  if (q) state.set('q', q);
  if (brand) state.set('brand', brand);
  if (sort !== 'drop') state.set('sort', sort);
  if (atLow) state.set('atLow', '1');
  if (dropped) state.set('dropped', '1');
  if (!isNaN(pmin)) state.set('pmin', pmin);
  if (!isNaN(pmax)) state.set('pmax', pmax);
  history.replaceState(null, '', state.toString() ? '#' + state : location.pathname);

  $('#grid').innerHTML = '';
  shown = 0;
  $('#count').textContent = `${filtered.length.toLocaleString('fr-FR')} produit${filtered.length > 1 ? 's' : ''}`;
  if (!filtered.length) {
    const noHistory = (atLow || dropped) && all.every((p) => p.prev == null);
    $('#grid').innerHTML = `<div class="empty">${noHistory
      ? 'Pas encore de changement de prix observé : l’historique se remplit jour après jour.'
      : 'Aucun produit ne correspond à ces filtres.'}</div>`;
  }
  renderMore();
}

function renderMore() {
  const frag = document.createDocumentFragment();
  for (const p of filtered.slice(shown, shown + PAGE)) {
    const card = document.createElement('div');
    card.className = 'card';
    const badges = [];
    if (p.drop != null && p.drop < 0) badges.push(`<span class="badge drop">▼ ${-p.drop} %</span>`);
    if (p.drop != null && p.drop > 0) badges.push(`<span class="badge up">▲ ${p.drop} %</span>`);
    if (p.atLow) badges.push('<span class="badge low">Plus bas historique</span>');
    card.innerHTML = `
      <div class="img"><img loading="lazy" src="${esc(p.image)}" alt=""><div class="badges">${badges.join('')}</div></div>
      <div class="body">
        <div class="brand">${esc(p.brand)}</div>
        <div class="name">${esc(p.name)}</div>
        <div class="variant">${esc(p.variant)}</div>
        <div class="prices">
          <span class="price">${F.money(p.price, currency)}</span>
          ${p.list ? `<span class="list">${F.money(p.list, currency)}</span>` : ''}
          ${p.max > p.min ? `<span class="range">min ${F.money(p.min, currency)} · max ${F.money(p.max, currency)}</span>` : ''}
        </div>
      </div>`;
    card.addEventListener('click', () => openProduct(p.pid));
    frag.appendChild(card);
  }
  shown += PAGE;
  $('#grid').appendChild(frag);
  $('#more').hidden = shown >= filtered.length;
}

const shardCache = {};
async function loadHistory(pid) {
  const shard = (Number(pid) % 256).toString(16).padStart(2, '0');
  shardCache[shard] = shardCache[shard] || fetch(`data/shards/${shard}.json`).then((r) => r.json());
  const e = (await shardCache[shard])[pid];
  return e ? e.h.map(([t, p, l]) => ({ t: t * 1000, p, l, c: currency, a: p != null })) : [];
}

async function openProduct(pid) {
  const p = all.find((x) => x.pid === pid);
  if (!p) return;
  const dlg = $('#modal');
  const box = $('#detail');
  box.innerHTML = `<div class="dhead"><img src="${esc(p.image)}" alt="">
    <div><div class="yt-muted">${esc(p.brand)}</div><h2>${esc(p.name)} <span class="yt-muted">${esc(p.variant)}</span></h2>
    <a href="${YS + esc(p.url)}" target="_blank" rel="noopener">Voir sur YesStyle ↗</a></div></div>
    <div class="yt"><div class="yt-head"><div class="yt-title">Historique des prix</div><div class="yt-tabs"></div></div>
    <div class="yt-body"><div class="yt-chart"></div><div class="yt-side"></div></div></div>
    <p class="note">Les prix sont relevés environ deux fois par jour (prix affichés pour la France, TVA comprise, hors codes promo).</p>`;
  if (!dlg.open) dlg.showModal();
  const hist = await loadHistory(pid);
  let period = 'all';
  const periods = [['week', 'Semaine', 7], ['month', 'Mois', 30], ['3m', '3 Mois', 91], ['year', 'Année', 365], ['all', 'Tout']];
  const draw = () => {
    const now = Date.now();
    const first = hist.length ? hist[0].t : now;
    const days = periods.find((x) => x[0] === period)[2];
    const from = days ? now - days * F.DAY : first - Math.max(now - first, F.DAY) * 0.03;
    const st = F.stats(hist, from, now);
    box.querySelector('.yt-tabs').innerHTML = periods
      .map(([id, label]) => `<button class="yt-tab${id === period ? ' active' : ''}" data-p="${id}">${label}</button>`)
      .join('');
    box.querySelectorAll('.yt-tab').forEach((b) => b.addEventListener('click', () => { period = b.dataset.p; draw(); }));
    const cur = hist[hist.length - 1] || {};
    const row = (k, v, extra) => `<div class="yt-row"><span class="yt-key">${k}</span><span class="yt-val">${v}${extra ? `<small>${extra}</small>` : ''}</span></div>`;
    box.querySelector('.yt-side').innerHTML =
      '<div class="yt-section">Prix</div>' +
      row('<i class="yt-swatch price"></i>Actuel', cur.a ? F.money(cur.p, currency) : 'Indisponible') +
      row('<i class="yt-swatch list"></i>Prix barré', cur.l ? F.money(cur.l, currency) : '–', cur.l ? ` −${Math.round((1 - cur.p / cur.l) * 100)} %` : '') +
      '<div class="yt-section">Sur la période</div>' +
      row('Plus bas', F.money(st.min, currency), st.minT ? ' ' + F.date(st.minT) : '') +
      row('Plus haut', F.money(st.max, currency), st.maxT ? ' ' + F.date(st.maxT) : '') +
      row('Moyenne', F.money(st.avg, currency)) +
      `<div class="yt-section">Suivi</div><div class="yt-row"><span class="yt-key">Depuis le</span><span class="yt-val">${F.date(p.first * 1000, true)}</span></div>`;
    YTChart.render(box.querySelector('.yt-chart'), { history: hist, from, to: now, currency, height: 270, trackStart: first });
  };
  requestAnimationFrame(draw);
}

init().catch((e) => {
  $('#meta').textContent = 'Impossible de charger les données : ' + e.message;
});
