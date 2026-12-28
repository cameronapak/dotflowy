Pod::Spec.new do |s|
  s.name = 'Lab'
  s.version = '1.0.0'
  s.summary = 'Local presentation host for the Dotflowy simulator'
  s.author = 'Dotflowy'
  s.homepage = 'https://dotflowy.com'
  s.license = 'MIT'
  s.platform = :ios, '16.4'
  s.source = { git: 'https://github.com/cameronapak/dotflowy.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  s.frameworks = 'PDFKit', 'WebKit'
end
