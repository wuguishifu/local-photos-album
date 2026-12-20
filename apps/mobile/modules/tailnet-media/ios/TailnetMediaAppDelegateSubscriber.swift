import ExpoModulesCore
import ExpoTsnet
import ExpoVideo
import TsnetCore
import UIKit

/// expo-tsnet only takes care of `fetch`. Images and videos have networking of their own, which this
/// sends the same way. It has to run before the first image loads.
public class TailnetMediaAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    willFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    if #available(iOS 17.0, *) {
      routeImages()
      VideoAssetTransportRegistry.registerProvider(TailnetVideoTransport())
    }
    return true
  }

  /// expo-image loads with SDWebImage's shared downloader, which is made from this config. It's looked
  /// up by name because expo-image has SDWebImage built in, rather than as a pod to depend on.
  @available(iOS 17.0, *)
  private func routeImages() {
    let selector = NSSelectorFromString("defaultDownloaderConfig")
    guard
      let type = NSClassFromString("SDWebImageDownloaderConfig") as? NSObject.Type,
      type.responds(to: selector),
      let config = type.perform(selector)?.takeUnretainedValue() as? NSObject,
      config.responds(to: NSSelectorFromString("setSessionConfiguration:"))
    else {
      TsnetcoreLog("app: couldn't find the image downloader, so images won't reach the tailnet")
      return
    }
    do {
      let session = URLSessionConfiguration.default
      session.proxyConfigurations = [try TsnetProxy.configuration()]
      config.setValue(session, forKey: "sessionConfiguration")
    } catch {
      TsnetcoreLog("app: couldn't start the proxy, so images won't reach the tailnet: \(error.localizedDescription)")
    }
  }
}
