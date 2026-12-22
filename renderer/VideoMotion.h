#pragma once
#include <d3dcompiler.h>

namespace nc {
class VideoMotion {
    ComPtr<ID3D12Device> device;
    ComPtr<ID3D12RootSignature> root;
    ComPtr<ID3D12PipelineState> estimate, warp;
    ComPtr<ID3D12DescriptorHeap> descriptors;
    Texture field, midpoint;
    UINT width, height, gridWidth, gridHeight, descriptorSize;

    static constexpr const char *shader = R"(
Texture2D<float4> previousFrame : register(t0);
Texture2D<float4> nextFrame : register(t1);
Texture2D<float4> motion : register(t2);
RWTexture2D<float4> result : register(u0);
SamplerState linearClamp : register(s0);
cbuffer Dimensions : register(b0) { uint2 size; uint2 grid; };
float luma(float3 rgb) { return dot(rgb, float3(.299,.587,.114)); }
float cost(float2 uv, float2 displacement) {
    float error = 0;
    [unroll] for(int y=-1;y<=1;y++) [unroll] for(int x=-1;x<=1;x++) {
        float2 q = uv + float2(x,y)*3/size;
        error += abs(luma(previousFrame.SampleLevel(linearClamp,q-displacement*.5,0).rgb)
                   - luma(nextFrame.SampleLevel(linearClamp,q+displacement*.5,0).rgb));
    }
    return error + length(displacement*size)*.001;
}
[numthreads(8,8,1)]
void estimateMotion(uint3 id : SV_DispatchThreadID) {
    if(any(id.xy>=grid)) return;
    float2 uv=(id.xy+.5)/grid;
    float2 best=0;
    float error=cost(uv,best);
    for(int stride=8;stride>=1;stride/=2) {
        float2 center=best;
        [unroll] for(int y=-1;y<=1;y++) [unroll] for(int x=-1;x<=1;x++) {
            float2 d=center+float2(x,y)*stride/size;
            float candidate=cost(uv,d);
            if(candidate<error){error=candidate;best=d;}
        }
    }
    result[id.xy]=float4((best*size+32)/64,0,1);
}
[numthreads(8,8,1)]
void warpMotion(uint3 id : SV_DispatchThreadID) {
    if(any(id.xy>=size)) return;
    float2 uv=(id.xy+.5)/size;
    float2 d=(motion.SampleLevel(linearClamp,uv,0).rg*64-32)/size;
    result[id.xy]=float4(lerp(previousFrame.SampleLevel(linearClamp,uv-d*.5,0).rgb,
                               nextFrame.SampleLevel(linearClamp,uv+d*.5,0).rgb,.5),1);
})";

    ComPtr<ID3D12PipelineState> pipeline(const char *entry) {
        ComPtr<ID3DBlob> code, errors;
        HRESULT status = D3DCompile(shader, strlen(shader), nullptr, nullptr, nullptr, entry,
                                    "cs_5_0", D3DCOMPILE_OPTIMIZATION_LEVEL3, 0, &code, &errors);
        if (FAILED(status))
            throw std::runtime_error(errors ? static_cast<const char *>(errors->GetBufferPointer())
                                            : "Video motion shader compilation failed");
        D3D12_COMPUTE_PIPELINE_STATE_DESC desc{};
        desc.pRootSignature = root.Get();
        desc.CS = {code->GetBufferPointer(), code->GetBufferSize()};
        ComPtr<ID3D12PipelineState> state;
        hr(device->CreateComputePipelineState(&desc, IID_PPV_ARGS(&state)));
        return state;
    }
    D3D12_CPU_DESCRIPTOR_HANDLE cpu(UINT index) const {
        auto handle = descriptors->GetCPUDescriptorHandleForHeapStart();
        handle.ptr += SIZE_T(index) * descriptorSize;
        return handle;
    }
    D3D12_GPU_DESCRIPTOR_HANDLE gpu(UINT index) const {
        auto handle = descriptors->GetGPUDescriptorHandleForHeapStart();
        handle.ptr += UINT64(index) * descriptorSize;
        return handle;
    }
    void srv(Texture &texture, UINT index) {
        D3D12_SHADER_RESOURCE_VIEW_DESC desc{};
        desc.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
        desc.ViewDimension = D3D12_SRV_DIMENSION_TEXTURE2D;
        desc.Shader4ComponentMapping = D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING;
        desc.Texture2D.MipLevels = 1;
        device->CreateShaderResourceView(texture.texture.Get(), &desc, cpu(index));
    }
    void uav(Texture &texture, UINT index) {
        D3D12_UNORDERED_ACCESS_VIEW_DESC desc{};
        desc.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
        desc.ViewDimension = D3D12_UAV_DIMENSION_TEXTURE2D;
        device->CreateUnorderedAccessView(texture.texture.Get(), nullptr, &desc, cpu(index));
    }

  public:
    VideoMotion(ID3D12Device *d, UINT w, UINT h)
        : device(d), width(w), height(h), gridWidth((w + 3) / 4), gridHeight((h + 3) / 4) {
        D3D12_DESCRIPTOR_RANGE ranges[2]{};
        ranges[0].RangeType = D3D12_DESCRIPTOR_RANGE_TYPE_SRV;
        ranges[0].NumDescriptors = 3;
        ranges[1].RangeType = D3D12_DESCRIPTOR_RANGE_TYPE_UAV;
        ranges[1].NumDescriptors = 1;
        D3D12_ROOT_PARAMETER parameters[3]{};
        for (UINT i = 0; i < 2; i++) {
            parameters[i].ParameterType = D3D12_ROOT_PARAMETER_TYPE_DESCRIPTOR_TABLE;
            parameters[i].DescriptorTable = {1, &ranges[i]};
        }
        parameters[2].ParameterType = D3D12_ROOT_PARAMETER_TYPE_32BIT_CONSTANTS;
        parameters[2].Constants.Num32BitValues = 4;
        D3D12_STATIC_SAMPLER_DESC sampler{};
        sampler.Filter = D3D12_FILTER_MIN_MAG_MIP_LINEAR;
        sampler.AddressU = sampler.AddressV = sampler.AddressW = D3D12_TEXTURE_ADDRESS_MODE_CLAMP;
        sampler.ComparisonFunc = D3D12_COMPARISON_FUNC_ALWAYS;
        sampler.MaxAnisotropy = 1;
        sampler.MaxLOD = D3D12_FLOAT32_MAX;
        D3D12_ROOT_SIGNATURE_DESC signature{3, parameters, 1, &sampler,
                                            D3D12_ROOT_SIGNATURE_FLAG_NONE};
        ComPtr<ID3DBlob> serialized, errors;
        hr(D3D12SerializeRootSignature(&signature, D3D_ROOT_SIGNATURE_VERSION_1, &serialized,
                                       &errors));
        hr(device->CreateRootSignature(0, serialized->GetBufferPointer(),
                                       serialized->GetBufferSize(), IID_PPV_ARGS(&root)));
        estimate = pipeline("estimateMotion");
        warp = pipeline("warpMotion");
        D3D12_DESCRIPTOR_HEAP_DESC heap{};
        heap.Type = D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV;
        heap.NumDescriptors = 5;
        heap.Flags = D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE;
        hr(device->CreateDescriptorHeap(&heap, IID_PPV_ARGS(&descriptors)));
        descriptorSize = device->GetDescriptorHandleIncrementSize(heap.Type);
        field.initialize(device.Get(), gridWidth, gridHeight, DXGI_FORMAT_R8G8B8A8_UNORM, 4, true);
        midpoint.initialize(device.Get(), width, height, DXGI_FORMAT_R8G8B8A8_UNORM, 4, true);
        srv(field, 2);
        uav(field, 3);
        uav(midpoint, 4);
    }

    Texture &record(ID3D12GraphicsCommandList *list, Texture &previous, Texture &current) {
        srv(previous, 0);
        srv(current, 1);
        field.transition(list, D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
        midpoint.transition(list, D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
        ID3D12DescriptorHeap *heaps[] = {descriptors.Get()};
        list->SetDescriptorHeaps(1, heaps);
        list->SetComputeRootSignature(root.Get());
        list->SetComputeRootDescriptorTable(0, gpu(0));
        const UINT dimensions[] = {width, height, gridWidth, gridHeight};
        list->SetComputeRoot32BitConstants(2, 4, dimensions, 0);
        list->SetPipelineState(estimate.Get());
        list->SetComputeRootDescriptorTable(1, gpu(3));
        list->Dispatch((gridWidth + 7) / 8, (gridHeight + 7) / 8, 1);
        field.transition(list, D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
        list->SetPipelineState(warp.Get());
        list->SetComputeRootDescriptorTable(1, gpu(4));
        list->Dispatch((width + 7) / 8, (height + 7) / 8, 1);
        midpoint.transition(list, D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
        return midpoint;
    }
};
} // namespace nc
