import { Alert, Button, Dialog, Icon, useAnnounce, VisuallyHidden } from '@newgate/ui';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ADDRESS_TYPES,
  type ApiClient,
  type Contact,
  type ContactAddress,
  type ContactChanges,
  EMAIL_TYPES,
  PHONE_TYPES,
} from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { Avatar } from './avatar.tsx';
import { type BirthdayFields, birthdayFields, birthdayValue, monthNames } from './birthday.ts';
import { type SquarePhoto, squarePhoto } from './photo.ts';
import { GroupFields, groupNamed } from './groups.tsx';
import { useContactGroups, useContactPhoto, useRefreshContacts } from './queries.ts';

const ADDRESS_FIELDS = [
  'box',
  'extra',
  'street',
  'postcode',
  'locality',
  'region',
  'country',
] as const;

interface Fields {
  given: string;
  family: string;
  emails: Contact['emails'];
  phones: Contact['phones'];
  addresses: ContactAddress[];
  nickname: string;
  title: string;
  websites: string[];
  groups: string[];
  newGroup: string;
  birthday: BirthdayFields;
  organization: string;
  note: string;
}

function initialFields(contact: Contact | null): Fields {
  return {
    // Un contact venu d'ailleurs peut n'avoir qu'un nom affiché : il sert de prénom à modifier.
    given:
      contact?.name.given ?? (contact?.name.family === undefined ? (contact?.name.full ?? '') : ''),
    family: contact?.name.family ?? '',
    emails: contact?.emails ?? [],
    phones: contact?.phones ?? [],
    addresses: contact?.addresses ?? [],
    nickname: contact?.nickname ?? '',
    title: contact?.title ?? '',
    websites: contact?.websites ?? [],
    groups: contact?.groups ?? [],
    newGroup: '',
    birthday: birthdayFields(contact?.birthday),
    organization: contact?.organization ?? '',
    note: contact?.note ?? '',
  };
}

/** Adresse sans ses champs vides. */
function filled({ key, type, ...fields }: ContactAddress): ContactAddress[] {
  const kept = Object.entries(fields).filter(([, value]) => (value ?? '').trim() !== '');
  // Vidée mais connue du serveur : lui sait s'il en reste une partie à garder.
  if (kept.length === 0 && key === undefined) return [];
  return [{ ...(key === undefined ? {} : { key }), type, ...Object.fromEntries(kept) }];
}

/** « example.org » devient une adresse web ; une adresse complète reste telle quelle. */
const website = (value: string) =>
  /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;

/** Valeurs à écrire : lignes vides retirées, champs vides absents. */
function normalize(f: Fields, before: Fields, known: readonly string[]) {
  const added = groupNamed(f.newGroup, known);
  return {
    name: {
      ...(f.given.trim() === '' ? {} : { given: f.given.trim() }),
      ...(f.family.trim() === '' ? {} : { family: f.family.trim() }),
      full: [f.given.trim(), f.family.trim()].filter((p) => p !== '').join(' '),
    },
    emails: f.emails.filter((e) => e.value.trim() !== ''),
    phones: f.phones.filter((p) => p.value.trim() !== ''),
    addresses: f.addresses.flatMap(filled),
    nickname: f.nickname.trim() === '' ? null : f.nickname,
    title: f.title.trim() === '' ? null : f.title,
    websites: f.websites
      .filter((site) => site.trim() !== '')
      // Une valeur venue d'ailleurs n'est pas récrite sans que la personne y touche.
      .map((site) => (before.websites.includes(site) ? site : website(site.trim()))),
    groups: added === '' || f.groups.includes(added) ? f.groups : [...f.groups, added],
    birthday: birthdayValue(f.birthday) ?? null,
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
  contact: opened,
  start,
  group,
  addressBookId,
  gone = NONE,
  onClose,
  onSaved,
}: {
  /** `null` : nouveau contact. */
  contact: Contact | null;
  /** Nouveau contact : ce qui est déjà connu, à corriger au besoin. */
  start?: { given: string; family: string; email: string };
  /** Nouveau contact : le groupe affiché, où il ira. */
  group?: string | undefined;
  addressBookId: string | undefined;
  /** Fiches supprimées à l'écran, que le serveur a encore. */
  gone?: ReadonlySet<string>;
  onClose: () => void;
  onSaved: (saved: Contact) => void;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const refresh = useRefreshContacts();
  const announce = useAnnounce();
  // La fiche enregistrée sert de nouveau départ : si seule sa photo est refusée, rien n'est créé deux fois.
  const [{ contact, initial }, setBase] = useState(() => ({
    contact: opened,
    initial: initialFields(opened),
  }));
  const [fields, setFields] = useState<Fields>(() => ({
    ...initial,
    ...(start === undefined
      ? {}
      : {
          given: start.given,
          family: start.family,
          emails: [{ type: 'other', value: start.email }],
        }),
    ...(group === undefined ? {} : { groups: [group] }),
  }));
  const groups = useContactGroups();
  const groupNames = [
    ...new Set([
      ...(groups.data ?? []).map(({ name }) => name),
      ...initial.groups,
      ...fields.groups,
    ]),
  ];
  const [missingName, setMissingName] = useState(false);
  const [badBirthday, setBadBirthday] = useState<'day' | 'year' | null>(null);
  /** Photo choisie, ou retirée (`null`) ; rien ne part avant « Enregistrer ». */
  const [photo, setPhoto] = useState<SquarePhoto | null | undefined>(undefined);
  /** Dernier choix, peut-être encore en préparation : l'enregistrement l'attend. */
  const chosen = useRef<Promise<SquarePhoto | null | undefined>>(Promise.resolve(undefined));
  const [unreadable, setUnreadable] = useState(false);
  const stored = useContactPhoto(contact);
  const shownPhoto = photo === undefined ? stored.url : photo?.url;
  const hasPhoto =
    photo === undefined
      ? contact?.photo !== undefined || contact?.remotePhoto === true
      : photo !== null;
  const photoInput = useRef<HTMLInputElement>(null);
  const photoButton = `${useId()}-photo`;
  const dayInput = useRef<HTMLInputElement>(null);
  const yearInput = useRef<HTMLInputElement>(null);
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

  const isClosed = () => !open.current;

  /** Photo du dernier choix, une fois prête. */
  const lastPhoto = async () => {
    for (;;) {
      const turn = chosen.current;
      const ready = await turn;
      if (chosen.current === turn) return ready;
    }
  };

  const save = async () => {
    if (fields.given.trim() === '' && fields.family.trim() === '') {
      setMissingName(true);
      givenInput.current?.focus();
      return;
    }
    setMissingName(false);
    if (birthdayValue(fields.birthday) === undefined) {
      const year = !/^(\d{4})?$/.test(fields.birthday.year.trim());
      setBadBirthday(year ? 'year' : 'day');
      (year ? yearInput : dayInput).current?.focus();
      return;
    }
    setBadBirthday(null);
    setError(null);
    setBusy(true);
    const next = normalize(fields, initial, groupNames);
    let picture: SquarePhoto | null | undefined;
    try {
      picture = await lastPhoto();
    } catch {
      // Illisible : le message est déjà à l'écran, rien ne part sans que la personne l'ait vu.
      setBusy(false);
      return;
    }
    if (isClosed()) return;
    try {
      if (contact === null) {
        const found = twins.length > 0 ? [] : await twinsOf(api, next.emails, gone);
        if (isClosed()) return;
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
          ...(next.addresses.length === 0 ? {} : { addresses: next.addresses }),
          ...(next.websites.length === 0 ? {} : { websites: next.websites }),
          ...(next.groups.length === 0 ? {} : { groups: next.groups }),
          ...(next.nickname === null ? {} : { nickname: next.nickname }),
          ...(next.title === null ? {} : { title: next.title }),
          ...(next.birthday === null ? {} : { birthday: next.birthday }),
          ...(next.organization === null ? {} : { organization: next.organization }),
          ...(next.note === null ? {} : { note: next.note }),
        });
      } else {
        const before = normalize(initial, initial, groupNames);
        const changes: ContactChanges = {};
        const version = contact.version === undefined ? {} : { version: contact.version };
        if (fields.given !== initial.given || fields.family !== initial.family) {
          changes.name = next.name;
        }
        for (const key of [
          'emails',
          'phones',
          'addresses',
          'nickname',
          'title',
          'websites',
          'groups',
          'birthday',
          'organization',
          'note',
        ] as const) {
          if (!same(next[key], before[key])) Object.assign(changes, { [key]: next[key] });
        }
        saved =
          Object.keys(changes).length === 0
            ? contact
            : await api.updateContact(contact.id, { ...changes, ...version });
      }
      if (picture !== undefined) {
        const fresh = initialFields(saved);
        setBase({ contact: saved, initial: fresh });
        setFields(fresh);
        try {
          saved = await (picture === null
            ? api.removeContactPhoto(saved.id)
            : api.setContactPhoto(saved.id, picture.blob));
        } catch (caught) {
          // La fiche, elle, est enregistrée : la liste doit la montrer.
          await refresh();
          throw caught;
        }
      }
      await refresh();
      onSaved(saved);
      onClose();
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  };

  const choosePhoto = async (file: File) => {
    const before = photo;
    const turn = squarePhoto(file);
    chosen.current = turn;
    setUnreadable(false);
    try {
      const ready = await turn;
      // Une autre photo a été choisie pendant la préparation : seule la dernière compte.
      if (chosen.current !== turn) return;
      setPhoto(ready);
      announce(t('contacts.form.photoAdded'));
    } catch {
      if (chosen.current !== turn) return;
      chosen.current = Promise.resolve(before);
      setUnreadable(true);
    }
  };

  const removePhoto = () => {
    // Une photo seulement choisie s'oublie ; celle de la fiche se retire à l'enregistrement.
    const next = contact?.photo === undefined && contact?.remotePhoto !== true ? undefined : null;
    chosen.current = Promise.resolve(next);
    setPhoto(next);
    announce(t('contacts.form.photoRemoved'));
    // Le bouton « Retirer » disparaît.
    document.getElementById(photoButton)?.focus();
  };

  const input = 'w-full min-w-0 rounded-md border border-border bg-bg px-3 py-2 text-text';
  const text = (
    name: string,
    label: string,
    value: string,
    onChange: (v: string) => void,
    type = 'text',
    maxLength?: number,
  ) => (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id(name)} className="font-medium">
        {label}
      </label>
      <input
        id={id(name)}
        type={type}
        value={value}
        maxLength={maxLength}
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
        <div className="flex flex-wrap items-center gap-3">
          <Avatar
            name={[fields.given, fields.family].join(' ').trim()}
            photo={hasPhoto ? shownPhoto : undefined}
          />
          <input
            ref={photoInput}
            type="file"
            accept="image/*"
            hidden
            aria-label={t('contacts.form.photo')}
            onChange={(e) => {
              const file = e.target.files?.[0];
              // Le même fichier doit pouvoir être choisi deux fois de suite.
              e.target.value = '';
              if (file !== undefined) void choosePhoto(file);
            }}
          />
          <Button id={photoButton} variant="secondary" onClick={() => photoInput.current?.click()}>
            {t(hasPhoto ? 'contacts.form.changePhoto' : 'contacts.form.addPhoto')}
          </Button>
          {hasPhoto && (
            <Button variant="ghost" onClick={removePhoto}>
              {t('contacts.form.removePhoto')}
            </Button>
          )}
        </div>
        {unreadable && <Alert tone="error">{t('contacts.form.photoUnreadable')}</Alert>}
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

        <fieldset className="flex min-w-0 flex-col gap-4">
          <legend className="font-medium max-sm:mb-2 sm:mb-2">
            {t('contacts.form.addresses')}
          </legend>
          {fields.addresses.map((address, index) => {
            const n = String(index + 1);
            const update = (patch: Partial<ContactAddress>) => {
              set({
                addresses: fields.addresses.map((a, i) => (i === index ? { ...a, ...patch } : a)),
              });
            };
            return (
              <div
                key={address.key ?? `new-${n}`}
                role="group"
                aria-label={t('contacts.form.addressN', { n })}
                className="grid min-w-0 gap-3 rounded-md border border-border p-3 sm:grid-cols-2"
              >
                <div className="flex items-end justify-between gap-2 sm:col-span-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor={id(`address-type-${n}`)} className="text-sm text-muted">
                      {t('contacts.form.addressType', { n })}
                    </label>
                    <select
                      id={id(`address-type-${n}`)}
                      value={address.type}
                      className="rounded-md border border-border bg-bg px-2 py-2 text-text"
                      onChange={(e) => {
                        update({ type: e.target.value as ContactAddress['type'] });
                      }}
                    >
                      {ADDRESS_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {t(`contacts.addressTypes.${type}`)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <Button
                    variant="ghost"
                    className="px-3"
                    onClick={() => {
                      set({ addresses: fields.addresses.filter((_, i) => i !== index) });
                      focusAfterRender('add-address');
                    }}
                  >
                    <Icon name="trash" />
                    <VisuallyHidden>{t('contacts.form.removeAddress', { n })}</VisuallyHidden>
                  </Button>
                </div>
                {ADDRESS_FIELDS.filter(
                  // Rare : proposée seulement si l'adresse en a une.
                  (key) =>
                    key !== 'box' ||
                    initial.addresses.some((a) => a.key === address.key && a.box !== undefined),
                ).map((key) => (
                  <div
                    key={key}
                    className={key === 'street' || key === 'extra' ? 'sm:col-span-2' : undefined}
                  >
                    {key === 'street' || key === 'extra' ? (
                      // Plusieurs lignes : d'autres logiciels en écrivent, il ne faut pas les coller.
                      <div className="flex min-w-0 flex-col gap-1">
                        <label htmlFor={id(`${key}-${n}`)} className="font-medium">
                          {t(`contacts.address.${key}`)}
                        </label>
                        <textarea
                          id={id(`${key}-${n}`)}
                          rows={(address[key] ?? '').split('\n').length}
                          value={address[key] ?? ''}
                          maxLength={1000}
                          className={`${input} resize-none`}
                          onChange={(e) => {
                            update({ [key]: e.target.value });
                          }}
                        />
                      </div>
                    ) : (
                      text(
                        `${key}-${n}`,
                        t(`contacts.address.${key}`),
                        address[key] ?? '',
                        (value) => {
                          update({ [key]: value });
                        },
                        'text',
                        1000,
                      )
                    )}
                  </div>
                ))}
              </div>
            );
          })}
          <Button
            id={id('add-address')}
            variant="secondary"
            className="self-start"
            onClick={() => {
              set({ addresses: [...fields.addresses, { type: 'home' }] });
              focusAfterRender(`extra-${String(fields.addresses.length + 1)}`);
            }}
          >
            {t('contacts.form.addAddress')}
          </Button>
        </fieldset>

        <fieldset className="min-w-0">
          <legend className="mb-2 font-medium">{t('contacts.form.birthday')}</legend>
          <div className="flex flex-wrap gap-3">
            <div className="flex w-20 flex-col gap-1">
              <label htmlFor={id('day')} className="text-sm text-muted">
                {t('contacts.form.day')}
              </label>
              <input
                ref={dayInput}
                id={id('day')}
                inputMode="numeric"
                maxLength={2}
                value={fields.birthday.day}
                aria-invalid={badBirthday === 'day' ? true : undefined}
                aria-describedby={badBirthday === 'day' ? id('birthday-error') : undefined}
                className={input}
                onChange={(e) => {
                  set({ birthday: { ...fields.birthday, day: e.target.value } });
                }}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={id('month')} className="text-sm text-muted">
                {t('contacts.form.month')}
              </label>
              <select
                id={id('month')}
                value={fields.birthday.month}
                className="grow rounded-md border border-border bg-bg px-2 py-2 text-text"
                onChange={(e) => {
                  set({ birthday: { ...fields.birthday, month: e.target.value } });
                }}
              >
                <option value="">{t('contacts.form.noMonth')}</option>
                {monthNames(i18n.language).map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex w-40 flex-col gap-1">
              <label htmlFor={id('year')} className="text-sm text-muted">
                {t('contacts.form.year')}
              </label>
              <input
                ref={yearInput}
                aria-invalid={badBirthday === 'year' ? true : undefined}
                aria-describedby={badBirthday === 'year' ? id('birthday-error') : undefined}
                id={id('year')}
                inputMode="numeric"
                maxLength={4}
                value={fields.birthday.year}
                className={input}
                onChange={(e) => {
                  set({ birthday: { ...fields.birthday, year: e.target.value } });
                }}
              />
            </div>
          </div>
          {badBirthday !== null && (
            <div id={id('birthday-error')} className="mt-2">
              <Alert tone="error">
                {t(badBirthday === 'year' ? 'contacts.form.badYear' : 'contacts.form.badBirthday')}
              </Alert>
            </div>
          )}
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          {(['organization', 'title', 'nickname'] as const).map((field) => (
            <div key={field} className="min-w-0">
              {text(
                field,
                t(`contacts.form.${field}`),
                fields[field],
                (value) => {
                  set({ [field]: value });
                },
                'text',
                200,
              )}
            </div>
          ))}
        </div>

        <fieldset className="flex min-w-0 flex-col gap-4 sm:gap-2">
          <legend className="font-medium max-sm:mb-2">{t('contacts.form.websites')}</legend>
          {fields.websites.map((site, index) => {
            const n = String(index + 1);
            return (
              <div key={index} className="flex min-w-0 items-end gap-2">
                <div className="min-w-0 grow">
                  {text(
                    `website-${n}`,
                    t('contacts.form.website', { n }),
                    site,
                    (value) => {
                      set({
                        websites: fields.websites.map((w, i) => (i === index ? value : w)),
                      });
                    },
                    'url',
                    1990,
                  )}
                </div>
                <Button
                  variant="ghost"
                  className="px-3"
                  onClick={() => {
                    set({ websites: fields.websites.filter((_, i) => i !== index) });
                    focusAfterRender('add-website');
                  }}
                >
                  <Icon name="trash" />
                  <VisuallyHidden>{t('contacts.form.removeWebsite', { n })}</VisuallyHidden>
                </Button>
              </div>
            );
          })}
          <Button
            id={id('add-website')}
            variant="secondary"
            className="self-start"
            onClick={() => {
              set({ websites: [...fields.websites, ''] });
              focusAfterRender(`website-${String(fields.websites.length + 1)}`);
            }}
          >
            {t('contacts.form.addWebsite')}
          </Button>
        </fieldset>
        <fieldset className="min-w-0">
          <legend className="mb-2 font-medium">{t('contacts.groups.title')}</legend>
          <GroupFields
            names={groupNames}
            markOf={(name) => fields.groups.includes(name)}
            onMark={(name, on) => {
              set({
                groups: on ? [...fields.groups, name] : fields.groups.filter((g) => g !== name),
              });
            }}
            typed={fields.newGroup}
            onTyped={(newGroup) => {
              set({ newGroup });
            }}
          />
        </fieldset>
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
