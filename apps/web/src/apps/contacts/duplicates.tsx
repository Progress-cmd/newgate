// Doublons (D-136) : les fiches qui se ressemblent, puis le résultat d'une fusion, vu avant de la faire.
import { Alert, Button, Dialog, Spinner } from '@newgate/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type Contact, type MergePreview } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { addressLines } from './address.ts';
import { Avatar } from './avatar.tsx';
import { formatBirthday } from './birthday.ts';
import { useContactDuplicates, useContactPhoto, useRefreshContacts } from './queries.ts';

/** Fiches par fusion, comme l'API. */
export const MERGED_MAX = 20;

type Merge = (ids: string[], version: string) => Promise<Contact>;
type Merged = (kept: Contact, removed: readonly string[]) => void;

export function DuplicatesDialog({
  chosen,
  gone,
  merge,
  onMerged,
  onClose,
}: {
  /** Fiches cochées dans la liste ; `null` : chercher dans tout le carnet. */
  chosen: readonly Contact[] | null;
  /** Fiches supprimées à l'écran, que le serveur a encore. */
  gone: ReadonlySet<string>;
  merge: Merge;
  onMerged: Merged;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [compared, setCompared] = useState(chosen);
  const [busy, setBusy] = useState(false);
  /** Fiches fusionnées, que la liste relue n'aura plus. */
  const [removed, setRemoved] = useState<readonly string[]>([]);
  const back =
    chosen === null
      ? () => {
          setCompared(null);
        }
      : onClose;
  return (
    <Dialog
      // Une étape, un dialogue : son titre est lu et le focus y repart.
      key={compared === null ? 'list' : 'merge'}
      open
      dismissible={!busy}
      title={t(compared === null ? 'contacts.duplicates.title' : 'contacts.duplicates.mergeTitle')}
      onClose={compared === null ? onClose : back}
    >
      {compared === null ? (
        <DuplicateList
          gone={new Set([...gone, ...removed])}
          onCompare={setCompared}
          onClose={onClose}
        />
      ) : (
        <MergeForm
          contacts={compared}
          busy={busy}
          setBusy={setBusy}
          merge={merge}
          onMerged={(kept, merged) => {
            setRemoved((before) => [...before, ...merged]);
            back();
            onMerged(kept, merged);
          }}
          onBack={back}
        />
      )}
    </Dialog>
  );
}

function DuplicateList({
  gone,
  onCompare,
  onClose,
}: {
  gone: ReadonlySet<string>;
  onCompare: (contacts: readonly Contact[]) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const found = useContactDuplicates();
  const sets = (found.data?.items ?? [])
    .map(({ reasons, contacts }) => ({
      reasons,
      contacts: contacts.filter((c) => !gone.has(c.id)),
    }))
    .filter(({ contacts }) => contacts.length > 1);
  return (
    <div className="flex flex-col gap-4">
      {found.isPending && <Spinner label={t('app.loading')} />}
      {found.isError && <Alert tone="error">{problemMessage(t, found.error)}</Alert>}
      {found.data !== undefined && (
        <p>{t(sets.length === 0 ? 'contacts.duplicates.none' : 'contacts.duplicates.intro')}</p>
      )}
      {found.data !== undefined && found.data.total > found.data.items.length && (
        <p className="text-sm text-muted">
          {t('contacts.duplicates.more', {
            shown: found.data.items.length,
            total: found.data.total,
          })}
        </p>
      )}
      {sets.length > 0 && (
        <ul aria-label={t('contacts.duplicates.title')} className="flex flex-col gap-3">
          {sets.map(({ reasons, contacts: all }) => {
            const contacts = all.slice(0, MERGED_MAX);
            const [first] = contacts;
            return (
              <li
                key={contacts.map((c) => c.id).join(' ')}
                className="flex flex-wrap items-center gap-3 rounded-md border border-border p-3"
              >
                <div className="min-w-0 flex-1 basis-52">
                  <ul>
                    {contacts.map((contact) => (
                      <li key={contact.id} className="[overflow-wrap:anywhere]">
                        <bdi className="font-medium">{contact.name.full}</bdi>
                      </li>
                    ))}
                  </ul>
                  <p className="text-sm text-muted first-letter:uppercase">
                    {reasons.map((r) => t(`contacts.duplicates.reasons.${r}`)).join(', ')}
                  </p>
                  {all.length > contacts.length && (
                    <p className="text-sm text-muted">
                      {t('contacts.duplicates.cut', { shown: contacts.length, total: all.length })}
                    </p>
                  )}
                </div>
                <Button
                  variant="secondary"
                  aria-label={t('contacts.duplicates.compareNamed', {
                    name: first?.name.full ?? '',
                  })}
                  onClick={() => {
                    onCompare(contacts);
                  }}
                >
                  {t('contacts.duplicates.compare')}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <Button variant="secondary" className="self-end" onClick={onClose}>
        {t('contacts.import.close')}
      </Button>
    </div>
  );
}

function MergeForm({
  contacts,
  busy,
  setBusy,
  merge,
  onMerged,
  onBack,
}: {
  contacts: readonly Contact[];
  busy: boolean;
  setBusy: (busy: boolean) => void;
  merge: Merge;
  onMerged: Merged;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const refresh = useRefreshContacts();
  const [kept, setKept] = useState(contacts[0]?.id ?? '');
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const others = contacts.map((c) => c.id).filter((id) => id !== kept && !left.has(id));
  const ids = [kept, ...others];
  const preview = useQuery({
    // Hors de la famille « contacts » : relu exprès, jamais dans le dos de qui le lit.
    queryKey: ['contact-merge', ...ids],
    queryFn: () => api.previewContactMerge(ids),
    enabled: others.length > 0,
    staleTime: Infinity,
    gcTime: 0,
  });
  const ready = others.length > 0 && !preview.isFetching ? preview.data : undefined;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const submit = async () => {
    if (ready === undefined || busy) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await merge(ids, ready.version);
      setBusy(false);
      onMerged(saved, others);
      await refresh();
    } catch (caught) {
      if (!alive.current) return;
      setBusy(false);
      const changed = caught instanceof ApiError && caught.type === '/problems/contact-changed';
      setError(changed ? t('contacts.duplicates.changed') : problemMessage(t, caught));
      if (changed) await Promise.all([preview.refetch(), refresh()]);
    }
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset className="min-w-0">
        <legend className="mb-1 font-medium">{t('contacts.duplicates.keep')}</legend>
        {contacts.map((contact) => (
          <div key={contact.id} className="flex flex-wrap items-center gap-x-4">
            <label className="flex min-h-11 min-w-0 flex-1 basis-52 cursor-pointer items-center gap-3 py-1">
              <input
                type="radio"
                name="kept"
                className="size-5 shrink-0 accent-accent"
                checked={contact.id === kept}
                disabled={busy}
                onChange={() => {
                  setKept(contact.id);
                  setLeft((before) => new Set([...before].filter((id) => id !== contact.id)));
                }}
              />
              <Face contact={contact} />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <bdi className="font-medium">{contact.name.full}</bdi>
                {[...contact.emails, ...contact.phones].map(({ value }, i) => (
                  <bdi key={i} className="block text-sm text-muted">
                    {value}
                  </bdi>
                ))}
              </span>
            </label>
            {contacts.length > 2 && (
              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-5 accent-accent"
                  aria-label={t('contacts.duplicates.include', { name: contact.name.full })}
                  checked={!left.has(contact.id)}
                  disabled={busy || contact.id === kept}
                  onChange={(e) => {
                    const inside = e.target.checked;
                    setLeft((before) => {
                      const next = new Set(before);
                      if (inside) next.delete(contact.id);
                      else next.add(contact.id);
                      return next;
                    });
                  }}
                />
                {t('contacts.duplicates.includeShort')}
              </label>
            )}
          </div>
        ))}
      </fieldset>
      {preview.isFetching && <Spinner label={t('app.loading')} />}
      {others.length > 0 && preview.isError && (
        <Alert tone="error">{problemMessage(t, preview.error)}</Alert>
      )}
      {ready !== undefined && <Result preview={ready} contacts={contacts} />}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <p className="text-sm text-muted">{t('contacts.duplicates.warning')}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" disabled={busy} onClick={onBack}>
          {t('contacts.duplicates.back')}
        </Button>
        <Button type="submit" disabled={busy || ready === undefined}>
          {t('contacts.duplicates.merge')}
        </Button>
      </div>
    </form>
  );
}

function Face({ contact }: { contact: Contact }) {
  const photo = useContactPhoto(contact);
  return <Avatar small name={contact.name.full} photo={photo.url} />;
}

function Result({
  preview: { contact, dropped },
  contacts,
}: {
  preview: MergePreview;
  contacts: readonly Contact[];
}) {
  const { t, i18n } = useTranslation();
  /** La photo se lit encore dans la fiche d'où elle vient. */
  const pictured =
    contact.photo === undefined ? undefined : contacts.find((c) => c.photo === contact.photo);
  const day = (value: string | undefined) =>
    value === undefined ? undefined : formatBirthday(value, i18n.language);
  const rows: [string, (string | undefined)[]][] = [
    [t('contacts.card.emails'), contact.emails.map((e) => e.value)],
    [t('contacts.card.phones'), contact.phones.map((p) => p.value)],
    [t('contacts.card.address'), contact.addresses.map((a) => addressLines(a).join(', '))],
    [t('contacts.card.nickname'), [contact.nickname]],
    [t('contacts.card.organization'), [contact.organization]],
    [t('contacts.card.title'), [contact.title]],
    [t('contacts.card.birthday'), [day(contact.birthday)]],
    [t('contacts.card.websites'), contact.websites],
    [t('contacts.groups.title'), contact.groups],
    [t('contacts.card.note'), [contact.note]],
  ];
  return (
    <>
      <section
        aria-label={t('contacts.duplicates.result')}
        className="flex flex-col gap-2 rounded-md bg-surface p-3"
      >
        <h3 className="text-sm text-muted">{t('contacts.duplicates.result')}</h3>
        <div className="flex items-center gap-3">
          {pictured !== undefined && <Face contact={pictured} />}
          <p className="min-w-0 font-semibold [overflow-wrap:anywhere]">
            <bdi>{contact.name.full}</bdi>
          </p>
        </div>
        <dl className="flex flex-col gap-2">
          {rows.map(([label, values]) => {
            const shown = values.filter((v) => v !== undefined && v !== '');
            return (
              shown.length > 0 && (
                <div key={label}>
                  <dt className="text-sm text-muted">{label}</dt>
                  {shown.map((value, i) => (
                    <dd key={i} className="[overflow-wrap:anywhere] whitespace-pre-line">
                      {value}
                    </dd>
                  ))}
                </div>
              )
            );
          })}
        </dl>
      </section>
      {dropped.length > 0 && (
        <Alert tone="info">
          <p>{t('contacts.duplicates.droppedTitle')}</p>
          <ul className="list-disc ps-5">
            {dropped.map(({ field, value }) => (
              <li key={`${field} ${value ?? ''}`} className="[overflow-wrap:anywhere]">
                {t(`contacts.duplicates.dropped.${field}`, {
                  value: field === 'birthday' ? day(value) : value,
                })}
              </li>
            ))}
          </ul>
        </Alert>
      )}
    </>
  );
}
