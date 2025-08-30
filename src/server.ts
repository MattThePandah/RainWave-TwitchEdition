import dotenv from 'dotenv';
import path from 'path';
import express, { Request, Response, NextFunction } from 'express';
import http from 'http';
import cors from 'cors';
import { WebSocketServer, WebSocket } from 'ws';
import fs from 'fs';

import { MusicLibrary } from './library';
import { Player } from './player';
import { VoteManager } from './votes';
import { WebSocketMessage, StreamerBotCommand, NowPlaying } from './types';
import logger from './utils/logger';
import { getEnvClean, mask } from './utils/env';
import { ensureGameCover } from './covers';

// Robust .env loading: try CWD, then project root relative to compiled dist
try {
  const envCandidates = [
    path.join(process.cwd(), '.env'),
    path.join(__dirname, '..', '.env')
  ];
  for (const p of envCandidates) {
    if (fs.existsSync(p)) {
      dotenv.config({ path: p });
      break;
    }
  }
} catch {}

// Environment configuration
const PORT = Number(process.env.PORT || 5173);
const MUSIC_DIR = process.env.MUSIC_DIR || path.join(process.cwd(), 'music');
const ALLOW_ORIGIN = process.env.ALLOW_ORIGIN || '*';

// Ensure logs directory exists
const logsDir = path.join(process.cwd(), 'logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

// Express app setup
const app = express();

// CORS configuration
const corsOptions = {
  origin: ALLOW_ORIGIN === '*' ? true : ALLOW_ORIGIN.split(','),
  credentials: true
};
app.use(cors(corsOptions));

// Middleware
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

// Request logging middleware
app.use((req: Request, res: Response, next: NextFunction) => {
  logger.debug(`${req.method} ${req.path}`, { 
    query: req.query, 
    ip: req.ip,
    userAgent: req.get('User-Agent')
  });
  next();
});

// Static files
app.use('/', express.static(path.join(process.cwd(), 'public')));

// Serve React overlay
app.get('/overlays/player-react.html', (_req: Request, res: Response) => {
  res.sendFile(path.join(process.cwd(), 'public/overlays/player.html'));
});

// HTTP server and WebSocket setup
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const clients = new Set<WebSocket>();

// Core services initialization
let library: MusicLibrary;
let player: Player;
let votes: VoteManager;

// WebSocket broadcast function
function broadcast(message: WebSocketMessage): void {
  const withTimestamp = { ...message, serverNow: Date.now() } as WebSocketMessage;
  const data = JSON.stringify(withTimestamp);
  let activeClients = 0;
  
  for (const ws of clients) {
    try {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(data);
        activeClients++;
      }
    } catch (error) {
      logger.error('Failed to send WebSocket message:', error);
      clients.delete(ws);
    }
  }
  
  logger.debug(`Broadcast message to ${activeClients} clients:`, { type: message.type });
}

// WebSocket connection handler
wss.on('connection', (ws: WebSocket, req) => {
  clients.add(ws);
  logger.info(`WebSocket client connected. Total clients: ${clients.size}`);

  // Send initial state
  const initialMessage: WebSocketMessage = {
    type: 'hello',
    state: player.getState(),
    vote: votes.getStatus() || undefined,
    serverNow: Date.now(),
    isPaused: (player as any).isPausedState ? (player as any).isPausedState() : false
  };
  
  try {
    ws.send(JSON.stringify(initialMessage));
  } catch (error) {
    logger.error('Failed to send initial state:', error);
  }

  ws.on('close', () => {
    clients.delete(ws);
    logger.info(`WebSocket client disconnected. Total clients: ${clients.size}`);
  });

  ws.on('error', (error) => {
    logger.error('WebSocket error:', error);
    clients.delete(ws);
  });
});

// Error handling middleware
const asyncHandler = (fn: Function) => (req: Request, res: Response, next: NextFunction) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

// API Routes

// Health check
app.get('/api/health', (_req: Request, res: Response) => {
  const stats = library.getStats();
  res.json({ 
    ok: true, 
    uptime: process.uptime(),
    stats,
    version: '2.0.0'
  });
});

// Library endpoints
app.get('/api/library', (_req: Request, res: Response) => {
  const tracks = library.list();
  logger.debug(`Library request: returning ${tracks.length} tracks`);
  res.json({ tracks });
});

// Get a single track by ID
app.get('/api/library/track/:id', (req: Request, res: Response) => {
  const t = library.getById(req.params.id);
  if (!t) return res.status(404).json({ error: 'Track not found' });
  res.json({ track: t });
});

app.get('/api/search', (req: Request, res: Response) => {
  const { q = '', genre, artist, album, limit } = req.query;
  const tracks = library.search({
    query: q.toString(),
    genre: genre?.toString(),
    artist: artist?.toString(),
    album: album?.toString(),
    limit: limit ? Number(limit) : undefined
  });
  
  logger.debug(`Search request: "${q}" returned ${tracks.length} tracks`);
  res.json({ tracks, count: tracks.length });
});

// Enhanced library management endpoints
app.get('/api/library/stats', (_req: Request, res: Response) => {
  const stats = library.getStats();
  const duplicates = library.findDuplicates();
  
  res.json({
    ...stats,
    duplicateGroups: duplicates.length,
    duplicateTracks: duplicates.reduce((acc, group) => acc + group.tracks.length, 0)
  });
});

app.get('/api/library/duplicates', (_req: Request, res: Response) => {
  const duplicates = library.findDuplicates();
  res.json({ duplicates: duplicates.slice(0, 50) }); // Limit to prevent large responses
});

app.get('/api/library/similar/:trackId', (req: Request, res: Response) => {
  const { trackId } = req.params;
  const limit = Math.min(Number(req.query.limit || 10), 20);
  
  const similar = library.findSimilar(trackId, limit);
  res.json({ 
    trackId,
    similar,
    count: similar.length 
  });
});

app.get('/api/library/genres', (_req: Request, res: Response) => {
  const stats = library.getStats();
  res.json({ genres: stats.genres });
});

app.get('/api/library/artists', (_req: Request, res: Response) => {
  const stats = library.getStats();
  res.json({ artists: stats.artists.slice(0, 100) }); // Limit for performance
});

// Manual rescan endpoint
app.post('/api/library/rescan', asyncHandler(async (_req: Request, res: Response) => {
  const result = await library.rescan();
  res.json({ ok: true, ...result });
}));

// Player state endpoints
app.get('/api/now', (_req: Request, res: Response) => {
  const nowPlaying = player.getNowPlayingDetailed();
  res.json({ nowPlaying });
});

app.get('/api/queue', (_req: Request, res: Response) => {
  const state = player.getState();
  res.json({ queue: state.queue });
});

// Enhanced queue management
app.post('/api/queue', asyncHandler(async (req: Request, res: Response) => {
  const { trackId, toFront, requestedBy } = req.body || {};
  
  if (!trackId) {
    return res.status(400).json({ error: 'trackId is required' });
  }

  const track = library.getById(trackId);
  if (!track) {
    return res.status(404).json({ error: 'Track not found' });
  }

  const key = requestedBy?.id || (requestedBy?.name ? `name:${requestedBy.name}` : undefined);
  const result = player.addToQueue(trackId, !!toFront, requestedBy || null, key);
  
  if (result.ok) {
    return res.json({ 
      ok: true, 
      queue: player.getState().queue,
      track: track,
      message: `Added "${track.title}" by ${track.artist} to queue`
    });
  }
  
  if (result.error === 'cooldown') {
    return res.status(429).json({
      ...result,
      message: `Please wait ${Math.ceil((result.retryInMs || 0) / 1000)} seconds before requesting another song`
    });
  }
  
  return res.status(400).json({ error: result.error || 'Invalid request' });
}));

app.delete('/api/queue/:id', (req: Request, res: Response) => {
  const success = player.removeFromQueue(req.params.id);
  
  if (!success) {
    return res.status(404).json({ error: 'Track not found in queue' });
  }
  
  res.json({ ok: true, queue: player.getState().queue });
});

app.post('/api/queue/reorder', (req: Request, res: Response) => {
  const { fromIndex, toIndex } = req.body;
  
  if (typeof fromIndex !== 'number' || typeof toIndex !== 'number') {
    return res.status(400).json({ error: 'fromIndex and toIndex must be numbers' });
  }
  
  const success = player.reorderQueue(fromIndex, toIndex);
  
  if (!success) {
    return res.status(400).json({ error: 'Invalid reorder operation' });
  }
  
  res.json({ ok: true, queue: player.getState().queue });
});

app.delete('/api/queue', (_req: Request, res: Response) => {
  player.clearQueue();
  res.json({ ok: true, queue: [] });
});

// Playback controls
app.post('/api/controls/next', (req: Request, res: Response) => {
  const expected = req.body?.expected || null;
  const nowPlaying = player.next(expected);
  
  if (!nowPlaying) {
    return res.status(404).json({ error: 'No tracks available' });
  }
  
  res.json({ nowPlaying: player.getNowPlayingDetailed() });
});

app.post('/api/controls/skip', (_req: Request, res: Response) => {
  const nowPlaying = player.skip();
  
  if (!nowPlaying) {
    return res.status(404).json({ error: 'No tracks available' });
  }
  
  res.json({ nowPlaying: player.getNowPlayingDetailed() });
});

// Pause/resume controls
app.post('/api/controls/pause', (_req: Request, res: Response) => {
  try {
    player.pause();
    try { (votes as any).pause && (votes as any).pause(); } catch {}
    return res.json({ ok: true, paused: true, nowPlaying: player.getNowPlayingDetailed() });
  } catch (e) {
    logger.error('Pause failed:', e);
    return res.status(500).json({ ok: false, error: 'pause_failed' });
  }
});

app.post('/api/controls/resume', (_req: Request, res: Response) => {
  try {
    player.resume();
    try { (votes as any).resume && (votes as any).resume(); } catch {}
    return res.json({ ok: true, paused: false, nowPlaying: player.getNowPlayingDetailed() });
  } catch (e) {
    logger.error('Resume failed:', e);
    return res.status(500).json({ ok: false, error: 'resume_failed' });
  }
});

// Media serving
app.get('/media/:id', (req: Request, res: Response) => {
  const track = library.getById(req.params.id);
  
  if (!track) {
    return res.status(404).json({ error: 'Track not found' });
  }

  // Check if file still exists
  if (!fs.existsSync(track.path)) {
    logger.error(`Media file not found: ${track.path}`);
    return res.status(404).json({ error: 'Media file not found' });
  }

  logger.debug(`Serving media: ${track.title} (${track.path})`);
  res.sendFile(track.path);
});

// Enhanced Streamer.bot specific endpoints
app.get('/api/streamerbot/status', (_req: Request, res: Response) => {
  const nowPlaying = player.getNowPlayingDetailed();
  const state = player.getState();
  const libraryStats = library.getStats();
  
  res.json({
    ok: true,
    server: {
      version: '2.0.0',
      uptime: process.uptime()
    },
    nowPlaying: nowPlaying ? {
      id: nowPlaying.trackId,
      title: nowPlaying.track?.title,
      artist: nowPlaying.track?.artist,
      album: nowPlaying.track?.album,
      duration: nowPlaying.track?.duration,
      progress: nowPlaying.progressMs,
      requestedBy: nowPlaying.requestedBy?.name || 'Auto-DJ'
    } : null,
    queue: {
      length: state.queue.length,
      next: state.queue[0] ? {
        id: state.queue[0].trackId,
        title: state.queue[0].track?.title,
        artist: state.queue[0].track?.artist,
        requestedBy: state.queue[0].requestedBy?.name || 'Anonymous'
      } : null
    },
    library: {
      totalTracks: libraryStats.totalTracks,
      totalDuration: libraryStats.totalDuration
    }
  });
});

// Streamer.bot controls: now/skip/next/clear/reorder/remove
app.get('/api/streamerbot/now', (_req: Request, res: Response) => {
  const now = player.getNowPlayingDetailed();
  if (!now) return res.json({ ok: true, nowPlaying: null });
  return res.json({
    ok: true,
    nowPlaying: {
      id: now.trackId,
      title: now.track?.title,
      artist: now.track?.artist,
      album: now.track?.album,
      duration: now.track?.duration,
      progress: now.progressMs,
      requestedBy: now.requestedBy?.name || 'Auto-DJ'
    }
  });
});

app.post('/api/streamerbot/skip', (_req: Request, res: Response) => {
  const np = player.skip();
  if (!np) return res.status(404).json({ ok: false, error: 'No tracks available' });
  return res.json({ ok: true, nowPlaying: player.getNowPlayingDetailed() });
});

app.post('/api/streamerbot/next', (req: Request, res: Response) => {
  const expected = req.body?.expected || null;
  const np = player.next(expected);
  if (!np) return res.status(404).json({ ok: false, error: 'No tracks available' });
  return res.json({ ok: true, nowPlaying: player.getNowPlayingDetailed() });
});

app.post('/api/streamerbot/clear', (_req: Request, res: Response) => {
  player.clearQueue();
  return res.json({ ok: true, queue: [] });
});

app.delete('/api/streamerbot/queue/:id', (req: Request, res: Response) => {
  const removed = player.removeFromQueue(req.params.id);
  if (!removed) return res.status(404).json({ ok: false, error: 'Track not found in queue' });
  return res.json({ ok: true, queue: player.getState().queue });
});

app.post('/api/streamerbot/queue/reorder', (req: Request, res: Response) => {
  const { fromIndex, toIndex } = req.body || {};
  if (typeof fromIndex !== 'number' || typeof toIndex !== 'number') {
    return res.status(400).json({ ok: false, error: 'fromIndex and toIndex must be numbers' });
  }
  const success = player.reorderQueue(fromIndex, toIndex);
  if (!success) return res.status(400).json({ ok: false, error: 'Invalid reorder operation' });
  return res.json({ ok: true, queue: player.getState().queue });
});

app.post('/api/streamerbot/queue', (req: Request, res: Response) => {
  const { query, userId, userName, priority } = req.body || {};
  
  if (!query) {
    return res.status(400).json({ 
      ok: false, 
      error: 'Query parameter required',
      message: 'Please specify a search query' 
    });
  }

  // Search for the track
  const results = library.search(query.toString(), 1);
  if (results.length === 0) {
    return res.status(404).json({ 
      ok: false, 
      error: 'No tracks found',
      message: `No tracks found matching "${query}"`
    });
  }

  const track = results[0];
  const requester = userId || userName ? { id: userId, name: userName } : null;
  const key = userId || (userName ? `name:${userName}` : undefined);
  
  const result = player.addToQueue(track.id, priority === 'high', requester, key);
  
  if (result.ok) {
    return res.json({
      ok: true,
      message: `✅ Added "${track.title}" by ${track.artist} to queue`,
      track: {
        id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album,
        duration: track.duration
      },
      queuePosition: priority === 'high' ? 1 : player.getState().queue.length
    });
  }

  if (result.error === 'cooldown') {
    return res.status(429).json({
      ok: false,
      error: 'cooldown',
      message: `⏰ Please wait ${Math.ceil((result.retryInMs || 0) / 1000)} seconds before requesting another song`,
      retryInSeconds: Math.ceil((result.retryInMs || 0) / 1000)
    });
  }

  return res.status(400).json({
    ok: false,
    error: result.error,
    message: 'Failed to add track to queue'
  });
});

app.get('/api/streamerbot/search/:query', (req: Request, res: Response) => {
  const { query } = req.params;
  const limit = Math.min(Number(req.query.limit || 10), 20);
  
  const results = library.search(query, limit);
  
  res.json({
    ok: true,
    query,
    count: results.length,
    tracks: results.map(track => ({
      id: track.id,
      title: track.title,
      artist: track.artist,
      album: track.album,
      duration: track.duration,
      genre: track.genre
    }))
  });
});

app.post('/api/streamerbot/vote', (req: Request, res: Response) => {
  const { query, duration = 60, userId, userName } = req.body || {};
  
  let candidates: string[] = [];
  
  if (query) {
    const results = library.search(query.toString(), 5);
    candidates = results.map(t => t.id);
  } else {
    // Random selection
    const allTracks = library.list();
    candidates = allTracks
      .sort(() => Math.random() - 0.5)
      .slice(0, 5)
      .map(t => t.id);
  }

  if (candidates.length === 0) {
    return res.status(400).json({
      ok: false,
      error: 'No candidates found',
      message: query ? `No tracks found matching "${query}"` : 'No tracks available for voting'
    });
  }

  const vote = votes.start({ 
    candidates, 
    durationMs: Math.max(15, Math.min(300, duration)) * 1000 
  });

  if (!vote) {
    return res.status(500).json({
      ok: false,
      error: 'Failed to start vote',
      message: 'Could not start voting session'
    });
  }

  res.json({
    ok: true,
    message: `🗳️ Vote started! Choose from ${vote.candidates.length} tracks`,
    vote: {
      candidates: (vote as any).candidates.map((c: any) => ({
        id: c.trackId,
        title: c.track?.title,
        artist: c.track?.artist
      })),
      duration: duration,
      endsAt: vote.endsAt
    }
  });
});

// Streamer.bot integration hooks
app.post('/hooks/command', async (req: Request, res: Response) => {
  const command: StreamerBotCommand = req.body || {};
  const { action, arg, userId, userName, q } = command;

  logger.info(`Streamer.bot command: ${action}`, { arg, userId, userName, q });

  switch (action) {
    case 'skip': {
      player.skip();
      return res.json({ ok: true, message: 'Track skipped' });
    }

    case 'search': {
      const tracks = library.search(q || arg || '');
      return res.json({ 
        tracks: tracks.slice(0, 10),
        count: tracks.length
      });
    }

    case 'now': {
      const now = player.getNowPlayingDetailed();
      return res.json({ ok: true, nowPlaying: now ? {
        id: now.trackId,
        title: now.track?.title,
        artist: now.track?.artist,
        progress: now.progressMs,
        duration: now.track?.duration
      } : null });
    }

    case 'queue': {
      const state = player.getState();
      return res.json({ ok: true, length: state.queue.length, queue: state.queue.slice(0, 20).map(i => ({
        id: i.trackId,
        title: i.track?.title,
        artist: i.track?.artist,
        requestedBy: i.requestedBy?.name || null
      })) });
    }

    case 'enqueue': {
      if (!arg) {
        return res.status(400).json({ error: 'Track ID required' });
      }
      
      const requester = userId || userName ? { id: userId, name: userName } : null;
      const key = userId || (userName ? `name:${userName}` : undefined);
      const result = player.addToQueue(arg, false, requester, key);
      
      return res.json(result);
    }

    case 'enqueueFront': {
      if (!arg) return res.status(400).json({ error: 'Track ID required' });
      const requester = userId || userName ? { id: userId, name: userName } : null;
      const key = userId || (userName ? `name:${userName}` : undefined);
      const result = player.addToQueue(arg, true, requester, key);
      return res.json(result);
    }

    case 'enqueueByQuery': {
      const query = q || arg;
      if (!query) {
        return res.status(400).json({ error: 'Query required' });
      }
      
      const found = library.search(query, 1)[0];
      if (!found) {
        return res.status(404).json({ error: 'No matching track found' });
      }
      
      const requester = userId || userName ? { id: userId, name: userName } : null;
      const key = userId || (userName ? `name:${userName}` : undefined);
      const result = player.addToQueue(found.id, false, requester, key);
      
      return res.json({ 
        ...result, 
        track: found 
      });
    }

    case 'enqueueByQueryFront': {
      const query = q || arg;
      if (!query) return res.status(400).json({ error: 'Query required' });
      const found = library.search(query, 1)[0];
      if (!found) return res.status(404).json({ error: 'No matching track found' });
      const requester = userId || userName ? { id: userId, name: userName } : null;
      const key = userId || (userName ? `name:${userName}` : undefined);
      const result = player.addToQueue(found.id, true, requester, key);
      return res.json({ ...result, track: found });
    }

    case 'vote': {
      if (!arg) {
        return res.status(400).json({ error: 'Track ID required for voting' });
      }
      
      const userKey = req.ip || userId || userName || 'anonymous';
      const voteResult = votes.vote({ userKey, trackId: arg });
      
      return res.json(voteResult);
    }

    case 'startVote': {
      const candidates = command.candidates && Array.isArray(command.candidates) 
        ? command.candidates 
        : null;
        
      let trackIds = candidates;
        
      if (!trackIds) {
        const searchResults = library.search(q || arg || '', 5);
        trackIds = searchResults.length 
          ? searchResults.map(t => t.id)
          : library.list()
              .sort(() => Math.random() - 0.5)
              .slice(0, 5)
              .map(t => t.id);
      }
        
      const durationMs = Number(command.durationMs || 60000);
      const vote = votes.start({ candidates: trackIds, durationMs, kind: 'track' });
        
      return res.json({ 
        ok: !!vote, 
        vote: votes.getStatus() 
      });
    }

    case 'startGameVote': {
      const durationMs = Number(command.durationMs || 60000);
      const games = library.listGames();
      if (games.length === 0) return res.status(400).json({ ok: false, error: 'no games available' });
      const candidates = games.slice().sort(() => Math.random() - 0.5).slice(0, Math.min(3, games.length)).map(g => g.key);
      const vote = votes.start({ candidates, durationMs, kind: 'game' });
      return res.json({ ok: !!vote, vote: votes.getStatus() });
    }

    case 'stopVote': {
      const result = votes.stop(false);
      return res.json({ ok: true, result });
    }

    case 'voteStatus': {
      return res.json({ ok: true, vote: votes.getStatus() });
    }

    case 'clear': {
      player.clearQueue();
      return res.json({ ok: true, message: 'Queue cleared' });
    }

    case 'remove': {
      if (!arg) return res.status(400).json({ error: 'Track ID required' });
      const removed = player.removeFromQueue(arg);
      return res.json({ ok: removed });
    }

    case 'reorder': {
      const { fromIndex, toIndex } = command;
      if (typeof fromIndex !== 'number' || typeof toIndex !== 'number') {
        return res.status(400).json({ ok: false, error: 'fromIndex and toIndex must be numbers' });
      }
      const ok = player.reorderQueue(fromIndex, toIndex);
      return res.json({ ok, queue: player.getState().queue });
    }

    case 'next': {
      const np = player.next();
      return res.json({ ok: !!np, nowPlaying: player.getNowPlayingDetailed() });
    }

    case 'autodj': {
      if (typeof command.enabled !== 'boolean') {
        return res.status(400).json({ ok: false, error: 'enabled boolean required' });
      }
      player.setAutoRandom(command.enabled);
      return res.json({ ok: true, enabled: command.enabled });
    }

    case 'rescan': {
      const result = await library.rescan();
      return res.json({ ok: true, ...result });
    }

    default:
      return res.status(400).json({ error: `Unknown action: ${action}` });
  }
});

// Simple GET hooks for backward compatibility
app.get('/hooks/skip', (_req: Request, res: Response) => {
  player.skip();
  res.json({ ok: true, message: 'Track skipped' });
});

app.get('/hooks/next', (_req: Request, res: Response) => {
  const nowPlaying = player.next();
  
  if (!nowPlaying) {
    return res.status(404).json({ error: 'No tracks available' });
  }
  
  res.json({ nowPlaying: player.getNowPlayingDetailed() });
});

app.get('/hooks/enqueue/:id', (req: Request, res: Response) => {
  const { userId, userName } = req.query;
  const requester = userId || userName ? { 
    id: userId?.toString(), 
    name: userName?.toString() 
  } : null;
  const key = userId || (userName ? `name:${userName}` : null);
  
  const result = player.addToQueue(req.params.id, false, requester, key?.toString());
  res.json(result);
});

app.get('/hooks/search', (req: Request, res: Response) => {
  const q = req.query.q?.toString() || '';
  const tracks = library.search(q);
  res.json({ tracks: tracks.slice(0, 20) });
});

app.get('/hooks/enqueue_by_query', (req: Request, res: Response) => {
  const q = req.query.q?.toString() || '';
  const { userId, userName } = req.query;
  
  const found = library.search(q, 1)[0];
  if (!found) {
    return res.status(404).json({ error: 'No matching track found' });
  }
  
  const requester = userId || userName ? { 
    id: userId?.toString(), 
    name: userName?.toString() 
  } : null;
  const key = userId || (userName ? `name:${userName}` : null);
  
  const result = player.addToQueue(found.id, false, requester, key?.toString());
  res.json({ ...result, track: found });
});

// Voting API endpoints
app.get('/api/vote', (_req: Request, res: Response) => {
  const vote = votes.getStatus();
  res.json({ vote });
});

app.post('/api/vote/start', (req: Request, res: Response) => {
  const { candidates, durationMs } = req.body || {};
  
  let trackIds = Array.isArray(candidates) ? candidates : undefined;
  
  if (!trackIds || trackIds.length === 0) {
    trackIds = library.list()
      .sort(() => Math.random() - 0.5)
      .slice(0, 5)
      .map(t => t.id);
  }
  
  const vote = votes.start({ 
    candidates: trackIds, 
    durationMs: Number(durationMs || 60000),
    kind: 'track'
  });
  
  res.json({ 
    ok: !!vote, 
    vote: votes.getStatus() 
  });
});

app.post('/api/vote/stop', (_req: Request, res: Response) => {
  const result = votes.stop(false);
  res.json({ ok: true, result });
});

// Start a game-based vote (3 random games from library)
app.post('/api/vote/startGame', (_req: Request, res: Response) => {
  try {
    const games = library.listGames();
    if (games.length === 0) return res.status(400).json({ ok: false, error: 'No games available' });
    const candidates = games
      .slice()
      .sort(() => Math.random() - 0.5)
      .slice(0, Math.min(3, games.length))
      .map(g => g.key);
    const vote = votes.start({ candidates, durationMs: 60000, kind: 'game' });
    return res.json({ ok: !!vote, vote: votes.getStatus() });
  } catch (e) {
    logger.error('Failed to start game vote:', e);
    return res.status(500).json({ ok: false, error: 'Failed to start game vote' });
  }
});

app.post('/api/vote', (req: Request, res: Response) => {
  const { trackId, userId, userName } = req.body || {};
  
  if (!trackId) {
    return res.status(400).json({ error: 'trackId is required' });
  }
  
  const userKey = userId || (userName ? `name:${userName}` : req.ip);
  const result = votes.vote({ userKey, trackId });
  
  res.json(result);
});

// Error handling middleware
app.use((error: Error, req: Request, res: Response, next: NextFunction) => {
  logger.error('Unhandled error:', error);
  
  res.status(500).json({
    error: 'Internal server error',
    message: process.env.NODE_ENV === 'development' ? error.message : undefined
  });
});

// API Routes - Define before 404 handler
// Simple test route
app.get('/api/test', (req: Request, res: Response) => {
  res.json({ status: 'API working', timestamp: new Date().toISOString() });
});

// Covers API: returns or creates a cached cover image URL for a game
app.get('/api/cover', async (req: Request, res: Response) => {
  try {
    const platform = (req.query.platform || '').toString();
    const game = (req.query.game || '').toString();
    if (!platform || !game) return res.status(400).json({ ok: false, error: 'platform and game required' });
    
    logger.info(`Cover API request: ${platform}/${game}`);
    const url = await ensureGameCover(platform, game, library);
    logger.info(`Cover API result: ${url ? 'found' : 'not found'}`);
    
    if (url) {
      // If it's a data URL, return it directly
      if (url.startsWith('data:')) {
        const [mediaType, data] = url.split(',');
        const mimeMatch = mediaType.match(/data:([^;]+)/);
        const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
        
        const buffer = Buffer.from(data, 'base64');
        res.set('Content-Type', mime);
        res.set('Cache-Control', 'public, max-age=86400'); // Cache for 24 hours
        return res.send(buffer);
      } else {
        // If it's a regular URL, redirect to it
        return res.redirect(url);
      }
    } else {
      // Return a 404 for missing covers
      return res.status(404).json({ error: 'Cover not found' });
    }
  } catch (e) {
    logger.error('cover api error', e as any);
    return res.status(500).json({ ok: false, error: 'server error' });
  }
});

// Test IGDB API endpoint
app.get('/api/test-igdb', async (req: Request, res: Response) => {
  try {
    const game = (req.query.game || 'Super Mario Bros').toString();
    const result = await ensureGameCover('Nintendo', game, library);
    return res.json({ 
      game, 
      result,
      credentials: {
        clientId: !!process.env.IGDB_CLIENT_ID,
        accessToken: !!process.env.IGDB_ACCESS_TOKEN,
        clientSecret: !!process.env.IGDB_CLIENT_SECRET
      }
    });
  } catch (e) {
    logger.error('IGDB test error', e as any);
    return res.status(500).json({ ok: false, error: 'server error', details: (e as any).message });
  }
});

// Test IGDB token validity
app.get('/api/validate-igdb', async (req: Request, res: Response) => {
  const clientId = getEnvClean('IGDB_CLIENT_ID');
  let accessToken = getEnvClean('IGDB_ACCESS_TOKEN');
  const clientSecret = getEnvClean('IGDB_CLIENT_SECRET');
  
  if (!clientId || (!accessToken && !clientSecret)) {
    return res.json({ valid: false, error: 'No credentials' });
  }

  // If token is missing but we have a secret, try refreshing to mint one
  if (!accessToken && clientId && clientSecret) {
    try {
      const tokenUrl = new URL('https://id.twitch.tv/oauth2/token');
      tokenUrl.searchParams.set('client_id', clientId);
      tokenUrl.searchParams.set('client_secret', clientSecret);
      tokenUrl.searchParams.set('grant_type', 'client_credentials');
      const resp = await fetch(tokenUrl, { method: 'POST' });
      const text = await resp.text();
      if (resp.ok) {
        const data = JSON.parse(text) as { access_token?: string };
        if (data.access_token) {
          process.env.IGDB_ACCESS_TOKEN = data.access_token;
          accessToken = data.access_token;
        }
      }
    } catch {}
  }

  try {
    const response = await fetch('https://api.igdb.com/v4/games', {
      method: 'POST',
      headers: {
        'Client-ID': clientId,
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'text/plain'
      },
      body: 'search "test"; fields name; limit 1;'
    });

    const responseText = await response.text();
    
    return res.json({
      valid: response.ok,
      status: response.status,
      statusText: response.statusText,
      response: responseText.substring(0, 200), // First 200 chars of response
      credentials: {
        clientIdPreview: mask(clientId),
        tokenPreview: mask(accessToken),
        hasSecret: !!clientSecret
      }
    });
  } catch (error: any) {
    return res.json({ valid: false, error: error.message });
  }
});

// Optional: manually refresh IGDB token if client secret is configured
app.post('/api/igdb/refresh', async (_req: Request, res: Response) => {
  try {
    const clientId = getEnvClean('IGDB_CLIENT_ID');
    const clientSecret = getEnvClean('IGDB_CLIENT_SECRET');
    if (!clientId || !clientSecret) {
      return res.status(400).json({ ok: false, error: 'IGDB_CLIENT_ID and IGDB_CLIENT_SECRET required' });
    }
    const tokenUrl = new URL('https://id.twitch.tv/oauth2/token');
    tokenUrl.searchParams.set('client_id', clientId);
    tokenUrl.searchParams.set('client_secret', clientSecret);
    tokenUrl.searchParams.set('grant_type', 'client_credentials');

    const resp = await fetch(tokenUrl, { method: 'POST' });
    const text = await resp.text();
    if (!resp.ok) {
      logger.warn(`IGDB token refresh failed: ${resp.status} ${resp.statusText} - ${text}`);
      return res.status(500).json({ ok: false, error: 'refresh_failed', details: text.substring(0, 200) });
    }
    const data = JSON.parse(text) as { access_token?: string; expires_in?: number; token_type?: string };
    if (!data.access_token) {
      return res.status(500).json({ ok: false, error: 'no_token' });
    }
    process.env.IGDB_ACCESS_TOKEN = data.access_token;
    return res.json({ ok: true, accessTokenPreview: mask(data.access_token), expiresIn: data.expires_in });
  } catch (e: any) {
    logger.error('IGDB manual refresh error:', e);
    return res.status(500).json({ ok: false, error: 'exception', message: e.message });
  }
});

// 404 handler
app.use((req: Request, res: Response) => {
  logger.warn(`404 - Not found: ${req.method} ${req.path}`);
  res.status(404).json({ error: 'Not found' });
});

// Server initialization
async function startServer(): Promise<void> {
  try {
    logger.info('Starting Rainwave Twitch Edition v2.0.0...');
    
    // Initialize core services
    library = new MusicLibrary(MUSIC_DIR, (event) => {
      broadcast({ type: 'library_event', event });
    });
    
    // Auto-start vote for each track and forward events
    player = new Player(library, (event) => {
      try {
        if (event?.type === 'now_playing' && event.nowPlaying?.track) {
          autoStartVote(event.nowPlaying as NowPlaying);
        }
      } catch (e) {
        logger.error('Auto-start vote handler failed:', e);
      }

      broadcast(event);
    });
    
    votes = new VoteManager(library, (event) => {
      // Handle vote completion
      if (event?.type === 'vote_ended' && event.result?.winnerId) {
        const success = player.addToQueue(
          event.result.winnerId, 
          true, 
          { name: 'Vote Winner' }, 
          'system:vote'
        );
        
        if (success.ok && !player.getNowPlayingDetailed()) {
          player.next();
        }
      }
      
      broadcast(event);
    });
    
    // Initialize library
    await library.init();
    // Ensure something is playing on startup
    if (!player.getNowPlayingDetailed()) {
      try {
        const np = player.next();
        if (np) {
          logger.info('Startup: selected initial random track');
        }
      } catch (e) {
        logger.warn('Startup: unable to select initial track', e as any);
      }
    }
    
    // Start server
    server.listen(PORT, () => {
      logger.info(`🎵 Server running on http://localhost:${PORT}`);
      logger.info(`📁 Music directory: ${MUSIC_DIR}`);
      logger.info(`🎮 Admin UI: http://localhost:${PORT}/admin/`);
      logger.info(`📺 Player Overlay: http://localhost:${PORT}/overlays/player.html`);
    });

    // Graceful shutdown handlers
    const gracefulShutdown = (signal: string) => {
      logger.info(`Received ${signal}. Starting graceful shutdown...`);

      // Stop accepting new HTTP connections
      server.close(() => {
        logger.info('HTTP server closed.');

        // Proactively close all WebSocket connections
        try {
          let count = 0;
          wss.clients.forEach((socket) => {
            try {
              count++;
              socket.close(1001, 'Server shutting down');
              // Ensure hard termination if peer does not close
              setTimeout(() => {
                if (socket.readyState !== WebSocket.CLOSED) {
                  try { socket.terminate(); } catch {}
                }
              }, 1000).unref?.();
            } catch {}
          });
          logger.info(`Requested WebSocket close for ${count} clients.`);
        } catch (e) {
          logger.warn('Error while closing WebSocket clients', e as any);
        }

        // Close WebSocket server
        wss.close(() => {
          logger.info('WebSocket server closed.');
        });

        // Destroy services
        try { if (library) library.destroy(); } catch {}
        try { if (player) player.destroy(); } catch {}
        try { if (votes) votes.destroy(); } catch {}

        logger.info('Graceful shutdown complete.');
        process.exit(0);
      });

      // Force exit if shutdown hangs
      setTimeout(() => {
        logger.warn('Forced shutdown after timeout.');
        process.exit(1);
      }, 5000).unref?.();
    };

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
    // Support common dev signals
    process.on('SIGHUP', () => gracefulShutdown('SIGHUP'));
    process.on('SIGUSR2', () => gracefulShutdown('SIGUSR2'));

    // Catch unhandled errors to avoid hanging process
    process.on('unhandledRejection', (reason: any) => {
      logger.error('Unhandled promise rejection:', reason);
      gracefulShutdown('unhandledRejection');
    });
    process.on('uncaughtException', (err: any) => {
      logger.error('Uncaught exception:', err);
      gracefulShutdown('uncaughtException');
    });

  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
}

// Start the application
startServer().catch((error) => {
  logger.error('Startup failed:', error);
  process.exit(1);
});

// Auto-start vote to end 10s before track end
function autoStartVote(now: NowPlaying): void {
  try {
    const track = now.track;
    const duration = track?.duration && track.duration > 0 ? track.duration : 180000; // default 3min
    const endAt = now.startedAt + duration;
    const voteEndAt = Math.max(Date.now() + 5000, endAt - 10000);
    const durationMs = Math.max(5000, voteEndAt - Date.now());

    // Select 3 random games
    const games = library.listGames();
    if (games.length === 0) return;
    const candidates = games
      .slice()
      .sort(() => Math.random() - 0.5)
      .slice(0, Math.min(3, games.length))
      .map(g => g.key);

    const started = votes.start({ candidates, durationMs, kind: 'game' });
    if (started) {
      logger.info(`Auto-started GAME vote for ${Math.round(durationMs/1000)}s (ends ~10s before song end)`);
    }
  } catch (error) {
    logger.error('Failed to auto-start vote:', error);
  }
}
