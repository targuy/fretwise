# RigStudio 0.3.11 — conception indépendante, adaptation aux captures installées

Demande utilisateur du 24 octobre 2026 : séparer la conception musicale initiale
des ressources disponibles, puis donner priorité aux captures pertinentes lors
de l'adaptation HeadRush ou GP-150. Application desktop uniquement ; aucun
changement des modules d'optimisation ou du serveur web FretWise.

## Comportement corrigé

- La conception `reference` reçoit uniquement les équipements musicaux de
  référence. Les lecteurs NAM/IR, inventaires admis/exclus/retenus, installations,
  empreintes de la bibliothèque et métadonnées d'appareil sont absents du contexte
  musical envoyé. La carte de ressources est vide et son empreinte constante.
- Les anciens blocs de capture et notes d'installation sont retirés du contexte
  de régénération. Une ressource supprimée de la bibliothèque ne bloque plus
  cette projection, y compris par l'entrée Electron. L'intention musicale
  explicitement fournie (nom, description, tags) reste conservée. Une source PRST
  attachée reste locale pour permettre une future adaptation/export.
- La validation refuse toute sélection de fichier dans les blocs génériques ou
  leurs alternatives. Aucun arbitrage contre une capture n'est exigé à cette étape.
- L'adaptation d'une copie garde le catalogue natif qualifié, les installations
  confirmées et la priorité NAM/IR pertinente. Les exceptions avec modèles internes
  doivent être motivées ; les contrôles AMP+CAB empêchent ampli/baffle doublés.
- Le contexte `rigstudio.context.v3` identifie les étapes `musical-design` et
  `device-adaptation`. Les traces de décision restent conservées pour chaque étape.

## Back in Black — contrôles reproductibles

Les tests automatisés comparent la requête fournisseur complète avec inventaires
vide, JCM800 installé et Tweed sans rapport : même requête initiale, même catalogue,
aucun fichier sélectionnable. Ils couvrent aussi une capture ancienne supprimée,
le rejet d'une alternative NAM en conception initiale, et la compilation de la
même conception vers HeadRush et GP-150.

Essai fournisseur réel : OpenAI, modèle configuré `gpt-5.6-terra`, recherche web
active, inventaire personnel de 592 fiches. Une conception musicale puis deux
adaptations ont été obtenues ; un premier contrôle d'export HeadRush a échoué
parce que le script n'avait pas initialisé le moteur natif. Après correction du
script, la conception musicale acceptée a été réutilisée et les adaptations
regénérées. Quatre appels fournisseur au total ; aucune réponse rejetée n'a été
transformée artificiellement en génération acceptée.

Conception réelle : accordeur TU-3, Marshall JCM800 2203 et Marshall 1960A 4×12,
avec réglages et distinction explicite entre matériel documenté et approximation
du catalogue. Aucun NAM/IR personnel n'a été transmis à cette première étape.
Le catalogue physique actuel reste limité : il n'inclut pas de fiche Plexi/JTM45.

Adaptations réelles acceptées :

| Cible | Capture sélectionnée | Chaîne active et export |
|---|---|---|
| HeadRush | `Neural Amp Modeler/User/Marshall Jcm800 + V30 1960 - Jcm800.nam` | NAM seul, `Doubling:false`, aucun ampli/baffle/IR ajouté ; binding compilé par moteur embarqué |
| GP-150 | Marshall Jcm800 + V30 1960, slot NAM 8, UID `0x10000007` | NAM et volume, aucun ampli/baffle/IR ajouté ; PRST `BIBNAM`, preset slot 105, structure/CRC contrôlés |

Preuves locales privées (non versionnées) :

- `artifacts/back-in-black-workflow-2026-10-24T09-08-34-441Z/` : conception
  initiale et premier rejet du contrôle HeadRush.
- `artifacts/back-in-black-workflow-2026-10-24T09-10-18-370Z/` : conception
  réutilisée, adaptations, traces, binding HeadRush, `BIBNAM.prst`, `report.json`.
- Binding HeadRush SHA-256 :
  `35d9c2cc794d9161d1d2fd372a79ec57803014ca617750cc6bfc909f615ba57e`.
- PRST GP-150 SHA-256 :
  `1b1a04adc2eac5fd0c3ed47804a83310771f691ae5b7f8cf360dbf21f8da1342`.

Le script autorise uniquement l'action native hors ligne `validate`. Aucun
appareil n'a été interrogé ou modifié pendant cette vérification. L'empreinte
avant/après de la bibliothèque personnelle est identique. Ces résultats valident
le choix logiciel, les liaisons et les exports ; l'import matériel et l'écoute
ne sont pas qualifiés par cet essai.

## Validation et livraison

- 208 tests TypeScript réussis, un ignoré sous Windows faute de privilège symlink.
- 44 tests du moteur natif réussis ; snapshot embarqué de 25 fichiers vérifié.
- Typage de l'application, des tests et du script de contrôle réel réussi.
- Construction Electron/NSIS 0.3.11 réussie. Le code `main.mjs` extrait de
  l'archive applicative est identique au code compilé validé ; version et
  contexte v3 confirmés dans le paquet.
- Contrôles Git de format réussis ; modifications limitées au sous-projet.

Installateur : `release/0.3.11/RigStudio Setup 0.3.11.exe` (131748324 octets).
SHA-256 : `0a936c599222241aaaeaa51c3b313e682dc2559e25cf11489b4208ef5bfa6b58`.
Preuves supplémentaires : `artifacts/workflow-0311-tests.log` et
`artifacts/workflow-0311-package.json`. Installateur prêt, application installée
personnelle non remplacée pendant cette tâche.
