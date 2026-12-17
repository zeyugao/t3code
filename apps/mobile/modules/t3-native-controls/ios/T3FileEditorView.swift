import ExpoModulesCore
import UIKit

public final class T3FileEditorView: ExpoView, UITextViewDelegate {
  let onTextChange = EventDispatcher()
  let onCaretChange = EventDispatcher()
  private let input = UITextView(usingTextLayoutManager: true)
  private var publishedText = ""
  private var publishedCaret: Int?
  private var installed = false
  var initialText = ""
  var initialCaret = 0
  var autoFocus = false

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    input.backgroundColor = .clear
    input.autocapitalizationType = .none
    input.autocorrectionType = .no
    input.spellCheckingType = .no
    input.smartQuotesType = .no
    input.smartDashesType = .no
    input.smartInsertDeleteType = .no
    input.textContainerInset = UIEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
    input.textContainer.lineFragmentPadding = 0
    input.contentInsetAdjustmentBehavior = .never
    input.scrollsToTop = false
    input.delegate = self
    addSubview(input)
  }

  func setColor(_ color: UIColor) { input.textColor = color }
  func setFontSize(_ size: CGFloat) { input.font = .monospacedSystemFont(ofSize: size, weight: .regular) }

  func setWritable(_ writable: Bool) { input.isEditable = writable }
  func setLabel(_ label: String) { input.accessibilityLabel = label }

  public override func layoutSubviews() {
    super.layoutSubviews()
    input.frame = bounds
    guard !installed, window != nil, !bounds.isEmpty else { return }
    installed = true
    input.text = initialText
    publishedText = initialText
    let caret = min(max(initialCaret, 0), initialText.utf16.count)
    let selection = NSRange(location: caret, length: 0)
    input.selectedRange = selection
    input.scrollRangeToVisible(selection)
    if autoFocus && input.isEditable { input.becomeFirstResponder() }
  }

  func snapshot() -> [String: Any] {
    input.unmarkText()
    return ["text": input.text ?? "", "caret": input.selectedRange.location]
  }

  public func textViewDidChange(_ textView: UITextView) { publish() }
  public func textViewDidChangeSelection(_ textView: UITextView) { publish() }
  public func textViewDidEndEditing(_ textView: UITextView) { publish() }

  private func publish() {
    guard installed else { return }
    let text = input.text ?? ""
    let caret = input.selectedRange.location
    if !text.utf16.elementsEqual(publishedText.utf16) {
      publishedText = text
      publishedCaret = caret
      onTextChange(["text": text, "caret": caret])
    } else if caret != publishedCaret {
      publishedCaret = caret
      onCaretChange(["caret": caret])
    }
  }
}
