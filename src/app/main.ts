import { registerSW } from 'virtual:pwa-register';
import { App } from './app';
import './styles.css';

registerSW({ immediate: true });

// When a freshly deployed service worker takes over mid-session, reload once
// so the page runs the new build (guarded to avoid reload loops).
let refreshedBySW = false;
navigator.serviceWorker.addEventListener('controllerchange', () => {
  if (refreshedBySW) return;
  refreshedBySW = true;
  if (sessionStorage.getItem('ngib-sw-refreshed') !== '1' && navigator.serviceWorker.controller) {
    sessionStorage.setItem('ngib-sw-refreshed', '1');
    window.location.reload();
  }
});

const app = new App();
void app.init();
