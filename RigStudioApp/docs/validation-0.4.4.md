# RigStudio 0.4.4 — ordre de la chaîne HeadRush

## Cause et correction

Le compilateur embarqué appliquait une convention historique de disposition MIDI :
ampli en slot 6, cabinet en slot 7, fuzz et égaliseur dans les emplacements libres
à partir du slot 8. La relecture comparait le Core à ce plan réordonné, pas à
l'intention affichée dans RigStudio. Le contrôle pouvait donc réussir malgré une
chaîne musicalement différente.

Le contrat `rigstudio.headrush.binding.v1`, avec `chainOrder: as-listed`, place
désormais les blocs dans leur ordre de définition, aux slots 1 à N, et prépare
explicitement un routage série. Validation, export, aperçu et provisioning utilisent
le même compilateur. Les lecteurs historiques refusent ce nouveau schéma ; les
anciens documents FretWise v1/v2 gardent leur signification originale.

L'export et l'aperçu comparent aussi le plan natif à la chaîne éditée. L'aperçu
affiche les positions et identités natives réellement préparées. Avant sauvegarde,
le moteur exige les modules attendus, des emplacements restants vides et un routage
série confirmé. Les limites de 14 blocs, doublons, modèles, paramètres et fichiers
NAM/IR restent contrôlées. Aucun réordonnancement musical automatique n'est imposé :
un égaliseur placé volontairement après l'ampli y reste.

Les adaptations du moteur sont reproductibles via
`scripts/headrush-order-adaptations.json` ; `native/provenance.json` conserve les
empreintes sources et celles du snapshot précédent. Aucun fichier du moteur
FretWise parent n'a été modifié pour cette correction.

## Vérifications

- Suite TypeScript : 241 tests réussis, 1 ignoré, aucun échec.
- Suite native : 51 tests réussis. Couverture de la compilation, de l'aperçu et
  du vrai chemin de provisioning sur transport simulé, avec déplacement d'instances,
  passage d'un routage parallèle à série et relecture avant sauvegarde.
- Régressions : fuzz → EQ → ampli → cabinet ; ordre volontairement différent ;
  bypass ; 14/15 blocs ; doublons/twins ; capture NAM sans cabinet ajouté ; refus
  d'un ancien placement, d'un routage incorrect et d'une relecture divergente.
- Contrôle TypeScript et traductions dans les sept langues réussi.
- Revue indépendante du contrat, de la relecture et de la reproductibilité des
  cinq adaptations natives.
- Exécutable natif livré : les six instances de fuzz passent avec EQ → ampli →
  cabinet ; leur ordre inversé volontairement est également conservé
  (`artifacts/headrush-fuzz-native-0.4.4.json`). Vérification du moteur déplacé,
  sans Python installé ni chemin du projet : réussie.
- Contrôle Electron isolé de l'atelier réussi, sans requête réseau ni accès à la
  bibliothèque personnelle (`artifacts/workbench-0.4.4.log`).

Le 24 octobre 2026, inspection GET du Core `192.168.1.36` : modules, paramètres
et métadonnées du routage compatibles avec le nouveau plan
Round Fuzz → G EQ → Amp → Cab. Preuve locale :
`artifacts/order-live-contract-0.4.4.json`.

Le rig chargé `#RS Satisfaction INT` était modifié (`dirty=true`). Son état observé
contenait Round Fuzz en slot 2, G EQ en slot 3, Amp en slot 6 et ReValver Cab en
slot 7, routage série. Aucun chargement, envoi ou enregistrement matériel n'a été
effectué. Ce relevé décrit l'état courant ; il ne reconstitue pas l'état initial
signalé par l'utilisateur. La conformité acoustique n'est pas évaluée.

## Livraison

Installateur : `release/0.4.4/RigStudio Setup 0.4.4.exe`.
Taille : 133 788 337 octets. SHA256 :
`a33cefc2e53869370ad99d8822f17dea23120d2aed0260463a8767e74572b895`.
Paquet contrôlé contre la compilation : 237 fichiers applicatifs, 80 fichiers
natifs, 5 références GP-150 ; aucune donnée personnelle incluse. Preuve :
`artifacts/release-0.4.4-proof.json`. Installateur construit, non exécuté ici.
Les anciens installateurs et la bibliothèque personnelle sont conservés.
Après installation, refaire l'aperçu puis confirmer l'envoi depuis la version
HeadRush éditée. Les rigs déjà présents sur le Core ne sont pas réécrits automatiquement.
