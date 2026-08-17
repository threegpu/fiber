// The library's own one-liner, eating its own dog food: if `withThreeFiber` does
// not make this app build, it does not make anyone's app build.
const { getDefaultConfig } = require("expo/metro-config");
const { withThreeFiber } = require("@react-native-three/fiber/metro");

module.exports = withThreeFiber(getDefaultConfig(__dirname));
