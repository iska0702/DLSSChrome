#pragma once
namespace nc {
// Streamline 2.14.16 declares the feature ID, but supplies neither the
// Neural Rendering plugin nor its public integration interface.
inline json neuralRenderingAvailability(const fs::path &runtime) {
    std::string reason;
    if (runtime.empty())
        reason = "SDK Missing";
    else if (!fs::exists(runtime / L"sl.dlss_nr.dll"))
        reason = "Plugin Missing";
    else
        reason = "SDK Missing: Neural Rendering integration header is unavailable";
    return {{"name", "Neural Rendering"}, {"status", "Unavailable"}, {"reason", reason}};
}
} // namespace nc
