import { CLAMD_SETTINGS } from '@newgate/testing';
import { describe, expect, it } from 'vitest';
import {
  CLAMD_MAX_FILE_BYTES,
  CLAMD_MAX_SCAN_BYTES,
  CLAMD_MAX_SCAN_TIME_MS,
  SCAN_LEASE_SECONDS,
  SCAN_TIMEOUT_CAP_MS,
  scanTimeoutMs,
} from './scan-blob.ts';

const MIB = 2 ** 20;

describe('scanTimeoutMs', () => {
  it('suit le MaxScanTime de clamd.conf, sans valeur recopiée qui dérive', () => {
    expect(CLAMD_MAX_SCAN_TIME_MS).toBe(Number(CLAMD_SETTINGS.MaxScanTime));
  });

  it('la seconde lecture suit les tailles de clamd.conf (D-122)', () => {
    expect(`${String(CLAMD_MAX_FILE_BYTES / MIB)}M`).toBe(CLAMD_SETTINGS.MaxFileSize);
    expect(`${String(CLAMD_MAX_SCAN_BYTES / MIB)}M`).toBe(CLAMD_SETTINGS.MaxScanSize);
  });

  it('petite taille : MaxScanTime + 60 s + 1 s', () => {
    expect(scanTimeoutMs(1)).toBe(CLAMD_MAX_SCAN_TIME_MS + 60_000 + 1000);
    expect(scanTimeoutMs(0)).toBe(CLAMD_MAX_SCAN_TIME_MS + 60_000);
  });

  it('1 Gio : laisse largement plus que les 114 s mesurées en tâche 2', () => {
    expect(scanTimeoutMs(1024 * MIB)).toBe(CLAMD_MAX_SCAN_TIME_MS + 60_000 + 103_000);
    expect(scanTimeoutMs(1024 * MIB)).toBeGreaterThan(114_000 * 2);
  });

  it('plafonné à 840 s, sous le bail de 900 s', () => {
    expect(SCAN_TIMEOUT_CAP_MS).toBe(840_000);
    expect(scanTimeoutMs(10_000 * 1024 * MIB)).toBe(840_000);
    expect(SCAN_TIMEOUT_CAP_MS).toBeLessThan(SCAN_LEASE_SECONDS * 1000);
  });

  it('analyse au plafond de 1 Gio + lecture de la version (connexion 5 s, silence 60 s) tient dans le bail', () => {
    expect(scanTimeoutMs(1024 * MIB) + 5_000 + 60_000).toBeLessThan(SCAN_LEASE_SECONDS * 1000);
  });
});
