type PairStatus = {
  paired: boolean;
  deviceId: string | null;
  tokenPrefix: string | null;
  deviceLabel: string | null;
  baseUrl: string;
  hasToken: boolean;
};

type LastSync = {
  at: string;
  upserts: number;
  removals: number;
  foldersScanned: number;
  filesSeen: number;
  durationMs: number;
  error?: string;
} | null;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function showError(el: HTMLElement, message: string | null): void {
  if (!message) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.textContent = message;
}

function renderFolders(folders: string[]): void {
  const list = $("folder-list") as unknown as HTMLUListElement;
  list.innerHTML = "";
  for (const folder of folders) {
    const li = document.createElement("li");
    const path = document.createElement("span");
    path.textContent = folder;
    const btn = document.createElement("button");
    btn.className = "ghost";
    btn.textContent = "Remove";
    btn.addEventListener("click", async () => {
      const next = await window.xosScanner.removeFolder(folder);
      renderFolders(next);
    });
    li.append(path, btn);
    list.append(li);
  }
}

function renderPair(status: PairStatus): void {
  const pill = $("pair-status");
  const meta = $("pair-meta");
  const unpair = $("btn-unpair") as HTMLButtonElement;
  if (status.paired) {
    pill.textContent = "Paired";
    pill.className = "status-pill ok";
    meta.textContent = [
      status.deviceLabel,
      status.tokenPrefix ? `token ${status.tokenPrefix}…` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    unpair.hidden = false;
  } else {
    pill.textContent = "Not paired";
    pill.className = "status-pill warn";
    meta.textContent = status.baseUrl;
    unpair.hidden = true;
  }
  ($("base-url") as HTMLInputElement).value = status.baseUrl;
}

function renderSync(summary: LastSync): void {
  const box = $("sync-summary");
  if (!summary) {
    box.innerHTML = `<p class="muted">No sync yet.</p>`;
    return;
  }
  const when = new Date(summary.at).toLocaleString();
  if (summary.error) {
    box.innerHTML = `<p><strong>Last sync failed</strong> · ${when}</p><p class="error">${summary.error}</p>`;
    return;
  }
  box.innerHTML = `
    <p><strong>Last sync</strong> · ${when}</p>
    <p>${summary.filesSeen} files seen · ${summary.upserts} updates · ${summary.removals} removals · ${summary.foldersScanned} folders · ${(summary.durationMs / 1000).toFixed(1)}s</p>
  `;
}

async function refresh(): Promise<void> {
  const cfg = await window.xosScanner.getConfig();
  renderPair({
    paired: Boolean(cfg.paired),
    deviceId: cfg.deviceId,
    tokenPrefix: cfg.tokenPrefix,
    deviceLabel: cfg.deviceLabel,
    baseUrl: cfg.baseUrl,
    hasToken: Boolean(cfg.paired),
  });
  renderFolders(cfg.folders ?? []);
  renderSync(cfg.lastSync ?? null);
}

function wire(): void {
  $("btn-pair").addEventListener("click", async () => {
    showError($("pair-error"), null);
    const code = ($("pair-code") as HTMLInputElement).value.trim();
    if (!code) {
      showError($("pair-error"), "Enter a pairing code.");
      return;
    }
    try {
      const status = (await window.xosScanner.pair(code)) as PairStatus;
      ($("pair-code") as HTMLInputElement).value = "";
      renderPair(status);
    } catch (err) {
      showError($("pair-error"), err instanceof Error ? err.message : "Pairing failed");
    }
  });

  $("btn-unpair").addEventListener("click", async () => {
    await window.xosScanner.unpair();
    await refresh();
  });

  $("btn-save-url").addEventListener("click", async () => {
    const url = ($("base-url") as HTMLInputElement).value.trim();
    await window.xosScanner.setBaseUrl(url);
    await refresh();
  });

  $("btn-add-folders").addEventListener("click", async () => {
    const folders = await window.xosScanner.pickFolders();
    renderFolders(folders);
  });

  const scanBtn = $("btn-scan") as HTMLButtonElement;
  const progressWrap = $("progress-wrap");
  const progressFill = $("progress-fill");
  const progressText = $("progress-text");
  const scanState = $("scan-state");

  window.xosScanner.onScanProgress((p) => {
    progressWrap.hidden = false;
    const pct =
      p.filesSeen > 0 ? Math.min(100, Math.round((p.filesTagged / p.filesSeen) * 100)) : 5;
    progressFill.style.width = `${p.phase === "done" ? 100 : Math.max(pct, 3)}%`;
    progressText.textContent =
      p.message ||
      (p.currentFile
        ? `${p.phase}: ${p.filesTagged}/${p.filesSeen} — ${p.currentFile}`
        : `${p.phase}: ${p.filesTagged}/${p.filesSeen}`);
    scanState.textContent = p.phase === "done" ? "Done" : "Scanning…";
  });

  scanBtn.addEventListener("click", async () => {
    showError($("scan-error"), null);
    scanBtn.disabled = true;
    scanState.textContent = "Starting…";
    progressWrap.hidden = false;
    progressFill.style.width = "2%";
    try {
      const summary = (await window.xosScanner.startScan()) as LastSync;
      renderSync(summary);
      scanState.textContent = "Idle";
    } catch (err) {
      const message = err instanceof Error ? err.message : "Scan failed";
      showError($("scan-error"), message);
      scanState.textContent = "Failed";
      const last = await window.xosScanner.getLastSync();
      renderSync(last as LastSync);
    } finally {
      scanBtn.disabled = false;
    }
  });

  $("btn-export").addEventListener("click", async () => {
    showError($("export-error"), null);
    $("export-result").textContent = "";
    const prepRunId = ($("export-run-id") as HTMLInputElement).value.trim();
    const name = ($("export-name") as HTMLInputElement).value.trim() || "XOS Prep";
    const format = ($("export-format") as HTMLSelectElement).value as "serato_crate" | "m3u8";
    if (!prepRunId) {
      showError($("export-error"), "Prep run ID is required.");
      return;
    }
    try {
      const result = (await window.xosScanner.exportFromPrep({
        prepRunId,
        format,
        name,
      })) as { written: string[]; skipped?: { relativePath: string }[]; format: string };
      const skipped = result.skipped?.length
        ? ` — skipped ${result.skipped.length} track(s) on drives that aren't connected`
        : "";
      $("export-result").textContent = `Wrote ${result.format}: ${result.written.join(", ")}${skipped}`;
    } catch (err) {
      showError($("export-error"), err instanceof Error ? err.message : "Export failed");
    }
  });
}

document.addEventListener("DOMContentLoaded", () => {
  wire();
  refresh().catch((err) => {
    showError($("pair-error"), err instanceof Error ? err.message : "Failed to load");
  });
});
