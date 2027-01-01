import ExpoModulesCore
import UIKit
import WebKit

struct BarItem: Record {
  @Field var id: String = ""
  @Field var label: String = ""
  /// Shown instead of a symbol. VoiceOver still reads `label`.
  @Field var text: String?
  @Field var symbol: String?
  @Field var disabled: Bool = false
  @Field var destructive: Bool = false
  @Field var prominent: Bool = false
  @Field var active: Bool = false
  @Field var inline: Bool = false
  @Field var children: [BarItem] = []

  var signature: String {
    "\(id)|\(label)|\(text ?? "")|\(symbol ?? "")|\(disabled)\(destructive)\(prominent)\(active)\(inline)[\(children.map(\.signature).joined(separator: ","))]"
  }
}

struct BarState: Record {
  @Field var hidden: Bool = false
  @Field var titleButton: BarItem?
  @Field var leading: [BarItem] = []
  @Field var trailing: [BarItem] = []
  @Field var bottom: [BarItem] = []
}

// UIKit hosts the whole screen, so iOS decides where the bars go (top and
// bottom, or along the iPhone Duo's edge) and animates them in place.
final class Bars: ExpoView, UIGestureRecognizerDelegate {
  let onRegion = EventDispatcher()
  let onBack = EventDispatcher()
  let onAction = EventDispatcher()
  private let page = Page()
  private lazy var navigation = UINavigationController(rootViewController: page)
  private lazy var edgePan = UIPanGestureRecognizer(target: self, action: #selector(back(_:)))
  private var previous: [CGFloat] = []
  private var drawn: [String: String] = [:]
  private var reveal: (() -> Void)?

  var backEnabled = false {
    didSet { edgePan.isEnabled = backEnabled }
  }

  /// The week strip's top and bottom, while it shows. SwiftUI keeps its touches
  /// from React, so its swipes are recognized here: sideways for another week
  /// and down for the month.
  var week: [CGFloat] = []

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    for direction in [UISwipeGestureRecognizer.Direction.left, .right, .down] {
      let swipe = UISwipeGestureRecognizer(target: self, action: #selector(swipeWeek(_:)))
      swipe.direction = direction
      swipe.delegate = self
      addGestureRecognizer(swipe)
    }
    let bar = UINavigationBarAppearance()
    bar.configureWithTransparentBackground()
    navigation.navigationBar.standardAppearance = bar
    navigation.navigationBar.scrollEdgeAppearance = bar
    navigation.navigationBar.compactAppearance = bar
    navigation.navigationBar.tintColor = .label
    navigation.toolbar.tintColor = .label
    navigation.interactivePopGestureRecognizer?.isEnabled = false
    page.navigationItem.largeTitleDisplayMode = .never
    navigation.isToolbarHidden = false
    addSubview(navigation.view)
    page.onLayout = { [weak self] in self?.report() }
    #if compiler(>=6.4)
    if #available(iOS 27.1, *) {
      registerForTraitChanges(UITraitCollection.systemTraitsAffectingVerticalBarEdge) {
        (view: Bars, _) in view.setNeedsLayout()
      }
    }
    #endif
  }

  // React's children live in the page, under the bars.
  override func mountChildComponentView(_ child: UIView, index: Int) {
    page.view.insertSubview(child, at: index)
  }

  override func unmountChildComponentView(_ child: UIView, index: Int) {
    child.removeFromSuperview()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    edgePan.view?.removeGestureRecognizer(edgePan)
    edgePan.delegate = self
    edgePan.maximumNumberOfTouches = 1
    edgePan.cancelsTouchesInView = false
    edgePan.isEnabled = backEnabled
    window?.addGestureRecognizer(edgePan)
    guard window != nil else {
      navigation.willMove(toParent: nil)
      navigation.removeFromParent()
      return
    }
    guard navigation.parent == nil else { return }
    var responder: UIResponder? = next
    while let current = responder, !(current is UIViewController) { responder = current.next }
    guard let parent = responder as? UIViewController else { return }
    parent.addChild(navigation)
    navigation.didMove(toParent: parent)
  }

  // The tap that closes an open menu would also reach the outline behind it,
  // where it could open a page or add bullets to the selection.
  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    let hit = super.hitTest(point, with: event)
    guard let hit, hit.isDescendant(of: page.view), let menu = page.presentedViewController, !menu.isBeingDismissed
    else { return hit }
    return self
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    navigation.view.frame = bounds
    report()
  }

  // Where iOS put the bars: the rail, if there is one, and the top bar's end.
  private func report() {
    guard window != nil else { return }
    let bar = navigation.navigationBar
    let region = navigation.isNavigationBarHidden ? .zero : rail()
    let next = [region.minX, region.minY, region.width, region.height, bar.convert(bar.bounds, to: self).maxY]
    guard next != previous else { return }
    previous = next
    onRegion(["x": next[0], "y": next[1], "width": next[2], "height": next[3], "top": next[4]])
  }

  private func rail() -> CGRect {
    #if compiler(>=6.4)
    guard #available(iOS 27.1, *) else { return .zero }
    let edge: NSDirectionalRectEdge
    switch traitCollection.verticalBarEdge {
    case .leading: edge = .leading
    case .trailing: edge = .trailing
    default: edge = []
    }
    if edge.isEmpty { return .zero }
    if #available(iOS 27.2, *) { return layoutGuide(for: .bar(onEdge: edge)).layoutFrame }
    return layoutGuide(for: .bar(onEdge: edge, extent: 52)).layoutFrame
    #else
    return .zero
    #endif
  }

  func show(_ state: BarState) {
    let animated = window != nil && !drawn.isEmpty && !UIAccessibility.isReduceMotionEnabled
    if navigation.isNavigationBarHidden != state.hidden {
      navigation.setNavigationBarHidden(state.hidden, animated: false)
      navigation.setToolbarHidden(state.hidden, animated: false)
    }
    reveal?()
    let item = page.navigationItem
    if changed("title", [state.titleButton?.signature ?? ""]) {
      item.titleView = state.titleButton.map(titleView)
    }
    // Replace only what changed, so an open menu and unrelated glass stay put.
    if changed("leading", state.leading.map(\.signature)) {
      item.setLeftBarButtonItems(state.leading.map { button($0) }, animated: animated)
    }
    if changed("trailing", state.trailing.map(\.signature)) {
      // UIKit lists these from the outer edge inward.
      item.setRightBarButtonItems(state.trailing.reversed().map { button($0) }, animated: animated)
    }
    if changed("bottom", state.bottom.map(\.signature)) {
      page.setToolbarItems(state.bottom.map { button($0) }, animated: animated)
    }
  }

  private func changed(_ part: String, _ values: [String]) -> Bool {
    let value = values.joined(separator: "\n")
    guard drawn[part] != value else { return false }
    drawn[part] = value
    return true
  }

  private func action(_ item: BarItem) -> UIAction {
    var attributes: UIMenuElement.Attributes = []
    if item.disabled { attributes.insert(.disabled) }
    if item.destructive { attributes.insert(.destructive) }
    return UIAction(
      title: item.label, image: item.symbol.flatMap { UIImage(systemName: $0) }, attributes: attributes
    ) { [weak self] _ in self?.onAction(["id": item.id]) }
  }

  private func menu(_ items: [BarItem]) -> [UIMenuElement] {
    items.map { item in
      item.children.isEmpty
        ? action(item)
        : UIMenu(
          title: item.label, image: item.symbol.flatMap { UIImage(systemName: $0) },
          options: item.inline ? .displayInline : [], children: menu(item.children))
    }
  }

  private func button(_ item: BarItem) -> UIBarButtonItem {
    if item.id == "space" { return .flexibleSpace() }
    // Gives Back its own piece of glass.
    if item.id == "gap" { return .fixedSpace(0) }
    if item.id == "count" { return count(item.label) }
    let result: UIBarButtonItem
    let image = item.symbol.flatMap { UIImage(systemName: $0) }
    if !item.children.isEmpty {
      result = UIBarButtonItem(title: nil, image: image, menu: UIMenu(children: menu(item.children)))
    } else if let text = item.text, !text.isEmpty {
      let name = nameButton(item, text)
      result = UIBarButtonItem(customView: item.id == "search" ? name : boxed(name))
    } else {
      result = UIBarButtonItem(primaryAction: action(item))
      result.title = nil
      result.image = image
    }
    result.accessibilityLabel = item.label
    result.isEnabled = !item.disabled
    if item.active { result.tintColor = .systemBlue }
    if #available(iOS 26, *) {
      // Back and Done are one piece of glass, as are More and Done.
      result.identifier = item.id
      if item.prominent {
        result.style = .prominent
        result.tintColor = .systemBlue
      }
    } else if item.prominent {
      result.style = .done
    }
    return result
  }

  private func count(_ text: String) -> UIBarButtonItem {
    let label = UILabel()
    label.text = text
    label.font = UIFontMetrics(forTextStyle: .body).scaledFont(
      for: .monospacedDigitSystemFont(ofSize: 16, weight: .semibold), maximumPointSize: 22)
    let box = UIStackView(arrangedSubviews: [label])
    box.isLayoutMarginsRelativeArrangement = true
    box.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 10, leading: 14, bottom: 10, trailing: 14)
    let result = UIBarButtonItem(customView: box)
    #if compiler(>=6.4)
    // Text cannot turn sideways. iOS floats it along the bottom instead.
    if #available(iOS 27.1, *) { result.axisBehavior = .horizontalOnly }
    #endif
    return result
  }

  private func nameButton(_ item: BarItem, _ text: String) -> UIButton {
    var config = UIButton.Configuration.plain()
    config.title = text
    config.titleLineBreakMode = .byTruncatingTail
    config.baseForegroundColor = .label
    config.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 10, bottom: 8, trailing: 10)
    let search = item.id == "search"
    config.image = UIImage(
      systemName: search ? "magnifyingglass" : "chevron.down",
      withConfiguration: UIImage.SymbolConfiguration(scale: search ? .medium : .small))
    config.imagePlacement = search ? .leading : .trailing
    config.imagePadding = search ? 8 : 5
    config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
      var result = attributes
      result.font = UIFontMetrics(forTextStyle: .body).scaledFont(
        for: .systemFont(ofSize: 16, weight: search ? .regular : .semibold), maximumPointSize: 22)
      return result
    }
    let button = UIButton(configuration: config, primaryAction: UIAction { [weak self] _ in
      self?.onAction(["id": item.id])
    })
    button.accessibilityLabel = item.label
    button.isEnabled = !item.disabled
    button.showsLargeContentViewer = true
    button.largeContentTitle = text
    button.addInteraction(UILargeContentViewerInteraction())
    button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    if search {
      button.contentHorizontalAlignment = .leading
      let width = button.widthAnchor.constraint(equalToConstant: min(420, max(120, bounds.width - 190)))
      width.priority = .defaultHigh
      width.isActive = true
    }
    return button
  }

  private var nameLimit: CGFloat { max(220, bounds.width * 0.5) }

  // UIKit measures a bare button by its whole text, and hides the group, Back
  // included, when that does not fit. A box with a set width truncates instead.
  private func boxed(_ button: UIButton) -> UIView {
    let box = UIView()
    box.addSubview(button)
    button.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      button.leadingAnchor.constraint(equalTo: box.leadingAnchor),
      button.trailingAnchor.constraint(equalTo: box.trailingAnchor),
      button.topAnchor.constraint(equalTo: box.topAnchor),
      button.bottomAnchor.constraint(equalTo: box.bottomAnchor),
      box.widthAnchor.constraint(equalToConstant: min(ceil(button.intrinsicContentSize.width), nameLimit)),
    ])
    return box
  }

  private func titleView(_ item: BarItem) -> UIView {
    let name = nameButton(item, item.text ?? item.label)
    name.widthAnchor.constraint(lessThanOrEqualToConstant: nameLimit).isActive = true
    return name
  }

  // MARK: Back swipe

  // Match the editor's reserved 24pt band. WebKit's scroll recognizer may
  // begin first, especially on Duo, so observe without taking over scrolling.
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard window?.rootViewController?.presentedViewController == nil else { return false }
    if gestureRecognizer == edgePan { return touch.location(in: window).x < 24 }
    let y = touch.location(in: self).y
    return week.count == 2 && y >= week[0] && y < week[1]
  }

  @objc private func swipeWeek(_ swipe: UISwipeGestureRecognizer) {
    let id: String
    switch swipe.direction {
    case .down: id = "week:month"
    case .left: id = "week:next"
    default: id = "week:previous"
    }
    onAction(["id": id, "swipe": true])
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool { true }

  @objc private func back(_ pan: UIPanGestureRecognizer) {
    guard let web = web(in: page.view) else { return }
    let delta = pan.translation(in: window)
    let sideways = delta.x > 0 && delta.x > abs(delta.y) * 1.5
    let still = UIAccessibility.isReduceMotionEnabled
    func settle() {
      UIView.animate(withDuration: 0.35, delay: 0, usingSpringWithDamping: 0.9, initialSpringVelocity: 0) {
        web.transform = .identity
      }
    }
    switch pan.state {
    case .changed:
      if !still && (sideways || web.transform != .identity) {
        web.transform = CGAffineTransform(translationX: max(0, delta.x), y: 0)
      }
    case .ended:
      let fast = pan.velocity(in: window).x > 600
      guard sideways, delta.x > 60, fast || delta.x > bounds.width * 0.3,
        window?.rootViewController?.presentedViewController == nil
      else { return settle() }
      if still { return onBack([:]) }
      UIView.animate(withDuration: 0.18, delay: 0, options: .curveEaseOut) {
        web.transform = CGAffineTransform(translationX: self.bounds.width, y: 0)
        web.alpha = 0
      } completion: { _ in
        web.transform = .identity
        // Stay hidden until the editor reports the page it went back to.
        self.reveal = { [weak self] in
          self?.reveal = nil
          UIView.animate(withDuration: 0.18, delay: 0.05) { web.alpha = 1 }
        }
        self.onBack([:])
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in self?.reveal?() }
      }
    case .cancelled, .failed: settle()
    default: break
    }
  }

  private func web(in view: UIView) -> WKWebView? {
    if let web = view as? WKWebView { return web }
    for child in view.subviews { if let web = web(in: child) { return web } }
    return nil
  }
}

private final class Page: UIViewController {
  var onLayout: (() -> Void)?

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    onLayout?()
    // React lays the screen out around the bars itself. Without this, the web
    // page and SwiftUI hosts would also inset for them.
    guard let navigation = navigationController else { return }
    let base = navigation.view.safeAreaInsets
    let now = view.safeAreaInsets
    let own = additionalSafeAreaInsets
    let next = UIEdgeInsets(
      top: base.top - (now.top - own.top), left: base.left - (now.left - own.left),
      bottom: base.bottom - (now.bottom - own.bottom), right: base.right - (now.right - own.right))
    if abs(next.top - own.top) + abs(next.bottom - own.bottom) + abs(next.left - own.left) + abs(next.right - own.right) > 0.5 {
      additionalSafeAreaInsets = next
    }
  }
}
