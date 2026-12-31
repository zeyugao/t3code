import ExpoModulesCore
import UIKit

/// To photograph a backgrounded Duo for its other pose, iOS collapses every split and expands it
/// again in one main-thread pass, and React can mount in between. UIKit throws if the inspector
/// started hiding by then, so its changes wait until the app is active. Stacks skip animation,
/// since a push or pop still running when a split collapses trips a navigation bar assertion.
public final class T3BackgroundSnapshotGuard: ExpoAppDelegateSubscriber {
  private typealias Toggle = @convention(c) (UIViewController, Selector, Bool) -> Void
  private typealias Push = @convention(c) (UIViewController, Selector, UIViewController, Bool) -> Void
  private typealias Pop = @convention(c) (UIViewController, Selector, Bool) -> UIViewController?
  private typealias SetStack = @convention(c) (UIViewController, Selector, [UIViewController], Bool) -> Void

  private let waitingInspectors = NSMapTable<UIViewController, NSNumber>.weakToStrongObjects()
  private var toggleInspector: ((UIViewController, Bool) -> Void)?

  public func subscriberDidRegister() {
    guardInspector()
    guardStacks()
  }

  // Not on entering the foreground: the window can still change pose until the app is active.
  public func applicationDidBecomeActive(_ application: UIApplication) {
    applyWaitingInspectors()
  }

  private func guardInspector() {
    let selector = NSSelectorFromString("toggleSplitViewInspector:")
    guard let split = NSClassFromString("RNSSplitHostController"),
      let method = class_getInstanceMethod(split, selector)
    else { return assertionFailure("react-native-screens renamed its inspector toggle") }
    let original = unsafeBitCast(method_getImplementation(method), to: Toggle.self)
    toggleInspector = { original($0, selector, $1) }
    let guarded: @convention(block) (UIViewController, Bool) -> Void = { [waitingInspectors] split, shown in
      if Self.inBackground {
        waitingInspectors.setObject(NSNumber(value: shown), forKey: split)
      } else {
        waitingInspectors.removeObject(forKey: split)
        original(split, selector, shown)
      }
    }
    method_setImplementation(method, imp_implementationWithBlock(guarded))
  }

  private func guardStacks() {
    guard let stack = NSClassFromString("RNSStackNavigationController")
    else { return assertionFailure("react-native-screens renamed its stack controller") }

    let push = #selector(UINavigationController.pushViewController(_:animated:))
    Self.replace(push, on: stack) { original in
      let original = unsafeBitCast(original, to: Push.self)
      let guarded: @convention(block) (UIViewController, UIViewController, Bool) -> Void = {
        original($0, push, $1, $2 && !Self.inBackground)
      }
      return guarded
    }

    let pop = #selector(UINavigationController.popViewController(animated:))
    Self.replace(pop, on: stack) { original in
      let original = unsafeBitCast(original, to: Pop.self)
      let guarded: @convention(block) (UIViewController, Bool) -> UIViewController? = {
        original($0, pop, $1 && !Self.inBackground)
      }
      return guarded
    }

    let setStack = #selector(UINavigationController.setViewControllers(_:animated:))
    Self.replace(setStack, on: stack) { original in
      let original = unsafeBitCast(original, to: SetStack.self)
      let guarded: @convention(block) (UIViewController, [UIViewController], Bool) -> Void = {
        original($0, setStack, $1, $2 && !Self.inBackground)
      }
      return guarded
    }
  }

  private func applyWaitingInspectors() {
    let splits = waitingInspectors.keyEnumerator().allObjects.compactMap { $0 as? UIViewController }
    for split in splits {
      guard let shown = waitingInspectors.object(forKey: split)?.boolValue else { continue }
      waitingInspectors.removeObject(forKey: split)
      toggleInspector?(split, shown)
    }
  }

  private static var inBackground: Bool { UIApplication.shared.applicationState == .background }

  /// Adds the method when the class only inherits it, so UIKit's own controllers stay untouched.
  private static func replace(_ selector: Selector, on type: AnyClass, with guarded: (IMP) -> Any) {
    guard let method = class_getInstanceMethod(type, selector) else { return }
    let replacement = imp_implementationWithBlock(guarded(method_getImplementation(method)))
    if !class_addMethod(type, selector, replacement, method_getTypeEncoding(method)) {
      method_setImplementation(method, replacement)
    }
  }
}
