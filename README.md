# NeuralChrome

NeuralChrome is an experimental Chromium extension for Windows x64 that uses a native DirectX 12 renderer and NVIDIA Streamline 2.14.16. It provides NVIDIA Image Scaling (NIS) and GPU motion interpolation for YouTube and other HTML5 videos.

## Quick start

1. Download `NeuralChrome-runtime.zip` from the [latest release](https://github.com/iska0702/DLSSChrome/releases/latest) and extract it to a permanent folder.
2. Double-click `Start-NeuralChrome.bat`. The installer registers the native host for your Windows account, automatically finds or downloads the official NVIDIA Streamline 2.14.16 SDK (approximately 276 MB), opens Chrome's extensions page, and copies the ready-to-load extension folder to the clipboard. No administrator rights or PowerShell 7 are required.
3. In Chrome, enable **Developer mode**, click **Load unpacked**, and paste the copied folder path (`extension/dist`). This is required once because NeuralChrome is distributed outside the Chrome Web Store.
4. Pin NeuralChrome to the Chrome toolbar. The extension automatically detects the installed SDK. If needed, open **Advanced Settings → Streamline SDK → Auto Detect** or **Browse Folder**, then select **Validate SDK**.
5. Open YouTube or another HTML5 video page, start playback, and open NeuralChrome. Select the capture input (360p, 540p, 720p, or 1080p), NIS output (1080p, 1440p, or 4K), sharpness, and optional motion interpolation. Click **Start NIS Processing**.
6. The processed video appears in a separate native window. Press **F11** to toggle borderless mode. Use **Stop Processing** to stop capture. You can configure the Alt+Shift+D shortcut at `chrome://extensions/shortcuts`.

The extension captures the tab after a user action and routes audio to the output device through Web Audio. All processing takes place locally. Keep the extracted installation folder in place.

## Features

| Mode | Input | Output |
|---|---|---|
| Browser Capture / NIS | RGBA8 360p–1080p from Chrome tab capture | 1080p, 1440p, or 4K via one or more NIS passes |
| Motion interpolation | Consecutive video frames | Motion-compensated intermediate frames on DirectX 12, targeting 60 or 120 FPS for 30 or 60 FPS sources |
| Compatible 3D / DLSS | WebGL2 color, depth, motion vectors, jitter and camera data | DLSS 1280×720 at the SDK-recommended input resolution |

For the compatible 3D test, open **Advanced Settings → Super Resolution → Open compatible WebGL2 scene**, select a supported quality mode, and click **Start DLSS rendering**. Frame Generation and Dynamic MFG availability are checked through Streamline. Reflex and supported Frame Generation controls are available in the compatible scene.

## Requirements

- Windows 10 or Windows 11 x64, Google Chrome, compatible NVIDIA GPU and current NVIDIA graphics driver.
- NVIDIA Streamline 2.14.16 runtime, automatically obtained by `Start-NeuralChrome.bat` when absent. The download comes from the official [NVIDIA Streamline release](https://github.com/NVIDIA-RTX/Streamline/releases/tag/v2.14.16) and is SHA-256 verified.
- The prepared release includes the native host and compiled extension. Visual Studio and Node.js are required only to build from source.

## Build from source

Install CMake 3.24+, Visual Studio with MSVC x64 and Windows SDK, Node.js/npm, and the full NVIDIA Streamline SDK, including headers, external/json and external/nvapi. Run the following from the project root in PowerShell, adjusting the SDK path if necessary.

```powershell
.\build.ps1 -SdkPath C:\NVIDIA\streamline-sdk-v2.14.16
.\install.ps1
.\run-tests.ps1
```

The compiled host is `build/Release/NeuralChromeHost.exe` and the Chrome extension is `extension/dist`.

## Measured performance on RTX 3060

| Test | Capture FPS | Present calls/s | Generated FPS |
|---|---:|---:|---:|
| 360p → 1080p, WebM 30 FPS | 29.95 | 60.81 | 30.28 |
| 360p → 1080p, WebM 60 FPS | 60.12 | 121.11 | 60.27 |
| 360p → 1440p, web video 60 FPS | 59.93 | 121.24 | 60.39 |
| 360p → 4K, WebM 30 FPS | 30.05 | 60.91 | 30.28 |
| 360p → 4K, WebM 60 FPS | 59.69 | 119.86 | 59.75 |
| YouTube 480p, Chrome Stable, 30→60 mode | 29.89 | 60.63 | 30.14 |
| YouTube 480p, 60→120 mode | 35.44 | 71.42 | 35.54 |

Measurements are short-interval counts of successful DXGI Present calls, including intermediate frames. Actual performance depends on capture rate, resolution, driver, monitor refresh rate, and GPU load. See [test report](docs/testing.md) and [local protocol](docs/protocol.md).

## Technical limitations

NIS performs spatial upscaling and sharpening. The input selector controls the processing buffer; choose source quality directly in YouTube. D3D12 motion interpolation uses block motion estimation and motion compensation. Rapid motion and scene cuts can produce artifacts.

DLSS Super Resolution, DLAA and NVIDIA Frame Generation require appropriate rendering resources, so those modes are available for the compatible 3D scene. The RTX 3060 does not support NVIDIA Frame Generation through the available plugin. Video interpolation uses the independent D3D12 algorithm. The native output window scales the image when resized, and the Chrome video player controls remain in the original tab. RTX Video VSR/HDR requires the separate RTX Video SDK. The Neural Rendering plugin is absent from Streamline 2.14.16. DRM-protected streams may be unavailable for tab capture.

## Scripts

- `Start-NeuralChrome.bat` — setup and launch through Windows PowerShell.
- `install.ps1` — native host verification and registration; optional automatic SDK setup and Chrome launch.
- `build.ps1` — compile the native host and build the extension.
- `uninstall.ps1` — remove the native host registration and generated manifest.
- `run-tests.ps1` — native and browser tests.
- `node examples/serve.mjs` — local video/audio capture test page (port 8765).
