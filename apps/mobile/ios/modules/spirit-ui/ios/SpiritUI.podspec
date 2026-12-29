Pod::Spec.new do |s|
  s.name = 'SpiritUI'
  s.version = '0.1.0'
  s.summary = 'SpiritChat native tab surfaces'
  s.homepage = 'https://github.com/B760m670/gamee'
  s.author = 'SpiritChat'
  s.license = 'UNLICENSED'
  s.source = { git: 'https://github.com/B760m670/gamee.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.source_files = '*.swift'
  s.dependency 'ExpoModulesCore'
end
