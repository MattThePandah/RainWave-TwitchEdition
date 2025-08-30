export interface Track {
  id: string;
  path: string;
  fileName: string;
  title: string;
  artist: string;
  album: string;
  duration: number | null; // milliseconds
  bitrate: number | null;
  sampleRate: number | null;
  codec: string | null;
  picture: string | null; // data URL
  genre?: string;
  year?: number;
  platform?: string; // e.g., PS1, PS2, PSP (derived from path)
  game?: string; // e.g., Hercules, Kim Possible (derived from path)
}

export interface QueueItem {
  trackId: string;
  requestedBy: Requester | null;
  requestedAt: number;
  track?: Track;
}

export interface Requester {
  id?: string;
  name?: string;
}

export interface NowPlaying {
  trackId: string;
  startedAt: number;
  requestedBy?: Requester;
  track?: Track;
  progressMs?: number;
}

export interface PlayerState {
  queue: QueueItem[];
  history: Array<{
    trackId: string;
    startedAt: number;
    endedAt: number;
    requestedBy?: Requester;
    track?: Track | null;
  }>;
  nowPlaying: NowPlaying | null;
}

export interface LibraryEvent {
  type: 'scan' | 'add' | 'update' | 'remove';
  id?: string;
  added?: string[];
}

export interface WebSocketMessage {
  type: 'hello' | 'now_playing' | 'queue_update' | 'library_event' | 'vote_started' | 'vote_updated' | 'vote_ended' | 'playback_status';
  state?: PlayerState;
  nowPlaying?: NowPlaying;
  queue?: QueueItem[];
  event?: LibraryEvent;
  vote?: Vote;
  serverNow?: number; // server-side Date.now() when message is sent
  isPaused?: boolean;
}

export interface VoteCandidateTrack { trackId: string; track?: Track }
export interface VoteCandidateGame {
  gameKey: string; // `${platform}/${game}`
  platform: string;
  game: string;
  picture?: string | null;
  count?: number; // number of tracks in game
}

export interface Vote {
  mode: 'track' | 'game';
  candidates: Array<VoteCandidateTrack | VoteCandidateGame>;
  counts: Record<string, number>; // keyed by trackId (track mode) or gameKey (game mode)
  endsAt: number;
}

export interface VoteResult {
  winnerId?: string;
  winnerTrack?: Track;
  totalVotes: number;
  results: Record<string, number>;
  // For game-mode votes, include the winning game details even when 0 votes (random)
  winnerGameKey?: string; // `${platform}/${game}`
  winnerPlatform?: string;
  winnerGameName?: string;
}

export interface GameGroup {
  key: string; // `${platform}/${name}`
  platform: string;
  name: string;
  count: number;
  picture?: string | null;
}

export interface APIResponse<T = any> {
  ok: boolean;
  data?: T;
  error?: string;
  retryInMs?: number;
}

export interface SearchOptions {
  limit?: number;
  query?: string;
  genre?: string;
  artist?: string;
  album?: string;
}

export interface StreamerBotCommand {
  action:
    | 'skip'
    | 'next'
    | 'now'
    | 'queue'
    | 'clear'
    | 'remove'
    | 'reorder'
    | 'autodj'
    | 'search'
    | 'enqueue'
    | 'enqueueFront'
    | 'enqueueByQuery'
    | 'enqueueByQueryFront'
    | 'vote'
    | 'startVote'
    | 'startGameVote'
    | 'stopVote'
    | 'voteStatus'
    | 'rescan';
  arg?: string;
  userId?: string;
  userName?: string;
  q?: string;
  candidates?: string[];
  durationMs?: number;
  mode?: 'track' | 'game';
  priority?: 'low' | 'high';
  toFront?: boolean;
  fromIndex?: number;
  toIndex?: number;
  enabled?: boolean; // for autodj
}
