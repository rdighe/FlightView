// The widget extension (@bacons/apple-targets): the Home Screen and Lock Screen widgets, and the Live Activity on the
// Lock Screen and in the Dynamic Island. FlightShared.swift is also compiled into the FlightLive module
// (modules/flight-live/ios), which the app uses to start them: keep the two copies the same.
/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = config => ({
  type: 'widget',
  name: 'FlightViewWidgets',
  bundleIdentifier: '.widgets',
  deploymentTarget: '17.0',
  frameworks: ['SwiftUI', 'WidgetKit', 'ActivityKit'],
  entitlements: { 'com.apple.security.application-groups': config.ios.entitlements['com.apple.security.application-groups'] },
});
