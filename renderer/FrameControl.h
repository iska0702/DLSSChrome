#pragma once
namespace nc {
class FrameControl {
    PFun_slReflexSetOptions *reflexOptions{};
    PFun_slReflexSleep *sleep{};
    PFun_slReflexGetState *reflexState{};
    PFun_slPCLSetMarker *marker{};
    PFun_slDLSSGSetOptions *fgOptions{};
    PFun_slDLSSGGetState *fgState{};
    sl::ViewportHandle viewport{0};
    sl::DLSSGState generationState{};
    bool fgEnabled = false;
    bool reflexEnabled = false;
    uint32_t generated = 0;

  public:
    FrameControl(PFun_slGetFeatureFunction *functions, int reflexMode, int multiplier,
                 float targetFps, unsigned width, unsigned height) {
        void *fn = nullptr;
        if (functions(sl::kFeatureReflex, "slReflexSetOptions", fn) == sl::Result::eOk)
            reflexOptions = (PFun_slReflexSetOptions *)fn;
        fn = nullptr;
        if (functions(sl::kFeatureReflex, "slReflexSleep", fn) == sl::Result::eOk)
            sleep = (PFun_slReflexSleep *)fn;
        fn = nullptr;
        if (functions(sl::kFeatureReflex, "slReflexGetState", fn) == sl::Result::eOk)
            reflexState = (PFun_slReflexGetState *)fn;
        fn = nullptr;
        if (functions(sl::kFeaturePCL, "slPCLSetMarker", fn) == sl::Result::eOk)
            marker = (PFun_slPCLSetMarker *)fn;
        if (reflexOptions) {
            sl::ReflexOptions opt{};
            opt.mode = sl::ReflexMode(multiplier ? std::max(1, reflexMode) : reflexMode);
            if (opt.mode != sl::ReflexMode::eOff) {
                sl::ReflexState state{};
                if (!reflexState || reflexState(state) != sl::Result::eOk ||
                    !state.lowLatencyAvailable)
                    throw std::runtime_error("Reflex low latency unavailable");
                reflexEnabled = true;
            }
            if (targetFps > 0 && multiplier != 7)
                opt.frameLimitUs = uint32_t(1000000 / targetFps);
            slCheck(reflexOptions(opt));
        } else if (reflexMode || multiplier)
            throw std::runtime_error("Reflex plugin is unavailable");
        if (!multiplier)
            return;
        fn = nullptr;
        slCheck(functions(sl::kFeatureDLSS_G, "slDLSSGSetOptions", fn));
        fgOptions = (PFun_slDLSSGSetOptions *)fn;
        fn = nullptr;
        slCheck(functions(sl::kFeatureDLSS_G, "slDLSSGGetState", fn));
        fgState = (PFun_slDLSSGGetState *)fn;
        if (!fgOptions || !fgState)
            throw std::runtime_error("Frame Generation API unavailable");
        slCheck(fgState(viewport, generationState, nullptr));
        if (!generationState.numFramesToGenerateMax)
            throw std::runtime_error("No supported frame multiplier");
        sl::DLSSGOptions opts{};
        if (multiplier == 7) {
            if (generationState.bIsDynamicMFGSupported != sl::Boolean::eTrue)
                throw std::runtime_error("Dynamic Multi Frame Generation unavailable");
            opts.mode = sl::DLSSGMode::eDynamic;
            opts.dynamicTargetFrameRate = targetFps;
        } else {
            opts.mode = multiplier == 1 ? sl::DLSSGMode::eAuto : sl::DLSSGMode::eOn;
            opts.numFramesToGenerate = multiplier == 1 ? 1 : uint32_t(multiplier - 1);
            if (opts.numFramesToGenerate > generationState.numFramesToGenerateMax)
                throw std::runtime_error("Frame multiplier exceeds SDK limit");
        }
        opts.numBackBuffers = 2;
        opts.mvecDepthWidth = width;
        opts.mvecDepthHeight = height;
        opts.colorWidth = 1280;
        opts.colorHeight = 720;
        opts.colorBufferFormat = DXGI_FORMAT_R8G8B8A8_UNORM;
        opts.mvecBufferFormat = DXGI_FORMAT_R32G32_FLOAT;
        opts.depthBufferFormat = DXGI_FORMAT_R32_FLOAT;
        opts.hudLessBufferFormat = DXGI_FORMAT_R8G8B8A8_UNORM;
        slCheck(fgOptions(viewport, opts));
        fgEnabled = true;
    }
    ~FrameControl() {
        if (fgEnabled) {
            sl::DLSSGOptions options{};
            fgOptions(viewport, options);
        }
        if (reflexOptions) {
            sl::ReflexOptions options{};
            reflexOptions(options);
        }
    }
    bool frameGeneration() const { return fgEnabled; }
    bool reflex() const { return reflexEnabled; }
    void begin(sl::FrameToken &frame, ID3D12CommandQueue *queue) {
        if (fgEnabled && generationState.inputsProcessingCompletionFence &&
            generationState.lastPresentInputsProcessingCompletionFenceValue)
            hr(queue->Wait((ID3D12Fence *)generationState.inputsProcessingCompletionFence,
                           generationState.lastPresentInputsProcessingCompletionFenceValue));
        if (sleep)
            slCheck(sleep(frame));
        mark(sl::PCLMarker::eRenderSubmitStart, frame);
    }
    void mark(sl::PCLMarker type, sl::FrameToken &frame) {
        if (marker)
            slCheck(marker(type, frame));
    }
    unsigned finish(sl::FrameToken &frame) {
        mark(sl::PCLMarker::ePresentEnd, frame);
        if (!fgEnabled)
            return 1;
        slCheck(fgState(viewport, generationState, nullptr));
        if (generationState.status != sl::DLSSGStatus::eOk)
            throw std::runtime_error("Frame generation status flags " +
                                     std::to_string(uint32_t(generationState.status)));
        if (generationState.numFramesActuallyPresented > 1)
            generated += generationState.numFramesActuallyPresented - 1;
        return generationState.numFramesActuallyPresented;
    }
    unsigned generatedFrames() const { return generated; }
};
} // namespace nc
