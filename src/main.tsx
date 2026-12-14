import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { bootstrapDocumentPreferences } from './lib/bootstrapTheme';
import { ErrorBoundary } from './components/ErrorBoundary';
import './styles/fonts.css';
import './index.css';
import App from './App.tsx';

bootstrapDocumentPreferences();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
