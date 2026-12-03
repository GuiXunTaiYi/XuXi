import '@fontsource-variable/inter';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import './styles/index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { PopupsContext } from './features/popups/PopupHost';
import { QuotaNotifier } from './features/usage/QuotaNotifier';
import { ReminderNotifier } from './lib/notifications';
import { QuotaFeedProvider } from './lib/quotaFeed';
import { StoreProvider } from './lib/store';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StoreProvider>
      <QuotaFeedProvider>
        <ReminderNotifier />
        <QuotaNotifier />
        <PopupsContext.Provider value>
          <App />
        </PopupsContext.Provider>
      </QuotaFeedProvider>
    </StoreProvider>
  </StrictMode>,
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* offline shell is optional */
    });
  });
}
