# Calibration et niveaux des captures NAM

## Ce que RigStudio conserve et applique

Depuis 0.4.34, chaque import local ou téléchargement NAM analyse les métadonnées
du fichier exact, identifié par SHA-256. Le téléchargement conserve aussi une
copie distincte du texte de son auteur sur TONE3000. Les descriptions et rôles
choisis manuellement, les octets du NAM et les réglages d’ampli capturés restent
conservés.

Les données retenues sont `input_level_dbu`, `output_level_dbu`, `loudness`, et
les éventuelles consignes explicitement libellées en gain d’entrée/sortie dB.
`metadata.gain` est un indice de compression, pas un potentiomètre ni un gain dB.
Un texte « gain level 2, bass 2.5, master 5 » décrit les positions déjà capturées ;
RigStudio ne les ajoute pas aux réglages du lecteur.

La fiche **Calibration et niveaux** dans NAM & IR montre valeurs, unités,
extraits, source et limites. Les NAM actifs embarqués dans les presets TONE3000
sont aussi inspectés depuis la source immuable ; un autre modèle du cache ne
peut pas remplacer silencieusement le modèle actif.

Pour un conteneur NAM A2, le moteur officiel applique les métadonnées racine au
DSP principal. Les sous-modèles ont leurs propres niveaux, conservés comme
preuves de variante ; leurs différences ne sont pas un conflit avec la racine.
Un niveau absent à la racine n’est jamais hérité d’un enfant, même si tous les
enfants portent la même valeur. Un enfant exporté comme fichier autonome devient
une nouvelle racine et est analysé comme tel.

Le bouton **Rechercher les niveaux et corriger les rigs** relit les fichiers et
les descriptions des URLs TONE3000 déjà documentées. L’API authentifiée est
utilisée en priorité, avec repli HTML public validé. Il n’existe aucune recherche
par nom approximatif ni déduction de calibration depuis une photo. Les URLs
identiques sont interrogées une seule fois par opération. Une page actualisée
sans preuve liant le modèle et les octets reste une indication de pack.

## Référence physique, gain et normalisation

`input_level_dbu` est la référence analogique d’envoi du créateur pour une
sinusoïde 1 kHz à 0 dBFS crête. `output_level_dbu` décrit la référence de retour.
La compensation théorique d’entrée est :

```text
gain d’entrée dB = référence effective de l’interface dBu − référence du NAM dBu
```

Une capture à 18 dBu ne demande donc pas un gain de +18 dB. Le gain matériel,
le pad et le canal utilisé influencent la référence de l’interface. `loudness`
sert à normaliser la sortie dans le lecteur ; ce n’est ni une mesure LUFS du jeu
actuel ni une garantie d’absence d’écrêtage. Aucune compensation de loudness
n’est ajoutée quand le lecteur normalise déjà la sortie.

## Application par cible

| Cible | Comportement automatique qualifié |
| --- | --- |
| HeadRush Core, NAM primaire unique | Active `CalibrateInput` lorsque l’entrée du bloc est neutre, que les contrôles sont qualifiés et que les données ou l’emplacement confirmé autorisent la délégation native. Le constructeur gère la référence du matériel. Sans métadonnées adaptées dans le fichier chargé, ce contrôle reste sans effet. |
| HeadRush, gains manuels ou doublage | Conserve entrée non nulle, doublage, seconde instance opaque, EQ, gate, mode et niveau de sortie. Les cas non qualifiés apparaissent dans le rapport. |
| Trims explicites d’auteur | Applique seulement une instruction liée au fichier exact et à un contrôle dB qualifié, présent et neutre. La calibration native et la normalisation ne doivent pas déjà effectuer la correction. Une description de pack ou ambiguë ne suffit pas. |
| GP-150 | Conserve les métadonnées dans le NAMB. Aucune formule dB vers Gain/VOL 0–100 n’étant qualifiée, les potentiomètres restent conservés. |
| TONE3000 logiciel | Conserve les métadonnées et les valeurs du preset. La calibration de l’interface reste dans les paramètres du plugin. Aucun chiffre par défaut n’est injecté dans le preset. |

Chaque correction conserve les seuls contrôles modifiés, leur valeur précédente,
leur valeur appliquée, la source et son empreinte. Une nouvelle ouverture ne
cumule pas le gain. Un réglage changé manuellement après correction est conservé.
Un changement de fichier ou une contradiction nécessite une vérification.

## HeadRush utilisé comme interface USB pour le PC

Le cas du propriétaire de cette installation est HeadRush Core en interface
audio, sans effets côté HeadRush, puis TONE3000/REAPER sur PC. La calibration du
NAM exécuté dans le Core ne prouve pas la référence numérique du canal USB reçu
par le plugin. Le manuel distingue canaux traités et secs. Choisir la guitare
sèche, contrôler le gain d’entrée et éviter une double écoute directe/logicielle
ou un retour de sortie vers l’entrée à réamplifier.

Les niveaux +18 dBu des sorties ligne du Core ne constituent pas sa référence
d’entrée guitare USB. Les sources constructeur consultées ne donnent pas une
valeur suffisamment qualifiée pour l’inscrire automatiquement dans TONE3000.
RigStudio indique cette limite ; utiliser la valeur constructeur vérifiée ou une
mesure, puis activer la calibration dans les paramètres du plugin. Les valeurs
communautaires non vérifiées ne sont pas appliquées.

## Sauvegarde et livraison des réglages

Au démarrage, l’analyse locale actualise les fiches et applique les corrections
qualifiées aux rigs enregistrés, après sauvegarde exclusive et vérifiée de la
bibliothèque (`library.sqlite.before-nam-calibration-v1-<empreinte>`). Une panne
de maintenance laisse l’application ouverte et un avertissement dans le rapport.
Les imports futurs analysent les fichiers automatiquement sans modifier un rig
dont un brouillon pourrait être ouvert. Les nouveaux rigs reçoivent la politique
au moment de l’enregistrement ; l’analyse explicite exclut le brouillon courant.

Le rapport distingue fiches d’inventaire examinées et faits tirés de fichiers
réellement disponibles. Une délégation native par chemin confirmé n’est pas une
preuve de lecture binaire du fichier sur le pédalier. Les corrections de cette
fonction portent sur les rigs de RigStudio : réexporter ou renvoyer le rig pour
changer l’appareil. La fonction ne déclenche aucun transfert matériel ni écoute.
Une validation de données ne prouve pas la suppression d’un sifflement ; feedback,
monitoring, saturation d’entrée et capture bruitée demandent une vérification audio.

## Sources primaires

- [Guide de calibration TONE3000](https://www.tone3000.com/guides/nam-calibration)
- [FAQ HeadRush : calibration des profils NAM](https://inmusicsupport.freshdesk.com/en/support/solutions/articles/69000884452-headrush-x-tone3000-understanding-calibration-data-in-nam-profiles)
- [Spécification du fichier NAM](https://github.com/sdatkinson/neural-amp-modeler/blob/main/docs/source/model-file.rst)
- [Définitions de niveaux du moteur NAM](https://github.com/sdatkinson/NeuralAmpModelerCore/blob/main/NAM/dsp.h)
- [Chargement et application des métadonnées racine](https://github.com/sdatkinson/NeuralAmpModelerCore/blob/main/NAM/get_dsp.cpp)
- [Conteneurs et variantes internes NAM](https://github.com/sdatkinson/NeuralAmpModelerCore/blob/main/NAM/container.cpp)
- [Traitement des niveaux dans TONE3000](https://github.com/tone-3000/tone3000-plugin/blob/main/plugin/src/Processor.cpp)
- [Guide utilisateur HeadRush Core v5](https://cdn.inmusicbrands.com/Software/SGEE/5/HeadRush%20Core%20-%20User%20Guide%20-%20v5.0.0.pdf)
