# RigStudio 0.4.6 — chaînes simultanées, illustrations à plat, adaptations NAM

## Comportement livré

La conception générique reste visible au-dessus de la version matériel sélectionnée.
Le sélecteur choisit HeadRush, GP-150 ou TONE3000, puis la variante disponible.
Un clic sur un bloc ouvre son éditeur ; les modifications non enregistrées restent
protégées lors d'un changement de version. Un preset importé sans conception liée
indique cette absence au lieu d'inventer un original. Les blocs supprimés, l'ordre,
les paramètres et le bypass restent propres à chaque version.

Les 322 références graphiques ont 267 copies SVG distinctes à couleurs plates :
couleur de boîtier, encre sombre et, pour les amplis/baffles, une couleur de façade.
Les dégradés et mélanges sont supprimés. Les originaux matériels sont inchangés.
La sélection graphique ne modifie jamais le modèle acoustique ni ses paramètres.

## Causes et corrections NAM

Le magasin SQL.js conservait un instantané mémoire sans relire les changements de
bibliothèque sur disque. Il recharge maintenant les ressources modifiées ; une
mutation valide tous ses objets sur un même instantané et refuse une modification
externe détectée avant publication. Ce contrôle ne constitue pas un verrou entre
processus. L'interface actualise également son inventaire après génération.

La bibliothèque observée contient 592 ressources, dont 106 NAM éligibles HeadRush
et 20 GP-150. Les anciennes traces exploitaient 40 références historiques : constat
compatible avec un cache périmé, sans preuve directe de l'état mémoire de l'ancienne
application installée.

Un second défaut a été reproduit précisément : le catalogue donneur GP-150
autorisait le slot 8 mais rejetait le slot 9 après association de la capture AC30.
Il expose maintenant les sélecteurs NAM/IR de la famille de lecteur vérifiée, avec
ses paramètres donneurs. La couverture réellement présente reste 137 modèles ;
36 sélecteurs compatibles supplémentaires portent les choix à 173. Une installation
et un slot confirmés restent obligatoires ; aucun modèle d'effet n'est inventé.

## Validation

- 254 tests TypeScript réussis, 1 ignoré, aucun échec. Régressions : actualisation
  SQLite, conflits de révision, conservation des préférences, choix de familles,
  noms HeadRush et slots GP-150 exacts, absence de double cabinet.
- Compilation et vérification des sept langues réussies : aucune clé manquante.
- Contrôle Electron réel avec données synthétiques isolées : deux chaînes visibles
  simultanément à 1366 × 768, édition des deux côtés, annuler/rétablir, sauvegarde,
  changement de cible et de variante, protection des brouillons, réouverture.
  Sélection TONE3000 couverte par tests de logique ; contrôle visuel effectué sur
  HeadRush et GP-150. Aucune communication avec les appareils.
- Contrôle du bouton de génération via preload et dispatcher réels : deux variantes
  créées pour chaque pédalier, inventaire rafraîchi dans l'interface, compilation
  native validée, attente visible, erreurs visibles. Fournisseur synthétique pour
  ce test d'interface ; les essais IA réels sont distincts ci-dessous.
- Illustrations vérifiées dans catalogue, chaînes, comparaisons et export :
  27 références génériques, 275 entrées HeadRush, 236 entrées GP-150.
  Sources embarquées et empreintes des 322 associations vérifiées.

Preuves locales :

- `artifacts/workbench-ui-a14bbf62-890a-4dc6-b96e-5ce115f68f9b/`
- `artifacts/adaptation-actions-ui-005fe817-485b-4d9e-886e-12f9bbbb6ee1/`
- `artifacts/tests-0.4.6.log`

## Essais IA réels sur inventaire personnel en lecture seule

Configuration Studio existante réutilisée sans modification. Quatre adaptations
acceptées, traces et résultats conservés séparément :

| Intention | HeadRush | GP-150 |
| --- | --- | --- |
| Back in Black / JCM800 | Marshall Jcm800 + V30 1960 - Jcm800.nam | NAM slot 8 |
| VOX AC30 Top Boost | 1964 VOX AC30…VX TB30 BR Edge0 BAL2 CAB FREE.nam | NAM slot 9 |

Les quatre résultats sélectionnent une capture AMP+CAB, sans ampli, cabinet ou IR
supplémentaire actif. Preuve avec chemins exacts et identités :
`artifacts/nam-live-046-2026-10-24T12-11-58-424Z/summary.json`.
Empreinte de la bibliothèque personnelle inchangée. Aucun transfert matériel ni
écoute : ces résultats valident sélection et contraintes logicielles, pas le son.

## Installateur

`release/0.4.6/RigStudio Setup 0.4.6.exe` — 135 575 041 octets.
SHA256 : `db647a7dcf9206f922e71d5c145c0c5c4c3ec611bd09d50fdd9f749c1c2da31b`.
503 fichiers applicatifs, 80 fichiers natifs et 5 références GP-150 identiques à
la compilation. Aucune bibliothèque ni configuration personnelle embarquée.
Preuve : `artifacts/release-0.4.6-proof.json`. Installation non exécutée ici.
