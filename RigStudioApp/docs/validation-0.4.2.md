# RigStudio 0.4.2 — pictogrammes Valeton GP-150

Demande du 24 octobre 2026 : utiliser le catalogue graphique Valeton fourni en
capture pour représenter les modules GP-150.

## Réalisation

Les 24 PNG originaux ont été retrouvés dans Valeton Suite : 12 familles, chacune
active ou désactivée. Ils sont copiés sans modification, transparence conservée.
Provenance et SHA-256 : `src/assets/valeton-gp150/provenance.json`.
Les images sont embarquées par Vite dans l'application ; aucune lecture de
`Program Files`, connexion Internet ou présence de Valeton Suite n'est requise.

L'identifiant natif détermine la famille, indépendamment de la langue et du nom
personnalisé du bloc : PRE, WAH, DST, NAM, AMP, NR, CAB, EQ, MOD, DLY, RVB, VOL.
Le module natif 3, historiquement nommé N→S, utilise bien le pictogramme NAM de
la capture. L'état bypass sélectionne le PNG désactivé ; un modèle None reste
visuellement désactivé. Les noms exacts et réglages restent distincts des images
de familles, notamment pour les captures NAM et IR.

Affichage dans le catalogue, la chaîne éditable, la comparaison des deux variantes
et le récapitulatif d'export. Aucun changement des fichiers PRST, des algorithmes
d'adaptation ou de la bibliothèque personnelle.

## Vérifications exécutées

- Compilation TypeScript/Vite/Electron réussie ; les 24 PNG figurent dans `dist`.
- Traductions vérifiées dans les sept langues, aucune chaîne manquante.
- Suite : 232 tests réussis, 1 ignoré, 0 échec (`artifacts/tests-0.4.2.log`).
- Test Electron sous `file://`, bibliothèque isolée : les 12 familles sont
  réellement chargées dans le catalogue, 236 illustrations de modèles contrôlées.
- Variantes GP-150 interne et NAM : modèles et images correspondent dans la
  chaîne, la comparaison et le récapitulatif d'export. Bypass basculé réellement
  dans l'interface, image on/off vérifiée puis état initial restauré.
- Édition, annuler/rétablir, enregistrement et rechargement des quatre variantes
  HeadRush/GP-150 restent fonctionnels. Versions voisines et original conservés.
- Captures de la chaîne et de la comparaison examinées visuellement.
- Aucun appel IA ou réseau, aucune écriture matérielle ni base personnelle utilisée.

Rapport et captures :
`artifacts/workbench-ui-704a131f-df2d-443d-bab0-e0b05ce111d2/`.

Cette vérification concerne la présentation, pas une nouvelle qualification sonore.

## Livraison

Installateur : `release/0.4.2/RigStudio Setup 0.4.2.exe`, 132 079 078 octets.
SHA-256 : `fa085955daedf9c9ad8c5570330134b6a89d2e31ba513488a221188f785cf0be`.
Le contrôle du paquet vérifie 29 fichiers applicatifs, dont les 24 pictogrammes,
80 fichiers natifs et 5 références. Tous correspondent à la construction ;
aucune donnée personnelle incluse. Preuve : `artifacts/release-0.4.2-proof.json`.
L'installateur n'a pas été exécuté sur l'application personnelle ouverte.

```powershell
pixi run check-translations
pixi run test
pixi run test-workbench-ui
pixi run package
pixi run node scripts/verify-release.mjs
```
