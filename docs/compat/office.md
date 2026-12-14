# Compatibilité de l'éditeur Office (WOPI, Collabora)

Grille de la phase 2.3 (D-27, D-84 à D-87). Cette page couvre le protocole WOPI entre `core` et l'éditeur. Les essais d'ouverture et d'enregistrement de vrais fichiers sont dans `docs/notes/cadrage-2.3-office.md` ; la recette sur l'instance viendra avec la tâche 12.

## Validateur WOPI de Microsoft (`pnpm test:office`, en CI)

`microsoft/wopi-validator-core` au commit `b37a6c27af243be5e7c78a3bee3ee605fcc90cb6`, compilé dans un conteneur sans accès au réseau ; il ne joint que `core` de test. Ses demandes sont signées avec deux clés de test, publiées dans une découverte factice : la vérification des preuves reste active.

Catégories `WopiCore` et `OfficeOnline` : 130 cas, **45 passés, 85 ignorés, aucun échec**. Un cas est ignoré quand `CheckFileInfo` n'annonce pas la fonction qu'il essaie. Le test échoue si ce tableau ne correspond plus au résultat.

| Groupe | Passés | Ignorés | Raison |
|---|---|---|---|
| `CheckFileInfoSchema` | 3 | 0 | |
| `BaseWopiViewing` | 2 | 0 | |
| `Locks` | 13 | 0 | |
| `GetLock` | 3 | 0 | |
| `EditFlows` | 5 | 0 | |
| `FileVersion` | 6 | 0 | |
| `PutRelativeFileUnsupported` | 6 | 0 | |
| `ProofKeys` | 7 | 0 | |
| `ExtendedLockLength` | 0 | 1 | `SupportsExtendedLockLength` non annoncé, car hors de la liste retenue pour `CheckFileInfo`. `core` accepte pourtant 1 024 caractères |
| `PutUserInfo` | 0 | 1 | `SupportsUserInfo` non annoncé : NewGate ne garde pas de préférences pour l'éditeur |
| `PutRelativeFile` | 0 | 14 | `UserCanNotWriteRelative: true` : l'éditeur ne crée pas d'autre fichier (« Enregistrer sous ») |
| `RenameFileIfCreateChildFileIsNotSupported` | 0 | 6 | `SupportsDeleteFile` non annoncé : l'éditeur ne supprime ni ne renomme, cela se fait dans « Fichiers » |
| `RenameFileIfCreateChildFileIsSupported` | 0 | 6 | `SupportsContainers` non annoncé : l'éditeur ne voit pas les dossiers |
| `Ecosystem` | 0 | 4 | `SupportsContainers` non annoncé |
| `Container` | 0 | 6 | `SupportsContainers` non annoncé |
| `RenameContainer` | 0 | 2 | `SupportsContainers` non annoncé |
| `EnumerateAncestorsAndChildren` | 0 | 7 | `SupportsContainers` non annoncé |
| `CreateChildFileAndDeleteFile` | 0 | 13 | `SupportsContainers` non annoncé |
| `FileUrlUsage` | 0 | 1 | `FileUrl` absent : le contenu ne passe que par `core`, jamais par une adresse directe |
| `FileUrlViewOnly` | 0 | 1 | `FileUrl` absent |
| `GetSharingUrlForFileWithTypeReadOnly` | 0 | 1 | `SupportedShareUrlTypes` absent : pas de partage depuis l'éditeur |
| `GetSharingUrlForFileWithTypeReadWrite` | 0 | 1 | `SupportedShareUrlTypes` absent |
| `GetSharingUrlForFileWithUnknownType` | 0 | 1 | `SupportedShareUrlTypes` absent |
| `GetSharingUrlForContainerWithTypeReadOnly` | 0 | 1 | `SupportsContainers` non annoncé |
| `GetSharingUrlForContainerWithTypeReadWrite` | 0 | 1 | `SupportsContainers` non annoncé |
| `GetSharingUrlForContainerWithUnknownType` | 0 | 1 | `SupportsContainers` non annoncé |
| `AddActivities` | 0 | 17 | `SupportsAddActivities` non annoncé : pas de fil d'activité des documents |

Ne sont pas lancés : les 92 cas `WopiCoauth` (coédition propre à Microsoft 365) et les 2 cas `OfficeNativeClient` (Office de bureau).

Deux réglages propres au test :

- le fichier s'appelle `test.wopitest`, extension que le validateur exige. Elle est injectée dans `core` de test ; la liste des formats ouverts ne change pas.
- `PutUnlockedFile` enregistre d'abord un fichier de zéro octet. `core` ne l'admet que pour un format sans exigence ZIP, donc jamais pour les six formats ouverts (`docx`, `xlsx`, `pptx`, `odt`, `ods`, `odp`) : un enregistrement vide y est refusé (422), pour ne pas effacer un document.

## Ce que montre Collabora quand `core` refuse un enregistrement

Relevé dans Chromium avec Collabora CODE 26.04.6.2, interface en français.

| Refus | Réponse | Ce que voit la personne |
|---|---|---|
| Fichier modifié par une autre session | 428 | Le message de NewGate, en français ou en anglais ; le document reste ouvert |
| Verrou d'un autre | 409 | « Le document n'a pas pu être enregistré, veuillez vérifier vos droits. » Si la date du fichier a changé, une fenêtre propose « Abandonner », qui efface le texte |
| Quota ou taille dépassés | 413 | « L'enregistrement a échoué car le document est trop lourd ou dépasse l'espace de stockage restant. » Le document passe en lecture seule et reste téléchargeable |
| Session expirée ou révoquée | 404 | Aucun message relevé ; l'éditeur envoie `App_TokenExpired` à l'appli, qui doit prévenir |
