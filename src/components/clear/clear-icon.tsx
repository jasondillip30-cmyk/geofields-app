// The icon set the approved mockups draw (geofields-team/redesign/round1/src/build.py `I`), as inline SVG so the strokes match exactly.
import type { SVGProps } from "react";

const PATHS = {
  projects: <path d="M3 7h18v12H3zM8 7V5h8v2" />,
  plod: <path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4" />,
  maintenance: <path d="M14 6l4 4-8 8H6v-4zM13 7l-2-2" />,
  safety: <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" />,
  more: (
    <>
      <circle cx="5" cy="12" r="1.2" />
      <circle cx="12" cy="12" r="1.2" />
      <circle cx="19" cy="12" r="1.2" />
    </>
  ),
  check: <path d="M5 13l4 4L19 7" />,
  profit: <path d="M4 19V9M10 19V5M16 19v-8M22 19H2" />,
  approvals: (
    <>
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 12l2 2 4-4" />
    </>
  ),
  overview: (
    <>
      <rect x="3" y="3" width="8" height="8" rx="2" />
      <rect x="13" y="3" width="8" height="5" rx="2" />
      <rect x="13" y="10" width="8" height="11" rx="2" />
      <rect x="3" y="13" width="8" height="8" rx="2" />
    </>
  ),
  rigs: <path d="M12 3v18M6 21l6-14 6 14M8 15h8" />,
  inventory: <path d="M3 8l9-5 9 5v8l-9 5-9-5zM3 8l9 5 9-5M12 13v8" />,
  chev: <path d="M9 6l6 6-6 6" />,
  down: <path d="M6 9l6 6 6-6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  people: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c.8-4 3.5-5.5 6.5-5.5S14.7 16 15.5 20M16 4.5a3.5 3.5 0 010 7M18 14.8c2 .6 3.2 2.2 3.5 5.2" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2" />
    </>
  ),
  expenses: <path d="M5 21V5a2 2 0 012-2h6a2 2 0 012 2v16M5 21h10M15 9h2a2 2 0 012 2v6a1.5 1.5 0 003 0V9l-3-3" />,
  list: <path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" />
} as const;

export type ClearIconName = keyof typeof PATHS;

export function ClearIcon({ name, size = 22, ...props }: { name: ClearIconName; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {PATHS[name]}
    </svg>
  );
}
