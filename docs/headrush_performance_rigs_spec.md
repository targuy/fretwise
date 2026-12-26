# HeadRush Core 5.2 — rigs de scène, passages et commandes au pied

> Spécification fonctionnelle proposée, version 0.1 — 13 octobre 2026.
> **Statut : étude et contrat cible, pas fonctionnalité livrée.**
> Sources constructeur, playbook utilisateur et code FretWise ont été croisés.
> Aucun rig ni réglage matériel n'a été modifié pour cette étude.

Pour la recherche Web LLM, l'association Guitar Pro/presets et l'arbitrage
entre architectures sonores, voir
[la conception globale des rigs](headrush_rig_research_architecture.md).

## 1. Décision proposée

FretWise doit concevoir un **rig jouable**, avec ses sons, ses transitions et ses
commandes au pied. Une liste de modules correctement réglés ne suffit pas.

Trois modes de conception répondent au besoin :

| Mode proposé | Intention du musicien | Résultat attendu |
|---|---|---|
| **Passages** | « Au refrain, je veux retrouver exactement ce son. » | Des scènes nommées par fonction musicale, rappelables indépendamment de l'ordre de jeu. |
| **Pédales et groupes** | « Je veux ajouter saturation, modulation ou espace selon mon interprétation. » | Des commandes individuelles et des combinaisons d'effets cohérentes. |
| **Mixte** | « Les sons principaux sont préparés, mais je garde des effets libres. » | Des scènes de base et des commandes manuelles dont les interactions sont définies. |

Recommandation : proposer **un rig par morceau quand ses besoins et ressources
le permettent**, et réutiliser ses scènes à chaque retour d'un passage. Les
changements doivent ensuite fonctionner sur le HeadRush sans navigateur ni
connexion FretWise pendant le jeu. Un morceau avec trop de ressources ou de
commandes doit produire une proposition simplifiée ou un découpage explicite ;
jamais une configuration prétendument complète qui omet certains passages.

Cette extension relève du domaine matériel/son décrit dans
[headrush_core.md](headrush_core.md), et du domaine `gears` de
[architecture.md](architecture.md). Elle conserve la séparation des modules de
[fretwise_architecture.md](fretwise_architecture.md), la provenance des données de
[fretwise_conception_donnees.md](fretwise_conception_donnees.md) et la validation
progressive du [plan projet](fretwise_plan_projet.md). Aucun changement au contrat M5.

## 2. Ce qui est établi sur le matériel

### 2.1 Firmware 5.2 : ce qui change réellement

Les notes 5.2 annoncent deux captures NAM **A2 Full** par rig, dans deux blocs
simples ou un bloc doublé ; jusqu'à quatre **A2 Lite**, dans deux blocs doublés.
Elles ajoutent la calibration par métadonnées et corrigent notamment des bruits
ou délais de transition impliquant NAM. Elles n'annoncent pas une nouvelle
bibliothèque de modèles d'effets. Ces plafonds concernent les captures chargées,
pas uniquement celles audibles à un instant donné.
[Notes officielles 5.2, p.3](https://cdn.inmusicbrands.com/Software/SGEE/52/READ%20ME%20-%20HeadRush%20Core%20Firmware%20Update%20Instructions%20v5.2.0.pdf#page=3).

Les scènes et commandes groupées existaient avant 5.2. La nouveauté permet
d'envisager davantage de variantes NAM dans le même rig ; elle ne crée pas le
concept de scène.
[Historique officiel Core, version 4.1, p.6](https://cdn.inmusicbrands.com/Software/SGEE/52/READ%20ME%20-%20HeadRush%20Core%20Firmware%20Update%20Instructions%20v5.2.0.pdf#page=6).

### 2.2 Contraintes du manuel Core 5.2

| Sujet | Fait constructeur |
|---|---|
| Accès au pied | Cinq boutons physiques ; Stomp : deux banques de cinq assignations ; Hybrid : deux banques de trois. |
| Gestes | `Latch` alterne activation/désactivation ; `Momnt` active pendant l'appui puis désactive au relâchement ; `Scene` rappelle une configuration. |
| Scènes | Un ou deux états par assignation ; actions On/Off/No Change, presets, sélection Doubling/Path. |
| Doubling | Stereo utilise deux côtés simultanément ; Switch sélectionne A ou B. |
| Ressources | Quatorze emplacements ; surveiller la charge DSP. |
| NAM | A1 limité à une capture. Lite imposé dans certains montages, notamment plus de deux captures ou un effet stéréo avant deux NAM séparés. |
| Queues d'effets | NAM exclut les queues lors d'un changement de rig ; le manuel recommande Switch Doubling dans le rig. FX Loop/USB Audio ont aussi des restrictions inter-rigs. |
| Timing | On Press affecte les fonctions de maintien ; Momnt désactive le hold habituel. |
| MIDI | Scènes CC21–30 ; boutons physiques CC49–53, appui 127 puis relâchement 0. |

Sources : [manuel 5.2, pp.11–14](https://cdn.inmusicbrands.com/Software/SGEE/52/HeadRush%20Core%20-%20User%20Guide%20-%20v5.2.0.pdf#page=11),
[p.24](https://cdn.inmusicbrands.com/Software/SGEE/52/HeadRush%20Core%20-%20User%20Guide%20-%20v5.2.0.pdf#page=24),
[pp.29–33](https://cdn.inmusicbrands.com/Software/SGEE/52/HeadRush%20Core%20-%20User%20Guide%20-%20v5.2.0.pdf#page=29),
[p.63](https://cdn.inmusicbrands.com/Software/SGEE/52/HeadRush%20Core%20-%20User%20Guide%20-%20v5.2.0.pdf#page=63),
[pp.71–72](https://cdn.inmusicbrands.com/Software/SGEE/52/HeadRush%20Core%20-%20User%20Guide%20-%20v5.2.0.pdf#page=71).

**Limites de preuve.** Deux états par switch ne prouvent pas vingt scènes
indépendamment adressables. Une queue préservée lors d'un bypass ne prouve rien
pour un changement de preset ou de rig.

**Mise à jour du 21 octobre 2026 — manuel v5.2.0 lu page par page.**
La [fiche de faits](headrush_manual_5_2.md) remplace trois de ces inconnues par
du texte constructeur daté, et en laisse les autres entières :

| Point | État après lecture |
|---|---|
| Portée du Doubling avec plusieurs blocs | **Documenté**, p. 12 : `Doubling: A <Switch> B` pour un bloc doublé ; `Both: A-B-C-D` pour deux blocs sur voies scindées, en round-robin |
| Second état d'une assignation | **Fonction officielle**, p. 33 (« + » à côté de `Switch State 1`), avec sa propre couleur de LED — mais son initialisation par l'API reste inconnue |
| Scène momentanée | **Tranché autrement**, p. 32 : les trois réglages sont `Latch`, `Momnt` et `Scene` ; `Momnt` vise un paramètre, pas une scène, et désactive la fonction de maintien du bouton |
| Rappel direct de l'état 2, mémoire de l'alternance | **Toujours inconnus** : le manuel décrit l'écran tactile, pas l'API |
| Queues et NAM | **Durci**, p. 24 : les queues sont indisponibles au changement de rig dès qu'un bloc NAM, de quelque type, est présent ; le constructeur recommande lui-même le Switch Doubling pour les conserver entre deux captures |

Le [playbook utilisateur](https://app.notion.com/p/HeadRush-Core-Playbook-son-monitoring-rigs-3ccd399a325b815fb32ad25d7b117140)
sert de contexte d'usage. Le manuel versionné prime sur les formulations
génériques de la FAQ en cas de contradiction, notamment sur les queues NAM.

## 3. Ce que prépare un musicien

Les pratiques suivantes sont des modèles fonctionnels proposés pour FretWise,
pas une reconstitution certifiée des réglages d'un artiste.

### 3.1 Préparer des sons par passage

Le musicien identifie les **contrastes nécessaires** : couplet clair, refrain
plus dense, solo qui ressort, pont atmosphérique. Il prépare les modules utiles
dans une même chaîne, puis les combinaisons permettant ces contrastes. Un
retour au deuxième couplet réutilise souvent le son du premier. Un nouveau
repère dans la partition n'impose donc pas une nouvelle scène.

Une scène peut coordonner plusieurs bypass et rappeler des presets de blocs.
Par exemple, un preset d'ampli différent permet une variation de gain sans
remplacer toute la chaîne.
[FAQ officielle Core, « Scenes » et « Block presets »](https://support.headrushfx.com/en/support/solutions/articles/69000844379-headrush-core-frequently-asked-questions).

FretWise doit commencer par l'intention : « plus incisif », « moins saturé »,
« plus large », « solo audible ». Il choisira ensuite, selon les capacités
qualifiées, entre bypass, preset, capture alternative ou autre architecture.
Il ne doit pas transformer chaque adjectif en ajout de module.

### 3.2 Jouer comme avec un pedalboard

Le musicien garde un son de base et dose son interprétation : drive pour une
phrase, chorus pour un arpège, délai sur la fin d'une note. Une commande groupée
évite plusieurs appuis simultanés : un bouton « Solo » peut activer un correcteur
de niveau et un délai, pendant que les autres effets restent disponibles.

Un **groupe** désigne ici une intention de commande coordonnée. Ce n'est ni un
groupe de routage audio ni un objet `Group` dont l'API HeadRush serait déjà
connue. La traduction candidate est une scène ciblée à deux états ; elle dépend
de la qualification des alternances et interactions.

### 3.3 Distinguer saturation, niveau et expression

Augmenter le signal avant l'ampli peut modifier sa saturation ; agir sur le
volume après le traitement peut surtout modifier le niveau final. HeadRush
documente cette différence et l'utilisation de scènes pour les niveaux de solo.
[Article constructeur sur le placement du volume](https://support.headrushfx.com/en/support/solutions/articles/69000856590-headrush-fx-faq-where-should-the-volume-pedal-go-).

Exigence proposée : séparer `gain_character` et `level_role`. Un « solo plus
fort » ne doit pas être automatiquement traduit par « plus de gain ». L'écart
de niveau se règle à l'écoute avec la guitare et le monitoring de destination ;
aucune valeur universelle en dB n'est imposée.

Une commande momentanée convient à un accent bref. Une pédale d'expression
convient à une évolution continue : wah, volume ou mélange. Ces gestes restent
distincts d'un changement de passage. L'expression continue pourra constituer
une extension ultérieure ; ne pas la simuler par des scènes arbitraires.

## 4. Vocabulaire du futur contrat

| Objet FretWise proposé | Sens |
|---|---|
| `passage` | Portion musicale identifiée dans une version de partition : mesures, occurrence de reprise, rôle. |
| `sound_state` | Résultat sonore souhaité, indépendant des boutons disponibles. |
| `block_instance` | Une instance identifiée, distincte de son type de modèle et de sa position. |
| `block_preset` | Réglages nommés d'un bloc, avec référence et identité vérifiables. |
| `scene` | Ensemble de valeurs cibles et de conservations volontaires. |
| `control_group` | Ensemble de contrôles actionnés pour une même fonction musicale. |
| `gesture` | Appui, relâchement, maintien, alternance ou rappel direct. |
| `assignment` | Association d'un geste avec une commande, dans un profil matériel. |
| `performance_layout` | Répartition physique, banques, utilitaires réservés et accès de secours. |

Ne pas confondre banque de footswitches A/B, état 1/2 d'une scène, Doubling A/B,
Path A/B et couches d'expression. Ces dimensions sont distinctes ; leur
indépendance effective et leurs interactions doivent être qualifiées.

## 5. Règles de comportement à implémenter

### PERF-01 — État initial complet

Le rig doit avoir un état initial défini : scène, bypass, presets requis,
sélections de chemin/capture et page de commandes attendue. Si une information
n'est pas persistable sur l'appareil, la fiche de préparation doit indiquer
le geste d'initialisation. Aucun état implicite hérité du rig de travail.

### PERF-02 — Rappel prévisible des passages

Pour une scène de passage, chaque contrôle dont elle est propriétaire reçoit
une valeur explicite. Revenir au couplet depuis le solo doit retirer tous les
éléments réservés au solo, y compris un preset plus fort.

`No Change` conserve l'état présent ; `No Preset` ne restaure pas un preset de
base. Ces options doivent représenter une conservation voulue.
[Tutoriel constructeur des scènes doubles](https://support.headrushfx.com/en/support/solutions/articles/69000828931-headrush-fx-2-5-creating-and-editing-dual-scenes).

Le rappel répété d'un passage doit être idempotent sur les contrôles qu'il
possède. Si le mécanisme natif alterne au lieu de rappeler, il ne peut servir
de rappel direct sans adaptation qualifiée. Le compilateur doit refuser une
promesse impossible, même si le JSON paraît cohérent.

### PERF-03 — Propriété des contrôles

La propriété porte sur un **contrôle**, pas nécessairement un bloc entier :
bypass, preset, sélection ou paramètre. Elle peut être confiée aux scènes ou au
jeu manuel. Le récapitulatif doit répondre à : « Ce geste restera-t-il actif au
prochain refrain ? »

Deux politiques proposées :

- **Retour au son du passage** : le rappel reprend tous les contrôles concernés.
- **Effet libre conservé** : les scènes laissent explicitement ces contrôles au musicien.

Le MVP doit refuser les propriétaires concurrents. Une extension pourra accepter
un chevauchement si sa priorité et son comportement natif ont été démontrés.
Calculer les conflits sur les paramètres réellement affectés : un rappel de
preset peut écraser plusieurs réglages supposés manuels. Des noms de contrôles
distincts ne prouvent pas leur disjonction. Si la portée d'un preset ou d'un
sélecteur est inconnue, refuser le chevauchement.

### PERF-04 — Groupes à états explicites

Un groupe « Solo » possède par exemple un état actif `{boost:on, delay:on}` et
un état inactif `{boost:off, delay:off}`. Les autres contrôles sont conservés.
L'état inactif n'est pas une restauration automatique de tout le rig précédent.

Si un autre son exige déjà le délai actif, cette définition devient inadaptée :
revoir la propriété, séparer les instances ou employer une scène de passage.
Deux commandes disjointes doivent conserver leur effet mutuel ; le simulateur
doit le vérifier dans les deux ordres.

### PERF-05 — Momentané et maintien

Ne pas assimiler appui long, deuxième état et commande momentanée. Pour le MVP,
autoriser seulement les gestes natifs qualifiés. En particulier, ne pas générer
un groupe momentané avec retour automatique au son antérieur sans preuve de sa
prise en charge. Une fonction nécessitant FretWise en ligne doit être annoncée
comme dépendante d'un contrôleur externe, jamais comme rig autonome.

### PERF-06 — Accessibilité physique

Les changements fréquents doivent demander un seul geste quand le profil le
permet. Compter aussi les gestes de changement de banque, l'accès accordeur/tap,
les fonctions réservées et le mode de déclenchement. Ne jamais convertir
automatiquement l'index logique `1..10` en numéro de bouton physique.

Afficher les libellés lisibles au pied. Couleurs et numéros complètent le texte,
sans devenir les seuls indices. La solution doit permettre une reprise au
refrain ou au solo pendant une répétition, hors de l'ordre du morceau.
Le profil distingue réglages du rig, réglages globaux et états transitoires.
Un rig ne doit pas modifier implicitement le mode de déclenchement global ou
les utilitaires de tous les autres rigs. Exposer ces éléments comme prérequis
ou comme changements séparés dans l'aperçu.

### PERF-07 — Toutes les variantes résident dans le budget

Évaluer ensemble emplacements, instances autorisées, fichiers, captures NAM,
qualité de calcul, routage et DSP observé. Un effet bypassé reste une ressource
à compter. Ne pas garantir une économie DSP par bypass sans mesure.

L'absence d'une capture/IR doit produire une dépendance manquante, pas un nom
inventé. Déterminer si la capture inclut déjà la réponse d'un baffle avant de
proposer un Cab/IR supplémentaire. Pour les variantes NAM, qualifier la portée
du sélecteur A/B avant de promettre une commutation indépendante de deux blocs.

### PERF-08 — Intégrité sonore des transitions

Définir la cible pour chaque transition : niveau relatif, fin de délai,
réverbération, silence éventuel acceptable et délai de déclenchement attendu.
Mesurer ensuite sur le matériel. Un indicateur `Tails` ou une relecture correcte
ne démontre pas l'absence de coupure, de clic ou de saut de volume.

## 6. Trois exemples de conception

Exemples pédagogiques originaux. Modèles, réglages et disposition définitive
doivent être résolus avec les capacités réellement disponibles.

### A. Morceau avec couplet, refrain et solo

Chaîne candidate : drive → ampli → cab/IR → EQ de solo → délai → réverbération.
L'ampli dispose de presets `Base` et `Dense` si leur gestion est qualifiée.

| Contrôle | Couplet | Refrain | Solo |
|---|---|---|---|
| Drive | OFF | ON | ON |
| Preset ampli | Base | Dense | Dense |
| EQ de solo | OFF | OFF | ON |
| Délai | OFF | OFF | ON |
| Réverbération | ON | ON | ON |

Ampli et cab/IR restent actifs. Le second couplet réutilise la première scène.
Au retour du solo, le couplet restaure explicitement `Base` et enlève EQ/délai.
Un pont identique au couplet référence la même scène ; un pont réellement
différent en ajoute une seulement si elle est jouable avec le layout retenu.

Disposition souhaitée : trois commandes directes Couplet/Refrain/Solo, un effet
libre facultatif, une commande utilitaire. Ce n'est pas une affectation native
déjà vérifiée : le profil doit confirmer les cinq accès et les gestes réservés.

### B. Rig classique de blues/rock

| Commande proposée | Intention | Contrat |
|---|---|---|
| Drive | Épaissir certaines phrases | Un bloc, bascule persistante. |
| Solo | Ajouter présence et espace | Groupe EQ de solo + délai, deux états explicites. |
| Chorus | Colorer les arpèges | Bloc indépendant du groupe Solo. |
| Accent | Effet ponctuel choisi par le musicien | Bloc dédié momentané, inactif au départ. |
| Utilitaire | Tap ou autre besoin prioritaire | Affectation retenue seulement si qualifiée. |

La chaîne de base reste stable. Le groupe Solo n'éteint pas le Drive ou le
Chorus à sa désactivation. Son alternance doit rester fiable après les autres
gestes ; à défaut, proposer des rappels Solo ON/OFF séparés ou une programmation
manuelle documentée, avec leur coût en boutons.

### C. Même morceau, captures NAM différentes

Intention : capture claire au couplet, capture saturée au refrain ; solo obtenu
avec la capture saturée et une variation de niveau/espace. Première architecture
candidate : un bloc NAM en Switch Doubling, deux captures A2 Full, sous réserve
de leurs fichiers, calibrations et compatibilité de chaîne.

Ne pas choisir automatiquement quatre captures : comparer l'intérêt musical,
le compromis Lite, la disponibilité des commandes et la charge. Ne pas remplacer
une bascule interne par un changement de rig sans exposer l'effet sur les queues.
L'architecture définitive dépend aussi du caractère « ampli seul » ou « chaîne
complète » de chaque capture. Ce scénario est un second jalon, pas un préalable
à des scènes utiles avec les modules déjà supportés.

## 7. Parcours utilisateur proposé

1. Choisir morceau, piste et version jouée ; ou partir d'un rig classique.
2. Choisir Passages, Pédales/groupes ou Mixte ; préciser guitare et sortie utilisée.
3. Réviser les contrastes proposés. Distinguer source documentée, déduction de
   la partition et suggestion musicale. Ne pas inventer une configuration d'artiste.
4. Voir la chaîne et une matrice « scène × contrôles », avec les effets conservés.
5. Voir les boutons, banques, appuis et retours. Déplacer ou simplifier les commandes.
6. Simuler les transitions, y compris retour arrière et intervention manuelle.
7. Consulter les dépendances et limites, puis préparer un aperçu d'envoi complet.
8. Après application autorisée : relire, sauvegarder, recharger et répéter au pied.

Le résultat comprend une fiche lisible : sons, boutons, geste d'initialisation,
retour après solo, effets libres, réservations et capacités non vérifiées.
La partition peut afficher les changements à préparer. Le déclenchement
automatique synchronisé à la lecture est hors MVP ; aucun minuteur serveur ne
doit être nécessaire au fonctionnement du rig livré.

## 8. Contrats de données proposés

Conserver quatre niveaux, avec des versions distinctes :

```text
Sources musicales + choix du joueur + profil matériel
             ↓
performance.intent.v1      intention, passages, sons et gestes souhaités
             ↓
performance.binding.v1     instances, presets, scènes, assignations résolues
             ↓
performance.plan.v1        mutations, dépendances, avant/après, vérifications
             ↓
performance.observed.v1    relecture, persistance et qualification musicale
```

Ces noms sont proposés. Ils ne sont pas des extensions déjà acceptées par le
binding actuel. Le futur validateur doit refuser tout champ inconnu ou non
supporté, à chaque niveau, avec un chemin et une raison compréhensibles.

| Domaine | Champs nécessaires au futur schéma |
|---|---|
| Provenance | Sources, version de partition, auteur des choix, faits/hypothèses, date. |
| Passages | ID stable, piste, mesures, occurrence de reprise, état sonore référencé. |
| Ressources | Instances stables, chaîne, modèles résolus, presets et fichiers identifiés. |
| Scènes | Actions par contrôle, propriétaires, conservations explicites, état initial. |
| Groupes | Membres, état actif/inactif, gestes permis, conflits éventuels. |
| Boutons | Profil de mode, banque, position physique, index natif résolu, libellé, fonction. |
| Capacités | Valeur supporté/refusé/inconnu, source et date de qualification. |
| Transitions | État départ/arrivée, gestes, résultat attendu, niveau et continuité à vérifier. |
| Plan | Écritures et dépendances exactes, assertions, empreinte couvrant toute la performance. |
| Résultat | État relu, preuve de persistance, essais au pied/audio, inconnues restantes. |

**Concurrence et dépendances partagées.** L'empreinte du plan doit être complétée
par des préconditions sur l'état natif pertinent : rig chargé, chaîne,
assignations, valeurs touchées et presets référencés. Revalider avant le
chargement puis avant les premières écritures, en conservant les verrous
existants. Une modification tactile après l'aperçu impose une nouvelle lecture
et une nouvelle revue ; aucun écrasement silencieux.
L'application future conserve les protections existantes : droits requis,
autorisation d'écriture, confirmation liée au plan, vérification des dialogues
ouverts et périmètre des rigs FretWise. L'ajout de scènes n'autorise aucune
commande MIDI sortante ni commande d'ampli externe implicite.

Les presets de blocs peuvent être partagés entre rigs. Réutiliser seulement un
contenu identique et identifié ; sinon créer un nom isolé. Ne pas remplacer un
preset employé ailleurs. Journaliser les créations et leurs références pour
qu'une reprise après échec n'efface pas une ressource devenue partagée.

### Exemple minimal d'intention, sans modèle matériel inventé

Extrait pédagogique JSON ; il ne constitue pas le schéma complet ni un fichier
importable aujourd'hui. Les identifiants de blocs ci-dessous désignent des rôles
à résoudre. Les six blocs sont de futures instances distinctes.

```json
{
  "schema": "performance.intent.v1",
  "mode": "passages",
  "initial_scene": "verse",
  "blocks": [
    {"id": "drive", "role": "rhythm_drive"},
    {"id": "amp", "role": "amplifier"},
    {"id": "cab", "role": "speaker"},
    {"id": "solo_eq", "role": "solo_level"},
    {"id": "delay", "role": "solo_space"},
    {"id": "reverb", "role": "room"}
  ],
  "chain": ["drive", "amp", "cab", "solo_eq", "delay", "reverb"],
  "scenes": [
    {"id": "verse", "enabled": {"drive": false, "amp": true, "cab": true,
      "solo_eq": false, "delay": false, "reverb": true}},
    {"id": "chorus", "enabled": {"drive": true, "amp": true, "cab": true,
      "solo_eq": false, "delay": false, "reverb": true}},
    {"id": "solo", "enabled": {"drive": true, "amp": true, "cab": true,
      "solo_eq": true, "delay": true, "reverb": true}}
  ],
  "passages": [
    {"id": "verse_1", "scene": "verse"},
    {"id": "chorus_1", "scene": "chorus"},
    {"id": "solo_1", "scene": "solo"},
    {"id": "verse_2", "scene": "verse"}
  ],
  "control_policy": {"scene_owned": "all_enabled_controls", "manual_owned": []},
  "layout_goal": {"recall": "direct", "maximum_primary_gestures": 1},
  "qualification": "proposal"
}
```

Les coordonnées musicales sont volontairement absentes sans partition source.
Dans cet extrait, seuls les bypass varient : les réglages de base sont à résoudre
et vérifier, identiques entre scènes. L'exemple A, qui change aussi le preset
d'ampli, nécessite en plus des références de presets explicites et résolues.

## 9. Écart avec FretWise aujourd'hui

Audit du checkout `1fb75123` du 13 octobre 2026 ; les chemins ci-dessous servent
de preuves de code, indépendamment de la documentation de conception historique.

| Élément | État constaté | Travail nécessaire |
|---|---|---|
| Génération/import | Validation du binding de chaîne et paramètres. Des champs supplémentaires tels que `scenes` sont conservés mais ignorés par le plan, sans avertissement. | Fermer ce faux succès avant d'enrichir le prompt. |
| Plan | Chaîne, paramètres et Program Change ; pas de plan Hardware Assign. | Ajouter les opérations de performance typées. |
| Écriture | `/Evil/Engine/FootSwitch` exclu des racines autorisées. | Qualifier un contrat d'écriture et sa relecture, pas seulement ajouter une racine. |
| Sauvegarde d'état | Capture/diff FootSwitch disponibles. | En faire une preuve avant/après et de persistance. |
| Instances | Placement actuel contraint, dont ampli au slot 6 ; NAM2 figure dans ModuleTypes mais manque de BlockSchema dans le catalogue courant, donc est refusé à l'import. | Identités distinctes, placement et capacités contextuelles. |
| Assets | Inventaire/chargement NAM et IR absents du binding actuel. | Résolution des dépendances avant compilation. |
| Compatibilité | Catalogue/produit/modules et paramètres Patch utilisés sont vérifiés. | Étendre la qualification aux scènes, presets et assignations utilisés. |

Références : [prompt.py](../src/fretwise/devices/headrush_core/prompt.py),
[plan.py](../src/fretwise/devices/headrush_core/plan.py),
[pusher.py](../src/fretwise/devices/headrush_core/pusher.py),
[snapshot.py](../src/fretwise/devices/headrush_core/snapshot.py),
[chain.py](../src/fretwise/devices/headrush_core/chain.py),
[prompt_catalog.py](../src/fretwise/devices/headrush_core/prompt_catalog.py),
[compatibility.py](../src/fretwise/devices/headrush_core/compatibility.py).

Expérience QA hors ligne : ajouter `scenes`, `hardwareAssign`, `passages` et un
champ de slot à un binding valide ne modifie pas le jeton du plan. Le futur
contrat doit garantir : **chaque intention acceptée produit un effet prévu et
vérifiable, ou un refus explicite**.

Les snapshots historiques exposent dix assignations et des propriétés
`SceneS_N_Mode`, `SceneSSlotNPreset` et variantes `State2`. Ils guident la
recherche, sans prouver les enums, banques ou écritures du firmware courant.
Les futurs `scenes.py` et `rig_builder.py` décrits dans l'ancien document ne sont
pas des composants implémentés.

## 10. Plan d'implémentation recommandé

| Jalon | Livrable | Condition de sortie |
|---|---|---|
| P0 — Contrat strict | Rejet des fonctions de performance non supportées par l'import actuel. | Aucun succès silencieux ; bindings existants valides préservés. |
| P1 — Qualification | Métadonnées, fixtures et profil mode/banque/boutons/scènes/presets, avec portée rig/globale/transitoire. | Chaque capacité est établie, refusée ou inconnue ; aucune enum supposée. |
| P2 — MVP hors ligne | Schéma versionné, compilation de scènes de bypass, simulation et aperçu ; transport factice et pannes. | Chaque passage et commande a un résultat vérifiable ; tests des séquences et échecs. |
| P3 — Application | Écriture bornée d'un rig de test, sauvegarde/rechargement, vérification. | Scènes et boutons persistés, essais physiques réussis. |
| P4 — Jeu mixte | Groupes à deux états, presets identifiés sans écrasement partagé, politiques de conservation. | Alternances, retours, conflits et reprise des créations qualifiés. |
| P5 — Multi-NAM | Instances, assets, Doubling, budgets Full/Lite et audio. | Toutes dépendances résolues ; mesure réelle de charge et transitions. |

P2/P3 commencent avec des blocs déjà supportés. P5 ne doit pas retarder les
scènes utiles sans NAM. Le schéma et le simulateur peuvent préparer les groupes
avant P4, mais l'interface ne doit pas les annoncer comme envoyables avant leur
qualification.

L'IA propose les intentions musicales. Le code déterministe résout IDs, slots,
presets, propriétés natives et dépendances. Les textes de sources ou réponses IA
ne deviennent jamais des instructions de transport exécutables.

## 11. Harness de validation proposé

Exécuter les niveaux dans l'ordre, en conservant leurs preuves séparées :
validation de schéma → simulation → transport factice/pannes → relecture réelle
→ sauvegarde/rechargement → essai au pied/audio. Les étapes matérielles requièrent
un rig de test identifié et une autorisation de modification distincte de l'étude.

| Test | Séquence ou entrée | Résultat attendu |
|---|---|---|
| H01 — Champs ignorés | Ajouter scène, assignation ou option inconnue. | Fonction compilée explicitement ou rejet localisé ; jamais ignorée. |
| H02 — Résidu solo | Couplet → Solo → Couplet. | État du couplet retrouvé sur tous ses contrôles. |
| H03 — Répétition libre | Solo directement ; Refrain → Couplet ; Couplet → Couplet. | Résultats déterministes, indépendants de l'ordre du morceau. |
| H04 — Effet libre | Chorus manuel → scènes successives. | Conservation ou remise à zéro conforme à la politique annoncée. |
| H05 — Groupes | Solo ON → autre commande → Solo OFF. | Membres seuls modifiés ; alternance native vérifiée. |
| H06 — Chevauchement | Deux propriétaires pour le même contrôle. | Refus MVP ; future priorité explicite et testée. |
| H07 — Maintien | Press → changement de scène → release ; release absent. | Conflit refusé ou comportement qualifié ; pas de restauration inventée. |
| H08 — Adressage | Déplacer une instance, changer banque/mode. | Références résolues de nouveau ; pas de confusion bouton/slot/scène. |
| H09 — Presets/assets | Fichier absent, preset renommé, collision de noms. | Refus avant écriture ; dépendance exacte identifiée. |
| H10 — Consentement | Modifier une scène ou assignation après aperçu. | Jeton invalidé ; aucune application d'un plan différent. |
| H11 — Panne partielle | Interrompre après chaque mutation, réponse perdue. | Résultat incertain déclaré, relecture avant reprise ; pas de rejeu aveugle. |
| H12 — Persistance | Sauver → charger autre rig → recharger ; redémarrage contrôlé si autorisé. | État enregistré et procédure initiale conformes. |
| H13 — Ressources | Full/Lite, plusieurs instances, stéréo, fichiers réels. | Refus ou configuration qualifiée ; aucune capacité déduite du seul nom du firmware. |
| H14 — Audio | Bypass, preset, scène, Doubling et changement de rig séparés. | Niveau, clics, latence et queues mesurés par type de transition. |
| H15 — Autonomie | FretWise déconnecté après préparation. | Commandes livrées utilisables sur le HeadRush seul. |
| H16 — Jeu humain | Passage rapide, erreur d'appui, retour au refrain. | Nombre de gestes réel conforme ; repères lisibles ; reprise possible. |
| H17 — Dérive matérielle | Modification tactile des assignations/réglages après aperçu, avant chargement ou écriture. | Précondition en échec ; nouvelle lecture et revue avant mutation. |
| H18 — Portée des presets | Preset ampli modifiant un gain manuel ; preset partagé par un autre rig. | Conflit détecté ; aucun contrôle ni preset partagé écrasé implicitement. |

Une mention « prêt à jouer » exige les preuves pertinentes H12–H16. « Schéma
valide », « plan applicable », « état relu » et « audio vérifié » doivent rester
quatre résultats distincts dans le compte rendu.

## 12. Prompt de lancement réutilisable

Le texte suivant est destiné à une future demande d'implémentation. Il ne
déclenche aucune modification matérielle ni aucun déploiement dans cette étude.

> Implémente P0 puis P1/P2 de `docs/headrush_performance_rigs_spec.md` dans
> FretWise. Lis les instructions du dépôt et les configurations Pixi/Git ;
> préserve les changements étrangers. Coordonne développement, métier HeadRush,
> QA/sécurité et intégration. Commence par reproduire les champs de performance
> aujourd'hui acceptés mais ignorés, puis ferme ce faux succès sans casser les
> bindings existants. Crée un contrat versionné séparant passages, instances,
> scènes, groupes et assignations. Toute capacité inconnue doit rester inconnue.
> Construis un simulateur déterministe et un aperçu qui couvre toutes les
> commandes ; intègre H01–H11, H17 et H18 avec fixtures et transport factice,
> sans écrire sur le HeadRush. Ne change pas M5. Ne régénère pas tout le catalogue à cause du seul
> numéro de firmware. Livrables : schéma, code, tests Pixi exécutés, documentation,
> commit Git et rapport des capacités réellement couvertes. Présente ensuite
> le rig de test et le protocole matériel P3/H11–H18 nécessaires à la qualification
> matérielle ; son exécution et le déploiement seront des actions séparées.

## 13. Points de documentation historique à ne plus généraliser

- « NAM non doublable » et « un seul NAM » décrivent l'ancien contexte, pas A2/5.2.
- « Aucun morceau ne nécessite plus de cinq scènes » résultait d'un classement
  dans cinq catégories ; ce n'est pas une limite musicale démontrée.
- « No Change partout » peut conserver une intervention voulue ou un résidu de
  solo. La propriété des contrôles doit trancher explicitement.
- Les observations de queues sans NAM ne qualifient ni NAM ni tous les presets.
- Une table de modules compatible ne qualifie pas Hardware Assign, les assets
  NAM ou la génération de plusieurs instances par FretWise.

Les observations 5.1 de [headrush_core.md](headrush_core.md) restent utiles comme
historique. Pour la conception de performances 5.2, employer les faits versionnés,
les exigences et les inconnues de la présente spécification.
