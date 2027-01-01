import ExpoModulesCore
import Foundation

struct ServiceRequest: Record {
  @Field var path: String = ""
  @Field var method: String = "GET"
  @Field var body: String?
  @Field var type: String?
  @Field var upload: String?
  @Field var filename: String?
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(_ session: URLSession, task: URLSessionTask,
                  willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                  completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }
}

actor EditorServices {
  static let origin: String = {
    #if targetEnvironment(simulator)
    if Bundle.main.bundleIdentifier == "local.dotflowy.lab" { return "http://localhost:8787" }
    #endif
    return Bundle.main.bundleIdentifier == "com.dotflowy.app" ? "https://app.dotflowy.com" : ""
  }()
  private let client: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.urlCache = nil
    return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
  }()
  private var session: (id: String, cookie: String)?
  private var uploads: [String: Task<(Data, URLResponse), Error>] = [:]

  func cancelUpload(_ account: String, _ id: String) {
    if session?.id == account { uploads[id]?.cancel() }
  }

  // KV and week-start don't enforce expected-account. Freeze the exact native
  // cookie we verified so a late request can't follow a switch of accounts.
  func bind(_ account: String) async throws {
    for upload in uploads.values { upload.cancel() }
    session = nil
    if account.isEmpty { return }
    guard !Self.origin.isEmpty else { throw URLError(.unsupportedURL) }
    let url = URL(string: Self.origin + "/api/auth/get-session")!
    let cookies = HTTPCookieStorage.shared.cookies(for: url) ?? []
    guard let cookie = HTTPCookie.requestHeaderFields(with: cookies)["Cookie"] else {
      throw URLError(.userAuthenticationRequired)
    }
    var request = URLRequest(url: url)
    request.setValue(cookie, forHTTPHeaderField: "Cookie")
    let (data, response) = try await client.data(for: request)
    guard (response as? HTTPURLResponse)?.statusCode == 200,
          let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let user = json["user"] as? [String: Any], user["id"] as? String == account else {
      throw URLError(.userAuthenticationRequired)
    }
    session = (account, cookie)
  }

  func send(_ account: String, _ input: ServiceRequest) async throws -> [String: Any] {
    guard let session, session.id == account,
          let url = URL(string: Self.origin + input.path),
          input.path.hasPrefix("/api/"), url.fragment == nil else { throw URLError(.badURL) }
    let path = url.path
    let file = path.range(of: #"^/api/images/[a-f0-9-]{36}\.[a-z0-9]+$"#, options: .regularExpression) != nil
    let archive = path == "/api/images/export.zip"
    switch (input.method, path) {
    case ("GET", "/api/kv"), ("POST", "/api/kv"), ("DELETE", "/api/kv"),
         ("POST", "/api/daily/week-start"), ("POST", "/api/version-history"),
         ("POST", "/api/version-history/restore"), ("GET", "/api/membership"),
         ("GET", "/api/unfurl"), ("GET", "/api/embeds"),
         ("GET", "/api/images"), ("POST", "/api/images"): break
    case ("GET", _) where archive && url.query == "expectedAccount=\(account)": break
    case (_, _) where file && ["GET", "POST", "DELETE"].contains(input.method): break
    default: throw URLError(.unsupportedURL)
    }
    var request = URLRequest(url: url)
    request.httpMethod = input.method
    request.setValue(session.cookie, forHTTPHeaderField: "Cookie")
    request.setValue(Self.origin, forHTTPHeaderField: "Origin")
    request.setValue(account, forHTTPHeaderField: "x-dotflowy-expected-account")
    if let body = input.body {
      if let upload = input.upload, path == "/api/images" {
        guard let data = Data(base64Encoded: body), data.count <= 25_000_000 else { throw URLError(.dataLengthExceedsMaximum) }
        request.httpBody = data
        request.setValue(input.type, forHTTPHeaderField: "Content-Type")
        request.setValue(upload, forHTTPHeaderField: "x-dotflowy-upload-id")
        request.setValue(input.filename, forHTTPHeaderField: "x-dotflowy-filename")
      } else {
        request.httpBody = Data(body.utf8)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      }
    }
    if archive {
      let (temp, response) = try await client.download(for: request)
      defer { try? FileManager.default.removeItem(at: temp) }
      guard self.session?.cookie == session.cookie else { throw URLError(.cancelled) }
      guard (response as? HTTPURLResponse)?.statusCode == 200, response.mimeType == "application/zip" else { throw URLError(.badServerResponse) }
      let destination = URL.cachesDirectory.appendingPathComponent(UUID().uuidString + ".zip")
      try FileManager.default.moveItem(at: temp, to: destination)
      return ["status": 200, "body": destination.absoluteString]
    }
    let (data, response): (Data, URLResponse)
    if let id = input.upload {
      guard uploads[id] == nil else { throw URLError(.requestBodyStreamExhausted) }
      let task = Task { [request] in try await client.data(for: request) }
      uploads[id] = task
      defer { uploads[id] = nil }
      (data, response) = try await task.value
    } else {
      (data, response) = try await client.data(for: request)
    }
    guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    let binary = file && input.method == "GET" && http.statusCode == 200
    return ["status": http.statusCode, "type": http.mimeType ?? "application/octet-stream",
            "binary": binary, "body": binary ? data.base64EncodedString() : String(decoding: data, as: UTF8.self)]
  }
}
