# GP-150 Bluetooth : architecture et qualification

Spécification produit : demande du 24 octobre 2026 et contrat
[CONTRACT.md](../CONTRACT.md). Cette fonction ajoute la détection, la lecture et un
test temporaire avec restauration. Elle ne constitue pas encore un transfert
permanent de rigs ni un gestionnaire d'installation de fichiers NAM/IR.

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

Le processus principal choisit le répertoire de preuve `valeton-bluetooth` sous le
répertoire de données RigStudio. Aucun chemin fourni par le renderer n'est utilisé.
La lecture ne remplace aucune déclaration NAM/IR personnelle ; le test ne sauvegarde
pas de rig dans SQLite et ne modifie pas les sources PRST installées.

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
21–100 ne deviennent pas de nouveaux slots utilisables. Aucun décalage d'indice IR
ni association avec une ressource locale n'est déduit automatiquement.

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
accidentellement. Les anciens marqueurs `pending-*.json` bloquent aussi un nouveau test.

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

## Limites et validation hors matériel

- Une coupure d'alimentation, un arrêt forcé du processus ou une perte radio peuvent
  empêcher la restauration immédiate. La sauvegarde et le marqueur survivent.
- Fermer les autres logiciels connectés et ne pas modifier physiquement le pédalier
  pendant le test : aucune transaction logicielle ne verrouille ses commandes physiques.
- Qualification réelle limitée au GP-150 1.1.1 observé. GP-180, autres firmwares,
  macOS et Linux ne sont pas qualifiés par ce test Windows.
- Aucun upload NAM/IR, effacement, firmware, réglage global ou réinitialisation.
- Le rig temporaire ne reste pas installé après réussite. Le transfert permanent
  demande un workflow distinct avec sa propre confirmation et sauvegarde.

Les suites natives couvrent corruption, désordre et doublons, délais, ancienne
réponse et renvoi retardé, préflight, perte d'ACK, annulation, restauration échouée,
changement de MAC, disque plein et échec de suppression du marqueur. Les tests du
bridge vérifient les confirmations, bornes, inventaires, chemins, compilation et
verrous. Le scénario Electron isole uniquement la frontière Bluetooth pour vérifier
les interactions et le blocage des nouvelles actions. `verify-native.py` résout les
imports et tables WinRT depuis le worker déplacé, sans découverte ni connexion.
