import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import App from './App';
import { initTelegram } from './telegram';
import { unlockAudio } from './audio';
import './styles.css';

initTelegram();
// Unlock audio on the first tap anywhere (Telegram webviews block autoplay).
window.addEventListener('pointerdown', unlockAudio, { once: true, capture: true });

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <HashRouter>
      <App />
    </HashRouter>
  </StrictMode>
);
