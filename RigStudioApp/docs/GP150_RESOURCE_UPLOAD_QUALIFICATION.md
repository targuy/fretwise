# Upload GP-150 — qualification 0.4.17, 24 octobre 2026

Périmètre : Windows, GP-150 firmware 1.1.1. La qualification distingue
conversion locale, transfert acquitté, relecture des noms et comparaison audio.
Le protocole actuellement qualifié ne télécharge pas le contenu des ressources.

## Contrôles hors matériel

- Codecs : 38 échanges publics GP-180 reconstruits, dont 26 NAM, 5 IR et
  7 SnapTone. Cette preuve de format n'est pas une qualification GP-150 à elle seule.
- Conversion NAM : 37 paires `.nam` / `.namb` issues de Suite reproduites
  exactement ; seuls les modèles A2 Lite du profil observé sont acceptés.
- IR : conversion explicite vers mono 44,1 kHz, 24 bits et 683 échantillons ;
  taille, valeurs finies et bornes vérifiées. Pas de promesse d'identité avec
  le rééchantillonnage propriétaire de Suite.
- Transactions : sauvegardes modifiées, confirmations périmées, références
  bypassées, changement distant, pertes de réponse, annulation, restauration
  échouée et journal indisponible couverts par simulation.
- Suite native complète : 105 tests réussis, corpus public inclus hors paquet.
- Application isolée : 323 tests réussis, 2 tests dépendant de données locales
  absentes ignorés. Traductions complètes pour les sept langues.
- Interface Electron et preload réels : sélection obligatoire, capacités
  20 NAM / 20 IR / 100 SnapTone, source d'origine distincte, confirmation,
  dépendances, résultat partiel et blocage des écritures après ambiguïté vérifiés.
  Bluetooth simulé pour ces essais d'interface ; aucune base personnelle utilisée.
- Conversion des trois fichiers réels également vérifiée dans le moteur compilé
  du paquet Windows, sans Python installé et sans requête Bluetooth. Les trois
  empreintes préparées correspondent à celles des sources testées.
- Deux régressions ajoutées après observation du nom NAM de 15 caractères :
  nom exact conservé dans le champ de 16 octets avec NUL final ; noms de 16
  caractères refusés. Les 18 tests codecs et 14 tests du service concernés
  passent après cette correction, puis interface et paquet reconstruits vérifiés.

## Incident de recherche et remise en état

Un essai exploratoire non intégré à l'application a utilisé QUERY sur des
opcodes d'upload. L'IR au premier emplacement a ensuite présenté un nom corrompu.
Seule cette entrée avait changé dans les inventaires observés. L'incident a été
signalé à l'utilisateur et les sondages ont cessé. QUERY ne garantit donc pas
l'absence de mutation pour un opcode non qualifié ; ces requêtes sont interdites
par l'allowlist de production et un test de régression.

L'original fourni par l'utilisateur, `Bogner212EVM12L.wav`, a été réimporté avec
le nouveau parcours transactionnel au slot affiché 1 (index IR 0), nom
`Bogner212E`. Réponse DONE et nom/slot relus. Les 200 presets ont été comparés
octet par octet avant et après ; aucun changement. État courant et tous les
autres inventaires inchangés. Aucun autre fichier utilisateur écrasé par ce test.

| Preuve | SHA-256 / identifiant |
| --- | --- |
| Source WAV conservée | `3123c8a099a21b5ec1b63624ebfe777d032f3e46410ac0d75d668ae261a27483` |
| Charge utile IR préparée, 8192 octets | `d879a1b525782d038ef04db4b72c00e4bf13660070b55affb677e2008f3795a4` |
| Transaction locale | `resource-upload-20261024T184844729960Z-e61f533e-3b43-404b-a225-263ffa953d28` |

Rapport conservé sous le dossier de données RigStudio `valeton-bluetooth`,
avec copie de la source, de la conversion, des presets et du plan confirmé.
Le succès établit l'acquittement et la relecture du nom/emplacement. Il ne prouve
ni l'identité binaire distante ni une identité sonore avec l'installation précédente.

## Essais NAM et SnapTone

Le premier essai SnapTone au slot libre 51 a été refusé avant toute écriture :
le preset courant avait changé pendant la lecture des 200 emplacements.
L'utilisateur a ensuite confirmé l'original JCM800 du NAM 8 et sauvegardé son
preset. Une tentative de connexion n'a pas retrouvé le GP-150 ; le scan
Bluetooth était vide. Aucun NAM/SnapTone n'a été envoyé lors de ces tentatives.

Après relance Bluetooth confirmée par l'utilisateur, upload SnapTone réussi au
slot libre 51, nom `RS SNAP TEST`. Réponse DONE et nom/slot relus, 200 presets
inchangés octet par octet, état courant et autres inventaires inchangés. Aucun
preset ne référençait ce slot. Le fichier de test reste au slot 51 ; aucun
effacement expérimental n'a été envoyé. Source VTSI existante issue du corpus
public, conservée sans transformation. Usage sonore non qualifié.

| Preuve SnapTone | SHA-256 / identifiant |
| --- | --- |
| Source CLO, 2696 octets | `92972bd73e6f3bba83709b3b97bf736b234d239b8d9a148f8e7a948166ad34c4` |
| Charge utile préparée, 8192 octets | `149451001dd6a601571725f2b6a3c832b8941be989d16b6dedc463a8a2be7360` |
| Transaction locale | `resource-upload-20261024T190612967698Z-eee5e7ec-411f-43c2-8614-c0d2eb5b770c` |

Réenvoi NAM réussi au slot 8 depuis l'original explicitement confirmé par
l'utilisateur. Nom exact `Marshall Jcm800` conservé, réponse DONE et nom/slot
relus. Les 200 presets restent identiques octet par octet ; état courant et
tous les inventaires inchangés. Les références des presets 107 `BIBNAM8`,
109 `TXBOONAM` et 110 `TXROCNAM` avaient été détectées avant confirmation.
Source, charge préparée et copie de restauration conservées ; aucune nouvelle
tentative automatique ni restauration nécessaire. La limite NAM de 15 ASCII
préserve un NUL dans le champ de 16 octets.

| Preuve NAM | SHA-256 / identifiant |
| --- | --- |
| Source NAM utilisateur | `3787fff1312938f9d91253ef8180e0ec814b2d442a17f40c8b61ae676bdadd23` |
| Charge utile préparée, 8192 octets | `e6d084529bd790c67cdb4898e8734befb551c72c0f5d31b25d2f31a377e6839f` |
| Transaction locale | `resource-upload-20261024T191258328874Z-e8ac3922-15b7-4349-bfb8-42cae751861c` |

Les trois types ont donc un envoi GP-150 réel acquitté avec relecture du
nom/emplacement. Le retour arrière sur panne reste couvert par simulation.
Ni relecture binaire des ressources ni comparaison acoustique n'ont été réalisés.
