# WiFiSense

A camera-free home sensing dashboard built around Wi-Fi. Live at https://wifisense-lilac.vercel.app

- **Simulated:** movement, falls and breathing, shown as ESP32 sensor scenarios in a 3D house.
- **Real, on a Windows laptop:** the Wi-Fi signal, scanning rooms, building a 3D house from them and recognising which room the laptop is in.
- **Not reliable on a laptop:** live movement. It needs an ESP32 sensor, and has not been tested with a real one.

Open `wifisense.html` in a browser. It is one self-contained file and needs no network.

| Command | What it does |
| --- | --- |
| `run-on-my-wifi.cmd` (double-click) | Opens the dashboard on this laptop's own Wi-Fi signal, no hardware needed |
| `npm install` then `npm run build` | Type-checks `src/` and rebuilds `wifisense.html` |
| `node tools/mock-esp32.mjs 8099` | Starts a stand-in sensor at `ws://localhost:8099` |

## Public website

https://wifisense-lilac.vercel.app shows the simulated scenarios to anyone. A website cannot read Wi-Fi by itself, so live mode there works only on a
Windows computer that is also running the reader: either `WiFiSense.exe`, which "Use my Wi-Fi" downloads in one click, or `run-on-my-wifi.cmd`.
The exe opens the live page by itself and needs nothing installed. To go live on the website instead, open
https://wifisense-lilac.vercel.app/#laptop and press Allow when the browser asks.
The signal goes from the reader to the page on the same computer and is not uploaded. The reader accepts only the address in `tools/site.txt`.
Room scans are kept per address, so rooms scanned on localhost must be scanned again on the website. To prepare a new version, run `npm run build`, then
`powershell -ExecutionPolicy Bypass -File tools/package.ps1`. It builds `WiFiSense.exe` from `tools/laptop/WiFiSense.cs` with the compiler that
comes with Windows, and fills `site/` (kept out of Git), ready for `npx vercel deploy --prod`. The exe is not signed, so Windows may warn about it.

## 3D view

The house opens in 3D: drag an empty spot (or use the right mouse button or arrow keys) to turn it, scroll or pinch to zoom, and press
"Reset view" to go back. Press 2 or 3, or use the buttons, to switch to the flat plan. Drawing walls, adding doors and moving sensors
work in both. The gold waves are computed on every surface, so they climb walls and dim behind them, and the long shells are the true
shape of the zones that notice movement. Furniture and the walking figure are part of the simulation. If the browser has no WebGL, the flat plan is used.

Shortcuts: Space pause, F trigger fall, M mute, V move, W wall, D door, S sensor, E erase, Ctrl+Z undo, 2 or 3 view, arrow keys turn.

## Live frames

One JSON message per frame: `{ timestamp, rssi, subcarriers: number[], motionScore, fallFlag }`.
Optional: `node` (1-based sensor number), `phase: number[]`, `x` and `y` (metres on the plan), `dropVelocity` (m/s), `impactMs`.

## Laptop Wi-Fi mode

Uses the real signal strength of your current connection. Windows refreshes it about every 2 to 4 seconds in 1 dB steps, which is
too slow and rough for reliable movement. In the one full walking test so far it was no better than guessing. It cannot see breathing, falls, or which room
someone is in. Press "Test movement" (bottom left) first. It takes
about two minutes: stand still, walk, stand still, walk, with a sound at each change. It learns from the first round and scores itself on
the second, then tells you how much of your walking it caught and how often it was wrong while you stood still. If the score is poor it
says so and turns movement off, so it shows no false alarms. Picking a sensitivity turns it back on. Until a test passes, the app only says "Possible movement".

Why a test is needed: Windows gives a new signal reading only every 2 to 4 seconds, and the signal can jump several dB with nobody
moving, which looks the same as a person. The app also checks the other nearby networks, which removes some false alarms but not all.
Some rooms will not work with a laptop alone. An ESP32 sensor reads the signal many times a second and is the real fix.
Sensitivity trades missed movement against false alarms when there is no passed test. Stay still for the first 20 seconds while it learns the quiet level.

### Build your house from Wi-Fi

Every room has its own mix of nearby network strengths. Carry the laptop to a room, press "Scan this room", pick its name, put the
laptop down and walk around for 30 seconds. The app builds the room, and adds each new one you scan to the house. After that it only
ever picks one of your scanned rooms, usually within 10 to 20 seconds of putting the laptop down.

- "Wrong room?" tells it where the laptop really is, and it learns from that. Scanning a room again also helps.
- "Arrange rooms" lets you drag one room onto another to swap them, and rename or remove rooms in the list.
- If two rooms sound the same on Wi-Fi, it says so after the scan. Scan them again with the laptop further from the shared wall.

What is measured and what is not: which room the laptop is in, and which rooms sound alike or are close to the router, come from your
Wi-Fi. Room sizes, walls, doors and furniture do not: signal strength cannot measure them, so sizes and furniture follow the room's
name, and the layout is the best fit. It can come out mirrored. "Use my plan" goes back to your own floorplan.

Tested by replaying real recordings from one laptop as five pretend rooms. With rooms about 5.5 dB apart it named the right room
74 to 100% of the time, and less when rooms sounded more alike. In a real home it has had one quick check: two rooms
scanned, and the right one named on going back. Accuracy there has not been measured.

Network names are never read; addresses are scrambled before use. Scans are stored only in this browser.

## What is simulated

Waveforms come from a multipath channel model, and motion, breathing and fall decisions are computed from them.
In replay mode, which room the person is in and their downward speed come from the simulation itself.
In live mode a single link cannot locate someone, so activity is shown in the sensor's room unless frames include `x` and `y`.
