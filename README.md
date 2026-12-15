# YesTrack – Historique des prix YesStyle

Un « Keepa » pour YesStyle, en deux parties :

- **`extension/`** : extension Chrome qui affiche un graphique d'historique sur chaque page produit,
  suit vos produits, et prévient en cas de baisse de prix ou de prix cible atteint.
- **Serveur (GitHub Actions)** : chaque jour, relève le prix de **tous les produits Skin Care**
  (≈ 31 000, prix France en EUR, TVA comprise) et publie l'historique + une page **Explorer** sur GitHub Pages.
  L'extension récupère cet historique automatiquement.

## Installer l'extension

1. Ouvrir `chrome://extensions` et activer le **Mode développeur**
2. **Charger l'extension non empaquetée** → choisir le dossier **`extension/`**
   (si vous aviez chargé l'ancienne version à la racine, supprimez-la et rechargez depuis `extension/`)
3. Épingler l'icône YesTrack

## Le serveur (GitHub Actions + GitHub Pages)

`.github/workflows/crawl.yml` tourne en continu : chaque passage de 2 h 30 relance le suivant dès que ses
données sont enregistrées (même si la publication du site a échoué), et un nouveau cycle démarre dès la fin
du précédent. Le créneau programmé toutes les 4 h ne sert que de filet de sécurité (GitHub le retarde ou le saute souvent) :

1. récupère l'historique existant (branche `data`) ;
2. lance `crawler/crawl.py` : parcourt les ≈ 305 pages de la catégorie Skin Care, triées par nouveautés
   (100 produits par page, **une page par minute environ** : YesStyle refuse au-delà de quelques pages rapprochées).
   Le passage s'arrête proprement au bout de 2 h 30 et enregistre ; le suivant **reprend à la même page**
   (curseur dans `meta.json`). Un cycle complet prend 4 à 5 passages (≈ 11 h), soit ≈ 2 relevés par jour et par produit.
   Sauvegarde intermédiaire toutes les 25 pages ; en cas de refus (429), attente de 2, 4, 8 puis 15 min ;
3. réécrit la branche `data` en **un seul commit** (le dépôt ne grossit pas) ;
4. publie sur GitHub Pages : `index.html` (Explorer), `data/summary.json`, `data/shards/xx.json`, `data/meta.json`.

**France / EUR forcés** : les machines GitHub sont aux États-Unis. Le collecteur envoie les cookies
`coid=74` (France) et `tcurrency=5` (EUR), et **refuse d'enregistrer** si la page n'est pas en France/EUR.

**Lancer à la main** : onglet *Actions* → *Collecte des prix Skin Care* → *Run workflow*
(le champ « max_pages » permet de faire un petit essai, par exemple `3`).

**Tester en local** :

```bash
python3 crawler/crawl.py --data /tmp/yestrack-data --max-pages 2 --delay 60
```

### Format des données

- `data/shards/xx.json` (xx = productId % 256 en hexadécimal) :
  `{ pid: { n: nom, b: marque, v: option, u: url, i: image, f: premier relevé, s: dernier relevé, h: [[t, prix, prixBarré], …] } }`.
  `h` ne garde que les changements ; `t` est en secondes ; un prix `null` veut dire que le produit a disparu de la liste.
- `data/summary.json` : une ligne par produit (prix actuel, min, max, prix précédent…) pour l'Explorer.
- `data/meta.json` : bilan des 60 derniers passages.

## Limites

- L'historique commence au premier passage du serveur (pas d'historique antérieur).
- La liste ne montre qu'une option par produit (ex. « 50ml ») : les autres options ne sont suivies
  que par l'extension, quand vous ouvrez leur page.
- Les codes promo ne sont pas pris en compte.
- Si YesStyle change la structure de ses pages ou bloque les machines GitHub, le workflow échouera
  (vous recevrez un e-mail de GitHub) et il faudra adapter `crawler/crawl.py`.
- Les données publiées sur GitHub Pages sont publiques (ce sont des prix publics).
