import type { Contact } from '../../lib/api.ts';

/** Une adresse, ligne par ligne, comme sur une enveloppe. */
export function addressLines(address: Contact['addresses'][number]): string[] {
  return [
    address.box,
    address.extra,
    address.street,
    [address.postcode, address.locality].filter(Boolean).join(' '),
    address.region,
    address.country,
  ].filter((line): line is string => line !== undefined && line !== '');
}
