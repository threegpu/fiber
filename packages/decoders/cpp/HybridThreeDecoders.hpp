#pragma once

#include "HybridThreeDecodersSpec.hpp"

namespace margelo::nitro::threedecoders {

class HybridThreeDecoders : public HybridThreeDecodersSpec {
public:
  HybridThreeDecoders() : HybridObject(TAG) {}

  KTX2Result transcodeKTX2ToRGBA(
      const std::shared_ptr<ArrayBuffer>& buffer) override;
};

} // namespace margelo::nitro::threedecoders
