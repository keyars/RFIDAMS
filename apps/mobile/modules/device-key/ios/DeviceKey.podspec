Pod::Spec.new do |s|
  s.name           = 'DeviceKey'
  s.version        = '0.1.0'
  s.summary        = 'Device signing key for RFIDAMS'
  s.description    = 'EC P-256 signing key kept in the Keychain (Secure Enclave when available)'
  s.author         = 'RFIDAMS'
  s.homepage       = 'https://example.invalid'
  s.platforms      = { :ios => '15.1' }
  s.source         = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{h,m,swift}'
end
