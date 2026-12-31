import type { ReactNode } from "react";

function icon(content: ReactNode) {
  return function Icon({ className = "size-4" }: { className?: string }) {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
      >
        {content}
      </svg>
    );
  };
}

export const HomeIcon = icon(
  <>
    <rect x="4" y="4" width="7" height="7" rx="2" />
    <rect x="13" y="4" width="7" height="7" rx="2" />
    <rect x="4" y="13" width="7" height="7" rx="2" />
    <rect x="13" y="13" width="7" height="7" rx="2" />
  </>,
);
export const PlusIcon = icon(<path d="M12 5v14M5 12h14" />);
export const CloseIcon = icon(<path d="m6 6 12 12M18 6 6 18" />);
export const ArrowUpIcon = icon(<path d="M12 19V5M6 11l6-6 6 6" />);
export const ArrowDownIcon = icon(<path d="M12 5v14M6 13l6 6 6-6" />);
export const StopIcon = icon(
  <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />,
);
export const PauseIcon = icon(<path d="M9 7v10M15 7v10" />);
export const ChevronIcon = icon(<path d="m9 6 6 6-6 6" />);
export const EyeIcon = icon(
  <>
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
    <circle cx="12" cy="12" r="2.8" />
  </>,
);
export const CodeIcon = icon(<path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14" />);
export const SlidersIcon = icon(
  <path d="M4 7h9M17 7h3M4 17h3M11 17h9M15 4.500v5M9 14.500v5" />,
);
export const GearIcon = icon(
  <>
    <circle cx="12" cy="12" r="3" />
    <path d="M12 3v2.500M12 18.500V21M3 12h2.500M18.5 12H21M5.6 5.600l1.8 1.800M16.6 16.600l1.8 1.800M18.4 5.600l-1.8 1.800M7.4 16.600l-1.8 1.8" />
  </>,
);
export const RefreshIcon = icon(
  <path d="M20 11a8 8 0 0 0-14.3-4L4 9M4 4v5h5M4 13a8 8 0 0 0 14.3 4l1.7-2M20 20v-5h-5" />,
);
export const ExternalIcon = icon(
  <path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />,
);
export const DownloadIcon = icon(<path d="M12 4v11M7 11l5 5 5-5M5 20h14" />);
export const CloudIcon = icon(
  <path d="M7 18.500a4.5 4.5 0 0 1-.5-9A6 6 0 0 1 18 10.500a4 4 0 0 1-.5 8M12 20v-8M9 14.500l3-3 3 3" />,
);
export const PanelIcon = icon(
  <>
    <rect x="3.5" y="5" width="17" height="14" rx="3" />
    <path d="M14 5v14" />
  </>,
);
/** Three sheets, one above the other: what lies underneath. */
export const StackIcon = icon(
  <path d="m12 3 8.5 4.300L12 11.600 3.500 7.300zM3.500 12l8.500 4.300L20.500 12M3.500 16.700 12 21l8.500-4.300" />,
);
export const ChecklistIcon = icon(
  <path d="m4 6.500 1.500 1.500L8 5M4 13l1.500 1.500L8 11.500M4 19.500 5.500 21 8 18M12 6.500h8M12 13h8M12 19.500h8" />,
);
export const LayersIcon = icon(
  <path d="m12 4 8.5 4.500L12 13 3.5 8.500zM4 13l8 4.200L20 13" />,
);
export const PageIcon = icon(
  <>
    <rect x="3.5" y="5" width="17" height="14" rx="3" />
    <path d="M3.5 9.500h17" />
  </>,
);
export const CheckIcon = icon(<path d="m5 12.5 4.5 4.500L19 7.5" />);
export const TrashIcon = icon(
  <path d="M4.5 7h15M9.5 7V4.500h5V7M7 7l.8 12.500h8.400L17 7" />,
);
export const PhoneIcon = icon(<rect x="7" y="3" width="10" height="18" rx="2.5" />);
export const DesktopIcon = icon(
  <>
    <rect x="3" y="4.5" width="18" height="12" rx="2" />
    <path d="M9 20h6" />
  </>,
);
