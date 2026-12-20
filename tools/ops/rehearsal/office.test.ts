// Éditeur Office dans la répétition (tâche 11 de la phase 2.3) : les parties sans Docker.
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { editorTargets, incidentCommands, logLeaks, textMismatch, wopiHeaders } from './office.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const read = (...path: string[]) => readFileSync(join(ROOT, ...path), 'utf8');

describe('incidentCommands', () => {
  const section = (block: string) =>
    [
      '```sh\nnon\n```',
      `### Incident sur l’éditeur\n\nTexte.\n\n\`\`\`sh\n${block}\n\`\`\``,
      '### Suite\n\n```sh\nnon plus\n```',
    ].join('\n\n');

  it('reads the commands of the incident section, chained so that the first failure stops them', () => {
    expect(incidentCommands(section('sudo a b &&\n  sudo ./c &&\n  sudo d'))).toEqual([
      'sudo a b',
      'sudo ./c',
      'sudo d',
    ]);
  });

  it('refuses a block that would go on after a failure', () => {
    expect(() => incidentCommands(section('sudo a b\nsudo ./c'))).toThrow(/&&/);
    expect(() => incidentCommands(section('sudo a b &&\nsudo ./c &&'))).toThrow(/&&/);
  });

  it('refuses a text without this section, or a section without commands', () => {
    expect(() => incidentCommands('# Autre\n\n```sh\na\n```')).toThrow(/Incident/);
    expect(() => incidentCommands('### Incident sur l’éditeur\n\nRien.\n\n## Suite')).toThrow(
      /Incident/,
    );
  });

  it('finds the same commands in the documentation and in the README of the stack', () => {
    const documented = incidentCommands(read('docs', 'ops', 'instance.md'));
    const readme = read('infra', 'stack', 'README.office.md.tmpl');
    expect(incidentCommands(readme.replaceAll('{{secretsDir}}', '<secrets>'))).toEqual(documented);
    // L'ordre compte : éditeur arrêté, accès retirés, clé remplacée, core qui oublie l'ancienne, éditeur.
    expect(documented).toEqual([
      'sudo docker compose stop collabora',
      'sudo docker compose run --rm admin office revoke',
      'sudo rm -f <secrets>/newgate-office-proof.pem',
      'sudo ./secrets.sh',
      'sudo docker compose up -d --force-recreate --wait core',
      'sudo docker compose up -d --force-recreate --wait collabora',
    ]);
  });
});

describe('wopiHeaders', () => {
  it('signs a request as the editor does: token, upper-case URL and .NET timestamp', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
    const headers = wopiHeaders(pem, 'jeton', 'http://core/a?b=c', new Date(0));
    expect(headers['x-wopi-timestamp']).toBe('621355968000000000');
    const message = Buffer.concat([
      Buffer.from([0, 0, 0, 5]),
      Buffer.from('jeton'),
      Buffer.from([0, 0, 0, 17]),
      Buffer.from('HTTP://CORE/A?B=C'),
      Buffer.from([0, 0, 0, 8]),
      Buffer.from('089f7ff5f7b58000', 'hex'),
    ]);
    const valid = (proof: string | undefined) =>
      createVerify('RSA-SHA256')
        .update(message)
        .verify(publicKey, Buffer.from(proof ?? '', 'base64'));
    expect(valid(headers['x-wopi-proof'])).toBe(true);
    expect(valid(headers['x-wopi-proofold'])).toBe(true);
  });
});

describe('editorTargets', () => {
  it('probes each service by its name and by each of its addresses', () => {
    expect(
      editorTargets([{ container: 'newgate-postgres', port: 5432, addresses: ['10.0.0.2', ''] }]),
    ).toEqual([
      ['newgate-postgres', 5432],
      ['10.0.0.2', 5432],
    ]);
  });
});

describe('textMismatch', () => {
  it('says nothing when the text is the expected one', () => {
    expect(textMismatch('un deux trois', 'un deux trois')).toBeUndefined();
  });

  it('describes the difference without quoting the document', () => {
    const message = textMismatch('un deux secret', 'un deux trois');
    expect(message).toMatch(/14 caractères au lieu de 13/);
    expect(message).not.toMatch(/secret|trois|deux/);
  });
});

describe('logLeaks', () => {
  it('finds nothing in clean logs', () => {
    expect(logLeaks('GET /health 200\n', ['jeton-a', 'jeton-b'])).toEqual([]);
  });

  it('names what leaked, never the secret itself', () => {
    const leaks = logLeaks('GET /cool/ws?WOPISrc=x&access_token=jeton-b 101\nmessage jeton-a', [
      'jeton-a',
      'jeton-b',
      'absent',
    ]);
    expect(leaks).toEqual(['access_token=', 'secret 1 sur 3', 'secret 2 sur 3']);
    expect(leaks.join()).not.toMatch(/jeton/);
  });

  it('refuses an empty secret, which every log would contain', () => {
    expect(() => logLeaks('x', [''])).toThrow(/vide/);
  });
});
