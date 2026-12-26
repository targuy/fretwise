# RigStudio 0.4.7 — illustrations génériques inspirées de Valeton

## Réalisation

30 pictogrammes PNG transparents, 256 × 256 pixels, remplacent les images filtrées
dans la représentation générique. Les sujets proviennent des originaux HeadRush,
redessinés avec l'outil intégré de génération d'images selon les trois captures
Valeton fournies : boîtiers propres, boutons ronds, interrupteurs métalliques et
grilles lisibles. Les 27 références explicites et les trois catégories supplémentaires
(réverbération, ampli, cabinet) sont couvertes.

Le manifeste `src/assets/generic-illustrated/manifest.json` associe chaque image à
l'empreinte de son original. Atlas, rectangles de découpe et consigne conservés sous
`design/generic-illustrated/`. Le traitement local ne fait que découper, centrer et
redimensionner les images ; aucun filtrage des couleurs. Les anciennes copies SVG
restent conservées dans le dépôt mais ne sont plus chargées par le rendu générique.
Les pictogrammes natifs HeadRush/GP-150 sont inchangés. Aucun changement audio,
de paramètres, d'inventaire ou d'adaptation IA.

## Contrôles

- 255 tests TypeScript réussis, 1 ignoré, aucun échec.
- Vérification des 30 fichiers : hashes, PNG RGBA, dimensions, provenance exacte
  des originaux et couverture des références/catégories. Isolation des identités
  natives HeadRush, Valeton et TONE3000 conservée.
- Compilation réussie. Contrôle Electron avec données isolées : 27 illustrations
  génériques dans catalogue, chaîne, bypass et comparaisons ; images matérielles
  et résumé d'export conservés. Deux chaînes visibles ensemble à 1366 × 768.
- Inspection visuelle des 30 dessins et de leur affichage dans l'application.
  Deux rectangles d'amplis ont été resserrés pour exclure le bord du voisin.
- Aucune base personnelle modifiée, aucune requête matérielle. La génération
  d'images est une opération de création des assets ; aucun appel distant au runtime.

Preuves locales : `artifacts/generic-valeton-style.png`,
`artifacts/workbench-ui-c728d9a3-29c7-463e-9e5d-bdfe069b62b4/`,
`artifacts/tests-0.4.7.log`, `artifacts/release-0.4.7-proof.json`.

## Livraison

Installateur : `release/0.4.7/RigStudio Setup 0.4.7.exe`.
135 934 972 octets. SHA256 :
`807f91d2d4bb16fd8a49cd089bc8e57144d5d03b2d20f48432c7414ce46812fe`.
267 fichiers applicatifs, 80 fichiers natifs et 5 références GP-150 vérifiés contre
la compilation. Aucune donnée personnelle embarquée. Installation non exécutée ici.
