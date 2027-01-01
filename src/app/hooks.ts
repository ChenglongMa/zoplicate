import { config } from "../../package.json";
import { NonDuplicatesDB } from "../db/nonDuplicates";
import { bulkMergeController, registerBulkMergeWindow } from "../features/bulkMerge";
import {
  createDuplicatesNotifyHandler,
  registerDuplicatesGlobal,
  registerDuplicatesWindow,
  updateDuplicateButtonsVisibilities,
} from "../features/duplicates";
import {
  refreshDuplicateStats,
  registerDuplicateStatsGlobal,
  registerDuplicateStatsForCollectionsView,
  registerDuplicateStatsWindow,
} from "../features/duplicateStats";
import {
  createNonDuplicateButton,
  createNonDuplicatesNotifyHandler,
  cleanupLegacyNonDuplicateSyncedSettings,
  NonDuplicates,
  registerNonDuplicatesGlobal,
  registerNonDuplicatesWindow,
} from "../features/nonDuplicates";
import { exportToFile, importFromFile } from "../features/nonDuplicates/importExport";
import { registerPreferencesGlobal, registerPrefsScripts } from "../features/preferences";
import { registerDevelopmentItemIDColumn } from "../integrations/zotero/devColumn";
import { createMenuCacheNotifyHandler } from "../integrations/zotero/menuCache";
import { notifyDispatcher, registerNotifier } from "../integrations/zotero/notifier";
import { registerStyleSheets } from "../integrations/zotero/windowChrome";
import { initLocale } from "../shared/locale";
import { debug } from "../shared/debug";
import type { LibraryViewElement } from "../shared/view";
import { DisposerRegistry } from "./lifecycle";
import { closeDialogWindow, getEnv, setAlive } from "./state";

const globalDisposers = new DisposerRegistry();
const windowDisposers = new WeakMap<Window, DisposerRegistry>();
// Zotero 11: per-library-view registrations (one <library-view> per library tab/window view).
const viewDisposers = new WeakMap<Element, DisposerRegistry>();
const loadedWindows = new Set<Window>();
let shutdownComplete = false;

// Zotero 11 exposes ZoteroPane.libraryViews and fires per-view plugin hooks; the
// library views do not exist yet at onMainWindowLoad, so everything that attaches
// to a view's trees must move to onLibraryViewLoad there. Zotero <= 10 keeps the
// window-level registration. https://www.zotero.org/support/dev/zotero_11_for_developers
function hasLibraryViewAPI(win: Window): boolean {
  return typeof (win as any).ZoteroPane?.libraryViews !== "undefined";
}

// Zotero 11: a window's initial library views complete init() before plugin startup,
// so Zotero already fired onLibraryViewLoad for them while no plugin listener was
// registered yet (xpcom/plugins.js tracks notified views in a Set and never replays
// the event). A view whose `loaded` flag is not set yet is still initializing and
// gets the hook once it finishes, so only already-loaded views need the fallback.
export function collectInitialLibraryViews(win: Window): LibraryViewElement[] {
  const views = ((win as any).ZoteroPane?.libraryViews ?? []) as { loaded?: boolean }[];
  return views.filter((view) => view.loaded === true) as LibraryViewElement[];
}

async function disposeLibraryView(view: Element): Promise<void> {
  const viewRegistry = viewDisposers.get(view);
  if (!viewRegistry) {
    return;
  }
  viewDisposers.delete(view);
  await viewRegistry.disposeAll();
}

async function onLibraryViewLoad(win: Window, view: LibraryViewElement): Promise<void> {
  ztoolkit.log("addon onLibraryViewLoad");
  await disposeLibraryView(view);
  const viewRegistry = new DisposerRegistry();
  viewDisposers.set(view, viewRegistry);

  viewRegistry.add(await registerDuplicateStatsForCollectionsView((view as any).collectionsView));
  viewRegistry.add(await registerBulkMergeWindow(win, bulkMergeController, updateDuplicateButtonsVisibilities, view));
  await registerDuplicatesWindow(
    win,
    (w, id) => bulkMergeController.createBulkMergeButton(w, id),
    (w, id, showing) => createNonDuplicateButton(w, id, showing),
    view,
  );
}

async function onLibraryViewUnload(_win: Window, view: LibraryViewElement): Promise<void> {
  debug("addon onLibraryViewUnload");
  await disposeLibraryView(view);
}

async function runShutdownStep(label: string, step: () => void | Promise<void>): Promise<void> {
  try {
    await step();
  } catch (e) {
    ztoolkit.log(`addon onShutdown: ${label} failed`, e);
  }
}

async function onStartup() {
  shutdownComplete = false;
  await Promise.all([Zotero.initializationPromise, Zotero.unlockPromise, Zotero.uiReadyPromise]);
  initLocale();
  ztoolkit.log("addon onStartup");

  globalDisposers.add(await registerPreferencesGlobal());

  const nonDuplicatesDB = NonDuplicatesDB.instance;
  await nonDuplicatesDB.init();
  globalDisposers.add(await registerNonDuplicatesGlobal(nonDuplicatesDB));
  globalDisposers.add(await registerDuplicateStatsGlobal());
  globalDisposers.add(
    await registerDuplicatesGlobal({
      nonDuplicatesDB,
      getLoadedWindows: () => [...loadedWindows],
      getNonDuplicatesState: () => NonDuplicates.getInstance(),
      refreshDuplicateStats,
    }),
  );

  globalDisposers.add(notifyDispatcher.registerHandler(createMenuCacheNotifyHandler()));
  globalDisposers.add(notifyDispatcher.registerHandler(createNonDuplicatesNotifyHandler()));
  globalDisposers.add(
    notifyDispatcher.registerHandler(
      createDuplicatesNotifyHandler(
        () => bulkMergeController.isRunning,
        () => [...loadedWindows],
      ),
    ),
  );
  globalDisposers.add(
    registerNotifier((event, type, ids, extraData) => notifyDispatcher.dispatch(event, type, ids, extraData), {
      pluginID: config.addonID,
    }),
  );
  globalDisposers.add(await registerDevelopmentItemIDColumn(getEnv(), __devItemIDColumn__));

  // Clear the invalid v5.0.0 SyncedSettings key so Zotero sync stops retrying it.
  await cleanupLegacyNonDuplicateSyncedSettings();

  await Promise.all(Zotero.getMainWindows().map((win) => onMainWindowLoad(win)));
}

async function onMainWindowLoad(win: Window): Promise<void> {
  ztoolkit.log("addon onMainWindowLoad");
  await disposeWindow(win);

  win.MozXULElement.insertFTLIfNeeded(`${config.addonRef}-itemSection.ftl`);
  win.MozXULElement.insertFTLIfNeeded(`${config.addonRef}-addon.ftl`);
  registerStyleSheets(win);

  const winRegistry = new DisposerRegistry();
  windowDisposers.set(win, winRegistry);

  if (!hasLibraryViewAPI(win)) {
    // Zotero <= 10: the window's library view already exists at this point, so the
    // view-dependent registrations keep their original window-level placement.
    // Zotero 11 performs them per view in onLibraryViewLoad instead.
    winRegistry.add(
      await registerDuplicatesWindow(
        win,
        (w, id) => bulkMergeController.createBulkMergeButton(w, id),
        (w, id, showing) => createNonDuplicateButton(w, id, showing),
      ),
    );
    winRegistry.add(await registerDuplicateStatsWindow(win));
    winRegistry.add(await registerBulkMergeWindow(win, bulkMergeController, updateDuplicateButtonsVisibilities));
  } else {
    // Zotero 11: register for the initial views that loaded before plugin startup
    // (their hook was lost); views created from now on fire onLibraryViewLoad.
    for (const view of collectInitialLibraryViews(win)) {
      await onLibraryViewLoad(win, view);
    }
  }
  winRegistry.add(await registerNonDuplicatesWindow(win));

  loadedWindows.add(win);
  winRegistry.add(async () => {
    loadedWindows.delete(win);
    if (loadedWindows.size === 0) {
      await notifyDispatcher.setReady(false);
    }
  });
  const readyTimer = setTimeout(() => {
    if (loadedWindows.has(win)) {
      void notifyDispatcher.setReady(true);
    }
  }, 500);
  winRegistry.add(() => {
    clearTimeout(readyTimer);
  });
}

async function disposeWindow(win: Window): Promise<void> {
  const winRegistry = windowDisposers.get(win);
  if (!winRegistry) {
    loadedWindows.delete(win);
    return;
  }
  await winRegistry.disposeAll();
  windowDisposers.delete(win);
}

async function disposeAllWindows(): Promise<void> {
  await Promise.all([...loadedWindows].map((win) => disposeWindow(win)));
}

async function onMainWindowUnload(win: Window): Promise<void> {
  debug("addon onMainWindowUnload");
  closeDialogWindow();
  await disposeWindow(win);
}

async function onShutdown() {
  if (shutdownComplete) {
    return;
  }
  shutdownComplete = true;
  setAlive(false);
  debug("addon onShutdown");
  await runShutdownStep("dispose all windows", disposeAllWindows);
  await runShutdownStep("dispose global resources", () => globalDisposers.disposeAll());
  await runShutdownStep("reset notifier dispatcher", () => notifyDispatcher.reset());
  await runShutdownStep("close dialog window", closeDialogWindow);
  await runShutdownStep("close non-duplicates database", () => NonDuplicatesDB.instance.close());
  await runShutdownStep("unregister ztoolkit resources", () => ztoolkit.unregisterAll());
  await runShutdownStep("delete addon instance", () => {
    // @ts-ignore - Plugin instance is not typed
    delete Zotero[config.addonInstance];
  });
}

async function onPrefsEvent(type: string, data: { [key: string]: any }) {
  switch (type) {
    case "load":
      await registerPrefsScripts(data.window);
      break;
    case "exportNonDuplicates":
      await exportToFile(data.window);
      break;
    case "importNonDuplicates":
      await importFromFile(data.window);
      break;
    default:
      return;
  }
}

function onShortcuts(type: string) {}

async function onDialogEvents(type: string) {}

export default {
  onStartup,
  onShutdown,
  onMainWindowLoad,
  onMainWindowUnload,
  onLibraryViewLoad,
  onLibraryViewUnload,
  onPrefsEvent,
  onShortcuts,
  onDialogEvents,
};
