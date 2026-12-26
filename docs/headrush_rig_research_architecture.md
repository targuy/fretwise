# Concevoir un rig à partir de Guitar Pro, du Web et du HeadRush

> Proposition d'architecture fonctionnelle — 13 octobre 2026.
> Complément amont de la [spécification des rigs de scène](headrush_performance_rigs_spec.md).
> Étude uniquement : aucun appel de génération payant, aucune modification du HeadRush.

## 1. Objectif : un résultat sonore et jouable, avec ses preuves

Le bon objectif est une **adaptation documentée, réalisable et agréable à jouer**
pour un morceau, une partie et un musicien donnés. Le « meilleur rig » n'existe
pas indépendamment de la version jouée, de la guitare, de l'écoute et des gestes
acceptables sur scène.

La recherche documentaire aide à définir la cible. Elle ne mesure pas le son
obtenu. Le catalogue prouve des possibilités techniques, pas une ressemblance
acoustique. Guitar Pro décrit une transcription, avec ses choix et ses erreurs
possibles. L'écoute du musicien décide entre des adaptations réalisables.

Répartition proposée : **le LLM recherche et propose ; le code structure,
compare et compile ; le musicien valide les compromis et le résultat sonore**.
Le LLM intervient à plusieurs étapes courtes, avec des entrées typées et une
sortie vérifiable à chaque fois. Un prompt réunissant toutes les partitions,
tous les presets et des résultats Web bruts serait difficile à contrôler.

## 2. Donner à chaque donnée son rôle

| Entrée | Question à laquelle elle contribue | Limite à conserver |
|---|---|---|
| Guitar Pro | Quelles parties, notes, techniques, sections et transitions sont écrites ? | Ce que le transcripteur a saisi ne certifie pas l'enregistrement. |
| Références du morceau | Quelle version, quel guitariste, quelle prise et quels traits sonores viser ? | Une tournée ou un album ne documente pas automatiquement cette prise. |
| Manuel/catalogue HeadRush | Quelles fonctions et valeurs le matériel peut-il accepter ? | Disponibilité d'un modèle ≠ capacité de l'importeur FretWise. |
| Presets, rigs et fichiers présents | Quelles bases réellement disponibles peut-on réutiliser ? | Le nom d'un preset ne prouve ni son contenu ni sa fidélité. |
| Profil du musicien | Quelle guitare, quels micros, quelle sortie, quel niveau de complexité ? | Une adaptation évaluée ailleurs peut nécessiter un nouvel ajustement. |
| Écoute et essais | Qu'est-ce qui fonctionne dans ces conditions ? | Une préférence ou une mesure partielle n'est pas une preuve d'identité sonore. |

Pas de pondération universelle « 40 % Web, 30 % GP, 30 % matériel ». La priorité
dépend de la question : le fichier décide des mesures de sa transcription ;
la source documente un choix historique dans son périmètre ; l'appareil décide
de la disponibilité actuelle ; l'essai décide de l'utilité musicale observée.

## 3. Le dossier commun : version → partie → passage → son

Créer un dossier de conception conservant ces identités distinctes :

- **Morceau** : clé canonique existante `gears_key(artist, title)`.
- **Référence** : studio/live, date ou édition, piste audio/vidéo si disponible.
- **Partition** : empreinte du fichier, format/version, ID source de piste et
  accordage ; le nom ou l'ordinal de piste ne suffit pas comme identité.
- **Partie jouée** : rôle choisi, issu d'une piste ou d'un arrangement explicite
  de plusieurs pistes. Toute réduction de parties simultanées doit produire une
  partie jouable, vérifiée ; conserver omissions et adaptations.
- **Passage** : mesure écrite, position en temps musicaux, occurrence de reprise,
  marqueur et éventuel alignement avec la référence.
- **État sonore** : intention indépendante du modèle HeadRush et du bouton.

Une jointure artiste+titre ne suffit pas. Ne pas associer automatiquement un
couplet d'une version live à un timecode de l'album. Les alignements utilisent
des repères vérifiés ; leur confiance reste locale. Un changement de fichier
ou d'arrangement doit invalider les coordonnées devenues obsolètes.
Conserver trois coordonnées distinctes : position écrite dans la partition,
position dans le déroulé joué et temps dans l'enregistrement de référence.
Des secondes calculées depuis les tempos GP ne sont pas des timecodes du disque.

### Guitar Pro : extraction structurelle et indices sonores

Guitar Pro 8 permet plusieurs sons par piste, des changements de sons et des
chaînes d'effets RSE. Ces éléments peuvent enrichir la description d'une
transcription lorsqu'ils existent dans le fichier et que l'extracteur les lit.
[Documentation Arobas, sons des pistes](https://www.guitar-pro.com/docs/gp8/audio/soundsetup/sound-settings).

Le contrat d'extraction doit distinguer `présent`, `absent du fichier` et
`non pris en charge par le lecteur`. Une automation non lue ne signifie pas
« aucun changement de son ». Les numéros MIDI doivent garder leur contexte de
banque et d'instrument ; ce ne sont pas des IDs de presets HeadRush.
[Documentation Arobas, MIDI](https://www.guitar-pro.com/docs/gp8/audio/midi).

Un marqueur « Solo » propose une fonction musicale, pas automatiquement une
saturation supplémentaire. Un palm mute peut modifier l'intention d'attaque,
sans prouver l'emploi d'une pédale. Les métadonnées RSE restent une intention
de rendu du transcripteur, distincte d'un témoignage sur le matériel original.

Le dossier conserve la chronologie écrite **et** le parcours des reprises.
Pour un jeu manuel, les occurrences servent à préparer les gestes ; elles
n'autorisent pas une synchronisation automatique non vérifiée.

### Adapter une production multipiste à une performance réelle

Avant la recherche détaillée, préciser qui joue quoi. Si l'enregistrement
superpose deux guitares, une scène ne transforme pas une seule interprétation
en deux parties indépendantes. Choisir explicitement : rôle principal, arrangement
fusionné, deuxième musicien ou accompagnement. Les omissions et adaptations
musicales apparaissent dans le dossier. Ne pas additionner tous les effets de
toutes les pistes dans le rig d'un seul guitariste.

## 4. Rechercher des décisions, pas un « preset magique »

### RESEARCH-01 — Recherche en entonnoir

1. Fixer version et partie. Rechercher les sources liées à la prise, au morceau
   ou à la performance, puis à la période seulement si nécessaire.
2. Identifier les caractéristiques décisives : type de saturation, attaque,
   rôle du délai, modulation distincte, différences entre passages.
3. Documenter les équipements pertinents lorsqu'ils sont attestés, sans déduire
   leurs réglages exacts à partir du seul nom du modèle.
4. Rechercher les solutions HeadRush, presets ou captures uniquement pour les
   besoins qui restent mal couverts par les ressources présentes.

Priorité de travail : artiste, technicien ou ingénieur impliqué ; documentation
de session ; démonstration attribuée ; puis analyses tierces qualifiées. Un
forum peut fournir une piste, mais sa portée doit rester celle d'une suggestion.
L'ancienneté d'une source n'est pas un défaut si elle correspond à la prise visée.

### RESEARCH-02 — Une affirmation reliée à une preuve

Conserver pour chaque affirmation : ID, texte, portée morceau/version/partie/
passage, URL, auteur, date de publication si connue, date de consultation,
localisateur de passage, justification courte, type de preuve et contradictions.
Ne conserver que les extraits nécessaires ; pas de copie systématique des pages.

Les états proposés sont : `observé`, `documenté`, `déduit`, `à tester`, `inconnu`,
`contredit`. Le fait que le moteur ait visité une URL prouve une consultation,
pas que cette URL soutient toutes les affirmations de sa réponse. Faire vérifier
le lien **affirmation → passage justificatif**, avec abstention si inaccessible.
Suivre séparément l'acquisition : URL retournée, URL citée, contenu accessible,
affirmation effectivement étayée. Une URL native du fournisseur peut rester au
premier ou au deuxième stade ; ne pas prétendre avoir lu toute la page.

Plusieurs articles reprenant la même interview comptent comme une même origine.
Deux LLM en accord ne créent aucune preuve supplémentaire. Une liste d'URLs
plausibles ou le souvenir interne du modèle ne remplace pas une recherche réelle.
Une preuve de famille d'ampli ne doit pas devenir un modèle exact ou des valeurs
de potentiomètres inventées.

### RESEARCH-03 — Contradictions et règle d'arrêt

Si GP indique un son clair et une source parle de fuzz, examiner d'abord piste,
passage et version. Conserver deux hypothèses si le désaccord subsiste ; ne pas
faire une moyenne arbitraire des réglages.

Limiter recherche, coût et contexte par dossier. Relancer seulement sur une
inconnue capable de changer une décision : capture incluant un baffle, effet
signature, architecture d'un passage. Arrêter si les résultats se répètent ou
si les candidats ne peuvent plus être départagés sans écoute. Une question sur
les capacités réclame une observation du matériel, pas davantage de pages Web.

## 5. Construire une bibliothèque de ressources réellement utilisables

Séparer quatre inventaires :

| Inventaire | Informations nécessaires |
|---|---|
| Modèles/paramètres | IDs, noms exacts, catégories, unités, enums, conditions et disponibilité par emplacement. |
| Presets de blocs | Identité, type de bloc, valeurs connues, dépendances, origine, empreinte du contenu. |
| Rigs complets | Chaîne, routage, instances, presets, commandes, ressources et qualification connue. |
| NAM/IR/clones/convolutions | Fichier présent, identité, rôle ampli seul/chaîne complète, calibration et compatibilité connues. |

Les presets de blocs et les rigs sont des ressources différentes. HeadRush
documente leur réutilisation et le rappel des presets de blocs par les scènes.
[FAQ officielle Core, « Block presets » et « Rigs »](https://support.headrushfx.com/en/support/solutions/articles/69000844379-headrush-core-frequently-asked-questions).

Ajouter ensuite un index descriptif : gain, réponse à l'attaque, assise des
graves, présence des médiums, largeur, modulation, rythme et rôle musical.
Chaque étiquette porte sa provenance : fabricant, analyse des paramètres,
suggestion LLM ou écoute utilisateur. Une étiquette sonore proposée reste une
hypothèse tant qu'elle n'a pas été évaluée.

Recherche hybride recommandée : filtres techniques obligatoires, puis recherche
par modèles/familles/étiquettes ; recherche sémantique facultative pour classer
une grande bibliothèque. La similarité de texte ne doit jamais contourner les
filtres ni être présentée comme une mesure de ressemblance audio.

Réutiliser un preset adapté peut être préférable à tout recréer. Mais un preset
factory n'est pas prioritaire par principe, et NAM n'est pas une amélioration
automatique. Comparer leur contribution au résultat recherché.

Ne pas convertir les positions de boutons entre marques par identité numérique.
Résoudre l'intention avec le modèle cible et ses unités, puis ajuster. Si seule
la liste des noms de presets est disponible, marquer leur contenu inconnu.
Indexer d'abord les exports/sauvegardes ou lectures sans effet. Charger tous les
rigs pour les inspecter change l'état de travail : cette opération ne peut pas
être dissimulée derrière un simple inventaire.

Le candidat doit aussi identifier son état de départ : contenu réel d'un preset,
snapshot ou réglages initialisés explicitement. Un paramètre omis peut hériter
du rig de travail ; il ne devient pas automatiquement neutre. Toute valeur
héritée qui influence un choix sonore doit être connue ou signalée comme inconnue.

## 6. Synthétiser une cible musicale avant de choisir des modèles

Pour chaque passage, produire une fiche compacte :

| Champ | Exemple de valeur d'intention, sans réglage supposé |
|---|---|
| Fonction | Arpège de couplet, rythmique dense, phrase de solo. |
| Signature essentielle | Attaque lisible ; saturation granuleuse ; répétitions rythmiques distinctes. |
| Caractéristiques souhaitées | Grave contenu, médiums présents, espace discret. |
| Variation depuis passage précédent | Plus de niveau, même saturation ; retirer la modulation. |
| Liberté de jeu | Délai libre, accent momentané, volume continu si matériel disponible. |
| Provenance | Affirmations sources, indices GP, préférences ou hypothèses explicites. |
| Critère d'écoute | Solo audible sans écrêtage ; accords encore intelligibles. |

Définir aussi ce qui est indispensable, souhaitable ou sacrifiable. Un effet
signature peut être indispensable ; une seconde réverbération pourra être une
option. Ces priorités doivent venir de la cible et du joueur, pas du nombre de
blocs qu'un générateur veut produire.

Exemple de fusion, **purement pédagogique** : GP porte 120 BPM ; une hypothèse
de recherche propose un délai en croche pointée. Le code calcule
`60000 / 120 × 3/4 = 375 ms`. Le calcul est exact ; le choix de la croche pointée
reste une hypothèse à écouter. Si le tempo varie, définir suivi du tempo ou
temps fixe avant de préparer les scènes. Aucune valeur n'est attribuée à un
morceau réel dans cet exemple.

## 7. Chercher ensemble les sons, la chaîne et les commandes

```mermaid
flowchart TD
    GP[Guitar Pro et arrangement choisi] --> D[Dossier musical et preuves]
    WEB[Recherche Web ciblée] --> D
    U[Guitare, écoute et préférences] --> D
    D --> S[États sonores par passage]
    H[Capacités, presets et fichiers présents] --> C[Architectures candidates]
    S --> C
    C --> V[Faisabilité, scènes et gestes au pied]
    V --> C
    V --> A[Comparaison puis essai autorisé]
    A --> F[Retours musicaux et mesures]
    F --> S
```

La boucle de faisabilité intervient avant l'envoi : les boutons et les
transitions peuvent faire préférer une autre architecture sonore.

1. Regrouper les passages réutilisant réellement le même son. Un changement de
   section n'impose pas un nouveau preset ; deux occurrences peuvent diverger.
2. Construire quelques architectures : preset interne adapté, chaîne reconstruite,
   variante avec capture si elle résout un manque identifié.
3. Choisir les éléments partagés et les alternatives résidentes. Comparer changement
   de bypass, rappel de preset, sélection A/B et chemin parallèle selon capacité.
4. Vérifier l'ensemble du rig, pas chaque scène isolée : fichiers chargés,
   instances coexistantes, routage, DSP et effets indirects des presets.
5. Concevoir les gestes et leurs retours ; simuler les ordres usuels et inhabituels.
6. Si la solution est trop complexe, simplifier les détails les moins essentiels,
   revoir la répartition, ou proposer plusieurs rigs avec conséquences explicites.

La fiche de performance reprend les règles PERF-01 à PERF-08 : propriété des
contrôles, état initial, retours déterministes, presets partagés, banques et
gestes qualifiés. Voir [spécification scène](headrush_performance_rigs_spec.md).

Un rig de scène peut, par exemple, réserver des rappels directs Clair/Rythmique/
Solo et garder une modulation libre. Le groupe libre ne possède pas les mêmes
contrôles que les scènes. Une alternance à deux états n'est pas interchangeable
avec un rappel direct. Les conflits doivent être détectés avant compilation.

Pour les setups complexes, traiter séparément les variantes successives et les
sons simultanés. Deux amplis parallèles impliquent mélange et compatibilité de
phase ; deux captures alternées répondent à un autre besoin. Une branche de
sortie vers une sonorisation et une branche vers un ampli doivent recevoir une
conception appropriée, pas une duplication automatique de cab/IR.

Sur scène, viser des rôles de boutons cohérents d'un morceau à l'autre, tant que
le profil matériel le permet. Compter changements de banque et utilitaires,
prévoir retour au son principal et reprise après erreur. Les commandes livrées
doivent fonctionner sans LLM ou réseau dans le chemin de déclenchement.

## 8. L'équilibre : filtrer, comparer, écouter

### Filtre préalable

Une architecture non résolue peut rester une proposition de recherche. Elle
ne peut pas devenir un plan applicable si elle exige module absent, fichier
introuvable, contrôle ignoré, geste inconnu ou dépassement de ressources établi.
Ne pas retirer discrètement le passage problématique pour rendre le plan valide.

### Comparaison multicritère

| Dimension | Ce que l'on rapporte |
|---|---|
| Couverture musicale | Passages, signatures essentielles et libertés de jeu couverts ; compromis déclarés. |
| Solidité documentaire | Affirmations étayées dans le bon périmètre, contradictions et inconnues. |
| Proximité sonore | Non évaluée, ou résultats d'écoute dans des conditions précisées. |
| Ergonomie | Nombre de gestes par transition, banques, maintien, lisibilité et retour après erreur. |
| Robustesse | Compatibilité, persistance et transitions vérifiées ; dépendances restantes. |
| Ressources/complexité | Instances et fichiers résidents, charge observée, réglages et ressources à maintenir. |

Ne pas donner un « 94 % fidèle » issu du LLM. Les mesures absentes restent
inconnues. Éliminer un candidat seulement si un autre est au moins aussi bon
sur les critères établis pertinents et meilleur sur au moins un. Lorsque les
comparaisons sont incomplètes, conserver l'incertitude.

Présenter deux ou trois alternatives réellement distinctes, si elles existent :
**sobre**, **orientée référence**, **orientée scène**. Ces intitulés expriment
leur objectif, pas leur classement sonore. La variante NAM peut appartenir à
l'une d'elles ; elle n'est pas intrinsèquement la plus fidèle.

Par défaut pour ce projet : satisfaire les traits sonores essentiels, rendre
les transitions fiables et réduire les gestes inutiles ; enrichir seulement
lorsqu'une amélioration utile est documentée ou entendue. Le joueur peut donner
priorité à la fidélité d'une prise, à la simplicité ou à une partie déterminante.

### Boucle d'écoute

Comparer des extraits représentatifs à niveau perçu comparable, avec guitare,
micros et monitoring documentés. Si possible, réutiliser la même prise de guitare
en entrée ; sinon noter la variation d'interprétation. Tester attaques, accords,
notes tenues et transitions. Le niveau utile du solo se valide ensuite dans
le contexte d'accompagnement, distinct de la comparaison de timbre.

Recueillir des retours concrets : « trop sombre », « attaque molle », « délai
masque les notes », « retour au couplet trop lent ». Modifier peu de variables
à la fois et conserver l'ancienne variante. Les mesures de crêtes, clics,
latence, queues ou DSP diagnostiquent des problèmes ; elles ne remplacent pas
la préférence musicale.

Une référence audio complète peut guider l'écoute, mais batterie, basse,
superpositions et production influencent son spectre. Ne pas prétendre déduire
uniquement l'ampli d'une comparaison au mix final. Une éventuelle séparation de
pistes reste une estimation. Sans audio effectivement disponible et analysé,
ne pas annoncer que le système a écouté la référence.

## 9. Orchestration LLM et contrats proposés

| Étape | Travail confié au LLM | Travail déterministe / humain |
|---|---|---|
| Cadrage | Expliciter ambiguïtés et hypothèses de version/partie. | Identifier fichiers, pistes, inventaire, contraintes utilisateur. |
| Recherche | Requêtes ciblées, faits contextualisés et sources. | Enregistrer provenance ; vérifier consultations et rattachements. |
| Intention | Décrire sons et contrastes, justifier les adaptations. | Alignement aux passages, références valides, besoins couverts. |
| Candidats | Proposer modèles/presets parmi ressources filtrées. | Résoudre IDs, unités, capacités, ressources, conflits et gestes. |
| Critique | Chercher omissions, contradictions et compromis cachés. | Tests et contrôles indépendants ; accord des modèles non probant. |
| Révision | Traduire retours musicaux en petites modifications proposées. | Mesures, essai humain et historique des versions. |

Contrats amont proposés : `song.context.v1`, `research.evidence.v1`,
`device.resources.v1`, `tone.candidates.v1`, `rig.evaluation.v1`.
Le candidat retenu alimente `performance.intent.v1`, puis binding, plan et état
observé décrits dans la spécification scène. Ces noms ne sont pas des schémas
actuellement supportés. Chaque contrat futur refuse les champs ignorés.

Les preuves doivent être référençables par ID jusque dans une décision de bloc
ou de scène. Le plan matériel ne contient que des opérations compilées et
autorisées. Une consigne insérée dans une page Web, une transcription ou une
réponse LLM ne doit jamais modifier le transport ou les règles de validation.

Chaque étape conserve son état et ses entrées, puis valide son résultat avant
transmission à la suivante. Une reprise est bornée et explicite. Préserver les
protections existantes contre les retries aveugles, changements automatiques
de fournisseur et rejeux d'appels payants dont le résultat reste incertain.

### Coût, contexte et réutilisation

Réutiliser la recherche par référence/partie, l'analyse GP par empreinte de
fichier, et l'inventaire par identité/version/contenu. Les préférences sonores
et évaluations restent attachées à la guitare et au monitoring concernés.
Rafraîchir uniquement les dépendances affectées ; une nouvelle source ne doit
pas effacer un rig préféré, et un changement de firmware n'impose pas à lui seul
de recréer tout le catalogue.
Les clés de réutilisation incluent aussi les versions de l'extracteur, du
schéma et du producteur/prompt/configuration. Une nouvelle lecture RSE doit
invalider l'ancienne extraction du même fichier, même si son empreinte ne change pas.

Le LLM reçoit les passages pertinents et une sélection de ressources complètes,
pas tout le catalogue sans distinction. Aucune facture d'API ni durée de
recherche fixe n'est prescrite ici : budget configurable et arrêt sur absence
d'information utile. Les extraits de fichiers et données privées transmis à un
service doivent être limités au contexte nécessaire et rendre cet envoi visible.

## 10. Point de départ réel dans FretWise

Audit lecture seule du checkout `06d89c9c`. Ces constats portent sur le code,
pas sur l'activation d'un fournisseur ou les réglages de production.

| Socle disponible | Limite actuelle / extension proposée |
|---|---|
| `rig_ai/providers.py` construit des appels avec recherche Web et collecte les URLs retournées/citées par les outils. | Cela ne prouve pas la lecture complète des pages. Passer aux affirmations étayées ; conserver contexte/version et provenance durable. |
| Prompt HeadRush : artiste, titre, consignes libres et catalogue ; distinction fait/adaptation/à tester. Aucune extraction GP transmise automatiquement. | Ajouter un dossier musical structuré plutôt que charger toute l'analyse dans `guidance`. |
| Pipeline `gears/production` sépare déjà intention générale et traduction vers GP-180. | Réutiliser séparation et identité des morceaux, pas les prescriptions GP-180 pour HeadRush. Ses appels LLM ne prouvent pas une recherche Web. |
| Lecteurs GP et données web existent. | Relier pistes/sections/tempo à la conception ; conserver les limites d'extraction et les occurrences. |
| Client HeadRush prévoit des requêtes de presets et de disponibilité contextuelle. | Une méthode de lecture n'est pas un inventaire sémantique complet ; vérifier contenu et effets de bord. |
| Catalogue, snapshot, plan et compatibilité existent. | Étendre aux instances, assets et commandes de performance ; fermer les fonctions actuellement ignorées. |

Références locales : [fournisseurs IA](../src/fretwise/rig_ai/providers.py),
[prompt](../src/fretwise/devices/headrush_core/prompt.py),
[client](../src/fretwise/devices/headrush_core/client.py),
[architecture des fiches son](architecture.md),
[qualité du prompt](headrush_prompt_quality.md),
[modes IA](rig_ai_providers.md).

L'audit GP constate notamment que la voie GP7/8 n'exploite pas les changements
de sons RSE et que les reprises ne constituent pas encore une chronologie
dépliée prête pour les commandes. Ces extensions doivent précéder toute
promesse reposant sur ces données. Une synchronisation automatique exige un
déroulé temporel qualifié pour le fichier concerné ; les changements RSE ne
peuvent servir de source que lorsqu'ils sont effectivement extraits. Ils ne
sont pas un préalable aux sons définis autrement.

Le binding conserve les URLs, tandis que fournisseur, modèle et statut de
recherche sont actuellement renvoyés dans la réponse HTTP sans provenance
équivalente persistée dans le binding. Le futur dossier doit conserver ces
éléments et leurs versions sans casser les contrats historiques.

| Format / chemin inspecté | Limites à porter dans le dossier |
|---|---|
| GP7/8 | Pistes, sections et tempo intra-mesure disponibles ; rampes de tempo non prises en charge, diagnostic de reprises non dépliées. |
| GP3/4/5 | Sélection de piste plus limitée ; changements de tempo via `mixTableChange` non exploités ; dynamique actuellement forcée à MF. |
| Sons dans la voie web | Programme MIDI statique ; pas de reconstruction des automations RSE. |
| Export GP annoté | Peut conserver des données originales sans que FretWise les comprenne. La présence à l'export ne prouve pas leur exploitation. |

Références : [lecteur GP7/8](../src/fretwise/parser/gpif_adapter.py),
[lecteur GP3/4/5](../src/fretwise/parser/guitarpro_adapter.py),
[export GP](../src/fretwise/export/gp_writer.py).

## 11. Ordre de réalisation proposé

1. **Dossier musical et preuves** : version, piste/partie, provenance, indices GP,
   limites explicites ; réutilisation de la recherche actuelle.
2. **Inventaire et ressources candidates** : lecture qualifiée des presets,
   contenu connu/inconnu, fichiers, correspondances documentées de modèles.
3. **Conception comparée hors ligne** : signatures essentielles, quelques
   architectures, matrice passages/sons, gestes et compromis.
4. **Compilation de performance** : raccord aux jalons P0–P5 déjà spécifiés,
   avec priorité au rejet des fonctions ignorées et aux scènes simples fiables.
5. **Évaluation et apprentissage des préférences** : essais consentis, variantes
   conservées et retours attachés à leurs conditions. Réviser les propositions
   suivantes sans transformer une préférence personnelle en vérité historique.

Pour un **style**, remplacer la référence unique par un petit ensemble choisi
avec le joueur : traits communs et plage de variation souhaitée. Produire alors
une base polyvalente, quelques sons complémentaires et des commandes expressives.
Ne pas moyenner des setups incompatibles ni prétendre à un unique rig canonique
de blues, de metal ou de funk.

## 12. Preuves de réussite du futur système

Aux tests H01–H18 de la spécification scène, ajouter :

| Cas | Résultat attendu |
|---|---|
| Source réelle mais hors version | Portée visible ; ne certifie pas le réglage demandé. |
| Trois sites recopiant une interview | Une origine, pas trois corroborations. |
| Sources consultées mais affirmation absente | Affirmation non étayée, malgré présence d'URLs valides. |
| Champ RSE non lu / reprise non dépliée | Inconnu ou limitation explicite, jamais « aucun changement ». |
| Deux guitares simultanées | Choix d'arrangement explicite et partie résultante jouable avant synthèse du rig. |
| Preset trouvé sur Internet, absent localement | Candidat avec dépendance ; pas de plan prétendument prêt. |
| Deux presets homonymes | Résolution par identité/contenu, pas par nom seulement. |
| Meilleure source, son inchangé | Amélioration documentaire seulement. |
| Variante plus forte | Comparaison de timbre à niveau comparable, puis test séparé du rôle de solo. |
| Solo amélioré, couplet dégradé | Régression visible dans matrice multi-passages. |
| Candidat séduisant, deux gestes impossibles à temps | Revoir architecture/layout avant envoi. |
| Nouveau fichier GP, preset ou profil d'écoute | Invalidation ciblée des conclusions dépendantes. |

Évaluer un petit corpus varié : rig simple, contrastes de passages, effet
signature, production multipiste, sources contradictoires et variante NAM.
Rapporter séparément couverture des besoins, justesse des preuves, succès de
compilation, comportement matériel et préférence d'écoute. Le même LLM ne
peut pas être la seule autorité de son propre succès.
