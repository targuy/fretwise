# HeadRush Core — faits du manuel v5.2.0, avec pages

> Relevé du 21 octobre 2026 depuis le guide utilisateur officiel.
> Source locale, non versionnée : `docs/HeadRush_Core_User_Guide_v5.2.0.pdf`, 12 468 324 octets,
> SHA256 `15ef7bcb8a5c60485c5fc63db6eb5db51536d748022cd2d6960225356fa0d206`,
> `Last-Modified` 7 octobre 2026, téléchargé depuis
> [cdn.inmusicbrands.com](https://cdn.inmusicbrands.com/Software/SGEE/52/HeadRush%20Core%20-%20User%20Guide%20-%20v5.2.0.pdf).
> Fiche de référence du musicien :
> [Manuel headrush (Notion)](https://app.notion.com/p/Manuel-headrush-3c6d399a325b81d68931ef179bd6a8df),
> qui conserve le 5.1.0 en archive. 81 pages ; les numéros ci-dessous sont ceux
> imprimés dans le PDF.
>
> **Ce document décrit l'interface tactile du constructeur, pas l'API HTTP locale.**
> Il règle des questions de **conception**. Pour ce que l'API fait réellement — y
> compris les écritures `/Evil/Engine/FootSwitch` déjà exécutées et vérifiées —
> voir [la surface HTTP exercée](headrush_http_api.md), qui corrige l'impression
> que ces écritures resteraient à découvrir.

## 1. Modes de pédalier — §4.5, pp. 29–30

Cinq boutons physiques, cinq modes, et le mode survit à l'extinction.

| Mode | Boutons utiles | Second banc |
|---|---|---|
| **Stomp** | les 5 : blocs **ou scènes** | maintenir le bouton 1 (`—BANK A/B`) |
| **Hybrid** | les 3 du milieu : blocs **ou scènes** | maintenir le bouton 1 |
| 3-Rig | les 3 du milieu : rigs | bouton 1 / bouton 5 pour la page précédente/suivante |
| 5-Rig | les 5 : rigs | boutons 2+3 / 3+4 simultanés |
| Setlist | les 3 du milieu : setlists | bouton 1 / bouton 5 |

Gestes déjà pris en Stomp, et donc indisponibles pour une assignation :

- **maintien du bouton 1** → bascule de banque A/B ;
- **maintien du bouton 2** (`—VIEW`) → menu des modes, plus les raccourcis
  DRUMS, METRO, MIC DRY, UN(LOCK), EXIT sur les boutons de ce menu ;
- **boutons 2+3 simultanés** → rig précédent ; **3+4** → rig suivant ;
- maintien du bouton 4 → Looper, sauf si ce bouton est réglé en `Momnt` (§4.6.1).

**Correction pour FretWise.** Les cinq appuis simples restent disponibles : ce
sont les **maintiens** et les **paires** qui sont réservés, pas un bouton entier.
Le générateur actuel réserve le bouton 5 et n'utilise que 1–4 ; cette réservation
n'est pas imposée par le manuel.

## 2. Hardware Assign — §4.6, pp. 31–32

**Les réglages Hardware Assign font partie du rig** : ils exigent une sauvegarde
(p. 31). C'est la confirmation du `scope: "rig"` employé par le compilateur.

Au niveau du rig : couleur, `Tempo` en `Current` ou `Fixed`, `MIDI PROG`, et
`MIDI SEND` (jusqu'à 5 messages à l'ouverture du rig).

> « Note that MIDI program change numbers 0–127 correspond to rigs 1–128 »
> (p. 31) — l'écran affiche 1–128 pour les valeurs natives 0–127, exactement
> l'écart que `plan.py` documente déjà.

**Les dix cases** du coin inférieur gauche « represent the 2 footswitch banks of
HeadRush Core when in Stomp Mode or Hybrid Mode » (p. 32). C'est l'origine des
dix jeux de propriétés `ModeNew{N}`, `Scene{N}_{slot}_Mode`, `FootSwitchText{N}`
observés pour N = 1..10 : **une case par assignation, deux banques**. Les scènes
7/8 de Scratch et la SCENE 6 de `Test nam` relevées en banque B restent
cohérentes avec 1–5 = A et 6–10 = B ; l'ordre exact reste une déduction.

Assignable : « any switch-based parameters (ones with only two states) to any of
the footswitches—regardless of their location in the signal chain », plus des
contrôles Looper, Metronome et Practice Tool. Donc une assignation ne vise pas
seulement le `On` d'un bloc.

Trois comportements par assignation (p. 32) :

| Réglage | Comportement documenté |
|---|---|
| `Latch` | chaque appui active ou désactive le bloc |
| `Momnt` | actif pendant l'appui, inactif au relâchement ; **désactive la fonction de maintien du bouton** (exemple donné : le Looper du bouton 4) |
| `Scene` | chaque appui active ou désactive une scène |

Un bouton peut aussi émettre jusqu'à 5 messages MIDI à l'appui et au relâchement.
Deux assignations s'échangent par glisser-déposer ; le texte affiché au-dessus du
bouton est éditable.

## 3. Scènes — §4.6.2, p. 33

C'est la page la plus importante pour le lot L4. La scène fait **deux** choses :

> « turn multiple blocks on or off **or change multiple presets for a block** in
> each rig using one footswitch press »

Surface complète d'une scène, par l'éditeur :

| Élément | Valeurs |
|---|---|
| chaque modèle du rig | `On` / `Off` / `No Change` |
| `Preset` par bloc | un preset de bloc à charger quand la scène s'active — « you change the parameters of a block by selecting a scene » |
| `Doubling Switch` | `A` / `B` / `No Change`, pour un Switch-Doubling |
| `Path Switch` | `A` / `B` / `No Change`, pour une chaîne scindée |
| `MIDI Out` | jusqu'à 5 messages à l'activation |
| couleur | choisie en bas de l'écran |
| nom | le texte affiché dans l'indicateur du bouton |

**Second état documenté.** « To toggle between 2 scenes on 1 footswitch : tap the
+ located next to Switch State 1, to add a second state », avec sa propre couleur
de LED. La bascule à deux états sur un seul bouton est donc une **fonction
officielle**, pas une hypothèse. Cela ne dit rien de `createNewSceneState` ni
d'aucune écriture : l'initialisation par l'API reste inconnue, et deux scènes
distinctes restent l'alternative éprouvée.

## 4. Doubling — §4.1.4, p. 12

- **Stereo-Doubling** : deux amplis, baffles ou IR placés gauche/droite dans un
  seul emplacement, **tous deux actifs en permanence**.
- **Switch-Doubling** : deux dans un seul emplacement, on bascule entre le haut
  et le bas. **Exige une assignation de bouton**, catégorie `Signal Chain` :
  - `Doubling: A <Switch> B` — un seul bloc doublé : alterne haut/bas ;
  - `Both: A-B-C-D` — **deux** blocs doublés, un par voie d'une chaîne scindée :
    alterne les quatre combinaisons en **round-robin**.

Cela règle l'inconnue « portée exacte du contrôle Doubling avec plusieurs blocs »
de la spécification de performance : avec deux blocs doublés sur voies séparées,
un bouton parcourt A-B-C-D.

## 5. Queues de delay et de réverbération — §4.1.3, p. 11 et §4.4.2, p. 24

Deux spillovers distincts : d'un rig vers le suivant, et au bypass d'un effet.
Réglage global `Tail` sur l'écran principal, plus un `Tails` par effet, les deux
indépendants. **Inopérant si une boucle d'effets est utilisée ou si l'USB Audio
est activé** (p. 11).

Et l'avertissement décisif, p. 24 :

> « Reverb/Delay Tails are unavailable for rig switching when **any type of NAM
> block** is present in your rig. You may find using the Switch Doubling feature
> useful if you would like Reverb and Delay tails to continue while switching
> between different NAM captures. »

**Conséquence directe sur la stratégie au pied.** La banque `#foot` du 20 octobre
change de **rig** par Program Change, et ses 15 rigs contiennent un NAM : ces
changements coupent donc les queues. Garder les queues exige de rester dans le
même rig — scènes, ou Switch-Doubling entre captures. Le manuel recommande
lui-même le second.

## 6. Captures NAM — §4.4.2, pp. 23–24

Paramètres : `Model`, `Input` et `Output` (−20 à +20 dB), `Calibrate Input`
(désactivé si le fichier n'a pas de métadonnées), `Output Mode`
`Raw` / `Calibrated` / `Normalize`, `Gate` + seuil (−100 à 0 dB), `EQ` +
`Bass`/`Middle`/`Treble` (0–10), `Mode` `Full` / `Lite`.

Ces noms correspondent aux propriétés relevées sur l'appareil : `OutputMode`
entier 0..2 pour Raw/Calibrated/Normalize, `LightMode` booléen libellé Full/Lite.

**Budget par rig, texte du manuel :**

- jusqu'à **2 captures A2 Full**, soit par 2 blocs A2 distincts, soit par Stereo
  Doubling ou Switch Doubling **dans un seul bloc A2** ;
- jusqu'à **4 captures A2 Lite**, par Stereo ou Switch Doubling **sur 2 blocs A2
  distincts** ;
- **1 capture A1** (Standard, Lite, Feather ou Nano) en natif.

**Bascule Lite forcée**, le réglage `Mode` devenant indisponible, dans trois cas :
plus de 2 captures NAM chargées dans le rig ; un effet stéréo (réverbe, delay)
placé **avant** 2 blocs NAM séparés ; une capture A1 chargée.

Le contrôle du lot L3 doit donc compter les captures **chargées**, pas les blocs,
et connaître la position d'un effet stéréo dans la chaîne. Le compte seul ne
suffit pas : la règle Lite dépend aussi de l'ordre des blocs.

## 7. Niveau par bloc — §4.4.2, p. 28

Chaque bloc ampli, baffle, IR, clone et effet possède une **seconde page** :
`Input Gain` et `Output Gain` de −12,0 à +12,0 dB, un égaliseur 4 bandes avec
fréquence, gain, qualité et mode Shelf/Cut, `Block Mix` et `Phase Invert`.

C'est le levier de niveau que la spécification exige de séparer de la saturation
(§3.3, `level_role` contre `gain_character`) : un solo plus fort se règle par
l'`Output Gain` du bloc, pas par son drive. Le générateur ne produit aujourd'hui
aucun contrôle de ce type.

Presets de blocs, §4.4.3, p. 28 : `Save` écrase le preset courant,
`Save New Preset` en crée un nommé. Un preset est donc identifié par son nom,
ce qu'une scène peut rappeler (§3 ci-dessus).

## 8. MIDI entrant — §4.23, pp. 71–72

Table du manuel, extraits utiles :

| CC | Action | CC | Action |
|---|---|---|---|
| 1 | pédale d'expression externe | 20 | **banque de boutons A/B** |
| 12 / 13 | tempo global − / + | 21–30 | **Scène 1 à 10** |
| 14 | interrupteur de pédale externe A/B | 49–53 | **Bouton 1 à 5** |
| 16 / 17 | rig précédent / suivant | 64 | tap tempo |
| 18 / 19 | banque précédente / suivante | 75–88 | **bascule des blocs 1 à 14** |

`CC_BYPASS_BASE = 74` dans `chain.py` est donc confirmé par le manuel 5.2, et
non plus seulement par le 5.1.

**Ouverture pour le lot L5.** Les dix scènes sont adressables **directement** en
CC 21–30, et la banque A/B en CC 20. Le M-Wave Chocolate, qui n'émet aujourd'hui
que des Program Change de changement de rig, peut donc rappeler des scènes **sans
changer de rig**, donc sans couper les queues (§5). Les quatre banques × quatre
boutons du pédalier n'ont pas à être dépensées uniquement en PC.

## 9. Ce que le manuel ne règle pas

Le manuel décrit l'écran tactile. Restent inconnues — en tenant compte de ce que
l'API a déjà fait, détaillé dans [la surface HTTP](headrush_http_api.md) :

- la sémantique exacte de `createNewSceneState(int, int)` et l'initialisation du
  second état par écriture ;
- le rappel direct de l'état 2, et la mémoire de l'alternance après le rappel
  d'une autre scène ;
- la correspondance exacte entre les indices d'assignation 1..10 et les banques
  A/B, déduite mais non écrite dans le manuel ;
- la charge DSP réelle, les transitions audio mesurées et le comportement au
  redémarrage ;
- le fait qu'une propriété relue vaille confirmation d'une écriture : `dirty` ne
  prouve pas une sauvegarde, et `FootSwitchOn{N}` ne vaut pas « scène active »,
  comme la SCENE 6 l'a montré le 19 octobre.
