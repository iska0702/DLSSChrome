#pragma once
#include <DirectXMath.h>
#include <array>
#include <span>
namespace nc {
constexpr unsigned sceneWidth = 640, sceneHeight = 360, scenePixels = sceneWidth * sceneHeight;

inline void hr(HRESULT value) {
    if (FAILED(value))
        throw std::runtime_error("Direct3D error " + std::to_string(value));
}
inline void slCheck(sl::Result result) {
    if (result != sl::Result::eOk)
        throw std::runtime_error(sl::getResultAsStr(result));
}
inline void barrier(ID3D12GraphicsCommandList *list, ID3D12Resource *resource,
                    D3D12_RESOURCE_STATES before, D3D12_RESOURCE_STATES after) {
    if (before == after)
        return;
    D3D12_RESOURCE_BARRIER b{};
    b.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
    b.Transition = {resource, D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES, before, after};
    list->ResourceBarrier(1, &b);
}
struct Texture {
    ComPtr<ID3D12Resource> texture, upload;
    D3D12_PLACED_SUBRESOURCE_FOOTPRINT footprint{};
    D3D12_RESOURCE_STATES state = D3D12_RESOURCE_STATE_COPY_DEST;
    unsigned width{}, height{}, bytesPerPixel{};
    void initialize(ID3D12Device *device, unsigned w, unsigned h, DXGI_FORMAT format, unsigned bpp,
                    bool output = false) {
        width = w;
        height = h;
        bytesPerPixel = bpp;
        D3D12_HEAP_PROPERTIES heap{};
        heap.Type = D3D12_HEAP_TYPE_DEFAULT;
        heap.CreationNodeMask = heap.VisibleNodeMask = 1;
        D3D12_RESOURCE_DESC desc{};
        desc.Dimension = D3D12_RESOURCE_DIMENSION_TEXTURE2D;
        desc.Width = w;
        desc.Height = h;
        desc.DepthOrArraySize = 1;
        desc.MipLevels = 1;
        desc.SampleDesc.Count = 1;
        desc.Format = format;
        if (output) {
            desc.Flags = D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS;
            state = D3D12_RESOURCE_STATE_UNORDERED_ACCESS;
        }
        hr(device->CreateCommittedResource(&heap, D3D12_HEAP_FLAG_NONE, &desc, state, nullptr,
                                           IID_PPV_ARGS(&texture)));
        if (output)
            return;
        UINT64 size = 0;
        device->GetCopyableFootprints(&desc, 0, 1, 0, &footprint, nullptr, nullptr, &size);
        D3D12_RESOURCE_DESC buffer{};
        buffer.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
        buffer.Width = size;
        buffer.Height = 1;
        buffer.DepthOrArraySize = 1;
        buffer.MipLevels = 1;
        buffer.SampleDesc.Count = 1;
        buffer.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
        heap.Type = D3D12_HEAP_TYPE_UPLOAD;
        hr(device->CreateCommittedResource(&heap, D3D12_HEAP_FLAG_NONE, &buffer,
                                           D3D12_RESOURCE_STATE_GENERIC_READ, nullptr,
                                           IID_PPV_ARGS(&upload)));
    }
    void transition(ID3D12GraphicsCommandList *list, D3D12_RESOURCE_STATES next) {
        barrier(list, texture.Get(), state, next);
        state = next;
    }
    void copy(ID3D12GraphicsCommandList *list, const uint8_t *data) {
        uint8_t *dest = nullptr;
        hr(upload->Map(0, nullptr, (void **)&dest));
        for (unsigned y = 0; y < height; y++)
            memcpy(dest + y * footprint.Footprint.RowPitch,
                   data + size_t(y) * width * bytesPerPixel, width * bytesPerPixel);
        upload->Unmap(0, nullptr);
        transition(list, D3D12_RESOURCE_STATE_COPY_DEST);
        D3D12_TEXTURE_COPY_LOCATION from{}, to{};
        from.pResource = upload.Get();
        from.Type = D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT;
        from.PlacedFootprint = footprint;
        to.pResource = texture.Get();
        list->CopyTextureRegion(&to, 0, 0, 0, &from, nullptr);
        transition(list, D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
    }
    sl::Resource tag() {
        return {sl::ResourceType::eTex2d, texture.Get(), nullptr, nullptr, uint32_t(state)};
    }
};
} // namespace nc
#include "FrameControl.h"
namespace nc {
class DlssRenderer {
    ComPtr<ID3D12CommandQueue> queue;
    ComPtr<IDXGISwapChain3> swap;
    ComPtr<ID3D12CommandAllocator> allocator;
    ComPtr<ID3D12GraphicsCommandList> list;
    ComPtr<ID3D12Fence> fence;
    ComPtr<ID3D12QueryHeap> queries;
    ComPtr<ID3D12Resource> timings;
    UINT64 timestampFrequency = 0;
    Texture color, depth, motion, output;
    ComPtr<ID3D12Resource> verification;
    D3D12_PLACED_SUBRESOURCE_FOOTPRINT verificationFootprint{};
    PFun_slEvaluateFeature *evaluate{};
    PFun_slGetNewFrameToken *token{};
    PFun_slSetTagForFrame *tag{};
    PFun_slSetConstants *setConstants{};
    PFun_slFreeResources *freeResources{};
    PFun_slDLSSSetOptions *options{};
    sl::ViewportHandle viewport{0};
    std::unique_ptr<FrameControl> frameControl;
    unsigned lastPresented = 1;
    uint32_t index = 0;
    bool initialized = false;
    unsigned renderWidth = 0, renderHeight = 0;
    static sl::float4x4 matrix(DirectX::FXMMATRIX input) {
        DirectX::XMFLOAT4X4 m{};
        DirectX::XMStoreFloat4x4(&m, input);
        sl::float4x4 value{};
        memcpy(&value, &m, sizeof(value));
        return value;
    }

  public:
    DlssRenderer(ID3D12Device *device, ID3D12CommandQueue *q, IDXGISwapChain3 *chain, HMODULE lib,
                 PFun_slGetFeatureFunction *getFunction, sl::DLSSMode mode, int reflexMode,
                 int multiplier, float targetFps)
        : queue(q), swap(chain) {
        evaluate = (PFun_slEvaluateFeature *)GetProcAddress(lib, "slEvaluateFeature");
        token = (PFun_slGetNewFrameToken *)GetProcAddress(lib, "slGetNewFrameToken");
        tag = (PFun_slSetTagForFrame *)GetProcAddress(lib, "slSetTagForFrame");
        setConstants = (PFun_slSetConstants *)GetProcAddress(lib, "slSetConstants");
        freeResources = (PFun_slFreeResources *)GetProcAddress(lib, "slFreeResources");
        void *fn = nullptr;
        slCheck(getFunction(sl::kFeatureDLSS, "slDLSSSetOptions", fn));
        options = (PFun_slDLSSSetOptions *)fn;
        if (!evaluate || !token || !tag || !setConstants || !freeResources || !options)
            throw std::runtime_error("DLSS API missing");
        sl::DLSSOptions config{};
        config.mode = mode;
        config.outputWidth = sceneWidth * 2;
        config.outputHeight = sceneHeight * 2;
        config.colorBuffersHDR = sl::Boolean::eFalse;
        config.useAutoExposure = sl::Boolean::eTrue;
        fn = nullptr;
        slCheck(getFunction(sl::kFeatureDLSS, "slDLSSGetOptimalSettings", fn));
        sl::DLSSOptimalSettings optimal{};
        slCheck(((PFun_slDLSSGetOptimalSettings *)fn)(config, optimal));
        renderWidth = optimal.optimalRenderWidth;
        renderHeight = optimal.optimalRenderHeight;
        if (!renderWidth || !renderHeight || renderWidth > sceneWidth * 2 ||
            renderHeight > sceneHeight * 2)
            throw std::runtime_error("Requested DLSS mode is unavailable");
        hr(device->CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_DIRECT,
                                          IID_PPV_ARGS(&allocator)));
        hr(device->CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_DIRECT, allocator.Get(), nullptr,
                                     IID_PPV_ARGS(&list)));
        hr(list->Close());
        hr(device->CreateFence(0, D3D12_FENCE_FLAG_NONE, IID_PPV_ARGS(&fence)));
        color.initialize(device, renderWidth, renderHeight, DXGI_FORMAT_R8G8B8A8_UNORM, 4);
        depth.initialize(device, renderWidth, renderHeight, DXGI_FORMAT_R32_FLOAT, 4);
        motion.initialize(device, renderWidth, renderHeight, DXGI_FORMAT_R32G32_FLOAT, 8);
        output.initialize(device, sceneWidth * 2, sceneHeight * 2, DXGI_FORMAT_R8G8B8A8_UNORM, 4,
                          true);
        D3D12_HEAP_PROPERTIES heap{};
        heap.Type = D3D12_HEAP_TYPE_READBACK;
        heap.CreationNodeMask = heap.VisibleNodeMask = 1;
        auto desc = output.texture->GetDesc();
        UINT64 bytes = 0;
        device->GetCopyableFootprints(&desc, 0, 1, 0, &verificationFootprint, nullptr, nullptr,
                                      &bytes);
        D3D12_RESOURCE_DESC buffer{};
        buffer.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
        buffer.Width = bytes;
        buffer.Height = 1;
        buffer.DepthOrArraySize = 1;
        buffer.MipLevels = 1;
        buffer.SampleDesc.Count = 1;
        buffer.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
        hr(device->CreateCommittedResource(&heap, D3D12_HEAP_FLAG_NONE, &buffer,
                                           D3D12_RESOURCE_STATE_COPY_DEST, nullptr,
                                           IID_PPV_ARGS(&verification)));
        hr(queue->GetTimestampFrequency(&timestampFrequency));
        D3D12_QUERY_HEAP_DESC timestampDesc{};
        timestampDesc.Type = D3D12_QUERY_HEAP_TYPE_TIMESTAMP;
        timestampDesc.Count = 2;
        hr(device->CreateQueryHeap(&timestampDesc, IID_PPV_ARGS(&queries)));
        buffer.Width = 16;
        hr(device->CreateCommittedResource(&heap, D3D12_HEAP_FLAG_NONE, &buffer,
                                           D3D12_RESOURCE_STATE_COPY_DEST, nullptr,
                                           IID_PPV_ARGS(&timings)));
        slCheck(options(viewport, config));
        frameControl = std::make_unique<FrameControl>(getFunction, reflexMode, multiplier,
                                                      targetFps, renderWidth, renderHeight);
        initialized = true;
    }
    ~DlssRenderer() {
        frameControl.reset();
        if (initialized)
            freeResources(sl::kFeatureDLSS, viewport);
    }
    unsigned presentations() const { return lastPresented; }
    unsigned generatedFrames() const { return frameControl->generatedFrames(); }
    bool reflexActive() const { return frameControl->reflex(); }
    bool generationEnabled() const { return frameControl->frameGeneration(); }
    unsigned width() const { return renderWidth; }
    unsigned height() const { return renderHeight; }
    size_t frameBytes() const { return 32 + size_t(renderWidth) * renderHeight * 16; }
    double render(const std::vector<uint8_t> &frame) {
        if (frame.size() != frameBytes())
            throw std::runtime_error("Scene frame length mismatch");
        float camera[8];
        memcpy(camera, frame.data(), sizeof(camera));
        float *jitter = camera;
        for (float v : camera)
            if (!std::isfinite(v))
                throw std::runtime_error("Invalid camera data");
        if (!std::isfinite(jitter[0]) || !std::isfinite(jitter[1]) || std::abs(jitter[0]) > 1 ||
            std::abs(jitter[1]) > 1)
            throw std::runtime_error("Invalid jitter");
        sl::FrameToken *frameToken = nullptr;
        slCheck(token(frameToken, &index));
        frameControl->begin(*frameToken, queue.Get());
        hr(allocator->Reset());
        hr(list->Reset(allocator.Get(), nullptr));
        color.copy(list.Get(), frame.data() + 32);
        depth.copy(list.Get(), frame.data() + 32 + size_t(renderWidth) * renderHeight * 4);
        motion.copy(list.Get(), frame.data() + 32 + size_t(renderWidth) * renderHeight * 8);
        output.transition(list.Get(), D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
        sl::Constants constants{};
        float nearPlane = 0.1f, farPlane = 40.f, aspect = float(sceneWidth) / sceneHeight,
              fov = DirectX::XM_PI / 3;
        auto projection = DirectX::XMMatrixPerspectiveFovLH(fov, aspect, nearPlane, farPlane);
        constants.cameraViewToClip = matrix(projection);
        constants.clipToCameraView = matrix(DirectX::XMMatrixInverse(nullptr, projection));
        auto clipTransform =
            DirectX::XMMatrixInverse(nullptr, projection) *
            DirectX::XMMatrixTranslation(camera[2] - camera[5], camera[3] - camera[6],
                                         camera[4] - camera[7]) *
            projection;
        constants.clipToPrevClip = matrix(clipTransform);
        constants.prevClipToClip = matrix(DirectX::XMMatrixInverse(nullptr, clipTransform));
        constants.jitterOffset = {jitter[0], jitter[1]};
        constants.mvecScale = {1, 1};
        constants.cameraPos = {camera[2], camera[3], camera[4]};
        constants.cameraUp = {0, 1, 0};
        constants.cameraRight = {1, 0, 0};
        constants.cameraFwd = {0, 0, 1};
        constants.cameraNear = nearPlane;
        constants.cameraFar = farPlane;
        constants.cameraFOV = fov;
        constants.cameraAspectRatio = aspect;
        constants.depthInverted = sl::Boolean::eFalse;
        constants.cameraMotionIncluded = sl::Boolean::eTrue;
        constants.motionVectors3D = sl::Boolean::eFalse;
        constants.reset = index == 0 ? sl::Boolean::eTrue : sl::Boolean::eFalse;
        slCheck(setConstants(constants, *frameToken, viewport));
        auto in = color.tag(), out = output.tag(), d = depth.tag(), mv = motion.tag();
        sl::Extent inExtent{0, 0, renderWidth, renderHeight},
            outExtent{0, 0, sceneWidth * 2, sceneHeight * 2};
        sl::ResourceTag tags[] = {
            {&in, sl::kBufferTypeScalingInputColor, sl::ResourceLifecycle::eOnlyValidNow,
             &inExtent},
            {&out, sl::kBufferTypeScalingOutputColor, sl::ResourceLifecycle::eOnlyValidNow,
             &outExtent},
            {&d, sl::kBufferTypeDepth, sl::ResourceLifecycle::eValidUntilPresent, &inExtent},
            {&mv, sl::kBufferTypeMotionVectors, sl::ResourceLifecycle::eValidUntilPresent,
             &inExtent}};
        slCheck(tag(*frameToken, viewport, tags, 4, list.Get()));
        const sl::BaseStructure *inputs[] = {&viewport};
        list->EndQuery(queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, 0);
        slCheck(evaluate(sl::kFeatureDLSS, *frameToken, inputs, 1, list.Get()));
        list->EndQuery(queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, 1);
        list->ResolveQueryData(queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, 0, 2, timings.Get(), 0);
        output.transition(list.Get(), D3D12_RESOURCE_STATE_COPY_SOURCE);
        if (frameControl->frameGeneration()) {
            auto hudless = output.tag();
            sl::ResourceTag hud{&hudless, sl::kBufferTypeHUDLessColor,
                                sl::ResourceLifecycle::eValidUntilPresent, &outExtent};
            slCheck(tag(*frameToken, viewport, &hud, 1, list.Get()));
        }
        if (index == 0) {
            D3D12_TEXTURE_COPY_LOCATION src{}, dst{};
            src.pResource = output.texture.Get();
            dst.pResource = verification.Get();
            dst.Type = D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT;
            dst.PlacedFootprint = verificationFootprint;
            list->CopyTextureRegion(&dst, 0, 0, 0, &src, nullptr);
        }
        ComPtr<ID3D12Resource> back;
        hr(swap->GetBuffer(swap->GetCurrentBackBufferIndex(), IID_PPV_ARGS(&back)));
        barrier(list.Get(), back.Get(), D3D12_RESOURCE_STATE_PRESENT,
                D3D12_RESOURCE_STATE_COPY_DEST);
        list->CopyResource(back.Get(), output.texture.Get());
        barrier(list.Get(), back.Get(), D3D12_RESOURCE_STATE_COPY_DEST,
                D3D12_RESOURCE_STATE_PRESENT);
        hr(list->Close());
        ID3D12CommandList *lists[] = {list.Get()};
        queue->ExecuteCommandLists(1, lists);
        frameControl->mark(sl::PCLMarker::eRenderSubmitEnd, *frameToken);
        hr(queue->Signal(fence.Get(), uint64_t(index) + 1));
        HANDLE event = CreateEventW(nullptr, FALSE, FALSE, nullptr);
        hr(fence->SetEventOnCompletion(uint64_t(index) + 1, event));
        auto wait = WaitForSingleObject(event, 10000);
        CloseHandle(event);
        if (wait != WAIT_OBJECT_0)
            throw std::runtime_error("DLSS GPU timeout");
        if (index == 0) {
            uint8_t *pixels = nullptr;
            hr(verification->Map(0, nullptr, (void **)&pixels));
            uint8_t minValue = 255, maxValue = 0;
            constexpr unsigned outWidth = sceneWidth * 2, outHeight = sceneHeight * 2;
            std::vector<uint8_t> bgra(size_t(outWidth) * outHeight * 4);
            for (unsigned y = 0; y < outHeight; y++)
                for (unsigned x = 0; x < outWidth; x++) {
                    const auto *source =
                        pixels + size_t(y) * verificationFootprint.Footprint.RowPitch + x * 4;
                    auto *dest = bgra.data() + (size_t(y) * outWidth + x) * 4;
                    dest[0] = source[2];
                    dest[1] = source[1];
                    dest[2] = source[0];
                    dest[3] = 255;
                    minValue =
                        std::min(minValue, std::min(source[0], std::min(source[1], source[2])));
                    maxValue =
                        std::max(maxValue, std::max(source[0], std::max(source[1], source[2])));
                }
            verification->Unmap(0, nullptr);
            if (maxValue - minValue < 8)
                throw std::runtime_error("DLSS GPU output verification failed");
            // This renderer accepts the bundled synthetic scene only; record the
            // first verified test image.
            BITMAPFILEHEADER file{};
            file.bfType = 0x4d42;
            file.bfOffBits = sizeof(file) + sizeof(BITMAPINFOHEADER);
            file.bfSize = file.bfOffBits + (DWORD)bgra.size();
            BITMAPINFOHEADER info{};
            info.biSize = sizeof(info);
            info.biWidth = outWidth;
            info.biHeight = -int(outHeight);
            info.biPlanes = 1;
            info.biBitCount = 32;
            info.biCompression = BI_RGB;
            std::ofstream image(fs::temp_directory_path() / L"NeuralChrome-DLSS-scene.bmp",
                                std::ios::binary);
            image.write((const char *)&file, sizeof(file));
            image.write((const char *)&info, sizeof(info));
            image.write((const char *)bgra.data(), bgra.size());
            verification.Reset();
        }
        frameControl->mark(sl::PCLMarker::ePresentStart, *frameToken);
        hr(swap->Present(frameControl->frameGeneration() ? 0 : 1, 0));
        lastPresented = frameControl->finish(*frameToken);
        index++;
        uint64_t *samples = nullptr;
        hr(timings->Map(0, nullptr, (void **)&samples));
        double gpuMs = double(samples[1] - samples[0]) * 1000 / timestampFrequency;
        timings->Unmap(0, nullptr);
        return gpuMs;
    }
};
} // namespace nc
