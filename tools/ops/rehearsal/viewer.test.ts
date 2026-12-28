// Visionneuse dans la répétition de restauration (D-94, D-95) : les parties sans Docker.
import { describe, expect, it } from 'vitest';
import {
  accessLogProblems,
  CONTENT_PROBES,
  foreignTicket,
  hstsProblems,
  restartProblems,
  labelErrors,
  tamperedTicket,
  ticketOfUrl,
  VIEWER_SAMPLES,
} from './viewer.ts';

const CONTENT = 'content.rehearsal.test';
const line = (router: string | undefined, host: string, path: string) =>
  JSON.stringify({ RouterName: router, RequestHost: host, RequestPath: path, level: 'info' });
const WITNESS = line('newgate-auth@docker', 'auth.rehearsal.test', '/realms/newgate/x');

describe('accessLogProblems', () => {
  it('accepts a log with the Keycloak witness and only unrouted probes on the content host', () => {
    const logs = [
      WITNESS,
      line(undefined, CONTENT, '/d/'),
      line(undefined, CONTENT, '/V/pdf.html'),
      line('newgate-web@docker', 'newgate.rehearsal.test', '/v/pdf.html'),
      'une ligne qui n’est pas du JSON',
    ].join('\n');
    expect(accessLogProblems(logs, CONTENT)).toEqual([]);
  });

  it('fails without the witness: an empty log proves nothing', () => {
    expect(accessLogProblems('', CONTENT)).toEqual([
      'témoin absent : aucune demande à Keycloak dans le journal d’accès',
    ]);
  });

  it.each(['/d', '/v/pdf.html', '/m/abc', '/a/abc'])(
    'reports a logged request to %s on the content host, without quoting the path',
    (path) => {
      const problems = accessLogProblems(
        [WITNESS, line('autre@docker', CONTENT, path)].join('\n'),
        CONTENT,
      );
      expect(problems).toEqual([`demande journalisée sur l’hôte de contenu (autre@docker)`]);
    },
  );

  it.each(['newgate-content@docker', 'newgate-viewer@docker'])(
    'reports any line of the router %s',
    (router) => {
      expect(
        accessLogProblems([WITNESS, line(router, CONTENT, '/x')].join('\n'), CONTENT),
      ).toHaveLength(1);
    },
  );
});

describe('labelErrors', () => {
  it('keeps the Traefik error lines that name the two routers', () => {
    const logs = [
      '2026-12-23T00:00:00Z ERR error="field not found" routerName=newgate-viewer@docker',
      '2026-12-23T00:00:00Z WRN something about newgate-viewer',
      '2026-12-23T00:00:00Z ERR other routerName=newgate-api@docker',
      '2026-12-23T00:00:00Z ERR middleware "newgate-content-rate@docker" does not exist',
    ].join('\n');
    expect(labelErrors(logs)).toHaveLength(2);
  });

  // Relevée sur traefik:v3.8.1, hors terminal : niveau, noms de champs et message sont colorés.
  it('reads a real Traefik line, colour codes included', () => {
    const line =
      '\x1b[90m2026-12-23T07:08:01Z\x1b[0m \x1b[31mERR\x1b[0m \x1b[36merror=\x1b[0m\x1b[31m\x1b[1m"middleware \\"absent@file\\" does not exist"\x1b[0m\x1b[0m \x1b[36mentryPointName=\x1b[0mhttp \x1b[36mrouterName=\x1b[0mnewgate-viewer@file';
    expect(labelErrors(line)).toEqual([
      '2026-12-23T07:08:01Z ERR error="middleware \\"absent@file\\" does not exist" entryPointName=http routerName=newgate-viewer@file',
    ]);
  });
});

describe('hstsProblems', () => {
  const sts = (...values: string[]) => values.flatMap((v) => ['Strict-Transport-Security', v]);
  it('accepts the one header of the instance value', () => {
    expect(hstsProblems('/d', sts('max-age=31536000'), 31_536_000)).toEqual([]);
  });

  it.each([
    ['absent', sts()],
    ['repeated', sts('max-age=31536000', 'max-age=31536000')],
    ['of another duration', sts('max-age=300')],
    ['with more than the duration', sts('max-age=31536000; includeSubDomains')],
  ])('reports a header %s', (_, raw) => {
    expect(hstsProblems('/d', raw, 31_536_000)).toHaveLength(1);
  });
});

describe('restartProblems', () => {
  const state = { restarts: 0, startedAt: '2026-12-23T00:00:00Z' };
  it('accepts an untouched container', () => {
    expect(restartProblems(state, { ...state })).toEqual([]);
  });

  // oom_kill repart à zéro avec le conteneur : seul cet état le montre.
  it.each([
    { restarts: 1, startedAt: state.startedAt },
    { restarts: 0, startedAt: '2026-12-23T00:01:00Z' },
  ])('reports a container that restarted (%j)', (after) => {
    expect(restartProblems(state, after)).toHaveLength(1);
  });
});

describe('CONTENT_PROBES', () => {
  it('expects 204 for the preflight only, 404 for every other path', () => {
    expect(CONTENT_PROBES[0]).toEqual({ method: 'OPTIONS', path: '/d', status: 204 });
    expect(CONTENT_PROBES.slice(1).map((p) => p.path)).toEqual([
      '/',
      '/v',
      '/d/',
      '/D',
      '/V/pdf.html',
      '/api/v1/me',
      '/health/ready',
      '/config.json',
      '/m/../api/v1/me',
      '/m/%2e%2e/api/v1/me',
    ]);
    expect(CONTENT_PROBES.slice(1).every((p) => p.status === 404)).toBe(true);
  });
});

describe('tickets', () => {
  const ticket = 'tenant-a.AAAA';
  it('reads the ticket from the fragment of the preview address', () => {
    expect(ticketOfUrl(`https://${CONTENT}/v/pdf.html#t=${ticket}`)).toBe(ticket);
    expect(() => ticketOfUrl(`https://${CONTENT}/v/pdf.html?t=${ticket}`)).toThrow(/fragment/);
  });

  it('forges a ticket that differs by one character, and one of another tenant', () => {
    expect(tamperedTicket(ticket)).toBe('tenant-a.AAAB');
    expect(tamperedTicket('t.B')).toBe('t.A');
    expect(foreignTicket(ticket, 'tenant-b')).toBe('tenant-b.AAAA');
  });
});

describe('VIEWER_SAMPLES', () => {
  it('holds a sound PDF, an SVG and a binary file, kept out of the blob deleted on purpose', () => {
    expect(VIEWER_SAMPLES.pdf.bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(VIEWER_SAMPLES.svg.bytes.toString()).toContain('<svg');
    expect(VIEWER_SAMPLES.binary.bytes.includes(0)).toBe(true);
    for (const sample of Object.values(VIEWER_SAMPLES)) {
      expect(sample.name.startsWith('analyse-')).toBe(true);
    }
  });
});
