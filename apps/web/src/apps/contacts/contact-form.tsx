import { Alert, Button, Dialog, Icon, VisuallyHidden } from '@newgate/ui';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  type ApiClient,
  type Contact,
  type ContactAddress,
  type ContactChanges,
  EMAIL_TYPES,
  PHONE_TYPES,
} from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { useRefreshContacts } from './queries.ts';

const ADDRESS_FIELDS = ['street', 'postcode', 'locality', 'region', 'country'] as const;

interface Fields {
  given: string;
  family: string;
  emails: Contact['emails'];
  phones: Contact['phones'];
  address: Record<(typeof ADDRESS_FIELDS)[number], string>;
  organization: string;
  note: string;
}

function initialFields(contact: Contact | null): Fields {
  const address = contact?.address ?? {};
  return {
    // Un contact venu d'ailleurs peut n'avoir qu'un nom affiché : il sert de prénom à modifier.
    given:
      contact?.name.given ?? (contact?.name.family === undefined ? (contact?.name.full ?? '') : ''),
    family: contact?.name.family ?? '',
    emails: contact?.emails ?? [],
    phones: contact?.phones ?? [],
    address: {
      street: address.street ?? '',
      postcode: address.postcode ?? '',
      locality: address.locality ?? '',
      region: address.region ?? '',
      country: address.country ?? '',
    },
    organization: contact?.organization ?? '',
    note: contact?.note ?? '',
  };
}

/** Valeurs à écrire : lignes vides retirées, champs vides absents. */
function normalize(f: Fields) {
  const address: ContactAddress = {};
  for (const key of ADDRESS_FIELDS) if (f.address[key].trim() !== '') address[key] = f.address[key];
  return {
    name: {
      ...(f.given.trim() === '' ? {} : { given: f.given.trim() }),
      ...(f.family.trim() === '' ? {} : { family: f.family.trim() }),
      full: [f.given.trim(), f.family.trim()].filter((p) => p !== '').join(' '),
    },
    emails: f.emails.filter((e) => e.value.trim() !== ''),
    phones: f.phones.filter((p) => p.value.trim() !== ''),
    address: Object.keys(address).length === 0 ? null : address,
    organization: f.organization.trim() === '' ? null : f.organization,
    note: f.note.trim() === '' ? null : f.note,
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const NONE: ReadonlySet<string> = new Set();

interface Twin {
  email: string;
  name: string;
}

/** Fiches qui portent déjà une de ces adresses. */
async function twinsOf(
  api: ApiClient,
  emails: Contact['emails'],
  gone: ReadonlySet<string>,
): Promise<Twin[]> {
  const twins = await Promise.all(
    emails.map(async ({ value }) => {
      const email = value.trim().toLowerCase();
      // Une recherche qui échoue n'empêche pas d'enregistrer.
      const found = await api.listContacts({ query: email, limit: 20 }).catch(() => null);
      const twin = found?.items.find(
        (c) => !gone.has(c.id) && c.emails.some((e) => e.value.toLowerCase() === email),
      );
      return twin === undefined ? [] : [{ email, name: twin.name.full }];
    }),
  );
  return twins.flat();
}

export function ContactForm({
  contact,
  addressBookId,
  gone = NONE,
  onClose,
  onSaved,
}: {
  /** `null` : nouveau contact. */
  contact: Contact | null;
  addressBookId: string | undefined;
  /** Fiches supprimées à l'écran, que le serveur a encore. */
  gone?: ReadonlySet<string>;
  onClose: () => void;
  onSaved: (saved: Contact) => void;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const refresh = useRefreshContacts();
  const [initial] = useState(() => initialFields(contact));
  const [fields, setFields] = useState(initial);
  const [missingName, setMissingName] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  /** Fiches qui portent déjà une des adresses : on prévient une fois, sans empêcher. */
  const [twins, setTwins] = useState<Twin[]>([]);
  // Fermé pendant la recherche de doublons : rien ne doit être créé.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const givenInput = useRef<HTMLInputElement>(null);
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;
  const set = (patch: Partial<Fields>) => {
    setFields((f) => ({ ...f, ...patch }));
    if (patch.emails !== undefined) setTwins([]);
  };
  // Après l'ajout ou le retrait d'une ligne, le focus suit (champ ajouté, ou bouton « Ajouter »).
  const pendingFocus = useRef<string | null>(null);
  const focusAfterRender = (name: string) => {
    pendingFocus.current = id(name);
  };
  useEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    pendingFocus.current = null;
    document.getElementById(target)?.focus();
  }, [fields]);

  const save = async () => {
    if (fields.given.trim() === '' && fields.family.trim() === '') {
      setMissingName(true);
      givenInput.current?.focus();
      return;
    }
    setMissingName(false);
    setBusy(true);
    const next = normalize(fields);
    try {
      if (contact === null) {
        const found = twins.length > 0 ? [] : await twinsOf(api, next.emails, gone);
        if (!open.current) return;
        if (found.length > 0) {
          setTwins(found);
          setBusy(false);
          return;
        }
      }
      let saved: Contact;
      if (contact === null) {
        saved = await api.createContact({
          ...(addressBookId === undefined ? {} : { addressBookId }),
          name: next.name,
          emails: next.emails,
          phones: next.phones,
          ...(next.address === null ? {} : { address: next.address }),
          ...(next.organization === null ? {} : { organization: next.organization }),
          ...(next.note === null ? {} : { note: next.note }),
        });
      } else {
        const before = normalize(initial);
        const changes: ContactChanges = {};
        if (fields.given !== initial.given || fields.family !== initial.family) {
          changes.name = next.name;
        }
        for (const key of ['emails', 'phones', 'address', 'organization', 'note'] as const) {
          if (!same(next[key], before[key])) Object.assign(changes, { [key]: next[key] });
        }
        saved =
          Object.keys(changes).length === 0
            ? contact
            : await api.updateContact(contact.id, changes);
      }
      await refresh();
      onSaved(saved);
      onClose();
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  };

  const input = 'w-full min-w-0 rounded-md border border-border bg-bg px-3 py-2 text-text';
  const text = (
    name: string,
    label: string,
    value: string,
    onChange: (v: string) => void,
    type = 'text',
  ) => (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id(name)} className="font-medium">
        {label}
      </label>
      <input
        id={id(name)}
        type={type}
        value={value}
        className={input}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
    </div>
  );

  return (
    <Dialog
      open
      title={contact === null ? t('contacts.form.createTitle') : t('contacts.form.editTitle')}
      onClose={onClose}
    >
      <form
        className="flex flex-col gap-4 max-sm:gap-5"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void save();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={id('given')} className="font-medium">
              {t('contacts.form.given')}
            </label>
            <input
              ref={givenInput}
              id={id('given')}
              data-autofocus=""
              value={fields.given}
              maxLength={200}
              aria-invalid={missingName ? true : undefined}
              aria-describedby={missingName ? id('name-error') : undefined}
              className={input}
              onChange={(e) => {
                set({ given: e.target.value });
              }}
            />
          </div>
          {text('family', t('contacts.form.family'), fields.family, (family) => {
            set({ family });
          })}
        </div>
        {missingName && (
          <div id={id('name-error')}>
            <Alert tone="error">{t('contacts.form.nameMissing')}</Alert>
          </div>
        )}

        <fieldset className="flex min-w-0 flex-col gap-4 sm:gap-2">
          <legend className="font-medium max-sm:mb-2">{t('contacts.form.emails')}</legend>
          {fields.emails.map((email, index) => {
            const n = String(index + 1);
            const update = (patch: Partial<Contact['emails'][number]>) => {
              set({ emails: fields.emails.map((e, i) => (i === index ? { ...e, ...patch } : e)) });
            };
            return (
              <div key={index} className="flex flex-wrap items-end gap-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor={id(`email-type-${n}`)} className="text-sm text-muted">
                    {t('contacts.form.emailType', { n })}
                  </label>
                  <select
                    id={id(`email-type-${n}`)}
                    value={email.type}
                    className="rounded-md border border-border bg-bg px-2 py-2 text-text"
                    onChange={(e) => {
                      update({ type: e.target.value as (typeof EMAIL_TYPES)[number] });
                    }}
                  >
                    {EMAIL_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {t(`contacts.emailTypes.${type}`)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex min-w-0 grow basis-60 items-end gap-2">
                  <div className="flex min-w-0 grow flex-col gap-1">
                    <label htmlFor={id(`email-${n}`)} className="text-sm text-muted">
                      {t('contacts.form.email', { n })}
                    </label>
                    <input
                      id={id(`email-${n}`)}
                      type="email"
                      value={email.value}
                      maxLength={320}
                      className={input}
                      onChange={(e) => {
                        update({ value: e.target.value });
                      }}
                    />
                  </div>
                  <Button
                    variant="ghost"
                    className="px-3"
                    onClick={() => {
                      set({ emails: fields.emails.filter((_, i) => i !== index) });
                      focusAfterRender('add-email');
                    }}
                  >
                    <Icon name="trash" />
                    <VisuallyHidden>{t('contacts.form.removeEmail', { n })}</VisuallyHidden>
                  </Button>
                </div>
              </div>
            );
          })}
          <Button
            id={id('add-email')}
            variant="secondary"
            className="self-start"
            onClick={() => {
              set({ emails: [...fields.emails, { type: 'home', value: '' }] });
              focusAfterRender(`email-${String(fields.emails.length + 1)}`);
            }}
          >
            {t('contacts.form.addEmail')}
          </Button>
        </fieldset>

        <fieldset className="flex min-w-0 flex-col gap-4 sm:gap-2">
          <legend className="font-medium max-sm:mb-2">{t('contacts.form.phones')}</legend>
          {fields.phones.map((phone, index) => {
            const n = String(index + 1);
            const update = (patch: Partial<Contact['phones'][number]>) => {
              set({ phones: fields.phones.map((p, i) => (i === index ? { ...p, ...patch } : p)) });
            };
            return (
              <div key={index} className="flex flex-wrap items-end gap-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor={id(`phone-type-${n}`)} className="text-sm text-muted">
                    {t('contacts.form.phoneType', { n })}
                  </label>
                  <select
                    id={id(`phone-type-${n}`)}
                    value={phone.type}
                    className="rounded-md border border-border bg-bg px-2 py-2 text-text"
                    onChange={(e) => {
                      update({ type: e.target.value as (typeof PHONE_TYPES)[number] });
                    }}
                  >
                    {PHONE_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {t(`contacts.phoneTypes.${type}`)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex min-w-0 grow basis-60 items-end gap-2">
                  <div className="flex min-w-0 grow flex-col gap-1">
                    <label htmlFor={id(`phone-${n}`)} className="text-sm text-muted">
                      {t('contacts.form.phone', { n })}
                    </label>
                    {/* Numéro gardé tel quel (espaces, indicatif) : rien n'est reformaté. */}
                    <input
                      id={id(`phone-${n}`)}
                      type="tel"
                      value={phone.value}
                      maxLength={64}
                      className={input}
                      onChange={(e) => {
                        update({ value: e.target.value });
                      }}
                    />
                  </div>
                  <Button
                    variant="ghost"
                    className="px-3"
                    onClick={() => {
                      set({ phones: fields.phones.filter((_, i) => i !== index) });
                      focusAfterRender('add-phone');
                    }}
                  >
                    <Icon name="trash" />
                    <VisuallyHidden>{t('contacts.form.removePhone', { n })}</VisuallyHidden>
                  </Button>
                </div>
              </div>
            );
          })}
          <Button
            id={id('add-phone')}
            variant="secondary"
            className="self-start"
            onClick={() => {
              set({ phones: [...fields.phones, { type: 'mobile', value: '' }] });
              focusAfterRender(`phone-${String(fields.phones.length + 1)}`);
            }}
          >
            {t('contacts.form.addPhone')}
          </Button>
        </fieldset>

        <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2">
          <legend className="mb-2 font-medium">{t('contacts.form.address')}</legend>
          {ADDRESS_FIELDS.map((key) => (
            <div key={key} className={key === 'street' ? 'sm:col-span-2' : undefined}>
              {text(key, t(`contacts.address.${key}`), fields.address[key], (value) => {
                set({ address: { ...fields.address, [key]: value } });
              })}
            </div>
          ))}
        </fieldset>

        {text(
          'organization',
          t('contacts.form.organization'),
          fields.organization,
          (organization) => {
            set({ organization });
          },
        )}
        <div className="flex flex-col gap-1">
          <label htmlFor={id('note')} className="font-medium">
            {t('contacts.form.note')}
          </label>
          <textarea
            id={id('note')}
            rows={3}
            maxLength={10_000}
            value={fields.note}
            className={input}
            onChange={(e) => {
              set({ note: e.target.value });
            }}
          />
        </div>
        {twins.map((twin) => (
          <Alert key={twin.email} tone="info">
            {t('contacts.form.twin', { ...twin })}
          </Alert>
        ))}
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('contacts.form.cancel')}
          </Button>
          <Button type="submit" disabled={busy}>
            {t(twins.length === 0 ? 'contacts.form.save' : 'contacts.form.saveAnyway')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
