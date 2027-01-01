/**
 * Most of this code is from Zotero team's official Make It Red example[1]
 * or the Zotero 7 documentation[2].
 * [1] https://github.com/zotero/make-it-red
 * [2] https://www.zotero.org/support/dev/zotero_7_for_developers
 */

var chromeHandle;

function install(data, reason) {}

async function startup({ id, version, resourceURI, rootURI }, reason) {
  await Zotero.initializationPromise;

  // String 'rootURI' introduced in Zotero 7
  if (!rootURI) {
    rootURI = resourceURI.spec;
  }

  var aomStartup = Components.classes["@mozilla.org/addons/addon-manager-startup;1"].getService(
    Components.interfaces.amIAddonManagerStartup,
  );
  var manifestURI = Services.io.newURI(rootURI + "manifest.json");
  chromeHandle = aomStartup.registerChrome(manifestURI, [["content", "__addonRef__", rootURI + "chrome/content/"]]);

  /**
   * Global variables for plugin code.
   * The `_globalThis` is the global root variable of the plugin sandbox environment
   * and all child variables assigned to it is globally accessible.
   * See `src/index.ts` for details.
   */
  const ctx = {
    rootURI,
  };
  ctx._globalThis = ctx;

  // Gecko 140+ refuses jar:/file: URLs in loadSubScript() unless allowUnsafeURL is
  // passed. Zotero currently keeps the global fallback pref enabled, but loading our
  // own bundle with the explicit option is the forward-compatible form:
  // https://www.zotero.org/support/dev/zotero_11_for_developers
  Services.scriptloader.loadSubScriptWithOptions(`${rootURI}/chrome/content/scripts/__addonRef__.js`, {
    target: ctx,
    allowUnsafeURL: true,
  });
  await Zotero.__addonInstance__.hooks.onStartup();
}

async function onMainWindowLoad({ window }, reason) {
  await Zotero.__addonInstance__?.hooks.onMainWindowLoad(window);
}

async function onMainWindowUnload({ window }, reason) {
  await Zotero.__addonInstance__?.hooks.onMainWindowUnload(window);
}

// Zotero 11 fires these per <library-view> (library tab / window view). Zotero <= 10
// never calls them, so the Zotero <= 10 path in hooks.onMainWindowLoad stays intact.
async function onLibraryViewLoad({ window, libraryView }, reason) {
  await Zotero.__addonInstance__?.hooks.onLibraryViewLoad?.(window, libraryView, reason);
}

async function onLibraryViewUnload({ window, libraryView }, reason) {
  await Zotero.__addonInstance__?.hooks.onLibraryViewUnload?.(window, libraryView, reason);
}

async function shutdown({ id, version, resourceURI, rootURI }, reason) {
  if (typeof Zotero === "undefined") {
    Zotero = Components.classes["@zotero.org/Zotero;1"].getService(Components.interfaces.nsISupports).wrappedJSObject;
  }
  await Zotero.__addonInstance__?.hooks.onShutdown();

  if (reason === APP_SHUTDOWN) {
    return;
  }

  Cc["@mozilla.org/intl/stringbundle;1"].getService(Components.interfaces.nsIStringBundleService).flushBundles();

  // Cu.unload() was removed in Zotero 10. The add-on's own shutdown hook
  // releases its globals; keep the explicit module unload for Zotero 9 only.
  if (typeof Cu.unload === "function") {
    Cu.unload(`${rootURI}/chrome/content/scripts/__addonRef__.js`);
  }

  if (chromeHandle) {
    chromeHandle.destruct();
    chromeHandle = null;
  }
}

function uninstall(data, reason) {}
