// WiFiSense for Windows: one file that reads this laptop's Wi-Fi signal and shows the dashboard in the browser.
// It does the same job as laptop-wifi.mjs and wifi-signal.ps1, but needs nothing installed. Built by tools/package.ps1.
// It reads signal strength only. Network names are never read, addresses are scrambled, and nothing leaves this computer.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("WiFiSense")]
[assembly: AssemblyProduct("WiFiSense")]
[assembly: AssemblyDescription("Shows this laptop's Wi-Fi signal in the WiFiSense dashboard")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

static class Program {
  public const string Site = "https://wifisense-lilac.vercel.app";
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

  [STAThread] static void Main(string[] args) {
    CultureInfo.DefaultThreadCurrentCulture = Thread.CurrentThread.CurrentCulture = CultureInfo.InvariantCulture;      // numbers in messages always use a point
    int port = 8099; bool quiet = args.Contains("--quiet");
    foreach (string a in args) { int p; if (int.TryParse(a, out p) && p > 0 && p < 65536) port = p; }
    SetProcessDPIAware(); Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
    string url = "http://localhost:" + port + "/#laptop";
    var server = new Server(port);
    for (int tries = 1; ; tries++) {
      try { server.Start(); break; }
      catch (SocketException) {
        if (AlreadyRunning(port)) { Open(url); return; }
        if (tries < 8) { Thread.Sleep(500); continue; }            // a copy that was just closed may still be letting go
        MessageBox.Show("Another program is using the connection WiFiSense needs (port " + port + "). Close it and try again.", "WiFiSense"); return;
      }
    }
    var reader = new Reader(server); reader.Start();
    if (!quiet) Open(url);
    Application.Run(new Window(reader, url));
  }
  public static void Open(string url) { try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { } }
  static bool AlreadyRunning(int port) {
    try { using (var c = new Decoder()) return c.DownloadString("http://127.0.0.1:" + port + "/").Contains("<title>WiFiSense</title>"); } catch { return false; }
  }
  class Decoder : WebClient {
    protected override WebRequest GetWebRequest(Uri u) { var r = (HttpWebRequest)base.GetWebRequest(u); r.Timeout = 3000; r.Proxy = null; r.AutomaticDecompression = DecompressionMethods.GZip; return r; }
  }
}

/* ---------- the window ---------- */

class Window : Form {
  static readonly Color Ink = Color.FromArgb(17, 17, 20), Gold = Color.FromArgb(224, 161, 80), Mute = Color.FromArgb(163, 163, 174), Edge = Color.FromArgb(74, 74, 85);
  public Window(Reader reader, string url) {
    AutoScaleDimensions = new SizeF(96, 96); AutoScaleMode = AutoScaleMode.Dpi;
    Text = "WiFiSense"; BackColor = Ink; ForeColor = Color.White; Font = new Font("Segoe UI", 10f); ClientSize = new Size(432, 216);
    FormBorderStyle = FormBorderStyle.FixedSingle; MaximizeBox = false; StartPosition = FormStartPosition.CenterScreen;
    try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
    var state = new Label { Location = new Point(24, 20), Size = new Size(392, 36), Font = new Font("Segoe UI Semibold", 13f), Text = "Starting" };
    var note = new Label { Location = new Point(24, 60), Size = new Size(392, 72), ForeColor = Mute, Text = "" };
    var open = Make("Open WiFiSense", new Point(24, 152), 176, true); open.Click += (s, e) => {
      if (reader.State == ReaderState.Blocked) Program.Open("ms-settings:privacy-location"); else Program.Open(url); };
    var stop = Make("Stop", new Point(212, 152), 88, false); stop.Click += (s, e) => Close();
    Controls.AddRange(new Control[] { state, note, open, stop }); AcceptButton = open;
    var tick = new System.Windows.Forms.Timer { Interval = 500 };
    tick.Tick += (s, e) => {
      switch (reader.State) {
        case ReaderState.Live: Set(state, "Reading your Wi-Fi, " + reader.Rssi + " dBm"); Set(note, "Keep this window open while you use WiFiSense in your browser. Your signal stays on this computer."); Set(open, "Open WiFiSense"); break;
        case ReaderState.Offline: Set(state, "Not connected to Wi-Fi"); Set(note, "Connect this laptop to Wi-Fi. WiFiSense starts by itself after that."); Set(open, "Open WiFiSense"); break;
        case ReaderState.Blocked: Set(state, "Windows is blocking Wi-Fi details"); Set(note, "Turn on Location services, and let desktop apps use your location. Windows requires this to read Wi-Fi signal."); Set(open, "Open settings"); break;
        case ReaderState.NoWifi: Set(state, "No Wi-Fi found on this computer"); Set(note, "WiFiSense needs a computer with Wi-Fi turned on."); break;
      }
    };
    tick.Start();
  }
  static void Set(Control c, string text) { if (c.Text != text) c.Text = text; }
  static Button Make(string text, Point at, int width, bool main) {
    var b = new Button { Text = text, Location = at, Size = new Size(width, 40), FlatStyle = FlatStyle.Flat, BackColor = main ? Gold : Ink, ForeColor = main ? Color.FromArgb(8, 8, 10) : Color.White, Cursor = Cursors.Hand };
    b.FlatAppearance.BorderSize = main ? 0 : 1; b.FlatAppearance.BorderColor = Edge; b.FlatAppearance.MouseOverBackColor = main ? Color.FromArgb(240, 184, 108) : Color.FromArgb(30, 30, 36); return b;
  }
  protected override void OnFormClosed(FormClosedEventArgs e) { base.OnFormClosed(e); Environment.Exit(0); }
}

/* ---------- reading and scoring the signal ---------- */

enum ReaderState { Starting, Live, Offline, Blocked, NoWifi }

class Reader {
  readonly Server server; readonly SwingMeter meter = new SwingMeter();
  volatile int rssi; volatile ReaderState state = ReaderState.Starting;
  public int Rssi { get { return rssi; } }
  public ReaderState State { get { return state; } }
  public Reader(Server s) { server = s; }
  public void Start() { new Thread(Run) { IsBackground = true }.Start(); }
  void Run() {
    WifiSignal near = null, ears = null;
    while (near == null) {                                        // Wi-Fi may be switched on later
      try { ears = new WifiSignal(); near = new WifiSignal(); } catch { near = null; state = ReaderState.NoWifi; Thread.Sleep(3000); }
    }
    ears.Listen(4000); long heardAt = Server.Now(), start = heardAt; string nets = null;
    while (true) {
      try {
        string fresh = ears.TakeNearby(); if (fresh != null) nets = fresh;
        int error, dbm = near.Rssi(out error); long now = Server.Now();
        if (dbm < 0) {
          heardAt = now; rssi = dbm; state = ReaderState.Live;
          long time = 0; int strength = 0; string[] h = ears.Heard.Split(' '); if (h.Length == 2) { long.TryParse(h[0], out time); int.TryParse(h[1], out strength); }
          meter.Push(now, dbm, time, strength);
          server.Send(string.Format("{{\"source\":\"rssi\",\"timestamp\":{0},\"rssi\":{1},\"subcarriers\":[{1}],\"motionScore\":0,\"fallFlag\":false,\"spreadDb\":{2:0.##},\"wideDb\":{3:0.##},\"quietDb\":{4:0.##},\"learningMs\":{5}{6}}}",
            now, dbm, meter.Spread, meter.Whole, meter.Quiet, meter.Left, string.IsNullOrEmpty(nets) ? "" : ",\"nets\":{" + nets + "}"));
          nets = null;
        } else if (error == 5) state = ReaderState.Blocked;
        else if (now - heardAt > 5000 && state != ReaderState.Offline) { state = ReaderState.Offline; meter.Gap(); }      // scanning blanks the signal for a moment, so only a long gap counts
      } catch { }
      Thread.Sleep(100);
    }
  }
}

/// How far the signal ranged in the last 6 seconds, and what range is normal when nobody moves. Same rules as SwingMeter in laptop-wifi.mjs.
class SwingMeter {
  readonly List<KeyValuePair<long, int>> seen = new List<KeyValuePair<long, int>>(); readonly List<int> ranges = new List<int>();
  long start = -1, noted, calmFrom, heardTime; int heardDbm; bool heard;
  public double Spread, Whole, Quiet; public long Left;
  public void Gap() { seen.Clear(); heard = false; }
  public void Push(long now, int dbm, long time, int strength) {
    if (start < 0) start = now;
    seen.Add(new KeyValuePair<long, int>(now, dbm)); while (now - seen[0].Key > 6000) seen.RemoveAt(0);
    if (time > 0 && strength < 0 && (!heard || time != heardTime)) { if (heard && Math.Abs(strength - heardDbm) <= 1) calmFrom = now; heard = true; heardTime = time; heardDbm = strength; }
    int whole = Range(seen); var late = seen.Where(s => s.Key >= calmFrom).ToList();
    if (now - noted >= 1000) { noted = now; ranges.Add(whole); if (ranges.Count > 180) ranges.RemoveAt(0); }
    int calm = ranges.OrderBy(r => r).ElementAt(ranges.Count / 3);
    Whole = whole; Spread = Range(late); Quiet = Math.Min(2, Math.Max(0.5, calm)); Left = Math.Max(0, 20000 - (now - start));
  }
  static int Range(List<KeyValuePair<long, int>> v) { return v.Count == 0 ? 0 : v.Max(s => s.Value) - v.Min(s => s.Value); }
}

/// Asks Windows for signal strength. Needs no admin rights and changes no settings.
class WifiSignal {
  [DllImport("wlanapi.dll")] static extern int WlanOpenHandle(uint v, IntPtr r, out uint n, out IntPtr h);
  [DllImport("wlanapi.dll")] static extern int WlanCloseHandle(IntPtr h, IntPtr r);
  [DllImport("wlanapi.dll")] static extern int WlanEnumInterfaces(IntPtr h, IntPtr r, out IntPtr l);
  [DllImport("wlanapi.dll")] static extern int WlanQueryInterface(IntPtr h, ref Guid g, int op, IntPtr r, out int size, out IntPtr data, IntPtr t);
  [DllImport("wlanapi.dll")] static extern void WlanFreeMemory(IntPtr p);
  [DllImport("wlanapi.dll")] static extern int WlanScan(IntPtr h, ref Guid g, IntPtr s, IntPtr i, IntPtr r);
  [DllImport("wlanapi.dll")] static extern int WlanGetNetworkBssList(IntPtr h, ref Guid g, IntPtr s, int t, bool sec, IntPtr r, out IntPtr l);
  readonly IntPtr handle; Guid id;
  public WifiSignal() {
    uint n; IntPtr list;
    if (WlanOpenHandle(2, IntPtr.Zero, out n, out handle) != 0) throw new Exception("Windows Wi-Fi service is not available");
    if (WlanEnumInterfaces(handle, IntPtr.Zero, out list) != 0) { WlanCloseHandle(handle, IntPtr.Zero); throw new Exception("Windows Wi-Fi service is not available"); }
    int count = Marshal.ReadInt32(list); bool found = false;
    for (int i = 0; i < count; i++) {                       // each entry: GUID (16), name (512), state (4)
      IntPtr e = new IntPtr(list.ToInt64() + 8 + i * 532);
      byte[] b = new byte[16]; Marshal.Copy(e, b, 0, 16);
      if (!found || Marshal.ReadInt32(e, 528) == 1) { id = new Guid(b); found = true; }
    }
    WlanFreeMemory(list);
    if (!found) { WlanCloseHandle(handle, IntPtr.Zero); throw new Exception("No Wi-Fi adapter found"); }
  }
  /// Signal in dBm, or 0 when there is none. Error 5 means Windows refused.
  public int Rssi(out int error) {
    int size; IntPtr d; error = WlanQueryInterface(handle, ref id, 0x10000102, IntPtr.Zero, out size, out d, IntPtr.Zero);
    if (error != 0) return 0;
    int v = Marshal.ReadInt32(d); WlanFreeMemory(d); return v;
  }
  static string Scramble(byte[] mac) {
    using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(Environment.MachineName + BitConverter.ToString(mac))), 0, 5).Replace("-", "").ToLowerInvariant();
  }
  static byte[] Mac(IntPtr p, int at) { byte[] m = new byte[6]; Marshal.Copy(new IntPtr(p.ToInt64() + at), m, 0, 6); return m; }
  volatile string heard = ""; string nearby;
  public string Heard { get { return heard; } }
  public string TakeNearby() { return Interlocked.Exchange(ref nearby, null); }
  /// Listing networks takes about a third of a second, so it runs on its own thread.
  public void Listen(int scanMs) {
    new Thread(() => {
      var clock = Stopwatch.StartNew(); long scanAt = 0, told = 0;
      while (true) {
        try {
          long now = clock.ElapsedMilliseconds;
          if (now >= scanAt) { WlanScan(handle, ref id, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero); scanAt = now + scanMs; }
          bool tell = now - told >= 1000; string list = Look(tell ? (now - told + 50) / 1000.0 : -1);
          if (tell) { told = now; nearby = list; }
        } catch { }
        Thread.Sleep(250);
      }
    }) { IsBackground = true }.Start();
  }
  /// Notes when the router was last really heard. Returns the networks heard in the last maxAge seconds; older ones would blur a move.
  string Look(double maxAge) {
    int size; IntPtr d, list; byte[] mine = null;
    if (WlanQueryInterface(handle, ref id, 7, IntPtr.Zero, out size, out d, IntPtr.Zero) == 0) { mine = Mac(d, 560); WlanFreeMemory(d); } else heard = "";
    if (WlanGetNetworkBssList(handle, ref id, IntPtr.Zero, 3, false, IntPtr.Zero, out list) != 0) return "";
    var nets = new Dictionary<string, int>(); long now = DateTime.UtcNow.ToFileTimeUtc(); int count = Marshal.ReadInt32(list, 4);
    for (int i = 0; i < count; i++) {
      IntPtr e = new IntPtr(list.ToInt64() + 8 + i * 360); byte[] mac = Mac(e, 40); long time = Marshal.ReadInt64(e, 80); int dbm = Marshal.ReadInt32(e, 56);
      if (mine != null && mac.SequenceEqual(mine)) heard = time / 10000 + " " + dbm;
      if ((now - time) / 1e7 <= maxAge) nets[Scramble(mac)] = dbm;
    }
    WlanFreeMemory(list); return string.Join(",", nets.Select(n => "\"" + n.Key + "\":" + n.Value));
  }
}

/* ---------- the local web server ---------- */

/// Serves the dashboard and the live readings to this computer only.
class Server {
  readonly int port; readonly TcpListener listener; readonly HashSet<string> allowed; readonly byte[] page; readonly List<Socket> clients = new List<Socket>();
  public static long Now() { return (DateTime.UtcNow.Ticks - 621355968000000000L) / 10000; }
  public Server(int p) {
    port = p; listener = new TcpListener(IPAddress.Loopback, port);
    allowed = new HashSet<string> { "http://localhost:" + port, "http://127.0.0.1:" + port, Program.Site };            // other websites cannot read the signal
    using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("page.gz")) using (var m = new MemoryStream()) { s.CopyTo(m); page = m.ToArray(); }
  }
  public void Start() {
    listener.Start();
    new Thread(() => { while (true) { try { var s = listener.AcceptSocket(); new Thread(() => Serve(s)) { IsBackground = true }.Start(); } catch { Thread.Sleep(50); } } }) { IsBackground = true }.Start();
  }
  void Serve(Socket s) {
    try {
      s.NoDelay = true; s.ReceiveTimeout = 5000; s.SendTimeout = 5000;
      var text = new StringBuilder(); var buf = new byte[4096];
      while (text.ToString().IndexOf("\r\n\r\n", StringComparison.Ordinal) < 0) { int n = s.Receive(buf); if (n <= 0 || text.Length > 32768) return; text.Append(Encoding.ASCII.GetString(buf, 0, n)); }
      string[] lines = text.ToString().Split(new[] { "\r\n" }, StringSplitOptions.None); string[] first = lines[0].Split(' '); var head = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
      foreach (string l in lines.Skip(1)) { int c = l.IndexOf(':'); if (c > 0) head[l.Substring(0, c).Trim()] = l.Substring(c + 1).Trim(); }
      string up, key, origin; head.TryGetValue("Upgrade", out up); head.TryGetValue("Sec-WebSocket-Key", out key); head.TryGetValue("Origin", out origin);
      if (string.Equals(up, "websocket", StringComparison.OrdinalIgnoreCase)) {
        if (key == null || origin == null || !allowed.Contains(origin)) return;
        string accept; using (var sha = SHA1.Create()) accept = Convert.ToBase64String(sha.ComputeHash(Encoding.ASCII.GetBytes(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")));
        s.Send(Encoding.ASCII.GetBytes("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n"));
        s.ReceiveTimeout = 0; s.SendTimeout = 2000; lock (clients) clients.Add(s);
        while (true) { int n = s.Receive(buf); if (n <= 0 || (buf[0] & 15) == 8) return; }                              // the page's own messages are not needed here
      }
      if (first.Length < 2 || first[0] != "GET" || first[1] != "/") { s.Send(Encoding.ASCII.GetBytes("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")); return; }
      s.Send(Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Encoding: gzip\r\nCache-Control: no-store\r\nContent-Length: " + page.Length + "\r\nConnection: close\r\n\r\n"));
      s.Send(page); s.Shutdown(SocketShutdown.Send); while (s.Receive(buf) > 0) { }
    } catch { } finally { lock (clients) clients.Remove(s); try { s.Close(); } catch { } }
  }
  public void Send(string json) {
    byte[] body = Encoding.UTF8.GetBytes(json), head = body.Length < 126 ? new byte[] { 0x81, (byte)body.Length } : new byte[] { 0x81, 126, (byte)(body.Length >> 8), (byte)body.Length }, all = head.Concat(body).ToArray();
    Socket[] to; lock (clients) to = clients.ToArray();
    foreach (var c in to) try { c.Send(all); } catch { lock (clients) clients.Remove(c); try { c.Close(); } catch { } }
  }
}
