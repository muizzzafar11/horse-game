import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import { initNet } from './net';
import { useApp } from './store';
import { audio } from './audio';

const socket = initNet();
socket.connect();

audio.apply(useApp.getState().settings);
useApp.subscribe((s, prev) => {
  if (s.settings !== prev.settings) audio.apply(s.settings);
});

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
