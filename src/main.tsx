import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/fluent.css';
import { App } from './app/App';
import { isDesktop } from './ipc/window';
import windowStyles from './app/window.module.css';

const root = document.getElementById('root')!;
if (isDesktop) root.classList.add(windowStyles.desktop);

createRoot(root).render(<StrictMode><App /></StrictMode>);
