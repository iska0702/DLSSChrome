# NeuralChrome test report

## In-player video processing — v0.2.0

Installed Google Chrome Stable on NVIDIA GeForce RTX 3060, ANGLE D3D11 renderer, 180 Hz display. MediaStreamTrackProcessor supplies decoded video frames, WebGL2 shaders perform Catmull-Rom reconstruction, sharpening and block-motion intermediate frame generation. Output is the canvas inside the video player.

| Test | Capture FPS | Measured canvas FPS | Generated FPS |
|---|---:|---:|---:|
| YouTube 480p → 1080p, 30→60 | 29.997 | 59.994 | 29.997 |
| YouTube 720p60 → 1440p, 60→120 | 59–60 | 117–120 (final sample 102.99) | 59–60 |
| Local WebM 360p → 1440p, 60→120 | 60 | 121 | 60 |
| Local WebM 360p → 4K, 60→120 | 60 | 120 | 60 |

The YouTube run produced 391 generated frames, measured audio RMS 0.12687 from the original video, and verified the YouTube play/pause control and removal of the inline canvas on stop. The longer runs include multiple one-second samples; initial shader compilation and browser startup may reduce the early rates. These are canvas draw counts, not physical display refresh measurements. The input and output dimensions are selected processing buffers.

Evidence: `inline-video-e2e-stable-youtube-60.json`, `inline-video-e2e-stable-youtube-120-720p-to-1440p.json`, `inline-video-e2e-stable-encoded-120-360p-to-1440p.json`, `inline-video-e2e-stable-encoded-120-360p-to-2160p.json` and `inline-player-youtube.png`. The 720p60 YouTube test explicitly selected the player's 720p60 quality and verified 1280×720 decoded size, original audio RMS above zero and the play/pause controls. Six sampled intervals were 117–120 canvas frames/s, followed by a 103 FPS interval.

The in-player renderer uses WebGL2. The benchmarks below describe the earlier separate native renderer.

## Historical native renderer tests (v0.1.0)

## Video NIS and D3D12 motion interpolation — December 22, 2026

Tested on NVIDIA GeForce RTX 3060 with driver 621.01 in Chrome for Testing and installed Google Chrome Stable 159.0.8154.112. The extension action captures the visible HTML5 video player region and transfers RGBA8 frames to the native DirectX 12 process. Two compute shaders estimate motion and calculate the intermediate frame. NVIDIA Streamline 2.14.16 NIS upscales each presented frame.

| Source and target mode | Input → output | Capture FPS | Generated frames | Present calls/s | Audio |
|---|---|---:|---:|---:|---|
| WebM 30 FPS, target 60 | 360p → 1080p | 29.95 | 119 | 60.81 | RMS 0.08866 |
| WebM 60 FPS, target 120 | 360p → 1080p | 60.12 | 104 | 121.11 | RMS 0.08815 |
| WebM 60 FPS, target 120 | 360p → 1440p | 59.93 | 134 | 121.24 | RMS 0.08864 |
| WebM 30 FPS, target 60 | 360p → 4K | 30.05 | 89 | 60.91 | RMS 0.08858 |
| WebM 60 FPS, target 120 | 360p → 4K | 59.69 | 164 | 119.86 | RMS 0.08846 |
| YouTube 480p, target 120 | 360p → 1080p | 35.44 | 104 | 71.42 | Audio graph active |
| YouTube 480p, Chrome Stable, target 60 | 360p → 1080p | 29.89 | 89 | 60.63 | RMS 0.08560 |

Reports: `video-capture-e2e-encoded-60.json`, `video-capture-e2e-encoded-120.json`, `video-capture-e2e-encoded-120-360p-to-1440p.json`, `video-capture-e2e-encoded-60-360p-to-2160p.json`, `video-capture-e2e-encoded-120-360p-to-2160p.json`, `video-capture-e2e-youtube-120.json`, and `video-capture-e2e-stable-youtube-60.json`. The public YouTube video `aqz-KE-bpKQ` played at 854×480. Tests at 1440p, 4K and in Chrome Stable changed the interpolation control and verified local storage persistence. Audio was measured by a nonzero signal at an analyser connected to the same Web Audio output. A/V synchronization accuracy was not instrumentally measured. Present calls/s counts successful DXGI calls; physical refresh depends on the display.

The native motion test reads the center row of the generated D3D12 texture (`video-native-motion-test.json`). Sum of absolute errors from the ideal intermediate position was 164, versus 3060 for a simple blend. This verifies motion computation and actual GPU pixel output.

Hardware NIS output tests: `video-720p-to-1080p.json`, `video-720p-to-1440p.json`, `video-720p-to-2160p.json`, `video-360p-to-2160p.json`, and `video-1080p-to-1080p.json` (sharpening at equal resolution). Scaling above 2× uses staged NIS passes with sharpening in the final pass. /ready confirms the actual dimensions; frames were successfully presented through D3D12. Native Messaging/SDK validation and the compatible DLSS scene also passed regression checks.

Historical intermediate implementation reports are `video-interpolation-test.json`, `video-capture-e2e.json`, `video-1080p.json`, `video-1440p.json`, and `video-2160p.json`. Current interpolation runs in the native D3D12 renderer.

### Reproducible fixed-frame-rate test

Generate a clip with FFmpeg (use 30 instead of 60 for 30→60):

```powershell
ffmpeg -f lavfi -i 'testsrc2=size=640x360:rate=60' -f lavfi -i 'sine=frequency=330:sample_rate=48000' -t 12 -c:v libvpx-vp9 -deadline realtime -cpu-used 6 -b:v 2M -c:a libopus test-60fps.webm
$env:NEURALCHROME_TEST_CLIP = (Resolve-Path test-60fps.webm).Path
Push-Location extension
node video-capture-test.mjs 120
Pop-Location
```

Ordinary `run-tests.ps1` uses WebM generated locally in the browser. A fixed-rate clip removes the effects of MediaRecorder timing variability. FFmpeg is needed only for creating the controlled test source.

The input resolution refers to the processing buffer; source quality is selected in YouTube. The output is a separate native window and the original player controls stay in Chrome. Video interpolation uses independent motion compensation. Target rates were achieved for the stated test sources and resolutions. Performance across arbitrary clips, DRM playback and long sessions requires additional testing.

## Initial hardware tests — December 21, 2026

Windows x64, Visual Studio 2026/MSVC, Windows SDK 10.0.26100.0, NVIDIA Streamline 2.14.16, Chrome Stable 159.0.8154.112, and Chrome for Testing 160.0.8195.19 with Puppeteer.

- RTX 3060 Ampere, 12 GB nominal VRAM; NVIDIA driver 621.01, DirectX 12 and HAGS available.
- WinVerifyTrust validates NVIDIA signatures, consistent Streamline versions and x64 DLL architecture.
- GPU temperature, utilization and VRAM are measured through NVAPI/DXGI.
- Release x64 native build, TypeScript `tsc --noEmit` and Vite build passed. Native Messaging registered in HKCU and binary ping/pong succeeded.

| Validation | Result |
|---|---|
| Native Messaging registration, JSON protocol, SDK root/bin/bin-x64 paths, invalid path | Passed |
| Missing Neural Rendering plugin diagnosis | Passed |
| Chrome for Testing popup, dashboard, SDK and actual host connection | Passed |
| Chrome Stable unpacked extension, moving tab capture, NIS window and F11 | Passed |
| Chrome Stable local VP8/Opus WebM capture, stopping and audio restoration | Passed (browser indicator) |
| NIS 128×128 → 256×256 with GPU pixel readback | Passed |
| NIS binary loopback channel, 240 frames and token validation | Passed |
| DLSS Performance with compatible WebGL2 geometry, motion and camera data | Passed |
| DLSS Quality + Reflex On | Passed |
| DLAA + Reflex On + Boost | Passed |
| Native D3D12 DLSS output pixel readback | Passed (PNG files in docs) |
| FG/MFG/Dynamic MFG | Unavailable on RTX 3060; conditional code compiled, RTX 40/50 hardware testing pending |
| Neural Rendering | Plugin missing |
| RTX Video VSR/HDR | Separate SDK missing |
| Non-NVIDIA GPUs and RTX 5060 Laptop | Physical hardware unavailable for testing |
| Automatic device-lost recovery | Untested; current renderer exits with error |
| Long-running load test, DRM video and exclusive fullscreen | Pending |
| Profile CRUD, domain selection, import/export | Implemented in UI; individual automated CRUD tests pending |

### Hardware processing and performance

NIS GPU readback: firstRed=0, lastRed=243, middleBlue=128. These are actual output pixels. The 240-frame NIS loopback test processed 640×360 RGBA8 → 1280×720 at approximately 61.08 Present calls/s. Final NIS GPU timestamp was 0.151 ms. The short synthetic test does not establish performance for arbitrary tabs.

The process working set was 289,902,592 bytes after both 30 and 240 frames. Process VRAM after warm-up ranged from 73,060,352 to 74,043,392 bytes, growing less than 1 MiB. Long-term memory leak testing was not performed.

| DLSS mode | Input | Output | Native frames | Present calls/s |
|---|---|---|---:|---:|
| Performance | 640×360 | 1280×720 | 36 | 5.6 |
| Quality / Reflex On | 853×480 | 1280×720 | 36 | 3.6 |
| DLAA / Reflex On + Boost | 1280×720 | 1280×720 | 21 | 1.4 |

The compatible 3D scene has a low transfer rate because synchronous WebGL readback and multi-megabyte CPU buffers cross the local HTTP channel each frame. Native texture readback confirms GPU DLSS processing, while overall performance remains below that of a production game renderer. The later NIS video mode uses a lighter channel and GPU motion interpolation. End-to-end latency was not measured. When hardware supports it, NVIDIA FG reports the SDK counter `numFramesActuallyPresented`.

### Confirmed technology status on RTX 3060

| Technology | Status |
|---|---|
| NVIDIA Image Scaling | Active, actual Streamline evaluation and frame presentation |
| DLSS Super Resolution | Active in compatible scene, Performance and Quality |
| DLAA | Active in compatible scene |
| Reflex | SDK On and On + Boost applied; `slReflexSleep` called; latency benefit unmeasured |
| DLSS Balanced / Ultra Performance | SDK returned valid optimal resolution; separate hardware runs pending |
| Ultra Quality | SDK returned eErrorInvalidParameter; excluded from selectable modes |
| NVIDIA Frame Generation / MFG / Dynamic MFG | eErrorNoSupportedAdapterFound |
| DLSS 5 Neural Rendering | Plugin/header missing from SDK 2.14.16 |
| RTX Video Super Resolution / HDR | Requires separate RTX Video SDK |

### Remaining limitations

This is a working experimental prototype. Remaining work includes universal depth/motion reconstruction for arbitrary 3D feeds, RTX Video SDK integration, full DLSS preset/model management and dynamic resolution, performance overlay and automatic device-lost recovery. Some UI localization remains partial. The compatible 3D scene has a fixed 1280×720 output; video processing supports separate NIS output resolutions and DXGI scaling when the window is resized.

For additional technology details see [NVIDIA DLSS 5 research](https://research.nvidia.com/labs/adlr/DLSS5/) and [RTX Video SDK](https://developer.nvidia.com/rtx-video-sdk).

### Artifacts

- `hardware-probe.json`: SDK and hardware diagnostics.
- `capture-test.json` / `capture-memory.json`: measured NIS frames and memory.
- `dlss-scene-result.txt`, `quality-scene-result.txt`, `dlaa-scene-result.txt`: DLSS test results.
- `popup.png`, `dashboard.png`, `sdk.png`: Chrome for Testing interface screenshots.
- `dlss-scene.png`, `quality-scene.png`, `dlaa-scene.png`: compatible scene and actual status.
- `dlss-output.png`, `quality-output.png`, `dlaa-output.png`: direct native GPU output texture readback.
