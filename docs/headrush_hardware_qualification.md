# Qualification HeadRush : protocole à exécuter sur appareil autorisé

Statut : protocole de qualification ; les résultats de chaque campagne sont conservés
dans son journal et ses observations, avec leurs empreintes. Ce document ne vaut pas
constat d'exécution. Les répétitions de `execution.py` utilisent exclusivement un
transport simulé. Le parcours distinct `qualification.py` peut effectuer deux
chargements natifs explicitement autorisés, dans les limites décrites ci-dessous.
Aucun de ces tests ne prouve, à lui seul, persistance matérielle, geste physique ou audio.

Références : [H01–H18 et PERF-01–08](headrush_performance_rigs_spec.md),
[conception et preuves](headrush_rig_research_architecture.md).
Le contrat M5 reste inchangé.

## Périmètre et conditions d'entrée

La cible est le **GUID et le nom explicitement approuvés pour la campagne**.
Aucun nom de rig inventé par le protocole ne remplace cette sélection. Le nom seul
ne suffit pas à identifier une cible. Pour modifier paramètres ou scènes, privilégier
un rig de test dédié et préserver les ressources partagées. Le retour vers le rig
source fait partie du périmètre à autoriser lorsqu'un changement de rig est prévu.
Une sauvegarde JSON n'est pas un rollback natif démontré : conserver aussi l'export
natif utilisateur lorsque disponible et vérifier sa procédure de restauration.

Pour une campagne modifiant paramètres, scènes ou assignations, préparer avant
l'autorisation d'écriture un dossier concret contenant :

1. Produit, appareil cible, firmware, version applicative et empreinte du catalogue ;
   profil de capacités avec preuve datée de chaque fonction utilisée, et portée
   `rig` / `global` / `transient`. Les valeurs d'enum ne viennent pas d'une supposition.
2. GUID et nom du rig de test, état avant complet et stable : chaîne, chaque paramètre
   touché ou préservé, Hardware Assign, scène initiale, banque/mode pertinents,
   presets/assets exacts et leurs empreintes. Aucune lecture manquante ni dialogue ouvert.
3. Intention retenue, matrice passages/sons et attribution de chaque contrôle ;
   identité des instances séparée de leur slot, et gestes physiques à tester.
4. Plan compilé exact, mutations ordonnées, valeurs avant/après, assertions de relecture,
   créations de ressources et portée, choix de sauvegarde/rechargement, empreintes complètes.
5. Sauvegarde avant immuable, destination des journaux et résultats ; procédure d'arrêt
   et retour manuel validée. Aucun preset partagé ne doit être remplacé.
6. Autorisation humaine portant sur **cet appareil, ce GUID, ce plan et cette fenêtre
   d'essai** ; activer écriture seulement ensuite. Un succès de tests ou un profil JSON
   indiquant `supported` ne constitue pas cette autorisation.

L'exécuteur de plans de performance reste limité à la simulation. Son éventuel
adaptateur matériel devra être revu et qualifié séparément. Le parcours natif de
chargement seul ne permet aucune écriture de paramètre, scène, preset ou assignation.
La présence de ce parcours ne constitue pas une autorisation de l'exécuter.

## Matrice de sortie

| Cas | Condition requise | Preuve attendue |
|---|---|---|
| H01 | Aucun champ ou geste ignoré | Import rejeté avec chemin ou commande compilée et vérifiable |
| H02 | Couplet → Solo → Couplet restaure tous contrôles propriétaires | États attendus et relus identiques, preset compris |
| H03 | Solo direct et rappels hors ordre sont déterministes | Solo ; Refrain → Couplet ; Couplet → Couplet |
| H04 | Effet manuel conservé ou repris selon politique explicite | Chorus manuel puis toutes scènes, dans les deux sens |
| H05 | Groupe ON/OFF ne modifie que ses contrôles | ON → commande disjointe → OFF ; alternance native mesurée |
| H06 | Propriétés concurrentes refusées | Même contrôle ; preset écrasant contrôle manuel ; alias natif |
| H07 | Maintien/release défini, aucun retour précédent inventé | Press → scène → release ; release absent ; fonction refusée si inconnue |
| H08 | Instances, slots, banques et scènes non confondus | Déplacement instance et changement mode/banque invalident mappings |
| H09 | Chaque dépendance identifiée et présente | Fichier absent, homonyme, contenu modifié et preset renommé refusés |
| H10 | Consentement lié à tout plan et choix de persistance | Scène, assignation, nom, ressource, état avant ou save modifié : jeton invalide |
| H11 | Effet incertain conservé après panne | Journal écrit avant tentative, aucune répétition automatique, relecture avant nouveau plan |
| H12 | Sauvegarde réellement persistée | Save acquitté puis autre rig → rechargement rig test → comparaison complète |
| H13 | Budget résident et disponibilité établis | Bypass compté ; Full/Lite/A1, stéréo, fichiers et DSP observé distincts |
| H14 | Chaque type de transition mesuré séparément | Niveau, crêtes/clics, latence et queues : bypass, preset, scène, Doubling, rig |
| H15 | Autonomie sans FretWise | Déconnexion après préparation ; séquences jouées sur appareil seul |
| H16 | Ergonomie réelle conforme | Gestes/bank changes comptés, retour après erreur, repères lisibles |
| H17 | Dérive native invalide aperçu avant mutation | Modification tactile de paramètre, assignation, preset ou cible ; zéro écriture |
| H18 | Portée preset exhaustive et ressources partagées protégées | Gain manuel affecté détecté ; preset utilisé ailleurs inchangé |

Une mention « prêt à jouer » exige les preuves applicables H12–H16.
Compilation, lecture conforme, sauvegarde acquittée et préférence d'écoute sont
des résultats distincts, conservés séparément.

## Campagne progressive sur le rig de test

### 1. Qualification passive

Lire métadonnées et état sans `loadRig`, `saveRig`, `set_properties` ni `invoke`.
La collecte de noms utilise seulement la méthode déjà admise `blockPresets`.
Consigner les appels exacts et comparer état avant/après. Une bibliothèque de noms
ne prouve pas contenu des presets. Ne jamais charger successivement tous les rigs
sous l'étiquette « inventaire passif ».

Deux captures cohérentes détectent une dérive visible ; elles ne constituent pas
une transaction atomique. Répéter la lecture après tout changement tactile observé.
Un champ absent devient inconnu. Un module non résolu ou FootSwitch vide empêche
de considérer la sauvegarde comme complète. Borner durée, nombre d'appels et réponses.

### 2. Observation avec deux chargements explicitement autorisés

`qualification.execute_load_only` et `CoreLoadOnlyTransport` forment un parcours
distinct de la simulation de performance. Le contrat actuel accepte uniquement
une cible **`#FW - SCRATCH` avec son GUID exact approuvé**, puis le retour au GUID
source approuvé. Il ne crée ni ne renomme cette cible et refuse de la remplacer
par un homonyme. Une autre cible nécessite un contrat et un plan revus pour elle.

Le plan `headrush.load-only.review.v1` fixe l'appareil, le firmware, l'empreinte
de `ModuleTypes`, les deux identités, la sauvegarde et les deux appels exacts à
`/Evil/API/Rigs.loadRigConfirm([guid, ""])`. Son `reviewHash` doit correspondre
à la confirmation. L'opérateur confirme aussi que le travail source à conserver
est sauvegardé ou exporté : `dirty=false` ne démontre pas cette conservation,
notamment pour Program Change. La sauvegarde JSON n'est pas une restauration native.

Avant tout accès au transport, le parcours réserve une marque exclusive durable
liée au hash, à côté du plan, puis un journal. Une nouvelle destination de journal
ne permet pas de rejouer ce plan. Les liens symboliques et points de réanalyse
Windows sont refusés sur les chemins de stockage et leurs ancêtres.

Les contrôles suivants précèdent les chargements :

- Identité appareil/firmware/catalogue exacte, bibliothèque contenant les GUID et
  noms source et scratch, dialogue explicitement fermé et `dirty` explicitement faux.
- Deux lectures source cohérentes, correspondant à la sauvegarde approuvée hors
  horodatage et CPU. Paramètres, FootSwitch et chaîne doivent être complets ; le
  routage et les queues de la chaîne brute sont également conservés dans le journal.
- Journal `unknown` écrit et synchronisé avant chaque tentative de chargement.
  Un résultat autre que le booléen `true` interrompt le parcours ; même `true` exige
  ensuite la relecture de l'identité et du contenu.
- Deux lectures du scratch enregistrées, puis deux nouvelles lectures avant retour.
  Tout changement entre ces captures, même avec `dirty=false`, bloque le retour.
- Après le second chargement, deux lectures source comparées à l'état initial.
  Tout écart est signalé sans correction ni troisième chargement.

Maximum : deux tentatives de chargement. Zéro sauvegarde, discard, création,
suppression, message MIDI, modification de preset, de paramètre ou d'assignation.
Après une réponse perdue, un échec de lecture ou de journal, aucune commande
compensatoire n'est déduite. Le scratch peut rester sélectionné ; le journal doit
alors rester incertain et guider une décision humaine séparée.

Un résultat `completed` démontre seulement le parcours observé source → scratch →
source et l'égalité du contenu relu dans ce périmètre. `nativeReady`,
`hardwareGesturesQualified`, `persistenceQualified` et `audioQualified` restent faux.
Les captures multiples détectent des dérives visibles sans rendre l'appareil
transactionnel ; aucune intervention concurrente sur l'appareil n'est admise
pendant cette fenêtre d'essai.

#### Observation réelle du 14 octobre 2026 : refus avant chargement

À `05:16:27 UTC`, le parcours autorisé pour le plan
`3464375d6b0adf8d1bbf90f7d9cc6cce935096f41efa07f082420e53761575cf` s'est arrêté
sur `refused` : le rig courant différait du GUID source approuvé. Le journal porte
`loadCalls=[]`, `scratchObserved=false` et `sourceRestored=false`. Aucun chargement,
retour ou changement de paramètre n'a été exécuté par ce parcours.

La relecture passive à `05:16:47 UTC` identifie **`#FW - beatles - yesterday`**,
GUID `5de5bc82-549d-4809-9802-0cad11ea2e55`, avec `dirty=false` et dialogue fermé.
Le plan visait comme source **`#FW - Green Day - American Idiot`**, GUID
`f24f2325-51ce-4790-acfc-1d65379fa9b1`. L'autorisation et la confirmation de
conservation de ce dernier ne sont pas transférées automatiquement au rig courant.
Un nouveau plan concret et la confirmation de conservation du nouveau rig source
sont nécessaires pour autoriser une autre tentative.

Preuves locales, conservées sans réécriture :

- Journal : `output/headrush-workbench/passive/load-only-journals/3464375d6b0adf8d1bbf90f7d9cc6cce935096f41efa07f082420e53761575cf/journal.json`.
- Relecture : `output/headrush-workbench/passive/current-selection-after-refusal.json`.

Ce résultat vérifie le refus effectif d'une cible source périmée. Il ne démontre
ni chargement du scratch, ni aller-retour, ni qualification de performance.

#### Retour restant après publication asynchrone du chargement

`execute_remaining_return` traite seulement un premier chargement resté en attente
avant validation du scratch : ancien journal `unknown`, exactement une tentative
vers le GUID Scratch, `pending` égal à cette tentative, `scratchObserved=false`.
Un arrêt après constat d'une modification d'un scratch déjà validé n'est pas repris
par cette voie. Le premier chargement n'est jamais rejoué.

L'opérateur invoque explicitement le **second chargement jamais tenté** du plan
déjà autorisé, après deux nouvelles captures passives cohérentes. Cette autorisation
doit toujours couvrir exactement son GUID source ; aucun scope supplémentaire
n'est inféré. Empreintes du plan, journal initial, réservation, sauvegarde et
observations sont vérifiées avant l'accès matériel et avant l'appel. Une réservation
exclusive distincte empêche tout second essai du retour, même avec un autre journal.
Le journal initial et toutes ses preuves restent inchangés.

Deux lectures fraîches doivent encore égaler la réconciliation Scratch. Le retour
est journalisé avant l'unique invocation, de séquence globale 2. Après celle-ci,
les lectures seules sont bornées par défaut à 12 observations et 8 secondes,
avec pause de 0,2 seconde ; le délai est contrôlé entre appels réseau et n'interrompt
pas une lecture en cours. Les identités source ou Scratch peuvent apparaître
transitoirement, mais aucune autre identité, dialogue, garde, table ou bibliothèque
modifiée n'est admise. Seules **deux observations source consécutives, entièrement
égales à l'état avant**, permettent `completed`. Les données reçues sont conservées
avant leur validation afin de garder les divergences. Aucun nouvel appel de
chargement ne découle d'une lecture invalide ou d'un dépassement de délai.

#### Observation réelle : sélection source revenue, égalité brute incomplète

Nouveau plan `081abed9ce40ab4b4449c8530ae131b5e3568528fe211f1a2880fb2e19b47df5`,
autorisé avec confirmation de sauvegarde de Yesterday :

- `05:39:37 UTC` : premier chargement Scratch. Son identité apparaît dans une
  capture contenant encore la chaîne Yesterday ; la lecture suivante détecte une
  incohérence chaîne brute/snapshot. Journal initial `unknown`, un seul appel.
- `05:40:19 UTC` : deux captures passives stables de Scratch, Amp slot 3, Cab slot 4,
  PC 112, dialogue fermé, `dirty=false`.
- `05:51:05 UTC` : retour restant vers Yesterday, unique deuxième chargement.
  Douze observations retrouvent Yesterday mais pas l'égalité brute complète.
- `05:54:35 UTC` : deux nouvelles captures passives stables confirment Yesterday,
  PC 6. Chaîne canonique, paramètres des blocs, Rig et FootSwitch concordent avec
  la source avant. Seul `chainProperties.EffectType4` vaut 3 au lieu de 0, alors
  que `ModuleType4=0` identifie toujours un emplacement vide.

Les métadonnées actuelles nomment les catégories `Normal=0`, `Pedal=1`, `Amp=2`,
`Cab=3`, `External=4`, `Looper=5`. Le slot 4 contenait Cab sur Scratch ; ses slots
vides 6/7 conservaient eux aussi des catégories Amp/Cab précédentes. Une catégorie
non réinitialisée à la libération du slot est une hypothèse cohérente avec ces
lectures, **sans preuve de son innocuité audio/DSP ou de sa portée persistante**.
Le champ n'est pas supprimé du comparateur pour rendre l'essai positif.

Résultat : les deux chargements autorisés ont été effectués, Yesterday est
sélectionné, aucune écriture de paramètre ni sauvegarde/discard ; le journal de
retour reste `unknown` et `sourceRestored=false` pour l'égalité intégrale demandée.
Ce résultat ne qualifie pas scènes, persistance ou audio.

Preuves locales : `output/headrush-workbench/passive/load-only-journals/` contient
les journaux du hash ci-dessus et de son suffixe `-return` ;
`reconciliation-20261014T054019Z/`, `return-verification-20261014T055435Z/` et
`return-differences.json` conservent captures, métadonnées et comparaison.
Le code du retour a été vérifié par **151 tests factices**, dont 85 nouveaux cas
de reprise. Rapport : `output/headrush-workbench/pytest-qualification-return.xml`.

### 3. Première mutation minimale de paramètre

Choisir un seul contrôle de bypass documenté sur une instance explicitement identifiée.
L'essai qualifie son effet matériel ; il ne suppose pas cette qualification déjà acquise.
Consigner le journal préparé et l'empreinte de confirmation avant d'activer écriture.
Relire rig/dialogue/paramètres/assignations/presets juste avant la mutation.
Comparer immédiatement **tout état pertinent**, y compris contrôles censés rester fixes.
Au moindre écart, arrêter ; aucune sauvegarde, aucune poursuite automatique.

### 4. Scènes et gestes

Ajouter les scènes Couplet, Refrain et Solo après la preuve de mutation minimale.
Exécuter H02–H08 dans l'ordre puis hors ordre. Tester séparément rappel direct,
bascule, second état, appui, relâchement et maintien : aucun n'en prouve un autre.
Filmer appuis et écran si autorisé ; noter banque, bouton physique, index natif,
état avant, geste, état après et nombre d'actions réellement nécessaires.

### 5. Sauvegarde et rechargement

L'autorisation doit inclure le changement temporaire de rig nécessaire au test.
Sauver, contrôler acquittement, charger un autre rig de test connu puis recharger
le GUID original. Relire scènes, assignations, presets, paramètres et état initial.
`dirty=false`, succès HTTP et retour de `saveRig` ne suffisent pas.
Redémarrage seulement dans une autorisation distincte et explicite ; sinon le marquer
non testé. Toute initialisation manuelle requise devient une étape visible du dossier.

### 6. Audio, ressources et jeu humain

Documenter guitare, micros, volume, interface, monitoring, niveaux et référence.
Réutiliser une prise DI autorisée si disponible ; sinon consigner variation de jeu.
Comparer timbres à niveau perçu comparable, puis tester le rôle de solo avec accompagnement.
Capturer attaque, accord, note tenue et transition ; mesurer crête, clic, silence,
latence et durée de queue séparément pour chaque type de transition.
Les critères d'acceptation viennent du besoin musical et sont fixés avant l'essai.

Tester d'abord scènes sans NAM. Pour NAM, relever chaque fichier résident et son hash,
qualité Full/Lite/A1, calibration, inclusion éventuelle du baffle et unités résidentes ;
ne pas déduire économie DSP d'un bypass. Qualifier portée du sélecteur A/B avant
de promettre indépendance de plusieurs blocs. Mesurer charge réelle et transitions.
Une métadonnée ou nom de firmware ne suffit pas à certifier faisabilité.

Déconnecter FretWise ; jouer toutes commandes prévues, changer banque, revenir au
refrain après une erreur d'appui. Conserver résultats audio et ergonomie même s'ils
contredisent une amélioration du solo ou la préférence pour une variante.

## Pannes et reprise

Injecter d'abord en simulation une panne avant/après chaque mutation et chaque
relecture, réponse perdue après effet réel simulé, save refusé, reload divergent,
interruption du processus et échec disque après mutation.

Pour `execution.py`, les états du journal sont `prepared`, `started`, `unknown`,
`readback_verified`, `persisted`. Ils décrivent uniquement une répétition simulée.
`started` après interruption est aussi incertain que `unknown`.
Écrire `started` avant chaque tentative ; conserver opération en attente et celles
déjà relues. Ne jamais annoncer rollback ni retenter `saveRigAs` après réponse perdue.
Ne jamais supprimer une ressource créée si son identité ou ses utilisateurs sont inconnus.

La réconciliation lit et consigne état actuel ; elle ne rejoue aucune commande et
ne transforme pas cet état en preuve de persistance. Répéter une mutation déjà tentée
ou élargir son périmètre exige nouveau plan, sauvegarde et confirmation. Le seul
retour jamais tenté peut rester couvert par l'autorisation initiale, sous les
conditions strictes du parcours explicite décrit au §2 ; il n'est jamais déduit
automatiquement d'une réconciliation.
Un verrou local du simulateur abandonné après crash demande examen du journal et absence vérifiée
de processus actif avant retrait manuel. Aucun nettoyage automatique des preuves.
Pour le parcours matériel de chargement seul, les états sont `started`, `unknown`,
`refused` et `completed`. La réservation adjacente au plan est conservée après
succès, refus ou interruption. Changer de journal ou supprimer cette preuve ne
constitue pas une autorisation de recommencer les chargements.

## Fiche de résultat minimale

Conserver : ID campagne, opérateur, date, appareil/GUID/versions, empreintes intention,
ressources/profil/plan/avant, ID journal, cas Hxx, condition de départ, action exacte,
résultat attendu, observation réelle, preuve locale, verdict `pass` / `fail` / `not_run`,
limitations et décision suivante. Une preuve audio ou un essai humain ne peut pas
être inventé par une fixture. Séparer dans le compte rendu tests simulés, lectures
passives, chargements réellement observés et fonctions restant non testées.

## Banc expérimental de scènes en RAM

`rig_research/scene_qualification.py` fournit un essai distinct du chargement seul.
Son plan `headrush.scene-trial.plan.v1` lie deux captures de chaque rig, leurs
empreintes, les métadonnées de l'appareil, le code éditeur et les valeurs exactes.
`scene_transport.py` adapte ce contrat au Core : aucun accès réseau à la construction,
deux GUID admissibles, `Amp.On` booléen et les six propriétés FootSwitch prévues
seulement. Il n'expose ni déclencheur de scène synthétique, ni sauvegarde, ni discard.
Ce parcours n'est pas raccordé à une écriture automatique dans l'atelier web.

La première portée vise l'Amp déjà présent. Elle ne change ni son modèle, ni son
gain, ni un preset. Le bypass de l'ampli peut modifier fortement timbre et niveau :
ce n'est pas l'activation d'un effet discret. Un consentement de session distinct
est requis pour ce plan ; l'ancien accord des deux chargements est entièrement consommé.

Budget maximal : **trois chargements, cinq PUT, trois appuis courts relâchés,
zéro sauvegarde/discard**. Séquence : source → Scratch, Amp OFF → ON, configuration
de deux scènes à un état, constat de leur accès, appuis OFF → ON → OFF, inverse
exact des réglages, rechargement Scratch puis retour source si toutes les gardes passent.
Chaque PUT à plusieurs propriétés peut être partiel ; son acquittement ne vaut pas preuve.

Sur le Scratch observé, les six valeurs proposées sont :

| Propriété | Avant | Essai |
|---|---:|---:|
| `ModeNew1` | `0` | `2` |
| `ModeNew2` | `0` | `2` |
| `UserFootSwitchText1` | `""` | `"FW QA OFF"` |
| `UserFootSwitchText2` | `""` | `"FW QA ON"` |
| `Scene1_3_Mode` | `0` | `2` |
| `Scene2_3_Mode` | `0` | `1` |

Les valeurs intermédiaires dérivées doivent être déclarées exactement, avec base
`hypothesis` ou `observed`. Une liste vide signifie hypothèse « aucun autre delta »,
pas preuve d'absence de delta. Aucun champ FootSwitch n'est ignoré globalement.
`LastScene`, indicateurs ou `dirty` résiduels peuvent empêcher le retour ; l'essai
s'arrête alors `unknown`, sans chargement ni compensation supplémentaire.
Cette première stratégie n'est donc pas une garantie de restauration automatique.

Les fonctions publiques séparent les opérations : `validate_scene_trial_plan`
contrôle hors appareil ; `start_scene_trial` réserve puis prépare ;
`advance_scene_trial` reçoit un compte rendu humain lié au défi courant ;
`restore_scene_trial` utilise uniquement l'inverse prévu ;
`reconcile_scene_trial` relit sans poursuivre. La présence d'un label ou le compte
rendu humain seul ne prouve pas l'effet : une relecture complète doit corroborer l'appui.

Le bundle actuel affiche dix tuiles d'assignation sur deux rangées ; cela ne prouve
pas leur correspondance avec boutons, banque et mode physiques. Il lit plusieurs
indicateurs dérivés sans en définir la mise à jour native. En mode scène, une tuile
dessinée éteinte ne constitue pas une preuve d'ampli OFF. L'accès physique reste à
constater avant qualification. Sans cible et défi d'accès explicites, le plan reste
`ready=false`. Un essai peut proposer des positions comme hypothèses et conserver
« banque non affichée » ; `ready=true` signifie alors admissible à l'expérimentation,
pas accès physique prouvé. Le constat des libellés aux positions prévues après
configuration est obligatoire avant le premier appui. Une absence ou divergence
arrête l'essai ; elle n'autorise aucun changement de banque ou inverse implicite.

Même une campagne expérimentale entièrement observée conserve `nativeReady=false` :
persistance, audio, autonomie hors réseau et autres gestes demandent leurs propres essais.

### Observation distincte des deux appuis restant après un OFF réconcilié

Le parcours local `scene_finish.py` couvre uniquement ON puis OFF, après un
premier OFF déclaré et observé dont le témoin s'est arrêté sur `dirty=true→false`.
Il répond à H08 (adressage constaté), H10 (nouveau plan et consentement), H11
(journal incertain conservé sans rejeu) et H17 (garde complète avant observation).
Il ne qualifie pas H12-H16 ni les interactions complexes.

Le parent doit être un témoin réparé audité, terminal `unknown`, exactement un
rapport OFF, trois lectures au total et aucune étape promue. Sa dernière capture
doit montrer seulement les quatre différences réellement constatées : ampli OFF,
dirty=false, LastScene=6 et SceneActive7=true. Deux captures passives distinctes
et postérieures doivent être égales à cette observation complète. Le journal,
le plan, la réservation et toutes les dépendances du parent restent immuables.

Le nouveau plan fixe OFF sur bouton 2 et ON sur bouton 3, déjà confirmés par le
musicien. Son accord porte sur deux appuis courts relâchés, dans cet ordre : ON,
puis OFF. Une réservation unique attachée au parent empêche de recréer un budget
par copie du plan ou changement de répertoire. Le lecteur n'expose aucun PUT,
chargement, save, discard ou compensation et ne rejoue jamais le premier OFF.

Deux captures initiales doivent encore égaler la réconciliation. Après chaque
rapport humain lié au défi courant, deux captures consécutives stables doivent
corroborer Amp.On=true puis false. Chaque période est bornée à 12 lectures et
huit secondes d'acceptation, sans préemption d'une requête réseau en cours ; le
budget total est de 26 captures. Tout échec rend ce nouveau journal terminal
`unknown`, sans geste suivant ni répétition automatique.

L'enveloppe admet dirty comme booléen observé, LastScene dans {-1,6,7}, et les
vingt booléens SceneActive1..10/FootSwitchOn1..10. Chaque variation reste archivée.
Les autres champs restent entièrement comparés, sauf Amp.On attendu, horodatage
et charge CPU. **dirty=false ne prouve jamais une sauvegarde ou une persistance.**
Le résultat `complete` de ce suivi ne décrit que les deux observations ; il ne
réécrit pas le statut du premier témoin. `nativeReady`, `hardwareQualified` et
`persistenceQualified` restent false.

#### Résultat matériel observé le 14 octobre 2026

Plan `522facdae315f65e953c35c27623281944ca3848c7f06946a4f84dd26e74f9a6`,
code testé `a0cd7b17b661bcdf28a57bf9a4f4eddec18be351` : consentement reçu,
ON bouton 3 puis OFF bouton 2 déclarés courts et relâchés. Deux captures stables
confirment chaque état, respectivement à **14:07:24–25** et **14:08:17–18 Paris**.
Le suivi termine `complete`, deux gestes et six lectures au total, sans mutation
logicielle, sauvegarde, chargement ou restauration. État final identique au départ
hors horodatage/CPU : Scratch, ampli OFF, scènes 7/8 toujours configurées.

Audit QA indépendant des six captures et scellés conforme. Journal final :
`output/headrush-workbench/passive/scene-finish-journals/522facdae315f65e953c35c27623281944ca3848c7f06946a4f84dd26e74f9a6/journal.json`.
SHA256 fichier : `ea9473575886695f77e1ea6a1f28f5fc238efc26d8cdaae6a2b75aa5375e1012`.
Le parent `unknown` est conservé. `dirty=false` n'est qu'une valeur observée.
La preuve porte uniquement sur ces deux rappels après le premier OFF réconcilié ;
persistance, DSP, audio et autonomie restent non qualifiés.

### Essai H12 borné de sauvegarde et rechargement

`scene_persistence.py` fournit un parcours local distinct, sans reprise automatique :
un `saveRig([])` sur le Scratch dont les rappels viennent d'être audités, un
`loadRigConfirm([GUID_destination, ""])`, puis un retour au GUID Scratch.
Le plan lie le journal `scene_finish` complet, ses deux captures finales, deux
captures complètes de la destination, les métadonnées natives `x-methods` et
les empreintes du logiciel. La préparation ne réserve rien et ne contacte pas
l'appareil. Un accord nouveau couvre explicitement l'écrasement du Scratch
sauvegardé par sa configuration d'essai et les deux chargements.

Avant chacun des trois effets : deux captures complètes identiques à l'état
attendu, `dirty=false`, dialogue fermé, preuves inchangées. La réservation unique
est attachée au parent ; l'opération en attente est durable avant son appel.
Les accusés doivent être strictement booléens et vrais. Une réponse perdue,
une garde invalide ou une erreur disque interdit l'effet suivant et tout rejeu.

Après sauvegarde, deux captures doivent égaler entièrement le départ. Après les
chargements, seuls dirty, LastScene dans {-1,6,7} et les vingt booléens
SceneActive/FootSwitchOn sont projetés séparément. Chaque capture brute et ses
différences sont conservées. Tous les paramètres, chaînes, scènes et assignations
restent comparés. Deux captures consécutives doivent être stables, indicateurs
compris. Le budget est d'une sauvegarde, deux chargements et 42 captures, avec
12 captures / huit secondes d'acceptation après chaque effet ; une requête en
cours n'est pas interrompue. Aucun PUT, discard, geste, redémarrage ou compensation.

Une seule paire de destination alternative peut être déclarée. Les deux
configurations complètes doivent différer exclusivement par EffectType4 0/3 sur
un emplacement 4 vide, conformément aux deux observations de Yesterday. Ce
champ n'est jamais ignoré : la destination doit correspondre à une des deux
configurations connues, et la garde avant retour exige l'état réellement observé.
Cette alternative n'assouplit aucun contrôle sur Scratch.

Un résultat matériel complet peut produire `persistenceAfterReloadObserved=true`
pour cette seule configuration après aller-retour. Une fixture peut uniquement
produire `simulationPersistenceVerified=true`. Les indicateurs globaux
`nativeReady`, `hardwareQualified`, `persistenceQualified`, `audioQualified` et
`powerCycleQualified` restent false. La réussite laisse Scratch sélectionné et
sauvegardé avec l'ampli OFF ; elle ne restaure pas son état initial.

#### Résultat H12 réel du 14 octobre 2026

Plan `906fcca44a6f9c2277f441c210e0985306ec15e70783b8b9b162bb8a37e63475`,
code testé `22a4f64106ab763183be487b7a90837ed36a5f7f` : accord explicite puis
exécution de 14:44:34 à 14:44:48 Paris. Journal `complete`, une sauvegarde de
Scratch, deux chargements, quatorze captures ; aucune opération en attente.
Chaque opération a un acquittement vrai et une double preuve stable.

Yesterday est réellement relu dans sa variante historique EffectType4=3,
empreinte stable `08f81496d5778d8b276cdf6a52f065a0e380a6fb9c97916ad4a0a2693a843bb6`.
Après retour, les captures 12/13 horodatées 14:44:45–46 retrouvent exactement Scratch,
ampli OFF, scènes 7/8 et assignations conservées, indicateurs compris.
L'empreinte stable finale égale celle du départ :
`50e4b1dc616adb2b9b0bdab08ee9abc04ee0b62b1f1989de2da4bc5d203d60ca`.
Deux publications transitoires sont archivées pendant les chargements ; elles
ne constituent pas les captures finales de validation.

La configuration QA a remplacé la version enregistrée de Scratch, conformément
à l'accord. `persistenceAfterReloadObserved=true` est limité à ce rig et cet
aller-retour. Aucun nouveau geste, redémarrage, audio, jeu déconnecté ou DSP
n'est qualifié. Les cinq indicateurs globaux restent false.
Journal : `output/headrush-workbench/passive/scene-persistence-journals/906fcca44a6f9c2277f441c210e0985306ec15e70783b8b9b162bb8a37e63475/journal.json`.
Scellé : `acabdb91c21099f745f27260572e034b38c0c233849dd0b12e60e37f3327f8b2`.
SHA256 fichier : `3fce25ab94282c04ac87dd52f514092202338b823be743627375a54f45b8753b`.
Audit QA indépendant conforme : 52 fichiers référencés, 44 événements, 14 captures,
réservation et parents inchangés. Les boutons n'ont pas été réessayés après ce
rechargement ; leur comportement post-rechargement reste à observer.

#### Premier rappel post-rechargement : repérage corrigé, séquence arrêtée

Le protocole distinct de quatre appuis ON→ON→OFF→OFF a reçu un accord. Après
deux captures initiales OFF, le premier rapport humain contredit le repérage
historique. Positions déclarées, de gauche à droite en comptant Prev :
**Prev, vide, FW QA OFF, FW QA ON, Next rig**. Un unique appui court et relâché
sur ON4 est confirmé ultérieurement. L'ancien plan ON3/OFF2 reste arrêté ;
aucun des trois gestes suivants n'est demandé.

Les deux captures de réconciliation à 14:01:19/22 UTC confirment Scratch stable,
ampli ON et dialogue fermé, empreinte
`66fa1d734094918faf9c30eaeb8896d3944ec04f9edc631e7b5c21b48004addb`.
Seuls Amp.On, LastScene et SceneActive7/8 changent depuis le préflight.
Quatre captures et un geste déclaré sont consommés, sans mutation logicielle,
chargement, sauvegarde ou déconnexion. Les anciennes preuves restent intactes.

Le clic est déclaré audible dans l'enceinte ; cause, amplitude et latence
restent inconnues. Aucun constat de coupure ou retard n'est fourni. Cela ne
valide ni H03 général ni la qualité sonore. La corrélation physique historique
2/3 est contestée ; le rapport corrigé 3/4 doit être corroboré séparément pour
une réutilisation automatique. H12 et les observations natives restent limités
à leurs constats. Tous les indicateurs globaux de qualification restent false.

Compte rendu : `output/headrush-workbench/post-reload-listening-result.md`.

#### Suite corrigée : ON répété corroboré, alternances non dénombrées

La revue distincte `ecb20c1a3310a0bb8cbe49c1f830a94ff367ecf93473ac3b458f171b0bd4d96b`
est ensuite autorisée pour ON4→OFF3→OFF3, trois gestes et huit captures maximum.
Deux lectures de départ retrouvent ON. Le rappel ON4 confirmé par le musicien
est corroboré à 17:42:33–34 Paris, sans différence avec le préflight hors temps/CPU.
Le retour sans clic ni retard reste qualitatif, sans mesure de latence.

Après la consigne OFF3, la première lecture à 17:46:04 Paris retrouve exactement
ON. Arrêt immédiat, cinq captures au total, sans deuxième lecture OFF ni dernière
consigne. Le musicien précise avoir alterné plusieurs fois OFF et ON, avec
changement sonore. Nombre total de gestes et dernier bouton inconnus ; le
contrôle d'un OFF isolé et le respect du budget ne sont donc pas établis.
Cette lecture ON ne démontre pas une panne du rappel OFF.

L'interprétation antérieure d'un OFF unique est conservée en archive, remplacée
par cette clarification dans le journal courant. Aucune écriture logicielle,
sauvegarde, chargement ou déconnexion. L'essai reste `stopped`, qualifications
globales false ; les preuves H12 et historiques restent inchangées.
Compte rendu : `output/headrush-workbench/post-reload-listening-corrected-result.md`.

#### Contrôle distinct OFF isolé puis répété : résultat complet

La revue `f7ad9bd714213eec686ffac8d47371840cedaea3f8723d657f6863b4654f0b21`
est autorisée pour deux appuis séparés sur OFF central 3/5, six captures maximum.
Départ ON stable à 17:56:44–45 Paris. Premier OFF confirmé et son changé déclaré ;
deux captures à 17:58:50–51 corroborent OFF avec les quatre différences attendues
(Amp.On, LastScene, SceneActive7/8). Après le second OFF, retour « identique » :
les deux captures à 18:01:46/49 retrouvent exactement le premier OFF hors temps/CPU.

Six captures, deux appuis rapportés, journal opérateur manuel `complete` et
audit QA indépendant conforme. Zéro mutation logicielle, sauvegarde, chargement,
discard ou déconnexion. État final OFF stable
`50e4b1dc616adb2b9b0bdab08ee9abc04ee0b62b1f1989de2da4bc5d203d60ca`.
Le budget est consommé. Aucune consigne supplémentaire.

Ce sous-cas corrobore ON→OFF et le rappel répété OFF avec position humaine 3/5.
Il ne qualifie pas H03 général ni H15, ne mesure aucune latence et ne réécrit
aucun ancien essai arrêté. L'intégration automatique du repérage corrigé reste
distincte ; le conflit historique et les indicateurs globaux false sont conservés.
Compte rendu : `output/headrush-workbench/off-only-listening-result.md`.
SHA256 du journal : `440295803bf10717f47cdb678cf9211bebec83fa9db8d34a5b50b88dfd2a5938`.

#### Proposition H15 Wi-Fi : préparation historique

Le musicien confirme Wi-Fi présent, aucun câble Ethernet. La revue distincte
`37abaa1208c553eab8fa132a0705828f8b89a1b6958f832d1c205be4d1a00905`
propose ON4 connecté depuis OFF stable, puis OFF3 → ON4 → OFF3 avec Wi-Fi du Core
coupé, suivi de sa réactivation. Quatre appuis maximum, deux basculements Wi-Fi,
six tentatives de capture et une probe ; aucun chargement ni sauvegarde. Après
arrêt, seule la remise Wi-Fi ON est permise, sans nouvelle capture ou appui.

Plan `34af1286e6243cb598e7a51146a50ba0090ce953bf0ce5e19b47b6b5c8f2739b`,
suivi local `63ea03d7360917d19447d3327d89bc498ca1bb887fb1bfcf53475b8e7ba3b037`.
42 tests simulés, Ruff, mypy strict et contre-revue QA passent. La validation
locale lie 21 fichiers ; aucun accès Core ni réservation de campagne.

Les constats intermédiaires seront humains, sans état natif déduit d'une LED de
scène. Une panne de DNS/connexion seule ne prouve pas l'isolation. Les autres liens
USB/MIDI/Bluetooth restent inconnus. Toute réponse HTTP ou erreur après connexion
arrête la phase hors réseau. Aucune qualification globale n'est acquise par ces
tests. Revue exacte : `output/headrush-workbench/wifi-autonomy-review.md`.

#### H15 Wi-Fi : essai borné terminé le 15 octobre 2026

Cette revue a été explicitement autorisée puis exécutée. Avant coupure, OFF→ON
par ON4 déclaré est corroboré par deux paires complètes ; seuls les quatre champs
attendus changent. Wi-Fi OFF est confirmé par le musicien ; une unique sonde
échoue en résolution de nom avant connexion TCP (`gaierror`). Aucun accès Core
pendant OFF3 → ON4 → OFF3, trois gestes déclarés séparément. Changement sonore,
bon son puis fonctionnement normal rapportés ; états visuels de l'ampli inconnus.

Wi-Fi ON puis reconnexion confirmés. Deux captures finales à **10:30:33 Paris**
retrouvent l'état complet OFF de départ, hors date/CPU, dirty=false et dialogue
fermé. Leur SHA256 identique :
`baf3a1d9a376750e385c43aaa39039197dfb14ee2d99f4be5e8d2bef5c9e9075`.
Les appels distincts sont consignés à 08:30:33.656 et .955 UTC.

Journal `operator-log.json` sous
`output/headrush-workbench/passive/h15-wifi-34af1286e6243cb598e7a51146a50ba0090ce953bf0ce5e19b47b6b5c8f2739b/`,
SHA256 `9df6d015f450b599be913b6a15d7273c72c13184a4adaf46bf0fcd03282b7090`.
Scellé local : `3fc56170704b6857d7600255f4b54eff721610531f3c668cacbc7761c7a2918f`.
État `complete`, aucune erreur : **6/6 captures, 1/1 probe, 4/4 appuis déclarés,
2/2 basculements Wi-Fi**, zéro PUT/load/save/discard. Budget clos. Réservation,
21 références, captures, compteurs et témoignages relus indépendamment par QA.

Conclusion limitée à ces deux scènes de Scratch, cet appareil et ce firmware :
fonctionnement normal rapporté durant la coupure Wi-Fi déclarée, état OFF intégral
corroboré après reconnexion. Aucune mesure de latence/niveau, aucun état natif
intermédiaire, aucune isolation USB/MIDI/Bluetooth démontrée. H15 général et les
indicateurs globaux ne sont pas promus ; le conflit historique de repérage demeure.
Compte rendu : `output/headrush-workbench/wifi-autonomy-result.md`.
