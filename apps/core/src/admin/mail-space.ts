// admin mail-space (D-119) : place prise par chaque boîte. Avec un seuil, pour la minuterie de
// mail-host.sh : seulement le nombre de boîtes au-dessus, le journal du serveur ne nommant personne.
import type { MailboxSpace } from '@newgate/module-mail';
import { UsageError } from './errors.ts';

const GB = 1_000_000_000;
const size = (bytes: number) => {
  const [value, unit] = bytes >= GB ? [bytes / GB, 'Go'] : [bytes / 1_000_000, 'Mo'];
  return `${value.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} ${unit}`;
};
const boxes = (count: number) => `${String(count)} boîte${count > 1 ? 's' : ''}`;

/** Code 2 quand une boîte dépasse `alertGb`. */
export function mailSpace(
  spaces: readonly MailboxSpace[],
  alertGb: string | undefined,
  io: { out: (line: string) => void; err: (line: string) => void },
): number {
  if (alertGb === undefined) {
    for (const { userId, address, usedBytes, limitBytes } of spaces) {
      const limit = limitBytes === null ? 'sans limite' : `sur ${size(limitBytes)}`;
      io.out(`${size(usedBytes)} ${limit}  ${userId}  ${address ?? '(sans adresse)'}`);
    }
    const total = spaces.reduce((sum, { usedBytes }) => sum + usedBytes, 0);
    io.out(`${size(total)} en tout, ${boxes(spaces.length)}`);
    return 0;
  }
  if (!/^[1-9]\d{0,5}$/.test(alertGb)) throw new UsageError('--alert-gb <nombre de Go> attendu');
  const over = spaces.filter(({ usedBytes }) => usedBytes > Number(alertGb) * GB).length;
  if (over === 0) return 0;
  io.err(`${boxes(over)} au-dessus de ${alertGb} Go (mail, agenda et contacts)`);
  return 2;
}

/** Une ligne « utilisateur octets » par compte, écrite par `mailbox-limits` dans le conteneur admin (D-120). */
export function parseMailLimits(input: string): Map<string, number> {
  const lines = input.split('\n').filter((line) => line !== '');
  return new Map(
    lines.map((line) => {
      const [, userId = '', bytes = ''] = /^([0-9a-f-]{36}) (\d{1,15})$/.exec(line) ?? [];
      if (userId === '') throw new UsageError('« utilisateur octets » attendu par ligne');
      return [userId, Number(bytes)];
    }),
  );
}
