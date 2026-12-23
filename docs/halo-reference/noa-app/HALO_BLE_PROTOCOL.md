# Halo BLE Protocol

How the Noa app talks to Brilliant Labs Halo glasses over Bluetooth LE. This is the wire contract between the app and the Lua app that runs on Halo.

## 1. What it does

- Finds Halo, bonds with it, connects, and reconnects after a drop.
- Uploads the app's Lua scripts to Halo and starts `main.lua`.
- Sends display, mic, speaker, camera and standby commands as typed messages.
- Receives mic audio, photos, button events, battery reports, keep-alives and Lua `print` lines.
- Streams speaker audio (LC3) to Halo on its own characteristic, paced by native code.
- Updates Halo firmware over mcumgr (SMP).

Transport is `flutter_blue_plus` (resolved at 1.36.8 in `pubspec.lock`; `pubspec.yaml` allows `>=1.36.8 <2.0.0` because of the 2.x licence). On top sit two pure-Dart git packages from the Brilliant SDK, pinned to one commit in `pubspec.yaml`:

- `brilliant_ble`: scan, connect, service discovery, framing, ACK flow control.
- `brilliant_msg`: typed message classes (`TxCode`, `TxPlainText`, `TxImageSpriteBlock`, `TxCaptureSettings`, `RxAudio`, `RxPhoto`, `RxClick`, ...) and the matching Lua modules.

Find their source on disk through `.dart_tool/package_config.json` (entries `brilliant_ble` and `brilliant_msg`).

## 2. Main files

| Path | Role |
|------|------|
| `lib/services/halo_device_bus.dart` | The single write path for typed messages. `BleSendQueue`, traffic classes, busy retry, accumulator reset. |
| `lib/services/ble_gatt_busy_retry.dart` | `BleGattBusyRetry`: bounded retry on Android GATT busy (201) and ATT 0x11 (Halo queue full). |
| `lib/controllers/device_controller.dart` | `DeviceProtocolFlags` (phone to Halo flags), `DeviceState`, LC3 speaker constants. |
| `lib/controllers/device/device_setup_section.dart` | Post-connection setup: version probe, PATH A (REPL) and PATH B (Lua running). |
| `lib/controllers/device/device_scripts_section.dart` | Script version check, break into REPL, upload, restart Lua. |
| `lib/controllers/device/device_protocol_section.dart` | Incoming data and print handling, tap/click setup, photo request. |
| `lib/controllers/device/device_audio_section.dart` | Halo speaker arm/stop, volume, gain, budget, standby. |
| `lib/controllers/device/device_firmware_section.dart` | Firmware version check, OTA battery rule, Halo OTA start. |
| `lib/core/constants/device_constants.dart` | `DeviceDataFlags` (Halo to phone), `StandbyKeepaliveSource`, `DeviceServiceUuids`. |
| `lib/core/constants/bluetooth_constants.dart` | Connect and scan timeouts, reconnect tiers, user messages. |
| `lib/services/script_manager.dart` | Loads Lua assets, reads local script version. |
| `lib/services/brilliant_script_upload.dart` | Chunked file upload over the REPL. |
| `lib/services/halo_audio_tx_bridge.dart` | Dart side of the native LC3 speaker pacer. |
| `android/app/src/main/kotlin/xyz/brilliant/noa/HaloAudioTxPacer.kt` | Android 10 ms LC3 pacer (writes on the FBP-owned GATT). |
| `ios/Runner/HaloAudioTxPacer.swift` | iOS 10 ms LC3 pacer (second `CBCentralManager`). |
| `lib/features/audio/lc3/lc3_packet_pacer.dart` | Dart fallback pacer when the native bind fails. |
| `lib/services/halo_firmware_updater.dart` | Halo OTA through `mcumgr_flutter`. |
| `lib/services/dfu_service.dart` | OTA progress and post-update reconnect state. |
| `lib/core/constants/firmware_versions.dart` | Bundled firmware versions and asset paths. |
| `lib/features/bluetooth/providers/bt/` | `BluetoothController` mixins: scan, connect, reconnect, link setup. |
| `lib/features/bluetooth/services/bluetooth_reconnector.dart` | Auto-reconnect attempts and backoff. |
| `lib/controllers/display/` | Display queue, layouts, HUD chrome, image pipeline. |
| `assets/lua/src/`, `assets/lua/min/` | Lua source and the shipped copies uploaded to Halo. |
| `assets/firmware/halo/<version>.bin` | Bundled Halo firmware image. |

## 3. Protocol / contract

### GATT

Defined in `brilliant_ble/lib/brilliant_bluetooth.dart` (`scan`, `enableServices`) and `DeviceServiceUuids.frameServiceGuid`.

| UUID | Role |
|------|------|
| `7a230001-5475-a6a4-654c-8431f6ad49c4` | Primary service. Scan filter and system-device query. |
| `7a230002-...` (same base) | TX: phone writes Lua strings and data packets (`txChannel`). |
| `7a230003-...` | RX: Halo notifies data and print output (`rxChannel`). Notifications are enabled on connect. |
| `7a230005-...` | Audio TX: phone writes LC3 speaker frames (`audioTxChannel`). Its presence marks the device as Halo. |
| `fe59` | Nordic DFU service. Scanned for Frame DFU only. Halo OTA does not use it. |

Connect succeeds only when TX, RX and (for Halo) Audio TX are all found. Otherwise the SDK throws `Incomplete set of services found`, which the app maps to `BluetoothConstants.incompleteServicesUserMessage` (Halo not in pairing mode, or bonded to another phone).

### MTU and sizes

- Android: `enableServices` calls `requestMtu(517)`, `requestConnectionPriority(high)` and prefers LE 2M/1M PHY. iOS negotiates MTU itself.
- `maxStringLength = mtu - 3` and `maxDataLength = mtu - 4`, then both minus 2 more on Halo.
- Script upload caps each REPL command at 512 bytes (`BrilliantScriptUpload.androidMaxCommandBytes`) because Android rejects longer with-response writes.
- `sendMessage` payload limit: 65535 bytes.

### Framing on TX (phone to Halo)

Three kinds of write go to the TX characteristic:

1. **Lua string**: raw UTF-8 that the Halo REPL runs (`BrilliantDevice.sendString`). Only works when no Lua app holds the VM.
2. **Control byte**: `0x03` break (Ctrl+C, `sendBreakSignal`), `0x04` reset (`sendResetSignal`, restarts Lua and runs `main.lua`), `0x05` remove (Halo only).
3. **Data packet**: first byte `0x01`. Typed messages use `sendMessage(flag, payload)`:
   - First packet: `[0x01][flag][len hi][len lo][payload...]`
   - Later packets: `[0x01][flag][payload...]`

On Halo, `sendMessage` writes without response and keeps a window of unacknowledged packets. Window = `receiveBufferSize ~/ (packetSize + 2)`, where `receiveBufferSize` defaults to `haloReceiveBufferSize = 4096` and the write size fills whole link-layer packets (`bleWriteSize`, 251-byte PDUs less 7 bytes of headers). The Lua side (`data.lua`) ACKs each packet with `\x01\x00\x00`, which arrives as `01 01 00 00` (`isDataAck`; last byte `01` means the device failed that packet). `sendMessage` returns after its last write; outstanding ACKs are awaited by the next call (`waitForAcks`, 5 s timeout).

### Framing on RX (Halo to phone)

- Notification starting `0x01`: data. `dataResponse` strips the `0x01`; the next byte is the flag.
- Anything else: UTF-8 text from a Lua `print` (`stringResponse`). Long prints are split at the MTU; `HaloDeviceBus.requestLine` can join them.

### Phone to Halo flags (`DeviceProtocolFlags`, `lib/controllers/device_controller.dart:101`)

Most commands go as flag `0x22` (`singleDataFlag`) with a one-byte `TxCode` payload; `HaloDeviceBus.sendCommand` does this. The Lua dispatcher is `handlers[DATA_MSG]` in `assets/lua/src/main.lua`.

| Value | Name | Sent as | Meaning |
|-------|------|---------|---------|
| 0x10 / 0x13 | `startTapClickFlag` / `stopTapClickFlag` | `0x22` code | Arm / disarm button (Halo) or tap (Frame) events |
| 0x11 / 0x12 | `startListeningFlag` / `stopListeningFlag` | `0x22` code | Mic on in LC3 / mic off |
| 0x18 / 0x19 | `startRecordingFlag` / `stopRecordingFlag` | `0x22` code | Mic on in 16-bit PCM (mini-app recording) / off |
| 0x14 | `captureFlag` | own flag | `TxCaptureSettings`: quality index, half resolution (u16), pan (u16), raw |
| 0x16 | `checkFwVersionFlag` | `0x22` code | Version probe. Reply flag `0x16` |
| 0x17 | `checkScriptVersionFlag` | `0x22` code | Script version. Reply flag `0x17` |
| 0x20 | `messageResponseFlag` | own flag | `TxPlainText` |
| 0x23 | `holdResponseFlag` | `0x22` code | Keep Lua awake; prints `HOLD FOR RESPONSE` |
| 0x40 / 0x41 | `startPlaybackFlag` / `stopPlaybackFlag` | `0x22` code | Start / stop Halo speaker |
| 0x42 | `standbyFlag` | own flag | `TxCode` 1 = listen on wake, 0 = plain standby |
| 0x50 / 0x51 | `textSpriteFlag` / `clearTextSpriteFlag` | own flag | Text sprite block / clear |
| 0x52 / 0x53 | `imageSpriteFlag` / `clearImageSpriteFlag` | own flag | Image sprite block / clear |
| 0x54 / 0x55 | `avatarCacheFlag` / `showAvatarFlag` | own flag | Cache avatar strips (`AVC:ok`) / show it (`AVC:shown` or `AVC:none`) |
| 0x56 | `xpBurstFlag` | own flag | UTF-8 text for the "+XP" coin animation |
| 0x57 | `imuReadFlag` | own flag | `TxCode` 0 = direction, 1 = raw. Lua prints `IMU:{json}` |
| 0x60 | `setLayoutFlag` | own flag | `TxCode` layout: 1 Text, 2 Speech, 3 Encounter, 4 Image, 6 Photo (`HaloLayout`) |
| 0x63 + n, 0xE5 + n | `panXBaseFlag`, `panYBaseFlag` | `0x22` code | Display pan, n = 0..20 |
| 0xFA | `getPanFlag` | `0x22` code | Lua prints `get_pan:x,y` |
| 0x70 | `speechWaveFlag` | own flag | Speech wave animation |
| 0x71 | `lightStatusFlag` | own flag | HUD chrome `[capturingDot u8][utf8]` (`TxHudChrome`) |
| 0x72 | `displayPowerSaveFlag` | own flag | `TxCode` 1 = OLED off, 0 = wake |
| 0x73 / 0x74 | `speakerGainFlag` / `speakerBudgetFlag` | own flag | Speaker gain (0-12) / budget mA |
| 0x75 | `hudFontFlag` | own flag | HUD text cell 8-16 |
| 0x76 / 0x77 | `micGainFlag` / `aecTuneFlag` | own flag | Developer A/B only, never persisted |
| 0x80 + pct | `haloSpeakerVolumeBase` | `0x22` code | Speaker volume 0-100 (`0x80`-`0xE4`) |
| 0x7E | `HaloDeviceBus.accumResetFlag` | own flag | `[flag]`: drop the half-built message for `flag` on Halo |

### Halo to phone flags (`DeviceDataFlags`, `lib/core/constants/device_constants.dart:30`)

| Value | Name | Payload |
|-------|------|---------|
| 0x05 / 0x06 | `audioNonFinal` / `audioFinal` | Mic chunk / end of stream (empty) |
| 0x07 / 0x08 | `photoNonFinal` / `photoFinal` | JPEG chunk / end of photo |
| 0x09 | `tapEvent` | Frame tap |
| 0x0B | `clickEvent` | Halo button click (`RxClick`) |
| 0x0C | `batteryStatus` | `[percent]` or `[percent, charging]`. Percent 0 means a failed read (`HaloBatteryStatusParser`) |
| 0x16 | version reply | `f_v:<fw>\|a_v:<app hash>\|p_v:<pkg hash>\|eui:<eui64>` (`DeviceVersionInfo`) |
| 0x17 | script version reply | `A_<app hash>\|P_<pkg hash>` |
| 0xFE | `keepalive` | `[source]`: 0 timeout, 1 aad, 2 button, 3 tap, 4 bt, 5 charger (`StandbyKeepaliveSource`) |

Lua also prints status lines the app parses in `_handleLuaStringMessage`, for example `App started` (optionally `App started|FAULTS:...`), `HW_FAULT:<name>`, `Entering standby`, `Entering charging standby`, `Wake layout ready`.

### Timings and limits (from code)

| Constant | Value | Where |
|----------|-------|-------|
| `StandbyConfig.displayBleWriteTimeout` | 2 s per bus write | `HaloDeviceBus._writeBounded` |
| `HaloDeviceBus.timedOutWriteDrain` | 3 s | Drain an orphaned multi-chunk write before resetting |
| `HaloDeviceBus.forcedCaptureSpeechGapMax` | 2.5 s | On-demand photo waits for a gap in speech frames |
| `BleGattBusyRetry.maxRetries` | 3 (backoff 40 ms x n, or 150 ms x n when queue full) | Busy and ATT 0x11 retry |
| `BluetoothConstants.connectionTimeout` | 30 s | Wraps `BrilliantBluetooth.connect` (SDK default 5 s link timeout) |
| `reconnectScanTier1/2/3` | 5 s, 12 s, 20 s | Targeted reconnect scan |
| `BluetoothConstants.maxReconnectAttempts` | 3 | `BluetoothReconnector` |
| SDK scan timeout | 10 s | `BrilliantBluetooth.scan` |
| Lua `BATT_REPORT_INTERVAL_SEC` | 120 s | Battery report period (also pushed after each `0x16` probe) |
| Lua `STANDBY_HEARTBEAT_SEC` | 15 s | Standby keep-alive heartbeat |

## 4. Flows

### Scan and pair

1. `BluetoothScanner.startScanning` calls `BrilliantBluetooth.scan()`.
2. The SDK first yields devices already connected at system level (`getSystemConnectedDevices`). On iOS a Halo that solicits ANCS is often system-connected and does not advertise. On Android the list is filtered by name prefix `Halo` / `Frame`.
3. Then it scans for `7a230001...` and `fe59` for 10 s and yields the strongest result.
4. Halo only accepts a new phone in pairing mode (`BluetoothConstants.haloPairingHoldInstruction`: hold the button about 5 s).
5. On Android `enableServices` calls `createBond()` (`_createBond` tolerates a spurious "failed to create bond" if the bond lands within 2 s).

### Connect

1. `BluetoothController.connect` stops the scan, waits 400 ms on iOS, then `_connectWithRetry` (3 attempts, retry only on timeout).
2. `BrilliantBluetooth.connect`: `autoConnect` true on iOS, false on Android; then `enableServices` (bond, MTU, discovery, RX notify).
3. App waits 200 ms for notifications to settle, saves the paired device, then runs post-connection setup (`DeviceController.performPostConnectionSetup`).
4. Setup sends the `0x16` probe through `_requestResponseBypassingBus` (2 s; 4 s after an OTA), retries once after 800 ms, and once more after clearing a stale AAD callback.
5. **PATH B** (probe answered, Lua running): check firmware, compare `a_v` / `p_v` with local hashes, upload scripts only on mismatch, start the message listener.
6. **PATH A** (no answer, REPL or standby): break, read `frame.FIRMWARE_VERSION` over the REPL, then upload scripts and restart Lua.
7. If the probe missed but charging-hold heartbeats or battery frames were seen, setup keeps the hold and resumes on the next button keep-alive (`_enterChargingIdleAfterProbe`).
8. Finish: `setupTapClickHandling` sends `0x10`, re-syncs speaker volume and HUD font, then reports the Halo EUI to the backend (`HaloConnectionReporter`).

### Reconnect

1. `BluetoothReconnector.attemptReconnect` skips when auto-reconnect is off or the user disconnected.
2. Fast path: reuse a system-connected device (`BrilliantBluetooth.enableServices` on it).
3. Slow path: tiered targeted scan (5 s, 12 s, 20 s), then `connect`.
4. Up to 3 attempts, backoff 10 s x attempt.
5. iOS state restoration calls `reconnectToLastDevice()` (see Platform notes).

`BrilliantBluetooth.reconnect` is not called by the app. Also unused: `BluetoothConstants.getReconnectDelay` with `iosReconnectDelays` / `androidReconnectDelays`, and `reconnectBackoff()` on `AndroidBtManager` / `IosBtManager`. The real backoff is the one in `BluetoothReconnector`.

### Forget device

`confirmAndForgetPairedDevice` (`lib/services/bluetooth_forget_device.dart`) tears down the session, then `resetBluetoothPairing` or `forgetDevice` (`bluetooth_device_mixin.dart`) disconnects and clears the saved pairing, and `AppStateManager.unregisterDeviceId` tells the backend. The app never removes the OS-level bond.

### Script upload and versioning

1. Lua source lives in `assets/lua/src/`. `dart run tool/strip_lua.dart` writes the shipped copies to `assets/lua/min/`. `brilliant_msg` Lua modules (`data`, `code`, `camera`, `battery`, `sprite`, ...) ship from `packages/brilliant_msg/lua/` (the asset key; the source is `lib/lua/` inside the package).
2. Versions: `a_v` is `VERSION` in `assets/lua/min/app_version.min.lua` (kept in step with `assets/lua/src/app_version.lua`). `p_v` is `PKG_VERSION` in `main.lua`, compared with `PackageVersionService` (8-char `brilliant_msg` commit). Change `VERSION` whenever a Lua file changes, or Halos keep the old scripts.
3. `ScriptManager.loadLuaScripts` loads every `.lua` in the asset manifest and puts `main.lua` last.
4. `_breakUntilReplResponds`: send `0x03`, drain prints, probe `print(1)`; up to 3 breaks.
5. Clear the AAD callback, show the splash, run `frame.file.remove_all()`.
6. `BrilliantScriptUpload.upload` per file: `f=frame.file.open(name,"w")`, then `f:write('<chunk>')` lines, then `f:close()`. Each line ends in `print(2)` and must answer `2`. Up to 3 attempts per file (200 ms, 400 ms backoff).
7. Send `0x04` reset. Wait for `App started` (8 s, one retry with 6 s).
8. If a previous upload was cut off, the next connect forces a re-upload (`_forceScriptReuploadAfterInterrupt`).

### REPL rule while `main.lua` runs

`main.lua` holds Halo's Lua VM, so a REPL string is not read while it runs. The code keeps to this by structure, not by a runtime guard:

- Data a feature needs from a running Halo goes as a flag the script answers with `print`, through `HaloDeviceBus.requestLine` (for example the `0x57` IMU read in `simple_device_executor.dart`). `HaloDeviceBus.runLua` is only used on the Frame branch.
- Device setup sends REPL strings only after a missed probe (PATH A) or after `_breakUntilReplResponds` confirms the REPL answers.
- OTA battery: Lua running uses the `0x16` probe plus the next `0x0C` report (`_awaitHaloBatteryReport`); only PATH A uses a REPL `print` (`HaloOtaBatteryGate.replBatteryCommand`).
- One fire-and-forget line, `_disarmHaloAadViaRepl`, is sent on Halo right before a script upload and when the probe misses.

### Single write path

- All typed messages go through `HaloDeviceBus` (`send`, `sendCommand`, `sendAndExpect`, `requestLine`, `runLua`). Each call is queued on one `BleSendQueue`, so ACK matching never races.
- Traffic classes (`trafficClassForFlag`): `control` > `displayLight` > `displayHeavy` > `photo`. While speaker audio owns GATT (`HaloAudioTxBridge.playbackOwnsGatt`), display and photo writes are skipped and `send` returns `false`; callers replay later.
- A retried multi-chunk message first sends `0x7E [flag]` so Lua drops the half-built copy. `main.lua` (`guarded_data_accum`) also drops a message that overshoots its announced length.
- Writes outside the bus, by design: REPL strings and control bytes during setup and upload, the `0x16` probe in `_requestResponseBypassingBus` (setup and OTA battery check), and speaker audio on the Audio TX characteristic.

### Display

1. `DisplayController` decides what to show. `DisplayCommandQueue` runs one display transaction at a time.
2. Layout changes send `0x60` only when the layout changes. HUD text uses `0x71`; speech animation uses `0x70`.
3. Text: `0x20` (`TxPlainText`) or `0x50` text sprites. Images: `0x52` `TxImageSpriteBlock` strips, cleared with `0x53`.
4. During speaker playback display writes are deferred or skipped; speech chrome may pass as `control`.

### Mic

1. `0x11` starts the mic. Lua uses `MIC_WAKE_CFG`: LC3, 16 kHz, 32 kbps, firmware AEC on.
2. Lua sends `0x05` chunks; on `0x12` it drains and sends `0x06`.
3. The app reassembles with `RxAudio(streaming: true)` and decodes LC3 (`kMicUsesLc3`) in the voice pipeline (`lib/services/voice/vas/`).
4. `0x18` switches to 16-bit PCM at 16 kHz (`MIC_PCM_REC_CFG`) for mini-app recording; `0x19` switches back.

### Speaker

1. Encode PCM to LC3 in Dart: 16 kHz, 32 kbps, 10 ms frames (`DeviceController.haloSpeakerLc3*`); 40 bytes per frame.
2. `HaloAudioTxBridge.bind(remoteId)` attaches the native pacer. If bind fails, `Lc3PacketPacer` (10 ms) writes with `BrilliantDevice.sendAudio`.
3. Send volume (`0x80 + pct`), then gain `0x73` and budget `0x74` (bounded to 2 s together), then `0x40` start playback.
4. Inject 200 ms of silence to warm up, then mark the speaker armed.
5. The native pacer writes every 10 ms, without response, up to 12 frames (480 bytes) per write when catching up. It waits for 50 frames (or 700 ms) before starting, holds at most 500 frames (drops oldest), and replays a comfort frame for up to 80 ticks on underrun.
6. Dart applies back-pressure above 180 queued frames until the queue falls to 100.
7. `0x41` stops playback.

### Photo

1. `HaloDeviceBus.triggerCapture` sends `0x14` with `TxCaptureSettings`. Halo default resolution is 640 (`DevicePhotoDefaults.haloResolution`), quality index 1 (LOW).
2. Interval captures are `photo` class and are skipped during speaker audio. On-demand captures (`force: true`) wait up to 2.5 s for a speech gap, then go as `control`.
3. Lua sends `0x07` chunks in 30 ms slices, interleaving ready mic packets, then `0x08`.
4. The app assembles the JPEG with `RxPhoto` (`livekit_photo_handler.dart`).

### Battery and charging

- Lua pushes `0x0C` every 120 s and after each `0x16` probe.
- The app alerts at 20 % and re-arms above 25 % (`HaloBatteryConstants`).
- A change in the charging byte drives `HaloChargingSleep`.

### Keep-alive and standby

- `0x42` puts Halo in standby. Halo sends `0xFE` with a source byte on wake, and `0xFE 0x00` heartbeats every 15 s from the standby loop.
- The app routes keep-alives to `StandbyCoordinator` and `HaloChargingSleep`; a `button` keep-alive also resumes a setup that was held by charging.

### OTA (Halo)

1. Setup compares the reported firmware with `DeviceFirmwareVersions.haloFirmwareVersion`.
2. Battery rule: start only when charging or at least 20 % (`canStartHaloFirmwareUpdate`). Otherwise the update screen waits.
3. `HaloFirmwareUpdater.updateHaloFirmware` loads `assets/firmware/halo/<version>.bin` and runs mcumgr with `FirmwareUpgradeMode.testOnly`, `eraseAppSettings: true`, `estimatedSwapTime` 5 s. Firmware confirms the image itself after a full boot.
4. On failure it retries up to 2 times (iOS, or "handle" errors) after 3 s.
5. After success it saves the device ID and hands off to `BluetoothController` to reconnect; `DfuService` tracks the post-update phase.

Frame (not Halo) uses Nordic DFU: `frame.update()` over the REPL, then the `fe59` service.

## 5. Platform notes

### Android

- Bonding, MTU 517, high connection priority and PHY preference happen in `BrilliantBluetooth.enableServices`.
- GATT allows one outstanding write per client. Bus writes retry on `ERROR_GATT_WRITE_REQUEST_BUSY` (201) via `BleGattBusyRetry`.
- `HaloAudioTxPacer.kt` reuses the `BluetoothGatt` that flutter_blue_plus owns. It reads FBP's private `mConnectedDevices` map by reflection, so an FBP upgrade must re-check this.
- Foreground service (`lib/core/utils/foreground_service.dart`, plugin `flutter_foreground_task`) starts only with a connected Halo and `BLUETOOTH_CONNECT`. Types: `connectedDevice`, plus `microphone` and `mediaPlayback` when mic permission is granted.
- GATT 133 / 147 (or a timeout) during connect: `AndroidBtManager.handleGattError` runs `performGattCleanup` (stop scan, wait 5 s), and the UI shows Offline (paired) or Disconnected instead of an error (`bluetooth_connect_mixin.dart`). The same cleanup runs on a cancelled connect and before Frame DFU.
- Companion Device Manager is not used. The CDM methods on `AndroidBtManager` (`isCdmAssociated`, `isBonded`, `resolveHybridPairing`, `createBond`) are stubs with no caller; the manifest declares `companion_device_setup` as not required.

### iOS

- `connect` uses `autoConnect: true`.
- State restoration: `FrameBluetoothManager.swift` creates a `CBCentralManager` with restore ID `xyz.brilliant.noa.central` and sends `onPeripheralRestored` on `xyz.brilliant.noa/frame_bluetooth`. `IosBtManager.initializeRestoration` then calls `reconnectToLastDevice()`. `BluetoothStateRestoration.swift` stores the peripheral UUID (channel `xyz.brilliant.noa/bluetooth_restoration`).
- `FrameBluetoothManager` does not create its `CBCentralManager` at launch. Dart calls `initializeBluetooth` on `xyz.brilliant.noa/frame_bluetooth` (`PermissionService`) once the isolate is ready; that call also shows the system Bluetooth prompt. On restore it picks peripherals whose name contains `frame` or `halo` and calls `connect` itself when the peripheral is disconnected. Its `connectToPeripheral`, `disconnectPeripheral` and `sendData` methods have no Dart caller; flutter_blue_plus owns the link.
- While the device is offline, `_startIosReconnectPoll` (`bluetooth_connection_state_mixin.dart`) checks system-connected devices every 2 s, so a Halo that wakes from sleep is picked up without a scan. It skips in Glassless Mode, after a user disconnect, when signed out, and during a connect, reconnect or scan.
- Background modes: `bluetooth-central`, `audio`, `remote-notification`. `AppDelegate+BleKeepAlive.swift` plays near-silent audio so the process stays alive while speech plays only on Halo.
- `HaloAudioTxPacer.swift` uses its own `CBCentralManager` and `retrieveConnectedPeripherals` to share the link. `bind(fresh: true)` swaps in a new manager when write-without-response flow control gets stuck.
- ATT 0x11 shows as `ios-code: 17` / `apple-code: 17`; both are treated as queue-full.

## 6. How to test

Unit tests:

| Test | Covers |
|------|--------|
| `test/services/ble_send_queue_test.dart` | Queue order, chain survives errors, flag to traffic class |
| `test/services/ble_gatt_busy_retry_test.dart` | Busy and queue-full retry |
| `test/services/halo_device_bus_audio_priority_test.dart` | Display/photo yield to Audio TX |
| `test/services/halo_device_bus_delivery_test.dart` | Accumulator reset, chunk estimate vs SDK framing |
| `test/services/halo_device_bus_request_line_test.dart` | `requestLine` reply matching and timeout |
| `test/services/halo_device_bus_run_lua_test.dart` | `runLua` reply matching and timeout |
| `test/services/halo_audio_tx_recovery_test.dart` | Audio TX bridge when unbound |
| `test/core/utils/halo_battery_status_parser_test.dart` | `0x0C` parsing |
| `test/core/utils/halo_charging_probe_frames_test.dart` | Charging-hold frames during the probe |
| `test/core/utils/halo_ota_battery_gate_test.dart` | OTA battery rule |
| `test/core/constants/standby_keepalive_source_test.dart` | Keep-alive source bytes |
| `test/core/constants/firmware_versions_test.dart` | Halo version parsing and compare |
| `test/features/bluetooth/bluetooth_reconnector_gate_test.dart` | Reconnect gates |
| `test/controllers/display_command_queue_test.dart` | Display FIFO |
| `test/controllers/display/halo_hud_pipeline_test.dart` | HUD chrome path |
| `test/services/halo_charging_sleep_test.dart` | Charging sleep state |

Run `flutter test test/services test/core test/features/bluetooth test/controllers`.

Manual device checklist:

- Fresh pair: Halo in pairing mode, connect, scripts upload, `App started` seen, HUD shows.
- Reconnect: turn Bluetooth off and on; app reconnects without a scan when the system holds the link.
- Change a Lua file and `VERSION`; reconnect re-uploads. Without a change, setup skips the upload.
- Voice turn: mic streams, speaker plays without gaps, display updates do not cut speech.
- Photo during speech: on-demand capture arrives; interval capture is skipped.
- Unplug and plug the charger; charging state and battery level update.
- OTA below 20 % without charger is blocked; on the charger it runs and the app reconnects.
- iOS: kill the app while connected; restoration reconnects. Android: foreground notification shows while connected.

## 7. Related docs

- `docs/FLUTTER_BLUE_PLUS.md`
- Brilliant SDK: `README.md` and `MIGRATION.md` in the SDK checkout at the pinned commit (path from `.dart_tool/package_config.json`)
- `docs/PUSH_REALTIME.md` (Android foreground service, iOS Live Activity)
- `docs/VOICE_MODES.md` (voice sessions, Phone mode)
- `docs/CODEBASE_STRUCTURE.md`
