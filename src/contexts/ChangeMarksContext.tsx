import { createContext, useContext } from 'react';
import { changeKey, type ChangeTarget } from '@shared/assistant/diff';
import type { ChangeMark } from '../hooks/usePendingChanges';
import './ChangeMarks.css';

/** Pending assistant changes by `${target}:${ref}`, for highlighting. */
export const ChangeMarksContext = createContext<ReadonlyMap<string, ChangeMark>>(new Map());

export function useChangeMarks(): ReadonlyMap<string, ChangeMark> {
  return useContext(ChangeMarksContext);
}

/** Class name for an entry with a pending change, or '' for none. */
export function changeMarkClass(mark: ChangeMark | undefined): string {
  return mark ? `ai-change ai-change--${mark}` : '';
}

export function useChangeMarkClass(target: ChangeTarget, ref: string): string {
  return changeMarkClass(useChangeMarks().get(changeKey(target, ref)));
}
