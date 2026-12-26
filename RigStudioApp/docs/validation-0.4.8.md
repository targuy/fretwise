# Validation RigStudio 0.4.8

## Livraison

Le catalogue illustré couvre les 322 références HeadRush extraites, correspondant à
267 images sources distinctes. Les 30 illustrations de la version précédente sont
conservées ; 237 illustrations supplémentaires complètent la collection. Les alias
qui partageaient une image originale partagent également leur illustration.

Les illustrations ont été générées à partir des originaux avec le style inspiré des
références Valeton fournies. Sources, prompts, atlas et corrections sont conservés
dans `design/generic-illustrated/expansion`. Le découpage et le redimensionnement
sont mécaniques. Les dix planches comparatives ont été examinées ; quatre dessins
ont été retouchés : ON-1 Clean, AIR Delay, Auto Q 8 Band EQ et Greener.

Le sélecteur « Illustration du bloc » propose les 322 références avec recherche.
Le choix est enregistré avec le bloc générique sans modifier son modèle audio ni
ses réglages. Les versions matérielles conservent leurs illustrations natives.
Les petits textes dessinés restent décoratifs : les noms et paramètres affichés
par l'application sont la référence.

## Contrôles exécutés

- Suite automatisée : 259 tests, 258 réussis, 1 ignoré, 0 échec.
- Vérification des 322 associations, des 267 fichiers PNG RGBA et des empreintes
  des sources et sorties ; pas de substitution entre originaux distincts.
- Vérification des traductions : sept langues, aucune entrée manquante ou invalide.
- Compilation TypeScript, Vite et Electron réussie.
- Contrôle d'interface isolé : sélection, sauvegarde et réouverture d'une
  illustration ; identité du modèle et réglages conservés ; illustrations natives
  HeadRush conservées ; quatre variantes HeadRush/GP-150 contrôlées.
- Aucun accès réseau tenté par le contrôle d'interface, aucune écriture matérielle
  ni modification de la bibliothèque personnelle.

Le premier contrôle d'interface avait expiré pendant une capture dans une fenêtre
Electron masquée. Le harnais désactive maintenant la limitation du rendu en
arrière-plan et borne l'attente des images. Le contrôle complet suivant réussit.
Le sélecteur charge ses miniatures seulement lorsqu'il est ouvert.

Preuves locales : `artifacts/tests-0.4.8.log`,
`artifacts/workbench-ui-7101a7ef-ca0c-4f98-a5cb-5dda6755adab/workbench-ui-smoke.json`,
`artifacts/release-0.4.8-proof.json` et `artifacts/package-0.4.8.log`.

## Installateur

`release/0.4.8/RigStudio Setup 0.4.8.exe` — 153348925 octets.

SHA-256 : `f7984d40c84788f6504dfd670b1c4bc3b86095506f40397859f2ffdf5f8ecb43`.

Vérification du paquet réussie : 504 fichiers applicatifs, 80 fichiers natifs,
5 références GP-150 ; contenu conforme à la compilation ; aucune donnée
personnelle incluse. Installateur construit et vérifié, non installé.
