// UIScene lifecycle for Expo SDK 57 (no built-in option: ExpoAppDelegate has
// "TODO: Configuring and Discarding Scenes"). iOS 27 aborts launch without it:
// "UIScene life cycle is required for apps built with this SDK".
//
// Adds UIApplicationSceneManifest to Info.plist, moves React Native startup
// (window creation + startReactNative) from AppDelegate into a SceneDelegate
// appended to AppDelegate.swift, and forwards scene URL/universal-link events
// to RCTLinkingManager. Fails loudly if the prebuild template drifts.
const { withInfoPlist, withAppDelegate } = require("expo/config-plugins");

const SCENE_DELEGATE = `
// MARK: - UIScene lifecycle (added by with-ios-scene-lifecycle)

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
      let factory = (UIApplication.shared.delegate as? AppDelegate)?.reactNativeFactory
    else { return }

    let window = UIWindow(windowScene: windowScene)
    self.window = window
    (UIApplication.shared.delegate as? AppDelegate)?.window = window

    var launchOptions: [UIApplication.LaunchOptionsKey: Any] = [:]
    if let url = connectionOptions.urlContexts.first?.url {
      launchOptions[.url] = url
    }
    if let activity = connectionOptions.userActivities.first {
      launchOptions[.userActivityDictionary] = [
        UIApplication.LaunchOptionsKey.userActivityType.rawValue: activity.activityType,
        "UIApplicationLaunchOptionsUserActivityKey": activity,
      ]
    }

    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions.isEmpty ? nil : launchOptions)
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    for context in URLContexts {
      _ = RCTLinkingManager.application(
        UIApplication.shared, open: context.url, options: [:])
    }
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    _ = RCTLinkingManager.application(
      UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
  }
}
`;

// The template starts React Native inside didFinishLaunching. Match that block.
const START_RN_BLOCK =
  /#if os\(iOS\) \|\| os\(tvOS\)\n\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n\s*factory\.startReactNative\(\n\s*withModuleName: "main",\n\s*in: window,\n\s*launchOptions: launchOptions\)\n#endif\n/;

const withSceneManifest = (config) =>
  withInfoPlist(config, (c) => {
    c.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: "Default Configuration",
            UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).SceneDelegate",
          },
        ],
      },
    };
    return c;
  });

const withSceneDelegate = (config) =>
  withAppDelegate(config, (c) => {
    const file = c.modResults;
    if (file.language !== "swift") {
      throw new Error(
        `with-ios-scene-lifecycle: AppDelegate is ${file.language}, only Swift is supported`
      );
    }
    if (file.contents.includes("class SceneDelegate")) return c;
    if (!START_RN_BLOCK.test(file.contents)) {
      throw new Error(
        "with-ios-scene-lifecycle: could not find the startReactNative block in AppDelegate.swift. The Expo template changed; update the plugin."
      );
    }
    file.contents =
      file.contents.replace(
        START_RN_BLOCK,
        "    // React Native starts in SceneDelegate (UIScene lifecycle).\n"
      ) + SCENE_DELEGATE;
    return c;
  });

module.exports = (config) => withSceneDelegate(withSceneManifest(config));
