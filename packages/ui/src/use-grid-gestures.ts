import {
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';

const DAY_MINUTES = 24 * 60;
/** Pas des gestes, en minutes. */
const STEP = 15;
/** Déplacement à partir duquel un appui devient un geste, en pixels. */
const THRESHOLD = 4;
/** Durée proposée par un simple clic. */
const CLICK_MINUTES = 60;

export interface GridGestures {
  /** Créneau choisi, par un clic (une heure) ou en tirant. */
  onCreate: (columnKey: string, startMinute: number, endMinute: number) => void;
  /** Élément déplacé ou étiré. */
  onChange: (itemKey: string, columnKey: string, startMinute: number, endMinute: number) => void;
  /** Heures écrites dans le bloc qui suit la souris. */
  rangeLabel: (startMinute: number, endMinute: number) => string;
}

export interface GridSlot {
  itemKey: string | null;
  columnKey: string;
  start: number;
  end: number;
}

interface Press extends GridSlot {
  kind: 'create' | 'move' | 'resize';
  /** Minute de l'appui. */
  grab: number;
  x: number;
  y: number;
  from: { start: number; end: number };
  active: boolean;
}

const snap = (minute: number) => Math.round(minute / STEP) * STEP;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/**
 * Gestes de souris (ou de stylet) sur la grille des heures : tirer un créneau, déplacer, étirer. Au doigt, l'appui
 * long et le glissement restent au défilement ; un toucher bref choisit un créneau. L'équivalent au clavier est le
 * formulaire.
 */
export function useGridGestures(
  area: RefObject<HTMLElement | null>,
  gestures: GridGestures | undefined,
) {
  const press = useRef<Press | null>(null);
  /** Un geste vient de finir : le clic qui le suit n'ouvre rien. */
  const swallow = useRef(false);
  const [slot, setSlot] = useState<GridSlot | null>(null);

  const minuteAt = (y: number) => {
    const box = area.current?.querySelector('[data-column]')?.getBoundingClientRect();
    if (box === undefined || box.height === 0) return 0;
    return clamp(((y - box.top) / box.height) * DAY_MINUTES, 0, DAY_MINUTES);
  };
  const columnAt = (x: number, fallback: string) => {
    for (const column of area.current?.querySelectorAll<HTMLElement>('[data-column]') ?? []) {
      const box = column.getBoundingClientRect();
      if (x >= box.left && x < box.right) return column.dataset.column ?? fallback;
    }
    return fallback;
  };

  const begin = (
    event: PointerEvent<HTMLElement>,
    kind: Press['kind'],
    columnKey: string,
    item: { key: string; startMinute: number; endMinute: number } | null,
  ) => {
    if (gestures === undefined || event.button !== 0 || event.pointerType === 'touch') return;
    event.stopPropagation();
    const grab = minuteAt(event.clientY);
    const at = clamp(Math.floor(grab / STEP) * STEP, 0, DAY_MINUTES - STEP);
    const start = item?.startMinute ?? at;
    const end = item?.endMinute ?? at + STEP;
    press.current = {
      kind,
      itemKey: item?.key ?? null,
      columnKey,
      start,
      end,
      grab,
      x: event.clientX,
      y: event.clientY,
      from: { start, end },
      active: false,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const p = press.current;
    if (p === null) return;
    // Bouton relâché hors de la grille : rien n'est tenu.
    if ((event.buttons & 1) === 0) {
      press.current = null;
      setSlot(null);
      return;
    }
    if (!p.active) {
      if (Math.hypot(event.clientX - p.x, event.clientY - p.y) < THRESHOLD) return;
      p.active = true;
      // Pris seulement maintenant : un simple clic doit arriver au bouton de l'événement.
      try {
        area.current?.setPointerCapture(event.pointerId);
      } catch {
        // Pointeur déjà parti : le geste continue tant qu'il reste sur la grille.
      }
    }
    const minute = minuteAt(event.clientY);
    if (p.kind === 'move') {
      const length = p.from.end - p.from.start;
      p.columnKey = columnAt(event.clientX, p.columnKey);
      p.start = clamp(snap(p.from.start + minute - p.grab), 0, Math.max(0, DAY_MINUTES - length));
      p.end = p.start + length;
    } else if (p.kind === 'resize') {
      p.end = clamp(snap(minute), Math.min(p.from.start + STEP, DAY_MINUTES), DAY_MINUTES);
    } else {
      const other = clamp(snap(minute), 0, DAY_MINUTES);
      p.start = Math.min(p.from.start, other);
      p.end = Math.max(p.from.end, other);
    }
    setSlot({ itemKey: p.itemKey, columnKey: p.columnKey, start: p.start, end: p.end });
  };

  const cancel = () => {
    if (press.current?.active === true) swallow.current = true;
    press.current = null;
    setSlot(null);
  };

  const onPointerUp = () => {
    const p = press.current;
    cancel();
    if (p?.active !== true) return;
    if (p.itemKey === null) {
      gestures?.onCreate(p.columnKey, p.start, p.end);
      return;
    }
    gestures?.onChange(p.itemKey, p.columnKey, p.start, p.end);
  };

  const active = slot !== null;
  const escape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  });
  useEffect(() => {
    if (!active) return;
    const listener = (event: KeyboardEvent) => {
      escape(event);
    };
    window.addEventListener('keydown', listener, true);
    return () => {
      window.removeEventListener('keydown', listener, true);
    };
  }, [active]);

  return {
    slot,
    begin,
    area: {
      // Avant tout élément, même ceux qui ne se déplacent pas.
      onPointerDownCapture: () => {
        swallow.current = false;
      },
      onPointerMove,
      onPointerUp,
      onPointerCancel: cancel,
      onClickCapture: (event: MouseEvent<HTMLElement>) => {
        // `detail` nul : un clic du clavier, qui ne suit aucun geste.
        if (!swallow.current || event.detail === 0) return;
        swallow.current = false;
        event.stopPropagation();
        event.preventDefault();
      },
    },
    /** Clic ou toucher bref sur une place libre. */
    pick: (columnKey: string, y: number) => {
      if (gestures === undefined) return;
      const start = clamp(Math.floor(minuteAt(y) / 30) * 30, 0, DAY_MINUTES - CLICK_MINUTES);
      gestures.onCreate(columnKey, start, start + CLICK_MINUTES);
    },
  };
}
