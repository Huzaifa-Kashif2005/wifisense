# Fills site/ for publishing: the page, and WiFiSense.exe, a single Windows program with the page and the Wi-Fi reader inside.
# It uses the C# compiler that comes with Windows, so nothing extra has to be installed.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot; $site = Join-Path $root 'site'; $build = Join-Path $root 'build'
New-Item -ItemType Directory -Force $site, $build | Out-Null
Copy-Item "$root\wifisense.html" "$site\index.html" -Force
$html = [IO.File]::ReadAllBytes("$root\wifisense.html"); $file = [IO.File]::Create("$build\page.gz")
$zip = New-Object IO.Compression.GZipStream($file, [IO.Compression.CompressionLevel]::Optimal); $zip.Write($html, 0, $html.Length); $zip.Close(); $file.Close()
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
& $csc /nologo /target:winexe /platform:anycpu /optimize+ /warn:4 "/out:$site\WiFiSense.exe" "/win32icon:$PSScriptRoot\laptop\icon.ico" "/resource:$build\page.gz,page.gz" /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll "$PSScriptRoot\laptop\WiFiSense.cs"
if ($LASTEXITCODE) { throw 'The program did not build.' }
"site ready: WiFiSense.exe, $([math]::Round((Get-Item "$site\WiFiSense.exe").Length / 1KB)) KB"
