import type { TagElementProps } from "zotero-plugin-toolkit";
import { toggleButtonHidden, type LibraryViewElement } from "../../shared/view";
import { areDuplicates } from "../../integrations/zotero/duplicateSearch";
import {
  getItemsView,
  getSelectedItems,
  getSelectedLibraryID,
  isInDuplicatesPane,
} from "../../integrations/zotero/windows";
import {
  BULK_MERGE_INNER_BUTTON_ID,
  BULK_MERGE_EXTERNAL_BUTTON_ID,
  NON_DUPLICATE_INNER_BUTTON_ID,
  NON_DUPLICATE_EXTERNAL_BUTTON_ID,
} from "../../shared/duplicates/duplicateButtonIDs";

function isPrimaryLibraryView(view: LibraryViewElement): boolean {
  const pane = (view.ownerDocument.defaultView as any)?.ZoteroPane;
  return !pane?.primaryLibraryView || pane.primaryLibraryView === view;
}

// Zotero 11 suffixes element IDs of non-primary library views with `-{tabID}`;
// mirror that convention for our own buttons so every view gets unique IDs.
function resolveButtonID(view: LibraryViewElement | undefined, id: string): string {
  return !view || isPrimaryLibraryView(view) || !view.tabID ? id : `${id}-${view.tabID}`;
}

function findButtonInScope(view: LibraryViewElement | undefined, win: Window, id: string): Element | null {
  if (!view) {
    return win.document.getElementById(id);
  }
  return view.querySelector(`[id="${resolveButtonID(view, id)}"]`);
}

// Scoped counterpart of toggleButtonHidden for per-view button sets (Zotero 11).
function setHiddenInScope(win: Window, view: LibraryViewElement, hidden: boolean, ...ids: string[]) {
  ids.forEach((id) => {
    const button = findButtonInScope(view, win, id);
    if (button) {
      // Boolean XUL attributes match on presence alone in Gecko 140+.
      button.toggleAttribute("hidden", hidden);
    } else {
      ztoolkit.log(`Element with id ${id} not found`);
    }
  });
}

function isInDuplicatesPaneInView(win: Window, view?: LibraryViewElement): boolean {
  const collectionsView: any = view ? (view as any).collectionsView : undefined;
  if (!collectionsView) {
    return isInDuplicatesPane(win);
  }
  const rows = collectionsView.getCollectionTreeRows?.();
  if (Array.isArray(rows)) {
    return rows.some((row: any) => row?.isDuplicates?.());
  }
  return isInDuplicatesPane(win);
}

function getSelectedItemsInView(win: Window, view?: LibraryViewElement): Zotero.Item[] {
  const itemsView: any = view ? (view as any).itemsView : undefined;
  return itemsView?.getSelectedItems?.() ?? getSelectedItems(win);
}

function getSelectedLibraryIDInView(
  win: Window,
  view: LibraryViewElement | undefined,
  selectedItems: Zotero.Item[],
): number | undefined {
  const fromSelection = selectedItems[0]?.libraryID;
  if (view && typeof fromSelection === "number") {
    return fromSelection;
  }
  return getSelectedLibraryID(win);
}

function addButtonsInDuplicatePanes(
  innerButton: boolean,
  siblingElement: Element,
  bulkButtonFactory: (win: Window, id: string) => TagElementProps,
  nonDupButtonFactory: (win: Window, id: string, showing?: boolean) => TagElementProps,
  view?: LibraryViewElement,
) {
  const win = siblingElement.ownerDocument.defaultView!;
  const mergeButtonID = resolveButtonID(view, innerButton ? BULK_MERGE_INNER_BUTTON_ID : BULK_MERGE_EXTERNAL_BUTTON_ID);
  const nonDuplicateButtonID = resolveButtonID(
    view,
    innerButton ? NON_DUPLICATE_INNER_BUTTON_ID : NON_DUPLICATE_EXTERNAL_BUTTON_ID,
  );
  ztoolkit.UI.insertElementBefore(
    {
      tag: "div",
      namespace: "html",
      classList: ["duplicate-custom-head"],
      children: [bulkButtonFactory(win, mergeButtonID), nonDupButtonFactory(win, nonDuplicateButtonID)],
    },
    siblingElement,
  );
}

export async function registerButtonsInDuplicatePane(
  win: Window,
  bulkButtonFactory: (win: Window, id: string) => TagElementProps,
  nonDupButtonFactory: (win: Window, id: string, showing?: boolean) => TagElementProps,
  view?: LibraryViewElement,
): Promise<void> {
  // 1. when selecting items in duplicatePane
  const mergeButton = view
    ? (view.getElement?.("zotero-duplicates-merge-button") ?? view.querySelector("#zotero-duplicates-merge-button"))
    : win.document.getElementById("zotero-duplicates-merge-button");
  if (mergeButton) {
    const groupBox = mergeButton.parentElement as Element;
    addButtonsInDuplicatePanes(true, groupBox, bulkButtonFactory, nonDupButtonFactory, view);
  }
  // 2. when not selecting items, i.e., in itemMessagePane
  const customHead = (view ?? win.document).querySelector("item-message-pane .custom-head");
  if (customHead) {
    addButtonsInDuplicatePanes(false, customHead, bulkButtonFactory, nonDupButtonFactory, view);
  }

  await updateDuplicateButtonsVisibilities(win, view);
}

export async function updateDuplicateButtonsVisibilities(win: Window, view?: LibraryViewElement): Promise<void> {
  const inDuplicatePane = isInDuplicatesPaneInView(win, view);
  const selectedItems = inDuplicatePane ? getSelectedItemsInView(win, view) : [];
  const libraryID = inDuplicatePane ? getSelectedLibraryIDInView(win, view, selectedItems) : undefined;
  const showBulkMergeButton =
    inDuplicatePane && ((view ? (view as any).itemsView?.rowCount : undefined) ?? getItemsView(win)?.rowCount ?? 0) > 0;
  const showNonDuplicateButton = inDuplicatePane && (await areDuplicates(selectedItems, libraryID));
  if (view) {
    setHiddenInScope(win, view, !showBulkMergeButton, BULK_MERGE_INNER_BUTTON_ID, BULK_MERGE_EXTERNAL_BUTTON_ID);
    setHiddenInScope(
      win,
      view,
      !showNonDuplicateButton,
      NON_DUPLICATE_INNER_BUTTON_ID,
      NON_DUPLICATE_EXTERNAL_BUTTON_ID,
    );
  } else {
    toggleButtonHidden(win, !showBulkMergeButton, BULK_MERGE_INNER_BUTTON_ID, BULK_MERGE_EXTERNAL_BUTTON_ID);
    toggleButtonHidden(win, !showNonDuplicateButton, NON_DUPLICATE_INNER_BUTTON_ID, NON_DUPLICATE_EXTERNAL_BUTTON_ID);
  }
}
