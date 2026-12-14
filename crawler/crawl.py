#!/usr/bin/env python3
"""Collecte quotidienne des prix de la catégorie Skin Care de YesStyle (France / EUR).

Parcourt les pages de liste (100 produits par page) et met à jour un historique
« seulement les changements » réparti en 256 fichiers JSON (shards), plus un résumé
pour la page Explorer.

Usage : python3 crawl.py --data ../site/data [--time-budget 150] [--max-pages N] [--delay 55]

Le parcours reprend là où il s'était arrêté (curseur dans meta.json) : si YesStyle
ralentit la collecte, un cycle complet peut s'étaler sur plusieurs exécutions.
Aucune dépendance externe (bibliothèque standard uniquement).
"""
import argparse
import gzip
import json
import math
import os
import random
import re
import signal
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
# Après un refus (429), YesStyle bloque un moment : les essais rapprochés prolongent le blocage.
BACKOFF = [120, 240, 480, 900]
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
    def __init__(self, msg, retry_after=None):
        super().__init__(msg)
        self.retry_after = retry_after


class Stop(Exception):
    """Arrêt demandé (budget de temps dépassé ou signal d'annulation)."""


class Pacer:
    """Rythme adaptatif : ralentit après un refus (429/403), réaccélère doucement ensuite."""

    def __init__(self, base, deadline):
        self.base = base
        self.delay = base
        self.deadline = deadline
        self.ok_streak = 0
        self.refusals = 0

    def sleep(self, seconds):
        if self.deadline and time.time() + seconds > self.deadline:
            raise Stop("budget de temps atteint")
        time.sleep(seconds)

    def success(self):
        self.ok_streak += 1
        if self.ok_streak >= 8 and self.delay > self.base:
            self.delay = max(self.base, self.delay / 1.25)
            self.ok_streak = 0
            self.ok_streak = 0

    def refused(self):
        self.refusals += 1
        self.ok_streak = 0
        self.delay = min(self.delay * 1.3, 150)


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
            ra = e.headers.get("Retry-After") if e.headers else None
            raise RetryableError(f"HTTP {e.code}", int(ra) if ra and ra.isdigit() else None)
        raise
    except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
        raise RetryableError(str(e))


def fetch_with_retry(pn, pacer):
    retry_after = 0
    for wait in [0] + BACKOFF:
        if wait:
            wait = max(wait, retry_after)
            log(f"  page {pn}: nouvel essai dans {wait}s (rythme : 1 page / {pacer.delay:.0f}s)")
            pacer.sleep(wait)
        try:
            html = fetch_page(pn)
            pacer.success()
            return html
        except RetryableError as e:
            log(f"  page {pn}: {e}")
            pacer.refused()
            retry_after = min(e.retry_after or 0, 900)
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


def save(data_dir, db, meta, run=None):
    shards = {}
    for pid, e in db.items():
        shards.setdefault(shard_of(pid), {})[pid] = e
    for name in (f"{i:02x}" for i in range(NSHARDS)):
        write_json(os.path.join(data_dir, "shards", name + ".json"), shards.get(name, {}))
    summary = [summarize(pid, e) for pid, e in db.items() if e["h"]]
    write_json(os.path.join(data_dir, "summary.json"), {
        "run": int(time.time()), "country": EXPECT_COUNTRY, "currency": EXPECT_CURRENCY,
        "fields": SUMMARY_FIELDS, "products": summary,
    })
    if run:
        meta["runs"] = ([run] + meta.get("runs", []))[:60]
        meta["last"] = run
    meta.update({"products": len(db), "shards": NSHARDS, "category": CATEGORY,
                 "country": EXPECT_COUNTRY, "currency": EXPECT_CURRENCY})
    write_json(os.path.join(data_dir, "meta.json"), meta)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True, help="dossier des données (shards/, summary.json, meta.json)")
    ap.add_argument("--max-pages", type=int, default=0, help="limite de pages (tests ; ignore la reprise)")
    ap.add_argument("--delay", type=float, default=55.0, help="pause minimale entre deux pages (s)")
    ap.add_argument("--time-budget", type=float, default=0, help="durée max en minutes ; on enregistre et on s'arrête proprement")
    ap.add_argument("--checkpoint", type=int, default=25, help="enregistrer toutes les N pages")
    args = ap.parse_args()

    os.makedirs(os.path.join(args.data, "shards"), exist_ok=True)
    db = load_db(args.data)
    meta_path = os.path.join(args.data, "meta.json")
    meta = json.load(open(meta_path)) if os.path.exists(meta_path) else {}
    log(f"{len(db)} produits déjà connus")

    started = time.time()
    pacer = Pacer(args.delay, started + args.time_budget * 60 if args.time_budget else None)

    def on_signal(signum, frame):
        raise Stop(f"signal {signum}")
    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)

    # Reprise : un « cycle » = un parcours complet, qui peut s'étaler sur plusieurs exécutions.
    test_mode = bool(args.max_pages)
    cur = {} if test_mode else (meta.get("cursor") or {})
    pn = cur.get("page", 1)
    cycle_start = cur.get("cycleStart") or int(started)
    first_page = pn
    if pn > 1:
        log(f"reprise du cycle commencé {time.strftime('%d/%m %H:%M', time.gmtime(cycle_start))} UTC à la page {pn}")

    seen, changed, pages, total, gone = set(), 0, 0, 0, 0
    status = "en cours"
    try:
        while True:
            if test_mode and pages >= args.max_pages:
                status = "limite de test"
                break
            html = fetch_with_retry(pn, pacer)
            if html is None:
                status = f"abandon page {pn} (refus répétés)"
                break
            country, currency, total, products = parse_listing(html)
            if country != EXPECT_COUNTRY or currency != EXPECT_CURRENCY:
                log(f"ERREUR : région {country}/{currency} au lieu de {EXPECT_COUNTRY}/{EXPECT_CURRENCY}, rien n'est enregistré")
                sys.exit(2)
            pages += 1
            now = int(time.time())
            for obs in products:
                if obs["pid"] not in seen:
                    seen.add(obs["pid"])
                    changed += update(db, obs, now)
            expected = math.ceil(total / 100) if total else 0
            if pages == 1 or pn % 10 == 0:
                log(f"page {pn}/{expected} · {len(seen)} produits vus · {changed} changements · {pacer.refusals} refus")
            if not products or (expected and pn >= expected):
                status = "cycle terminé"
                break
            pn += 1
            if not test_mode:
                meta["cursor"] = {"page": pn, "cycleStart": cycle_start}
                if pages % args.checkpoint == 0:
                    save(args.data, db, meta)
                    log("  (sauvegarde intermédiaire)")
            pacer.sleep(pacer.delay + random.random() * 2)
    except Stop as e:
        status = f"arrêt : {e}"
        log(f"arrêt demandé ({e}), enregistrement…")
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        signal.signal(signal.SIGINT, signal.SIG_IGN)

    if status == "cycle terminé" and not test_mode:
        # Produits absents de toute la liste pendant ce cycle -> marqués « disparus »
        in_cycle = sum(1 for e in db.values() if e.get("s", 0) >= cycle_start)
        if total and in_cycle >= 0.9 * total:
            for e in db.values():
                if e.get("s", 0) < cycle_start and e["h"] and e["h"][-1][1] is not None:
                    e["h"].append([int(time.time()), None, None])
                    gone += 1
        meta["cursor"] = {"page": 1, "cycleStart": None}
        meta["lastCycle"] = {"start": cycle_start, "end": int(time.time()), "seen": in_cycle, "total": total}
    elif not test_mode:
        meta["cursor"] = {"page": pn, "cycleStart": cycle_start}

    if not seen:
        log(f"aucun produit collecté ({status}), rien n'est enregistré")
        sys.exit(1)

    run = {"t": int(started), "firstPage": first_page, "pages": pages, "seen": len(seen), "total": total,
           "changed": changed, "gone": gone, "status": status, "complete": status == "cycle terminé",
           "refusals": pacer.refusals, "seconds": round(time.time() - started)}
    save(args.data, db, meta, run)
    log(f"terminé ({status}) : pages {first_page}→{pn}, {len(seen)} produits vus / {total} annoncés, "
        f"{changed} changements, {gone} disparus, {pacer.refusals} refus, {len(db)} au total")


if __name__ == "__main__":
    main()
