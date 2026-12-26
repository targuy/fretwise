# Références NAM personnelles — 24 octobre 2026

`2026-10-24.json` conserve les vingt références et descriptions fournies par
l'utilisateur. Toutes sont déclarées **ampli + baffle**. Ce sont des métadonnées,
pas les poids des NAM, des téléchargements ni une mesure du rendu sonore.

La confirmation supplémentaire de l'utilisateur associe explicitement les
numéros du tableau **1 à 20 aux slots NAM GP-150 1 à 20**. Ces numéros ne sont
ni les emplacements de presets PRST 0 à 199, ni des identifiants HeadRush.
Les noms/chemins HeadRush ont été relevés le 24 octobre sur le Core connecté.
`headrush-2026-10-24.json` associe les vingt références aux 113 fichiers exacts
de leurs packs ; huit packs ont un seul fichier, douze ont plusieurs variantes.

L'import active ces vingt fiches pour la conception IA, avec leurs genres,
modèles, usages et la préférence exprimée par l'utilisateur. La composition
existante interdit un baffle/IR supplémentaire avec une capture AMP+CAB.
Le transfert Valeton utilise le slot confirmé ; le transfert HeadRush utilise
le chemin exact de la variante choisie. Aucun preset existant n'est recalculé.

Les 106 variantes qualifiées conservent le rôle AMP+CAB déclaré par l'utilisateur
pour leurs packs. Sept fichiers marqués `[POW]` sont conservés avec rôle inconnu
et recherche IA désactivée, dans l'attente d'une qualification individuelle.
Le contenu binaire et le son des captures n'ont pas été inspectés.

Un pack à plusieurs variantes ne reçoit pas de choix HeadRush arbitraire : sa
fiche conserve son slot GP-150, et ses variantes possèdent chacune une fiche
HeadRush avec chemin confirmé, description et lien vers la référence d'origine.
Les indications clean/crunch, micro ou boost du nom exact priment sur l'usage
général de la famille. Les variantes HeadRush n'héritent pas d'un slot GP-150.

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

## Vérification initiale GP-150, le 24 octobre 2026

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

## Association HeadRush, le 24 octobre 2026

Rejouer d'abord en simulation avec le relevé privé conservé dans `artifacts/` :

```powershell
pixi run npx tsx scripts/import-reference-nams.ts --database "$env:APPDATA/RigStudio/library.sqlite" --headrush-observation artifacts/headrush-nam-names-only-20261024T081022Z.json --headrush-mapping resources/reference-nams/headrush-2026-10-24.json
```

Ajouter `--apply` avec l'application fermée. L'import vérifie l'identité du Core,
les réponses de listing, l'empreinte canonique du relevé, l'absence de changement
d'état et l'unicité des correspondances. Il refuse d'écraser un choix manuel
différent. Le même import répété ne modifie plus la bibliothèque.

Résultat appliqué : 592 ressources, dont 105 nouvelles fiches de variantes ;
les 467 autres ressources, les 20 affectations GP-150 et les trois rigs sont
préservés. Les 106 variantes éligibles passent le moteur natif installé 0.3.10,
y compris les noms contenant `#`. Le contexte IA enrichi reste sous sa limite.
Voir `../../docs/validation-0.3.10.md` pour les preuves et limites.
