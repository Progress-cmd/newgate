// Recherche de Mail (D-130) : le champ, le bouton « Filtres » et sa fenêtre, et les filtres choisis.
import { Button, Dialog, useLiveRegion } from '@newgate/ui';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type Mailbox, MESSAGE_FILTERS } from '../../lib/api.ts';
import {
  choiceOf,
  FILTER_FIELD,
  periodLabel,
  type PeriodProblem,
  readPeriod,
} from '../../shell/filters.ts';
import { HistorySearch } from '../../shell/history-search.tsx';
import {
  ChosenFilters,
  FilterButton,
  FilterField,
  PeriodField,
} from '../../shell/search-filters.tsx';
import { folderTree } from './folders.ts';
import {
  chosenKeys,
  MAX_SEARCH_LENGTH,
  type MailFilterKey,
  type MailFilters,
  type MailView,
  withoutFilter,
} from './place.ts';
import { mailboxName } from './queries.ts';
import { RecipientField } from './recipient-field.tsx';

/** Change le texte ou les filtres de la recherche ; sans plus rien, on revient au dossier. */
export type Search = (changed: Partial<Pick<MailView, 'q' | 'filters'>>) => void;

export function MailSearch({
  pathname,
  q,
  filters,
  searching,
  boxes,
  onSearch,
}: Pick<MailView, 'q' | 'filters'> & {
  pathname: string;
  /** Faux dans un dossier : ses filtres rapides ne comptent pas comme ceux d'une recherche. */
  searching: boolean;
  boxes: readonly Mailbox[];
  onSearch: Search;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <HistorySearch
          label={t('mail.search.label')}
          maxLength={MAX_SEARCH_LENGTH}
          pathname={pathname}
          q={q}
          onSearch={(text) => {
            onSearch({ q: text });
          }}
          onClear={() => {
            onSearch({ q: '' });
          }}
        />
      </div>
      <FilterButton
        count={searching ? chosenKeys(filters).length : 0}
        onOpen={() => {
          setOpen(true);
        }}
      />
      {open && (
        <FilterDialog
          filters={filters}
          boxes={boxes}
          onClose={() => {
            setOpen(false);
          }}
          onApply={(chosen) => {
            setOpen(false);
            onSearch({ filters: chosen });
          }}
        />
      )}
    </div>
  );
}

/** Rien n'est demandé avant « Voir les résultats ». */
function FilterDialog({
  filters,
  boxes,
  onApply,
  onClose,
}: {
  filters: MailFilters;
  boxes: readonly Mailbox[];
  onApply: (filters: MailFilters) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { region, announce } = useLiveRegion();
  const id = useId();
  const [people, setPeople] = useState({ from: filters.from ?? '', to: filters.to ?? '' });
  const [period, setPeriod] = useState(() => choiceOf(filters.when));
  const [problem, setProblem] = useState<PeriodProblem | null>(null);
  const [within, setWithin] = useState(filters.within ?? '');
  const [marks, setMarks] = useState(() => MESSAGE_FILTERS.filter((f) => filters[f] === true));

  const apply = (form: HTMLFormElement) => {
    const read = readPeriod(form, period);
    if ('problem' in read) {
      setProblem(read.problem);
      read.field?.focus();
      return;
    }
    // Un caractère de commande, venu d'un collage, serait refusé.
    const [from, to] = [people.from, people.to].map((text) =>
      text.replace(/\p{Cc}+/gu, ' ').trim(),
    );
    onApply({
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...read,
      ...(within === '' ? {} : { within }),
      ...Object.fromEntries(marks.map((mark) => [mark, true as const])),
    });
  };

  return (
    <Dialog open title={t('common.filters.title')} onClose={onClose}>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          apply(event.currentTarget);
        }}
      >
        {(['from', 'to'] as const).map((side) => (
          <FilterField
            key={side}
            id={`${id}-${side}`}
            label={t(`mail.filters.${side === 'from' ? 'sender' : 'recipient'}`)}
          >
            <RecipientField
              id={`${id}-${side}`}
              single
              {...(side === 'from' ? { 'data-autofocus': true } : {})}
              value={people[side]}
              maxLength={MAX_SEARCH_LENGTH}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-describedby={`${id}-people`}
              announce={announce}
              className={FILTER_FIELD}
              onValue={(value) => {
                setPeople({ ...people, [side]: value });
              }}
            />
          </FilterField>
        ))}
        <p id={`${id}-people`} className="-mt-2 text-sm text-muted">
          {t('mail.filters.peopleHelp')}
        </p>
        <PeriodField
          label={t('mail.filters.received')}
          value={period}
          problem={problem}
          onValue={(value) => {
            setProblem(null);
            setPeriod(value);
          }}
        />
        <FilterField id={`${id}-within`} label={t('common.filters.within')}>
          <select
            id={`${id}-within`}
            value={within}
            className={FILTER_FIELD}
            onChange={(e) => {
              setWithin(e.target.value);
            }}
          >
            <option value="">{t('mail.filters.everywhere')}</option>
            {/* Supprimé depuis, ou dossiers pas encore lus : la liste dirait « Partout » à sa place. */}
            {within !== '' && !boxes.some((box) => box.id === within) && (
              <option value={within}>{t('mail.filters.oneFolder')}</option>
            )}
            {folderTree(boxes, (box) => mailboxName(t, box)).map(({ box, path }) => (
              <option key={box.id} value={box.id}>
                {path.join(' / ')}
              </option>
            ))}
          </select>
        </FilterField>
        <fieldset className="flex min-w-0 flex-col">
          <legend className="font-medium">{t('mail.filters.only')}</legend>
          {MESSAGE_FILTERS.map((mark) => (
            <label key={mark} className="flex min-h-11 cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                checked={marks.includes(mark)}
                className="size-6 shrink-0 accent-accent"
                onChange={(e) => {
                  setMarks(
                    e.target.checked ? [...marks, mark] : marks.filter((other) => other !== mark),
                  );
                }}
              />
              {t(`mail.filter.${mark}`)}
            </label>
          ))}
        </fieldset>

        {region}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('common.dialog.cancel')}
          </Button>
          <Button type="submit">{t('common.filters.apply')}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Au-dessus des résultats. */
export function ChosenMailFilters({
  filters,
  boxes,
  onSearch,
}: {
  filters: MailFilters;
  boxes: readonly Mailbox[];
  onSearch: Search;
}) {
  const { t, i18n } = useTranslation();
  const { from, to, when, within } = filters;
  const nameOf = (key: MailFilterKey) => {
    if (key === 'from') return t('mail.filters.senderIs', { name: from });
    if (key === 'to') return t('mail.filters.recipientIs', { name: to });
    if (key === 'when') return when === undefined ? '' : periodLabel(t, i18n.language, when);
    if (key !== 'within') return t(`mail.filter.${key}`);
    const box = boxes.find((b) => b.id === within);
    // Supprimé depuis, ou dossiers pas encore lus.
    return box === undefined
      ? t('mail.filters.oneFolder')
      : t('common.filters.inFolder', { name: mailboxName(t, box) });
  };
  return (
    <ChosenFilters
      chosen={chosenKeys(filters).map((key) => ({ key, name: nameOf(key) }))}
      onRemove={(key) => {
        onSearch({
          filters: withoutFilter(filters, key),
        });
      }}
      onClear={() => {
        onSearch({ filters: {} });
      }}
    />
  );
}
