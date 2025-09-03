import React, { useState, useEffect, useRef } from 'react';
import { useWebSocket } from '../hooks/useWebSocket';
import { OverlayConfig } from '../types/api';
import { VoteDisplay } from './VoteDisplay';
import { AudioVisualizer } from './AudioVisualizer';
import './PlayerOverlay.css';

interface PlayerOverlayProps {
  config: OverlayConfig;
}

export const PlayerOverlay: React.FC<PlayerOverlayProps> = ({ config }) => {
  const { nowPlaying, vote, voteResult, isConnected, isPaused, serverSkewMs } = useWebSocket('/ws');
  const [progress, setProgress] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  
  const [debugInfo, setDebugInfo] = useState<any>({});

  // Initialize audio element
  useEffect(() => {
    if (config.enableAudio && !audioRef.current) {
      audioRef.current = new Audio();
      audioRef.current.crossOrigin = 'anonymous';
      audioRef.current.preload = 'auto';
      audioRef.current.volume = 1.0;
      
      // Auto-advance when track ends
      audioRef.current.addEventListener('ended', async () => {
        try {
          const response = await fetch('/api/controls/next', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ 
              expected: nowPlaying?.trackId 
            })
          });
          
          if (!response.ok) {
            console.warn('Failed to advance to next track');
          }
        } catch (error) {
          console.error('Error advancing track:', error);
        }
      });
    }
  }, [config.enableAudio]);

  // Debug: collect audio element state periodically and from visualizer events
  useEffect(() => {
    if (!config.debug) return;
    const update = () => {
      const a = audioRef.current;
      setDebugInfo((prev: any) => ({
        ...prev,
        element: a ? {
          src: a.src,
          paused: a.paused,
          muted: a.muted,
          volume: a.volume,
          currentTime: a.currentTime,
          readyState: a.readyState,
          networkState: a.networkState,
          error: a.error ? (a.error.message || a.error.code) : null
        } : null,
        overlay: {
          enableAudio: config.enableAudio,
          isPaused,
          serverSkewMs,
          startedAt: nowPlaying?.startedAt,
          duration: nowPlaying?.track?.duration,
        }
      }));
    };
    const interval = setInterval(update, 1000);
    const onDbg = (e: Event) => {
      try {
        const ce = e as CustomEvent;
        setDebugInfo((prev: any) => ({ ...prev, chain: ce.detail }));
      } catch {}
    };
    document.addEventListener('rw-audio-debug', onDbg as any);
    update();
    return () => { clearInterval(interval); document.removeEventListener('rw-audio-debug', onDbg as any); };
  }, [config.debug, config.enableAudio, isPaused, serverSkewMs, nowPlaying?.startedAt, nowPlaying?.track?.duration]);


  // Helper: expected playback position in seconds based on server time
  const getExpectedPositionSec = (): number => {
    if (!nowPlaying?.startedAt || !nowPlaying?.track?.duration) return 0;
    const serverNow = Date.now() - serverSkewMs;
    const elapsedMs = Math.max(0, serverNow - nowPlaying.startedAt);
    const clamped = Math.min(elapsedMs, nowPlaying.track.duration);
    return clamped / 1000;
  };

  // Fade-in/out parameters
  const fadeInMs = 600;
  const fadeOutMs = 1500;

  // Update audio when track changes: set src and seek to expected offset
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !config.enableAudio || !nowPlaying?.track) return;

    const audioUrl = `/media/${nowPlaying.track.id}`;
    const isSameSrc = audio.src === (window.location.origin + audioUrl);
    const expected = getExpectedPositionSec();

    const startPlayback = () => {
      // Seek to expected offset after metadata is ready
      const seek = () => {
        try {
          const target = Math.max(0, Math.min(expected, (audio.duration || expected)));
          if (!Number.isNaN(target)) audio.currentTime = target;
        } catch {}
      };

      if (audio.readyState >= 1) {
        seek();
      } else {
        const onMeta = () => { seek(); audio.removeEventListener('loadedmetadata', onMeta); };
        audio.addEventListener('loadedmetadata', onMeta);
      }

      // Fade-in
      try { audio.volume = 0.0; } catch {}

      console.log('[Overlay] audio src set', audioUrl);
      audio.play()
        .then(() => {
          console.log('[Overlay] audio.play() resolved');
          const start = performance.now();
          const tick = (t: number) => {
            const elapsed = t - start;
            const v = Math.min(1, elapsed / fadeInMs);
            try { audio.volume = v; } catch {}
            if (v < 1) requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        })
        .catch((error) => {
          console.warn('[Overlay] audio.play() failed:', error?.message || error);
          setDebugInfo((prev: any) => ({ ...prev, playError: String(error?.message || error) }));
        });
    };

    if (!isSameSrc) {
      audio.src = audioUrl;
      startPlayback();
    } else {
      // If same src (e.g., reconnect), still perform a resync
      startPlayback();
    }
  }, [nowPlaying?.track?.id, config.enableAudio, serverSkewMs]);

  // Apply pause/resume from server
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !config.enableAudio) return;
    try {
      if (isPaused) {
        audio.pause();
      } else {
        // attempt to play; ignore error if user gesture required
        audio.play().catch(() => {});
      }
    } catch {}
  }, [isPaused, config.enableAudio]);

  // Drift correction loop: keep audio close to server position
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !config.enableAudio) return;
    const interval = setInterval(() => {
      if (!nowPlaying?.track?.duration) return;
      const expected = getExpectedPositionSec();
      const current = audio.currentTime;
      const drift = current - expected;

      // Large drift: hard seek
      if (Math.abs(drift) > 0.75) {
        try { audio.currentTime = Math.max(0, expected); } catch {}
        audio.playbackRate = 1.0;
        return;
      }

      // Small drift: gently nudge playback rate to converge
      const base = 1.0;
      if (Math.abs(drift) > 0.12) {
        const correction = drift > 0 ? 0.98 : 1.02; // slow down if ahead, speed up if behind
        audio.playbackRate = correction;
      } else {
        audio.playbackRate = base;
      }

      // Fade-out near end
      if (nowPlaying?.track?.duration) {
        const remainingMs = nowPlaying.track.duration - expected * 1000;
        if (remainingMs <= fadeOutMs) {
          const ratio = Math.max(0, Math.min(1, remainingMs / fadeOutMs));
          try { audio.volume = ratio; } catch {}
        }
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [nowPlaying?.track?.id, config.enableAudio, serverSkewMs]);

  // Update progress bar from server timestamps (not audio currentTime)
  useEffect(() => {
    if (!nowPlaying?.track?.duration) {
      setProgress(0);
      return;
    }

    const updateProgress = () => {
      if (isPaused && typeof nowPlaying.progressMs === 'number') {
        const p = Math.max(0, Math.min(100, (nowPlaying.progressMs / nowPlaying.track!.duration!) * 100));
        setProgress(p);
        return;
      }
      const serverNow = Date.now() - serverSkewMs;
      const elapsed = serverNow - nowPlaying.startedAt;
      const percentage = Math.max(0, Math.min(100, (elapsed / nowPlaying.track!.duration!) * 100));
      setProgress(percentage);
    };

    updateProgress();
    const interval = setInterval(updateProgress, 200);
    return () => clearInterval(interval);
  }, [nowPlaying, serverSkewMs, isPaused]);

  if (!nowPlaying?.track) {
    return (
      <div className={`player-overlay ${config.theme} align-${config.align}`} 
           style={{ transform: `scale(${config.scale})` }}>
        <div className="loading">
          <div className="loading-spinner"></div>
          <span>Loading music...</span>
        </div>
      </div>
    );
  }

  const track = nowPlaying.track;
  const coverArt = track.picture || getCoverArt(track);

  return (
    <div 
      className={`player-overlay ${config.theme} align-${config.align} bg-${config.bg}`}
      style={{ 
        transform: `scale(${config.scale})`,
        '--accent-color': config.accentColor,
        '--text-color': config.textColor,
        fontFamily: config.fontFamily
      } as React.CSSProperties}
    >
      {config.debug && (
        <div style={{ position: 'fixed', bottom: 8, left: 8, zIndex: 9999, background: 'rgba(0,0,0,0.7)', color: '#fff', padding: 10, borderRadius: 6, fontSize: 11, maxWidth: 500, whiteSpace: 'pre-wrap' }}>
          <div><b>Audio Debug</b></div>
          <div>{JSON.stringify(debugInfo, null, 2)}</div>
        </div>
      )}
      {/* no click-to-enable overlay; OBS/browser should autoplay as before */}
      {/* Background Audio Visualizer */}
      {(audioRef.current && (config.visualization !== 'none')) && (
        <div className="background-visualizer">
          <AudioVisualizer
            audioElement={audioRef.current}
            type={config.visualization as any}
            accentColor={config.accentColor}
            normalize={false}
            startedAt={nowPlaying.startedAt}
            durationMs={nowPlaying.track?.duration || null}
            serverSkewMs={serverSkewMs}
            fadeInMs={600}
            fadeOutMs={1500}
          />
        </div>
      )}

      {/* Connection Status */}
      {!isConnected && (
        <div className="connection-status">
          <div className="reconnecting">Reconnecting...</div>
        </div>
      )}

      {/* Main Player Content */}
      <div className="player-content">
        {/* Album Art */}
        {config.showArt && (
          <div className="artwork">
            {coverArt ? (
              <img src={coverArt} alt={track.album} loading="lazy" />
            ) : (
              <div className="artwork-placeholder">
                <div className="music-icon">🎵</div>
              </div>
            )}
          </div>
        )}

        {/* Track Info */}
        <div className="track-info">
          <div className="title">{track.title}</div>
          <div className="artist">{track.artist}</div>
          
          {/* Game/Platform Info */}
          {(track.platform || track.game) && (
            <div className="game-info">
              {track.platform && <span className="platform">{track.platform}</span>}
              {track.game && <span className="game">{track.game}</span>}
            </div>
          )}

          {/* Requester Info */}
          {/* {nowPlaying.requestedBy?.name && (
            <div className="requester">
              Requested by {nowPlaying.requestedBy.name}
            </div>
          )} */}

          {/* Progress Bar */}
          {config.showProgress && (
            <div className="progress-container">
              <div className="progress-bar">
                <div 
                  className="progress-fill" 
                  style={{ width: `${progress}%` }}
                />
              </div>
              <div className="time-info">
                <span>{formatTime(progress * track.duration! / 100)}</span>
                <span>{formatTime(track.duration!)}</span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Voting Section */}
      {config.showVote && vote && (
        <VoteDisplay vote={vote} theme={config.theme} paused={isPaused} />
      )}

      {/* Vote Winner Announcement */}
      {/* {config.showVote && voteResult && (
        <div className="vote-winner-overlay">
          <div className="vote-winner-content">
            <div className="winner-header">
              <span className="winner-title">🏆 Winner!</span>
            </div>
            <div className="winner-info">
              {(voteResult.winnerPlatform || voteResult.winnerGameName) && (
                <div className="winner-game">
                  <span className="winner-name">{voteResult.winnerGameName}</span>
                </div>
              )}
              <div className="winner-votes">{voteResult.totalVotes || 0} vote{(voteResult.totalVotes || 0) === 1 ? '' : 's'} {(!voteResult.totalVotes || voteResult.totalVotes === 0) ? '(random)' : ''}</div>
            </div>
          </div>
        </div>
      )} */}
    </div>
  );
};

// Helper functions
function getCoverArt(track: any): string | null {
  if (track.picture) return track.picture;
  
  // Try to get game cover art
  if (track.platform && track.game) {
    // This would fetch from the new cover API we need to implement
    return `/api/cover?platform=${encodeURIComponent(track.platform)}&game=${encodeURIComponent(track.game)}`;
  }
  
  return null;
}

function formatTime(ms: number): string {
  if (!ms || ms <= 0) return '0:00';
  
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}
