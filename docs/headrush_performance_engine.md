# Moteur de performance hors appareil

Implémentation des contrats et simulations des jalons 4–8. Références :
[architecture de recherche](headrush_rig_research_architecture.md) et
[spécification H01–H18](headrush_performance_rigs_spec.md).

- `design.py` transforme un besoin explicite en candidats et configurations.
  Trois usages : scènes par passage, pédales/groupes libres et combinaison.
  Les variantes simplifiées omettent seulement les effets déclarés facultatifs.
  Les demandes de gain/niveau qui dépassent le générateur bypass restent à réviser.
  Les gestes de changement de rig ou banque inconnus ne satisfont aucun budget.
- `performance.py` ferme le schéma, vérifie propriétaires et effets transitifs,
  simule les actions, compile chaque fonction et produit un aperçu exhaustif.
  Une scène rétablit ses contrôles ; une conservation manuelle est explicite.
  Le plan natif exige correspondance complète, relecture et source de qualification
  indépendante du fichier importé. Une fixture ne devient jamais prête matériellement.
- `execution.py` teste application et pannes sur un transport **simulé uniquement**.
  Le journal durable précède l'effet. États `started`/`unknown` ne sont pas rejouables.
  Paramètres, assignations, presets, assets, identité et dialogue participent à la
  comparaison avant chaque mutation. La persistance simulée exige save/reload conforme.
- `history.py` conserve des variantes adressées par empreinte et valide leur
  filiation. Les évaluations gardent passage, version, partie, conditions et
  préférences. Les nouvelles preuves documentaires ne prouvent pas une amélioration
  sonore ; un changement de conception rend les conclusions concernées à revalider.

## Vérification locale, 14 octobre 2026

191 tests dédiés réussis : 40 conception, 48 performance, 61 exécution et
42 historique. Ils couvrent notamment résidu de solo, rappel hors ordre, effet
libre, groupes ON/OFF, collisions transitives de presets, ressources manquantes,
initialisation, banques, champs inconnus, dérive, consentement, réponses perdues,
crash, sauvegarde/rechargement simulés et corruption de journaux.
Ruff et mypy strict ciblés réussis. Les tests sont distincts de toute preuve
d'appui physique, de persistance matérielle, de latence ou de qualité sonore.

Le schéma accepte uniquement les comportements compilés et vérifiables dans
leur environnement déclaré. Maintien/release, nouveaux layouts, mapping natif
inconnu ou sélecteur de fichier non qualifié sont refusés ou explicitement
inapplicables. Le contrat public de M5 n'est pas modifié.
