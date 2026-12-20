// The scan and regenerate buttons, and how a running scan is going.

import { $, api, notice, plural } from "./dom.js";

const button = $("#scan");
const regenerateButton = $("#regenerate");
const progress = $("#progress");
let watching = false;

export const startScan = () => start(false);

/** Makes everything's thumbnails and previews again, as a scan. */
function regenerate() {
  const sure = confirm(
    "Make every thumbnail and preview again? For a large library this can take hours, mostly for videos. " +
      "What's there now stays until it's replaced.",
  );
  if (sure) start(true);
}

async function start(regenerate) {
  setBusy(true);
  try {
    await api("scan", { method: "POST", body: regenerate ? { regenerate } : undefined });
  } catch (error) {
    // 409: someone else started one, which is as good.
    if (error.status !== 409) {
      setBusy(false);
      return notice(error.message);
    }
  }
  watchScan(true);
}

function setBusy(busy) {
  button.disabled = busy;
  regenerateButton.disabled = busy;
}

/** Follows a scan to its end if one is running. `expected` says that one just was. */
export async function watchScan(expected = false) {
  if (watching) return;
  watching = true;
  try {
    for (let first = true; ; first = false) {
      const status = await api("scan");
      if (!status.running) {
        if (!first || expected) finished(status);
        break;
      }
      show(status);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } catch (error) {
    if (error.status !== 401) notice("Lost track of the scan. Reload the page to check on it.");
  } finally {
    watching = false;
    setBusy(false);
    button.textContent = "Scan";
    progress.hidden = true;
  }
}

function show({ total, processed }) {
  setBusy(true);
  progress.hidden = false;
  if (total === null) {
    button.textContent = "Looking for changes…";
    progress.removeAttribute("value");
  } else {
    button.textContent = `${processed.toLocaleString()} of ${total.toLocaleString()}`;
    progress.max = Math.max(total, 1);
    progress.value = processed;
  }
  dispatchEvent(new CustomEvent("scan-progress", { detail: { processed, walked: total !== null } }));
}

function finished({ regenerate, added, changed, removed, failed, processed, error }) {
  if (error) {
    notice(`Scan stopped: ${error}`);
  } else if (regenerate) {
    const problems = failed ? ` ${plural(failed, "file")} couldn't be processed; the log says why.` : "";
    notice(`Regenerated the thumbnails and previews.${problems}`);
  } else {
    const parts = [added && `${added.toLocaleString()} added`, changed && `${changed.toLocaleString()} changed`,
      removed && `${removed.toLocaleString()} removed`].filter(Boolean);
    const problems = failed ? ` ${plural(failed, "file")} couldn't be processed; the log says why.` : "";
    notice(`Scan finished: ${parts.join(", ") || "nothing new"}.${problems}`);
  }
  if (added || changed || removed || processed) dispatchEvent(new Event("scan-finished"));
}

button.addEventListener("click", startScan);
regenerateButton.addEventListener("click", regenerate);
