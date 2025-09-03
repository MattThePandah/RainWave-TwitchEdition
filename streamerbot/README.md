# StreamerBot Integration for Rainwave-TwitchEdition

This folder contains C# code files for integrating the Rainwave music system with StreamerBot.

## Files

### VotingSystem.cs
Complete voting system integration with chat commands:
- `!vote <search>` - Start a vote with search query (e.g., `!vote mario`)
- `!vote` - Start a random game vote
- `!pick <number>` - Vote for an option (e.g., `!pick 1`)
- `!votestatus` - Show current vote results
- `!stopvote` - Stop current vote (moderators only)

### MusicCommands.cs
General music system commands:
- `!request <song>` or `!sr <song>` - Request a song
- `!nowplaying` or `!np` - Show currently playing track
- `!queue` - Show upcoming tracks in queue
- `!skip` - Skip current track (moderators only)
- `!search <query>` - Search for tracks

## Setup Instructions

### 1. StreamerBot Configuration

1. Open StreamerBot
2. Go to the **Actions** tab
3. Click **Add Action**

### 2. For Voting System

1. Name the action "Music Voting System"
2. Add a **Chat Message** trigger:
   - Pattern: `^!(vote|pick|votestatus|stopvote)`
   - Enable "Message Starts With"
3. Add **Execute C# Code** sub-action:
   - Copy the entire contents of `VotingSystem.cs`
   - Make sure `Newtonsoft.Json` is referenced

### 3. For Music Commands

1. Name the action "Music Commands"
2. Add a **Chat Message** trigger:
   - Pattern: `^!(request|sr|nowplaying|np|queue|skip|search)`
   - Enable "Message Starts With"
3. Add **Execute C# Code** sub-action:
   - Copy the entire contents of `MusicCommands.cs`
   - Make sure `Newtonsoft.Json` is referenced

### 4. Configuration

Update the `BASE_URL` constant in both files if your server runs on a different port:
```csharp
private const string BASE_URL = "http://localhost:5173"; // Change port if needed
```

## Available Chat Commands

### Voting Commands
- `!vote zelda` - Start vote for Zelda-related tracks
- `!vote mario` - Start vote for Mario-related tracks  
- `!vote` - Start random game vote (3 random games)
- `!pick 1` - Vote for option 1
- `!pick 2` - Vote for option 2
- `!votestatus` - Show current vote status and time remaining
- `!stopvote` - Stop current vote (mods only)

### Music Commands
- `!request Final Fantasy` - Request a Final Fantasy track
- `!sr pokemon` - Request a Pokemon track (short form)
- `!nowplaying` - Show what's currently playing
- `!np` - Show current track (short form)
- `!queue` - Show next 5 tracks in queue
- `!skip` - Skip current track (mods only)
- `!search sonic` - Search for Sonic tracks

## Features

### Voting System
- **Automatic timing**: Votes run for 60 seconds by default
- **Real-time updates**: Shows live vote counts
- **Tie handling**: Random selection among tied winners
- **User management**: Tracks who voted for what
- **Moderator controls**: Mods can stop votes early

### Music System
- **Smart search**: Finds tracks by title, artist, game, or platform
- **Request cooldowns**: Prevents spam requests
- **Queue management**: Shows upcoming tracks and requesters
- **Now playing**: Displays current track with progress
- **Moderation**: Skip controls for mods

### Error Handling
- **Connection errors**: Graceful handling of server unavailability
- **Invalid commands**: Clear error messages for users
- **Rate limiting**: Respects server-side cooldowns
- **Logging**: Detailed logs for troubleshooting

## Server Endpoints Used

The code communicates with these Rainwave server endpoints:

### Voting
- `POST /api/streamerbot/vote` - Start vote with search
- `POST /api/vote/startGame` - Start random game vote
- `POST /api/vote` - Cast a vote
- `GET /api/vote` - Get vote status
- `POST /hooks/command` - Stop vote

### Music
- `POST /api/streamerbot/queue` - Request song
- `GET /api/streamerbot/now` - Get now playing
- `GET /api/queue` - Get queue
- `POST /api/streamerbot/skip` - Skip track
- `GET /api/streamerbot/search/{query}` - Search tracks

## Troubleshooting

### Common Issues

1. **"Vote system error" or "Request system error"**
   - Check that the Rainwave server is running on the correct port
   - Verify the `BASE_URL` matches your server address

2. **"No active vote"**
   - Start a vote first with `!vote` or `!vote <search>`
   - Check that the previous vote hasn't expired

3. **"Request failed"**
   - Make sure you have music files in the configured music directory
   - Try searching first with `!search <query>` to see available tracks

4. **Commands not responding**
   - Check StreamerBot logs for C# compilation errors
   - Verify the regex patterns match your commands
   - Ensure `Newtonsoft.Json` is properly referenced

### Debug Mode

Enable detailed logging by checking StreamerBot's C# action logs:
1. Right-click the action
2. Select "View Logs"
3. Look for error messages and HTTP response codes

## Customization

### Changing Vote Duration
In `VotingSystem.cs`, modify:
```csharp
duration = 60, // Change to desired seconds
```

### Changing Search Limits
In `MusicCommands.cs`, modify:
```csharp
.GetAsync($"{BASE_URL}/api/streamerbot/search/{Uri.EscapeDataString(query)}?limit=5")
// Change limit=5 to desired number
```

### Adding Custom Commands
Add new command patterns to the regex and implement handlers following the existing pattern.