// Éditeur Office dans la répétition de restauration (D-84 à D-87) : ce qui ne dépend pas de Docker.
import { createSign } from 'node:crypto';

/** Tics .NET (100 ns depuis l'an 1) du 1er janvier 1970. */
const UNIX_EPOCH_TICKS = 621_355_968_000_000_000n;

const lengthPrefixed = (value: Buffer): Buffer => {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(value.length);
  return Buffer.concat([head, value]);
};

/** En-têtes d'une demande WOPI signée avec la clé de preuve `pem`, comme le fait Collabora. */
export function wopiHeaders(
  pem: string,
  token: string,
  url: string,
  now = new Date(),
): Record<string, string> {
  const ticks = BigInt(now.getTime()) * 10_000n + UNIX_EPOCH_TICKS;
  const stamp = Buffer.alloc(8);
  stamp.writeBigInt64BE(ticks);
  const parts = [Buffer.from(token), Buffer.from(url.toUpperCase()), stamp];
  const message = Buffer.concat(parts.map(lengthPrefixed));
  const proof = createSign('RSA-SHA256').update(message).sign(pem, 'base64');
  return {
    'x-wopi-timestamp': String(ticks),
    'x-wopi-proof': proof,
    'x-wopi-proofold': proof,
  };
}

/**
 * Commandes de la section « Incident sur l'éditeur », dans l'ordre. La répétition joue celles du README
 * de la stack, qu'un test compare à docs/ops/instance.md : la procédure écrite est celle qui est essayée.
 */
export function incidentCommands(markdown: string): string[] {
  // Le premier bloc de la section : ni titre ni autre bloc entre les deux.
  const block =
    /^### Incident sur l’éditeur\n(?:(?!#{1,3} |```)[^\n]*\n)*```sh\n([\s\S]*?)```/m.exec(
      markdown,
    )?.[1];
  const lines = (block ?? '')
    .split('\n')
    .map((line) => line.replace(/(^|\s+)#.*$/, '').trim())
    .filter((line) => line !== '');
  if (lines.length === 0) throw new Error('section « Incident sur l’éditeur » sans commandes');
  // Chaînées par `&&` : la première commande en échec arrête la procédure.
  const commands = lines.map((line, index) => {
    const chained = line.endsWith('&&');
    if (chained === (index === lines.length - 1)) {
      throw new Error(
        `incident sur l’éditeur : « ${line} » doit${chained ? ' ne pas' : ''} finir par &&`,
      );
    }
    return line.replace(/\s*&&$/, '');
  });
  return commands;
}

export interface ProbedService {
  container: string;
  port: number;
  /** Adresses du service sur tous ses réseaux ; vide pour un réseau sans adresse. */
  addresses: readonly string[];
}

/** Ce que l'éditeur ne doit pas joindre : chaque service par son nom, puis par chaque adresse. */
export const editorTargets = (services: readonly ProbedService[]): [string, number][] =>
  services.flatMap(({ container, port, addresses }) =>
    [container, ...addresses.filter((ip) => ip !== '')].map((host): [string, number] => [
      host,
      port,
    ]),
  );

/**
 * Différence entre le texte lu dans l'éditeur et celui attendu, sans citer le document : les erreurs
 * finissent dans le résumé public de la CI.
 */
export function textMismatch(actual: string, expected: string): string | undefined {
  if (actual === expected) return undefined;
  let common = 0;
  while (common < Math.min(actual.length, expected.length) && actual[common] === expected[common]) {
    common += 1;
  }
  return `texte du document différent de l’attendu : ${String(actual.length)} caractères au lieu de ${String(expected.length)}, ${String(common)} premiers identiques`;
}

/**
 * Ce qu'un journal laisse voir des accès à l'éditeur : un paramètre `access_token=`, ou l'un de ces
 * secrets (jetons d'édition). Rend des descriptions, jamais le secret.
 */
export function logLeaks(logs: string, secrets: readonly string[]): string[] {
  if (secrets.some((secret) => secret === ''))
    throw new Error('secret vide : tout journal le contient');
  return [
    ...(logs.includes('access_token=') ? ['access_token='] : []),
    ...secrets.flatMap((secret, i) =>
      logs.includes(secret) ? [`secret ${String(i + 1)} sur ${String(secrets.length)}`] : [],
    ),
  ];
}
