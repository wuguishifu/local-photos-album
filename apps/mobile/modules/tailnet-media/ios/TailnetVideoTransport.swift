import AVFoundation
import ExpoTsnet
import ExpoVideo
import Network
import TsnetCore
import UniformTypeIdentifiers

/// AVPlayer can't be given a proxy, but it does let an app load a video's bytes for it. That's only done
/// while the node is started: otherwise the player loads videos itself, as it would without this.
@available(iOS 17.0, *)
final class TailnetVideoTransport: VideoAssetTransportProvider {
  let identifier = "tailnet"
  let priority = 0

  func makeLoadPlan(for source: VideoAssetSourceDescriptor) -> VideoAssetLoadPlan? {
    guard
      let scheme = source.url.scheme, ["http", "https"].contains(scheme),
      !source.hasDRM, !source.usesCaching, source.contentTypeHint != .hls,
      isNodeStarted(),
      let proxy = try? TsnetProxy.configuration(),
      var components = URLComponents(url: source.url, resolvingAgainstBaseURL: false)
    else {
      return nil
    }
    // The player only asks for help with schemes it doesn't know.
    components.scheme = "tailnet-\(scheme)"
    guard let assetURL = components.url else {
      return nil
    }
    let loader = TailnetVideoLoader(url: source.url, headers: source.headers ?? [:], proxy: proxy)
    return VideoAssetLoadPlan(
      assetURL: assetURL,
      resourceLoaderDelegate: loader,
      resourceLoaderQueue: loader.queue,
      onAssetDeinit: { loader.close() }
    )
  }

  private func isNodeStarted() -> Bool {
    struct Status: Decodable { let state: String }
    let status = try? JSONDecoder().decode(Status.self, from: Data(TsnetcoreStatus().utf8))
    return status.map { $0.state != "stopped" } ?? false
  }
}

/// Answers the player's requests for parts of one video, passing the bytes on as they arrive.
/// Everything happens on `queue`.
@available(iOS 17.0, *)
private final class TailnetVideoLoader: NSObject, AVAssetResourceLoaderDelegate, URLSessionDataDelegate {
  let queue = DispatchQueue(label: "tailnet-media.video")

  private let url: URL
  private let headers: [String: String]
  private var session: URLSession!
  private var requests: [URLSessionTask: AVAssetResourceLoadingRequest] = [:]

  init(url: URL, headers: [String: String], proxy: ProxyConfiguration) {
    self.url = url
    self.headers = headers
    super.init()
    let configuration = URLSessionConfiguration.ephemeral
    configuration.proxyConfigurations = [proxy]
    configuration.urlCache = nil
    configuration.httpShouldSetCookies = false
    let operations = OperationQueue()
    operations.underlyingQueue = queue
    operations.maxConcurrentOperationCount = 1
    session = URLSession(configuration: configuration, delegate: self, delegateQueue: operations)
  }

  /// The session keeps its delegate, which is this, until it's told to stop.
  func close() {
    session.invalidateAndCancel()
  }

  func resourceLoader(
    _ resourceLoader: AVAssetResourceLoader,
    shouldWaitForLoadingOfRequestedResource loadingRequest: AVAssetResourceLoadingRequest
  ) -> Bool {
    var request = URLRequest(url: url)
    for (name, value) in headers {
      request.setValue(value, forHTTPHeaderField: name)
    }
    if let data = loadingRequest.dataRequest {
      let start = data.requestedOffset
      let end = data.requestsAllDataToEndOfResource ? "" : "\(start + Int64(data.requestedLength) - 1)"
      request.setValue("bytes=\(start)-\(end)", forHTTPHeaderField: "Range")
    } else {
      // Only the video's type and size are wanted, which come with any part of it.
      request.setValue("bytes=0-1", forHTTPHeaderField: "Range")
    }
    let task = session.dataTask(with: request)
    requests[task] = loadingRequest
    task.resume()
    return true
  }

  func resourceLoader(
    _ resourceLoader: AVAssetResourceLoader,
    didCancel loadingRequest: AVAssetResourceLoadingRequest
  ) {
    for (task, request) in requests where request === loadingRequest {
      requests[task] = nil
      task.cancel()
    }
  }

  func urlSession(
    _ session: URLSession,
    dataTask: URLSessionDataTask,
    didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    guard let request = requests[dataTask], let response = response as? HTTPURLResponse else {
      completionHandler(.cancel)
      return
    }
    // A server that ignores the range sends everything, which is only right if that's what was asked
    // for. Without a data request, only the response's headers are used.
    let isPartial = response.statusCode == 206
    let wantsEverything = request.dataRequest.map { $0.requestedOffset == 0 && $0.requestsAllDataToEndOfResource } ?? true
    guard isPartial || (response.statusCode == 200 && wantsEverything) else {
      requests[dataTask] = nil
      request.finishLoading(with: URLError(.badServerResponse))
      completionHandler(.cancel)
      return
    }
    if let information = request.contentInformationRequest {
      information.contentType = response.mimeType.flatMap { UTType(mimeType: $0)?.identifier }
      information.isByteRangeAccessSupported = isPartial
      // "bytes 0-1/5000"
      let total = response.value(forHTTPHeaderField: "Content-Range")?.split(separator: "/").last.flatMap { Int64($0) }
      information.contentLength = total ?? response.expectedContentLength
    }
    // Even a server that ignored the range has answered all that was asked, then.
    if request.dataRequest == nil {
      requests[dataTask] = nil
      request.finishLoading()
      completionHandler(.cancel)
      return
    }
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    requests[dataTask]?.dataRequest?.respond(with: data)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let request = requests.removeValue(forKey: task) else {
      return
    }
    if let error {
      request.finishLoading(with: error)
    } else {
      request.finishLoading()
    }
  }
}
