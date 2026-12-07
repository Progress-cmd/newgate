export interface SpinnerProps {
  /** Texte annoncé et affiché, par exemple « Chargement… ». */
  label: string;
}

export function Spinner({ label }: SpinnerProps) {
  return (
    <div role="status" className="inline-flex items-center gap-3 text-muted">
      <span
        aria-hidden="true"
        className="size-5 animate-spin rounded-full border-2 border-border border-t-accent"
      />
      <span>{label}</span>
    </div>
  );
}
