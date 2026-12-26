# REAPER integration

## Utilisation

1. Installer REAPER 64 bits et le plugin TONE3000 sur le PC. Dans RigStudio,
   ouvrir **PC · REAPER**, puis **Lancer REAPER**. Le lancement utilise une
   configuration dédiée, distincte des projets personnels déjà ouverts.
2. Au premier lancement, terminer les fenêtres de démarrage de REAPER et régler
   son interface audio : pilote ASIO, entrées et sorties. Actualiser RigStudio.
   Si nécessaire, **Afficher le script de connexion**, puis charger et exécuter
   `RigStudio.lua` depuis la liste des actions de cette instance REAPER.
3. Dans PC, **Importer un preset TONE3000** (`.t3kpreset`), ou choisir un preset
   natif déjà présent dans la bibliothèque. Depuis l'éditeur TONE3000, **Jouer dans
   REAPER** transmet également les réglages du brouillon sans modifier la source.
   Charger ce son crée **TONE3000 → ReaEQ → ReaDelay → ReaVerbate** avec ses NAM/IR.
   La création d'une chaîne seule reste disponible ; elle demande de charger les
   captures depuis la fenêtre native du plugin.
   L'écoute reste désactivée à la création. Sélectionner l'entrée
   guitare puis activer **Écoute de la guitare** après réglage des niveaux.
4. Cliquer une pédale pour modifier ses paramètres, activer/désactiver l'effet,
   déplacer ou retirer le plugin. **Ajouter un effet** affiche le catalogue
   réellement détecté par REAPER. **Ouvrir le plugin** permet notamment de
   choisir les captures NAM et les IR dans TONE3000.
5. Régler un son puis **Capturer une scène**. Affecter un Program Change (PC)
   ou Control Change (CC), un canal et éventuellement une entrée MIDI précise.
   Activer cette entrée pour le contrôle dans les préférences MIDI de REAPER.
   Un pédalier affichant PC 1–128 peut envoyer 0–127 : RigStudio affiche les
   valeurs effectivement transmises. Un CC doit revenir sous 64 avant son
   prochain déclenchement.
6. **Enregistrer dans la bibliothèque** conserve le projet REAPER complet et les scènes
   dans la bibliothèque PC. Les NAM/IR intégrés au preset TONE3000 sont conservés
   dans l'état natif sauvegardé. Les ressources externes utilisées par d'autres
   plugins restent requises à leur emplacement.
   **Recapturer** remplace les réglages d'une scène par ceux actuellement chargés.

Les scènes rappellent les paramètres automatisables et les bypass. Les commandes
MIDI internes et paramètres non automatisables restent dans la fenêtre native du plugin.
Un changement de
capture NAM ou de preset interne n'est pas un paramètre universel de scène :
utiliser des instances déjà chargées avec leurs bypass, ou des projets distincts.
Après changement de liste ou d'ordre des plugins, recapturer les scènes.
Le traitement audio et la réception MIDI continuent dans REAPER lorsque
RigStudio est fermé, tant que le script reste actif.

Développement local depuis `RigStudioApp` : `pixi run build`, puis `pixi run start`.
Tests ciblés : `pixi run test-reaper`, `pixi run test-reaper-lua` et
`pixi run test-reaper-ui`. `pixi run verify-reaper-host` lance un essai explicite
sur l'hôte installé, avec projets silencieux dans `artifacts/reaper-live-*`.
`pixi run verify-tone-reaper` vérifie aussi le chargement d'un preset usine installé,
ses réglages modifiés et la conservation exacte des modèles dans le projet RPP,
dans `artifacts/reaper-release-live`. Ce test explicite crée des copies de presets
dans la banque utilisateur TONE3000 et n'active pas l'écoute.

User specification, 2026-10-24: implement a first PC integration in Rig Studio with
TONE3000 and effects, parameter editing, persistent projects and MIDI foot-controller scenes.
This extends the existing musical-design / device-adapter separation in CONTRACT.md;
it does not change FretWise M1–M6.

## Execution contract

Rig Studio is the controller. REAPER owns audio, plugin loading, full plugin state,
ASIO settings, and scene execution. A dedicated PC workspace uses the application's
existing chain-card and parameter-editor visual language. Native RPP projects form
its local rig library; hardware adaptations and personal hardware files stay independent.

The app ships a Lua ReaScript, with no external Lua/Python runtime requirement. The
script handles an app-owned local file mailbox using bounded JSON requests, unique
request IDs, expiry, and atomic publication. Commands are serialized and never replayed
after timeout. No network server, arbitrary script execution, or renderer-selected path.
The native adapter operates only on a project marked as Rig Studio owned, and its
dedicated track. Every effect is addressed by GUID and every parameter by its host ID.

Shared TypeScript contract: src/reaper-domain.ts. Lua script: resources/reaper/bridge.lua.
The script template receives __RIGSTUDIO_BRIDGE_DIR__ as a Lua-quoted absolute path.
Mailbox files: request.json and response.json, with protocol=1, id, expiresAt (Unix
milliseconds), action, payload; response={protocol:1,id,ok,result} or error string.
The launcher writes the template into the application data directory as RigStudio.lua.
Each valid request is consumed before execution, including commands that fail during
execution. Expired or malformed envelopes cannot mutate the host. The script remains running
with reaper.defer; startup does not arm or monitor a track.

Scenes capture enabled states and automatable normalized parameters for an unchanged
FX topology. They do not reload plugin/NAM state. MIDI PC uses wire 0–127, CC recalls
on a rising threshold crossing (>=64); channels are 1–16, devices use REAPER indexes.
Mappings must be unique (including overlapping all-device mappings). Scene recall
preflights all GUIDs and parameter identities before applying anything. Structural
FX changes invalidate scenes rather than silently partially applying them.

Saving uses REAPER's native project persistence, including opaque VST state and scene
metadata. Only app-owned project paths may be selected through renderer IPC. Projects
and plugins may reference external NAM/IR files: portability is not assumed. Missing
plugins/resources must be reported; no silent substitution. Save success requires
the file to exist and a clean native project state.

### Native TONE3000 handoff (0.4.19)

The main process reads the immutable preset vault, composes the edited native rig,
and publishes uniquely named/identified copies to the native TONE3000 user preset
bank before constructing the plugin instance. No renderer-selected filesystem path
or raw arbitrary VST state is accepted. The host selects the program and verifies
`activePresetId` and `activePresetName` in the bounded native `vst_chunk` header.
TONE3000/JUCE may initially report program 0 without loading it. Only this detected
empty-state no-op permits a primer selection (another owned copy of the same sound),
followed by the intended preset; each selection requires exact identity readback.
The primer is removed only after confirmed success. Failures remain visible and
retain owned candidates for diagnosis. This operation requires a fresh, unarmed,
unmonitored project with no scenes. Existing dirty rigs must be saved first.

## Qualification

Validate transport failure/expiry/no replay, input validation, scene mapping collisions,
scene topology protection, normalized parameter bounds, save/reopen and UI workflows.
Use the installed REAPER and TONE3000 in an isolated app data/project directory for
runtime checks. Host/API success, persistence, physical MIDI, latency and listening
are separate evidence levels. No claim of gapless scene transitions or qualified
sound follows from a successful command.

### Première qualification du 24 octobre 2026 (avant livraison 0.4.19)

- Build TypeScript/Vite/Electron réussi. Suite application : 349 réussites,
  1 test ignoré, aucun échec ; 32 tests Lua supplémentaires réussis.
- Parcours Electron : renderer et preload réels, hôte simulé ; chaîne, paramètres,
  scènes, affectations MIDI, sauvegarde/réouverture et affichage des erreurs vérifiés.
  Cartes de chaîne visibles dans une fenêtre 1440 × 900.
- REAPER installé 7.76/x64 : 254 plugins détectés ; TONE3000 VST3 + ReaEQ +
  ReaDelay + ReaVerbate chargés. Ajout, déplacement, bypass et retrait de ReaComp
  vérifiés. Réglages TONE3000 `toneBass` et ReaDelay `Wet` modifiés puis rappelés
  par scène. Sauvegarde RPP et réouverture : GUID, valeurs, deux scènes et
  affectations PC/CC conservés.
- TONE3000 : 44 paramètres éligibles parmi 2128 paramètres natifs. 2084 paramètres
  réservés, de programme ou non automatisables exclus des commandes/scènes.
- Preuve hôte : `artifacts/reaper-live-1792867155488/qualification.json`.
  Preuve interface : `artifacts/reaper-ui-2026-10-24T18-57-37.159Z/reaper-ui-smoke.json`.

### Qualification native de 0.4.19

REAPER 7.83/x64, TONE3000 installé : chargement réel d'une copie du preset usine
`Ampeg Bass Drive`, avec niveau d'entrée modifié à −6 dB. Identité du preset relue
dans l'état du plugin ; valeur du paramètre vérifiée, sauvegarde RPP puis réouverture
réussies. Les trois buffers de modèles intégrés (296 217, 295 168 et 75 296 octets)
sont présents à l'identique dans l'état VST sauvegardé. Source originale inchangée
(SHA-256). Preuve : `artifacts/reaper-release-live/tone-preset-qualification.json`.

Parcours Electron complété : import natif depuis PC, sélection bibliothèque, passage
éditeur → REAPER avec réglage de brouillon différent de la version enregistrée,
refus d'abandon d'un projet modifié, erreur de chargement et reprise. Renderer et
preload réels, hôte simulé pour ce parcours ; le chargement natif ci-dessus constitue
une preuve séparée. La version installée est comparée au payload compilé et à son
Git SHA selon `docs/RELEASE-VERIFICATION.md`.

Non qualifiés : écoute, latence réelle, transitions sans coupure et appuis sur un
pédalier physique. Les essais restent silencieux et n'accèdent pas aux projets
personnels. Le filtrage du sélecteur `Program` VST3 est conservateur ; les sélecteurs
de presets propriétaires ne sont pas universels.
