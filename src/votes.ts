import { v4 as uuidv4 } from 'uuid';
import { Track, Vote, VoteResult } from './types';
import { MusicLibrary } from './library';
import logger from './utils/logger';

interface ActiveVote {
  id: string;
  kind: 'track' | 'game';
  // For track mode, ids are track IDs; for game mode, ids are game keys `${platform}/${game}`
  candidates: Array<{ id: string }>;
  votes: Map<string, string>;
  startedAt: number;
  endsAt: number;
}

interface VoteOptions {
  candidates?: string[];
  durationMs?: number;
  kind?: 'track' | 'game';
}

interface VoteCastOptions {
  userKey: string;
  trackId: string; // or gameKey when kind==='game'
}

export class VoteManager {
  private library: MusicLibrary;
  private onBroadcast: (event: any) => void;
  private active: ActiveVote | null = null;
  private timer: NodeJS.Timeout | null = null;
  private paused: boolean = false;
  private pausedAt: number | null = null;

  constructor(library: MusicLibrary, onBroadcast: (event: any) => void = () => {}) {
    this.library = library;
    this.onBroadcast = onBroadcast;
  }

  getStatus(): Vote | null {
    if (!this.active) return null;
    
    const counts = this.tally();
    if (this.active.kind === 'track') {
      return {
        mode: 'track',
        candidates: this.active.candidates.map(c => ({
          trackId: c.id,
          track: this.library.getById(c.id) || undefined
        })),
        counts,
        endsAt: this.active.endsAt
      };
    } else {
      return {
        mode: 'game',
        candidates: this.active.candidates.map(c => {
          const gg = this.library.resolveGameKey(c.id);
          return gg ? {
            gameKey: gg.key,
            platform: gg.platform,
            game: gg.name,
            picture: gg.picture || this.library.getGamePicture(gg.key) || null,
            count: gg.count
          } : { gameKey: c.id, platform: c.id.split('/')[0] || '', game: c.id.split('/').slice(1).join('/') };
        }),
        counts,
        endsAt: this.active.endsAt
      };
    }
  }

  start(options: VoteOptions): Vote | null {
    const { candidates = [], durationMs = 60000, kind = 'track' } = options;
    
    if (this.active) {
      logger.info('Stopping existing vote to start new one');
      this.stop(true);
    }

    const uniqueCandidates = Array.from(new Set(candidates)).slice(0, 10);
    if (!uniqueCandidates.length) {
      logger.warn('Cannot start vote with no candidates');
      return null;
    }

    let validCandidates: string[] = [];
    if (kind === 'track') {
      // Validate tracks
      validCandidates = uniqueCandidates.filter(id => this.library.getById(id));
      if (validCandidates.length === 0) {
        logger.warn('Cannot start vote - no valid tracks found');
        return null;
      }
    } else {
      // Validate games by ensuring at least one track exists for each
      validCandidates = uniqueCandidates.filter(key => !!this.library.getRandomTrackFromGame(key));
      if (validCandidates.length === 0) {
        logger.warn('Cannot start vote - no valid games found');
        return null;
      }
    }

    this.active = {
      id: uuidv4(),
      kind,
      candidates: validCandidates.map(id => ({ id })),
      votes: new Map(),
      startedAt: Date.now(),
      endsAt: Date.now() + Math.max(5000, durationMs) // Minimum 5 seconds
    };

    this.scheduleEnd();
    
    const status = this.getStatus();
    logger.info(`Started vote with ${validCandidates.length} candidates for ${durationMs}ms`);
    this.broadcast({ type: 'vote_started', vote: status });
    
    return status;
  }

  vote(options: VoteCastOptions): { ok: boolean; error?: string; vote?: Vote } {
    const { userKey, trackId } = options;

    if (!this.active) {
      return { ok: false, error: 'No active vote' };
    }

    const isValidCandidate = this.active.candidates.some(c => c.id === trackId);
    if (!isValidCandidate) {
      return { ok: false, error: 'Invalid candidate' };
    }

    if (!userKey) {
      return { ok: false, error: 'User key required' };
    }

    // Check if vote is still active
    if (Date.now() > this.active.endsAt) {
      logger.warn('Vote attempt after vote ended');
      return { ok: false, error: 'Vote has ended' };
    }

    const previousVote = this.active.votes.get(userKey);
    this.active.votes.set(userKey, trackId);
    
    if (this.active.kind === 'track') {
      const track = this.library.getById(trackId);
      if (previousVote && previousVote !== trackId) {
        logger.info(`User ${userKey} changed vote from ${previousVote} to ${trackId} (${track?.title})`);
      } else {
        logger.info(`User ${userKey} voted for ${trackId} (${track?.title})`);
      }
    } else {
      const gg = this.library.resolveGameKey(trackId);
      const label = gg ? `${gg.platform}/${gg.name}` : trackId;
      if (previousVote && previousVote !== trackId) {
        logger.info(`User ${userKey} changed vote from ${previousVote} to ${label}`);
      } else {
        logger.info(`User ${userKey} voted for ${label}`);
      }
    }

    const status = this.getStatus();
    this.broadcast({ type: 'vote_updated', vote: status });
    
    return { ok: true, vote: status || undefined };
  }

  stop(silent: boolean = false): VoteResult | null {
    const result = this.finalize();
    
    if (!silent && result) {
      logger.info(`Vote ended. Winner: ${result.winnerId || 'none'}`);
      this.broadcast({ type: 'vote_ended', result });
    }
    
    return result;
  }

  private scheduleEnd(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (!this.active) return;
    if (this.paused) return; // do not schedule while paused

    const remaining = Math.max(0, this.active.endsAt - Date.now());
    this.timer = setTimeout(() => {
      logger.info('Vote time expired');
      this.stop(false);
    }, remaining + 10);
  }

  private tally(): Record<string, number> {
    if (!this.active) return {};

    const counts: Record<string, number> = {};
    
    // Initialize counts for all candidates
    for (const candidate of this.active.candidates) {
      counts[candidate.id] = 0;
    }

    // Count votes
    for (const [, id] of this.active.votes) {
      if (counts[id] !== undefined) {
        counts[id]++;
      }
    }

    return counts;
  }

  private finalize(): VoteResult | null {
    if (!this.active) return null;

    const status = this.getStatus();
    if (!status) return null;

    const counts = status.counts;
    const entries = Object.entries(counts);
    let winnerId: string | undefined;
    let winnerGameKey: string | undefined; // preserve when kind==='game'

    if (entries.length > 0) {
      // Sort by vote count (highest first)
      entries.sort((a, b) => b[1] - a[1]);
      const topVoteCount = entries[0][1];
      
      // Handle ties by random selection
      const winners = entries
        .filter(([, count]) => count === topVoteCount)
        .map(([id]) => id);
      
      if (winners.length > 0) {
        winnerId = winners[Math.floor(Math.random() * winners.length)];
      }
    }

    // If this is a game vote, translate winnerId (gameKey) into a random track from that game
    if (winnerId && this.active.kind === 'game') {
      winnerGameKey = winnerId; // save the chosen game key (even if random on tie/zero)
      const randomTrackId = this.library.getRandomTrackFromGame(winnerId);
      if (randomTrackId) {
        winnerId = randomTrackId;
      } else {
        logger.warn(`Winner game had no tracks: ${winnerId}`);
        winnerId = undefined;
      }
    }

    const result: VoteResult = {
      winnerId,
      winnerTrack: winnerId ? this.library.getById(winnerId) || undefined : undefined,
      totalVotes: this.active.votes.size,
      results: counts
    };

    if (winnerGameKey) {
      const gg = this.library.resolveGameKey(winnerGameKey);
      if (gg) {
        result.winnerGameKey = gg.key;
        result.winnerPlatform = gg.platform;
        result.winnerGameName = gg.name;
      } else {
        // Fallback parsing
        result.winnerGameKey = winnerGameKey;
        result.winnerPlatform = winnerGameKey.split('/')[0] || '';
        result.winnerGameName = winnerGameKey.split('/').slice(1).join('/') || winnerGameKey;
      }
    }

    // Clean up
    this.active = null;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    return result;
  }

  private broadcast(event: any): void {
    try {
      this.onBroadcast(event);
    } catch (error) {
      logger.error('Failed to broadcast vote event:', error);
    }
  }

  destroy(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    
    if (this.active) {
      this.stop(true);
    }
    
    logger.info('Vote manager destroyed');
  }

  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.pausedAt = Date.now();
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    // Broadcast updated status so clients update countdown
    const status = this.getStatus();
    if (status) this.broadcast({ type: 'vote_updated', vote: status });
  }

  resume(): void {
    if (!this.paused) return;
    const wasPausedAt = this.pausedAt;
    this.paused = false;
    this.pausedAt = null;
    if (this.active && wasPausedAt) {
      const delta = Date.now() - wasPausedAt;
      this.active.endsAt += delta; // push out end time by paused duration
    }
    this.scheduleEnd();
    const status = this.getStatus();
    if (status) this.broadcast({ type: 'vote_updated', vote: status });
  }
}
