import { NavLink, useLocation } from 'react-router-dom';
import { useApp } from '../store';
import { IconGame, IconHistory, IconUser, IconWallet } from './Icons';

const ITEMS = [
  { to: '/', key: 'nav.game', Icon: IconGame, match: p => p === '/' || p.startsWith('/room') || p.startsWith('/verify') },
  { to: '/history', key: 'nav.history', Icon: IconHistory, match: p => p.startsWith('/history') },
  { to: '/wallet', key: 'nav.wallet', Icon: IconWallet, match: p => p.startsWith('/wallet') },
  { to: '/profile', key: 'nav.invite', Icon: IconUser, match: p => p.startsWith('/profile') }
];

export default function BottomNav() {
  const { t } = useApp();
  const { pathname } = useLocation();
  return (
    <nav className="bottom-nav" aria-label="Main">
      {ITEMS.map(item => (
        <NavLink key={item.to} to={item.to} className={() => `nav-item ${item.match(pathname) ? 'active' : ''}`}>
          <span className="nav-icon" aria-hidden="true"><item.Icon /></span>
          <span className="nav-label">{t(item.key)}</span>
        </NavLink>
      ))}
    </nav>
  );
}
