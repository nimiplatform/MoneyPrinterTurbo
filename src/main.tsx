import React from 'react';
import { createRoot } from 'react-dom/client';
import { ensureNimiShellMounted } from '@nimiplatform/app-shell/runtime';
import { App } from './shell/App.js';
import './styles.css';

// Ensure static Electron builds (file://dist/index.html) have canonical bootstrap metadata
// before <nimi-shell> connects as a sibling element of #root.
if (typeof document !== 'undefined' && !document.getElementById('nimi-shell-bootstrap')) {
  const script = document.createElement('script');
  script.type = 'application/json';
  script.id = 'nimi-shell-bootstrap';
  script.textContent = JSON.stringify(__MPT_DESKTOP_BOOTSTRAP__);
  document.head.appendChild(script);
}

ensureNimiShellMounted(document);

const rendererRoot = document.getElementById('root') as HTMLElement;
createRoot(rendererRoot).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
