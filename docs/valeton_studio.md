# Rig Studio — Valeton GP-150

Extension demandée le 22 octobre 2026 : reprendre le parcours de conception IA du
Studio HeadRush, puis produire des fichiers `.prst` à partir de copies d'une banque
native. Le GP-150 reste hors ligne pendant la conception. Cette spécification
complète l'architecture FretWise pour cet outil autonome, sans modifier M1–M6.

## Démarrage

```powershell
pixi run valeton-studio
```

Ou double-cliquer `tools/valeton_studio.cmd`. Le même serveur accueille les modes
HeadRush et Valeton. Adresse locale : `http://127.0.0.1:8765/?mode=valeton`.
Le mode Valeton n'interroge pas le HeadRush et n'ouvre pas Valeton Suite.

Prérequis : Pixi, environnement principal FretWise, environnement verrouillé du
labo `tools/valeton_gp150_lab` et catalogue installé avec Valeton Suite. Le pont
JSON exécute le moteur avec le Python du labo, sans charger les DLL du fabricant.

## Parcours

1. Importer les `.prst` exportés par Suite, directement ou réunis dans un ZIP.
   Le bouton du labo importe la sauvegarde native déjà capturée. Les originaux
   sont conservés ; les modifications portent sur de nouvelles copies.
2. Choisir le preset source. Une banque complète contient exactement les slots
   1 à 200, chacun une fois. Une banque partielle reste utilisable ; elle offre
   moins de modèles donneurs.
3. Vérifier l'inventaire NAM/IR : type, slot, nom, rôle et description. Les noms
   observés et leur provenance restent distincts des annotations modifiables.
4. Décrire morceau, version, guitare, micros, sortie et sections. Le mode manuel
   fournit un prompt et accepte son JSON. Le mode API réutilise les réglages et
   clés privées existants : génération puis au maximum une correction technique.
5. Modifier la chaîne, modèles, activation, ordre et paramètres exposés. Prévisualiser
   la recette. Les changements invalident la prévisualisation précédente.
6. Exporter : `.prst` individuels, une copie ZIP de la banque par son, recette,
   validation et instantané du registre. Chaque copie de banque remplace seulement
   le preset source choisi. Les autres fichiers restent identiques.

Les sections d'un morceau donnent de 1 à 8 presets séparés. Le mode Valeton ne
crée pas des scènes HeadRush dans un format GP-150.

## Registre persistant NAM/IR

Les PRST référencent des slots, pas un catalogue de noms de fichiers. Le Studio
conserve donc une correspondance propre au GP-150 dans
`~/.fretwise/valeton-studio`. `FRETWISE_VALETON_DIR` déplace ce stockage.

Le relevé initial provient de **Manage Files → NAM Files / User IR Files** de
Valeton Suite, le 22 octobre 2026 : 20 NAM et 20 IR. L'observation porte sur les
noms et slots affichés ; elle ne prouve pas les octets audio stockés sur l'appareil.
Les listes de fichiers locaux et leur ordre ne constituent pas une correspondance
de slots. Certaines étiquettes Suite sont tronquées ; deux paires d'IR possèdent
des noms identiques. Le numéro de slot les distingue.

Les modifications du registre utilisent un numéro de révision, une écriture
atomique et un historique. Deux fenêtres ne peuvent pas écraser silencieusement
leurs modifications. Une recette qui affecte un NAM/IR conserve sa révision ; si
elle est périmée, revoir les ressources avant d'adopter la nouvelle révision.
L'export contient l'inventaire effectivement utilisé pendant la compilation.

Une entrée `observed` désigne une observation Suite. Une entrée `user` correspond
à une modification déclarée dans le Studio, sans nouvelle lecture du pédalier.
Un nom modifié ici ne renomme aucun fichier dans le GP-150. Après remplacement
ou réorganisation des ressources dans Suite, mettre le registre à jour.

## Composition binaire et limites

Le moteur conserve les blocs natifs complets des modèles donneurs et les zones
opaques du preset source. Il valide la taille, les marqueurs, l'ordre des douze
modules, les paramètres autorisés et le masque d'activation, puis recalcule le CRC.
Les paramètres non exposés, EXP et scènes restent ceux du preset source.

Pour NAM/IR, le catalogue définit vingt UID par famille. La sélection prend un
bloc donneur de la même famille et remplace l'UID par celui du slot enregistré.
Le mode NAM appartient aussi aux informations du preset. Le rapport distingue
une copie native exacte d'un changement de slot au sein d'une famille.

**Validation binaire, acceptation par Suite, persistance matérielle et écoute
sont quatre validations différentes.** Les nouveaux rigs complexes sont des
candidats : la charge DSP et le son ne sont pas mesurés. Le Studio ne garantit
pas une reproduction sonore d'un artiste, ni que deux appareils produisent le
même résultat à partir de fichiers portant le même nom.

Les NAM peuvent représenter un ampli seul ou un ampli avec baffle. Le rôle
`unknown` doit rester explicite si le contenu n'est pas établi. Éviter d'ajouter
automatiquement un IR à un NAM qui contient déjà un baffle.

## Configuration et données

- `FRETWISE_VALETON_CATALOG` : chemin opérateur du catalogue `module150_data.json`.
- `FRETWISE_VALETON_DIR` : banques privées, exports et registre. Aucun secret IA
  dans les recettes, les exports ou le navigateur.
- API `/api/valeton/*` montée exclusivement par le serveur standalone ; mêmes
  protections Host/Origin que le Studio existant.
- Uploads bornés, ZIP lus sans extraction, fichiers originaux vérifiés par SHA-256,
  JSON strict, noms de sortie contrôlés. Aucun chemin serveur fourni par HTTP.

Les clés restent dans le mécanisme privé FretWise existant. Le choix enregistré
manuel/OpenAI/Anthropic reste explicite dans Réglages.

## Vérification locale du 22 octobre 2026

- Laboratoire : 335 tests réussis, un cas ignoré ; Ruff et mypy passent.
- Studio, registre et protections existantes : 149 tests réussis, un test symlink
  ignoré faute de privilège Windows. Sa protection est aussi vérifiée par simulation.
- Corpus natif : 200 recompositions sans changement identiques octet par octet ;
  les 40 références de ressources compilent (4 blocs natifs exacts, 36 changements
  d'UID dans une famille).
- Navigateur : import des 200 sources, source 101, choix NAM 11 / IR 10, gain 60,
  prévisualisation et export `NAMDEMO`. Le ZIP téléchargé conserve 199 sources
  identiques et remplace uniquement la source 101. Il contient les 40 ressources
  du registre révision 1. Ceci est un candidat technique, pas un rig qualifié à l'écoute.
- Le parcours IA est couvert avec fournisseur simulé. Aucun appel payant n'a été
  effectué pour cette vérification, aucune écriture sur le pédalier ni publication NAS.

Les preuves natives et le relevé Suite restent privés dans `reports/` du labo ;
ils ne sont pas versionnés avec le code.
