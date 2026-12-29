// API publique du module contacts (couche 5) : contacts, recherche et import sur Stalwart, par le
// module mail (D-57, D-58, D-64). Aucune table en 2.1.
export {
  type AddressBookView,
  type ContactBirthday,
  CONTACTS_MODULE,
  type ContactGroup,
  type ContactQuery,
  ContactChangedError,
  type ContactsApi,
  ContactTooLargeError,
  createContactsModule,
  InvalidCursorError,
  MAX_DUPLICATES,
  MAX_LISTED,
  MAX_MERGED,
  type MergePreview,
} from './application/contacts.ts';
export {
  createContactsImporter,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_CARDS,
  IMPORT_MAX_PHOTO_BYTES,
  type ImportResult,
  ImportTooLargeError,
  MalformedImportError,
} from './application/import.ts';
export {
  contactChanges,
  type ContactChanges,
  contactInput,
  type ContactInput,
  type ContactView,
} from './domain/card.ts';
export { PHOTO_MAX_BYTES, PhotoTooLargeError, UnreadablePhotoError } from './domain/photo.ts';
export {
  CONTACTS_IMPORTS_PER_HOUR,
  CONTACTS_WRITES_PER_MINUTE,
  registerContactsRoutes,
} from './http/routes.ts';
