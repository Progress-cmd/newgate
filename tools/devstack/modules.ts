// Modules du socle, dans l'ordre des couches (provisioning et migrations de la pile de dev).
import { AUTHZ_MIGRATIONS_DIR } from '@newgate/module-authz';
import { DRIVE_MIGRATIONS_DIR } from '@newgate/module-drive';
import { EMAIL_MIGRATIONS_DIR } from '@newgate/module-email';
import { IDENTITY_MIGRATIONS_DIR } from '@newgate/module-identity';
import { MAIL_MIGRATIONS_DIR } from '@newgate/module-mail';
import { TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';

export const CORE_MODULES: readonly { module: string; migrationsDir: string }[] = [
  { module: 'tenancy', migrationsDir: TENANCY_MIGRATIONS_DIR },
  { module: 'identity', migrationsDir: IDENTITY_MIGRATIONS_DIR },
  { module: 'authz', migrationsDir: AUTHZ_MIGRATIONS_DIR },
  { module: 'drive', migrationsDir: DRIVE_MIGRATIONS_DIR },
  { module: 'mail', migrationsDir: MAIL_MIGRATIONS_DIR },
  { module: 'email', migrationsDir: EMAIL_MIGRATIONS_DIR },
];
