# Atelier HeadRush : conception, simulation et retours d'écoute

L'atelier `/headrush-workbench` prolonge le [dossier musical](headrush_musical_dossier.md)
dans FretWise web et HeadRush Studio. Il conserve les variantes et refuse toute
option qu'il ne sait pas interpréter. Références : jalons 3–8 de
l'[architecture de recherche](headrush_rig_research_architecture.md),
[spécification de performance et H01–H18](headrush_performance_rigs_spec.md).

## Parcours utilisateur

1. Ouvrir `/headrush-research`, choisir version, rôle et piste source puis suivre
   « Concevoir les sons et commandes au pied ». Les autres pistes sont omises
   explicitement : aucune reconstitution automatique d'une production multipiste.
2. Préparer les demandes de recherche modulaires et importer une réponse, ou
   lancer explicitement OpenAI avec la configuration déjà enregistrée.
   Une nouvelle recherche produit une nouvelle variante du dossier.
3. Examiner l'inventaire. Le catalogue local ne découvre pas les fichiers du
   Core. Importer au besoin un inventaire passif ou des exports dont le contenu
   est connu. Voir [contrat de ressources](headrush_resources.md).
4. Renseigner guitare, micros, monitoring et nombre de gestes accepté. Choisir
   scènes par passage, pedalboard libre ou combinaison des deux. Définir les
   blocs actifs par passage, les effets facultatifs, les intentions et critères
   d'écoute. Les réglages du catalogue sont des propositions, pas les réglages
   attestés de l'artiste.
5. Comparer les contrastes demandés à une variante simplifiée lorsque des effets
   facultatifs existent. Examiner erreurs, compromis, configurations, matrice
   des scènes et gestes. Simuler les boutons dans l'ordre puis hors ordre.
6. Exporter le dossier de qualification. Il identifie les preuves manquantes ;
   il n'autorise pas l'application. Les scènes physiques, le DSP, les transitions
   audio et la persistance demandent la [campagne sur appareil](headrush_hardware_qualification.md).
7. Après une écoute réelle, consigner les résultats par passage et les conditions
   utilisées. L'historique préserve les variantes préférées et expose les
   régressions ; il ne calcule aucun pourcentage de fidélité.

Les noms, commentaires et réponses externes sont rendus comme texte. Les routes
sont réservées à l'opérateur autorisé ; la garde administrateur s'applique avant
lecture du corps et accès au stockage en mode multi-utilisateur.

## Contrats et responsabilités

| Contrat | Fonction | Limite explicite |
|---|---|---|
| `device.resources.v1` | Modèles, presets, rigs, assets et profil de capacités | Disponibilité et contenu connu distincts de qualification physique |
| `tone.brief.v1` | Contraintes joueur, fonctions sonores et passages | Repères occurrence/timecode déclarés par l'utilisateur, jamais présentés comme extraits du GP |
| `tone.candidates.v1` | Architectures, configurations, comparaison et dépendances | Candidats hors appareil ou à réviser ; aucune qualité sonore prouvée |
| `performance.intent.v1` | Instances, contrôles, scènes, groupes, états et commandes | Aucun champ inconnu accepté ; gestes non pris en charge refusés |
| `performance.plan.v1` | Commandes complètes, chemins sources et aperçu | Un mapping importé ne s'autoqualifie pas comme matériel |
| `performance.simulation.v1` | État après chaque action | Ni audio ni effet réel sur appareil |
| `rig.research.request.v1` / `rig.research.result.v1` | Prompts modulaires, portée, provenance et budgets | Source retournée ne prouve pas affirmation étayée |
| `rig.evaluation.v1` | Observations par passage dans des conditions précises | Préférence déclarée, pas mesure objective automatique |

Le générateur courant matérialise les presets de départ dont les valeurs natives
et contrôles affectés sont connus. Les réglages explicites prennent priorité.
Un preset incomplet ou un effet indirect non représentable empêche une conclusion
positive. Les assets sélectionnés doivent correspondre au modèle et aux identités
de l'inventaire ; calibration, rôle et ressources résidentes restent contrôlés.
L'affectation native des fichiers et les variantes NAM ne sont pas qualifiées
par leur seule présence dans un candidat.

La génération automatique produit des scènes de **bypass**. Une demande non
neutre de caractère de gain ou de mise au premier plan reçoit un diagnostic
`needs_revision` tant que des contrôles adéquats ne l'expriment pas. Activer une
saturation ne démontre pas un boost de volume. L'intention avancée peut décrire
des paramètres, sélecteurs et effets de presets explicitement ; leur mapping
natif requiert toujours des preuves indépendantes.

Le placement et les valeurs utilisent le catalogue et le planificateur existants.
Les états initiaux sont explicites. Une case « actif » au premier passage dirige
le bypass initial ; une valeur `On` importée qui la contredit est refusée.
Plusieurs configurations sont proposées si les accès demandés ne tiennent pas
dans la disposition choisie. Le coût d'un changement de rig ou de banque reste
inconnu tant que les gestes physiques ne sont pas qualifiés ; il n'est pas
considéré inférieur au budget de gestes par défaut.

Le producteur `headrush-design.2` n'interprète plus les entiers natifs sans options
comme des valeurs normalisées. Un défaut catalogue de ce type est exclu de
l'initialisation avec un diagnostic localisé ; sa valeur reste inconnue dans
la proposition. Une demande explicite ou un contenu de preset qui l'utilise
est refusé, sans produire de plan de base partiellement applicable. Cela concerne
notamment `Cab.Colour` : une couleur n'est pas un réglage continu.
Les archives du producteur v1 restent lisibles avec leur propre empreinte de
producteur ; une régénération v2 crée une nouvelle variante et conserve son parent.
La lecture d'une archive ne lui donne aucune qualification matérielle.

## Contrôles, scènes et conflits

Chaque contrôle appartient à `scenes`, `fixed` ou `group:<id>`. Une scène énumère
tous les contrôles qu'elle possède et conserve explicitement les autres.
Un groupe possède deux vecteurs complets ON/OFF. Les paramètres indirectement
écrasés par un preset ou un sélecteur participent à la validation des propriétaires.
Les cycles et conflits transitifs sont refusés.

Une assignation associe banque, bouton et geste à une cible. La simulation d'un
bouton vérifie la banque active. Les rappels directs de scène et les actions de
groupe constituent aussi des commandes sémantiques explicites ; ils ne prouvent
pas l'existence d'un accès physique identique.

Le compilateur produit toutes les commandes attendues et leurs chemins de
provenance. Un profil natif doit couvrir chacune d'elles et chaque assertion de
relecture. Identité appareil, table de modèles, ressources, état observé et
intention participent aux empreintes. Une source de qualification fiable est
requise séparément du JSON fourni. Un profil de fixture reste une fixture.

`execution.py` est un banc d'exécution **simulé uniquement** : sauvegarde durable,
consentement lié à toutes les opérations et au choix de persistance, relecture
avant/après chaque mutation, journal avant effet et arrêt sur dérive. Une réponse
perdue ou interruption conserve `unknown`/`started` et interdit le rejeu.
Réconcilier signifie relire, jamais répéter automatiquement une commande.
Une sauvegarde simulée n'est déclarée persistée qu'après rechargement conforme.

## Recherche, budgets et cache

Trois modules séparent contexte musical, recherche documentaire et adaptation.
Le paquet manuel est déterministe, limité à 96 Kio. Ses dépendances comprennent
contexte, preuves et version des prompts. Les résultats importés sont limités à
12 000 jetons déclarés, trois recherches et une réparation. Ces usages restent
déclaratifs. La requête et le résultat complet sont conservés avec leurs empreintes.

Le parcours automatique OpenAI réalise un seul appel explicite, sans réparation
ni repli fournisseur ; le mode manuel enregistré reste inchangé. Le reçu durable
précède l'appel et interdit sa répétition après état incertain, même après
redémarrage. Identité du fournisseur, modèle choisi, métadonnées de sources et
usage rapporté viennent du transport, pas du texte généré.

Limites natives : 6 000 jetons de sortie, trois appels d'outil et délai de 180 s.
Le total de 12 000 jetons est contrôlé **après** l'appel sur les compteurs retournés
par le fournisseur : ce n'est pas un plafond dur de facturation sur le contexte
Web ajouté. Un usage absent reste inconnu, jamais zéro. Les demandes identiques
avec même modèle/prompts réutilisent le résultat ; une requête nouvelle constitue
une nouvelle dépense potentielle. Aucun secret n'est conservé dans ces traces.

Les affirmations générées restent `inferred`, `to_test` ou `unknown`, même avec
une URL. Une mauvaise version, source absente ou vérification humaine inventée
est refusée. Les preuves humaines antérieures ne sont pas écrasées par le modèle.

## Historique et écoute

Stockage immuable : `<research>/workbench/`. Empreinte intégrale, parent vérifié,
schéma strict, anciennes variantes conservées. Les références d'inventaire exact
permettent de rouvrir une variante sans adopter implicitement un autre état.

La comparaison des dépendances distingue une nouvelle preuve documentaire d'un
changement de contexte, ressources, joueur, intention ou producteur. Le premier
exige une revue documentaire sans annoncer de gain sonore ; les autres rendent
les conclusions concernées à revalider. Aucun ancien fichier préféré n'est remplacé.

Les évaluations se rattachent à une variante, un candidat, une version, une partie
et des passages existants. Seules les mêmes conditions déclarées sont regroupées :
guitare, micros, monitoring, référence/version/partie et égalisation des niveaux.
Les rigs et variantes restent identifiés dans le groupe et chaque régression.

## CLI et API

Toutes les commandes utilisent Pixi. Les actions `run` exécutent les mêmes contrats
que le web ; sorties hors stockage immuable et fichiers sources conservés.

```powershell
pixi run -e dev fretwise rig-workbench --help
pixi run -e dev fretwise rig-workbench run resources request.json --catalog data/devices/headrush-core/catalog/5.1.0.2a63755.json --store output/research --output output/resources.json
pixi run -e dev fretwise rig-workbench collect --host headrushcore.local --catalog data/devices/headrush-core/catalog/5.1.0.2a63755.json --preset-module Amp --output output/inventaire.json
```

Pour `resources`, `request.json` contient `{"document": null, "parentId": null}`.
Les autres actions et champs exacts sont définis par `Workbench.dispatch` :
`template`, `design`, `performance`, `simulate`, `evaluation`, `compare`,
`listening`, `evaluations`, `qualification`, `research-request`, `research-import`,
`research-run`.
Les routes correspondantes utilisent `POST /api/devices/headrush/workbench/<action>`.
`GET .../artifacts/<id>` et `GET .../history/<kind>` relisent les variantes validées.
L'API de cet atelier n'expose aucun chargement, sauvegarde ou application matérielle.

### Export local des observations de scènes

```powershell
pixi run --frozen -e dev fretwise rig-workbench scene-evidence chemin/du/journal.json --output output/preuves-scenes.json
```

Cette commande locale audite les preuves du suivi des deux derniers appuis,
le premier OFF réconcilié et la réparation préalable. Elle ne contacte ni
l'appareil ni un fournisseur IA. La sortie doit être un nouveau fichier, hors
répertoire du journal ; aucune preuve existante n'est remplacée.

Le rapport `headrush.scene-evidence.v1` conserve l'appareil, le firmware, le rig,
le contrôle ciblé, les positions rapportées par le musicien, les états observés
et les empreintes des captures et des trois campagnes. La banque A reste une
cible du plan, sans prétendre qu'une lettre était affichée. L'identifiant est
déterministe pour les mêmes preuves et la même version du producteur.

Un rapport matériel porte `mode=hardware`, `status=observed_only` ; un rapport de
test porte `mode=fixture`, `status=simulated_only`. Aucun ne constitue un profil
accepté par le compilateur natif ni une autorisation d'action. Les indicateurs
de qualification matérielle, native, de persistance et audio restent false.
Le parent `unknown` est conservé ; le rapport ne le transforme pas en succès.

Les artefacts personnels restent hors Git. Le parcours de développement a été
vérifié localement ; il ne constitue pas un déploiement sur mblanche.

### Préparation native locale depuis l'atelier

`native-prepare` relie les intentions de l'atelier aux observations archivées et
aux preuves de scènes auditées. Elle ne contacte pas le Core. Deux origines
restent distinctes : un candidat musical déjà enregistré, ou une intention
avancée explicite décrivant le rig chargé. Aucun candidat n'est remappé en silence.

```powershell
pixi run --frozen -e dev fretwise rig-workbench native-prepare candidate ID_DESIGN --candidate-id ID_CANDIDAT --configuration-id ID_CONFIGURATION --resource-id ID_INVENTAIRE --observation capture-1.json --observation capture-2.json --scene-journal journal-scenes.json --catalog catalogue.json --store recherche --output apercu-natif.json
pixi run --frozen -e dev fretwise rig-workbench native-prepare loaded-rig ID_INTENTION --resource-id ID_INVENTAIRE --observation capture-1.json --observation capture-2.json --scene-journal journal-scenes.json --catalog catalogue.json --store recherche --output apercu-natif.json
```

Les identifiants désignent des artefacts immuables de l'atelier : `design`,
`performance` et `resources`. Les observations sont deux fichiers locaux complets
et stables ; elles ne prouvent pas l'état actuel du Core. Le journal est celui du
suivi des deux derniers appuis, dont la chaîne de preuves est entièrement réauditée.
Une nouvelle lecture et un accord exact resteraient nécessaires avant application.
Cette commande locale n'est pas exposée par le dispatch HTTP de l'atelier.

L'aperçu `headrush.native-preparation.v1` conserve les empreintes des entrées,
la portée appareil/firmware/rig, les commandes sémantiques et leur couverture :
assertion de conformité, changement proposé avec valeur avant/après, ou refus
localisé. Une commande déjà satisfaite ne crée pas d'écriture artificielle.
Ces changements décrivent des différences de propriétés ; ils ne qualifient
ni leur regroupement en requêtes HTTP ni l'atomicité d'une future application.
Un refus rend l'ensemble refusé, sans liste d'opérations partiellement applicable.
La sortie doit être nouvelle et extérieure au stockage et aux répertoires de preuves.

Premier périmètre historique : configuration observée de Scratch, bypass Amp.On
au slot 3 et deux scènes 7/8. Le repérage physique déclaré 2/3 a ensuite été
contredit par un rapport humain 3/4, Prev inclus. Il n'est plus admis pour une
préparation native. `preserve_current` ne transforme pas un accès contesté en
accès valide ; il n'invente ni mode natif ni confirmation visuelle de la banque A.
Les changements de placement, paramètres, presets, assets, groupes ou gestes
hors de cette portée sont refusés. Le plan de base d'un candidat est recalculé
depuis son binding et le catalogue pour détecter les incohérences.

Cet aperçu n'est ni un profil matériel qualifié, ni une autorisation, ni un plan
accepté par l'exécuteur matériel. `prepared_offline` signifie seulement calcul
local complet dans ce sous-ensemble ; `nativeReady`, `authorizationReady`,
`hardwareQualified`, `persistenceQualified` et `audioQualified` restent false.
Une intention QA sur rig chargé ne constitue pas une adaptation sonore d'un morceau.

Le registre embarqué `evidence_disputes.json` exclut les preuves d'accès contestées
par l'identité du journal de scènes, indépendamment de son chemin et de l'identifiant
d'export. Sa lecture est obligatoire pour les deux origines. Un conflit produit
`mapping_disputed`, supprime toutes les opérations et la configuration attendue,
et refuse toute la couverture, y compris un aperçu sans écriture. Un registre
absent, invalide ou modifié pendant le calcul empêche la sortie d'un aperçu.
Son empreinte figure dans `dependencies.evidencePolicy` et dans les fichiers
de preuve ; le producteur porte désormais la version 3.

Les anciens journaux et aperçus restent des archives, jamais corrigés en place.
La déclaration humaine d'un nouveau repérage ne lève pas automatiquement le
conflit et ne remappe aucune commande ; une chaîne de preuves distincte est
nécessaire avant d'en accepter la réutilisation.

### Réutilisation explicite des archives d'adressage corrigé

Pour une intention `loaded-rig` seulement, `--addressing-archive` sélectionne la
chaîne distincte OFF3/ON4 observée les 14–15 octobre 2026. Cette option est
exclusive de `--scene-journal`. Une origine `candidate` avec cette option est
refusée ; aucun candidat musical ni ancien bouton 2/3 n'est adapté automatiquement.

```powershell
pixi run --frozen -e dev fretwise rig-workbench native-prepare loaded-rig ID_INTENTION --resource-id ID_INVENTAIRE --observation capture-1.json --observation capture-2.json --addressing-archive archives.json --catalog catalogue.json --store recherche --output apercu-natif.json
```

Le descripteur JSON `headrush.scene-addressing-archive.v1` contient exactement
`schemaVersion`, `h15` et `off`. Chaque référence contient `path` (chemin absolu
du journal opérateur) et `sha256` (empreinte de ses octets). Les deux journaux
doivent correspondre à une paire explicitement admise dans
`scene_addressing_admissions.json`. Recalculer soi-même un checksum n'ajoute
aucune admission matérielle.

L'adaptateur vérifie les captures, chronologies, déclarations, compteurs et
dépendances locales. Il ne lance pas les scripts opérateurs et ne contacte pas
l'appareil. L'ancre H12 fournit la configuration historique ; son ancien
adressage n'est pas repris. Le rapport `headrush.scene-addressing-evidence.v1`
distingue OFF isolé, OFF répété, ON isolé et les déclarations hors Wi-Fi. Les
horodatages de captures sont précis à la seconde ; aucun ordre sub-seconde n'est
déduit. La lettre de banque reste une cible de plan, sans confirmation visuelle.

Le nouvel aperçu expose `addressingEvidence` et `evidencePolicy`, avec la
contestation historique conservée. Il cite l'adaptateur et le manifeste dans
ses dépendances. Les deux observations fournies restent des archives, jamais
présentées comme des lectures actuelles. L'ancien chemin `--scene-journal`
conserve son refus `mapping_disputed`. Les limites de `prepared_offline`, les
indicateurs globaux false et l'absence d'exécuteur de performance restent inchangés.

### Presets et variantes du producteur v3

`headrush-design.3` accepte les booléens natifs de presets même lorsque le
catalogue leur associe des libellés d'interface. Il exige un vrai booléen :
`0`, `1` et les chaînes ne sont pas convertis implicitement. Les entiers natifs
sans options restent refusés dans les demandes explicites et les presets.
Un preset invalide bloque le candidat entier, sans plan de base partiel.

Les artefacts v1/v2 gardent leur version et leur empreinte ; les nouvelles
variantes référencent leur parent. Le succès de résolution et de simulation
n'atteste ni contenu d'un preset connu seulement par son nom ni qualification
du rappel sur le Core. La fiche American Idiot corrigée v2 reste son archive
musicale d'origine.

### Écoute d'un rig existant avec accord regroupé

`rig_research.existing_rig_trial` fournit un parcours matériel distinct de
l'application d'un candidat : deux chargements exacts, une pause d'écoute
durable, puis retour conditionnel au rig de départ. La préparation locale exige
deux observations complètes et stables ainsi que le contrat de `loadRigConfirm`.
Elle épingle les fichiers, le logiciel, l'appareil, la bibliothèque et les deux
GUID. L'accord unique couvre l'aller et le retour et confirme que la source
est sauvegardée ; le témoin `dirty=false` ne remplace pas cette confirmation.

`start_existing_rig_trial` consomme une réservation durable avant la première
lecture, contrôle deux états et charge la cible une seule fois. Son contenu
actuel est observé, sans supposer qu'une ancienne archive décrit encore ce rig.
Après deux états stables, le journal passe à `awaiting_listening` et fournit
un jeton. `finish_existing_rig_trial` consomme ce jeton et le compte rendu humain,
contrôle deux états de la cible, charge une fois la source et vérifie son retour
exact. Aucun accord intermédiaire ni appui au pied n'est nécessaire.

Bornes cumulées : deux chargements, 28 captures complètes, 1 000 GET ; zéro
réglage PUT, preset, sauvegarde, discard ou compensation. Chaque phase automatisée
est limitée à 120 secondes hors pause. La stabilisation après chargement est
limitée à 12 captures et huit secondes vérifiées avant chaque requête ; une
requête en cours peut dépasser cette fenêtre de quatre secondes au plus, puis
la capture est refusée. Dates de capture et mesure CPU sont les seuls champs
exclus des comparaisons. Toute dérive ou incertitude arrête l'essai sans rejeu.

L'adaptateur matériel exige des clients de lecture/écriture visant le même
endpoint, avec délai borné, et contrôle cette liaison avant chaque accès.
Le résultat `returned_verified` prouve ce retour observé, pas une qualification
globale du rig ou une mesure audio. Le compte rendu reste une déclaration du
musicien. Cette API n'est pas un exécuteur général de scènes ni un dispatch web.

### Retour seul après un arrêt sans chargement

`rig_research.existing_rig_return` couvre le cas où le premier contrôle de
l'essai précédent trouve sa cible déjà chargée. Le parent doit être audité,
terminal `unknown`, avec exactement une observation et zéro chargement.
Il reste inchangé ; aucun aller fictif ni reprise de son accord n'est créé.

`prepare_return` utilise seulement des fichiers locaux. La provenance distingue
une observation parent suivie d'une confirmation ultérieure de deux captures
postérieures. Dans les deux cas, état complet stable et chronologie sont exigés.
La destination doit être exactement la source originale du parent.

`execute_return` reçoit un accord `existing_rig_return_only` et le compte rendu
d'écoute regroupé. Deux lectures contrôlent l'état avant l'unique chargement,
puis deux lectures doivent retrouver exactement la source. Maximum : un
chargement, 14 captures, 500 GET, 120 secondes ; même fenêtre de stabilisation
de huit secondes et timeout de quatre secondes que l'essai initial.
La réservation est liée au parent et empêche toute copie ou répétition après
erreur. Aucun réglage, sauvegarde, appui ou compensation automatique.

Cette API opérateur ne ferme pas le manque d'application de performance depuis
l'atelier : `execution.py` reste limité à la simulation. Les scènes Scratch
qualifiées ne sont pas automatiquement transférables à un autre rig.

### Application RAM du sous-ensemble Scratch observé

Le raccordement local `Workbench.native_application` et les commandes
`native-application-prepare` / `native-apply` ajoutent une application distincte
du simulateur. Aucun endpoint HTTP d'écriture n'est ouvert. La préparation
recharge l'intention et les ressources immuables de l'atelier, réaudite les
archives d'adressage corrigé et recompile entièrement l'aperçu ; un aperçu
modifié puis réempreinté ne suffit pas.

Portée stricte : même Scratch/appareil/firmware que les archives admises,
Amp slot 3, scènes natives 7/8, noms `FW QA OFF` / `FW QA ON`, adressage historique
OFF3/ON4. Si les deux scènes sont déjà présentes, le plan contient zéro PUT et
une application autorisée ne fait que vérifier leur présence. Si les deux
colonnes sont entièrement neutres, il propose un seul PUT de six propriétés.
Une colonne seule, un autre rig, les groupes, presets, NAM et changements de
configuration restent refusés. Ce PUT regroupé est une nouvelle transaction
expérimentale ; la campagne historique n'en prouve pas l'atomicité.

```powershell
pixi run -e dev fretwise rig-workbench native-application-prepare ID_INTENTION --resource-id ID_INVENTAIRE --observation capture-1.json --observation capture-2.json --addressing-archive archives.json --catalog catalogue.json --store recherche --output application.json
```

La sortie compacte est bornée à 4 Mio. Le journal référence son chemin et son
empreinte au lieu de dupliquer le catalogue ; les plafonds des anciens journaux
et documents ne changent pas. Les captures peuvent partager une seconde
d'horodatage ; elles restent des références locales, sans assertion de fraîcheur.
Deux lectures complètes et distinctes sont requises avant tout PUT.

Après revue du plan, l'accord JSON contient exactement `review_hash`, `scope`,
`put_count`, `ram_only_confirmed` et `operator`. La portée doit être
`native_scene_ram_application`, le nombre de PUT exactement zéro ou un selon
le plan, et la confirmation RAM un vrai booléen `true`.

```powershell
pixi run -e dev fretwise rig-workbench native-apply --plan application.json --authorization accord.json --journal-root journaux --host headrushcore.local
```

Maximum : un PUT, 14 captures, 500 GET, 120 secondes. Après PUT, deux états
complets identiques sont attendus en 12 captures/huit secondes maximum ; timeout
de quatre secondes par requête. Les quatre libellés/couleurs dérivés attendus
sont relus, jamais écrits. `dirty` peut être observé faux ou vrai sans inférer de
sauvegarde ; tous les autres indicateurs et réglages restent invariants.
Seuls date et CPU sont exclus de la comparaison.

Réservation unique avant effet ; état `unknown` terminal, sans répétition ni
compensation. Aucun chargement, sauvegarde, discard ou geste au pied. Les états
`asserted_existing`, `configuration_simulated` et `configuration_observed`
distinguent présence vérifiée, simulation et relecture matérielle. Aucun ne
qualifie automatiquement l'accès physique actuel, le son ou la persistance.

### Fichiers TONE3000 locaux vers l'inventaire de conception

`import-tone3000` vérifie une sélection explicite de fichiers déjà téléchargés.
La commande ne se connecte pas au compte, ne télécharge rien et ne contacte pas
le Core. Elle conserve l'inventaire parent et produit deux artefacts immuables :
rapport de vérification/provenance et inventaire enfant lié à ce rapport.

```powershell
pixi run -e dev fretwise rig-workbench import-tone3000 ID_INVENTAIRE --library D:/Tone3000 --sidecar D:/Tone3000/index/42__7.json --catalog data/devices/headrush-core/catalog/5.1.0.2a63755.json --store output/atelier --output output/import-tone3000.json
```

Les identifiants et chemins de cet exemple sont à remplacer par ceux de la
bibliothèque choisie. Répéter `--sidecar` pour plusieurs fichiers, jusqu'à 16.
La sortie doit être nouvelle, hors bibliothèque et hors stockage de l'atelier.
Bibliothèque et stockage ne peuvent pas être imbriqués.

Pour chaque fichier : comparaison de la taille et du SHA256 recalculés au
sidecar, lecture bornée, refus des liens/chemins ambigus et second contrôle des
sources avant retour. Un fichier incohérent fait échouer la sélection entière.
Les métadonnées déclarées restent conservées : créateur, licence, page publique,
architecture, taille annoncée et date de téléchargement. Les octets ne sont ni
exécutés ni validés par un décodeur NAM/IR.

`localContentVerified=true` décrit les octets contrôlés lors de l'import.
`presentOnDevice=null` et `availability=unknown` restent inchangés, même si le
sidecar déclare une installation. Rôle, qualité et calibration demeurent inconnus.
`residentUnits=1` représente un fichier, pas une mesure de charge DSP.
Le résolveur conserve donc les dépendances non prêtes pour une application native.
Le rapport archivé reste consultable après déplacement des fichiers ; un nouvel
import exige à nouveau les fichiers et leurs empreintes exactes.

L'API Python correspondante est `Workbench.import_tone3000_assets`. Elle n'est
pas exposée par le dispatch HTTP : les chemins locaux ne deviennent pas un
moyen de lire des fichiers à distance. Aucune installation NAM ni programmation
de scène n'est ajoutée par cet import.

### Admission d'une campagne d'écriture archivée

`campaign-record` dérive le descripteur admissible d'un répertoire d'archive
produit par des scripts d'opérateur, puis `campaign-verify` relit ce descripteur
et réhache l'archive quand elle est encore là. Aucune des deux commandes ne
contacte le Core.

```powershell
pixi run -e dev fretwise rig-workbench campaign-record --archive output/headrush-foot-bank-20261020 --id foot-bank-20261020 --output data/devices/headrush-core/campaigns/foot-bank-20261020.json
pixi run -e dev fretwise rig-workbench campaign-verify --record data/devices/headrush-core/campaigns/foot-bank-20261020.json --archive output/headrush-foot-bank-20261020
```

`campaign-record` affiche l'empreinte **du fichier écrit**. Celle-ci doit être
inscrite dans `src/fretwise/rig_research/campaign_admissions.json` après revue :
`load_campaign` refuse tout descripteur dont les octets ne sont pas admis, et une
réécriture équivalente mais réindentée est donc refusée aussi. Une archive ne peut
pas s'admettre elle-même, puisque modifier un de ses octets change le descripteur.

Le descripteur contient l'identité d'appareil et la fenêtre lues dans l'archive,
un enregistrement par rig (nom, GUID, emplacement, Program Change, CPU relevée,
sauvegarde, rechargement vérifié, NAM et IR sélectionnés), la carte du contrôleur
externe, la taille et le SHA256 de **chaque** fichier de l'archive, les quatre
drapeaux de qualification à faux et les limites obligatoires de la campagne.
Les drapeaux et les limites ne peuvent pas être retirés : `validate_campaign_record`
refuse un descripteur qui les modifie.

`campaign-verify` distingue quatre résultats : `verified` (tous les octets
concordent et l'archive ne contient rien d'autre), `mismatched`, `incomplete`
(fichier manquant ou fichier ajouté) et `absent`. Une archive élaguée n'est jamais
`verified` ; le descripteur reste admis, mais sa relecture d'octets devient
impossible et doit être annoncée comme telle.

`ArchiveTransport` rejoue un état archivé derrière le contrat lecture seule
`DeviceTransport`, si bien que `capture_rig` reconstruit les instantanés avec le
code déjà testé plutôt qu'un second interpréteur des mêmes octets. Un chemin absent
rend une table vide, exactement comme un objet manquant : l'instantané obtenu est
alors marqué `partial` au lieu d'être complété par des valeurs inventées. Toute
méthode est refusée. `campaign_snapshot` horodate l'instantané avec le
`completedAt` de la campagne, jamais avec la date du jour, et refuse un état qui
n'est pas listé dans l'admission ou qui a changé depuis.

`campaign_rig_resources` transforme ces instantanés en ressources `rigs` de
provenance `device_read`, référencées `campaign:<id>:<nom du rig>`. Un rig décrit
ainsi a été observé sur l'appareil : son résultat sonore, son comportement au pied
et sa persistance au-delà du rechargement archivé restent non qualifiés.
