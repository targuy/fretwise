# RigStudio 0.4 — variantes visibles et éditables

## Périmètre et références

Cette version met en œuvre la demande produit de distinguer conception musicale,
adaptations par appareil et export du document effectivement ouvert. Elle prolonge
la séparation des modèles, des adaptateurs et de l'interface décrite dans
[`docs/fretwise_architecture.md`](../../docs/fretwise_architecture.md), les exigences
de provenance de [`docs/fretwise_conception_donnees.md`](../../docs/fretwise_conception_donnees.md)
et l'intégration incrémentale de [`docs/fretwise_plan_projet.md`](../../docs/fretwise_plan_projet.md).
Le périmètre musical précis de RigStudio provient de la demande utilisateur ; les
modules d'optimisation des doigtés de FretWise ne sont pas modifiés.

Cette note décrit les contrats logiciels. Les rapports de tests, la campagne IA
Back in Black et les contrôles matériels constituent des preuves distinctes.

## Documents et filiation

`Rig` reste le document éditable sauvegardé en SQLite. Une conception de référence
contient équipements physiques, rôles, réglages et intention musicale. Elle est
indépendante de l'inventaire NAM/IR et des appareils détenus.

Une adaptation est un autre `Rig`, avec une nouvelle identité et une filiation :

| Champ | Fonction |
| --- | --- |
| `sourceRigId`, `sourceName`, `sourceRevision` | Identifient la conception utilisée lors de l'adaptation. |
| `target` | `headrush`, `valeton` ou `tone3000`. |
| `adaptedAt` | Date de création de cette adaptation. |
| `variant` | `internal`, `nam` ou `source`. |
| `preferred` | Préférence pour la famille conception/appareil. |

Les nouveaux champs sont optionnels pour relire les bibliothèques antérieures.
Une adaptation ancienne ne reçoit pas artificiellement une classification issue
d'une génération qui n'a pas eu lieu. Les modifications d'une adaptation ne sont
pas propagées à la conception ni aux variantes voisines.

`Store.saveRig` vérifie la révision ouverte avant publication. Changer de version
préférée modifie atomiquement les membres concernés de la même famille
`sourceRigId + target`, en incrémentant leurs révisions. Une sauvegarde ultérieure
depuis un éditeur périmé est refusée. La préférence n'est pas un réglage musical et
ne change pas l'empreinte de la génération.

## Génération des variantes

`client.generateVariants(description, kind, rig, target)` retourne :

```ts
{ rigs: Rig[]; unavailable: { variant: AdaptationVariant; error: string }[] }
```

Le point d'entrée principal transmet chaque résultat validé à `Store.saveRig`.
Chaque succès est donc indépendant et déjà enregistré. Une variante impossible
reste une erreur explicite ; aucun rig vide n'est créé à sa place. Le succès de
l'autre variante est conservé.

Pour HeadRush et GP-150, le moteur prépare successivement :

1. `internal` : catalogue natif sans lecteur NAM/IR, sans fichier ni priorité aux
   captures dans le contexte. Au moins un bloc doit être actif.
2. `nam` : ressources installées, rôle musical connu et autorisées pour les
   nouvelles sélections IA. Une capture NAM ampli ou ampli+baffle active est
   obligatoire. Une incompatibilité musicale peut être explicitement déclarée
   par le fournisseur.

Les deux demandes partent de la même conception. La seconde ne transforme pas la
réponse de la première. Les contraintes sont contrôlées après génération et à
l'export natif, ainsi que dans l'éditeur. Le choix manuel d'une capture installée
reste possible quand elle est écartée des recherches IA : la préférence IA et
la validité d'un fichier déjà choisi sont deux notions distinctes.

Pour TONE3000, seule la variante `source` est produite. Les captures embarquées,
identités, ordre des blocs et routage viennent du `.t3kpreset` associé. Les états
et réglages qualifiés peuvent changer ; le moteur refuse les transformations de
topologie ou de capture non prises en charge par le codec.

## Valeurs natives et sources GP-150

La banque installée de PRST et les donneurs personnels fournissent les modèles
qualifiés. Le modèle automatique est ajouté par `withAutomaticValetonSource`
uniquement lorsqu'aucune source personnelle n'est associée. Cette opération
préserve identité, révision, blocs et intention du document d'entrée.

La génération GP-150 matérialise les paramètres omis par l'IA avec
`hydrateValetonRig` : composition du PRST avec les vrais donneurs, décodage des
réglages qualifiés, puis ajout de ces valeurs au document éditable. Il ne s'agit
pas des valeurs par défaut d'un catalogue général. Le fichier source immuable,
les identités des blocs et les associations NAM/IR restent conservés.

La trace distingue les clés de réglages héritées de la proposition du
fournisseur. Les anciens documents restent lisibles sans réécriture automatique
de leur trace historique ; le helper permet une matérialisation contrôlée.

Le slot de preset GP-150 (0 à 199) est renseigné explicitement à l'export. Il est
distinct du slot NAM/IR (1 à 20). Une capture ampli+baffle exclut un deuxième
cabinet/IR actif ; une capture ampli seule permet une étape de cabinet adaptée.

## Édition et comparaison

L'éditeur affiche le type de document, la cible et la variante. Les cartes de
comparaison montrent les modèles natifs, les captures et leurs emplacements,
l'état actif/bypass et les réglages. Plusieurs générations d'une variante sont
conservées et peuvent être rouvertes ; la préférence n'efface pas les autres.

La chaîne graphique affiche le modèle effectif séparément du surnom libre du
bloc. Les paramètres conditionnels et requis suivent le catalogue du modèle.
Ajout, remplacement, suppression, déplacement, bypass, duplication et
annuler/rétablir modifient le document ouvert. Les contraintes de cible, de
module GP-150 unique et de capacité sont exposées par l'interface ; les contrôles
de compilation restent l'autorité finale.

L'historique d'édition en mémoire est borné et ne diminue jamais la révision
SQLite. Les possibilités TONE3000 suivent son codec : les opérations nécessitant
une nouvelle chaîne sont renvoyées au preset source du plugin.

## Traces et exports

Une trace IA conserve la requête, le contexte réellement proposé, la réponse,
les validations, les choix et alternatives, les sources et la variante. Le
contrôle de concordance détecte les modifications musicales postérieures. Les
réglages hérités du PRST sont répertoriés séparément dans la trace et la revue.

L'export utilise le document ouvert et ses réglages, y compris les modifications
non encore sauvegardées. Le nom exporté est distinct du titre de bibliothèque.
Sur HeadRush, les noms par défaut portent `#RS`, puis un titre court et le suffixe
`INT` ou `NAM`, afin que les deux variantes ne convergent pas automatiquement
vers le même nom après suppression d'un sous-titre. Une saisie explicite de nom
reste prioritaire ; la limite produit est de 32 caractères.

L'aperçu HeadRush est lié au contenu du rig, aux ressources, à la connexion et
au nom d'export. Changer un de ces éléments exige un nouvel aperçu. Le transfert
consomme un jeton à usage unique, vérifie l'état du Core puis contrôle les
relectures et la sauvegarde.

Le journal d'export est constitué d'enregistrements locaux immuables : identité
et révision du rig, empreinte de contenu, variante, destination, nom physique,
slot de preset éventuel, chaîne et paramètres, identité des captures et
empreinte du fichier. Les changements ultérieurs de bibliothèque n'altèrent pas
ces entrées. Une erreur de journalisation après création d'un fichier est
signalée séparément pour ne pas inviter à répéter un transfert réussi.

## Limites explicites

- Les captures sont sélectionnées sur leurs métadonnées et leur installation
  déclarée/observée, sans analyse automatique de leurs poids ni comparaison audio.
- La comparaison des variantes est visuelle et documentaire ; elle ne prouve
  aucune équivalence acoustique et ne constitue pas une écoute A/B.
- Le GP-150 produit un PRST contrôlé hors ligne. Import Valeton Suite et écoute
  restent des étapes distinctes ; aucun transfert USB direct n'est ajouté.
- Le fichier HeadRush est une recette validée par le moteur embarqué. La présence
  effective des fichiers est contrôlée à l'aperçu connecté.
- TONE3000 conserve les captures et la structure qualifiées du preset source.
- Les valeurs opaques ou non qualifiées ne deviennent pas éditables par simple
  affichage. Elles restent conservées dans la source.
