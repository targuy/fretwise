# Dossier musical HeadRush — jalon 2

Implémenté localement le 14 octobre 2026. Référence :
[architecture de recherche](headrush_rig_research_architecture.md), dossier musical,
preuves par affirmation et cas RESEARCH ; [spécification performance](headrush_performance_rigs_spec.md),
arrangement explicite et H01. Aucune modification de M1/M5 ou écriture appareil.

## Parcours disponible

La page `/headrush-research`, liée depuis FretWise et Studio, reçoit une partition
GP7/8 `.gp` ou GP3/4/5. Première extraction sans piste : inventaire seulement.
Une seconde extraction avec un identifiant source choisit une seule piste et
énumère celles laissées de côté. Version studio/live et rôle sont déclarés par
l'utilisateur ; aucune reconnaissance automatique de l'enregistrement.

La page affiche sections écrites, accordage corde 1 vers N, capo, tempo,
techniques effectivement lues et limites. Le JSON complet conserve aussi les
signatures et programmes MIDI. Ces derniers ne désignent pas un preset HeadRush.
Un lien conserve chaque variante ; téléchargement du dossier et de ses preuves
disponible. L'import de preuves produit une nouvelle variante sans écraser l'ancienne.

La CLI `rtk pixi run fretwise rig-dossier --help` propose le même contrat hors
réseau ; `--evidence fichier.json` associe des preuves existantes. `--output` est
un export explicite et peut remplacer une sortie précédente, jamais la partition
ou le fichier de preuves fourni. La CLI n'utilise pas le cache du serveur.

## Contrats versionnés

| Contrat | Portée |
|---|---|
| `song.context.v1` | Référence, empreinte des octets réellement parsés, version extracteur, pistes et sélection, données extraites, limitations, état de complétude. |
| `research.evidence.v1` | Sources et acquisition déclarée, affirmations, portée, justifications, liens de support/contradiction, provenance des appels fournisseur. |
| `rig.research.dossier.v1` | Contexte et preuves liés à la même référence complète ; `id` SHA-256 du contenu JSON canonique. |

Les objets sont fermés : champ inconnu refusé ; clés JSON dupliquées et nombres
non finis refusés aux frontières texte. `performanceReady` reste toujours faux.
`context_available` signifie contexte renseigné, sans qualification sonore ou matérielle.

GPIF réutilise `GpifAdapter` : IDs source natifs, accordages, capo quand présent,
sections, signatures, automations de tempo explicites et techniques reconnues.
Le défaut du lecteur à 120 BPM n'est pas une observation. Tempo initial absent,
rampe ou signature incomplète sont signalés. Reprises non dépliées, RSE et
alignement sur la référence restent explicitement non extraits/inconnus.

GP3/4/5 conserve inventaire, accordages, sections, signatures et tempo initial.
Notes, techniques, dynamiques et changements `mixTableChange` sont indisponibles
dans cette voie : le lecteur historique dépend d'attributs PyGuitarPro absents.
Cette limite est déclarée ; aucun correctif opportuniste du parser n'est inclus.

## Preuve documentaire

Chaque affirmation possède sa portée : morceau, version, partie, passage. Les
statuts livrés sont `documented`, `inferred`, `to_test`, `unknown`, `contradicted`.
`observed` est refusé tant qu'un contrat d'observation n'est pas livré.

`documented` exige une portée connue correspondant à la référence, un lien
exact, une source déclarée accessible, un localisateur, une justification et
une référence de vérification humaine/outillée. `contradicted` exige une
contradiction de portée cohérente. Une source d'une autre version peut rester
consignée pour triage, sans promouvoir ces statuts sur la version cible.

**Le validateur vérifie ces déclarations et leurs références, pas leur vérité.**
Il ne relit pas le Web et ne certifie pas l'authenticité du vérificateur déclaré.
La page expose portée, source, localisateur et vérification déclarée. Une URL
retournée seule ne permet aucun support qualifié. `originId` commun permet de
regrouper des copies ; origine inconnue ne signifie pas source indépendante.
Aucun score de fidélité sonore ou de corroboration n'est calculé.

`provider_evidence` transforme des métadonnées fournisseur existantes en sources
`returned`, avec auteur, origine et consultation inconnus, et `claims=[]`.
Fournisseur, modèle, recherche Web, opération, date et empreinte du prompt peuvent
être conservés lorsqu'ils sont connus. Ce constructeur ne lance aucun appel.
Le raccordement automatique au flux actuel de génération reste à réaliser :
les dossiers J2 ne lui sont pas envoyés implicitement.

## Stockage, budgets et sécurité

API sous `/api/devices/headrush/research` :

- `POST /context` : fichier binaire, référence et sélection en paramètres ; retourne
  `{dossier, cached}`. Aucun chemin local fourni par le client n'est lu.
- `GET /{id}` : relit et revalide un dossier par empreinte.
- `POST /{id}/evidence` : JSON strict, référence intégralement identique exigée.

Toutes les routes, y compris la page, utilisent la garde administrateur réelle
de FretWise ; Studio utilise sa garde opérateur locale existante. Les réponses
de dossiers portent `Cache-Control: no-store`. Contenu rendu comme texte, jamais
comme HTML. Aucun chargement de source Web à l'import.

Stockage : `<gears_dir>/_devices/headrush-core/research`, ou fallback local
`data/devices/headrush-core/research` ignoré par Git. Les partitions téléversées
ne sont pas conservées ; les informations dérivées le sont. Sauvegarde atomique,
validation avant écriture et relecture, corruption refusée sans repli ni écrasement.
Le cache porte sur SHA du GP, nom, référence, piste et versions des contrats/extracteur.
Une modification d'une dépendance provoque une nouvelle extraction. Les preuves
ne réécrivent pas le cache d'extraction. Pas de relance automatique après échec.

Budgets : GP 16 Mio ; GPIF décompressé 32 Mio ; archive 4 096 entrées ; JSON
2 Mio ; paramètres HTTP 2 048 caractères. Noms Windows réservés, chemins,
ZIP dupliqués/chiffrés et DTD/entités XML refusés. Snapshot stable : SHA et lecteur
portent sur les mêmes octets même si l'original change pendant le traitement.
Ces bornes limitent chaque opération, sans constituer un quota global par compte.

## Suite

Jalon 3 : profil de capacités et quatre inventaires distincts — modèles, presets
de blocs, rigs et assets — sans chargement implicite d'un autre rig. Ensuite
contextualiser la recherche et les candidats avec les preuves et les ressources.
Scènes, contrôles au pied, arrangements multipistes, qualification matérielle et
écoute restent hors J2. Voir [suivi et preuves exécutées](headrush_implementation_status.md).
