import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ModelDetail } from '@shared/api';
import { useModelPersistence, type UseModelPersistenceOptions } from '../useModelPersistence';
import { getModel, saveModel } from '../../api/models';

vi.mock('../../api/models', () => ({
  saveModel: vi.fn(),
  getModel: vi.fn(),
}));

const initial: ModelDetail = {
  id: 'model-1234567890abcdef',
  name: 'M',
  version: 1,
  createdAt: 1,
  updatedAt: 1,
  github: null,
  content: 'name: M\n',
};

type Props = Pick<UseModelPersistenceOptions, 'yamlContent'> & { enabled?: boolean };

function setup(overrides: Partial<UseModelPersistenceOptions> = {}) {
  const onConflict = vi.fn();
  const onRemoteUpdate = vi.fn();
  const hook = renderHook((props: Props) =>
    useModelPersistence({
      modelId: initial.id,
      initial,
      githubMetadata: null,
      onConflict,
      onRemoteUpdate,
      debounceMs: 500,
      ...overrides,
      yamlContent: props.yamlContent,
      ...(props.enabled !== undefined ? { enabled: props.enabled } : {}),
    }),
    { initialProps: { yamlContent: initial.content } as Props },
  );
  return { ...hook, onConflict, onRemoteUpdate };
}

const saved = (version: number) => ({ ok: true as const, saved: { version, updatedAt: 100 * version, name: 'M' } });

describe('useModelPersistence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(saveModel).mockReset();
    vi.mocked(getModel).mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does nothing until the content changes', async () => {
    const { result } = setup();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(saveModel).not.toHaveBeenCalled();
    expect(result.current.status).toBe('saved');
  });

  it('ignores the editor state until loaded (regression: empty initial state looked dirty)', async () => {
    const { result, rerender } = setup();
    rerender({ yamlContent: '', enabled: false });
    expect(result.current.status).toBe('saved');
    rerender({ yamlContent: initial.content, enabled: true });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(saveModel).not.toHaveBeenCalled();
    expect(result.current.status).toBe('saved');
  });

  it('returns to saved when edits are undone before the debounce fires', async () => {
    const { result, rerender } = setup();
    rerender({ yamlContent: 'name: Other\n' });
    expect(result.current.status).toBe('dirty');
    rerender({ yamlContent: initial.content });
    expect(result.current.status).toBe('saved');
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(saveModel).not.toHaveBeenCalled();
  });

  it('debounces edits into one save against the known version', async () => {
    vi.mocked(saveModel).mockResolvedValue(saved(2));
    const { result, rerender } = setup();

    rerender({ yamlContent: 'name: M1\n' });
    await act(() => vi.advanceTimersByTimeAsync(200));
    rerender({ yamlContent: 'name: M2\n' });
    expect(result.current.status).toBe('dirty');
    await act(() => vi.advanceTimersByTimeAsync(500));

    expect(saveModel).toHaveBeenCalledTimes(1);
    expect(saveModel).toHaveBeenCalledWith(initial.id, { content: 'name: M2\n', baseVersion: 1, github: null });
    expect(result.current.status).toBe('saved');
    expect(result.current.getVersion()).toBe(2);
    expect(result.current.lastSavedAt).toBe(200);
  });

  it('chains versions across saves', async () => {
    vi.mocked(saveModel).mockResolvedValueOnce(saved(2)).mockResolvedValueOnce(saved(3));
    const { rerender } = setup();
    rerender({ yamlContent: 'a: 1\n' });
    await act(() => vi.advanceTimersByTimeAsync(500));
    rerender({ yamlContent: 'a: 2\n' });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(vi.mocked(saveModel).mock.calls.map((c) => c[1].baseVersion)).toEqual([1, 2]);
  });

  it('surfaces a conflict and stops autosaving until resolved', async () => {
    const current = { ...initial, version: 5, content: 'name: Theirs\n' };
    vi.mocked(saveModel).mockResolvedValueOnce({ ok: false, current });
    const { result, rerender, onConflict } = setup();

    rerender({ yamlContent: 'name: Mine\n' });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(onConflict).toHaveBeenCalledWith(current);
    expect(result.current.status).toBe('conflict');

    rerender({ yamlContent: 'name: Mine 2\n' });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(saveModel).toHaveBeenCalledTimes(1);

    // "Keep mine": overwrite on top of the server's version.
    vi.mocked(saveModel).mockResolvedValueOnce(saved(6));
    await act(() => result.current.overwriteServer(5));
    expect(saveModel).toHaveBeenLastCalledWith(initial.id, { content: 'name: Mine 2\n', baseVersion: 5, github: null });
    expect(result.current.status).toBe('saved');
  });

  it('reports errors and retries on the next change', async () => {
    const onSaveError = vi.fn();
    vi.mocked(saveModel).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(saved(2));
    const { result, rerender } = setup({ onSaveError });
    rerender({ yamlContent: 'x: 1\n' });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(result.current.status).toBe('error');
    expect(onSaveError).toHaveBeenCalledWith('offline');

    rerender({ yamlContent: 'x: 2\n' });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(result.current.status).toBe('saved');
  });

  it('flush saves immediately', async () => {
    vi.mocked(saveModel).mockResolvedValue(saved(2));
    const { result, rerender } = setup();
    rerender({ yamlContent: 'now: 1\n' });
    let ok = false;
    await act(async () => {
      ok = await result.current.flush();
    });
    expect(ok).toBe(true);
    expect(saveModel).toHaveBeenCalledTimes(1);
  });

  it('on focus, hands a newer version to onRemoteUpdate when clean, onConflict when dirty', async () => {
    const newer = { ...initial, version: 3 };
    vi.mocked(getModel).mockResolvedValue(newer);
    const { rerender, onRemoteUpdate, onConflict } = setup();

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(onRemoteUpdate).toHaveBeenCalledWith(newer);

    rerender({ yamlContent: 'dirty: true\n' });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(onConflict).toHaveBeenCalledWith(newer);
  });

  it('markSynced adopts a new baseline without saving', async () => {
    const { result, rerender } = setup();
    act(() => result.current.markSynced({ version: 9, updatedAt: 900, content: 'fresh: 1\n', github: null }));
    rerender({ yamlContent: 'fresh: 1\n' });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(saveModel).not.toHaveBeenCalled();
    expect(result.current.getVersion()).toBe(9);
  });
});
