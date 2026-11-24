# FlightView's widgets and Live Activities (see FlightLiveModule.swift). FlightShared.swift is a copy of
# targets/widget/FlightShared.swift: the activity's attributes must be the same type in the app and the widget extension.
Pod::Spec.new do |s|
  s.name           = 'FlightLive'
  s.version        = '1.0.0'
  s.summary        = 'Widgets and Live Activities for FlightView'
  s.description    = 'Shares flights with the widget extension and starts, updates and ends Live Activities.'
  s.author         = ''
  s.homepage       = 'https://flightview.rohandighe1.workers.dev'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'ActivityKit', 'WidgetKit', 'SwiftUI'
  s.source_files   = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
