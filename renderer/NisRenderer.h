#pragma once
#include "VideoMotion.h"
namespace nc {
class NisRenderer {
    ComPtr<ID3D12CommandQueue> queue;
    ComPtr<IDXGISwapChain3> swap;
    ComPtr<ID3D12CommandAllocator> allocator;
    ComPtr<ID3D12GraphicsCommandList> list;
    ComPtr<ID3D12Fence> fence;
    ComPtr<ID3D12QueryHeap> queries;
    ComPtr<ID3D12Resource> timings;
    Texture color, firstIntermediate, intermediate, output;
    Texture previous;
    std::unique_ptr<VideoMotion> motion;
    UINT firstWidth = 0, firstHeight = 0, middleWidth = 0, middleHeight = 0;
    sl::ViewportHandle firstViewport{3}, intermediateViewport{2};
    PFun_slEvaluateFeature *evaluate{};
    PFun_slGetNewFrameToken *token{};
    PFun_slSetTagForFrame *tag{};
    PFun_slFreeResources *freeResources{};
    sl::ViewportHandle viewport{0};
    uint32_t index = 0;
    uint64_t timestampFrequency = 0;
    double gpuMs = 0;
    UINT inputWidth, inputHeight, outputWidth, outputHeight;

  public:
    NisRenderer(ID3D12Device *device, ID3D12CommandQueue *q, IDXGISwapChain3 *chain, HMODULE lib,
                PFun_slGetFeatureFunction *getFunction, float sharpness, UINT iw, UINT ih, UINT ow,
                UINT oh, bool interpolate = false)
        : queue(q), swap(chain), inputWidth(iw), inputHeight(ih), outputWidth(ow),
          outputHeight(oh) {
        evaluate = (PFun_slEvaluateFeature *)GetProcAddress(lib, "slEvaluateFeature");
        token = (PFun_slGetNewFrameToken *)GetProcAddress(lib, "slGetNewFrameToken");
        tag = (PFun_slSetTagForFrame *)GetProcAddress(lib, "slSetTagForFrame");
        freeResources = (PFun_slFreeResources *)GetProcAddress(lib, "slFreeResources");
        void *fn = nullptr;
        slCheck(getFunction(sl::kFeatureNIS, "slNISSetOptions", fn));
        if (!evaluate || !token || !tag || !freeResources || !fn)
            throw std::runtime_error("NIS API missing");
        sl::NISOptions options{};
        options.mode = iw == ow && ih == oh ? sl::NISMode::eSharpen : sl::NISMode::eScaler;
        options.sharpness = sharpness;
        slCheck(((PFun_slNISSetOptions *)fn)(viewport, options));
        if (ow > iw * 2 || oh > ih * 2) {
            middleHeight = oh / 2;
            middleWidth = ow / 2;
            if (middleWidth > iw * 2 || middleHeight > ih * 2) {
                firstHeight = middleHeight / 2;
                firstWidth = middleWidth / 2;
                if (firstWidth > iw * 2 || firstHeight > ih * 2)
                    throw std::runtime_error("NIS scale exceeds three-pass range");
                firstIntermediate.initialize(device, firstWidth, firstHeight,
                                             DXGI_FORMAT_R8G8B8A8_UNORM, 4, true);
                sl::NISOptions firstPass = options;
                firstPass.sharpness = 0;
                slCheck(((PFun_slNISSetOptions *)fn)(firstViewport, firstPass));
            }
            sl::NISOptions first = options;
            first.sharpness = 0;
            slCheck(((PFun_slNISSetOptions *)fn)(intermediateViewport, first));
            intermediate.initialize(device, middleWidth, middleHeight, DXGI_FORMAT_R8G8B8A8_UNORM,
                                    4, true);
        }
        hr(device->CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_DIRECT,
                                          IID_PPV_ARGS(&allocator)));
        hr(device->CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_DIRECT, allocator.Get(), nullptr,
                                     IID_PPV_ARGS(&list)));
        hr(list->Close());
        hr(device->CreateFence(0, D3D12_FENCE_FLAG_NONE, IID_PPV_ARGS(&fence)));
        color.initialize(device, inputWidth, inputHeight, DXGI_FORMAT_R8G8B8A8_UNORM, 4);
        if (interpolate) {
            previous.initialize(device, inputWidth, inputHeight, DXGI_FORMAT_R8G8B8A8_UNORM, 4);
            motion = std::make_unique<VideoMotion>(device, inputWidth, inputHeight);
        }
        output.initialize(device, outputWidth, outputHeight, DXGI_FORMAT_R8G8B8A8_UNORM, 4, true);
        hr(queue->GetTimestampFrequency(&timestampFrequency));
        D3D12_QUERY_HEAP_DESC queryDesc{};
        queryDesc.Type = D3D12_QUERY_HEAP_TYPE_TIMESTAMP;
        queryDesc.Count = 2;
        hr(device->CreateQueryHeap(&queryDesc, IID_PPV_ARGS(&queries)));
        D3D12_HEAP_PROPERTIES heap{};
        heap.Type = D3D12_HEAP_TYPE_READBACK;
        heap.CreationNodeMask = heap.VisibleNodeMask = 1;
        D3D12_RESOURCE_DESC buffer{};
        buffer.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
        buffer.Width = 16;
        buffer.Height = 1;
        buffer.DepthOrArraySize = 1;
        buffer.MipLevels = 1;
        buffer.SampleDesc.Count = 1;
        buffer.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
        hr(device->CreateCommittedResource(&heap, D3D12_HEAP_FLAG_NONE, &buffer,
                                           D3D12_RESOURCE_STATE_COPY_DEST, nullptr,
                                           IID_PPV_ARGS(&timings)));
    }
    ~NisRenderer() {
        if (firstWidth)
            freeResources(sl::kFeatureNIS, firstViewport);
        if (middleWidth)
            freeResources(sl::kFeatureNIS, intermediateViewport);
        freeResources(sl::kFeatureNIS, viewport);
    }
    double render(const std::vector<uint8_t> &frame, bool generated = false, bool reuse = false,
                  std::vector<uint8_t> *verificationRow = nullptr) {
        if (frame.size() != size_t(inputWidth) * inputHeight * 4)
            throw std::runtime_error("NIS frame length mismatch");
        hr(allocator->Reset());
        hr(list->Reset(allocator.Get(), nullptr));
        if (!reuse)
            color.copy(list.Get(), frame.data());
        auto &source = generated ? motion->record(list.Get(), previous, color) : color;
        ComPtr<ID3D12Resource> verification;
        D3D12_PLACED_SUBRESOURCE_FOOTPRINT footprint{};
        if (verificationRow && generated) {
            ComPtr<ID3D12Device> device;
            hr(queue->GetDevice(IID_PPV_ARGS(&device)));
            const auto textureDesc = source.texture->GetDesc();
            UINT64 bytes = 0;
            device->GetCopyableFootprints(&textureDesc, 0, 1, 0, &footprint, nullptr, nullptr,
                                          &bytes);
            D3D12_HEAP_PROPERTIES heap{};
            heap.Type = D3D12_HEAP_TYPE_READBACK;
            heap.CreationNodeMask = heap.VisibleNodeMask = 1;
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
            source.transition(list.Get(), D3D12_RESOURCE_STATE_COPY_SOURCE);
            D3D12_TEXTURE_COPY_LOCATION from{}, to{};
            from.pResource = source.texture.Get();
            from.Type = D3D12_TEXTURE_COPY_TYPE_SUBRESOURCE_INDEX;
            to.pResource = verification.Get();
            to.Type = D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT;
            to.PlacedFootprint = footprint;
            list->CopyTextureRegion(&to, 0, 0, 0, &from, nullptr);
            source.transition(list.Get(), D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
        }
        output.transition(list.Get(), D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
        sl::FrameToken *frameToken = nullptr;
        slCheck(token(frameToken, &index));
        list->EndQuery(queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, 0);
        if (firstWidth) {
            firstIntermediate.transition(list.Get(), D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
            auto src = source.tag(), dst = firstIntermediate.tag();
            sl::Extent from{0, 0, inputWidth, inputHeight}, to{0, 0, firstWidth, firstHeight};
            sl::ResourceTag tags[] = {{&src, sl::kBufferTypeScalingInputColor,
                                       sl::ResourceLifecycle::eOnlyValidNow, &from},
                                      {&dst, sl::kBufferTypeScalingOutputColor,
                                       sl::ResourceLifecycle::eOnlyValidNow, &to}};
            slCheck(tag(*frameToken, firstViewport, tags, 2, list.Get()));
            const sl::BaseStructure *inputs[] = {&firstViewport};
            slCheck(evaluate(sl::kFeatureNIS, *frameToken, inputs, 1, list.Get()));
            firstIntermediate.transition(list.Get(),
                                         D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
        }
        if (middleWidth) {
            intermediate.transition(list.Get(), D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
            auto src = firstWidth ? firstIntermediate.tag() : source.tag(),
                 dst = intermediate.tag();
            sl::Extent srcExtent{0, 0, firstWidth ? firstWidth : inputWidth,
                                 firstHeight ? firstHeight : inputHeight},
                dstExtent{0, 0, middleWidth, middleHeight};
            sl::ResourceTag firstTags[] = {{&src, sl::kBufferTypeScalingInputColor,
                                            sl::ResourceLifecycle::eOnlyValidNow, &srcExtent},
                                           {&dst, sl::kBufferTypeScalingOutputColor,
                                            sl::ResourceLifecycle::eOnlyValidNow, &dstExtent}};
            slCheck(tag(*frameToken, intermediateViewport, firstTags, 2, list.Get()));
            const sl::BaseStructure *firstInputs[] = {&intermediateViewport};
            slCheck(evaluate(sl::kFeatureNIS, *frameToken, firstInputs, 1, list.Get()));
            intermediate.transition(list.Get(), D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
        }
        auto in = middleWidth ? intermediate.tag() : source.tag(), out = output.tag();
        sl::Extent inExtent{0, 0, middleWidth ? middleWidth : inputWidth,
                            middleHeight ? middleHeight : inputHeight},
            outExtent{0, 0, outputWidth, outputHeight};
        sl::ResourceTag tags[] = {{&in, sl::kBufferTypeScalingInputColor,
                                   sl::ResourceLifecycle::eOnlyValidNow, &inExtent},
                                  {&out, sl::kBufferTypeScalingOutputColor,
                                   sl::ResourceLifecycle::eOnlyValidNow, &outExtent}};
        slCheck(tag(*frameToken, viewport, tags, 2, list.Get()));
        const sl::BaseStructure *inputs[] = {&viewport};
        slCheck(evaluate(sl::kFeatureNIS, *frameToken, inputs, 1, list.Get()));
        list->EndQuery(queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, 1);
        list->ResolveQueryData(queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, 0, 2, timings.Get(), 0);
        output.transition(list.Get(), D3D12_RESOURCE_STATE_COPY_SOURCE);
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
        hr(queue->Signal(fence.Get(), uint64_t(index) + 1));
        HANDLE event = CreateEventW(nullptr, FALSE, FALSE, nullptr);
        hr(fence->SetEventOnCompletion(uint64_t(index) + 1, event));
        auto wait = WaitForSingleObject(event, 10000);
        CloseHandle(event);
        if (wait != WAIT_OBJECT_0)
            throw std::runtime_error("NIS GPU timeout");
        if (verification) {
            const auto offset =
                footprint.Offset + UINT64(inputHeight / 2) * footprint.Footprint.RowPitch;
            const D3D12_RANGE read{static_cast<SIZE_T>(offset),
                                   static_cast<SIZE_T>(offset + inputWidth * 4)};
            uint8_t *pixels = nullptr;
            hr(verification->Map(0, &read, reinterpret_cast<void **>(&pixels)));
            verificationRow->resize(inputWidth);
            for (UINT x = 0; x < inputWidth; x++)
                (*verificationRow)[x] = pixels[offset + x * 4];
            const D3D12_RANGE written{0, 0};
            verification->Unmap(0, &written);
        }
        uint64_t *samples = nullptr;
        hr(timings->Map(0, nullptr, (void **)&samples));
        gpuMs = double(samples[1] - samples[0]) * 1000 / timestampFrequency;
        timings->Unmap(0, nullptr);
        hr(swap->Present(1, 0));
        index++;
        if (motion && !generated)
            std::swap(color, previous);
        return gpuMs;
    }
};
} // namespace nc
