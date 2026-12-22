import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import { DashboardApp } from './components/DashboardApp';
import { DisplayApp } from './components/DisplayApp';

const params = new URLSearchParams(window.location.search);
const isDisplayMode = params.get('mode') === 'display';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isDisplayMode ? <DisplayApp /> : <DashboardApp />}
  </React.StrictMode>
);
