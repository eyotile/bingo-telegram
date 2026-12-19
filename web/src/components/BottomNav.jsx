import { NavLink, useLocation } from 'react-router-dom';
import { useApp } from '../store';

const ITEMS = [
  { to: '/', key: 'nav.game', icon: '🎱', match: p => p === '/' || p.startsWith('/room') || p.startsWith('/verify') },
  { to: '/history', key: 'nav.history', icon: '🕘', match: p => p.startsWith('/history') },
  { to: '/wallet', key: 'nav.wallet', icon: '👛', match: p => p.startsWith('/wallet') },
  { to: '/profile', key: 'nav.invite', icon: '👤', match: p => p.startsWith('/profile') }
];

export default function BottomNav() {
  const { t } = useApp();
  const { pathname } = useLocation();
  return (
    <nav className="bottom-nav" aria-label="Main">
      {ITEMS.map(item => (
        <NavLink key={item.to} to={item.to} className={() => `nav-item ${item.match(pathname) ? 'active' : ''}`}>
          <span className="nav-icon" aria-hidden="true">{item.icon}</span>
          <span className="nav-label">{t(item.key)}</span>
        </NavLink>
      ))}
    </nav>
  );
}
