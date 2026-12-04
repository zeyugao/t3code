package expo.modules.t3agentnotifications

import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

internal data class AlertReconciliation(
  @Field val id: String = "",
  @Field val items: String = "",
  @Field val resolved: List<Int> = emptyList(),
) : Record

class T3AgentNotificationsModule : Module() {
  private val notifyAlertsChanged: () -> Unit = { sendEvent("onAlertsChanged") }
  private fun stopObserving() {
    if (AgentNotifications.onAlertsChanged === notifyAlertsChanged) {
      AgentNotifications.onAlertsChanged = null
    }
  }

  override fun definition() = ModuleDefinition {
    Name("T3AgentNotifications")
    Events("onAlertsChanged")

    OnStartObserving("onAlertsChanged") {
      AgentNotifications.onAlertsChanged = notifyAlertsChanged
    }

    OnStopObserving("onAlertsChanged") {
      stopObserving()
    }

    OnDestroy { stopObserving() }

    AsyncFunction("getAlerts") { accountId: String ->
      appContext.reactContext?.let { AgentNotifications.getAlerts(it, accountId) }.orEmpty()
    }

    AsyncFunction("reconcileAlerts") { accountId: String, actions: List<AlertReconciliation> ->
      appContext.reactContext?.let {
        AgentNotifications.reconcileAlerts(it, accountId, actions)
      }
      Unit
    }

    Function("configure") {
        deviceId: String,
        userId: String,
        scheme: String,
        ongoingEnabled: Boolean
      ->
      appContext.reactContext?.let {
        AgentNotifications.configure(it, deviceId, userId, scheme, ongoingEnabled)
      }
    }

    Function("clear") {
      appContext.reactContext?.let { AgentNotifications.clear(it) }
    }

    Function("showShowcaseActivity") { scheme: String, data: Map<String, String> ->
      appContext.reactContext?.let { AgentNotifications.showcase(it, scheme, data) }
    }

    Function("setThreadOnScreen") { path: String? ->
      AgentNotifications.setThreadOnScreen(path, appContext.currentActivity)
    }

    Function("isWindowFocused") {
      appContext.currentActivity?.hasWindowFocus() == true
    }

    Function("openLiveUpdateSettings") {
      val context = appContext.reactContext
      if (context == null || Build.VERSION.SDK_INT < 36) {
        false
      } else {
        try {
          context.startActivity(
            Intent(Settings.ACTION_APP_NOTIFICATION_PROMOTION_SETTINGS)
              .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
              .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          )
          true
        } catch (_: ActivityNotFoundException) {
          false
        }
      }
    }
  }
}
