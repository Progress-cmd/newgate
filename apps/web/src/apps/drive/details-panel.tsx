import { Button, cx, Icon, VisuallyHidden } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { type ReactNode, type Ref, useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { DriveNode } from '../../lib/api.ts';
import { formatBytes, formatDate } from '../../lib/format.ts';
import { TypeIcon, typeOf } from './icons.tsx';
import { type NodeActionContext, nodeActions, type NodeActionId } from './node-actions.ts';
import { nameDoubt } from './name-doubt.ts';
import { asksPassword } from './protectable.ts';
import {
  MacrosMention,
  NameMention,
  PasswordMention,
  ScanMention,
  scanPresentation,
} from './scan-status.tsx';
import { AccessSection } from './share-access.tsx';
import { VersionList } from './version-list.tsx';

export type PathStep = { nodeId: string; name: string };

export interface DetailsPanelProps {
  nodes: readonly DriveNode[];
  /** Dossiers au-dessus d'un élément, de la racine à son parent. */
  pathOf: (node: DriveNode) => readonly PathStep[];
  can: NodeActionContext;
  /** Par-dessus la page, quand la fenêtre est trop étroite pour la garder à côté. */
  overlay: boolean;
  onAction: (action: NodeActionId, node: DriveNode) => void;
  /** Fermé par son bouton ou Échap : la page rend le focus. */
  onClose: () => void;
  /** Quitté par le focus, déjà ailleurs : seulement le retirer. */
  onLeave: () => void;
  ref?: Ref<HTMLElement>;
}

/** Détails de la sélection : type, taille, dates, emplacement, analyse et versions. */
export function DetailsPanel({
  nodes,
  pathOf,
  can,
  overlay,
  onAction,
  onClose,
  onLeave,
  ref,
}: DetailsPanelProps) {
  const { t, i18n } = useTranslation();
  const [node] = nodes;
  const several = nodes.length > 1;
  const total = nodes.reduce((sum, n) => sum + (n.kind === 'file' ? n.sizeBytes : 0), 0);
  return (
    <>
      {overlay && (
        // Au doigt et à la souris seulement : au clavier, Échap et « Fermer les détails ».
        <button
          type="button"
          aria-hidden="true"
          tabIndex={-1}
          className="fixed inset-0 z-40 bg-black/40"
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={onClose}
        />
      )}
      {/* Le panneau ne fait qu'écouter Échap et la sortie du focus. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <aside
        ref={ref}
        aria-label={t('drive.details.title')}
        tabIndex={-1}
        className={cx(
          'flex flex-col gap-4 overflow-y-auto bg-bg p-4 outline-none',
          overlay
            ? 'fixed inset-y-0 end-0 z-50 w-full shadow-lg sm:w-80'
            : 'not-low:sticky not-low:top-18 w-77 shrink-0 self-start rounded-md border border-border not-low:max-h-[calc(100dvh-6rem)]',
        )}
        onKeyDown={(event) => {
          if (!overlay || event.key !== 'Escape' || event.defaultPrevented) return;
          event.preventDefault();
          onClose();
        }}
        onBlur={(event) => {
          // Le focus part vers le contenu : il ne doit pas rester caché dessous (WCAG 2.4.11).
          const to = event.relatedTarget;
          if (!overlay || to === null || event.currentTarget.contains(to)) return;
          if (to.closest('dialog') === null) onLeave();
        }}
      >
        <div className="flex items-start gap-2">
          <h2 className="min-w-0 flex-1 pt-1.5 font-semibold [overflow-wrap:anywhere]">
            {several
              ? t('drive.details.many', { count: nodes.length })
              : (node?.name ?? t('drive.details.title'))}
          </h2>
          <button
            type="button"
            className="grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-surface"
            onClick={onClose}
          >
            <Icon name="close" />
            <VisuallyHidden>{t('drive.details.close')}</VisuallyHidden>
          </button>
        </div>
        {node === undefined ? (
          <p className="text-muted">{t('drive.details.none')}</p>
        ) : several ? (
          <p className="text-muted">
            {t('drive.details.total', { size: formatBytes(total, i18n.language) })}
          </p>
        ) : (
          <NodeDetails
            key={node.nodeId}
            node={node}
            path={pathOf(node)}
            can={can}
            onAction={onAction}
          />
        )}
      </aside>
    </>
  );
}

function NodeDetails({
  node,
  path,
  can,
  onAction,
}: {
  node: DriveNode;
  path: readonly PathStep[];
  can: NodeActionContext;
  onAction: DetailsPanelProps['onAction'];
}) {
  const { t, i18n } = useTranslation();
  const reasonId = useId();
  const file = node.kind === 'file';
  const parent = path.at(-1);
  const mine = node.owner === null;
  const doubt = nameDoubt(node.name);
  const main = nodeActions(node, can).filter((a) => ['open', 'download', 'archive'].includes(a.id));
  const reason = main.find((a) => a.unavailable !== undefined)?.unavailable;
  const row = (term: string, value: ReactNode) => (
    <>
      <dt className="text-muted">{term}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
    </>
  );
  return (
    <>
      <div className="grid place-items-center rounded-md border border-border bg-surface py-6">
        <TypeIcon node={node} size={72} />
      </div>
      {main.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {main.map(({ id, label, icon, unavailable }, index) => (
            <Button
              key={id}
              variant={index === 0 ? 'primary' : 'secondary'}
              aria-disabled={unavailable === undefined ? undefined : true}
              aria-describedby={unavailable === undefined ? undefined : reasonId}
              onClick={() => {
                if (unavailable === undefined) onAction(id, node);
              }}
            >
              <Icon name={icon} size={18} />
              {t(label)}
            </Button>
          ))}
          {reason !== undefined && (
            <p id={reasonId} className="text-sm text-muted">
              {t(`drive.scan.reason.${reason}`)}
            </p>
          )}
        </div>
      )}
      <div>
        <h3 className="mb-2 text-sm font-semibold">{t('drive.details.info')}</h3>
        <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2 text-sm">
          {doubt !== null &&
            row(
              t('drive.details.name'),
              <>
                <NameMention />
                <span className="mt-1 block">{t(`drive.nameDoubt.${doubt}`)}</span>
              </>,
            )}
          {row(t('drive.details.type'), t(`drive.type.${typeOf(node)}`))}
          {file && row(t('drive.details.size'), formatBytes(node.sizeBytes, i18n.language))}
          {row(
            t('drive.details.modified'),
            <time dateTime={node.updatedAt}>{formatDate(node.updatedAt, i18n.language)}</time>,
          )}
          {row(
            t('drive.details.created'),
            <time dateTime={node.createdAt}>{formatDate(node.createdAt, i18n.language)}</time>,
          )}
          {node.owner !== null && (
            <>
              {row(t('drive.sharing.by'), node.owner.name)}
              {row(t('drive.sharing.level'), t(`drive.sharing.${node.access}`))}
            </>
          )}
          {parent !== undefined &&
            row(
              t('drive.details.location'),
              <Link
                to="/drive/$folderId"
                params={{ folderId: parent.nodeId }}
                className="inline-block min-h-6 text-accent underline-offset-4 hover:underline"
              >
                {path.map((p) => (p.name === '' ? t('drive.root') : p.name)).join(' › ')}
              </Link>,
            )}
          {node.scan !== null &&
            row(
              t('drive.details.scan'),
              scanPresentation(node.scan).mention !== null ? (
                <ScanMention scan={node.scan} />
              ) : asksPassword(node) ? (
                <PasswordMention />
              ) : (
                t('drive.details.clean')
              ),
            )}
          {node.macros &&
            row(
              t('drive.details.macros'),
              <>
                <MacrosMention />
                <span className="mt-1 block">{t('drive.scan.macrosAdvice')}</span>
              </>,
            )}
        </dl>
      </div>
      {mine && (
        <AccessSection
          node={node}
          share={nodeActions(node, can).find((a) => a.id === 'share')}
          onShare={() => {
            onAction('share', node);
          }}
        />
      )}
      {file && node.access !== 'viewer' && (
        <div className="flex flex-col gap-2 text-sm">
          <h3 className="font-semibold">{t('drive.versions.open')}</h3>
          <VersionList node={node} canRestore />
        </div>
      )}
    </>
  );
}
