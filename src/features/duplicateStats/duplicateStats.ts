import { config } from "../../../package.json";
import { showingDuplicateStats } from "../../shared/prefs";
import { getString } from "../../shared/locale";
import { removeSiblings } from "../../shared/view";
import CollectionTreeRow = Zotero.CollectionTreeRow;
import { fetchAllDuplicates } from "../../integrations/zotero/duplicateSearch";
import { getDuplicateCounts, setDuplicateCounts } from "../../app/state";
import { patchMethod, type Disposer } from "../../app/lifecycle";

export async function registerDuplicateStats(win: Window): Promise<Disposer> {
  return registerDuplicateStatsForCollectionsView((win as any).ZoteroPane?.collectionsView);
}

/**
 * Patch the given collection tree's `renderItem` to display duplicate statistics.
 * Zotero <= 10 passes the window's collectionsView here; Zotero 11 calls this once
 * per `<library-view>` with that view's own collectionsView.
 */
export async function registerDuplicateStatsForCollectionsView(collectionsView: any): Promise<Disposer> {
  if (!collectionsView || typeof collectionsView.renderItem !== "function") {
    ztoolkit.log("Zoplicate: no collection tree available for duplicate stats, skipping.");
    return () => {};
  }

  let showStats = showingDuplicateStats();

  if (showStats) {
    // Update duplicate statistics on startup
    await fetchAllDuplicates();
  }

  const disposer = patchMethod(
    collectionsView,
    "renderItem",
    (originalFunc: any) =>
      (index: number, selection: object, oldDiv: HTMLDivElement, columns: any[]): HTMLDivElement => {
        const originalDIV = originalFunc(index, selection, oldDiv, columns);
        showStats = showingDuplicateStats();
        if (!showStats) {
          originalDIV.removeAttribute("title");
          return originalDIV;
        }
        const collectionTreeRow = collectionsView?.getRow(index) as CollectionTreeRow;
        if (collectionTreeRow && collectionTreeRow.isDuplicates()) {
          const libraryID = collectionTreeRow.ref.libraryID.toString();
          const { total, unique } = getDuplicateCounts()[libraryID] ?? { total: 0, unique: 0 };
          const text = `${unique}/${total}`;
          const tooltip = total
            ? getString("duplicate-tooltip", {
                args: { unique, total, items: unique == 1 ? "item" : "items" },
              })
            : getString("duplicate-not-found-tooltip");
          originalDIV.setAttribute("title", tooltip);

          // https://github.com/zotero/zotero/blob/main/chrome/content/zotero/collectionTree.jsx#L321
          // Keep Zotero's collection row structure and swap only the visible label.
          const cell = originalDIV.querySelector("span.cell.label.primary") as Element;
          const collectionNameSpan = cell.querySelector("span.cell-text") as Element;
          removeSiblings(collectionNameSpan);
          const numberNode = cell.querySelector(".number");
          if (numberNode) {
            numberNode.innerHTML = text;
          } else {
            ztoolkit.UI.appendElement(
              {
                tag: "span",
                classList: [config.addonRef],
                styles: {
                  display: "inline-block",
                  flex: "1",
                },
              },
              cell,
            );
            ztoolkit.UI.appendElement(
              {
                tag: "span",
                classList: [config.addonRef, "number"],
                styles: {
                  marginRight: "6px",
                },
                properties: {
                  innerHTML: text,
                },
              },
              cell,
            );
          }
        }
        return originalDIV;
      },
  );

  return disposer;
}

export function getDuplicateStats(
  duplicatesObj: {
    getSetItemsByItemID(itemID: number): number[];
  },
  duplicateItems: number[],
) {
  const total = duplicateItems.length;
  const counted: Set<number> = new Set();
  let unique = 0;

  for (const itemID of duplicateItems) {
    if (counted.has(itemID)) continue;

    const duplicates = duplicatesObj.getSetItemsByItemID(itemID);
    duplicates.forEach((id) => counted.add(id));
    unique++;
  }

  return { total, unique };
}

export async function refreshDuplicateStats(
  libraryID: number,
  duplicatesObj: {
    getSetItemsByItemID(itemID: number): number[];
  },
  duplicateItems: number[],
) {
  if (!showingDuplicateStats()) return;

  const { total, unique } = getDuplicateStats(duplicatesObj, duplicateItems);
  setDuplicateCounts(libraryID, { total, unique });
}
