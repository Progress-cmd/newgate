import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useSelection } from './use-selection.ts';

const IDS = ['a', 'b', 'c', 'd', 'e'];

const open = (ids = IDS) =>
  renderHook((props: { ids: readonly string[] }) => useSelection(props.ids), {
    initialProps: { ids },
  });

type Hook = ReturnType<typeof open>;
const chosen = (hook: Hook) => [...hook.result.current.selected].sort().join('');

describe('useSelection', () => {
  it('selects one, adds and removes another', () => {
    const hook = open();
    act(() => {
      hook.result.current.only('b');
    });
    act(() => {
      hook.result.current.toggle('d');
    });
    expect(chosen(hook)).toBe('bd');
    act(() => {
      hook.result.current.toggle('b');
    });
    expect(chosen(hook)).toBe('d');
  });

  it('extends from the last anchor, in the order shown, both ways', () => {
    const hook = open(['c', 'a', 'e', 'b', 'd']);
    act(() => {
      hook.result.current.only('e');
    });
    act(() => {
      hook.result.current.range('d');
    });
    expect(chosen(hook)).toBe('bde');
    act(() => {
      hook.result.current.range('c');
    });
    expect(chosen(hook)).toBe('ace');
  });

  it('starts a range from the item itself when nothing was selected', () => {
    const hook = open();
    act(() => {
      hook.result.current.range('c');
    });
    expect(chosen(hook)).toBe('c');
  });

  it('takes everything loaded, then nothing', () => {
    const hook = open();
    act(() => {
      hook.result.current.all();
    });
    expect(chosen(hook)).toBe('abcde');
    act(() => {
      hook.result.current.clear();
    });
    expect(chosen(hook)).toBe('');
  });

  it('drops what is no longer shown, for good', () => {
    const hook = open();
    act(() => {
      hook.result.current.all();
    });
    hook.rerender({ ids: ['a', 'c'] });
    expect(chosen(hook)).toBe('ac');
    hook.rerender({ ids: IDS });
    expect(chosen(hook)).toBe('ac');
  });

  it('keeps the same set while nothing changes', () => {
    const hook = open();
    act(() => {
      hook.result.current.only('a');
    });
    const before = hook.result.current.selected;
    hook.rerender({ ids: [...IDS] });
    expect(hook.result.current.selected).toBe(before);
  });
});
