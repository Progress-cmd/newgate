// Qui a accès à un élément : la pastille d'une personne ou d'un groupe, et la section du panneau de détails.
import { Button, Icon } from '@newgate/ui';
import type { TFunction } from 'i18next';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { DriveNode, DriveShare, Member } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { initials } from '../../shell/account-menu.tsx';
import type { NodeAction } from './node-actions.ts';
import { useDriveShares } from './queries.ts';

/** Nom affiché ; un compte ou un groupe disparu n'en a plus. */
export const nameOf = (t: TFunction, { name }: Pick<Member, 'name'>) =>
  name === '' ? t('drive.sharing.gone') : name;

export const shareKey = ({ subject, from }: DriveShare) =>
  `${subject.type}:${subject.id}:${from?.nodeId ?? ''}`;

export function Avatar({ type, name }: Pick<Member, 'type' | 'name'>) {
  return type === 'group' || name === '' ? (
    <span
      aria-hidden="true"
      className="grid size-8 shrink-0 place-items-center rounded-full bg-tint text-accent"
    >
      <Icon name="people" size={18} />
    </span>
  ) : (
    <span
      aria-hidden="true"
      className="grid size-8 shrink-0 place-items-center rounded-full bg-accent text-sm font-semibold text-accent-text"
    >
      {initials(name)}
    </span>
  );
}

/** Section « Qui a accès » d'un élément à soi ; `share` : l'action du menu, avec sa raison si elle est refusée. */
export function AccessSection({
  node,
  share,
  onShare,
}: {
  node: DriveNode;
  share: NodeAction | undefined;
  onShare: () => void;
}) {
  const { t } = useTranslation();
  const shares = useDriveShares(node.nodeId);
  const titleId = useId();
  const reasonId = useId();
  const reason = share?.unavailable;
  const level = ({ permission, from }: DriveShare) => {
    const text = t(`drive.sharing.${permission}`);
    return from === null ? text : t('drive.sharing.fromNamed', { level: text, name: from.name });
  };
  return (
    <div className="flex flex-col gap-3 text-sm">
      <h3 id={titleId} className="font-semibold">
        {t('drive.sharing.access')}
      </h3>
      {shares.isError ? (
        <p className="text-muted">{problemMessage(t, shares.error)}</p>
      ) : shares.data?.length === 0 ? (
        <p className="text-muted">{t('drive.sharing.onlyYou')}</p>
      ) : (
        <ul aria-labelledby={titleId} className="flex flex-col gap-3">
          {shares.data?.map((s) => (
            <li key={shareKey(s)} className="flex items-center gap-3">
              <Avatar {...s.subject} />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <bdi className="block">{nameOf(t, s.subject)}</bdi>
                <span className="block text-muted">{level(s)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <Button
        variant="secondary"
        className="self-start"
        aria-disabled={reason === undefined ? undefined : true}
        aria-describedby={reason === undefined ? undefined : reasonId}
        onClick={() => {
          if (reason === undefined) onShare();
        }}
      >
        <Icon name="people" size={18} />
        {t(shares.data?.length === 0 ? 'drive.share' : 'drive.sharing.manage')}
      </Button>
      {reason !== undefined && (
        <p id={reasonId} className="text-muted">
          {t(`drive.scan.reason.${reason}`)}
        </p>
      )}
    </div>
  );
}
