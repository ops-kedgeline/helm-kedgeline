# iPhone as the relay to the server

Researched 2026-12-23. The design below has not been run on an iPhone or on real glasses.

## Answer

Yes, the iPhone can be a thin relay, but it needs a small native app. Safari has no Web Bluetooth, and a web page can't stay connected in the background.

An iPhone app can't hold a connection to the server open all day either: iOS suspends it. So the relay reacts to events:

```
Glasses to server
  button press -> Bluetooth -> iOS wakes the app for about 10 s -> HTTPS POST -> server

Server to glasses
  push notification -> iPhone -> glasses read it from the phone directly -> card
```

The second path uses a Halo feature: once paired, the glasses can read the iPhone's notifications themselves, so our app doesn't have to be running.

This also suits the battery rules and lets the server sleep, because nothing holds a connection open.

## What iOS allows

| Fact | Effect |
|---|---|
| With the Bluetooth background mode, iOS wakes a suspended app for Bluetooth events and gives it [around 10 seconds](https://developer.apple.com/library/archive/documentation/NetworkingInternetWeb/Conceptual/CoreBluetooth_concepts/CoreBluetoothBackgroundProcessingForIOSApps/PerformingTasksWhileYourAppIsInTheBackground.html). | Enough for a button press or a short request. |
| iOS [relaunches the app](https://developer.apple.com/documentation/technotes/tn3115-bluetooth-state-restoration-app-relaunch-rules) for Bluetooth events if the system removed it from memory. | The link survives normal phone use. |
| If the user swipes the app away, iOS doesn't relaunch it. From iOS 26, apps that pair through Apple's AccessorySetupKit are the exception. | Pair through AccessorySetupKit. |
| Silent pushes are low priority, not guaranteed, and [should stay under two or three an hour](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app). | Don't deliver cards this way. Use normal, visible notifications. |

## How Brilliant's own app does it

[Noa](https://github.com/brilliantlabsAR/noa-app) uses the Bluetooth, audio and push background modes. During a voice session it plays near-silent audio so iOS keeps it running, and it holds a WebSocket open. We only need that for live voice. It costs phone battery, and Apple's rule 2.5.4 limits background audio to its intended purpose, so it is a risk if we ever publish in the App Store.

The whole app is open source, so its Bluetooth code can be reused. More: [noa.md](noa.md).

## Gaps to design around

- **Notifications don't wake the glasses.** They have to check on a timer (`CHECK_S`, off for now). At 15 seconds, a card can be that late. A Bluetooth message from the app wakes them at once. A small firmware change could fix this, and the firmware is open source.
- **Notifications are one-way and short.** The answer to a card goes back through our app.
- **Slow first request.** A sleeping server takes a moment to wake, which can use up the 10 seconds. The app should save the event, hand it to an iOS background upload, and retry. Each event needs an ID so a retry can't act twice.
- **The packet that wakes the glasses may be lost.** Brilliant's own script mentions dropped packets after waking. Ours answers `got` or `awake`, and the bridge sends again on `awake`. The iPhone app must do the same.
- **Privacy.** Card text appears in the iPhone's notifications, including on the lock screen unless previews are off.

## Building it from Windows

| Option | Works? |
|---|---|
| Apple Developer Program, cloud Mac build, install through TestFlight | **Recommended.** About US$99 a year (price from memory, check it). [Codemagic](https://docs.codemagic.io/billing/pricing/) lists 500 free Mac minutes a month. |
| Free Apple account | [Apps stop working after 7 days](https://developer.apple.com/support/compare-memberships/), and the normal route needs Xcode on a Mac. |
| Bluefy, an iPhone browser with Web Bluetooth | Fine for a quick test with the page open. We found nothing showing it works with the phone locked. |

**Swift or Flutter?** I'd use Swift. The app has one screen, and its hard part is iOS background behaviour, which Swift reaches directly. Brilliant's iPhone SDK is Flutter, but a relay only passes bytes along. Choose Flutter if you want a full phone app or Android later; its Bluetooth plugin has a [`restoreState` option](https://pub.dev/packages/flutter_blue_plus) for relaunching.

## Order of work

1. **Done:** the server, with a Python bridge standing in for the phone and talking to the emulator.
2. **When the glasses arrive:** use this PC as the relay with the same Python SDK. Test notification cards using an existing push app such as [Pushover](https://pushover.net/api), with harmless text because it passes through their servers.
3. **Then:** build the iPhone app. First test: phone locked for an hour, press the button, and see whether it reaches the server.

## Unknown until tested

- Whether the iPhone reconnects to Halo by itself with no app installed.
- Whether notification reading works when pairing through AccessorySetupKit.
- How often iOS slows the app down if button presses are frequent.
