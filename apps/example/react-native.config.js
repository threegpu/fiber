module.exports = {
  dependencies: {
    // Android support was never implemented upstream (template-stub Kotlin,
    // iOS-only codegen output). Draco models fail gracefully on Android with
    // an instructive error; geometry decoding still works on iOS.
    "@callstack/react-native-draco": {
      platforms: { android: null },
    },
  },
};
