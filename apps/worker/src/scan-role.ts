import { type ModuleDatabase, newId, parseTenantId, scanRole } from '@newgate/platform';

/**
 * Au démarrage : la connexion d'analyse doit être celle du rôle d'analyse du module (`ngw_<module>`, D-89), jamais
 * celui de l'API (`ng_<module>`), qui n'a pas les mêmes limites. Le message nomme la variable, jamais sa valeur ni
 * le rôle trouvé.
 */
export async function assertScanRole(
  db: ModuleDatabase,
  module: string,
  variable: string,
): Promise<void> {
  const result = await db.withTenant(parseTenantId(newId()), (tx) =>
    tx.execute<{ role: string }>('select current_user as role'),
  );
  if (result.rows[0]?.role !== scanRole(module)) {
    throw new Error(`${variable} : la connexion n'est pas celle du rôle d'analyse de ${module}`);
  }
}
