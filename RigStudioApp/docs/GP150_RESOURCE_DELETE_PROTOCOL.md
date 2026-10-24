# GP-150 : suppression explicite des NAM, IR et SnapTone

Analyse statique du 24 octobre 2026, pour le GP-150 firmware 1.1.1. Cette note
sépare les trames reconstruites à partir de Suite, les observations du corpus USB
et la qualification matérielle. Aucun pédalier n'a été contacté par l'auteur de
ce codec. Un éventuel essai réel doit être ajouté avec son rapport de sauvegarde,
les dépendances, l'état avant/après et le résultat de restauration si nécessaire.

## Contrat établi

| Ressource | Commande externe | Code interne du record | Slot dans le record |
| --- | ---: | ---: | --- |
| IR | `0x1043` | `0x1043` | Index protocole 0–19, numéro affiché moins 1 |
| SnapTone | `0x1053` | `0x1053` | Numéro affiché 1–100 |
| NAM | **`0x1093`** | **`0x1053`** | Numéro affiché 1–20 |

Les trois opérations sont **SET, opération 0, catégorie 1**. Elles ne sont ni un
upload (`1`) ni une lecture (`3`). L'allowlist `RESOURCE_DELETE_COMMANDS` est
distincte des uploads et des commandes autorisées par `query_message`.

La charge utile contient un seul record de huit octets :

| Position | Type | Valeur |
| ---: | --- | --- |
| 0 | uint16 little-endian | Code interne du tableau ci-dessus |
| 2 | uint16 little-endian | Longueur 8 |
| 4 | uint16 little-endian | Index de la ressource |
| 6 | 2 octets | Zéros réservés |

Elle ne contient ni nom, ni données audio, ni en-tête d'upload supplémentaire.
Le message logique complet mesure 16 octets : `01`, CRC-8, longueur du reste
`0c 00`, opération `00`, catégorie `01`, commande externe little-endian, record.
L'enveloppe BLE HT déjà qualifiée et son CRC restent inchangés.

Exemples calculés hors matériel, avec CRC, **pas des captures de suppression** :

```text
IR affichée 1 :  01cc0c00000143104310080000000000
NAM 8 :         01320c00000193105310080008000000
SnapTone 51 :   01280c00000153105310080033000000
```

Slot « None » 0 refusé pour NAM/SnapTone ; NAM 21–100 refusés même si la liste
renvoie 101 entrées. Une liste plus longue ne prouve pas leur usage GP-150.

## Preuves constructeur

Source primaire : [Valeton Suite Android 2.1.0](https://www.valeton.net/software/).
APK SHA-256 `fae17be7333db04e36a3e493fe0f8d60e31e45f151f332fd69b3bae793bedf45`.
Snapshot x64 SHA-256
`a9d7d4ad6f0682bef8d0ec264b4abb5f4ef599993f40921696c288ac442dfe41`.
Analyse avec AOTopsy 1.6.0, sans installer ni exécuter l'APK. Aucun code
constructeur ou tiers GPL n'est intégré à l'implémentation Python.

| Fonction / adresse x64 | Fait observé |
| --- | --- |
| `Device150DataProvider.deleteIr`, `0x86445c` | Record interne `1043`, longueur 8 ; appelle `sendMessage` avec adresse `0x11043` |
| Sérialiseur IR, `0x8645f4` | Écrit `1043`, `8`, index uint16 à +4, puis zéros à +6 et +7 |
| `Device150DataProvider.deleteClone`, `0x85dd48` | Record interne `1053`, longueur 8 ; sélectionne adresse `0x11093` en mode NAM, sinon `0x11053` |
| Sérialiseur clone, `0x85df30` | Écrit `1053`, `8`, index uint16 à +4, puis deux zéros |
| `HTData.init`, `0x49692c` | Extrait catégorie de l'adresse par décalage 16 bits et commande par masque `ffff` ; copie l'opération du `MessageType` |
| `Device150DataProvider.renameIr`, `0x864c18` | Utilise le même objet `MessageType` que les deux suppressions : pool 12142, ref 115844 |
| `HTProtocolHandler.sendMessage`, `0x493310` ; `_addMessage`, `0x49341c` | Distingue envoi simple et attente d'une réponse applicative ; le type SET ne réclame pas le DONE d'un upload |

La différence NAM/SnapTone n'est donc pas déduite du voisinage numérique des
opcodes. Elle est présente dans le branchement du fournisseur GP-150 de Suite.
`deleteClone` charge `0x11093` à `0x85dec3`, sinon `0x11053` à `0x85decd`, tandis
que son sérialiseur reste `1053`. Le mode NAM correspond au champ Dart taggé
comparé à `2`, soit l'entier 1 ; le chemin d'import clone comporte la même
distinction NAM/SnapTone (`1090` contre `1050`).

Les premiers dumps des sérialiseurs sont conservés dans le labo principal :

- `tools/valeton_gp150_lab/reports/aotopsy/20261024T181609035332Z-disasm-3341996c/`
- `tools/valeton_gp150_lab/reports/aotopsy/20261024T181609023651Z-disasm-f61a60a6/`

Pour reproduire une autre adresse : exécuter l'AOTopsy épinglé du labo avec
`_debug x64refs --lib <snapshot vérifié> --disasm-func <adresse> --max 800`.
L'analyse du snapshot est statique ; aucune commande n'est envoyée au matériel.

## Réponse attendue : ACK transport, puis liste fraîche

Le corpus [GP-180 USB, commit 11edfe521f7d43bf9489855fdedec7dab1de8462](https://github.com/majabojarska/Valeton-GP180-Rev-Eng/tree/11edfe521f7d43bf9489855fdedec7dab1de8462)
contient quatre renommages de ressources correspondant au même `MessageType` :
IR `1041`, deux NAM `1091`, SnapTone `1051`. Ils ont tous opération **0**, catégorie
1, et reçoivent un **ACK transport**, même séquence, contrôle 0, argument 0,
index 0, aucune donnée. Ils n'ont pas de réponse logique DONE de ces commandes.

Ces captures établissent l'encodage du type SET utilisé par les méthodes de
suppression officielles. Elles ne sont pas des essais de suppression : **aucune
commande `1043`, `1053` ou `1093` n'existe dans ce corpus**. Un DONE `9` obligatoire
pour la suppression serait donc une exigence inventée à partir de l'upload.

`GP150Session.delete_resource(kind, slot)` applique les contrôles suivants :

1. Identité issue d'un PRST valide : `productVerified=true`, produit `0x1500`,
   firmware `1.1.1`. Validation stricte du type de ressource et du numéro affiché.
2. Une seule trame SET, sous verrou de session, avec délai fini. Aucun rejeu ni
   retransmission de cette trame ; une demande de retransmission reste une erreur
   incertaine à traiter par la transaction de récupération.
3. ACK transport associé à cette séquence, sans argument d'erreur ni charge utile.
   Un ACK d'une autre séquence ou un DONE logique ne le remplace pas.
4. Nouvelle requête autorisée de liste `1042`, `1052` ou `1092`. Une ancienne liste
   reçue avant la requête ou retransmise est ignorée comme preuve fraîche.
5. Liste complète : 20 entrées IR, 101 NAM/SnapTone, indices exacts sans doublon.
   L'entrée cible doit avoir **`empty=true`**. Un nom vide seul ne suffit pas ;
   inversement un libellé ancien avec flag vide ne signifie pas occupé.

Résultat : `NameEntry` observée, avec index protocole, nom brut décodé et flag vide.
Cette preuve signifie « emplacement signalé vide », pas effacement physique
forensique ni téléchargement préalable de ses octets audio.

## Obligations de la transaction appelante

Le codec n'autorise pas un remplacement ou une suppression à lui seul. L'appelant
doit sauvegarder et comparer les 200 PRST, identifier les références actives et
bypassées, présenter le fichier supprimé, le slot et les presets affectés, puis
lier la confirmation au plan et aux preuves immuables. Une copie locale récupérable
du contenu supprimé est nécessaire selon le même contrat que l'upload ; elle
provient d'un original confirmé ou d'un précédent envoi, jamais d'une prétendue
lecture binaire du pédalier.

Après suppression, comparer tous les autres slots, banques, presets et état
courant. Aucun preset ne doit être modifié automatiquement pour masquer une
dépendance cassée. Si l'utilisateur conserve des références, les signaler comme
non installées dans la bibliothèque et conserver leurs descriptions historiques.

ACK perdu, liste incorrecte ou validation interrompue : aucun nouveau DELETE
automatique. La transaction peut restaurer une seule fois la copie locale
confirmée, puis vérifier les listes et les 200 PRST ; niveau de preuve toujours
explicite. À défaut de restauration confirmée, conserver sauvegardes et verrou.

L'incident documenté dans `GP150_RESOURCE_UPLOAD_RESEARCH.md` reste applicable :
envoyer une opération QUERY à un opcode d'écriture peut modifier une ressource.
Ne jamais sonder une suppression avec un faux mode lecture.

## Vérification hors matériel

`native/test_gp150_resources.py` ajoute des vecteurs indépendants des constantes
constructeur, la correspondance SET/ACK du corpus et un double de pédalier hostile :
trois namespaces, slot zéro, bornes, identité/firmware, séquence passant 127→1,
ACK absent/erroné, DONE sans ACK, demande de retransmission, envoi bloqué, mauvaise
cible, nom vide sans flag, liste incomplète/dupliquée/périmée et catégorie erronée.

```powershell
pixi run -e native python -m unittest discover -s native -p test_gp150_resources.py -v
pixi run -e native python -m unittest discover -s native -p test_gp150_*.py -q
```

Ces tests ne qualifient ni suppression radio réelle, ni restauration audio.
Ajouter le rapport matériel distinct avant de revendiquer ce résultat.

## Qualification matérielle distincte, 24 octobre 2026

Suppression autorisée par l'utilisateur et exécutée sur GP-150 **1.1.1** :
SnapTone **51**, nom exact **RS SNAP TEST**. Aperçu
`b8bbbe96-5f38-428a-ae04-fe0c12ebea90` ; rapport
`resource-delete-20261024T192830168053Z-b198a580-396e-4dce-9617-756d0c96338f/report.json`.
Preuves conservées dans le répertoire utilisateur `RigStudio/valeton-bluetooth`.

- Copie du précédent upload conservée avant suppression, avec le fichier CLO
  original ; SHA-256 préparé
  `149451001dd6a601571725f2b6a3c832b8941be989d16b6dedc463a8a2be7360`.
- 200 presets examinés, aucune dépendance à cette capture de test.
- Suppression unique, ACK reçu, entrée 51 relue `empty=true`, libellé `Empty 1`.
- Comparaison indépendante des preuves : **200 PRST inchangés**, sélection et
  tampon courant inchangés, aucune autre entrée d'inventaire modifiée.
- 20 NAM et 20 IR conservés ; SnapTone passe de 51 à **50 installés**, sentinelle
  `None` exclue. Aucun verrou de récupération résiduel, aucune restauration requise.

Seule la suppression SnapTone est ainsi éprouvée sur le matériel. La suppression
NAM/IR et les échecs/restaurations restent couverts par tests simulés et preuves
statiques du constructeur ; aucun fichier NAM/IR personnel n'a été supprimé pour
les tester. Aucune relecture binaire audio ni qualification sonore n'est revendiquée.
