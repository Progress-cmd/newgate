// Fenêtre « Partager » : donner un accès, changer ou retirer ceux qui existent (D-122). Chaque geste vaut tout de suite.
import { Alert, Button, Dialog, Icon, Spinner, useLiveRegion, VisuallyHidden } from '@newgate/ui';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useCallback, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DriveNode, DriveShare, Member, ShareSubject } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices, useSession } from '../../lib/services.ts';
import { displayName } from '../../shell/account-menu.tsx';
import { type MemberChoice, MemberField } from './member-field.tsx';
import { useDriveShares, useRefreshDrive } from './queries.ts';
import { Avatar, nameOf, shareKey } from './share-access.tsx';

const subjectOf = ({ type, id }: Member): ShareSubject => ({ type, id });
type Level = DriveShare['permission'];
const LEVELS = ['viewer', 'editor'] as const;
const NOTHING: MemberChoice = { text: '', member: null };
const SELECT =
  'min-h-10 rounded-md border border-border bg-bg px-2 text-text pointer-coarse:min-h-11';

/** `choose` : rien n'est choisi dans la liste ; sinon l'erreur du serveur. */
type Problem = { choose: true } | { error: unknown } | null;

export function ShareDialog({
  node,
  onClose,
  returnFocusTo,
}: {
  node: DriveNode;
  onClose: () => void;
  returnFocusTo?: () => HTMLElement | null | undefined;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      title={t('drive.sharing.dialog', { name: node.name })}
      onClose={onClose}
      {...(returnFocusTo === undefined ? {} : { returnFocusTo })}
    >
      <Sharing node={node} onClose={onClose} />
    </Dialog>
  );
}

function Sharing({ node, onClose }: { node: DriveNode; onClose: () => void }) {
  const { t } = useTranslation();
  const { api } = useServices();
  // Dans la fenêtre : la région de l'appli, derrière elle, est inerte.
  const { region, announce } = useLiveRegion();
  const refresh = useRefreshDrive();
  const shares = useDriveShares(node.nodeId);
  const [choice, setChoice] = useState<MemberChoice>(NOTHING);
  const [level, setLevel] = useState<Level>('viewer');
  const [problem, setProblem] = useState<Problem>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const onChoice = useCallback((next: MemberChoice) => {
    setChoice(next);
    setProblem(null);
  }, []);
  const ids = { field: useId(), nobody: useId(), help: useId(), error: useId(), list: useId() };

  const turn = useRef<Promise<unknown>>(Promise.resolve());
  /** Un geste à la fois, chacun après le précédent : aucun n'est perdu. Vrai s'il a réussi. */
  const attempt = (action: () => Promise<void>, said: string): Promise<boolean> => {
    // Ici, pas au début de chaque geste : le refus du précédent resterait sinon invisible.
    setProblem(null);
    const mine = turn.current.then(() => run(action, said));
    turn.current = mine;
    return mine;
  };
  const run = async (action: () => Promise<void>, said: string): Promise<boolean> => {
    setBusy(true);
    try {
      await action();
      announce(said);
      return true;
    } catch (error) {
      setProblem({ error });
      return false;
    } finally {
      // Même après un refus : la liste a pu changer ailleurs.
      await refresh();
      setBusy(false);
    }
  };

  const give = async () => {
    // Le bouton se dit désactivé : un double clic ne partage pas deux fois.
    if (busy) return;
    const { member } = choice;
    if (member === null) {
      setProblem({ choose: true });
      field.current?.focus();
      return;
    }
    const said = t('drive.sharing.given', {
      name: member.name,
      level: t(`drive.sharing.${level}`),
    });
    if (await attempt(() => api.shareDriveNode(node.nodeId, subjectOf(member), level), said)) {
      setChoice(NOTHING);
    }
    field.current?.focus();
  };
  const change = (subject: Member, to: Level) =>
    attempt(
      () => api.shareDriveNode(node.nodeId, subjectOf(subject), to),
      t('drive.sharing.changed', {
        name: nameOf(t, subject),
        level: t(`drive.sharing.${to}`),
      }),
    );
  const remove = async (subject: Member) => {
    const said = t('drive.sharing.removed', { name: nameOf(t, subject) });
    // La ligne disparaît avec le bouton qui a le focus.
    if (await attempt(() => api.unshareDriveNode(node.nodeId, subjectOf(subject)), said)) {
      field.current?.focus();
    }
  };

  const levels = LEVELS.map((value) => (
    <option key={value} value={value}>
      {t(`drive.sharing.${value}`)}
    </option>
  ));
  return (
    <div className="flex flex-col gap-4">
      {region}
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void give();
        }}
      >
        <label htmlFor={ids.field} className="font-medium">
          {t('drive.sharing.who')}
        </label>
        <div className="flex flex-wrap items-start gap-2">
          <div className="min-w-0 flex-[1_1_14rem]">
            <MemberField
              ref={field}
              id={ids.field}
              value={choice}
              onValue={onChoice}
              announce={announce}
              helpId={ids.nobody}
              placeholder={t('drive.sharing.placeholder')}
              aria-describedby={`${ids.nobody} ${problem === null ? ids.help : ids.error}`}
              aria-invalid={problem !== null && 'choose' in problem ? true : undefined}
              className="min-h-10 w-full rounded-md border border-border bg-bg px-3 text-text pointer-coarse:min-h-11"
              data-autofocus=""
            />
          </div>
          <div className="flex gap-2 max-sm:flex-1">
            <select
              aria-label={t('drive.sharing.level')}
              value={level}
              className={`${SELECT} max-sm:flex-1`}
              onChange={(event) => {
                setLevel(event.target.value as Level);
              }}
            >
              {levels}
            </select>
            <Button
              type="submit"
              aria-disabled={busy}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            >
              {t('drive.share')}
            </Button>
          </div>
        </div>
        <p id={ids.help} className="text-sm text-muted">
          <strong>{t('drive.sharing.viewer')}</strong>
          {t('drive.sharing.colon')} {t('drive.sharing.viewerHelp')}{' '}
          <strong>{t('drive.sharing.editor')}</strong>
          {t('drive.sharing.colon')}{' '}
          {t(`drive.sharing.${node.kind === 'file' ? 'editorHelpFile' : 'editorHelpFolder'}`)}
        </p>
        {problem !== null && (
          <div id={ids.error}>
            <Alert tone="error">
              {'choose' in problem ? t('drive.sharing.choose') : problemMessage(t, problem.error)}
            </Alert>
          </div>
        )}
      </form>

      <div className="flex flex-col gap-3">
        <h3 id={ids.list} className="font-semibold">
          {t('drive.sharing.access')}
        </h3>
        <ul aria-labelledby={ids.list} className="flex flex-col gap-3">
          <Me />
          {shares.data?.map((share) => {
            const { subject, permission, from } = share;
            const name = nameOf(t, subject);
            return from === null ? (
              <PersonRow
                key={shareKey(share)}
                member={subject}
                name={name}
                detail={subject.email ?? (subject.type === 'group' && t('drive.sharing.group'))}
              >
                <span className="flex items-center gap-1 max-sm:w-full max-sm:ps-11">
                  <select
                    aria-label={t('drive.sharing.accessOf', { name })}
                    value={permission}
                    className={`${SELECT} max-sm:flex-1`}
                    onChange={(event) => void change(subject, event.target.value as Level)}
                  >
                    {levels}
                  </select>
                  <button
                    type="button"
                    className="grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-surface pointer-coarse:size-11"
                    onClick={() => void remove(subject)}
                  >
                    <Icon name="close" />
                    <VisuallyHidden>{t('drive.sharing.remove', { name })}</VisuallyHidden>
                  </button>
                </span>
              </PersonRow>
            ) : (
              <PersonRow
                key={shareKey(share)}
                member={subject}
                name={name}
                detail={
                  <>
                    {t('drive.sharing.from')}{' '}
                    <Link
                      to="/drive/$folderId"
                      params={{ folderId: from.nodeId }}
                      className="text-accent underline"
                      onClick={onClose}
                    >
                      {from.name}
                    </Link>
                  </>
                }
              >
                <span className="text-sm text-muted max-sm:w-full max-sm:ps-11">
                  {t(`drive.sharing.${permission}`)}
                </span>
              </PersonRow>
            );
          })}
        </ul>
        {shares.isPending && <Spinner label={t('app.loading')} />}
        {shares.isError && <Alert tone="error">{problemMessage(t, shares.error)}</Alert>}
      </div>
      <div className="flex justify-end">
        <Button variant="secondary" onClick={onClose}>
          {t('drive.sharing.close')}
        </Button>
      </div>
    </div>
  );
}

/** La personne connectée, propriétaire de ce qu'elle partage. */
function Me() {
  const { t } = useTranslation();
  const { api } = useServices();
  const session = useSession();
  const user = session.status === 'authenticated' ? session.user : null;
  // Même clé que le menu du compte : déjà lu.
  const me = useQuery({
    queryKey: ['me', user?.profile.sub ?? ''],
    queryFn: () => api.getMe(),
    enabled: user !== null,
  });
  if (user === null) return null;
  const name = displayName(user, me.data);
  return (
    <PersonRow
      member={{ type: 'user', name }}
      name={t('drive.sharing.you', { name })}
      detail={me.data?.user.email ?? user.profile.email}
    >
      <span className="text-sm text-muted max-sm:w-full max-sm:ps-11">
        {t('drive.sharing.owner')}
      </span>
    </PersonRow>
  );
}

/** Une personne, et ce qu'on peut lui changer ; sur téléphone, sous son nom. */
function PersonRow({
  member,
  name,
  detail,
  children,
}: {
  member: Pick<Member, 'type' | 'name'>;
  name: string;
  detail: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="flex items-center gap-x-3 gap-y-1 max-sm:flex-wrap">
      <Avatar {...member} />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <bdi className="block">{name}</bdi>
        <bdi className="block text-sm text-muted">{detail}</bdi>
      </span>
      {children}
    </li>
  );
}
