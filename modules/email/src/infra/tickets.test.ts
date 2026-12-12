import { newId, parseTenantId } from '@newgate/platform';
import { describe, expect, it } from 'vitest';
import { type ContentGrant, createTicketBox, TICKET_TTL_SECONDS } from './tickets.ts';

const grant: ContentGrant = {
  tenantId: parseTenantId(newId()),
  userId: newId(),
  kind: 'attachment',
  messageId: 'm1',
  blobId: 'b1',
  inline: false,
};

describe('content tickets (D-77)', () => {
  it('opens its own ticket, which shows nothing of what it grants', () => {
    const box = createTicketBox();
    const ticket = box.seal(grant);
    expect(ticket).toMatch(/^[A-Za-z0-9_-]+$/);
    const decoded = Buffer.from(ticket, 'base64url').toString('latin1');
    expect(decoded).not.toContain(grant.userId);
    expect(box.open(ticket)).toEqual(grant);
    expect(box.seal(grant)).not.toBe(ticket);
  });

  it('refuses an expired, altered, foreign or malformed ticket', () => {
    let now = 1_000_000;
    const box = createTicketBox({ now: () => now });
    const ticket = box.seal(grant);
    now += TICKET_TTL_SECONDS * 1000 - 1;
    expect(box.open(ticket)).not.toBeNull();
    now += 1;
    expect(box.open(ticket)).toBeNull();

    const fresh = box.seal(grant);
    const bytes = Buffer.from(fresh, 'base64url');
    for (const index of [0, 12, 20, bytes.length - 1]) {
      const altered = Buffer.from(bytes);
      altered.writeUInt8(altered.readUInt8(index) ^ 1, index);
      expect(box.open(altered.toString('base64url'))).toBeNull();
    }
    expect(createTicketBox().open(fresh)).toBeNull();
    for (const bad of ['', 'x', '../..', 'A'.repeat(5000)]) expect(box.open(bad)).toBeNull();
  });
});
