// Service worker : enregistre les prix, vérifie les produits suivis en arrière-plan, envoie les alertes.
importScripts('lib/parse.js', 'lib/format.js');

const DEFAULTS = { intervalHours: 6, notifyDrops: true, period: 'all', serverUrl: 'https://thomaslauzanne.github.io/yestrack/' };

// Historique collecté chaque jour par le serveur (GitHub Actions -> GitHub Pages).
const shardCache = new Map();
async function serverHistory(pid) {
  const { serverUrl } = await getSettings();
  if (!serverUrl) return null;
  const base = serverUrl.endsWith('/') ? serverUrl : serverUrl + '/';
  const shard = (Number(pid) % 256).toString(16).padStart(2, '0');
  const url = `${base}data/shards/${shard}.json`;
  const hit = shardCache.get(url);
  let data;
  if (hit && Date.now() - hit.t < 3600e3) data = hit.data;
  else {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) return null;
    data = await res.json();
    shardCache.set(url, { t: Date.now(), data });
  }
  const e = data[pid];
  if (!e) return null;
  return { first: e.f * 1000, history: e.h.map(([t, p, l]) => ({ t: t * 1000, p, l, c: 'EUR', a: p != null })) };
}
const ALARM = 'yt-refresh';
const key = (pid) => 'p:' + pid;

// Toutes les écritures passent par cette file pour éviter les conflits.
let queue = Promise.resolve();
const serial = (fn) => {
  const r = queue.then(fn);
  queue = r.catch(() => {});
  return r;
};

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULTS, ...(settings || {}) };
}

async function ensureAlarm() {
  const s = await getSettings();
  const a = await chrome.alarms.get(ALARM);
  const period = s.intervalHours * 60;
  if (!a || a.periodInMinutes !== period) {
    await chrome.alarms.create(ALARM, { periodInMinutes: period, delayInMinutes: a ? period : 1 });
  }
}

// Enregistre une observation ; renvoie { product, events }.
function record(obs, url) {
  return serial(async () => {
    const k = key(obs.pid);
    const now = Date.now();
    const product = (await chrome.storage.local.get(k))[k] || {
      pid: obs.pid,
      created: now,
      tracked: true,
      target: null,
      history: [],
    };
    Object.assign(product, {
      name: obs.name || product.name,
      option: obs.option || product.option || '',
      brand: obs.brand || product.brand,
      image: obs.image || product.image,
      url: url ? YTParse.canonicalUrl(url) : product.url,
      rating: obs.rating ?? product.rating,
      lastCheck: now,
    });
    const point = { t: now, p: obs.price, l: obs.list ?? null, c: obs.currency, a: obs.available !== false };
    const last = product.history[product.history.length - 1];
    const events = [];
    if (!last || last.p !== point.p || last.l !== point.l || last.c !== point.c || last.a !== point.a) {
      product.history.push(point);
      product.lastChange = now;
      if (last && last.c === point.c && point.a) {
        if (last.p != null && point.p < last.p) events.push({ type: 'drop', from: last.p });
        if (last.a === false) events.push({ type: 'back' });
      }
    }
    if (product.target != null && point.a && point.p <= product.target && !(last && last.c === point.c && last.a && last.p <= product.target)) {
      events.push({ type: 'target' });
    }
    await chrome.storage.local.set({ [k]: product });
    return { product, events };
  });
}

async function fetchAndRecord(pid, url) {
  const res = await fetch(YTParse.canonicalUrl(url), { credentials: 'include', cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const obs = YTParse.parseProductHtml(await res.text(), pid);
  if (!obs) throw new Error('Prix introuvable dans la page');
  return record(obs, url);
}

async function notify(product, events) {
  const s = await getSettings();
  const cur = product.history[product.history.length - 1];
  const price = YTFormat.money(cur.p, cur.c);
  const title = product.brand ? `${product.brand} – ${product.name}` : product.name;
  let message = null;
  if (events.some((e) => e.type === 'target')) message = `🎯 Prix cible atteint : ${price} (cible ${YTFormat.money(product.target, cur.c)})`;
  else if (s.notifyDrops && events.some((e) => e.type === 'drop')) {
    const e = events.find((e) => e.type === 'drop');
    message = `📉 Baisse de prix : ${YTFormat.money(e.from, cur.c)} → ${price}`;
  } else if (s.notifyDrops && events.some((e) => e.type === 'back')) message = `✅ De nouveau disponible à ${price}`;
  if (!message) return;
  chrome.notifications.create('yt:' + product.pid + ':' + Date.now(), {
    type: 'basic',
    iconUrl: 'icons/128.png',
    title,
    message,
    priority: 1,
  });
}

let running = null;
async function checkAll() {
  if (running) return running;
  running = (async () => {
    const all = await chrome.storage.local.get(null);
    const products = Object.keys(all)
      .filter((k) => k.startsWith('p:') && all[k].tracked && all[k].url)
      .map((k) => all[k]);
    let ok = 0, failed = 0;
    for (const p of products) {
      try {
        const { product, events } = await fetchAndRecord(p.pid, p.url);
        if (events.length) await notify(product, events);
        ok++;
      } catch (e) {
        failed++;
        console.warn('YesTrack: échec pour', p.pid, e.message);
      }
      await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1500)); // reste discret
    }
    await chrome.storage.local.set({ lastRun: { t: Date.now(), ok, failed } });
    return { ok, failed };
  })();
  try {
    return await running;
  } finally {
    running = null;
  }
}

chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(ensureAlarm);
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) checkAll();
});
chrome.storage.onChanged.addListener((changes) => {
  if (changes.settings) ensureAlarm();
});
chrome.notifications.onClicked.addListener(async (id) => {
  const pid = id.split(':')[1];
  const p = (await chrome.storage.local.get(key(pid)))[key(pid)];
  if (p && p.url) chrome.tabs.create({ url: p.url });
  chrome.notifications.clear(id);
});

const handlers = {
  async observe({ obs, url }) {
    const { product } = await record(obs, url);
    return { product, settings: await getSettings() };
  },
  async fetchObserve({ pid, url }) {
    const { product } = await fetchAndRecord(pid, url);
    return { product, settings: await getSettings() };
  },
  async update({ pid, patch }) {
    return serial(async () => {
      const k = key(pid);
      const p = (await chrome.storage.local.get(k))[k];
      if (!p) return null;
      Object.assign(p, patch);
      await chrome.storage.local.set({ [k]: p });
      return p;
    });
  },
  async remove({ pid }) {
    return serial(() => chrome.storage.local.remove(key(pid)));
  },
  async checkAll() {
    return checkAll();
  },
  async serverHistory({ pid }) {
    return serverHistory(pid);
  },
  async importData({ data }) {
    return serial(async () => {
      const toSet = {};
      let n = 0;
      for (const [k, v] of Object.entries(data || {})) {
        if (!k.startsWith('p:') || !v || !Array.isArray(v.history)) continue;
        const cur = (await chrome.storage.local.get(k))[k];
        if (cur) {
          const seen = new Set(cur.history.map((h) => h.t));
          cur.history = cur.history.concat(v.history.filter((h) => !seen.has(h.t))).sort((a, b) => a.t - b.t);
          cur.created = Math.min(cur.created, v.created || cur.created);
          toSet[k] = cur;
        } else toSet[k] = v;
        n++;
      }
      await chrome.storage.local.set(toSet);
      return n;
    });
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const h = handlers[msg && msg.type];
  if (!h) return false;
  h(msg).then(
    (r) => sendResponse({ ok: true, result: r }),
    (e) => sendResponse({ ok: false, error: e.message })
  );
  return true;
});
