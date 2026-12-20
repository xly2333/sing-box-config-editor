import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { DialogProvider } from './components/DialogProvider';
import './styles.css';
import './styles-ui.css';
import './styles-widgets.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <DialogProvider>
      <App />
    </DialogProvider>
  </React.StrictMode>
);
