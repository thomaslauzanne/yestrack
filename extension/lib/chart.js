// Graphique en escalier (SVG, sans dépendance) façon Keepa.
(function (g) {
  const NS = 'http://www.w3.org/2000/svg';
  const F = g.YTFormat;
  const COLORS = { price: '#7b61ff', list: '#f29d1e', fill: '#7b61ff', na: '#c9c9d3', start: '#222' };

  function el(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }

  function niceStep(range, n) {
    const raw = range / n;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / mag;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
  }

  // Segments [t0,t1) avec la valeur du point courant, découpés sur [from,to].
  function segments(history, from, to) {
    const out = [];
    for (let i = 0; i < history.length; i++) {
      const h = history[i];
      const t1 = i + 1 < history.length ? history[i + 1].t : to;
      if (t1 <= from || h.t >= to) continue;
      out.push({ t0: Math.max(h.t, from), t1: Math.min(t1, to), h });
    }
    return out;
  }

  // Chemins pour une série (null = trou).
  function stepPath(segs, key, X, Y) {
    let d = '', prev = null;
    for (const s of segs) {
      const v = s.h.a === false ? null : s.h[key];
      if (v == null) { prev = null; continue; }
      const x0 = X(s.t0), x1 = X(s.t1), y = Y(v);
      d += prev == null ? `M${x0},${y}` : `L${x0},${Y(prev)}L${x0},${y}`;
      d += `L${x1},${y}`;
      prev = v;
    }
    return d;
  }

  function areaPath(segs, X, Y, y0) {
    let d = '';
    for (const s of segs) {
      const v = s.h.a === false ? null : s.h.p;
      if (v == null) continue;
      d += `M${X(s.t0)},${y0}L${X(s.t0)},${Y(v)}L${X(s.t1)},${Y(v)}L${X(s.t1)},${y0}Z`;
    }
    return d;
  }

  function dayTicks(from, to, maxTicks) {
    const steps = [1, 2, 3, 7, 14, 30.44, 61, 91.3, 182.6, 365.25, 730.5];
    const span = (to - from) / F.DAY;
    const step = steps.find((s) => span / s <= maxTicks) || 730.5;
    const ticks = [];
    if (step < 28) {
      const d = new Date(from);
      d.setHours(0, 0, 0, 0);
      if (step === 7) d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // lundi
      for (let t = d.getTime(); t <= to; ) {
        if (t >= from) ticks.push(t);
        const n = new Date(t);
        n.setDate(n.getDate() + step);
        t = n.getTime();
      }
    } else {
      const months = Math.round(step / 30.44);
      const d = new Date(from);
      d.setHours(0, 0, 0, 0);
      d.setDate(1);
      d.setMonth(Math.floor(d.getMonth() / months) * months);
      for (; d.getTime() <= to; d.setMonth(d.getMonth() + months)) if (d.getTime() >= from) ticks.push(d.getTime());
    }
    return { ticks, monthly: step >= 28, yearly: span > 300 };
  }

  /**
   * opts: { history, from, to, currency, height, compact, trackStart }
   * Rend dans `container` (doit être position:relative).
   */
  function render(container, opts) {
    container.textContent = '';
    const { history, currency } = opts;
    const compact = !!opts.compact;
    const W = Math.max(container.clientWidth || opts.width || 600, 120);
    const H = opts.height || (compact ? 34 : 260);
    const pad = compact ? { l: 1, r: 1, t: 3, b: 3 } : { l: 58, r: 14, t: 22, b: 26 };
    const from = opts.from, to = opts.to;

    const segs = segments(history, from, to);
    const vals = [];
    for (const s of segs) {
      if (s.h.a === false) continue;
      if (s.h.p != null) vals.push(s.h.p);
      if (s.h.l != null && !compact) vals.push(s.h.l);
    }

    const svg = el('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'yt-svg' }, container);
    if (!vals.length) {
      if (!compact) {
        const t = el('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'yt-empty' }, svg);
        t.textContent = 'Pas encore de données sur cette période';
      }
      return;
    }

    let yMin, yMax, yStep;
    if (compact) {
      yMin = Math.min(...vals);
      yMax = Math.max(...vals);
      if (yMax - yMin < 0.01) { yMin -= 1; yMax += 1; }
    } else {
      yStep = niceStep(Math.max(...vals) * 1.1 || 1, 6);
      yMin = 0;
      yMax = Math.ceil((Math.max(...vals) * 1.08) / yStep) * yStep;
    }
    const X = (t) => +(pad.l + ((t - from) / (to - from)) * (W - pad.l - pad.r)).toFixed(1);
    const Y = (v) => +(pad.t + (1 - (v - yMin) / (yMax - yMin)) * (H - pad.t - pad.b)).toFixed(1);
    const y0 = Y(yMin);

    // Grille
    if (!compact) {
      for (let v = 0; v <= yMax + 1e-9; v += yStep) {
        el('line', { x1: pad.l, x2: W - pad.r, y1: Y(v), y2: Y(v), class: 'yt-grid' }, svg);
        const t = el('text', { x: pad.l - 8, y: Y(v) + 4, 'text-anchor': 'end', class: 'yt-axis' }, svg);
        t.textContent = F.money(v, currency, { compact: true });
      }
      const { ticks, monthly, yearly } = dayTicks(from, to, Math.max(3, Math.floor((W - pad.l - pad.r) / 80)));
      for (const t of ticks) {
        el('line', { x1: X(t), x2: X(t), y1: pad.t, y2: y0, class: 'yt-grid yt-grid-v' }, svg);
        const lbl = el('text', { x: X(t), y: H - 7, 'text-anchor': 'middle', class: 'yt-axis' }, svg);
        lbl.textContent = monthly
          ? new Date(t).toLocaleDateString('fr-FR', { month: 'short', year: yearly ? '2-digit' : undefined })
          : F.date(t);
      }
      el('rect', { x: pad.l, y: pad.t, width: W - pad.l - pad.r, height: y0 - pad.t, class: 'yt-frame' }, svg);
    }

    // Dégradé de remplissage
    const gid = 'ytg' + Math.random().toString(36).slice(2, 8);
    const defs = el('defs', {}, svg);
    const lg = el('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    el('stop', { offset: '0%', 'stop-color': COLORS.fill, 'stop-opacity': compact ? 0.25 : 0.28 }, lg);
    el('stop', { offset: '100%', 'stop-color': COLORS.fill, 'stop-opacity': 0.03 }, lg);

    // Indisponible
    for (const s of segs) {
      if (s.h.a !== false) continue;
      el('rect', { x: X(s.t0), y: pad.t, width: Math.max(X(s.t1) - X(s.t0), 1), height: y0 - pad.t, class: 'yt-na' }, svg);
    }

    el('path', { d: areaPath(segs, X, Y, y0), fill: `url(#${gid})` }, svg);
    if (!compact) {
      el('path', { d: stepPath(segs, 'l', X, Y), class: 'yt-line-list' }, svg);
    }
    el('path', { d: stepPath(segs, 'p', X, Y), class: 'yt-line-price' }, svg);

    if (compact) return;

    // Début du suivi
    if (opts.trackStart && opts.trackStart > from && opts.trackStart < to) {
      const x = X(opts.trackStart);
      el('line', { x1: x, x2: x, y1: pad.t, y2: y0, class: 'yt-start' }, svg);
      const t = el('text', { x: x, y: pad.t - 7, 'text-anchor': x > W - 90 ? 'end' : 'middle', class: 'yt-axis yt-start-lbl' }, svg);
      t.textContent = 'Suivi démarré';
    }

    // Dernier point
    const last = segs[segs.length - 1];
    if (last && last.h.a !== false && last.h.p != null) {
      el('circle', { cx: X(last.t1), cy: Y(last.h.p), r: 3.5, class: 'yt-dot' }, svg);
    }

    // Survol
    const cross = el('line', { y1: pad.t, y2: y0, class: 'yt-cross', visibility: 'hidden' }, svg);
    const marker = el('circle', { r: 4, class: 'yt-dot', visibility: 'hidden' }, svg);
    const tip = document.createElement('div');
    tip.className = 'yt-tip';
    container.appendChild(tip);
    const hit = el('rect', { x: pad.l, y: pad.t, width: W - pad.l - pad.r, height: y0 - pad.t, fill: 'transparent' }, svg);
    hit.addEventListener('mousemove', (ev) => {
      const r = svg.getBoundingClientRect();
      const x = ev.clientX - r.left;
      const t = from + ((x - pad.l) / (W - pad.l - pad.r)) * (to - from);
      const s = segs.find((s) => t >= s.t0 && t <= s.t1);
      if (!s) return hide();
      cross.setAttribute('x1', x);
      cross.setAttribute('x2', x);
      cross.setAttribute('visibility', 'visible');
      if (s.h.a !== false && s.h.p != null) {
        marker.setAttribute('cx', x);
        marker.setAttribute('cy', Y(s.h.p));
        marker.setAttribute('visibility', 'visible');
      } else marker.setAttribute('visibility', 'hidden');
      tip.innerHTML = '';
      const add = (cls, txt) => { const d = document.createElement('div'); d.className = cls; d.textContent = txt; tip.appendChild(d); };
      add('yt-tip-date', F.dateTime(t));
      if (s.h.a === false) add('yt-tip-na', 'Indisponible');
      else {
        add('yt-tip-price', 'Prix : ' + F.money(s.h.p, currency));
        if (s.h.l != null) add('yt-tip-list', 'Prix barré : ' + F.money(s.h.l, currency) + ' (−' + Math.round((1 - s.h.p / s.h.l) * 100) + ' %)');
      }
      tip.style.display = 'block';
      const tw = tip.offsetWidth;
      let left = x + 12;
      if (left + tw > W - 4) left = x - tw - 12;
      tip.style.left = Math.max(left, 0) + 'px';
      tip.style.top = pad.t + 6 + 'px';
    });
    const hide = () => {
      cross.setAttribute('visibility', 'hidden');
      marker.setAttribute('visibility', 'hidden');
      tip.style.display = 'none';
    };
    hit.addEventListener('mouseleave', hide);
  }

  g.YTChart = { render, COLORS };
})(typeof self !== 'undefined' ? self : globalThis);
