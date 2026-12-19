// Small line icons (24×24, currentColor) so the UI doesn't depend on emoji rendering.
const base = { width: 22, height: 22, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };

export const IconGame = props => (
  <svg {...base} {...props}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3" /></svg>
);
export const IconHistory = props => (
  <svg {...base} {...props}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" /></svg>
);
export const IconWallet = props => (
  <svg {...base} {...props}><path d="M20 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V5" /><path d="M16 14h.01" /></svg>
);
export const IconUser = props => (
  <svg {...base} {...props}><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg>
);
export const IconPlus = props => (
  <svg {...base} strokeWidth={2.4} {...props}><path d="M12 5v14M5 12h14" /></svg>
);
export const IconMinus = props => (
  <svg {...base} strokeWidth={2.4} {...props}><path d="M5 12h14" /></svg>
);
export const IconBack = props => (
  <svg {...base} strokeWidth={2.4} {...props}><path d="m15 18-6-6 6-6" /></svg>
);
export const IconArrow = props => (
  <svg {...base} strokeWidth={2.4} {...props}><path d="m9 18 6-6-6-6" /></svg>
);
export const IconSound = ({ off, ...props }) => (
  <svg {...base} {...props}>
    <path d="M11 5 6 9H2v6h4l5 4V5z" />
    {off ? <path d="m22 9-6 6M16 9l6 6" /> : <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />}
  </svg>
);
export const IconHelp = props => (
  <svg {...base} {...props}><circle cx="12" cy="12" r="9" /><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4.5" /><path d="M12 17.5h.01" /></svg>
);
export const IconUsers = props => (
  <svg {...base} width={15} height={15} {...props}><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4-6" /></svg>
);
export const IconTrophy = props => (
  <svg {...base} width={15} height={15} {...props}><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4z" /><path d="M17 6h3a3 3 0 0 1-3 4M7 6H4a3 3 0 0 0 3 4" /></svg>
);
export const IconLock = props => (
  <svg {...base} width={18} height={18} {...props}><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
);
