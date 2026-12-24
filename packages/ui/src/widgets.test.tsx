import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  Breadcrumb,
  Button,
  Dialog,
  DropZone,
  FileList,
  FilePicker,
  LiveRegionProvider,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  Progress,
  QuotaMeter,
  useAnnounce,
  VisuallyHidden,
} from './index.ts';

async function axeViolations(container: Element): Promise<string[]> {
  const results = await axe.run(container, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
    rules: { 'color-contrast': { enabled: false } },
  });
  return results.violations.map((v) => `${v.id}: ${v.help}`);
}

const PATH = [
  { id: 'root', label: 'Mes fichiers', href: '/drive' },
  { id: 'a', label: 'A', href: '/drive/a' },
  { id: 'b', label: 'B', href: '/drive/b' },
  { id: 'c', label: 'C', href: '/drive/c' },
  { id: 'd', label: 'D', href: '/drive/d' },
  { id: 'e', label: 'E' },
];

describe('Button', () => {
  it('has a danger variant', () => {
    render(<Button variant="danger">Vider</Button>);
    expect(screen.getByRole('button', { name: 'Vider' }).className).toContain('bg-danger');
  });
});

describe('VisuallyHidden', () => {
  it('keeps the text for assistive technologies only', () => {
    render(
      <button type="button">
        <span aria-hidden="true">⋯</span>
        <VisuallyHidden>Actions pour rapport.pdf</VisuallyHidden>
      </button>,
    );
    const button = screen.getByRole('button', { name: 'Actions pour rapport.pdf' });
    expect(within(button).getByText('Actions pour rapport.pdf').className).toContain('sr-only');
  });
});

describe('Breadcrumb', () => {
  it('links the ancestors and marks the current folder as text with aria-current', () => {
    render(<Breadcrumb label="Fil d'Ariane" items={PATH.slice(0, 3)} expandLabel="Tout" />);
    const nav = screen.getByRole('navigation', { name: "Fil d'Ariane" });
    expect(within(nav).getByRole('link', { name: 'Mes fichiers' }).getAttribute('href')).toBe(
      '/drive',
    );
    expect(within(nav).getByRole('link', { name: 'A' })).toBeTruthy();
    expect(within(nav).queryByRole('link', { name: 'B' })).toBeNull();
    expect(within(nav).getByText('B').getAttribute('aria-current')).toBe('page');
    // Séparateurs graphiques, jamais en texte.
    expect(nav.textContent).not.toContain('/');
    expect(nav.querySelectorAll('svg[aria-hidden="true"]').length).toBe(2);
  });

  it('collapses a deep path and expands it with the keyboard', async () => {
    const user = userEvent.setup();
    render(
      <Breadcrumb label="Fil d'Ariane" items={PATH} expandLabel="Afficher le chemin complet" />,
    );
    expect(screen.queryByRole('link', { name: 'B' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Mes fichiers' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'D' })).toBeTruthy();
    const expand = screen.getByRole('button', { name: 'Afficher le chemin complet' });
    expand.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('link', { name: 'B' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Afficher le chemin complet' })).toBeNull();
  });

  it('renders links through renderLink (router links)', () => {
    render(
      <Breadcrumb
        label="Fil"
        items={PATH.slice(0, 2)}
        expandLabel="Tout"
        renderLink={(item, className) => (
          <a href={`#${item.href}`} className={className} data-router="">
            {item.label}
          </a>
        )}
      />,
    );
    expect(screen.getByRole('link', { name: 'Mes fichiers' }).getAttribute('href')).toBe('#/drive');
  });

  it('has no axe violation', async () => {
    const { container } = render(<Breadcrumb label="Fil" items={PATH} expandLabel="Tout" />);
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('FileList', () => {
  const rows = [
    { id: '1', cells: ['Photos', 'Dossier', '—'] },
    { id: '2', cells: ['rapport.pdf', 'Fichier', '1,2 Mo'] },
  ];
  const columns = [
    { id: 'name', header: 'Nom' },
    { id: 'type', header: 'Type' },
    { id: 'size', header: 'Taille' },
  ];

  it('is a table whose name cell heads each row', () => {
    render(<FileList caption="Contenu du dossier Mes fichiers" columns={columns} rows={rows} />);
    const table = screen.getByRole('table', { name: 'Contenu du dossier Mes fichiers' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Nom', 'Type', 'Taille']);
    expect(within(table).getByRole('rowheader', { name: 'rapport.pdf' })).toBeTruthy();
    const region = screen.getByRole('region', { name: 'Contenu du dossier Mes fichiers' });
    expect(region.tabIndex).toBe(0);
  });

  it('is marked busy while loading', () => {
    render(<FileList caption="Contenu" columns={columns} rows={[]} busy />);
    expect(screen.getByRole('table').getAttribute('aria-busy')).toBe('true');
  });

  it('has no axe violation', async () => {
    const { container } = render(<FileList caption="Contenu" columns={columns} rows={rows} />);
    expect(await axeViolations(container)).toEqual([]);
  });
});

function DialogHarness({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        Renommer
      </button>
      <button type="button" ref={back}>
        Actions pour rapport.pdf
      </button>
      <Dialog
        open={open}
        title="Renommer rapport.pdf"
        description="Le nouveau nom remplace l'ancien."
        returnFocusTo={() => back.current}
        onClose={() => {
          onClose?.();
          setOpen(false);
        }}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setOpen(false);
          }}
        >
          <label>
            Nom <input data-autofocus defaultValue="rapport.pdf" />
          </label>
          <button type="submit">Enregistrer</button>
        </form>
      </Dialog>
    </>
  );
}

describe('Dialog', () => {
  it('opens as a native modal dialog named by its title and focuses the marked field', async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);
    await user.click(screen.getByRole('button', { name: 'Renommer' }));
    const dialog = screen.getByRole('dialog', { name: 'Renommer rapport.pdf' });
    expect(dialog.tagName).toBe('DIALOG');
    expect((dialog as HTMLDialogElement).open).toBe(true);
    expect(dialog.getAttribute('aria-describedby')).not.toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Nom' }));
  });

  it('returns focus to returnFocusTo when it closes', async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);
    await user.click(screen.getByRole('button', { name: 'Renommer' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Actions pour rapport.pdf' }),
    );
  });

  it('returns focus to returnFocusTo when it is unmounted while open', async () => {
    const user = userEvent.setup();
    function Mounted() {
      const [shown, setShown] = useState(false);
      const back = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button
            type="button"
            ref={back}
            onClick={() => {
              setShown(true);
            }}
          >
            Renommer
          </button>
          {shown && (
            <Dialog open title="Renommer" returnFocusTo={() => back.current} onClose={() => {}}>
              <button
                type="button"
                onClick={() => {
                  setShown(false);
                }}
              >
                Annuler
              </button>
            </Dialog>
          )}
        </>
      );
    }
    render(<Mounted />);
    await user.click(screen.getByRole('button', { name: 'Renommer' }));
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Renommer' }));
  });

  it('reports a close by the browser (Escape) through onClose', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<DialogHarness onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Renommer' }));
    const dialog = screen.getByRole<HTMLDialogElement>('dialog');
    act(() => {
      dialog.close();
    });
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opened from a menu item keeps the focus (the menu does not steal it back)', async () => {
    const user = userEvent.setup();
    function FromMenu() {
      const [open, setOpen] = useState(false);
      const trigger = useRef<HTMLButtonElement>(null);
      return (
        <>
          <Menu>
            <MenuTrigger ref={trigger}>Actions pour rapport.pdf</MenuTrigger>
            <MenuContent
              onCloseAutoFocus={(e) => {
                e.preventDefault();
              }}
            >
              <MenuItem
                onSelect={() => {
                  setOpen(true);
                }}
              >
                Renommer
              </MenuItem>
            </MenuContent>
          </Menu>
          <Dialog
            open={open}
            title="Renommer"
            returnFocusTo={() => trigger.current}
            onClose={() => {
              setOpen(false);
            }}
          >
            <input aria-label="Nom" data-autofocus />
            <button
              type="button"
              onClick={() => {
                setOpen(false);
              }}
            >
              Annuler
            </button>
          </Dialog>
        </>
      );
    }
    render(<FromMenu />);
    const before = document.querySelectorAll('style').length;
    await user.click(screen.getByRole('button', { name: 'Actions pour rapport.pdf' }));
    await user.click(screen.getByRole('menuitem', { name: 'Renommer' }));
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Nom' }));
    });
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Actions pour rapport.pdf' }),
    );
    expect(document.querySelectorAll('style').length).toBe(before);
  });

  it('has no axe violation when open', async () => {
    const user = userEvent.setup();
    const { container } = render(<DialogHarness />);
    await user.click(screen.getByRole('button', { name: 'Renommer' }));
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('Progress', () => {
  it('is a named progressbar, indeterminate without a value', () => {
    render(
      <>
        <span id="f1">rapport.pdf</span>
        <Progress labelledBy="f1" value={42} max={100} />
        <span id="f2">photo.jpg</span>
        <Progress labelledBy="f2" />
      </>,
    );
    const bar = screen.getByRole('progressbar', { name: 'rapport.pdf' });
    expect((bar as HTMLProgressElement).value).toBe(42);
    expect(screen.getByRole('progressbar', { name: 'photo.jpg' }).hasAttribute('value')).toBe(
      false,
    );
  });
});

describe('QuotaMeter', () => {
  it('is a meter named by its visible label, with a text value', () => {
    render(
      <QuotaMeter
        label="Espace utilisé"
        used={500}
        limit={1000}
        valueText="500 Mo sur 1 Go"
        nearlyFullText="Espace presque plein"
      />,
    );
    const meter = screen.getByRole('meter', { name: 'Espace utilisé' });
    expect(meter.getAttribute('aria-valuetext')).toBe('500 Mo sur 1 Go');
    expect(screen.getByText('500 Mo sur 1 Go')).toBeTruthy();
    expect(screen.queryByText('Espace presque plein')).toBeNull();
  });

  it('says in words when the space is nearly full (not by colour only)', () => {
    render(
      <QuotaMeter
        label="Espace utilisé"
        used={850}
        limit={1000}
        valueText="850 Mo sur 1 Go"
        nearlyFullText="Espace presque plein"
      />,
    );
    expect(screen.getByText('Espace presque plein')).toBeTruthy();
    const meter = screen.getByRole<HTMLMeterElement>('meter');
    expect(meter.high).toBe(950);
    expect(meter.low).toBe(800);
  });
});

describe('DropZone', () => {
  function drag(type: string, target: Element) {
    const dataTransfer = { types: ['Files'], items: [], files: [], dropEffect: 'none' };
    fireEvent(
      target,
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer }),
    );
    return dataTransfer;
  }

  it('shows a text state while files are dragged over and passes the drop on', () => {
    const onDrop = vi.fn();
    render(
      <DropZone onDrop={onDrop} hint="Glissez des fichiers ici" activeLabel="Déposez pour envoyer">
        <p>contenu</p>
      </DropZone>,
    );
    const zone = screen.getByText('contenu').parentElement as HTMLElement;
    expect(screen.getByText('Glissez des fichiers ici')).toBeTruthy();
    drag('dragenter', zone);
    expect(screen.getByText('Déposez pour envoyer')).toBeTruthy();
    const data = drag('drop', zone);
    expect(onDrop).toHaveBeenCalledWith(data, expect.any(Element));
    expect(screen.queryByText('Déposez pour envoyer')).toBeNull();
  });

  it('stops the browser from opening a file dropped beside the zone', () => {
    render(
      <DropZone onDrop={() => {}} hint="h" activeLabel="a">
        <p>contenu</p>
      </DropZone>,
    );
    const event = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), {
      dataTransfer: { types: ['Files'] },
    });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('is not focusable itself (the buttons are the alternative)', () => {
    render(
      <DropZone onDrop={() => {}} hint="h" activeLabel="a">
        <p>contenu</p>
      </DropZone>,
    );
    const zone = screen.getByText('contenu').parentElement as HTMLElement;
    expect(zone.hasAttribute('tabindex')).toBe(false);
    expect(zone.getAttribute('role')).toBeNull();
  });
});

describe('LiveRegion', () => {
  function Announcer({ message }: { message: string }) {
    const announce = useAnnounce();
    return (
      <button
        type="button"
        onClick={() => {
          announce(message);
        }}
      >
        Annoncer
      </button>
    );
  }

  it('announces politely, again when the same message repeats', async () => {
    const user = userEvent.setup();
    render(
      <LiveRegionProvider>
        <Announcer message="« Photos » mis à la corbeille." />
      </LiveRegionProvider>,
    );
    const region = document.querySelector('[aria-live="polite"]') as HTMLElement;
    expect(region.textContent).toBe('');
    // Contenus successifs de la région, sans dépendre du délai entre vidage et remplissage.
    const seen: string[] = [];
    const observer = new MutationObserver(() => {
      seen.push(region.textContent);
    });
    observer.observe(region, { childList: true, characterData: true, subtree: true });
    const message = '« Photos » mis à la corbeille.';
    await user.click(screen.getByRole('button', { name: 'Annoncer' }));
    await waitFor(() => {
      expect(seen.at(-1)).toBe(message);
    });
    await user.click(screen.getByRole('button', { name: 'Annoncer' }));
    await waitFor(() => {
      expect(seen).toEqual([message, '', message]);
    });
    observer.disconnect();
  });

  it('is a no-op outside a provider', () => {
    render(<Announcer message="x" />);
    fireEvent.click(screen.getByRole('button', { name: 'Annoncer' }));
    expect(document.querySelector('[aria-live]')).toBeNull();
  });
});

describe('FilePicker', () => {
  const picker = (props: Partial<Parameters<typeof FilePicker>[0]> = {}) => (
    <FilePicker
      label="Fichier à importer"
      choose="Choisir un fichier"
      none="Aucun fichier choisi"
      help="Un fichier .mbox."
      onPick={vi.fn()}
      {...props}
    />
  );

  it('says in the words of the page what the browser would say in its own', async () => {
    const onPick = vi.fn();
    const { container } = render(picker({ onPick }));
    const input = screen.getByLabelText('Fichier à importer');
    expect(screen.queryByText('Aucun fichier choisi')).not.toBeNull();
    const help = document.getElementById(input.getAttribute('aria-describedby') ?? '');
    expect(help?.textContent).toBe('Un fichier .mbox.');
    const file = new File(['x'], 'archive.mbox');
    await userEvent.upload(input, file);
    expect(onPick).toHaveBeenCalledWith(file);
    expect(screen.queryByText('archive.mbox')).not.toBeNull();
    expect(screen.queryByText('Aucun fichier choisi')).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('opens the file window from its button, and is reached with the keyboard', async () => {
    render(picker());
    const input = screen.getByLabelText('Fichier à importer');
    const opened = vi.fn();
    input.addEventListener('click', opened);
    await userEvent.click(screen.getByText('Choisir un fichier'));
    expect(opened).toHaveBeenCalledOnce();
    (document.activeElement as HTMLElement).blur();
    await userEvent.tab();
    expect(document.activeElement).toBe(input);
  });

  it('can be disabled or marked invalid', () => {
    render(picker({ disabled: true, invalid: true }));
    const input = screen.getByLabelText<HTMLInputElement>('Fichier à importer');
    expect(input.disabled).toBe(true);
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });
});
