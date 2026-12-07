import parse from 'spdx-expression-parse';

export interface PackageLicense {
  name: string;
  version: string;
  license: string;
}

export interface LicensePolicy {
  allowed: readonly string[];
  exceptions: readonly { name: string; license: string; justification: string }[];
}

export interface LicenseViolation extends PackageLicense {
  reason: 'denied' | 'unknown';
}

function isAllowed(node: parse.Info, allowed: ReadonlySet<string>): boolean {
  if ('conjunction' in node) {
    const left = isAllowed(node.left, allowed);
    const right = isAllowed(node.right, allowed);
    return node.conjunction === 'or' ? left || right : left && right;
  }
  return node.exception === undefined && allowed.has(node.license);
}

export function evaluateLicenses(
  pkgs: readonly PackageLicense[],
  policy: LicensePolicy,
): { violations: LicenseViolation[] } {
  const allowed = new Set(policy.allowed);
  const violations: LicenseViolation[] = [];
  for (const pkg of pkgs) {
    if (policy.exceptions.some((e) => e.name === pkg.name && e.license === pkg.license)) continue;
    let tree: parse.Info;
    try {
      tree = parse(pkg.license);
    } catch {
      violations.push({ ...pkg, reason: 'unknown' });
      continue;
    }
    if (!isAllowed(tree, allowed)) violations.push({ ...pkg, reason: 'denied' });
  }
  return { violations };
}
