# Local integration protocol

## In-player video pipeline (v0.2.0)

The extension service worker injects `inline-player.js` into the user-selected tab. The script reads decoded frames from the video element's capture stream through MediaStreamTrackProcessor, with a video element fallback. A WebGL2 context uploads each frame, resamples to the selected input buffer, estimates block motion and renders intermediate frames. A Catmull-Rom reconstruction shader scales each output to the selected resolution with adjustable sharpening. A single output canvas is positioned in the player; pointer events pass through to the original controls. Original video audio remains in the browser. `requestAnimationFrame` schedules one output draw per refresh and applies the selected target rate. Status messages report measured canvas draws and generated frames to the extension. Stop cancels the frame reader, removes the canvas and releases the GPU resources.

The following protocol applies to the optional native rendering modes.

## Native Messaging

Host name: `com.neuralchrome.host`. UTF-8 JSON messages are prefixed with a 32-bit little-endian length. Chrome permits only the registered extension ID.

| Command | Arguments | Response |
|---|---|---|
| ping | — | connected, version |
| probe | path | GPU, SDK runtime, signatures, features and API status |
| telemetry | — | NVAPI/DXGI GPU measurements |
| browse | — | path |
| autoDetect | path | detected SDK path |
| startCapture | path, sharpness (0–1), inputHeight, outputHeight, targetFps (0, 60, 120) | port, session token |
| startScene | path, dlssMode, reflexMode, fgMode, targetFps | port, session token |

## Binary channel

The host starts a renderer child process and a local HTTP channel on a random loopback port. Each POST requires the `X-Neural-Token` header; binary frames use `Content-Type: application/octet-stream`. The session token and extension Origin are checked. POST /stop, WM_CLOSE, or a frame inactivity timeout closes the channel.

- POST /ready returns readiness and actual `width`/`height` and `outputWidth`/`outputHeight`.
- POST /frame for NIS accepts width × height × 4 bytes of RGBA8, top-left row-major. With targetFps set to 60 or 120, the renderer calculates an intermediate frame after the first input, scales both frames with NIS and presents them.
- POST /pair is the compatibility route for two prepared RGBA8 frames, intermediate first and original second.
- POST /motion-check is equivalent to /frame with GPU readback of the intermediate frame's middle row. It is available after the first frame when interpolation is enabled.
- `X-Neural-Sequence` is an optional sequential frame identifier. A retry with the last identifier returns the cached response without rendering again. The binary channel uses HTTP keep-alive.
- POST /frame for the compatible 3D scene accepts a little-endian packet: 8 float32 header values (jitter X/Y, camera X/Y/Z, previous camera X/Y/Z), width × height × 4 RGBA8 bytes, width × height float32 nonlinear depth values [0,1], and width × height × 2 float32 normalized motion vectors from the current pixel to the previous pixel in top-left UV coordinates.
- POST /stop releases the renderer and closes the window.

The compatible sample uses a left-handed camera, 60° vertical FOV, and near/far planes at 0.1/40. Color and geometry buffers are produced in one WebGL2 MRT pass. Camera and jitter data are sent separately, and the native host constructs row-major camera matrices for `slSetConstants`. DLSS uses SDR auto exposure.

The scene output is 1280×720. Input resolution depends on `slDLSSGetOptimalSettings`; obtain the recommended dimensions via /ready before creating the framebuffer. Color, depth and motion buffers contain real scene data, including camera and object movements and stationary background geometry.

## Metrics

Present calls/s is the number of successful DXGI Present calls per measurement interval. Physical display refresh can differ. When supported, NVIDIA Frame Generation uses `DLSSGState::numFramesActuallyPresented` and a cumulative generated-frame counter. NIS GPU time uses D3D12 timestamp queries around the compute pass. NVAPI/DXGI supply GPU utilization, temperature and VRAM. HAGS status comes from D3DKMT.

## References

- [NVIDIA Streamline](https://github.com/NVIDIA-RTX/Streamline)
- [Streamline Samples](https://github.com/NVIDIA-RTX/Streamline_Sample)
- [NVIDIA DLSS](https://github.com/NVIDIA/DLSS)
- [RTX Video SDK](https://developer.nvidia.com/rtx-video-sdk)
- [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
- [Chrome tabCapture](https://developer.chrome.com/docs/extensions/reference/api/tabCapture)

The implementation also references ProgrammingGuide.md, ProgrammingGuideNIS.md, ProgrammingGuideDLSS.md, ProgrammingGuideDLSS_G.md, ProgrammingGuideReflex.md and ProgrammingGuideManualHooking.md from SDK 2.14.16.
