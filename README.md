# NeuralChrome

NeuralChrome is an experimental Chromium extension for Windows x64 with in-player GPU upscaling and motion interpolation for YouTube and other HTML5 videos. Optional native rendering modes use DirectX 12 and NVIDIA Streamline 2.14.16.

## Quick start

1. Download `NeuralChrome-runtime.zip` from the [latest release](https://github.com/iska0702/DLSSChrome/releases/latest) and extract it to a permanent folder.
2. Double-click `Start-NeuralChrome.bat`. The installer registers the native host for your Windows account, opens Chrome's extensions page, and copies the ready-to-load extension folder to the clipboard. No administrator rights or PowerShell 7 are required.
3. In Chrome, enable **Developer mode**, click **Load unpacked**, and paste the copied folder path (`extension/dist`). This is required once because NeuralChrome is distributed outside the Chrome Web Store.
4. Pin NeuralChrome to the Chrome toolbar. In-player processing requires no Streamline SDK download. For optional native modes, run `Start-NeuralChrome.bat --setup-sdk` and validate the SDK in Advanced Settings.
5. Open YouTube or another HTML5 video page, start playback, and open NeuralChrome. Select the input (360p, 540p, 720p, or 1080p), video output (1080p, 1440p, or 4K), sharpness, and optional motion interpolation. Click **Start Video Processing**.
6. The processed video appears directly inside the existing player, with the original controls and fullscreen available. Use **Stop Processing** to restore the original video. Configure Alt+Shift+D at `chrome://extensions/shortcuts`.

The extension accesses decoded video frames after a user action and leaves original audio playback intact. All processing takes place locally. Keep the extracted installation folder in place.

## Features

| Mode | Input | Output |
|---|---|---|
| In-player spatial upscale | Decoded video textures in WebGL2 | Catmull-Rom bicubic reconstruction with adjustable sharpening up to 4K |
| Native tab capture / NIS | RGBA8 360p–1080p from Chrome tab capture | Optional native NIS renderer for pages without loaded video |
| Motion interpolation | Consecutive video frames | Motion-compensated intermediate frames on WebGL2 (video) or DirectX 12 (native), targeting 60 or 120 FPS |
| Compatible 3D / DLSS | WebGL2 color, depth, motion vectors, jitter and camera data | DLSS 1280×720 at the SDK-recommended input resolution |

For the compatible 3D test, open **Advanced Settings → Super Resolution → Open compatible WebGL2 scene**, select a supported quality mode, and click **Start DLSS rendering**. Frame Generation and Dynamic MFG availability are checked through Streamline. Reflex and supported Frame Generation controls are available in the compatible scene.

## Requirements

- Windows 10 or Windows 11 x64, Google Chrome, compatible NVIDIA GPU and current NVIDIA graphics driver.
- Optional NVIDIA Streamline 2.14.16 runtime for native modes, obtained by `Start-NeuralChrome.bat --setup-sdk` when absent. The download comes from the official [NVIDIA Streamline release](https://github.com/NVIDIA-RTX/Streamline/releases/tag/v2.14.16) and is SHA-256 verified.
- The prepared release includes the native host and compiled extension. Visual Studio and Node.js are required only to build from source.

## Build from source

Install CMake 3.24+, Visual Studio with MSVC x64 and Windows SDK, Node.js/npm, and the full NVIDIA Streamline SDK, including headers, external/json and external/nvapi. Run the following from the project root in PowerShell, adjusting the SDK path if necessary.

```powershell
.\build.ps1 -SdkPath C:\NVIDIA\streamline-sdk-v2.14.16
.\install.ps1
.\run-tests.ps1
```

The compiled host is `build/Release/NeuralChromeHost.exe` and the Chrome extension is `extension/dist`.

## In-player performance on RTX 3060

| Test | Capture FPS | Canvas frames/s | Generated FPS |
|---|---:|---:|---:|
| YouTube 480p → 1080p, Chrome Stable | 30 | 60 | 30 |
| YouTube 720p60 → 1440p, Chrome Stable | 60 | 117–120 (brief dip to 103) | 59–60 |
| Local WebM 360p → 1440p, Chrome Stable | 60 | 120 | 60 |
| Local WebM 360p → 4K, Chrome Stable | 60 | 120 | 60 |

Measurements are steady-state canvas draw counts including intermediate frames on a 180 Hz display. The in-player status badge shows the selected output resolution and actual generated FPS. Actual performance depends on source rate, resolution, browser composition, refresh rate and GPU load. See [test report](docs/testing.md) for in-player and historical native benchmarks.

## Technical limitations

In-player processing uses Catmull-Rom bicubic GPU reconstruction and sharpening; the optional native tab capture mode uses NVIDIA NIS. The input selector controls the processing buffer; choose source quality directly in YouTube. Both interpolation implementations use block motion estimation and motion compensation. Rapid motion and scene cuts can produce artifacts.

DLSS Super Resolution, DLAA and NVIDIA Frame Generation require appropriate rendering resources, so those modes are available for the compatible 3D scene. The RTX 3060 does not support NVIDIA Frame Generation through the available plugin. In-player video uses independent WebGL2 shaders. RTX Video VSR/HDR requires the separate RTX Video SDK. The Neural Rendering plugin is absent from Streamline 2.14.16. DRM-protected streams may be unavailable for frame capture.

## Scripts

- `Start-NeuralChrome.bat` — setup and launch through Windows PowerShell.
- `install.ps1` — native host verification and registration; optional automatic SDK setup and Chrome launch.
- `build.ps1` — compile the native host and build the extension.
- `uninstall.ps1` — remove the native host registration and generated manifest.
- `run-tests.ps1` — native and browser tests.
- `node examples/serve.mjs` — local video/audio capture test page (port 8765).
