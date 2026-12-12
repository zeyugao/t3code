package com.margelo.nitro.app.t3uikit

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.LoadParams
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.min

class HybridPdfView
private constructor(
  private val scrollView: ScrollView,
  private val container: LinearLayout,
  override val nativeState: ViewState,
) : HybridPdfViewSpec(), NativeView, ViewOperations by nativeState {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var loadedUrl = ""
  private var appliedPassword = ""
  private var loadGeneration = 0L
  private var cachedFile: File? = null
  private var tempFile: File? = null
  private var onLoadEndListener: Callback<(pageCount: Double) -> Unit>? = null
  private var onPageChangeListener: Callback<(page: Double) -> Unit>? = null
  private var scrollGeneration = -1L
  private var reportedPage = 0
  private var onPasswordRequiredListener: Callback<(incorrect: Boolean) -> Unit>? = null
  private var onErrorListener: Callback<(message: String) -> Unit>? = null
  private var onLinkPressListener: Callback<(url: String) -> Unit>? = null

  override var url: String = ""
  override var password: String = ""
  override var initialPage: Double = 1.0

  override fun setOnLoadEnd(listener: Callback<(pageCount: Double) -> Unit>?) {
    onLoadEndListener = listener
  }

  override fun setOnPageChange(listener: Callback<(page: Double) -> Unit>?) {
    onPageChangeListener = listener
  }

  override fun setOnPasswordRequired(listener: Callback<(incorrect: Boolean) -> Unit>?) {
    onPasswordRequiredListener = listener
  }

  override fun setOnError(listener: Callback<(message: String) -> Unit>?) {
    onErrorListener = listener
  }

  override fun setOnLinkPress(listener: Callback<(url: String) -> Unit>?) {
    onLinkPressListener = listener
  }

  override fun afterUpdate() {
    nativeState.afterUpdate()
    if (url != loadedUrl) {
      loadedUrl = url
      appliedPassword = password
      loadPdf(url, password, initialPage.toInt())
    } else if (password != appliedPassword) {
      appliedPassword = password
      val existing = cachedFile
      if (existing != null) {
        renderFile(existing, password, initialPage.toInt(), ++loadGeneration)
      }
    }
  }

  private fun loadPdf(urlString: String, pwd: String, startPage: Int) {
    val gen = ++loadGeneration
    mainHandler.post { container.removeAllViews() }
    tempFile?.delete()
    tempFile = null
    cachedFile = null
    if (urlString.isBlank()) return

    ioExecutor.execute {
      try {
        val file = if (urlString.startsWith("file://")) {
          File(Uri.parse(urlString).path ?: "")
        } else {
          val dest = File.createTempFile("t3pdf_", ".pdf", AndroidHost.context.cacheDir)
          val conn = URL(urlString).openConnection() as HttpURLConnection
          conn.useCaches = false
          conn.connectTimeout = 15_000
          conn.readTimeout = 30_000
          val status = conn.responseCode
          if (status >= 400) {
            dest.delete()
            mainHandler.post {
              if (loadGeneration == gen) onErrorListener?.callAndForget("HTTP $status")
            }
            return@execute
          }
          conn.inputStream.use { input ->
            FileOutputStream(dest).use { output -> input.copyTo(output) }
          }
          tempFile = dest
          dest
        }
        if (loadGeneration != gen) return@execute
        cachedFile = file
        renderFile(file, pwd, startPage, gen)
      } catch (error: Throwable) {
        mainHandler.post {
          if (loadGeneration == gen) {
            onErrorListener?.callAndForget(error.message ?: "Could not load PDF.")
          }
        }
      }
    }
  }

  private fun renderFile(file: File, pwd: String, startPage: Int, gen: Long) {
    ioExecutor.execute {
      var fd: ParcelFileDescriptor? = null
      var renderer: PdfRenderer? = null
      try {
        fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        renderer = if (Build.VERSION.SDK_INT >= 35 && pwd.isNotEmpty()) {
          val params = LoadParams.Builder().setPassword(pwd).build()
          PdfRenderer(fd, params)
        } else {
          PdfRenderer(fd)
        }
        val count = renderer.pageCount
        val targetWidth = max(AndroidHost.context.resources.displayMetrics.widthPixels, 720)
        val pages = ArrayList<Bitmap>(min(count, 80))
        val limit = min(count, 80)
        for (i in 0 until limit) {
          if (loadGeneration != gen) {
            pages.forEach { it.recycle() }
            return@execute
          }
          renderer.openPage(i).use { page ->
            val scale = targetWidth.toFloat() / max(page.width, 1).toFloat()
            val height = max((page.height * scale).toInt(), 1)
            val bitmap = Bitmap.createBitmap(targetWidth, height, Bitmap.Config.ARGB_8888)
            bitmap.eraseColor(Color.WHITE)
            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
            pages.add(bitmap)
          }
        }
        mainHandler.post {
          if (loadGeneration != gen) {
            pages.forEach { it.recycle() }
            return@post
          }
          container.removeAllViews()
          val gap = (8 * scrollView.resources.displayMetrics.density).toInt()
          pages.forEachIndexed { idx, bitmap ->
            val imageView = ImageView(scrollView.context).apply {
              setImageBitmap(bitmap)
              adjustViewBounds = true
              scaleType = ImageView.ScaleType.FIT_CENTER
              setBackgroundColor(Color.WHITE)
              layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
              ).apply {
                if (idx > 0) topMargin = gap
              }
            }
            container.addView(imageView)
          }
          if (container.childCount == 0) {
            onLoadEndListener?.callAndForget(count.toDouble())
            return@post
          }
          val target = container.getChildAt(startPage.coerceIn(1, container.childCount) - 1)
          target.addOnLayoutChangeListener(object : View.OnLayoutChangeListener {
            override fun onLayoutChange(
              view: View,
              left: Int,
              top: Int,
              right: Int,
              bottom: Int,
              oldLeft: Int,
              oldTop: Int,
              oldRight: Int,
              oldBottom: Int
            ) {
              view.removeOnLayoutChangeListener(this)
              scrollView.post restore@{
                if (loadGeneration != gen) return@restore
                scrollView.scrollTo(0, top + (bottom - top - scrollView.height) / 2)
                reportedPage = 0
                scrollGeneration = gen
                reportPage()
                onLoadEndListener?.callAndForget(count.toDouble())
              }
            }
          })
        }
      } catch (_: SecurityException) {
        mainHandler.post {
          if (loadGeneration == gen) {
            onPasswordRequiredListener?.callAndForget(pwd.isNotEmpty())
          }
        }
      } catch (error: Throwable) {
        mainHandler.post {
          if (loadGeneration == gen) {
            onErrorListener?.callAndForget(error.message ?: "The PDF could not be rendered.")
          }
        }
      } finally {
        runCatching { renderer?.close() }
        runCatching { fd?.close() }
      }
    }
  }

  init {
    nativeState.bind(this)
    scrollView.setOnScrollChangeListener { _, _, _, _, _ -> reportPage() }
  }

  private fun reportPage() {
    val listener = onPageChangeListener ?: return
    if (scrollGeneration != loadGeneration) return
    val midpoint = scrollView.scrollY + scrollView.height / 2
    var index = container.childCount - 1
    if (scrollView.scrollY == 0 || scrollView.canScrollVertically(1)) {
      index = 0
      while (index < container.childCount - 1 && container.getChildAt(index).bottom <= midpoint) {
        index++
      }
    }
    val page = index + 1
    if (reportedPage == page) return
    reportedPage = page
    listener.callAndForget(page.toDouble())
  }

  companion object : HybridPdfViewSpec.Companion {
    private val ioExecutor = Executors.newSingleThreadExecutor()

    override fun constructor(): HybridPdfView {
      val context = AndroidHost.context
      val container = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
      }
      val scrollView = ScrollView(context).apply {
        isFillViewport = true
        addView(
          container,
          ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
          ),
        )
      }
      return HybridPdfView(scrollView, container, ViewState(scrollView))
    }
  }
}
