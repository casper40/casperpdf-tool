(() => {
  const { PDFDocument, degrees } = window.PDFLib;
  const pdfjsLib = window.pdfjsLib;
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

  const MAX_CONCURRENT_RENDERS = 2;
  const THUMB_SCALE = 0.28;
  const THUMB_QUALITY = 0.72;

  const $ = (id) => document.getElementById(id);

  const layout = document.querySelector(".layout");
  const togglePreviewBtn = $("toggle-preview");
  const closePreviewBtn = $("close-preview");
  const previewCaption = $("preview-caption");
  const previewEmpty = $("preview-empty");
  const previewCanvas = $("preview-canvas");
  const previewNav = $("preview-nav");
  const prevPageBtn = $("prev-page");
  const nextPageBtn = $("next-page");
  const previewCounter = $("preview-counter");

  const tabMerge = $("tab-merge");
  const tabSplit = $("tab-split");
  const panelMerge = $("panel-merge");
  const panelSplit = $("panel-split");
  const globalStats = $("global-stats");
  const statusEl = $("status");

  const mergeDropzone = $("merge-dropzone");
  const mergeInput = $("merge-input");
  const mergeContainer = $("merge-container");
  const mergeFilter = $("merge-filter");
  const pageGrid = $("page-grid");
  const mergeSummary = $("merge-summary");
  const mergeReverse = $("merge-reverse");
  const mergeSortName = $("merge-sort-name");
  const mergeAddMore = $("merge-add-more");
  const mergeClear = $("merge-clear");
  const mergeFilename = $("merge-filename");
  const mergeRun = $("merge-run");

  const splitDropzone = $("split-dropzone");
  const splitInput = $("split-input");
  const splitConfig = $("split-config");
  const splitQueueSummary = $("split-queue-summary");
  const splitFileList = $("split-file-list");
  const splitAddMore = $("split-add-more");
  const splitClear = $("split-clear");
  const rangeInputWrap = $("range-input-wrap");
  const splitRange = $("split-range");
  const splitHint = $("split-hint");
  const splitRun = $("split-run");

  const sourceDocs = new Map();
  let mergePages = [];
  let selectedMergeIdx = -1;
  let dragSrcIdx = -1;

  let splitFiles = [];
  let activeSplitIdx = -1;

  let activeTab = "merge";
  let previewOpen = true;

  let activeRenders = 0;
  const renderQueue = [];
  const observedCards = new WeakSet();

  function releaseCanvas(canvas) {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
  }

  function processRenderQueue() {
    while (activeRenders < MAX_CONCURRENT_RENDERS && renderQueue.length > 0) {
      const task = renderQueue.shift();
      if (!task.isAlive()) continue;

      activeRenders++;
      task
        .run()
        .catch(() => {})
        .finally(() => {
          activeRenders--;
          requestAnimationFrame(processRenderQueue);
        });
    }
  }

  const thumbObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const wrap = entry.target;
        const item = mergePages.find((p) => p.id === wrap.dataset.pageId);
        if (!item || item.thumbUrl || item.rendering) continue;

        item.rendering = true;
        renderQueue.push({
          isAlive: () => wrap.isConnected && !item.thumbUrl,
          run: async () => {
            const src = sourceDocs.get(item.docId);
            if (!src) return;
            const tempCanvas = document.createElement("canvas");
            try {
              await renderPageToCanvas(src.pdfjsDoc, item.pageIndex + 1, tempCanvas, THUMB_SCALE, 0);
              item.thumbUrl = tempCanvas.toDataURL("image/webp", THUMB_QUALITY);
              const img = wrap.querySelector("img");
              if (img) {
                img.src = item.thumbUrl;
                img.style.opacity = "1";
                if (img.decode) await img.decode().catch(() => {});
              }
            } finally {
              releaseCanvas(tempCanvas);
              item.rendering = false;
            }
          },
        });
        processRenderQueue();
      }
    },
    { root: null, rootMargin: "200px 0px", threshold: 0.01 }
  );

  function setStatus(msg, type = "") {
    statusEl.textContent = msg;
    statusEl.className = "status" + (type ? ` ${type}` : "");
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function getMergeOutputName() {
    let name = mergeFilename.value.trim() || "merged.pdf";
    if (!name.toLowerCase().endsWith(".pdf")) name += ".pdf";
    return name;
  }

  function getSplitMode() {
    return document.querySelector('input[name="split-mode"]:checked').value;
  }

  function updateGlobalStats() {
    if (activeTab === "merge") {
      if (!mergePages.length) {
        globalStats.classList.add("hidden");
        return;
      }
      const uniqueDocs = new Set(mergePages.map((p) => p.docId)).size;
      globalStats.textContent = `${uniqueDocs} file${uniqueDocs === 1 ? "" : "s"} · ${mergePages.length} page${mergePages.length === 1 ? "" : "s"}`;
      globalStats.classList.remove("hidden");
    } else {
      if (!splitFiles.length) {
        globalStats.classList.add("hidden");
        return;
      }
      const total = splitFiles.reduce((s, f) => s + f.numPages, 0);
      globalStats.textContent = `${splitFiles.length} file${splitFiles.length === 1 ? "" : "s"} · ${total} pages`;
      globalStats.classList.remove("hidden");
    }
  }

  function setPreviewOpen(open) {
    previewOpen = open;
    layout.classList.toggle("preview-collapsed", !open);
    togglePreviewBtn.textContent = open ? "Hide Preview" : "Show Preview";
    togglePreviewBtn.setAttribute("aria-expanded", String(open));
    if (!open) releaseCanvas(previewCanvas);
    else updatePreview();
  }

  togglePreviewBtn.addEventListener("click", () => setPreviewOpen(!previewOpen));
  closePreviewBtn.addEventListener("click", () => setPreviewOpen(false));

  function switchTab(mode) {
    activeTab = mode;
    const isMerge = mode === "merge";
    tabMerge.classList.toggle("active", isMerge);
    tabMerge.setAttribute("aria-selected", String(isMerge));
    panelMerge.classList.toggle("active", isMerge);

    tabSplit.classList.toggle("active", !isMerge);
    tabSplit.setAttribute("aria-selected", String(!isMerge));
    panelSplit.classList.toggle("active", !isMerge);
    setStatus("");
    updateGlobalStats();
    updatePreview();
  }

  tabMerge.addEventListener("click", () => switchTab("merge"));
  tabSplit.addEventListener("click", () => switchTab("split"));

  function bindDropzone(zone, input, onFiles) {
    zone.addEventListener("click", () => input.click());
    zone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        input.click();
      }
    });
    input.addEventListener("change", () => {
      if (input.files.length) onFiles(Array.from(input.files));
      input.value = "";
    });
    ["dragenter", "dragover"].forEach((evt) => {
      zone.addEventListener(evt, (e) => {
        e.preventDefault();
        zone.classList.add("dragover");
      });
    });
    ["dragleave", "drop"].forEach((evt) => {
      zone.addEventListener(evt, (e) => {
        e.preventDefault();
        zone.classList.remove("dragover");
      });
    });
    zone.addEventListener("drop", (e) => {
      const files = Array.from(e.dataTransfer.files).filter(
        (f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf")
      );
      if (files.length) onFiles(files);
      else setStatus("Please drop valid .pdf files.", "err");
    });
  }

  async function renderPageToCanvas(pdfjsDoc, pageNum, canvas, scale = 1.0, extraRotation = 0) {
    const page = await pdfjsDoc.getPage(pageNum);
    const totalRot = (page.rotate + extraRotation) % 360;
    const viewport = page.getViewport({ scale, rotation: totalRot });
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
  }

  async function updatePreview() {
    if (!previewOpen) return;

    if (activeTab === "merge") {
      if (!mergePages.length || selectedMergeIdx < 0) {
        previewEmpty.classList.remove("hidden");
        previewEmpty.innerHTML = "<p>Add PDFs to preview the merged output PDF.</p>";
        previewCanvas.classList.add("hidden");
        previewNav.classList.add("hidden");
        previewCaption.textContent = "Output preview";
        releaseCanvas(previewCanvas);
        return;
      }
      if (selectedMergeIdx >= mergePages.length) {
        selectedMergeIdx = mergePages.length - 1;
      }
      const item = mergePages[selectedMergeIdx];
      const src = sourceDocs.get(item.docId);
      const outName = getMergeOutputName();

      previewEmpty.classList.add("hidden");
      previewCanvas.classList.remove("hidden");
      previewNav.classList.remove("hidden");
      previewCaption.textContent = `Output: ${outName} · page ${selectedMergeIdx + 1} of ${mergePages.length}`;
      previewCounter.textContent = `${selectedMergeIdx + 1} / ${mergePages.length}`;
      prevPageBtn.disabled = selectedMergeIdx <= 0;
      nextPageBtn.disabled = selectedMergeIdx >= mergePages.length - 1;
      await renderPageToCanvas(src.pdfjsDoc, item.pageIndex + 1, previewCanvas, 1.0, item.rotation);
    } else {
      const current = splitFiles[activeSplitIdx];
      if (!current) {
        previewEmpty.classList.remove("hidden");
        previewEmpty.innerHTML = "<p>Drop PDFs to preview the split output.</p>";
        previewCanvas.classList.add("hidden");
        previewNav.classList.add("hidden");
        previewCaption.textContent = "Output preview";
        releaseCanvas(previewCanvas);
        return;
      }

      const mode = getSplitMode();
      const baseName = current.name.replace(/\.pdf$/i, "");

      if (mode === "range") {
        let indices = [];
        try {
          indices = parsePageRanges(splitRange.value, current.numPages);
          current.range = splitRange.value;
          splitHint.textContent = `Outputs ${indices.length} page${indices.length === 1 ? "" : "s"}`;
        } catch (err) {
          current.outputPages = [];
          previewEmpty.classList.remove("hidden");
          previewEmpty.innerHTML = `<p>${err.message}</p>`;
          previewCanvas.classList.add("hidden");
          previewNav.classList.add("hidden");
          previewCaption.textContent = "Invalid page range";
          splitHint.textContent = err.message;
          releaseCanvas(previewCanvas);
          return;
        }

        current.outputPages = indices;
        if (current.previewIdx >= indices.length) current.previewIdx = 0;
        const targetPage = indices[current.previewIdx] + 1;

        previewEmpty.classList.add("hidden");
        previewCanvas.classList.remove("hidden");
        previewNav.classList.remove("hidden");
        previewCaption.textContent = `Output: ${baseName}-extracted.pdf (from p.${targetPage})`;
        previewCounter.textContent = `${current.previewIdx + 1} / ${indices.length}`;
        prevPageBtn.disabled = current.previewIdx <= 0;
        nextPageBtn.disabled = current.previewIdx >= indices.length - 1;
        await renderPageToCanvas(current.pdfjsDoc, targetPage, previewCanvas, 1.0);
      } else {
        const all = Array.from({ length: current.numPages }, (_, i) => i);
        current.outputPages = all;
        if (current.previewIdx >= all.length) current.previewIdx = 0;
        const targetPage = all[current.previewIdx] + 1;
        const pad = String(current.numPages).length;
        const partName = `${baseName}-page-${String(targetPage).padStart(pad, "0")}.pdf`;

        splitHint.textContent =
          splitFiles.length > 1
            ? `Bundles all ${splitFiles.length} PDFs into a .zip`
            : `Creates ${current.numPages} PDFs in a .zip`;
        previewEmpty.classList.add("hidden");
        previewCanvas.classList.remove("hidden");
        previewNav.classList.remove("hidden");
        previewCaption.textContent = `ZIP item: ${partName}`;
        previewCounter.textContent = `${current.previewIdx + 1} / ${all.length}`;
        prevPageBtn.disabled = current.previewIdx <= 0;
        nextPageBtn.disabled = current.previewIdx >= all.length - 1;
        await renderPageToCanvas(current.pdfjsDoc, targetPage, previewCanvas, 1.0);
      }
    }
  }

  function stepPreview(dir) {
    if (activeTab === "merge") {
      const next = selectedMergeIdx + dir;
      if (next >= 0 && next < mergePages.length) {
        selectedMergeIdx = next;
        renderMergeGrid();
        updatePreview();
      }
    } else {
      const current = splitFiles[activeSplitIdx];
      if (!current) return;
      const next = current.previewIdx + dir;
      if (next >= 0 && next < current.outputPages.length) {
        current.previewIdx = next;
        updatePreview();
      }
    }
  }

  prevPageBtn.addEventListener("click", () => stepPreview(-1));
  nextPageBtn.addEventListener("click", () => stepPreview(1));

  document.addEventListener("keydown", (e) => {
    if (["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) return;
    if (e.key === "ArrowLeft") stepPreview(-1);
    if (e.key === "ArrowRight") stepPreview(1);
  });

  mergeFilename.addEventListener("input", () => {
    if (activeTab === "merge" && mergePages.length) updatePreview();
  });

  async function addFilesToMerge(files) {
    setStatus(`Indexing ${files.length} PDF${files.length === 1 ? "" : "s"} locally...`);
    try {
      let addedCount = 0;
      for (const file of files) {
        const bytes = await file.arrayBuffer();
        const pdfjsDoc = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
        const docId = crypto.randomUUID();
        sourceDocs.set(docId, { name: file.name, bytes, pdfjsDoc });

        for (let i = 0; i < pdfjsDoc.numPages; i++) {
          mergePages.push({
            id: crypto.randomUUID(),
            docId,
            pageIndex: i,
            docName: file.name,
            rotation: 0,
            thumbUrl: null,
            rendering: false,
          });
          addedCount++;
        }
      }
      if (selectedMergeIdx === -1 && mergePages.length > 0) selectedMergeIdx = 0;
      renderMergeGrid();
      updateGlobalStats();
      updatePreview();
      setStatus(`Added ${addedCount} page${addedCount === 1 ? "" : "s"}. Drag or tap arrows to reorder.`, "ok");
    } catch {
      setStatus("Could not read one or more PDFs (may be encrypted or corrupted).", "err");
    }
  }

  function renderMergeGrid() {
    if (!mergePages.length) {
      mergeContainer.classList.add("hidden");
      mergeDropzone.classList.remove("hidden");
      selectedMergeIdx = -1;
      updateGlobalStats();
      updatePreview();
      return;
    }
    mergeDropzone.classList.add("hidden");
    mergeContainer.classList.remove("hidden");

    const q = mergeFilter.value.trim().toLowerCase();
    const visibleCount = mergePages.filter((p) => !q || p.docName.toLowerCase().includes(q)).length;
    mergeSummary.textContent = q
      ? `${visibleCount} of ${mergePages.length} pages shown`
      : `${mergePages.length} page${mergePages.length === 1 ? "" : "s"}`;

    const fragment = document.createDocumentFragment();

    mergePages.forEach((item, idx) => {
      if (q && !item.docName.toLowerCase().includes(q)) return;

      const card = document.createElement("div");
      card.className = "page-card" + (idx === selectedMergeIdx ? " selected" : "");
      card.draggable = true;
      card.dataset.idx = String(idx);

      const thumbWrap = document.createElement("div");
      thumbWrap.className = "thumb-wrap";
      thumbWrap.dataset.pageId = item.id;

      const img = document.createElement("img");
      img.alt = `${item.docName} page ${item.pageIndex + 1}`;
      img.loading = "lazy";
      img.decoding = "async";
      img.style.width = "100%";
      img.style.height = "100%";
      img.style.objectFit = "contain";
      img.style.display = "block";
      img.style.transition = "transform 0.2s ease, opacity 0.15s ease";
      img.style.transform = `rotate(${item.rotation}deg)`;
      if (item.thumbUrl) {
        img.src = item.thumbUrl;
        img.style.opacity = "1";
      } else {
        img.style.opacity = "0";
      }
      thumbWrap.appendChild(img);

      const info = document.createElement("div");
      info.className = "page-card-info";
      info.innerHTML = `
        <span class="page-badge">#${idx + 1}</span>
        <span class="page-origin" title="${item.docName} (p.${item.pageIndex + 1})">${item.docName}</span>
      `;

      const actions = document.createElement("div");
      actions.className = "page-card-actions";
      actions.innerHTML = `
        <button type="button" class="card-btn" data-action="left" data-idx="${idx}" ${idx === 0 ? "disabled" : ""} title="Move earlier">←</button>
        <button type="button" class="card-btn" data-action="right" data-idx="${idx}" ${idx === mergePages.length - 1 ? "disabled" : ""} title="Move later">→</button>
        <button type="button" class="card-btn" data-action="rotate" data-idx="${idx}" title="Rotate 90°">↻</button>
        <button type="button" class="card-btn" data-action="dup" data-idx="${idx}" title="Duplicate page">+</button>
        <button type="button" class="card-btn danger" data-action="remove" data-idx="${idx}" title="Remove page">✕</button>
      `;

      card.appendChild(thumbWrap);
      card.appendChild(info);
      card.appendChild(actions);

      card.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        selectedMergeIdx = idx;
        renderMergeGrid();
        if (!previewOpen) setPreviewOpen(true);
        else updatePreview();
      });

      card.addEventListener("dragstart", (e) => {
        dragSrcIdx = idx;
        card.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
      });
      card.addEventListener("dragend", () => {
        card.classList.remove("dragging");
        dragSrcIdx = -1;
      });
      card.addEventListener("dragover", (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      });
      card.addEventListener("drop", (e) => {
        e.preventDefault();
        if (dragSrcIdx === -1 || dragSrcIdx === idx) return;
        const [moved] = mergePages.splice(dragSrcIdx, 1);
        mergePages.splice(idx, 0, moved);
        selectedMergeIdx = idx;
        renderMergeGrid();
        updatePreview();
      });

      if (!item.thumbUrl && !observedCards.has(thumbWrap)) {
        observedCards.add(thumbWrap);
        thumbObserver.observe(thumbWrap);
      }

      fragment.appendChild(card);
    });

    pageGrid.innerHTML = "";
    pageGrid.appendChild(fragment);
  }

  mergeFilter.addEventListener("input", renderMergeGrid);

  mergeReverse.addEventListener("click", () => {
    mergePages.reverse();
    renderMergeGrid();
    updatePreview();
  });

  mergeSortName.addEventListener("click", () => {
    mergePages.sort((a, b) => a.docName.localeCompare(b.docName) || a.pageIndex - b.pageIndex);
    renderMergeGrid();
    updatePreview();
  });

  pageGrid.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const idx = Number(btn.dataset.idx);
    const action = btn.dataset.action;

    if (action === "left" && idx > 0) {
      [mergePages[idx - 1], mergePages[idx]] = [mergePages[idx], mergePages[idx - 1]];
      if (selectedMergeIdx === idx) selectedMergeIdx = idx - 1;
    } else if (action === "right" && idx < mergePages.length - 1) {
      [mergePages[idx + 1], mergePages[idx]] = [mergePages[idx], mergePages[idx + 1]];
      if (selectedMergeIdx === idx) selectedMergeIdx = idx + 1;
    } else if (action === "rotate") {
      mergePages[idx].rotation = (mergePages[idx].rotation + 90) % 360;
    } else if (action === "dup") {
      const orig = mergePages[idx];
      mergePages.splice(idx + 1, 0, {
        ...orig,
        id: crypto.randomUUID(),
        rendering: false,
      });
      selectedMergeIdx = idx + 1;
    } else if (action === "remove") {
      mergePages.splice(idx, 1);
      if (selectedMergeIdx >= mergePages.length) selectedMergeIdx = mergePages.length - 1;
    }
    renderMergeGrid();
    updateGlobalStats();
    updatePreview();
  });

  bindDropzone(mergeDropzone, mergeInput, addFilesToMerge);
  mergeAddMore.addEventListener("click", () => mergeInput.click());

  mergeClear.addEventListener("click", () => {
    mergePages = [];
    sourceDocs.clear();
    renderQueue.length = 0;
    mergeFilter.value = "";
    selectedMergeIdx = -1;
    renderMergeGrid();
    setStatus("");
  });

  mergeRun.addEventListener("click", async () => {
    if (!mergePages.length) return;
    mergeRun.disabled = true;
    setStatus("Merging pages locally...");
    try {
      const outDoc = await PDFDocument.create();
      const loadedLibDocs = new Map();

      for (const item of mergePages) {
        if (!loadedLibDocs.has(item.docId)) {
          const src = sourceDocs.get(item.docId);
          loadedLibDocs.set(item.docId, await PDFDocument.load(src.bytes));
        }
        const srcLibDoc = loadedLibDocs.get(item.docId);
        const [copied] = await outDoc.copyPages(srcLibDoc, [item.pageIndex]);
        if (item.rotation) {
          const existing = copied.getRotation().angle;
          copied.setRotation(degrees((existing + item.rotation) % 360));
        }
        outDoc.addPage(copied);
      }

      const pdfBytes = await outDoc.save();
      const name = getMergeOutputName();
      triggerDownload(new Blob([pdfBytes], { type: "application/pdf" }), name);
      setStatus(`Downloaded ${name} (${mergePages.length} pages).`, "ok");
    } catch {
      setStatus("Failed to merge pages.", "err");
    } finally {
      mergeRun.disabled = false;
    }
  });

  function parsePageRanges(input, maxPages) {
    const pages = new Set();
    const parts = input.split(",").map((s) => s.trim()).filter(Boolean);
    if (!parts.length) throw new Error("Enter at least one page or range.");

    for (const part of parts) {
      if (part.includes("-")) {
        const [startStr, endStr] = part.split("-").map((s) => s.trim());
        const start = Number(startStr);
        const end = Number(endStr);
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > maxPages) {
          throw new Error(`Invalid range "${part}". Use 1–${maxPages}.`);
        }
        for (let i = start; i <= end; i++) pages.add(i - 1);
      } else {
        const num = Number(part);
        if (!Number.isInteger(num) || num < 1 || num > maxPages) {
          throw new Error(`Invalid page "${part}". Use 1–${maxPages}.`);
        }
        pages.add(num - 1);
      }
    }
    return Array.from(pages).sort((a, b) => a - b);
  }

  function renderSplitQueue() {
    if (!splitFiles.length) {
      splitConfig.classList.add("hidden");
      splitDropzone.classList.remove("hidden");
      activeSplitIdx = -1;
      updateGlobalStats();
      updatePreview();
      return;
    }
    splitDropzone.classList.add("hidden");
    splitConfig.classList.remove("hidden");
    splitQueueSummary.textContent = `${splitFiles.length} file${splitFiles.length === 1 ? "" : "s"} queued`;
    splitFileList.innerHTML = "";

    splitFiles.forEach((f, idx) => {
      const row = document.createElement("div");
      row.className = "split-item" + (idx === activeSplitIdx ? " active" : "");
      row.innerHTML = `
        <div class="min-w-0">
          <div class="truncate"><strong>${f.name}</strong></div>
          <div class="meta-text">${f.numPages} page${f.numPages === 1 ? "" : "s"} · ${formatBytes(f.size)}</div>
        </div>
        <button type="button" class="icon-btn" data-remove="${idx}" title="Remove file" aria-label="Remove file">✕</button>
      `;
      row.addEventListener("click", (e) => {
        const rm = e.target.closest("button[data-remove]");
        if (rm) {
          splitFiles.splice(Number(rm.dataset.remove), 1);
          if (activeSplitIdx >= splitFiles.length) activeSplitIdx = splitFiles.length - 1;
          renderSplitQueue();
          if (splitFiles[activeSplitIdx]) splitRange.value = splitFiles[activeSplitIdx].range;
          updatePreview();
          return;
        }
        activeSplitIdx = idx;
        splitRange.value = f.range;
        renderSplitQueue();
        updatePreview();
      });
      splitFileList.appendChild(row);
    });
    updateGlobalStats();
  }

  async function addFilesToSplit(files) {
    setStatus(`Reading ${files.length} PDF${files.length === 1 ? "" : "s"}...`);
    try {
      for (const file of files) {
        const bytes = await file.arrayBuffer();
        const pdfjsDoc = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
        splitFiles.push({
          id: crypto.randomUUID(),
          name: file.name,
          size: file.size,
          bytes,
          pdfjsDoc,
          numPages: pdfjsDoc.numPages,
          outputPages: Array.from({ length: pdfjsDoc.numPages }, (_, i) => i),
          previewIdx: 0,
          range: pdfjsDoc.numPages > 1 ? `1-${pdfjsDoc.numPages}` : "1",
        });
      }
      if (activeSplitIdx === -1 && splitFiles.length) activeSplitIdx = 0;
      splitRange.value = splitFiles[activeSplitIdx].range;
      renderSplitQueue();
      updatePreview();
      setStatus(`Queued ${files.length} file${files.length === 1 ? "" : "s"} for splitting.`, "ok");
    } catch {
      setStatus("Could not read one or more PDFs (may be encrypted or corrupted).", "err");
    }
  }

  bindDropzone(splitDropzone, splitInput, addFilesToSplit);
  splitAddMore.addEventListener("click", () => splitInput.click());

  splitRange.addEventListener("input", () => {
    const current = splitFiles[activeSplitIdx];
    if (current) {
      current.previewIdx = 0;
      current.range = splitRange.value;
      updatePreview();
    }
  });

  document.querySelectorAll('input[name="split-mode"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      const isRange = radio.value === "range" && radio.checked;
      rangeInputWrap.classList.toggle("hidden", !isRange);
      const current = splitFiles[activeSplitIdx];
      if (current) {
        current.previewIdx = 0;
        updatePreview();
      }
    });
  });

  splitClear.addEventListener("click", () => {
    splitFiles = [];
    activeSplitIdx = -1;
    renderSplitQueue();
    setStatus("");
  });

  splitRun.addEventListener("click", async () => {
    const current = splitFiles[activeSplitIdx];
    if (!current) return;
    const mode = getSplitMode();

    splitRun.disabled = true;
    try {
      if (mode === "range") {
        const baseName = current.name.replace(/\.pdf$/i, "");
        const srcDoc = await PDFDocument.load(current.bytes);
        const indices = parsePageRanges(splitRange.value, current.numPages);
        setStatus(`Extracting ${indices.length} page${indices.length === 1 ? "" : "s"}...`);
        const outDoc = await PDFDocument.create();
        const copied = await outDoc.copyPages(srcDoc, indices);
        copied.forEach((p) => outDoc.addPage(p));
        const pdfBytes = await outDoc.save();
        const outName = `${baseName}-extracted.pdf`;
        triggerDownload(new Blob([pdfBytes], { type: "application/pdf" }), outName);
        setStatus(`Downloaded ${outName}.`, "ok");
      } else {
        setStatus("Creating ZIP archive locally...");
        const zip = new JSZip();
        for (const f of splitFiles) {
          const srcDoc = await PDFDocument.load(f.bytes);
          const baseName = f.name.replace(/\.pdf$/i, "");
          const pad = String(f.numPages).length;
          for (let i = 0; i < f.numPages; i++) {
            const single = await PDFDocument.create();
            const [page] = await single.copyPages(srcDoc, [i]);
            single.addPage(page);
            const pdfBytes = await single.save();
            const num = String(i + 1).padStart(pad, "0");
            zip.file(`${baseName}-page-${num}.pdf`, pdfBytes);
          }
        }
        const zipBlob = await zip.generateAsync({ type: "blob" });
        const zipName =
          splitFiles.length > 1
            ? "casperpdf-split-pages.zip"
            : `${current.name.replace(/\.pdf$/i, "")}-pages.zip`;
        triggerDownload(zipBlob, zipName);
        setStatus(`Downloaded ${zipName}.`, "ok");
      }
    } catch (err) {
      setStatus(err.message || "Failed to split PDF.", "err");
    } finally {
      splitRun.disabled = false;
    }
  });
})();

