# RigStudio

Version 0.5.0 : programme Windows autonome, avec sa propre icône, son nom et sa version
dans les propriétés du fichier, un écran de démarrage et la conception par copier-coller
avec n’importe quel LLM. FretWise devient un programme séparé (`../FretWiseApp`) : les deux
s’installent et se désinstallent indépendamment.

Version 0.4.41 : intégration FretWise par `rigstudio://fretwise/…` et association
authentifiée. Création et recherche reçoivent le contexte du morceau ; Mes rigs
ouvre la bibliothèque. Après appariement dans les paramètres, l’utilisateur
peut envoyer explicitement un rig sauvegardé au morceau FretWise. Les brouillons
restent protégés. Génération IA et transferts gardent leurs commandes explicites.
Installer cette version sur le poste du navigateur pour activer les liens et le
retour de rig FretWise.
Voir [contrat d’intégration](../docs/rigstudio_fretwise.md).

Version 0.4.34 : **Calibration et niveaux NAM** dans NAM & IR. Lecture des
métadonnées exactes, des modèles actifs embarqués et des consignes TONE3000,
avec provenance et conflits explicites. Correction native HeadRush et trims
qualifiés sans cumul ni écrasement des choix manuels. Vérification automatique
des nouveaux fichiers ; sauvegarde avant correction des rigs existants.
Voir [calibration NAM et limites par appareil](docs/NAM_GAIN_CALIBRATION.md).

Version 0.4.33 : version affichée discrètement en bas de la barre latérale.
La session TONE3000 enregistrée est réutilisée automatiquement au démarrage,
au retour de veille, au retour dans la fenêtre et avant les accès nécessaires.
Les écrans de connexion se réactualisent aussi au rétablissement du réseau.

Version 0.4.32 : connexion TONE3000 vérifiée et renouvelée automatiquement au
démarrage, pendant l’utilisation et en arrière-plan. NAM3000 et Paramètres
affichent le compte réellement vérifié par l’API. Une session enregistrée ne
redemande ni login ni clé ; une panne réseau conserve la session. La clé publique
reste dans les paramètres avancés et ne peut plus remplacer un jeton OAuth par
erreur. Voir [connexion et renouvellement](docs/TONE3000_SESSION.md).

Version 0.4.31 : **Installer ce NAM** depuis NAM3000 ou une fiche NAM locale.
L’envoi Wi-Fi HeadRush importe dans `Neural Amp Modeler/Tone 3000`, vérifie
l’inventaire et renseigne automatiquement le chemin utilisé par le rig.
Le logiciel TONE3000 reçoit un nouveau preset autonome avec le NAM et sa fiche ;
le modèle, les métadonnées JSON et l’image disponible sont conservés à côté.
Les presets et rigs existants sont préservés. Réouvrir TONE3000 puis choisir
le preset ajouté dans **Your Presets**. Voir [envoi HeadRush](docs/HEADRUSH_NAM_WIFI.md)
et [installation TONE3000](docs/TONE3000_LOCAL_TRANSFER.md).

Version 0.4.27 : adaptation sans recherche web automatique. La conception et ses
preuves musicales archivées sont réutilisées, y compris après redémarrage.
Une option permet d’actualiser volontairement les sources avec un coût supplémentaire.
Catalogue complet, modèle configuré et validations conservés. Voir
[réutilisation des recherches](docs/AI_RESEARCH_REUSE.md).

Version 0.4.26 : sélection NAM/IR par alias courts et choix structurés, résolution
locale vers les identifiants exacts. Une référence IA invalide peut recevoir une
seule correction ciblée, sans recréer la chaîne ni relancer la recherche web.
Aucun rapprochement approximatif de capture. Voir [identités et protections NAM/IR](docs/AI_RESOURCE_IDENTITIES.md).

Version 0.4.25 : catalogue complet placé dans un préfixe stable pour le cache IA,
recherches identiques réutilisées pendant 30 minutes et coût estimé par action
visible après génération et dans **Paramètres → Consommation IA**. Variantes,
corrections et tentatives rejetées sont comptées ; coût inconnu signalé explicitement.
Modèle configuré, paramètres et validations des rigs conservés.
Voir [fonctionnement, tarifs et limites](docs/AI_COST_OPTIMIZATION.md).

Application de conception et d'édition de rigs guitare. Spécification : demande utilisateur
du 23 octobre 2026, dans la continuité des domaines `gears`/`devices` de FretWise et de
[`docs/valeton_studio.md`](../docs/valeton_studio.md). M5/Viterbi reste hors périmètre.

Le catalogue **Références musicales** rassemble les modèles musicaux uniques des
catalogues Valeton et HeadRush embarqués, y compris chaque choix d’ampli et de
baffle. Les doublons de placement sont regroupés ; les correspondances physiques
reposent sur des identités documentées, sans fusion des révisions ou canaux distincts.
L’IA utilise ce même catalogue indépendamment des appareils possédés et des fichiers
installés. Les anciens rigs conservent leurs identifiants et réglages. Les commandes
relatives des nouvelles références expriment une intention musicale, à traduire lors
de l’adaptation. Le compteur suit les filtres de catalogue, catégorie et recherche.

Version 0.4.22 : références musicales avec fabricants et modèles réels, préfixes d’année retirés, 76 illustrations sans logo HeadRush. Identifiants et réglages existants préservés. Reprend intégralement 0.4.21 (101 amplis, 82 baffles et bibliothèque de fichiers HeadRush à plat), les fonctions REAPER/TONE3000 et la suppression GP-150. Voir [correspondances et sources](docs/MUSICAL_REFERENCE_IDENTITIES.md).

Version 0.4.23 : toutes les illustrations de référence partagent une famille graphique à couleurs plates, contours foncés et surfaces simplifiées. Les 267 PNG ont été redessinés et l’accordeur SVG harmonisé. Voir [style et contrôle visuel complet](docs/REFERENCE_ICON_STYLE.md).

Version 0.4.24 : icônes des 195 modèles Valeton affichés remplacées par les PNG transparents d’origine, sans retouche du matériel. Les rectangles bleu marine provenant des captures Suite disparaissent. Voir [sources et contrôles alpha](docs/VALETON_ART_TRANSPARENCY.md).

## Démarrer et compiler

Version 0.4.21 : catalogue HeadRush à plat par modèles réels — 101 amplis et
82 baffles intégrés. Les lecteurs IR/NAM/clones/réverbérations ouvrent une liste
plate des fichiers observés sur le Core, sans lire l’audio ni changer le rig.
Voir [profondeur du catalogue et preuves](docs/HEADRUSH-CATALOGUE.md).


Version 0.4.20 : catalogue générique enrichi (509 références, dont 225 effets) et
palette HeadRush dédupliquée (139 entrées). Les anciens rigs restent lisibles.


Version 0.4.19 : **PC · REAPER** charge TONE3000, ReaEQ, ReaDelay et ReaVerbate,
avec chaîne éditable, paramètres, scènes PC/CC et bibliothèque de projets REAPER.
Depuis un preset natif TONE3000 ouvert, **Jouer dans REAPER** reprend les réglages
du brouillon. Depuis PC, importer un `.t3kpreset` ou choisir un preset déjà conservé.
Le chargement vérifie l'identité du preset dans l'état natif du plugin ; les copies
créées gardent les NAM/IR intégrés et ne remplacent aucun preset personnel.
L'écoute démarre désactivée : choisir l'entrée guitare puis l'activer après
configuration audio de REAPER. Cette version réunit l'intégration PC et les ajouts
GP-150 de 0.4.18. [Utilisation et limites](docs/REAPER.md),
[vérification de la version installée](docs/RELEASE-VERIFICATION.md).

Version 0.4.18 : **Supprimer un fichier du GP-150**, depuis NAM & IR ou le panneau
Bluetooth, permet de choisir un NAM, une IR ou un SnapTone et son emplacement.
L'aperçu affiche les presets du pédalier et les rigs locaux concernés, y compris
les blocs en bypass. Confirmation obligatoire ; les rigs dépendants ne sont pas
modifiés. Une copie récupérable provenant d'un précédent envoi ou d'un original
fourni et confirmé est requise. Le fichier local et sa fiche restent conservés.
Après suppression, le slot est relu **vide** et les 200 presets ainsi que tous les
autres emplacements sont contrôlés. Un échec déclenche au plus une restauration ;
un résultat incertain conserve les preuves et bloque les nouvelles écritures.
Voir [protocole et niveaux de preuve](docs/GP150_RESOURCE_DELETE_PROTOCOL.md).

Version 0.4.17 : **Envoyer un fichier au GP-150** importe un fichier NAM/NAMB,
WAV IR ou SnapTone CLO/VTSI depuis NAM & IR. Choisir le slot et le nom, examiner
la conversion et les presets concernés, puis confirmer. Un slot occupé exige une
copie récupérable du fichier précédent, ou son original fourni et confirmé par
l'utilisateur. Sources, conversions et 200 presets sont sauvegardés avant envoi.
La vérification relit **nom et emplacement**, pas le contenu binaire audio.
L'interface indique cette limite, conserve les preuves et bloque les nouveaux
envois après un résultat incertain. Les noms illisibles n'interrompent plus la
connexion et restent considérés occupés. Voir [formats, protections et limites](docs/GP150_RESOURCE_UPLOAD_RESEARCH.md).

Version 0.4.16 : l'envoi GP-150 est accessible depuis le rig et son étape d'export.
Le choix de destination est obligatoire, sans slot présélectionné : **Preset 001**
correspond à l'**index 0**. Chaque lecture d'inventaire actualise les installations
dans la bibliothèque : 20 NAM, 20 IR et jusqu'à 100 SnapTone, avec leurs noms et slots.
Les anciennes associations absentes deviennent non confirmées, sans suppression
des ressources. SnapTone possède son filtre et ses fiches, distincts des NAM/IR ;
sa sélection automatique pour créer un rig reste non qualifiée.

Version 0.4.39 : l'enregistrement GP-150 distingue la vérification exacte du preset
en mémoire des données courantes après chargement. Si la pédale renvoie un buffer
courant différent, RigStudio conserve et affiche l'écart ; cette vérification ne
garantit pas l'identité du rendu sonore. Les contrôles de slot et de mémoire restent
stricts, sans renvoyer automatiquement le candidat.

Version 0.4.38 : l'enregistrement GP-150 ne demande plus de sauvegarder le preset
courant sur le pédalier. Les modifications courantes et le preset remplacé sont
conservés sur le PC avant envoi. Le nouveau rig remplace l'édition courante ; aucune
sauvegarde automatique de cette édition n'est faite sur la pédale. Le test temporaire
avec restauration conserve son exigence de preset courant déjà sauvegardé.

Version 0.4.15 : **Enregistrer sur le GP-150** conserve le rig et son nom sur le
slot choisi. Une confirmation indique le preset remplacé, puis RigStudio sauvegarde
l'original, envoie le rig et vérifie sa relecture. Le nouveau rig reste enregistré
et sélectionné après succès. En cas d'échec, restauration de l'original ; un résultat
incertain bloque les nouvelles écritures et conserve la sauvegarde. Le nom du rig
est repris par défaut, avec un champ de nom court si nécessaire (1–8 caractères ASCII).
Le test temporaire avec restauration reste disponible séparément.

Version 0.4.14 : connexion Bluetooth GP-150 dans **Mes appareils**. Détection,
lecture des 200 noms de presets, inventaire NAM/IR/SnapTone et ouverture d'un preset
dans l'éditeur. Le test d'une adaptation sauvegarde le slot choisi, envoie le rig,
compare sa relecture, puis restaure le preset et la sélection initiale. Qualification
réelle sur firmware 1.1.1 : Back in Black, NAM JCM800 slot 8 sans cabinet, test slot 199,
restauration exacte du slot 199 et du rig actif 109. Ce mode ne conserve pas le rig
testé sur le pédalier. Voir [connexion et preuves GP-150](docs/GP150_BLUETOOTH.md).

Version 0.4.13 : la page Bibliothèque permet de rechercher et sélectionner les rigs
et ressources NAM/IR à supprimer, avec confirmation. Les ressources utilisées par
des rigs conservés sont protégées. Les fichiers audio et appareils restent intacts.
Les variantes sont conservées quand leur conception source est supprimée.

Version 0.4.12 : les accordeurs sont exclus du catalogue de génération et des
alternatives IA. Les anciens rigs restent lisibles ; leur accordeur ne revient pas
dans une conception régénérée. Les effets de pitch et d'harmonisation restent disponibles.

Version 0.4.11 : variantes internes et NAM présentées à égalité, sans priorité
automatique. Une comparaison IA redondante ne bloque plus une chaîne valide et reste
signalée dans sa trace. Les flèches visibles sous les blocs permettent de modifier
l'ordre dans les deux chaînes affichées. TONE3000 autorise les permutations dans
chaque segment audio du preset source, sans franchir les inserts ou changer de voie.

Version 0.4.10 : l'adaptation GP-150 vérifie les collisions de modules dès la
génération. Une correction IA bornée conserve le compresseur et l'overdrive en
utilisant des modules distincts lorsqu'un modèle compatible est disponible. Les
choix et compromis restent tracés et la compilation PRST demeure obligatoire.

Version 0.4.9 : les rigs GP-150 utilisent les illustrations détaillées des modèles
Valeton, découpées depuis les planches fournies. Le modèle natif sélectionné détermine
l'image dans le catalogue, la chaîne et les propositions d'adaptation. Les modèles
non représentés gardent leur pictogramme de module ; les autres équipements et la
conception générique conservent leurs illustrations.

Version 0.4.8 : toutes les illustrations HeadRush extraites ont désormais leur version
générique redessinée dans le style Valeton : **267 images distinctes, 322 références**.
Les 237 dessins manquants complètent les 30 de la version précédente. Dans l'éditeur
d'un bloc générique, ouvrir **Illustration du bloc** pour rechercher et choisir une
miniature précise ; ce choix est enregistré avec le rig et ne change pas le modèle
sonore. Les variantes matérielles conservent leurs images natives.

Version 0.4.7 : 30 pictogrammes génériques redessinés à partir des originaux HeadRush,
dans le style illustré des exemples Valeton : boîtiers nets, boutons lisibles et grilles
dessinées. PNG transparents livrés localement, utilisés dans catalogue, chaînes et
comparaisons. Les illustrations des équipements natifs restent inchangées.
Sources et provenance : `design/generic-illustrated/README.md`.

Version 0.4.6 : conception générique au-dessus de la version matérielle sélectionnée,
visibles ensemble et modifiables par sélection des blocs. Icônes génériques à corps
uni et contours francs. Inventaire NAM/IR rafraîchi après changement externe de la
bibliothèque ; adaptation GP-150 validée sur le slot réellement associé à la capture.

Version 0.4.5 : copies dessin animé des illustrations HeadRush pour les équipements
génériques, dans le catalogue et les chaînes. Les équipements natifs gardent leurs
images originales. Ancien filtre conservé pour historique : `pixi run build-generic-cartoon`.

Version 0.4.4 : ordre des effets HeadRush conservé de l'éditeur jusqu'au Core.
Les blocs occupent les emplacements 1 à N dans une chaîne série ; fuzz et égaliseur
ne sont plus déplacés derrière l'ampli par l'ancien gabarit MIDI. L'aperçu contrôle
et affiche l'ordre réellement préparé ; la sauvegarde exige une relecture conforme.
Les fichiers de préparation déclarent un nouveau schéma explicite, refusé par les
anciens lecteurs qui ne savent pas respecter cet ordre.

Version 0.4.3 : illustrations originales HeadRush dans le catalogue, la chaîne,
les variantes et le récapitulatif d'export. L'image d'ampli ou de baffle suit le
modèle sélectionné. Catalogue des trois fuzz précisé ; clés de réglages explicites
dans le contexte IA et une correction contrôlée si l'IA invente un paramètre.

Version 0.4.2 : pictogrammes originaux Valeton intégrés pour les 12 familles GP-150,
actives ou en bypass. Affichage dans le catalogue, la chaîne éditable, la comparaison
des variantes et le récapitulatif d'export. Images embarquées, sans dépendance à
Valeton Suite. Les noms exacts des modèles et captures restent affichés.

Depuis ce sous-projet (Windows PowerShell) :

```powershell
pixi run install
pixi run -e native build-native
pixi run test
pixi run -e native python -m unittest discover -s native -p "test_*.py"
pixi run build
pixi run start
pixi run package
pixi run node scripts/verify-release.mjs
```

L'installation du développement utilise `npm ci`, `package-lock.json` et `pixi.lock`.
L’installateur NSIS apparaît dans `release/<version>/`. Il installe une application autonome,
avec Chromium, Node, SQLite et le moteur HeadRush FretWise embarqués : aucune installation
de Python, Pixi ou serveur FretWise requise, y compris pour communiquer avec le Core.
La commande `package` reconstruit aussi le moteur natif depuis `../src/fretwise` commité.
Installateur personnel non signé : aucune signature commerciale n'est revendiquée.

En développement navigateur, lancer `pixi run preview` et `pixi run dev` dans deux
terminaux. L'interface utilise alors le même service SQLite via un pont **local de développement**
sur `127.0.0.1:5179`, proxifié par Vite sur `127.0.0.1:5178`.
Ce serveur n'est pas activable dans l'application installée.

## Atelier des variantes — 0.4.0

**Correctif desktop 0.4.1** : les commandes de création des variantes, préférence,
historique et réglages hérités sont désormais autorisées par le preload Electron.
Les erreurs restent visibles même après un clic en bas de page.
[Reproduction et contrôles](docs/validation-0.4.1.md).

Le parcours distingue trois objets : **conception musicale**, **adaptation éditable à un
appareil**, puis **fichier ou transfert issu de cette adaptation**. La conception reste
indépendante des captures disponibles. Depuis cette conception, choisissez HeadRush ou
GP-150 et créez deux variantes : **Modèles internes** (ampli, baffle et effets internes)
et **Captures NAM** (capture installée pertinente et effets complémentaires). Une capture
AMP+CAB interdit un cabinet/IR actif supplémentaire. Une variante impossible explique
son indisponibilité sans créer de rig vide ni effacer la variante réussie.

La comparaison affiche les chaînes natives, les modèles exacts, les paramètres explicites,
les captures et leurs emplacements. **Ouvrir et modifier** charge la variante dans l'éditeur
graphique : sélection, ajout/remplacement/suppression, ordre, bypass et réglages, avec
annulation/rétablissement. Les contraintes propres à l'appareil restent appliquées.
La version préférée est conservée par conception et appareil ; les autres restent accessibles.
Les modifications non enregistrées sont signalées avant un changement de version.

Pour **TONE3000**, une seule version dérive du preset source. Les paramètres qualifiés et
le bypass et l'ordre au sein d'un même segment audio sont éditables. Les contrôles
généraux restent fixes ; les changements de voie, franchissements d'inserts, ajouts,
suppression et remplacement des captures restent à effectuer dans le plugin source.
L'application conserve les données embarquées et le fichier source intacts.

L'export résume la version ouverte. Un PRST nécessite un **slot de preset 0–199**, distinct
du **slot de capture NAM/IR**. Une modification invalide l'aperçu HeadRush. Les transferts
restent soumis à l'aperçu connecté et à la confirmation dans l'application.
Le journal local `export-history/` conserve un instantané indépendant après chaque fichier
créé ou transfert confirmé : révision, chaîne, réglages explicites, identités des captures,
nom de sortie, emplacement et empreinte du fichier. Les valeurs natives non renseignées
restent héritées du source ; elles ne deviennent pas des mesures de l'appareil.

Architecture : [atelier 0.4](docs/MAJOR_0_4.md). Qualification :
[Back in Black et installateur 0.4.0](docs/validation-0.4.0.md).

## Choix des modèles et preuves de conception - 0.3.9

### Conception et adaptation séparées — 0.3.11

La conception initiale d'un son, genre ou morceau reçoit uniquement le catalogue
des équipements musicaux de référence et le contexte musical du rig en cours.
Elle ne reçoit aucun inventaire NAM/IR, même exclu ou précédemment sélectionné,
ni lecteur de fichier, installation ou données d'appareil. Une modification de
la bibliothèque personnelle ne change pas cette requête. Les blocs et leurs
alternatives ne peuvent sélectionner aucune capture à cette étape.

L'adaptation d'une copie au HeadRush ou au GP-150 reçoit ensuite les modèles
natifs qualifiés et les captures éligibles dont l'installation est confirmée
sur cet appareil. Les variantes internes et NAM sont présentées à égalité ; aucune
priorité aux captures n'est imposée. L'utilisateur choisit sa version. Une capture
AMP+CAB remplace l'ampli et le baffle, sans cabinet/IR actif supplémentaire.
Le HeadRush utilise le chemin exact ; le GP-150 utilise le slot de fichier
1–20, distinct du slot de preset 0–199. L'original musical reste indépendant.

Les traces `rigstudio.context.v3` identifient `musical-design` ou
`device-adaptation`. Une ancienne source PRST peut rester attachée localement
pour l'export ultérieur ; ses données ne sont jamais envoyées à la conception.
Vérification : [Back in Black, workflow 0.3.11](docs/validation-0.3.11.md).

Le contrôle IA réel peut être relancé explicitement, hors appareils, avec
`pixi run npx tsx scripts/check-back-in-black-workflow.ts --run-paid`.
Il utilise les préférences et la clé Studio existantes, lit l'inventaire sans
modifier la bibliothèque et écrit les résultats uniquement dans `artifacts/`.
Un argument JSON facultatif permet de réutiliser une conception déjà générée.

Qualification et essai réel : [rapport 0.3.9](docs/validation-0.3.9.md).

Spécification : correction de l'audit utilisateur du 23 octobre 2026 sur la conception
« Back in Black », dans les domaines `gears`/`devices`. Aucun changement de M5.

- HeadRush : les sélecteurs du modèle, du micro et du mode simple/double sont explicites
  avant génération ou export, y compris pour un bloc placé en bypass. Les valeurs du
  précédent rig ne remplacent plus une identité absente. Les anciens documents incomplets
  restent ouvrables pour correction ; les choix requis apparaissent dans l'éditeur.
- Le catalogue distingue fonctions musicales, orientations indicatives et quelques
  équivalences documentées. Les intitulés des booléens sont conservés et les commandes
  du second canal apparaissent lorsque le mode double est activé. Les identifiants natifs
  des contrôles d'ampli remplacent les libellés capturés sur un autre modèle.
- Les lecteurs sans liaison de fichier qualifiée et les modules sans métadonnées sont
  signalés parmi les exclusions. Le moteur contrôle aussi le placement : la capacité de
  14 blocs ne garantit pas qu'une combinaison de familles soit réalisable.
- Le nom `PresetName` affiché par le Core peut rester celui d'un ancien preset de bloc.
  L'identité sonore est le sélecteur natif (`Type`, `CabType`) et, pour NAM/IR, le chemin
  du fichier. RigStudio expose et vérifie ces valeurs ; il ne réécrit pas une étiquette
  de preset dont le comportement n'est pas qualifié.

La qualification NAM/IR embarque des déclarations d'auteurs, métadonnées des fichiers
sources et références constructeur. Elle distingue ampli seul, ampli+baffle et baffle.
Les noms seuls ne suffisent jamais à classer une capture. Les cas contradictoires ou
incomplets restent exclus des nouveaux choix automatiques, visibles dans la bibliothèque.
Les preuves de déclaration ne constituent ni une écoute ni une comparaison binaire avec
le fichier installé. Les chemins et installations existants restent inchangés.

Au premier lancement, les fiches connues sont enrichies dans une transaction après copie
de sauvegarde `library.sqlite.before-evidence-v1-<empreinte>`. La migration est idempotente ;
elle conserve les choix manuels, cases IA et installations. La fiche propose « Rôle confirmé
manuellement ». Les nouveaux imports NAM lisent les métadonnées utiles, jamais les poids
dans le contexte IA ; les imports et recherches exploitent aussi titres et mots-clés.

Le contexte IA déduplique tables de paramètres et options, présente tous les candidats
éligibles et un inventaire des exclusions. Les preuves détaillées restent dans les archives
locales. Un dépassement de capacité est explicite, sans disparition silencieuse de modèles.

Chaque génération exige raisons et alternatives par bloc. Les traces sont conservées dans
`generation-traces/<uuid>.json` sous les données utilisateur : requête, réponse, instantanés
de catalogue/ressources, empreintes, décisions et résultat de validation. Les rejets restent
auditables ; les clés et octets NAM/IR sont exclus. « Consulter les choix IA » présente
ces décisions ; « Exporter la trace complète » produit une copie JSON. Une modification
ultérieure du rig est signalée dans la vue de trace. Les anciennes générations sans trace
ne reçoivent aucune explication historique reconstruite.

## Nom automatique du rig — 0.3.7

Le titre d'un nouveau brouillon suit la langue active, y compris après un changement
de langue. Dès que le nom est saisi ou le rig enregistré, il est conservé tel quel.
Les noms des rigs chargés, importés, dupliqués ou générés ne sont jamais retraduits.

## Paramètres et langues — 0.3.6

**Paramètres** centralise les services IA (voir « IA et clés »), leurs modèles,
la recherche web et les clés, ainsi que les appareils possédés et la connexion HeadRush.
Les clés déjà configurées restent réutilisables ; leur contenu n'est jamais affiché.
Une nouvelle clé est conservée dans les données de l'application avec le chiffrement
fourni par le système. Retirer une clé désactive son utilisation ; réutiliser la
configuration précédente demande une action explicite.

Choisir la langue dans **Paramètres**, ou ouvrir le drapeau en haut de n'importe quelle
page : français, anglais, chinois simplifié, japonais, espagnol, portugais du Portugal,
allemand. Le choix est conservé au redémarrage et ne perd pas les modifications en cours.
L'interface, les libellés PDF et les nouvelles descriptions IA suivent cette langue.
Les textes des rigs existants, noms de modèles et fichiers restent inchangés.

Décocher un appareil retire ses destinations de création et d'export, sans effacer les
rigs ni les fichiers déclarés installés. **Mes appareils** reste consacré aux inventaires.

## Catalogue NAM/IR — 0.3.5

La bibliothèque NAM/IR distingue le fichier, son rôle sonore et ses installations.
Importer un fichier local `.nam` ou `.wav` conserve une copie identifiée par empreinte
dans les données RigStudio ; cette opération ne charge rien sur un appareil.
Une URL TONE3000 reste une référence de catalogue, pas une preuve d'installation.

Le rôle est **ampli**, **baffle**, **ampli + baffle** ou **inconnu**. Il peut être corrigé
dans la fiche. Une capture NAM ampli+baffle n'a pas besoin d'un deuxième baffle/IR.
Les noms seuls ne suffisent pas à déterminer ce rôle. La case de sélection IA est
indépendante de la confirmation d'installation, qui exige un slot ou un nom de fichier.
Les listes par appareil montrent les installations confirmées et les entrées restant à vérifier.

Seules les adaptations utilisent ce catalogue de captures ; la conception générique
reste indépendante de leur disponibilité. Modèles internes et captures sont deux
choix de même importance. Les chaînes avec capture ampli+baffle et baffle actif
supplémentaire sont refusées. Les captures du preset source TONE3000 restent fixes :
déclarer un fichier installé ne permet pas de le substituer dans ce format.

Parcours conseillé :

1. Dans **NAM & IR**, importer les fichiers locaux ou une fiche TONE3000.
2. Ouvrir **Fiche**, préciser le rôle sonore et la description du matériel capturé.
3. Cocher **Utiliser pour conception IA** pour retenir ce fichier dans les recherches.
4. Après chargement manuel sur l'appareil, renseigner son emplacement et confirmer
   l'installation : GP-150, slots NAM/IR 1–20 ; HeadRush, chemin complet de bibliothèque.
5. Dans **Mes appareils**, retrouver les fichiers confirmés et ceux restant à vérifier.
6. Décrire le son, genre ou titre puis adapter le rig pour l'appareil. Les choix de
   modèles et captures, ainsi que leurs justifications, sont conservés avec le rig.

Les fichiers locaux sont conservés sous `resource-files/` dans le dossier de données
RigStudio, séparé de l'installation. **Récupérer une copie du fichier** crée un nouveau
fichier sans écraser un original. Réimporter les mêmes octets conserve la classification,
les choix IA et les installations. Une copie endommagée est conservée en quarantaine
avant réparation depuis l'original. Sauvegarder le dossier de données complet pour
conserver ensemble bibliothèque, fichiers locaux et sources de presets.

## Références intégrées et parcours — 0.3.4

1. **Conception générique** : décrire le son, conserver les équipements de référence et réglages.
2. **Adaptation pour un appareil** : créer une copie liée à cette conception, avec ses modèles natifs.
3. **Fichier d'export** : choisir le nom et, pour le GP-150, le slot de preset 0 à 199.
   L'export produit un nouveau fichier ; il ne remplace pas la conception ni la bibliothèque de références.

La base GP-150 est livrée dans `resources/references/valeton-gp150/v1/` sous le
répertoire installé : 200 presets sources, un modèle vierge natif et l'inventaire
historique de 20 NAM et 20 IR. Les empreintes sont contrôlées au chargement et les
exports ne peuvent pas écrire dans cette base. Les ajouts personnels restent séparés.
Le parcours courant choisit automatiquement une source de structure : aucun PRST à retrouver.
L'import d'un preset personnel et l'ajout de sources restent des options avancées.

Un PRST contient un preset, pas tous les effets ni les fichiers audio NAM/IR. La base
reconstituée contient les modèles observés dans les exports et les noms/slots des ressources ;
elle ne reconstitue pas leurs fichiers audio. Les affectations historiques doivent être
confirmées pour l'appareil actuel avant utilisation. Les données utilisateur existantes sont conservées.

## Conception GP-150 — 0.3.3

La génération utilise les modèles réellement présents dans le PRST source et la banque
de donneurs validés. `None` représente un emplacement vide, jamais un effet à proposer.
Les réglages autorisés viennent du même enregistrement natif que celui utilisé à l'export.
Une chaîne sans effet sonore actif est refusée avant export, avec un message explicite.
Un ancien brouillon vide peut être adapté de nouveau à partir de sa source et des donneurs ;
il n'est pas réparé automatiquement en inventant des modèles ou des paramètres.

## Transfert HeadRush et noms courts — 0.3.2

Les nouveaux rigs portent un nom court `#RS …`, limité par choix produit à 32 caractères
préfixe inclus. Le titre complet reste dans la bibliothèque. Exemple :
`Punk UK 1977–1982 — sec, nerveux et frontal` devient `#RS Punk UK 1977-1982`.
Un nom déjà utilisé par un autre rig est refusé avant le chargement de la cible.

Le GUID du rig de départ est lié à l'aperçu. Après confirmation et chargement vérifié,
les slots absents du plan sont vidés dans la copie de travail. Chaque vidage est relu,
puis les 14 slots sont vérifiés avant sauvegarde. Le modèle `#FW - SCRATCH` n'est jamais
écrasé : une création utilise une sauvegarde sous le nouveau nom `#RS …`.

## Correction HeadRush — 0.3.1

Un Core connecté peut renvoyer un nom et un identifiant de rig tous deux vides,
sans modification en attente. Cet état propre est maintenant accepté pour préparer
un envoi. Les champs absents, incohérents, les modifications non sauvegardées et les
dialogues ouverts restent bloquants. Après confirmation, le moteur charge et vérifie
le rig de départ avant de modifier les paramètres.

Vérification sur le Core connecté : erreur reproduite avant correction, aperçu de
création accepté après correction, sans écriture matérielle. 24 tests natifs réussis.

## Presets TONE3000 — 0.3.0

RigStudio crée désormais des fichiers **`.t3kpreset` natifs depuis un preset source**.
Importer un preset existant, modifier son nom, ses réglages et le bypass des blocs,
puis exporter sous un nouveau nom. La conception IA peut adapter ces mêmes réglages
à une description de son. Les modèles NAM, les IR et le routage du preset source
restent conservés ; cette version ne remplace pas les captures et ne reconstruit pas
une nouvelle chaîne d'effets. Choisir un autre preset source pour changer de structure.

Les sources sont copiées dans le stockage privé RigStudio et référencées par SHA-256.
Un JSON de conception ne transporte pas ces sources : sur un autre ordinateur,
réimporter aussi le `.t3kpreset` correspondant. Les fichiers d'origine restent intacts.

## Corrections précédentes — 0.2.1

- **TONE3000** : la préparation fournit une fiche PDF lisible, indiquée comme non
  importable. Cette ancienne sortie reste une fiche de transfert, distincte du nouvel
  export `.t3kpreset` natif disponible en 0.3.0.
- **GP-150** : un PRST source peut être associé au rig courant depuis un fichier,
  la banque de sources ou un rig déjà importé. L'interface distingue cette source
  complète des presets donneurs utilisés pour changer les modèles. L'adaptation
  utilise désormais automatiquement la base installée si aucune source personnelle n'est associée.
- **HeadRush** : l'accordeur de référence BOSS TU-3 peut être omis du transfert,
  avec omission annoncée dans l'aperçu et l'export. Aucun effet sonore inconnu n'est
  supprimé silencieusement. Une action explicite propose une copie adaptée par l'IA
  aux modèles natifs du Core, en conservant le rig d'origine dans la bibliothèque.

## Utilisation

1. Créer un rig et décrire un son, un genre, ou un titre avec artiste et partie visée.
2. Concevoir avec l'IA ou ajouter les équipements depuis la banque de références.
3. Régler chaque bloc, activer/bypasser, déplacer, retirer ou associer une ressource NAM/IR.
4. Enregistrer : description, notes, chaîne et réglages restent ensemble dans SQLite.
5. Exporter en PDF, JSON portable, ou via un adaptateur d'appareil.

La conception générique décrit le son avec les références musicales. **Adapter pour un
appareil** crée une copie distincte avec les modèles propriétaires. Le fichier d'export
est produit depuis cette copie, sans remplacer la conception d'origine.

### Appareils

| Cible | Conception et édition | Sortie disponible |
| --- | --- | --- |
| Références musicales | Union des modèles musicaux uniques Valeton + HeadRush et références historiques | SQLite, JSON, PDF |
| Valeton GP-150 | 347 définitions natives ; 137 modèles utilisables dans les références livrées | Nouveau PRST, nom ASCII 1–8 caractères, slot 0–199 ; Bluetooth : lecture, enregistrement vérifié et test temporaire |
| HeadRush Core | 275 définitions natives observées, génération ciblée | Binding v2, aperçu puis application confirmée directement au Core |
| Plugin TONE3000 | Réglages et bypass de la chaîne d'un preset source, édition ou IA | Nouveau `.t3kpreset` avec NAM/IR embarqués conservés |

Pour GP-150, **Importer JSON / PRST** ouvre une copie du preset de départ. **Ajouter des
presets sources**, dans les options avancées, complète la base intégrée par une banque personnelle de 200 exports PRST maximum : elle fournit
les enregistrements binaires nécessaires aux changements de modèles. Les sources originales
restent intactes. Contrôles CRC, tailles, identité, plages et champs opaques sont appliqués.
Les paramètres synchronisés ou encore non qualifiés restent conservés dans la source.
Les noms et slots des NAM/IR doivent être déclarés et confirmés avant une nouvelle affectation.

Pour HeadRush, ouvrir **Mes appareils**, saisir l'adresse réseau du Core, enregistrer,
puis **Tester la connexion (lecture seule)**. L'ancienne adresse FretWise est reprise
une seule fois si disponible ; ensuite RigStudio conserve sa propre configuration.
L'ancien Studio peut rester fermé. Le catalogue correspond au firmware `5.2.0.2a405ee`.

Les bindings restent exportables sans appareil. Le moteur FretWise embarqué contrôle
leur structure et leurs réglages ; la présence réelle des NAM/IR est vérifiée pendant
l'aperçu sur le Core. Pour envoyer un rig, activer explicitement l'écriture dans
**Mes appareils**, enregistrer la connexion, préparer un aperçu puis confirmer l'envoi.
Le jeton expire après cinq minutes, ne sert qu'une fois et devient inutilisable après
modification du rig, des ressources ou de la connexion. L'état du Core est relu avant
application. Aucune écriture USB Valeton n'est proposée.

La création utilise un rig de départ préexistant nommé **#FW - SCRATCH**. La mise à jour
concerne les rigs créés par cette application et identifiés par leur GUID enregistré.
Les effets présents hors du plan sont retirés de la copie de travail avant application,
avec relecture complète avant sauvegarde. Pour renommer un rig déjà envoyé, dupliquer
la conception et créer un nouveau rig. Ces limites proviennent du moteur actuel.

Après une interruption d'envoi, RigStudio conserve un blocage persistant. Vérifier
manuellement le Core, sauvegarder ou annuler les modifications, puis utiliser
**J'ai vérifié le Core, lever le blocage** dans Mes appareils. Cette action relit l'état,
archive l'incident et exige un nouvel aperçu ; elle ne rejoue aucun envoi.
Changer l'adresse ne lève jamais ce blocage. Pour acquitter l'incident, rétablir
l'adresse utilisée lors de l'envoi afin de vérifier la même cible.

L'export natif TONE3000 exige un `.t3kpreset` source importé ou associé au rig.
RigStudio crée une nouvelle identité de preset et conserve les données embarquées,
les identifiants des blocs et le routage de la source. Les réglages non pris en charge
restent conservés. Une chaîne incompatible est refusée avant création du fichier.
Le PDF et les anciens JSON de transfert ne sont pas des presets importables.

Les vrais `.t3kpreset` utilisateur se trouvent dans `%APPDATA%\TONE3000\Presets`
sous Windows. Pour importer un fichier reçu, le copier directement dans ce dossier,
puis fermer et rouvrir la fenêtre du plugin : il apparaît dans **Your Presets**.
Ne pas le placer dans `Factory` ni dans un sous-dossier. Le menu **Settings → Plugin
Settings → Presets → Open presets folder** ouvre le dossier correct. Sur macOS :
`~/Library/Application Support/TONE3000/Presets` ; Linux : `~/.config/TONE3000/Presets`.
Ces formats et emplacements suivent le [guide officiel TONE3000](https://www.tone3000.com/guides/tone3000-plugin).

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

**Paramètres → Conception par intelligence artificielle** présente une fiche par service,
en trois étapes : se connecter, choisir un modèle dans la liste publiée par le service
(ou saisir son nom), l'utiliser. Chaque service garde sa clé, son modèle et, pour les
serveurs personnels, son adresse.

| Où | Services | Clé | Recherche web |
| --- | --- | --- | --- |
| Sur l'ordinateur | Ollama, LM Studio | non | non |
| En ligne | Claude, OpenAI, Gemini, Grok, OpenRouter | oui | oui |
| En ligne | Mistral, DeepSeek, Groq | oui | non |
| Autre | serveur compatible avec l'API OpenAI | facultative | non |

À chaque étape IA (conception, adaptation), deux boutons : **Mode manuel** (copier le
texte, le coller dans l'IA de son choix, rapporter la réponse) et le **nom du modèle**
choisi. Sans service prêt, ce second bouton est grisé et s'appelle **API**. Les deux modes
coexistent : un échange manuel ouvert n'est pas perdu quand l'API travaille.

Pendant une génération automatique, quatre pédales s'allument : préparer, imaginer,
vérifier, rig prêt. Une phrase décrit l'étape, les corrections demandées et le texte reçu.
**Arrêter** interrompt la demande sans modifier le rig ouvert. L'atelier reste verrouillé
pendant ce temps, car le résultat remplace le rig affiché.

Un modèle local peut demander plusieurs minutes et fait davantage d'erreurs : RigStudio
contrôle sa réponse, lui demande deux corrections au plus, puis répare ce qui peut l'être.
Si un modèle Ollama épuise sa réponse à réfléchir, RigStudio la redemande une fois sans
réflexion.
Un modèle qui ne peut pas lire toute la demande est refusé avant l'appel.

Les clés sont chiffrées par le système et ne reviennent jamais dans l'interface. Une
adresse `http` n'est acceptée que sur le réseau local. Les anciens fichiers
`~/.fretwise/rig-ai.json`, `~/.fretwise/rig-ai-secrets.json` et les variables
`OPENAI_API_KEY` / `ANTHROPIC_API_KEY` restent pris en charge.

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
- `electron/headrush-runtime.ts` : dialogue avec l'exécutable HeadRush par entrée/sortie standard.
- `../src/fretwise/` : moteur HeadRush partagé avec FretWise, importé tel quel (aucune copie) ;
  `scripts/shared-core.py` vérifie qu'il ne dépend que de la bibliothèque standard.
- `native/catalog.json` : catalogue firmware, projeté par `scripts/project-catalog.py`.
- `native/worker.py` : contrôle des aperçus, communication directe et suivi des envois.
- `electron/main.ts`, `preload.ts` : accès natifs, IPC borné, dialogs et PDF.
- `electron/splash.ts`, `public/splash.html` : écran de démarrage. Pour changer l’image,
  remplacer `public/splash.webp` (1672 x 941) puis `npm run build`.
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
La connexion HeadRush est dans `headrush-connection.json`. Les correspondances entre
rigs, verrous et incidents d'envoi sont sous `headrush/`. Sauvegarder ces fichiers avec
la base pour conserver les liens vers les rigs physiques déjà créés.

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
Les suites automatisées TypeScript et Python couvrent également le processus natif,
les permissions de connexion,
les jetons périmés et les réponses interrompues. Les tests Python exercent directement
le moteur FretWise embarqué avec transports simulés. Une copie du moteur fonctionne
avec PATH vide et chemins Python externes absents. La lecture et l'aperçu réels sur le
Core passent directement, rig chargé inchangé, appels HTTP vers l'ancien Studio bloqués
dans les scripts de vérification. Depuis le paquet Windows, un aperçu Amp/Cab et un
aperçu NAM/IR avec contrôle de présence des fichiers ont été vérifiés sans écriture.
Deux appels IA réels avaient été vérifiés en 0.1.0 : une conception
musicale et le rig GP-150 `BLUES`, compilé en 1128 octets avec CRC valide. L'import de
la fiche Soldano 90311 et l'aperçu HeadRush réel ont été vérifiés. Le PDF a été
rendu et contrôlé visuellement. Les tests UI utilisent une base isolée.

Commandes facultatives de qualification locale :

```powershell
# Adapter l'adresse au Core. Appels directs, données de contrôle isolées.
pixi run npm exec -- tsx scripts/verify-devices.ts --host 192.168.1.36
pixi run npm exec -- tsx scripts/verify-headrush-preview.ts --host 192.168.1.36
# Même contrôle depuis les fichiers inclus dans le paquet Windows construit.
pixi run npm exec -- tsx scripts/verify-headrush-preview.ts --host 192.168.1.36 --packaged
# Choix NAM/IR depuis un inventaire historique, présence relue directement sur le Core.
pixi run npm exec -- tsx scripts/verify-headrush-resources.ts --host 192.168.1.36 --packaged --inventory chemin/inventaire.json
# Preuve d'autonomie hors ligne dans une copie déplacée du moteur.
pixi run -e native verify-native
# Appel IA facturé : lancement volontaire seulement.
pixi run npm exec -- tsx scripts/live-backend-smoke.ts
pixi run npm exec -- tsx scripts/live-valeton-ai-smoke.ts --run-paid
```

La qualification Bluetooth 0.4.14 a exécuté un envoi GP-150 réel, avec sauvegarde,
relecture complète et restauration vérifiée. Cette preuve porte sur le firmware 1.1.1
et le candidat documenté ; elle ne remplace pas une qualification sonore.
macOS et iOS ne sont pas compilés ni testés ici.

`scripts/prepare-local-library.ts` permet une reprise initiale explicite vers une
bibliothèque absente. Il refuse tout écrasement d'une base existante. Sur ce poste,
3 rigs (source GP-150, exemple musical IA, candidat BLUES), 167 ressources historiques
et 200 presets sources ont été préparés. À la demande de l'utilisateur, la version 0.3.4
versionne et livre les 200 références GP-150 et leur inventaire NAM/IR historique ;
les rigs de travail, autres ressources personnelles et clés restent hors du dépôt.

### Compte et fichiers TONE3000

**Bibliothèque locale NAM/IR (0.4.35)** : dans **NAM & IR** ou **Matériel &
Logiciel**, choisir **Vérifier et compléter la bibliothèque**. Les originaux
récupérables sont conservés dans `Documents/RigStudio/Bibliotheque`, une copie
par SHA-256, sans supprimer les sources. Le panneau montre emplacements, dates et
preuves de présence. Les fichiers manquants peuvent être retéléchargés depuis une
source TONE3000 explicitement identifiée. Voir
[périmètre et limites de l'audit](docs/RESOURCE_LIBRARY_AUDIT.md).

Dans **Paramètres → Compte TONE3000**, enregistrer l'identifiant public de
l'application, puis choisir **Connecter TONE3000**. Saisir le code affiché sur
la page officielle et autoriser le compte. Les jetons utilisateur sont chiffrés
par le système ; la déconnexion empêche toute reprise automatique d'un ancien
fichier de jetons. Un jeton OAuth existant peut également être saisi dans le
champ protégé, sans accepter de clé secrète serveur.

Le bouton **NAM3000**, également accessible depuis **NAM & IR**, ouvre le catalogue
graphique TONE3000. Saisir les mots-clés
du son recherché (ou ceux proposés par une recherche IA), choisir **NAM A2** ou
**IR / WAV**, puis lancer la recherche. Choisir un tone, sélectionner son modèle
et télécharger le fichier dans la bibliothèque. Filtrer les captures ampli,
ampli+baffle ou cabinet, puis trier par pertinence, popularité ou date. Les images
originales et métadonnées sont conservées localement ; l'absence ou l'échec d'une
image reste signalé. **Exporter fichier, fiche et image** crée un nouveau dossier
avec le NAM/WAV, `metadata.json` et l'image lorsqu'elle est disponible.
L'interface charge dix résultats
par page, sur cinq pages au maximum, sans lancer de recherche IA supplémentaire.

Dans les paramètres, coller l'URL d'un tone et choisir **Vérifier l'accès** pour voir la source API
authentifiée ou HTML publique et les modèles disponibles. Sélectionner un modèle,
puis **Télécharger dans NAM & IR**. Certains fichiers sont accessibles sans
connexion par un lien public présent dans leur page ; ce parcours dépend du
HTML et ne garantit pas la disponibilité de tous les tones. Une fiche seule ne
prouve jamais qu'un fichier est téléchargé ou compatible avec un appareil.
Voir [preuves et limites](docs/TONE3000_ACCESS.md).

Le packaging utilise la distribution Electron installée par `npm ci` : cela évite une
seconde extraction temporaire susceptible d'échouer au renommage sous Windows.
Construire chaque cible sur son OS avec la distribution Electron correspondante.
