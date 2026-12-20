# Reads this laptop's Wi-Fi and prints two kinds of line:
#   R <dBm> <time> <dBm>             signal of your current connection, up to ten times a second (0 when offline),
#                                    then when Windows last really heard the router, and how strongly
#   S <id>,<dBm>,<1 if yours> ...    every nearby network, after each scan
# Network addresses are scrambled into short ids before they leave this script; names are never read.
# Needs no admin rights and changes no settings.
param([int]$EveryMs = 100, [int]$ScanMs = 4000)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class WifiSignal {
  [DllImport("wlanapi.dll")] static extern int WlanOpenHandle(uint v, IntPtr r, out uint n, out IntPtr h);
  [DllImport("wlanapi.dll")] static extern int WlanEnumInterfaces(IntPtr h, IntPtr r, out IntPtr l);
  [DllImport("wlanapi.dll")] static extern int WlanQueryInterface(IntPtr h, ref Guid g, int op, IntPtr r, out int size, out IntPtr data, IntPtr t);
  [DllImport("wlanapi.dll")] static extern void WlanFreeMemory(IntPtr p);
  [DllImport("wlanapi.dll")] static extern int WlanScan(IntPtr h, ref Guid g, IntPtr s, IntPtr i, IntPtr r);
  [DllImport("wlanapi.dll")] static extern int WlanGetNetworkBssList(IntPtr h, ref Guid g, IntPtr s, int t, bool sec, IntPtr r, out IntPtr l);
  IntPtr handle; Guid id;
  public WifiSignal() {
    uint n; IntPtr list;
    if (WlanOpenHandle(2, IntPtr.Zero, out n, out handle) != 0 || WlanEnumInterfaces(handle, IntPtr.Zero, out list) != 0) throw new Exception("Windows Wi-Fi service is not available");
    int count = Marshal.ReadInt32(list); bool found = false;
    for (int i = 0; i < count; i++) {                       // each entry: GUID (16), name (512), state (4)
      IntPtr e = new IntPtr(list.ToInt64() + 8 + i * 532);
      byte[] b = new byte[16]; Marshal.Copy(e, b, 0, 16);
      if (!found || Marshal.ReadInt32(e, 528) == 1) { id = new Guid(b); found = true; }
    }
    WlanFreeMemory(list);
    if (!found) throw new Exception("No Wi-Fi adapter found");
  }
  // RSSI in dBm, or 0 when not connected.
  public int Rssi() {
    int size; IntPtr d;
    if (WlanQueryInterface(handle, ref id, 0x10000102, IntPtr.Zero, out size, out d, IntPtr.Zero) != 0) return 0;
    int v = Marshal.ReadInt32(d); WlanFreeMemory(d); return v;
  }
  public void Scan() { WlanScan(handle, ref id, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero); }
  static string Scramble(byte[] mac) {
    using (var sha = System.Security.Cryptography.SHA256.Create())
      return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(Environment.MachineName + BitConverter.ToString(mac))), 0, 5).Replace("-", "").ToLower();
  }
  byte[] Mac(IntPtr p, int at) { byte[] m = new byte[6]; Marshal.Copy(new IntPtr(p.ToInt64() + at), m, 0, 6); return m; }
  // Listing networks takes about a third of a second, so it runs on its own thread and never holds up the signal reading.
  volatile string heard = ""; string nearby = null;
  public string Heard { get { return heard; } }
  public string TakeNearby() { return System.Threading.Interlocked.Exchange(ref nearby, null); }
  public void Listen(int scanMs) {
    var t = new System.Threading.Thread(() => {
      var clock = System.Diagnostics.Stopwatch.StartNew(); long scanAt = 0, told = 0, last = 0;
      while (true) {
        try {
          if (clock.ElapsedMilliseconds >= scanAt) { Scan(); scanAt = clock.ElapsedMilliseconds + scanMs; }
          bool tell = clock.ElapsedMilliseconds - told >= 1000; long now = clock.ElapsedMilliseconds;
          string list = Look(tell ? (now - last + 50) / 1000.0 : -1);
          if (tell) { told = last = now; nearby = list; }
        } catch { }
        System.Threading.Thread.Sleep(250);
      }
    });
    t.IsBackground = true; t.Start();
  }
  // Notes when your router was last really heard, and how strongly. The time changes even if the strength does not.
  // Returns the networks heard in the last maxAge seconds. Windows keeps older ones in its list, which would blur a move.
  string Look(double maxAge) {
    int size; IntPtr d, list; byte[] mine = null;
    if (WlanQueryInterface(handle, ref id, 7, IntPtr.Zero, out size, out d, IntPtr.Zero) == 0) { mine = Mac(d, 560); WlanFreeMemory(d); } else heard = "";
    if (WlanGetNetworkBssList(handle, ref id, IntPtr.Zero, 3, false, IntPtr.Zero, out list) != 0) return "";
    var text = new StringBuilder(); long now = DateTime.UtcNow.ToFileTimeUtc(); int count = Marshal.ReadInt32(list, 4);
    for (int i = 0; i < count; i++) {
      IntPtr e = new IntPtr(list.ToInt64() + 8 + i * 360); byte[] mac = Mac(e, 40); long time = Marshal.ReadInt64(e, 80); int dbm = Marshal.ReadInt32(e, 56);
      bool own = mine != null && BitConverter.ToString(mac) == BitConverter.ToString(mine);
      if (own) heard = " " + time / 10000 + " " + dbm;
      if ((now - time) / 1e7 <= maxAge) text.Append(' ').Append(Scramble(mac)).Append(',').Append(dbm).Append(',').Append(own ? 1 : 0);
    }
    WlanFreeMemory(list); return text.ToString();
  }
}
'@
$wifi = New-Object WifiSignal
$ears = New-Object WifiSignal
$ears.Listen($ScanMs)
while ($true) {
  $near = $ears.TakeNearby()                                     # pass on networks as the scan hears them
  if ($null -ne $near) { [Console]::Out.WriteLine("S$near") }
  [Console]::Out.WriteLine("R $($wifi.Rssi())$($ears.Heard)")
  Start-Sleep -Milliseconds $EveryMs
}
