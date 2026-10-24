# Références NAM personnelles — 24 octobre 2026

`2026-10-24.json` conserve les vingt références et descriptions fournies par
l'utilisateur. Toutes sont déclarées **ampli + baffle**. Ce sont des métadonnées,
pas les poids des NAM, des téléchargements ni une mesure du rendu sonore.

La confirmation supplémentaire de l'utilisateur associe explicitement les
numéros du tableau **1 à 20 aux slots NAM GP-150 1 à 20**. Ces numéros ne sont
ni les emplacements de presets PRST 0 à 199, ni des identifiants HeadRush.
Les noms/chemins HeadRush restent à relever : l'installation y est déclarée,
mais la destination exacte n'est pas inventée.

L'import active ces vingt fiches pour la conception IA, avec leurs genres,
modèles, usages et la préférence exprimée par l'utilisateur. La composition
existante interdit un baffle/IR supplémentaire avec une capture AMP+CAB.
Le transfert Valeton utilise le slot confirmé ; le transfert HeadRush requiert
encore son chemin exact confirmé. Aucun preset existant n'est recalculé.

## Import local contrôlé

Depuis `RigStudioApp`, avec Pixi, commencer par la simulation :

```powershell
pixi run npx tsx scripts/import-reference-nams.ts --database "$env:APPDATA/RigStudio/library.sqlite" --invalidate-old-valeton-nams
```

Fermer RigStudio puis ajouter `--apply` pour appliquer. Le script refuse
l'application ouverte, prépare une copie, valide la bibliothèque, vérifie
que les rigs n'ont pas changé et crée une sauvegarde avant publication.
Les empreintes sont revérifiées avant remplacement atomique. Les rapports
privés et copies d'essai sont dans `artifacts/reference-nam-imports/`.

`--invalidate-old-valeton-nams` retire uniquement la confirmation des anciennes
affectations NAM Valeton hors de cette banque, avec historique. Les IR et
affectations HeadRush sont conservées. Un second import ne remplace ni ne
réactive une fiche existante modifiée par l'utilisateur.

Les identifiants utilisent le format local déjà reconnu par RigStudio 0.3.8
et 0.3.9. Le préfixe historique `studio:headrush` n'est pas une preuve de lecture
du Core : `identity`, `provenance` et `confidence` indiquent explicitement la
déclaration utilisateur. La bibliothèque personnelle conserve ces fiches lors
des mises à jour de l'application ; ce fichier source permet de les recréer.

Tests ciblés :

```powershell
pixi run npx tsx --test tests/reference-nam-bank.test.ts tests/resource-policy.test.ts
```

## Vérification effectuée le 24 octobre 2026

- 17 tests ciblés réussis, dont compilation et relecture de vingt PRST : UID NAM
  `0x10000000 + slot - 1`, emplacement de preset 105 distinct, CAB désactivé.
- Bibliothèque personnelle passée de 467 à 487 ressources ; les 467 fiches
  existantes et les trois rigs sont inchangés après comparaison à la sauvegarde.
- Vingt candidates génériques et Valeton ; aucune candidate HeadRush de cette
  banque tant que son chemin n'est pas renseigné.
- Validateurs et projection IA de la version installée 0.3.8 contrôlés sur la
  copie préparée. Enrichissement 0.3.9 et second import conservent les données.
- Aucun appel IA facturé ni écriture sur les appareils. Les contrôles PRST sont
  logiciels ; ils ne constituent pas une écoute ou un nouvel import physique.
