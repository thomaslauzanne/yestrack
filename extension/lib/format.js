// Formatage (prix, dates, durées) et statistiques sur l'historique.
(function (g) {
  const DAY = 86400000;
  const fmtCache = {};

  function money(v, currency, opts = {}) {
    if (v == null) return '–';
    const key = currency + (opts.compact ? 'c' : '');
    try {
      if (!fmtCache[key]) {
        fmtCache[key] = new Intl.NumberFormat('fr-FR', {
          style: 'currency',
          currency: currency || 'EUR',
          minimumFractionDigits: opts.compact ? 0 : undefined,
          maximumFractionDigits: opts.compact ? 2 : undefined,
        });
      }
      return fmtCache[key].format(v);
    } catch (e) {
      return v.toFixed(2) + ' ' + (currency || '');
    }
  }

  function date(t, withYear) {
    return new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: withYear ? 'numeric' : undefined });
  }

  function dateTime(t) {
    return new Date(t).toLocaleString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  const rtf = new Intl.RelativeTimeFormat('fr', { numeric: 'auto' });
  function ago(t) {
    const s = (t - Date.now()) / 1000;
    const a = Math.abs(s);
    if (a < 60) return 'à l’instant';
    if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
    if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
    if (a < 86400 * 30) return rtf.format(Math.round(s / 86400), 'day');
    if (a < 86400 * 365) return rtf.format(Math.round(s / (86400 * 30)), 'month');
    return rtf.format(Math.round(s / (86400 * 365)), 'year');
  }

  // Historique de la devise actuelle uniquement (un changement de région/devise repart à zéro).
  function currentSeries(product) {
    const h = product.history || [];
    if (!h.length) return [];
    const cur = h[h.length - 1].c;
    let i = h.length - 1;
    while (i > 0 && h[i - 1].c === cur) i--;
    return h.slice(i);
  }

  // Statistiques pondérées par la durée sur [from, to].
  function stats(history, from, to) {
    let min = null, max = null, minT = null, maxT = null, sum = 0, dur = 0;
    for (let i = 0; i < history.length; i++) {
      const h = history[i];
      const t0 = Math.max(h.t, from);
      const t1 = Math.min(i + 1 < history.length ? history[i + 1].t : to, to);
      if (t1 < t0 || h.a === false || h.p == null) continue;
      if (min == null || h.p < min) { min = h.p; minT = h.t; }
      if (max == null || h.p > max) { max = h.p; maxT = h.t; }
      sum += h.p * Math.max(t1 - t0, 1);
      dur += Math.max(t1 - t0, 1);
    }
    return { min, max, minT, maxT, avg: dur ? sum / dur : null };
  }

  function lastChange(history) {
    for (let i = history.length - 1; i > 0; i--) {
      if (history[i].p !== history[i - 1].p) return { t: history[i].t, from: history[i - 1].p, to: history[i].p };
    }
    return null;
  }

  // Fusionne l'historique du serveur (relevés automatiques) et les relevés locaux (visites).
  function mergeHistories(a, b) {
    const all = a.concat(b).sort((x, y) => x.t - y.t);
    const out = [];
    for (const h of all) {
      const last = out[out.length - 1];
      if (last && last.p === h.p && last.l === h.l && last.a === h.a && last.c === h.c) continue;
      out.push(h);
    }
    return out;
  }

  g.YTFormat = { DAY, money, date, dateTime, ago, currentSeries, stats, lastChange, mergeHistories };
})(typeof self !== 'undefined' ? self : globalThis);
