export interface Track {
  id: string;
  path: string;
  fileName: string;
  title: string;
  artist: string;
  album: string;
  duration: number | null;
  bitrate: number | null;
  sampleRate: number | null;
  codec: string | null;
  picture: string | null;
  genre?: string;
  year?: number;
  platform?: string;
  game?: string;
}

export interface NowPlaying {
  trackId: string;
  startedAt: number;
  requestedBy?: {
    id?: string;
    name?: string;
  };
  track?: Track;
  progressMs?: number;
}

export interface VoteCandidate {
  gameKey?: string;
  trackId?: string;
  platform?: string;
  game?: string;
  picture?: string | null;
  count?: number;
  track?: Track;
}

export interface Vote {
  mode: 'track' | 'game';
  candidates: VoteCandidate[];
  counts: Record<string, number>;
  endsAt: number;
}

export interface WebSocketMessage {
  type: 'hello' | 'now_playing' | 'queue_update' | 'library_event' | 'vote_started' | 'vote_updated' | 'vote_ended' | 'playback_status';
  state?: {
    nowPlaying: NowPlaying | null;
    queue: any[];
  };
  nowPlaying?: NowPlaying;
  vote?: Vote;
  serverNow?: number;
  isPaused?: boolean;
}

export interface OverlayConfig {
  theme: 'minimal' | 'neon' | 'retro' | 'gaming';
  showArt: boolean;
  showVote: boolean;
  showProgress: boolean;
  align: 'left' | 'center' | 'right';
  scale: number;
  enableAudio: boolean;
  visualization: 'none' | 'spectrum' | 'waveform';
  normalize: boolean;
  bg: 'transparent' | 'dark';
  accentColor?: string;
  textColor?: string;
  fontFamily?: string;
  debug?: boolean;
}
