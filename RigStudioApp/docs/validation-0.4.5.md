# RigStudio 0.4.5 — illustrations génériques dessin animé

## Réalisation

Les 322 références graphiques HeadRush ont une copie filtrée distincte, soit
267 images uniques dans `src/assets/generic-cartoon/`. Les originaux de
`src/assets/headrush/` restent inchangés. Chaque copie SVG contient sa source WebP,
sans lien externe : adoucissement des textures, huit niveaux de luminosité,
couleurs légèrement renforcées et contours sombres. Le filtre préserve les
proportions et la silhouette transparente. Aucun service d'images distant requis.

`pixi run build-generic-cartoon` reproduit les images et leur manifeste, avec
empreinte de la source et du résultat. Les associations du catalogue restent
traçables dans `src/generic-art.ts` : 27 références générales utilisent une copie
appropriée. L'accordeur conserve son schéma précédent, faute d'illustration
d'accordeur extraite du HeadRush. Une ressemblance graphique ne constitue pas
une équivalence acoustique certifiée et ne change jamais les choix de l'IA.

Catalogue, chaîne éditable, comparaisons et résumé d'export partagent la sélection
graphique. Le bypass grise la copie. Les identifiants natifs HeadRush et Valeton
gardent leurs illustrations originales ; les blocs TONE3000 ne récupèrent pas
accidentellement des dessins génériques par leur catégorie.

## Validation

- 244 tests TypeScript réussis, 1 ignoré, aucun échec.
- Vérification des 322 liens source/copie, empreintes, sources incorporées exactes,
  absence de scripts ou dépendances d'images externes.
- Sélection des références, distinction des fuzz/amplis et isolation des
  identifiants natifs contrôlées.
- Compilation et traductions des sept langues réussies. Contrôle Electron isolé
  final : 27 illustrations génériques, 275 HeadRush et 236 GP-150 chargées ;
  chaîne, catalogue, bypass et variantes vérifiés, aucune requête réseau.
  Captures : `artifacts/workbench-ui-246e863d-17e9-4ce6-bd26-157444cc0413/`.
- Inspection visuelle des comparaisons avant/après :
  `artifacts/cartoon-preview.png`. La première variante trop granuleuse a été
  remplacée par une quantification de la luminosité conservant les teintes.
- Le filtrage est une présentation ; aucun réglage, rig ou fichier d'appareil
  n'est modifié. Aucun appel matériel ou IA payante effectué.

## Livraison

Installateur Windows : `release/0.4.5/RigStudio Setup 0.4.5.exe`.
135 567 261 octets. SHA256 :
`3214bffd25cd7a43c8aff3c8e1d46cbf5c322a3b5836410a4513c399024c7a94`.
Contrôle du paquet : 503 fichiers applicatifs, 80 fichiers natifs et 5 références
GP-150 identiques à la compilation ; aucune donnée personnelle embarquée.
Preuve : `artifacts/release-0.4.5-proof.json`. Installation non exécutée ici.
Originaux, versions précédentes et bibliothèque personnelle conservés.
