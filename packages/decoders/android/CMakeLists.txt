project(NitroThreeDecoders)
cmake_minimum_required(VERSION 3.9.0)

set (PACKAGE_NAME NitroThreeDecoders)
set (CMAKE_VERBOSE_MAKEFILE ON)
set (CMAKE_CXX_STANDARD 20)

# Define C++ library and add all sources
add_library(${PACKAGE_NAME} SHARED
        src/main/cpp/cpp-adapter.cpp
        ../cpp/HybridThreeDecoders.cpp
        # Vendored basis_universal transcoder + zstd (decompression)
        ../cpp/vendor/basis/transcoder/basisu_transcoder.cpp
        ../cpp/vendor/basis/zstd/zstd.c
)

target_compile_definitions(${PACKAGE_NAME} PRIVATE
        BASISD_SUPPORT_KTX2=1
        BASISD_SUPPORT_KTX2_ZSTD=1
)

# Add Nitrogen specs :)
include(${CMAKE_SOURCE_DIR}/../nitrogen/generated/android/NitroThreeDecoders+autolinking.cmake)

# Set up local includes
include_directories(
        "src/main/cpp"
        "../cpp"
        "../cpp/vendor/basis/transcoder"
)

find_library(LOG_LIB log)

# Link all libraries together
target_link_libraries(
        ${PACKAGE_NAME}
        ${LOG_LIB}
        android                                   # <-- Android core
)
