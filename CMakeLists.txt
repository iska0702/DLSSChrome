cmake_minimum_required(VERSION 3.24)
project(NeuralChrome LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 20)
set(STREAMLINE_SDK "${CMAKE_CURRENT_SOURCE_DIR}/../streamline-sdk-v2.14.16" CACHE PATH "Streamline SDK")
add_executable(NeuralChromeHost native/main.cpp)
target_include_directories(NeuralChromeHost PRIVATE "${STREAMLINE_SDK}/include" "${STREAMLINE_SDK}/external/json/include" "${STREAMLINE_SDK}/external/nvapi")
target_compile_definitions(NeuralChromeHost PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN UNICODE _UNICODE)
target_compile_options(NeuralChromeHost PRIVATE /utf-8)
target_link_libraries(NeuralChromeHost PRIVATE dxgi d3d12 d3dcompiler wintrust crypt32 version ole32 shell32 ws2_32 gdi32 "${STREAMLINE_SDK}/external/nvapi/amd64/nvapi64.lib")


