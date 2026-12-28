// Statuts d'analyse dans Fichiers (D-90) : ce que dit et permet chaque état, la mention affichée,
// l'interrogation bornée et les annonces aux lecteurs d'écran. L'interface ne présume jamais un statut :
// elle montre celui que l'API rapporte, et le serveur refuse de toute façon ce qui n'est pas permis.
import { cx, StatusBadge, type StatusTone, useAnnounce } from '@newgate/ui';
import type { TFunction } from 'i18next';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DriveNode } from '../../lib/api.ts';
import { nameDoubt } from './name-doubt.ts';
import { asksPassword } from './protectable.ts';
import { ScanIcon, type ScanIconName } from './icons.tsx';

/** Analyse d'un contenu, telle que l'API la rapporte à cet utilisateur. */
export type ScanInfo = NonNullable<DriveNode['scan']>;

export type MentionLabel =
  | 'pending'
  | 'infected'
  | 'infectedNoSignature'
  | 'encrypted'
  | 'bomb'
  | 'limits'
  | 'tooLarge'
  | 'protected';

/** Pourquoi un téléchargement est indisponible (clé de `drive.scan.reason.*`) : toujours dit, jamais générique. */
export type DownloadReason =
  'uploaderOnly' | 'uploaderOnlyAlways' | 'infected' | 'releaseFirst' | 'unscannable';
/** Pourquoi un fichier ne se compresse ni ne s'extrait (mêmes clés). */
export type ArchiveReason = 'waitForScan' | 'threat' | 'notScanned';
export type UnavailableReason = DownloadReason | ArchiveReason;
export type Availability<R = UnavailableReason> = { ok: true } | { ok: false; reason: R };

export interface Mention {
  label: MentionLabel;
  signature?: string;
  tone: StatusTone;
  icon: ScanIconName;
  /** Libéré par l'utilisateur (`self`) ou par l'administration (`admin`). */
  released: 'self' | 'admin' | null;
}

export interface ScanPresentation {
  mention: Mention | null;
  download: Availability<DownloadReason>;
  /** Le nom ouvre l'éditeur. Un contenu en cours d'analyse l'attend (l'éditeur patiente) ; le serveur tranche. */
  editor: boolean;
  /** « Libérer pour moi » est proposé (absent, jamais désactivé, sinon). */
  canRelease: boolean;
  /** Un `infected` libéré par l'administration demande une confirmation avant le téléchargement. */
  confirmDownload: boolean;
}

const OPEN: ScanPresentation = {
  mention: null,
  download: { ok: true },
  editor: true,
  canRelease: false,
  confirmDownload: false,
};

/** Reflète `scanAccess` (modules/drive/src/domain/scan.ts) : le serveur reste seul juge. */
export function scanPresentation(scan: ScanInfo | null): ScanPresentation {
  if (scan === null) return OPEN;
  const depositorOnly = (reason: DownloadReason): Availability<DownloadReason> =>
    scan.mine ? { ok: true } : { ok: false, reason };
  switch (scan.status) {
    case 'clean':
      return OPEN;
    case 'pending':
      return {
        mention: { label: 'pending', tone: 'neutral', icon: 'hourglass', released: null },
        download: depositorOnly('uploaderOnly'),
        editor: true,
        canRelease: false,
        confirmDownload: false,
      };
    case 'infected': {
      const mention: Mention = {
        label: scan.signature === null ? 'infectedNoSignature' : 'infected',
        tone: 'danger',
        icon: 'triangle',
        released: scan.released ? 'admin' : null,
      };
      if (scan.signature !== null) mention.signature = scan.signature;
      const allowed = scan.released && scan.mine;
      return {
        mention,
        download: allowed ? { ok: true } : { ok: false, reason: 'infected' },
        editor: false,
        canRelease: false,
        confirmDownload: allowed,
      };
    }
    case 'unscannable': {
      if (scan.reason === 'too_large') {
        return {
          mention: { label: 'tooLarge', tone: 'neutral', icon: 'minus', released: null },
          download: depositorOnly('uploaderOnlyAlways'),
          editor: false,
          canRelease: false,
          confirmDownload: false,
        };
      }
      if (scan.reason === 'protected') {
        return {
          mention: { label: 'protected', tone: 'neutral', icon: 'lock', released: null },
          download: depositorOnly('uploaderOnlyAlways'),
          editor: false,
          canRelease: false,
          confirmDownload: false,
        };
      }
      const label: MentionLabel =
        scan.reason === 'bomb' ? 'bomb' : scan.reason === 'limits' ? 'limits' : 'encrypted';
      const download: Availability<DownloadReason> =
        scan.released && scan.mine
          ? { ok: true }
          : { ok: false, reason: scan.mine ? 'releaseFirst' : 'unscannable' };
      return {
        mention: scan.released
          ? { label, tone: 'neutral', icon: 'released', released: 'self' }
          : { label, tone: 'warning', icon: 'unknown', released: null },
        download,
        editor: false,
        canRelease: !scan.released && scan.mine,
        confirmDownload: false,
      };
    }
  }
}

/** Entre-t-il dans une archive gardée dans Fichiers ? Un contenu sain seulement (D-113). */
export function archivable(scan: ScanInfo | null): Availability<ArchiveReason> {
  if (scan === null || scan.status === 'clean') return { ok: true };
  if (scan.status === 'pending') return { ok: false, reason: 'waitForScan' };
  return { ok: false, reason: scan.status === 'infected' ? 'threat' : 'notScanned' };
}

/** Une archive chiffrée ou trop grosse s'extrait aussi, par qui l'a déposée : chaque fichier sera analysé. */
export function extractable(scan: ScanInfo | null): Availability<ArchiveReason> {
  const own =
    scan?.status === 'unscannable' &&
    scan.mine &&
    (scan.reason === 'encrypted' || scan.reason === 'too_large' || scan.reason === 'protected');
  return own ? { ok: true } : archivable(scan);
}

/** Mention d'un état : texte toujours visible, signature en texte brut isolé de la direction du texte. */
export function ScanMention({
  scan,
  className,
  signatureOnly = false,
}: {
  scan: ScanInfo | null;
  className?: string;
  /** Sous un titre qui dit déjà « Menace détectée » : la signature, sans le répéter. */
  signatureOnly?: boolean;
}) {
  const { t } = useTranslation();
  const mention = scanPresentation(scan).mention;
  if (mention === null) return null;
  const note =
    mention.released === 'self'
      ? t('drive.scan.released')
      : mention.released === 'admin'
        ? t('drive.scan.releasedByAdmin')
        : null;
  // Sans signature, il ne reste à dire que la libération, quand il y en a une.
  const unnamed = signatureOnly && mention.signature === undefined;
  if (unnamed && note === null) return null;
  return (
    <StatusBadge
      tone={mention.tone}
      icon={<ScanIcon name={mention.icon} />}
      {...(className === undefined ? {} : { className })}
    >
      {mention.label === 'infected' ? (
        <>
          {!signatureOnly && `${t('drive.scan.infectedLead')} `}
          <bdi dir="ltr" className="[overflow-wrap:anywhere]">
            {mention.signature}
          </bdi>
        </>
      ) : unnamed ? (
        note
      ) : (
        t(
          mention.label === 'pending' && scan?.mine === false
            ? 'drive.scan.pendingOther'
            : `drive.scan.${mention.label}`,
        )
      )}
      {!unnamed && note !== null && ` · ${note}`}
    </StatusBadge>
  );
}

/** L'antivirus déclare sain un document qu'il n'a pas pu lire (D-88) : c'est `locked` qui le dit protégé (D-115). */
export function PasswordMention() {
  const { t } = useTranslation();
  return (
    <StatusBadge tone="neutral" icon={<ScanIcon name="lock" />}>
      {t('drive.scan.protected')}
    </StatusBadge>
  );
}

/** Un document sain peut porter des macros (D-125) : sans danger tant qu'on ne les active pas. */
export function MacrosMention() {
  const { t } = useTranslation();
  return (
    <StatusBadge tone="warning" icon={<ScanIcon name="triangle" />}>
      {t('drive.scan.macros')}
    </StatusBadge>
  );
}

export function NameMention() {
  const { t } = useTranslation();
  return (
    <StatusBadge tone="warning" icon={<ScanIcon name="triangle" />}>
      {t('drive.nameDoubt.label')}
    </StatusBadge>
  );
}

/**
 * Mentions d'une ligne de liste. Une ligne qui a attendu son verdict garde cette place, vide, tant qu'elle est
 * affichée : sinon tout ce qui est dessous remonterait, parfois juste sous un clic.
 */
export function ScanLine({ node, className }: { node: DriveNode; className: string }) {
  const { scan } = node;
  const [waited, setWaited] = useState(false);
  if (scan?.status === 'pending' && !waited) setWaited(true);
  const blocked = scanPresentation(scan).mention !== null;
  const password = !blocked && asksPassword(node);
  const doubtful = nameDoubt(node.name) !== null;
  if (blocked || password || node.macros || doubtful) {
    return (
      <span data-scan-line="" className={className}>
        <span className="flex flex-wrap gap-x-2 gap-y-1">
          {blocked && <ScanMention scan={scan} />}
          {password && <PasswordMention />}
          {node.macros && <MacrosMention />}
          {doubtful && <NameMention />}
        </span>
      </span>
    );
  }
  if (!waited) return null;
  return (
    <span data-scan-line="" aria-hidden="true" className={cx(className, 'invisible')}>
      <StatusBadge tone="neutral" icon={<ScanIcon name="hourglass" />}>
        {'\u00a0'}
      </StatusBadge>
    </span>
  );
}

/** Interrogation : toutes les 3 s au début, puis espacée jusqu'à 30 s ; arrêtée après 10 minutes. */
export const POLL_STOP_MS = 600_000;
export function nextPollDelay(elapsedMs: number): number | null {
  if (elapsedMs >= POLL_STOP_MS) return null;
  return Math.min(30_000, 3_000 * 2 ** Math.floor(elapsedMs / 30_000));
}

/**
 * Relève périodiquement tant que `active` : la mention reste après l'arrêt, un rechargement relance. Un seul
 * minuteur à la fois, aucun si rien n'est en attente. Onglet masqué : rien n'est demandé, puis tout l'est au retour.
 */
export function useScanPolling(active: boolean, poll: () => void): void {
  const run = useEffectEvent(poll);
  useEffect(() => {
    if (!active) return;
    let start = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const delay = nextPollDelay(Date.now() - start);
      if (delay === null) return;
      timer = setTimeout(() => {
        run();
        schedule();
      }, delay);
    };
    const onVisibility = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') return;
      start = Date.now();
      run();
      schedule();
    };
    if (document.visibilityState !== 'hidden') schedule();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active]);
}

export interface ScanMove {
  name: string;
  /** Verdict arrivé. */
  to: ScanInfo;
}

const lower = (t: TFunction, key: string) => t(key).toLocaleLowerCase();

/** Une seule annonce pour tous les verdicts arrivés entre deux relevés ; rien s'il n'y en a pas. */
export function announceTransitions(t: TFunction, moves: readonly ScanMove[]): string | null {
  const [first] = moves;
  if (first === undefined) return null;
  if (moves.length === 1) {
    const { name, to } = first;
    if (to.status === 'clean') return t('drive.scan.announce.clean', { name });
    if (to.status === 'infected') return t('drive.scan.announce.infected', { name });
    const label = scanPresentation(to).mention?.label ?? 'encrypted';
    return t('drive.scan.announce.unscannable', { name, reason: lower(t, `drive.scan.${label}`) });
  }
  const count = (status: ScanInfo['status']) => moves.filter((m) => m.to.status === status).length;
  const parts = [
    ['Clean', count('clean')],
    ['Infected', count('infected')],
    ['Unscannable', count('unscannable')],
  ] as const;
  return t('drive.scan.announce.group', {
    count: moves.length,
    parts: parts
      .filter(([, n]) => n > 0)
      .map(([key, n]) => t(`drive.scan.announce.group${key}`, { count: n }))
      .join(', '),
  });
}

/**
 * Annonce (région live polie partagée) les verdicts arrivés pour des contenus vus `pending` au relevé
 * précédent : jamais au premier chargement, jamais pour une interrogation sans changement. `items` doit être
 * stable entre deux relevés (mémoïsé).
 */
export function useScanAnnouncements(
  items: readonly { key: string; name: string; scan: ScanInfo | null }[],
): void {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const seen = useRef<Map<string, ScanInfo['status']> | null>(null);
  useEffect(() => {
    const before = seen.current;
    const now = new Map<string, ScanInfo['status']>();
    const moves: ScanMove[] = [];
    for (const { key, name, scan } of items) {
      if (scan === null) continue;
      now.set(key, scan.status);
      const arrived =
        before?.get(key) === 'pending' &&
        scan.status !== 'pending' &&
        // « Trop volumineux » et « Protégé » sont dits d'emblée, jamais attendus.
        scan.reason !== 'too_large' &&
        scan.reason !== 'protected';
      if (arrived) moves.push({ name, to: scan });
    }
    seen.current = now;
    const message = announceTransitions(t, moves);
    if (message !== null) announce(message);
  }, [items, t, announce]);
}
