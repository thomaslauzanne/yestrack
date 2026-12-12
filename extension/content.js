// Injecte le panneau d'historique sur les pages produit YesStyle.
(() => {
  const F = YTFormat;
  const PERIODS = [
    { id: 'week', label: 'Semaine', days: 7 },
    { id: 'month', label: 'Mois', days: 30 },
    { id: '3m', label: '3 Mois', days: 91 },
    { id: 'year', label: 'Année', days: 365 },
    { id: 'all', label: 'Tout' },
  ];

  let pid = null;
  let product = null;
  let server = null; // { first, history } venant du serveur
  let settings = { period: 'all', intervalHours: 6 };
  let host = null, root = null, badge = null;
  let loadToken = 0;

  const send = (msg) =>
    new Promise((resolve, reject) =>
      chrome.runtime.sendMessage(msg, (r) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        r && r.ok ? resolve(r.result) : reject(new Error((r && r.error) || 'Erreur'));
      })
    );

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function extractFromDom(pid) {
    const ld = [];
    document.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
      try { ld.push(JSON.parse(s.textContent)); } catch (e) { /* ignoré */ }
    });
    const obs = YTParse.productFromLd(ld, pid);
    if (!obs) return null;
    const listEl = document.querySelector('[class*="_buyingOption"] [class*="_listPrice"]') || document.querySelector('[class*="_listPrice"]');
    let list = listEl ? YTParse.parsePrice(listEl.textContent) : null;
    if (list == null) list = YTParse.listPriceFromHtml(document.documentElement.innerHTML);
    obs.list = list != null && list > obs.price ? list : null;
    return obs;
  }

  async function load(newPid) {
    const token = ++loadToken;
    pid = newPid;
    product = null;
    server = null;
    // Laisse le temps à la page (et à React) de s'afficher.
    for (let i = 0; i < 40 && !document.querySelector('[class*="_priceContainer"]'); i++) await sleep(250);
    await sleep(600);
    if (token !== loadToken) return;
    try {
      const obs = extractFromDom(newPid);
      const r = obs
        ? await send({ type: 'observe', obs, url: location.href })
        : await send({ type: 'fetchObserve', pid: newPid, url: location.href });
      if (token !== loadToken) return;
      product = r.product;
      settings = r.settings;
      mount();
      render();
      // Historique quotidien du serveur (si le produit fait partie du suivi Skin Care)
      send({ type: 'serverHistory', pid: newPid })
        .then((s) => {
          if (token !== loadToken || !s) return;
          server = s;
          render();
        })
        .catch((e) => console.warn('YesTrack (serveur) :', e.message));
    } catch (e) {
      console.warn('YesTrack :', e.message);
    }
  }

  function unmount() {
    host && host.remove();
    badge && badge.remove();
    host = root = badge = null;
  }

  function mount() {
    if (!host) {
      host = document.createElement('div');
      host.id = 'yestrack-panel';
      root = host.attachShadow({ mode: 'open' });
      const style = document.createElement('link');
      style.rel = 'stylesheet';
      style.href = chrome.runtime.getURL('panel.css');
      root.appendChild(style);
      const wrap = document.createElement('div');
      wrap.className = 'yt';
      root.appendChild(wrap);
    }
    if (!host.isConnected) {
      const upper = document.querySelector('section[class*="_productUpperWrap"]');
      const price = document.querySelector('[class*="_priceContainer"]');
      if (upper && upper.parentElement) upper.after(host);
      else if (price && price.parentElement) price.parentElement.after(host);
      else {
        host.classList.add('floating');
        host.style.cssText = 'position:fixed;right:16px;bottom:16px;width:min(720px,calc(100vw - 32px));z-index:2147483000;';
        document.body.appendChild(host);
      }
    }
    if (!badge) {
      badge = document.createElement('a');
      badge.id = 'yestrack-badge';
      badge.href = '#yestrack-panel';
      badge.style.cssText =
        'display:inline-flex;align-items:center;gap:6px;margin:6px 0 2px;padding:4px 10px;border-radius:999px;' +
        'background:#f1edff;color:#4b36c9;font:600 12px/1.4 system-ui,sans-serif;text-decoration:none;cursor:pointer;';
      badge.addEventListener('click', (e) => {
        e.preventDefault();
        host && host.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
    if (!badge.isConnected) {
      const price = document.querySelector('[class*="_priceContainer"]');
      if (price) price.after(badge);
    }
  }

  function periodRange(id, series) {
    const now = Date.now();
    const p = PERIODS.find((p) => p.id === id) || PERIODS[4];
    if (p.days) return { from: now - p.days * F.DAY, to: now };
    const first = series.length ? series[0].t : now;
    const span = Math.max(now - first, F.DAY);
    return { from: first - span * 0.03, to: now };
  }

  function h(tag, attrs = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v != null && v !== false) e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c != null && c !== false) e.append(c);
    return e;
  }

  function render() {
    if (!root || !product) return;
    const local = F.currentSeries(product);
    const useServer = server && server.history.length && (!local.length || local[local.length - 1].c === 'EUR');
    const series = useServer ? F.mergeHistories(server.history, local) : local;
    const trackStart = Math.min(product.created, useServer ? server.first : Infinity);
    const cur = local[local.length - 1] || series[series.length - 1];
    const currency = cur ? cur.c : 'EUR';
    const period = settings.period || 'all';
    const { from, to } = periodRange(period, series);
    const st = F.stats(series, from, to);
    const allSt = F.stats(series, 0, Date.now());
    const days = Math.max(1, Math.round((Date.now() - (series[0] ? series[0].t : Date.now())) / F.DAY));
    const change = F.lastChange(series);

    // Badge près du prix
    if (badge && cur) {
      const isLow = allSt.min != null && cur.p <= allSt.min && series.length > 1;
      badge.textContent = isLow
        ? '📉 Prix le plus bas suivi · Voir l’historique'
        : `📈 Plus bas : ${F.money(allSt.min, currency)} · Voir l’historique`;
    }

    const wrap = root.querySelector('.yt');
    wrap.textContent = '';

    const tabs = h('div', { class: 'yt-tabs' },
      PERIODS.map((p) =>
        h('button', {
          class: 'yt-tab' + (p.id === period ? ' active' : ''),
          onclick: () => {
            settings.period = p.id;
            chrome.storage.local.get('settings', ({ settings: s }) =>
              chrome.storage.local.set({ settings: { ...(s || {}), period: p.id } })
            );
            render();
          },
        }, p.label, p.id === 'all' ? h('span', { class: 'yt-muted' }, ` ${days} jour${days > 1 ? 's' : ''}`) : null)
      )
    );

    const chart = h('div', { class: 'yt-chart' });

    const row = (color, label, value, extra) =>
      h('div', { class: 'yt-row' },
        h('span', { class: 'yt-key' }, color ? h('i', { class: 'yt-swatch ' + color }) : h('i', { class: 'yt-swatch none' }), label),
        h('span', { class: 'yt-val' }, value, extra ? h('small', {}, extra) : null)
      );

    const discount = cur && cur.l ? ` −${Math.round((1 - cur.p / cur.l) * 100)} %` : null;
    const target = h('input', {
      class: 'yt-input', type: 'number', min: '0', step: '0.01', placeholder: 'ex. 15',
      value: product.target != null ? product.target : null,
    });
    const saveTarget = async () => {
      const v = target.value.trim() === '' ? null : parseFloat(target.value.replace(',', '.'));
      product = await send({ type: 'update', pid, patch: { target: isFinite(v) ? v : null } });
      render();
    };
    target.addEventListener('keydown', (e) => e.key === 'Enter' && saveTarget());

    const side = h('div', { class: 'yt-side' },
      h('div', { class: 'yt-section' }, 'Prix'),
      row('price', 'Actuel', cur ? (cur.a ? F.money(cur.p, currency) : 'Indisponible') : '–'),
      row('list', 'Prix barré', cur && cur.l ? F.money(cur.l, currency) : '–', discount),
      h('div', { class: 'yt-section' }, 'Sur la période'),
      row(null, 'Plus bas', F.money(st.min, currency), st.minT ? ' ' + F.date(st.minT) : null),
      row(null, 'Plus haut', F.money(st.max, currency), st.maxT ? ' ' + F.date(st.maxT) : null),
      row(null, 'Moyenne', F.money(st.avg, currency)),
      h('div', { class: 'yt-section' }, 'Suivi'),
      h('label', { class: 'yt-check' },
        h('input', {
          type: 'checkbox',
          checked: product.tracked,
          onchange: async (e) => {
            product = await send({ type: 'update', pid, patch: { tracked: e.target.checked } });
            render();
          },
        }),
        `Vérifier toutes les ${settings.intervalHours} h`
      ),
      h('div', { class: 'yt-target' },
        h('span', {}, 'Alerte si ≤'),
        target,
        h('button', { class: 'yt-btn', onclick: saveTarget }, 'OK')
      ),
      product.target != null && cur && cur.p <= product.target
        ? h('div', { class: 'yt-hit' }, '🎯 Prix cible atteint !')
        : null
    );

    const foot = h('div', { class: 'yt-foot' },
      `Suivi depuis le ${F.date(trackStart, true)}${useServer ? ' (relevé quotidien du serveur + vos visites)' : ''} · mis à jour ${F.ago(product.lastCheck)}`,
      change ? ` · dernier changement de prix ${F.ago(change.t)}` : ' · aucun changement de prix pour l’instant',
      local.length < (product.history || []).length ? ' · historique d’une autre devise masqué' : ''
    );

    wrap.append(
      h('div', { class: 'yt-head' }, h('div', { class: 'yt-title' }, 'Historique des prix'), tabs),
      h('div', { class: 'yt-body' }, chart, side),
      foot
    );

    requestAnimationFrame(() =>
      YTChart.render(chart, { history: series, from, to, currency, height: 270, trackStart })
    );
  }

  // Changements faits ailleurs (popup, vérification en arrière-plan)
  chrome.storage.onChanged.addListener((changes) => {
    if (pid && changes['p:' + pid] && changes['p:' + pid].newValue) {
      product = changes['p:' + pid].newValue;
      render();
    }
    if (changes.settings && changes.settings.newValue) {
      settings = { ...settings, ...changes.settings.newValue };
      render();
    }
  });

  let lastWidth = 0;
  window.addEventListener('resize', () => {
    if (host && Math.abs(host.clientWidth - lastWidth) > 20) {
      lastWidth = host.clientWidth;
      render();
    }
  });

  // YesStyle navigue sans recharger : surveille l'URL et réinsère le panneau si React l'a retiré.
  function tick() {
    const p = YTParse.pidFromUrl(location.href);
    if (p !== pid) {
      unmount();
      if (p) load(p);
      else { pid = null; loadToken++; }
    } else if (product && ((host && !host.isConnected) || (badge && !badge.isConnected))) {
      mount();
      render();
    }
  }
  setInterval(tick, 1000);
  tick();
})();
