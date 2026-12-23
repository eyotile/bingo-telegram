// Small stroked icons for the admin app (24x24, currentColor), so the navigation reads at a glance.
const PATHS = {
  home: 'M3 11.5 12 4l9 7.5M5.5 10v9.5h13V10M9.5 19.5v-5h5v5',
  payments: 'M3 7.5h18v10H3zM3 11h18M7 15h3',
  deposits: 'M12 4v11M7.5 10.5 12 15l4.5-4.5M4 19.5h16',
  withdrawals: 'M12 20V9M7.5 13.5 12 9l4.5 4.5M4 4.5h16',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.5 20c.6-3.4 3.2-5.5 6.5-5.5s5.9 2.1 6.5 5.5M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.8c1.9.7 3.2 2.5 3.5 5.2',
  live: 'M12 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8',
  more: 'M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z',
  reports: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  agents: 'M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.4 6.8 19.1l1-5.8L3.5 9.2l5.9-.9z',
  rooms: 'M4 5h16v14H4zM4 10h16M10 10v9',
  rounds: 'M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4M12 8v4l3 2',
  staff: 'M12 3 4 6v5.5c0 4.6 3.4 8.4 8 9.5 4.6-1.1 8-4.9 8-9.5V6zM9 12l2 2 4-4',
  log: 'M6 3.5h9l4 4v13H6zM14.5 3.5V8H19M9 12h7M9 15.5h7',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 13.5l1.6 1.2-2 3.4-1.9-.7a7 7 0 0 1-2 1.2L14.8 21h-4l-.3-2.4a7 7 0 0 1-2-1.2l-1.9.7-2-3.4 1.6-1.2a7 7 0 0 1 0-2.6L4.6 9.7l2-3.4 1.9.7a7 7 0 0 1 2-1.2l.3-2.4h4l.3 2.4a7 7 0 0 1 2 1.2l1.9-.7 2 3.4-1.6 1.2a7 7 0 0 1 0 2.6Z',
  broadcast: 'M4 10v4h3l6 4.5v-13L7 10zM16.5 9a4 4 0 0 1 0 6M19 6.5a7.5 7.5 0 0 1 0 11',
  ads: 'M3 9.5v5h3l8 4.5v-14L6 9.5zM17.5 9.5l3-1.5M17.5 12h3.5M17.5 14.5l3 1.5M6 14.5l1.5 5h2.5l-1-5',
  game: 'M7 9v4M5 11h4M15 10h.01M17.5 12h.01M7.5 6h9a4.5 4.5 0 0 1 4.4 5.4l-.9 4.5a2.6 2.6 0 0 1-4.6 1L14 15h-4l-1.4 1.9a2.6 2.6 0 0 1-4.6-1l-.9-4.5A4.5 4.5 0 0 1 7.5 6Z',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
  chevron: 'M9 5l7 7-7 7',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1'
};

export default function Icon({ name, size = 22 }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
