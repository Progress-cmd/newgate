// Une liste d'éléments et tout ce qu'on peut y faire : la même pour un dossier, les récents, les favoris et
// la recherche (D-102). La page (drive-page.tsx) garde ce qui dure d'une vue à l'autre.
import {
  Alert,
  Button,
  cx,
  Icon,
  MenuItem,
  MenuSeparator,
  PointMenu,
  Spinner,
  useAnnounce,
  VisuallyHidden,
} from '@newgate/ui';
import { useNavigate } from '@tanstack/react-router';
import {
  Fragment,
  type MouseEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type DriveAccess, type DriveNode, type FileType } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { useMedia } from '../../lib/use-media.ts';
import { usePreference } from '../../lib/use-preference.ts';
import { useStable } from '../../lib/use-stable.ts';
import { OpenPasswordDialog, ProtectDialog } from './archive-dialogs.tsx';
import { DetailsPanel, type PathStep } from './details-panel.tsx';
import { useDrivePage } from './drive-context.ts';
import { MoveDialog } from './move-dialog.tsx';
import { NameDialog } from '../../shell/name-dialog.tsx';
import { type NodeActionId, openTarget, organizable, selectionActions } from './node-actions.ts';
import { NodeGrid } from './node-grid.tsx';
import { NodeList } from './node-list.tsx';
import { plainName, protectedName } from './protectable.ts';
import { type Listing, useRefreshDrive, useShowArchiveJob, useShowFavorites } from './queries.ts';
import { InfectedDownloadDialog, ReleaseDialog } from './release-dialog.tsx';
import { runBatch } from '../../lib/run-batch.ts';
import { scanPresentation, useScanAnnouncements, useScanPolling } from './scan-status.tsx';
import { ShareDialog } from './share-dialog.tsx';
import { SelectionBar } from '../../shell/selection-bar.tsx';
import { nextSort, type Sort, SORTS, type SortKey } from './sort.ts';
import { startDownload } from './start-download.ts';
import { useListKeys } from '../../lib/use-list-keys.ts';
import { useDragToFolder } from '../../lib/use-drag-to-folder.ts';
import { useSelection } from '../../lib/use-selection.ts';
import { VersionsDialog } from './versions-dialog.tsx';
import { ViewerDialog } from './viewer-dialog.tsx';

type DialogState =
  | {
      kind: 'rename' | 'share' | 'versions' | 'release' | 'infected-download' | 'unprotect';
      node: DriveNode;
    }
  | { kind: 'viewer'; node: DriveNode; from: 'name' | 'menu' }
  | { kind: 'move' | 'protect'; nodes: readonly DriveNode[] }
  | null;

/** Menu ouvert : ses éléments, et la ligne d'où il vient. */
interface MenuState {
  nodes: readonly DriveNode[];
  from: string;
  at: { x: number; y: number; width?: number; height?: number };
  align: 'start' | 'end';
}

const NO_NODES: readonly DriveNode[] = [];
const FILTERS = ['document', 'spreadsheet', 'presentation', 'pdf', 'image'] as const;
/** Largeur à partir de laquelle le panneau de détails tient à côté de la liste (1180 px). */
const WIDE = '(width >= 73.75rem)';

export const actionsButton = (id: string) =>
  document.querySelector<HTMLElement>(`[data-actions-for="${CSS.escape(id)}"]`);
const previewButton = (id: string) =>
  document.querySelector<HTMLElement>(`[data-preview-for="${CSS.escape(id)}"]`);

export interface NodeBrowserProps {
  title: string;
  /** Au-dessus du titre (fil d'Ariane). */
  above?: ReactNode;
  /** Sous le titre : d'où vient un dossier partagé, et ce qu'on peut y faire. */
  note?: string;
  /** Sous le titre, à la place de la liste : rien à lister ici. */
  instead?: ReactNode;
  listing: Listing;
  /** Nom de la liste pour un lecteur d'écran. */
  caption: string;
  empty: string;
  pathOf: (node: DriveNode) => readonly PathStep[];
  /** Vrai si la liste vient de plusieurs dossiers : chaque ligne dit alors où elle se trouve. */
  showPath?: boolean;
  /** Vrai si un élément qui n'est plus favori quitte la liste. */
  onlyFavorites?: boolean;
  /** Ce que la personne peut faire du dossier affiché ; à soi par défaut. */
  within?: DriveAccess | undefined;
  /** Dit qui partage chaque élément, et pour quoi. */
  showSharing?: boolean;
  /** Dossiers du fil d'Ariane, où l'on peut déposer. */
  crumbs?: readonly PathStep[];
  /** Sous le titre, au-dessus de la liste et de la barre de sélection. */
  below?: ReactNode;
  filter?: { value: FileType | undefined; onChange: (value: FileType | undefined) => void };
  sort?: Sort;
}

export function NodeBrowser({
  title,
  above,
  note,
  instead,
  listing,
  caption,
  empty,
  pathOf,
  showPath = false,
  onlyFavorites = false,
  within = 'owner',
  showSharing = false,
  crumbs = [],
  below,
  filter,
  sort,
}: NodeBrowserProps) {
  const { t } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const navigate = useNavigate();
  const refresh = useRefreshDrive();
  const showFavorites = useShowFavorites();
  const showJob = useShowArchiveJob();
  const page = useDrivePage();
  // Rien d'affiché, rien à viser : ni sélection, ni raccourci sur des lignes invisibles.
  const nodes = instead === undefined ? listing.nodes : NO_NODES;
  const can = useMemo(() => ({ ...page.can, within }), [page.can, within]);

  const [view, setView] = usePreference('drive.view');
  const [, setSort] = usePreference('drive.sort');
  const [panel, setPanel] = usePreference('drive.panel');
  const wide = useMedia(WIDE);
  const finePointer = useMedia('(hover: hover) and (pointer: fine)');
  const [drawer, setDrawer] = useState(false);
  const panelOpen = wide ? panel === 'open' : drawer;
  const panelRef = useRef<HTMLElement>(null);
  const panelToggle = useRef<HTMLButtonElement>(null);
  // Ce qui reprend le focus quand le panneau par-dessus se ferme.
  const panelFrom = useRef<string | null>(null);

  const [dialog, setDialog] = useState<DialogState>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const stars = useRef<Promise<unknown>>(Promise.resolve());
  const lastPointer = useRef('mouse');
  /** Ligne d'où vient le dernier menu ouvert : elle reprend le focus quand il se ferme. */
  const menuFrom = useRef<string | null>(null);

  const ids = useMemo(() => nodes.map((n) => n.nodeId), [nodes]);
  const selection = useSelection(ids);
  const { selected } = selection;
  const chosen = nodes.filter((n) => selected.has(n.nodeId));
  const nodeOf = (id: string) => nodes.find((n) => n.nodeId === id);

  // Interrogation tant qu'une ligne attend son verdict, et annonce des verdicts arrivés (D-90).
  useScanPolling(
    nodes.some((n) => n.scan?.status === 'pending'),
    listing.refetch,
  );
  const scanned = useMemo(
    () => nodes.map((n) => ({ key: n.nodeId, name: n.name, scan: n.scan })),
    [nodes],
  );
  useScanAnnouncements(scanned);

  // Nouvelle vue : le focus va au titre, s'il n'est nulle part ailleurs.
  useEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) heading.current?.focus();
  }, []);

  // Après une modification qui retire ou renomme une ligne : focus sur la ligne voulue, sinon le titre.
  const { isFetching } = listing;
  const { takeFocus } = page;
  useEffect(() => {
    if (isFetching) return;
    const id = takeFocus();
    if (id === null) return;
    // Parti ailleurs entre-temps (la recherche, un menu) : on ne lui reprend pas le focus.
    const active = document.activeElement;
    if (active !== null && active !== document.body && active.closest('[data-node]') === null) {
      return;
    }
    (actionsButton(id) ?? heading.current)?.focus();
  }, [isFetching, nodes, takeFocus]);

  const count = selected.size;
  useEffect(() => {
    if (count > 0) announce(t('common.selection.count', { count }));
  }, [count, announce, t]);

  useEffect(() => {
    if (drawer) panelRef.current?.focus();
  }, [drawer]);

  const setPanelOpen = (open: boolean) => {
    if (wide) setPanel(open ? 'open' : 'closed');
    else setDrawer(open);
  };
  const closePanel = () => {
    setPanelOpen(false);
    const from = panelFrom.current;
    panelFrom.current = null;
    ((from === null ? null : actionsButton(from)) ?? panelToggle.current)?.focus();
  };

  /** Ligne voisine de celles qui vont disparaître : elle prendra le focus. */
  const neighbour = (gone: readonly DriveNode[]) => {
    const leaving = new Set(gone.map((n) => n.nodeId));
    const last = nodes.findLastIndex((n) => leaving.has(n.nodeId));
    const stays = (n: DriveNode) => !leaving.has(n.nodeId);
    return (nodes.slice(last + 1).find(stays) ?? nodes.slice(0, last + 1).findLast(stays))?.nodeId;
  };

  /** Un élément suit le dossier choisi avec lui : l'action ne vise que le plus haut des deux. */
  const topmost = (targets: readonly DriveNode[]) => {
    const picked = new Set(targets.map((n) => n.nodeId));
    return targets.filter((n) => !pathOf(n).some((step) => picked.has(step.nodeId)));
  };

  const attempt = async (action: () => Promise<void>) => {
    page.report(null);
    try {
      await action();
    } catch (caught) {
      page.report(caught);
      // Refus d'état (409) ou élément disparu, accès retiré compris (404) : l'affichage date, le relire.
      if (caught instanceof ApiError && [404, 409].includes(caught.status)) await refresh();
    }
  };

  const download = (node: DriveNode) =>
    attempt(async () => {
      const { url } = await api.issueDriveDownload(node.nodeId);
      startDownload(url);
      if (node.macros) page.notify(t('drive.scan.macrosNotice', { name: node.name }));
    });

  const archive = (targets: readonly DriveNode[]) =>
    attempt(async () => {
      const link = await api.issueDriveArchive(targets.map((n) => n.nodeId));
      if (link.url !== null) startDownload(link.url);
      const [first] = link.skipped;
      const same = link.skipped.every((s) => s.reason === first?.reason);
      page.reportFailures(
        link.skipped.map((item) => ({ item, error: null })),
        {
          label: link.url === null ? 'drive.archive.none' : 'drive.archive.skipped',
          count: link.skippedCount,
          reason: t(`drive.archive.reason.${same && first !== undefined ? first.reason : 'mixed'}`),
        },
      );
    });

  /** La suite se lit dans le panneau des archives. */
  const extract = (node: DriveNode) =>
    attempt(async () => {
      const job = await api.startDriveExtraction(node.nodeId, undefined);
      announce(t('drive.jobs.extract', { name: job.name }));
      await showJob.add(job);
    });
  const copy = (node: DriveNode) =>
    attempt(async () => {
      const job = await api.startDriveCopy(node.nodeId);
      announce(t('drive.jobs.copy', { name: job.name }));
      await showJob.add(job);
    });
  const compress = async (
    targets: readonly DriveNode[],
    options: { password?: string; trashOriginals?: boolean } = {},
  ) => {
    const job = await api.startDriveCompression({
      nodeIds: targets.map((n) => n.nodeId),
      ...options,
    });
    announce(t('drive.jobs.compress', { name: job.name }));
    await showJob.add(job);
  };

  /** Le mot de passe dans une copie du document lui-même (D-115). */
  const protectInside = async (
    node: DriveNode,
    { password, trashOriginals }: { password: string; trashOriginals?: boolean },
  ) => {
    const job = await api.startDriveProtection({
      nodeId: node.nodeId,
      name: protectedName(node.name, t('drive.protect.label')),
      password,
      ...(trashOriginals === true ? { trashOriginal: true } : {}),
    });
    announce(t('drive.jobs.protect', { name: job.name }));
    await showJob.add(job);
  };
  const unprotect = async (node: DriveNode, password: string) => {
    const job = await api.startDriveUnprotection({
      nodeId: node.nodeId,
      name: plainName(node.name, t('drive.protect.label'), t('drive.unprotect.label')),
      password,
    });
    announce(t('drive.jobs.unprotect', { name: job.name }));
    await showJob.add(job);
  };

  /** Défait une action sur ce qui a réussi, dit le reste, et rend le focus au premier élément remis. */
  const undoWith =
    (done: readonly DriveNode[], revert: (node: DriveNode) => Promise<DriveNode>) => async () => {
      let renamed = 0;
      let moved = 0;
      const back = await runBatch(done, async (node) => {
        const now = await revert(node);
        if (now.name !== node.name) renamed += 1;
        if (now.parentId !== node.parentId) moved += 1;
      });
      const [first] = back.done;
      if (first !== undefined) {
        page.focusLater(first.nodeId);
        page.notify(
          [
            t('common.undo.done'),
            ...(renamed > 0 ? [t('drive.undo.renamed', { count: renamed })] : []),
            ...(moved > 0 ? [t('drive.undo.moved', { count: moved })] : []),
          ].join(' '),
        );
      }
      page.reportFailures(back.failed);
      await refresh();
    };

  const trash = async (picked: readonly DriveNode[]) => {
    page.report(null);
    const targets = topmost(picked);
    const next = neighbour(targets);
    const { done, failed } = await runBatch(targets, (n) => api.trashDriveNode(n.nodeId));
    const [first] = done;
    // Ce qu'on supprime chez un autre va dans sa corbeille (D-122).
    const owner = first?.owner?.name;
    if (first !== undefined) {
      page.focusLater(next ?? '');
      page.notify(
        done.length === 1
          ? t(owner === undefined ? 'drive.announce.trashed' : 'drive.announce.trashedOf', {
              name: first.name,
              owner,
            })
          : t(owner === undefined ? 'drive.batch.trashed' : 'drive.batch.trashedOf', {
              count: done.length,
              owner,
            }),
        undoWith(done, (n) => api.restoreDriveNode(n.nodeId)),
      );
    }
    page.reportFailures(failed);
    await refresh();
  };

  const move = async (picked: readonly DriveNode[], folderId: string, folderName: string) => {
    page.report(null);
    const targets = topmost(picked);
    const next = neighbour(targets);
    const { done, failed } = await runBatch(targets, async (n) => {
      await api.updateDriveNode(n.nodeId, { parentId: folderId });
    });
    const [first] = done;
    const [refused] = failed;
    // Rien n'a bougé pour un élément seul : l'erreur se dit là où l'action a été demandée.
    if (first === undefined && targets.length === 1 && refused !== undefined) throw refused.error;
    if (first !== undefined) {
      page.focusLater(showPath ? first.nodeId : (next ?? ''));
      page.notify(
        done.length === 1
          ? t('drive.announce.moved', { name: first.name, to: folderName })
          : t('drive.batch.moved', { count: done.length, to: folderName }),
        undoWith(done, (n) => api.updateDriveNode(n.nodeId, { parentId: n.parentId ?? '' })),
      );
    }
    page.reportFailures(failed);
    await refresh();
  };

  const rename = async (node: DriveNode, name: string) => {
    const renamed = await api.updateDriveNode(node.nodeId, { name });
    setDialog(null);
    page.report(null);
    page.focusLater(node.nodeId);
    page.notify(
      t('drive.announce.renamed', { from: node.name, to: renamed.name }),
      undoWith([node], (n) => api.updateDriveNode(n.nodeId, { name: n.name })),
    );
    await refresh();
  };

  const favorite = async (targets: readonly DriveNode[], on: boolean) => {
    page.report(null);
    const changed = targets.filter((n) => n.favorite !== on);
    showFavorites(new Set(changed.map((n) => n.nodeId)), on);
    // Deux clics de suite sur la même étoile : le second appel attend la réponse du premier.
    const sent = stars.current.then(() =>
      runBatch(changed, (n) => api.setDriveFavorite(n.nodeId, on)),
    );
    stars.current = sent;
    const { failed } = await sent;
    page.reportFailures(failed);
    if (onlyFavorites && !on) page.focusLater(neighbour(changed) ?? '');
    await refresh();
  };

  const open = (node: DriveNode, from: 'name' | 'menu') => {
    const target = openTarget(node, can);
    if (target === 'folder') {
      void navigate({ to: '/drive/$folderId', params: { folderId: node.nodeId } });
    } else if (target === 'editor') {
      void navigate({ to: '/drive/edit/$fileId', params: { fileId: node.nodeId } });
    } else if (target === 'viewer') setDialog({ kind: 'viewer', node, from });
  };

  const editText = (node: DriveNode) =>
    void navigate({ to: '/drive/text/$fileId', params: { fileId: node.nodeId } });

  const perform = (action: NodeActionId, targets: readonly DriveNode[]) => {
    const [node] = targets;
    if (node === undefined) return;
    switch (action) {
      case 'open':
        open(node, 'menu');
        break;
      case 'edit':
        editText(node);
        break;
      case 'download':
        if (scanPresentation(node.scan).confirmDownload) {
          setDialog({ kind: 'infected-download', node });
        } else void download(node);
        break;
      case 'archive':
        void archive(targets);
        break;
      case 'extract':
        void extract(node);
        break;
      case 'copy':
        void copy(node);
        break;
      case 'compress':
        void attempt(() => compress(targets));
        break;
      case 'release':
      case 'share':
      case 'versions':
      case 'rename':
      case 'unprotect':
        setDialog({ kind: action, node });
        break;
      case 'move':
      case 'protect':
        setDialog({ kind: action, nodes: targets });
        break;
      case 'favorite':
      case 'unfavorite':
        void favorite(targets, action === 'favorite');
        break;
      case 'details':
        selection.only(node.nodeId);
        panelFrom.current = node.nodeId;
        setPanelOpen(true);
        break;
      case 'trash':
        if (!page.busy) void page.exclusive(() => trash(targets));
        break;
    }
  };

  /** Éléments visés depuis cette ligne : la sélection si elle en est, sinon elle seule. */
  const around = (id: string): readonly DriveNode[] => {
    if (selected.has(id)) return chosen;
    const node = nodeOf(id);
    return node === undefined ? [] : [node];
  };

  /** Une touche ne fait que ce que le menu propose. */
  const fromKeyboard = (action: NodeActionId) => {
    const offered = selectionActions(chosen, can).find((a) => a.id === action);
    if (offered !== undefined && offered.unavailable === undefined) perform(action, chosen);
  };
  useListKeys({
    ...(nodes.length > 0 ? { onSelectAll: selection.all } : {}),
    ...(count > 0
      ? {
          onClear: selection.clear,
          onDelete: () => {
            fromKeyboard('trash');
          },
        }
      : {}),
    ...(count === 1
      ? {
          onRename: () => {
            fromKeyboard('rename');
          },
        }
      : {}),
  });

  /** Ce qui est affiché se range : à soi, ou dans un dossier où l'on peut écrire. */
  const organized = within !== 'viewer';
  const stepName = (step: PathStep) => (step.name === '' ? t('drive.root') : step.name);
  const folderName = (id: string) => {
    const step = crumbs.find((c) => c.nodeId === id) ?? nodeOf(id);
    return step === undefined ? '' : stepName(step);
  };
  const movable = (node: DriveNode) => organized && organizable(node, can);
  const drag = useDragToFolder({
    files: true,
    grab: (id) => (around(id).every(movable) ? around(id) : NO_NODES),
    // Ni dans lui-même, ni dans son propre contenu, ni là où tout est déjà.
    accepts: (targets, folderId) => {
      const folder = nodeOf(folderId);
      const line = new Set([
        folderId,
        ...(folder === undefined ? [] : pathOf(folder).map((p) => p.nodeId)),
      ]);
      // Une recherche mêle ses dossiers et ceux des autres : rien ne passe des uns aux autres.
      const sameOwner = targets.every(
        (n) => folder === undefined || n.owner?.id === folder.owner?.id,
      );
      return (
        sameOwner &&
        targets.every((n) => !line.has(n.nodeId)) &&
        targets.some((n) => n.parentId !== folderId)
      );
    },
    label: (n) => t('drive.details.many', { count: n }),
    onMove: (targets, folderId) => {
      if (page.busy) return;
      // Ceux qui y sont déjà restent où ils sont.
      const moving = targets.filter((n) => n.parentId !== folderId);
      void attempt(() => page.exclusive(() => move(moving, folderId, folderName(folderId))));
    },
  });

  const onCheck = useStable((id: string, extend: boolean) => {
    if (extend) selection.range(id);
    else selection.toggle(id);
  });
  const onStar = useStable((id: string) => {
    const node = nodeOf(id);
    if (node !== undefined) void favorite([node], !node.favorite);
  });
  const onMenu = useStable((id: string, button: HTMLElement) => {
    if (menu !== null) {
      setMenu(null);
      return;
    }
    const { left: x, top: y, width, height } = button.getBoundingClientRect();
    menuFrom.current = id;
    setMenu({ nodes: around(id), from: id, at: { x, y, width, height }, align: 'end' });
  });
  const targetOf = useStable((node: DriveNode) => openTarget(node, can));
  const whereOf = (node: DriveNode) => {
    const steps = pathOf(node).map(stepName);
    // Chez un autre, le chemin commence à ce qui est partagé.
    return node.owner === null
      ? steps.join(' › ')
      : `${[t('drive.sharing.title'), ...steps].join(' › ')} · ${node.owner.name}`;
  };

  const nodeAt = (target: EventTarget) =>
    target instanceof Element
      ? nodeOf(target.closest<HTMLElement>('[data-node]')?.dataset.node ?? '')
      : undefined;

  const onClick = (event: MouseEvent) => {
    const node = nodeAt(event.target);
    const target = event.target as Element;
    if (node === undefined || target.closest('[data-control]') !== null) return;
    const opener = target.closest('[data-opens]');
    if (event.shiftKey) {
      event.preventDefault();
      selection.range(node.nodeId);
    } else if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      selection.toggle(node.nodeId);
    } else if (opener !== null) {
      // Un lien suit sa route de lui-même ; le bouton de la visionneuse attend la page.
      if (opener.tagName === 'BUTTON') open(node, 'name');
    } else if (lastPointer.current === 'touch') open(node, 'name');
    else selection.only(node.nodeId);
  };

  const shared = {
    caption,
    busy: listing.isFetching,
    nodes,
    selected,
    targetOf,
    ...(showPath ? { whereOf } : {}),
    menuFor: menu !== null && menu.align === 'end' ? menu.from : null,
    dropOn: drag.over,
    draggable: (node: DriveNode) => finePointer && movable(node),
    showSharing,
    onCheck,
    onStar,
    onMenu,
  };
  const menuActions = menu === null ? [] : selectionActions(menu.nodes, can);
  const barActions = selectionActions(chosen, can)
    // Un élément seul a son menu, juste à côté : la barre n'en garde que l'essentiel.
    .filter(
      ({ id }) =>
        id !== 'open' &&
        id !== 'edit' &&
        id !== 'versions' &&
        id !== 'unprotect' &&
        (chosen.length > 1 || (id !== 'compress' && id !== 'protect')),
    )
    .map(({ id, label, icon, unavailable }) => ({
      id,
      label: t(label),
      icon,
      ...(unavailable === undefined ? {} : { unavailable: t(`drive.scan.reason.${unavailable}`) }),
    }));

  return (
    <div className="flex items-start gap-4">
      {/* Clics et glissements remontent des lignes : une seule écoute pour toute la liste. Au clavier, les
          cases, les noms et les menus font tout ce que fait la souris. */}
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events */}
      <div
        className="flex min-w-0 flex-1 flex-col gap-3 max-sm:gap-4"
        onPointerDown={(event) => {
          lastPointer.current = event.pointerType;
        }}
        onMouseDown={(event) => {
          // Étendre la sélection ne surligne pas le texte de la page.
          if (event.shiftKey && nodeAt(event.target) !== undefined) event.preventDefault();
        }}
        onClick={onClick}
        onDoubleClick={(event) => {
          const node = nodeAt(event.target);
          const control = (event.target as Element).closest('[data-control], [data-opens]');
          if (node !== undefined && control === null) open(node, 'name');
        }}
        onContextMenu={(event) => {
          const node = nodeAt(event.target);
          if (node === undefined) return;
          event.preventDefault();
          const targets = around(node.nodeId);
          if (!selected.has(node.nodeId)) selection.only(node.nodeId);
          // Au clavier (touche Menu), l'événement n'a pas de position : celle de la ligne.
          const box = (event.target as Element).getBoundingClientRect();
          menuFrom.current = node.nodeId;
          const placed = event.clientX !== 0 || event.clientY !== 0;
          setMenu({
            nodes: targets,
            from: node.nodeId,
            at: placed ? { x: event.clientX, y: event.clientY } : { x: box.left, y: box.bottom },
            align: 'start',
          });
        }}
        {...drag.handlers}
      >
        {above}
        <div className="flex flex-wrap items-center gap-2">
          <h1
            ref={heading}
            tabIndex={-1}
            className="me-auto min-w-0 text-xl font-semibold outline-none [overflow-wrap:anywhere]"
          >
            {title}
          </h1>
          <div className="flex gap-1">
            <div role="group" aria-label={t('drive.view.label')} className="flex gap-1">
              {(['list', 'grid'] as const).map((kind) => (
                <ToggleButton
                  key={kind}
                  icon={kind}
                  label={t(`drive.view.${kind}`)}
                  pressed={view === kind}
                  onClick={() => {
                    setView(kind);
                  }}
                />
              ))}
            </div>
            <ToggleButton
              ref={panelToggle}
              icon="info"
              label={t('drive.details.toggle')}
              pressed={panelOpen}
              onClick={() => {
                panelFrom.current = null;
                setPanelOpen(!panelOpen);
              }}
            />
          </div>
        </div>

        {note !== undefined && <p className="-mt-2 text-sm text-muted">{note}</p>}
        {below}
        {instead ?? (
          <>
            {count > 0 ? (
              <SelectionBar
                count={count}
                actions={barActions}
                busy={page.busy}
                onAction={(id) => {
                  perform(id as NodeActionId, chosen);
                }}
                onClear={() => {
                  const [first] = chosen;
                  selection.clear();
                  // La barre disparaît avec son bouton.
                  (
                    document.querySelector<HTMLElement>(
                      `[data-node="${CSS.escape(first?.nodeId ?? '')}"] input[type=checkbox]`,
                    ) ?? heading.current
                  )?.focus();
                }}
              />
            ) : (
              (filter !== undefined || sort !== undefined) && (
                <div className="flex min-h-13 flex-wrap items-center gap-2 max-sm:gap-3">
                  {filter !== undefined && (
                    <div
                      role="group"
                      aria-label={t('drive.filter.label')}
                      className="flex flex-wrap gap-2"
                    >
                      {([undefined, ...FILTERS] as const).map((type) => (
                        <button
                          key={type ?? 'all'}
                          type="button"
                          aria-pressed={filter.value === type}
                          className="min-h-9 rounded-full border border-border px-3 text-sm hover:bg-surface aria-pressed:border-accent aria-pressed:bg-tint aria-pressed:font-semibold aria-pressed:text-accent"
                          onClick={() => {
                            filter.onChange(type);
                          }}
                        >
                          {t(`drive.filter.${type ?? 'all'}`)}
                        </button>
                      ))}
                    </div>
                  )}
                  {/* En liste sur un écran moyen ou large, les en-têtes de colonne trient. */}
                  {sort !== undefined && (
                    <select
                      aria-label={t('drive.sortBy.label')}
                      value={`${sort.key}:${sort.order}`}
                      className={cx(
                        'ms-auto h-9 max-w-full rounded-md border border-border bg-bg px-2 text-sm text-text',
                        view === 'list' && 'md:hidden',
                      )}
                      onChange={(event) => {
                        const found = SORTS.find((s) => s.value === event.target.value);
                        if (found !== undefined) setSort(found.value);
                      }}
                    >
                      {SORTS.map(({ value, label }) => (
                        <option key={value} value={value}>
                          {t(`drive.sortBy.${label}`)}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )
            )}

            {listing.error !== null && (
              <Alert tone="error">{problemMessage(t, listing.error)}</Alert>
            )}
            {listing.isPending ? (
              <Spinner label={t('app.loading')} />
            ) : nodes.length === 0 && listing.error !== null ? null : nodes.length === 0 ? (
              <p className="py-6 text-muted">
                {filter?.value === undefined ? empty : t('drive.filter.empty')}
              </p>
            ) : view === 'grid' ? (
              <NodeGrid {...shared} />
            ) : (
              <NodeList
                {...shared}
                onCheckAll={() => {
                  if (count === nodes.length) selection.clear();
                  else selection.all();
                }}
                {...(sort === undefined
                  ? {}
                  : {
                      sort,
                      onSort: (key: SortKey) => {
                        setSort(nextSort(sort, key));
                      },
                    })}
              />
            )}
            {listing.hasNextPage && (
              <div>
                <Button
                  variant="secondary"
                  disabled={listing.isFetchingNextPage}
                  onClick={() => void listing.loadMore()}
                >
                  {t('drive.loadMore')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      {panelOpen && (
        <DetailsPanel
          ref={panelRef}
          nodes={chosen}
          pathOf={pathOf}
          can={can}
          overlay={!wide}
          onAction={(action, node) => {
            perform(action, [node]);
          }}
          onClose={closePanel}
          onLeave={() => {
            setDrawer(false);
          }}
        />
      )}

      <PointMenu
        at={menu?.at ?? null}
        align={menu?.align ?? 'start'}
        label={
          menu?.nodes.length === 1
            ? t('drive.actionsFor', { name: menu.nodes[0]?.name })
            : t('drive.selection.actionsFor', { count: menu?.nodes.length ?? 0 })
        }
        keepOpenFor={(target) =>
          menu?.align === 'end' && actionsButton(menu.from)?.contains(target) === true
        }
        onClose={() => {
          setMenu(null);
        }}
        onCloseAutoFocus={() => {
          // L'action a pu placer le focus ailleurs : un dialogue, un champ, le panneau.
          const active = document.activeElement;
          if (document.querySelector('dialog[open]') !== null) return;
          if (active !== null && active !== document.body) return;
          if (menuFrom.current !== null) actionsButton(menuFrom.current)?.focus();
        }}
      >
        {menuActions.map(({ id, label, icon, unavailable }) => (
          <Fragment key={id}>
            {id === 'trash' && <MenuSeparator />}
            <MenuItem
              {...(unavailable === undefined
                ? {
                    onSelect: () => {
                      if (menu !== null) perform(id, menu.nodes);
                    },
                  }
                : { unavailableReason: t(`drive.scan.reason.${unavailable}`) })}
            >
              <Icon name={icon} size={18} />
              {t(label)}
            </MenuItem>
          </Fragment>
        ))}
      </PointMenu>

      {dialog?.kind === 'rename' && (
        <NameDialog
          open
          help={t('drive.dialog.nameHelp')}
          title={t('drive.dialog.renameTitle', { name: dialog.node.name })}
          submitLabel={t('drive.dialog.save')}
          initial={dialog.node.name}
          select={dialog.node.kind === 'file' ? 'stem' : 'all'}
          returnFocusTo={() => actionsButton(dialog.node.nodeId)}
          onClose={() => {
            setDialog(null);
          }}
          onSubmit={(value) => page.exclusive(() => rename(dialog.node, value))}
        />
      )}
      {dialog?.kind === 'share' && (
        <ShareDialog
          node={dialog.node}
          returnFocusTo={() => actionsButton(dialog.node.nodeId) ?? heading.current}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'viewer' && (
        <ViewerDialog
          node={dialog.node}
          rows={nodes}
          hasNextPage={listing.hasNextPage}
          loadMore={listing.loadMore}
          onEdit={editText}
          returnFocusTo={() =>
            (dialog.from === 'name' ? previewButton : actionsButton)(dialog.node.nodeId) ??
            heading.current
          }
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'versions' && (
        <VersionsDialog
          node={dialog.node}
          returnFocusTo={() => actionsButton(dialog.node.nodeId)}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'release' && (
        <ReleaseDialog
          nodeId={dialog.node.nodeId}
          name={dialog.node.name}
          returnFocusTo={() => actionsButton(dialog.node.nodeId)}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'infected-download' && (
        <InfectedDownloadDialog
          name={dialog.node.name}
          signature={dialog.node.scan?.signature ?? null}
          returnFocusTo={() => actionsButton(dialog.node.nodeId)}
          onConfirm={() => void download(dialog.node)}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'protect' && (
        <ProtectDialog
          nodes={dialog.nodes}
          returnFocusTo={() => actionsButton(dialog.nodes[0]?.nodeId ?? '') ?? heading.current}
          onClose={() => {
            setDialog(null);
          }}
          onSubmit={async (inside, options) => {
            await (inside === null
              ? compress(dialog.nodes, options)
              : protectInside(inside, options));
            page.report(null);
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'unprotect' && (
        <OpenPasswordDialog
          kind="document"
          name={dialog.node.name}
          refused={false}
          returnFocusTo={() => actionsButton(dialog.node.nodeId) ?? heading.current}
          onClose={() => {
            setDialog(null);
          }}
          onSubmit={async (password) => {
            await unprotect(dialog.node, password);
            page.report(null);
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'move' && (
        <MoveDialog
          nodes={dialog.nodes}
          returnFocusTo={() => actionsButton(dialog.nodes[0]?.nodeId ?? '') ?? heading.current}
          onClose={() => {
            setDialog(null);
          }}
          onMove={async (folderId, name) => {
            await page.exclusive(() => move(dialog.nodes, folderId, name));
            setDialog(null);
          }}
        />
      )}
    </div>
  );
}

function ToggleButton({
  icon,
  label,
  pressed,
  onClick,
  ref,
}: {
  icon: 'list' | 'grid' | 'info';
  label: string;
  pressed: boolean;
  onClick: () => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={pressed}
      title={label}
      className="grid size-10 place-items-center pointer-coarse:size-11 rounded-md text-muted hover:bg-surface aria-pressed:bg-tint aria-pressed:text-accent"
      onClick={onClick}
    >
      <Icon name={icon} />
      <VisuallyHidden>{label}</VisuallyHidden>
    </button>
  );
}
