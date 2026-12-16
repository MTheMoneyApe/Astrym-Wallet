import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { SppSubmissionReconcileOnOpen } from './useSppSubmissionReconcile.js';
import { startLocale } from './i18n/locale.js';
import './wallet.css';

startLocale();

const rootElement = document.getElementById('root');
if (rootElement) {
  const root = createRoot(rootElement);
  root.render(
    <React.Fragment>
      <SppSubmissionReconcileOnOpen />
      <App />
    </React.Fragment>,
  );
}
