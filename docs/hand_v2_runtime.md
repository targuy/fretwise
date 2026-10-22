# Main v2 : intégration de la référence du 14 septembre 2026

Traçabilité : `specifications/notion_hand_replacement_2026-09-14.md`, sections 7–11,
16–19. Depuis le 21 septembre 2026, ce moteur est l'unique vue de main. Le sélecteur
Historique/Nouvelle main et les activations URL/localStorage ont été supprimés.

## Actif livré

La main de la maquette Notion est importée intégralement : mesh WebXR générique
gauche, 25 articulations, deux subdivisions, 18 514 sommets et 37 024 triangles.
La surface et les ombres utilisent le même skinning dual-quaternion ; la recherche
de contact évalue les sommets distaux de cette même surface sur CPU.

`static/models/hand-reference/manifest.json` conserve les hashes des sources,
du GLB et des données runtime. `LICENSE.txt` conserve la licence MIT Amazon.
`source.glb` est l'actif source ; `hand_reference_asset.js` contient les données
runtime extraites, sans appel réseau externe. `scripts/import_reference_hand.cjs`
permet de reproduire cette extraction depuis l'archive fournie par l'utilisateur.
Le script ne fait pas partie du démarrage de l'application.

La conversion de repère reprend la correction de latéralité du prototype.
Les échanges publics emploient des mètres, X vers le chevalet, Y vers l'aigu,
Z vers le dessus de la touche. Le solveur de référence utilise des millimètres,
X vers le chevalet, Y vers le dessus, Z vers l'aigu. Les longueurs d'os restent
constantes. Une cible inaccessible produit un résidu et une pose translucide ;
elle ne déclenche plus le repli à trois angles fixes de la maquette.

La forme de référence du poignet se courbe progressivement sur 22 mm vers un
avant-bras situé sous le manche, avec retour transversal vers celui-ci. Cette
correction visuelle conserve la paume et les contacts résolus des doigts ; elle
ne constitue pas une recommandation ergonomique ni un modèle de bras articulé.

Les faux ongles procéduraux ont été retirés : ils n'étaient pas ancrés à une
géométrie de lit unguéal et rendaient des pastilles visibles aux extrémités. La
main reste rendue avec le mesh de peau de référence jusqu'à disponibilité d'un
actif d'ongles anatomiquement qualifié.

## Transport et cycle de vie

`hand_motion.js` compile HandPerformance 1.0/1.1 en contacts indépendants par doigt,
fenêtres de préparation, événements et trajectoires de racine. Les secondes
nominales proviennent de l'intégration de tous les segments de tempo. La vitesse
ne multiplie que les contraintes motrices pendant compilation : `renderAt()`
reçoit directement les secondes nominales du lecteur parent.

`hand_motion_worker.js` réalise la compilation temporelle dans un Worker module.
`hand_compiler.js` termine le Worker remplacé, ignore les identifiants obsolètes,
gère AbortSignal et délai maximal. Aucun Worker ne calcule le son. Le solveur IK
et le contact DQS restent dans le composant de rendu, avec caches bornés ; il ne
s'agit donc pas encore d'un plan articulaire complet calculé hors rendu.

`hand_v2.js` expose `create(container, {onDiagnostics})`, puis :

- `setPerformance(performance)` : compile et remplace le plan, asynchrone ;
- `clearPerformance()` : annule immédiatement le Worker et efface l'ancienne main ;
- `setPlaybackRate(rate)` : recompile, y compris pendant un premier chargement ;
- `renderAt(nominalScoreSec)` : échantillonne directement, sans horloge locale ;
- `setCamera('fingers'|'thumb'|'palm'|'profile'|'top')`, `setDiagnostics(enabled)` ;
- `top` emploie une caméra orthographique alignée sur la normale de la touche :
  projection du dessus exacte à 90°, sans rotation libre ;
  cadrage rapproché de 150 mm en hauteur (largeur minimale de 220 mm avant zoom
  sur écran étroit). Le centre transversal reste fixe. Une zone centrale de 55 %
  de la largeur maintient la caméra immobile pendant les changements de doigts ;
  les démanchés déclenchent un suivi amorti sur 180 ms de temps réel. Une recherche
  temporelle réinitialise le cadrage, sans créer d'horloge de lecture secondaire ;
- `getCapabilities()`, `getDiagnostics()`, `getMetrics()`, `dispose()`.

Le moteur ne reçoit pas de messages iframe et ne crée pas de boucle RAF.
Le parent dimensionne l'iframe jusqu'au bord supérieur de la barre de lecture
fixe, et recalcule cette hauteur lors des changements de taille du panneau ou
de la barre. La projection utilise ainsi toute la zone réellement visible,
y compris sur mobile, sans doigts masqués derrière les commandes.
Le parent gère transport et sécurité du protocole. Le composant ignore les rendus
hors écran ; il libère géométries, matériaux, textures, Workers et écouteurs à sa
destruction. Une perte WebGL suspend le rendu ; sa restauration réaffiche le même
instant musical. Un échec d'import ou de création laisse l'hôte 3D vide et affiche un
état explicite. Aucun renderer 2D/SVG ne reste disponible, y compris comme repli.

## Couverture et limites affichées

Les notes simultanées et tenues conservent leur durée. Une répétition au même
contact ne lève pas inutilement le doigt. Les transitions ordinaires sont continues
en position et suivent une quintique à vitesse/accélération nulles aux extrémités.
Les conflits de maintien ne réaffectent pas les doigts et ne coupent pas les notes.
Une recherche temporelle ne dépend pas des images précédemment affichées.

Le maintien couvre aussi les intervalles entre deux attaques séparées au même
doigt, sur la même corde et la même case, y compris dans un arpège. Cette
prolongation est géométrique : les durées sonores et les attaques restent
inchangées. Elle cesse d'être proposée si une autre note exige cette corde,
si un démanché intervient ou si une articulation impose un autre mouvement.
La libération planifiée d'une note « let ring » reste également prioritaire.
Les contraintes de contact explicites et les diagnostics restent prioritaires.
Ce comportement applique la section 19.6 de la spécification de remplacement.

`hand_strings.js` anime les cordes à vide pendant leur intervalle sonore,
jusqu'à l'étouffement ou la prochaine action sur la même corde. Le sillet
(ou capodastre) et le chevalet restent fixes. Les attaques répétées relancent
l'oscillation ; une continuation liée conserve sa phase. L'amplitude dépend
de la vélocité et décroît avec le temps. La fréquence visible est illustrative,
sans synthèse audio ni simulation physique de tension. Le temps nominal partagé
rend pause, changement de vitesse et recherche temporelle déterministes.
Une piste de guitare entièrement à vide reste affichable.

Pour plusieurs doigts simultanés sur des cordes différentes d'une même frette,
les contacts sont décalés dans l'axe du manche : auriculaire près de la couronne,
puis annulaire, majeur et index vers le sillet, avec 7,5 mm entre centres de
pulpe pour le profil de main de référence. Le calcul utilise la largeur réelle
de chaque frette et conserve corde, frette, doigt et intervalles musicaux. Si la
largeur ne suffit plus, le plan signale `SAME_FRET_CONTACTS_UNREACHABLE` sur
l'intervalle concerné. La main reste opaque et suit sa trajectoire ; le badge
indique « pose non qualifiée » et les marqueurs de contact ne valident pas une
pression impossible. Même règle si le rig de référence n'atteint pas un contact
malgré une largeur suffisante ; le résidu reste visible comme diagnostic. Un
chevauchement enchaîné qui demanderait de déplacer latéralement un doigt déjà
maintenu porte
`SAME_FRET_STATIC_LAYOUT_UNRESOLVED` ; cette limite du plan statique ne prétend
pas rendre le doigté musicalement impossible.

La paume attend la fin des contacts tenus avant un changement de position. Si
la fenêtre restante ne suffit pas, le déplacement reste continu, l'arrivée
tardive est signalée par `ROOT_SHIFT_WINDOW_SHORT` et aucune note n'est coupée.
Un avertissement global de reprise (`REPEAT_UNFOLDING_REQUIRED`) reste visible
dans les diagnostics sans changer l'opacité de la main ni invalider à lui seul
ses contacts géométriques.

Les liens hammer-on/pull-off/slide sont contrôlés contre les doigts, cordes et cases.
Le pull-off prépare le doigt inférieur et possède une déviation tangentielle.
Les courbes de bend/vibrato restent absolues ; sans courbe métrique calibrée,
le déplacement est illustratif et porte `BEND_CALIBRATION_MISSING`.
Une technique inconnue reste dans le document et invalide sa plage.

Le badge reste « modèle de référence ». Ne pas qualifier cette livraison de main
photoréaliste validée ni de simulateur physique. Restent non qualifiés :

- pouce en prise et chaîne complète épaule/coude/poignet ;
- barrés surfaciques, substitutions et balayage continu des collisions ;
- force, tension/friction des cordes et anatomie des amplitudes extrêmes ;
- correctifs sculptés, LOD et performances matérielles iPhone/iPad ;
- trilles non normalisés, harmoniques et gestes de la main qui pince les cordes.

Les profils livrés sont `adult-reference-left/1` et `six-string-648/1`.
Un profil inconnu est rejeté. Les reprises non déroulées et rampes de tempo
non prises en charge rendent explicitement le plan partiel/invalide.

## Vérification

`pixi run python -m pytest tests/test_web_hand_motion_v2.py -q` exécute les modules
réels dans Node : carte de tempo, vitesse, maintien, conflits, seeks, raccords,
pull-off/bend, annulation Worker, profils et contacts de peau Am/C/position V.
Les tests de contact exigent un résidu inférieur à 0,5 mm et des longueurs d'os
invariantes à 1e-10 mm. Ce corpus ne certifie pas toutes les prises de guitare.

`tests/test_web_hand_stationary_contacts.py` couvre les appuis entre attaques,
les arpèges, démanchés et conflits de corde. `tests/test_web_open_string_vibration.py`
couvre les intervalles sonores, liaisons, capodastre et recherches temporelles.
