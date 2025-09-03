using System;
using System.Net.Http;
using System.Text;
using Newtonsoft.Json;

public class CPHInline
{
    private static readonly HttpClient client = new HttpClient();
    private const string BASE_URL = "http://localhost:5173"; // Adjust port if needed

    public bool Execute()
    {
        try
        {
            string rawInput = args["rawInput"]?.ToString()?.Trim() ?? "";
            string userId = args["userId"]?.ToString() ?? "";
            string userName = args["userName"]?.ToString() ?? args["user"]?.ToString() ?? "";
            
            CPH.LogInfo($"Music command received: {rawInput} from {userName}");
            
            // Parse command
            if (rawInput.StartsWith("!request ") || rawInput.StartsWith("!sr "))
            {
                string query = rawInput.StartsWith("!request ") ? rawInput.Substring(9).Trim() : rawInput.Substring(4).Trim();
                return RequestSong(query, userId, userName);
            }
            else if (rawInput == "!nowplaying" || rawInput == "!np")
            {
                return ShowNowPlaying();
            }
            else if (rawInput == "!queue")
            {
                return ShowQueue();
            }
            else if (rawInput == "!skip" && IsModerator())
            {
                return SkipTrack();
            }
            else if (rawInput.StartsWith("!search "))
            {
                string query = rawInput.Substring(8).Trim();
                return SearchTracks(query);
            }
            
            return false;
        }
        catch (Exception ex)
        {
            CPH.LogError($"Music command error: {ex.Message}");
            return false;
        }
    }
    
    private bool RequestSong(string query, string userId, string userName)
    {
        try
        {
            var payload = new
            {
                query = query,
                userId = userId,
                userName = userName,
                priority = "low"
            };
            
            string json = JsonConvert.SerializeObject(payload);
            var content = new StringContent(json, Encoding.UTF8, "application/json");
            
            var response = client.PostAsync($"{BASE_URL}/api/streamerbot/queue", content).Result;
            string result = response.Content.ReadAsStringAsync().Result;
            
            if (response.IsSuccessStatusCode)
            {
                var data = JsonConvert.DeserializeObject<RequestResponse>(result);
                
                if (data.ok)
                {
                    CPH.SendMessage($"✅ {data.message}", true);
                    return true;
                }
                else
                {
                    string errorMsg = data.error == "cooldown" ? 
                        $"⏰ {data.message}" : 
                        $"❌ {data.message ?? "Request failed"}";
                    CPH.SendMessage(errorMsg, true);
                    return false;
                }
            }
            else if (response.StatusCode == System.Net.HttpStatusCode.NotFound)
            {
                CPH.SendMessage($"❌ No tracks found matching \"{query}\"", true);
                return false;
            }
            else
            {
                CPH.LogError($"Request failed: {response.StatusCode} - {result}");
                CPH.SendMessage("❌ Request failed", true);
                return false;
            }
        }
        catch (Exception ex)
        {
            CPH.LogError($"RequestSong error: {ex.Message}");
            CPH.SendMessage("❌ Request system error", true);
            return false;
        }
    }
    
    private bool ShowNowPlaying()
    {
        try
        {
            var response = client.GetAsync($"{BASE_URL}/api/streamerbot/now").Result;
            string result = response.Content.ReadAsStringAsync().Result;
            
            if (response.IsSuccessStatusCode)
            {
                var data = JsonConvert.DeserializeObject<NowPlayingResponse>(result);
                
                if (data.ok && data.nowPlaying != null)
                {
                    var np = data.nowPlaying;
                    string message = $"🎵 Now Playing: {np.title} by {np.artist}";
                    
                    if (!string.IsNullOrEmpty(np.album))
                    {
                        message += $" [{np.album}]";
                    }
                    
                    if (!string.IsNullOrEmpty(np.requestedBy))
                    {
                        message += $" | Requested by: {np.requestedBy}";
                    }
                    
                    if (np.duration > 0 && np.progress > 0)
                    {
                        int progressSec = np.progress / 1000;
                        int durationSec = np.duration / 1000;
                        message += $" | {FormatTime(progressSec)}/{FormatTime(durationSec)}";
                    }
                    
                    CPH.SendMessage(message, true);
                    return true;
                }
                else
                {
                    CPH.SendMessage("🔇 Nothing is currently playing", true);
                    return false;
                }
            }
            else
            {
                CPH.SendMessage("❌ Unable to get current track info", true);
                return false;
            }
        }
        catch (Exception ex)
        {
            CPH.LogError($"ShowNowPlaying error: {ex.Message}");
            return false;
        }
    }
    
    private bool ShowQueue()
    {
        try
        {
            var response = client.GetAsync($"{BASE_URL}/api/queue").Result;
            string result = response.Content.ReadAsStringAsync().Result;
            
            if (response.IsSuccessStatusCode)
            {
                var data = JsonConvert.DeserializeObject<QueueResponse>(result);
                
                if (data.queue != null && data.queue.Count > 0)
                {
                    string message = $"📋 Queue ({data.queue.Count} tracks):";
                    
                    int displayCount = Math.Min(5, data.queue.Count);
                    for (int i = 0; i < displayCount; i++)
                    {
                        var item = data.queue[i];
                        string requester = !string.IsNullOrEmpty(item.requestedBy) ? $" [{item.requestedBy}]" : "";
                        message += $"\n{i + 1}. {item.title} - {item.artist}{requester}";
                    }
                    
                    if (data.queue.Count > 5)
                    {
                        message += $"\n...and {data.queue.Count - 5} more tracks";
                    }
                    
                    CPH.SendMessage(message, true);
                    return true;
                }
                else
                {
                    CPH.SendMessage("📋 Queue is empty", true);
                    return false;
                }
            }
            else
            {
                CPH.SendMessage("❌ Unable to get queue info", true);
                return false;
            }
        }
        catch (Exception ex)
        {
            CPH.LogError($"ShowQueue error: {ex.Message}");
            return false;
        }
    }
    
    private bool SkipTrack()
    {
        try
        {
            var response = client.PostAsync($"{BASE_URL}/api/streamerbot/skip", null).Result;
            string result = response.Content.ReadAsStringAsync().Result;
            
            if (response.IsSuccessStatusCode)
            {
                var data = JsonConvert.DeserializeObject<SkipResponse>(result);
                
                if (data.ok && data.nowPlaying != null)
                {
                    string message = $"⏭️ Skipped! Now playing: {data.nowPlaying.title} by {data.nowPlaying.artist}";
                    CPH.SendMessage(message, true);
                    return true;
                }
                else
                {
                    CPH.SendMessage("⏭️ Track skipped", true);
                    return true;
                }
            }
            else
            {
                CPH.SendMessage("❌ Skip failed", true);
                return false;
            }
        }
        catch (Exception ex)
        {
            CPH.LogError($"SkipTrack error: {ex.Message}");
            return false;
        }
    }
    
    private bool SearchTracks(string query)
    {
        try
        {
            var response = client.GetAsync($"{BASE_URL}/api/streamerbot/search/{Uri.EscapeDataString(query)}?limit=5").Result;
            string result = response.Content.ReadAsStringAsync().Result;
            
            if (response.IsSuccessStatusCode)
            {
                var data = JsonConvert.DeserializeObject<SearchResponse>(result);
                
                if (data.ok && data.tracks != null && data.tracks.Count > 0)
                {
                    string message = $"🔍 Search results for \"{query}\" ({data.count} found):";
                    
                    for (int i = 0; i < Math.Min(5, data.tracks.Count); i++)
                    {
                        var track = data.tracks[i];
                        message += $"\n{i + 1}. {track.title} - {track.artist}";
                        if (!string.IsNullOrEmpty(track.album))
                        {
                            message += $" [{track.album}]";
                        }
                    }
                    
                    message += "\nUse !request <song name> to add to queue";
                    
                    CPH.SendMessage(message, true);
                    return true;
                }
                else
                {
                    CPH.SendMessage($"❌ No tracks found for \"{query}\"", true);
                    return false;
                }
            }
            else
            {
                CPH.SendMessage("❌ Search failed", true);
                return false;
            }
        }
        catch (Exception ex)
        {
            CPH.LogError($"SearchTracks error: {ex.Message}");
            return false;
        }
    }
    
    private string FormatTime(int seconds)
    {
        int minutes = seconds / 60;
        int secs = seconds % 60;
        return $"{minutes}:{secs:00}";
    }
    
    private bool IsModerator()
    {
        try
        {
            bool isMod = args.ContainsKey("isModerator") && (bool)args["isModerator"];
            bool isBroadcaster = args.ContainsKey("isBroadcaster") && (bool)args["isBroadcaster"];
            return isMod || isBroadcaster;
        }
        catch
        {
            return false;
        }
    }
}

// Response data classes
public class RequestResponse
{
    public bool ok { get; set; }
    public string message { get; set; }
    public string error { get; set; }
    public TrackInfo track { get; set; }
    public int queuePosition { get; set; }
}

public class NowPlayingResponse
{
    public bool ok { get; set; }
    public NowPlayingInfo nowPlaying { get; set; }
}

public class NowPlayingInfo
{
    public string id { get; set; }
    public string title { get; set; }
    public string artist { get; set; }
    public string album { get; set; }
    public int duration { get; set; }
    public int progress { get; set; }
    public string requestedBy { get; set; }
}

public class QueueResponse
{
    public System.Collections.Generic.List<QueueItem> queue { get; set; }
}

public class QueueItem
{
    public string title { get; set; }
    public string artist { get; set; }
    public string requestedBy { get; set; }
}

public class SkipResponse
{
    public bool ok { get; set; }
    public NowPlayingInfo nowPlaying { get; set; }
}

public class SearchResponse
{
    public bool ok { get; set; }
    public string query { get; set; }
    public int count { get; set; }
    public System.Collections.Generic.List<TrackInfo> tracks { get; set; }
}

public class TrackInfo
{
    public string id { get; set; }
    public string title { get; set; }
    public string artist { get; set; }
    public string album { get; set; }
    public int duration { get; set; }
    public string genre { get; set; }
}