# Bibliothèque locale et audit des NAM/IR

Version 0.4.35. Demande utilisateur du 27 octobre 2026.

Dans **NAM & IR** ou **Matériel & Logiciel**, le panneau **Bibliothèque locale NAM
et IR** lance une vérification et permet d'ajouter un dossier source. Le dossier
géré est `Documents/RigStudio/Bibliotheque`, avec un original `<sha256>.nam` ou
`<sha256>.wav` par contenu. `library.index.json` garde noms et emplacements. Les
originaux et archives sources restent en place ; deux captures différentes ne
sont jamais fusionnées sur leur nom. L'ancien coffre du profil est repris sans
suppression. Les imports et téléchargements suivants utilisent ce même dossier.

L'audit vérifie les références locales existantes, parcourt Téléchargements et
Documents, les bibliothèques TONE3000/REAPER connues et les dossiers ajoutés. Les
WAV libres nécessitent un dossier musical déclaré ; tous les WAV du disque ne
sont pas des IR. Il lit les NAM/WAV des archives ZIP, les caches originaux des
presets TONE3000 et les états TONE3000 de projets REAPER enregistrés. Les limites
de taille, profondeur, nombre de fichiers et intégrité sont signalées. Un cache
endommagé reste refusé, sans réparation implicite.

Les sauvegardes d'envois GP-150 fournissent uniquement les originaux dont taille
et SHA correspondent aux journaux. Elles ne restaurent pas une présence actuelle
sur le pédalier. Pour TONE3000, seules une URL canonique et une sélection de modèle
non ambiguë autorisent un nouveau téléchargement. Une différence avec le SHA
attendu crée une variante ; l'ancienne référence reste signalée manquante.

Le relevé HeadRush Wi-Fi et l'inventaire GP-150 Bluetooth sont lus sans modifier
rig ni fichier appareil. Leurs interfaces qualifiées ne permettent pas de relire
les octets originaux NAM/IR : un nom observé reste une preuve de présence, sans
égalité binaire. Les fichiers distants sans original récupérable restent visibles
comme manquants localement. Un appareil inaccessible conserve son dernier état
avec une observation inconnue ; seul un inventaire complet peut établir une
absence. La présence d'un preset logiciel enregistré ne prouve pas son chargement
dans une instance audio active.

Le panneau affiche date, source, chemin, empreinte et niveau de vérification,
avec recherche, filtres et pages de 50 lignes. Le catalogue SQLite est sauvegardé
avant audit, puis les changements sont enregistrés en transaction. Le rapport du
profil et le manifeste du dossier permettent de retrouver le dernier résultat.
L'audit ne change aucun gain, rig ou preset source.
