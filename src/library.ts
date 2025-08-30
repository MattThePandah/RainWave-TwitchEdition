import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import chokidar from 'chokidar';
import * as mm from 'music-metadata';
import { Track, LibraryEvent, SearchOptions, GameGroup } from './types';
import logger from './utils/logger';
import { MemoryCache } from './utils/cache';

export class MusicLibrary {
  private musicDir: string;
  private onChange: (event: LibraryEvent) => void;
  private tracksById: Map<string, Track> = new Map();
  private idByPath: Map<string, string> = new Map();
  private hashByTrack: Map<string, string> = new Map(); // Track duplicates by hash
  private watcher: chokidar.FSWatcher | null = null;
  private searchCache: MemoryCache<Track[]> = new MemoryCache(60000); // 1 minute cache
  private metadataCache: MemoryCache<mm.IAudioMetadata> = new MemoryCache(300000); // 5 minute cache
  private gameCoverCache: MemoryCache<string | null> = new MemoryCache(24 * 60 * 60 * 1000); // 24h

  constructor(musicDir: string, onChange: (event: LibraryEvent) => void = () => {}) {
    this.musicDir = path.resolve(musicDir);
    this.onChange = onChange;
  }

  async init(): Promise<void> {
    logger.info(`Initializing music library from: ${this.musicDir}`);
    await this.scanAll();
    this.startWatcher();
    logger.info(`Music library initialized with ${this.tracksById.size} tracks`);
  }

  // Trigger a full rescan of the music directory
  async rescan(): Promise<{ totalTracks: number }>{
    logger.info('Manual rescan requested');
    await this.scanAll();
    const totalTracks = this.tracksById.size;
    logger.info(`Rescan complete: ${totalTracks} tracks indexed`);
    return { totalTracks };
  }

  list(): Track[] {
    return Array.from(this.tracksById.values());
  }

  getById(id: string): Track | null {
    return this.tracksById.get(id) || null;
  }

  // Return list of games grouped by platform/game (derived from path)
  listGames(): GameGroup[] {
    const groups = new Map<string, GameGroup>();
    for (const t of this.tracksById.values()) {
      const platform = t.platform || this.extractPlatform(t.path);
      const game = t.game || this.extractGame(t.path);
      if (!platform || !game) continue;
      const key = `${platform}/${game}`;
      const g = groups.get(key) || { key, platform, name: game, count: 0, picture: null };
      g.count += 1;
      if (!g.picture && t.picture) g.picture = t.picture;
      groups.set(key, g);
    }
    return Array.from(groups.values());
  }

  // Pick a random track ID from a game key `${platform}/${game}`
  getRandomTrackFromGame(gameKey: string): string | null {
    const [platform, ...rest] = gameKey.split('/');
    const game = rest.join('/');
    if (!platform || !game) return null;
    const tracks = Array.from(this.tracksById.values()).filter(t => (t.platform || this.extractPlatform(t.path)) === platform && (t.game || this.extractGame(t.path)) === game);
    if (tracks.length === 0) return null;
    const chosen = tracks[Math.floor(Math.random() * tracks.length)];
    return chosen?.id || null;
  }

  // Resolve a GameGroup from key
  resolveGameKey(gameKey: string): GameGroup | null {
    const [platform, ...rest] = gameKey.split('/');
    const game = rest.join('/');
    if (!platform || !game) return null;
    const list = Array.from(this.tracksById.values()).filter(t => (t.platform || this.extractPlatform(t.path)) === platform && (t.game || this.extractGame(t.path)) === game);
    if (list.length === 0) return null;
    return {
      key: gameKey,
      platform,
      name: game,
      count: list.length,
      picture: list.find(t => !!t.picture)?.picture || this.getGamePicture(gameKey)
    };
  }

  // Return a cached data URL for a game's cover art, if available.
  getGamePicture(gameKey: string): string | null {
    const cached = this.gameCoverCache.get(gameKey);
    if (cached !== null) return cached;

    try {
      const [platform, ...rest] = gameKey.split('/');
      const game = rest.join('/');
      if (!platform || !game) { this.gameCoverCache.set(gameKey, null); return null; }
      
      // Try different possible folder structures
      const possibleFolders = [
        path.join(this.musicDir, 'VGM', platform, 'Gamerip', game), // VGM/Platform/Gamerip/Game
        path.join(this.musicDir, platform, 'Gamerip', game),        // Platform/Gamerip/Game
        path.join(this.musicDir, platform, game),                   // Platform/Game (fallback)
      ];
      
      let folder: string | null = null;
      for (const candidate of possibleFolders) {
        if (fs.existsSync(candidate)) {
          folder = candidate;
          break;
        }
      }
      
      if (!folder) { this.gameCoverCache.set(gameKey, null); return null; }

      // 1) Prefer dedicated image files in the folder (fast)
      const candidates = ['cover.jpg','cover.jpeg','folder.jpg','folder.jpeg','front.jpg','front.jpeg','cover.png','folder.png','front.png','cover.webp','folder.webp'];
      for (const name of candidates) {
        const p = path.join(folder, name);
        if (fs.existsSync(p) && fs.statSync(p).isFile()) {
          try {
            const buf = fs.readFileSync(p);
            const ext = path.extname(p).toLowerCase();
            const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
            const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
            this.gameCoverCache.set(gameKey, dataUrl);
            return dataUrl;
          } catch {}
        }
      }

      // 2) Fallback disabled in sync path (embedded art requires async parse). Rely on existing track pictures or folder images.
    } catch {}

    this.gameCoverCache.set(gameKey, null);
    return null;
  }

  search(query: string, limit?: number): Track[];
  search(options: SearchOptions): Track[];
  search(queryOrOptions: string | SearchOptions, limit?: number): Track[] {
    let searchOptions: SearchOptions;
    
    if (typeof queryOrOptions === 'string') {
      searchOptions = { query: queryOrOptions, limit };
    } else {
      searchOptions = queryOrOptions;
    }

    const { query = '', limit: searchLimit = 50, genre, artist, album } = searchOptions;
    
    // Create cache key for this search
    const cacheKey = JSON.stringify(searchOptions);
    const cached = this.searchCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const q = query.toString().trim().toLowerCase();
    
    if (!q && !genre && !artist && !album) {
      const result = this.list().slice(0, searchLimit);
      this.searchCache.set(cacheKey, result);
      return result;
    }

    const queryParts = q.split(/\s+/).filter(Boolean);
    const results: Array<{ track: Track; score: number }> = [];

    for (const track of this.tracksById.values()) {
      let score = 0;
      let matches = true;
      
      // Create search text for this track
      const searchFields = {
        title: track.title.toLowerCase(),
        artist: track.artist.toLowerCase(),
        album: track.album.toLowerCase(),
        genre: (track.genre || '').toLowerCase(),
        fileName: track.fileName.toLowerCase()
      };
      
      const allText = Object.values(searchFields).join(' ');

      // Text search with scoring
      if (queryParts.length > 0) {
        for (const part of queryParts) {
          let partFound = false;
          
          // Exact matches get higher scores
          if (searchFields.title.includes(part)) {
            score += searchFields.title === part ? 20 : 10;
            partFound = true;
          }
          if (searchFields.artist.includes(part)) {
            score += searchFields.artist === part ? 15 : 8;
            partFound = true;
          }
          if (searchFields.album.includes(part)) {
            score += 5;
            partFound = true;
          }
          if (searchFields.genre.includes(part)) {
            score += 3;
            partFound = true;
          }
          if (searchFields.fileName.includes(part)) {
            score += 2;
            partFound = true;
          }
          
          if (!partFound && !allText.includes(part)) {
            matches = false;
            break;
          }
        }
      }
      
      // Apply filters
      if (matches && genre && track.genre) {
        matches = track.genre.toLowerCase().includes(genre.toLowerCase());
        if (matches) score += 5;
      }
      
      if (matches && artist) {
        matches = track.artist.toLowerCase().includes(artist.toLowerCase());
        if (matches) score += 5;
      }
      
      if (matches && album) {
        matches = track.album.toLowerCase().includes(album.toLowerCase());
        if (matches) score += 5;
      }

      if (matches) {
        results.push({ track, score });
      }
    }

    // Sort by score (highest first) and take requested amount
    const sortedResults = results
      .sort((a, b) => b.score - a.score)
      .slice(0, searchLimit)
      .map(r => r.track);

    this.searchCache.set(cacheKey, sortedResults);
    return sortedResults;
  }

  findSimilar(trackId: string, limit: number = 10): Track[] {
    const track = this.getById(trackId);
    if (!track) return [];

    return this.search({
      artist: track.artist,
      genre: track.genre,
      limit: limit + 1
    }).filter(t => t.id !== trackId).slice(0, limit);
  }

  findDuplicates(): Array<{ tracks: Track[]; reason: string }> {
    const duplicates: Array<{ tracks: Track[]; reason: string }> = [];
    const seenHashes = new Map<string, Track[]>();
    const seenTitles = new Map<string, Track[]>();

    for (const track of this.tracksById.values()) {
      // Group by content hash if available
      const hash = this.hashByTrack.get(track.id);
      if (hash) {
        if (!seenHashes.has(hash)) {
          seenHashes.set(hash, []);
        }
        seenHashes.get(hash)!.push(track);
      }

      // Group by title + artist combination
      const titleKey = `${track.title.toLowerCase()}::${track.artist.toLowerCase()}`;
      if (!seenTitles.has(titleKey)) {
        seenTitles.set(titleKey, []);
      }
      seenTitles.get(titleKey)!.push(track);
    }

    // Add hash-based duplicates
    for (const [hash, tracks] of seenHashes) {
      if (tracks.length > 1) {
        duplicates.push({
          tracks,
          reason: 'Identical file content'
        });
      }
    }

    // Add title-based duplicates (only if not already in hash duplicates)
    for (const [titleKey, tracks] of seenTitles) {
      if (tracks.length > 1) {
        const alreadyGrouped = duplicates.some(dup =>
          dup.tracks.some(t => tracks.some(tt => tt.id === t.id))
        );
        
        if (!alreadyGrouped) {
          duplicates.push({
            tracks,
            reason: 'Same title and artist'
          });
        }
      }
    }

    return duplicates;
  }

  getStats(): { 
    totalTracks: number; 
    totalDuration: number; 
    genres: string[]; 
    artists: string[]; 
  } {
    const tracks = this.list();
    const genres = new Set<string>();
    const artists = new Set<string>();
    let totalDuration = 0;

    for (const track of tracks) {
      if (track.genre) genres.add(track.genre);
      artists.add(track.artist);
      if (track.duration) totalDuration += track.duration;
    }

    return {
      totalTracks: tracks.length,
      totalDuration,
      genres: Array.from(genres).sort(),
      artists: Array.from(artists).sort()
    };
  }

  private ensureDirExists(): void {
    if (!fs.existsSync(this.musicDir)) {
      logger.info(`Creating music directory: ${this.musicDir}`);
      fs.mkdirSync(this.musicDir, { recursive: true });
    }
  }

  private async scanAll(): Promise<void> {
    this.ensureDirExists();
    const files = await this.walk(this.musicDir);
    const audioFiles = files.filter(f => /\.(mp3|m4a|flac|ogg|wav|aac|wma)$/i.test(f));
    const added: string[] = [];

    logger.info(`Scanning ${audioFiles.length} audio files...`);
    
    let processed = 0;
    for (const file of audioFiles) {
      const id = await this.addOrUpdateFile(file);
      processed++;
      if (processed % 50 === 0) {
        logger.info(`Scan progress: ${processed}/${audioFiles.length}`);
      }
      if (id) added.push(id);
    }

    if (added.length) {
      this.onChange({ type: 'scan', added });
    }
  }

  private async walk(dir: string): Promise<string[]> {
    const out: string[] = [];
    
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        
        if (entry.isDirectory()) {
          out.push(...(await this.walk(fullPath)));
        } else if (entry.isFile()) {
          out.push(fullPath);
        }
      }
    } catch (error) {
      logger.warn(`Failed to read directory ${dir}:`, error);
    }

    return out;
  }

  private async addOrUpdateFile(fullPath: string): Promise<string | null> {
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) return null;

      let id = this.idByPath.get(fullPath);
      
      // Check if we have cached metadata for this file
      const cacheKey = `${fullPath}:${stat.mtime.getTime()}:${stat.size}`;
      let metadata: mm.IAudioMetadata | null = this.metadataCache.get(cacheKey);
      
      const skipCovers = (process.env.LIB_SCAN_SKIP_COVERS || '').toLowerCase() !== 'false';
      const metaTimeoutMs = Math.max(1000, Math.min(10000, Number(process.env.LIB_SCAN_META_TIMEOUT_MS || 3000)));
      if (!metadata) {
        try {
          const metaPromise = mm.parseFile(fullPath, { 
            duration: true,
            skipCovers, // speed up on network shares
            skipPostHeaders: true
          });
          const timeoutPromise = new Promise<mm.IAudioMetadata | null>((resolve) => setTimeout(() => resolve(null), metaTimeoutMs));
          metadata = await Promise.race([metaPromise, timeoutPromise]) as mm.IAudioMetadata | null;
          if (!metadata) {
            logger.debug(`Metadata timeout (${metaTimeoutMs}ms): ${fullPath}`);
          } else {
            this.metadataCache.set(cacheKey, metadata);
          }
        } catch (error) {
          logger.warn(`Failed to parse metadata for ${fullPath}:`, error);
        }
      }

      // Optional: generate content hash for duplicate detection
      let fileHash: string | null = null;
      const doHash = (process.env.LIB_SCAN_HASH || '').toLowerCase() === 'true';
      if (doHash) {
        try {
          const buffer = fs.readFileSync(fullPath);
          const chunk = buffer.slice(0, 64 * 1024); // First 64KB
          fileHash = crypto.createHash('md5').update(chunk).digest('hex');
        } catch (error) {
          logger.debug(`Failed to generate hash for ${fullPath}:`, error);
        }
      }

      const common = metadata?.common;
      const format = metadata?.format;
      const pictures = common?.picture || [];
      let artDataUrl: string | null = null;

      if (!skipCovers && pictures.length > 0) {
        const pic = pictures[0];
        const base64 = Buffer.from(pic.data).toString('base64');
        const mime = pic.format || 'image/jpeg';
        artDataUrl = `data:${mime};base64,${base64}`;
      }

      const platform = this.extractPlatform(fullPath);
      const game = this.extractGame(fullPath);
      const track: Track = {
        id: id || uuidv4(),
        path: fullPath,
        fileName: path.basename(fullPath),
        title: common?.title || path.parse(fullPath).name,
        artist: common?.artist || 'Unknown Artist',
        album: common?.album || game || 'Unknown Album',
        duration: format?.duration ? Math.round(format.duration * 1000) : null,
        bitrate: format?.bitrate || null,
        sampleRate: format?.sampleRate || null,
        codec: format?.codec || null,
        picture: artDataUrl,
        genre: Array.isArray(common?.genre) ? common.genre[0] : common?.genre || undefined,
        year: common?.year || undefined,
        platform,
        game
      };

      if (!id) {
        this.idByPath.set(fullPath, track.id);
      }
      
      // Store file hash for duplicate detection
      if (fileHash) {
        this.hashByTrack.set(track.id, fileHash);
      }
      
      this.tracksById.set(track.id, track);
      
      // Clear search cache when library changes
      this.searchCache.clear();
      
      return track.id;
    } catch (error) {
      logger.error(`Failed to add/update file ${fullPath}:`, error);
      return null;
    }
  }

  private extractPlatform(fullPath: string): string | undefined {
    try {
      const rel = path.relative(this.musicDir, fullPath);
      const parts = rel.split(path.sep).filter(Boolean);
      // Skip "VGM" directory if present, then take platform
      const startIndex = parts[0] === 'VGM' ? 1 : 0;
      const platform = parts[startIndex];
      if (!platform) return undefined;
      return platform;
    } catch { return undefined; }
  }

  private extractGame(fullPath: string): string | undefined {
    try {
      const rel = path.relative(this.musicDir, fullPath);
      const parts = rel.split(path.sep).filter(Boolean);
      // Skip "VGM" directory if present, then skip platform and "Gamerip", take actual game name
      const startIndex = parts[0] === 'VGM' ? 1 : 0;
      const game = parts[startIndex + 2]; // Skip platform and "Gamerip"
      if (!game) return undefined;
      return game;
    } catch { return undefined; }
  }

  private startWatcher(): void {
    if (this.watcher) return;
    
    this.ensureDirExists();
    
    this.watcher = chokidar.watch(this.musicDir, {
      ignoreInitial: true,
      depth: 10,
      ignored: /(^|[\/\\])\../
    });

    this.watcher.on('add', async (filePath) => {
      logger.debug(`File added: ${filePath}`);
      const id = await this.addOrUpdateFile(filePath);
      if (id) {
        this.onChange({ type: 'add', id });
      }
    });

    this.watcher.on('change', async (filePath) => {
      logger.debug(`File changed: ${filePath}`);
      const id = await this.addOrUpdateFile(filePath);
      if (id) {
        this.onChange({ type: 'update', id });
      }
    });

    this.watcher.on('unlink', (filePath) => {
      logger.debug(`File removed: ${filePath}`);
      const id = this.idByPath.get(filePath);
      if (id) {
        this.idByPath.delete(filePath);
        this.tracksById.delete(id);
        this.onChange({ type: 'remove', id });
      }
    });

    logger.info('File watcher started');
  }

  destroy(): void {
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
      logger.info('File watcher stopped');
    }
    
    // Clean up caches
    this.searchCache.destroy();
    this.metadataCache.destroy();
    
    // Clear maps
    this.tracksById.clear();
    this.idByPath.clear();
    this.hashByTrack.clear();
    
    logger.info('Music library destroyed');
  }
}
