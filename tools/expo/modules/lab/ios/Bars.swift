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

  /// What the button itself shows.
  var face: String {
    "\(id)|\(label)|\(text ?? "")|\(symbol ?? "")|\(disabled)\(destructive)\(prominent)\(active)\(inline)\(children.isEmpty)"
  }

  var signature: String { "\(face)[\(children.map(\.signature).joined(separator: ","))]" }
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
  private let title = Name(rises: true)
  private let fade = Fade()
  private var leadingName: Name?
  private var current: BarState?

  var backEnabled = false {
    didSet { edgePan.isEnabled = backEnabled }
  }

  /// The week strip's top and bottom, while it shows. SwiftUI keeps its touches
  /// from React, so the swipe down that opens the month is recognized here.
  var week: [CGFloat] = []

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    let swipe = UISwipeGestureRecognizer(target: self, action: #selector(openMonth))
    swipe.direction = .down
    swipe.delegate = self
    addGestureRecognizer(swipe)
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
    title.fade = fade
    navigation.view.insertSubview(fade, belowSubview: navigation.navigationBar)
    page.onLayout = { [weak self] in self?.report() }
    if #available(iOS 17, *) {
      registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (view: Bars, _) in
        if let state = view.current { view.show(state) }
      }
    }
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
    current = state
    let animated = window != nil && !drawn.isEmpty && !UIAccessibility.isReduceMotionEnabled
    if navigation.isNavigationBarHidden != state.hidden {
      navigation.setNavigationBarHidden(state.hidden, animated: false)
      navigation.setToolbarHidden(state.hidden, animated: false)
    }
    reveal?()
    let item = page.navigationItem
    let live = window != nil && !drawn.isEmpty
    // With the bar hidden, its fade would leave a blank strip.
    let heading = state.hidden ? nil : state.titleButton
    if changed("title", [heading?.signature ?? "", size]) {
      if heading != nil {
        item.titleView = title
        if #available(iOS 26, *) { clearEdge(in: page.view) }
      }
      rename(title, heading, animated: live)
    }
    // Replace only what changed, so an open menu and unrelated glass stay put.
    let name = state.leading.last.flatMap { $0.text == nil ? nil : $0 }
    let renamed = changed("name", [name?.signature ?? "", size])
    if changed("leading", [size] + state.leading.map { $0.text == nil ? $0.signature : "name" }) {
      leadingName = nil
      item.setLeftBarButtonItems(state.leading.map { button($0) }, animated: animated)
    } else if renamed, let name, let leadingName {
      rename(leadingName, name, animated: live)
    }
    // UIKit lists these from the outer edge inward.
    let trailing = Array(state.trailing.reversed())
    let menus = changed("menus", trailing.map(\.signature))
    if changed("trailing", trailing.map(\.face)) {
      item.setRightBarButtonItems(trailing.map { button($0) }, animated: animated)
    } else if menus {
      // Only what a menu holds changed. Redrawing its button would flash the bar.
      for (button, next) in zip(item.rightBarButtonItems ?? [], trailing) where !next.children.isEmpty {
        button.menu = UIMenu(children: menu(next.children))
      }
    }
    let selectionWidth = state.bottom.first?.id == "selection" ? String(describing: bounds.width - rail().width) : ""
    if changed("bottom", [size, selectionWidth] + state.bottom.map(\.signature)) {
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

  private var size: String { traitCollection.preferredContentSizeCategory.rawValue }
  private var largeText: Bool { traitCollection.preferredContentSizeCategory.isAccessibilityCategory }

  @objc private func breadcrumbs(_ hold: UILongPressGestureRecognizer) {
    if hold.state == .began { onAction(["id": "trail"]) }
  }

  private func selection(_ items: [BarItem]) -> UIBarButtonItem {
    let stack = UIStackView()
    stack.distribution = .fillEqually
    let font = UIFont.preferredFont(forTextStyle: .caption2, compatibleWith: traitCollection)
    let width = min(440, bounds.width - rail().width - 52)
    let labels = !largeText && items.allSatisfy {
      (($0.text ?? "") as NSString).size(withAttributes: [.font: font]).width + 4 <= width / CGFloat(items.count)
    }
    for item in items {
      var config = UIButton.Configuration.plain()
      config.image = item.symbol.flatMap { UIImage(systemName: $0) }
      config.imagePlacement = .top
      config.imagePadding = 2
      config.contentInsets = .zero
      config.baseForegroundColor = .label
      if labels, let text = item.text { config.attributedTitle = AttributedString(text, attributes: AttributeContainer().font(font)) }
      let button = UIButton(configuration: config)
      button.accessibilityLabel = item.label
      button.isEnabled = !item.disabled
      if item.children.isEmpty {
        button.addAction(UIAction { [weak self] _ in self?.onAction(["id": item.id]) }, for: .primaryActionTriggered)
      } else {
        button.menu = UIMenu(children: menu(item.children))
        button.showsMenuAsPrimaryAction = true
      }
      stack.addArrangedSubview(button)
    }
    stack.widthAnchor.constraint(equalToConstant: width).isActive = true
    stack.heightAnchor.constraint(equalToConstant: 44).isActive = true
    return UIBarButtonItem(customView: stack)
  }

  private func button(_ item: BarItem) -> UIBarButtonItem {
    if item.id == "selection" { return selection(item.children) }
    if item.id == "space" { return .flexibleSpace() }
    // Gives Back its own piece of glass.
    if item.id == "gap" { return .fixedSpace(0) }
    if item.id == "count" { return count(item.label) }
    let result: UIBarButtonItem
    let image = item.symbol.flatMap { UIImage(systemName: $0) }
    if item.id == "back" && largeText {
      let back = UIButton(type: .system, primaryAction: UIAction { [weak self] _ in self?.onBack([:]) })
      back.setImage(image, for: .normal)
      back.accessibilityLabel = item.label
      back.addGestureRecognizer(UILongPressGestureRecognizer(target: self, action: #selector(breadcrumbs(_:))))
      back.widthAnchor.constraint(equalToConstant: 44).isActive = true
      back.heightAnchor.constraint(equalToConstant: 44).isActive = true
      result = UIBarButtonItem(customView: back)
      #if compiler(>=6.4)
      if #available(iOS 27.1, *) { result.axisBehavior = .verticalPreferred }
      #endif
    } else if item.id == "back" {
      result = UIBarButtonItem(title: nil, image: image, primaryAction: action(item), menu: UIMenu(children: menu(item.children)))
      result.title = nil
    } else if !item.children.isEmpty && item.text == nil {
      result = UIBarButtonItem(title: nil, image: image, menu: UIMenu(children: menu(item.children)))
    } else if let text = item.text, !text.isEmpty {
      if item.id == "search" {
        result = UIBarButtonItem(customView: nameButton(item, text))
      } else {
        let name = Name(rises: false)
        leadingName = name
        rename(name, item, animated: false)
        // The name inside changes later, and carries its own label and state.
        return UIBarButtonItem(customView: name)
      }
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
    let back = item.id == "back"
    if #available(iOS 26, *), back { config = .glass() }
    config.title = text
    config.titleLineBreakMode = .byTruncatingTail
    config.baseForegroundColor = .label
    config.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 10, bottom: 8, trailing: 10)
    let search = item.id == "search"
    config.image = UIImage(
      systemName: search ? "magnifyingglass" : back ? "chevron.left" : "chevron.down",
      withConfiguration: UIImage.SymbolConfiguration(scale: search ? .medium : .small))
    if item.id == "count" { config.image = nil }
    config.imagePlacement = search || back ? .leading : .trailing
    config.imagePadding = search ? 8 : 5
    config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
      var result = attributes
      result.font = UIFontMetrics(forTextStyle: .body).scaledFont(
        for: .systemFont(ofSize: 16, weight: search ? .regular : .semibold), maximumPointSize: 22)
      return result
    }
    let button = UIButton(configuration: config)
    if !item.children.isEmpty && !largeText {
      button.menu = UIMenu(children: menu(item.children))
      button.showsMenuAsPrimaryAction = !back
    } else if back {
      let hold = UILongPressGestureRecognizer(target: self, action: #selector(breadcrumbs(_:)))
      hold.minimumPressDuration = 0.4
      hold.delegate = self
      button.addGestureRecognizer(hold)
    }
    if item.id == "count" {
      button.isUserInteractionEnabled = false
      button.accessibilityTraits = .staticText
    } else if !button.showsMenuAsPrimaryAction {
      button.addAction(UIAction { [weak self] _ in self?.onAction(["id": item.id]) }, for: .primaryActionTriggered)
    }
    button.accessibilityLabel = item.label
    button.isEnabled = !item.disabled
    button.showsLargeContentViewer = !back
    button.largeContentTitle = text
    if !back { button.addInteraction(UILargeContentViewerInteraction()) }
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

  // iOS blurs what scrolls under a bar the moment the bar has content, and the
  // blur cannot ease in. `fade` takes its place, and moves with the name.
  @available(iOS 26, *)
  private func clearEdge(in view: UIView) {
    (view as? UIScrollView)?.topEdgeEffect.isHidden = true
    view.subviews.forEach(clearEdge)
  }

  private func rename(_ name: Name, _ item: BarItem?, animated: Bool) {
    name.show(item.map { $0.signature + size }, in: navigation.navigationBar, limit: nameLimit, animated: animated) {
      self.nameButton(item!, item!.text ?? item!.label)
    }
  }

  // MARK: Back swipe

  // Match the editor's reserved 24pt band. WebKit's scroll recognizer may
  // begin first, especially on Duo, so observe without taking over scrolling.
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    if gestureRecognizer is UILongPressGestureRecognizer { return true }
    guard window?.rootViewController?.presentedViewController == nil else { return false }
    if gestureRecognizer == edgePan { return touch.location(in: window).x < 24 }
    let y = touch.location(in: self).y
    return week.count == 2 && y >= week[0] && y < week[1]
  }

  @objc private func openMonth() {
    onAction(["id": "week:month", "swipe": true])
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

// A name in the bar. Names trade places in 150 ms from whatever is on screen, so
// a fast flick past the heading and back reverses without a jump or a queue.
private final class Name: UIView {
  /// Arrives from just below. Otherwise names only crossfade, inside their glass.
  private let rises: Bool
  weak var fade: UIView?
  private var buttons: [String: UIButton] = [:]
  private var animator: UIViewPropertyAnimator?
  // UIKit measures a bare button by its whole text, and hides the group, Back
  // included, when that does not fit. A set width truncates instead.
  private lazy var width = widthAnchor.constraint(equalToConstant: 0)

  init(rises: Bool) {
    self.rises = rises
    super.init(frame: .zero)
    clipsToBounds = !rises
    width.isActive = true
    heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ key: String?, in bar: UIView, limit: CGFloat, animated: Bool, make: () -> UIButton) {
    // Leaves every name exactly as it looks now.
    animator?.stopAnimation(true)
    let away = rises && !UIAccessibility.isReduceMotionEnabled
      ? CGAffineTransform(translationX: 0, y: 6) : .identity
    let arriving = buttons.isEmpty
    if let key, buttons[key] == nil {
      let button = make()
      addSubview(button)
      button.translatesAutoresizingMaskIntoConstraints = false
      NSLayoutConstraint.activate([
        rises
          ? button.centerXAnchor.constraint(equalTo: centerXAnchor)
          : button.leadingAnchor.constraint(equalTo: leadingAnchor),
        button.topAnchor.constraint(equalTo: topAnchor),
        button.bottomAnchor.constraint(equalTo: bottomAnchor),
        button.widthAnchor.constraint(equalToConstant: min(ceil(button.intrinsicContentSize.width), limit)),
      ])
      // Placed before it animates, or it would fly in from the corner.
      layoutIfNeeded()
      button.alpha = 0
      button.transform = away
      buttons[key] = button
    }
    for (name, button) in buttons {
      button.isUserInteractionEnabled = name == key
      button.accessibilityElementsHidden = name != key
    }
    let next = key.flatMap { buttons[$0] }
    let size = next.map { min(ceil($0.intrinsicContentSize.width), limit) }
    // With nothing on screen to grow from, the name takes its room at once.
    if let size, arriving || !animated {
      width.constant = size
      bar.setNeedsLayout()
      bar.layoutIfNeeded()
    }
    if key != nil, let fade, let host = fade.superview {
      let bottom = convert(bounds, to: host).maxY
      fade.frame = CGRect(x: 0, y: 0, width: host.bounds.width, height: bottom + 20)
      fade.layoutIfNeeded()
    }
    let change = {
      for (name, button) in self.buttons {
        button.alpha = name == key ? 1 : 0
        button.transform = name == key ? .identity : away
      }
      self.fade?.alpha = key == nil ? 0 : 1
      if let size, size != self.width.constant {
        self.width.constant = size
        bar.setNeedsLayout()
        bar.layoutIfNeeded()
      }
    }
    let settle = {
      for (name, button) in self.buttons where name != key {
        button.removeFromSuperview()
        self.buttons[name] = nil
      }
    }
    guard animated else {
      change()
      return settle()
    }
    let animator = UIViewPropertyAnimator(
      duration: 0.15, controlPoint1: CGPoint(x: 0.23, y: 1), controlPoint2: CGPoint(x: 0.32, y: 1),
      animations: change)
    animator.addCompletion { _ in settle() }
    self.animator = animator
    animator.startAnimation()
  }
}

// Hides the outline behind the name, softly at its lower edge.
private final class Fade: UIView {
  private let edge = CAGradientLayer()

  init() {
    super.init(frame: .zero)
    backgroundColor = .systemBackground
    isUserInteractionEnabled = false
    autoresizingMask = .flexibleWidth
    alpha = 0
    edge.colors = [UIColor.black.cgColor, UIColor.clear.cgColor]
    layer.mask = edge
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layoutSubviews() {
    super.layoutSubviews()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    edge.frame = bounds
    edge.locations = [NSNumber(value: Double(max(0, 1 - 28 / max(bounds.height, 1)))), 1]
    CATransaction.commit()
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
