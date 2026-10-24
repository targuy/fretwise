# Validation 0.4.10 — génération GP-150

## Causes observées

La trace rejetée `560b13a6-ee0d-474e-9c5d-69830ee85bc9` du rig
« Boogie country-rock façon ZZ Top » sélectionnait COMP `valeton:0:0` et Blues OD
`valeton:0:50331657`, donc deux modèles du même module. Le catalogue Suite permet
bien compresseur et overdrive ensemble : Blues OD existe aussi dans le module DST2.
Les noms binaires du catalogue restent PRE0 et DST2 ; ils ne sont pas renumérotés.

Le second blocage provenait de l'inventaire personnel, pas du lecteur NAM : la vraie
bibliothèque Windows contenait 40 anciens enregistrements, dont 20 NAM de rôle inconnu
et non confirmés. Les déclarations récentes avaient été importées dans la copie
AppData virtualisée de Codex (592 ressources), distincte de la bibliothèque ouverte
par RigStudio. L'accès UNC local a permis de vérifier la vraie base : 21 rigs.

## Correctifs

Politique de modules explicite dans le contexte IA et correction unique tracée des
collisions. Préservation des blocs hors conflit, du compresseur et de l'overdrive
lorsqu'un drive compatible peut occuper DST. Compromis expliqué, aucune suppression
silencieuse ; validation de la chaîne et compilation PRST toujours obligatoires.

L'outil d'import des références valide désormais les candidats dans le contexte
d'adaptation Valeton avec donneurs vérifiés. La conception générique continue de
rester indépendante des captures.

Après confirmation de fermeture de RigStudio par l'utilisateur, import effectué
dans la vraie bibliothèque via UNC local : 40 anciens éléments conservés, 20 NAM
AMP+CAB ajoutés aux slots confirmés 1–20, 21 rigs inchangés. Sauvegarde préalable
`library.before-reference-nams-c5a9418b-328b-4b4b-97b1-752f89fc3a2d.sqlite`.
Preuve : `artifacts/reference-nam-imports/import-EgA9nf/report.json`.
Aucune écriture sur les appareils. Ces déclarations personnelles ne sont pas
incluses comme installations universelles dans l'installateur.

## Vérifications

- Suite complète : 265 tests, 264 réussis, 1 ignoré, aucun échec.
- Régression de la collision exacte COMP/Blues OD : quatre blocs actifs compilés,
  avec le même Blues OD déplacé au module DST ; suppression du compresseur refusée.
- Campagne IA réelle sur copie isolée de la vraie conception et de l'inventaire
  réparé : les deux variantes réussissent.
- Interne : COMP → Green OD → UK 800 → UK Vintage 4x12.
- NAM : COMP → Green OD → Marshall Jcm800 + V30 1960, slot 8 AMP+CAB, sans ampli
  interne ni cabinet supplémentaire.
- Les deux PRST vérifient CRC, paramètres, identités, ordre et slot d'export 105.
  Aucun transfert matériel ni qualification sonore n'a été effectué.
- Rapport : `artifacts/valeton-zz-top-wz1n6i/report.json` ; exports `internal.prst`
  et `nam.prst` dans le même dossier.

Une première campagne utilisait la bibliothèque virtualisée ; son rapport
`artifacts/valeton-zz-top-3SISlE/report.json` indique cette limite. Seule la seconde
campagne ci-dessus représente l'inventaire personnel réparé.

## Livraison

Compilation et vérification du paquet réussies. Installateur non exécuté :
`release/0.4.10/RigStudio Setup 0.4.10.exe` — 155954636 octets.
SHA-256 : `f21dd2c8ea6a6b3bbcbfb19802b1ede2bdea8d41a229c724965e52716d228cc4`.
Preuve : `artifacts/release-0.4.10-proof.json` ; aucune donnée personnelle incluse.
