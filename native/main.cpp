#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <winternl.h>
#include <dxgi1_6.h>
#include <d3d12.h>
#include <d3dkmthk.h>
#include <wrl/client.h>
#include <wintrust.h>
#include <softpub.h>
#include <shobjidl.h>
#include <nvapi.h>
#include <sl.h>
#include <sl_dlss.h>
#include <sl_dlss_g.h>
#include <sl_nis.h>
#include <sl_reflex.h>
#include <sl_pcl.h>
#include <sl_helpers.h>
#include <nlohmann/json.hpp>
#include <filesystem>
#include <iostream>
#include <fstream>
#include <fcntl.h>
#include <io.h>
#include <chrono>
#include <thread>
#include <sstream>
#include <algorithm>
#include <cmath>
#include <memory>
#include <vector>
#include <string>
using json = nlohmann::json;
using Microsoft::WRL::ComPtr;
namespace fs = std::filesystem;
#include "../renderer/DlssRenderer.h"
#include "../renderer/NisRenderer.h"
#include "NeuralRendering.h"
std::string utf8(const std::wstring &s) {
    if (s.empty())
        return {};
    int n = WideCharToMultiByte(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0, nullptr, nullptr);
    std::string out(n, '\0');
    WideCharToMultiByte(CP_UTF8, 0, s.data(), (int)s.size(), out.data(), n, nullptr, nullptr);
    return out;
}
bool trusted(const fs::path &p) {
    WINTRUST_FILE_INFO file{sizeof(file), p.c_str()};
    WINTRUST_DATA data{};
    data.cbStruct = sizeof(data);
    data.dwUIChoice = WTD_UI_NONE;
    data.fdwRevocationChecks = WTD_REVOKE_NONE;
    data.dwUnionChoice = WTD_CHOICE_FILE;
    data.pFile = &file;
    data.dwStateAction = WTD_STATEACTION_VERIFY;
    GUID action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    bool valid = WinVerifyTrust(nullptr, &action, &data) == ERROR_SUCCESS;
    if (valid) {
        auto provider = WTHelperProvDataFromStateData(data.hWVTStateData);
        auto signer = provider ? WTHelperGetProvSignerFromChain(provider, 0, FALSE, 0) : nullptr;
        wchar_t name[256]{};
        if (signer && signer->csCertChain)
            CertGetNameStringW(signer->pasCertChain[0].pCert, CERT_NAME_SIMPLE_DISPLAY_TYPE, 0,
                               nullptr, name, 256);
        valid = std::wstring(name) == L"NVIDIA Corporation";
    }
    data.dwStateAction = WTD_STATEACTION_CLOSE;
    WinVerifyTrust(nullptr, &action, &data);
    return valid;
}
std::string architecture(const fs::path &path) {
    std::ifstream file(path, std::ios::binary);
    IMAGE_DOS_HEADER dos{};
    file.read((char *)&dos, sizeof(dos));
    if (!file || dos.e_magic != IMAGE_DOS_SIGNATURE || dos.e_lfanew <= 0)
        return "Unknown";
    file.seekg(dos.e_lfanew);
    DWORD signature = 0;
    IMAGE_FILE_HEADER header{};
    file.read((char *)&signature, sizeof(signature));
    file.read((char *)&header, sizeof(header));
    if (!file || signature != IMAGE_NT_SIGNATURE)
        return "Unknown";
    if (header.Machine == IMAGE_FILE_MACHINE_AMD64)
        return "x64";
    if (header.Machine == IMAGE_FILE_MACHINE_I386)
        return "x86";
    if (header.Machine == IMAGE_FILE_MACHINE_ARM64)
        return "ARM64";
    return "Unknown";
}
std::string version(const fs::path &path) {
    DWORD unused = 0;
    DWORD size = GetFileVersionInfoSizeW(path.c_str(), &unused);
    std::vector<char> buffer(size);
    VS_FIXEDFILEINFO *info = nullptr;
    UINT count = 0;
    if (!size || !GetFileVersionInfoW(path.c_str(), 0, size, buffer.data()) ||
        !VerQueryValueW(buffer.data(), L"\\", (void **)&info, &count))
        return {};
    return std::to_string(HIWORD(info->dwFileVersionMS)) + "." +
           std::to_string(LOWORD(info->dwFileVersionMS)) + "." +
           std::to_string(HIWORD(info->dwFileVersionLS)) + "." +
           std::to_string(LOWORD(info->dwFileVersionLS));
}
fs::path resolve(fs::path root) {
    for (auto sub :
         {L"bin/x64/production", L"bin/x64", L"bin", L"x64", L"", L"bin/x64/development"})
        if (fs::is_regular_file(root / sub / L"sl.interposer.dll"))
            return fs::absolute(root / sub);
    return {};
}
json gpuMetrics(const DXGI_ADAPTER_DESC1 &adapter) {
    json values = {{"name", utf8(adapter.Description)},
                   {"vramBytes", adapter.DedicatedVideoMemory},
                   {"vendorId", adapter.VendorId}};
    D3DKMT_OPENADAPTERFROMLUID open{};
    open.AdapterLuid = adapter.AdapterLuid;
    if (D3DKMTOpenAdapterFromLuid(&open) == 0) {
        D3DKMT_WDDM_2_7_CAPS caps{};
        D3DKMT_QUERYADAPTERINFO query{open.hAdapter, KMTQAITYPE_WDDM_2_7_CAPS, &caps, sizeof(caps)};
        if (D3DKMTQueryAdapterInfo(&query) == 0)
            values["hardwareScheduling"] = bool(caps.HwSchEnabled);
        D3DKMT_CLOSEADAPTER close{open.hAdapter};
        D3DKMTCloseAdapter(&close);
    }
    if (adapter.VendorId != 0x10de || NvAPI_Initialize() != NVAPI_OK)
        return values;
    NvU32 driver = 0;
    NvAPI_ShortString branch{};
    if (NvAPI_SYS_GetDriverAndBranchVersion(&driver, branch) == NVAPI_OK)
        values["driverVersion"] = std::to_string(driver / 100) + "." +
                                  (driver % 100 < 10 ? "0" : "") + std::to_string(driver % 100);
    NvPhysicalGpuHandle handles[NVAPI_MAX_PHYSICAL_GPUS]{};
    NvU32 count = 0;
    if (NvAPI_EnumPhysicalGPUs(handles, &count) == NVAPI_OK)
        for (NvU32 i = 0; i < count; i++) {
            NvLogicalGpuHandle logical{};
            LUID luid{};
            NV_LOGICAL_GPU_DATA logicalInfo{};
            logicalInfo.version = NV_LOGICAL_GPU_DATA_VER;
            logicalInfo.pOSAdapterId = &luid;
            if (NvAPI_GetLogicalGPUFromPhysicalGPU(handles[i], &logical) != NVAPI_OK ||
                NvAPI_GPU_GetLogicalGpuInfo(logical, &logicalInfo) != NVAPI_OK ||
                luid.HighPart != adapter.AdapterLuid.HighPart ||
                luid.LowPart != adapter.AdapterLuid.LowPart)
                continue;
            NV_GPU_ARCH_INFO arch{};
            arch.version = NV_GPU_ARCH_INFO_VER;
            if (NvAPI_GPU_GetArchInfo(handles[i], &arch) == NVAPI_OK) {
                values["architectureId"] = uint32_t(arch.architecture_id);
                switch (arch.architecture_id) {
                case NV_GPU_ARCHITECTURE_TU100:
                    values["architecture"] = "Turing";
                    break;
                case NV_GPU_ARCHITECTURE_GA100:
                    values["architecture"] = "Ampere";
                    break;
                case NV_GPU_ARCHITECTURE_AD100:
                    values["architecture"] = "Ada Lovelace";
                    break;
                case NV_GPU_ARCHITECTURE_GB200:
                    values["architecture"] = "Blackwell";
                    break;
                default:
                    values["architecture"] = "Unknown";
                }
            }
            NV_GPU_MEMORY_INFO_EX memory{};
            memory.version = NV_GPU_MEMORY_INFO_EX_VER;
            if (NvAPI_GPU_GetMemoryInfoEx(handles[i], &memory) == NVAPI_OK &&
                memory.dedicatedVideoMemory >= memory.curAvailableDedicatedVideoMemory)
                values["usedVramBytes"] =
                    memory.dedicatedVideoMemory - memory.curAvailableDedicatedVideoMemory;
            NV_GPU_DYNAMIC_PSTATES_INFO_EX utilization{};
            utilization.version = NV_GPU_DYNAMIC_PSTATES_INFO_EX_VER;
            if (NvAPI_GPU_GetDynamicPstatesInfoEx(handles[i], &utilization) == NVAPI_OK &&
                utilization.utilization[0].bIsPresent)
                values["gpuUsage"] = utilization.utilization[0].percentage;
            NV_GPU_THERMAL_SETTINGS thermal{};
            thermal.version = NV_GPU_THERMAL_SETTINGS_VER;
            if (NvAPI_GPU_GetThermalSettings(handles[i], NVAPI_THERMAL_TARGET_ALL, &thermal) ==
                NVAPI_OK)
                for (NvU32 j = 0; j < thermal.count; j++)
                    if (thermal.sensor[j].target == NVAPI_THERMAL_TARGET_GPU) {
                        values["temperature"] = thermal.sensor[j].currentTemp;
                        break;
                    }
            break;
        }
    NvAPI_Unload();
    return values;
}
json telemetry() {
    ComPtr<IDXGIFactory6> factory;
    ComPtr<IDXGIAdapter1> adapter;
    if (SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&factory))))
        for (UINT i = 0;
             factory->EnumAdapterByGpuPreference(i, DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE,
                                                 IID_PPV_ARGS(&adapter)) != DXGI_ERROR_NOT_FOUND;
             i++) {
            DXGI_ADAPTER_DESC1 desc{};
            adapter->GetDesc1(&desc);
            if (!(desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE))
                return {{"gpu", gpuMetrics(desc)}};
        }
    return {{"gpu", nullptr}};
}
struct Feature {
    const char *label;
    const wchar_t *dll;
    sl::Feature id;
};
const Feature features[] = {
    {"DLSS Super Resolution", L"sl.dlss.dll", sl::kFeatureDLSS},
    {"Frame Generation", L"sl.dlss_g.dll", sl::kFeatureDLSS_G},
    {"Reflex", L"sl.reflex.dll", sl::kFeatureReflex},
    {"NVIDIA Image Scaling", L"sl.nis.dll", sl::kFeatureNIS},
};
json testNis(ID3D12Device *device, HMODULE lib, PFun_slGetFeatureFunction *getFunction,
             const std::vector<uint8_t> *source = nullptr, UINT width = 128, UINT height = 128,
             ID3D12CommandQueue *captureQueue = nullptr, IDXGISwapChain3 *swap = nullptr) {
    auto require = [](HRESULT hr) {
        if (FAILED(hr))
            throw std::runtime_error("D3D12 operation failed: " + std::to_string(hr));
    };
    auto check = [](sl::Result r) {
        if (r != sl::Result::eOk)
            throw std::runtime_error(sl::getResultAsStr(r));
    };
    auto eval = (PFun_slEvaluateFeature *)GetProcAddress(lib, "slEvaluateFeature");
    auto tokenFn = (PFun_slGetNewFrameToken *)GetProcAddress(lib, "slGetNewFrameToken");
    auto tag = (PFun_slSetTagForFrame *)GetProcAddress(lib, "slSetTagForFrame");
    auto freeFn = (PFun_slFreeResources *)GetProcAddress(lib, "slFreeResources");
    void *set = nullptr;
    check(getFunction(sl::kFeatureNIS, "slNISSetOptions", set));
    if (!eval || !tokenFn || !tag || !freeFn || !set)
        throw std::runtime_error("NIS entry point missing");
    ComPtr<ID3D12CommandQueue> queue;
    D3D12_COMMAND_QUEUE_DESC q{};
    q.Type = D3D12_COMMAND_LIST_TYPE_DIRECT;
    if (captureQueue)
        queue = captureQueue;
    else
        require(device->CreateCommandQueue(&q, IID_PPV_ARGS(&queue)));
    ComPtr<ID3D12CommandAllocator> allocator;
    require(device->CreateCommandAllocator(q.Type, IID_PPV_ARGS(&allocator)));
    ComPtr<ID3D12GraphicsCommandList> list;
    require(device->CreateCommandList(0, q.Type, allocator.Get(), nullptr, IID_PPV_ARGS(&list)));
    D3D12_HEAP_PROPERTIES heap{};
    heap.Type = D3D12_HEAP_TYPE_DEFAULT;
    heap.CreationNodeMask = heap.VisibleNodeMask = 1;
    D3D12_RESOURCE_DESC desc{};
    desc.Dimension = D3D12_RESOURCE_DIMENSION_TEXTURE2D;
    desc.Width = width;
    desc.Height = height;
    desc.DepthOrArraySize = 1;
    desc.MipLevels = 1;
    desc.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
    desc.SampleDesc.Count = 1;
    ComPtr<ID3D12Resource> input, output, upload, readback;
    require(device->CreateCommittedResource(&heap, D3D12_HEAP_FLAG_NONE, &desc,
                                            D3D12_RESOURCE_STATE_COPY_DEST, nullptr,
                                            IID_PPV_ARGS(&input)));
    D3D12_PLACED_SUBRESOURCE_FOOTPRINT inFoot{}, outFoot{};
    UINT64 inBytes = 0, outBytes = 0;
    device->GetCopyableFootprints(&desc, 0, 1, 0, &inFoot, nullptr, nullptr, &inBytes);
    desc.Width = width * 2;
    desc.Height = height * 2;
    desc.Flags = D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS;
    require(device->CreateCommittedResource(&heap, D3D12_HEAP_FLAG_NONE, &desc,
                                            D3D12_RESOURCE_STATE_UNORDERED_ACCESS, nullptr,
                                            IID_PPV_ARGS(&output)));
    device->GetCopyableFootprints(&desc, 0, 1, 0, &outFoot, nullptr, nullptr, &outBytes);
    D3D12_RESOURCE_DESC buffer{};
    buffer.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
    buffer.Width = inBytes;
    buffer.Height = 1;
    buffer.DepthOrArraySize = 1;
    buffer.MipLevels = 1;
    buffer.SampleDesc.Count = 1;
    buffer.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
    heap.Type = D3D12_HEAP_TYPE_UPLOAD;
    require(device->CreateCommittedResource(&heap, D3D12_HEAP_FLAG_NONE, &buffer,
                                            D3D12_RESOURCE_STATE_GENERIC_READ, nullptr,
                                            IID_PPV_ARGS(&upload)));
    buffer.Width = outBytes;
    heap.Type = D3D12_HEAP_TYPE_READBACK;
    if (!swap)
        require(device->CreateCommittedResource(&heap, D3D12_HEAP_FLAG_NONE, &buffer,
                                                D3D12_RESOURCE_STATE_COPY_DEST, nullptr,
                                                IID_PPV_ARGS(&readback)));
    uint8_t *pixels = nullptr;
    require(upload->Map(0, nullptr, (void **)&pixels));
    for (unsigned y = 0; y < height; y++) {
        if (source)
            memcpy(pixels + y * inFoot.Footprint.RowPitch, source->data() + size_t(y) * width * 4,
                   width * 4);
        else
            for (unsigned x = 0; x < width; x++) {
                auto p = pixels + y * inFoot.Footprint.RowPitch + x * 4;
                p[0] = uint8_t(x * 2);
                p[1] = uint8_t(y * 2);
                p[2] = 128;
                p[3] = 255;
            }
    }
    upload->Unmap(0, nullptr);
    D3D12_TEXTURE_COPY_LOCATION src{}, dst{};
    src.pResource = upload.Get();
    src.Type = D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT;
    src.PlacedFootprint = inFoot;
    dst.pResource = input.Get();
    dst.Type = D3D12_TEXTURE_COPY_TYPE_SUBRESOURCE_INDEX;
    list->CopyTextureRegion(&dst, 0, 0, 0, &src, nullptr);
    auto barrier = [&](ID3D12Resource *resource, D3D12_RESOURCE_STATES before,
                       D3D12_RESOURCE_STATES after) {
        D3D12_RESOURCE_BARRIER b{};
        b.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
        b.Transition = {resource, D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES, before, after};
        list->ResourceBarrier(1, &b);
    };
    barrier(input.Get(), D3D12_RESOURCE_STATE_COPY_DEST,
            D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
    sl::ViewportHandle viewport(0);
    sl::FrameToken *frame = nullptr;
    check(tokenFn(frame, nullptr));
    sl::NISOptions options{};
    options.mode = sl::NISMode::eScaler;
    options.sharpness = 0.3f;
    check(((PFun_slNISSetOptions *)set)(viewport, options));
    sl::Resource in{sl::ResourceType::eTex2d, input.Get(), nullptr, nullptr,
                    D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE};
    sl::Resource out{sl::ResourceType::eTex2d, output.Get(), nullptr, nullptr,
                     D3D12_RESOURCE_STATE_UNORDERED_ACCESS};
    sl::Extent inputExtent{0, 0, width, height}, outputExtent{0, 0, width * 2, height * 2};
    sl::ResourceTag tags[] = {
        {&in, sl::kBufferTypeScalingInputColor, sl::ResourceLifecycle::eOnlyValidNow, &inputExtent},
        {&out, sl::kBufferTypeScalingOutputColor, sl::ResourceLifecycle::eOnlyValidNow,
         &outputExtent}};
    check(tag(*frame, viewport, tags, 2, list.Get()));
    const sl::BaseStructure *inputs[] = {&viewport};
    check(eval(sl::kFeatureNIS, *frame, inputs, 1, list.Get()));
    barrier(output.Get(), D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_STATE_COPY_SOURCE);
    ComPtr<ID3D12Resource> back;
    if (swap) {
        require(swap->GetBuffer(swap->GetCurrentBackBufferIndex(), IID_PPV_ARGS(&back)));
        barrier(back.Get(), D3D12_RESOURCE_STATE_PRESENT, D3D12_RESOURCE_STATE_COPY_DEST);
        list->CopyResource(back.Get(), output.Get());
        barrier(back.Get(), D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_STATE_PRESENT);
    } else {
        src.pResource = output.Get();
        src.Type = D3D12_TEXTURE_COPY_TYPE_SUBRESOURCE_INDEX;
        src.SubresourceIndex = 0;
        dst.pResource = readback.Get();
        dst.Type = D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT;
        dst.PlacedFootprint = outFoot;
        list->CopyTextureRegion(&dst, 0, 0, 0, &src, nullptr);
    }
    require(list->Close());
    ID3D12CommandList *lists[] = {list.Get()};
    queue->ExecuteCommandLists(1, lists);
    ComPtr<ID3D12Fence> fence;
    require(device->CreateFence(0, D3D12_FENCE_FLAG_NONE, IID_PPV_ARGS(&fence)));
    require(queue->Signal(fence.Get(), 1));
    HANDLE event = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    require(fence->SetEventOnCompletion(1, event));
    auto wait = WaitForSingleObject(event, 10000);
    CloseHandle(event);
    if (wait != WAIT_OBJECT_0)
        throw std::runtime_error("GPU timeout");
    if (swap) {
        require(swap->Present(1, 0));
        check(freeFn(sl::kFeatureNIS, viewport));
        return {{"status", "Active"}};
    }
    require(readback->Map(0, nullptr, (void **)&pixels));
    auto first = pixels[0];
    auto last = pixels[255 * 4];
    auto middle = pixels[128 * outFoot.Footprint.RowPitch + 128 * 4 + 2];
    readback->Unmap(0, nullptr);
    check(freeFn(sl::kFeatureNIS, viewport));
    return {{"status", last > first && middle > 50 ? "Active" : "Error"},
            {"inputWidth", 128},
            {"outputWidth", 256},
            {"firstRed", first},
            {"lastRed", last},
            {"middleBlue", middle}};
}
LRESULT CALLBACK captureWnd(HWND hwnd, UINT msg, WPARAM w, LPARAM l) {
    if (msg == WM_CLOSE) {
        DestroyWindow(hwnd);
        return 0;
    }
    if (msg == WM_DESTROY) {
        PostQuitMessage(0);
        return 0;
    }
    if (msg == WM_KEYDOWN && w == VK_F11 && !GetPropW(hwnd, L"NeuralChromeFG")) {
        static WINDOWPLACEMENT placement{sizeof(placement)};
        if (GetWindowLongPtrW(hwnd, GWL_STYLE) & WS_OVERLAPPEDWINDOW) {
            GetWindowPlacement(hwnd, &placement);
            MONITORINFO monitor{sizeof(monitor)};
            GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &monitor);
            SetWindowLongPtrW(hwnd, GWL_STYLE, WS_POPUP | WS_VISIBLE);
            SetWindowPos(hwnd, HWND_TOP, monitor.rcMonitor.left, monitor.rcMonitor.top,
                         monitor.rcMonitor.right - monitor.rcMonitor.left,
                         monitor.rcMonitor.bottom - monitor.rcMonitor.top, SWP_FRAMECHANGED);
        } else {
            SetWindowLongPtrW(hwnd, GWL_STYLE, WS_OVERLAPPEDWINDOW | WS_VISIBLE);
            SetWindowPlacement(hwnd, &placement);
            SetWindowPos(hwnd, nullptr, 0, 0, 0, 0,
                         SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED);
        }
        return 0;
    }
    return DefWindowProcW(hwnd, msg, w, l);
}
void sendResponse(SOCKET client, const std::string &origin, int code, const json &payload) {
    auto body = payload.dump();
    std::string response = "HTTP/1.1 " + std::to_string(code) + (code == 200 ? " OK" : " Error") +
                           "\r\nAccess-Control-Allow-Origin: " + origin +
                           "\r\nAccess-Control-Allow-Methods: POST, "
                           "OPTIONS\r\nAccess-Control-Allow-Headers: content-type, "
                           "x-neural-token, x-neural-sequence\r\nAccess-Control-Max-Age: "
                           "600\r\nAccess-Control-Allow-Private-Network: "
                           "true\r\nContent-Type: application/json\r\nConnection: "
                           "keep-alive\r\nContent-Length: " +
                           std::to_string(body.size()) + "\r\n\r\n" + body;
    for (size_t pos = 0; pos < response.size();) {
        int n = send(client, response.data() + pos, (int)(response.size() - pos), 0);
        if (n <= 0)
            break;
        pos += n;
    }
}

void captureLoop(ID3D12Device *device, IDXGIFactory6 *factory, HMODULE lib,
                 PFun_slGetFeatureFunction *getFunction, unsigned short port,
                 const std::string &token, const std::string &origin, bool scene, float sharpness,
                 sl::DLSSMode mode, int reflexMode, int multiplier, float targetFps,
                 UINT inputHeight, UINT outputHeight) {
    const UINT captureHeight = scene ? 360 : inputHeight, captureWidth = captureHeight * 16 / 9;
    const UINT outHeight = scene ? 720 : outputHeight, outWidth = outHeight * 16 / 9;
    WSADATA winsock{};
    if (WSAStartup(MAKEWORD(2, 2), &winsock))
        throw std::runtime_error("WSAStartup failed");
    SOCKET listener = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    address.sin_port = htons(port);
    BOOL exclusive = TRUE;
    setsockopt(listener, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, (char *)&exclusive, sizeof(exclusive));
    if (bind(listener, (sockaddr *)&address, sizeof(address)) || listen(listener, 4)) {
        closesocket(listener);
        WSACleanup();
        throw std::runtime_error("Loopback bind failed");
    }
    u_long nonblocking = 1;
    ioctlsocket(listener, FIONBIO, &nonblocking);
    auto instance = GetModuleHandleW(nullptr);
    WNDCLASSW wc{};
    wc.lpfnWndProc = captureWnd;
    wc.hInstance = instance;
    wc.lpszClassName = L"NeuralChromeCapture";
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    RegisterClassW(&wc);
    HWND window = CreateWindowW(wc.lpszClassName,
                                scene ? L"NeuralChrome • DLSS compatible scene (F11)"
                                      : L"NeuralChrome • NIS Capture (F11)",
                                WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT, 1300, 770,
                                nullptr, nullptr, instance, nullptr);
    if (!window) {
        closesocket(listener);
        WSACleanup();
        throw std::runtime_error("Window creation failed");
    }
    ShowWindow(window, SW_SHOWNOACTIVATE);
    if (multiplier)
        SetPropW(window, L"NeuralChromeFG", (HANDLE)1);
    ComPtr<ID3D12Device> proxyDevice = device;
    ComPtr<IDXGIFactory6> proxyFactory = factory;
    if (multiplier) {
        auto upgrade = (PFun_slUpgradeInterface *)GetProcAddress(lib, "slUpgradeInterface");
        if (!upgrade)
            throw std::runtime_error("Streamline hook missing");
        auto d = proxyDevice.Detach();
        auto dr = upgrade((void **)&d);
        proxyDevice.Attach(d);
        nc::slCheck(dr);
        auto f = proxyFactory.Detach();
        auto fr = upgrade((void **)&f);
        proxyFactory.Attach(f);
        nc::slCheck(fr);
    }
    ComPtr<ID3D12CommandQueue> queue;
    D3D12_COMMAND_QUEUE_DESC q{};
    q.Type = D3D12_COMMAND_LIST_TYPE_DIRECT;
    if (FAILED(proxyDevice->CreateCommandQueue(&q, IID_PPV_ARGS(&queue))))
        throw std::runtime_error("Queue creation failed");
    DXGI_SWAP_CHAIN_DESC1 desc{};
    desc.Width = outWidth;
    desc.Height = outHeight;
    desc.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
    desc.SampleDesc.Count = 1;
    desc.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
    desc.BufferCount = 2;
    desc.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;
    desc.Scaling = DXGI_SCALING_STRETCH;
    ComPtr<IDXGISwapChain1> swap1;
    ComPtr<IDXGISwapChain3> swap;
    if (FAILED(proxyFactory->CreateSwapChainForHwnd(queue.Get(), window, &desc, nullptr, nullptr,
                                                    &swap1)) ||
        FAILED(swap1.As(&swap)))
        throw std::runtime_error("Swap chain creation failed");
    factory->MakeWindowAssociation(window, DXGI_MWA_NO_ALT_ENTER);
    std::unique_ptr<nc::DlssRenderer> dlss;
    if (scene)
        dlss = std::make_unique<nc::DlssRenderer>(device, queue.Get(), swap.Get(), lib, getFunction,
                                                  mode, reflexMode, multiplier, targetFps);
    std::unique_ptr<nc::NisRenderer> nis;
    if (!scene)
        nis = std::make_unique<nc::NisRenderer>(device, queue.Get(), swap.Get(), lib, getFunction,
                                                sharpness, captureWidth, captureHeight, outWidth,
                                                outHeight, targetFps > 0);
    bool running = true;
    HANDLE frameTimer =
        targetFps > 0 && !scene
            ? CreateWaitableTimerExW(nullptr, nullptr, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION,
                                     TIMER_ALL_ACCESS)
            : nullptr;
    uint64_t presented = 0, actualPresented = 0;
    uint64_t videoGenerated = 0;
    std::string lastSequence;
    json lastResponse;
    std::vector<SOCKET> clients;
    ComPtr<IDXGIAdapter3> memoryAdapter;
    factory->EnumAdapterByLuid(device->GetAdapterLuid(), IID_PPV_ARGS(&memoryAdapter));
    auto start = std::chrono::steady_clock::now(), last = start;
    std::ofstream trace(fs::temp_directory_path() / L"NeuralChrome-capture.log", std::ios::app);
    trace << "Capture listening" << std::endl;
    while (running) {
        MSG msg{};
        while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
            if (msg.message == WM_QUIT)
                running = false;
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        if (!running)
            break;
        if (std::chrono::steady_clock::now() - last > std::chrono::seconds(60))
            break;
        fd_set readable;
        FD_ZERO(&readable);
        FD_SET(listener, &readable);
        for (auto socket : clients)
            FD_SET(socket, &readable);
        timeval pollTimeout{0, 1000};
        if (select(0, &readable, nullptr, nullptr, &pollTimeout) <= 0)
            continue;
        if (FD_ISSET(listener, &readable)) {
            SOCKET incoming = accept(listener, nullptr, nullptr);
            if (incoming != INVALID_SOCKET) {
                if (clients.size() >= 16)
                    closesocket(incoming);
                else {
                    u_long block = 0;
                    ioctlsocket(incoming, FIONBIO, &block);
                    DWORD timeout = 2000;
                    setsockopt(incoming, SOL_SOCKET, SO_RCVTIMEO,
                               reinterpret_cast<char *>(&timeout), sizeof(timeout));
                    setsockopt(incoming, SOL_SOCKET, SO_SNDTIMEO,
                               reinterpret_cast<char *>(&timeout), sizeof(timeout));
                    BOOL noDelay = TRUE;
                    setsockopt(incoming, IPPROTO_TCP, TCP_NODELAY,
                               reinterpret_cast<char *>(&noDelay), sizeof(noDelay));
                    clients.push_back(incoming);
                }
            }
        }
        const auto found = std::find_if(clients.begin(), clients.end(), [&](SOCKET socket) {
            return FD_ISSET(socket, &readable) != 0;
        });
        if (found == clients.end())
            continue;
        SOCKET client = *found;
        std::string header;
        char chunk[8192];
        size_t split = std::string::npos;
        while (header.size() < 16384 && (split = header.find("\r\n\r\n")) == std::string::npos) {
            int n = recv(client, chunk, sizeof(chunk), 0);
            if (n <= 0)
                break;
            header.append(chunk, n);
        }
        if (split != std::string::npos) {
            std::string fields = header.substr(0, split);
            std::istringstream lines(fields);
            std::string line;
            std::getline(lines, line);
            auto requestLine = line;
            std::string requestOrigin, auth, sequence;
            size_t contentLength = 0;
            while (std::getline(lines, line)) {
                if (!line.empty() && line.back() == '\r')
                    line.pop_back();
                auto colon = line.find(':');
                if (colon == std::string::npos)
                    continue;
                auto key = line.substr(0, colon);
                std::transform(key.begin(), key.end(), key.begin(),
                               [](unsigned char c) { return char(std::tolower(c)); });
                auto value = line.substr(colon + 1);
                while (!value.empty() && value.front() == ' ')
                    value.erase(value.begin());
                if (key == "origin")
                    requestOrigin = value;
                else if (key == "x-neural-token")
                    auth = value;
                else if (key == "x-neural-sequence")
                    sequence = value;
                else if (key == "content-length") {
                    try {
                        contentLength = std::stoull(value);
                    } catch (...) {
                        contentLength = 0;
                    }
                }
            }
            const bool framePair = !scene && requestLine.rfind("POST /pair ", 0) == 0;
            const bool motionCheck =
                !scene && targetFps > 0 && requestLine.rfind("POST /motion-check ", 0) == 0;
            if (requestLine.rfind("POST /frame ", 0) != 0 && !framePair && !motionCheck)
                trace << requestLine << " | origin: " << requestOrigin
                      << " | authorized: " << (auth == token) << std::endl;
            if (!requestOrigin.empty() && requestOrigin != origin)
                sendResponse(client, origin, 403, {{"error", "Origin rejected"}});
            else if (requestLine.rfind("OPTIONS ", 0) == 0)
                sendResponse(client, origin, 200, {{"ready", true}});
            else if (auth != token)
                sendResponse(client, origin, 403, {{"error", "Token rejected"}});
            else if (requestLine.rfind("POST /stop ", 0) == 0) {
                sendResponse(client, origin, 200, {{"stopped", true}});
                running = false;
            } else if (requestLine.rfind("POST /ready ", 0) == 0) {
                last = std::chrono::steady_clock::now();
                sendResponse(client, origin, 200,
                             {{"ready", true},
                              {"width", scene ? dlss->width() : captureWidth},
                              {"height", scene ? dlss->height() : captureHeight},
                              {"outputWidth", outWidth},
                              {"outputHeight", outHeight}});
            } else if ((requestLine.rfind("POST /frame ", 0) == 0 || framePair || motionCheck) &&
                       contentLength ==
                           (scene ? dlss->frameBytes()
                                  : captureWidth * captureHeight * 4 * (framePair ? 2 : 1))) {
                std::vector<uint8_t> data(header.begin() + split + 4, header.end());
                data.reserve(contentLength);
                while (data.size() < contentLength) {
                    int n = recv(client, chunk,
                                 (int)(std::min)(sizeof(chunk), contentLength - data.size()), 0);
                    if (n <= 0)
                        break;
                    data.insert(data.end(), chunk, chunk + n);
                }
                if (data.size() == contentLength) {
                    if (!sequence.empty() && sequence == lastSequence) {
                        sendResponse(client, origin, 200, lastResponse);
                        continue;
                    }
                    try {
                        if (!presented)
                            start = std::chrono::steady_clock::now();
                        double gpuMs = 0;
                        if (scene)
                            gpuMs = dlss->render(data);
                        const bool generate =
                            !scene && !framePair && targetFps > 0 && presented > 0;
                        std::vector<uint8_t> verificationRow;
                        if (!scene && (framePair || generate)) {
                            const auto pairStart = std::chrono::steady_clock::now();
                            std::vector<uint8_t> original;
                            if (framePair) {
                                const auto half = data.size() / 2;
                                std::vector<uint8_t> midpoint(data.begin(), data.begin() + half);
                                original.assign(data.begin() + half, data.end());
                                gpuMs = nis->render(midpoint);
                            } else
                                gpuMs = nis->render(data, true, false,
                                                    motionCheck ? &verificationRow : nullptr);
                            if (targetFps > 0) {
                                const auto interval =
                                    std::chrono::duration<double>(1.0 / targetFps);
                                const auto next = pairStart + interval;
                                const auto remaining =
                                    std::chrono::duration_cast<std::chrono::nanoseconds>(
                                        next - std::chrono::steady_clock::now())
                                        .count();
                                if (remaining > 0) {
                                    LARGE_INTEGER due{};
                                    due.QuadPart = -std::max<int64_t>(1, remaining / 100);
                                    if (frameTimer && SetWaitableTimer(frameTimer, &due, 0, nullptr,
                                                                       nullptr, FALSE))
                                        WaitForSingleObject(frameTimer, INFINITE);
                                    else
                                        std::this_thread::sleep_until(next);
                                }
                            }
                            gpuMs +=
                                framePair ? nis->render(original) : nis->render(data, false, true);
                            ++videoGenerated;
                        } else if (!scene)
                            gpuMs = nis->render(data);
                        const int frameTotal = framePair || generate ? 2 : 1;
                        presented += frameTotal;
                        actualPresented += scene ? dlss->presentations() : frameTotal;
                        if (presented == 1)
                            trace << "First GPU frame presented" << std::endl;
                        last = std::chrono::steady_clock::now();
                        double seconds = std::chrono::duration<double>(last - start).count();
                        DXGI_QUERY_VIDEO_MEMORY_INFO captureMemory{};
                        json processMemory = nullptr;
                        if (memoryAdapter &&
                            SUCCEEDED(memoryAdapter->QueryVideoMemoryInfo(
                                0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &captureMemory)))
                            processMemory = captureMemory.CurrentUsage;
                        lastResponse = {
                            {"status", "Active"},
                            {"frames", presented},
                            {"presentCallsFps", presented / seconds},
                            {"sdkPresentedFps", scene && dlss->generationEnabled()
                                                    ? json(actualPresented / seconds)
                                                    : json(nullptr)},
                            {"generatedFps",
                             scene && dlss->generationEnabled()
                                 ? json(dlss->generatedFrames() / seconds)
                                 : (!scene && targetFps > 0 ? json(videoGenerated / seconds)
                                                            : json(nullptr))},
                            {"gpuMs", gpuMs},
                            {"processVramBytes", processMemory},
                            {"framesActuallyPresented", scene ? dlss->presentations() : frameTotal},
                            {"generatedFrames", scene ? dlss->generatedFrames() : videoGenerated},
                            {"reflexActive", scene && dlss->reflexActive()},
                            {"fgStatus", scene && dlss->generationEnabled()
                                             ? (dlss->generatedFrames() ? "Active" : "Initialized")
                                             : "Unavailable"}};
                        lastSequence = sequence;
                        if (!verificationRow.empty())
                            lastResponse["midpointRow"] = verificationRow;
                        sendResponse(client, origin, 200, lastResponse);
                    } catch (const std::exception &e) {
                        sendResponse(client, origin, 500, {{"error", e.what()}});
                        running = false;
                    }
                } else
                    sendResponse(client, origin, 400, {{"error", "Incomplete frame"}});
            } else
                sendResponse(client, origin, 400, {{"error", "Invalid request"}});
        } else {
            closesocket(client);
            clients.erase(found);
        }
    }
    for (auto client : clients)
        closesocket(client);
    nis.reset();
    if (frameTimer)
        CloseHandle(frameTimer);
    dlss.reset();
    swap.Reset();
    if (IsWindow(window))
        DestroyWindow(window);
    closesocket(listener);
    WSACleanup();
}
json probeInternal(const fs::path &root, unsigned short port = 0, const std::string &token = {},
                   const std::string &origin = {}, bool scene = false, float sharpness = 0.3f,
                   sl::DLSSMode mode = sl::DLSSMode::eMaxPerformance, int reflexMode = 0,
                   int multiplier = 0, float targetFps = 0, UINT inputHeight = 360,
                   UINT outputHeight = 720) {
    json result = {{"sdkPath", utf8(root.wstring())},
                   {"libraries", json::array()},
                   {"features", json::array()},
                   {"gpu", nullptr},
                   {"initialized", false}};
    auto dir = resolve(root);
    result["runtimePath"] = utf8(dir.wstring());
    bool safe = !dir.empty();
    std::vector<sl::Feature> requested;
    std::string slVersion = dir.empty() ? "" : version(dir / L"sl.interposer.dll");
    if (!dir.empty()) {
        for (const auto &entry : fs::directory_iterator(dir)) {
            if (entry.path().extension() != L".dll")
                continue;
            auto file = entry.path();
            bool valid = trusted(file);
            auto v = version(file);
            auto arch = architecture(file);
            bool same = file.filename().wstring().rfind(L"sl.", 0) != 0 || v == slVersion;
            safe &= valid && same && arch == "x64";
            result["libraries"].push_back(
                {{"name", utf8(file.filename().wstring())},
                 {"path", utf8(file.wstring())},
                 {"version", v},
                 {"architecture", arch},
                 {"signature", valid ? "NVIDIA verified" : "Untrusted"},
                 {"status", valid && same && arch == "x64" ? "Detected" : "Error"},
                 {"reason", !valid          ? "Invalid NVIDIA signature"
                            : !same         ? "Streamline version mismatch"
                            : arch != "x64" ? "Unsupported architecture"
                                            : ""}});
        }
        for (auto &f : features)
            if (fs::exists(dir / f.dll) && (!port || scene || f.id == sl::kFeatureNIS))
                requested.push_back(f.id);
        for (auto name : {L"sl.common.dll", L"sl.interposer.dll", L"sl.dlss_nr.dll", L"sl.dlss.dll",
                          L"sl.dlss_g.dll", L"sl.dlss_d.dll", L"sl.reflex.dll", L"sl.pcl.dll",
                          L"sl.nis.dll", L"nvngx_dlss.dll", L"nvngx_dlssg.dll", L"nvngx_dlssd.dll"})
            if (!fs::exists(dir / name))
                result["libraries"].push_back({{"name", utf8(name)},
                                               {"path", utf8((dir / name).wstring())},
                                               {"status", "Unavailable"},
                                               {"reason", "Library missing"}});
        if (fs::exists(dir / L"sl.pcl.dll") && (!port || scene))
            requested.push_back(sl::kFeaturePCL);
    }
    HMODULE lib = nullptr;
    PFun_slShutdown *shutdown = nullptr;
    PFun_slIsFeatureSupported *support = nullptr;
    PFun_slSetD3DDevice *setDevice = nullptr;
    PFun_slGetFeatureFunction *getFunction = nullptr;
    bool initialized = false;
    if (safe) {
        lib = LoadLibraryExW((dir / L"sl.interposer.dll").c_str(), nullptr,
                             LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
        if (lib) {
            auto init = (PFun_slInit *)GetProcAddress(lib, "slInit");
            shutdown = (PFun_slShutdown *)GetProcAddress(lib, "slShutdown");
            support = (PFun_slIsFeatureSupported *)GetProcAddress(lib, "slIsFeatureSupported");
            setDevice = (PFun_slSetD3DDevice *)GetProcAddress(lib, "slSetD3DDevice");
            getFunction = (PFun_slGetFeatureFunction *)GetProcAddress(lib, "slGetFeatureFunction");
            auto path = dir.wstring();
            const wchar_t *paths[] = {path.c_str()};
            sl::Preferences pref{};
            pref.pathsToPlugins = paths;
            pref.numPathsToPlugins = 1;
            pref.featuresToLoad = requested.data();
            pref.numFeaturesToLoad = (uint32_t)requested.size();
            pref.flags = sl::PreferenceFlags::eUseManualHooking |
                         sl::PreferenceFlags::eUseFrameBasedResourceTagging;
            pref.engineVersion = "1.0";
            pref.projectId = "71149f21-28a3-4ae6-aea2-21f54acac6ad";
            if (init && shutdown && support && setDevice && getFunction) {
                auto r = init(pref, sl::kSDKVersion);
                initialized = r == sl::Result::eOk;
                result["sdkResult"] = sl::getResultAsStr(r);
            }
        }
    }
    if (!initialized && !result.contains("sdkResult"))
        result["sdkResult"] = dir.empty() ? "SDK Missing"
                              : safe      ? "LoadLibrary failed"
                                          : "Signature or version validation failed";
    ComPtr<IDXGIFactory6> factory;
    ComPtr<IDXGIAdapter1> adapter;
    ComPtr<ID3D12Device> device;
    DXGI_ADAPTER_DESC1 desc{};
    if (SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) {
        for (UINT i = 0;
             factory->EnumAdapterByGpuPreference(i, DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE,
                                                 IID_PPV_ARGS(&adapter)) != DXGI_ERROR_NOT_FOUND;
             i++) {
            adapter->GetDesc1(&desc);
            if (!(desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) &&
                SUCCEEDED(D3D12CreateDevice(adapter.Get(), D3D_FEATURE_LEVEL_11_0,
                                            IID_PPV_ARGS(&device))))
                break;
            adapter.Reset();
        }
    }
    if (device && adapter) {
        ComPtr<IDXGIAdapter3> a3;
        DXGI_QUERY_VIDEO_MEMORY_INFO mem{};
        adapter.As(&a3);
        if (a3)
            a3->QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &mem);
        result["gpu"] = {{"name", utf8(desc.Description)},
                         {"vramBytes", desc.DedicatedVideoMemory},
                         {"processVramBytes", mem.CurrentUsage},
                         {"budgetBytes", mem.Budget},
                         {"d3d12", true},
                         {"vendorId", desc.VendorId}};
        result["gpu"].update(gpuMetrics(desc));
        if (initialized) {
            auto r = setDevice(device.Get());
            result["deviceResult"] = sl::getResultAsStr(r);
        }
    }
    result["initialized"] = initialized;
    if (initialized)
        for (auto &library : result["libraries"])
            if (library["status"] == "Detected" &&
                GetModuleHandleW(fs::u8path(library["name"].get<std::string>()).c_str()))
                library["status"] = "Loaded";
    sl::AdapterInfo info{};
    info.deviceLUID = (uint8_t *)&desc.AdapterLuid;
    info.deviceLUIDSizeInBytes = sizeof(desc.AdapterLuid);
    if (!port)
        for (auto &f : features) {
            bool present = !dir.empty() && fs::exists(dir / f.dll);
            json item = {{"name", f.label},
                         {"status", "Unavailable"},
                         {"reason", dir.empty() ? "SDK Missing"
                                    : present   ? "SDK initialization failed"
                                                : "Plugin Missing"}};
            if (present && initialized && device) {
                auto r = support(f.id, info);
                item["status"] = r == sl::Result::eOk ? "Supported" : "Unavailable";
                item["reason"] = r == sl::Result::eOk ? "Required rendering resources not connected"
                                                      : sl::getResultAsStr(r);
                if (f.id == sl::kFeatureDLSS_G && r == sl::Result::eOk) {
                    void *fn = nullptr;
                    auto lookup = getFunction(f.id, "slDLSSGGetState", fn);
                    if (lookup == sl::Result::eOk && fn) {
                        sl::DLSSGState state{};
                        auto status =
                            ((PFun_slDLSSGGetState *)fn)(sl::ViewportHandle(0), state, nullptr);
                        item["stateResult"] = sl::getResultAsStr(status);
                        if (status == sl::Result::eOk) {
                            item["maxMultiplier"] = state.numFramesToGenerateMax + 1;
                            item["dynamicMfg"] = state.bIsDynamicMFGSupported == sl::Boolean::eTrue;
                            item["vsyncAvailable"] =
                                state.bIsVsyncSupportAvailable == sl::Boolean::eTrue;
                        }
                    }
                }
            }
            if (f.id == sl::kFeatureDLSS && item["status"] == "Supported") {
                void *fn = nullptr;
                if (getFunction(f.id, "slDLSSGetOptimalSettings", fn) == sl::Result::eOk && fn) {
                    const std::pair<const char *, sl::DLSSMode> modes[] = {
                        {"DLAA", sl::DLSSMode::eDLAA},
                        {"Quality", sl::DLSSMode::eMaxQuality},
                        {"Balanced", sl::DLSSMode::eBalanced},
                        {"Performance", sl::DLSSMode::eMaxPerformance},
                        {"Ultra Performance", sl::DLSSMode::eUltraPerformance},
                        {"Ultra Quality", sl::DLSSMode::eUltraQuality}};
                    item["optimalSettings"] = json::array();
                    for (auto [name, mode] : modes) {
                        sl::DLSSOptions opts{};
                        opts.mode = mode;
                        opts.outputWidth = 1920;
                        opts.outputHeight = 1080;
                        sl::DLSSOptimalSettings settings{};
                        auto r = ((PFun_slDLSSGetOptimalSettings *)fn)(opts, settings);
                        json row = {{"mode", name}, {"result", sl::getResultAsStr(r)}};
                        if (r == sl::Result::eOk && settings.optimalRenderWidth &&
                            settings.optimalRenderHeight) {
                            row["width"] = settings.optimalRenderWidth;
                            row["height"] = settings.optimalRenderHeight;
                            opts.outputWidth = 1280;
                            opts.outputHeight = 720;
                            sl::DLSSOptimalSettings sceneSettings{};
                            if (((PFun_slDLSSGetOptimalSettings *)fn)(opts, sceneSettings) ==
                                sl::Result::eOk) {
                                row["sceneWidth"] = sceneSettings.optimalRenderWidth;
                                row["sceneHeight"] = sceneSettings.optimalRenderHeight;
                            }
                        }
                        item["optimalSettings"].push_back(row);
                    }
                }
            }
            if (f.id == sl::kFeatureNIS && item["status"] == "Supported") {
                try {
                    item["selfTest"] = testNis(device.Get(), lib, getFunction);
                } catch (const std::exception &e) {
                    item["selfTest"] = {{"status", "Error"}, {"reason", e.what()}};
                }
            }
            result["features"].push_back(item);
        }
    result["features"].push_back(nc::neuralRenderingAvailability(dir));
    for (auto label : {"RTX Video Super Resolution", "RTX Video HDR"})
        result["features"].push_back(
            {{"name", label}, {"status", "Unavailable"}, {"reason", "RTX Video SDK Missing"}});
    if (port) {
        if (!initialized || !device ||
            support(scene ? sl::kFeatureDLSS : sl::kFeatureNIS, info) != sl::Result::eOk)
            throw std::runtime_error("Selected rendering feature unavailable");
        if (multiplier && support(sl::kFeatureDLSS_G, info) != sl::Result::eOk)
            throw std::runtime_error("Frame Generation unsupported by adapter");
        captureLoop(device.Get(), factory.Get(), lib, getFunction, port, token, origin, scene,
                    sharpness, mode, reflexMode, multiplier, targetFps, inputHeight, outputHeight);
    }
    if (initialized)
        shutdown();
    if (lib)
        FreeLibrary(lib);
    return result;
}
json probe(const fs::path &root) {
    std::cout.flush();
    fflush(stdout);
    int saved = _dup(_fileno(stdout));
    _dup2(_fileno(stderr), _fileno(stdout));
    HANDLE original = GetStdHandle(STD_OUTPUT_HANDLE);
    SetStdHandle(STD_OUTPUT_HANDLE, GetStdHandle(STD_ERROR_HANDLE));
    json output;
    try {
        output = probeInternal(root);
    } catch (const std::exception &e) {
        output = {{"error", e.what()}};
    }
    std::cout.flush();
    fflush(stdout);
    SetStdHandle(STD_OUTPUT_HANDLE, original);
    _dup2(saved, _fileno(stdout));
    _close(saved);
    return output;
}
fs::path autoDetectSdk(const fs::path &selected) {
    if (!selected.empty() && !resolve(selected).empty())
        return selected;
    wchar_t executable[32768]{};
    const DWORD executableLength = GetModuleFileNameW(nullptr, executable, 32768);
    if (executableLength && executableLength < 32768) {
        const auto root = fs::path(executable).parent_path().parent_path().parent_path();
        const auto sdk = root / L"streamline-sdk-v2.14.16";
        for (const auto &candidate : {sdk, sdk / L"streamline-sdk-v2.14.16",
                                      root.parent_path() / L"streamline-sdk-v2.14.16"}) {
            if (!resolve(candidate).empty()) return candidate;
        }
    }
    wchar_t value[32768]{};
    DWORD count = GetEnvironmentVariableW(L"STREAMLINE_SDK", value, 32768);
    if (count && count < 32768 && !resolve(value).empty())
        return fs::path(value);
    for (auto candidate : {L"D:/NVIDIA/Streamline", L"D:/DLSSChrome/streamline-sdk-v2.14.16",
                           L"C:/NVIDIA/Streamline"})
        if (!resolve(candidate).empty())
            return fs::path(candidate);
    return {};
}
std::wstring pickFolder() {
    ComPtr<IFileOpenDialog> dialog;
    if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER,
                                IID_PPV_ARGS(&dialog))))
        return {};
    dialog->SetOptions(FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM);
    if (FAILED(dialog->Show(nullptr)))
        return {};
    ComPtr<IShellItem> item;
    if (FAILED(dialog->GetResult(&item)))
        return {};
    PWSTR p = nullptr;
    if (FAILED(item->GetDisplayName(SIGDN_FILESYSPATH, &p)))
        return {};
    std::wstring value(p);
    CoTaskMemFree(p);
    return value;
}
json startCapture(const fs::path &root, const std::wstring &origin, bool scene = false,
                  float sharpness = 0.3f, sl::DLSSMode mode = sl::DLSSMode::eMaxPerformance,
                  int reflexMode = 0, int multiplier = 0, float targetFps = 0,
                  UINT inputHeight = 360, UINT outputHeight = 720) {
    if (origin.rfind(L"chrome-extension://", 0) != 0)
        return {{"error", "Invalid browser origin"}};
    auto runtime = resolve(root);
    if (runtime.empty())
        return {{"error", "SDK Missing"}};
    WSADATA w{};
    if (WSAStartup(MAKEWORD(2, 2), &w))
        return {{"error", "WSAStartup failed"}};
    SOCKET sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    int len = sizeof(address);
    if (bind(sock, (sockaddr *)&address, sizeof(address)) ||
        getsockname(sock, (sockaddr *)&address, &len)) {
        closesocket(sock);
        WSACleanup();
        return {{"error", "Cannot allocate loopback port"}};
    }
    auto port = ntohs(address.sin_port);
    closesocket(sock);
    WSACleanup();
    GUID guid{};
    CoCreateGuid(&guid);
    wchar_t token[64]{};
    StringFromGUID2(guid, token, 64);
    wchar_t executable[MAX_PATH]{};
    GetModuleFileNameW(nullptr, executable, MAX_PATH);
    auto command = L"\"" + std::wstring(executable) +
                   (scene ? L"\" --scene \"" : L"\" --capture \"") + runtime.wstring() + L"\" " +
                   std::to_wstring(port) + L" " + token + L" " + origin + L" " +
                   std::to_wstring(std::clamp(sharpness, 0.0f, 1.0f)) + L" " +
                   std::to_wstring(uint32_t(mode)) + L" " + std::to_wstring(reflexMode) + L" " +
                   std::to_wstring(multiplier) + L" " + std::to_wstring(targetFps) + L" " +
                   std::to_wstring(inputHeight) + L" " + std::to_wstring(outputHeight);
    STARTUPINFOW startup{sizeof(startup)};
    PROCESS_INFORMATION process{};
    if (!CreateProcessW(executable, command.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW,
                        nullptr, nullptr, &startup, &process))
        return {{"error", "Capture process launch failed"}};
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
    return {{"port", port}, {"token", utf8(token)}};
}
int wmain(int argc, wchar_t **argv) {
    CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    if (argc == 13 &&
        (std::wstring(argv[1]) == L"--capture" || std::wstring(argv[1]) == L"--scene")) {
        try {
            probeInternal(argv[2], (unsigned short)std::stoi(argv[3]), utf8(argv[4]), utf8(argv[5]),
                          std::wstring(argv[1]) == L"--scene", std::stof(argv[6]),
                          sl::DLSSMode(std::stoi(argv[7])), std::stoi(argv[8]), std::stoi(argv[9]),
                          std::stof(argv[10]), std::stoul(argv[11]), std::stoul(argv[12]));
            return 0;
        } catch (const std::exception &e) {
            std::ofstream trace(fs::temp_directory_path() / L"NeuralChrome-capture.log",
                                std::ios::app);
            trace << "Renderer startup error: " << e.what() << std::endl;
            return 3;
        }
    }
    if (argc == 3 && std::wstring(argv[1]) == L"--probe") {
        std::cout << probe(argv[2]).dump(2) << std::endl;
        return 0;
    }
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
    uint32_t size;
    while (std::cin.read((char *)&size, 4)) {
        if (size > 1024 * 1024)
            return 2;
        std::string payload(size, '\0');
        if (!std::cin.read(payload.data(), size))
            break;
        json response;
        try {
            auto req = json::parse(payload);
            auto command = req.value("command", "");
            if (command == "probe")
                response = probe(fs::u8path(req.value("path", "")));
            else if ((command == "startCapture" || command == "startScene")) {
                auto origin = argc > 1 ? std::wstring(argv[1]) : L"";
                if (!origin.empty() && origin.back() == L'/')
                    origin.pop_back();
                response = startCapture(fs::u8path(req.value("path", "")), origin,
                                        command == "startScene", req.value("sharpness", 0.3f),
                                        sl::DLSSMode(std::clamp(req.value("dlssMode", 1), 1, 6)),
                                        std::clamp(req.value("reflexMode", 0), 0, 2),
                                        std::clamp(req.value("fgMode", 0), 0, 7),
                                        std::clamp(req.value("targetFps", 0.f), 0.f, 360.f),
                                        std::clamp(req.value("inputHeight", 360u), 360u, 1080u),
                                        std::clamp(req.value("outputHeight", 720u), 720u, 2160u));
            } else if (command == "browse")
                response = {{"path", utf8(pickFolder())}};
            else if (command == "autoDetect") {
                auto detected = autoDetectSdk(fs::u8path(req.value("path", "")));
                response = {{"path", utf8(detected.wstring())}};
                if (detected.empty())
                    response["error"] = "SDK Missing";
            } else if (command == "telemetry")
                response = telemetry();
            else if (command == "ping")
                response = {{"connected", true}, {"version", "0.1.0"}};
            else
                response = {{"error", "Unknown command"}};
        } catch (const std::exception &e) {
            response = {{"error", e.what()}};
        }
        auto out = response.dump();
        size = (uint32_t)out.size();
        std::cout.write((char *)&size, 4);
        std::cout.write(out.data(), out.size());
        std::cout.flush();
    }
    CoUninitialize();
}
