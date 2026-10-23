# RigStudio

Application de conception et d'édition de rigs guitare. Spécification : demande utilisateur
du 23 octobre 2026, dans la continuité des domaines `gears`/`devices` de FretWise et de
[`docs/valeton_studio.md`](../docs/valeton_studio.md). M5/Viterbi reste hors périmètre.

## Démarrer et compiler

Depuis ce sous-projet (Windows PowerShell) :

```powershell
pixi run install
pixi run test
pixi run build
pixi run start
pixi run package
```

L'installation du développement utilise `npm ci`, `package-lock.json` et `pixi.lock`.
L'installateur NSIS apparaît dans `release/`. Il installe une application autonome, avec
Chromium, Node et SQLite embarqués : ni Python, ni Pixi, ni serveur FretWise requis pour
la bibliothèque, la conception IA, l'édition, le PDF et l'import des fiches TONE3000.
Installateur personnel non signé : aucune signature commerciale n'est revendiquée.

En développement navigateur, lancer `pixi run preview` et `pixi run dev` dans deux
terminaux. L'interface utilise alors le même service SQLite via un pont **local de développement**
sur `127.0.0.1:5179`, proxifié par Vite sur `127.0.0.1:5178`.
Ce serveur n'est pas activable dans l'application installée.

## Utilisation

1. Créer un rig et décrire un son, un genre, ou un titre avec artiste et partie visée.
2. Concevoir avec l'IA ou ajouter les équipements depuis la banque de références.
3. Régler chaque bloc, activer/bypasser, déplacer, retirer ou associer une ressource NAM/IR.
4. Enregistrer : description, notes, chaîne et réglages restent ensemble dans SQLite.
5. Exporter en PDF, JSON portable, ou via un adaptateur d'appareil.

Le sélecteur **Concevoir pour** choisit les références musicales, les modèles HeadRush
ou les modèles GP-150. Un rig de références physiques n'est pas converti automatiquement
en modèles propriétaires : choisir la cible avant la conception, ou adapter la chaîne.

### Appareils

| Cible | Conception et édition | Sortie disponible |
| --- | --- | --- |
| Références musicales | 28 équipements physiques/virtuels et leurs réglages | SQLite, JSON, PDF |
| Valeton GP-150 | 347 définitions natives ; source PRST obligatoire | Nouveau PRST, nom ASCII 1–8 caractères, slot 0–199 |
| HeadRush Core | 275 définitions natives observées, génération ciblée | Binding v2, aperçu puis application confirmée via Studio local |
| Plugin TONE3000 | NAM/IR, description, réglages et emplacements | Fiche de transfert manuel ; sauvegarde native depuis le plugin |

Pour GP-150, **Importer JSON / PRST** ouvre une copie du preset de départ. **Ajouter des
presets sources** construit une banque locale de 200 exports PRST maximum : elle fournit
les enregistrements binaires nécessaires aux changements de modèles. Les sources originales
restent intactes. Contrôles CRC, tailles, identité, plages et champs opaques sont appliqués.
Les paramètres synchronisés ou encore non qualifiés restent conservés dans la source.
Les noms et slots des NAM/IR doivent être déclarés et confirmés avant une nouvelle affectation.

Pour HeadRush, les fichiers restent exportables sans appareil. L'aperçu et l'application
utilisent le Studio FretWise existant sur `http://127.0.0.1:8765`, firmware catalogue
`5.2.0.2a405ee`. L'aperçu prépare un binding dans sa bibliothèque locale ; l'écriture exige
ensuite une confirmation explicite dans RigStudio. Le jeton expire après cinq minutes,
ne sert qu'une fois, et devient inutilisable après modification du rig ou des ressources.
L'état du Core est relu avant application. Aucun bouton d'écriture USB Valeton n'est proposé.

Le format natif `.t3kpreset` du plugin TONE3000 n'est pas généré dans cette version.

L'import JSON crée une copie, jamais un écrasement du rig d'origine. Les mises à jour
contrôlent la révision et refusent une sauvegarde basée sur une version périmée.
Une démonstration navigateur existe uniquement sur activation explicite : son stockage
est séparé et ne fournit ni IA ni intégration matérielle.

### NAM et IR TONE3000

Dans **NAM & IR**, coller une URL exacte, par exemple
`https://www.tone3000.com/tones/soldano-slo100-90311`.
L'application lit cette fiche seulement, conserve nom, description, type, créateur,
licence, image, provenance et date. Elle utilise le jeton FretWise existant s'il est
disponible, sinon les métadonnées publiques. Aucun fichier audio n'est téléchargé.

Après installation manuelle des fichiers, renseigner les emplacements par cible :

- Valeton : slots de ressources NAM/IR **1 à 20** ; les slots de rigs sont **0 à 199**.
- HeadRush : chemin/nom exact du fichier installé.
- Plugin TONE3000 : nom de fichier/repère utilisé dans le plugin.

La déclaration « confirmé » est celle de l'utilisateur, pas une comparaison des octets
sur l'appareil. Plusieurs modèles peuvent appartenir à une fiche Tone : indiquer le
nom précis du fichier choisi. Une capture `amp_cab` contient déjà le baffle.

**Importer un inventaire Studio** reprend un registre GP-150 (`resources/current.json`)
ou un inventaire HeadRush (`headrush.file-inventory.v1`). Noms, slots, chemins et date
d'observation sont conservés. Ces déclarations historiques demandent une confirmation
avant transfert ; aucun lien TONE3000 n'est inventé depuis un nom de fichier.

### IA et clés

Le processus principal lit, sans les copier ni les envoyer à l'interface :
`~/.fretwise/rig-ai.json` et `~/.fretwise/rig-ai-secrets.json`.
Les variables FretWise de configuration et les variables `OPENAI_API_KEY` /
`ANTHROPIC_API_KEY` restent prises en charge. Mode manuel respecté.
Le choix de fournisseur et modèle se fait pour cette version dans le Studio existant.

La génération effectue un appel borné au fournisseur sélectionné, avec les références
et ressources de la bibliothèque. Les réglages sont validés contre le catalogue.
Une proposition IA est une hypothèse musicale ; les citations sont conservées et
ne constituent pas à elles seules une qualification sonore. Les requêtes réelles
utilisent les crédits du compte configuré.

## Architecture et portabilité

- `src/` : React/TypeScript, domaine JSON commun, éditeur responsive.
- `electron/store.ts` : SQLite/SQL.js, validation, révisions, publication atomique.
- `electron/ai.ts` : configuration privée et fournisseurs IA.
- `electron/tone3000.ts` : lecture d'une fiche demandée, URL d'origine contrôlée.
- `electron/devices.ts` et adaptateurs associés : capacités et formats propres aux appareils.
- `electron/main.ts`, `preload.ts` : accès natifs, IPC borné, dialogs et PDF.
- `tests/` : persistance, validation, entrées réseau et intégrité des formats.

Windows est la première cible exécutée. Electron permet aussi un paquet macOS,
à construire/tester et signer sur Mac. iPhone/iPad n'exécutent pas Electron : le socle
React/domaine est réutilisable avec [Capacitor](https://capacitorjs.com/docs), mais il faudra
implémenter les ports SQLite, fichiers, PDF, secrets et réseau, puis valider sur iOS.
La présence d'une interface responsive n'est pas une livraison mobile.

Références techniques : [sécurité Electron](https://www.electronjs.org/docs/latest/tutorial/security),
[NSIS](https://www.electron.build/nsis/), [API TONE3000](https://www.tone3000.com/api),
[format plugin TONE3000](https://www.tone3000.com/guides/tone3000-plugin).

## Données et illustrations

SQLite est conservé dans le dossier `userData` de l'application, par défaut
`%APPDATA%/RigStudio/library.sqlite` sous Windows.
Pour tests uniquement, `RIGSTUDIO_DATA_DIR` permet un répertoire isolé.
Sauvegarder la base application fermée, ou exporter les rigs en JSON.
La banque de presets sources GP-150 est conservée dans `valeton-donors.json`, au même
emplacement. Elle contient des copies des sources importées et leurs empreintes SHA256.

Les dessins de pédales/amplis sont des SVG originaux et identifiés comme schématiques.
Les images TONE3000 gardent leur URL d'origine ; leurs droits restent ceux de leurs auteurs.
Les définitions de catalogue issues des appareils sont des observations de champs et plages,
sans redistribution de modèles NAM, IR, exécutables ou photographies constructeur.

Les contrôles logiciels, l'acceptation par le logiciel constructeur et la qualification
audio sont des étapes distinctes. Aucune écriture sur pédalier n'est nécessaire pour
enregistrer un rig ou exporter sa fiche.

## Validation et limites de livraison

Windows : compilation TypeScript/React et installateur NSIS exécutés. Tests couvrant
persistance, conflits de révision, erreurs réseau, confidentialité des clés, validation
IA, ressources, PDF, PRST et confirmation HeadRush. Corpus local de 200 PRST vérifié
par import → validation → export ; ces fichiers privés ne sont pas inclus dans Git.
40 tests automatisés passent. Deux appels IA réels ont été vérifiés : une conception
musicale et le rig GP-150 `BLUES`, compilé en 1128 octets avec CRC valide. L'import de
la fiche Soldano 90311 et l'aperçu HeadRush réel ont été vérifiés. Le PDF a été
rendu et contrôlé visuellement. Les tests UI utilisent une base isolée.

Commandes facultatives de qualification locale :

```powershell
pixi run npm exec -- tsx scripts/verify-devices.ts
# Aperçu : prépare une entrée dans le Studio local, sans écriture appareil.
pixi run npm exec -- tsx scripts/verify-headrush-preview.ts
# Appel IA facturé : lancement volontaire seulement.
pixi run npm exec -- tsx scripts/live-backend-smoke.ts
pixi run npm exec -- tsx scripts/live-valeton-ai-smoke.ts --run-paid
```

Aucune écriture sur le pédalier n'a été exécutée pour valider cette livraison. L'acceptation
finale des nouveaux PRST par Valeton Suite et leur résultat sonore restent à qualifier.
macOS et iOS ne sont pas compilés ni testés ici.

`scripts/prepare-local-library.ts` permet une reprise initiale explicite vers une
bibliothèque absente. Il refuse tout écrasement d'une base existante. Sur ce poste,
3 rigs (source GP-150, exemple musical IA, candidat BLUES), 167 ressources historiques
et 200 presets sources ont été préparés. Aucun de ces contenus privés n'est versionné.

Le packaging utilise la distribution Electron installée par `npm ci` : cela évite une
seconde extraction temporaire susceptible d'échouer au renommage sous Windows.
Construire chaque cible sur son OS avec la distribution Electron correspondante.
