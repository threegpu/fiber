#include "HybridThreeDecoders.hpp"

#include <mutex>
#include <stdexcept>
#include <vector>

#include "basisu_transcoder.h"

namespace margelo::nitro::threedecoders {

static void ensureBasisInitialized() {
  static std::once_flag flag;
  std::call_once(flag, []() { basist::basisu_transcoder_init(); });
}

KTX2Result HybridThreeDecoders::transcodeKTX2ToRGBA(
    const std::shared_ptr<ArrayBuffer>& buffer) {
  ensureBasisInitialized();

  basist::ktx2_transcoder transcoder;
  if (!transcoder.init(buffer->data(),
                       static_cast<uint32_t>(buffer->size()))) {
    throw std::runtime_error("[decoders] Not a valid KTX2 file");
  }
  if (!transcoder.start_transcoding()) {
    throw std::runtime_error("[decoders] KTX2 start_transcoding() failed "
                             "(unsupported supercompression?)");
  }

  const uint32_t levelCount = transcoder.get_levels();
  bool hasAlpha = false;
  std::vector<KTX2Level> levels;
  levels.reserve(levelCount);

  for (uint32_t level = 0; level < levelCount; level++) {
    basist::ktx2_image_level_info info;
    if (!transcoder.get_image_level_info(info, level, 0, 0)) {
      throw std::runtime_error("[decoders] get_image_level_info failed");
    }
    hasAlpha = hasAlpha || info.m_alpha_flag;

    const uint32_t width = info.m_orig_width;
    const uint32_t height = info.m_orig_height;
    const size_t byteLength =
        static_cast<size_t>(width) * static_cast<size_t>(height) * 4;
    auto out = ArrayBuffer::allocate(byteLength);

    if (!transcoder.transcode_image_level(
            level, /* layer */ 0, /* face */ 0, out->data(),
            /* buf size in pixels for RGBA32 */ width * height,
            basist::transcoder_texture_format::cTFRGBA32)) {
      throw std::runtime_error("[decoders] transcode_image_level failed");
    }

    levels.emplace_back(out, static_cast<double>(width),
                        static_cast<double>(height));
  }

  const bool srgb = transcoder.is_srgb();
  return KTX2Result(static_cast<double>(transcoder.get_width()),
                    static_cast<double>(transcoder.get_height()),
                    static_cast<double>(levelCount), srgb, hasAlpha,
                    std::move(levels));
}

} // namespace margelo::nitro::threedecoders
