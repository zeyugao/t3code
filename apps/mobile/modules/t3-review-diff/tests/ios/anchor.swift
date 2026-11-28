// Exercise the real UIScrollView/geometry update path with a preceding large file.
private extension T3ReviewDiffView {
  func checkRowAnchoring() throws {
    frame = CGRect(x: 0, y: 0, width: 390, height: 600)
    layoutSubviews()
    setContentInsetTop(80)
    let fixture = ["highlights.c", "simd128.h"].flatMap { file in
      [["kind": "file", "id": "\(file):header", "fileId": file]] + (0..<100).map { line in
        ["kind": "line", "id": "\(file):line:\(line)", "fileId": file,
         "content": String(repeating: "long native code ", count: line % 9 + 1)]
      }
    }
    rows = try JSONDecoder().decode([ReviewDiffNativeRow].self, from: JSONSerialization.data(withJSONObject: fixture))
    contentView.rows = rows
    updateContentMetrics()
    let index = 130
    func position(_ intra: CGFloat) {
      setVerticalContentOffset(contentView.frameForRow(at: index)!.minY + intra, animated: false)
    }
    func assertPosition(_ intra: CGFloat, _ reason: String) {
      let frame = contentView.frameForRow(at: index)!
      let top = scrollView.contentOffset.y + scrollView.contentInset.top
      check(top >= frame.minY && top < frame.maxY, "\(reason): visible row/file changed across geometry update (top \(top), row \(frame.minY)..<\(frame.maxY))")
      check(abs(top - frame.minY - intra) < 0.01, "\(reason): intra-row position changed")
      check(contentView.verticalOffset == scrollView.contentOffset.y, "Viewport and UIScrollView must agree")
    }
    position(7)
    isProgrammaticScrollActive = true
    contentView.isVerticalScrollActive = true
    setStyleJson("{\"wordWrap\":true}")
    assertPosition(7, "wrap on")
    check(!isProgrammaticScrollActive && !contentView.isVerticalScrollActive,
          "Anchor restoration must finish an interrupted programmatic scroll")
    setStyleJson("{\"wordWrap\":true,\"codeFontSize\":22}")
    assertPosition(7, "font change")
    frame.size.width = 280
    layoutSubviews()
    assertPosition(7, "wrapped width change")
    position(contentView.frameForRow(at: index)!.height - 2)
    setStyleJson("{\"wordWrap\":false,\"rowHeight\":24}")
    let height = contentView.frameForRow(at: index)!.height
    assertPosition(height - 1, "unwrap clamps inside shortened row")
    setInitialFileId("simd128.h")
    layoutSubviews()
    check(abs(scrollView.contentOffset.y + scrollView.contentInset.top - contentView.fileHeaderOffset(forFileId: "simd128.h")!) < 0.01,
          "Explicit initial-file navigation must win over geometry anchoring")
    setContentResetKey("new-content")
    setStyleJson("{\"wordWrap\":true}")
    check(rows.isEmpty && scrollView.contentOffset.y == -80, "Reset must discard the old anchor")
    print("Passed viewport row anchors for wrap, font, width, intra-row clamp, initial file, and reset")
  }

  func checkSourceOpeningAndSettling() throws {
    frame = CGRect(x: 0, y: 0, width: 390, height: 600)
    layoutSubviews()
    setContentInsetTop(80)
    let fixture = (0..<500).map { ["kind": "line", "id": "line:\($0)", "content": "const x = \($0)"] }
    let decoded = try JSONDecoder().decode([ReviewDiffNativeRow].self, from: JSONSerialization.data(withJSONObject: fixture))
    var reported: [ReviewDiffViewportRowAnchor] = []
    var settledSequence = 0
    onViewportAnchor.onEvent = { payload in
      reported.append(.init(rowIndex: payload["rowIndex"] as! Int, intraRowOffset: payload["offset"] as! Double))
      settledSequence = payload["sequence"] as! Int
    }
    check(captureViewportAnchor() == nil, "Do not replace a saved position before rows are positioned")
    setInitialRowAnchorJson("{\"rowIndex\":250,\"offset\":6}")
    rows = decoded
    contentView.rows = rows
    updateContentMetrics()
    check(contentView.viewportRowAnchor() == .init(rowIndex: 250, intraRowOffset: 6), "Saved source row must be positioned in the first layout with rows")
    check(reported.isEmpty, "Passive restoration must not send a reading update")

    scrollViewWillBeginDragging(scrollView)
    scrollView.contentOffset.y += 3
    scrollViewDidScroll(scrollView)
    check(reported.isEmpty, "No reading updates during a gesture")
    let interrupted = captureViewportAnchor()!
    check(interrupted["rowIndex"] as? Int == 250 && interrupted["offset"] as? Double == 9,
          "A tab switch must sample the moving viewport before the scroll settles")
    scrollViewDidEndDragging(scrollView, willDecelerate: false)
    check(reported == [.init(rowIndex: 250, intraRowOffset: 9)], "Settling sends the viewport, including its offset past the inset")
    check(settledSequence > interrupted["sequence"] as! Int, "Events and snapshots must share a sequence")
    layoutSubviews()
    check(contentView.viewportRowAnchor() == .init(rowIndex: 250, intraRowOffset: 9), "An ordinary relayout must not replay the saved opening")

    var detached: [String: Any]?
    onViewportDetach = { detached = $0 }
    scrollViewWillBeginDragging(scrollView)
    scrollView.contentOffset.y += 2
    scrollViewDidEndDragging(scrollView, willDecelerate: true)
    saveViewportOnDetach()
    check(detached?["rowIndex"] as? Int == 250 && detached?["offset"] as? Double == 11,
          "Native departure must keep a snapshot even without a Fabric event target")
    check(reported.count == 1, "Detach does not rely on an extra view event")

    print("Passed source opening, in-motion snapshots, and settlement events")
  }
}
try T3ReviewDiffView().checkRowAnchoring()
try T3ReviewDiffView().checkSourceOpeningAndSettling()
