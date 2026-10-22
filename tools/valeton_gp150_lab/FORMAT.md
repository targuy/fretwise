# Recherche du format GP-150

État du 22 octobre 2026 : exploration statique et analyse de métadonnées.
**Aucun export GP-150 natif utilisateur analysé ; aucun writer qualifié.**

## Niveaux de preuve

| État | Sens |
| --- | --- |
| Observation locale | Valeur lue dans un artefact identifié par hash ou instruction localisée. |
| Source externe | Résultat publié par un tiers, non reproduit sur nos exports. |
| Hypothèse | Interprétation à confronter à un corpus indépendant. |
| Format confirmé | Règle prédisant des exports natifs réservés à la validation. |

Une décompilation approximative n'est jamais promue seule au rang de format
confirmé. Les adresses concernent uniquement le hash du snapshot analysé.

## État des connaissances

| Sujet | État et limite |
| --- | --- |
| Suite locale | Version PE 2.1.0 ; snapshot `data/app.so` présent et hashé. |
| Catalogue | 12 modules / 348 variantes / 1 701 paramètres observés localement. |
| Modèle | GP-150 confirmé par l'utilisateur ; firmware appareil non interrogé. |
| GP-180 | Parenté publiée et code apparent commun ; compatibilité complète non prouvée. |
| Extension `.prst` | Publications externes et références dans les méthodes GP-150 du snapshot. |
| Taille 1 128 octets | Observation publiée sur des exemples ; pas une validation locale. |
| Structures de sérialisation | Méthodes et constantes candidates détaillées dans `STATIC_FINDINGS.md`. |
| Checksum PRST | Non résolu ; ne pas l'effacer ou l'inventer pour déclarer un fichier valide. |
| Compression | Bibliothèque LZO présente ; aucune déduction automatique de compression PRST. |
| Sauvegarde complète | Conteneur et lien avec les presets individuels inconnus. |
| IR/NAM | Autonomie du preset et correspondance des emplacements à vérifier. |
| EXP/footswitchs | Champs et différences GP-150/180 à prouver séparément. |

## Corpus et expériences

Chaque fichier reçoit un SHA-256, une taille, un type d'export, le modèle et les
versions déclarées, ainsi que le changement exact effectué depuis son parent.
Conserver les octets originaux et travailler sur copies. Un seul changement par
expérience ; garder plusieurs fichiers distincts pour valider les prédictions.

Commencer par stabilité de sérialisation, nom, gain, bypass, modèle, ordre, tempo,
EXP et footswitch. Pour un scalaire : minimum, un incrément, milieu, maximum,
puis retour à la valeur initiale. Établir explicitement taille et endianness,
conversion affichage/valeur, sentinelles et dépendances.

Ne pas supposer qu'une banque est une concaténation de presets. Ne pas réutiliser
un index du catalogue comme numéro de bloc persistant. Ne pas confondre CRC de
transport, intégrité firmware et intégrité d'un fichier PRST.

## Conditions d'un futur générateur

1. Décodage explicable, conservation des octets inconnus, reconstruction sans
   modification byte-identique. Une simple copie seule ne prouve pas un décodeur.
2. Modifications bornées aux champs démontrés et métadonnées dépendantes.
3. Longueurs, intégrité et ressources référencées résolues pour le cas traité.
4. Réimport officiel : valeurs affichées vérifiées, réouverture et réexport
   comparés. Si l'éditeur exige le pédalier, cette validation n'est plus offline.
5. Chargement/persistance sur GP-150 et qualification audio traités ultérieurement,
   dans un périmètre explicitement autorisé.

Tout champ inconnu reste inconnu. Les commandes `inspect`, `diff`, `catalog` et
`inventory` demeurent utiles sans revendiquer de compatibilité d'écriture.
