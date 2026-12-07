import { create } from 'zustand';

/** What the person has chosen on SC-01 / SC-02, kept while they move between the two screens. */
export type Purpose = 'audit' | 'assign';
type Choice = { purpose: Purpose; locationId: string | null; taskId: string | null; chosenBy: 'list' | 'search' | 'location_tag_scan'; set: (p: Partial<Omit<Choice, 'set' | 'clear'>>) => void; clear: () => void };
export const useScanChoice = create<Choice>((set) => ({
  purpose: 'audit', locationId: null, taskId: null, chosenBy: 'list',
  set: (p) => set(p),
  clear: () => set({ locationId: null, taskId: null, chosenBy: 'list' }),
}));
