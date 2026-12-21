// dotnet run --project test/WinUiReceipt
// Uses disposable local files. No desktop, DSH process or model is needed.
using DshNotifyCard;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using Outcome = DshNotifyCard.ApprovalReceipt.Outcome;

// Use the production codec and stdio handles as the peer of the isolated
// Cordis/ApprovalService integration test. No WinUI window or tool is invoked.
if (args is ["--integration", var payload, var decision])
{
    using var json = JsonDocument.Parse(Convert.FromBase64String(payload));
    var frame = json.RootElement;
    string Read(string key) => frame.GetProperty(key).GetString() ?? throw new InvalidDataException(key);
    if (Read("resultChannel") != "stdio" || !frame.GetProperty("ack").GetBoolean()
        || Read("kind") != "auto-review-approval" || Read("toolName") != "demo"
        || decision is not ("allow" or "reject" or "dismiss")) throw new InvalidDataException("test frame");
    var nonce = Read("nonce");
    var encoded = ApprovalReceipt.EncodeAction(Read("id"), Read("tag"), nonce, decision);
    if (!ApprovalReceipt.WriteToPipe(Console.OpenStandardOutput(), encoded)) throw new IOException("stdout unavailable");
    if (decision != "dismiss" && await ApprovalReceipt.ReadPipeAsync(Console.OpenStandardInput(), nonce, decision) != Outcome.Accepted)
        throw new InvalidDataException("unconfirmed decision");
    return;
}

// Test the actual inherited Windows handles without opening WinUI.
if (args is ["--pipe"])
{
    if (!ApprovalReceipt.WriteToPipe(Console.OpenStandardOutput(), Encoding.UTF8.GetBytes("确认\n")))
        throw new Exception("stdout unavailable");
    var answer = await ApprovalReceipt.ReadPipeAsync(Console.OpenStandardInput(), "this-card", "allow");
    if (answer != Outcome.Accepted) throw new Exception($"stdin ACK {answer}");
    return;
}

var spool = Path.Combine(Path.GetTempPath(), $"notification-probe-{Guid.NewGuid():N}.jsonl");
var ack = spool + ".ack";

async Task Verify(string name, string action, string? content, Outcome expected)
{
    if (content is not null) File.WriteAllText(ack, content);
    var actual = await ApprovalReceipt.WaitAsync(spool, "this-card", action, timeoutMs: 120);
    if (actual != expected) throw new Exception($"{name} got {actual}, expected {expected}");
    bool shouldRemain = content is not null && expected == Outcome.Unconfirmed;
    if (File.Exists(ack) != shouldRemain) throw new Exception($"{name} consumed the wrong receipt");
    File.Delete(ack);
    Console.WriteLine($"ok {name}");
}

try
{
    const string allowed = """{"nonce":"this-card","action":"allow","status":"accepted"}""";
    await Verify("allow", "allow", allowed, Outcome.Accepted);
    await Verify("reject", "reject", """{"nonce":"this-card","action":"reject","status":"accepted"}""", Outcome.Accepted);
    await Verify("stale", "allow", """{"nonce":"this-card","action":"allow","status":"stale"}""", Outcome.Stale);
    await Verify("opposite decision", "reject", allowed, Outcome.Unconfirmed);
    await Verify("other card", "allow", allowed.Replace("this-card", "next-card"), Outcome.Unconfirmed);
    await Verify("other action", "open", allowed.Replace("allow", "open"), Outcome.Unconfirmed);
    await Verify("unrecognized status", "allow", allowed.Replace("accepted", "pending"), Outcome.Unconfirmed);
    await Verify("missing", "allow", null, Outcome.Unconfirmed);
    await Verify("invalid shape", "allow", """{"nonce":[],"action":null}""", Outcome.Unconfirmed);
    await Verify("invalid JSON", "allow", "{", Outcome.Unconfirmed);

    File.WriteAllText(ack, "{");
    var pending = ApprovalReceipt.WaitAsync(spool, "this-card", "allow");
    await Task.Delay(100);
    File.WriteAllText(ack, allowed);
    if (await pending != Outcome.Accepted || File.Exists(ack)) throw new Exception("did not recover from partial write");
    Console.WriteLine("ok partial write");

    using var pipe = new MemoryStream();
    byte[] bytes = Encoding.UTF8.GetBytes(allowed + "\n");
    if (ApprovalReceipt.WriteToPipe(Stream.Null, bytes)) throw new Exception("missing handle accepted");
    Console.WriteLine("ok invalid handle falls back to file");
    if (!ApprovalReceipt.WriteToPipe(pipe, bytes) || !pipe.ToArray().SequenceEqual(bytes)) throw new Exception("incorrect frame");
    Console.WriteLine("ok UTF8 pipe write");
    pipe.Position = 0;
    if (await ApprovalReceipt.ReadPipeAsync(pipe, "this-card", "allow") != Outcome.Accepted) throw new Exception("valid ACK rejected");
    Console.WriteLine("ok pipe accepted");
    pipe.Position = 0;
    if (await ApprovalReceipt.ReadPipeAsync(pipe, "this-card", "reject") != Outcome.Unconfirmed) throw new Exception("wrong action");
    Console.WriteLine("ok pipe action mismatch");
    pipe.Position = 0;
    if (await ApprovalReceipt.ReadPipeAsync(pipe, "other-card", "allow") != Outcome.Unconfirmed) throw new Exception("wrong nonce");
    Console.WriteLine("ok pipe nonce mismatch");
    if (await ApprovalReceipt.ReadPipeAsync(pipe, "this-card", "allow") != Outcome.Unconfirmed) throw new Exception("end of stream");
    Console.WriteLine("ok pipe EOF");
    using var late = new MemoryStream(Encoding.UTF8.GetBytes(allowed.Replace("accepted", "stale") + "\n"));
    if (await ApprovalReceipt.ReadPipeAsync(late, "this-card", "allow") != Outcome.Stale) throw new Exception("stale ACK");
    Console.WriteLine("ok pipe stale");

    var start = new ProcessStartInfo("dotnet")
    {
        UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
        RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8,
        StandardInputEncoding = new UTF8Encoding(false),
        ArgumentList = { typeof(ApprovalReceipt).Assembly.Location, "--pipe" }
    };
    using var child = Process.Start(start) ?? throw new Exception("cannot start pipe probe");
    var response = await child.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(10));
    if (response != "确认") throw new Exception("stdout payload");
    await child.StandardInput.WriteLineAsync(allowed);
    child.StandardInput.Close();
    await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
    if (child.ExitCode != 0) throw new Exception($"pipe probe failed {child.ExitCode}");
    Console.WriteLine("ok child process round trip");
}
finally
{
    File.Delete(ack);
}
