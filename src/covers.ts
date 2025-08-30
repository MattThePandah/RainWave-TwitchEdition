import fs from 'fs';
import path from 'path';
import https from 'https';
import http from 'http';
import { MusicLibrary } from './library';
import logger from './utils/logger';
import { getEnvClean, mask } from './utils/env';

const COVER_CACHE_DIR = path.join(process.cwd(), 'cache', 'covers');
const COVER_CACHE_TTL = 7 * 24 * 60 * 60 * 1000; // 7 days

// Ensure cache directory exists
if (!fs.existsSync(COVER_CACHE_DIR)) {
  fs.mkdirSync(COVER_CACHE_DIR, { recursive: true });
}

export async function ensureGameCover(platform: string, game: string, library: MusicLibrary): Promise<string | null> {
  try {
    // Check if we already have a local cover
    const existingCover = library.getGamePicture(`${platform}/${game}`);
    if (existingCover && existingCover.startsWith('data:')) {
      return existingCover;
    }

    // Check cache
    const cacheKey = `${platform}_${game}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    const cachedPath = path.join(COVER_CACHE_DIR, `${cacheKey}.jpg`);
    
    if (fs.existsSync(cachedPath)) {
      const stats = fs.statSync(cachedPath);
      if (Date.now() - stats.mtime.getTime() < COVER_CACHE_TTL) {
        // Return cached cover as data URL
        const buffer = fs.readFileSync(cachedPath);
        return `data:image/jpeg;base64,${buffer.toString('base64')}`;
      }
    }

    // Try to fetch cover from online sources
    const coverUrl = await searchGameCover(platform, game);
    if (coverUrl) {
      const buffer = await downloadImage(coverUrl);
      if (buffer) {
        // Cache the image
        fs.writeFileSync(cachedPath, buffer);
        return `data:image/jpeg;base64,${buffer.toString('base64')}`;
      }
    }

    return null;
  } catch (error) {
    logger.error(`Failed to get cover for ${platform}/${game}:`, error);
    return null;
  }
}

async function searchGameCover(platform: string, game: string): Promise<string | null> {
  try {
    // First try IGDB
    const igdbUrl = await searchIGDBCover(game, platform);
    if (igdbUrl) {
      logger.info(`Found IGDB cover for ${platform}/${game}: ${igdbUrl}`);
      return igdbUrl;
    }

    // Fallback to other sources
    const cleanPlatform = platform.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    const cleanGame = game.replace(/[^a-zA-Z0-9\s]/g, '').trim();
    
    const fallbackSources = [
      // Try raw.githubusercontent.com for common game cover repositories
      `https://raw.githubusercontent.com/libretro-thumbnails/${cleanPlatform}_Named_Boxarts/${encodeURIComponent(cleanGame)}.png`,
      `https://raw.githubusercontent.com/libretro-thumbnails/${cleanPlatform}_Named_Boxarts/${encodeURIComponent(cleanGame)}.jpg`,
      
      // PlayStation specific covers
      ...(platform.toLowerCase().includes('ps') ? [
        `https://raw.githubusercontent.com/xlenore/psx-covers/main/covers/${encodeURIComponent(cleanGame)}.jpg`,
        `https://raw.githubusercontent.com/xlenore/ps2-covers/main/covers/${encodeURIComponent(cleanGame)}.jpg`
      ] : []),
      
      // Fallback placeholder
      `https://via.placeholder.com/300x400/1a1a1a/6c8cff?text=${encodeURIComponent(game.substring(0, 15))}`
    ];

    // Try fallback sources
    for (const source of fallbackSources) {
      try {
        const testResponse = await testImageUrl(source);
        if (testResponse) {
          logger.info(`Found fallback cover for ${platform}/${game}: ${source}`);
          return source;
        }
      } catch (error) {
        continue;
      }
    }

    logger.warn(`No cover found for ${platform}/${game}`);
    return null;
  } catch (error) {
    logger.error(`Cover search failed for ${platform}/${game}:`, error);
    return null;
  }
}

// Search IGDB for game covers
async function searchIGDBCover(gameName: string, platform: string): Promise<string | null> {
  let clientId = getEnvClean('IGDB_CLIENT_ID');
  let accessToken = getEnvClean('IGDB_ACCESS_TOKEN');
  const clientSecret = getEnvClean('IGDB_CLIENT_SECRET');
  
  logger.debug(`IGDB credentials check - ClientID: ${clientId ? 'present' : 'missing'}, AccessToken: ${accessToken ? 'present' : 'missing'}`);
  
  if (!clientId || (!accessToken && !clientSecret)) {
    logger.warn('IGDB API credentials not configured, skipping IGDB search. Add IGDB_CLIENT_ID, IGDB_ACCESS_TOKEN (or IGDB_CLIENT_SECRET for auto-refresh) to .env file');
    return null;
  }

  // If no access token but we have a secret, try to refresh first
  if (!accessToken && clientId && clientSecret) {
    const refreshed = await refreshIGDBToken(clientId, clientSecret);
    if (refreshed) accessToken = refreshed;
  }

  try {
    // Search for the game
    const searchBody = `search "${gameName}"; fields name,cover.url; limit 3;`;
    
    logger.debug(`IGDB API request for "${gameName}": ${searchBody}`);
    logger.debug(`IGDB Headers - Client-ID: ${clientId?.substring(0, 8)}..., Auth: Bearer ${accessToken?.substring(0, 8)}...`);
    
    let response = await fetch('https://api.igdb.com/v4/games', {
      method: 'POST',
      headers: {
        'Client-ID': clientId,
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'text/plain'
      },
      body: searchBody
    });

    logger.info(`IGDB API response: ${response.status} ${response.statusText}`);
    
    if (!response.ok) {
      const errorText = await response.text();
      if (response.status === 401) {
        logger.warn(
          `IGDB API error 401 Unauthorized. Common causes: expired app access token, ` +
          `mismatched Client-ID/token pair, or quotes/whitespace around env values. ` +
          `Response: ${errorText}`
        );

        // Attempt automatic token refresh if client secret is available
        const clientSecret = getEnvClean('IGDB_CLIENT_SECRET');
        if (clientId && clientSecret) {
          const refreshed = await refreshIGDBToken(clientId, clientSecret);
          if (refreshed) {
            accessToken = refreshed;
            // retry once with new token
            response = await fetch('https://api.igdb.com/v4/games', {
              method: 'POST',
              headers: {
                'Client-ID': clientId,
                'Authorization': `Bearer ${accessToken}`,
                'Content-Type': 'text/plain'
              },
              body: searchBody
            });
            logger.info(`IGDB API retry after refresh: ${response.status} ${response.statusText}`);
            if (!response.ok) {
              const retryText = await response.text();
              logger.warn(`IGDB API error after refresh: ${response.status} ${response.statusText} - ${retryText}`);
              return null;
            }
          } else {
            logger.warn('IGDB token refresh failed; cannot proceed with IGDB lookup');
            return null;
          }
        } else {
          // No secret provided; cannot refresh
          return null;
        }
      } else {
        logger.warn(`IGDB API error: ${response.status} ${response.statusText} - ${errorText}`);
        return null;
      }
    }

    const games = await response.json() as any[];
    
    if (games && Array.isArray(games) && games.length > 0) {
      // Find the best match (exact name match preferred)
      let bestMatch = games[0];
      for (const game of games) {
        if (game.name && game.name.toLowerCase().includes(gameName.toLowerCase())) {
          bestMatch = game;
          break;
        }
      }
      
      if (bestMatch.cover && bestMatch.cover.url) {
        // Convert thumbnail URL to full size
        const coverUrl = bestMatch.cover.url.replace('t_thumb', 't_cover_big');
        const fullUrl = coverUrl.startsWith('//') ? `https:${coverUrl}` : coverUrl;
        
        logger.info(`Found IGDB cover for ${gameName}: ${bestMatch.name}`);
        return fullUrl;
      }
    }

    logger.debug(`No IGDB cover found for: ${gameName}`);
    return null;
  } catch (error) {
    logger.error(`IGDB API error for ${gameName}:`, error);
    return null;
  }
}

// Generate a potential IGDB image ID from game name
function generateIGDBImageId(gameName: string): string {
  // Clean the game name and convert to a format that might match IGDB IDs
  return gameName
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, '_')
    .substring(0, 20);
}

// Test if an image URL is accessible
async function testImageUrl(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const client = url.startsWith('https:') ? https : http;
    
    const timeout = setTimeout(() => {
      resolve(false);
    }, 5000); // 5 second timeout for testing

    const req = client.request(url, { method: 'HEAD' }, (response) => {
      clearTimeout(timeout);
      resolve(response.statusCode === 200 && 
              response.headers['content-type']?.startsWith('image/') === true);
    });

    req.on('error', () => {
      clearTimeout(timeout);
      resolve(false);
    });

    req.setTimeout(5000, () => {
      req.destroy();
      resolve(false);
    });

    req.end();
  });
}

async function downloadImage(url: string): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const client = url.startsWith('https:') ? https : http;
    
    const timeout = setTimeout(() => {
      resolve(null);
    }, 10000); // 10 second timeout

    client.get(url, (response) => {
      clearTimeout(timeout);
      
      if (response.statusCode !== 200) {
        resolve(null);
        return;
      }

      const chunks: Buffer[] = [];
      
      response.on('data', (chunk) => {
        chunks.push(chunk);
      });

      response.on('end', () => {
        resolve(Buffer.concat(chunks));
      });

      response.on('error', () => {
        resolve(null);
      });
    }).on('error', () => {
      clearTimeout(timeout);
      resolve(null);
    });
  });
}

// Optional: refresh IGDB (Twitch) App Access Token via client credentials
async function refreshIGDBToken(clientId: string, clientSecret: string): Promise<string | null> {
  try {
    const tokenUrl = new URL('https://id.twitch.tv/oauth2/token');
    tokenUrl.searchParams.set('client_id', clientId);
    tokenUrl.searchParams.set('client_secret', clientSecret);
    tokenUrl.searchParams.set('grant_type', 'client_credentials');

    logger.info('Refreshing IGDB access token using client credentials...');
    const resp = await fetch(tokenUrl, { method: 'POST' });
    const text = await resp.text();
    if (!resp.ok) {
      logger.warn(`IGDB token refresh failed: ${resp.status} ${resp.statusText} - ${text}`);
      return null;
    }
    const data = JSON.parse(text) as { access_token?: string; expires_in?: number; token_type?: string };
    if (!data.access_token) {
      logger.warn('IGDB token refresh response missing access_token');
      return null;
    }
    process.env.IGDB_ACCESS_TOKEN = data.access_token;
    logger.info(`IGDB token refreshed. New token preview: ${mask(data.access_token)}`);
    return data.access_token;
  } catch (e) {
    logger.error('IGDB token refresh error:', e);
    return null;
  }
}
