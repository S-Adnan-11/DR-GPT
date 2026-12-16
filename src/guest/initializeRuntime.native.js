module.exports = function initializeRuntime() {
  // The native entry may run before React Native creates timers and transports.
  require('react-native/Libraries/Core/InitializeCore');
};
