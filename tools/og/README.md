# Cartes de partage

Les deux accueils utilisent `docs/aria-share-fr.jpg` et `docs/aria-share-en.jpg`
(1200 × 630). Le gabarit `share.html` reprend la capture publique de l’application.
Les articles conservent les visuels des présentations animées.

Régénération depuis la racine du dépôt, avec Node 22 et Chrome :

```sh
node tools/check_browser.mjs --render-share
cp work/browser-check/aria-share-{fr,en}.jpg docs/
```

Sur Mac, `CHROME_BIN` peut pointer vers `Google Chrome.app/Contents/MacOS/Google Chrome`.
Relire les deux rendus avant de les publier. Les vidéos et les anciens liens d’image
conservent leurs ressources.
