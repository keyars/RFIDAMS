import { MODULES, type ModuleKey } from '../../config/modules';

export type UiIconName =
  | 'antenna'
  | 'search'
  | 'jobs'
  | 'bell'
  | 'plus'
  | 'download'
  | 'close'
  | 'check'
  | 'chevronRight'
  | 'chevronDown'
  | 'drag'
  | 'shield'
  | 'edit';

const UI_ICON_PATHS: Record<UiIconName, string> = {
  antenna: 'M5 12a7 7 0 0 1 14 0M8.5 12a3.5 3.5 0 0 1 7 0M12 12v8',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  jobs: 'M12 3v12M7 10l5 5 5-5M4 20h16',
  bell: 'M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9zM10 20a2 2 0 0 0 4 0',
  plus: 'M12 5v14M5 12h14',
  download: 'M12 3v12M7 10l5 5 5-5M4 20h16',
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M5 13l4 4L19 7',
  chevronRight: 'M9 6l6 6-6 6',
  chevronDown: 'M6 9l6 6 6-6',
  drag: 'M9 5h.01M9 12h.01M9 19h.01M15 5h.01M15 12h.01M15 19h.01',
  shield: 'M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6l7-3z',
  edit: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4L16.5 3.5z',
};

interface ModuleIconProps {
  module: ModuleKey;
  size?: number;
  color?: string;
  strokeWidth?: number;
}

export function ModuleIcon({
  module,
  size = 16,
  color = '#FFFFFF',
  strokeWidth = 2,
}: ModuleIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={MODULES[module].iconPath} />
    </svg>
  );
}

interface UiIconProps {
  name: UiIconName;
  size?: number;
  color?: string;
  strokeWidth?: number;
}

export function UiIcon({
  name,
  size = 18,
  color = 'currentColor',
  strokeWidth = 2,
}: UiIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={UI_ICON_PATHS[name]} />
    </svg>
  );
}
