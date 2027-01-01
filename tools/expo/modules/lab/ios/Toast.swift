import ExpoModulesCore
import UIKit

struct Notice: Record {
  @Field var id: String = ""
  @Field var title: String = ""
  @Field var symbol: String = ""
  @Field var action: String?
}

// A passing message in its own window, so it floats over the outline or an open
// sheet and never moves either. The editor decides how long it lasts.
final class Toast: UIViewController {
  var onEvent: ((_ id: String, _ run: Bool) -> Void)?
  private var window: UIWindow?
  private var card: UIView?
  private var shown = ""
  private var hidden = ""
  private var inset: CGFloat = 0
  private var resting: NSLayoutConstraint?

  /// Touches outside the message belong to the app underneath.
  private final class Window: UIWindow {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
      let hit = super.hitTest(point, with: event)
      return hit === rootViewController?.view || hit === self ? nil : hit
    }
  }

  /// `inset` is how far above the bottom edge the app's own bars reach.
  func show(_ notice: Notice?, inset: CGFloat) {
    if inset != self.inset {
      self.inset = inset
      resting?.constant = -inset
      if card != nil { UIView.animate(withDuration: 0.25) { self.view.layoutIfNeeded() } }
    }
    let next = notice.map { [$0.id, $0.title, $0.action ?? ""].joined(separator: "\n") } ?? ""
    if next != hidden { hidden = "" }
    guard next != shown, next != hidden || next.isEmpty else { return }
    shown = next
    leave()
    guard let notice else { return }
    enter(notice)
  }

  private var still: Bool { UIAccessibility.isReduceMotionEnabled }

  private func enter(_ notice: Notice) {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first
    else { return }
    if window?.windowScene !== scene {
      let window = Window(windowScene: scene)
      window.windowLevel = .normal + 1
      window.rootViewController = self
      self.window = window
    }
    window?.overrideUserInterfaceStyle =
      scene.windows.first { $0 !== window }?.overrideUserInterfaceStyle ?? .unspecified
    window?.isHidden = false

    let card = UIVisualEffectView()
    if #available(iOS 26, *) {
      let glass = UIGlassEffect(style: .regular)
      // Outline text showing through would compete with the message.
      glass.tintColor = .secondarySystemGroupedBackground.withAlphaComponent(0.8)
      card.effect = glass
      card.cornerConfiguration = .corners(radius: 24)
    } else {
      card.effect = UIBlurEffect(style: .systemThickMaterial)
      card.clipsToBounds = true
    }
    // iOS 27 draws this glass with no visible edge on a white page.
    card.layer.cornerRadius = 24
    card.layer.cornerCurve = .continuous
    card.layer.borderWidth = 0.5
    card.layer.borderColor =
      UIColor.separator.resolvedColor(with: window?.traitCollection ?? .current).cgColor
    let image = UIImageView(
      image: UIImage(
        systemName: notice.symbol,
        withConfiguration: UIImage.SymbolConfiguration(textStyle: .subheadline)))
    image.tintColor = notice.symbol.hasPrefix("exclamation") ? .systemOrange : .secondaryLabel
    image.setContentHuggingPriority(.required, for: .horizontal)
    image.setContentCompressionResistancePriority(.required, for: .horizontal)
    let label = UILabel()
    label.text = notice.title
    label.font = .preferredFont(forTextStyle: .subheadline)
    label.adjustsFontForContentSizeCategory = true
    label.maximumContentSizeCategory = .accessibilityMedium
    label.numberOfLines = 4
    // A stack view otherwise caps a label that may wrap at half the row.
    label.setContentCompressionResistancePriority(UILayoutPriority(999), for: .horizontal)
    let row = UIStackView(arrangedSubviews: [image, label])
    row.spacing = 10
    row.alignment = .center
    if let action = notice.action {
      var config = UIButton.Configuration.plain()
      config.title = action
      config.contentInsets = NSDirectionalEdgeInsets(top: 10, leading: 8, bottom: 10, trailing: 4)
      config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
        var result = attributes
        // Glass would draw a tinted title in its own black or white.
        result.foregroundColor = .systemBlue
        result.font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(
          for: .systemFont(ofSize: 15, weight: .semibold), maximumPointSize: 24)
        return result
      }
      let button = UIButton(configuration: config, primaryAction: UIAction { [weak self] _ in
        self?.finish(notice, run: true)
      })
      button.setContentHuggingPriority(.required, for: .horizontal)
      button.setContentCompressionResistancePriority(.required, for: .horizontal)
      button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
      row.addArrangedSubview(button)
    }
    let swipe = UISwipeGestureRecognizer(target: self, action: #selector(swiped))
    swipe.direction = .down
    card.addGestureRecognizer(swipe)
    card.contentView.addSubview(row)
    view.addSubview(card)
    row.translatesAutoresizingMaskIntoConstraints = false
    card.translatesAutoresizingMaskIntoConstraints = false
    let resting = card.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: -inset)
    resting.priority = .defaultHigh
    self.resting = resting
    NSLayoutConstraint.activate([
      row.leadingAnchor.constraint(equalTo: card.contentView.leadingAnchor, constant: 16),
      row.trailingAnchor.constraint(equalTo: card.contentView.trailingAnchor, constant: -16),
      row.topAnchor.constraint(
        equalTo: card.contentView.topAnchor, constant: notice.action == nil ? 13 : 2),
      row.bottomAnchor.constraint(
        equalTo: card.contentView.bottomAnchor, constant: notice.action == nil ? -13 : -2),
      card.centerXAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerXAnchor),
      card.leadingAnchor.constraint(greaterThanOrEqualTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16),
      card.widthAnchor.constraint(lessThanOrEqualToConstant: 460),
      card.bottomAnchor.constraint(lessThanOrEqualTo: view.keyboardLayoutGuide.topAnchor, constant: -12),
      resting,
    ])
    self.card = card
    self.notice = notice
    view.layoutIfNeeded()
    // A label that may wrap asks for its full width only when told how much it has.
    let others = row.arrangedSubviews.filter { $0 !== label }.map { $0.frame.width + row.spacing }
    label.preferredMaxLayoutWidth =
      min(460, view.safeAreaLayoutGuide.layoutFrame.width - 32) - 32 - others.reduce(0, +)
    view.layoutIfNeeded()
    card.alpha = 0
    if !still { card.transform = CGAffineTransform(translationX: 0, y: 24).scaledBy(x: 0.96, y: 0.96) }
    UIView.animate(
      withDuration: 0.35, delay: 0, usingSpringWithDamping: 0.85, initialSpringVelocity: 0,
      options: .allowUserInteraction
    ) {
      card.alpha = 1
      card.transform = .identity
    }
    UIAccessibility.post(
      notification: .announcement,
      argument: [notice.title, notice.action].compactMap { $0 }.joined(separator: ". "))
  }

  private var notice: Notice?

  private func leave() {
    guard let card else { return }
    self.card = nil
    notice = nil
    UIView.animate(withDuration: 0.18, delay: 0, options: .curveEaseOut) {
      card.alpha = 0
      if !self.still { card.transform = CGAffineTransform(translationX: 0, y: 12) }
    } completion: { _ in
      card.removeFromSuperview()
      // An idle window would still be asked about the status bar and rotation.
      if self.card == nil { self.window?.isHidden = true }
    }
  }

  private func finish(_ notice: Notice, run: Bool) {
    // The editor can publish once more before it drops the message.
    hidden = shown
    shown = ""
    leave()
    onEvent?(notice.id, run)
  }

  @objc private func swiped() {
    if let notice { finish(notice, run: false) }
  }
}
