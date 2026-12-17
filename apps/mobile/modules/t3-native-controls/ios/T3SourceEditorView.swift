import ExpoModulesCore
import UIKit

struct SourceEditorDocument: Record {
  @Field var text = ""
  @Field var revision = 0
  @Field var line = 1
  @Field var offset = 0.0
  @Field var reveal = false
}

struct SourceEditorHighlights: Record {
  @Field var text = ""
  @Field var ranges: [Int] = []
}

private final class SourceEditorTextView: UITextView {
  private enum EditMenuState {
    case hidden, presented, dismissing
  }

  private var editMenuState = EditMenuState.hidden
  private var editMenuGeneration = 0
  private var clearSelectionAfterDismissal = false
  var hasHorizontalOverflow = false

  override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    if gestureRecognizer === panGestureRecognizer, hasHorizontalOverflow {
      let velocity = panGestureRecognizer.velocity(in: self)
      if abs(velocity.x) > abs(velocity.y) { return false }
    }
    return super.gestureRecognizerShouldBegin(gestureRecognizer)
  }

  override var selectedTextRange: UITextRange? {
    get { super.selectedTextRange }
    set {
      // In read-only mode UIKit can clear the menu's anchor before animating its dismissal.
      if newValue == nil, !isEditable, editMenuState != .hidden,
         super.selectedTextRange?.isEmpty == false,
         let menu = interactions.first(where: { $0 is UIEditMenuInteraction }) as? UIEditMenuInteraction {
        if !clearSelectionAfterDismissal {
          clearSelectionAfterDismissal = true
          if editMenuState == .presented { menu.dismissMenu() }
        }
        return
      }
      clearSelectionAfterDismissal = false
      super.selectedTextRange = newValue
    }
  }

  func editMenuWillPresent() {
    editMenuGeneration += 1
    editMenuState = .presented
    clearSelectionAfterDismissal = false
  }

  func editMenuWillDismiss(with animator: any UIEditMenuInteractionAnimating) {
    editMenuState = .dismissing
    let generation = editMenuGeneration
    animator.addCompletion { [weak self] in
      self?.finishEditMenuDismissal(generation: generation)
    }
  }

  private func finishEditMenuDismissal(generation: Int) {
    guard generation == editMenuGeneration else { return }
    editMenuState = .hidden
    if clearSelectionAfterDismissal {
      clearSelectionAfterDismissal = false
      super.selectedTextRange = nil
    }
  }
}

private final class SourceEditorHorizontalScrollView: UIScrollView {
  override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    if gestureRecognizer === panGestureRecognizer {
      let velocity = panGestureRecognizer.velocity(in: self)
      guard contentSize.width > bounds.width, abs(velocity.x) > abs(velocity.y) else { return false }
      // A rightward drag at the leading edge belongs to the navigation gesture.
      if contentOffset.x <= 0, velocity.x > 0 { return false }
    }
    return super.gestureRecognizerShouldBegin(gestureRecognizer)
  }
}

final class T3SourceEditorView: ExpoView, UITextViewDelegate {
  let onTextChange = EventDispatcher()
  let onViewportChange = EventDispatcher()
  private let input = SourceEditorTextView(usingTextLayoutManager: false)
  private let horizontalScroll = SourceEditorHorizontalScrollView()
  private let gutter = UIView()
  private let revealBackground = UIView()
  private var numbers: [UILabel] = []
  private var lineStarts = [0]
  private var fontSize: CGFloat = 13
  private var foreground = UIColor.label
  private var gutterColor = UIColor.secondaryLabel
  private var lineHighlight = UIColor.systemBlue
  private var wordWrap = true
  private var source: String?
  private var documentRevision = 0
  private struct Anchor {
    let line: Int
    let offset: CGFloat
    var reveal = false
  }
  private var opening: Anchor?
  private var pendingReveal: Anchor?
  private var revealViewportSize: CGSize = .zero
  private var needsDocumentLayout = true
  private var unwrappedContentWidth: CGFloat = 0
  private var highlightedLine: Int?
  private var highlights: SourceEditorHighlights?
  private var highlightUpdateScheduled = false
  private var needsHighlightsAfterComposition = false
  private var changingDocument = false
  private var viewportReport: DispatchWorkItem?
  private let gutterWidth: CGFloat = 48

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    gutter.clipsToBounds = true
    gutter.isUserInteractionEnabled = false
    gutter.accessibilityElementsHidden = true
    revealBackground.isUserInteractionEnabled = false
    revealBackground.isHidden = true
    input.backgroundColor = .clear
    input.isEditable = false
    input.isSelectable = true
    input.autocapitalizationType = .none
    input.autocorrectionType = .no
    input.spellCheckingType = .no
    input.smartQuotesType = .no
    input.smartDashesType = .no
    input.smartInsertDeleteType = .no
    input.textContainerInset = UIEdgeInsets(top: 8, left: 0, bottom: 16, right: 12)
    input.textContainer.lineFragmentPadding = 0
    input.layoutManager.allowsNonContiguousLayout = true
    input.isDirectionalLockEnabled = true
    input.scrollsToTop = false
    input.showsHorizontalScrollIndicator = false
    input.contentInsetAdjustmentBehavior = .never
    input.automaticallyAdjustsScrollIndicatorInsets = false
    input.delegate = self
    horizontalScroll.contentInsetAdjustmentBehavior = .never
    horizontalScroll.isDirectionalLockEnabled = true
    horizontalScroll.scrollsToTop = false
    horizontalScroll.delegate = self
    horizontalScroll.addSubview(input)
    addSubview(revealBackground)
    addSubview(horizontalScroll)
    addSubview(gutter)
  }

  func setLabel(_ label: String) { input.accessibilityLabel = label }
  func setForeground(_ color: UIColor) {
    foreground = color
    input.textColor = color
    scheduleHighlights()
  }
  func setGutterColor(_ color: UIColor) { gutterColor = color; setNeedsLayout() }
  func setLineHighlight(_ color: UIColor) {
    lineHighlight = color
    revealBackground.backgroundColor = color.withAlphaComponent(0.12)
    setNeedsLayout()
  }
  func setFontSize(_ size: CGFloat) {
    guard fontSize != size || input.font == nil else { return }
    fontSize = size
    input.font = .monospacedSystemFont(ofSize: size, weight: .regular)
    needsDocumentLayout = true
    scheduleHighlights()
    setNeedsLayout()
  }
  func setWordWrap(_ value: Bool) {
    guard wordWrap != value else { return }
    preservePosition {
      wordWrap = value
      input.textContainer.widthTracksTextView = value
      needsDocumentLayout = true
      setNeedsLayout()
    }
  }

  func setEditing(_ editing: Bool) {
    if editing {
      pendingReveal = nil
    } else {
      input.resignFirstResponder()
    }
  }

  func setWritable(_ value: Bool) {
    guard input.isEditable != value else { return }
    let selection = input.selectedRange
    let offset = input.contentOffset
    input.isEditable = value
    input.isSelectable = true
    if selection.location != NSNotFound { input.selectedRange = selection }
    input.setContentOffset(offset, animated: false)
  }

  func setDocument(_ document: SourceEditorDocument) {
    if let source, documentRevision == document.revision, source.utf16.elementsEqual(document.text.utf16) { return }
    documentRevision = document.revision
    let first = source == nil
    source = document.text
    if !first && input.text.utf16.elementsEqual(document.text.utf16) { return }
    let previous = first ? nil : (opening ?? viewportAnchor())
    let selection = input.selectedRange
    changingDocument = true
    input.text = document.text
    input.font = .monospacedSystemFont(ofSize: fontSize, weight: .regular)
    input.textColor = foreground
    updateLineStarts()
    if !first, selection.location != NSNotFound {
      let count = input.textStorage.length
      let start = min(selection.location, count)
      input.selectedRange = NSRange(location: start, length: min(selection.length, count - start))
    }
    changingDocument = false
    opening = previous ?? Anchor(line: document.line, offset: document.offset, reveal: document.reveal)
    if first && document.reveal {
      pendingReveal = opening
      highlightedLine = min(max(1, document.line), lineStarts.count)
    }
    needsDocumentLayout = true
    scheduleHighlights()
    setNeedsLayout()
  }

  private func preservePosition(_ update: () -> Void) {
    let previous = viewportAnchor()
    update()
    if opening == nil { opening = previous }
  }

  func setHighlights(_ highlights: SourceEditorHighlights) {
    self.highlights = highlights
    scheduleHighlights()
  }

  private func scheduleHighlights() {
    guard !highlightUpdateScheduled, highlights != nil else { return }
    highlightUpdateScheduled = true
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.highlightUpdateScheduled = false
      self.applyHighlights()
    }
  }

  private func applyHighlights() {
    if input.markedTextRange != nil {
      needsHighlightsAfterComposition = true
      return
    }
    guard let highlights, input.text.utf16.elementsEqual(highlights.text.utf16) else { return }
    let storage = input.textStorage
    let length = storage.length
    guard length > 0 else { return }
    storage.beginEditing()
    storage.addAttribute(.foregroundColor, value: foreground, range: NSRange(location: 0, length: length))
    for index in stride(from: 0, to: highlights.ranges.count - 2, by: 3) {
      let start = highlights.ranges[index]
      let end = highlights.ranges[index + 1]
      guard start >= 0, end > start, end <= length else { continue }
      let rgb = highlights.ranges[index + 2]
      let color = UIColor(
        red: CGFloat((rgb >> 16) & 255) / 255,
        green: CGFloat((rgb >> 8) & 255) / 255,
        blue: CGFloat(rgb & 255) / 255,
        alpha: 1
      )
      storage.addAttribute(.foregroundColor, value: color, range: NSRange(location: start, length: end - start))
    }
    storage.endEditing()
  }

  public override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    setNeedsLayout()
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    horizontalScroll.frame = CGRect(
      x: gutterWidth, y: 0, width: max(0, bounds.width - gutterWidth), height: bounds.height
    )
    gutter.frame = CGRect(x: 0, y: 0, width: gutterWidth, height: bounds.height)
    let viewport = horizontalScroll.bounds.size
    guard source != nil, viewport.width > 0, viewport.height > 0 else { return }
    // A finite container lets TextKit lay out long lines without unbounded geometry.
    let insets = input.textContainerInset
    let containerWidth = wordWrap ? max(1, viewport.width - insets.left - insets.right) : 4_194_304
    if input.textContainer.size.width != containerWidth {
      input.textContainer.size = CGSize(width: containerWidth, height: CGFloat.greatestFiniteMagnitude)
      needsDocumentLayout = true
    }
    let viewportResized = revealViewportSize != viewport
    revealViewportSize = viewport
    let position = (viewportResized ? pendingReveal : nil) ?? opening
    let layoutChanged = needsDocumentLayout
    needsDocumentLayout = false
    if layoutChanged && !wordWrap {
      input.layoutManager.ensureLayout(for: input.textContainer)
      let used = input.layoutManager.usedRect(for: input.textContainer)
      unwrappedContentWidth = ceil(used.maxX + insets.left + insets.right)
    }
    // UITextView clips its text tiles to its own width. Give the whole line room to render.
    let width = wordWrap ? viewport.width : max(viewport.width, unwrappedContentWidth)
    input.hasHorizontalOverflow = width > viewport.width
    horizontalScroll.contentSize = CGSize(width: width, height: viewport.height)
    input.frame = CGRect(x: 0, y: 0, width: width, height: viewport.height)
    let bottomInset = safeAreaInsets.bottom
    if input.contentInset.bottom != bottomInset {
      input.contentInset.bottom = bottomInset
      input.verticalScrollIndicatorInsets.bottom = bottomInset
    }
    let maxX = width - viewport.width
    if horizontalScroll.contentOffset.x > maxX {
      horizontalScroll.contentOffset.x = maxX
    }
    updateVerticalScrollIndicator()
    if let position {
      input.layoutManager.ensureLayout(for: input.textContainer)
      self.opening = nil
      let y = rowRect(min(max(0, position.line - 1), lineStarts.count - 1)).minY + insets.top
      let offset = position.reveal ? y - viewport.height * 0.3 : y + position.offset
      let used = input.layoutManager.usedRect(for: input.textContainer)
      let height = max(used.maxY, input.layoutManager.extraLineFragmentRect.maxY) + insets.top + insets.bottom
      input.layoutIfNeeded()
      let maxOffset = max(0, height - viewport.height + bottomInset)
      input.setContentOffset(CGPoint(x: 0, y: min(max(0, offset), maxOffset)), animated: false)
      DispatchQueue.main.async { [weak self] in self?.drawNumbers() }
    }
    if layoutChanged { revealCaretHorizontally() }
    drawNumbers()
  }

  private func updateLineStarts() {
    lineStarts = [0]
    for (index, unit) in input.text.utf16.enumerated() where unit == 10 { lineStarts.append(index + 1) }
  }

  private func rowRect(_ row: Int) -> CGRect {
    let char = lineStarts[row]
    let manager = input.layoutManager
    if char >= input.textStorage.length {
      manager.ensureLayout(for: input.textContainer)
      return manager.extraLineFragmentRect
    }
    manager.ensureLayout(forCharacterRange: NSRange(location: char, length: 1))
    return manager.lineFragmentRect(forGlyphAt: manager.glyphIndexForCharacter(at: char), effectiveRange: nil)
  }

  private func row(atY y: CGFloat) -> Int {
    let manager = input.layoutManager
    guard input.textStorage.length > 0 else { return 0 }
    if !wordWrap {
      var low = 0
      var high = lineStarts.count
      while low + 1 < high {
        let middle = (low + high) / 2
        if rowRect(middle).minY <= y { low = middle } else { high = middle }
      }
      return low
    }
    if lineStarts.last == input.textStorage.length,
       !manager.extraLineFragmentRect.isEmpty, y >= manager.extraLineFragmentRect.minY {
      return lineStarts.count - 1
    }
    let glyph = manager.glyphIndex(for: CGPoint(x: 0, y: max(0, y)), in: input.textContainer)
    let character = manager.characterIndexForGlyph(at: glyph)
    var low = 0
    var high = lineStarts.count
    while low + 1 < high {
      let middle = (low + high) / 2
      if lineStarts[middle] <= character { low = middle } else { high = middle }
    }
    return low
  }

  private func viewportAnchor() -> Anchor? {
    guard source != nil, !input.bounds.isEmpty, opening == nil else { return nil }
    let y = input.contentOffset.y - input.textContainerInset.top
    let row = row(atY: y)
    return Anchor(line: row + 1, offset: y - rowRect(row).minY)
  }

  func captureViewport() -> [String: Any]? {
    guard let anchor = viewportAnchor() else { return nil }
    return ["line": anchor.line, "offset": Double(anchor.offset), "renderer": "source"]
  }

  private func drawNumbers() {
    guard source != nil, !input.bounds.isEmpty, !changingDocument else { return }
    let y = input.contentOffset.y - input.textContainerInset.top
    let first = row(atY: y)
    let last = row(atY: y + input.bounds.height)
    if let highlightedLine, (first...last).contains(highlightedLine - 1) {
      let rect = rowRect(highlightedLine - 1)
      let bottom = highlightedLine < lineStarts.count
        ? rowRect(highlightedLine).minY : rect.maxY
      let band = CGRect(x: 0, y: rect.minY - y, width: bounds.width, height: max(rect.height, bottom - rect.minY))
        .intersection(bounds)
      revealBackground.isHidden = band.isEmpty
      if !band.isEmpty { revealBackground.frame = band }
    } else {
      revealBackground.isHidden = true
    }
    let count = min(128, max(0, last - first + 1))
    while numbers.count < count {
      let label = UILabel()
      label.textAlignment = .right
      gutter.addSubview(label)
      numbers.append(label)
    }
    for (index, label) in numbers.enumerated() {
      label.isHidden = index >= count
      guard index < count else { continue }
      let row = first + index
      let rect = rowRect(row)
      label.font = .monospacedDigitSystemFont(ofSize: fontSize * 0.86, weight: .regular)
      label.text = String(row + 1)
      label.textColor = highlightedLine == row + 1 ? lineHighlight : gutterColor
      label.frame = CGRect(x: 0, y: rect.minY - y, width: gutterWidth - 10, height: max(rect.height, fontSize))
    }
  }

  func snapshot() -> [String: Any] {
    input.unmarkText()
    return ["text": input.text ?? "", "caret": input.selectedRange.location == NSNotFound ? 0 : input.selectedRange.location]
  }

  func textViewDidChange(_ textView: UITextView) {
    guard !changingDocument else { return }
    pendingReveal = nil
    updateLineStarts()
    needsDocumentLayout = true
    setNeedsLayout()
    drawNumbers()
    let selection = input.selectedRange.location
    onTextChange(["text": input.text ?? "", "caret": selection == NSNotFound ? 0 : selection])
    applyHighlights()
  }

  func textViewDidChangeSelection(_ textView: UITextView) {
    if input.markedTextRange == nil && needsHighlightsAfterComposition {
      needsHighlightsAfterComposition = false
      scheduleHighlights()
    }
    revealCaretHorizontally()
  }

  private func revealCaretHorizontally() {
    guard !changingDocument, input.hasHorizontalOverflow, input.isEditable, input.isFirstResponder,
          let selection = input.selectedTextRange else { return }
    let caret = input.caretRect(for: selection.end)
    horizontalScroll.scrollRectToVisible(
      CGRect(x: max(0, caret.minX - 12), y: 0, width: caret.width + 24, height: 1), animated: false
    )
  }

  func textView(_ textView: UITextView, willPresentEditMenuWith animator: any UIEditMenuInteractionAnimating) {
    input.editMenuWillPresent()
  }

  func textView(_ textView: UITextView, willDismissEditMenuWith animator: any UIEditMenuInteractionAnimating) {
    input.editMenuWillDismiss(with: animator)
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    if scrollView === horizontalScroll {
      updateVerticalScrollIndicator()
      return
    }
    guard scrollView === input, !changingDocument else { return }
    drawNumbers()
    viewportReport?.cancel()
    let report = DispatchWorkItem { [weak self] in
      guard let self, let position = self.captureViewport() else { return }
      self.onViewportChange(position)
    }
    viewportReport = report
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: report)
  }

  func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
    pendingReveal = nil
  }

  private func updateVerticalScrollIndicator() {
    let overflow = max(0, input.bounds.width - horizontalScroll.bounds.width - horizontalScroll.contentOffset.x)
    let inset = overflow + safeAreaInsets.right
    if input.verticalScrollIndicatorInsets.right != inset {
      input.verticalScrollIndicatorInsets.right = inset
    }
  }
}
