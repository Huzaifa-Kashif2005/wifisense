# WiFiSense demo, about 3 minutes

Before you start: open `wifisense.html`, make the window full screen, and turn the laptop sound on.

## 1. The idea (20 seconds)

"Cameras at home feel like being watched. WiFiSense is designed to use Wi-Fi signals to tell when someone is moving, or has fallen,
with no camera and nothing to wear. What you see first is a simulation of ESP32 sensors, so I can show every case.
After that I will show real Wi-Fi from this laptop."

## 2. Simulated replay (90 seconds)

| Click | Say |
| --- | --- |
| Normal Mobility | "As the person walks, the signal changes and the room lights up. When they rest, it picks out breathing." |
| Through-Wall Intruder | "It notices movement outside the walls, before anyone comes in." |
| Elderly Fall Event | "A sudden drop, an impact, then stillness. All three are needed, so sitting down does not raise the alarm." |
| Interactive Drag Mode | Drag the person around. Press F to trigger a fall anywhere. |

Turn the house by dragging an empty spot, and scroll to zoom. Say: "The gold light is the Wi-Fi itself. It climbs the walls and fades behind them,
and these long shells are the zones where a moving body changes the signal."

Draw a wall or move a sensor to show that the waves re-route around it. Press "Reset view" before the next part.

## 3. Real Wi-Fi (60 seconds)

Use either address, but scan and present on the same one, because scans are kept per address: `http://localhost:8099/#laptop`, or the public
https://wifisense-lilac.vercel.app/#laptop (press Allow when the browser asks). Both need `run-on-my-wifi.cmd` running on this laptop.

This part shows rooms, not movement. Do not walk around to show live movement: in testing, this laptop could not tell walking from standing still.

Before the demo, at home:

1. Run `run-on-my-wifi.cmd` and scan each room once, in the same browser you will present in.
2. Carry the laptop to each room again and check the name at the top is right. Use "Wrong room?" if it is not.
3. Record a short screen video of it recognising two rooms. You need it if you present anywhere else, because scans only fit the place they were made in.

Presenting where you scanned: "This is live, from this laptop's own Wi-Fi card, with no extra hardware. I scanned each room for 30 seconds, and it
built this house. When I carry the laptop to another room, it recognises it." Carry it there, put it down, and allow about 20 seconds.

Presenting somewhere else: connect to the Wi-Fi there, press "Start over" (this erases the scans from home, so record the video first), then
"Scan this room" and pick a name. Say: "It is reading every Wi-Fi network around us right now, and in 30 seconds it will build this room."
Then play the video from home.

If the live part does not start, skip it, play the video and carry on.

## If judges ask

- **Is the fall detection real?** "The detection logic runs on a simulated signal. Live falls need ESP32 sensors. The dashboard accepts their data format, tested so far with a stand-in sensor."
- **Does live movement work?** "Not on a laptop. I ran a test where I stood still and walked in turns, and it was no better than guessing, so the app turns movement off instead of showing false alarms."
- **Why is the laptop mode limited?** "A laptop gives one signal strength number every few seconds. An ESP32 gives dozens of channels many times a second." Press "See why" in the bar at the top, or in Connect Sensor, to show the comparison.
- **Is that my real floorplan?** "The rooms and which ones are alike come from real Wi-Fi scans. Sizes, walls and furniture are estimates from the room names."
- **How accurate is the room recognition?** "I checked it at home with two rooms and it named the right one. Replaying real recordings as five pretend rooms, it was right 74 to 100% of the time when rooms differed clearly, and less when they were alike."
- **What is next?** "Test with real ESP32 sensors and measure accuracy in real homes."
