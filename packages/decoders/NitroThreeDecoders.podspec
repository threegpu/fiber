require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "NitroThreeDecoders"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = package["homepage"]
  s.license      = package["license"]
  s.authors      = package["author"]

  s.platforms    = { :ios => min_ios_version_supported, :visionos => 1.0 }
  s.source       = { :git => "https://github.com/mrousavy/nitro.git", :tag => "#{s.version}" }

  s.source_files = [
    # Implementation (Swift)
    "ios/**/*.{swift}",
    # Autolinking/Registration (Objective-C++)
    "ios/**/*.{m,mm}",
    # Implementation (C++ objects)
    "cpp/*.{hpp,cpp}",
    # Vendored basis_universal transcoder + zstd (decompression only)
    "cpp/vendor/basis/transcoder/*.{h,cpp}",
    "cpp/vendor/basis/zstd/*.{h,c}",
  ]
  # .inl files are #included, not compiled — keep them in the pod sandbox
  s.preserve_paths = ["cpp/vendor/**/*.inl"]
  s.private_header_files = [
    "cpp/vendor/**/*.h",
  ]

  s.pod_target_xcconfig = {
    "HEADER_SEARCH_PATHS" => "\"$(PODS_TARGET_SRCROOT)/cpp/vendor/basis/transcoder\"",
    "GCC_PREPROCESSOR_DEFINITIONS" => "$(inherited) BASISD_SUPPORT_KTX2=1 BASISD_SUPPORT_KTX2_ZSTD=1",
  }

  load 'nitrogen/generated/ios/NitroThreeDecoders+autolinking.rb'
  add_nitrogen_files(s)

  s.dependency 'React-jsi'
  s.dependency 'React-callinvoker'
  install_modules_dependencies(s)
end
