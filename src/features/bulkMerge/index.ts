import type { Disposer } from "../../app/lifecycle";
import type { LibraryViewElement } from "../../shared/view";
import { BulkMergeController, bulkMergeController } from "./bulkMergeService";

export { BulkMergeController, bulkMergeController } from "./bulkMergeService";

export async function registerBulkMergeWindow(
  win: Window,
  controller: BulkMergeController,
  updateVisibilities: (win: Window, view?: LibraryViewElement) => Promise<void>,
  view?: LibraryViewElement,
): Promise<Disposer> {
  return controller.registerUIElements(win, view, updateVisibilities);
}
