const paths = {
  jobs: 'M9 6V4h6v2M3 7h18v13H3zM3 11l9 3 9-3M10 13v3h4v-3',
  profile: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-3a8 8 0 0 1 16 0v3',
  settings: 'M4 7h16M4 17h16M8 4v6M16 14v6',
  applying: 'M21 3L10 14M21 3l-7 18-4-7-7-4 18-7z',
  search: 'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0M15 15l6 6',
  filter: 'M4 6h16M7 12h10M10 18h4',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  refresh: 'M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1',
  check: 'M5 12l4 4L19 6',
  close: 'M6 6l12 12M6 18L18 6',
  file: 'M14 3H5v18h14V8zM14 3v5h5M8 12h8M8 16h6',
  swipe: 'M8 3h11v15H8zM5 6v15h11M12 9l2 2 2-2',
  sheets: 'M3 4h18v16H3zM3 9h18M3 14h18M9 4v16',
  heart: 'M12 20s-7.5-4.6-7.5-10.2A4.2 4.2 0 0 1 12 7.3a4.2 4.2 0 0 1 7.5 2.5C19.5 15.4 12 20 12 20',
  undo: 'M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  plus: 'M12 5v14M5 12h14',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}
