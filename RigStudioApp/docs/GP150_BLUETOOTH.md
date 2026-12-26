# GP-150 Bluetooth : architecture et qualification

Spécification produit : demande du 24 octobre 2026 et contrat
[CONTRACT.md](../CONTRACT.md). Cette fonction ajoute la détection, la lecture, un
test temporaire avec restauration et l'enregistrement permanent explicitement
confirmé d'une adaptation GP-150. Depuis 0.4.17, elle inclut aussi l'envoi de
fichiers locaux NAM, IR et SnapTone : voir
[protocole, formats et limites](GP150_RESOURCE_UPLOAD_RESEARCH.md).

## Chemin d'exécution

`ValetonBluetoothPanel` → client typé → preload autorisé → IPC Electron →
`ValetonBluetooth` → worker natif embarqué → Bleak → GP-150.

- `gp150.scan` lit les annonces Bluetooth, sans connexion.
- `gp150.inventory` lit les noms de presets, NAM, IR et SnapTone.
- `gp150.read` lit les octets d'un preset sans le sélectionner. L'interface ouvre
  une copie éditable ; l'utilisateur décide de l'enregistrer dans sa bibliothèque.
- `gp150.test` compile l'adaptation ouverte avec le compilateur PRST existant,
  puis teste sa copie temporaire `RSTEST` sur le slot choisi de 0 à 199. Il faut
  une confirmation explicite. La conception et le nom du rig local restent intacts.
- `gp150.save` compile l'adaptation ouverte avec son nom d'export et l'enregistre
  sur le slot choisi de 0 à 199, après confirmation explicite. Le preset reste
  chargé sur le GP-150 après une réussite vérifiée. Le test temporaire reste une
  action distincte ; il ne remplace pas cette commande.
- `gp150.resource.inspect` valide le fichier local, sans ouvrir le Bluetooth.
- `gp150.resource.preview` conserve une copie source, la conversion et les
  200 presets, relève les dépendances et exige une copie récupérable avant de
  proposer le remplacement d'un fichier occupé.
- `gp150.resource.apply` vérifie l'aperçu, effectue un seul envoi, puis relit
  le nom et le slot. Le contenu audio distant n'est pas téléchargeable par ce
  protocole qualifié : aucune comparaison binaire n'est annoncée.

Le processus principal choisit le répertoire de preuve `valeton-bluetooth` sous le
répertoire de données RigStudio. Aucun chemin fourni par le renderer n'est utilisé.
La lecture complète synchronise les noms et emplacements dans la bibliothèque,
en conservant les descriptions et rôles personnels des associations reconnues.
Elle retire la confirmation des emplacements absents ou remplacés et garde les
nouvelles observations non qualifiées pour l'IA. Les opérations Bluetooth ne
sauvegardent pas de rig dans SQLite et ne modifient pas les sources PRST installées.
Enregistrer un rig dans la bibliothèque locale et dans le GP-150 reste distinct.

## Protocole et provenance

`native/gp150_protocol.py` implémente le framing HT/SysEx, CRC, fragmentation,
réassemblage et échanges bornés. `native/gp150_ble.py` adapte ces échanges à la
caractéristique propriétaire `0000af40-0000-1000-8000-00805f9b34fb` ; la présence
simultanée de BLE-MIDI ne signifie pas que cette fonction utilise le service MIDI.

La séquence observée compatible GP-150 1.1.1 est la négociation, puis la lecture du
buffer courant (`PATCH 3011`, arguments `FFFF01`), puis les réglages globaux. La
requête `STATE 1070` n'est pas utilisée pour l'initialisation : sur cet appareil,
elle est acquittée sans fournir la réponse attendue. L'identité produit est vérifiée
dans les octets du preset GP-150 (`0x1500`) et son CRC.

Les messages complétés sont dédupliqués sur les huit dernières séquences. Un renvoi
de fragment ne peut viser que l'échange actif ; un ancien upload ne reste pas
disponible pour être réémis pendant la restauration. Toutes les comparaisons portent
sur les 1128 octets PRST canoniques. La longueur d'enveloppe de transport est
normalisée en longueur de fichier, sans modifier les paramètres sonores.

Le code du connecteur appartient au projet. Les observations du protocole et de
l'initialisation ont été confrontées aux captures réelles et à l'inspection de
l'application constructeur ; aucun exécutable constructeur ni implémentation
d'éditeur GPL n'est intégré. Bleak et les composants WinRT nécessaires sont
embarqués avec leurs licences exactes. Voir
[les notices natives](../native/THIRD_PARTY.md). Le manifeste de build contient les
empreintes des trois modules GP-150 et de leurs entrées de construction.

## Inventaire et sélection des captures

L'appareil observé renvoie 200 presets (0–199), 101 enregistrements NAM (0–100),
101 enregistrements SnapTone (0–100), et 20 enregistrements IR (0–19). Une ligne
rapportée n'est pas la preuve qu'un fichier jouable occupe cet emplacement.

Le bridge conserve les indices bruts. Seuls les NAM non vides des slots 1–20
reçoivent `rigSlot`, plage déjà qualifiée par le compilateur PRST. Les lignes NAM
21–100 ne deviennent pas de nouveaux slots utilisables. La synchronisation conserve
l'indice brut IR 0–19 et expose sa correspondance explicite avec les slots 1–20
de la bibliothèque. Elle rapproche les références connues par emplacement et
libellé compatible, ou par libellé exact unique ; les cas ambigus créent une
observation non qualifiée. Les SnapTone 1–100 restent inventoriés séparément et
exclus des lecteurs NAM et de la génération IA.

La lecture fournit des noms et des indices, pas les fichiers audio, leurs empreintes,
leur licence ou leur rôle acoustique. La qualification `amp`, `cab` ou `amp_cab`
reste celle de la bibliothèque. Une capture `amp_cab` sélectionnée exclut l'ajout
automatique d'un cabinet ; ce comportement appartient au moteur de conception et au
compilateur, et non à la simple détection Bluetooth.

## Transaction de test et reprise

`native/gp150_transaction.py` refuse un état courant modifié, inconnu, ou différent
du preset enregistré. Il sauvegarde le slot cible et le preset initialement chargé
dans des fichiers nouveaux, vidés sur disque, puis relit ces états avant mutation.

Avant l'upload, un marqueur exclusif `pending-gp150.json` enregistre les chemins,
slots et empreintes. Il est global au connecteur : le GP-150 observé change d'adresse
Bluetooth après redémarrage. Un verrou limité au MAC pourrait donc être contourné
accidentellement. Les anciens marqueurs `pending-*.json` bloquent aussi une nouvelle
écriture, temporaire ou permanente.

Le candidat est envoyé une seule fois, relu en mémoire, sélectionné et relu dans le
buffer courant. Dans tous les cas après entrée en transaction, la restauration
tente un unique upload de la sauvegarde, une relecture, le retour au preset initial
et une dernière relecture du slot cible. Un ACK seul n'établit aucune réussite.
Une réponse perdue n'entraîne jamais le renvoi automatique du candidat.

Les résultats distinguent `verified`, `deviceRestored` et `selectionRestored`.
`restored` exige les deux restaurations. Le rapport durable contient les preuves
matérielles. La réponse ajoute `recoveryRequired` et `pendingPath` si la preuve ne
peut pas être publiée ou le marqueur supprimé : même avec `restored=true`, `ok=false`
et une nouvelle écriture reste bloquée. Le chemin de la sauvegarde est conservé dans
la réponse ; un rapport non publié n'est pas présenté comme disponible.

Une erreur avant toute mutation peut être explicitement signalée comme préflight
sans écriture ; elle permet de corriger la connexion et recommencer. Une erreur
indéterminée après soumission conserve le verrou. La fermeture normale de RigStudio
est empêchée pendant le test et sa restauration. Les traces radio facultatives ne
doivent jamais empêcher une restauration si leur écriture locale échoue.

Il n'existe pas de bouton pour effacer aveuglément le marqueur ou réessayer une
écriture incertaine. Une restauration non confirmée nécessite une récupération
contrôlée depuis la sauvegarde, puis une vérification séparée. Ne pas supprimer les
preuves pour débloquer artificiellement le connecteur.

## Enregistrement permanent

L'action permanente exige une adaptation GP-150 valide, un nom et un slot explicites,
un produit vérifié et aucune transaction incertaine. Depuis la version 0.4.38,
les modifications du preset courant ne doivent pas être enregistrées sur la pédale
avant l'envoi. RigStudio conserve trois copies locales durables : le slot remplacé,
le buffer courant avec ses modifications et sa version enregistrée. Il contrôle
à nouveau leur état avant tout envoi, sans enregistrer automatiquement le buffer
courant sur la pédale. La confirmation existante explique que le chargement du
nouveau rig remplacera les modifications en cours, conservées sur le PC. Changer
de slot ou de rig demande de confirmer la nouvelle opération. Le test temporaire
et les écritures de ressources gardent leur exigence de preset courant sauvegardé.

Une réussite exige les octets attendus dans la mémoire du slot, dans la réponse de
sélection et dans la copie enregistrée du slot effectivement sélectionné. Depuis
la version 0.4.39, cette vérification est distincte de l'égalité du buffer courant :
la pédale peut renvoyer des paramètres courants différents après chargement, même
avec son indicateur de modification à faux. RigStudio conserve ce buffer, son
empreinte et les positions des différences dans le rapport, puis affiche cet
écart sans prétendre avoir vérifié son effet sonore. `verificationLevel` vaut
`stored-preset-and-selection` ; `selectedEditBufferMatchesStored` indique l'égalité
du buffer courant. Le nom, l'ordre des modules, les paramètres et les références
NAM/IR enregistrés sont vérifiés avec le PRST complet, pas seulement son titre.
Le candidat est envoyé une seule fois et reste enregistré et sélectionné. La
sauvegarde de l'ancien preset et le rapport sont conservés pour une récupération
ultérieure ; le marqueur n'est retiré qu'après finalisation des preuves.

Si l'envoi, la relecture ou la sélection échoue, l'opération tente une unique
restauration de l'ancien contenu du slot et de la version enregistrée du preset
initialement sélectionné, avec relectures indépendantes. Les éventuelles modifications
non enregistrées restent dans leur copie locale ; elles ne sont pas réinjectées
automatiquement. Leur retour dans le buffer n'est indiqué que si une relecture
correspond exactement au buffer initial. Le rapport distingue
également la version enregistrée restaurée d'un éventuel écart du buffer courant
après sélection (`restoredSelectionEditBufferMatchesStored`). Elle ne répète jamais l'envoi du candidat à la suite
d'une réponse perdue. Un résultat restauré est un échec d'enregistrement, même si
la récupération a réussi ; l'interface ne doit pas annoncer le nouveau rig comme
installé dans ce cas.

L'échec de publication du rapport ou de suppression du marqueur reste distinct
de l'état effectivement prouvé sur l'appareil. Même si les octets du nouveau rig
ont été vérifiés, une finalisation incertaine conserve le verrou et les chemins
de sauvegarde ; elle ne présente pas une réussite globale ni n'autorise une autre
écriture. Le résultat indique si le candidat est conservé, si l'ancien preset est
restauré, ou si une récupération reste nécessaire. Fermer normalement l'application
est empêché pendant l'enregistrement et son éventuelle restauration.

## Qualification réelle du 24 octobre 2026

Un test a traversé le bridge TypeScript et le worker compilé sur un GP-150 firmware
1.1.1. Le preset Back in Black adapté au NAM Marshall JCM800 du slot 8 a été compilé
comme `RSTEST`, envoyé sur le slot 199, relu puis restauré. Le seul module sonore
actif du candidat est le module NAM 3, UID `0x10000007` ; aucun cabinet n'est actif.

Les fichiers locaux du run
`artifacts/gp150-bluetooth-live/qualification/test-20261024T172629Z-2c654087-7537-4256-b67c-0df2f1215af0/`
établissent les égalités suivantes :

| État | Preuve SHA-256 |
|---|---|
| Candidat, relecture stockée et buffer sélectionné | `672d120fc9dbfee83ab22971b5ada6a56f1362918b08bda6b449bb983bb13a1e` |
| Slot 199 initial `It's GP-150`, restauré et relecture finale | `f364651f7f5257c2b742d3d3e1e983a61cb72b771b10e3e06a4ef8028f2d512a` |
| Preset initial 109 `TXBOONAM` et sélection restaurée | `606bbef96b7a5c3d1851cc1223d44811247b788d0f55c97c0a458f487433869e` |

Le rapport indique une émission du candidat, une émission de restauration,
`verified=true`, `deviceRestored=true`, `selectionRestored=true`, sans erreur de
restauration. Cette preuve démontre la conformité des données et la restauration
sur cet appareil ; elle ne constitue pas une validation sonore à l'écoute.

Une seconde opération réelle, demandée pour rétablir `New GEN.` au slot protocole
0 (emplacement affiché 001), qualifie le chemin permanent `gp150.save`. Le rapport
`artifacts/restore-new-gen/restoration-report.json` indique une émission du candidat,
aucune émission de rollback, `saved=true`, `verified=true`, `ok=true`. Le preset
reste sélectionné après réussite. Le nom fait huit caractères, PRST 1128 octets.

| État permanent | Preuve SHA-256 |
|---|---|
| `001-New GEN.prst` et `independent-readback.prst` | `90bd3fc14ee1711dfd1627ccf0e3e0f98b89ba827f712bfd3e231f1048df7f8a` |
| Ancien `Rock50s.prst`, conservé avant remplacement | `011156a88c9a2070422654316e094f02c65fe087a03954d0be6dd1872fc101d6` |

La relecture indépendante correspond aux 1128 octets source. Ce cas valide une
restauration volontaire par enregistrement permanent ; les échecs et rollbacks
spécifiques à cette commande restent éprouvés par simulation. Il ne qualifie ni
l'import de fichiers NAM/IR/SnapTone ni leur identité audio.

## Limites et validation hors matériel

- Une coupure d'alimentation, un arrêt forcé du processus ou une perte radio peuvent
  empêcher la restauration immédiate. La sauvegarde et le marqueur survivent.
- Fermer les autres logiciels connectés et ne pas modifier physiquement le pédalier
  pendant une opération : aucune transaction logicielle ne verrouille ses commandes physiques.
- Qualification réelle limitée au GP-150 1.1.1 observé. GP-180, autres firmwares,
  macOS et Linux ne sont pas qualifiés par ce test Windows.
- Les fichiers locaux acceptés et leurs conversions sont décrits dans le document
  d'upload. Aucun effacement, firmware, réglage global ou réinitialisation.
- Le rig temporaire `RSTEST` ne reste pas installé après réussite. L'enregistrement
  permanent conserve le rig nommé uniquement après vérification ; sa confirmation
  et son rapport restent distincts de ceux du test temporaire.

Les suites natives couvrent corruption, désordre et doublons, délais, ancienne
réponse et renvoi retardé, préflight, perte d'ACK, annulation, restauration échouée,
changement de MAC, disque plein et échec de suppression du marqueur. Les tests du
bridge vérifient les confirmations, bornes, inventaires, chemins, compilation et
verrous. Le scénario Electron isole uniquement la frontière Bluetooth pour vérifier
les interactions et le blocage des nouvelles actions. `verify-native.py` résout les
imports et tables WinRT depuis le worker déplacé, sans découverte ni connexion.
