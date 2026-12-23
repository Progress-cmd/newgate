// `GET /d` (D-94) : un client parti pendant qu'il attend son tour ne coûte ni vérification ni usage du ticket.
import { request } from 'node:http';
import { registerProblemHandling } from '@newgate/platform/http';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import * as api from '../index.ts';
import { registerDriveContentRoutes } from './content-routes.ts';

describe('GET /d, the wait for a check', () => {
  it('does not check the ticket of a client that has left while waiting', async () => {
    const checked: string[] = [];
    const held: (() => void)[] = [];
    let arrived = 0;
    let left = 0;
    const app = Fastify();
    registerProblemHandling(app);
    app.addHook('onRequest', async (_request, reply) => {
      reply.raw.once('close', () => (left += 1));
    });
    registerDriveContentRoutes(app, {
      contentUrl: 'https://content.example.test',
      drive: {
        openPreview: async (ticket, _range, opts = {}) => {
          const check = async () => {
            checked.push(ticket);
            await new Promise<void>((resume) => held.push(resume));
            return null;
          };
          arrived += 1;
          return opts.guard === undefined ? check() : opts.guard(check);
        },
      },
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as { port: number };
    const get = (ticket: string) => {
      const sent = request({
        host: '127.0.0.1',
        port,
        path: '/d',
        headers: { host: 'content.example.test', authorization: `Ticket ${ticket}` },
      });
      sent.on('error', () => undefined);
      sent.on('response', (response) => response.resume());
      sent.end();
      return sent;
    };
    try {
      for (const ticket of ['a', 'b', 'c']) get(ticket);
      await vi.waitFor(() => {
        expect(checked).toHaveLength(3);
      });
      const leaving = get('parti');
      await vi.waitFor(() => {
        expect(arrived).toBe(4);
      });
      leaving.destroy();
      await vi.waitFor(() => {
        expect(left).toBe(1);
      });
      get('reste');
      await vi.waitFor(() => {
        expect(arrived).toBe(5);
      });
      for (const resume of held.splice(0)) resume();
      await vi.waitFor(() => {
        expect(checked).toContain('reste');
      });
      expect(checked).not.toContain('parti');
    } finally {
      for (const resume of held.splice(0)) resume();
      app.server.closeAllConnections();
      await app.close();
    }
  });
});

describe('API publique du module', () => {
  it('donne à core le chemin des aperçus, qui appartient à drive (D-94)', () => {
    expect(api).toHaveProperty('PREVIEW_PATH', '/d');
  });

  it.each(['PREVIEW_LIMITS', 'previewKind', 'PREVIEW_SECURITY_HEADERS'])(
    'ne publie pas %s, sans usage hors du module',
    (name) => {
      expect(api).not.toHaveProperty(name);
    },
  );
});
