import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from '../popup/App.js';
import '../index.css';

const rootEl = document.getElementById('root');
if (rootEl) {
  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <div className="w-full h-full max-w-7xl mx-auto p-4 overflow-y-auto">
        <App isDevToolsPanel />
      </div>
    </React.StrictMode>
  );
}
