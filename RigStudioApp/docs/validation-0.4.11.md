# Validation 0.4.11 — variantes égales, NAM HeadRush et ordre des blocs

## Diagnostic et correction

Trace personnelle `a6b0ea06-bea2-4584-8cf9-a5c1ddca28aa` : l'adaptation interne
Valeton proposait bien COMP, Green OD, UK800 et UK Vintage. Seule une comparaison
cabinet identique au choix retenu bloquait le rig. Les comparaisons redondantes ou
de rôle incompatible sont désormais écartées avec mention et compte explicites
dans la décision ; la réponse brute reste archivée. Les modèles inconnus et les
réglages invalides restent refusés.

La préférence NAM a été supprimée des instructions, du contexte structuré et des
conditions de validation. Les deux variantes sont égales ; la préférence appartient
à l'utilisateur. Une capture AMP+CAB continue d'interdire un second cabinet actif.

Les essais réels ont aussi révélé `Glorious Drive.Gain=35`, alors que ce contrôle
HeadRush est booléen. Les erreurs de type, plage et choix natifs reçoivent maintenant
une correction fournisseur unique, sans conversion arbitraire ni changement des
blocs sélectionnés. Les deux tentatives restent tracées.

## Bibliothèque HeadRush réelle

Après fermeture confirmée par l'utilisateur, import dans la vraie bibliothèque via
UNC local, en évitant la copie AppData virtualisée de Codex. Les noms proviennent
du relevé du Core du 24 octobre 2026 à 08:10 UTC ; la nouvelle tentative réseau a
expiré. Aucun fichier n'a été transféré au Core.

60 → 165 fiches ; 113 chemins associés, 106 éligibles et compilés, 7 variantes POW
exclues. Les 20 références personnelles, slots Valeton et rigs sont préservés.
Le JCM800 utilise `Neural Amp Modeler/User/Marshall Jcm800 + V30 1960 - Jcm800.nam`.
Rapport : `artifacts/reference-nam-imports/import-PHcSyR/report.json`.
Sauvegarde : `library.before-reference-nams-d0787491-a176-41b4-941c-1e73166123af.sqlite`.

## Réordonnancement

Flèches avant/après visibles sous chaque bloc des deux chaînes. Déplacer un bloc
d'une chaîne inactive respecte la protection des modifications en cours, charge
la version et conserve l'annulation. Réglages et associations NAM/IR restent liés
aux identités des blocs.

TONE3000 réordonne les nœuds audio complets dans un même segment de voie. Les
frontières gauche/droite, inserts opaques et contrôles généraux sont fixes. Les
limites sont recalculées depuis le preset source, indépendamment des métadonnées
envoyées par l'interface. Les anciens rigs récupèrent leurs groupes depuis le vault
au chargement, sans réimport ni modification de la base. Les données NAM/IR
embarquées sont contrôlées par empreinte après sérialisation.

## Contrôles

- 272 tests : 271 réussis, 1 ignoré, aucun échec.
- Sept langues : aucun message manquant ou invalide.
- Tests codec TONE3000 : permutations, barrières, captures, ancien rig et corpus
  Factory. Pas de qualification sonore ou d'ouverture dans le plugin réel.
- Smoke final : `artifacts/workbench-ui-4c729094-17b4-471e-a054-cb3d2c3ab4d7/workbench-ui-smoke.json`.
  Déplacements, annulation/rétablissement, sauvegarde et aperçus d'export vérifiés
  pour générique et variantes HeadRush/GP-150. Aucune requête réseau tentée.
- Un premier smoke a rencontré `UnknownVizError` lors d'une capture ; nouvelle
  exécution identique réussie, sans changement du produit.
- Première campagne IA : `artifacts/back-in-black-variants-9kyqE2/report.json`.
  Ses erreurs de type et de comparaison ont servi aux régressions, sans masquer
  les échecs dans ce rapport historique.

## Campagne IA finale

`artifacts/back-in-black-variants-v9ODTt/report.json` : quatre variantes réussies
sur la conception personnelle « Boogie country-rock façon ZZ Top », avec la vraie
bibliothèque corrigée. Le nom historique du script/dossier ne désigne pas le morceau
testé ; le rapport contient le chemin de conception utilisé.

- HeadRush interne : compression, overdrive, 82 Lead 800 100W, Michael 1960A 412.
- HeadRush NAM : compression, overdrive, JCM800 + V30 1960 avec chemin exact.
- Valeton interne : COMP, OD blues, UK 900, UK 4x12. Cette proposition musicale
  diffère du UK800 proposé lors du replay du rejet initial ; les choix restent
  expliqués dans le rig et modifiables par l'utilisateur.
- Valeton NAM : volume, COMP, Green OD, JCM800 AMP+CAB slot 8, sans cabinet ajouté.

Les PRST vérifient CRC, ordre, paramètres, identités, activation et enveloppe opaque.
Les liaisons HeadRush passent la validation du moteur embarqué hors connexion.
Aucune sauvegarde dans la bibliothèque personnelle, aucun transfert matériel ni
écoute comparative. L'inventaire et la conception source sont restés inchangés
pendant cette campagne.

## Installateur Windows

`release/0.4.11/RigStudio Setup 0.4.11.exe` — 155957989 octets.
SHA-256 : `066594b1d99b225feba8a96f058894b31091ca8946574c862a174c7e43be4135`.
Paquet conforme à la compilation : 718 fichiers applicatifs, 80 fichiers natifs,
5 références GP-150, aucune donnée personnelle incluse. Installateur non exécuté.
Preuve : `artifacts/release-0.4.11-proof.json`.

La première construction a rencontré le verrou Windows du moteur encore utilisé
par la campagne IA. Construction relancée après sa fermeture normale, puis validée.
