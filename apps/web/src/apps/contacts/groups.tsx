// Groupes de contacts à l'écran (D-136) : une étiquette sur chaque fiche. Un groupe naît avec son premier
// contact et disparaît avec le dernier.
import { Alert, Button, Dialog } from '@newgate/ui';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApiClient, Contact, ContactGroup } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { ConfirmDialog } from '../../shell/confirm-dialog.tsx';
import { useLeftFailure } from '../../shell/left-failure.tsx';
import { NameDialog } from '../../shell/name-dialog.tsx';
import { useContactGroups, useRefreshContacts } from './queries.ts';

/** Limites de l'API : nom donné à un groupe, contacts rangés par demande, destinataires d'un message. */
const NAME_MAX = 100;
const MEMBERS_MAX = 500;
const RECIPIENTS_MAX = 100;

const NONE: readonly ContactGroup[] = [];

/** Le groupe qui porte déjà ce nom, même écrit avec d'autres majuscules ; sinon le nom tel quel. */
export function groupNamed(typed: string, known: readonly string[]): string {
  const name = typed.trim();
  if (known.includes(name)) return name;
  return known.find((one) => one.toLowerCase() === name.toLowerCase()) ?? name;
}

type Mark = boolean | 'mixed';

function Check({
  name,
  mark,
  onChange,
}: {
  name: string;
  mark: Mark;
  onChange: (on: boolean) => void;
}) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current !== null) box.current.indeterminate = mark === 'mixed';
  }, [mark]);
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-surface">
      <input
        ref={box}
        type="checkbox"
        checked={mark === true}
        className="size-5 shrink-0 accent-accent"
        onChange={(e) => {
          onChange(e.target.checked);
        }}
      />
      <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
    </label>
  );
}

/** Cases des groupes connus, et le nom d'un nouveau. */
export function GroupFields({
  names,
  markOf,
  onMark,
  typed,
  onTyped,
}: {
  names: readonly string[];
  markOf: (name: string) => Mark;
  onMark: (name: string, on: boolean) => void;
  typed: string;
  onTyped: (value: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="flex flex-col gap-3">
      {names.length > 0 && (
        <div className="max-h-60 overflow-y-auto">
          {names.map((name) => (
            <Check
              key={name}
              name={name}
              mark={markOf(name)}
              onChange={(on) => {
                onMark(name, on);
              }}
            />
          ))}
        </div>
      )}
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="font-medium">
          {t('contacts.groups.new')}
        </label>
        <input
          id={id}
          value={typed}
          maxLength={NAME_MAX}
          autoComplete="off"
          className="w-full min-w-0 rounded-md border border-border bg-bg px-3 py-2 text-text"
          onChange={(e) => {
            onTyped(e.target.value);
          }}
        />
      </div>
    </div>
  );
}

/** Groupes de plusieurs contacts à la fois : ce qui n'est pas touché ne change pas. */
export function GroupsDialog({
  contacts,
  onClose,
  onSaved,
}: {
  contacts: readonly Contact[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const refresh = useRefreshContacts();
  const known = useContactGroups().data ?? NONE;
  const [marks, setMarks] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const names = known.map(({ name }) => name);

  const markOf = (name: string): Mark => {
    const chosen = marks.get(name);
    if (chosen !== undefined) return chosen;
    const inside = contacts.filter((c) => c.groups.includes(name)).length;
    return inside === contacts.length ? true : inside > 0 ? 'mixed' : false;
  };

  const save = async () => {
    const asked = new Map(marks);
    const added = groupNamed(typed, names);
    if (added !== '') asked.set(added, true);
    setBusy(true);
    setError(null);
    try {
      for (const [name, member] of asked) {
        const ids = contacts.map((c) => c.id);
        for (let from = 0; from < ids.length; from += MEMBERS_MAX) {
          await api.setContactGroupMembers(name, ids.slice(from, from + MEMBERS_MAX), member);
        }
      }
      await refresh();
      onSaved();
      onClose();
    } catch (caught) {
      // Une partie a pu être écrite : la liste doit la montrer.
      await refresh();
      setError(caught);
      setBusy(false);
    }
  };

  return (
    <Dialog open title={t('contacts.groups.edit')} dismissible={!busy} onClose={onClose}>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void save();
        }}
      >
        <GroupFields
          names={names}
          markOf={markOf}
          onMark={(name, on) => {
            setMarks((before) => new Map(before).set(name, on));
          }}
          typed={typed}
          onTyped={setTyped}
        />
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t('contacts.form.cancel')}
          </Button>
          <Button type="submit" disabled={busy}>
            {t('contacts.form.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

async function everyone(api: ApiClient, group: string): Promise<Contact[]> {
  const all: Contact[] = [];
  let cursor: string | undefined;
  do {
    const page = await api.listContacts({
      group,
      limit: 500,
      ...(cursor === undefined ? {} : { cursor }),
    });
    all.push(...page.items);
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  return all;
}

/** Ce qu'on fait du groupe affiché : lui écrire, le renommer, le retirer. */
export function GroupActions({
  group,
  gone,
  onRenamed,
  onRemoved,
}: {
  group: string;
  /** Fiches supprimées à l'écran, que le serveur a encore. */
  gone: ReadonlySet<string>;
  onRenamed: (name: string) => void;
  onRemoved: () => void;
}) {
  const { t } = useTranslation();
  const { api, config } = useServices();
  const navigate = useNavigate();
  const refresh = useRefreshContacts();
  const sayElsewhere = useLeftFailure();
  const known = useContactGroups().data ?? NONE;
  const [asking, setAsking] = useState<'rename' | 'remove' | { join: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const attempt = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await task();
    } catch (caught) {
      setProblem(problemMessage(t, caught));
      // Un grand groupe s'écrit par lots : une partie a pu l'être.
      void refresh();
    } finally {
      setBusy(false);
    }
  };
  const write = () =>
    attempt(async () => {
      const members = (await everyone(api, group)).filter((c) => !gone.has(c.id));
      // Autre groupe ou autre page entre-temps : rien ne s'ouvre à l'improviste.
      if (!here.current) return;
      const reached = members.flatMap(({ name, emails: [first] }) =>
        first === undefined ? [] : [{ name: name.full, email: first.value }],
      );
      if (reached.length === 0 || reached.length > RECIPIENTS_MAX) {
        setProblem(
          reached.length === 0
            ? t('contacts.groups.noAddress')
            : t('contacts.groups.tooMany', { count: reached.length }),
        );
        return;
      }
      const skipped = members.length - reached.length;
      if (skipped > 0) {
        sayElsewhere(t('contacts.groups.skipped', { count: skipped, name: group }));
      }
      await navigate({ to: '/mail/compose', state: { mailTo: reached } });
    });
  const rename = async (name: string) => {
    if (name !== group) await api.renameContactGroup(group, name);
    onRenamed(name);
    await refresh();
  };

  return (
    <>
      <div role="group" aria-label={group} className="flex flex-wrap gap-2">
        {config.webmail && (
          <Button
            aria-label={t('contacts.groups.write')}
            disabled={busy}
            onClick={() => void write()}
          >
            {t('contacts.groups.short.write')}
          </Button>
        )}
        <Button
          variant="secondary"
          aria-label={t('contacts.groups.rename')}
          disabled={busy}
          onClick={() => {
            setAsking('rename');
          }}
        >
          {t('contacts.groups.short.rename')}
        </Button>
        <Button
          variant="secondary"
          aria-label={t('contacts.groups.remove')}
          disabled={busy}
          onClick={() => {
            setAsking('remove');
          }}
        >
          {t('contacts.groups.short.remove')}
        </Button>
      </div>
      {problem !== null && <Alert tone="error">{problem}</Alert>}
      {asking === 'rename' && (
        <NameDialog
          open
          title={t('contacts.groups.rename')}
          submitLabel={t('contacts.form.save')}
          initial={group}
          select="all"
          maxLength={NAME_MAX}
          onSubmit={async (typed) => {
            const others = known.map(({ name }) => name).filter((name) => name !== group);
            const name = groupNamed(typed, others);
            if (others.includes(name)) {
              setAsking({ join: name });
              return;
            }
            await rename(name);
          }}
          onClose={() => {
            setAsking(null);
          }}
        />
      )}
      {typeof asking === 'object' && asking !== null && (
        <ConfirmDialog
          title={t('contacts.groups.joinTitle')}
          text={t('contacts.groups.joinText', { name: group, to: asking.join })}
          action={t('contacts.groups.join')}
          tone="primary"
          onConfirm={() => {
            setAsking(null);
            void attempt(() => rename(asking.join));
          }}
          onClose={() => {
            setAsking(null);
          }}
        />
      )}
      {asking === 'remove' && (
        <ConfirmDialog
          title={t('contacts.groups.removeTitle', { name: group })}
          text={t('contacts.groups.removeText')}
          action={t('contacts.groups.remove')}
          onConfirm={() => {
            setAsking(null);
            void attempt(async () => {
              await api.removeContactGroup(group);
              onRemoved();
              await refresh();
            });
          }}
          onClose={() => {
            setAsking(null);
          }}
        />
      )}
    </>
  );
}
