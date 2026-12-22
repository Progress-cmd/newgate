// Icônes décoratives : le type est toujours dit en texte à côté.

export function KindIcon({ kind }: { kind: 'root' | 'folder' | 'file' }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      className="shrink-0 text-muted"
    >
      {kind === 'file' ? (
        <path
          d="M4 1.5h5l3 3v10H4z M9 1.5v3h3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
        />
      ) : (
        <path
          d="M1.5 3.5h5l1.5 1.5h6.5v8h-13z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
        />
      )}
    </svg>
  );
}

export type ScanIconName = 'hourglass' | 'triangle' | 'unknown' | 'minus' | 'released';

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
    case 'released':
      return (
        <svg {...common} data-scan-icon="released">
          <path d="M13.4 5A6 6 0 1 0 14 8 M5.5 8l2 2 4-4.5" />
        </svg>
      );
  }
}
