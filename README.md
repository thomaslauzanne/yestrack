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

`.github/workflows/crawl.yml` tourne tous les jours vers 5 h (heure de Paris) :

1. récupère l'historique existant (branche `data`) ;
2. lance `crawler/crawl.py` : parcourt les ≈ 311 pages de la catégorie Skin Care, triées par nouveautés
   (100 produits par page, pause de 4 à 6 s entre deux pages, et nouvelle tentative avec attente si YesStyle répond 429) ;
3. réécrit la branche `data` en **un seul commit** (le dépôt ne grossit pas) ;
4. publie sur GitHub Pages : `index.html` (Explorer), `data/summary.json`, `data/shards/xx.json`, `data/meta.json`.

**France / EUR forcés** : les machines GitHub sont aux États-Unis. Le collecteur envoie les cookies
`coid=74` (France) et `tcurrency=5` (EUR), et **refuse d'enregistrer** si la page n'est pas en France/EUR.

**Lancer à la main** : onglet *Actions* → *Collecte des prix Skin Care* → *Run workflow*
(le champ « max_pages » permet de faire un petit essai, par exemple `3`).

**Tester en local** :

```bash
python3 crawler/crawl.py --data /tmp/yestrack-data --max-pages 2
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
