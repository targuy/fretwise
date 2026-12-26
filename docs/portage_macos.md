# Portage de Rig Studio et FretWise sur macOS

Étude du 26 décembre 2026. Rien n'a été construit ni essayé sur Mac : ce document sépare ce
qui est lu dans le code, ce qui vient d'une documentation, et ce qui reste à vérifier.

## Conclusion

Le portage est réaliste sans réécriture. Les deux applications partagent la même forme :
Electron, plus un moteur Python figé par PyInstaller. Ces deux outils fonctionnent sur macOS et
le code prévoit déjà ce système à plusieurs endroits. Le travail porte sur la construction,
la signature et la validation matérielle, pas sur les fonctions.

Recommandation :

1. **FretWise d'abord** : aucun matériel à piloter, seulement le micro.
2. **Rig Studio ensuite** : le Bluetooth du GP-150 est le seul vrai risque technique.
3. **Apple Silicon (arm64) seulement** au départ. Intel dépend d'une version figée
   d'ONNX Runtime (voir plus bas).
4. **Signature et notarisation dès la première diffusion** hors de votre Mac.

Il faut un Mac, ou un exécuteur macOS de GitHub Actions : PyInstaller ne construit pas pour un
autre système que celui où il tourne, et la signature Apple exige les outils de macOS. Un Mac
réel reste nécessaire pour le micro, le Bluetooth et le Core.

## Déjà prêt

| Élément | Constat dans le dépôt |
|---|---|
| Dépendances Python | `pixi.lock` résout `osx-arm64` et `osx-64`, PyInstaller compris (environnement `packaging`) |
| Moteur Rig Studio | `headrush-worker.spec` et `worker.py` choisissent `corebluetooth` sur macOS |
| Adresse Bluetooth | `gp150_ble.py` accepte déjà les identifiants UUID de macOS, pas seulement les adresses MAC |
| Dossiers TONE3000 et REAPER | Emplacements macOS présents dans `main.ts` et `reaper.ts` |
| Base de données | `sql.js` (WebAssembly) : aucun module natif à recompiler |
| Lien entre les deux | `open-url` traité par Rig Studio, `protocols` déclaré dans son paquet |
| Secrets | `safeStorage` d'Electron, qui s'appuie sur le trousseau macOS |
| Coque FretWise | Nom du moteur, menu système et texte de demande du micro prévus |
| Paquets | Section `mac` (cible `dmg`) dans les deux `package.json` |

## À faire

### Commun

1. **Scripts de construction.** `package` cible `--win nsis`. Ajouter `package:mac`
   (`electron-builder --mac dmg`). `build-native.py` est déjà indépendant du système dans les
   deux projets.
2. **Vérification des livraisons.** `verify-release.mjs`, `verify-installed.mjs` et
   `headrush-verification-runtime.ts` (Rig Studio) cherchent `win-unpacked` et un `.exe` : les
   faire pointer aussi vers `RigStudio.app/Contents/Resources`.
3. **Icône.** Rien à dessiner : les deux `icon.png` font 1024 × 1024, electron-builder en tire
   le `.icns`.
4. **Signature.** `@electron/osx-sign` 1.3.3 parcourt tout le dossier `Contents` et signe chaque
   binaire trouvé, donc aussi le moteur Python placé dans `Resources` (lu dans son code). Le
   comportement réel est à confirmer avec `codesign --verify --deep --strict`.
5. **Droits.** electron-builder 26 applique par défaut `allow-jit`,
   `allow-unsigned-executable-memory` et `disable-library-validation`, utiles au moteur Python.
   FretWise doit y ajouter `com.apple.security.device.audio-input`, sans quoi l'accordeur sera
   muet dans un paquet signé.
6. **Notarisation.** Activée par les variables `APPLE_API_KEY`, `APPLE_API_KEY_ID` et
   `APPLE_API_ISSUER`, à garder hors du dépôt.

### FretWise

- Vérifier que l'autorisation du micro, demandée par la page, déclenche bien la demande macOS ;
  sinon appeler `systemPreferences.askForMediaAccess('microphone')`.
- Rejouer les tests des modèles sur Mac : le verrou donne ONNX Runtime 1.23.2 sur macOS contre
  1.32.0 sur Windows. Les doigtés doivent rester identiques.
- Fermer la dernière fenêtre quitte l'application. C'est inhabituel sur Mac mais cohérent, le
  moteur s'arrêtant avec elle.

### Rig Studio

- **GP-150 en Bluetooth : risque principal.** Déclarer `NSBluetoothAlwaysUsageDescription` dans
  `extendInfo`. Vérifier que macOS attribue la demande à Rig Studio alors que c'est le moteur
  séparé qui utilise le Bluetooth. Requalifier l'envoi complet : lecture, sauvegarde,
  écriture, relecture. La qualification existante ne vaut que pour Windows.
- **Identifiants GP-150.** macOS remplace l'adresse MAC par un UUID propre à chaque Mac. Un
  pédalier enregistré sous Windows devra être recherché à nouveau.
- **HeadRush Core en réseau local.** Les versions récentes de macOS demandent l'accès au réseau
  local. Ajouter `NSLocalNetworkUsageDescription` et tester un refus.
- **Valeton Suite.** `devices.ts` ne cherche que l'exécutable Windows. Ajouter le chemin macOS
  si l'éditeur le propose, sinon masquer l'action.
- **Textes d'aide.** `pdf.ts` et les traductions citent `%APPDATA%` ; vérifier chaque mention.
- **Scripts de qualification.** Plusieurs nomment `headrush-worker.exe` en dur. Ils ne servent
  pas à l'utilisateur final.

## Versions de macOS et processeurs

- Electron exige macOS 13 (Ventura) depuis la version 44
  ([changements](https://www.electronjs.org/docs/latest/breaking-changes)). Aucun relèvement
  n'a été trouvé pour la version 45 utilisée ici.
- ONNX Runtime ne fournit plus de binaire Intel pour macOS à partir de la version 1.24, qui
  demande aussi macOS 14 ([notes](https://newreleases.io/project/pypi/onnxruntime/release/1.24.1)).
  La version 1.23.2 verrouillée couvre encore Intel et macOS 13, sans avenir sur Intel.
- Rig Studio n'utilise pas ONNX Runtime : une version Intel lui resterait possible.

## Distribution

| Voie | Pour l'utilisateur | Pour vous |
|---|---|---|
| Sans signature Developer ID | Bloqué au premier lancement ; passer par **Réglages Système > Confidentialité et sécurité > Ouvrir quand même** | Rien à payer ; usage personnel seulement |
| **Signé et notarisé (recommandé)** | Ouverture normale | Compte Apple Developer payant, notarisation à chaque version |
| Mac App Store | Installation par le magasin | Déconseillé : bac à sable incompatible avec l'accès libre aux dossiers TONE3000 et REAPER et avec le moteur séparé tel quel |

Depuis macOS Sequoia, le clic avec Contrôle ne contourne plus ce blocage
([Apple](https://developer.apple.com/news/?id=saqachfa),
[aide](https://support.apple.com/en-us/102445)). Sur Apple Silicon, tout binaire doit porter au
moins une signature locale, même pour un usage personnel.

Le prix du compte développeur n'a pas pu être confirmé sur le site d'Apple pendant cette étude
(99 USD par an de mémoire). Les exécuteurs macOS de GitHub Actions
[sont facturés à la minute](https://docs.github.com/en/billing/reference/actions-runner-pricing)
sur un dépôt privé.

## Ordre proposé

| Étape | Contenu | Terminé quand |
|---|---|---|
| 1 | Construire le moteur FretWise sur Mac, lancer `tests/test_standalone.py` et les tests des modèles | Mêmes doigtés que sous Windows |
| 2 | `FretWise.app` non signée : bibliothèque, lecture, exports, micro | Parcours complet sur un Mac réel |
| 3 | Moteur Rig Studio : `verify-native`, puis application sans matériel | Création, adaptation et export d'un rig |
| 4 | Lien FretWise vers Rig Studio, application fermée puis déjà ouverte | Artiste et titre reçus dans les deux cas |
| 5 | GP-150 en Bluetooth, puis Core en réseau | Lecture, écriture et relecture conformes |
| 6 | Signature, notarisation, essai sur un Mac vierge | Ouverture sans avertissement de blocage |

Les étapes 1 à 4 ne demandent aucun achat hors du Mac. L'étape 5 peut remettre en cause le
calendrier de Rig Studio, jamais celui de FretWise. iPhone et iPad sont hors sujet : Electron
et le moteur Python n'y fonctionnent pas.

## Points à confirmer sur Mac

- Nécessité exacte de `NSBluetoothAlwaysUsageDescription` et de
  `NSLocalNetworkUsageDescription` pour un moteur lancé en sous-processus : la documentation
  Apple n'a pas pu être consultée sur ce point.
- Signature automatique du contenu de `Resources`, lue dans le code mais non exécutée.
- Présence et emplacement de Valeton Suite sur macOS.
