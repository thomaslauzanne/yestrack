// Extraction des données produit depuis une page YesStyle.
// Partagé entre le content script (DOM) et le service worker (HTML brut).
(function (g) {
  // "19,51 €" / "US$1,234.50" / "₩12,000" / "£9.99" -> nombre
  function parsePrice(s) {
    if (s == null) return null;
    if (typeof s === 'number') return isFinite(s) ? s : null;
    s = String(s).replace(/[^\d.,]/g, '');
    if (!s) return null;
    const last = Math.max(s.lastIndexOf(','), s.lastIndexOf('.'));
    if (last >= 0) {
      const decimals = s.length - last - 1;
      if (decimals === 1 || decimals === 2) {
        const n = parseFloat(s.slice(0, last).replace(/[.,]/g, '') + '.' + s.slice(last + 1));
        return isFinite(n) ? n : null;
      }
    }
    const n = parseFloat(s.replace(/[.,]/g, ''));
    return isFinite(n) ? n : null;
  }

  function flatten(d) {
    if (!d) return [];
    if (Array.isArray(d)) return d.flatMap(flatten);
    if (d['@graph']) return flatten(d['@graph']);
    return [d];
  }

  // ldObjects : objets JSON-LD déjà parsés. Renvoie une observation ou null.
  function productFromLd(ldObjects, pid) {
    for (const x of ldObjects.flatMap(flatten)) {
      if (!x || x['@type'] !== 'Product') continue;
      const offers = [].concat(x.offers || []);
      const offer = offers.find((o) => String(o.sku) === String(pid)) || (pid == null ? offers[0] : null);
      if (!offer) continue;
      const price = parsePrice(offer.price);
      if (price == null) continue;
      const brand = typeof x.brand === 'string' ? x.brand : x.brand && x.brand.name;
      return {
        pid: String(offer.sku || pid),
        name: x.name || offer.name || '',
        option: offer.name && offer.name !== x.name ? (offer.name.match(/\(option: (.*)\)$/) || [])[1] || '' : '',
        brand: brand || '',
        image: Array.isArray(x.image) ? x.image[0] : x.image || '',
        price,
        currency: offer.priceCurrency || '',
        available: !/OutOfStock|SoldOut|Discontinued/i.test(offer.availability || ''),
        rating: x.aggregateRating ? x.aggregateRating.ratingValue : null,
      };
    }
    return null;
  }

  function listPriceFromHtml(html) {
    const i = html.indexOf('productOptionInfoData');
    if (i < 0) return null;
    const m = html.slice(i, i + 4000).match(/\\?"listPrice\\?"\s*:\s*\\?"([^"\\]*)/);
    return m ? parsePrice(m[1]) : null;
  }

  function parseProductHtml(html, pid) {
    const ld = [];
    const re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g;
    let m;
    while ((m = re.exec(html))) {
      try { ld.push(JSON.parse(m[1])); } catch (e) { /* ignoré */ }
    }
    const obs = productFromLd(ld, pid);
    if (!obs) return null;
    const list = listPriceFromHtml(html);
    obs.list = list != null && list > obs.price ? list : null;
    return obs;
  }

  function pidFromUrl(url) {
    const m = String(url).match(/info\.html\/pid\.(\d+)/);
    return m ? m[1] : null;
  }

  function canonicalUrl(url) {
    try {
      const u = new URL(url);
      return u.origin + u.pathname;
    } catch (e) {
      return url;
    }
  }

  g.YTParse = { parsePrice, productFromLd, parseProductHtml, listPriceFromHtml, pidFromUrl, canonicalUrl };
})(typeof self !== 'undefined' ? self : globalThis);
