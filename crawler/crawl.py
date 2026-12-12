#!/usr/bin/env python3
"""Collecte quotidienne des prix de la catégorie Skin Care de YesStyle (France / EUR).

Parcourt les pages de liste (100 produits par page) et met à jour un historique
« seulement les changements » réparti en 256 fichiers JSON (shards), plus un résumé
pour la page Explorer.

Usage : python3 crawl.py --data ../site/data [--max-pages N] [--delay 4]
Aucune dépendance externe (bibliothèque standard uniquement).
"""
import argparse
import gzip
import json
import math
import os
import random
import re
import sys
import time
import urllib.error
import urllib.request

BASE = "https://www.yesstyle.com"
CATEGORY = "/en/beauty-skin-care/list.html/bcc.15544_bpt.46"
SORT = "158"  # « New Arrivals » : ordre stable (les nouveautés s'ajoutent en tête)
# coid=74 -> France, tcurrency=5 -> EUR : indispensable hors de France (ex. GitHub Actions aux USA)
COOKIES = "coid=74; tcurrency=5; locale=en"
EXPECT_COUNTRY = "France"
EXPECT_CURRENCY = "EUR"
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
BACKOFF = [30, 60, 120, 300, 600]
NSHARDS = 256

RSC_CHUNK = re.compile(r'self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)')


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def parse_price(s):
    if s is None:
        return None
    s = re.sub(r"[^\d.,]", "", str(s))
    if not s:
        return None
    last = max(s.rfind(","), s.rfind("."))
    if last >= 0 and len(s) - last - 1 in (1, 2):
        return round(float(re.sub(r"[.,]", "", s[:last]) + "." + s[last + 1:]), 2)
    return float(re.sub(r"[.,]", "", s))


class RetryableError(Exception):
    pass


def fetch_page(pn):
    url = f"{BASE}{CATEGORY}?pn={pn}&sb={SORT}"
    req = urllib.request.Request(url, headers={
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "en-GB,en;q=0.9,fr;q=0.8",
        "Accept-Encoding": "gzip",
        "Cookie": COOKIES,
    })
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            body = r.read()
            if r.headers.get("Content-Encoding") == "gzip":
                body = gzip.decompress(body)
            return body.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        if e.code in (403, 429) or e.code >= 500:
            raise RetryableError(f"HTTP {e.code}")
        raise
    except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
        raise RetryableError(str(e))


def fetch_with_retry(pn):
    for i, wait in enumerate([0] + BACKOFF):
        if wait:
            log(f"  page {pn}: nouvel essai dans {wait}s")
            time.sleep(wait)
        try:
            return fetch_page(pn)
        except RetryableError as e:
            log(f"  page {pn}: {e}")
    return None


def parse_listing(html):
    """-> (pays, devise, total, [produits])"""
    rsc = "".join(json.loads(c) for c in RSC_CHUNK.findall(html))
    if not rsc:
        raise ValueError("données RSC introuvables (structure de page changée ?)")
    country = (re.search(r'"countryName":"([^"]+)"', rsc) or [None, None])[1]
    currency = (re.search(r'"currencyCode":"(\w+)"', rsc) or [None, None])[1]
    total = int((re.search(r'"totalCount":(\d+)', rsc) or [None, 0])[1])
    i = rsc.find('"products":[')
    if i < 0:
        return country, currency, total, []
    items, _ = json.JSONDecoder().raw_decode(rsc, i + len('"products":'))
    out = []
    for it in items:
        p = it.get("product") or {}
        pid = p.get("productId")
        price = parse_price(p.get("sellPrice"))
        if not pid or price is None:
            continue
        lst = parse_price(p.get("listPrice"))
        out.append({
            "pid": str(pid),
            "n": p.get("name") or "",
            "b": p.get("brandName") or "",
            "v": it.get("variant") or "",
            "u": p.get("url") or "",
            "i": (p.get("images") or {}).get("m") or "",
            "r": p.get("reviewAverageScorePercentage"),
            "c": p.get("reviewRatingCount"),
            "p": price,
            "l": lst if lst and lst > price else None,
        })
    return country, currency, total, out


def shard_of(pid):
    return f"{int(pid) % NSHARDS:02x}"


def load_db(data_dir):
    db = {}
    sd = os.path.join(data_dir, "shards")
    if os.path.isdir(sd):
        for f in os.listdir(sd):
            if f.endswith(".json"):
                with open(os.path.join(sd, f)) as fh:
                    db.update(json.load(fh))
    return db


def write_json(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(obj, fh, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, path)


def update(db, obs, now):
    """Ajoute l'observation ; renvoie True si le prix a changé."""
    e = db.get(obs["pid"])
    if e is None:
        e = db[obs["pid"]] = {"f": now, "h": []}
    for k in ("n", "b", "v", "u", "i", "r", "c"):
        if obs.get(k) not in (None, ""):
            e[k] = obs[k]
    e["s"] = now
    last = e["h"][-1] if e["h"] else None
    if not last or last[1] != obs["p"] or last[2] != obs["l"]:
        e["h"].append([now, obs["p"], obs["l"]])
        return True
    return False


def summarize(pid, e):
    prices = [h[1] for h in e["h"] if h[1] is not None]
    cur = e["h"][-1]
    prev, tc = None, None
    for j in range(len(e["h"]) - 1, 0, -1):
        if e["h"][j][1] != e["h"][j - 1][1] and e["h"][j][1] is not None and e["h"][j - 1][1] is not None:
            prev, tc = e["h"][j - 1][1], e["h"][j][0]
            break
    return [pid, e.get("n", ""), e.get("b", ""), e.get("v", ""), e.get("u", ""), e.get("i", ""),
            cur[1], cur[2], min(prices) if prices else None, max(prices) if prices else None,
            prev, tc, e["f"], e["s"], e.get("r"), e.get("c")]


SUMMARY_FIELDS = ["pid", "name", "brand", "variant", "url", "image", "price", "list", "min", "max",
                  "prev", "changed", "first", "seen", "rating", "reviews"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True, help="dossier des données (shards/, summary.json, meta.json)")
    ap.add_argument("--max-pages", type=int, default=0, help="limite de pages (tests)")
    ap.add_argument("--delay", type=float, default=4.0, help="pause minimale entre deux pages (s)")
    args = ap.parse_args()

    os.makedirs(os.path.join(args.data, "shards"), exist_ok=True)
    db = load_db(args.data)
    log(f"{len(db)} produits déjà connus")

    now = int(time.time())
    started = time.time()
    seen, changed, pages, total, complete = set(), 0, 0, 0, False
    pn = 1
    while True:
        if args.max_pages and pn > args.max_pages:
            break
        html = fetch_with_retry(pn)
        if html is None:
            log(f"abandon à la page {pn} (trop d'échecs)")
            break
        country, currency, total, products = parse_listing(html)
        if country != EXPECT_COUNTRY or currency != EXPECT_CURRENCY:
            log(f"ERREUR : région {country}/{currency} au lieu de {EXPECT_COUNTRY}/{EXPECT_CURRENCY}, rien n'est enregistré")
            sys.exit(2)
        pages += 1
        if not products:
            complete = True
            break
        for obs in products:
            if obs["pid"] in seen:
                continue
            seen.add(obs["pid"])
            changed += update(db, obs, now)
        expected_pages = math.ceil(total / 100) if total else 0
        if pn % 10 == 0 or pn == 1:
            log(f"page {pn}/{expected_pages} · {len(seen)} produits vus · {changed} changements")
        if expected_pages and pn >= expected_pages:
            complete = True
            break
        pn += 1
        time.sleep(args.delay + random.random() * 2)

    if not seen:
        log("aucun produit collecté, rien n'est enregistré")
        sys.exit(1)

    # Disparus de la liste (seulement si le parcours est complet et fiable)
    gone = 0
    if complete and not args.max_pages and total and len(seen) >= 0.9 * total:
        for pid, e in db.items():
            if pid not in seen and e["h"] and e["h"][-1][1] is not None:
                e["h"].append([now, None, None])
                gone += 1

    # Écriture
    shards = {}
    for pid, e in db.items():
        shards.setdefault(shard_of(pid), {})[pid] = e
    for name in (f"{i:02x}" for i in range(NSHARDS)):
        write_json(os.path.join(args.data, "shards", name + ".json"), shards.get(name, {}))

    summary = [summarize(pid, e) for pid, e in db.items() if e["h"]]
    write_json(os.path.join(args.data, "summary.json"), {
        "run": now, "country": EXPECT_COUNTRY, "currency": EXPECT_CURRENCY,
        "fields": SUMMARY_FIELDS, "products": summary,
    })

    meta_path = os.path.join(args.data, "meta.json")
    meta = {}
    if os.path.exists(meta_path):
        with open(meta_path) as fh:
            meta = json.load(fh)
    run = {"t": now, "pages": pages, "seen": len(seen), "total": total, "changed": changed,
           "gone": gone, "complete": complete, "seconds": round(time.time() - started)}
    meta["runs"] = ([run] + meta.get("runs", []))[:60]
    meta.update({"last": run, "products": len(db), "shards": NSHARDS, "category": CATEGORY,
                 "country": EXPECT_COUNTRY, "currency": EXPECT_CURRENCY})
    write_json(meta_path, meta)
    log(f"terminé : {len(seen)} vus / {total} annoncés, {changed} changements, {gone} disparus, {len(db)} au total")


if __name__ == "__main__":
    main()
