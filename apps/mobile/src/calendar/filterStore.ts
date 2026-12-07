import { create } from 'zustand';
import type { TaskKind } from '../tasks/model';
import type { CalendarFilter, CalendarStatusFilter } from './model';

type Store = CalendarFilter & {
  selectedDate: string | null;
  toggleKind: (kind: TaskKind) => void;
  setStatus: (status: CalendarStatusFilter) => void;
  setLocationId: (id: string | null) => void;
  setSelectedDate: (iso: string) => void;
  reset: () => void;
};

export const useCalendarFilters = create<Store>((set) => ({
  kinds: [],
  status: 'all',
  locationId: null,
  selectedDate: null,
  toggleKind: (kind) =>
    set((s) => ({
      kinds: s.kinds.includes(kind) ? s.kinds.filter((k) => k !== kind) : [...s.kinds, kind],
    })),
  setStatus: (status) => set({ status }),
  setLocationId: (locationId) => set({ locationId }),
  setSelectedDate: (selectedDate) => set({ selectedDate }),
  reset: () => set({ kinds: [], status: 'all', locationId: null }),
}));

export function countActiveFilters(f: CalendarFilter): number {
  let n = 0;
  if (f.kinds.length > 0) n += 1;
  if (f.status !== 'all') n += 1;
  if (f.locationId !== null) n += 1;
  return n;
}
