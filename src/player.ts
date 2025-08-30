import { Track, QueueItem, NowPlaying, PlayerState, Requester, APIResponse } from './types';
import { MusicLibrary } from './library';
import logger from './utils/logger';

export class Player {
  private library: MusicLibrary;
  private broadcast: (event: any) => void;
  private queue: QueueItem[] = [];
  private history: Array<{
    trackId: string;
    startedAt: number;
    endedAt: number;
    requestedBy?: Requester;
    track?: Track | null;
  }> = [];
  private nowPlaying: NowPlaying | null = null;
  private autoRandom: boolean = true;
  private timer: NodeJS.Timeout | null = null;
  private serverAutoAdvance: boolean;
  private requestCooldownMs: number;
  private lastRequestAt: Map<string, number> = new Map();
  private paused: boolean = false;
  private pausedAt: number | null = null;

  constructor(library: MusicLibrary, broadcast: (event: any) => void = () => {}) {
    this.library = library;
    this.broadcast = broadcast;
    this.serverAutoAdvance = (process.env.SERVER_AUTO_ADVANCE || 'true').toLowerCase() !== 'false';
    this.requestCooldownMs = (Number(process.env.COOLDOWN_SECONDS || 0) || 0) * 1000;
  }

  getState(): PlayerState {
    return {
      queue: this.queue.map(item => {
        const track = this.library.getById(item.trackId);
        return track ? { ...item, track } : item;
      }).filter(item => item.track), // Filter out items with deleted tracks
      history: this.history.slice(-20).map(h => ({
        ...h,
        track: this.library.getById(h.trackId) || null,
      })),
      nowPlaying: this.getNowPlayingDetailed(),
    };
  }

  getNowPlayingDetailed(): NowPlaying | null {
    if (!this.nowPlaying) return null;
    
    const track = this.library.getById(this.nowPlaying.trackId);
    if (!track) return null;

    return {
      ...this.nowPlaying,
      track,
      progressMs: this.getProgressMs(),
    };
  }

  getProgressMs(): number {
    if (!this.nowPlaying) return 0;
    
    const nowTs = this.paused && this.pausedAt ? this.pausedAt : Date.now();
    const elapsed = nowTs - this.nowPlaying.startedAt;
    const track = this.library.getById(this.nowPlaying.trackId);
    const duration = track?.duration || 0;
    
    return Math.max(0, Math.min(duration || elapsed, elapsed));
  }

  addToQueue(
    trackId: string, 
    toFront: boolean = false, 
    requestedBy: Requester | null = null, 
    reqKey?: string
  ): APIResponse {
    const track = this.library.getById(trackId);
    if (!track) {
      logger.warn(`Attempt to queue non-existent track: ${trackId}`);
      return { ok: false, error: 'Track not found' };
    }

    // Check cooldown
    if (this.requestCooldownMs > 0 && (requestedBy?.id || requestedBy?.name || reqKey)) {
      const key = reqKey || requestedBy?.id || `name:${requestedBy?.name}`;
      const lastRequest = this.lastRequestAt.get(key) || 0;
      const now = Date.now();
      
      if (now - lastRequest < this.requestCooldownMs) {
        const retryInMs = this.requestCooldownMs - (now - lastRequest);
        logger.info(`Request blocked for ${key} due to cooldown: ${retryInMs}ms remaining`);
        return { ok: false, error: 'cooldown', retryInMs };
      }
      
      this.lastRequestAt.set(key, now);
    }

    const item: QueueItem = { 
      trackId, 
      requestedBy: requestedBy || null, 
      requestedAt: Date.now() 
    };

    if (toFront) {
      this.queue.unshift(item);
      logger.info(`Added ${track.title} to front of queue by ${requestedBy?.name || 'system'}`);
    } else {
      this.queue.push(item);
      logger.info(`Added ${track.title} to queue by ${requestedBy?.name || 'system'}`);
    }

    this.broadcast({ type: 'queue_update', queue: this.getState().queue });
    return { ok: true };
  }

  removeFromQueue(trackId: string): boolean {
    const beforeLength = this.queue.length;
    const trackToRemove = this.library.getById(trackId);
    
    this.queue = this.queue.filter(item => item.trackId !== trackId);
    const changed = this.queue.length !== beforeLength;
    
    if (changed) {
      logger.info(`Removed ${trackToRemove?.title || trackId} from queue`);
      this.broadcast({ type: 'queue_update', queue: this.getState().queue });
    }
    
    return changed;
  }

  clearQueue(): void {
    const queueSize = this.queue.length;
    this.queue = [];
    
    if (queueSize > 0) {
      logger.info(`Cleared queue of ${queueSize} items`);
      this.broadcast({ type: 'queue_update', queue: this.getState().queue });
    }
  }

  reorderQueue(fromIndex: number, toIndex: number): boolean {
    if (fromIndex < 0 || fromIndex >= this.queue.length || 
        toIndex < 0 || toIndex >= this.queue.length || 
        fromIndex === toIndex) {
      return false;
    }

    const [movedItem] = this.queue.splice(fromIndex, 1);
    this.queue.splice(toIndex, 0, movedItem);
    
    logger.info(`Reordered queue: moved item from position ${fromIndex} to ${toIndex}`);
    this.broadcast({ type: 'queue_update', queue: this.getState().queue });
    return true;
  }

  play(trackId: string): NowPlaying | null {
    const track = this.library.getById(trackId);
    if (!track) {
      logger.error(`Cannot play non-existent track: ${trackId}`);
      return null;
    }

    this.nowPlaying = { 
      trackId, 
      startedAt: Date.now() 
    };
    this.paused = false;
    this.pausedAt = null;

    logger.info(`Now playing: ${track.title} by ${track.artist}`);
    this.broadcast({ type: 'now_playing', nowPlaying: this.getNowPlayingDetailed() });
    this.scheduleAutoAdvance();
    
    return this.nowPlaying;
  }

  next(expectedTrackId?: string): NowPlaying | null {
    // Prevent double-advance by checking expected track
    if (expectedTrackId && this.nowPlaying && this.nowPlaying.trackId !== expectedTrackId) {
      logger.debug(`Next request ignored - track mismatch (expected: ${expectedTrackId}, current: ${this.nowPlaying.trackId})`);
      return this.getNowPlayingDetailed();
    }

    let nextItem = this.queue.shift();
    let nextId = nextItem?.trackId;

    // Auto-random selection if queue is empty
    if (!nextId && this.autoRandom) {
      const allTracks = this.library.list();
      if (allTracks.length > 0) {
        const randomTrack = allTracks[Math.floor(Math.random() * allTracks.length)];
        nextId = randomTrack.id;
        logger.info(`Auto-selected random track: ${randomTrack.title}`);
      }
    }

    if (!nextId) {
      logger.warn('No next track available');
      return null;
    }

    // Add current track to history
    if (this.nowPlaying) {
      this.history.push({ 
        ...this.nowPlaying, 
        endedAt: Date.now() 
      });
      
      // Keep history size reasonable
      if (this.history.length > 100) {
        this.history = this.history.slice(-50);
      }
    }

    const result = this.play(nextId);
    
    // Carry forward attribution if available
    if (nextItem?.requestedBy && this.nowPlaying) {
      this.nowPlaying.requestedBy = nextItem.requestedBy;
    }

    return result;
  }

  skip(): NowPlaying | null {
    logger.info('Skipping current track');
    const result = this.next();
    this.broadcast({ type: 'queue_update', queue: this.getState().queue });
    return result;
  }

  setAutoRandom(enabled: boolean): void {
    this.autoRandom = enabled;
    logger.info(`Auto-random ${enabled ? 'enabled' : 'disabled'}`);
  }

  isPausedState(): boolean {
    return this.paused;
  }

  pause(): void {
    if (!this.nowPlaying || this.paused) return;
    this.paused = true;
    this.pausedAt = Date.now();
    this.clearTimer();
    this.broadcast({ type: 'playback_status', isPaused: true });
  }

  resume(): void {
    if (!this.nowPlaying || !this.paused) return;
    const now = Date.now();
    if (this.pausedAt) {
      // Shift the start time forward by the paused duration
      const pausedDuration = now - this.pausedAt;
      this.nowPlaying.startedAt += pausedDuration;
    }
    this.paused = false;
    this.pausedAt = null;
    this.broadcast({ type: 'playback_status', isPaused: false, nowPlaying: this.getNowPlayingDetailed() });
    this.scheduleAutoAdvance();
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleAutoAdvance(): void {
    this.clearTimer();
    
    if (!this.serverAutoAdvance) return;
    if (this.paused) return;

    const detail = this.getNowPlayingDetailed();
    const fallback = Math.max(60000, Number(process.env.DEFAULT_TRACK_DURATION_MS || 180000));
    const duration = (detail?.track?.duration && detail.track.duration > 0) ? detail.track.duration : fallback;
    
    if (!duration || duration <= 0) return;

    const elapsed = Date.now() - (detail?.startedAt || Date.now());
    const remaining = Math.max(0, duration - elapsed);
    
    logger.debug(`Scheduling auto-advance in ${remaining}ms`);
    
    this.timer = setTimeout(() => {
      const currentTrackId = this.nowPlaying?.trackId;
      logger.debug('Auto-advancing to next track');
      this.next(currentTrackId);
      this.broadcast({ type: 'queue_update', queue: this.getState().queue });
    }, remaining + 50); // Small buffer to ensure audio has finished
  }

  destroy(): void {
    this.clearTimer();
    logger.info('Player destroyed');
  }
}
