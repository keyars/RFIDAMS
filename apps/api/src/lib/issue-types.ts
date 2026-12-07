/** The issue types are an enum in the database; their display names are owned here so the handheld has no fixed list. */
export const ISSUE_TYPES = [
  { code: 'damaged', label: 'Damaged' },
  { code: 'wrong_location', label: 'Wrong location' },
  { code: 'label_missing', label: 'Label missing' },
  { code: 'tag_damaged', label: 'Tag damaged' },
  { code: 'other', label: 'Other' },
] as const;
export const MAX_ISSUE_NOTE = 1000;
export const MAX_ISSUE_PHOTOS = 3;
