package expo.modules.t3nativecontrols

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.os.SystemClock
import android.text.Editable
import android.text.InputType
import android.text.Layout
import android.text.Selection
import android.text.TextWatcher
import android.text.style.ForegroundColorSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.ViewTreeObserver
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.math.roundToInt

internal class SourceEditorDocument : Record {
  @Field val text: String = ""

  @Field val revision: Int = 0

  @Field val line: Int = 1

  @Field val offset: Double = 0.0

  @Field val reveal: Boolean = false
}

internal class SourceEditorHighlights : Record {
  @Field val text: String = ""

  @Field val ranges: List<Int> = emptyList()
}

internal class T3SourceEditorView(context: Context, appContext: AppContext) : ExpoView(
  context,
  appContext
) {
  override val shouldUseAndroidLayout = true

  private val onTextChange by EventDispatcher()
  private val onViewportChange by EventDispatcher()
  private val input = SourceInput(context)
  private val density = resources.displayMetrics.density
  private val gutterWidth = dp(48)
  private val numberPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    textAlign = Paint.Align.RIGHT
    typeface = Typeface.MONOSPACE
  }
  private val revealPaint = Paint()
  private var lineStarts = listOf(0)
  private var opening: Anchor? = null
  private var pendingReveal: Anchor? = null
  private var restoration: ScrollRestoration? = null
  private var viewportWidth = 0
  private var viewportHeight = 0
  private var source: String? = null
  private var documentRevision = 0
  private var changingDocument = false
  private var writable = false
  private var wordWrap = true
  private var pendingHighlights: SourceEditorHighlights? = null
  private val installedSpans = ArrayList<ForegroundColorSpan>()
  private var highlightedLine = -1
  private val reportViewport = Runnable {
    captureViewport()?.let { onViewportChange(it) }
  }
  private val restoreOnPreDraw = object : ViewTreeObserver.OnPreDrawListener {
    override fun onPreDraw(): Boolean {
      val position = opening
      val layout = input.layout
      val hasViewport = input.height > 0 && !input.isLayoutRequested
      if (position != null && layout != null && hasViewport) {
        applyOpeningPosition(position, layout)
      }
      if (opening == null) viewTreeObserver.removeOnPreDrawListener(this)
      return true
    }
  }
  private val inputType = InputType.TYPE_CLASS_TEXT or
    InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
  private val editingKeys = input.run {
    setInputType(this@T3SourceEditorView.inputType)
    keyListener
  }

  var gutterColor: Int = Color.GRAY
    set(value) {
      field = value
      invalidate()
    }
  var lineHighlight: Int = Color.BLUE
    set(value) {
      field = value
      revealPaint.color = Color.argb(31, Color.red(value), Color.green(value), Color.blue(value))
      invalidate()
    }

  init {
    input.apply {
      setBackgroundColor(Color.TRANSPARENT)
      typeface = Typeface.MONOSPACE
      gravity = Gravity.TOP or Gravity.START
      includeFontPadding = false
      setPadding(0, dp(8), dp(12), dp(16))
      setTextIsSelectable(true)
      keyListener = null
      setHorizontallyScrolling(false)
      isVerticalScrollBarEnabled = true
      onScrolled = {
        if (!changingDocument) {
          this@T3SourceEditorView.invalidate()
          restoreAfterSelectionScroll()
          removeCallbacks(reportViewport)
          postDelayed(reportViewport, 120)
        }
      }
      onSelection = ::applyHighlights
      onTouch = {
        pendingReveal = null
        if (opening === restoration?.position) opening = null
        restoration = null
      }
      addTextChangedListener(object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
        override fun afterTextChanged(s: Editable?) {
          if (changingDocument || s == null) return
          pendingReveal = null
          updateLineStarts(s)
          this@T3SourceEditorView.invalidate()
          onTextChange(mapOf("text" to s.toString(), "caret" to selectionStart.coerceAtLeast(0)))
        }
      })
    }
    addView(input)
  }

  private data class Anchor(val line: Int, val offset: Double, val reveal: Boolean = false)
  private data class ScrollRestoration(val position: Anchor, val targetY: Int, val expiresAt: Long)

  fun setLabel(label: String) {
    input.contentDescription = label
  }

  fun setForeground(color: Int) {
    input.setTextColor(color)
  }

  fun setFontSize(size: Double) {
    keepPosition {
      input.setTextSize(TypedValue.COMPLEX_UNIT_DIP, size.toFloat())
      numberPaint.textSize = (size * density * 0.86).toFloat()
    }
  }

  fun setWordWrap(value: Boolean) {
    if (wordWrap == value) return
    if (opening == null) pendingReveal = null
    keepPosition {
      wordWrap = value
      input.setHorizontallyScrolling(!value)
    }
  }

  fun setEditing(editing: Boolean) {
    if (editing) pendingReveal = null
    if (!editing && input.hasFocus()) {
      context.getSystemService(
        InputMethodManager::class.java
      )?.hideSoftInputFromWindow(input.windowToken, 0)
    }
  }

  fun setWritable(value: Boolean) {
    if (writable == value) return
    writable = value
    val x = input.scrollX
    val y = input.scrollY
    val start = input.selectionStart
    val end = input.selectionEnd
    input.keyListener = if (value) editingKeys else null
    input.setRawInputType(if (value) inputType else InputType.TYPE_NULL)
    input.isFocusableInTouchMode = true
    input.isClickable = true
    input.isLongClickable = true
    input.setShowSoftInputOnFocus(value)
    input.setHorizontallyScrolling(!wordWrap)
    if (start >= 0 && end >= 0) input.setSelection(start, end)
    input.scrollTo(x, y)
    if (input.hasFocus()) {
      context.getSystemService(InputMethodManager::class.java)?.restartInput(input)
    }
  }

  fun setDocument(document: SourceEditorDocument) {
    if (source == document.text && documentRevision == document.revision) return
    documentRevision = document.revision
    val first = source == null
    source = document.text
    if (!first && document.text.contentEquals(input.text)) return
    val previous = if (first) null else opening ?: anchor()
    val start = input.selectionStart
    val end = input.selectionEnd
    changingDocument = true
    installedSpans.clear()
    input.setText(document.text)
    updateLineStarts(document.text)
    if (!first && start >= 0 && end >= 0) {
      input.setSelection(
        start.coerceAtMost(document.text.length),
        end.coerceAtMost(document.text.length)
      )
    }
    changingDocument = false
    opening = previous ?: Anchor(document.line, document.offset, document.reveal)
    if (first && document.reveal) {
      highlightedLine = document.line.coerceIn(1, lineStarts.size)
      pendingReveal = opening
    }
    applyHighlights()
    requestLayout()
    scheduleOpening()
  }

  fun setHighlights(highlights: SourceEditorHighlights) {
    pendingHighlights = highlights
    applyHighlights()
  }

  private fun applyHighlights() {
    val highlighted = pendingHighlights ?: return
    val text = input.text
    if (text == null || !highlighted.text.contentEquals(text) ||
      BaseInputConnection.getComposingSpanStart(text) >= 0
    ) {
      return
    }
    pendingHighlights = null
    input.beginBatchEdit()
    try {
      installedSpans.forEach(text::removeSpan)
      installedSpans.clear()
      for (index in 0 until highlighted.ranges.size - 2 step 3) {
        val start = highlighted.ranges[index]
        val end = highlighted.ranges[index + 1]
        if (start < 0 || end <= start || end > text.length) continue
        val span = ForegroundColorSpan(highlighted.ranges[index + 2] or Color.BLACK)
        installedSpans.add(span)
        text.setSpan(span, start, end, Editable.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
    } finally {
      input.endBatchEdit()
    }
  }

  private fun updateLineStarts(text: CharSequence) {
    lineStarts = buildList {
      add(0)
      for (index in text.indices) if (text[index] == '\n') add(index + 1)
    }
  }

  private fun rowAt(offset: Int): Int {
    val result = lineStarts.binarySearch(offset)
    return if (result >= 0) result else -result - 2
  }

  private fun anchor(): Anchor? {
    val layout = input.layout?.takeIf {
      opening == null && source != null && input.height > 0
    } ?: return null
    val y = input.scrollY - input.totalPaddingTop
    val line = rowAt(layout.getLineStart(layout.getLineForVertical(y)))
    val top = layout.getLineTop(layout.getLineForOffset(lineStarts[line]))
    return Anchor(line + 1, (y - top).toDouble() / density)
  }

  fun captureViewport(): Map<String, Any>? = anchor()?.let {
    mapOf("line" to it.line, "offset" to it.offset, "renderer" to "source")
  }

  fun snapshot(): Map<String, Any> {
    val text = input.text
    return mapOf(
      "text" to text.toString(),
      "caret" to Selection.getSelectionStart(text).coerceAtLeast(0)
    )
  }

  private fun keepPosition(update: () -> Unit) {
    val previous = anchor()
    update()
    if (opening == null) opening = previous
    requestLayout()
    scheduleOpening()
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    val width = MeasureSpec.getSize(widthMeasureSpec)
    val height = MeasureSpec.getSize(heightMeasureSpec)
    input.measure(
      MeasureSpec.makeMeasureSpec((width - gutterWidth).coerceAtLeast(0), MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY),
    )
    setMeasuredDimension(width, height)
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    input.layout(gutterWidth, 0, width.coerceAtLeast(gutterWidth), height)
    val resized = viewportWidth != width || viewportHeight != height
    viewportWidth = width
    viewportHeight = height
    if (resized && pendingReveal != null) opening = pendingReveal
    scheduleOpening()
  }

  private fun scheduleOpening() {
    if (opening == null || !isAttachedToWindow) return
    // Register after the TextView's own pre-draw, which can scroll to its selection.
    viewTreeObserver.removeOnPreDrawListener(restoreOnPreDraw)
    viewTreeObserver.addOnPreDrawListener(restoreOnPreDraw)
    input.invalidate()
  }

  private fun restoreAfterSelectionScroll() {
    val applied = restoration ?: return
    if (opening == null && input.scrollY != applied.targetY &&
      SystemClock.uptimeMillis() < applied.expiresAt
    ) {
      opening = applied.position
      scheduleOpening()
    }
  }

  private fun applyOpeningPosition(position: Anchor, layout: Layout) {
    opening = null
    val row = (position.line - 1).coerceIn(lineStarts.indices)
    val y = layout.getLineTop(layout.getLineForOffset(lineStarts[row])) + input.totalPaddingTop
    val targetY = if (position.reveal) {
      y - (input.height * 0.3).roundToInt()
    } else {
      y + dp(position.offset)
    }
    val contentHeight = layout.height + input.totalPaddingTop + input.totalPaddingBottom
    val maxY = (contentHeight - input.height).coerceAtLeast(0)
    val x = if (wordWrap) 0 else input.scrollX
    val scrollY = targetY.coerceIn(0, maxY)
    // The TextView can bring its caret back into view as subsequent layout passes settle.
    val expiresAt = restoration?.takeIf { it.position === position }?.expiresAt
      ?: (SystemClock.uptimeMillis() + 400)
    restoration = ScrollRestoration(position, scrollY, expiresAt)
    input.scrollTo(x, scrollY)
    invalidate()
  }

  override fun dispatchDraw(canvas: Canvas) {
    val layout = input.layout
    if (layout == null) {
      super.dispatchDraw(canvas)
      return
    }
    val y = input.scrollY - input.totalPaddingTop
    val target = highlightedLine - 1
    if (target in lineStarts.indices) {
      val top = layout.getLineTop(layout.getLineForOffset(lineStarts[target]))
      val bottom = if (target < lineStarts.lastIndex) {
        layout.getLineTop(layout.getLineForOffset(lineStarts[target + 1]))
      } else {
        layout.height
      }
      val clippedTop = (top - y).coerceAtLeast(0)
      val clippedBottom = (bottom - y).coerceAtMost(height)
      if (clippedTop < clippedBottom) {
        canvas.drawRect(
          0f,
          clippedTop.toFloat(),
          width.toFloat(),
          clippedBottom.toFloat(),
          revealPaint
        )
      }
    }
    super.dispatchDraw(canvas)
    val start = layout.getLineForVertical(y)
    val end = layout.getLineForVertical(y + input.height)
    var row = rowAt(layout.getLineStart(start))
    for (line in start..end) {
      val offset = layout.getLineStart(line)
      while (row + 1 < lineStarts.size && lineStarts[row + 1] <= offset) row++
      if (lineStarts[row] != offset) continue
      numberPaint.color = if (highlightedLine == row + 1) lineHighlight else gutterColor
      canvas.drawText(
        (row + 1).toString(),
        (gutterWidth - dp(10)).toFloat(),
        (layout.getLineBaseline(line) - y).toFloat(),
        numberPaint,
      )
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    scheduleOpening()
  }

  override fun onDetachedFromWindow() {
    input.removeCallbacks(reportViewport)
    viewTreeObserver.removeOnPreDrawListener(restoreOnPreDraw)
    super.onDetachedFromWindow()
  }

  private fun dp(value: Number) = (value.toDouble() * density).roundToInt()

  private class SourceInput(context: Context) : EditText(context) {
    var onScrolled: (() -> Unit)? = null
    var onSelection: (() -> Unit)? = null
    var onTouch: (() -> Unit)? = null

    override fun onTouchEvent(event: MotionEvent): Boolean {
      if (event.actionMasked == MotionEvent.ACTION_DOWN) onTouch?.invoke()
      return super.onTouchEvent(event)
    }

    override fun onGenericMotionEvent(event: MotionEvent): Boolean {
      if (event.actionMasked == MotionEvent.ACTION_SCROLL) onTouch?.invoke()
      return super.onGenericMotionEvent(event)
    }

    override fun onScrollChanged(l: Int, t: Int, oldl: Int, oldt: Int) {
      super.onScrollChanged(l, t, oldl, oldt)
      onScrolled?.invoke()
    }

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
      super.onInitializeAccessibilityNodeInfo(info)
      if (keyListener == null) {
        info.className = "android.widget.TextView"
        info.isEditable = false
        info.removeAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SET_TEXT)
      }
    }

    override fun onSelectionChanged(selStart: Int, selEnd: Int) {
      super.onSelectionChanged(selStart, selEnd)
      onSelection?.invoke()
    }
  }
}
