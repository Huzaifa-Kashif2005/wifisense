# Fills site/ for publishing: the page, and a small Windows download with only the laptop Wi-Fi reader.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot; $site = Join-Path $root 'site'; $stage = Join-Path $root 'build\laptop\WiFiSense'
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force $site, "$stage\tools" | Out-Null
Copy-Item "$root\wifisense.html" "$site\index.html" -Force
Copy-Item "$root\wifisense.html", "$root\run-on-my-wifi.cmd" $stage
Copy-Item "$root\tools\laptop-wifi.mjs", "$root\tools\wifi-signal.ps1", "$root\tools\site.txt" "$stage\tools"
@'
WiFiSense on your own Wi-Fi (Windows)

1. Install Node.js from https://nodejs.org if you do not have it.
2. Double-click run-on-my-wifi.cmd and keep its window open.
3. WiFiSense opens in your browser. Carry the laptop to a room, press "Scan this room" and follow the steps.

It reads signal strength only. Network names are never read, addresses are scrambled, and nothing is uploaded.
A laptop can recognise rooms but cannot reliably show movement. An ESP32 sensor is more accurate for that.
If no signal appears, turn on Location in Windows privacy settings. Windows requires it for Wi-Fi details.
To stop, close the window.
'@ | Set-Content -Encoding ascii "$stage\READ ME.txt"
Compress-Archive -Path $stage -DestinationPath "$site\wifisense-laptop.zip" -Force
"site ready: $([math]::Round((Get-Item "$site\wifisense-laptop.zip").Length / 1KB)) KB download"
