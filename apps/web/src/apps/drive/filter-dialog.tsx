// Fenêtre « Filtrer la recherche » (D-130) : rien n'est demandé avant « Voir les résultats ».
import { Button, Dialog, useLiveRegion } from '@newgate/ui';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SEARCH_TYPES } from '../../lib/api.ts';
import { PERIODS, type SearchFilters } from './filters.ts';
import { FolderPicker, SHARED } from './folder-picker.tsx';
import { type MemberChoice, MemberField } from './member-field.tsx';
import { useDriveNode } from './queries.ts';

const FIELD = 'min-h-11 w-full rounded-md border border-border bg-bg px-3 py-2 text-text';
const WHENS = ['', ...PERIODS, 'dates'] as const;
const OWNERS = ['', 'me', 'others', 'person'] as const;

export function FilterDialog({
  filters,
  start,
  onApply,
  onClose,
}: {
  filters: SearchFilters;
  /** Dossier d'où part le choix d'un dossier : celui affiché. */
  start: string | undefined;
  onApply: (filters: SearchFilters) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { region, announce } = useLiveRegion();
  const id = useId();
  const [type, setType] = useState<string>(filters.type ?? '');
  const [when, setWhen] = useState<(typeof WHENS)[number]>(
    typeof filters.when === 'object' ? 'dates' : (filters.when ?? ''),
  );
  const [dates, setDates] = useState(
    typeof filters.when === 'object' ? filters.when : { from: '', to: '' },
  );
  const [owner, setOwner] = useState<(typeof OWNERS)[number]>(
    typeof filters.owner === 'object' ? 'person' : (filters.owner ?? ''),
  );
  const [person, setPerson] = useState<MemberChoice>(
    typeof filters.owner === 'object'
      ? {
          text: filters.owner.name,
          member: { type: 'user', email: null, ...filters.owner },
        }
      : { text: '', member: null },
  );
  const [folder, setFolder] = useState(filters.within);
  const [picking, setPicking] = useState(false);
  const [problem, setProblem] = useState<'noDate' | 'wrongDate' | 'badDates' | 'noPerson' | null>(
    null,
  );
  const from = useRef<HTMLInputElement>(null);
  const to = useRef<HTMLInputElement>(null);
  const who = useRef<HTMLInputElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  // Le bouton qui vient de choisir un dossier disparaît : le focus revient à celui qui en propose un.
  const [back, setBack] = useState(0);
  useEffect(() => {
    if (back > 0) choose.current?.focus();
  }, [back]);

  const apply = () => {
    // Une date à moitié tapée vaut un champ vide pour la page : seul le navigateur le sait.
    const wrong = [from, to].find(({ current }) => {
      const { badInput, rangeUnderflow, rangeOverflow } = current?.validity ?? {};
      return badInput === true || rangeUnderflow === true || rangeOverflow === true;
    });
    if (wrong !== undefined) {
      setProblem('wrongDate');
      wrong.current?.focus();
      return;
    }
    const wrongDates =
      when !== 'dates'
        ? null
        : dates.from === '' && dates.to === ''
          ? 'noDate'
          : dates.from !== '' && dates.to !== '' && dates.to < dates.from
            ? 'badDates'
            : null;
    if (wrongDates !== null) {
      setProblem(wrongDates);
      from.current?.focus();
      return;
    }
    if (owner === 'person' && person.member === null) {
      setProblem('noPerson');
      who.current?.focus();
      return;
    }
    const wanted = SEARCH_TYPES.find((known) => known === type);
    onApply({
      ...(wanted === undefined ? {} : { type: wanted }),
      ...(when === '' ? {} : { when: when === 'dates' ? dates : when }),
      ...(owner === ''
        ? {}
        : owner === 'person'
          ? { owner: { id: person.member?.id ?? '', name: person.member?.name ?? '' } }
          : { owner }),
      ...(folder === undefined ? {} : { within: folder }),
    });
  };
  const chosenFolder = (picked: SearchFilters['within']) => {
    setFolder(picked);
    setPicking(false);
    setBack((n) => n + 1);
  };
  const error = (about: 'dates' | 'person') =>
    problem !== null && (problem === 'noPerson') === (about === 'person') ? (
      <p id={`${id}-error`} role="alert" className="text-sm text-danger-text">
        {t(`drive.filters.${problem}`)}
      </p>
    ) : null;
  const blamed = (about: 'dates' | 'person') =>
    error(about) === null ? {} : { 'aria-invalid': true, 'aria-describedby': `${id}-error` };

  return (
    <Dialog open title={t('drive.filters.title')} onClose={onClose}>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          apply();
        }}
      >
        <Field id={`${id}-type`} label={t('drive.filters.type')}>
          <select
            id={`${id}-type`}
            data-autofocus
            value={type}
            className={FIELD}
            onChange={(e) => {
              setType(e.target.value);
            }}
          >
            {['', ...SEARCH_TYPES].map((value) => (
              <option key={value} value={value}>
                {t(value === '' ? 'drive.filters.any' : `drive.filter.${value}`)}
              </option>
            ))}
          </select>
        </Field>

        <Field id={`${id}-when`} label={t('drive.filters.when')}>
          <select
            id={`${id}-when`}
            value={when}
            className={FIELD}
            onChange={(e) => {
              setProblem(null);
              setWhen(WHENS.find((w) => w === e.target.value) ?? '');
            }}
          >
            {WHENS.map((value) => (
              <option key={value} value={value}>
                {t(`drive.filters.${value === '' ? 'anyTime' : value}`)}
              </option>
            ))}
          </select>
        </Field>
        {when === 'dates' && (
          <div className="flex flex-col gap-1">
            <div className="grid grid-cols-2 gap-3 tight:grid-cols-1">
              {(['from', 'to'] as const).map((side) => (
                <Field key={side} id={`${id}-${side}`} label={t(`drive.filters.${side}`)}>
                  <input
                    ref={side === 'from' ? from : to}
                    id={`${id}-${side}`}
                    type="date"
                    min="1970-01-01"
                    max="9998-12-31"
                    value={dates[side]}
                    className={FIELD}
                    {...blamed('dates')}
                    onChange={(e) => {
                      setProblem(null);
                      setDates({ ...dates, [side]: e.target.value });
                    }}
                  />
                </Field>
              ))}
            </div>
            {error('dates')}
          </div>
        )}

        <Field id={`${id}-owner`} label={t('drive.filters.owner')}>
          <select
            id={`${id}-owner`}
            value={owner}
            className={FIELD}
            onChange={(e) => {
              setProblem(null);
              setOwner(OWNERS.find((o) => o === e.target.value) ?? '');
            }}
          >
            {OWNERS.map((value) => (
              <option key={value} value={value}>
                {t(`drive.filters.${value === '' ? 'anyOwner' : value}`)}
              </option>
            ))}
          </select>
        </Field>
        {owner === 'person' && (
          <div className="flex flex-col gap-1">
            <Field id={`${id}-who`} label={t('drive.filters.who')}>
              <MemberField
                ref={who}
                id={`${id}-who`}
                peopleOnly
                value={person}
                onValue={(value) => {
                  setProblem(null);
                  setPerson(value);
                }}
                announce={announce}
                helpId={`${id}-nobody`}
                className={FIELD}
                {...blamed('person')}
              />
            </Field>
            {error('person')}
          </div>
        )}

        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-1 font-medium">{t('drive.filters.within')}</legend>
          {picking && start !== undefined ? (
            <Picking
              start={folder?.id ?? start}
              onChoose={chosenFolder}
              onCancel={() => {
                chosenFolder(folder);
              }}
            />
          ) : (
            <>
              <p className="[overflow-wrap:anywhere]">
                {folder === undefined
                  ? t('drive.filters.everywhere')
                  : folder.name === ''
                    ? t('drive.root')
                    : folder.name}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  ref={choose}
                  variant="secondary"
                  disabled={start === undefined}
                  onClick={() => {
                    setPicking(true);
                  }}
                >
                  {t('drive.filters.chooseFolder')}
                </Button>
                {folder !== undefined && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      chosenFolder(undefined);
                    }}
                  >
                    {t('drive.filters.anyFolder')}
                  </Button>
                )}
              </div>
            </>
          )}
        </fieldset>

        {region}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('common.dialog.cancel')}
          </Button>
          <Button type="submit">{t('drive.filters.apply')}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {children}
    </div>
  );
}

function Picking({
  start,
  onChoose,
  onCancel,
}: {
  start: string;
  onChoose: (folder: { id: string; name: string }) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [folderId, setFolderId] = useState(start);
  const folder = useDriveNode(folderId === SHARED ? undefined : folderId);
  const found = folder.isError ? undefined : folder.data;
  return (
    <div className="flex flex-col gap-3 rounded-md border border-border p-3">
      <FolderPicker folderId={folderId} onOpen={setFolderId} withShared grabFocus />
      <div className="flex flex-wrap gap-2">
        {found !== undefined && (
          <Button
            variant="secondary"
            className="[overflow-wrap:anywhere]"
            onClick={() => {
              onChoose({ id: found.nodeId, name: found.name });
            }}
          >
            {t('drive.filters.here', { name: found.name === '' ? t('drive.root') : found.name })}
          </Button>
        )}
        <Button variant="ghost" onClick={onCancel}>
          {t('common.dialog.cancel')}
        </Button>
      </div>
    </div>
  );
}
