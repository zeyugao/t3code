import ExpoModulesCore
import PDFKit
import UIKit

public final class T3WorkspacePdfModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3WorkspacePdf")

    View(T3WorkspacePdfView.self) {
      Prop("uri") { (view: T3WorkspacePdfView, uri: String) in view.uri = uri }
      Prop("initialPage") { (view: T3WorkspacePdfView, page: Int) in view.initialPage = page }
      Prop("password") { (view: T3WorkspacePdfView, password: String) in view.password = password }
      Events("onPageChange", "onPasswordRequired", "onError", "onLinkPress")
      OnViewDidUpdateProps { (view: T3WorkspacePdfView) in view.loadDocumentIfNeeded() }
    }
  }
}

final class T3WorkspacePdfView: ExpoView, PDFViewDelegate {
  let onPageChange = EventDispatcher()
  let onPasswordRequired = EventDispatcher()
  let onError = EventDispatcher()
  let onLinkPress = EventDispatcher()

  var uri = ""
  var initialPage = 1
  var password = ""

  private let pdf = PDFView()
  private var loadedUri: String?
  private var loadedPassword: String?
  private var pageToRestore: PDFPage?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    pdf.displayMode = .singlePageContinuous
    pdf.displayDirection = .vertical
    pdf.backgroundColor = .clear
    pdf.delegate = self
    addSubview(pdf)
    NotificationCenter.default.addObserver(
      self, selector: #selector(reportPage), name: .PDFViewPageChanged, object: pdf
    )
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    pdf.frame = bounds
    restorePage()
  }

  func loadDocumentIfNeeded() {
    guard loadedUri != uri || loadedPassword != password else { return }
    loadedUri = uri
    loadedPassword = password
    pageToRestore = nil
    pdf.document = nil
    guard let url = URL(string: uri), url.isFileURL, let document = PDFDocument(url: url) else {
      onError([:])
      return
    }
    if document.isLocked && (password.isEmpty || !document.unlock(withPassword: password)) {
      onPasswordRequired(["incorrect": !password.isEmpty])
      return
    }
    guard document.pageCount > 0,
      let page = document.page(at: max(1, min(initialPage, document.pageCount)) - 1)
    else {
      onError([:])
      return
    }
    pageToRestore = page
    pdf.document = document
    pdf.autoScales = true
    setNeedsLayout()
  }

  private func restorePage() {
    guard let page = pageToRestore, !pdf.bounds.isEmpty else { return }
    pdf.layoutDocumentView()
    pdf.go(to: page)
    pageToRestore = nil
    reportPage()
  }

  @objc private func reportPage() {
    guard pageToRestore == nil, let document = pdf.document, let page = pdf.currentPage else {
      return
    }
    let index = document.index(for: page)
    if index < document.pageCount { onPageChange(["page": index + 1]) }
  }

  func pdfViewWillClick(onLink sender: PDFView, with url: URL) {
    onLinkPress(["url": url.absoluteString])
  }
}
