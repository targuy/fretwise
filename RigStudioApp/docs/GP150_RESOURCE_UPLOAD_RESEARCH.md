# GP-150 : import et gestion des ressources NAM, IR et SnapTone

Recherche du 24 octobre 2026. Périmètre : fichiers locaux téléchargés notamment
depuis TONE3000, compatibilité, protocole, protection des slots et synchronisation.
Aucune connexion au pédalier ni écriture matérielle réalisée pendant cette étude.
Les constats du corpus USB GP-180 ne sont pas une qualification d'upload Bluetooth
sur le GP-150. Le transfert PRST déjà qualifié reste une opération différente.

## Résultat exploitable

- Les listes de presets, IR, NAM et SnapTone se lisent déjà sur le GP-150 1.1.1.
- Les commandes d'upload et leurs charges utiles sont identifiées dans le corpus.
  Une implémentation indépendante peut donc être testée hors matériel.
- Les 26 transferts NAM du corpus transportent exactement un NAMB du cache Suite,
  complété par des zéros. Une conversion spéciale « BMAN projeté » n'est pas requise.
- Aucune lecture du contenu binaire NAM/IR/SnapTone n'est qualifiée. Lire son nom
  après l'envoi ne prouve pas son contenu et ne sauvegarde pas ce qu'on remplace.
- Un import ne doit jamais remplacer silencieusement une ressource référencée.
  Il faut distinguer fichier local, dérivé converti, slot distant et dépendances.

## Capacités et formats : niveaux de preuve

La page du constructeur annonce 20 IR utilisateur, 1024 ou 2048 points, 100
SnapTone dont 50 fournis et 200 presets. Le moteur audio est annoncé à 48 kHz.
Cela ne définit pas à lui seul le format du fichier transmis. [Valeton GP-150](https://www.valeton.net/product/gp-150/)

L'annonce officielle du distributeur Hotone Japan confirme le support natif NAM
A2 Lite sur GP-150/GP-180 à partir du firmware 1.1.1. Il ne faut pas en déduire le
support natif de tout modèle A1, A2 Full ou de toute architecture NAM.
[Compatibilité NAM A2](https://www.hotone.jp/announcements/nama2allbrand)

| Ressource | Source locale | Représentation d'envoi observée | Slots et limites retenus |
| --- | --- | --- | --- |
| NAM natif | `.nam` JSON A2, sous-modèle Lite explicitement choisi | `.namb`, magic entière `0x4E414D42`, octets `42 4D 41 4E` (« BMAN »), puis zéro jusqu'à 8192 octets | Garder **1–20** pour l'usage GP-150 qualifié ; ne pas déduire 100 slots exploitables de la liste distante |
| IR | WAV, avec propriétés audio inspectées avant conversion | Échantillons signés 24 bits rangés dans des int32 little-endian ; zone fixe de 8192 octets | Protocole **0–19** ; présentation et bindings actuels RigStudio **1–20** |
| SnapTone | Profil converti, notamment fichier `.clo` VTSI | VTSI de 2696 octets dans les 7 transferts observés, puis zéro jusqu'à 8192 | **1–100** ; 0 est « None » ; ne pas réserver tous les slots 1–50 comme immuables par hypothèse |

La lecture GP-150 déjà effectuée renvoie 101 lignes pour NAM et 101 pour SnapTone,
indices 0–100. Le catalogue Suite local contient cependant seulement 20 sélecteurs
NAM A2 Lite contre 100 SnapTone. Les entrées NAM 21–100 ne prouvent ni leur capacité
d'installation ni leur sélection dans un rig. Les conserver dans l'inventaire brut,
sans proposer leur utilisation tant qu'elle n'est pas qualifiée.

Un NAM peut représenter une pédale, un ampli, ou un ampli avec cabinet. Ce rôle
n'est pas prouvé par l'extension, le slot ou un nom ressemblant. Stocker le rôle et
sa provenance ; une capture AMP+CAB remplace ampli et cabinet, sans cabinet ni IR
supplémentaire par défaut. Conserver la conception générique séparée des variantes.

## Conversion NAM : piste publique directement utilisable

TONE3000 publie `nam-binary-loader` sous licence MIT : format NAMB, chargeur,
convertisseur `nam2namb` et tests. Le conteneur porte longueur totale, position et
nombre des poids float32, bloc de modèle, métadonnées et CRC32 IEEE excluant les
octets du champ CRC. [Spécification NAMB](https://github.com/tone-3000/nam-binary-loader#file-format-overview),
[licence MIT](https://github.com/tone-3000/nam-binary-loader/blob/main/LICENSE)

Le convertisseur accepte un `SlimmableContainer` avec choix explicite `--slim`.
Il choisit un sous-modèle suivant ses seuils et propage les métadonnées communes.
Épingler version et dépendances, conserver le sous-modèle retenu et son hash, puis
comparer le binaire aux sorties Suite. La capacité générale du convertisseur ne
garantit pas que le GP-150 exécute chaque architecture produite.
[Convertisseur TONE3000](https://github.com/tone-3000/nam-binary-loader/blob/main/tools/nam2namb.cpp)

L'APK officiel Suite 2.1.0 utilise `ImportTc150Helper._importNAMBToDevice` :
validation A2, conversion native vers NAMB, refus si résultat supérieur à 8192,
puis import du clone. Le chemin étudié contient une validation `WaveNet`,
`submodels`, `max_value`, `model` et `weights`. Son contrôle textuel n'est pas un
modèle à recopier : RigStudio doit parser et borner réellement le JSON, rejeter
NaN/infini, tailles excessives et architecture inconnue avant toute écriture.

Les 26 NAMB du corpus mesurent 7980 octets, avec CRC32 correct, et correspondent
octet pour octet à au moins un fichier `.namb` du cache Suite fourni dans le même
dépôt. Les 212 octets restants sont nuls. Ce résultat porte sur ces modèles ; la
limite de 8192 n'autorise pas à tronquer un NAMB plus gros.

## IR : écart à résoudre avant livraison d'un convertisseur

L'analyse statique Android Suite 2.1.0 du chemin `Import150IRHelper` révèle un
contrôle 24 bits/44100 Hz, sinon appel de conversion WAV. La boucle transforme
trois octets PCM en valeur signée étendue sur quatre octets. Dans les cinq imports
USB disponibles, les derniers échantillons non nuls sont à l'indice 682 : 683
échantillons, puis zéro. La boucle est bornée par `0x800` octets de données source,
ce qui explique cette observation ; ce n'est pas une preuve d'une limite matérielle
de 683 échantillons.

Ne pas confondre ces trois choses : moteur annoncé 48 kHz, capacité annoncée
1024/2048 points, conversion Suite observée à 44,1 kHz avec ce tronquage. Une IR
48 kHz envoyée directement sans validation peut modifier son spectre. Une réduction
stéréo ou un rééchantillonnage implicite doit être visible et conservé dans la
provenance du dérivé. Avant d'activer l'upload IR général : comparer impulsions
contrôlées 1024/2048, fréquences, format et conversion Suite GP-150, puis qualifier
le chargement et l'audio séparément. Aucun résultat sonore n'est établi ici.

## Protocole retrouvé

Le transport BLE déjà qualifié garde l'enveloppe HT brute, sans F0/F7 ni timestamp
BLE-MIDI. La couche logique porte opération, catégorie, commande et charge utile.
Les commandes ci-dessous ne doivent pas élargir automatiquement l'allowlist native.

| Action | Commande | Preuve disponible |
| --- | ---: | --- |
| Liste IR | `0x1042` | Lecture réelle GP-150 + corpus |
| Liste SnapTone | `0x1052` | Lecture réelle GP-150 + corpus |
| Liste NAM | `0x1092` | Lecture réelle GP-150 + corpus |
| Upload IR | `0x1040` | 5 messages USB complets et leurs réponses DONE |
| Upload SnapTone | `0x1050` | 7 messages USB complets et leurs réponses DONE |
| Upload NAM natif | `0x1090` | 26 messages USB complets et leurs réponses DONE |
| Renommer IR / SnapTone / NAM | `0x1041` / `0x1051` / `0x1091` | Respectivement 1 / 1 / 2 commandes USB observées |
| Supprimer IR / clone | En-tête de record `0x1043` / `0x1053` | Sérialiseurs Android seulement ; pas de cycle complet qualifié, distinction NAM externe à établir |
| Lire ou exporter binaire d'une ressource | Non identifié/qualifié | Aucun transfert retour de ressource dans le corpus ; les symboles génériques « export » ne suffisent pas |

Pour les 38 uploads de ressources : opération `1`, catégorie `1`, longueur logique
8228 octets, charge utile 8220. Fin reçue : opération `9`, même commande externe,
sans charge utile. La charge utile contient :

| Décalage dans la charge utile | Taille | Valeur |
| ---: | ---: | --- |
| 0 | 2 | `0x1040` pour IR ; **`0x1050` pour SnapTone ET NAM** |
| 2 | 2 | `0x201C` = 8220 |
| 4 | 4 | Slot little-endian |
| 8 | 2 | Même code interne que décalage 0 |
| 10 | 2 | `0x201C` |
| 12 | 16 | Nom dans champ fixe |
| 28 | 8192 | Données puis zéro |

Point décisif : un upload NAM utilise `0x1090` à l'extérieur mais **`0x1050` à
l'intérieur**. Le builder générique VLTN utilisant la même commande partout ne
constitue donc pas une preuve d'upload NAM. Son API GP-150 expose IR et SnapTone,
pas un parcours NAM natif complet. Son contrôle après upload relit la présence
du slot dans la liste ; ce n'est pas une relecture binaire.
[Session VLTN](https://github.com/grzmol/VLTN-Tone-Studio/blob/9591679ea3c41ec56938ff5af937af6c3ba2bdef/app/src/renderer/src/gp150/lib/session.mjs),
[codec VLTN](https://github.com/grzmol/VLTN-Tone-Studio/blob/9591679ea3c41ec56938ff5af937af6c3ba2bdef/app/src/renderer/src/gp150/lib/protocol.mjs)

Les anciens textes du dépôt GP-180 parlant de 8158 octets, d'échantillons IR
16 bits big-endian ou d'une projection NAMB différente perdent un octet par
fragment. Notre décodage CRC-vérifié avec `native/gp150_protocol.py` réassemble
8228 octets et retrouve les NAMB originaux. Garder les captures comme preuve,
pas les conclusions historiques contradictoires.

## Retrouver tous les presets dépendants

Les PRST ne contiennent pas les poids NAM ou le signal IR. Le catalogue et le
compilateur actuels permettent de lire leurs références : records de 68 octets
à partir de 132, activation uint16 à +0, UID uint32 à +4.

| Référence | Module | Famille UID | Conversion vers slot affiché |
| --- | ---: | --- | --- |
| NAM A2 Lite | 3, N→S | `0x10000000..0x10000013` | `uid - 0x10000000 + 1` |
| SnapTone | 3, N→S | `0x0F000000..0x0F000063` | `uid - 0x0F000000 + 1` |
| IR utilisateur | 6, CAB | `0x0A100000..0x0A100013` | `uid - 0x0A100000 + 1`, protocole `slot - 1` |

Le mode NAM/SnapTone existe aussi à l'offset 42 uint16 ; conserver sa valeur et
signaler les incohérences. Le compilateur actuel traite les NAM et IR 1–20 mais
considère encore les autres modèles N→S comme non qualifiés pour créer un nouveau
son. L'inventaire peut protéger une référence sans prétendre savoir la compiler.

Scanner les **200 PRST enregistrés**, le buffer courant, les rigs de bibliothèque
et leurs variantes. Compter également les références bypassées : elles peuvent
être réactivées ultérieurement. Distinguer « utilisé activement », « référencé mais
bypassé » et « couverture incomplète ». Une erreur de lecture, un UID inconnu ou
une banque partiellement lue interdit de déclarer un slot « inutilisé ». Conserver
les hashes des PRST et la date de scan. Ne sélectionner aucun preset pour ce scan.

## Modèle de données et parcours recommandé

1. Import local : copie gérée immuable adressée par SHA-256, nom original, taille,
   URL TONE3000 si connue, auteur, rôle musical, preuve AMP+CAB, format et analyse.
   Ne pas déplacer ou remplacer l'original utilisateur. Dédupliquer par contenu,
   jamais uniquement par nom. Le fichier reste disponible après déplacement de
   son téléchargement initial.
2. Dérivé : conserver hash source, convertisseur/version, sous-modèle NAM,
   paramètres IR, hash et taille des octets préparés. Une transformation crée un
   nouvel objet ; elle ne remplace pas silencieusement la source.
3. Inventaire distant : identité stable du pédalier si qualifiée, modèle, firmware,
   type de ressource, slot protocole, numéro affiché, nom brut, drapeau vide, date
   et niveau de vérification. Une adresse BLE peut changer après redémarrage.
4. Association : `sourceHash`/`derivedHash` vers un slot d'un appareil précis,
   preuves et état (`déclaré`, `nom observé`, `envoi acquitté`, `contenu relu`).
   Une synchronisation des noms ne doit jamais confirmer automatiquement le hash.
5. Préparation d'envoi : montrer fichier entrant, conversion, slot choisi, ressource
   remplacée, liste des rigs touchés et capacité de récupération. Proposer d'abord
   un slot réellement vide et sans référence. Présenter les variantes internes
   et NAM côte à côte, sans rétablir une priorité automatique entre elles.
6. Confirmation spécifique : lier accord à appareil, firmware, type, slot,
   hashes candidat/ancien contenu connu, inventaire et dépendances observées. Tout
   changement invalide la confirmation. Refaire les lectures juste avant mutation.
7. Envoi exclusif : mêmes garde-fous que PRST pour délai, interface occupée,
   journal durable et absence de répétition automatique après résultat ambigu.
   Aucun rig ne doit être réécrit automatiquement pour « arranger » un remplacement.
8. Résultat : distinguer ACK transport, DONE applicatif, nom relu et contenu relu.
   Sans commande de lecture binaire, ne pas annoncer « hash vérifié sur appareil »
   ni restauration exacte. État ambigu : journal conservé, prochaines écritures
   bloquées jusqu'à résolution explicite.

## Protection d'un slot occupé

Un backup PRST ne protège pas son NAM/IR. Trois cas doivent rester visibles :

- Slot vide et non référencé, couverture complète : destination préférable.
- Slot occupé, ancien fichier exact conservé avec provenance d'installation :
  remplacement explicitement confirmé possible seulement après qualification du
  cycle de restauration de ce type de ressource.
- Slot occupé, binaire d'origine inconnu : aucune restauration exacte promise.
  Préférer un autre slot ; tant que le parcours matériel n'est pas qualifié,
  refuser l'écrasement plutôt que présenter un faux backup.

Même sans référence locale, un preset enregistré sur le GP-150 peut utiliser le
slot. Même sans référence active, un bloc bypassé peut en dépendre. Si la liste
de noms n'a pas changé mais que Suite a remplacé le fichier avec le même nom,
l'identité du contenu est inconnue. La confirmation d'un remplacement averti
n'est pas une preuve d'identité.

## Qualification préalable et tests backend

| Contrôle | Résultat exigé |
| --- | --- |
| Codec hors ligne | Recréation exacte des 38 uploads, CRCs, double en-tête NAM1050/1090 et DONE ; aucune écriture matérielle |
| Conversion NAM | Comparaison exacte NAMB Suite, contrôle du sous-modèle Lite, poids finis, taille ≤8192, échec explicite des modèles hors contrat |
| Conversion IR | Cas WAV PCM16/24/32, float, mono/stéréo, 44,1/48/96 kHz ; politique visible, bornes et comparaison Suite ; aucune copie implicite du tronquage observé |
| Dépendances | 200 presets + buffer + bibliothèque ; actifs/bypassés ; IR index0 vs affichage1 ; namespaces NAM/Snap séparés ; erreurs et UIDs inconnus rendent couverture incomplète |
| Synchronisation | Nom identique avec hash différent, slot disparu, changement d'appareil, MAC renouvelée, inventaire périmé, conflit de bindings ; aucun `confirmed=true` sans preuve appropriée |
| Transaction simulée | Pas d'effet sans confirmation exacte ; changement entre aperçu/envoi bloqué ; erreur disque avant mutation ; ACK perdu sans nouvel upload ; journal persistant après timeout |
| Qualification GP-150 réelle | Slot explicitement choisi, état précédent récupérable, preuve d'import et usage ; restauration documentée ; autorisation séparée pour toute écriture non encore couverte |

Aucun upload NAM/IR/SnapTone GP-150 réel n'est qualifié par cette étude. La lecture
actuelle des listes et le test PRST restauré ne doivent pas débloquer ces commandes.

## Sources et reproduction

- Source officielle mobile : [Valeton Suite](https://www.valeton.net/software/),
  ZIP 2.1.0 conservé dans `artifacts/research-gp150-bluetooth/` ; APK SHA-256
  `fae17be7333db04e36a3e493fe0f8d60e31e45f151f332fd69b3bae793bedf45`.
  Snapshot x64 `a9d7d4ad6f0682bef8d0ec264b4abb5f4ef599993f40921696c288ac442dfe41`.
  APK jamais installé ni exécuté ; AOTopsy 1.6.0 utilisé statiquement via Pixi.
- [Corpus GP-180](https://github.com/majabojarska/Valeton-GP180-Rev-Eng/tree/11edfe521f7d43bf9489855fdedec7dab1de8462),
  `sysex-corpus.jsonl` SHA-256
  `4873b44992409cc3982be3c243dd2653508b2cf90837728d6fa509865b289ee8` :
  8980 trames réassemblées avec le codec indépendant RigStudio. Cette recherche
  n'intègre pas de code GPL du dépôt dans l'application.
- `electron/valeton-catalog.json`, `electron/devices.ts`,
  `native/gp150_protocol.py` : catalogue, références PRST et lectures existantes.
- Rapports statiques ignorés par Git sous
  `tools/valeton_gp150_lab/reports/aotopsy/` :
  `20261024T181319291753Z-disasm-d5a98c68` (IR sérialiseur),
  `20261024T181319291753Z-disasm-f995f489` (clone sérialiseur),
  `20261024T181437054222Z-disasm-feaf5b51` (conversion IR),
  `20261024T181502127085Z-disasm-b1da40b8` (import NAMB),
  `20261024T181609027160Z-disasm-9f35dc5d` (validation A2),
  `20261024T181609035332Z-disasm-3341996c` (suppression IR),
  `20261024T181609023651Z-disasm-f61a60a6` (suppression clone).
  Chaque rapport conserve source, hash, commande bornée, sortie et absence d'accès
  matériel. Aucun code constructeur n'est copié dans RigStudio.
