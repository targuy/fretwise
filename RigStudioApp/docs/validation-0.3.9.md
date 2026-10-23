# RigStudio 0.3.9 — choix natifs et preuves de conception

Périmètre : demande utilisateur du 23 octobre 2026, correction de l'audit sur les
choix de modèles, les ressources NAM/IR, le contexte IA et leur traçabilité.
Application desktop uniquement ; aucun changement des sources parentes FretWise.

## Comportement livré

- Les noms libres des blocs ne remplacent jamais les sélecteurs natifs. Modèle,
  micro et mode simple/double requis doivent être explicites, même en bypass.
  Les lecteurs NAM/IR exigent une ressource installée ; leur double lecteur reste
  exclu tant que deux fichiers indépendants ne sont pas pris en charge.
- 275 modules HeadRush restent consultables, dont 268 proposés à l'IA. Les sept
  exclusions ont une raison explicite. Toutes les options qualifiées et tous les
  paramètres exposés restent disponibles ; le plan natif vérifie le placement.
- Fonctions musicales, équivalences documentées et orientations indicatives sont
  distinguées. Le nom de preset de bloc `PresetName`, éventuellement ancien, ne
  sert pas à déterminer l'ampli actif.
- L'enrichissement du catalogue conserve préférences, installations et corrections
  manuelles. Sauvegarde préalable de SQLite, transaction et migration idempotente.
  Aucun poids NAM ni audio IR n'est livré dans ces métadonnées.
- Dans l'inventaire personnel vérifié du Core : 30 NAM et 384 IR sont éligibles.
  Sept NAM et six IR restent non qualifiés ou contradictoires. Le contenu binaire
  installé n'a pas été comparé aux sources ; cette limite reste explicite.
- Le contexte déduplique les données sans couper une liste de choix. La requête
  Back in Black effectivement envoyée occupe 331628 octets, sous 524288 octets.
  Dépassement du contexte ou du budget d'archive : refus avant appel facturé.
- Chaque bloc possède raison et alternative qualifiée, ou justification de leur
  absence. Les aliases d'instance identiques ne comptent pas comme alternatives.
  Requête, réponse, catalogue, ressources et résultat sont archivés localement.
  Une génération native n'est acceptée qu'après compilation locale ; une conception
  générique ne prétend pas avoir passé une validation native.
- La revue des choix affiche les modèles réellement sélectionnés, y compris le
  second modèle actif, et signale une modification du rig depuis sa génération.
- L'aperçu NAM/IR fonctionne également après suppression du rig chargé, lorsque
  le Core déclare explicitement une sélection vide et propre. Identité partielle,
  état inconnu, changement pendant lecture et dialogue ouvert restent refusés.

## Essai réel Back in Black

Deux appels réels avec la configuration IA locale existante. Le premier a été
rejeté et archivé : mode simple/double omis par le fournisseur. La carte explicite
des champs obligatoires a été renforcée ; aucun réglage n'a été injecté dans la
réponse pour la faire passer. Le second résultat a été accepté, puis revalidé avec
les derniers contrôles d'alternatives.

La consigne conserve la référence musicale demandée par l'utilisateur, JCM800 et
Marshall 4x12, sans l'assimiler à une preuve du matériel exact du disque.

| Étage | Fichier retenu | Réglages proposés |
|---|---|---|
| Ampli seul | `Neural Amp Modeler/User/MarshallJCM800.nam` | Single, entrée 0 dB, sortie −3 dB, Normalize, EQ 4,5 / 5,5 / 5,2, gate −80 dB |
| Baffle | `Impulse Responses/HeadRush/60s412A/60s412A_57_Balanced.wav` | Single, mix 100 %, coupe-bas 85 Hz, coupe-haut 7500 Hz |

Alternatives discutées : `MarshallPlexiCrunch.nam` et `60s412A_57_Bright.wav`.
Présence des chemins relue sur le Core ; plan natif sans erreur ni avertissement
avec cet inventaire. Nom de destination prévu : `#RS Back in Black QA`.

Trace locale : `cf0556fa-f1b7-46c8-ac77-af4622b1dcd7`.
Preuves privées non versionnées dans `artifacts/back-in-black-0.3.9/` : réponse
archivée, rig, binding, choix, inventaire, validation et vérification du moteur
empaqueté. La base personnelle reste inchangée ; l'essai utilise une copie.

L'aperçu complet depuis le moteur du paquet reste **non validé** sur l'état final
du Core. Après les manipulations confirmées par l'utilisateur, deux lectures
indépendantes renvoient encore `loadedID=""`, `loadedName=""`, `dirty=true`.
Les états avant/après chaque essai sont identiques. Le moteur refuse cet état ;
aucune sauvegarde, sélection forcée ou application du nouveau rig n'a été tentée.
La validation du plan avec inventaire et la présence des fichiers restent acquises ;
elles ne sont pas présentées comme une qualification du transfert ou du son.

## Livraison et limites

Validation automatisée : 190 tests TypeScript réussis, un test de liens symboliques
ignoré sous Windows ; 41 tests natifs réussis. Construction TypeScript/Electron,
contrôle des sept langues et vérification visuelle de l'éditeur et des traces.

Installateur NSIS Windows x64 : `release/0.3.9/RigStudio Setup 0.3.9.exe`.
SHA-256 : `1d14932527456477b4b32531ac8707c9a7eb82572776dd364b3475874bdab549`.
Version et contenus de l'archive comparés aux fichiers construits ; moteur natif
et ses notices contrôlés par empreinte. Les 200 références GP-150 et leur
inventaire de 40 ressources restent inclus. Les octets natifs et des références
sont préservés par Git, sans conversion automatique de fins de ligne.

Les contrôles couvrent formats, sélecteurs, placement, présence de fichiers et
interface. Aucune écriture ni écoute du nouveau rig : la qualité sonore et la
persistance après transfert ne sont pas revendiquées. La version installée en
cours reste ouverte ; la migration sera appliquée au lancement de 0.3.9 après
installation et sauvegarde automatique de la bibliothèque.
