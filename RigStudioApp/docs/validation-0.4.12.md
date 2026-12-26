# Validation 0.4.12 — accordeur hors génération sonore

Le TU-3 était proposé parce que le catalogue générique contenait un accordeur avec
une description recommandant sa position en entrée de chaîne. La génération filtre
désormais les identités d'accordeur et la catégorie Accordeur, avant de construire
le contexte et de valider la sortie. Les anciennes chaînes transmises à une nouvelle
conception générique sont projetées sans accordeur, sans modifier le rig enregistré.
Les instructions excluent également les accordeurs des alternatives.

La référence TU-3 reste lisible pour les anciens documents. Les effets de pitch ne
sont pas exclus, même lorsque leur nom utilisateur contient « Accordage ».

Vérification : 274 tests, 273 réussis, 1 ignoré. Les nouvelles régressions vérifient
l'absence du TU-3 dans le contexte, la conservation du rig original et des effets
de pitch, ainsi que le rejet d'une réponse fournisseur réintroduisant un accordeur.
La description du catalogue est traduite dans les sept langues.

Preuve locale : `artifacts/tests-0.4.12.log`. Aucun appel IA payant ni écriture
matérielle ou modification de bibliothèque personnelle pour cette correction.

Installateur Windows construit et vérifié, non exécuté :
`release/0.4.12/RigStudio Setup 0.4.12.exe`, 155957976 octets.
SHA-256 : `da1121e5c08de67fe78fa2e717b327cd3b608468f83fb5763196a10345bd8ad7`.
Paquet conforme à la compilation, aucune donnée personnelle incluse.
Preuve : `artifacts/release-0.4.12-proof.json`.
