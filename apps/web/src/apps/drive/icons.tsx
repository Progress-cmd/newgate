// Icônes décoratives : le type est toujours dit en texte à côté.
import { Icon, type IconName } from '@newgate/ui';
import type { DriveNode, FileType } from '../../lib/api.ts';

/** Icône et couleur de chaque type ; le type est aussi dit en texte. */
const TYPES = {
  folder: ['folder', 'text-type-folder'],
  document: ['document', 'text-type-document'],
  spreadsheet: ['spreadsheet', 'text-type-spreadsheet'],
  presentation: ['presentation', 'text-type-presentation'],
  pdf: ['pdf', 'text-type-pdf'],
  image: ['image', 'text-type-image'],
  text: ['text', 'text-type-text'],
  other: ['file', 'text-type-text'],
} as const satisfies Record<FileType | 'folder', readonly [IconName, string]>;

/** Type d'un élément (clé de `drive.type.*`). */
export const typeOf = (node: Pick<DriveNode, 'kind' | 'type'>): keyof typeof TYPES =>
  node.kind === 'file' ? (node.type ?? 'other') : 'folder';

export function TypeIcon({
  node,
  size = 20,
}: {
  node: Pick<DriveNode, 'kind' | 'type'>;
  size?: number;
}) {
  const [name, color] = TYPES[typeOf(node)];
  return <Icon name={name} size={size} className={color} />;
}

export type ScanIconName = 'hourglass' | 'triangle' | 'unknown' | 'minus' | 'released' | 'lock';

/**
 * Forme de chaque état d'analyse, distincte en monochrome (une couleur ne porte jamais seule l'information).
 * Décorative : la mention en texte dit déjà l'état. La rotation du sablier est coupée si l'utilisateur
 * demande moins de mouvement.
 */
export function ScanIcon({ name }: { name: ScanIconName }) {
  const common = {
    viewBox: '0 0 16 16',
    width: 16,
    height: 16,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  } as const;
  switch (name) {
    case 'hourglass':
      // Cercle partiel : tourne, sauf si l'utilisateur demande moins de mouvement.
      return (
        <svg {...common} className="motion-safe:animate-spin" data-scan-icon="hourglass">
          <path d="M8 2a6 6 0 1 0 6 6" />
        </svg>
      );
    case 'triangle':
      return (
        <svg {...common} data-scan-icon="triangle">
          <path d="M8 2 14.5 13.5h-13z M8 6.5v3.2 M8 11.6v.1" />
        </svg>
      );
    case 'unknown':
      return (
        <svg {...common} data-scan-icon="unknown">
          <circle cx="8" cy="8" r="6" />
          <path d="M3.8 12.2 12.2 3.8 M6.6 6.3a1.5 1.5 0 1 1 2 1.4c-.5.2-.6.6-.6 1 M8 11v.1" />
        </svg>
      );
    case 'minus':
      return (
        <svg {...common} data-scan-icon="minus">
          <circle cx="8" cy="8" r="6" />
          <path d="M5 8h6" />
        </svg>
      );
    case 'lock':
      return (
        <svg {...common} data-scan-icon="lock">
          <path d="M3.5 7.5h9v6h-9z M5.5 7.5v-2a2.5 2.5 0 0 1 5 0v2" />
        </svg>
      );
    case 'released':
      return (
        <svg {...common} data-scan-icon="released">
          <path d="M13.4 5A6 6 0 1 0 14 8 M5.5 8l2 2 4-4.5" />
        </svg>
      );
  }
}

/** Traits des commandes de la visionneuse : seules à l'écran sous 640 px, leur libellé reste lu. */
function Stroke({ path, className }: { path: string; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className === undefined ? 'shrink-0' : `shrink-0 ${className}`}
    >
      <path d={path} />
    </svg>
  );
}

export function ChevronIcon({ direction }: { direction: 'left' | 'right' }) {
  return (
    <Stroke
      path={direction === 'left' ? 'M10 3 5 8l5 5' : 'm6 3 5 5-5 5'}
      className="rtl:-scale-x-100"
    />
  );
}

export function DownloadIcon() {
  return <Stroke path="M8 2v8 M4.5 6.5 8 10l3.5-3.5 M3 13.5h10" />;
}

export function CloseIcon() {
  return <Stroke path="M4 4l8 8 M12 4l-8 8" />;
}
