import type { ReactNode } from "react";

const PATHS: Record<string, ReactNode> = {
  check: <path d="M4.5 10.5l3.5 3.5 7.5-8" />,
  cross: <path d="M5 5l10 10M15 5L5 15" />,
  alert: (
    <>
      <path d="M10 3.2L17.2 16H2.8L10 3.2z" />
      <path d="M10 8v3.8M10 14v.2" />
    </>
  ),
  info: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="M10 9v5M10 6.2v.2" />
    </>
  ),
  clock: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="M10 6v4.2l2.8 1.6" />
    </>
  ),
  progress: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="M10 3v7h7" />
    </>
  ),
  replace: (
    <>
      <path d="M4 8h11l-3-3M16 12H5l3 3" />
    </>
  ),
  chevronDown: <path d="M5 7.5l5 5 5-5" />,
  chevronRight: <path d="M7.5 5l5 5-5 5" />,
  arrowUpDown: <path d="M7 16V4M4 7l3-3 3 3M13 4v12M10 13l3 3 3-3" />,
  copy: (
    <>
      <rect x="7" y="7" width="9" height="9" rx="1" />
      <path d="M13 7V5a1 1 0 00-1-1H5a1 1 0 00-1 1v7a1 1 0 001 1h2" />
    </>
  ),
  search: (
    <>
      <circle cx="9" cy="9" r="5" />
      <path d="M13 13l4 4" />
    </>
  ),
  external: <path d="M8 4H4v12h12v-4M11 4h5v5M16 4l-7 7" />,
  lock: (
    <>
      <rect x="4.5" y="9" width="11" height="8" rx="1" />
      <path d="M7 9V6.5a3 3 0 016 0V9" />
    </>
  ),
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20, label }: { name: IconName; size?: number; label?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={label ? undefined : true}
      role={label ? "img" : undefined}
      aria-label={label}
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}

/** The ExamOS mark: an answer sheet, three ruled lines under a filled bubble. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true" focusable="false">
      <rect width="28" height="28" rx="3" fill="var(--primary)" />
      <circle cx="9" cy="9.5" r="3" fill="#fff" />
      <path d="M15 9.5h7M6 16h16M6 21h10" stroke="#fff" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}
