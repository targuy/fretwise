# RigStudio 0.4.3 — illustrations HeadRush et réglages des fuzz

## Problème observé

La capture utilisateur indique « Paramètre inconnu : Fuzz ». La trace de génération
rejetée confirme que Tri Fuzz était proposée à l'IA et sélectionnée par celle-ci.
La réponse utilisait `Fuzz`, `Distortion` et `Cutoff`, absents de ce modèle. Il ne
s'agissait donc pas d'une absence de fuzz dans le catalogue.

Inspection GET du Core connecté, firmware `5.2.0.2a405ee`, et comparaison du
catalogue embarqué : les trois familles et leurs secondes instances sont présentes.
La liste live annonce 278 identifiants : 275 figurent dans le catalogue embarqué.
Les écarts sont `Empty Slot` (emplacement vide), `ReValver Amp 2` et `C-Verb 2`
(déjà signalés indisponibles faute de métadonnées qualifiées). Aucune fuzz manquante,
aucune entrée embarquée absente du Core. Relevé :
`artifacts/headrush-blocks-live-20261024.json`.

| Modèle | Contrôles musicaux natifs |
|---|---|
| Tri Fuzz | Volume, Sustain, Tone |
| Round Fuzz | Volume, Fuzz |
| Oct Fuzz | Volume, Drive (libellé affiché « Fuzz ») |

Le sélecteur natif In-Bus est également conservé. Aucun alias de paramètre n'est
inventé et aucune équivalence musicale avec une pédale physique n'est déduite des
images. Relevé : `artifacts/headrush-fuzz-live-20261024.json`.

## Changements

- 322 illustrations originales récupérées en lecture seule depuis l'éditeur du
  Core : 139 familles de blocs, plus les modèles d'amplis et baffles. Toutes les
  images demandées sont disponibles ; les 275 entrées du catalogue sont couvertes.
- Images copiées sans modification, provenance, firmware et SHA-256 dans
  `src/assets/headrush/manifest.json`. Fonctionnement hors connexion après installation.
- Catalogue : image de famille. Chaîne, comparaison et export : image du modèle
  Type/CabType effectivement sélectionné. Bypass représenté par un filtre gris.
- Clés exactes exposées directement dans le contexte IA compact, avec distinction
  des noms natifs et libellés affichés. Descriptions distinctes des trois fuzz.
- Une réponse contenant des clés HeadRush inconnues peut être corrigée une seule
  fois par le fournisseur avec la proposition initiale et les clés autorisées.
  Les deux essais sont tracés. Une seconde erreur reste refusée ; aucune suppression
  silencieuse d'un réglage ni nouvelle tentative d'écriture matérielle.
  La correction doit conserver les identifiants des blocs, leur ordre, leur activation
  et leurs ressources ; supprimer ou remplacer la fuzz pour masquer l'erreur est refusé.

## Vérifications

- Suite complète : 238 tests réussis, 1 ignoré, 0 échec (`artifacts/tests-0.4.3.log`).
- Descriptions et interface contrôlées dans les sept langues, aucune traduction manquante.
- Rejeu contrôlé de la réponse fautive : correction acceptée, deuxième réponse invalide
  refusée, conservation de la chaîne et des deux traces. Aucun nouvel appel après
  erreur réseau/authentification/quota, archivage impossible ou échec natif.
- Clic réel sur la génération des variantes dans Electron : GP-150 et HeadRush,
  attente, sauvegarde et message d'échec visibles. Réponses fournisseur simulées ;
  interface, passerelle, moteur et base isolée réellement exécutés
  (`artifacts/adaptation-actions-0.4.3.log`).

- Trois tests d'images : 275 entrées de catalogue, tous les modèles ampli/baffle,
  322 entrées de provenance, signatures WebP et SHA-256.
- Moteur natif réel : les six modules de fuzz compilent chacun avec ampli et baffle
  explicites, sans communication matérielle (`artifacts/headrush-fuzz-native-0.4.3.json`).
- Test Electron isolé : 275 images de blocs HeadRush chargées, fuzz visibles dans
  catalogue/chaîne/variantes/export, bascule bypass et changement du modèle d'ampli
  reflétés dans les images. Édition, sauvegarde, rechargement et GP-150 préservés.
- Captures vérifiées visuellement dans
  `artifacts/workbench-ui-7535a3d0-84dc-4414-b771-3a3557b80e50/`.
- Aucune bibliothèque personnelle modifiée, aucun appel IA payant, aucune écriture
  sur le HeadRush. Les seules lectures réseau concernent identité, métadonnées et images.

Le message « aucune capture NAM installée et qualifiée » de la capture utilisateur
n'est pas reproduit avec la bibliothèque actuellement enregistrée : audit en lecture
seule de la politique existante, 106 NAM et 300 IR HeadRush éligibles, dont le JCM800
de référence. Cela ne prouve pas le contenu qui était chargé en mémoire lors de la
capture. Aucune correction d'inventaire n'est revendiquée ni appliquée.

Ces contrôles valident les données, l'affichage et la compilation, sans qualification sonore.

## Installateur

`release/0.4.3/RigStudio Setup 0.4.3.exe` — 133 781 373 octets.
SHA-256 : `0a4adad551f78c10632a7c9225b51758740922b4339acf235b3355137d85a320`.
Le paquet correspond à la construction : 237 fichiers applicatifs, 80 fichiers
natifs, 5 références. Les petites images sont intégrées dans le JavaScript par
Vite ; les autres sont des fichiers locaux. Aucune donnée personnelle incluse.
Preuve : `artifacts/release-0.4.3-proof.json`. Installateur construit et contrôlé,
sans installation forcée ni fermeture de la session utilisateur ouverte.
