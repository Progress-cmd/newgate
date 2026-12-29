import { describe, expect, it } from 'vitest';
import { alertInput, alertsOf, alertsPatch, alertsToJs } from './alerts.ts';

const offset = (value: string, over: object = {}) => ({
  '@type': 'Alert',
  action: 'display',
  trigger: { '@type': 'OffsetTrigger', offset: value },
  ...over,
});

describe('alerts', () => {
  it('writes minutes before the start, and after it when negative', () => {
    expect(alertsToJs([10, 1440, 0, 900, -540])).toEqual({
      n1: offset('-PT10M'),
      n2: offset('-P1D'),
      n3: offset('PT0S'),
      n4: offset('-PT15H'),
      n5: offset('PT9H'),
    });
  });

  it('reads the reminders of a phone, soonest to the event first, once each', () => {
    const alerts = {
      k1: offset('-P1W'),
      k2: offset('-PT10M'),
      // Une alerte sonore perd son action dans Stalwart.
      k3: { '@type': 'Alert', trigger: { offset: '-PT600S' } },
      k4: offset('PT9H'),
    };
    expect(alertsOf({ alerts })).toEqual({ alerts: [-540, 10, 10_080], otherAlerts: 0 });
    expect(alertsOf({ alerts: null })).toEqual({ alerts: [], otherAlerts: 0 });
  });

  it('counts apart those it cannot write', () => {
    const alerts = {
      end: offset('-PT5M', { trigger: { offset: '-PT5M', relativeTo: 'end' } }),
      absolute: offset('', {
        trigger: { '@type': 'AbsoluteTrigger', when: '2027-01-05T08:00:00Z' },
      }),
      seconds: offset('-PT30S'),
      mail: offset('-PT5M', { action: 'email' }),
      far: offset('-P900D'),
      broken: offset('demain'),
      // Marque d'Apple pour « aucun rappel par défaut » : ce n'est pas un rappel.
      apple: offset('', { trigger: { when: '1976-04-01T00:55:45Z' } }),
    };
    expect(alertsOf({ alerts })).toEqual({ alerts: [], otherAlerts: 6 });
  });

  it('touches only the reminders that change', () => {
    const js = {
      alerts: {
        'a/1': offset('-PT10M', { acknowledged: '2026-01-01T00:00:00Z' }),
        n1: offset('-P1D'),
        end: offset('PT0S', { trigger: { offset: 'PT0S', relativeTo: 'end' } }),
      },
    };
    expect(alertsPatch(js, [1440, 10])).toEqual({});
    expect(alertsPatch(js, [1440, 60])).toEqual({
      'alerts/a~11': null,
      'alerts/n2': offset('-PT1H'),
    });
    expect(alertsPatch(js, [])).toEqual({ 'alerts/a~11': null, 'alerts/n1': null });
    expect(alertsPatch({}, [5, 5])).toEqual({ alerts: { n1: offset('-PT5M') } });
    expect(alertsPatch({ alerts: {} }, [])).toEqual({});
  });

  it('bounds what it accepts', () => {
    expect(alertInput.safeParse([0, 40_320, -540]).success).toBe(true);
    for (const bad of [[1.5], [525_601], [-10_081], Array.from({ length: 21 }, (_, i) => i)]) {
      expect(alertInput.safeParse(bad).success).toBe(false);
    }
  });
});
