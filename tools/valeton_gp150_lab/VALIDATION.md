# Validation du premier incrément — 22 octobre 2026

Périmètre : CLI locale, métadonnées du catalogue et analyse statique de copies.
Environnement : Windows amd64, environnement Pixi propre au labo et lockfile versionné.

## Vérifications exécutées

| Vérification | Résultat |
| --- | --- |
| `pixi run check` | Ruff conforme, mypy strict conforme sur 9 fichiers, 39 tests réussis. |
| Test symlink Windows | 1 test ignoré : privilège de création de symlink indisponible. |
| Même entrée/sortie et hardlink | Refus de remplacement vérifié par tests ; sources inchangées. |
| Chaînes UTF-16 longues | Test de régression mémoire réussi sur une entrée de 2 MiB. |
| ZIP d'installation | Traversal, symlink et collision de casse rejetés par tests synthétiques. |
| Exécutable AOTopsy falsifié | Rejet même lorsque le manifeste local est falsifié. |
| Installation AOTopsy répétée | `already_verified` ; empreinte exécutable épinglée conforme. |
| Catalogue réel | Analyse exécutée, 12 modules / 348 variantes / 1 701 paramètres. |
| Inventaire Suite réel | Neuf artefacts hashés ; version PE 2.1.0 et architecture x64 constatées. |
| Snapshot Dart réel | Analyse AOTopsy exécutée sur copie hashée ; détails dans `STATIC_FINDINGS.md`. |

Le test symlink du système de fichiers est distinct du test des entrées ZIP
symlink, qui a bien été exécuté. Aucun test ne requiert le matériel.

## Correctifs issus de la revue QA

- Chaînes UTF-16 : remplacement d'une répétition regex non bornée par un préfixe
  fixe et un scan en mémoire constante.
- Lecture : allocation selon la taille réelle du fichier, avec détection de
  changement de taille, au lieu d'allouer systématiquement le plafond de 64 MiB.
- Catalogue : limites de taille, profondeur, nœuds et anomalies avant production
  d'un rapport, rejet des nombres non finis et des clés JSON répétées.
- Installation : hash exécutable épinglé indépendamment du manifeste et contrôle
  de confinement aussi lors de la réutilisation.
- Runner : contrôle de taille des logs après sortie du processus, en plus de la
  surveillance périodique.

## Limites de validation

Les seuils de logs du runner sont surveillés périodiquement et peuvent être
dépassés entre deux observations. `GOMEMLIMIT` est une limite souple du runtime Go,
pas une isolation mémoire stricte. Le runner n'est pas une sandbox de sécurité.

Les tests utilisent des fixtures synthétiques. Aucun fichier preset utilisateur
n'a encore validé les hypothèses de sérialisation. Aucun import officiel,
chargement sur pédalier, test de persistance ou test audio n'a été effectué.

Les rapports détaillés restent locaux dans `reports/`, hors Git. Le catalogue
fournisseur, le snapshot, le binaire AOTopsy et ses sorties décompilées ne sont
pas inclus dans le commit.
