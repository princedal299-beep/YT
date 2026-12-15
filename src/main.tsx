import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

const HeadlessRenderApp = lazy(() => import('./engine3d/HeadlessRenderApp'));

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root mount element #root not found in index.html');
}

const isHeadlessRender =
  typeof window !== 'undefined' && window.location.search.includes('render3d=1');

ReactDOM.createRoot(rootEl).render(
  <React.StrictMode>
    {isHeadlessRender ? (
      <Suspense fallback={null}>
        <HeadlessRenderApp />
      </Suspense>
    ) : (
      <App />
    )}
  </React.StrictMode>,
);
