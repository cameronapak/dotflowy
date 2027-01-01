import ExpoModulesCore
import UIKit
import WebKit

/// One row of a menu sent from the editor. Positions in `items` are the
/// indices reported back when the person chooses one.
struct MenuItemSpec: Record {
  @Field var label: String = ""
  @Field var symbol: String?
  @Field var swatch: String?
  @Field var checked: Bool = false
  @Field var destructive: Bool = false
  @Field var disabled: Bool = false
  @Field var section: Bool = false
}

/// Draws a UIKit menu anchored over the live editor at the tapped element.
/// The web document stays focused, so the keyboard stays up under the menu.
final class AnchoredMenu {
  private var button: MenuAnchor?
  private var token = ""
  private var result: ((String, Int) -> Void)?
  private var picked = false

  func show(
    token: String,
    x: Double,
    y: Double,
    width: Double,
    height: Double,
    title: String,
    palette: Bool,
    items: [MenuItemSpec],
    in web: WKWebView?,
    result: @escaping (String, Int) -> Void
  ) -> Bool {
    button?.removeFromSuperview()
    button = nil
    self.token = token
    self.result = result
    self.picked = false
    if token.isEmpty || items.isEmpty { return true }
    guard let web, let host = web.superview, host.window != nil else { return false }
    // The web sends fractions of its viewport so the anchor follows page zoom
    // and any resized web view.
    let bounds = web.bounds
    let inWeb = CGRect(
      x: bounds.minX + CGFloat(x) * bounds.width,
      y: bounds.minY + CGFloat(y) * bounds.height,
      width: max(1, CGFloat(width) * bounds.width),
      height: max(1, CGFloat(height) * bounds.height))
    let frame = web.convert(inWeb, to: host)
    let actions = items.enumerated().map { index, item in
      UIAction(
        title: item.label,
        image: Self.image(for: item, traits: web.traitCollection),
        identifier: UIAction.Identifier("menu-item-\(index)"),
        attributes: Self.attributes(for: item),
        state: item.checked ? .on : .off
      ) { [weak self] _ in
        guard let self, self.token == token else { return }
        self.picked = true
        self.finish(token, index)
      }
    }
    let children: [UIMenuElement]
    if palette, #available(iOS 17.0, *) {
      // A palette renders as a row only inside a parent menu. Items before the
      // first section form the swatch row; the rest stay ordinary actions.
      let split = items.firstIndex(where: \.section) ?? items.count
      let swatches = UIMenu(
        options: [.displayInline, .displayAsPalette, .singleSelection],
        children: Array(actions[..<split]))
      children = [swatches] + Array(actions[split...])
    } else if items.contains(where: \.section) {
      // A section start groups the rows after it with a divider.
      var groups: [[UIAction]] = [[]]
      for (index, action) in actions.enumerated() {
        if index > 0, items[index].section { groups.append([]) }
        groups[groups.count - 1].append(action)
      }
      children =
        groups.count > 1
        ? groups.map { UIMenu(options: .displayInline, children: $0) }
        : groups[0]
    } else {
      children = actions
    }
    let menu = UIMenu(title: title, options: [], children: children)

    let anchor = MenuAnchor(type: .custom)
    anchor.frame = frame
    anchor.backgroundColor = .clear
    anchor.isOpaque = false
    anchor.menu = menu
    anchor.showsMenuAsPrimaryAction = true
    anchor.accessibilityLabel = title.isEmpty ? "Actions" : title
    anchor.onEnd = { [weak self, weak anchor] animator in
      guard let self, let anchor, self.button === anchor, !self.picked else {
        return
      }
      let finish: () -> Void = { [weak self, weak anchor] in
        guard let self, let anchor, self.button === anchor, !self.picked else {
          return
        }
        self.finish(token, -1)
      }
      if let animator {
        // A chosen action can run after the dismiss animation finishes.
        animator.addCompletion { DispatchQueue.main.async(execute: finish) }
      } else {
        DispatchQueue.main.async(execute: finish)
      }
    }
    host.addSubview(anchor)
    button = anchor
    DispatchQueue.main.async { [weak anchor] in
      guard let anchor, anchor.window != nil else { return }
      if #available(iOS 17.4, *) {
        anchor.performPrimaryAction()
      } else {
        anchor.sendActions(for: .primaryActionTriggered)
      }
    }
    return true
  }

  private func finish(_ token: String, _ choice: Int) {
    guard self.token == token else { return }
    let result = self.result
    self.token = ""
    self.result = nil
    button?.removeFromSuperview()
    button = nil
    result?(token, choice)
  }

  private static func attributes(for item: MenuItemSpec) -> UIMenuElement.Attributes {
    var attributes: UIMenuElement.Attributes = []
    if item.disabled { attributes.insert(.disabled) }
    if item.destructive { attributes.insert(.destructive) }
    return attributes
  }

  private static func image(for item: MenuItemSpec, traits: UITraitCollection) -> UIImage? {
    if let swatch = item.swatch, let color = color(named: swatch) {
      let size = CGSize(width: 22, height: 22)
      let format = UIGraphicsImageRendererFormat()
      format.scale = 3
      format.opaque = false
      return UIGraphicsImageRenderer(size: size, format: format).image { context in
        let circle = CGRect(origin: .zero, size: size).insetBy(dx: 1.5, dy: 1.5)
        color.resolvedColor(with: traits).setFill()
        context.cgContext.addEllipse(in: circle)
        context.cgContext.fillPath()
      }.withRenderingMode(.alwaysOriginal)
    }
    return item.symbol.flatMap { UIImage(systemName: $0) }
  }

  private static func color(named name: String) -> UIColor? {
    switch name {
    case "red": return .systemRed
    case "orange": return .systemOrange
    case "yellow": return .systemYellow
    case "green": return .systemGreen
    case "teal": return .systemTeal
    case "blue": return .systemBlue
    case "indigo": return .systemIndigo
    case "purple": return .systemPurple
    case "pink": return .systemPink
    default: return nil
    }
  }
}

private final class MenuAnchor: UIButton {
  var onEnd: (((any UIContextMenuInteractionAnimating)?) -> Void)?

  override func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    willEndFor configuration: UIContextMenuConfiguration,
    animator: (any UIContextMenuInteractionAnimating)?
  ) {
    super.contextMenuInteraction(interaction, willEndFor: configuration, animator: animator)
    onEnd?(animator)
  }
}

/// The live editor's web view, whether it is on the page or inside a sheet.
func visibleEditor(from controller: UIViewController?) -> WKWebView? {
  if let view = controller?.view, let web = editorWebView(in: view) { return web }
  for scene in UIApplication.shared.connectedScenes {
    guard let windowScene = scene as? UIWindowScene else { continue }
    for window in windowScene.windows where window.isKeyWindow {
      if let web = editorWebView(in: window) { return web }
    }
  }
  return nil
}

private func editorWebView(in view: UIView) -> WKWebView? {
  if let web = view as? WKWebView, web.url?.isFileURL == true, !web.isHidden, web.window != nil {
    return web
  }
  for child in view.subviews.reversed() {
    if let web = editorWebView(in: child) { return web }
  }
  return nil
}
