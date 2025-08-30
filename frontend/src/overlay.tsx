import React from 'react';
import { createRoot } from 'react-dom/client';
import { PlayerOverlay } from './components/PlayerOverlay';
import { OverlayConfig } from './types/api';

// Parse URL parameters to get overlay configuration
function parseOverlayConfig(): OverlayConfig {
  const params = new URLSearchParams(window.location.search);
  
  return {
    theme: (params.get('theme') as any) || 'minimal',
    showArt: params.get('showArt') !== '0' && params.get('showArt') !== 'false',
    showVote: params.get('showVote') !== '0' && params.get('showVote') !== 'false',
    showProgress: params.get('showProgress') !== '0' && params.get('showProgress') !== 'false',
    align: (params.get('align') as any) || 'left',
    scale: parseFloat(params.get('scale') || '1.25'),
    enableAudio: params.get('audio') === '1' || params.get('audio') === 'true',
    visualization: (params.get('viz') as any) || 'none',
    // Disable normalization entirely for reliability per request
    normalize: false,
    bg: (params.get('bg') as any) || 'dark',
    accentColor: params.get('accent') || undefined,
    textColor: params.get('text') || undefined,
    fontFamily: params.get('font') || undefined,
    debug: params.get('debug') === '1' || params.get('debug') === 'true',
  };
}

// Initialize the overlay
function initOverlay() {
  const container = document.getElementById('overlay-root');
  if (!container) {
    console.error('Overlay container not found');
    return;
  }

  const config = parseOverlayConfig();
  const root = createRoot(container);
  
  root.render(<PlayerOverlay config={config} />);
}

// Wait for DOM to be ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initOverlay);
} else {
  initOverlay();
}

// Hot reload support
if (import.meta.hot) {
  import.meta.hot.accept();
}
