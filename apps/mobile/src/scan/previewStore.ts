import { create } from 'zustand';

/** True while the development-only example audit is open, so its screens can say so. */
export const usePreview = create<{ active: boolean; set: (v: boolean) => void }>((set) => ({ active: false, set: (active) => set({ active }) }));
