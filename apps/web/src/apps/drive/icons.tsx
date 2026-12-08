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
