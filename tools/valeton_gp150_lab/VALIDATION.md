# Validation du laboratoire — 22 octobre 2026

Périmètre : CLI locale, métadonnées du catalogue, analyse statique de copies,
validation PRST et campagne native autorisée via la Suite officielle.
Environnement : Windows amd64, environnement Pixi propre au labo et lockfile versionné.

## Vérifications exécutées

| Vérification | Résultat |
| --- | --- |
| `pixi run check` | Ruff conforme, mypy strict conforme sur 10 fichiers, 73 tests réussis. |
| Test symlink Windows | 1 test ignoré : privilège de création de symlink indisponible. |
| Même entrée/sortie et hardlink | Refus de remplacement vérifié par tests ; sources inchangées. |
| Chaînes UTF-16 longues | Test de régression mémoire réussi sur une entrée de 2 MiB. |
| ZIP d'installation | Traversal, symlink et collision de casse rejetés par tests synthétiques. |
| Exécutable AOTopsy falsifié | Rejet même lorsque le manifeste local est falsifié. |
| Installation AOTopsy répétée | `already_verified` ; empreinte exécutable épinglée conforme. |
| Catalogue réel | Analyse exécutée, 12 modules / 348 variantes / 1 701 paramètres. |
| Inventaire Suite réel | Neuf artefacts hashés ; version PE 2.1.0 et architecture x64 constatées. |
| Snapshot Dart réel | Analyse AOTopsy exécutée sur copie hashée ; détails dans `STATIC_FINDINGS.md`. |
| Profil PRST et CRC | 34 nouveaux tests synthétiques : vecteur CRC indépendant, taille, troncature, corruption, produit, slot, limites et sources préservées. |
| Corpus natif | 200 sauvegardes et 18 captures, toutes de 1128 octets ; structure et CRC concordants. |
| Contrôle indépendant | QA par table CRC distincte de la boucle bit à bit ; revue statique et relecture indépendante du corpus. |
| Stabilité | Captures 01, 02, 03 et 17 identiques, y compris après réouverture de Suite et relecture du slot. |
| Gain 73 réservé à la validation | Octets prédits en mémoire avant première lecture du fichier par la QA, puis identité complète avec l'export natif. |
| Restauration officielle | Capture 18 identique aux 1128 octets de la sauvegarde initiale du slot 200 ; preset 001 réactivé. |
| Versions UI observées | Valeton Suite V2.1.0 ; GP-150 firmware V1.1.1. |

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

Les tests automatisés utilisent des fixtures synthétiques ; les 218 fichiers
natifs restent privés et sont contrôlés séparément. Le CRC et les champs testés
sont corroborés pour ce corpus, sans qualification d'un writer. Les seuls imports
officiels de cette campagne utilisent des exports natifs intacts. Aucun fichier
généré par le labo n'a été chargé, aucun test après coupure électrique ni test
audio n'a été effectué. IR/SnapTone tiers et réglages globaux ne sont pas archivés
par cette sauvegarde de presets. Détails : [CAPTURE_RESULTS.md](CAPTURE_RESULTS.md).

Les rapports détaillés restent locaux dans `reports/`, hors Git. Le catalogue
fournisseur, le snapshot, le binaire AOTopsy et ses sorties décompilées ne sont
pas inclus dans le commit.
