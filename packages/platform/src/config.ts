import type { z } from 'zod';

export interface ConfigIssue {
  key: string;
  message: string;
}

/** Configuration invalide. Ne contient jamais les valeurs reçues (elles peuvent être des secrets). */
export class ConfigError extends Error {
  readonly issues: readonly ConfigIssue[];

  constructor(issues: readonly ConfigIssue[]) {
    super(`Configuration invalide : ${issues.map((i) => `${i.key} (${i.message})`).join(', ')}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

export function loadConfig<S extends z.ZodType>(
  schema: S,
  env: Record<string, string | undefined> = process.env,
): z.infer<S> {
  const result = schema.safeParse(env);
  if (result.success) return result.data;
  // On n'utilise que le chemin et le code de l'erreur : les messages Zod peuvent citer la valeur.
  throw new ConfigError(
    result.error.issues.map((issue) => ({ key: issue.path.join('.'), message: issue.code })),
  );
}
