# Validation 0.4.9 — illustrations détaillées Valeton

Demande : utiliser exclusivement dans les rigs Valeton les modèles visibles sur les
douze planches fournies dans `data/valeton-icons`. Aucun changement du moteur audio.

## Contenu

- 215 découpes PNG originales, nommées par module et modèle : 195 modèles natifs
  et 20 observations USER IR archivées séparément.
- 195 correspondances exactes module + UID du catalogue GP-150. Les références de
  matériel réel proviennent de `electron/valeton-catalog.json`, sans invention.
- Alias explicite de libellé : `Mess 2C+ 3` / `Mess2C+ 3`.
- Les Hammy des modules PRE et WAH restent distincts.
- Les captures NAM, modèles inconnus et IR personnels gardent le pictogramme de
  module : une vignette ou un libellé tronqué ne prouve pas le contenu d'un slot.
- Images, sources, rectangles de découpe et SHA-256 conservés localement ; script
  de reproduction documenté dans `design/valeton-models/README.md`.

## Vérifications

Les douze planches sources et six planches finales ont été examinées. Les découpes
ne contiennent ni voisin ni légende extérieure. Fonds opaques originaux conservés,
y compris les teintes de sélection présentes derrière Red Haze et Plate.

Suite complète : 262 tests, 261 réussis, 1 ignoré, aucun échec.
Compilation TypeScript/Vite/Electron réussie.

Contrôle UI isolé réussi : 195 modèles détaillés visibles parmi 236 pictogrammes
Valeton du catalogue ; vérification de l'identité exacte dans la chaîne, les
comparaisons et l'aperçu d'export ; bypass et retour actif ; fallback NAM. Les
illustrations génériques et HeadRush restent indépendantes. Aucune requête réseau
tentée, aucune modification des appareils ni de la bibliothèque personnelle.

Preuves locales :
- `artifacts/tests-0.4.9.log`
- `artifacts/ui-0.4.9.log`
- `artifacts/workbench-ui-b07b55a9-908f-4ad9-9aa7-2ce662da207c/workbench-ui-smoke.json`
- `artifacts/valeton-models/page-1.png` à `page-6.png`

Les fixtures UI testent le rendu et l'édition ; elles ne constituent pas une nouvelle
qualification sonore de Back in Black ou une validation sur appareil physique.

## Livraison Windows

`release/0.4.9/RigStudio Setup 0.4.9.exe`, 155951945 octets.
SHA-256 : `7c9e517a07acc42183a4bd439ae3ddde29a4c7cc56b5789ab070cd6126bd4054`.
Vérification du paquet réussie : 718 fichiers applicatifs, 80 fichiers natifs,
5 références GP-150, conformité avec la compilation et aucune donnée personnelle.
Preuve : `artifacts/release-0.4.9-proof.json`. Installateur non exécuté.
