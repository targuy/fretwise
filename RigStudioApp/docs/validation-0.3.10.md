# RigStudio 0.3.10 — références NAM HeadRush

Demande du 24 octobre 2026 : relever les noms exacts des vingt nouveaux packs
NAM sur le HeadRush et les associer aux références personnelles pour les
recherches et rigs HeadRush. Application desktop uniquement.

## Relevé et données appliquées

Lecture du Core `HeadRush Core_3570`, produit `HV01`, firmware `5.2.0.2a405ee`.
Le listing comporte 151 NAM au total. Les vingt packs de référence contiennent
113 fichiers : huit packs à fichier unique et douze packs à variantes multiples.
Les correspondances reposent sur les titres des packs et les noms effectivement
renvoyés par le Core ; aucun nom n'est deviné à partir d'un numéro.

La banque `resources/reference-nams/headrush-2026-10-24.json` conserve les chemins
exacts et l'empreinte canonique du relevé :
`f1fdcfaf17fd1f9bdd0b5032943985d39cf76a3b8fb8668a8bb579ec01f50d10`.
Le relevé brut privé reste dans
`artifacts/headrush-nam-names-only-20261024T081022Z.json`.

- 113 fichiers associés ; 106 variantes éligibles à la recherche IA HeadRush.
- Sept fichiers `[POW]` conservés, rôle inconnu et IA désactivée : le rôle du pack
  ne suffit pas à qualifier ces variantes individuellement.
- Huit références existantes reçoivent directement leur chemin unique ;
  105 variantes ont leur propre fiche HeadRush. Les douze parents à plusieurs
  variantes conservent leur référence GP-150, sans variante HeadRush par défaut.
- Rôle AMP+CAB fondé sur la déclaration utilisateur, sans inspection du contenu
  binaire. Un baffle/IR actif supplémentaire reste interdit pour ces captures.
- Descriptions enrichies avec ampli, style de la famille et libellé exact de la
  variante. Un fichier CLEAN, tel que le DUMBLE observé, n'est pas décrit comme
  une capture overdrive au seul motif que sa famille peut servir à cet usage.

Base personnelle : 487 → 592 ressources. Comparaison indépendante avec sauvegarde :
467 ressources sans rapport, 20 bindings GP-150 et trois rigs inchangés exactement.
Les enfants HeadRush n'ont aucun slot GP-150 inventé. Un second import produit
zéro création/modification et la même empreinte de base.

Import appliqué : `artifacts/reference-nam-imports/import-Gw6CGb/report.json`.
QA indépendante : `artifacts/qa-headrush-reference-final-20261024.json`.
Sauvegarde : `library.before-reference-nams-19b68d93-47fd-4b51-ac7c-2c402b3c405d.sqlite`
dans le répertoire personnel RigStudio.

## Corrections nécessaires à leur utilisation

Le moteur natif refusait les caractères `#`, présents dans plusieurs noms
réellement installés. Le sélecteur de fichier circule comme valeur JSON, jamais
comme fragment d'URL : `#` est maintenant transmis littéralement. Les contrôles
de racine, traversée, longueur, caractères de contrôle, `%`, `?`, `\\` et présence
dans l'inventaire exact restent actifs. L'adaptation du snapshot FretWise est
traçable dans `native/provenance.json` ; les sources parentes n'ont pas changé.

L'ancienne version installée 0.3.8 dépassait sa limite de contexte avec la banque
enrichie : 681975 octets pour une limite de 524288. La version 0.3.10 comprend
le contexte compact de 0.3.9. La vérification finale après enrichissement admet
les 106 variantes et produit 402918 octets avec la consigne QA, sous la limite.
La taille varie avec la consigne et le rig ; aucun catalogue n'est tronqué.

## Validation et installation

- 202 tests TypeScript réussis, un ignoré sous Windows (privilège symlink).
- 44 tests natifs réussis ; snapshot de 25 fichiers et patch idempotent contrôlés.
- 106 exports de rigs NAM validés hors ligne par le moteur reconstruit, puis
  par le moteur réellement installé. Chemins conservés exactement.
- Moteur déplacé testé sans Python ni serveur local ; fichiers contenant `#`
  exportables, présence sur appareil toujours soumise à inventaire connecté.
- Construction TypeScript/Electron/NSIS réussie.
- Installation locale 0.3.10 réussie ; 87 fichiers installés comparés au paquet,
  incluant archive applicative, moteur natif et références GP-150.
- Huit fichiers de paramètres et la bibliothèque préservés par l'installation.
- Fonctions pures extraites de l'archive installée : 592 fiches lisibles, 106 NAM
  retenus après enrichissement, contexte de 407405 octets avec sa consigne QA.
  Base personnelle inchangée pendant ce contrôle.

Installateur : `release/0.3.10/RigStudio Setup 0.3.10.exe`.
SHA-256 : `97b076a6d67aabf09173e9ff371a6195d9718891faefa254f4177fc33c5848d2`.
Preuves privées : `artifacts/installation-0.3.10-verified.json`,
`artifacts/headrush-reference-native-20261024.json` et
`artifacts/qa-installed-0310-reference-20261024.json` et
`artifacts/native-isolation-2d088431-2317-4b36-b259-a38d37a2f82e/proof.json`.

## Limites de cette vérification

Aucun rig sélectionné, enregistré ou modifié sur le Core ; aucun appel IA
facturé. L'état avant/après le relevé est identique. Le Core déclare une sélection
vide avec modifications en cours ; l'aperçu de transfert reste bloqué par sa
garde existante. Le listing de fichiers est une observation séparée, en lecture.
Les validations attestent les associations et la génération logicielle ; elles
ne qualifient pas un transfert réel ni le rendu sonore de ces captures.
