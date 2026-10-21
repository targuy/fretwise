# HeadRush Core — plan d'implémentation : rigs avec NAM/IR et scènes au pied

> Plan daté du 21 octobre 2026. **Aucune écriture matérielle n'est autorisée par ce
> document** : chaque lot nomme son besoin d'autorisation séparée.
> Contrat cible : [spécification de performance](headrush_performance_rigs_spec.md)
> (jalons P0–P5, tests H01–H18). Extensions : [fiche J7](headrush_native_extensions.md).
> Matériel et séquences : [headrush_core.md](headrush_core.md).
> Faits constructeur avec pages : [manuel v5.2.0](headrush_manual_5_2.md).
> Surface HTTP réellement exercée, avec volumes : [API locale](headrush_http_api.md).
> Ce plan ne modifie pas M5 ni le contrat `gears.naming.gears_key`.

## 1. Point de départ réel

Trois chaînes coexistent et ne se rejoignent pas.

| Chaîne | Où | Ce qu'elle fait | Statut |
|---|---|---|---|
| Production | [plan.py](../src/fretwise/devices/headrush_core/plan.py), [provision.py](../src/fretwise/devices/headrush_core/provision.py), [pusher.py](../src/fretwise/devices/headrush_core/pusher.py) | crée/met à jour un rig : chaîne + paramètres + Program Change, relus | **livrée** |
| Conception de performance | [design.py](../src/fretwise/rig_research/design.py), [performance.py](../src/fretwise/rig_research/performance.py), atelier web | scènes par passage, groupes, boutons, simulation, matrice | **livrée hors appareil** |
| Application native | [native_application.py](../src/fretwise/rig_research/native_application.py) | 6 propriétés fixes sur un couple de scènes QA | **fixture unique** |

### 1.1 Preuves matérielles acquises, non encore capitalisées

**FAIT — campagne du 20 octobre 2026**, `output/headrush-foot-bank-20261020/`
(dossier non versionné) : **16 rigs `#foot …` créés, réglés, sauvegardés et
vérifiés après rechargement**, 15 d'entre eux avec **un NAM et un IR choisis dans
les fichiers déjà présents sur le Core**, plus une affectation Program Change
33–48 relue dans un M-Wave Chocolate (4 banques × 4 boutons).
CPU mesurée après chargement : 20 % à 70 % selon le rig.
Aucun essai au pied, aucune écoute : explicitement hors périmètre du rapport.

La recette appliquée par `apply_foot.py` est entièrement connue :

| Étape | Appel | Garde observée |
|---|---|---|
| sourdine | PUT `Output.RigVolume = 0` | restaurée en dernier, après vérification |
| routage | PUT `Chain.Routing`, `RigIsStereo`, `Tails` | — |
| placement | `setModuleTypeInternal(slot0, moduleType)` | attente de `ModuleType{slot+1}` relu |
| **sélection de fichier** | PUT `LoadedClone` (NAM) / `IR` (IR) | **attente de `FileMissing == ""`**, ~2 s de repos |
| réglages | PUT des autres paramètres du bloc | relecture valeur par valeur |
| Program Change | PUT `Rigs.loadedProgMIDICC` | PC vérifié libre avant |
| persistance | `saveRig()` | attente de `loadedID` stable et `dirty == false` |

Forme du chemin écrite dans le sélecteur, prouvée 16 fois :
`"<startPath>/User/<nom de fichier>"`, par exemple
`"Impulse Responses/User/FenderTwin212.wav"` ou
`"Neural Amp Modeler/User/EVH5150IIIRed.nam"`.

**FAIT — détection d'un sélecteur de fichier.** Dans `object-meta`, un sélecteur est
un paramètre `type: "string"` portant `x-options.fileType` et `x-options.startPath` :
`fileType 9` → `Neural Amp Modeler`, `fileType 2` → `Impulse Responses`. C'est le
**même `fileType`** que celui déjà utilisé par
[file_inventory.py](../src/fretwise/rig_research/file_inventory.py) pour `FileAccess.ls`.
Inventaire et sélecteur partagent donc leur clé : le pont est mécanique, pas deviné.

**FAIT — modes de scène corroborés deux fois.** `Scene{N}_{slot}_Mode` ∈ {0, 1, 2}
sans énumération dans `object-meta`, mais deux cas indépendants concordent :
scènes QA 7/8 de Scratch (`FW QA OFF` → 2, `FW QA ON` → 1) et SCENE 6 de `Test nam`
(`Scene6_6_Mode=2`, `Scene6_7_Mode=2`, `Scene6_8_Mode=1`, `Scene6_9_Mode=1`, résultat
observé Amp6/Cab7 OFF, NAM8/Cab_2 slot 9 ON). Lecture retenue :
**0 = No Change, 1 = On, 2 = Off**. À réaffirmer par une écriture relue, pas par le nom.

**FAIT — surface native complète du pédalier**, relevée dans
`footswitch-meta.json` (10 assignations) :
`ModeNew{N}` entier 0..2 libellé `Toggle`/`Hold`/`Scene`, `ModeSkipHold{N}`,
`Module{N}` et `Operation{N}` (chaînes), `ModuleList{N}`,
`FootSwitchText{N}` / `UserFootSwitchText{N}` / `FootSwitchTextEditable{N}`,
`FootSwitchColour{N}` entier -1..13, `MacroColour{N}`,
`FootSwitchOn{N}` et `FootswitchHeld{N}` (voyants lus),
`SceneNumberOfStates{N}` 1..2, `SceneState{N}` 0..1,
puis par slot 1..14 : `Scene{N}_{slot}_Mode`, `Scene{N}_{slot}_Effect`,
`State2Scene{N}_{slot}_Mode`, `Scene{N}Slot{slot}Preset` (chaîne).

### 1.2 Les quatre verrous logiciels restants

| Verrou | Site exact | Effet |
|---|---|---|
| Le binding ne porte pas de fichier | `_BLOCK_FIELDS` de [binding_contract.py:23](../src/fretwise/devices/headrush_core/binding_contract.py#L23) | aucun champ pour nommer un NAM/IR |
| `device_value` refuse les chaînes | [params.py:293](../src/fretwise/devices/headrush_core/params.py#L293) | `LoadedClone`/`IR` inécrivables ; `prompt_catalog` les masque avec le motif « chaîne/fichier non pris en charge » |
| `/Evil/Engine/FootSwitch` hors racines d'écriture | `_WRITABLE_ROOTS` de [pusher.py:49](../src/fretwise/devices/headrush_core/pusher.py#L49) | aucune scène écrite par le chemin de production |
| Les noms de fichiers ne deviennent pas des assets | [file_inventory.py](../src/fretwise/rig_research/file_inventory.py) n'alimente pas `resources` ; `resolve_resources` exige `contentHash` + `role` + `quality` + `calibration` ([resources.py:813](../src/fretwise/rig_research/resources.py#L813)) | `compile_performance` sort en erreur de ressources |

Conséquence actuelle : la catégorie `Clone` **est** proposée au LLM, donc FretWise place
un bloc `Neural Amp Modeler` ou `IR` — qui arrive vide (`FileMissing = "No Files"`).

## 2. Lots, dans l'ordre de dépendance

Taille indicative : S ≈ un module + ses tests ; M ≈ deux modules et un changement de
contrat ; L ≈ changement de contrat plus campagne matérielle.

### L1 — Capitaliser la campagne du 20 octobre (S, zéro appareil) — **livré le 21 octobre 2026**

La recette prouvée vit dans des scripts jetables d'un dossier ignoré par Git. Premier
travail : la rendre citable avant de la réécrire.

> **Livré.** [campaign_admission.py](../src/fretwise/rig_research/campaign_admission.py),
> commandes `rig-workbench campaign-record` / `campaign-verify`, descripteur
> `data/devices/headrush-core/campaigns/foot-bank-20261020.json` admis dans
> `campaign_admissions.json`, 147/147 octets vérifiés, 16 ressources `rigs` de
> capture complète rejouées depuis les états archivés. 37 tests du module,
> 233 avec les suites adjacentes ; Ruff et mypy strict conformes.
> Détail : [journal §9](headrush_implementation_status.md) et
> [guide de l'atelier](headrush_workbench.md#admission-dune-campagne-décriture-archivée).

**Prolongement identifié le 21 octobre.** Deux archives voisines portent les preuves
les plus utiles au lot L4 et **ne sont pas encore admises** :
`output/headrush-mam-bank-20261020/` (102 écritures de pédalier vérifiées, 22
`loadBlockPreset`) et `output/headrush-nam-bank-20261019/`. Les admettre par le même
`campaign-record` est mécanique et conditionne leur usage comme preuves scellées.

1. Descripteur d'admission `data/devices/headrush-core/campaigns/foot-bank-20261020.json` :
   SHA256 de `build_plan.py`, `apply_foot.py`, `bank-plan.json`, `core-completion.json`,
   `qa-review-final.json` et des 16 `F*-result.json` ; GUID des 16 rigs ; carte PC 33–48 ;
   noms NAM/IR employés ; CPU mesurée ; mentions explicites « aucun essai au pied,
   aucune écoute, origine des captures non réauthentifiée ».
   Même forme d'admission que `scene_addressing_admissions.json` : une revue de projet
   sur des octets exacts, pas une signature.
2. Section datée dans [headrush_implementation_status.md](headrush_implementation_status.md)
   (le journal s'arrête au 19 octobre) et renvoi depuis ce plan.
3. **Ne pas** rétro-injecter les 16 `#foot …` dans `bindings.json` : ils ne viennent pas
   du chemin binding et leur nom n'a pas le préfixe `#FW - `, donc `pusher` les refuserait.
   Les enregistrer comme ressources `rigs` de l'inventaire, avec leur GUID.

**Sortie :** empreintes vérifiées, aucun accès appareil, aucune capacité déclarée
qualifiée par cette admission.

### L2 — Sélecteurs de fichier dans le chemin de production (M) — **logiciel livré le 21 octobre 2026**

Déverrouille l'usage des NAM et IR **déjà présents** dans le Core.

> **Livré côté logiciel, étape matérielle à autoriser.** `ParamSchema.is_file`
> (+ `file_type`/`start_path`), `params.file_value`, binding
> `fretwise.device.binding.v2` et son champ `blocks[].files`, `Step(kind="file")`
> ordonné avant les paramètres, attente de `FileMissing == ""` avec sourdine et
> rétablissement du niveau, relecture des sélecteurs, garde de compatibilité
> étendue aux sélecteurs, offre de bibliothèque dans le prompt et option
> `--file-inventory` sur les quatre commandes. 63 tests du lot, 208 avec la suite
> appareil ; Ruff et mypy strict conformes. v1 reste lisible et refuse `files`
> plutôt que de les ignorer. Depuis la correction de l'audit, le web expose aussi
> l'import local d'inventaire et l'utilise dans ses flux de génération/application.
> Détail : [journal §9](headrush_implementation_status.md).

1. `catalog.py` — `_parse_param` lit `x-options.fileType` et `x-options.startPath` ;
   `ParamSchema` gagne `file_type: int | None` et `start_path: str | None`, et une
   propriété `is_file`. Les catalogues existants restent lisibles (champs absents → `None`).
2. `params.py` — `device_value` accepte une chaîne **uniquement** pour un paramètre
   `is_file`, en passage direct. Toute autre chaîne reste refusée. Validation de forme :
   commence par `start_path + "/"`, pas de `..`, pas de `\`, pas de caractère de contrôle.
3. Binding `fretwise.device.binding.v2` — `blocks[]` gagne `files: {"<param>": "<chemin>"}`.
   Les documents v1 restent valides et inchangés ; `plan.py` accepte les deux versions.
   Le champ est séparé de `params` parce qu'il a son propre ordre d'écriture et sa propre
   confirmation.
4. `plan.py` — nouveau `Step(kind="file")`, émis **avant** le PUT des paramètres du même
   bloc (ordre prouvé). Un chemin absent de l'inventaire fourni fait échouer le plan ;
   sans inventaire, les fichiers sont refusés. Jamais de texte libre.
5. `pusher.py` — exécution d'un pas `file` : PUT du sélecteur, puis attente de
   `FileMissing == ""` (sondage borné, délai total 10 s), puis relecture du sélecteur.
   Dépassement = **état incertain terminal**, pas de nouvelle tentative.
   Sourdine `Output.RigVolume = 0` avant la séquence, vérifiée avant chargement.
   Restauration contrôlée dans `finally`, après les contrôles propres au chargement
   et avant la relecture globale du plan ; valeur initiale inconnue ou invalide refusée.
   CPU lue après chargement, jamais prédite.
6. `prompt_catalog.py` / `prompt.py` — proposer les fichiers disponibles comme
   énumération bornée issue de l'inventaire, en conservant la règle « n'invente aucun nom ».

**Tests (transport factice) :** cas nominal ; `FileMissing` qui ne se vide jamais ;
chemin hors inventaire ; chaîne dans un paramètre non-fichier toujours refusée ;
binding v1 inchangé ; échec après la sourdine laissant le volume rétabli ou l'état
déclaré incertain.

**Sortie :** un rig `#FW - …` créé par FretWise avec un NAM et un IR du Core,
paramètres relus, sauvegardé, rechargé, CPU mesurée.
**Autorisation matérielle distincte requise**, sur un rig `#FW - ` uniquement.

### L3 — Inventaire de fichiers → assets résolus (M, zéro appareil puis une lecture)

1. Pont `file_inventory` → enregistrements d'assets : la liste donne `id`, `name`,
   `kind` (`nam` par `fileType 9`, `ir` par `fileType 2`) et la provenance ; le musicien
   saisit `role`, `quality` et `calibration`. Rien n'est déduit d'un nom de fichier.
2. Changement de contrat assumé dans `resources.py` : une présence sur l'appareil ne
   produit pas d'empreinte d'octets. Un asset devient `resolved` quand ses métadonnées
   sont complètes **et** que l'une des deux preuves existe : octets hachés localement
   (pont [tone3000_assets.py](../src/fretwise/rig_research/tone3000_assets.py)), ou
   **relecture datée d'une sélection réussie** sur l'appareil (`FileMissing == ""`).
   Nouvelle provenance `device_listing`, nouveaux tests, limites écrites.
3. Budget NAM, règle exacte du manuel p. 24 — elle compte les **captures chargées**,
   pas les blocs, et dépend de l'ordre de la chaîne :
   - **2 captures A2 Full** par rig, soit sur 2 blocs A2 distincts, soit par Stereo ou
     Switch Doubling **dans un seul bloc** ;
   - **4 captures A2 Lite** par rig, par Doubling **sur 2 blocs distincts** ;
   - **1 capture A1** en natif, quelle que soit sa taille.

   La bascule en `Lite` est **forcée** par l'appareil dans trois cas : plus de deux
   captures chargées, un effet stéréo placé **avant** deux blocs NAM séparés, ou une
   capture A1. Le contrôle doit donc refuser avant écriture **et** annoncer la
   dégradation subie quand elle est inévitable. Aucune charge DSP déduite du nombre de
   blocs ; la CPU reste une mesure post-chargement.

**Sortie :** les NAM/IR de la banque du 20 octobre sont résolvables ;
`compile_performance` ne tombe plus en erreur de ressources.

### L4 — Compilateur de scènes (L, cœur de la demande)

> **Correction logicielle après audit, 21 octobre 2026.** Le binding v2 compile
> les scènes de bypass. Chaque scène couvre explicitement chaque bloc piloté ;
> `params.On` initial est explicite et cohérent avec la première scène.
> Aucun résidu de solo n'est accepté comme simple avertissement. Configuration
> native incomplète, second état et actions de scène hors périmètre sont refusés.
>
> Mise à jour et suppression utilisent `sceneProperties` de la table locale :
> manifeste des assignations réellement écrites puis relues après sauvegarde et
> rechargement. Une divergence refuse l'écriture ; une scène manuelle ou ancienne
> n'est jamais adoptée par son nom. Suppressions et manifeste figurent dans le plan
> et son jeton. Les différences de pédalier ni écrites ni dérivées sont refusées.
> Un retour `saveRig=false` ne produit plus de succès.
> `device_plan` et `device_push` lisent le même manifeste depuis `--data-root`,
> par artiste/titre. `device_push --save` refuse les scènes sans GUID et propriété
> locale vérifiée : utiliser `device_provision` pour leur première création.
> Les contrôles de GUID sont répétés aux frontières d'accès ; l'API du Core ne
> fournit aucune transaction atomique entre une lecture et une mutation.
>
> **Raccord web NAM/IR livré côté logiciel.** Import local d'un inventaire JSON
> dans « Bibliothèque NAM/IR », réservé administrateurs, sans collecte appareil.
> Même inventaire pour prompt, réponse manuelle/API, vue et aperçu. Identité du
> listing confrontée au catalogue puis à l'appareil avant application ; présence
> actuelle des fichiers confirmée seulement lors d'un chargement autorisé.
> Sélecteurs admis exclusivement dans `files`, jamais dans `params`.
>
> Ces contrôles sont testés sur transports factices. Aucun essai Core n'a été
> exécuté pour cette correction. Correspondance physique Stomp et limites Hybrid
> restent explicites ; rappel au pied, persistance réelle, transitions et son
> restent à qualifier. Niveau de solo par scène non compilé.

Le `scenes.py` prévu par le plan §5.4 de [headrush_core.md](headrush_core.md)
est maintenant implémenté. Il généralise le couple 7/8 observé en RAM ; cette
généralisation est validée hors appareil. Périmètre et suite du lot :

1. `src/fretwise/devices/headrush_core/scenes.py` — table native explicite
   (propriété → sens → preuve), compilation d'une scène de bypass vers :
   `ModeNew{N} = 2` (Scene), `UserFootSwitchText{N} = libellé`,
   `Scene{N}_{slot}_Mode = 1|2` pour chaque contrôle possédé,
   `0` pour chaque slot non piloté. `SceneNumberOfStates{N} = 1` est une précondition
   native contrôlée avant application, pas une propriété écrite lors de la création ;
   les remises à zéro d'assignations possédées la réécrivent explicitement.
2. Refus nets, pas de contournement : `State2…` et toute assignation à deux états
   (initialisation par `createNewSceneState` inconnue) ; `Scene{N}Slot{slot}Preset`
   (rappel de preset non qualifié) ; les groupes à bascule ; `Hold` et le momentané.
3. Écriture — `_WRITABLE_ROOTS` reçoit `/Evil/Engine/FootSwitch`, mais avec le modèle de
   `native_application` généralisé : chaque propriété écrite doit **préexister** dans la
   capture d'avant-écriture ; relecture propriété par propriété ; refus si une seule autre
   propriété diffère ; les trois verrous et le `confirm_token` inchangés ; préfixe
   `#FW - ` exigé, donc `Test nam` et les 16 `#foot …` sont hors d'atteinte.

   **Observations historiques d'écriture**, détaillées avec leur limite d'admission
   dans la [surface HTTP](headrush_http_api.md) §4 et §6 :
   - **102 écritures vérifiées** de `Module{N}` / `Operation{N}` / `ModeNew{N}` en
     mode Latch, 34 assignations sur 11 rigs, campagne `mam-bank` du 20 octobre
     (archive non encore admise) ;
   - **une écriture de scènes réussie** le 14 octobre : `ModeNew1/2 = 2`,
     `Scene1_3_Mode = 2`, `Scene2_3_Mode = 1`, deux libellés — relus dans la capture
     qui suit.

   Le **contrat de relecture** corrige le piège de l'essai du 14 octobre, qui a conclu
   `unknown` sur un succès, parce que son état attendu ignorait ce que l'appareil
   dérive seul : `FootSwitchText{N}` recopié depuis `UserFootSwitchText{N}`, la
   couleur passée de `-1` à `1`, plus `dirty` et la CPU. Le chemin actuel doit donc
   comparer les clés écrites, classer ces propriétés comme **observées et non
   écrites**, et refuser sur toute autre différence.
4. **Reste à développer** dans `design.py` : contrôles `parameter` déjà exprimables par
   `performance.intent.v1` et aujourd'hui non générés, pour que « solo plus fort » cesse
   d'être traduit en « plus de gain » : niveau séparé de la saturation, conformément à
   §3.3 de la spécification.
5. Contrôles logiciels du harnais, sur transport factice :
   **H02** résidu de solo (couplet → solo → couplet restaure tous les contrôles),
   **H03** ordre libre, **H06** double propriétaire refusé, **H08** adressage
   bouton/banque/slot, **H10** jeton invalidé après modification, **H11** panne partielle,
   **H12** persistance après sauvegarde et rechargement.

**Sortie matérielle cible, non exécutée ici :** un rig à trois scènes
(couplet / refrain / solo) programmé par FretWise,
sauvegardé, rechargé, rappelable au pied. Le jugement sonore reste une écoute du
musicien, consignée séparément. **Autorisation matérielle distincte requise.**

**Corrections apportées par la lecture du manuel v5.2.0** (détail et pages :
[fiche de faits](headrush_manual_5_2.md)) :

- **Les cinq appuis simples sont libres**, en Stomp comme les trois du milieu en
  Hybrid. Ce sont les **maintiens** (bouton 1 = banque A/B, bouton 2 = menu VIEW,
  bouton 4 = Looper sauf en `Momnt`) et les **paires** (2+3 et 3+4 = rig
  précédent/suivant) qui sont réservés. La réservation du bouton 5 par `design.py`
  n'est donc pas une contrainte matérielle : à revoir en gestes réservés, pas en
  boutons perdus.
- **Deux banques de cinq sont documentées en Stomp** (p. 32). La traduction
  séquentielle `N = 1..10` vers (banque, bouton) reste une hypothèse affichée ;
  l'ordre exact n'est pas qualifié. Hybrid ne donne accès qu'aux trois boutons
  centraux ; le logiciel ne change pas le mode global.
- **`Momnt` n'est pas une scène momentanée** : les trois réglages sont `Latch`,
  `Momnt`, `Scene`, et `Momnt` vise un paramètre à deux états. Le refus du
  momentané dans le compilateur reste correct, mais son motif change.
- **La surface d'une scène est plus large que le bypass** : preset par bloc,
  `Doubling Switch` et `Path Switch` en `A`/`B`/`No Change`, jusqu'à 5 messages
  MIDI Out, couleur et nom. Le compilateur L4 reste volontairement borné au
  bypass, mais le schéma doit nommer ces champs comme **non compilés**, et non
  comme inexistants.
- **Le niveau de solo a son levier documenté** : chaque bloc expose `Output Gain`
  de −12 à +12 dB sur sa seconde page (p. 28). C'est ce contrôle `parameter` que
  le point 4 ci-dessus doit produire, et non une retouche de drive.

### L5 — Pédalier interne contre pédalier externe, et allocation des PC (S)

1. `scripts/device_pc_alloc.py`, prévu au §5.4 et absent : réconciliation PC ↔ rigs,
   128 valeurs pour ~1980 morceaux, PC révocable et jamais une identité.
2. Règle de choix écrite par rig : **scènes internes** pour les contrastes d'un même
   morceau (pas de coupure des queues) ; **Program Change via Chocolate** pour changer
   de morceau. Le manuel est désormais formel (p. 24) : les queues sont indisponibles
   au changement de rig dès qu'un bloc NAM **de quelque type** est présent, et le
   constructeur recommande lui-même le Switch Doubling pour les conserver entre deux
   captures. Les 15 rigs `#foot` à NAM coupent donc leurs queues à chaque appui.
3. **Nouveau — le Chocolate peut rappeler des scènes.** Les dix scènes sont
   adressables directement en **CC 21–30**, et la banque A/B en **CC 20**
   (pp. 71–72). Le pédalier n'a donc pas à dépenser ses 4 × 4 assignations
   uniquement en Program Change : une partie peut rappeler des scènes **dans le rig
   courant**, sans changement de rig. La conservation des queues dépend aussi des
   effets et des transitions ; elle reste à qualifier. À arbitrer par morceau,
   et à écrire dans la fiche avec le coût en boutons.
4. Exposer ce choix dans la fiche et dans l'inventaire du rig.

### L6 — Presets de blocs et variantes NAM multiples (L, après L3/L4)

Rappel de preset (`Scene{N}Slot{slot}Preset`), `Doubling`/`DoubleMode`, deux captures
Full ou quatre Lite, et le second état d'une assignation. Chaque élément attend sa
qualification propre ; aucun n'est annoncé comme envoyable avant. Ce lot ne retarde pas
les scènes utiles sans NAM — contrainte déjà posée par la spécification (P5 après P2/P3).

**Révision du 21 octobre.** Le **chargement** d'un preset de bloc est déjà exercé :
`Blocks.loadBlockPreset(["Amp", "+64 Black Lux Vib", 0])`, 22 appels réels tous
acquittés `true` lors de la campagne `mam-bank`. Ce qui reste inconnu est le
**rappel par une scène**, qui passe par la propriété `Scene{N}Slot{M}Preset` et non
par cette méthode. Le lot se réduit donc à cette propriété, au Doubling/Path d'une
scène, et à `createNewSceneState` pour le second état.

### L7 — Fiche jouable imprimable (S, zéro appareil, parallélisable tout de suite)

`preview` de [performance.py:474](../src/fretwise/rig_research/performance.py#L474) contient
déjà la matrice scène × contrôle, les transitions avec la liste des contrôles réellement
modifiés, les assignations et l'état initial. Il manque un rendu papier : chaîne,
matrice, boutons/banques/gestes, geste d'initialisation, retour après solo, réservations,
inconnues. Utile immédiatement : il permet de **programmer les scènes à la main** sur le
Core pour les contrôles de performance non compilés et avant qualification
matérielle de L4.

## 3. Ordonnancement

```
L1 ──> L2 ──> L3 ──┬──> L4 ──> L6
                   └──> L5
L7 (indépendant, à tout moment)
```

L2 a besoin de L1 pour citer sa recette, et d'un inventaire de noms pour refuser un
chemin inventé — l'inventaire des noms existe déjà. L3 n'est bloquant que pour la
compilation complète d'une performance ; L4 peut démarrer sur un rig dont les fichiers
sont déjà en place. L7 ne dépend de rien.

## 4. Ce que chaque lot ne prouve pas

| Lot | Limite à écrire dans son rapport |
|---|---|
| L1 | une admission d'archive ne qualifie aucune capacité de l'appareil |
| L2 | un fichier chargé n'est ni une capture authentifiée, ni un son validé |
| L3 | `ready` désigne des données exploitables, jamais une performance ou un son |
| L4 | des scènes persistées ne prouvent ni l'absence de clic, ni la latence, ni le confort de jeu |
| L5 | une carte PC relue dans un éditeur n'est pas un essai au pied |
| L6 | deux instances NAM ne prouvent pas deux captures chargées |

Les quatre drapeaux `nativeReady`, `hardwareQualified`, `persistenceQualified` et
`audioQualified` restent indépendants : aucun lot n'en lève plus d'un.

## 5. Autorisations matérielles demandées, une par une

1. **L2** — un rig `#FW - ` neuf, un NAM et un IR du Core, création + sauvegarde +
   rechargement + mesure CPU.
2. **L4** — le même rig, trois scènes de bypass, écriture `/Evil/Engine/FootSwitch`
   relue, sauvegarde, rechargement, puis trois appuis guidés.
3. **L4 bis** — compte rendu d'écoute du musicien : guitare, micros, monitoring,
   niveaux comparés.

Rien ne touche `Test nam`, ni les 16 rigs `#foot …`, ni les 118 rigs faits main.
