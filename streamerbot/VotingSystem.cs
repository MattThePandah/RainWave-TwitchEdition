using System;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;
using Newtonsoft.Json;
using System.Collections.Generic;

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
            
            CPH.LogInfo($"Vote command received: {rawInput} from {userName}");
            
            // Parse command
            if (rawInput.StartsWith("!vote "))
            {
                string query = rawInput.Substring(6).Trim();
                return StartVoteWithQuery(query, userId, userName);
            }
            else if (rawInput == "!vote")
            {
                return StartRandomGameVote();
            }
            else if (rawInput.StartsWith("!pick "))
            {
                string choice = rawInput.Substring(6).Trim();
                return CastVote(choice, userId, userName);
            }
            else if (rawInput == "!votestatus")
            {
                return ShowVoteStatus();
            }
            else if (rawInput == "!stopvote" && IsModerator())
            {
                return StopVote();
            }
            
            return false;
        }
        catch (Exception ex)
        {
            CPH.LogError($"Vote command error: {ex.Message}");
            return false;
        }
    }
    
    private bool StartVoteWithQuery(string query, string userId, string userName)
    {
        try
        {
            var payload = new
            {
                query = query,
                duration = 60, // 60 seconds
                userId = userId,
                userName = userName
            };
            
            string json = JsonConvert.SerializeObject(payload);
            var content = new StringContent(json, Encoding.UTF8, "application/json");
            
            var response = client.PostAsync($"{BASE_URL}/api/streamerbot/vote", content).Result;
            string result = response.Content.ReadAsStringAsync().Result;
            
            if (response.IsSuccessStatusCode)
            {
                var data = JsonConvert.DeserializeObject<VoteStartResponse>(result);
                
                if (data.ok)
                {
                    string message = $"🗳️ Vote started! {data.message}";
                    if (data.vote?.candidates != null)
                    {
                        message += "\n📋 Options:";
                        for (int i = 0; i < data.vote.candidates.Count && i < 5; i++)
                        {
                            var candidate = data.vote.candidates[i];
                            string title = candidate.title ?? candidate.game ?? "Unknown";
                            string artist = candidate.artist ?? candidate.platform ?? "";
                            message += $"\n{i + 1}. {title}" + (string.IsNullOrEmpty(artist) ? "" : $" - {artist}");
                        }
                        message += "\n💬 Type !pick <number> to vote!";
                    }
                    
                    CPH.SendMessage(message, true);
                    return true;
                }
                else
                {
                    CPH.SendMessage($"❌ {data.message}", true);
                    return false;
                }
            }
            else
            {
                CPH.LogError($"Vote start failed: {response.StatusCode} - {result}");
                CPH.SendMessage("❌ Failed to start vote", true);
                return false;
            }
        }
        catch (Exception ex)
        {
            CPH.LogError($"StartVoteWithQuery error: {ex.Message}");
            CPH.SendMessage("❌ Vote system error", true);
            return false;
        }
    }
    
    private bool StartRandomGameVote()
    {
        try
        {
            var response = client.PostAsync($"{BASE_URL}/api/vote/startGame", null).Result;
            string result = response.Content.ReadAsStringAsync().Result;
            
            if (response.IsSuccessStatusCode)
            {
                var data = JsonConvert.DeserializeObject<VoteStartResponse>(result);
                
                if (data.ok && data.vote?.candidates != null)
                {
                    string message = "🎮 Game vote started!\n📋 Choose a game:";
                    for (int i = 0; i < data.vote.candidates.Count; i++)
                    {
                        var candidate = data.vote.candidates[i];
                        string gameName = candidate.game ?? "Unknown Game";
                        string platform = candidate.platform ?? "";
                        message += $"\n{i + 1}. {gameName}" + (string.IsNullOrEmpty(platform) ? "" : $" ({platform})");
                    }
                    message += "\n💬 Type !pick <number> to vote!";
                    
                    CPH.SendMessage(message, true);
                    return true;
                }
                else
                {
                    CPH.SendMessage("❌ No games available for voting", true);
                    return false;
                }
            }
            else
            {
                CPH.LogError($"Random game vote failed: {response.StatusCode} - {result}");
                CPH.SendMessage("❌ Failed to start game vote", true);
                return false;
            }
        }
        catch (Exception ex)
        {
            CPH.LogError($"StartRandomGameVote error: {ex.Message}");
            CPH.SendMessage("❌ Vote system error", true);
            return false;
        }
    }
    
    private bool CastVote(string choice, string userId, string userName)
    {
        try
        {
            // Get current vote status
            var statusResponse = client.GetAsync($"{BASE_URL}/api/vote").Result;
            string statusResult = statusResponse.Content.ReadAsStringAsync().Result;
            
            if (!statusResponse.IsSuccessStatusCode)
            {
                CPH.SendMessage("❌ No active vote", true);
                return false;
            }
            
            var status = JsonConvert.DeserializeObject<VoteStatusResponse>(statusResult);
            if (status.vote == null)
            {
                CPH.SendMessage("❌ No active vote", true);
                return false;
            }
            
            // Parse choice (1-based index)
            string targetId = null;
            string choiceName = "";
            
            if (int.TryParse(choice, out int index))
            {
                if (index > 0 && index <= status.vote.candidates.Count)
                {
                    var candidate = status.vote.candidates[index - 1];
                    targetId = candidate.trackId ?? candidate.gameKey;
                    choiceName = candidate.title ?? candidate.game ?? $"Option {index}";
                }
                else
                {
                    CPH.SendMessage($"❌ Invalid choice. Pick 1-{status.vote.candidates.Count}", true);
                    return false;
                }
            }
            else
            {
                CPH.SendMessage("❌ Please use a number (e.g., !pick 1)", true);
                return false;
            }
            
            if (string.IsNullOrEmpty(targetId))
            {
                CPH.SendMessage("❌ Invalid choice", true);
                return false;
            }
            
            // Cast the vote
            var payload = new
            {
                trackId = targetId,
                userId = userId,
                userName = userName
            };
            
            string json = JsonConvert.SerializeObject(payload);
            var content = new StringContent(json, Encoding.UTF8, "application/json");
            
            var response = client.PostAsync($"{BASE_URL}/api/vote", content).Result;
            string result = response.Content.ReadAsStringAsync().Result;
            
            if (response.IsSuccessStatusCode)
            {
                var data = JsonConvert.DeserializeObject<VoteCastResponse>(result);
                if (data.ok)
                {
                    CPH.SendMessage($"✅ {userName} voted for: {choiceName}", true);
                    return true;
                }
                else
                {
                    string errorMsg = data.error == "Vote has ended" ? "⏰ Vote has ended" : 
                                    data.error == "Invalid candidate" ? "❌ Invalid choice" :
                                    "❌ Vote failed";
                    CPH.SendMessage(errorMsg, true);
                    return false;
                }
            }
            else
            {
                CPH.LogError($"Cast vote failed: {response.StatusCode} - {result}");
                CPH.SendMessage("❌ Vote failed", true);
                return false;
            }
        }
        catch (Exception ex)
        {
            CPH.LogError($"CastVote error: {ex.Message}");
            CPH.SendMessage("❌ Vote system error", true);
            return false;
        }
    }
    
    private bool ShowVoteStatus()
    {
        try
        {
            var response = client.GetAsync($"{BASE_URL}/api/vote").Result;
            string result = response.Content.ReadAsStringAsync().Result;
            
            if (!response.IsSuccessStatusCode)
            {
                CPH.SendMessage("❌ No active vote", true);
                return false;
            }
            
            var status = JsonConvert.DeserializeObject<VoteStatusResponse>(result);
            if (status.vote == null)
            {
                CPH.SendMessage("📊 No active vote", true);
                return false;
            }
            
            long timeLeft = Math.Max(0, status.vote.endsAt - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            int secondsLeft = (int)(timeLeft / 1000);
            
            string message = $"📊 Vote Status ({secondsLeft}s remaining):";
            
            var sortedCounts = new List<KeyValuePair<int, VoteCandidate>>();
            for (int i = 0; i < status.vote.candidates.Count; i++)
            {
                var candidate = status.vote.candidates[i];
                string key = candidate.trackId ?? candidate.gameKey ?? "";
                int votes = status.vote.counts.ContainsKey(key) ? status.vote.counts[key] : 0;
                sortedCounts.Add(new KeyValuePair<int, VoteCandidate>(votes, candidate));
            }
            
            sortedCounts.Sort((a, b) => b.Key.CompareTo(a.Key));
            
            for (int i = 0; i < sortedCounts.Count; i++)
            {
                var item = sortedCounts[i];
                string name = item.Value.title ?? item.Value.game ?? $"Option {i + 1}";
                message += $"\n{i + 1}. {name} ({item.Key} votes)";
            }
            
            CPH.SendMessage(message, true);
            return true;
        }
        catch (Exception ex)
        {
            CPH.LogError($"ShowVoteStatus error: {ex.Message}");
            return false;
        }
    }
    
    private bool StopVote()
    {
        try
        {
            var payload = new { action = "stopVote" };
            string json = JsonConvert.SerializeObject(payload);
            var content = new StringContent(json, Encoding.UTF8, "application/json");
            
            var response = client.PostAsync($"{BASE_URL}/hooks/command", content).Result;
            string result = response.Content.ReadAsStringAsync().Result;
            
            if (response.IsSuccessStatusCode)
            {
                CPH.SendMessage("🛑 Vote stopped by moderator", true);
                return true;
            }
            else
            {
                CPH.SendMessage("❌ Failed to stop vote", true);
                return false;
            }
        }
        catch (Exception ex)
        {
            CPH.LogError($"StopVote error: {ex.Message}");
            return false;
        }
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

// Data classes for JSON deserialization
public class VoteStartResponse
{
    public bool ok { get; set; }
    public string message { get; set; }
    public VoteData vote { get; set; }
}

public class VoteStatusResponse
{
    public VoteData vote { get; set; }
}

public class VoteCastResponse
{
    public bool ok { get; set; }
    public string error { get; set; }
}

public class VoteData
{
    public string mode { get; set; }
    public List<VoteCandidate> candidates { get; set; }
    public Dictionary<string, int> counts { get; set; }
    public long endsAt { get; set; }
}

public class VoteCandidate
{
    public string trackId { get; set; }
    public string gameKey { get; set; }
    public string title { get; set; }
    public string artist { get; set; }
    public string game { get; set; }
    public string platform { get; set; }
}