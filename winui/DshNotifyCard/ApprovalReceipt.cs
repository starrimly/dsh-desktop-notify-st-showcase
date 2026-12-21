using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace DshNotifyCard;

// Spooling a decision and the host accepting it are separate events. A card
// may report acceptance only for its own nonce and the exact button pressed.
internal static class ApprovalReceipt
{
    internal enum Outcome { Unconfirmed, Accepted, Stale }

    internal static byte[] EncodeAction(string id, string tag, string nonce, string action, string? value = null)
    {
        var frame = new
        {
            schema = 2, type = "popup-action", id, tag, nonce, action,
            input = action == "submit" ? value : null,
            at = DateTime.UtcNow.ToString("o"), surface = "winui3",
        };
        return Encoding.UTF8.GetBytes(JsonSerializer.Serialize(frame) + "\n");
    }

    internal static bool WriteToPipe(Stream output, byte[] bytes)
    {
        if (output == Stream.Null || !output.CanWrite) return false;
        output.Write(bytes, 0, bytes.Length);
        output.Flush();
        return true;
    }

    internal static async Task<Outcome> ReadPipeAsync(Stream input, string nonce, string action, int timeoutMs = 2500)
    {
        if (input == Stream.Null || !input.CanRead || string.IsNullOrEmpty(nonce) || action is not ("allow" or "reject"))
            return Outcome.Unconfirmed;
        try
        {
            // On Windows, inherited stdio handles can perform blocking reads even on
            // the first ReadAsync. Keep the dispatcher free and bound the wait.
            return await Task.Run(() =>
            {
                using var reader = new StreamReader(input, Encoding.UTF8, false, 512, leaveOpen: true);
                return Parse(reader.ReadLine() ?? "", nonce, action);
            }).WaitAsync(TimeSpan.FromMilliseconds(timeoutMs)).ConfigureAwait(false);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException or TimeoutException)
        {
            return Outcome.Unconfirmed;
        }
    }

    private static Outcome Parse(string content, string nonce, string action)
    {
        using var json = JsonDocument.Parse(content);
        var item = json.RootElement;
        if (item.ValueKind != JsonValueKind.Object ||
            !item.TryGetProperty("nonce", out var token) || token.ValueKind != JsonValueKind.String || !token.ValueEquals(nonce) ||
            !item.TryGetProperty("action", out var decision) || decision.ValueKind != JsonValueKind.String || !decision.ValueEquals(action) ||
            !item.TryGetProperty("status", out var status) || status.ValueKind != JsonValueKind.String)
            return Outcome.Unconfirmed;
        return status.GetString() switch
        {
            "accepted" => Outcome.Accepted,
            "stale" => Outcome.Stale,
            _ => Outcome.Unconfirmed,
        };
    }

    internal static async Task<Outcome> WaitAsync(string spool, string nonce, string action, int timeoutMs = 2500)
    {
        if (string.IsNullOrEmpty(nonce) || action is not ("allow" or "reject")) return Outcome.Unconfirmed;
        string path = spool + ".ack";
        var elapsed = Stopwatch.StartNew();
        do
        {
            try
            {
                if (File.Exists(path))
                {
                    string content = await File.ReadAllTextAsync(path).ConfigureAwait(false);
                    var outcome = Parse(content, nonce, action);
                    if (outcome != Outcome.Unconfirmed)
                    {
                        try { File.Delete(path); }
                        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { /* host cleanup */ }
                        return outcome;
                    }
                }
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
            {
                // A concurrent write may still be in progress. Never send another decision.
            }
            await Task.Delay(60).ConfigureAwait(false);
        } while (elapsed.ElapsedMilliseconds < timeoutMs);
        return Outcome.Unconfirmed;
    }
}
