require 'json'
package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))
Pod::Spec.new do |s|
  s.name = 'FeynestGlasses'
  s.version = package['version']
  s.summary = package['description']
  s.description = package['description']
  s.license = package['license']
  s.author = 'Feynest'
  s.homepage = 'https://feynest.si'
  s.platforms = { :ios => '17.2' }
  s.swift_version = '5.9'
  s.source = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.{h,m,swift}'
  s.public_header_files = 'FeynestGlassesBridge.h'
  s.frameworks = ['CoreBluetooth', 'AVFoundation', 'CoreMedia', 'ImageIO', 'UIKit', 'VideoToolbox', 'CoreImage', 'CoreVideo']
  enabled = ENV['FEYNEST_DISABLE_META_DAT'] != '1'
  # Paths are relative to this ios/ podspec, not the module root.
  if enabled
    s.vendored_frameworks = ['Frameworks/MWDATCore.xcframework', 'Frameworks/MWDATCamera.xcframework']
  end
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'GCC_PREPROCESSOR_DEFINITIONS' => "$(inherited) FEYNEST_META_DAT_ENABLED=#{enabled ? 1 : 0}"
  }
end
