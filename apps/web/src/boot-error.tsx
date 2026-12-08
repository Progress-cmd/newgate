import type { i18n } from 'i18next';

/** Écran affiché quand /config.json est introuvable ou invalide : l'interface ne peut pas démarrer. */
export function BootError({ i18n }: { i18n: i18n }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-xl items-center p-6">
      <p role="alert">{i18n.t('boot.configError')}</p>
    </main>
  );
}
