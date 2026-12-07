import type { IForbiddenRuleType } from 'dependency-cruiser';

const NON_INDEX_MODULE_FILE = '^modules/[^/]+/src/(?!index\\.ts$)';

export function buildRuleSet(layers: Readonly<Record<string, number>>): IForbiddenRuleType[] {
  const known = Object.keys(layers).join('|');
  const unknownModule = `^modules/(?!(${known})/)[^/]+/`;

  const layerRules: IForbiddenRuleType[] = Object.entries(layers).flatMap(([name, layer]) => {
    const notBelow = Object.entries(layers)
      .filter(([other, otherLayer]) => other !== name && otherLayer >= layer)
      .map(([other]) => other);
    if (notBelow.length === 0) return [];
    return [
      {
        name: 'layer-order',
        severity: 'error',
        comment: `${name} (couche ${String(layer)}) ne peut dépendre que de couches inférieures`,
        from: { path: `^modules/${name}/` },
        to: { path: `^modules/(${notBelow.join('|')})/` },
      },
    ];
  });

  return [
    {
      name: 'no-deep-module-import',
      severity: 'error',
      comment: "Un autre module n'est importable que par son src/index.ts",
      from: { path: '^modules/([^/]+)/' },
      to: { path: NON_INDEX_MODULE_FILE, pathNot: '^modules/$1/' },
    },
    {
      name: 'no-deep-module-import',
      severity: 'error',
      from: { pathNot: '^modules/' },
      to: { path: NON_INDEX_MODULE_FILE },
    },
    ...layerRules,
    {
      name: 'unknown-module',
      severity: 'error',
      comment: 'Module absent de tools/boundaries/layers.ts',
      from: { path: unknownModule },
      to: {},
    },
    {
      name: 'unknown-module',
      severity: 'error',
      from: {},
      to: { path: unknownModule },
    },
    {
      name: 'unknown-module',
      severity: 'error',
      from: { path: unknownModule, orphan: true },
      to: {},
    },
    {
      name: 'domain-purity',
      severity: 'error',
      comment: 'domain/ est pur : ni application/infra/http/jobs, ni I/O',
      from: { path: '^modules/[^/]+/src/domain/' },
      to: { path: '^modules/[^/]+/src/(application|infra|http|jobs)/' },
    },
    {
      name: 'domain-purity',
      severity: 'error',
      from: { path: '^modules/[^/]+/src/domain/' },
      to: { dependencyTypesNot: ['local'], pathNot: '(^|/node_modules/)zod(/|$)' },
    },
    {
      name: 'packages-not-modules',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^modules/' },
    },
    {
      name: 'web-not-backend',
      severity: 'error',
      comment: "L'interface web et son design system ne dépendent que de l'API HTTP",
      from: { path: '^(apps/web|packages/ui)/' },
      to: { path: '^(modules/|packages/platform/)' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
  ];
}
