import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, jest } from "@jest/globals";

// ---------------------------------------------------------------------------
// Mocks - must be declared before imports
// ---------------------------------------------------------------------------

jest.mock("../src/shared/locale", () => ({
  getString: jest.fn((key: string) => key),
  initLocale: jest.fn(),
}));

jest.mock("../src/shared/prefs", () => ({
  getPref: jest.fn(() => "OLDEST"),
}));

jest.mock("../src/shared/debug", () => ({
  debug: jest.fn(),
}));

jest.mock("../src/integrations/zotero/duplicateSearch", () => ({
  fetchDuplicates: jest.fn(async () => ({
    duplicatesObj: { getSetItemsByItemID: jest.fn(() => []) },
    duplicateItems: [],
  })),
  areDuplicates: jest.fn(async () => false),
}));

jest.mock("../src/app/state", () => ({
  markDuplicateSearchDirty: jest.fn(),
  closeDialogWindow: jest.fn(),
  getEnv: jest.fn(() => undefined),
  setAlive: jest.fn(),
}));

jest.mock("../src/db/nonDuplicates", () => ({
  NonDuplicatesDB: { instance: {} },
}));

jest.mock("../src/integrations/zotero/menuCache", () => ({
  menuCache: { invalidateAll: jest.fn() },
  createMenuCacheNotifyHandler: jest.fn(() => ({})),
}));

jest.mock("../src/features/bulkMerge", () => ({
  bulkMergeController: {},
  registerBulkMergeWindow: jest.fn(),
}));

jest.mock("../src/features/duplicates", () => ({
  createDuplicatesNotifyHandler: jest.fn(() => ({})),
  registerDuplicatesGlobal: jest.fn(async () => jest.fn()),
  registerDuplicatesWindow: jest.fn(async () => jest.fn()),
  updateDuplicateButtonsVisibilities: jest.fn(async () => undefined),
}));

jest.mock("../src/features/duplicateStats", () => ({
  refreshDuplicateStats: jest.fn(async () => undefined),
  registerDuplicateStatsGlobal: jest.fn(async () => jest.fn()),
  registerDuplicateStatsForCollectionsView: jest.fn(async () => jest.fn()),
  registerDuplicateStatsWindow: jest.fn(async () => jest.fn()),
}));

jest.mock("../src/features/nonDuplicates", () => ({
  createNonDuplicateButton: jest.fn(() => ({})),
  createNonDuplicatesNotifyHandler: jest.fn(() => ({})),
  cleanupLegacyNonDuplicateSyncedSettings: jest.fn(async () => undefined),
  NonDuplicates: { getInstance: jest.fn(() => ({ allNonDuplicates: new Set() })) },
  registerNonDuplicatesGlobal: jest.fn(async () => jest.fn()),
  registerNonDuplicatesWindow: jest.fn(async () => jest.fn()),
}));

jest.mock("../src/features/preferences", () => ({
  registerPreferencesGlobal: jest.fn(async () => jest.fn()),
  registerPrefsScripts: jest.fn(async () => undefined),
}));

jest.mock("../src/integrations/zotero/devColumn", () => ({
  registerDevelopmentItemIDColumn: jest.fn(async () => undefined),
}));

jest.mock("../src/integrations/zotero/notifier", () => ({
  notifyDispatcher: {
    registerHandler: jest.fn(),
    dispatch: jest.fn(),
    setReady: jest.fn(async () => undefined),
    reset: jest.fn(),
  },
  registerNotifier: jest.fn(() => jest.fn()),
}));

jest.mock("../src/integrations/zotero/windowChrome", () => ({
  registerStyleSheets: jest.fn(),
  bringToFront: jest.fn(),
}));

const isInDuplicatesPaneMock = jest.fn(() => false);
jest.mock("../src/integrations/zotero/windows", () => ({
  getZoteroPane: jest.fn(),
  isWindowAlive: jest.fn(() => true),
  getWindowFromNode: jest.fn(),
  getWindowFromEvent: jest.fn(),
  getWindowFromMenuContext: jest.fn(),
  getFirstLiveWindow: jest.fn(),
  getCollectionsView: jest.fn(),
  getItemsView: jest.fn(() => undefined),
  getSelectedItems: jest.fn(() => []),
  getSelectedLibraryID: jest.fn(() => 1),
  goToDuplicatesPane: jest.fn(),
  refreshItemTree: jest.fn(),
  isInDuplicatesPane: isInDuplicatesPaneMock,
}));

import { BulkMergeController } from "../src/features/bulkMerge/bulkMergeService";
import { createNonDuplicateButton } from "../src/features/nonDuplicates/nonDuplicateActions";
import { registerButtonsInDuplicatePane } from "../src/features/duplicates/duplicatePaneUI";
import { toggleButtonDisabled, toggleButtonHidden } from "../src/shared/view";
import { collectInitialLibraryViews } from "../src/app/hooks";
import { BULK_MERGE_INNER_BUTTON_ID, NON_DUPLICATE_INNER_BUTTON_ID } from "../src/shared/duplicates/duplicateButtonIDs";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Gecko 140+ semantics: "hidden"/"disabled" are boolean attributes matched on
// presence alone -- exactly what this stub models.
class PresenceOnlyElement {
  private attrs = new Set<string>();

  toggleAttribute(name: string, force?: boolean): boolean {
    const present = force === undefined ? !this.attrs.has(name) : force;
    if (present) {
      this.attrs.add(name);
    } else {
      this.attrs.delete(name);
    }
    return present;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
}

function makeWin(elements: Record<string, any>): Window {
  return {
    document: {
      getElementById: (id: string) => elements[id] ?? null,
    },
  } as unknown as Window;
}

function installUIInsertSpy() {
  const inserted: any[] = [];
  (globalThis as any).ztoolkit.UI = {
    insertElementBefore: jest.fn((props: any) => {
      inserted.push(props);
    }),
  };
  return inserted;
}

function makeFakeView(opts: { primary?: boolean } = {}) {
  const fakeWin: any = { ZoteroPane: { primaryLibraryView: null } };
  const mergeButton: any = { parentElement: { ownerDocument: { defaultView: fakeWin } } };
  const view: any = {
    ownerDocument: { defaultView: fakeWin },
    tabID: "tabXYZ",
    getElement: jest.fn((id: string) => (id === "zotero-duplicates-merge-button" ? mergeButton : null)),
    querySelector: jest.fn(() => null),
    collectionsView: undefined,
    itemsView: undefined,
  };
  // Fix the self-reference used by isPrimaryLibraryView(): non-primary views point
  // at some other view object (Zotero 11 suffixes their element IDs with `-{tabID}`).
  fakeWin.ZoteroPane.primaryLibraryView = opts.primary === false ? { other: true } : view;
  return { view, inserted: installUIInsertSpy() };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Zotero 11 manifest compatibility", () => {
  test("declares strict_max_version 11.* as required by zotero_11_for_developers", () => {
    const manifest = JSON.parse(readFileSync(join(__dirname, "../addon/manifest.json"), "utf8")) as {
      applications?: { zotero?: { strict_min_version?: string; strict_max_version?: string } };
    };
    expect(manifest.applications?.zotero?.strict_max_version).toBe("11.*");
    expect(manifest.applications?.zotero?.strict_min_version).toBe("8.999");
  });
});

describe("Zotero 11 initial-view enumeration fallback", () => {
  test("collectInitialLibraryViews returns only views that already finished loading", () => {
    const loaded = { loaded: true };
    const loading = { loaded: false };
    const win = { ZoteroPane: { libraryViews: [loaded, loading] } } as unknown as Window;

    expect(collectInitialLibraryViews(win)).toEqual([loaded]);
  });

  test("returns an empty list when the per-view API is absent (Zotero <= 10)", () => {
    const win = { ZoteroPane: {} } as unknown as Window;

    expect(collectInitialLibraryViews(win)).toEqual([]);
  });
});

describe("boolean XUL attribute handling (Gecko 140+)", () => {
  test("toggleButtonHidden removes the attribute when showing (no 'false' value)", () => {
    const button = new PresenceOnlyElement();
    const win = makeWin({ btn: button });

    toggleButtonHidden(win, true, "btn");
    expect(button.hasAttribute("hidden")).toBe(true);

    toggleButtonHidden(win, false, "btn");
    expect(button.hasAttribute("hidden")).toBe(false);
  });

  test("toggleButtonDisabled removes the attribute when enabled (no 'false' value)", () => {
    const button = new PresenceOnlyElement();
    const win = makeWin({ btn: button });

    toggleButtonDisabled(win, true, "btn");
    expect(button.hasAttribute("disabled")).toBe(true);

    toggleButtonDisabled(win, false, "btn");
    expect(button.hasAttribute("disabled")).toBe(false);
  });

  test("bulk merge button factory never writes a falsy hidden attribute", () => {
    const controller = new BulkMergeController();
    const win = makeWin({});

    const shown = controller.createBulkMergeButton(win, "b1", true).attributes as Record<string, unknown>;
    expect("hidden" in shown).toBe(false);

    const hidden = controller.createBulkMergeButton(win, "b1", false).attributes as Record<string, unknown>;
    expect(hidden.hidden).toBe("true");
  });

  test("non-duplicate button factory never writes a falsy hidden attribute", () => {
    const win = makeWin({});

    const shown = createNonDuplicateButton(win, "n1", true).attributes as Record<string, unknown>;
    expect("hidden" in shown).toBe(false);

    const hidden = createNonDuplicateButton(win, "n1", false).attributes as Record<string, unknown>;
    expect(hidden.hidden).toBe("true");
  });
});

describe("per-library-view button registration (Zotero 11)", () => {
  test("non-primary views get buttons with the -{tabID} suffix", async () => {
    const { view, inserted } = makeFakeView({ primary: false });
    const win = makeWin({});
    const controller = new BulkMergeController();

    await registerButtonsInDuplicatePane(
      win,
      (w, id) => controller.createBulkMergeButton(w, id),
      (w, id, showing) => createNonDuplicateButton(w, id, showing),
      view,
    );

    expect(inserted).toHaveLength(1);
    const [bulkButton, nonDupButton] = inserted[0].children;
    expect(bulkButton.id).toBe(`${BULK_MERGE_INNER_BUTTON_ID}-tabXYZ`);
    expect(nonDupButton.id).toBe(`${NON_DUPLICATE_INNER_BUTTON_ID}-tabXYZ`);
  });

  test("the primary view keeps the base button IDs", async () => {
    const { view, inserted } = makeFakeView({ primary: true });
    const win = makeWin({});
    const controller = new BulkMergeController();

    await registerButtonsInDuplicatePane(
      win,
      (w, id) => controller.createBulkMergeButton(w, id),
      (w, id, showing) => createNonDuplicateButton(w, id, showing),
      view,
    );

    expect(inserted).toHaveLength(1);
    const [bulkButton, nonDupButton] = inserted[0].children;
    expect(bulkButton.id).toBe(BULK_MERGE_INNER_BUTTON_ID);
    expect(nonDupButton.id).toBe(NON_DUPLICATE_INNER_BUTTON_ID);
  });
});
