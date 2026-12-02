import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Landing from './Landing';
import '@fontsource-variable/jost/wght.css';
import '@fontsource-variable/jost/wght-italic.css';
import './style.css';
createRoot(document.getElementById('root')!).render(<StrictMode><Landing /></StrictMode>);
