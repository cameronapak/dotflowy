import ExpoModulesCore
import PDFKit
import WebKit

private struct Row: Record, Equatable {
  @Field var header: String?
  @Field var footer: String?
  @Field var note: Bool = false
  @Field var radio: Bool = false
  @Field var primary: Bool = false
  @Field var accessory: Bool = false
  @Field var group: String?
  @Field var prose: Bool = false
  @Field var compact: Bool = false
  @Field var thumbnail: String?
  @Field var value: String?
  @Field var revision: Int = 0
  @Field var scope: Bool = false
  @Field var copyable: Bool = false
  @Field var slider: Bool = false
  @Field var stepperMax: Int?
  @Field var placeholder: String = ""
  @Field var autofocus: Bool = false
  @Field var day: String = ""
  @Field var marked: Bool = false
  @Field var label: String = ""
  @Field var symbol: String?
  @Field var detail: String = ""
  @Field var checked: Bool?
  @Field var disabled: Bool = false
  @Field var destructive: Bool = false
  @Field var disclosure: Bool = false
  @Field var choices: [String] = []
  @Field var selected: Int = -1
  @Field var offset: Int = -1
  static func == (lhs: Row, rhs: Row) -> Bool {
    lhs.header == rhs.header && lhs.footer == rhs.footer && lhs.note == rhs.note
      && lhs.radio == rhs.radio && lhs.primary == rhs.primary && lhs.accessory == rhs.accessory
      && lhs.group == rhs.group && lhs.prose == rhs.prose && lhs.compact == rhs.compact
      && lhs.thumbnail == rhs.thumbnail && lhs.scope == rhs.scope && lhs.copyable == rhs.copyable
      && lhs.slider == rhs.slider && lhs.stepperMax == rhs.stepperMax
      && lhs.value == rhs.value && lhs.revision == rhs.revision && lhs.placeholder == rhs.placeholder
      && lhs.autofocus == rhs.autofocus
      && lhs.day == rhs.day && lhs.marked == rhs.marked
      && lhs.symbol == rhs.symbol && lhs.label == rhs.label && lhs.detail == rhs.detail && lhs.checked == rhs.checked
      && lhs.disabled == rhs.disabled && lhs.destructive == rhs.destructive
      && lhs.disclosure == rhs.disclosure && lhs.choices == rhs.choices
      && lhs.selected == rhs.selected && lhs.offset == rhs.offset
  }
}

private struct Section {
  var header: String?
  var indexes: [Int] = []
  var footer: String?

  // Never renumber the bridge's actions, including after removing fields and trailing buttons.
  static func grouped(_ rows: [Row]) -> [Section] {
    var result: [Section] = []
    var section = Section()
    func finish() {
      if !section.indexes.isEmpty || section.header != nil || section.footer != nil {
        result.append(section)
      }
      section = Section()
    }
    for (index, row) in rows.enumerated() {
      if !row.day.isEmpty && row.disabled { continue }
      if (row.value != nil && row.stepperMax == nil) || row.scope || row.accessory || row.group == "tokens" { continue }
      if let header = row.header {
        finish()
        section.header = header
      }
      if row.note {
        let text = [row.label, row.detail].filter { !$0.isEmpty }.joined(separator: "\n")
        section.footer = text
        finish()
      } else {
        section.indexes.append(index)
      }
      if let footer = row.footer {
        section.footer = footer
        finish()
      }
    }
    finish()
    return result
  }
}

// Keep the live document, its undo stack and its socket. Only the WKWebView
// changes parent; Fabric continues to own its original React Native wrapper.
private final class Panel: UIViewController, UIAdaptivePresentationControllerDelegate,
  UINavigationControllerDelegate, UITextViewDelegate {
  weak var original: UIView?
  weak var web: WKWebView?
  var previous: UIView?
  var originalIndex = 0
  var originallyHidden = false
  var onClose: (() -> Void)?
  var onSelect: ((Int) -> Void)?
  var onEdit: ((Int, String) -> Void)?
  private let fields = UIStackView()
  private let fieldScroll = UIScrollView()
  private let reflectionPlaceholder = UILabel()
  private var outgoingDraft: UIView?
  private let keyboardTools = UIStackView()
  private var sliders: [(UISlider, UILabel)] = []
  private var fieldKeys: [String] = []
  private var fieldRevisions: [Int: Int] = [:]
  private var grid: UIStackView?
  private var list: UITableView?
  private var centerDay: IndexPath?
  private var sections: [Section] = []
  private var rows: [Row] = []
  private let slideTap = UITapGestureRecognizer()
  private var needsFocus = false
  // Quick Add's field lives in the page and mounts only after this sheet is
  // up. When Quick Add replaces a sheet already on screen, focus waits for it.
  var waitingForEditor = false
  var token = ""
  var preview: PDFView?

  override func viewDidLoad() {
    super.viewDidLoad()
    fields.axis = .vertical
    fields.spacing = 10
    fieldScroll.contentInsetAdjustmentBehavior = .never
    fieldScroll.addSubview(fields)
    view.addSubview(fieldScroll)
    keyboardTools.distribution = .equalSpacing
    view.addSubview(keyboardTools)
    keyboardTools.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      keyboardTools.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16),
      keyboardTools.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -16),
      keyboardTools.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
      keyboardTools.heightAnchor.constraint(equalToConstant: 48),
    ])
    slideTap.addTarget(self, action: #selector(toggleControls))
    slideTap.cancelsTouchesInView = false
    slideTap.delegate = self
    view.addGestureRecognizer(slideTap)
    if #available(iOS 17.0, *) {
      registerForTraitChanges([UITraitPreferredContentSizeCategory.self, UITraitVerticalSizeClass.self]) {
        (panel: Panel, _: UITraitCollection) in
        if panel.rows.first?.day.isEmpty == false {
          panel.displayRows(panel.rows, changed: true)
        } else if panel.rows.contains(where: { !$0.choices.isEmpty }) {
          panel.list?.reloadData()
        }
      }
    }
  }

  @objc private func toggleControls() {
    guard let nav else { return }
    nav.setNavigationBarHidden(!nav.isNavigationBarHidden, animated: true)
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    var rect = view.bounds.inset(by: view.safeAreaInsets)
    let keyboard = view.keyboardLayoutGuide.layoutFrame
    if keyboard.minY > rect.minY { rect.size.height = min(rect.height, keyboard.minY - rect.minY) }
    keyboardTools.isHidden = keyboardTools.arrangedSubviews.isEmpty
    if !keyboardTools.isHidden {
      rect.size.height = max(0, rect.height - 48)
      view.bringSubviewToFront(keyboardTools)
    }
    let width = max(0, rect.width - 32)
    let size = fields.systemLayoutSizeFitting(
      CGSize(width: width, height: 0), withHorizontalFittingPriority: .required,
      verticalFittingPriority: .fittingSizeLevel)
    // Let the glass shadow fall across the list until the fields need scrolling.
    let gutter: CGFloat = fields.arrangedSubviews.first is UISearchTextField ? 16 : 0
    let padding: CGFloat = max(10, gutter)
    let contentHeight = ceil(size.height) + 2 * padding
    let height = fields.arrangedSubviews.isEmpty ? 0 : min(rect.height, contentHeight)
    fieldScroll.clipsToBounds = height < contentHeight
    if height > 0 { view.bringSubviewToFront(fieldScroll) }
    fieldScroll.frame = CGRect(
      x: rect.minX + 16 - gutter, y: rect.minY, width: width + 2 * gutter, height: height)
    fields.frame = CGRect(x: gutter, y: padding, width: width, height: ceil(size.height))
    fieldScroll.contentSize = CGSize(width: fieldScroll.bounds.width, height: contentHeight)
    if height > 0, let active = fields.arrangedSubviews.first(where: { $0.isFirstResponder }) {
      fieldScroll.scrollRectToVisible(fields.convert(active.frame, to: fieldScroll), animated: false)
    }
    rect.origin.y += height
    rect.size.height = max(0, rect.height - height)
    // Only visible web content belongs at sheet size. Resizing a hidden
    // outline clamps deep scroll positions even when Browse is cancelled.
    // The destination list also keeps the composer's previous viewport.
    if let web, !web.isHidden, title != "Capture destination" { web.frame = rect }
    grid?.frame = CGRect(
      x: rect.minX + 10, y: rect.minY, width: rect.width - 20, height: min(rect.height, 370))
    if let list {
      // Lists without fixed fields can scroll behind the bar, keeping the
      // same visible row as the sheet's safe area settles during presentation.
      let top = title == "Commands" ? rect.minY - view.bounds.minY : rows.first?.day.isEmpty == false ? 10 : 0
      // In Find, measure the space for results above the keyboard only.
      let bottom = title == "Find" ? 0 : max(0, view.bounds.maxY - rect.maxY)
      let delta = top - list.contentInset.top
      list.frame = CGRect(
        x: rect.minX, y: rect.minY - top, width: rect.width, height: rect.height + bottom + top)
      if delta != 0 {
        let offset = list.contentOffset.y - delta
        list.contentInset.top = top
        list.verticalScrollIndicatorInsets.top = top
        list.contentOffset.y = offset
      }
      list.contentInset.bottom = bottom
      list.verticalScrollIndicatorInsets.bottom = bottom
      if let offset = restoreOffset, list.bounds.height > 0, view.window != nil {
        restoreOffset = nil
        list.layoutIfNeeded()
        let end = list.contentSize.height + bottom - list.bounds.height
        list.contentOffset.y = max(-list.contentInset.top, min(offset, end))
      }
      // Wait for the final safe area and real row heights before centering.
      if let day = centerDay, list.bounds.height > 0, view.window != nil {
        centerDay = nil
        list.layoutIfNeeded()
        list.scrollToRow(at: day, at: .middle, animated: false)
        // The first pass materializes self-sizing cells around the requested day.
        list.layoutIfNeeded()
        list.scrollToRow(at: day, at: .middle, animated: false)
      }
    }
    preview?.frame = rect
  }

  override func viewIsAppearing(_ animated: Bool) {
    super.viewIsAppearing(animated)
    focusField()
  }

  func focusField() {
    guard needsFocus, !waitingForEditor, view.window != nil, web != nil else { return }
    needsFocus = false
    // Don't let the keyboard animate a new field from its initial zero frame.
    UIView.performWithoutAnimation { view.layoutIfNeeded() }
    if rows.isEmpty {
      // A regular-width page sheet leaves no first responder, so a caret
      // placed in the page would not raise the keyboard.
      web?.becomeFirstResponder()
      onSelect?(-1000)
      return
    }
    for field in fields.arrangedSubviews where field is UITextField || field is UITextView {
      guard rows[field.tag].autofocus || title == "Focus session" || title == "Edit alt text" else { continue }
      field.becomeFirstResponder()
      break
    }
  }

  func textViewDidChange(_ textView: UITextView) {
    reflectionPlaceholder.isHidden = !textView.text.isEmpty
    onEdit?(textView.tag, textView.text)
  }

  private func updateFields(_ items: [Row]) {
    let inputs = items.enumerated().filter { $0.element.value != nil && $0.element.stepperMax == nil }
    let scopes = items.indices.filter { items[$0].scope }
    let tokens = items.indices.filter { items[$0].group == "tokens" }
    let keys = [title ?? ""] +
      inputs.map { "\($0.offset):\($0.element.slider ? "slider" : $0.element.label)" }
      + scopes.map { "scope:\($0)" }
    if keys != fieldKeys {
      needsFocus = true
      fieldKeys = keys
      fieldRevisions.removeAll()
      sliders.removeAll()
      fields.arrangedSubviews.forEach { $0.removeFromSuperview() }
      fieldScroll.contentOffset = .zero
      let search = title == "Find" || title == "Capture destination"
        || title?.hasPrefix("Move") == true || title?.hasPrefix("Mirror") == true
      for (index, row) in inputs {
        if row.slider {
          let caption = UILabel()
          caption.font = .preferredFont(forTextStyle: .body)
          caption.adjustsFontForContentSizeCategory = true
          caption.numberOfLines = 0
          fields.addArrangedSubview(caption)
          let slider = UISlider()
          sliders.append((slider, caption))
          slider.tag = index
          let percent = title == "Resize image"
          slider.minimumValue = percent ? 10 : 0
          slider.maximumValue = percent ? 100 : 1
          slider.addAction(
            UIAction { [weak self, weak slider, weak caption] _ in
              guard let slider, let caption else { return }
              let step: Float = percent ? 5 : 0.01
              slider.value = (slider.value / step).rounded() * step
              self?.updateCaption(slider, caption)
              self?.onEdit?(index, String(slider.value))
            }, for: .valueChanged)
          fields.addArrangedSubview(slider)
          continue
        }
        if title == "How did it go?" {
          let editor = UITextView()
          editor.tag = index
          editor.delegate = self
          editor.accessibilityLabel = row.label
          editor.font = .preferredFont(forTextStyle: .body)
          editor.adjustsFontForContentSizeCategory = true
          editor.backgroundColor = .secondarySystemGroupedBackground
          editor.layer.cornerRadius = 14
          editor.layer.cornerCurve = .continuous
          editor.textContainerInset = UIEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
          editor.textContainer.lineFragmentPadding = 0
          editor.heightAnchor.constraint(equalToConstant: 120).isActive = true
          reflectionPlaceholder.font = editor.font
          reflectionPlaceholder.adjustsFontForContentSizeCategory = true
          reflectionPlaceholder.textColor = .secondaryLabel
          reflectionPlaceholder.numberOfLines = 0
          reflectionPlaceholder.isAccessibilityElement = false
          reflectionPlaceholder.translatesAutoresizingMaskIntoConstraints = false
          editor.addSubview(reflectionPlaceholder)
          let frame = editor.frameLayoutGuide
          NSLayoutConstraint.activate([
            reflectionPlaceholder.topAnchor.constraint(equalTo: frame.topAnchor, constant: 12),
            reflectionPlaceholder.leadingAnchor.constraint(equalTo: frame.leadingAnchor, constant: 12),
            reflectionPlaceholder.trailingAnchor.constraint(equalTo: frame.trailingAnchor, constant: -12),
          ])
          fields.addArrangedSubview(editor)
          continue
        }
        let field: UITextField = search ? UISearchTextField() : UITextField()
        field.tag = index
        if !search { field.borderStyle = .roundedRect }
        field.font = .preferredFont(forTextStyle: .body)
        field.adjustsFontForContentSizeCategory = true
        field.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        field.backgroundColor = .secondarySystemGroupedBackground
        if row.prose && !search {
          field.layer.cornerRadius = 14
          field.layer.cornerCurve = .continuous
          field.clipsToBounds = true
        }
        field.textColor = .label
        field.accessibilityLabel = row.label
        field.returnKeyType = search ? .search : .done
        field.clearButtonMode = .whileEditing
        field.autocorrectionType = row.prose ? .yes : .no
        field.autocapitalizationType = row.prose ? .sentences : .none
        field.addAction(
          UIAction { [weak self, weak field] _ in
            self?.onEdit?(index, field?.text ?? "")
          }, for: .editingChanged)
        if title == "Focus session" {
          field.keyboardType = .numberPad
          let bar = UIToolbar()
          bar.items = [
            UIBarButtonItem.flexibleSpace(),
            UIBarButtonItem(systemItem: .done, primaryAction: UIAction { [weak field] _ in
              field?.resignFirstResponder()
            }),
          ]
          bar.sizeToFit()
          field.inputAccessoryView = bar
          field.addAction(UIAction { [weak field] _ in field?.selectAll(nil) }, for: .editingDidBegin)
          let label = UILabel()
          label.text = "  " + row.label + "  "
          label.font = .preferredFont(forTextStyle: .subheadline)
          label.adjustsFontForContentSizeCategory = true
          label.sizeToFit()
          field.leftView = label
          field.leftViewMode = .always
          field.textAlignment = .right
        }
        field.addAction(
          UIAction { [weak self] _ in
            guard self?.fieldKeys == keys else { return }
            self?.onSelect?(index)
          },
          for: .editingDidEndOnExit)
        fields.addArrangedSubview(field)
      }
      if !scopes.isEmpty {
        let tabs = UISegmentedControl(items: scopes.map { items[$0].label })
        tabs.addAction(
          UIAction { [weak self, weak tabs] _ in
            guard let i = tabs?.selectedSegmentIndex, scopes.indices.contains(i) else { return }
            self?.onSelect?(scopes[i])
          }, for: .valueChanged)
        fields.addArrangedSubview(tabs)
      }
      if view.window != nil { DispatchQueue.main.async { [weak self] in self?.focusField() } }
    }
    for case let strip as UIScrollView in fields.arrangedSubviews where !(strip is UITextView) {
      strip.removeFromSuperview()
    }
    if !tokens.isEmpty {
      let strip = UIScrollView()
      strip.heightAnchor.constraint(equalToConstant: 44).isActive = true
      var x: CGFloat = 0
      for index in tokens {
        let label = items[index].label.replacingOccurrences(of: " ×", with: "")
        var config = UIButton.Configuration.tinted()
        config.cornerStyle = .capsule
        config.title = label
        config.image = UIImage(systemName: "xmark")
        config.imagePlacement = .trailing
        config.imagePadding = 8
        let button = UIButton(configuration: config, primaryAction: UIAction { [weak self] _ in
          self?.onSelect?(index)
        })
        button.accessibilityLabel = "Remove filter: " + label
        button.frame = CGRect(x: x, y: 0, width: button.intrinsicContentSize.width, height: 44)
        strip.addSubview(button)
        x = button.frame.maxX + 8
      }
      strip.contentSize = CGSize(width: x, height: 44)
      fields.addArrangedSubview(strip)
    }
    for case let tabs as UISegmentedControl in fields.arrangedSubviews {
      tabs.selectedSegmentIndex = scopes.firstIndex(where: { items[$0].checked == true }) ?? -1
      for (i, index) in scopes.enumerated() {
        let row = items[index]
        tabs.setTitle(
          row.detail.isEmpty ? row.label : "\(row.label) \(row.detail)", forSegmentAt: i)
      }
    }
    for (slider, caption) in sliders {
      slider.isEnabled = !items[slider.tag].disabled
      if !slider.isTracking { slider.value = Float(items[slider.tag].value ?? "") ?? 0 }
      updateCaption(slider, caption)
    }
    for case let editor as UITextView in fields.arrangedSubviews {
      let row = items[editor.tag]
      editor.isEditable = !row.disabled
      if !editor.isFirstResponder { editor.text = row.value }
      reflectionPlaceholder.text = row.placeholder.isEmpty ? row.label : row.placeholder
      reflectionPlaceholder.isHidden = !editor.text.isEmpty
    }
    for case let field as UITextField in fields.arrangedSubviews {
      let row = items[field.tag]
      field.isEnabled = !row.disabled
      field.attributedPlaceholder = NSAttributedString(
        string: row.placeholder.isEmpty ? row.label : row.placeholder,
        attributes: [.foregroundColor: UIColor.secondaryLabel])
      let previous = fieldRevisions[field.tag]
      if !field.isFirstResponder || (previous != nil && previous != row.revision) {
        field.text = row.value
      }
      fieldRevisions[field.tag] = row.revision
    }
  }

  private func updateCaption(_ slider: UISlider, _ caption: UILabel) {
    let label = rows[slider.tag].label.components(separatedBy: " · ")[0]
    let value = Int((slider.value / slider.maximumValue * 100).rounded())
    slider.accessibilityLabel = label
    slider.accessibilityValue = "\(value)%"
    caption.text = "\(label) · \(value)%"
  }

  // The editor supplies the exact account week order, adjacent days and dots.
  private func month(_ items: [Row]) {
    let currentMonth = items[items.count / 2].day.prefix(7)
    let stack = UIStackView()
    stack.axis = .vertical
    stack.distribution = .fillEqually
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "yyyy-MM-dd"
    for start in stride(from: -7, to: items.count, by: 7) {
      let line = UIStackView()
      line.distribution = .fillEqually
      for i in max(0, start)..<min(items.count, max(0, start) + 7) {
        let day = items[i]
        if start < 0 {
          let label = UILabel()
          label.textAlignment = .center
          label.textColor = .secondaryLabel
          label.font = .preferredFont(forTextStyle: .caption1)
          if let date = formatter.date(from: day.day) {
            label.text =
              Calendar.current.shortWeekdaySymbols[
                Calendar.current.component(.weekday, from: date) - 1]
          }
          line.addArrangedSubview(label)
        } else {
          var config = day.checked == true ? UIButton.Configuration.filled() : .plain()
          if day.checked == true {
            config.baseBackgroundColor = UIColor(red: 0, green: 100/255, blue: 210/255, alpha: 1)
            config.baseForegroundColor = .white
          } else {
            config.baseForegroundColor = day.day.prefix(7) == currentMonth ? .label : .secondaryLabel
          }
          config.cornerStyle = .capsule
          config.title = String(Int(day.day.suffix(2)) ?? 0)
          config.contentInsets = .zero
          if day.marked {
            config.subtitle = "•"
            config.titleAlignment = .center
          }
          let button = UIButton(
            configuration: config, primaryAction: UIAction { [weak self] _ in self?.onSelect?(i) })
          button.isEnabled = !day.disabled
          button.accessibilityLabel = day.label + (day.marked ? ", has notes" : "")
          if day.checked == true { button.accessibilityTraits.insert(.selected) }
          line.addArrangedSubview(button)
        }
      }
      stack.addArrangedSubview(line)
    }
    grid = stack
    view.addSubview(stack)
  }

  private var fullScreen = false
  private var shortHeight: CGFloat?

  private func configurePresentation(_ nav: UINavigationController) {
    if nav.presentingViewController == nil {
      nav.modalPresentationStyle = fullScreen ? .fullScreen : .pageSheet
    }
    nav.isModalInPresentation = true
    nav.presentationController?.delegate = self
    guard !fullScreen, let sheet = nav.sheetPresentationController else { return }
    sheet.prefersGrabberVisible = true
    if let shortHeight {
      let id = UISheetPresentationController.Detent.Identifier("task")
      sheet.detents = [.custom(identifier: id) { min(shortHeight, $0.maximumDetentValue) }, .large()]
      sheet.selectedDetentIdentifier = id
    } else {
      sheet.detents = [.large()]
      sheet.selectedDetentIdentifier = .large
    }
  }

  // MARK: Pages

  /// A page this one opened from, kept so iOS can slide back to it.
  private struct Visit {
    let title: String
    let rows: [Row]
    let tools: [Row]
    let canClose: Bool
    let back: Bool
    let offset: CGFloat
    let web: UIView?
  }
  private enum Turn { case push, pop }
  /// Outlives this controller's place in the stack, which changes as pages slide.
  weak var nav: UINavigationController?
  private var behind: [Visit] = []
  /// The page's name. A confirmation can cover the page under another title.
  private var page = ""
  private var tools: [Row] = []
  private var canClose = false
  private var back = false
  private var restoreOffset: CGFloat?

  private func turn(to title: String, back: Bool, from old: Visit) -> Turn? {
    if page.isEmpty { page = old.title }
    guard title != page else { return nil }
    if let index = behind.lastIndex(where: { $0.title == title }) {
      restoreOffset = behind[index].offset
      behind.removeSubrange(index...)
      page = title
      return .pop
    }
    if back {
      behind.append(old)
      page = title
      return .push
    }
    if behind.isEmpty { page = title }
    return nil
  }

  private func visit() -> Visit {
    let picture = web.flatMap { $0.isHidden ? nil : $0.snapshotView(afterScreenUpdates: false) }
    picture?.frame = web?.frame ?? .zero
    return Visit(
      title: title ?? "", rows: rows, tools: tools, canClose: canClose, back: back,
      offset: list?.contentOffset.y ?? 0, web: picture)
  }

  // Only one controller can hold the live document, so the page sliding out, or
  // waiting underneath, is a second list with the same rows.
  private func still(_ visit: Visit) -> Panel {
    let copy = Panel()
    copy.view.frame = view.frame
    copy.show(visit.title, visit.rows, visit.canClose, visit.tools, visit.back)
    copy.restoreOffset = visit.offset
    if let web = visit.web { copy.view.addSubview(web) }
    return copy
  }

  private func slide(_ turn: Turn, from old: Visit) {
    // A tap can arrive while a page is still moving. It then changes in place.
    guard let nav, view.window != nil, nav.topViewController === self, nav.transitionCoordinator == nil
    else { return settle() }
    let other = still(old)
    switch turn {
    case .push:
      nav.setViewControllers([other], animated: false)
      nav.pushViewController(self, animated: true)
    case .pop:
      nav.setViewControllers([self, other], animated: false)
      nav.popViewController(animated: true)
    }
  }

  /// Leaves this page on top, with the one before it underneath for a swipe.
  private func settle() {
    guard let nav, web != nil, nav.transitionCoordinator == nil else { return }
    let count = behind.isEmpty ? 1 : 2
    guard nav.topViewController !== self || nav.viewControllers.count != count else { return }
    nav.setViewControllers((behind.last.map { [still($0)] } ?? []) + [self], animated: false)
  }

  func navigationController(
    _ nav: UINavigationController, willShow viewController: UIViewController, animated: Bool
  ) {
    guard let swipe = nav.transitionCoordinator, swipe.initiallyInteractive else { return }
    swipe.animate(alongsideTransition: nil) { [weak self] context in
      guard let self, !context.isCancelled, let previous = self.behind.last else { return }
      let close = self.onClose
      // WebKit sleeps outside a window. Put the live page back before asking the
      // editor to go back, and show what the swipe revealed until it answers.
      self.show(previous.title, previous.rows, previous.canClose, previous.tools, previous.back)
      DispatchQueue.main.async {
        self.settle()
        close?()
      }
    }
  }

  func navigationController(
    _ nav: UINavigationController, didShow viewController: UIViewController, animated: Bool
  ) {
    if viewController === self { DispatchQueue.main.async { self.settle() } }
  }

  // A sheet cannot change to full screen in place. Keep the same controller and
  // web document when an outline action opens slides, or returns to a sheet.
  private func updatePresentation() {
    guard let nav else { return }
    if let host = nav.presentingViewController, (nav.modalPresentationStyle == .fullScreen) != fullScreen {
      nav.dismiss(animated: false) { [weak self] in
        guard let self, self.web != nil else { return }
        self.configurePresentation(nav)
        host.present(nav, animated: false)
      }
    } else {
      configurePresentation(nav)
    }
  }

  func show(_ title: String, _ items: [Row], _ canClose: Bool, _ tools: [Row], _ back: Bool) {
    let old = self.title == nil || self.title == title ? nil : visit()
    let turn = old.flatMap { self.turn(to: title, back: back, from: $0) }
    draw(title, items, canClose, tools, back)
    self.canClose = canClose
    self.tools = tools
    self.back = back
    if let turn, let old { slide(turn, from: old) }
  }

  private func draw(_ title: String, _ items: [Row], _ canClose: Bool, _ tools: [Row], _ back: Bool) {
    let changed = title != self.title
    if changed || !items.isEmpty {
      preview?.removeFromSuperview()
      preview = nil
    }
    let slides = items.isEmpty && (title == "Slides" || title.hasPrefix("Slide "))
    slideTap.isEnabled = slides
    if !slides { nav?.setNavigationBarHidden(false, animated: false) }
    let imageEditor = title == "Resize image" || title == "Edit alt text"
    let immersive = slides || (title == "Image viewer" && items.isEmpty) || imageEditor
      || (fullScreen && (back || title == "Presentation settings"))
    let height: CGFloat?
    switch title {
    // Opening at a short detent would lift the sheet again when focus arrives.
    case "Quick add": height = nil
    case "Browse", "Breadcrumbs":
      height = traitCollection.preferredContentSizeCategory.isAccessibilityCategory ? nil : min(590, 160 + CGFloat(items.count) * 72)
    case "Attach file", "Rename file", "How did it go?": height = 230
    case "Focus sound", "Add link", "Edit link", "Commands": height = 390
    default:
      if items.first?.day.isEmpty == false && !traitCollection.preferredContentSizeCategory.isAccessibilityCategory {
        height = 446
      } else { height = items.first?.compact == true ? 300 : nil }
    }
    if self.title == nil || fullScreen != immersive || shortHeight != height {
      fullScreen = immersive
      shortHeight = height
      updatePresentation()
    }
    self.title = title
    navigationItem.title = title == "Image viewer" ? tools.first?.detail ?? "" : title
    let close = UIAction { [weak self] _ in
      if title != "Capture destination" { self?.fields.endEditing(true) }
      self?.preserveDraft()
      self?.onClose?()
    }
    navigationItem.leftBarButtonItem =
      !canClose
      ? nil
      : back
        ? UIBarButtonItem(image: UIImage(systemName: "chevron.left"), primaryAction: close)
        : UIBarButtonItem(systemItem: .close, primaryAction: close)
    navigationItem.leftBarButtonItem?.accessibilityLabel = back ? "Back" : "Close"
    if title == "Quick add" && canClose {
      navigationItem.leftBarButtonItem = UIBarButtonItem(image: UIImage(systemName: "chevron.down"), primaryAction: close)
      navigationItem.leftBarButtonItem?.accessibilityLabel = "Dismiss Quick Add"
    }
    navigationItem.titleView = nil
    keyboardTools.arrangedSubviews.forEach { $0.removeFromSuperview() }
    var primary: [UIBarButtonItem] = []
    var trailing: [UIBarButtonItem] = []
    var menu: [UIAction] = []
    for (index, tool) in tools.enumerated() {
      let action = UIAction { [weak self] _ in
        if tool.label == "Done" { self?.preserveDraft() }
        self?.onSelect?(-2 - index)
      }
      if tool.group == "menu" {
        action.title = tool.label
        if tool.destructive { action.attributes.insert(.destructive) }
        if tool.disabled { action.attributes.insert(.disabled) }
        menu.append(action)
        continue
      }
      if title == "Quick add" && tool.label.hasPrefix("Capture into") {
        var config = UIButton.Configuration.plain()
        config.title = tool.label.replacingOccurrences(of: "Capture into ", with: "")
        config.titleLineBreakMode = .byTruncatingTail
        config.image = UIImage(systemName: "chevron.down", withConfiguration: UIImage.SymbolConfiguration(scale: .small))
        config.imagePlacement = .trailing
        config.imagePadding = 5
        config.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 4, bottom: 8, trailing: 4)
        config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
          var result = attributes
          result.font = UIFontMetrics(forTextStyle: .headline).scaledFont(
            for: .systemFont(ofSize: 17, weight: .semibold), maximumPointSize: 26)
          return result
        }
        let target = UIButton(configuration: config, primaryAction: action)
        target.maximumContentSizeCategory = .accessibilityMedium
        target.showsLargeContentViewer = true
        target.largeContentTitle = config.title
        target.addInteraction(UILargeContentViewerInteraction())
        target.accessibilityLabel = tool.label
        target.isEnabled = !tool.disabled
        navigationItem.titleView = target
        continue
      }
      let icons = [
        "Previous month": "chevron.left", "Next month": "chevron.right", "Settings": "gearshape",
        "Previous": "chevron.left", "Next": "chevron.right", "Save and add another": "plus",
        "Save & add another": "plus", "Save name": "checkmark",
        "Done": "checkmark", "Download": "square.and.arrow.up", "Attach file": "paperclip",
        "Share": "square.and.arrow.up", "More": "ellipsis",
        "Show in outline": "list.bullet.indent", "Filters": "line.3.horizontal.decrease",
        "Open passage": "arrow.up.right.square",
      ]
      if tool.group == "keyboard" {
        let button = UIButton(type: .system, primaryAction: action)
        button.accessibilityLabel = tool.label
        if tool.label == "Attach file" {
          button.setImage(UIImage(systemName: "paperclip", withConfiguration: UIImage.SymbolConfiguration(pointSize: 21)), for: .normal)
          button.widthAnchor.constraint(equalToConstant: 44).isActive = true
        } else {
          button.titleLabel?.font = UIFontMetrics(forTextStyle: .body).scaledFont(
            for: .systemFont(ofSize: 17), maximumPointSize: 23)
          button.setTitle(tool.label, for: .normal)
          button.setTitleColor(.secondaryLabel, for: .disabled)
        }
        button.isEnabled = !tool.disabled
        keyboardTools.addArrangedSubview(button)
        continue
      }
      let button =
        icons[tool.label].map {
          UIBarButtonItem(image: UIImage(systemName: $0), primaryAction: action)
        }
        ?? UIBarButtonItem(title: tool.label, primaryAction: action)
      button.accessibilityLabel = tool.label
      button.isEnabled = !tool.disabled
      if tool.destructive { button.tintColor = .systemRed }
      if tool.group == "leading" {
        navigationItem.leftBarButtonItem = button
      } else if tool.primary || tool.label == "Done" {
        if tool.disabled { button.tintColor = .tertiaryLabel }
        else if #available(iOS 26, *) { button.style = .prominent } else { button.style = .done }
        primary.append(button)
      } else {
        trailing.insert(button, at: 0)
      }
    }
    if !menu.isEmpty {
      let more = UIBarButtonItem(image: UIImage(systemName: "ellipsis"), menu: UIMenu(children: menu))
      more.accessibilityLabel = "More"
      trailing.insert(more, at: 0)
    }
    navigationItem.rightBarButtonItems = primary + trailing
    view.setNeedsLayout()
    if !changed && rows == items { return }
    web?.isHidden = !items.isEmpty && !imageEditor
    view.backgroundColor = items.isEmpty || imageEditor ? .systemBackground : .systemGroupedBackground
    if title == "Quick add" {
      // Match the editor's base canvas even when UIKit elevates dark sheets.
      view.backgroundColor = UIColor { $0.userInterfaceStyle == .dark ? .black : .white }
    }
    if changed && title == "Quick add" && view.window != nil {
      // The outgoing search field still owns the keyboard during this swap.
      UIView.performWithoutAnimation {
        displayRows(items, changed: true)
        view.layoutIfNeeded()
      }
    } else {
      displayRows(items, changed: changed)
    }
  }

  private func displayRows(_ items: [Row], changed: Bool) {
    grid?.removeFromSuperview()
    grid = nil
    let calendar = items.first?.day.isEmpty == false
      && !traitCollection.preferredContentSizeCategory.isAccessibilityCategory
      && traitCollection.verticalSizeClass != .compact
    let next = calendar ? [] : Section.grouped(items)
    if next.isEmpty {
      list?.dataSource = nil
      list?.removeFromSuperview()
      list = nil
      if calendar { month(items) }
    } else {
      if list == nil {
        let table = UITableView(frame: .zero, style: .insetGrouped)
        table.dataSource = self
        table.delegate = self
        table.contentInsetAdjustmentBehavior = .never
        table.keyboardDismissMode = .onDrag
        view.addSubview(table)
        list = table
      }
    }
    // Resigning the search field can synchronously lay out visible cells. Publish
    // the new index map and rows together before changing the keyboard.
    let revealMatch = title == "Find" && traitCollection.preferredContentSizeCategory.isAccessibilityCategory
      && items.first?.value?.isEmpty == false && next.first?.indexes.isEmpty == false
      && (rows.first?.value != items.first?.value || next.first?.header != sections.first?.header)
    rows = items
    sections = next
    list?.reloadData()
    if changed, let list { list.contentOffset = CGPoint(x: 0, y: -list.contentInset.top) }
    // At large text sizes the first section heading can fill the space above the keyboard.
    if revealMatch, let list, list.window != nil {
      list.layoutIfNeeded()
      let first = list.rectForRow(at: IndexPath(row: 0, section: 0))
      if first.minY + UIFont.preferredFont(forTextStyle: .body).lineHeight > list.bounds.height {
        list.setContentOffset(CGPoint(x: 0, y: first.minY), animated: false)
      }
    }
    centerDay = nil
    if changed, let selected = next.first?.indexes.firstIndex(where: {
      !items[$0].day.isEmpty && items[$0].checked == true
    }) {
      centerDay = IndexPath(row: selected, section: 0)
      view.setNeedsLayout()
    }
    let underlap = title == "Commands" || items.first?.day.isEmpty == false
    list?.automaticallyAdjustsScrollIndicatorInsets = !underlap
    setContentScrollView(underlap ? list : nil, for: .top)
    updateFields(items)
  }

  func presentationControllerDidAttemptToDismiss(_ presentationController: UIPresentationController)
  {
    // The shared dialog decides whether it is safe to close (e.g. importing).
    if title != "Capture destination" { fields.endEditing(true) }
    preserveDraft()
    onClose?()
  }

  // WebKit may repaint the outline before the dismissal reaches UIKit.
  private func preserveDraft() {
    guard title == "Quick add", let web, let copy = web.snapshotView(afterScreenUpdates: false) else { return }
    outgoingDraft?.removeFromSuperview()
    outgoingDraft = copy
    copy.frame = web.frame
    copy.isUserInteractionEnabled = false
    view.insertSubview(copy, belowSubview: keyboardTools)
    // Pending uploads or a cancelled confirmation can keep the editor open.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self, weak copy] in
      guard let self, self.web != nil, self.outgoingDraft === copy else { return }
      copy?.removeFromSuperview()
      self.outgoingDraft = nil
    }
  }

  func restore() {
    guard let web, web.superview === view else { return }
    // Resign in the sheet's window, only after the editor accepts closing.
    if title == "Quick add" { web.endEditing(true) }
    self.web = nil
    onSelect = nil
    onEdit = nil
    onClose = nil
    if title != "Quick add", !web.isHidden, preview == nil, let outgoing = web.snapshotView(afterScreenUpdates: false) {
      outgoing.frame = web.frame
      view.addSubview(outgoing)
    }
    web.isHidden = originallyHidden
    guard let original else { web.removeFromSuperview(); return }
    original.insertSubview(web, at: min(originalIndex, original.subviews.count))
    web.frame = original.bounds
    original.setNeedsLayout()
    if title == "Quick add", let previous {
      // Wait for WebKit's next paint at the restored size, not the end of
      // dismissal. Only request one point; the image itself isn't needed.
      let paint = WKSnapshotConfiguration()
      paint.rect = CGRect(x: 0, y: 0, width: 1, height: 1)
      paint.afterScreenUpdates = true
      web.takeSnapshot(with: paint) { [weak previous] image, _ in
        if image != nil { previous?.removeFromSuperview() }
      }
    }
  }
}

extension Panel: UIGestureRecognizerDelegate {
  func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    gestureRecognizer === slideTap || (back && canClose && title == page && !behind.isEmpty
      && nav?.topViewController === self && nav?.transitionCoordinator == nil)
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    // The web slide still needs its own tap recognizer for links and zoom.
    gestureRecognizer === slideTap
  }
}

extension Panel: UITableViewDataSource, UITableViewDelegate {
  func numberOfSections(in tableView: UITableView) -> Int { sections.count }

  func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
    sections[section].indexes.count
  }

  func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
    sections[section].header
  }

  func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? {
    sections[section].footer
  }

  @objc private func more(_ gesture: UILongPressGestureRecognizer) {
    guard gesture.state == .began, let cell = gesture.view as? UITableViewCell,
      let path = list?.indexPath(for: cell) else { return }
    let index = sections[path.section].indexes[path.row] + 1
    if rows.indices.contains(index), rows[index].accessory, !rows[index].disabled {
      onSelect?(index)
    }
  }

  func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    let cell = UITableViewCell(style: .default, reuseIdentifier: nil)
    var content = cell.defaultContentConfiguration()
    let index = sections[indexPath.section].indexes[indexPath.row]
    let row = rows[index]
    content.text = row.label
    if !row.day.isEmpty {
      content.text = String(row.label.prefix(while: { $0 != "," })) + " " + String(Int(row.day.suffix(2)) ?? 0)
      cell.isAccessibilityElement = true
      cell.accessibilityLabel = row.label + (row.marked ? ", has notes" : "")
      cell.accessibilityTraits.insert(.button)
    }
    if let thumbnail = row.thumbnail, let data = Data(base64Encoded: thumbnail) {
      content.image = UIImage(data: data, scale: 3)
      content.imageProperties.cornerRadius = 6
    }
    content.secondaryText = row.marked ? "Has notes" : (row.detail.isEmpty ? nil : row.detail)
    content.secondaryTextProperties.color = .secondaryLabel
    content.secondaryTextProperties.numberOfLines = 0
    if row.destructive { content.textProperties.color = .systemRed }
    if row.disabled { content.textProperties.color = .secondaryLabel }
    if row.copyable {
      let copy = UIButton(
        type: .system, primaryAction: UIAction { _ in UIPasteboard.general.string = row.label })
      copy.setImage(UIImage(systemName: "doc.on.doc"), for: .normal)
      copy.accessibilityLabel = "Copy text"
      copy.frame.size = CGSize(width: 44, height: 44)
      cell.accessoryView = copy
    }
    let symbols = [
      "Appearance": "paintpalette", "Editor": "pencil.line", "Plugins": "puzzlepiece.extension",
      "Data": "externaldrive", "Choose OPML file…": "doc.badge.plus", "Download ZIP": "archivebox",
      "Manage storage": "internaldrive", "Export OPML": "square.and.arrow.up",
      "Copy as Markdown": "doc.on.doc", "Image": "photo", "Choose files": "folder",
    ]
    if ["Settings", "Data", "Attach file"].contains(title ?? ""), let symbol = symbols[row.label] {
      content.image = UIImage(systemName: symbol)
    }
    if let symbol = row.symbol {
      content.image = UIImage(systemName: symbol)
      content.imageProperties.tintColor = row.destructive ? .systemRed : row.disabled ? .secondaryLabel : .label
      // Symbols differ in width. Keep the labels on one line down the list.
      content.imageProperties.reservedLayoutSize.width = UIFontMetrics(forTextStyle: .body).scaledValue(for: 26)
    }
    if title == "Browse" {
      let places = ["Home": "house", "Today": "sun.max", "Search": "magnifyingglass"]
      let symbol = indexPath.section == 0 ? places[row.label] :
        (sections[indexPath.section].header == "Bookmarks" ? "bookmark" : "clock")
      content.image = symbol.flatMap { UIImage(systemName: $0) }
    }
    content.textProperties.numberOfLines = 0
    cell.contentConfiguration = content
    cell.isUserInteractionEnabled = !row.disabled
    if row.disclosure { cell.accessoryType = .disclosureIndicator }
    if rows.indices.contains(index + 1), rows[index + 1].accessory {
      let accessory = rows[index + 1]
      let button = UIButton(type: .system, primaryAction: UIAction { [weak self] _ in
        self?.onSelect?(index + 1)
      })
      button.setImage(UIImage(systemName: "ellipsis"), for: .normal)
      button.accessibilityLabel = accessory.label
      button.isEnabled = !accessory.disabled
      button.frame.size = CGSize(width: 44, height: 44)
      cell.accessoryView = button
      cell.addGestureRecognizer(UILongPressGestureRecognizer(target: self, action: #selector(more(_:))))
    } else if let maximum = row.stepperMax {
      let stepper = UIStepper()
      stepper.minimumValue = 1
      stepper.maximumValue = Double(maximum)
      stepper.value = Double(row.value ?? "") ?? 1
      stepper.isEnabled = !row.disabled
      stepper.isContinuous = false
      stepper.accessibilityLabel = row.label
      stepper.accessibilityValue = row.detail
      stepper.addAction(UIAction { [weak self, weak stepper] _ in
        guard let stepper else { return }
        self?.onEdit?(index, String(Int(stepper.value)))
      }, for: .valueChanged)
      cell.accessoryView = stepper
      cell.selectionStyle = .none
    } else if row.radio || !row.day.isEmpty {
      cell.accessoryType = row.checked == true ? .checkmark : .none
      if row.checked == true { cell.accessibilityTraits.insert(.selected) }
    } else if let value = row.checked {
      let toggle = UISwitch()
      toggle.isOn = value
      toggle.isEnabled = !row.disabled
      toggle.accessibilityLabel = row.label
      toggle.addAction(
        UIAction { [weak self] _ in self?.onSelect?(index) }, for: .valueChanged)
      if row.disclosure {
        let chevron = UIImageView(image: UIImage(systemName: "chevron.right"))
        chevron.tintColor = .tertiaryLabel
        let stack = UIStackView(arrangedSubviews: [toggle, chevron])
        stack.alignment = .center
        stack.spacing = 10
        stack.frame.size = stack.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
        cell.accessoryView = stack
      } else {
        cell.accessoryView = toggle
      }
    } else if !row.choices.isEmpty {
      let choice = UIButton(type: .system)
      choice.menu = UIMenu(
        children: row.choices.enumerated().map { index, text in
          UIAction(title: text, state: index == row.selected ? .on : .off) { [weak self] _ in
            self?.onSelect?(row.offset + index)
          }
        })
      choice.showsMenuAsPrimaryAction = true
      if row.disclosure {
        choice.setImage(UIImage(systemName: "ellipsis"), for: .normal)
        choice.accessibilityLabel = "Actions for " + row.label
        choice.frame.size = CGSize(width: 44, height: 44)
      } else if traitCollection.preferredContentSizeCategory.isAccessibilityCategory {
        if row.choices.indices.contains(row.selected) {
          content.secondaryText = row.choices[row.selected]
          content.secondaryTextProperties.font = .preferredFont(forTextStyle: .caption1)
          cell.contentConfiguration = content
        }
        choice.setImage(UIImage(systemName: "chevron.up.chevron.down"), for: .normal)
        choice.accessibilityLabel = row.label
        choice.accessibilityValue = content.secondaryText
        choice.frame.size = CGSize(width: 44, height: 44)
        cell.selectionStyle = .none
      } else {
        choice.changesSelectionAsPrimaryAction = true
        choice.titleLabel?.font = .preferredFont(forTextStyle: .body)
        choice.sizeToFit()
        cell.selectionStyle = .none
      }
      cell.accessoryView = choice
    }
    return cell
  }
  func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
    tableView.deselectRow(at: indexPath, animated: true)
    let index = sections[indexPath.section].indexes[indexPath.row]
    let row = rows[index]
    if !row.disabled && (row.choices.isEmpty || row.disclosure) { onSelect?(index) }
  }
}

private func editor(in view: UIView) -> WKWebView? {
  if let web = view as? WKWebView, web.url?.isFileURL == true { return web }
  for child in view.subviews {
    if let web = editor(in: child) { return web }
  }
  return nil
}

public final class LabModule: Module {
  private var panel: Panel?
  private var pendingOutline: UIView?
  private let services = EditorServices()
  private let editorMenu = AnchoredMenu()
  private var toast: Toast?

  public func definition() -> ModuleDefinition {
    Name("Lab")
    Events("action", "notice", "menu")
    AsyncFunction("notice") { (notice: Notice?, inset: CGFloat) in
      let toast = self.toast ?? Toast()
      self.toast = toast
      toast.onEvent = { [weak self] id, run in self?.sendEvent("notice", ["id": id, "run": run]) }
      toast.show(notice, inset: inset)
    }.runOnQueue(.main)
    View(Bars.self) {
      Events("onRegion", "onBack", "onAction")
      Prop("backEnabled") { (view: Bars, enabled: Bool) in view.backEnabled = enabled }
      Prop("week") { (view: Bars, week: [CGFloat]) in view.week = week }
      Prop("state") { (view: Bars, state: BarState) in view.show(state) }
    }
    Constant("origin") { EditorServices.origin }
    AsyncFunction("searchReady") {
      UISelectionFeedbackGenerator().selectionChanged()
    }.runOnQueue(.main)
    AsyncFunction("bindAccount") { (account: String) async throws in
      try await self.services.bind(account)
    }
    AsyncFunction("cancelUpload") { (account: String, id: String) async in
      await self.services.cancelUpload(account, id)
    }
    AsyncFunction("service") { (account: String, request: ServiceRequest) async throws -> [String: Any] in
      try await self.services.send(account, request)
    }
    AsyncFunction("panel") {
      (title: String, rows: [Row], canClose: Bool, token: String, tools: [Row], back: Bool, waitingForEditor: Bool) -> Bool
      in
      if title.isEmpty {
        self.pendingOutline?.removeFromSuperview()
        self.pendingOutline = nil
        if let panel = self.panel {
          panel.restore()
          panel.nav?.dismiss(animated: true) { [weak self, cover = panel.previous] in
            cover?.removeFromSuperview()
            // WebKit can report DOM focus without presenting the keyboard
            // until UIKit has handed the editor back its window.
            if !token.isEmpty { self?.sendEvent("action", ["token": token, "index": -1001]) }
          }
          self.panel = nil
        }
        return true
      }
      var present: (() -> Void)?
      if self.panel == nil {
        guard let host = self.appContext?.utilities?.currentViewController(),
          let web = editor(in: host.view), let parent = web.superview
        else { return false }
        // Detached WebKit suspends animation frames. Keep it in the window
        // behind the outline until the composer has committed its first frame.
        if waitingForEditor {
          if self.pendingOutline == nil, let cover = web.snapshotView(afterScreenUpdates: false) {
            cover.frame = web.frame
            parent.insertSubview(cover, aboveSubview: web)
            self.pendingOutline = cover
          }
          return true
        }
        let panel = Panel()
        panel.original = parent
        panel.originalIndex = parent.subviews.firstIndex(of: web) ?? 0
        panel.originallyHidden = web.isHidden
        panel.web = web
        // Short sheets still expose the editor behind the dimming layer.
        let previous = self.pendingOutline ?? web.snapshotView(afterScreenUpdates: false)
        self.pendingOutline = nil
        if let previous {
          panel.previous = previous
          previous.frame = web.frame
          // The keyboard changes the parent height, not the captured content's aspect ratio.
          previous.autoresizingMask = [.flexibleRightMargin, .flexibleBottomMargin]
          parent.insertSubview(previous, belowSubview: web)
        }
        panel.view.addSubview(web)
        let nav = UINavigationController(rootViewController: panel)
        panel.nav = nav
        nav.delegate = panel
        // The bar's own Back button would otherwise turn the swipe off.
        nav.interactivePopGestureRecognizer?.delegate = panel
        if #available(iOS 26, *) { nav.interactiveContentPopGestureRecognizer?.delegate = panel }
        self.panel = panel
        present = { host.present(nav, animated: true) }
      }
      self.panel?.onClose = { [weak self] in
        if canClose { self?.sendEvent("action", ["token": token, "index": -1]) }
      }
      self.panel?.onSelect = { [weak self] index in
        self?.sendEvent("action", ["token": token, "index": index])
      }
      self.panel?.onEdit = { [weak self] index, value in
        self?.sendEvent("action", ["token": token, "index": index, "value": value])
      }
      self.panel?.token = token
      self.panel?.waitingForEditor = waitingForEditor
      self.panel?.show(title, rows, canClose, tools, back)
      // An unchanged sheet redraws nothing, so a focus that waited runs here.
      // A sheet presented just now focuses as it appears instead.
      if !waitingForEditor, present == nil {
        DispatchQueue.main.async { [weak panel = self.panel] in panel?.focusField() }
      }
      present?()
      return true
    }.runOnQueue(.main)

    AsyncFunction("menu") {
      (
        token: String, x: Double, y: Double, width: Double, height: Double,
        title: String, palette: Bool, items: [MenuItemSpec]
      ) -> Bool in
      let web = visibleEditor(from: self.appContext?.utilities?.currentViewController())
      return self.editorMenu.show(
        token: token, x: x, y: y, width: width, height: height, title: title,
        palette: palette, items: items, in: web
      ) { [weak self] token, choice in
        self?.sendEvent("menu", ["token": token, "choice": choice])
      }
    }.runOnQueue(.main)

    AsyncFunction("pdf") { (token: String, encoded: String) -> Bool in
      guard let panel = self.panel, panel.token == token,
        encoded.count <= 33_333_336, let data = Data(base64Encoded: encoded),
        data.starts(with: "%PDF-".utf8), let document = PDFDocument(data: data),
        !document.isLocked, document.pageCount > 0
      else { return false }
      let pdf = PDFView(frame: panel.view.bounds)
      pdf.document = document
      pdf.autoScales = true
      panel.preview?.removeFromSuperview()
      panel.preview = pdf
      panel.view.addSubview(pdf)
      panel.view.setNeedsLayout()
      return true
    }.runOnQueue(.main)
  }
}
