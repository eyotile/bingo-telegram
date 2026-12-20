import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useApp, useToast } from '../store';
import { birr, date } from '../format';
import { copyText, openTelegramLink } from '../telegram';
import { LANGUAGE_NAMES, errorText } from '../i18n';
import { VOICES, numberUrl, setSoundEnabled, soundEnabled } from '../audio';

export default function Profile() {
  const { t, me, config, updateUser, refreshMe } = useApp();
  const toast = useToast();
  const navigate = useNavigate();
  const [friends, setFriends] = useState(null);
  const [sound, setSound] = useState(soundEnabled());
  const { user, referrals, inviteLink } = me;

  useEffect(() => { refreshMe().catch(() => {}); }, [refreshMe]);
  useEffect(() => { api.get('/api/me/referrals').then(d => setFriends(d.friends)).catch(() => setFriends([])); }, []);

  const save = async changes => {
    try {
      const { user: updated } = await api.patch('/api/me', changes);
      updateUser(updated);
    } catch (e) {
      toast(errorText(t, e), 'error');
    }
  };

  const previewVoice = voice => {
    const audio = new Audio(numberUrl(voice, 7));
    audio.play().catch(() => {});
  };

  const share = () => {
    if (!inviteLink) return;
    openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(inviteLink)}&text=${encodeURIComponent(t('profile.shareText'))}`);
  };

  const name = [user.firstName, user.lastName].filter(Boolean).join(' ');

  return (
    <div className="profile">
      <h1 className="page-title">{t('profile.title')}</h1>
      <div className="card profile-card">
        <div className="avatar">{(user.firstName || '?').slice(0, 1).toUpperCase()}</div>
        <div>
          <strong>{name}</strong>
          {user.isAgent && <span className="badge badge-gold">{t('profile.agent')}</span>}
          {user.username && <div className="muted small">@{user.username}</div>}
          <div className="muted tiny">{t('profile.phone')}: {user.phone || '—'}</div>
          <div className="muted tiny">{t('profile.memberSince', { date: date(user.createdAt) })}</div>
        </div>
      </div>

      {me.staffRole && (
        <button className="btn btn-primary btn-block" onClick={() => navigate('/admin')}>
          🛠 {me.staffRole === 'owner' ? t('profile.ownerDashboard') : t('profile.staffPanel')}
        </button>
      )}

      <div className="card invite-card">
        <h3>🎁 {t('profile.inviteTitle')}</h3>
        <p className="muted small">
          {user.isAgent ? t('profile.agentRate', { rate: user.agentRatePct }) : t('profile.inviteBody', { amount: birr(config.referralBonusCents) })}
        </p>
        {inviteLink && (
          <>
            <code className="invite-link">{inviteLink}</code>
            <div className="btn-row">
              <button className="btn" onClick={async () => { if (await copyText(inviteLink)) toast(t('common.copied'), 'success'); }}>{t('profile.copyLink')}</button>
              <button className="btn btn-primary" onClick={share}>{t('profile.share')}</button>
            </div>
          </>
        )}
        <div className="stats-grid three">
          <div className="stat"><span className="stat-label">{t('profile.invited')}</span><span className="stat-value">{referrals.invited}</span></div>
          <div className="stat"><span className="stat-label">{t('profile.deposited')}</span><span className="stat-value">{referrals.deposited}</span></div>
          <div className="stat accent"><span className="stat-label">{t('profile.earned')}</span><span className="stat-value">{birr(referrals.earnedCents)}</span></div>
        </div>
      </div>

      <section>
        <h3 className="section-title">{t('profile.friends')}</h3>
        {!friends ? <div className="spinner" /> : !friends.length ? <p className="empty">{t('profile.noFriends')}</p> : (
          <div className="list">
            {friends.map((f, i) => (
              <div key={i} className="list-row">
                <div><strong>{f.first_name || '—'}</strong><div className="muted tiny">{date(f.created_at)}</div></div>
                <span className={`chip ${f.deposited ? 'chip-approved' : 'chip-pending'}`}>
                  {f.deposited ? t('profile.friendDeposited') : t('profile.friendJoined')}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card settings">
        <h3>{t('profile.settings')}</h3>
        <div className="setting">
          <span>{t('profile.language')}</span>
          <div className="chip-select">
            {Object.entries(LANGUAGE_NAMES).map(([code, label]) => (
              <button key={code} className={user.language === code ? 'active' : ''} onClick={() => save({ language: code })}>{label}</button>
            ))}
          </div>
        </div>
        <div className="setting">
          <span>{t('profile.voice')}</span>
          <div className="chip-select">
            {VOICES.map(v => (
              <button key={v} className={user.voice === v ? 'active' : ''} onClick={() => { save({ voice: v }); previewVoice(v); }}>🔈 {v}</button>
            ))}
          </div>
        </div>
        <div className="setting">
          <span>{t('profile.sound')}</span>
          <div className="chip-select">
            <button className={sound ? 'active' : ''} onClick={() => { setSoundEnabled(true); setSound(true); }}>{t('profile.on')}</button>
            <button className={!sound ? 'active' : ''} onClick={() => { setSoundEnabled(false); setSound(false); }}>{t('profile.off')}</button>
          </div>
        </div>
      </section>

      <div className="btn-row">
        {config.supportUsername && (
          <button className="btn" onClick={() => openTelegramLink(`https://t.me/${config.supportUsername}`)}>🆘 {t('profile.support')}</button>
        )}
        {config.botUsername && (
          <button className="btn" onClick={() => openTelegramLink(`https://t.me/${config.botUsername}`)}>🤖 {t('profile.openBot')}</button>
        )}
      </div>
    </div>
  );
}
