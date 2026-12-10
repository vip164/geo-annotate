(function () {
  "use strict";

  const G = window.WeldGeom;
  const TOOL_NAMES = { select: "选择", line: "直线", ellipse: "椭圆", arc: "圆弧", rect: "矩形", magnify: "放大", measure: "测量" };
  const MEASURE_MAG = 5;
  const SNAP_LABELS = {
    endpoint: "端点", midpoint: "中点", intersection: "交点", center: "圆心",
    line: "直线", arc: "圆弧", ellipse: "椭圆", tangent: "切点",
  };
  const HISTORY_LIMIT = 50;
  const HANDLE_CURSOR = {
    n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize",
    ne: "nesw-resize", sw: "nesw-resize", nw: "nwse-resize", se: "nwse-resize",
    p1: "crosshair", p2: "crosshair",
    er: "ew-resize", el: "ew-resize", et: "ns-resize", eb: "ns-resize",
    as: "crosshair", ae: "crosshair", ac: "move", ix: "move",
  };

  const state = {
    layers: [],
    shapes: [],
    tool: "select",
    selection: null,
    zoom: 1,
    bounds: { x: 0, y: 0, w: 800, h: 600 },
    dirty: false,
    draft: null,
    ixFirstId: null,
    hoverId: null,
    snapPreview: null,
    previewPoint: null,
    previewEnd: null,
    measure: null,
    measureCursor: null,
    interaction: null,
    projectHandle: null,
    desktopPath: null,
    projectName: "未命名.annot",
    lastPointer: null,
    pointerSeen: false,
    seq: 1,
    snapEnabled: true,
  };
  const images = new Map();
  const measureHistory = [];
  let measureSeq = 0;
  let history = [];
  let historyIndex = -1;
  let savedHistoryIndex = -1;
  let raf = 0;

  const $ = (id) => document.getElementById(id);
  const toolbar = $("toolbar");
  const layerPanel = $("layerPanel");
  const layerList = $("layerList");
  const viewport = $("viewport");
  const canvas = $("view");
  const scroller = $("scroller");
  const spacer = $("spacer");
  const modal = $("modal");

  document.addEventListener("DOMContentLoaded", init);

  function init() {
    if (desktop()) {
      document.body.classList.add("desktop");
      $("titlebar").hidden = false;
      bindTitlebar();
    }
    bindChrome();
    bindPointer();
    bindKeys();
    bindDrop(toolbar);
    bindDrop(layerPanel);
    bindDrop(viewport);
    if (desktop()) {
      let closePrompt = false;
      desktop().onCloseRequest(async () => {
        if (closePrompt) return;
        closePrompt = true;
        try {
          if (await ensureSavedOrDiscard()) desktop().allowClose();
        } finally {
          closePrompt = false;
        }
      });
    } else {
      window.addEventListener("beforeunload", (event) => {
        if (!state.dirty) return;
        event.preventDefault();
        event.returnValue = "";
      });
    }
    new ResizeObserver(() => requestRender()).observe(viewport);
    const snapBox = $("snapEnabled");
    try {
      state.snapEnabled = localStorage.getItem("weld-annot-snap") !== "0";
    } catch (err) { /* keep snapping on */ }
    if (snapBox) {
      snapBox.checked = state.snapEnabled;
      snapBox.addEventListener("change", () => {
        state.snapEnabled = snapBox.checked;
        try { localStorage.setItem("weld-annot-snap", snapBox.checked ? "1" : "0"); } catch (err) { /* the choice still applies */ }
        if (!state.snapEnabled) state.snapPreview = null;
        setStatus(state.snapEnabled ? "已打开吸附" : "已关闭吸附");
        requestRender();
      });
    }
    renderLayers();
    syncProps();
    updateChrome();
    restoreSnapshot();
  }

  function bindChrome() {
    $("importImage").addEventListener("click", importImages);
    $("openProject").addEventListener("click", openProject);
    $("saveProject").addEventListener("click", () => saveProject());
    $("exportPng").addEventListener("click", exportPng);
    $("toolSelect").addEventListener("click", () => setTool("select"));
    $("toolLine").addEventListener("click", () => setTool("line"));
    $("toolEllipse").addEventListener("click", () => setTool("ellipse"));
    $("toolArc").addEventListener("click", () => setTool("arc"));
    $("toolRect").addEventListener("click", () => setTool("rect"));
    $("toolMagnify").addEventListener("click", () => setTool("magnify"));
    $("toolMeasure").addEventListener("click", () => setTool("measure"));
    $("clearMeasureHistory").addEventListener("click", clearMeasureHistory);
    $("exportEmf").addEventListener("click", exportEmf);
    $("copyVisio").addEventListener("click", copyEmfToVisio);
    $("zoomIn").addEventListener("click", () => zoomBy(1.1));
    $("zoomOut").addEventListener("click", () => zoomBy(1 / 1.1));
    $("zoomFit").addEventListener("click", fitWindow);
    $("zoomActual").addEventListener("click", zoomActual);
    $("undoChange").addEventListener("click", undo);
    $("redoChange").addEventListener("click", redo);
    $("copyShape").addEventListener("click", copySelected);
    $("deleteSel").addEventListener("click", deleteSelection);
    $("clearAll").addEventListener("click", clearAll);
    $("layerUp").addEventListener("click", () => swapLayer(1));
    $("layerDown").addEventListener("click", () => swapLayer(-1));
    $("layerTop").addEventListener("click", () => moveLayerEnd(true));
    $("layerBottom").addEventListener("click", () => moveLayerEnd(false));
    $("layerBackground").addEventListener("click", makeBackground);
    $("layerReplace").addEventListener("click", replaceSelectedImage);
    $("layerDelete").addEventListener("click", () => {
      const index = selectedLayerIndex();
      if (index >= 0) deleteLayer(state.layers[index].id);
    });
    $("applyGeom").addEventListener("click", applyGeometry);
    const applyStyleFromInput = () => {
      if ($("styleFieldset").disabled) return;
      applyStyle();
    };
    $("styleColor").addEventListener("change", applyStyleFromInput);
    $("styleLine").addEventListener("change", applyStyleFromInput);
    $("styleWidth").addEventListener("change", applyStyleFromInput);
    scroller.addEventListener("scroll", () => requestRender());
    scroller.addEventListener("wheel", onWheel, { passive: false });
  }

  function bindPointer() {
    scroller.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", (event) => {
      const interaction = state.interaction;
      if (!interaction || interaction.pointerId !== event.pointerId) return;
      restoreInteraction();
      state.interaction = null;
      syncBounds(eventPos(event));
      requestRender();
    });
    scroller.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      if (isScrollbar(event)) return;
      cancelCurrent();
    });
  }

  function bindKeys() {
    window.addEventListener("keydown", (event) => {
      if (!modal.hidden) return;
      const lower = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        if (lower === "s") { event.preventDefault(); saveProject(); return; }
        if (lower === "o") { event.preventDefault(); openProject(); return; }
        if (lower === "e") { event.preventDefault(); exportPng(); return; }
        if (lower === "z" || lower === "y") {
          if (isTyping(event.target) || isTyping(document.activeElement)) return;
          event.preventDefault();
          if (lower === "y" || event.shiftKey) redo();
          else undo();
          return;
        }
      }
      if (isTyping(event.target) || isTyping(document.activeElement)) return;
      if (event.key === "Escape") { event.preventDefault(); cancelCurrent(); return; }
      if (event.key === "Delete") { event.preventDefault(); deleteSelection(); return; }
      if (event.key === "Backspace") { event.preventDefault(); return; }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "+" || event.key === "=" || event.code === "NumpadAdd") {
        event.preventDefault();
        zoomBy(1.1);
        return;
      }
      if (event.key === "-" || event.key === "_" || event.code === "NumpadSubtract") {
        event.preventDefault();
        zoomBy(1 / 1.1);
        return;
      }
      if (event.key === "0") { event.preventDefault(); zoomActual(); return; }
      if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        nudgeSelection(event.key, event.shiftKey ? 10 : 1, event.repeat);
        return;
      }
      if (event.key === "Shift") refreshMeasureShift(true);
      if (event.shiftKey) return;
      if (lower === "v") setTool("select");
      else if (lower === "l") setTool("line");
      else if (lower === "e") setTool("ellipse");
      else if (lower === "a") setTool("arc");
      else if (lower === "r") setTool("rect");
      else if (lower === "g") setTool("magnify");
      else if (lower === "m") setTool("measure");
    });
    window.addEventListener("keyup", (event) => {
      if (event.key === "Shift") refreshMeasureShift(false);
    });
  }

  function bindDrop(element) {
    element.addEventListener("dragover", (event) => {
      if (![...event.dataTransfer.types].includes("Files")) return;
      event.preventDefault();
      element.classList.add("drop-target");
    });
    element.addEventListener("dragleave", () => element.classList.remove("drop-target"));
    element.addEventListener("drop", (event) => {
      event.preventDefault();
      element.classList.remove("drop-target");
      handleDrop(event.dataTransfer);
    });
  }

  function isTyping(element) {
    if (!element || element === document.body) return false;
    const tag = element.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || element.isContentEditable;
  }

  function uid(prefix) {
    return prefix + "-" + (state.seq++);
  }

  function bumpSeq() {
    let max = 1;
    const scan = (id) => {
      const match = String(id).match(/(\d+)\s*$/);
      if (match) max = Math.max(max, Number(match[1]) + 1);
    };
    state.layers.forEach((layer) => scan(layer.id));
    state.shapes.forEach((shape) => scan(shape.id));
    state.seq = Math.max(state.seq, max);
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function basename(path) {
    const parts = String(path || "").split(/[/\\]/);
    return parts[parts.length - 1] || "";
  }

  function absolutePathFromFile(file) {
    const candidates = [file && file.path, file && file.mozFullPath];
    for (const candidate of candidates) {
      if (G.isAbsolutePath(candidate)) return candidate;
    }
    return "";
  }

  function filePath(file, overridePath) {
    if (G.isAbsolutePath(overridePath)) return overridePath;
    return absolutePathFromFile(file) || (file && file.name) || "";
  }

  function isImageFile(file) {
    return Boolean(file && ((file.type && file.type.startsWith("image/")) || /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name)));
  }

  function desktop() {
    return window.weldDesktop || null;
  }

  function desktopFilePath(file) {
    const api = desktop();
    if (!api || !file) return "";
    try {
      const found = api.pathForFile(file);
      return G.isAbsolutePath(found) ? found : "";
    } catch (err) {
      return "";
    }
  }

  function canUsePicker(kind) {
    if (!window.isSecureContext || typeof window[kind] !== "function") return false;
    try {
      return window.top === window.self;
    } catch (err) {
      return false;
    }
  }

  function markDirty() {
    if (state.dirty) return;
    state.dirty = true;
    updateChrome();
  }

  function commitChange() {
    state.dirty = true;
    pushHistory();
    updateChrome();
  }

  function snapshotNow() {
    const imageRefs = {};
    images.forEach((stored, id) => { imageRefs[id] = stored; });
    return {
      layers: clone(state.layers),
      shapes: clone(state.shapes),
      images: imageRefs,
      projectName: state.projectName,
    };
  }

  function pushHistory() {
    const snap = snapshotNow();
    history = history.slice(0, historyIndex + 1);
    history.push(snap);
    while (history.length > HISTORY_LIMIT) {
      const dropped = history.shift();
      historyIndex -= 1;
      if (savedHistoryIndex >= 0) savedHistoryIndex -= 1;
      releaseSnapshot(dropped);
    }
    historyIndex = history.length - 1;
  }

  function releaseSnapshot(snap) {
    if (!snap || !snap.images) return;
    Object.keys(snap.images).forEach((id) => releaseStored(snap.images[id]));
  }

  function releaseStored(stored) {
    if (!stored || !stored.url) return;
    const live = Array.from(images.values()).includes(stored);
    const kept = history.some((entry) => entry.images && Object.keys(entry.images).some((id) => entry.images[id] === stored));
    if (!live && !kept) URL.revokeObjectURL(stored.url);
  }

  function resetHistory(clean) {
    history = [snapshotNow()];
    historyIndex = 0;
    savedHistoryIndex = clean ? 0 : -1;
    state.dirty = !clean;
    updateChrome();
  }

  function restoreHistory(index) {
    const snap = history[index];
    if (!snap) return;
    state.layers = clone(snap.layers);
    state.shapes = clone(snap.shapes);
    state.projectName = snap.projectName;
    images.clear();
    Object.keys(snap.images || {}).forEach((id) => images.set(id, snap.images[id]));
    state.selection = null;
    state.draft = null;
    state.interaction = null;
    state.hoverId = null;
    state.snapPreview = null;
    state.previewPoint = null;
    state.previewEnd = null;
    state.dirty = index !== savedHistoryIndex;
    bumpSeq();
    syncBounds(anchorPoint());
    renderLayers();
    syncProps();
    updateChrome();
    requestRender();
  }

  function undo() {
    if (historyIndex <= 0) return;
    historyIndex -= 1;
    restoreHistory(historyIndex);
    setStatus("已撤销");
  }

  function redo() {
    if (historyIndex >= history.length - 1) return;
    historyIndex += 1;
    restoreHistory(historyIndex);
    setStatus("已重做");
  }

  function rememberSaved() {
    if (historyIndex < 0) pushHistory();
    if (history[historyIndex]) history[historyIndex].projectName = state.projectName;
    savedHistoryIndex = historyIndex;
    state.dirty = false;
    updateChrome();
  }

  function setStatus(text) {
    $("statusMsg").textContent = text;
  }

  function selectedItems() {
    const items = [];
    (state.selection || []).forEach((item) => {
      if (item.kind === "shape") {
        const obj = state.shapes.find((shape) => shape.id === item.id);
        if (obj) items.push({ kind: "shape", obj });
      } else if (item.kind === "layer") {
        const obj = state.layers.find((layer) => layer.id === item.id);
        if (obj) items.push({ kind: "layer", obj });
      }
    });
    if (state.selection && items.length !== state.selection.length) {
      state.selection = items.length ? items.map((item) => ({ kind: item.kind, id: item.obj.id })) : null;
    }
    return items;
  }

  function selectedObject() {
    const items = selectedItems();
    return items.length === 1 ? items[0] : null;
  }

  function selectedLayerIndex() {
    const items = selectedItems();
    if (items.length !== 1 || items[0].kind !== "layer") return -1;
    return state.layers.findIndex((layer) => layer.id === items[0].obj.id);
  }

  function selectOnly(kind, id) {
    if (kind === "layer" && layerById(id) && layerById(id).locked) return;
    state.selection = [{ kind, id }];
  }

  function isSelected(kind, id) {
    return Boolean(state.selection && state.selection.some((item) => item.kind === kind && item.id === id));
  }

  function toggleSelection(kind, id) {
    const layer = kind === "layer" ? layerById(id) : null;
    if (layer && layer.locked && !isSelected(kind, id)) return;
    const list = (state.selection || []).slice();
    const index = list.findIndex((item) => item.kind === kind && item.id === id);
    if (index >= 0) list.splice(index, 1);
    else list.push({ kind, id });
    state.selection = list.length ? list : null;
  }

  function snapGuides(excludeIds) {
    const guides = [];
    state.shapes.forEach((shape) => {
      if (excludeIds && excludeIds.has(shape.id)) return;
      guides.push(shape);
    });
    state.layers.forEach((layer) => {
      if (excludeIds && excludeIds.has(layer.id)) return;
      G.layerEdgeLines(layer).forEach((edge) => guides.push(edge));
    });
    return guides;
  }

  function showSnap(hit) {
    state.snapPreview = hit && hit.kind ? hit : null;
    return hit;
  }

  function snapLabel(hit) {
    return hit && hit.kind ? "吸附到" + (SNAP_LABELS[hit.kind] || "目标") : "";
  }

  function useSnap() {
    return state.snapEnabled !== false;
  }

  function snapPoint(shapes, x, y, zoom, options) {
    if (!useSnap()) return null;
    return G["snapPoint"](shapes, x, y, zoom, options);
  }

  function snapAlongAxis(shapes, x0, y0, x1, y1, zoom, options) {
    if (!useSnap()) return null;
    return G["snapAlongAxis"](shapes, x0, y0, x1, y1, zoom, options);
  }

  function snapArcRadius(cx, cy, x, y, shapes, zoom, options) {
    if (!useSnap()) return null;
    return G["snapArcRadius"](cx, cy, x, y, shapes, zoom, options);
  }

  function snapArcEnd(cx, cy, r, x, y, shapes, zoom, options) {
    if (!useSnap()) return null;
    return G["snapArcEnd"](cx, cy, r, x, y, shapes, zoom, options);
  }

  function snapEllipseRadii(cx, cy, rx, ry, shapes, zoom, circle) {
    if (!useSnap()) return null;
    return G["snapEllipseRadii"](cx, cy, rx, ry, shapes, zoom, circle);
  }

  function snapMove(movingShapes, movingLayers, otherShapes, zoom) {
    if (!useSnap()) return null;
    return G["snapMove"](movingShapes, movingLayers, otherShapes, zoom);
  }

  function objectLabel(sel) {
    if (sel.kind === "layer") return "图片 · " + (basename(sel.obj.path) || "未命名");
    if (sel.obj.type === "line") return "直线";
    if (sel.obj.type === "arc") return "圆弧";
    if (sel.obj.type === "ellipse") return "椭圆";
    if (sel.obj.type === "rect") return "矩形";
    if (sel.obj.type === "magnify") return "放大";
    return "交点";
  }

  function currentHint() {
    if (state.tool === "select") return "悬停圆弧可拖半径，悬停圆心可移动。方向键微调 1 像素，Shift 为 10 像素。空白处拖出矩形可框选。";
    if (state.tool === "line") return "按住向外拖动生成直线。单击已有直线显示控制柄。靠近端点、交点会吸附。Shift 锁定水平或竖直。";
    if (state.tool === "ellipse") return "按下定圆心，拖到外接矩形一角后松开。靠近直线会贴边。Shift 画正圆。过小不生成。";
    if (state.tool === "rect") return "从一角拖到对角后松开。Shift 画正方形。宽或高小于 1 像素不生成。";
    if (state.tool === "magnify") return "拖出要放大的区域。松开后拖动放大图改变位置，拖动小框移动取景。几何里改倍幅，样式里改线条颜色。";
    if (state.tool === "measure") return "依次点两个点，得到像素距离。Shift 把第二点锁在水平或竖直方向。Esc 取消。";
    if (state.draft && state.draft.type === "arc" && state.draft.step >= 2) {
      return "第 3 下只取终点方位角，半径不变。终点靠近直线或圆弧时会吸到交点。只生成劣弧。";
    }
    if (state.draft && state.draft.type === "arc") {
      return "第 2 下确定半径和起始角。半径接近到直线或另一段圆弧的距离时会贴成相切。";
    }
    return "第 1 下定圆心。靠近端点、中点或两线交点 10 屏幕像素内会吸附，交点可以在延长线上。";
  }

  function updateChrome() {
    $("statusTool").textContent = "工具：" + TOOL_NAMES[state.tool];
    $("statusHint").textContent = currentHint();
    const projectLabel = $("projectLabel");
    projectLabel.textContent = state.projectName + (state.dirty ? " · 未保存" : "");
    projectLabel.classList.toggle("unsaved", state.dirty);
    document.title = (state.dirty ? "● " : "") + state.projectName;
    document.querySelectorAll("[data-tool]").forEach((button) => {
      const on = button.dataset.tool === state.tool;
      button.classList.toggle("active", on);
      button.setAttribute("aria-pressed", on ? "true" : "false");
    });
    $("zoomLabel").textContent = Math.round(state.zoom * 100) + "%";
    $("measureBox").hidden = state.tool !== "measure";
    updateActionButtons();
  }

  function updateActionButtons() {
    const index = selectedLayerIndex();
    const layer = index >= 0 ? state.layers[index] : null;
    const editable = layer && !layer.locked;
    $("layerUp").disabled = !editable || index === state.layers.length - 1;
    $("layerDown").disabled = !editable || index === 0;
    $("layerTop").disabled = !editable || index === state.layers.length - 1;
    $("layerBottom").disabled = !editable || index === 0;
    $("layerBackground").disabled = !editable || layer.isBackground;
    $("layerReplace").disabled = !editable;
    $("layerDelete").disabled = !editable;
    const items = selectedItems();
    $("copyShape").disabled = !items.length;
    $("deleteSel").disabled = !items.length;
    const undoButton = $("undoChange");
    const redoButton = $("redoChange");
    if (undoButton) undoButton.disabled = historyIndex <= 0;
    if (redoButton) redoButton.disabled = historyIndex < 0 || historyIndex >= history.length - 1;
    const menuUndo = $("menuUndo");
    const menuRedo = $("menuRedo");
    const menuCopy = $("menuCopy");
    const menuDelete = $("menuDelete");
    if (menuUndo) menuUndo.disabled = historyIndex <= 0;
    if (menuRedo) menuRedo.disabled = historyIndex < 0 || historyIndex >= history.length - 1;
    if (menuCopy) menuCopy.disabled = !items.length;
    if (menuDelete) menuDelete.disabled = !items.length;
  }

  function closeTitleMenus() {
    document.querySelectorAll(".title-dropdown").forEach((menu) => { menu.hidden = true; });
    document.querySelectorAll(".title-menu-btn").forEach((button) => button.classList.remove("open"));
  }

  function bindTitlebar() {
    const commands = {
      open: () => openProject(),
      save: () => saveProject(),
      exportPng: () => exportPng(),
      exportEmf: () => exportEmf(),
      copyVisio: () => copyEmfToVisio(),
      undo: () => undo(),
      redo: () => redo(),
      copy: () => copySelected(),
      delete: () => deleteSelection(),
      zoomIn: () => zoomBy(1.1),
      zoomOut: () => zoomBy(1 / 1.1),
      zoomFit: () => fitWindow(),
      zoomActual: () => zoomActual(),
      help: () => openModal({
        title: "快捷键",
        message: "选择 V，直线 L，椭圆 E，圆弧 A，矩形 R，放大 G，测量 M。Ctrl+O 打开，Ctrl+S 保存，Ctrl+Z 撤销，Ctrl+Y 重做。+ / - / 0 缩放。Delete 删除。",
        buttons: [{ id: "ok", label: "好", primary: true }],
      }),
    };
    document.querySelectorAll(".title-menu-btn").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        const dropdown = button.parentElement.querySelector(".title-dropdown");
        const willOpen = dropdown.hidden;
        closeTitleMenus();
        dropdown.hidden = !willOpen;
        button.classList.toggle("open", willOpen);
      });
    });
    document.querySelectorAll(".title-dropdown button").forEach((button) => {
      button.addEventListener("click", () => {
        const run = commands[button.dataset.cmd];
        closeTitleMenus();
        if (run) run();
      });
    });
    document.addEventListener("pointerdown", (event) => {
      if (!event.target.closest(".title-menu")) closeTitleMenus();
    });
    window.addEventListener("blur", closeTitleMenus);
  }

  function contentShapes() {
    const shapes = state.shapes.slice();
    if (state.draft && state.draft.type === "rect") {
      const box = G.rectangleFromCorners(state.draft.x1, state.draft.y1, state.draft.x2, state.draft.y2, false);
      shapes.push(Object.assign({ type: "rect" }, box, { lineWidth: G.DEFAULT_STYLE.rect.lineWidth }));
    }
    if (state.draft && state.draft.type === "line") {
      shapes.push({
        type: "line",
        x1: state.draft.x1,
        y1: state.draft.y1,
        x2: state.draft.x2,
        y2: state.draft.y2,
        lineWidth: G.DEFAULT_STYLE.line.lineWidth,
      });
    }
    return shapes;
  }

  function sameRect(a, b) {
    return Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6 && Math.abs(a.w - b.w) < 1e-6 && Math.abs(a.h - b.h) < 1e-6;
  }

  function syncSpacer() {
    spacer.style.width = Math.max(1, state.bounds.w * state.zoom) + "px";
    spacer.style.height = Math.max(1, state.bounds.h * state.zoom) + "px";
  }

  function syncBounds(anchor) {
    const next = G.computeCanvasBounds(state.layers, contentShapes());
    const sx = anchor && Number.isFinite(anchor.sx) ? anchor.sx : scroller.clientWidth / 2;
    const sy = anchor && Number.isFinite(anchor.sy) ? anchor.sy : scroller.clientHeight / 2;
    const world = G.worldFromScreen(state.bounds, scroller.scrollLeft, scroller.scrollTop, state.zoom, sx, sy);
    const changed = !sameRect(state.bounds, next);
    state.bounds = next;
    syncSpacer();
    if (changed) {
      scroller.scrollLeft = (world.x - next.x) * state.zoom - sx;
      scroller.scrollTop = (world.y - next.y) * state.zoom - sy;
    }
  }

  function anchorPoint() {
    if (state.pointerSeen && state.lastPointer) return state.lastPointer;
    return { sx: scroller.clientWidth / 2, sy: scroller.clientHeight / 2 };
  }

  function zoomBy(factor) {
    const anchor = anchorPoint();
    applyZoom(state.zoom * factor, anchor.sx, anchor.sy);
  }

  function applyZoom(next, sx, sy) {
    const result = G.zoomScroll(state.bounds, scroller.scrollLeft, scroller.scrollTop, state.zoom, next, sx, sy);
    state.zoom = result.zoom;
    syncSpacer();
    scroller.scrollLeft = result.scrollLeft;
    scroller.scrollTop = result.scrollTop;
    updateChrome();
    requestRender();
  }

  function zoomActual() {
    state.bounds = G.computeCanvasBounds(state.layers, contentShapes());
    state.zoom = 1;
    syncSpacer();
    scroller.scrollLeft = 0;
    scroller.scrollTop = 0;
    updateChrome();
    requestRender();
  }

  function fitWindow() {
    state.bounds = G.computeCanvasBounds(state.layers, contentShapes());
    const apply = () => {
      const width = scroller.clientWidth;
      const height = scroller.clientHeight;
      if (width < 20 || height < 20 || state.bounds.w <= 0 || state.bounds.h <= 0) return;
      state.zoom = G.clamp(Math.min(width / state.bounds.w, height / state.bounds.h), G.MIN_ZOOM, G.MAX_ZOOM);
      syncSpacer();
      scroller.scrollLeft = 0;
      scroller.scrollTop = 0;
    };
    apply();
    apply();
    updateChrome();
    requestRender();
  }

  function onWheel(event) {
    event.preventDefault();
    let delta = event.deltaY;
    if (event.deltaMode === 1) delta *= 16;
    else if (event.deltaMode === 2) delta *= scroller.clientHeight;
    if (!delta) return;
    const rect = scroller.getBoundingClientRect();
    const sx = event.clientX - rect.left;
    const sy = event.clientY - rect.top;
    state.pointerSeen = true;
    state.lastPointer = { sx, sy };
    applyZoom(state.zoom * Math.exp(-delta * 0.0015), sx, sy);
  }

  function requestRender() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      render();
    });
  }

  function render() {
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    if (width < 2 || height < 2) return;
    const dpr = window.devicePixelRatio || 1;
    const bitmapW = Math.max(1, Math.round(width * dpr));
    const bitmapH = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== bitmapW || canvas.height !== bitmapH) {
      canvas.width = bitmapW;
      canvas.height = bitmapH;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#d5dae1";
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, scroller.clientWidth, scroller.clientHeight);
    ctx.clip();
    ctx.translate(-scroller.scrollLeft, -scroller.scrollTop);
    ctx.scale(state.zoom, state.zoom);
    ctx.translate(-state.bounds.x, -state.bounds.y);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(state.bounds.x, state.bounds.y, state.bounds.w, state.bounds.h);
    ctx.imageSmoothingEnabled = state.zoom < 1;
    ctx.imageSmoothingQuality = "high";
    state.layers.forEach((layer) => drawLayer(ctx, layer));
    state.shapes.forEach((shape) => {
      if (shape.type === "magnify") {
        drawMagnify(ctx, shape);
        return;
      }
      if (haloColor(shape)) drawHalo(ctx, shape, haloColor(shape));
      drawShape(ctx, shape);
    });
    drawDraft(ctx);
    drawMeasure(ctx);
    ctx.restore();
    drawScreenChrome(ctx);
    drawLoupe();
  }

  function haloColor(shape) {
    if (shape.id === state.ixFirstId) return "rgba(234, 88, 12, 0.95)";
    const selected = isSelected("shape", shape.id);
    if (selected) return "rgba(37, 99, 235, 0.9)";
    if (state.hoverId === shape.id) return "rgba(37, 99, 235, 0.45)";
    return "";
  }

  function drawHalo(ctx, shape, color) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = (Number(shape.lineWidth) || 2) + 3;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.setLineDash([]);
    traceShape(ctx, shape);
    ctx.stroke();
    ctx.restore();
  }

  function magnifyFromDraft(draft) {
    const box = G.rectangleFromCorners(draft.x1, draft.y1, draft.x2, draft.y2, Boolean(draft.square));
    if (!(box.w > 0) || !(box.h > 0)) return null;
    const scale = 3;
    const gap = Math.max(16, box.w * 0.35);
    return Object.assign({
      type: "magnify",
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      vx: box.x + box.w + gap,
      vy: box.y + (box.h - box.h * scale) / 2,
      scale,
    }, G.DEFAULT_STYLE.magnify);
  }

  function magnifyPart(shape, x, y) {
    const view = G.magnifyViewBox(shape);
    if (G.pointInRect(x, y, view)) return "view";
    if (G.pointInRect(x, y, { x: shape.x, y: shape.y, w: shape.w, h: shape.h })) return "source";
    return "both";
  }

  function beginMagnifyMove(event, pos, shape) {
    state.interaction = {
      mode: "magnify-move",
      id: shape.id,
      part: magnifyPart(shape, pos.world.x, pos.world.y),
      orig: clone(shape),
      startWorld: pos.world,
      startScreen: pos,
      pointerId: event.pointerId,
    };
    capture(event);
  }

  function magnifyPicture(shape) {
    const view = G.magnifyViewBox(shape);
    if (!(shape.w > 1) || !(shape.h > 1) || !(view.w > 1) || !(view.h > 1)) return null;
    const maxEdge = 1600;
    let pw = Math.max(1, Math.round(view.w));
    let ph = Math.max(1, Math.round(view.h));
    const limit = Math.max(pw, ph);
    if (limit > maxEdge) {
      const fit = maxEdge / limit;
      pw = Math.max(1, Math.round(pw * fit));
      ph = Math.max(1, Math.round(ph * fit));
    }
    const board = document.createElement("canvas");
    board.width = pw;
    board.height = ph;
    const ctx = board.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.scale(pw / shape.w, ph / shape.h);
    ctx.translate(-shape.x, -shape.y);
    state.layers.forEach((layer) => drawLayer(ctx, layer));
    state.shapes.forEach((other) => {
      if (other.type === "magnify") return;
      drawShape(ctx, other);
    });
    const pixels = ctx.getImageData(0, 0, pw, ph);
    return {
      x: view.x,
      y: view.y,
      width: view.w,
      height: view.h,
      pixelWidth: pw,
      pixelHeight: ph,
      rgba: pixels.data,
    };
  }

  function drawMagnify(ctx, shape) {
    const view = G.magnifyViewBox(shape);
    const source = { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
    const strokeMarked = (draw) => {
      ctx.save();
      ctx.lineCap = "butt";
      ctx.lineJoin = "miter";
      ctx.setLineDash(G.dashPattern(shape.lineStyle, shape.lineWidth));
      ctx.lineWidth = (Number(shape.lineWidth) || 2) + 1.5;
      ctx.strokeStyle = "rgba(15, 23, 42, 0.45)";
      draw();
      ctx.lineWidth = shape.lineWidth;
      ctx.strokeStyle = shape.color;
      draw();
      ctx.restore();
    };
    strokeMarked(() => {
      G.magnifyLinks(shape).forEach((link) => {
        ctx.beginPath();
        ctx.moveTo(link[0], link[1]);
        ctx.lineTo(link[2], link[3]);
        ctx.stroke();
      });
    });
    ctx.save();
    ctx.beginPath();
    ctx.rect(view.x, view.y, view.w, view.h);
    ctx.clip();
    ctx.translate(view.x, view.y);
    ctx.scale(G.magnifyScale(shape), G.magnifyScale(shape));
    ctx.translate(-shape.x, -shape.y);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    state.layers.forEach((layer) => drawLayer(ctx, layer));
    state.shapes.forEach((other) => {
      if (other.type === "magnify") return;
      drawShape(ctx, other);
    });
    ctx.restore();
    if (isSelected("shape", shape.id)) {
      ctx.save();
      ctx.strokeStyle = "rgba(37, 99, 235, 0.9)";
      ctx.lineWidth = (Number(shape.lineWidth) || 2) + 3;
      ctx.setLineDash([]);
      ctx.strokeRect(source.x, source.y, source.w, source.h);
      ctx.strokeRect(view.x, view.y, view.w, view.h);
      ctx.restore();
    }
    strokeMarked(() => {
      ctx.strokeRect(source.x, source.y, source.w, source.h);
      ctx.strokeRect(view.x, view.y, view.w, view.h);
    });
    const scale = G.magnifyScale(shape);
    ctx.save();
    ctx.font = (13 / state.zoom) + "px sans-serif";
    const text = "×" + scale;
    const pad = 6 / state.zoom;
    const boxW = ctx.measureText(text).width + pad * 2;
    const boxH = 18 / state.zoom;
    const badgeX = view.x + view.w - boxW;
    const badgeY = view.y - boxH - 3 / state.zoom;
    ctx.fillStyle = "#111111";
    ctx.fillRect(badgeX, badgeY, boxW, boxH);
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, badgeX + boxW / 2, badgeY + boxH / 2);
    ctx.restore();
  }

  function drawShape(ctx, shape) {
    ctx.save();
    ctx.strokeStyle = shape.color;
    ctx.lineWidth = shape.lineWidth;
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
    ctx.setLineDash(G.dashPattern(shape.lineStyle, shape.lineWidth));
    traceShape(ctx, shape);
    ctx.stroke();
    ctx.restore();
  }

  function traceShape(ctx, shape) {
    if (shape.type === "line") {
      ctx.beginPath();
      ctx.moveTo(shape.x1, shape.y1);
      ctx.lineTo(shape.x2, shape.y2);
      return;
    }
    if (shape.type === "arc") {
      const params = G.arcRenderParams(shape.startAngle, shape.endAngle);
      ctx.beginPath();
      if (params.sweep > 0 && shape.r > 0) {
        ctx.arc(shape.cx, shape.cy, shape.r, G.rad(params.start), G.rad(params.end), params.anticlockwise);
      }
      return;
    }
    if (shape.type === "ellipse") {
      ctx.beginPath();
      if (shape.rx > 0 && shape.ry > 0) ctx.ellipse(shape.cx, shape.cy, shape.rx, shape.ry, 0, 0, Math.PI * 2);
      return;
    }
    if (shape.type === "rect") {
      ctx.beginPath();
      if (shape.w > 0 && shape.h > 0) ctx.rect(shape.x, shape.y, shape.w, shape.h);
      return;
    }
    const marker = G.markerMetrics(shape.lineWidth);
    ctx.beginPath();
    ctx.arc(shape.x, shape.y, marker.radius, 0, Math.PI * 2);
    ctx.moveTo(shape.x - marker.arm, shape.y);
    ctx.lineTo(shape.x + marker.arm, shape.y);
    ctx.moveTo(shape.x, shape.y - marker.arm);
    ctx.lineTo(shape.x, shape.y + marker.arm);
  }

  function drawLayer(ctx, layer) {
    const stored = images.get(layer.id);
    if (stored && stored.image && stored.image.naturalWidth) {
      ctx.drawImage(stored.image, layer.x, layer.y, layer.width, layer.height);
      return;
    }
    ctx.save();
    ctx.fillStyle = layer.pending ? "#eef2f6" : "#f3f4f6";
    ctx.fillRect(layer.x, layer.y, layer.width, layer.height);
    ctx.strokeStyle = "#9aa3af";
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(layer.x + 0.5, layer.y + 0.5, Math.max(0, layer.width - 1), Math.max(0, layer.height - 1));
    ctx.setLineDash([]);
    ctx.fillStyle = "#4b5563";
    ctx.font = Math.max(14, Math.min(72, Math.min(layer.width, layer.height) / 12)) + "px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(layer.pending ? "正在加载" : "图片缺失", layer.x + layer.width / 2, layer.y + layer.height / 2);
    ctx.restore();
  }

  function drawDraft(ctx) {
    if (state.draft && state.draft.type === "line") {
      drawShape(ctx, Object.assign({ type: "line" }, state.draft, G.DEFAULT_STYLE.line));
      return;
    }
    if (state.draft && state.draft.type === "magnify") {
      const preview = magnifyFromDraft(state.draft);
      if (preview) drawMagnify(ctx, preview);
      return;
    }
    if (state.draft && state.draft.type === "rect") {
      const box = G.rectangleFromCorners(state.draft.x1, state.draft.y1, state.draft.x2, state.draft.y2, false);
      if (box.w > 0 && box.h > 0) {
        drawShape(ctx, Object.assign({ type: "rect" }, box, G.DEFAULT_STYLE.rect));
      }
      return;
    }
    if (state.draft && state.draft.type === "ellipse") {
      const draft = state.draft;
      if (draft.rx > 0 && draft.ry > 0) {
        drawShape(ctx, Object.assign({ type: "ellipse", cx: draft.cx, cy: draft.cy, rx: draft.rx, ry: draft.ry }, G.DEFAULT_STYLE.ellipse));
        ctx.save();
        ctx.strokeStyle = "rgba(124, 58, 237, 0.45)";
        ctx.lineWidth = 1;
        ctx.setLineDash(G.dashPattern("dashed", 1));
        ctx.strokeRect(draft.cx - draft.rx, draft.cy - draft.ry, draft.rx * 2, draft.ry * 2);
        ctx.restore();
      }
      ctx.save();
      ctx.strokeStyle = G.DEFAULT_STYLE.ellipse.color;
      ctx.lineWidth = 1;
      const mark = 6 / state.zoom;
      ctx.beginPath();
      ctx.moveTo(draft.cx - mark, draft.cy);
      ctx.lineTo(draft.cx + mark, draft.cy);
      ctx.moveTo(draft.cx, draft.cy - mark);
      ctx.lineTo(draft.cx, draft.cy + mark);
      ctx.stroke();
      ctx.restore();
      return;
    }
    if (!state.draft || state.draft.type !== "arc") return;
    ctx.save();
    ctx.strokeStyle = G.DEFAULT_STYLE.arc.color;
    ctx.lineWidth = 1;
    const mark = 6 / state.zoom;
    ctx.beginPath();
    ctx.moveTo(state.draft.cx - mark, state.draft.cy);
    ctx.lineTo(state.draft.cx + mark, state.draft.cy);
    ctx.moveTo(state.draft.cx, state.draft.cy - mark);
    ctx.lineTo(state.draft.cx, state.draft.cy + mark);
    ctx.stroke();
    ctx.restore();
    if (state.draft.step >= 2 && state.previewEnd != null) {
      ctx.save();
      ctx.strokeStyle = "rgba(22, 163, 74, 0.35)";
      ctx.lineWidth = 1;
      ctx.setLineDash(G.dashPattern("dashed", 1));
      ctx.beginPath();
      ctx.arc(state.draft.cx, state.draft.cy, state.draft.r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      drawShape(ctx, Object.assign({
        type: "arc",
        cx: state.draft.cx,
        cy: state.draft.cy,
        r: state.draft.r,
        startAngle: state.draft.startAngle,
        endAngle: state.previewEnd,
      }, G.DEFAULT_STYLE.arc));
    } else if (state.draft.step === 1 && state.previewPoint) {
      ctx.save();
      ctx.strokeStyle = "rgba(22, 163, 74, 0.85)";
      ctx.lineWidth = 1;
      ctx.setLineDash(G.dashPattern("dashed", 1));
      ctx.beginPath();
      ctx.moveTo(state.draft.cx, state.draft.cy);
      ctx.lineTo(state.previewPoint.x, state.previewPoint.y);
      ctx.stroke();
      ctx.restore();
    }
  }

  function strokeMeasureLine(ctx, a, b, color, dashed, zoom) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1.25 / zoom;
    ctx.setLineDash(dashed ? [5 / zoom, 4 / zoom] : []);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }

  function drawMeasure(ctx, zoom) {
    if (state.tool !== "measure") return;
    const scale = zoom || state.zoom;
    const activeId = state.measure && state.measure.historyId;
    measureHistory.forEach((item) => {
      if (item.id === activeId) return;
      strokeMeasureLine(ctx, item.a, item.b, "rgba(15, 118, 110, 0.55)", false, scale);
      ctx.save();
      ctx.fillStyle = "#0f766e";
      ctx.font = (13 / scale) + "px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText(item.length.toFixed(2) + " px", (item.a.x + item.b.x) / 2, (item.a.y + item.b.y) / 2 - 6 / scale);
      ctx.restore();
    });
    if (!state.measure) return;
    const a = state.measure.a;
    const b = state.measure.b || state.measureCursor;
    if (!a || !b) return;
    const length = G.lineLength(a.x, a.y, b.x, b.y);
    ctx.save();
    strokeMeasureLine(ctx, a, b, "#111111", !state.measure.b, scale);
    ctx.strokeStyle = "#111111";
    ctx.fillStyle = "#111111";
    ctx.lineWidth = 1.25 / scale;
    ctx.setLineDash([]);
    const mark = 4 / scale;
    [a, b].forEach((point) => {
      ctx.beginPath();
      ctx.moveTo(point.x - mark, point.y);
      ctx.lineTo(point.x + mark, point.y);
      ctx.moveTo(point.x, point.y - mark);
      ctx.lineTo(point.x, point.y + mark);
      ctx.stroke();
    });
    ctx.font = (13 / scale) + "px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(length.toFixed(2) + " px", (a.x + b.x) / 2, (a.y + b.y) / 2 - 6 / scale);
    ctx.restore();
  }

  function drawLoupe() {
    const loupe = $("measureLoupe");
    const coord = $("measureCoord");
    if (!loupe || state.tool !== "measure") return;
    const cssW = loupe.clientWidth || 240;
    const cssH = Math.round(cssW * 168 / 240);
    const dpr = window.devicePixelRatio || 1;
    const bitmapW = Math.max(1, Math.round(cssW * dpr));
    const bitmapH = Math.max(1, Math.round(cssH * dpr));
    if (loupe.width !== bitmapW || loupe.height !== bitmapH) {
      loupe.width = bitmapW;
      loupe.height = bitmapH;
    }
    const ctx = loupe.getContext("2d");
    const world = state.measureCursor;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, cssW, cssH);
    if (world) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, cssW, cssH);
      ctx.clip();
      ctx.translate(cssW / 2, cssH / 2);
      ctx.scale(MEASURE_MAG, MEASURE_MAG);
      ctx.translate(-world.x, -world.y);
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(state.bounds.x, state.bounds.y, state.bounds.w, state.bounds.h);
      state.layers.forEach((layer) => drawLayer(ctx, layer));
      state.shapes.forEach((shape) => drawShape(ctx, shape));
      drawMeasure(ctx, MEASURE_MAG);
      ctx.restore();
      coord.textContent = "[" + world.x.toExponential(4) + ", " + world.y.toExponential(4) + "]";
    }
    ctx.strokeStyle = "rgba(20, 20, 20, 0.85)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cssW / 2, 0);
    ctx.lineTo(cssW / 2, cssH);
    ctx.moveTo(0, cssH / 2);
    ctx.lineTo(cssW, cssH / 2);
    ctx.stroke();
  }

  function updateMeasureReadout() {
    const readout = $("measureReadout");
    if (!readout) return;
    if (!state.measure) {
      readout.textContent = "点第一个点";
      return;
    }
    const end = state.measure.b || state.measureCursor;
    if (!end) {
      readout.textContent = "点第二个点";
      return;
    }
    readout.textContent = "像素长 " + G.lineLength(state.measure.a.x, state.measure.a.y, end.x, end.y).toFixed(2);
  }

  function renderMeasureHistory() {
    const list = $("measureHistory");
    if (!list) return;
    list.replaceChildren();
    if (!measureHistory.length) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "还没有测量";
      list.appendChild(empty);
      return;
    }
    orderedMeasureHistory().forEach((item) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = item.seq + ". " + item.length.toFixed(2) + " px";
      if (state.measure && state.measure.historyId === item.id) button.classList.add("active");
      button.addEventListener("click", () => {
        state.measure = { a: { x: item.a.x, y: item.a.y }, b: { x: item.b.x, y: item.b.y }, historyId: item.id };
        renderMeasureHistory();
        updateMeasureReadout();
        setStatus("查看历史测量 " + item.length.toFixed(2) + " px");
        requestRender();
      });
      list.appendChild(button);
    });
  }

  function orderedMeasureHistory() {
    return measureHistory.slice().sort((a, b) => a.seq - b.seq);
  }

  function measurePoint(pos, shift) {
    state.measureRaw = { x: pos.world.x, y: pos.world.y };
    const anchor = shift && state.measure && state.measure.a && !state.measure.b ? state.measure.a : null;
    if (anchor) {
      const locked = G.lockAxis(anchor.x, anchor.y, pos.world.x, pos.world.y);
      const hit = snapAlongAxis(snapGuides(), anchor.x, anchor.y, locked.x, locked.y, state.zoom);
      showSnap(hit);
      return hit ? { x: hit.x, y: hit.y } : { x: locked.x, y: locked.y };
    }
    const snap = snapPoint(snapGuides(), pos.world.x, pos.world.y, state.zoom);
    showSnap(snap);
    return snap ? { x: snap.x, y: snap.y } : { x: pos.world.x, y: pos.world.y };
  }

  function refreshMeasureShift(shift) {
    if (state.tool !== "measure" || !state.measureRaw) return;
    state.measureCursor = measurePoint({ world: state.measureRaw }, shift);
    updateMeasureReadout();
    requestRender();
  }

  function clearMeasureHistory() {
    measureHistory.length = 0;
    if (state.measure && state.measure.historyId) state.measure = null;
    renderMeasureHistory();
    updateMeasureReadout();
    setStatus("已清除历史测量");
    requestRender();
  }

  function handleMeasureClick(pos, shift) {
    const point = measurePoint(pos, shift);
    state.measureCursor = point;
    if (!state.measure || state.measure.b) {
      state.measure = { a: point, b: null };
      setStatus("已取第一点，再点第二点");
    } else {
      state.measure.b = point;
      const length = G.lineLength(state.measure.a.x, state.measure.a.y, point.x, point.y);
      const record = {
        id: uid("msr"),
        seq: ++measureSeq,
        a: { x: state.measure.a.x, y: state.measure.a.y },
        b: { x: point.x, y: point.y },
        length,
      };
      measureHistory.unshift(record);
      if (measureHistory.length > 30) measureHistory.pop();
      state.measure.historyId = record.id;
      renderMeasureHistory();
      setStatus("像素长 " + length.toFixed(2));
    }
    updateMeasureReadout();
    requestRender();
  }

  function screenPoint(x, y) {
    return G.screenFromWorld(state.bounds, scroller.scrollLeft, scroller.scrollTop, state.zoom, x, y);
  }

  function drawScreenChrome(ctx) {
    const origin = screenPoint(state.bounds.x, state.bounds.y);
    ctx.save();
    ctx.strokeStyle = "#b7bec8";
    ctx.lineWidth = 1;
    ctx.strokeRect(origin.x + 0.5, origin.y + 0.5, state.bounds.w * state.zoom, state.bounds.h * state.zoom);
    if (!state.layers.length && !state.shapes.length && !state.draft) {
      ctx.fillStyle = "#8b95a3";
      ctx.font = "14px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("导入图片，或使用直线、椭圆、圆弧绘制", origin.x + state.bounds.w * state.zoom / 2, origin.y + state.bounds.h * state.zoom / 2);
    }
    if (state.snapPreview) {
      const point = screenPoint(state.snapPreview.x, state.snapPreview.y);
      ctx.strokeStyle = state.snapPreview.kind === "tangent" ? "#c2410c" : "#dc2626";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(point.x, point.y, 5, 0, Math.PI * 2);
      ctx.moveTo(point.x - 8, point.y);
      ctx.lineTo(point.x + 8, point.y);
      ctx.moveTo(point.x, point.y - 8);
      ctx.lineTo(point.x, point.y + 8);
      ctx.stroke();
    }
    if (state.interaction && state.interaction.mode === "marquee") {
      const a = screenPoint(state.interaction.x1, state.interaction.y1);
      const b = screenPoint(state.interaction.x2, state.interaction.y2);
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      const w = Math.abs(b.x - a.x);
      const h = Math.abs(b.y - a.y);
      ctx.fillStyle = "rgba(37, 99, 235, 0.12)";
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x + 0.5, y + 0.5, w, h);
      ctx.setLineDash([]);
    }
    if (state.tool === "select") {
      selectedItems().forEach((item) => {
        if (item.kind === "layer") drawImageSelection(ctx, item.obj);
      });
    }
    activeHandles().forEach((handle) => drawHandle(ctx, handle.x, handle.y));
    ctx.restore();
  }

  function drawImageSelection(ctx, layer) {
    const origin = screenPoint(layer.x, layer.y);
    ctx.strokeStyle = "#2563eb";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(origin.x, origin.y, layer.width * state.zoom, layer.height * state.zoom);
  }

  function drawHandle(ctx, x, y) {
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#2563eb";
    ctx.lineWidth = 1.5;
    ctx.fillRect(x - 4, y - 4, 8, 8);
    ctx.strokeRect(x - 4, y - 4, 8, 8);
  }

  function activeHandles() {
    if (!state.selection) return [];
    const sel = selectedObject();
    if (!sel) return [];
    if (state.tool !== "select" && (sel.kind !== "shape" || sel.obj.type !== state.tool)) return [];
    if (sel.kind === "layer") {
      const layer = sel.obj;
      const right = layer.x + layer.width;
      const bottom = layer.y + layer.height;
      const cx = layer.x + layer.width / 2;
      const cy = layer.y + layer.height / 2;
      return [
        ["nw", layer.x, layer.y], ["n", cx, layer.y], ["ne", right, layer.y],
        ["e", right, cy], ["se", right, bottom], ["s", cx, bottom],
        ["sw", layer.x, bottom], ["w", layer.x, cy],
      ].map(([id, x, y]) => Object.assign({ id }, screenPoint(x, y)));
    }
    if (sel.kind === "shape" && sel.obj.type === "line") {
      return [
        Object.assign({ id: "p1" }, screenPoint(sel.obj.x1, sel.obj.y1)),
        Object.assign({ id: "p2" }, screenPoint(sel.obj.x2, sel.obj.y2)),
      ];
    }
    if (sel.kind === "shape" && sel.obj.type === "magnify" && sel.obj.w > 0 && sel.obj.h > 0) {
      const shape = sel.obj;
      const right = shape.x + shape.w;
      const bottom = shape.y + shape.h;
      return [
        ["nw", shape.x, shape.y], ["ne", right, shape.y],
        ["se", right, bottom], ["sw", shape.x, bottom],
      ].map(([id, x, y]) => Object.assign({ id }, screenPoint(x, y)));
    }
    if (sel.kind === "shape" && sel.obj.type === "rect" && sel.obj.w > 0 && sel.obj.h > 0) {
      const shape = sel.obj;
      const right = shape.x + shape.w;
      const bottom = shape.y + shape.h;
      const cx = shape.x + shape.w / 2;
      const cy = shape.y + shape.h / 2;
      return [
        ["nw", shape.x, shape.y], ["n", cx, shape.y], ["ne", right, shape.y],
        ["e", right, cy], ["se", right, bottom], ["s", cx, bottom],
        ["sw", shape.x, bottom], ["w", shape.x, cy],
      ].map(([id, x, y]) => Object.assign({ id }, screenPoint(x, y)));
    }
    if (sel.kind === "shape" && sel.obj.type === "ellipse" && sel.obj.rx > 0 && sel.obj.ry > 0) {
      const shape = sel.obj;
      return [
        ["er", shape.cx + shape.rx, shape.cy],
        ["el", shape.cx - shape.rx, shape.cy],
        ["eb", shape.cx, shape.cy + shape.ry],
        ["et", shape.cx, shape.cy - shape.ry],
      ].map(([id, x, y]) => Object.assign({ id }, screenPoint(x, y)));
    }
    if (sel.kind === "shape" && sel.obj.type === "arc" && sel.obj.r > 0) {
      const shape = sel.obj;
      const params = G.arcRenderParams(shape.startAngle, shape.endAngle);
      const end = params.anticlockwise ? params.start - params.sweep : params.start + params.sweep;
      const start = G.pointOnCircle(shape.cx, shape.cy, shape.r, params.start);
      const stop = G.pointOnCircle(shape.cx, shape.cy, shape.r, end);
      return [
        Object.assign({ id: "ac" }, screenPoint(shape.cx, shape.cy)),
        Object.assign({ id: "as" }, screenPoint(start.x, start.y)),
        Object.assign({ id: "ae" }, screenPoint(stop.x, stop.y)),
      ];
    }
    if (sel.kind === "shape" && sel.obj.type === "intersection") {
      return [Object.assign({ id: "ix" }, screenPoint(sel.obj.x, sel.obj.y))];
    }
    return [];
  }

  function hitActiveHandle(sx, sy) {
    let best = null;
    let bestDistance = 9;
    activeHandles().forEach((handle) => {
      const distance = Math.hypot(handle.x - sx, handle.y - sy);
      if (distance < bestDistance) {
        best = handle.id;
        bestDistance = distance;
      }
    });
    return best;
  }

  function layerById(id) {
    return state.layers.find((layer) => layer.id === id) || null;
  }

  function hitLayer(x, y) {
    for (let i = state.layers.length - 1; i >= 0; i--) {
      const layer = state.layers[i];
      if (layer.locked) continue;
      if (G.pointInRect(x, y, { x: layer.x, y: layer.y, w: layer.width, h: layer.height })) return layer;
    }
    return null;
  }

  function eventPos(event) {
    const rect = scroller.getBoundingClientRect();
    const sx = event.clientX - rect.left;
    const sy = event.clientY - rect.top;
    return {
      sx,
      sy,
      world: G.worldFromScreen(state.bounds, scroller.scrollLeft, scroller.scrollTop, state.zoom, sx, sy),
    };
  }

  function isScrollbar(event) {
    const rect = scroller.getBoundingClientRect();
    return event.clientX - rect.left >= scroller.clientWidth || event.clientY - rect.top >= scroller.clientHeight;
  }

  function onPointerDown(event) {
    if (isScrollbar(event)) return;
    if (isTyping(document.activeElement)) document.activeElement.blur();
    if (event.button !== 0) return;
    event.preventDefault();
    const pos = rememberPointer(event);
    if (state.tool === "line") {
      const single = selectedObject();
      const handle = hitActiveHandle(pos.sx, pos.sy);
      if (handle && single && single.kind === "shape" && single.obj.type === "line") {
        beginShapeHandle(event, pos, single.obj, handle);
        return;
      }
      const snapped = snapPoint(snapGuides(), pos.world.x, pos.world.y, state.zoom);
      const point = snapped || pos.world;
      showSnap(snapped);
      state.interaction = {
        mode: "pending-line",
        pointerId: event.pointerId,
        startScreen: pos,
        startWorld: pos.world,
        x1: point.x,
        y1: point.y,
      };
      capture(event);
      requestRender();
      return;
    }
    if (state.tool === "ellipse" || state.tool === "rect") {
      if (editMatchingShape(event, pos)) return;
      clearShapeSelection();
    }
    if (state.tool === "ellipse") {
      const snapped = snapPoint(snapGuides(), pos.world.x, pos.world.y, state.zoom);
      const point = snapped || pos.world;
      showSnap(snapped);
      state.draft = { type: "ellipse", cx: point.x, cy: point.y, rx: 0, ry: 0 };
      state.interaction = { mode: "ellipse", pointerId: event.pointerId };
      capture(event);
      requestRender();
      return;
    }
    if (state.tool === "magnify") {
      const single = selectedObject();
      const handle = hitActiveHandle(pos.sx, pos.sy);
      if (handle && single && single.kind === "shape" && single.obj.type === "magnify") {
        beginShapeHandle(event, pos, single.obj, handle);
        return;
      }
      const hit = G.hitTestShape(state.shapes, pos.world.x, pos.world.y, G.HIT_SCREEN_PX / state.zoom);
      if (hit && hit.type === "magnify") {
        selectOnly("shape", hit.id);
        beginMagnifyMove(event, pos, hit);
        syncProps();
        updateChrome();
        requestRender();
        return;
      }
      clearShapeSelection();
      const snapped = snapPoint(snapGuides(), pos.world.x, pos.world.y, state.zoom);
      const point = snapped || pos.world;
      showSnap(snapped);
      state.draft = { type: "magnify", x1: point.x, y1: point.y, x2: point.x, y2: point.y, square: false };
      state.interaction = { mode: "magnify", pointerId: event.pointerId };
      capture(event);
      requestRender();
      return;
    }
    if (state.tool === "rect") {
      const snapped = snapPoint(snapGuides(), pos.world.x, pos.world.y, state.zoom);
      const point = snapped || pos.world;
      showSnap(snapped);
      state.draft = { type: "rect", x1: point.x, y1: point.y, x2: point.x, y2: point.y };
      state.interaction = { mode: "rect", pointerId: event.pointerId };
      capture(event);
      requestRender();
      return;
    }
    if (state.tool === "arc") {
      if (!state.draft && editMatchingShape(event, pos)) return;
      if (!state.draft) clearShapeSelection();
      handleArcClick(pos);
      return;
    }
    if (state.tool === "measure") { handleMeasureClick(pos, event.shiftKey); return; }
    handleSelectDown(event, pos);
  }

  function capture(event) {
    try { scroller.setPointerCapture(event.pointerId); } catch (err) { /* pointer may already be released */ }
  }

  function onPointerMove(event) {
    const pos = rememberPointer(event);
    const interaction = state.interaction;
    if (interaction && interaction.pointerId === event.pointerId) {
      maybeAutoScroll(pos.sx, pos.sy);
      const live = eventPos(event);
      if (interaction.mode === "marquee") {
        interaction.x2 = live.world.x;
        interaction.y2 = live.world.y;
        requestRender();
        return;
      }
      if (interaction.mode === "pending-line") {
        const distance = Math.hypot(live.sx - interaction.startScreen.sx, live.sy - interaction.startScreen.sy);
        if (distance < 4) return;
        clearShapeSelection();
        state.draft = { type: "line", x1: interaction.x1, y1: interaction.y1, x2: interaction.x1, y2: interaction.y1 };
        interaction.mode = "line";
      }
      if (interaction.mode === "line") {
        let hit = null;
        let point;
        if (event.shiftKey) {
          const locked = G.lockAxis(state.draft.x1, state.draft.y1, live.world.x, live.world.y);
          hit = snapAlongAxis(snapGuides(), state.draft.x1, state.draft.y1, locked.x, locked.y, state.zoom);
          point = hit || locked;
        } else {
          hit = snapPoint(snapGuides(), live.world.x, live.world.y, state.zoom);
          point = hit || live.world;
        }
        state.draft.x2 = point.x;
        state.draft.y2 = point.y;
        showSnap(hit);
        const note = hit ? snapLabel(hit) + "，" : "";
        setStatus(note + "长度 " + G.lineLength(state.draft.x1, state.draft.y1, state.draft.x2, state.draft.y2).toFixed(1));
        syncBounds(live);
        requestRender();
        return;
      }
      if (interaction.mode === "magnify") {
        const hit = event.shiftKey ? null : snapPoint(snapGuides(), live.world.x, live.world.y, state.zoom);
        const point = hit || live.world;
        state.draft.x2 = point.x;
        state.draft.y2 = point.y;
        state.draft.square = event.shiftKey;
        showSnap(hit);
        const box = G.rectangleFromCorners(state.draft.x1, state.draft.y1, point.x, point.y, event.shiftKey);
        setStatus((hit ? snapLabel(hit) + "，" : "") + "取景 " + box.w.toFixed(1) + " × " + box.h.toFixed(1));
        syncBounds(live);
        requestRender();
        return;
      }
      if (interaction.mode === "rect") {
        const hit = event.shiftKey
          ? null
          : snapPoint(snapGuides(), live.world.x, live.world.y, state.zoom);
        const point = hit || live.world;
        const box = G.rectangleFromCorners(state.draft.x1, state.draft.y1, point.x, point.y, event.shiftKey);
        state.draft.x2 = box.x + (point.x < state.draft.x1 ? 0 : box.w);
        state.draft.y2 = box.y + (point.y < state.draft.y1 ? 0 : box.h);
        if (event.shiftKey) {
          state.draft.x2 = box.x === state.draft.x1 ? box.x + box.w : box.x;
          state.draft.y2 = box.y === state.draft.y1 ? box.y + box.h : box.y;
        }
        showSnap(hit);
        setStatus((hit ? snapLabel(hit) + "，" : "") + "宽 " + box.w.toFixed(1) + "，高 " + box.h.toFixed(1));
        syncBounds(live);
        requestRender();
        return;
      }
      if (interaction.mode === "ellipse") {
        const hit = event.shiftKey
          ? snapAlongAxis(snapGuides(), state.draft.cx, state.draft.cy, live.world.x, live.world.y, state.zoom)
          : snapPoint(snapGuides(), live.world.x, live.world.y, state.zoom);
        const point = hit || live.world;
        let rx;
        let ry;
        if (event.shiftKey) {
          const radius = Math.hypot(point.x - state.draft.cx, point.y - state.draft.cy);
          rx = radius;
          ry = radius;
        } else {
          rx = Math.abs(point.x - state.draft.cx);
          ry = Math.abs(point.y - state.draft.cy);
        }
        const tuned = snapEllipseRadii(state.draft.cx, state.draft.cy, rx, ry, snapGuides(), state.zoom, event.shiftKey);
        if (tuned) {
          state.draft.rx = tuned.rx;
          state.draft.ry = tuned.ry;
          showSnap(tuned);
        } else {
          state.draft.rx = rx;
          state.draft.ry = ry;
          showSnap(hit);
        }
        const note = state.snapPreview ? snapLabel(state.snapPreview) + "，" : "";
        setStatus(note + "横半径 " + state.draft.rx.toFixed(1) + "，纵半径 " + state.draft.ry.toFixed(1));
        syncBounds(live);
        requestRender();
        return;
      }
      const distance = Math.hypot(live.sx - interaction.startScreen.sx, live.sy - interaction.startScreen.sy);
      if (interaction.mode === "pending-move" && distance < 3) return;
      if (interaction.mode === "pending-move") interaction.mode = "move-many";
      applyDrag(interaction, event, live.world);
      syncBounds(live);
      refreshGeomNumbers();
      requestRender();
      return;
    }
    if (isScrollbar(event)) return;
    if (state.tool === "measure") {
      state.measureCursor = measurePoint(pos, event.shiftKey);
      updateMeasureReadout();
      updateCursor(pos);
      requestRender();
      return;
    }
    updateHover(pos.world);
    updateArcPreview(pos);
    updateCursor(pos);
  }

  function onPointerUp(event) {
    if (event.button !== 0) return;
    const interaction = state.interaction;
    if (!interaction || interaction.pointerId !== event.pointerId) return;
    const pos = eventPos(event);
    if (interaction.mode === "pending-line") {
      state.interaction = null;
      state.snapPreview = null;
      const shape = G.hitTestShape(state.shapes, interaction.startWorld.x, interaction.startWorld.y, G.HIT_SCREEN_PX / state.zoom);
      if (shape && shape.type === "line") {
        selectOnly("shape", shape.id);
        syncProps();
        renderLayers();
        setStatus("已选中直线");
      } else {
        clearShapeSelection();
      }
      syncBounds(pos);
      updateChrome();
      requestRender();
      return;
    }
    if (interaction.mode === "line") {
      const draft = state.draft;
      state.draft = null;
      state.interaction = null;
      if (draft && G.lineLength(draft.x1, draft.y1, draft.x2, draft.y2) >= 1) {
        const shape = Object.assign({
          id: uid("shp"), type: "line", x1: draft.x1, y1: draft.y1, x2: draft.x2, y2: draft.y2,
        }, G.DEFAULT_STYLE.line);
        state.shapes.push(shape);
        selectOnly("shape", shape.id);
        commitChange();
        setStatus("已添加直线");
        syncProps();
      } else {
        setStatus("线段短于 1 像素，未生成");
      }
      state.snapPreview = null;
      syncBounds(pos);
      updateChrome();
      requestRender();
      return;
    }
    if (interaction.mode === "magnify") {
      const draft = state.draft;
      state.draft = null;
      state.interaction = null;
      const shape = draft ? magnifyFromDraft(draft) : null;
      if (shape && shape.w >= 8 && shape.h >= 8) {
        shape.id = uid("shp");
        state.shapes.push(shape);
        selectOnly("shape", shape.id);
        commitChange();
        setStatus("已添加放大，倍幅 ×" + shape.scale);
        syncProps();
      } else {
        setStatus("取景框过小，未生成");
      }
      state.snapPreview = null;
      syncBounds(pos);
      updateChrome();
      requestRender();
      return;
    }
    if (interaction.mode === "rect") {
      const draft = state.draft;
      state.draft = null;
      state.interaction = null;
      const box = draft ? G.rectangleFromCorners(draft.x1, draft.y1, draft.x2, draft.y2, false) : null;
      if (box && box.w >= 1 && box.h >= 1) {
        const shape = Object.assign({ id: uid("shp"), type: "rect" }, box, G.DEFAULT_STYLE.rect);
        state.shapes.push(shape);
        selectOnly("shape", shape.id);
        commitChange();
        setStatus("已添加矩形");
        syncProps();
      } else {
        setStatus("矩形过小，未生成");
      }
      state.snapPreview = null;
      syncBounds(pos);
      updateChrome();
      requestRender();
      return;
    }
    if (interaction.mode === "ellipse") {
      const draft = state.draft;
      state.draft = null;
      state.interaction = null;
      if (draft && draft.rx >= 0.5 && draft.ry >= 0.5) {
        const shape = Object.assign({
          id: uid("shp"), type: "ellipse", cx: draft.cx, cy: draft.cy, rx: draft.rx, ry: draft.ry,
        }, G.DEFAULT_STYLE.ellipse);
        state.shapes.push(shape);
        selectOnly("shape", shape.id);
        commitChange();
        setStatus("已添加椭圆");
        syncProps();
      } else {
        setStatus("椭圆过小，未生成");
      }
      state.snapPreview = null;
      syncBounds(pos);
      updateChrome();
      requestRender();
      return;
    }
    if (interaction.mode === "marquee") {
      finishMarquee(interaction, pos);
      return;
    }
    const changed = interaction.mode !== "pending-move" && changedObject(interaction);
    const snapped = interaction.lastSnap;
    const finishedMode = interaction.mode;
    state.interaction = null;
    state.snapPreview = null;
    if (changed) {
      commitChange();
      const verb = finishedMode === "arc-radius" ? "已修改半径"
        : finishedMode === "rect-resize" ? "已调整矩形"
        : finishedMode === "magnify-resize" ? "已调整取景框"
        : finishedMode === "magnify-move" && interaction.part === "view" ? "已移动放大图"
        : finishedMode === "magnify-move" && interaction.part === "source" ? "已移动取景框"
        : "已移动";
      setStatus(snapped ? verb + "，" + snapLabel(snapped) : verb);
    }
    syncBounds(pos);
    refreshGeomNumbers();
    updateChrome();
    requestRender();
  }

  function finishMarquee(interaction, pos) {
    const dragged = Math.hypot(pos.sx - interaction.startScreen.sx, pos.sy - interaction.startScreen.sy) >= 4;
    state.interaction = null;
    if (!dragged) {
      if (!interaction.additive) {
        state.selection = null;
        setStatus("已取消选择");
      }
    } else {
      const rect = G.normalizeRect(interaction.x1, interaction.y1, interaction.x2, interaction.y2);
      const hits = [];
      state.shapes.forEach((shape) => {
        if (G.shapeHitsRect(shape, rect)) hits.push({ kind: "shape", id: shape.id });
      });
      state.layers.forEach((layer) => {
        if (layer.locked) return;
        if (G.layerHitsRect(layer, rect)) hits.push({ kind: "layer", id: layer.id });
      });
      if (interaction.additive) {
        const merged = (state.selection || []).slice();
        hits.forEach((hit) => {
          if (!merged.some((item) => item.kind === hit.kind && item.id === hit.id)) merged.push(hit);
        });
        state.selection = merged.length ? merged : null;
      } else {
        state.selection = hits.length ? hits : null;
      }
      setStatus(hits.length ? "已框选 " + hits.length + " 个" : "框选范围内没有对象");
    }
    syncProps();
    renderLayers();
    updateChrome();
    requestRender();
  }

  function changedObject(interaction) {
    if (interaction.shapes || interaction.layers) {
      const shapeChanged = (interaction.shapes || []).some((item) => {
        const shape = state.shapes.find((entry) => entry.id === item.id);
        return shape && JSON.stringify(shape) !== JSON.stringify(item.orig);
      });
      const layerChanged = (interaction.layers || []).some((item) => {
        const layer = state.layers.find((entry) => entry.id === item.id);
        return layer && JSON.stringify(layer) !== JSON.stringify(item.orig);
      });
      return shapeChanged || layerChanged;
    }
    if (interaction.mode === "shape-handle" || interaction.mode === "magnify-move") {
      const shape = state.shapes.find((item) => item.id === interaction.id);
      return shape && JSON.stringify(shape) !== JSON.stringify(interaction.orig);
    }
    if (interaction.mode === "resize" || interaction.mode === "arc-radius" || interaction.mode === "rect-resize" || interaction.mode === "magnify-resize") {
      const list = interaction.mode === "resize" ? state.layers : state.shapes;
      const item = list.find((entry) => entry.id === interaction.id);
      return item && JSON.stringify(item) !== JSON.stringify(interaction.orig);
    }
    return false;
  }

  function applyDrag(interaction, event, world) {
    const dx = world.x - interaction.startWorld.x;
    const dy = world.y - interaction.startWorld.y;
    if (interaction.mode === "magnify-move") {
      const shape = state.shapes.find((item) => item.id === interaction.id);
      if (!shape) return;
      Object.assign(shape, interaction.orig);
      if (interaction.part === "view") {
        shape.vx = interaction.orig.vx + dx;
        shape.vy = interaction.orig.vy + dy;
      } else if (interaction.part === "source") {
        shape.x = interaction.orig.x + dx;
        shape.y = interaction.orig.y + dy;
      } else {
        shape.x = interaction.orig.x + dx;
        shape.y = interaction.orig.y + dy;
        shape.vx = interaction.orig.vx + dx;
        shape.vy = interaction.orig.vy + dy;
      }
      return;
    }
    if (interaction.mode === "magnify-resize") {
      const shape = state.shapes.find((item) => item.id === interaction.id);
      if (!shape) return;
      const rect = G.resizeRect(
        interaction.handle,
        { x: interaction.orig.x, y: interaction.orig.y, w: interaction.orig.w, h: interaction.orig.h },
        dx,
        dy,
        event.shiftKey,
        1,
        1
      );
      shape.x = rect.x;
      shape.y = rect.y;
      shape.w = Math.max(8, rect.w);
      shape.h = Math.max(8, rect.h);
      return;
    }
    if (interaction.mode === "move-many") {
      (interaction.shapes || []).forEach((item) => {
        const shape = state.shapes.find((entry) => entry.id === item.id);
        if (shape) Object.assign(shape, G.translateShape(item.orig, dx, dy));
      });
      (interaction.layers || []).forEach((item) => {
        const layer = state.layers.find((entry) => entry.id === item.id);
        if (!layer || layer.locked) return;
        layer.x = item.orig.x + dx;
        layer.y = item.orig.y + dy;
      });
      const exclude = new Set();
      (interaction.shapes || []).forEach((item) => exclude.add(item.id));
      (interaction.layers || []).forEach((item) => exclude.add(item.id));
      const movingShapes = (interaction.shapes || []).map((item) => state.shapes.find((entry) => entry.id === item.id)).filter(Boolean);
      const movingLayers = (interaction.layers || []).map((item) => state.layers.find((entry) => entry.id === item.id)).filter(Boolean);
      const hit = event.shiftKey ? null : snapMove(movingShapes, movingLayers, snapGuides(exclude), state.zoom);
      if (hit) {
        (interaction.shapes || []).forEach((item) => {
          const shape = state.shapes.find((entry) => entry.id === item.id);
          if (shape) Object.assign(shape, G.translateShape(shape, hit.dx, hit.dy));
        });
        (interaction.layers || []).forEach((item) => {
          const layer = state.layers.find((entry) => entry.id === item.id);
          if (!layer || layer.locked) return;
          layer.x += hit.dx;
          layer.y += hit.dy;
        });
      }
      interaction.lastSnap = hit;
      showSnap(hit);
      if (hit) setStatus(snapLabel(hit));
      return;
    }
    if (interaction.mode === "shape-handle") {
      const shape = state.shapes.find((item) => item.id === interaction.id);
      if (!shape) return;
      Object.assign(shape, interaction.orig);
      const guides = snapGuides(new Set([shape.id]));
      let hit = null;
      if (shape.type === "line") {
        const fixed = interaction.handle === "p1"
          ? { x: interaction.orig.x2, y: interaction.orig.y2 }
          : { x: interaction.orig.x1, y: interaction.orig.y1 };
        const raw = event.shiftKey ? G.lockAxis(fixed.x, fixed.y, world.x, world.y) : world;
        hit = event.shiftKey
          ? snapAlongAxis(guides, fixed.x, fixed.y, raw.x, raw.y, state.zoom)
          : snapPoint(guides, raw.x, raw.y, state.zoom);
        const point = hit || raw;
        if (interaction.handle === "p1") { shape.x1 = point.x; shape.y1 = point.y; }
        else { shape.x2 = point.x; shape.y2 = point.y; }
      } else if (shape.type === "ellipse") {
        const horizontal = interaction.handle === "er" || interaction.handle === "el";
        let rx = interaction.orig.rx;
        let ry = interaction.orig.ry;
        if (event.shiftKey) {
          const radius = horizontal
            ? Math.abs(world.x - interaction.orig.cx)
            : Math.abs(world.y - interaction.orig.cy);
          rx = Math.max(0.5, radius);
          ry = rx;
        } else if (horizontal) {
          hit = snapPoint(guides, world.x, interaction.orig.cy, state.zoom);
          rx = Math.max(0.5, Math.abs((hit ? hit.x : world.x) - interaction.orig.cx));
        } else {
          hit = snapPoint(guides, interaction.orig.cx, world.y, state.zoom);
          ry = Math.max(0.5, Math.abs((hit ? hit.y : world.y) - interaction.orig.cy));
        }
        const tuned = snapEllipseRadii(interaction.orig.cx, interaction.orig.cy, rx, ry, guides, state.zoom, event.shiftKey);
        if (tuned) {
          rx = tuned.rx;
          ry = tuned.ry;
          hit = tuned;
        }
        shape.rx = rx;
        shape.ry = ry;
      } else if (shape.type === "arc" && interaction.handle === "ac") {
        hit = snapPoint(guides, world.x, world.y, state.zoom);
        const point = hit || world;
        shape.cx = point.x;
        shape.cy = point.y;
      } else if (shape.type === "arc" && interaction.handle === "as") {
        hit = snapArcRadius(interaction.orig.cx, interaction.orig.cy, world.x, world.y, guides, state.zoom);
        const radius = hit ? hit.radius : G.lineLength(interaction.orig.cx, interaction.orig.cy, world.x, world.y);
        if (radius >= 1) {
          shape.r = radius;
          shape.startAngle = G.normDeg(hit ? hit.angle : G.angleAt(interaction.orig.cx, interaction.orig.cy, world.x, world.y));
        }
      } else if (shape.type === "arc" && interaction.handle === "ae") {
        hit = snapArcEnd(interaction.orig.cx, interaction.orig.cy, interaction.orig.r, world.x, world.y, guides, state.zoom);
        shape.endAngle = G.normDeg(hit ? hit.angle : G.angleAt(interaction.orig.cx, interaction.orig.cy, world.x, world.y));
      } else if (shape.type === "intersection") {
        hit = snapPoint(guides, world.x, world.y, state.zoom);
        const point = hit || world;
        shape.x = point.x;
        shape.y = point.y;
      }
      interaction.lastSnap = hit;
      showSnap(hit);
      if (hit) setStatus(snapLabel(hit));
      return;
    }
    if (interaction.mode === "arc-radius") {
      const shape = state.shapes.find((item) => item.id === interaction.id);
      if (!shape) return;
      Object.assign(shape, interaction.orig);
      const guides = snapGuides(new Set([shape.id]));
      const hit = snapArcRadius(interaction.orig.cx, interaction.orig.cy, world.x, world.y, guides, state.zoom);
      const radius = hit ? hit.radius : G.lineLength(interaction.orig.cx, interaction.orig.cy, world.x, world.y);
      if (radius >= 1) shape.r = radius;
      interaction.lastSnap = hit;
      showSnap(hit);
      setStatus((hit ? snapLabel(hit) + "，" : "") + "半径 " + shape.r.toFixed(1));
      return;
    }
    if (interaction.mode === "rect-resize") {
      const shape = state.shapes.find((item) => item.id === interaction.id);
      if (!shape) return;
      const rect = G.resizeRect(
        interaction.handle,
        { x: interaction.orig.x, y: interaction.orig.y, w: interaction.orig.w, h: interaction.orig.h },
        dx,
        dy,
        false,
        0,
        0
      );
      shape.x = rect.x;
      shape.y = rect.y;
      shape.w = rect.w;
      shape.h = rect.h;
      return;
    }
    if (interaction.mode === "resize") {
      const layer = state.layers.find((item) => item.id === interaction.id);
      if (!layer || layer.locked) return;
      const rect = G.resizeRect(
        interaction.handle,
        { x: interaction.orig.x, y: interaction.orig.y, w: interaction.orig.width, h: interaction.orig.height },
        dx,
        dy,
        interaction.orig.keepAspect !== false,
        interaction.orig.naturalWidth,
        interaction.orig.naturalHeight
      );
      layer.x = rect.x;
      layer.y = rect.y;
      layer.width = rect.w;
      layer.height = rect.h;
    }
  }

  function maybeAutoScroll(sx, sy) {
    const edge = 32;
    const width = scroller.clientWidth;
    const height = scroller.clientHeight;
    let dx = 0;
    let dy = 0;
    if (sx < edge) dx = -(edge - sx);
    else if (sx > width - edge) dx = sx - (width - edge);
    if (sy < edge) dy = -(edge - sy);
    else if (sy > height - edge) dy = sy - (height - edge);
    if (!dx && !dy) return;
    scroller.scrollLeft += dx * 0.35;
    scroller.scrollTop += dy * 0.35;
  }

  function rememberPointer(event) {
    const pos = eventPos(event);
    if (!isScrollbar(event)) {
      state.pointerSeen = true;
      state.lastPointer = { sx: pos.sx, sy: pos.sy };
      $("statusCoord").textContent = pos.world.x.toFixed(1) + ", " + pos.world.y.toFixed(1);
    }
    return pos;
  }

  function nudgeSelection(key, step, repeating) {
    const items = selectedItems();
    if (!items.length || state.draft || state.interaction) return;
    let dx = 0;
    let dy = 0;
    if (key === "ArrowLeft") dx = -step;
    else if (key === "ArrowRight") dx = step;
    else if (key === "ArrowUp") dy = -step;
    else if (key === "ArrowDown") dy = step;
    items.forEach((item) => {
      if (item.kind === "layer" && item.obj.locked) return;
      if (item.kind === "shape") Object.assign(item.obj, G.translateShape(item.obj, dx, dy));
      else {
        item.obj.x += dx;
        item.obj.y += dy;
      }
    });
    if (repeating && historyIndex >= 0) {
      history[historyIndex] = snapshotNow();
      state.dirty = historyIndex !== savedHistoryIndex;
      updateChrome();
    } else {
      commitChange();
    }
    syncBounds(anchorPoint());
    refreshGeomNumbers();
    renderLayers();
    setStatus("已微调 " + step + " 像素");
    requestRender();
  }

  function beginMove(event, pos) {
    const items = selectedItems();
    if (!items.length) return;
    state.interaction = {
      mode: "pending-move",
      shapes: items.filter((item) => item.kind === "shape").map((item) => ({ id: item.obj.id, orig: clone(item.obj) })),
      layers: items.filter((item) => item.kind === "layer" && !item.obj.locked).map((item) => ({ id: item.obj.id, orig: clone(item.obj) })),
      startWorld: pos.world,
      startScreen: pos,
      pointerId: event.pointerId,
    };
    capture(event);
  }

  function handleSelectDown(event, pos) {
    const single = selectedObject();
    const handle = hitActiveHandle(pos.sx, pos.sy);
    if (handle && single && single.kind === "layer" && !single.obj.locked) {
      state.interaction = {
        mode: "resize", id: single.obj.id, handle, orig: clone(single.obj),
        startWorld: pos.world, startScreen: pos, pointerId: event.pointerId,
      };
      capture(event);
      return;
    }
    if (handle && single && single.kind === "shape") {
      beginShapeHandle(event, pos, single.obj, handle);
      return;
    }
    const shape = G.hitTestShape(state.shapes, pos.world.x, pos.world.y, G.HIT_SCREEN_PX / state.zoom);
    if (shape) {
      const grouped = state.selection && state.selection.length > 1 && isSelected("shape", shape.id);
      if (shape.type === "magnify" && !event.shiftKey && !grouped) {
        if (!isSelected("shape", shape.id)) selectOnly("shape", shape.id);
        beginMagnifyMove(event, pos, shape);
        syncProps();
        renderLayers();
        requestRender();
        return;
      }
      if (shape.type === "arc" && !event.shiftKey && !grouped) {
        if (!isSelected("shape", shape.id)) selectOnly("shape", shape.id);
        state.interaction = {
          mode: "arc-radius", id: shape.id, orig: clone(shape),
          startWorld: pos.world, startScreen: pos, pointerId: event.pointerId,
        };
        capture(event);
        syncProps();
        renderLayers();
        requestRender();
        return;
      }
      if (event.shiftKey) toggleSelection("shape", shape.id);
      else if (!isSelected("shape", shape.id)) selectOnly("shape", shape.id);
      beginMove(event, pos);
      syncProps();
      renderLayers();
      requestRender();
      return;
    }
    const layer = hitLayer(pos.world.x, pos.world.y);
    if (layer) {
      if (event.shiftKey) toggleSelection("layer", layer.id);
      else if (!isSelected("layer", layer.id)) selectOnly("layer", layer.id);
      beginMove(event, pos);
      syncProps();
      renderLayers();
      requestRender();
      return;
    }
    state.interaction = {
      mode: "marquee",
      additive: event.shiftKey,
      x1: pos.world.x,
      y1: pos.world.y,
      x2: pos.world.x,
      y2: pos.world.y,
      startScreen: pos,
      pointerId: event.pointerId,
    };
    capture(event);
    requestRender();
  }

  function handleArcClick(pos) {
    const guides = snapGuides();
    if (!state.draft) {
      const snap = snapPoint(guides, pos.world.x, pos.world.y, state.zoom);
      state.draft = { type: "arc", step: 1, cx: snap ? snap.x : pos.world.x, cy: snap ? snap.y : pos.world.y };
      state.snapPreview = null;
      setStatus(snap ? "已" + snapLabel(snap) : "已定圆心");
      updateChrome();
      requestRender();
      return;
    }
    if (state.draft.step === 1) {
      const snap = snapArcRadius(state.draft.cx, state.draft.cy, pos.world.x, pos.world.y, guides, state.zoom);
      const radius = snap ? snap.radius : G.lineLength(state.draft.cx, state.draft.cy, pos.world.x, pos.world.y);
      if (radius < 1) { setStatus("半径过小"); return; }
      state.draft.step = 2;
      state.draft.r = radius;
      state.draft.startAngle = snap ? snap.angle : G.angleAt(state.draft.cx, state.draft.cy, pos.world.x, pos.world.y);
      state.previewEnd = state.draft.startAngle;
      state.snapPreview = null;
      setStatus(snap ? "已" + snapLabel(snap) : "已定半径和起始角");
      updateChrome();
      requestRender();
      return;
    }
    const snap = snapArcEnd(state.draft.cx, state.draft.cy, state.draft.r, pos.world.x, pos.world.y, guides, state.zoom);
    const end = snap ? snap.angle : G.angleAt(state.draft.cx, state.draft.cy, pos.world.x, pos.world.y);
    if (G.arcRenderParams(state.draft.startAngle, end).sweep < 1e-4) {
      setStatus("圆弧张角过小");
      return;
    }
    const shape = Object.assign({
      id: uid("shp"),
      type: "arc",
      cx: state.draft.cx,
      cy: state.draft.cy,
      r: state.draft.r,
      startAngle: G.normDeg(state.draft.startAngle),
      endAngle: G.normDeg(end),
    }, G.DEFAULT_STYLE.arc);
    state.shapes.push(shape);
    state.draft = null;
    state.previewEnd = null;
    state.previewPoint = null;
    selectOnly("shape", shape.id);
    state.snapPreview = null;
    commitChange();
    syncBounds(pos);
    syncProps();
    updateChrome();
    setStatus(snap ? "已添加劣弧，" + snapLabel(snap) : "已添加劣弧");
    requestRender();
  }

  function updateHover(world) {
    let id = null;
    if (state.tool === "select") {
      const hit = G.hitTestShape(state.shapes, world.x, world.y, G.HIT_SCREEN_PX / state.zoom);
      if (hit && !isSelected("shape", hit.id)) id = hit.id;
    }
    if (state.hoverId !== id) {
      state.hoverId = id;
      requestRender();
    }
  }

  function updateArcPreview(pos) {
    if (state.tool === "line" || state.tool === "ellipse" || state.tool === "rect" || state.tool === "magnify") {
      showSnap(snapPoint(snapGuides(), pos.world.x, pos.world.y, state.zoom));
      requestRender();
      return;
    }
    if (state.tool !== "arc") {
      state.snapPreview = null;
      return;
    }
    const guides = snapGuides();
    if (!state.draft) {
      showSnap(snapPoint(guides, pos.world.x, pos.world.y, state.zoom));
      requestRender();
      return;
    }
    if (state.draft.step === 1) {
      const snap = snapArcRadius(state.draft.cx, state.draft.cy, pos.world.x, pos.world.y, guides, state.zoom);
      const point = snap || pos.world;
      state.previewPoint = { x: point.x, y: point.y };
      showSnap(snap);
      const radius = snap ? snap.radius : G.lineLength(state.draft.cx, state.draft.cy, pos.world.x, pos.world.y);
      const angle = snap ? snap.angle : G.angleAt(state.draft.cx, state.draft.cy, pos.world.x, pos.world.y);
      setStatus((snap ? snapLabel(snap) + "，" : "") + "半径 " + radius.toFixed(1) + "，起始角 " + angle.toFixed(1) + "°");
      requestRender();
      return;
    }
    const snap = snapArcEnd(state.draft.cx, state.draft.cy, state.draft.r, pos.world.x, pos.world.y, guides, state.zoom);
    state.previewEnd = snap ? snap.angle : G.angleAt(state.draft.cx, state.draft.cy, pos.world.x, pos.world.y);
    showSnap(snap);
    const sweep = G.arcRenderParams(state.draft.startAngle, state.previewEnd).sweep;
    setStatus((snap ? snapLabel(snap) + "，" : "") + "终点角 " + state.previewEnd.toFixed(1) + "°，劣弧 " + sweep.toFixed(1) + "°");
    requestRender();
  }

  function clearShapeSelection() {
    if (!state.selection) return;
    state.selection = null;
    syncProps();
  }

  function beginShapeHandle(event, pos, shape, handle) {
    state.interaction = {
      mode: shape.type === "magnify" ? "magnify-resize" : shape.type === "rect" ? "rect-resize" : "shape-handle",
      id: shape.id, handle, orig: clone(shape),
      startWorld: pos.world, startScreen: pos, pointerId: event.pointerId,
    };
    capture(event);
  }

  function editMatchingShape(event, pos) {
    const single = selectedObject();
    const handle = hitActiveHandle(pos.sx, pos.sy);
    if (handle && single && single.kind === "shape" && single.obj.type === state.tool) {
      beginShapeHandle(event, pos, single.obj, handle);
      return true;
    }
    const shape = G.hitTestShape(state.shapes, pos.world.x, pos.world.y, G.HIT_SCREEN_PX / state.zoom);
    if (!shape || shape.type !== state.tool) return false;
    selectOnly("shape", shape.id);
    syncProps();
    renderLayers();
    updateChrome();
    requestRender();
    return true;
  }

  function updateCursor(pos) {
    const handle = hitActiveHandle(pos.sx, pos.sy);
    if (handle && handle !== "p1" && handle !== "p2") {
      scroller.style.cursor = HANDLE_CURSOR[handle] || "crosshair";
      return;
    }
    if (state.tool !== "select") {
      scroller.style.cursor = "crosshair";
      return;
    }
    const hit = G.hitTestShape(state.shapes, pos.world.x, pos.world.y, G.HIT_SCREEN_PX / state.zoom);
    const grouped = state.selection && state.selection.length > 1 && hit && isSelected("shape", hit.id);
    if (hit && hit.type === "arc" && !grouped) {
      const angle = G.angleAt(hit.cx, hit.cy, pos.world.x, pos.world.y);
      scroller.style.cursor = Math.abs(Math.cos(G.rad(angle))) >= Math.abs(Math.sin(G.rad(angle))) ? "ew-resize" : "ns-resize";
      return;
    }
    scroller.style.cursor = hit || hitLayer(pos.world.x, pos.world.y) ? "move" : "default";
  }

  function restoreInteraction() {
    const interaction = state.interaction;
    if (!interaction) return;
    if (interaction.mode === "line" || interaction.mode === "pending-line" || interaction.mode === "ellipse" || interaction.mode === "rect" || interaction.mode === "magnify" || interaction.mode === "marquee") {
      if (interaction.mode !== "marquee") state.draft = null;
      state.snapPreview = null;
      return;
    }
    (interaction.shapes || []).forEach((item) => {
      const shape = state.shapes.find((entry) => entry.id === item.id);
      if (shape) Object.assign(shape, item.orig);
    });
    (interaction.layers || []).forEach((item) => {
      const layer = state.layers.find((entry) => entry.id === item.id);
      if (layer) Object.assign(layer, item.orig);
    });
    if (interaction.orig && (interaction.mode === "shape-handle" || interaction.mode === "arc-radius" || interaction.mode === "rect-resize" || interaction.mode === "magnify-move" || interaction.mode === "magnify-resize")) {
      const shape = state.shapes.find((item) => item.id === interaction.id);
      if (shape) Object.assign(shape, interaction.orig);
    }
    if (interaction.orig && interaction.mode === "resize") {
      const layer = state.layers.find((item) => item.id === interaction.id);
      if (layer) Object.assign(layer, interaction.orig);
    }
    state.snapPreview = null;
  }

  function cancelCurrent() {
    if (state.interaction) {
      restoreInteraction();
      state.interaction = null;
      syncBounds(anchorPoint());
      refreshGeomNumbers();
      setStatus("已取消");
      updateChrome();
      requestRender();
      return;
    }
    if (state.draft && state.draft.type === "line") {
      state.draft = null;
      syncBounds(anchorPoint());
      setStatus("已取消直线");
      requestRender();
      return;
    }
    if (state.draft && state.draft.type === "arc") {
      if (state.draft.step >= 2) {
        state.draft.step = 1;
        delete state.draft.r;
        delete state.draft.startAngle;
        state.previewEnd = null;
      } else {
        state.draft = null;
        state.previewPoint = null;
      }
      setStatus("已撤销这一步");
      updateChrome();
      requestRender();
      return;
    }
    if (state.tool === "measure" && state.measure) {
      state.measure = null;
      state.snapPreview = null;
      updateMeasureReadout();
      setStatus("已取消测量");
      requestRender();
      return;
    }
    if (state.ixFirstId) {
      state.ixFirstId = null;
      setStatus("已取消第一条直线");
      updateChrome();
      requestRender();
      return;
    }
    if (state.selection) {
      state.selection = null;
      syncProps();
      renderLayers();
      setStatus("已取消选择");
      requestRender();
    }
  }

  function setTool(tool) {
    const busy = state.draft || state.ixFirstId || state.interaction;
    if (state.interaction) restoreInteraction();
    state.interaction = null;
    state.draft = null;
    state.previewPoint = null;
    state.previewEnd = null;
    state.snapPreview = null;
    state.ixFirstId = null;
    state.measure = null;
    state.tool = tool;
    updateMeasureReadout();
    renderMeasureHistory();
    syncBounds(anchorPoint());
    updateChrome();
    if (busy) setStatus("已取消当前操作");
    requestRender();
  }

  function renderLayers() {
    layerList.replaceChildren();
    if (!state.layers.length) {
      const empty = document.createElement("p");
      empty.className = "muted empty-layers";
      empty.textContent = "还没有图片";
      layerList.appendChild(empty);
    }
    for (let i = state.layers.length - 1; i >= 0; i--) {
      const layer = state.layers[i];
      const row = document.createElement("div");
      row.className = "layer-item";
      if (layer.locked) row.classList.add("locked");
      if (isSelected("layer", layer.id)) row.classList.add("selected");
      const lock = document.createElement("button");
      lock.type = "button";
      lock.className = "icon-button layer-lock";
      lock.title = layer.locked ? "已锁定，点击解锁" : "锁定图层";
      lock.setAttribute("aria-label", lock.title);
      lock.setAttribute("aria-pressed", layer.locked ? "true" : "false");
      lock.innerHTML = layer.locked
        ? '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.2" y="7" width="9.6" height="6.4" rx="1" fill="none" stroke="currentColor" stroke-width="1.4"></rect><path d="M5.2 7 V5.1 a2.8 2.8 0 0 1 5.6 0 V7" fill="none" stroke="currentColor" stroke-width="1.4"></path></svg>'
        : '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.2" y="7" width="9.6" height="6.4" rx="1" fill="none" stroke="currentColor" stroke-width="1.4"></rect><path d="M5.2 7 V5.1 a2.8 2.8 0 0 1 5.6 0" fill="none" stroke="currentColor" stroke-width="1.4"></path></svg>';
      lock.addEventListener("click", () => toggleLayerLock(layer.id));
      const button = document.createElement("button");
      button.type = "button";
      button.className = "layer-main";
      const thumb = document.createElement("span");
      thumb.className = "thumb";
      const stored = images.get(layer.id);
      if (stored && stored.url) {
        const img = document.createElement("img");
        img.alt = "";
        img.src = stored.url;
        thumb.appendChild(img);
      } else {
        thumb.textContent = layer.missing ? "缺" : "…";
      }
      const text = document.createElement("span");
      text.className = "layer-text";
      const name = document.createElement("span");
      name.className = "name";
      if (layer.isBackground) {
        const star = document.createElement("span");
        star.className = "star";
        star.textContent = "★ ";
        name.appendChild(star);
      }
      name.appendChild(document.createTextNode(basename(layer.path) || "未命名图片"));
      text.appendChild(name);
      if (layer.missing) {
        const tag = document.createElement("span");
        tag.className = "tag";
        tag.textContent = "图片缺失";
        text.appendChild(tag);
      }
      if (layer.locked) {
        const tag = document.createElement("span");
        tag.className = "tag";
        tag.textContent = "已锁定";
        text.appendChild(tag);
      }
      button.append(thumb, text);
      button.addEventListener("click", (event) => {
        if (layer.locked) {
          setStatus("图层已锁定");
          return;
        }
        if (event.shiftKey) toggleSelection("layer", layer.id);
        else selectOnly("layer", layer.id);
        syncProps();
        renderLayers();
        requestRender();
      });
      row.append(lock, button);
      layerList.appendChild(row);
    }
    updateActionButtons();
  }

  function toggleLayerLock(id) {
    const layer = layerById(id);
    if (!layer) return;
    layer.locked = !layer.locked;
    if (layer.locked && state.selection) {
      state.selection = state.selection.filter((item) => !(item.kind === "layer" && item.id === id));
      if (!state.selection.length) state.selection = null;
    }
    commitChange();
    renderLayers();
    syncProps();
    setStatus(layer.locked ? "已锁定，不能选中或修改" : "已解除锁定");
    requestRender();
  }

  function swapLayer(direction) {
    const index = selectedLayerIndex();
    const next = index + direction;
    if (index < 0 || state.layers[index].locked || next < 0 || next >= state.layers.length) return;
    const current = state.layers[index];
    state.layers[index] = state.layers[next];
    state.layers[next] = current;
    commitChange();
    renderLayers();
    requestRender();
  }

  function moveLayerEnd(toTop) {
    const index = selectedLayerIndex();
    if (index < 0 || state.layers[index].locked) return;
    const [layer] = state.layers.splice(index, 1);
    if (toTop) state.layers.push(layer);
    else state.layers.unshift(layer);
    commitChange();
    renderLayers();
    requestRender();
  }

  function makeBackground() {
    const index = selectedLayerIndex();
    if (index < 0 || state.layers[index].locked) return;
    const [layer] = state.layers.splice(index, 1);
    state.layers.forEach((item) => { item.isBackground = false; });
    layer.isBackground = true;
    state.layers.unshift(layer);
    commitChange();
    syncBounds(anchorPoint());
    renderLayers();
    setStatus("已设为背景");
    requestRender();
  }

  function deleteLayer(id) {
    const index = state.layers.findIndex((layer) => layer.id === id);
    if (index < 0 || state.layers[index].locked) return;
    state.layers.splice(index, 1);
    images.delete(id);
    state.selection = (state.selection || []).filter((item) => !(item.kind === "layer" && item.id === id));
    if (!state.selection.length) state.selection = null;
    commitChange();
    syncBounds(anchorPoint());
    renderLayers();
    syncProps();
    setStatus("已删除图层");
    requestRender();
  }

  function deleteSelection() {
    if (state.draft || state.interaction) return;
    const items = selectedItems();
    if (!items.length) return;
    const shapeIds = new Set(items.filter((item) => item.kind === "shape").map((item) => item.obj.id));
    const layerIds = new Set(items.filter((item) => item.kind === "layer" && !item.obj.locked).map((item) => item.obj.id));
    state.shapes = state.shapes.filter((shape) => !shapeIds.has(shape.id));
    state.layers = state.layers.filter((layer) => !layerIds.has(layer.id));
    layerIds.forEach((id) => images.delete(id));
    state.selection = null;
    commitChange();
    syncBounds(anchorPoint());
    renderLayers();
    syncProps();
    setStatus("已删除 " + (shapeIds.size + layerIds.size) + " 个");
    requestRender();
  }

  function copySelected() {
    const items = selectedItems();
    if (!items.length) return;
    const created = [];
    let reveal = null;
    items.forEach((item) => {
      if (item.kind === "shape") {
        const shape = G.translateShape(item.obj, G.COPY_OFFSET, G.COPY_OFFSET);
        shape.id = uid("shp");
        state.shapes.push(shape);
        created.push({ kind: "shape", id: shape.id });
        reveal = G.shapeBounds(shape);
      } else {
        const stored = images.get(item.obj.id);
        const layer = Object.assign(clone(item.obj), {
          id: uid("img"),
          x: item.obj.x + G.COPY_OFFSET,
          y: item.obj.y + G.COPY_OFFSET,
          isBackground: false,
          locked: false,
        });
        if (stored) images.set(layer.id, stored);
        state.layers.push(layer);
        created.push({ kind: "layer", id: layer.id });
        reveal = { x: layer.x, y: layer.y, w: layer.width, h: layer.height };
      }
    });
    state.selection = created;
    commitChange();
    syncBounds(anchorPoint());
    if (reveal) revealRect(reveal);
    syncProps();
    renderLayers();
    setStatus(created.length > 1 ? "已复制 " + created.length + " 个" : "已复制");
    requestRender();
  }

  function revealRect(rect) {
    if (!rect) return;
    const zoom = state.zoom;
    const x1 = (rect.x - state.bounds.x) * zoom;
    const y1 = (rect.y - state.bounds.y) * zoom;
    const x2 = x1 + rect.w * zoom;
    const y2 = y1 + rect.h * zoom;
    const viewW = scroller.clientWidth;
    const viewH = scroller.clientHeight;
    if (x1 >= scroller.scrollLeft && y1 >= scroller.scrollTop && x2 <= scroller.scrollLeft + viewW && y2 <= scroller.scrollTop + viewH) return;
    scroller.scrollLeft = Math.max(0, x1 - 24);
    scroller.scrollTop = Math.max(0, y1 - 24);
  }

  function syncProps() {
    const items = selectedItems();
    const shapes = items.filter((item) => item.kind === "shape");
    const single = items.length === 1 ? items[0] : null;
    $("propTitle").textContent = !items.length ? "未选中" : single ? objectLabel(single) : "已选 " + items.length + " 个";
    const styleOk = shapes.length > 0 && shapes.length === items.length;
    $("styleFieldset").disabled = !styleOk;
    $("geomFieldset").disabled = !single;
    if (styleOk) {
      const first = shapes[0].obj;
      $("styleColor").value = first.color;
      $("styleLine").value = shapes.every((item) => item.obj.lineStyle === first.lineStyle) ? first.lineStyle : "solid";
      $("styleWidth").value = String(first.lineWidth);
    }
    const fields = $("geomFields");
    const key = single
      ? single.kind + ":" + single.obj.id
      : items.length ? "multi:" + items.map((item) => item.kind + item.obj.id).join(",") : "";
    if (fields.dataset.key !== key) buildGeom(single, key, items);
    else refreshGeomNumbers();
    updateActionButtons();
  }

  function buildGeom(sel, key, items) {
    const fields = $("geomFields");
    fields.dataset.key = key;
    fields.replaceChildren();
    if (!sel) {
      const note = document.createElement("p");
      note.className = "muted";
      note.textContent = items && items.length
        ? "已选 " + items.length + " 个。可以一起移动、复制或删除；图元还可以统一改样式。几何只编辑单个对象。"
        : "选择直线、椭圆、圆弧、放大或图片后，在这里修改。样式和几何都是改完自动生效。";
      fields.appendChild(note);
      return;
    }
    const specs = sel.kind === "layer"
      ? [["x", "X"], ["y", "Y"], ["width", "宽度"], ["height", "高度"]]
      : sel.obj.type === "line"
        ? [["x1", "X1"], ["y1", "Y1"], ["x2", "X2"], ["y2", "Y2"], ["length", "长度"]]
        : sel.obj.type === "arc"
          ? [["cx", "圆心 X"], ["cy", "圆心 Y"], ["r", "半径"], ["startAngle", "起始角 °"], ["endAngle", "终点角 °"]]
          : sel.obj.type === "ellipse"
            ? [["cx", "圆心 X"], ["cy", "圆心 Y"], ["rx", "横半径"], ["ry", "纵半径"]]
            : sel.obj.type === "rect"
              ? [["x", "X"], ["y", "Y"], ["w", "宽度"], ["h", "高度"]]
              : sel.obj.type === "magnify"
                ? [["x", "取景 X"], ["y", "取景 Y"], ["w", "取景宽"], ["h", "取景高"], ["vx", "放大图 X"], ["vy", "放大图 Y"], ["scale", "倍幅"]]
                : [["x", "X"], ["y", "Y"]];
    const grid = document.createElement("div");
    grid.className = "fields";
    specs.forEach(([name, label]) => {
      const wrap = document.createElement("label");
      wrap.appendChild(document.createTextNode(label));
      const input = document.createElement("input");
      input.type = "number";
      input.step = "any";
      input.dataset.key = name;
      input.value = name === "length"
        ? formatNum(G.lineLength(sel.obj.x1, sel.obj.y1, sel.obj.x2, sel.obj.y2))
        : formatNum(sel.obj[name]);
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          input.blur();
        }
      });
      input.addEventListener("blur", () => {
        if (!input.isConnected) return;
        applyGeometry();
      });
      wrap.appendChild(input);
      grid.appendChild(wrap);
    });
    fields.appendChild(grid);
    if (sel.kind === "layer") {
      const check = document.createElement("label");
      check.className = "check";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = sel.obj.keepAspect !== false;
      box.addEventListener("change", () => {
        if (sel.obj.locked) { box.checked = sel.obj.keepAspect !== false; return; }
        sel.obj.keepAspect = box.checked;
        commitChange();
        setStatus(box.checked ? "已保持宽高比" : "宽高已可分别修改");
      });
      check.append(box, document.createTextNode(" 保持宽高比"));
      fields.appendChild(check);
    }
    if (sel.obj.type === "arc") {
      const info = document.createElement("p");
      info.id = "arcInfo";
      info.className = "muted";
      fields.appendChild(info);
      const note = document.createElement("p");
      note.className = "muted";
      note.textContent = "0° 在三点钟方向，顺时针为正。应用后仍只显示劣弧；正好 180° 取顺时针半圆。";
      fields.appendChild(note);
      updateArcInfo(sel.obj);
    }
  }

  function formatNum(value) {
    if (!Number.isFinite(value)) return "";
    return String(Math.round(value * 1000) / 1000);
  }

  function refreshGeomNumbers() {
    const sel = selectedObject();
    if (!sel) return;
    const active = document.activeElement;
    $("geomFields").querySelectorAll("input[data-key]").forEach((input) => {
      if (input === active) return;
      if (input.dataset.key === "length") {
        input.value = formatNum(G.lineLength(sel.obj.x1, sel.obj.y1, sel.obj.x2, sel.obj.y2));
        return;
      }
      input.value = formatNum(sel.obj[input.dataset.key]);
    });
    if (sel.obj.type === "arc") updateArcInfo(sel.obj);
  }

  function updateArcInfo(shape) {
    const info = $("arcInfo");
    if (!info) return;
    const params = G.arcRenderParams(shape.startAngle, shape.endAngle);
    const half = Math.abs(G.clockwiseSweep(shape.startAngle, shape.endAngle) - 180) < 1e-6;
    info.textContent = params.sweep === 0
      ? "张角为 0°"
      : "劣弧 " + params.sweep.toFixed(2) + "°" + (half ? "（顺时针半圆）" : "");
  }

  function readGeom() {
    const values = {};
    let ok = true;
    $("geomFields").querySelectorAll("input[data-key]").forEach((input) => {
      const value = Number(input.value);
      if (!Number.isFinite(value)) ok = false;
      values[input.dataset.key] = value;
    });
    return ok ? values : null;
  }

  function applyStyle() {
    const items = selectedItems().filter((item) => item.kind === "shape");
    if (!items.length) return;
    const width = Number($("styleWidth").value);
    if (!Number.isInteger(width) || width < 1 || width > 20) {
      setStatus("线宽需为 1 到 20 的整数");
      return;
    }
    const color = $("styleColor").value;
    const lineStyle = $("styleLine").value;
    let changed = false;
    items.forEach((item) => {
      const shape = item.obj;
      if (shape.color === color && shape.lineStyle === lineStyle && shape.lineWidth === width) return;
      shape.color = color;
      shape.lineStyle = lineStyle;
      shape.lineWidth = width;
      changed = true;
    });
    if (!changed) return;
    commitChange();
    syncBounds(anchorPoint());
    setStatus(items.length > 1 ? "已应用样式到 " + items.length + " 个图元" : "已应用样式");
    requestRender();
  }

  function applyGeometry() {
    const sel = selectedObject();
    if (!sel) return;
    const before = clone(sel.obj);
    const values = readGeom();
    if (!values) { setStatus("请输入有效数字"); return; }
    let pinTopLeft = false;
    if (sel.kind === "layer") {
      if (sel.obj.locked) { setStatus("图层已锁定"); return; }
      const next = G.applyAspectSize(
        { w: sel.obj.width, h: sel.obj.height },
        { x: values.x, y: values.y, w: values.width, h: values.height },
        sel.obj.naturalWidth,
        sel.obj.naturalHeight,
        sel.obj.keepAspect !== false
      );
      if (!next) { setStatus("请输入有效的位置和尺寸"); return; }
      const pageW = scroller.clientWidth / state.zoom;
      const pageH = scroller.clientHeight / state.zoom;
      const biggerThanPage = sel.obj.width > pageW + 0.5 || sel.obj.height > pageH + 0.5;
      const shrinking = next.w < sel.obj.width - 1e-6 || next.h < sel.obj.height - 1e-6;
      if (biggerThanPage && shrinking) {
        next.x = 0;
        next.y = 0;
        pinTopLeft = true;
      }
      sel.obj.x = next.x;
      sel.obj.y = next.y;
      sel.obj.width = next.w;
      sel.obj.height = next.h;
    } else if (sel.obj.type === "line") {
      if (!(values.length >= 0)) { setStatus("长度不能为负"); return; }
      const dx = values.x2 - values.x1;
      const dy = values.y2 - values.y1;
      const current = Math.hypot(dx, dy);
      const endpointsSame = ["x1", "y1", "x2", "y2"].every((key) => Math.abs(values[key] - sel.obj[key]) < 1e-9);
      if (endpointsSame && Math.abs(values.length - current) > 1e-6) {
        if (current < 1e-9) {
          values.x2 = values.x1 + values.length;
          values.y2 = values.y1;
        } else {
          const scale = values.length / current;
          values.x2 = values.x1 + dx * scale;
          values.y2 = values.y1 + dy * scale;
        }
      }
      sel.obj.x1 = values.x1;
      sel.obj.y1 = values.y1;
      sel.obj.x2 = values.x2;
      sel.obj.y2 = values.y2;
    } else if (sel.obj.type === "magnify") {
      if (!(values.w >= 8) || !(values.h >= 8)) { setStatus("取景宽和高都需至少 8"); return; }
      const scale = Math.round(Number(values.scale));
      if (!Number.isInteger(scale) || scale < 2 || scale > 8) { setStatus("倍幅需为 2 到 8 的整数"); return; }
      sel.obj.x = values.x;
      sel.obj.y = values.y;
      sel.obj.w = values.w;
      sel.obj.h = values.h;
      sel.obj.vx = values.vx;
      sel.obj.vy = values.vy;
      sel.obj.scale = scale;
    } else if (sel.obj.type === "rect") {
      if (!(values.w > 0) || !(values.h > 0)) { setStatus("宽和高都需大于 0"); return; }
      sel.obj.x = values.x;
      sel.obj.y = values.y;
      sel.obj.w = values.w;
      sel.obj.h = values.h;
    } else if (sel.obj.type === "ellipse") {
      if (!(values.rx > 0) || !(values.ry > 0)) { setStatus("横半径和纵半径都需大于 0"); return; }
      sel.obj.cx = values.cx;
      sel.obj.cy = values.cy;
      sel.obj.rx = values.rx;
      sel.obj.ry = values.ry;
    } else if (sel.obj.type === "intersection") {
      sel.obj.x = values.x;
      sel.obj.y = values.y;
    } else {
      if (!(values.r > 0)) { setStatus("半径需大于 0"); return; }
      sel.obj.cx = values.cx;
      sel.obj.cy = values.cy;
      sel.obj.r = values.r;
      sel.obj.startAngle = G.normDeg(values.startAngle);
      sel.obj.endAngle = G.normDeg(values.endAngle);
    }
    if (geometrySame(before, sel.obj)) return;
    commitChange();
    syncBounds(anchorPoint());
    if (pinTopLeft) {
      scroller.scrollLeft = 0;
      scroller.scrollTop = 0;
    }
    refreshGeomNumbers();
    setStatus("已应用几何");
    requestRender();
  }

  function geometrySame(before, after) {
    const keys = before.type === "line" ? ["x1", "y1", "x2", "y2"]
      : before.type === "magnify" ? ["x", "y", "w", "h", "vx", "vy", "scale"]
      : before.type === "rect" ? ["x", "y", "w", "h"]
      : before.type === "ellipse" ? ["cx", "cy", "rx", "ry"]
      : before.type === "arc" ? ["cx", "cy", "r", "startAngle", "endAngle"]
      : before.type ? ["x", "y"]
      : ["x", "y", "width", "height"];
    return keys.every((key) => {
      const left = key.endsWith("Angle") ? G.normDeg(before[key]) : Number(before[key]);
      const right = key.endsWith("Angle") ? G.normDeg(after[key]) : Number(after[key]);
      return Math.abs(left - right) < 1e-6;
    });
  }

  async function clearAll() {
    if (!state.layers.length && !state.shapes.length && !state.draft) {
      setStatus("没有可清空的内容");
      return;
    }
    const choice = await openModal({
      title: "清空全部",
      message: "删除全部图层和图元？可以用撤销恢复。",
      buttons: [
        { id: "ok", label: "清空", primary: true },
        { id: "cancel", label: "取消" },
      ],
    });
    if (choice.id !== "ok") return;
    images.clear();
    state.layers = [];
    state.shapes = [];
    state.selection = null;
    state.draft = null;
    state.ixFirstId = null;
    state.interaction = null;
    state.hoverId = null;
    state.zoom = 1;
    state.projectHandle = null;
    state.desktopPath = null;
    state.projectName = "未命名.annot";
    pushHistory();
    rememberSaved();
    try { await snapDelete(); } catch (err) { /* the canvas is already clear */ }
    state.bounds = G.computeCanvasBounds([], []);
    syncSpacer();
    scroller.scrollLeft = 0;
    scroller.scrollTop = 0;
    renderLayers();
    syncProps();
    updateChrome();
    setStatus("已清空");
    requestRender();
  }

  function revokeAll() {
    images.forEach((stored) => URL.revokeObjectURL(stored.url));
    images.clear();
  }

  function loadFileImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => {
        if (!image.naturalWidth || !image.naturalHeight) {
          URL.revokeObjectURL(url);
          reject(new Error("无法读取图片"));
          return;
        }
        resolve({ image, url, width: image.naturalWidth, height: image.naturalHeight });
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("无法读取图片"));
      };
      image.src = url;
    });
  }

  async function attachImage(layer, file, mode, overridePath) {
    const loaded = await loadFileImage(file);
    images.set(layer.id, loaded);
    const absolute = G.isAbsolutePath(overridePath) ? overridePath : absolutePathFromFile(file);
    if (mode !== "keep-path") layer.path = absolute || (file && file.name) || layer.path || "";
    else if (absolute) layer.path = absolute;
    rememberImage(layer.path, file);
    layer.missing = false;
    layer.pending = false;
    layer.naturalWidth = loaded.width;
    layer.naturalHeight = loaded.height;
    if (mode === "background" || mode === "new") {
      layer.width = loaded.width;
      layer.height = loaded.height;
    }
  }

  async function importImageFile(file, reveal, overridePath) {
    const loaded = await loadFileImage(file);
    syncBounds(anchorPoint());
    const place = G.initialImagePlacement(state.layers.length > 0, state.bounds);
    const layer = {
      id: uid("img"),
      path: filePath(file, overridePath),
      x: place.x,
      y: place.y,
      width: loaded.width,
      height: loaded.height,
      naturalWidth: loaded.width,
      naturalHeight: loaded.height,
      isBackground: place.isBackground,
      keepAspect: true,
      missing: false,
      pending: false,
    };
    images.set(layer.id, loaded);
    rememberImage(layer.path, file);
    if (place.isBackground) state.layers.unshift(layer);
    else state.layers.push(layer);
    selectOnly("layer", layer.id);
    commitChange();
    syncBounds(anchorPoint());
    if (reveal) revealRect({ x: layer.x, y: layer.y, w: layer.width, h: layer.height });
    renderLayers();
    syncProps();
    setStatus("已导入 " + file.name);
    requestRender();
    return place.isBackground;
  }

  async function importImages() {
    const files = await pickFiles("image/*,.png,.jpg,.jpeg,.gif,.webp,.bmp", true);
    if (!files || !files.length) return;
    const startedEmpty = state.layers.length === 0;
    for (const file of files) {
      try {
        await importImageFile(file, !startedEmpty);
      } catch (err) {
        setStatus(err.message || "无法读取图片");
      }
    }
    if (startedEmpty && state.layers.length) fitWindow();
  }

  async function replaceSelectedImage() {
    const index = selectedLayerIndex();
    if (index < 0) return;
    const layer = state.layers[index];
    if (layer.locked) { setStatus("图层已锁定"); return; }
    const file = await pickFiles("image/*,.png,.jpg,.jpeg,.gif,.webp,.bmp", false);
    if (!file) return;
    try {
      await attachImage(layer, file, "keep");
      commitChange();
      syncBounds(anchorPoint());
      renderLayers();
      syncProps();
      setStatus("已更换图片，位置和大小与原图一致");
      requestRender();
    } catch (err) {
      setStatus(err.message || "无法读取图片");
    }
  }

  function pickFiles(accept, multiple) {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = accept;
      input.multiple = Boolean(multiple);
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      input.addEventListener("change", () => {
        const files = [...input.files];
        finish(multiple ? files : (files[0] || null));
      });
      input.addEventListener("cancel", () => finish(multiple ? [] : null));
      input.click();
    });
  }

  async function handleDrop(dataTransfer) {
    if (!modal.hidden) return;
    const files = [...dataTransfer.files];
    const handles = [];
    if (dataTransfer.items) {
      for (let i = 0; i < dataTransfer.items.length; i++) {
        const item = dataTransfer.items[i];
        if (item.kind === "file" && item.getAsFileSystemHandle) {
          try { handles[i] = await item.getAsFileSystemHandle(); } catch (err) { handles[i] = null; }
        }
      }
    }
    const annotIndex = files.findIndex((file) => /\.annot$/i.test(file.name) && !/\.json$/i.test(file.name));
    const jsonIndex = files.findIndex((file) => /\.json$/i.test(file.name));
    const projectIndex = annotIndex >= 0 ? annotIndex : jsonIndex;
    if (projectIndex >= 0) {
      const handle = handles[projectIndex] && handles[projectIndex].kind !== "directory" ? handles[projectIndex] : null;
      const companions = files.filter((file, index) => index !== projectIndex && isImageFile(file));
      await loadProjectFile(files[projectIndex], handle, companions, desktopFilePath(files[projectIndex]));
      return;
    }
    const startedEmpty = state.layers.length === 0;
    const droppedPaths = pathsFromDataTransfer(dataTransfer);
    for (const file of files.filter(isImageFile)) {
      const matched = droppedPaths.find((path) => basename(path).toLowerCase() === file.name.toLowerCase());
      try { await importImageFile(file, !startedEmpty, matched || ""); } catch (err) { setStatus(err.message || "无法读取图片"); }
    }
    if (startedEmpty && state.layers.length) fitWindow();
  }

  async function ensureSavedOrDiscard() {
    if (!state.dirty) return true;
    const choice = await openModal({
      title: "未保存的修改",
      message: "当前项目有未保存的修改。打开另一项目或离开前，要先保存吗？",
      buttons: [
        { id: "save", label: "保存", primary: true },
        { id: "discard", label: "不保存" },
        { id: "cancel", label: "取消" },
      ],
    });
    if (choice.id === "save") return saveProject();
    return choice.id === "discard";
  }

  async function openProject() {
    let chosen = null;
    try {
      if (desktop()) {
        const picked = await desktop().openFile({
          filters: [
            { name: "标注项目", extensions: ["annot"] },
            { name: "旧版项目", extensions: ["json"] },
          ],
        });
        if (!picked) return;
        const file = new File([picked.data], picked.name);
        chosen = { file, handle: null, desktopPath: picked.path };
      } else if (canUsePicker("showOpenFilePicker")) {
        const [handle] = await window.showOpenFilePicker({
          multiple: false,
          types: [
            { description: "标注项目", accept: { "application/octet-stream": [".annot"] } },
            { description: "旧版项目", accept: { "application/json": [".json"] } },
          ],
        });
        chosen = { file: await handle.getFile(), handle };
      } else {
        const file = await pickFiles(".annot,.annot.json,.json,application/json", false);
        if (file) chosen = { file, handle: null };
      }
    } catch (err) {
      if (err && err.name === "AbortError") return;
      setStatus("打开失败");
      return;
    }
    if (!chosen) return;
    await loadProjectFile(chosen.file, chosen.handle, [], chosen.desktopPath || "");
  }

  async function loadProjectFile(file, handle, companions, desktopPath) {
    let data;
    let packed = null;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const zipFile = bytes.length > 3 && bytes[0] === 0x50 && bytes[1] === 0x4b && !/\.json$/i.test(file.name);
      if (zipFile) {
        if (typeof JSZip === "undefined") { setStatus("无法读取项目，缺少打包组件"); return; }
        const zip = await JSZip.loadAsync(bytes);
        const entry = zip.file("project.json");
        if (!entry) { setStatus("无法识别项目文件"); return; }
        data = JSON.parse(await entry.async("string"));
        packed = zip;
      } else {
        data = JSON.parse(new TextDecoder().decode(bytes));
      }
    } catch (err) { setStatus("无法识别项目文件"); return; }
    let parsed;
    try { parsed = G.parseProject(data); } catch (err) { setStatus(err.message || "无法识别项目文件"); return; }
    if (!(await ensureSavedOrDiscard())) return;
    images.clear();
    state.layers = parsed.layers.map((layer) => Object.assign(layer, { pending: true, missing: false }));
    state.shapes = parsed.shapes;
    state.selection = null;
    state.draft = null;
    state.ixFirstId = null;
    state.interaction = null;
    state.hoverId = null;
    state.projectHandle = handle || null;
    state.desktopPath = desktopPath && /\.annot$/i.test(desktopPath) && !/\.json$/i.test(desktopPath) ? desktopPath : null;
    state.projectName = file.name;
    state.dirty = false;
    bumpSeq();
    state.zoom = 1;
    state.bounds = G.computeCanvasBounds(state.layers, state.shapes);
    syncSpacer();
    scroller.scrollLeft = 0;
    scroller.scrollTop = 0;
    renderLayers();
    syncProps();
    updateChrome();
    requestRender();
    if (packed) await attachPackedImages(packed);
    const changed = await resolveImages(companions);
    state.dirty = changed;
    updateChrome();
    renderLayers();
    fitWindow();
    try { await persistSnapshot(); } catch (err) { /* the file is already open */ }
    pushHistory();
    if (!changed) savedHistoryIndex = historyIndex;
    state.dirty = changed;
    updateChrome();
    setStatus("已打开 " + file.name + (parsed.warnings.length ? "，" + parsed.warnings[0] : ""));
  }

  async function resolveImages(companions) {
    const pool = companions.slice();
    let changed = false;
    for (const layer of state.layers) {
      const name = basename(layer.path).toLowerCase();
      const index = pool.findIndex((file) => file.name.toLowerCase() === name);
      if (index < 0) continue;
      const file = pool.splice(index, 1)[0];
      try { await attachImage(layer, file, "keep-path"); } catch (err) {
        layer.pending = false;
        layer.missing = true;
      }
    }
    for (const layer of state.layers) {
      if (images.has(layer.id)) {
        layer.pending = false;
        layer.missing = false;
        continue;
      }
      const remembered = await recallImage(layer.path);
      if (remembered) {
        try {
          await attachImage(layer, remembered, "keep-path");
          continue;
        } catch (err) { /* ask the user to pick the file */ }
      }
      const choice = await openModal({
        title: "图片丢失",
        message: "找不到图片「" + (layer.path || "未命名") + "」。可以重新指定文件，或让该层显示为“图片缺失”。其余内容会照常恢复。",
        buttons: [
          { id: "pick", label: "重新指定", primary: true, action: async () => {
            const file = await pickFiles("image/*,.png,.jpg,.jpeg,.gif,.webp,.bmp", false);
            if (!file) return false;
            return { file };
          } },
          { id: "missing", label: "图片缺失" },
        ],
      });
      if (choice.id === "pick" && choice.file) {
        try {
          await attachImage(layer, choice.file, "keep");
          changed = true;
          continue;
        } catch (err) {
          setStatus("无法读取图片");
        }
      }
      layer.pending = false;
      layer.missing = true;
    }
    return changed;
  }

  function projectDownloadName() {
    const name = state.projectName || "未命名.annot";
    if (/\.annot$/i.test(name) && !/\.json$/i.test(name)) return name;
    return name.replace(/\.annot\.json$/i, "").replace(/\.json$/i, "") + ".annot";
  }

  function exportStem() {
    return projectDownloadName().replace(/\.annot$/i, "");
  }

  function imageExtension(type, path) {
    if (type === "image/jpeg") return ".jpg";
    if (type === "image/png") return ".png";
    if (type === "image/gif") return ".gif";
    if (type === "image/webp") return ".webp";
    if (type === "image/bmp") return ".bmp";
    const match = /\.(png|jpe?g|gif|webp|bmp)$/i.exec(path || "");
    if (!match) return ".png";
    return match[0].toLowerCase() === ".jpeg" ? ".jpg" : match[0].toLowerCase();
  }

  function packedImageName(id, ext) {
    const safe = String(id || "image").replace(/[^A-Za-z0-9._-]+/g, "_");
    return "images/" + safe + ext;
  }

  async function attachPackedImages(zip) {
    for (const layer of state.layers) {
      const name = layer.imageFile || "";
      if (!name || name.indexOf("..") >= 0 || !/^images\/[^/]+$/.test(name)) continue;
      const entry = zip.file(name);
      if (!entry) continue;
      try {
        const blob = await entry.async("blob");
        const file = new File([blob], name.split("/").pop(), { type: blob.type || "image/png" });
        await attachImage(layer, file, "keep-path");
      } catch (err) {
        layer.pending = false;
        layer.missing = true;
      }
    }
  }

  async function projectArchive() {
    if (typeof JSZip === "undefined") throw new Error("缺少 JSZip");
    const zip = new JSZip();
    const layers = state.layers.map((layer) => Object.assign({}, layer));
    for (const layer of layers) {
      const stored = images.get(layer.id);
      if (!stored || !stored.url) {
        layer.imageFile = "";
        continue;
      }
      const blob = await fetch(stored.url).then((response) => response.blob());
      layer.imageFile = packedImageName(layer.id, imageExtension(blob.type, layer.path));
      zip.file(layer.imageFile, blob);
    }
    zip.file("project.json", JSON.stringify(G.serializeProject(layers, state.shapes), null, 2));
    return zip.generateAsync({ type: "blob", compression: "DEFLATE" });
  }

  function pathsFromDataTransfer(dataTransfer) {
    let raw = "";
    try { raw = dataTransfer.getData("text/uri-list") || dataTransfer.getData("text/plain") || ""; } catch (err) { raw = ""; }
    return raw.split(/\r?\n/).map((line) => G.fileUriToPath(line)).filter((path) => G.isAbsolutePath(path));
  }

  function rememberImage(path, blob) {
    if (!path || !blob) return Promise.resolve();
    const record = { blob, type: blob.type || "image/png", name: blob.name || basename(path) };
    return openSnapDb().then((db) => new Promise((resolve) => {
      const tx = db.transaction("files", "readwrite");
      tx.objectStore("files").put(record, path);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
    })).catch(() => {});
  }

  function recallImage(path) {
    if (!path) return Promise.resolve(null);
    return openSnapDb().then((db) => new Promise((resolve) => {
      const request = db.transaction("files", "readonly").objectStore("files").get(path);
      request.onsuccess = () => {
        db.close();
        const record = request.result;
        if (!record || !record.blob) { resolve(null); return; }
        const name = record.name || basename(path);
        const file = record.blob instanceof File
          ? record.blob
          : new File([record.blob], name, { type: record.type || record.blob.type || "image/png" });
        resolve(file);
      };
      request.onerror = () => { db.close(); resolve(null); };
    })).catch(() => null);
  }

  function imagePathNote() {
    const missing = state.layers.filter((layer) => !G.isAbsolutePath(layer.path));
    if (!state.layers.length || !missing.length) return "";
    return "。有 " + missing.length + " 张图片浏览器没给出绝对路径，已按当前路径记住，再次打开会自动对上";
  }

  function openSnapDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("weld-annot", 2);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("snapshot")) request.result.createObjectStore("snapshot");
        if (!request.result.objectStoreNames.contains("files")) request.result.createObjectStore("files");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function snapPut(value) {
    return openSnapDb().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction("snapshot", "readwrite");
      tx.objectStore("snapshot").put(value, "latest");
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    }));
  }

  function snapGet() {
    return openSnapDb().then((db) => new Promise((resolve, reject) => {
      const request = db.transaction("snapshot", "readonly").objectStore("snapshot").get("latest");
      request.onsuccess = () => { db.close(); resolve(request.result || null); };
      request.onerror = () => { db.close(); reject(request.error); };
    }));
  }

  function snapDelete() {
    return openSnapDb().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction("snapshot", "readwrite");
      tx.objectStore("snapshot").delete("latest");
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    }));
  }

  async function persistSnapshot() {
    const storedImages = [];
    for (const layer of state.layers) {
      const stored = images.get(layer.id);
      if (!stored || !stored.url) continue;
      const blob = await fetch(stored.url).then((response) => response.blob());
      if (layer.path) await rememberImage(layer.path, blob);
      storedImages.push({
        id: layer.id,
        type: blob.type || "image/png",
        buffer: await blob.arrayBuffer(),
      });
    }
    await snapPut({
      project: G.serializeProject(state.layers, state.shapes),
      images: storedImages,
      name: state.projectName,
      savedAt: Date.now(),
    });
  }

  function loadImageUrl(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("无法读取图片"));
      image.src = url;
    });
  }

  async function restoreSnapshot() {
    let snap = null;
    try { snap = await snapGet(); } catch (err) { snap = null; }
    if (!snap || !snap.project) {
      fitWindow();
      setStatus("就绪");
      resetHistory(true);
      return;
    }
    let parsed;
    try { parsed = G.parseProject(snap.project); } catch (err) {
      fitWindow();
      setStatus("就绪");
      resetHistory(true);
      return;
    }
    if (!parsed.layers.length && !parsed.shapes.length) {
      fitWindow();
      setStatus("就绪");
      resetHistory(true);
      return;
    }
    revokeAll();
    state.layers = parsed.layers.map((layer) => Object.assign(layer, { pending: false, missing: true }));
    state.shapes = parsed.shapes;
    state.projectName = snap.name || state.projectName;
    state.dirty = false;
    state.selection = null;
    bumpSeq();
    for (const item of snap.images || []) {
      const layer = state.layers.find((entry) => entry.id === item.id);
      if (!layer || !item.buffer) continue;
      const url = URL.createObjectURL(new Blob([item.buffer], { type: item.type || "image/png" }));
      try {
        const image = await loadImageUrl(url);
        images.set(layer.id, { image, url, width: image.naturalWidth, height: image.naturalHeight });
        layer.missing = false;
        layer.naturalWidth = layer.naturalWidth || image.naturalWidth;
        layer.naturalHeight = layer.naturalHeight || image.naturalHeight;
      } catch (err) {
        URL.revokeObjectURL(url);
        layer.missing = true;
      }
    }
    renderLayers();
    syncProps();
    fitWindow();
    resetHistory(true);
    setStatus("已恢复上次保存（" + state.layers.length + " 个图层，" + state.shapes.length + " 个图元）");
  }

  async function saveProject() {
    const filename = projectDownloadName();
    if (desktop()) {
      let blob;
      try { blob = await projectArchive(); } catch (err) { setStatus("保存失败"); return false; }
      try {
        const existing = state.desktopPath && /\.annot$/i.test(state.desktopPath) && !/\.json$/i.test(state.desktopPath) ? state.desktopPath : "";
        const saved = await desktop().saveBytes({
          defaultPath: filename,
          filePath: existing,
          filters: [{ name: "标注项目", extensions: ["annot"] }],
          extension: "annot",
          bytes: new Uint8Array(await blob.arrayBuffer()),
        });
        if (!saved) { setStatus("已取消保存"); return false; }
        state.desktopPath = saved;
        state.projectHandle = null;
        state.projectName = basename(saved);
        try { await persistSnapshot(); } catch (err) { /* the file is already written */ }
        rememberSaved();
        const summary = state.layers.length + " 个图层，" + state.shapes.length + " 个图元";
        const packed = state.layers.filter((layer) => images.has(layer.id)).length;
        setStatus("已保存 " + state.projectName + "（" + summary + "，" + packed + " 张图片已打包）");
        return true;
      } catch (err) {
        setStatus("保存失败");
        return false;
      }
    }
    const reuse = state.projectHandle
      && state.projectHandle.createWritable
      && canUsePicker("showSaveFilePicker")
      && /\.annot$/i.test(state.projectName)
      && !/\.json$/i.test(state.projectName)
      ? state.projectHandle
      : null;
    let handle = reuse;
    if (!handle && canUsePicker("showSaveFilePicker")) {
      const started = performance.now();
      try {
        handle = await window.showSaveFilePicker({
          suggestedName: filename,
          excludeAcceptAllOption: true,
          types: [{ description: "标注项目", accept: { "application/x-weld-annot": [".annot"] } }],
        });
      } catch (err) {
        if (err && err.name === "AbortError" && performance.now() - started > 500) {
          setStatus("已取消保存");
          return false;
        }
        handle = null;
      }
    }
    let blob;
    try { blob = await projectArchive(); } catch (err) { setStatus("保存失败"); return false; }
    let wroteFile = false;
    try {
      if (handle && handle.createWritable) {
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        state.projectHandle = handle;
        state.projectName = handle.name || filename;
        wroteFile = true;
      } else {
        downloadBlob(blob, filename);
        state.projectName = filename;
      }
      try { await persistSnapshot(); } catch (err) { /* the file download still counts */ }
      rememberSaved();
      const summary = state.layers.length + " 个图层，" + state.shapes.length + " 个图元";
      const packed = state.layers.filter((layer) => images.has(layer.id)).length;
      setStatus((wroteFile ? "已保存 " : "已下载 ") + (state.projectName || filename) + "（" + summary + "，" + packed + " 张图片已打包）");
      if (!wroteFile) {
        await openModal({
          title: "已保存",
          message: "已下载 " + filename + "（" + summary + "）。图片和图元都在这个文件里。请到浏览器的下载栏查看。刷新页面也会自动恢复。",
          buttons: [{ id: "ok", label: "好", primary: true }],
        });
      }
      return true;
    } catch (err) {
      setStatus("保存失败");
      return false;
    }
  }

  async function emfBytes() {
    const pictures = [];
    for (const layer of state.layers) {
      const stored = images.get(layer.id);
      if (!stored || !stored.image || !stored.image.naturalWidth || !(layer.width > 0) || !(layer.height > 0)) continue;
      const board = document.createElement("canvas");
      board.width = stored.image.naturalWidth;
      board.height = stored.image.naturalHeight;
      const ctx = board.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(stored.image, 0, 0);
      const pixels = ctx.getImageData(0, 0, board.width, board.height);
      pictures.push({
        x: layer.x,
        y: layer.y,
        width: layer.width,
        height: layer.height,
        pixelWidth: board.width,
        pixelHeight: board.height,
        rgba: pixels.data,
      });
    }
    state.shapes.forEach((shape) => {
      if (shape.type !== "magnify") return;
      const picture = magnifyPicture(shape);
      if (picture) pictures.push(picture);
    });
    return G.buildEmf(state.shapes, pictures);
  }

  async function copyEmfToVisio() {
    const bytes = await emfBytes();
    if (!bytes) {
      setStatus("没有可复制的图片或图元");
      return;
    }
    try {
      if (desktop()) {
        await desktop().copyEmf(bytes);
      } else {
        const response = await fetch("/api/copy-emf", { method: "POST", body: bytes });
        if (!response.ok) throw new Error(await response.text());
      }
      setStatus("已复制。在 Visio 中粘贴后取消组合，图片和图元会分开");
    } catch (err) {
      setStatus(desktop() ? "复制失败" : "复制失败。请关掉旧窗口，用 start.bat 重新打开后再试");
    }
  }

  async function exportEmf() {
    const bytes = await emfBytes();
    if (!bytes) {
      await openModal({
        title: "无法导出",
        message: "当前没有可导出的图片或图元。",
        buttons: [{ id: "ok", label: "确定", primary: true }],
      });
      return;
    }
    const name = exportStem() + ".emf";
    try {
      if (desktop()) {
        const saved = await desktop().saveBytes({
          defaultPath: name,
          filters: [{ name: "Enhanced Metafile", extensions: ["emf"] }],
          extension: "emf",
          bytes,
        });
        if (!saved) return;
      } else if (canUsePicker("showSaveFilePicker")) {
        const handle = await window.showSaveFilePicker({
          suggestedName: name,
          types: [{ description: "Enhanced Metafile", accept: { "application/octet-stream": [".emf"] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(bytes);
        await writable.close();
      } else {
        downloadBlob(new Blob([bytes], { type: "image/emf" }), name);
      }
      setStatus("已导出 " + name + "。在 Visio 中插入后取消组合，图片和图元会分开");
    } catch (err) {
      if (err && err.name === "AbortError") return;
      setStatus("导出 EMF 失败");
    }
  }

  async function exportPng() {
    state.bounds = G.computeCanvasBounds(state.layers, state.shapes);
    const size = G.exportPixelSize(state.bounds);
    if (!size.ok) {
      await openModal({
        title: "无法导出",
        message: size.message,
        buttons: [{ id: "ok", label: "确定", primary: true }],
      });
      return;
    }
    const choice = await openModal({
      title: "导出 PNG",
      message: "将导出 " + size.width + " × " + size.height + " 像素的白底 PNG。图片按从下到上贴上，再重画图元。DPI 只写入文件信息，不改变像素尺寸。",
      fields: [{ id: "dpi", label: "DPI", value: "300", type: "number", min: 72, max: 1200, step: 1 }],
      buttons: [
        { id: "ok", label: "导出", primary: true, validate: (values, error) => {
          const dpi = Number(String(values.dpi).trim());
          if (!Number.isInteger(dpi) || dpi < 72 || dpi > 1200) {
            error.textContent = "DPI 需为 72 到 1200 的整数";
            return false;
          }
          values.dpi = String(dpi);
          error.textContent = "";
          return true;
        }, action: async (values, error) => {
          const dpi = Number(values.dpi);
          const name = exportStem() + ".png";
          try {
            const bytes = await renderPng(size, dpi);
            if (desktop()) {
              const saved = await desktop().saveBytes({
                defaultPath: name,
                filters: [{ name: "PNG", extensions: ["png"] }],
                extension: "png",
                bytes,
              });
              if (!saved) return { id: "cancel" };
            } else if (canUsePicker("showSaveFilePicker")) {
              const handle = await window.showSaveFilePicker({
                suggestedName: name,
                types: [{ description: "PNG", accept: { "image/png": [".png"] } }],
              });
              const writable = await handle.createWritable();
              await writable.write(bytes);
              await writable.close();
            } else {
              downloadBlob(new Blob([bytes], { type: "image/png" }), name);
            }
            setStatus("已导出 " + size.width + "×" + size.height + " PNG，" + dpi + " DPI");
            return {};
          } catch (err) {
            if (err && err.name === "AbortError") return { id: "cancel" };
            error.textContent = "导出失败";
            return false;
          }
        } },
        { id: "cancel", label: "取消" },
      ],
    });
    if (choice.id === "ok") requestRender();
  }

  function renderPng(size, dpi) {
    const board = document.createElement("canvas");
    board.width = size.width;
    board.height = size.height;
    const ctx = board.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.setTransform(1, 0, 0, 1, -state.bounds.x, -state.bounds.y);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    state.layers.forEach((layer) => drawLayer(ctx, layer));
    state.shapes.forEach((shape) => drawShape(ctx, shape));
    return new Promise((resolve, reject) => {
      board.toBlob(async (blob) => {
        if (!blob) { reject(new Error("导出失败")); return; }
        resolve(G.injectPngDpi(new Uint8Array(await blob.arrayBuffer()), dpi));
      }, "image/png");
    });
  }

  function downloadBlob(blob, filename) {
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function openModal({ title, message, fields = [], buttons }) {
    return new Promise((resolve) => {
      const titleEl = $("modalTitle");
      const messageEl = $("modalMessage");
      const fieldsEl = $("modalFields");
      const errorEl = $("modalError");
      const buttonsEl = $("modalButtons");
      titleEl.textContent = title;
      messageEl.textContent = message;
      errorEl.textContent = "";
      fieldsEl.replaceChildren();
      buttonsEl.replaceChildren();
      fields.forEach((field) => {
        const label = document.createElement("label");
        label.className = "modal-field";
        label.appendChild(document.createTextNode(field.label));
        const input = document.createElement("input");
        input.id = "modal-field-" + field.id;
        input.type = field.type || "text";
        input.value = field.value || "";
        if (field.min != null) input.min = String(field.min);
        if (field.max != null) input.max = String(field.max);
        if (field.step != null) input.step = String(field.step);
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            const primary = buttonsEl.querySelector(".primary");
            if (primary) primary.click();
          }
        });
        label.appendChild(input);
        fieldsEl.appendChild(label);
      });
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        document.removeEventListener("keydown", onKey, true);
        modal.hidden = true;
        resolve(result);
      };
      const onKey = (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        finish({ id: "cancel", values: {} });
      };
      document.addEventListener("keydown", onKey, true);
      buttons.forEach((spec) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = spec.label;
        if (spec.primary) button.className = "primary";
        button.addEventListener("click", async () => {
          const values = {};
          fields.forEach((field) => {
            const input = $("modal-field-" + field.id);
            values[field.id] = input ? input.value : "";
          });
          if (spec.validate && !spec.validate(values, errorEl)) return;
          if (spec.action) {
            const outcome = await spec.action(values, errorEl);
            if (outcome === false) return;
            finish(Object.assign({ id: spec.id, values }, outcome || {}));
            return;
          }
          finish({ id: spec.id, values });
        });
        buttonsEl.appendChild(button);
      });
      modal.hidden = false;
      const first = fieldsEl.querySelector("input") || buttonsEl.querySelector(".primary") || buttonsEl.querySelector("button");
      if (first) {
        first.focus();
        if (first.select) first.select();
      }
    });
  }
})();
