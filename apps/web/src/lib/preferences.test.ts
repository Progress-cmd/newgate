import { describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '../test-support.tsx';
import { createPreferences } from './preferences.ts';

describe('preferences', () => {
  it('starts from the defaults and keeps what is chosen under ng.pref.*', () => {
    const storage = memoryStorage();
    const prefs = createPreferences(storage);
    expect(prefs.get('drive.view')).toBe('list');
    expect(prefs.get('drive.sort')).toBe('name:asc');
    expect(prefs.get('drive.panel')).toBe('open');
    expect(prefs.get('shortcuts')).toBe('on');
    prefs.set('drive.view', 'grid');
    expect(storage.getItem('ng.pref.drive.view')).toBe('grid');
    expect(createPreferences(storage).get('drive.view')).toBe('grid');
  });

  it('ignores a stored value it does not know', () => {
    const storage = memoryStorage();
    storage.setItem('ng.pref.drive.view', '<script>');
    expect(createPreferences(storage).get('drive.view')).toBe('list');
  });

  it('tells its subscribers, once per change', () => {
    const prefs = createPreferences(memoryStorage());
    const heard = vi.fn();
    const stop = prefs.subscribe(heard);
    prefs.set('drive.sort', 'size:desc');
    prefs.set('drive.sort', 'size:desc');
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    prefs.set('drive.sort', 'name:asc');
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('still answers when the storage refuses to write', () => {
    const storage = memoryStorage();
    storage.setItem = () => {
      throw new Error('quota');
    };
    const prefs = createPreferences(storage);
    prefs.set('drive.view', 'grid');
    expect(prefs.get('drive.view')).toBe('grid');
  });
});
