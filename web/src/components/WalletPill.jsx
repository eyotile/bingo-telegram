import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../store';
import { birr } from '../format';
import { tg } from '../telegram';
import { IconPlus } from './Icons';

export function Avatar({ size = 'md' }) {
  const { me, t } = useApp();
  const photo = tg && tg.initDataUnsafe && tg.initDataUnsafe.user && tg.initDataUnsafe.user.photo_url;
  const initial = (me.user.firstName || '?').slice(0, 1).toUpperCase();
  const [failed, setFailed] = useState(false);
  return (
    <Link to="/profile" className={`avatar avatar-${size}`} aria-label={t('nav.invite')}>
      {photo && !failed ? <img src={photo} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} /> : initial}
    </Link>
  );
}

/** Balance with a coin, a "+" that opens the deposit form, and the player's avatar. */
export default function WalletPill({ compact = false, avatar = true }) {
  const { t, me } = useApp();
  const total = me.user.mainCents + me.user.bonusCents;
  return (
    <div className="wallet-pill-row">
      <div className={`wallet-pill ${compact ? 'compact' : ''}`}>
        <Link to="/wallet" className="wallet-pill-amount" aria-label={t('lobby.balance')}>
          <span className="coin" aria-hidden="true">ብ</span>
          <strong>{birr(total)}</strong>
        </Link>
        <Link to="/wallet/deposit" className="wallet-pill-plus" aria-label={t('lobby.deposit')}><IconPlus /></Link>
      </div>
      {avatar && <Avatar />}
    </div>
  );
}
