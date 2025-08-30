# Rainwave Twitch Edition v2.0 (Modern)

A modernized, local-only Node.js/TypeScript music streaming system designed for Twitch streamers. Features OBS overlays, real-time queue management, and Streamer.bot integration.

## ✨ What's New in v2.0

- **🔧 Full TypeScript Conversion** - Type-safe backend with better error handling
- **📝 Enhanced Logging** - Structured logging with Winston 
- **🎵 Improved Music Management** - Better metadata parsing and search capabilities
- **🎮 Modern Admin Panel** - React-based interface (coming soon)
- **🎨 Multiple Overlay Themes** - Customizable overlay designs (coming soon)
- **🔊 Audio Visualizations** - Real-time audio analysis for overlays (coming soon)
- **⚡ Better Performance** - Optimized WebSocket handling and caching

## 🚀 Quick Start

### Prerequisites
- Node.js 18+ 
- npm or yarn
- Audio files (MP3, M4A, FLAC, OGG, WAV, AAC, WMA)

### Installation

1. **Clone and install dependencies:**
```bash
git clone <your-repo-url>
cd Rainwave-TwitchEdition
npm install
```

2. **Configure environment:**
```bash
cp .env.example .env
# Edit .env with your settings
```

3. **Add your music:**
```bash
# Place your audio files in the music directory
mkdir music
# Copy your MP3/FLAC/etc files here
```

4. **Start the server:**
```bash
# Development with hot reload
npm run dev

# Production build and start
npm run build
npm start
```

## 🌐 Key URLs

| Service | URL | Description |
|---------|-----|-------------|
| **Admin Interface** | `http://localhost:5173/admin/` | ✅ Search, queue management, voting controls |
| **Main Player Overlay** | `http://localhost:5173/overlays/player-react.html?audio=1` | ✅ React-based overlay with audio ⭐ |
| **Player (with voting)** | `http://localhost:5173/overlays/player-react.html?audio=1&showVote=1&showArt=1` | ✅ Full-featured overlay |
| **Health Check** | `http://localhost:5173/api/health` | ✅ Server status and statistics |

### 🎛️ Player Overlay Parameters
Add these to `player-react.html`:
- `?audio=1` - **Essential for audio playback**
- `&showVote=1` - Show voting interface
- `&showArt=1` - Show album/game art
- `&showProgress=1` - Show progress bar
- `&theme=minimal|neon|retro|gaming` - Visual theme
- `&align=left|right` - Alignment
- `&scale=0.5..3` - Size scaling

## ⚙️ Configuration

Environment variables in `.env`:

```env
PORT=5173                    # Server port
MUSIC_DIR=./music           # Path to music files  
ALLOW_ORIGIN=*              # CORS origins (* for local use)
COOLDOWN_SECONDS=0          # Request cooldown per user
SERVER_AUTO_ADVANCE=true    # Auto-advance when songs end
LOG_LEVEL=info              # Logging level (debug, info, warn, error)

# IGDB API Configuration (for game cover art)
IGDB_CLIENT_ID=your_client_id          # Get from https://dev.twitch.tv/console/apps
IGDB_ACCESS_TOKEN=your_token           # From Twitch API (app access token)
# Optional: If set, the server can mint/refresh IGDB access tokens automatically
IGDB_CLIENT_SECRET=your_client_secret
```

### 🎨 IGDB Setup (Optional - for better game covers)

To get high-quality game cover art from IGDB:

1. **Register Twitch App**: Go to https://dev.twitch.tv/console/apps
2. **Create New App**: Name it anything, set OAuth redirect to `http://localhost`
3. **Get Client ID**: Copy the Client ID from your app
4. **Get Access Token**: 
   ```bash
   curl -X POST 'https://id.twitch.tv/oauth2/token' \
   -H 'Content-Type: application/x-www-form-urlencoded' \
   -d 'client_id=YOUR_CLIENT_ID&client_secret=YOUR_CLIENT_SECRET&grant_type=client_credentials'
   ```
5. **Add to .env**: Set `IGDB_CLIENT_ID` and `IGDB_ACCESS_TOKEN`.
   Alternatively set `IGDB_CLIENT_ID` and `IGDB_CLIENT_SECRET` and the server will
   mint/refresh the access token automatically when needed.

## 🎵 Features

### Music Library Management
- **Auto-scanning** with file system watching
- **Rich metadata extraction** (title, artist, album, genre, year, artwork)
- **Advanced search** with fuzzy matching and filters
- **Multiple audio formats** supported
- **Embedded artwork** extraction and display

### Queue System
- **Real-time queue updates** via WebSocket
- **Priority queuing** (front/back of queue)
- **Request attribution** with user names/IDs
- **Cooldown system** to prevent spam
- **Queue reordering** and management
- **Play history** tracking

### Voting System
- **Timed voting sessions** with customizable duration
- **Multiple candidates** (up to 10 tracks)
- **Real-time vote counting** and updates
- **Automatic winner selection** with tie-breaking
- **Integration with queue** - winner goes to front

### OBS Integration
- **Multiple overlay variants** for different scenes
- **Transparent backgrounds** for easy compositing
- **Real-time progress indicators**
- **Automatic audio playback** in browser source
- **Responsive design** adapts to different sizes

## 🤖 Streamer.bot Integration

### HTTP Hooks

#### POST `/hooks/command` 
Send JSON commands:

```json
{
  "action": "skip"
}

{
  "action": "enqueue",
  "arg": "track-id-here",
  "userId": "12345",
  "userName": "StreamerBot"
}

{
  "action": "enqueueByQuery", 
  "q": "artist name song title",
  "userName": "ChatUser"
}

{
  "action": "search",
  "q": "search terms"
}

{
  "action": "startVote",
  "q": "genre or search terms",
  "durationMs": 60000
}

{
  "action": "now"
}

{
  "action": "queue"
}

{
  "action": "clear"
}

{
  "action": "reorder",
  "fromIndex": 2,
  "toIndex": 0
}

{
  "action": "enqueueFront",
  "arg": "track-id"
}

{
  "action": "enqueueByQueryFront",
  "q": "artist - title"
}

{
  "action": "stopVote"
}

{
  "action": "voteStatus"
}

{
  "action": "autodj",
  "enabled": true
}

{
  "action": "rescan"
}
```

#### GET Endpoints (Simple)
- `GET /hooks/skip` - Skip current track
- `GET /hooks/next` - Force next track  
- `GET /hooks/enqueue/:trackId` - Enqueue specific track
- `GET /hooks/search?q=terms` - Search library
- `GET /hooks/enqueue_by_query?q=terms&userName=User` - Enqueue first match

### Enhanced Endpoints
- `GET /api/streamerbot/status` - Server + now-playing summary
- `GET /api/streamerbot/now` - Compact now-playing payload
- `GET /api/streamerbot/search/:query?limit=10` - Search for tracks
- `POST /api/streamerbot/queue` - Add by query (supports `userId`, `userName`, `priority`)
- `DELETE /api/streamerbot/queue/:id` - Remove from queue by track ID
- `POST /api/streamerbot/queue/reorder` - Body: `{ fromIndex, toIndex }`
- `POST /api/streamerbot/clear` - Clear entire queue
- `POST /api/streamerbot/skip` - Skip current track
- `POST /api/streamerbot/next` - Advance to next track (optional `{ expected }`)
- `POST /api/streamerbot/vote` - Start a vote by query or random

## 📡 API Endpoints

### Library
- `GET /api/library` - All tracks with metadata
- `GET /api/library/track/:id` - Single track by ID
- `GET /api/search?q=query&genre=rock&limit=50` - Advanced search
- `GET /api/health` - Server health and statistics
- `POST /api/library/rescan` - Force rescan of the music directory

### Playback
- `GET /api/now` - Current playing track with progress
- `POST /api/controls/next` - Advance to next track
- `POST /api/controls/skip` - Skip current track

### Queue Management  
- `GET /api/queue` - Current queue state
- `POST /api/queue` - Add track to queue
- `DELETE /api/queue/:trackId` - Remove track from queue
- `POST /api/queue/reorder` - Reorder queue items
- `DELETE /api/queue` - Clear entire queue

### Voting
- `GET /api/vote` - Current vote status
- `POST /api/vote/start` - Start new vote
- `POST /api/vote` - Cast vote  
- `POST /api/vote/stop` - End vote early

### Media
- `GET /media/:trackId` - Stream audio file

## 🔧 Development Roadmap

### ✅ Completed
- [x] TypeScript conversion with proper typing
- [x] Enhanced logging and error handling
- [x] Improved music library management
- [x] Better API structure and documentation

### 🚧 In Progress  
- [x] **Convert backend to TypeScript and improve architecture**

### 📋 TODO List

1. **✅ Convert backend to TypeScript and improve architecture**
2. **✅ Enhance API endpoints for better Streamer.bot integration**
3. **✅ Improve music library management and metadata handling**
4. **✅ Create modern React-based admin panel**
5. **✅ Build real-time queue management with drag-and-drop**
6. **✅ Design multiple modern overlay themes**
7. **✅ Add overlay customization and theme switching**
8. **✅ Implement audio visualization features**
9. **⏳ Enhance Streamer.bot command integration**
10. **⏳ Test and polish the complete system**

## 🎨 Overlay Customization (Coming Soon)

### Planned Themes
- **Minimal** - Clean, simple now-playing display
- **Gaming** - Bold, colorful with animated elements  
- **Retro** - Vintage-inspired design with classic fonts
- **Neon** - Cyberpunk aesthetic with glowing elements
- **Custom** - User-defined colors, fonts, and layouts

### Features in Development
- Real-time theme switching
- Color customization
- Font selection
- Animation controls
- Layout options
- Audio visualization integration

### Current Theme Options (basic)
- `player-minimal.html` and `player-neon.html` support: `showArt=0|1`, `align=left|right`.
- `player-themed.html` adds theme switching and customization via query params:
  - `theme=minimal|neon|retro|gaming`
  - `showArt=0|1`, `align=left|right`, `scale=0.5..3`
  - `accent=#hex|cssColor`, `text=#hex|cssColor`, `font=CSS font-name`
  - `showVote=0|1` and optional `audio=0|1` (enable audio in overlay for OBS)
  - Example: `http://localhost:5173/overlays/player-themed.html?theme=neon&showArt=1&align=right&scale=1.25&showVote=1`

## 🎵 Audio Visualizations (Planned)

- **Spectrum Analyzer** - Real-time frequency display
- **Waveform** - Audio waveform visualization  
- **VU Meters** - Classic volume level indicators
- **Particle System** - Audio-reactive particle effects
- **Beat Detection** - Sync visuals to music tempo

## 🛠️ Technical Stack

- **Backend**: Node.js + TypeScript + Express
- **WebSockets**: ws library for real-time communication
- **Audio Processing**: music-metadata for rich metadata extraction  
- **File Watching**: chokidar for automatic library updates
- **Logging**: Winston for structured logging
- **Frontend**: HTML5/CSS3/JavaScript (React upgrade planned)

## 📝 Project Structure

```
Rainwave-TwitchEdition/
├── src/                    # TypeScript source code
│   ├── types/             # Type definitions
│   ├── utils/             # Utility functions (logger, etc)
│   ├── library.ts         # Music library management
│   ├── player.ts          # Queue and playback logic
│   ├── votes.ts           # Voting system
│   └── server.ts          # Main server and API routes
├── dist/                  # Compiled JavaScript (auto-generated)
├── public/                # Static web assets (built files)
│   ├── admin/react.html   # Working admin interface
│   └── dist/              # Built React components
├── frontend/              # React source code
│   ├── src/               # React overlay components  
│   └── admin/             # Admin interface source
├── logs/                  # Application logs
├── music/                 # Your audio files go here
├── package.json           # Dependencies and scripts
└── tsconfig.json          # TypeScript configuration
```

## 🚀 Deployment

### Local Development
```bash
npm run dev          # Start with hot reload
npm run dev:watch    # Start with file watching
```

### Production  
```bash
npm run build        # Compile TypeScript
npm start            # Run compiled JavaScript
```

### OBS Studio Setup
1. Add **Browser Source** in OBS
2. Set URL to: `http://localhost:5173/overlays/player-react.html?audio=1&showVote=1&showArt=1`
3. Set width/height to match your scene (e.g., 500x150)
4. **Enable "Control Audio via OBS"** in Browser Source properties
5. Position and style as needed in your scene

> **⚠️ Important**: The `?audio=1` parameter is **required** for audio playback!

## 🔍 Troubleshooting

### Common Issues

**Music files not detected:**
- Check `MUSIC_DIR` path in `.env`
- Ensure files are in supported formats
- Check file permissions
- Look at server logs for scanning errors

**OBS overlay not playing audio:**
- **Add `?audio=1` to the overlay URL** (most common fix)
- Enable "Control Audio via OBS" in Browser Source properties  
- Check OBS audio mixer for Browser Source
- Verify browser source URL includes the audio parameter
- Check browser console for audio errors

**WebSocket connection issues:**
- Check if port 5173 is blocked by firewall
- Verify CORS settings in `.env`
- Check browser console for connection errors

**Streamer.bot commands not working:**
- Verify HTTP request format matches API documentation
- Check server logs for request errors
- Ensure track IDs are correct format

## 📄 License

ISC License - Free for personal and commercial use.

## 🤝 Contributing

This is a local-only streaming solution. Feel free to fork and modify for your needs!

### Development Setup
1. Fork the repository
2. Create a feature branch
3. Make your changes with proper TypeScript types
4. Test thoroughly with your music library  
5. Submit a pull request

---

**🎵 Happy Streaming! 🎵**
