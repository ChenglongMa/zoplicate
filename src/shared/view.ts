import { config } from "../../package.json";

function removeSiblings(targetElement: NonDocumentTypeChildNode) {
  let nextSibling = targetElement.nextElementSibling;
  while (nextSibling && !nextSibling.classList.contains(config.addonRef)) {
    const elementToRemove = nextSibling;
    nextSibling = nextSibling.nextElementSibling;
    elementToRemove.remove();
  }
}

// Zotero 11 runs on Gecko 140+, where "hidden" and "disabled" are boolean XUL
// attributes matched on presence alone: setAttribute(name, "false") hides or
// disables the element instead of resetting it. toggleAttribute(name, force)
// expresses the intended state directly.
// https://www.zotero.org/support/dev/zotero_11_for_developers
function toggleBooleanButtonAttribute(
  win: Window,
  attribute: "hidden" | "disabled",
  present: boolean,
  ...ids: string[]
) {
  ids.forEach((id) => {
    const button = win.document.getElementById(id);
    if (button) {
      button.toggleAttribute(attribute, present);
    } else {
      ztoolkit.log(`Element with id ${id} not found`);
    }
  });
}

function toggleButtonDisabled(win: Window, disabled: boolean, ...ids: string[]) {
  toggleBooleanButtonAttribute(win, "disabled", disabled, ...ids);
}

function toggleButtonHidden(win: Window, hidden: boolean, ...ids: string[]) {
  toggleBooleanButtonAttribute(win, "hidden", hidden, ...ids);
}

/**
 * Zotero 11 renders library UI in per-view `<library-view>` elements; every view
 * beyond the window's primary one suffixes its element IDs with `-{tabID}` and
 * exposes its own trees (`collectionsView`, `itemsView`) plus `getElement(id)`
 * for subtree lookups.
 * https://www.zotero.org/support/dev/zotero_11_for_developers
 */
export type LibraryViewElement = Element & {
  tabID?: string;
  collectionsView?: unknown;
  itemsView?: unknown;
  getElement?: (id: string) => Element | null;
};

export { removeSiblings, toggleButtonDisabled, toggleButtonHidden };
