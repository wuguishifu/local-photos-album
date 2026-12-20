Pod::Spec.new do |s|
  s.name           = 'TailnetMedia'
  s.version        = '1.0.0'
  s.summary        = 'Loads images and videos through the embedded Tailscale node'
  s.author         = 'Bo Bramer (wuguishifu)'
  s.homepage       = 'https://github.com/wuguishifu/local-photos-album'
  s.license        = 'UNLICENSED'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.dependency 'ExpoTsnet'
  s.dependency 'ExpoVideo'

  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '*.swift'
end
