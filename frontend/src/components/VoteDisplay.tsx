import React, { useState, useEffect } from 'react';
import { Vote } from '../types/api';

interface VoteDisplayProps {
  vote: Vote;
  theme: string;
  paused?: boolean;
}

export const VoteDisplay: React.FC<VoteDisplayProps> = ({ vote, theme, paused = false }) => {
  const [timeRemaining, setTimeRemaining] = useState(0);

  useEffect(() => {
    const updateTime = () => {
      if (paused) return; // freeze countdown while paused
      const remaining = Math.max(0, vote.endsAt - Date.now());
      setTimeRemaining(Math.ceil(remaining / 1000));
    };

    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, [vote.endsAt, paused]);

  if (vote.mode === 'game') {
    return (
      <div className="vote-section game-vote">
        <div className="vote-header">
          <span className="vote-title">🗳️ Vote for Next Game Soundtrack</span>
          <span className="vote-timer">{timeRemaining}s</span>
        </div>
        
        <div className="vote-candidates">
          {vote.candidates.map((candidate, index) => {
            const voteCount = vote.counts[candidate.gameKey!] || 0;
            const coverArt = candidate.picture || getCoverArt(candidate);
            
            return (
              <div key={candidate.gameKey} className="vote-card">
                <div className="vote-cover">
                  {coverArt ? (
                    <img src={coverArt} alt={`${candidate.platform} ${candidate.game}`} />
                  ) : (
                    <div className="cover-placeholder">
                      <span className="game-icon">🎮</span>
                    </div>
                  )}
                </div>
                
                <div className="vote-info">
                  <div className="vote-platform">{candidate.platform}</div>
                  <div className="vote-game">{candidate.game}</div>
                </div>
                
                <div className="vote-count">
                  <span className="count">{voteCount}</span>
                  <span className="vote-label">votes</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // Track voting (legacy support)
  return (
    <div className="vote-section track-vote">
      <div className="vote-header">
        <span className="vote-title">🗳️ Vote for Next Track</span>
        <span className="vote-timer">{timeRemaining}s</span>
      </div>
      
      <div className="vote-tracks">
        {vote.candidates.map((candidate) => {
          const voteCount = vote.counts[candidate.trackId!] || 0;
          const track = candidate.track;
          
          return (
            <div key={candidate.trackId} className="vote-track">
              <div className="track-info">
                <span className="track-title">{track?.title || 'Unknown'}</span>
                <span className="track-artist">{track?.artist || 'Unknown Artist'}</span>
              </div>
              <div className="vote-count">{voteCount}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

function getCoverArt(candidate: any): string | null {
  if (candidate.picture) return candidate.picture;
  
  // Try to get game cover art from API
  if (candidate.platform && candidate.game) {
    return `/api/cover?platform=${encodeURIComponent(candidate.platform)}&game=${encodeURIComponent(candidate.game)}`;
  }
  
  return null;
}
