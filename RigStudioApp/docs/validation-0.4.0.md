# RigStudio 0.4.0 — validation du 24 octobre 2026

## Résultat fonctionnel

La conception initiale reste indépendante de l'inventaire. HeadRush et GP-150
possèdent deux adaptations persistantes, comparables et éditables : modèles
internes et captures NAM. Les chaînes montrent les identités réellement exportées,
les captures, leurs emplacements, les états et les réglages. Les préférences,
annulation/rétablissement, contraintes natives et historique d'export sont intégrés.

TONE3000 conserve une variante issue du source `.t3kpreset`, avec réglages et bypass
éditables. Modifier topologie ou capture exige toujours une nouvelle source créée
dans le plugin : ces opérations ne sont pas présentées comme prises en charge.

## Campagne réelle Back in Black

Conception réutilisée : `artifacts/back-in-black-workflow-2026-10-24T09-08-34-441Z/musical-design.json`.
Elle contient l'intention musicale et des références physiques, sans capture installée.
L'objectif est une approximation de la rythmique sèche et dynamique, pas une
affirmation sur le matériel historique exact ni une qualification sonore.

Campagne finale : `artifacts/back-in-black-variants-IvDktY/report.json`.
Quatre requêtes réelles au fournisseur configuré, sur un instantané de 592 ressources.
Quatre résultats acceptés, quatre traces archivées ; base personnelle, configuration,
conception et donneurs inchangés. Une première campagne `back-in-black-variants-lAu01G`
a permis de découvrir que les valeurs GP héritées n'étaient pas visibles ; la campagne
finale vérifie leur matérialisation depuis le PRST effectivement composé.

| Appareil | Variante interne | Variante NAM |
| --- | --- | --- |
| HeadRush | `82 Lead 800 100W` + `Michael 1960A 412`, micro `SM57` | `Marshall Jcm800 + V30 1960 - Jcm800.nam`, rôle AMP+CAB, aucun cabinet supplémentaire |
| GP-150 | `UK 50JP` (référence catalogue : Marshall JMP50 Jump) + `UK Basket 4x12` | NAM slot **8**, UID `0x10000007`, volume unitaire et aucun cabinet supplémentaire |

Le choix GP interne diffère du JCM800 de référence. Cette approximation est décrite
dans les notes et décisions de l'adaptation ; le nom affiché est **UK 50JP**, pas
un surnom JCM800 trompeur. L'utilisateur peut changer le modèle et ses réglages.

Le chemin exact HeadRush est
`Neural Amp Modeler/User/Marshall Jcm800 + V30 1960 - Jcm800.nam`.
Les deux recettes HeadRush passent le compilateur embarqué ; le contrôle hors ligne
du NAM exige encore un inventaire connecté, et ne prétend pas établir sa présence.
Le contrôle connecté ci-dessous satisfait cette vérification de présence.

Les deux PRST sont de vrais fichiers de 1 128 octets. Relecture indépendante : UID,
ordre, état individuel, masque global, flottants explicitement édités, CRC et octets
opaques conservés. Slot de preset de test **105** (index fichier 0–199), distinct du
slot NAM **8**. Variante interne : 11 paramètres et masque 80. Variante NAM :
7 paramètres et masque 2056, dont six valeurs NAM réellement héritées à 50,
identifiées comme telles dans la trace.

## Contrôle HeadRush connecté, sans écriture

Preuve : `artifacts/back-in-black-variants-IvDktY/headrush-readonly.json`.
Les deux aperçus sont acceptés sur le Core connecté ; le chemin NAM est résolu
par l'inventaire de l'appareil. Le constructeur du client d'écriture est remplacé
par une fonction qui refuse toute invocation. Aucun transfert n'est effectué.
État avant/après identique ; rig chargé `#RS Back in Black NAM`, non modifié.

Cela prouve l'applicabilité des plans dans cet état connecté. Cela ne prouve ni un
chargement des deux nouvelles variantes, ni leur sauvegarde sur l'appareil, ni leur
son. Le GP-150 n'a pas été interrogé ou modifié pendant cette campagne ; son slot
NAM provient de l'installation déclarée par l'utilisateur. L'import Valeton Suite
et l'écoute restent à effectuer.

## Contrôles logiciels

- Suite TypeScript : **230 réussis, 1 ignoré, 0 échec** ; journal `artifacts/tests-0.4.0.log`.
- Suite moteur natif : **44 tests réussis**.
- Compilation TypeScript, Vite et Electron réussie.
- Traductions des sept langues contrôlées, avec nouveaux libellés et messages.
- Tests adversariaux : variante trompeuse, NAM absent/inconnu, double cabinet,
  modèle requis, changement de nom après aperçu, source immuable, révision périmée,
  préférences atomiques, différences entre sélection IA et usage manuel.
- GP : paramètres hérités effectivement décodés, export identique avant/après
  matérialisation ; modification numérique contrôlée jusqu'aux octets et au CRC.
- Journal d'export : instantanés indépendants des modifications ultérieures, noms
  de fichier et du document séparés, refus d'écraser une entrée existante.

Les scripts UI travaillent dans une bibliothèque isolée sous `artifacts/`, avec IA
et transport matériel désactivés. Ils contrôlent les quatre variantes, édition,
annulation/rétablissement, sauvegarde/réouverture, stabilité des autres versions et
résumé d'export. Les valeurs HeadRush non connues ne sont pas inventées : le test
ouvre les réglages non renseignés et définit explicitement une valeur avant édition.

Preuve UI finale :
`artifacts/workbench-ui-9ce3cb5c-c7e3-42bc-ad6a-b68d3ed0f6b9/workbench-ui-smoke.json`.
Les quatre modifications testées sont Treble HeadRush 61→62, Input NAM HeadRush
défini explicitement à 0 puis modifié à 0,1 dB, Gain GP interne 38→39 et Gain NAM GP
50→51. Les huit captures associées montrent comparaison et éditeur, dont
`valeton-nam-editor.png` avec les six réglages NAM visibles. Aucune de ces modifications
de test n'a été envoyée aux appareils ou enregistrée dans la bibliothèque personnelle.

## Installateur Windows

Livrable : `release/0.4.0/RigStudio Setup 0.4.0.exe`, **131 771 092 octets**.
SHA-256 : `4de2784f3795c0e231acd0485878ac969ecb17f32ad67a15aafa55bf2db0633f`.
Installateur NSIS personnel, sans signature Authenticode (table de certificat vide).

`artifacts/release-0.4.0-proof.json` vérifie la version et l'identité binaire de
cinq fichiers applicatifs compilés, 80 fichiers du moteur natif et cinq fichiers de
référence GP-150 embarqués. Aucun fichier de bibliothèque ou de configuration
personnelle n'est livré. La preuve du moteur relocalisé sans Python ni ancien Studio
est `artifacts/native-isolation-ff018ede-a4f2-42cc-b44c-aa1b31515e83/proof.json`.
L'installateur est créé et son contenu contrôlé ; il n'a pas remplacé l'installation
personnelle en cours pendant cette vérification.

## Reproduire

```powershell
pixi run test
pixi run -e native python -m unittest discover -s native -p "test_*.py"
pixi run build
pixi run test-workbench-ui
# Quatre requêtes payantes ; aucune écriture d'appareil ou de base personnelle :
pixi run npx tsx scripts/check-back-in-black-variants.ts --run-paid
# Préviews sur le Core, écriture impossible par construction :
pixi run -e native python scripts/check-back-in-black-headrush-readonly.py HOST artifacts/back-in-black-variants-IvDktY
pixi run package
pixi run node scripts/verify-release.mjs
```
