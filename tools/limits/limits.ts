// Plafonds des commandes lourdes (tests, vérifications) sur le poste de développement.

/** Part du processeur et de la mémoire disponible laissée à la commande. */
const SHARE = 0.9;
/** Mémoire comptée par processus de test. */
const WORKER_MB = 400;
/** Paquets testés en même temps, au plus : chacun démarre ses propres conteneurs. */
const MAX_PACKAGES = 4;

export interface Limits {
  /** 100 = un processeur entier. */
  cpuQuotaPercent: number;
  memoryMb: number;
  packages: number;
  workers: number;
}

export function limitsFor(machine: { cores: number; availableMb: number }): Limits {
  const memoryMb = Math.floor(machine.availableMb * SHARE);
  const slots = Math.max(
    1,
    Math.min(Math.floor(machine.cores * SHARE), Math.floor(memoryMb / WORKER_MB)),
  );
  const packages = Math.min(MAX_PACKAGES, Math.ceil(slots / 4));
  return {
    cpuQuotaPercent: Math.floor(machine.cores * 100 * SHARE),
    memoryMb,
    packages,
    workers: Math.max(1, Math.floor(slots / packages)),
  };
}

export function limitedCommand(
  script: string,
  extraArgs: string[],
  limits: Limits,
  systemd: boolean,
): { file: string; args: string[]; env: Record<string, string> } {
  const shell = ['sh', '-c', `${script} "$@"`, 'sh', ...extraArgs];
  const env = {
    NEWGATE_LIMITED: '1',
    TURBO_CONCURRENCY: String(limits.packages),
    VITEST_MAX_WORKERS: String(limits.workers),
  };
  if (!systemd) return { file: 'sh', args: shell.slice(1), env };
  const properties = [
    `CPUQuota=${String(limits.cpuQuotaPercent)}%`,
    `MemoryMax=${String(limits.memoryMb)}M`,
    'MemorySwapMax=0',
  ];
  return {
    file: 'systemd-run',
    args: ['--user', '--scope', '--quiet', ...properties.flatMap((p) => ['-p', p]), ...shell],
    env,
  };
}
