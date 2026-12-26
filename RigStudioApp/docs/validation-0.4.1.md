# RigStudio 0.4.1 — correction des commandes desktop

## Incident reproduit

Dans la 0.4.0 installée, le bouton « Créer les deux variantes » appelait
`generateVariants`, mais le preload Electron refusait cette commande avant de
transmettre la requête au processus principal. L'erreur « Action inconnue. » était
affichée en haut de page, hors écran lorsque l'utilisateur était dans la section
d'adaptation. Aucun appel IA ne commençait.

Trois autres nouvelles commandes étaient affectées : `setPreferredRig`,
`exportHistory` et `resolveValetonSettings`. Le client et le moteur possédaient
bien les 32 commandes ; la liste du preload n'en autorisait que 28. L'archive
de l'installation active correspondait au paquet 0.4.0 livré, excluant l'hypothèse
d'une ancienne interface installée.

Le précédent smoke Electron contrôlait l'édition de variantes préchargées. Il
ne cliquait pas sur la création de variantes et ne détectait donc pas ce défaut.

## Correction

- Autorisation explicite des quatre commandes dans la passerelle desktop.
- Conservation du refus des commandes inconnues ; aucune ouverture générale de l'IPC.
- Notifications de succès et d'erreur fixes, fermables et accessibles, visibles
  depuis la section où l'action a été lancée, sans déplacer la chaîne.
- Nouveau test du preload compilé : chaque commande réellement déclarée par le
  client doit traverser la passerelle et posséder un gestionnaire principal.
  Ce test échoue avec « Desktop preload blocks generateVariants » avant correction,
  puis passe après correction. Les commandes inconnues restent refusées sans IPC.

Les algorithmes d'adaptation et codecs ne changent pas. Aucune écriture de pédalier,
aucune modification de bibliothèque personnelle et aucun appel IA payant n'est
nécessaire à la reproduction et à la vérification de cette correction.

## Vérification

- **232 tests réussis, 1 ignoré, 0 échec**, journal `artifacts/tests-0.4.1.log`.
- Compilation TypeScript, interface et processus Electron réussie.
- Clic réel dans Electron sur « Créer les deux variantes », d'abord GP-150 puis
  HeadRush, depuis une conception Satisfaction synthétique : quatre nouvelles
  adaptations enregistrées, tracées et compilées nativement. Aucun résultat
  d'adaptation n'est préchargé dans ce test.
- Seule la réponse HTTP du fournisseur est simulée ; l'interface, le preload,
  le dispatcher, le moteur, les compilateurs et SQLite sont réellement exécutés.
  La bibliothèque est isolée, les clés synthétiques, le réseau externe et les
  commandes matérielles interdits. Aucun appel IA payant.
- Indicateur d'attente et interface verrouillée observés pendant la création.
- Préférences créées par clic et conservées après réouverture ; lecture de
  l'historique vide et résolution des six paramètres GP via le vrai preload.
- Deux erreurs fournisseur 503 simulées : notification visible dans la fenêtre,
  erreurs par variante visibles, quatre variantes existantes conservées.

Rapport :
`artifacts/adaptation-actions-ui-f22e026c-9655-4d44-bf97-1b3c913c0454/adaptation-actions-ui-smoke.json`.
Captures : `valeton-generated-and-preferred.png`, `headrush-generated-and-preferred.png`
et `provider-failure-visible.png` dans le même dossier.

La génération musicale réelle et les aperçus HeadRush connectés restent couverts
par la campagne 0.4.0. Ce correctif vérifie le chemin desktop manquant, sans nouvelle
qualification sonore ou écriture sur appareil.

```powershell
pixi run test
pixi run test-adaptation-actions-ui
pixi run package
pixi run node scripts/verify-release.mjs
```

## Installateur vérifié

- Fichier : `release/0.4.1/RigStudio Setup 0.4.1.exe` (131 773 136 octets).
- SHA-256 : `b78c2ee654056da284947512c5c12ddddfbb3498812d07b533b3db2929836ec4`.
- Les 5 fichiers applicatifs, 80 fichiers natifs et 5 références du paquet
  correspondent aux fichiers construits. Aucune bibliothèque ni configuration
  personnelle incluse. Preuve : `artifacts/release-0.4.1-proof.json`.
- Moteur natif déplacé et exécuté isolément : validation réussie, aucun appel
  matériel. Preuve :
  `artifacts/native-isolation-33c8d177-f23c-433c-8182-04f4f85b3903/proof.json`.
- Installateur produit, sans remplacer l'application ouverte chez l'utilisateur.
