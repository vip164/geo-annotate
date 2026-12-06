(function () {
  "use strict";

  const G = window.WeldGeom;
  const TOOL_NAMES = { select: "选择", line: "直线", ellipse: "椭圆", arc: "圆弧" };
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
    interaction: null,
    projectHandle: null,
    projectName: "未命名.annot.json",
    lastPointer: null,
    pointerSeen: false,
    seq: 1,
    snapEnabled: true,
  };
  const images = new Map();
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
    bindChrome();
    bindPointer();
    bindKeys();
    bindDrop(toolbar);
    bindDrop(layerPanel);
    bindDrop(viewport);
    window.addEventListener("beforeunload", (event) => {
      if (!state.dirty) return;
      event.preventDefault();
      event.returnValue = "";
    });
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
    $("applyStyle").addEventListener("click", applyStyle);
    $("applyGeom").addEventListener("click", applyGeometry);
    $("styleWidth").addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        applyStyle();
      }
    });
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
      if (event.shiftKey) return;
      if (lower === "v") setTool("select");
      else if (lower === "l") setTool("line");
      else if (lower === "e") setTool("ellipse");
      else if (lower === "a") setTool("arc");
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
    savedHistoryIndex = historyIndex;
    state.dirty = false;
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
    state.selection = [{ kind, id }];
  }

  function isSelected(kind, id) {
    return Boolean(state.selection && state.selection.some((item) => item.kind === kind && item.id === id));
  }

  function toggleSelection(kind, id) {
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
    return "交点";
  }

  function currentHint() {
    if (state.tool === "select") return "点击选中。拖控制柄改端点、半径或角度。方向键微调 1 像素，Shift 为 10 像素。空白处拖出矩形可框选。";
    if (state.tool === "line") return "按下拖动、松开生成。靠近端点、中点或其他线会吸附。Shift 锁定水平或竖直。短于 1 像素不生成。";
    if (state.tool === "ellipse") return "按下定圆心，拖到外接矩形一角后松开。靠近直线会贴边。Shift 画正圆。过小不生成。";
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
    $("projectLabel").textContent = state.projectName + (state.dirty ? " · 未保存" : "");
    document.title = (state.dirty ? "● " : "") + "焊接示意图标注";
    document.querySelectorAll("[data-tool]").forEach((button) => {
      const on = button.dataset.tool === state.tool;
      button.classList.toggle("active", on);
      button.setAttribute("aria-pressed", on ? "true" : "false");
    });
    $("zoomLabel").textContent = Math.round(state.zoom * 100) + "%";
    updateActionButtons();
  }

  function updateActionButtons() {
    const index = selectedLayerIndex();
    const layer = index >= 0 ? state.layers[index] : null;
    $("layerUp").disabled = !layer || index === state.layers.length - 1;
    $("layerDown").disabled = !layer || index === 0;
    $("layerTop").disabled = !layer || index === state.layers.length - 1;
    $("layerBottom").disabled = !layer || index === 0;
    $("layerBackground").disabled = !layer || layer.isBackground;
    $("layerReplace").disabled = !layer;
    $("layerDelete").disabled = !layer;
    const items = selectedItems();
    $("copyShape").disabled = !items.length;
    $("deleteSel").disabled = !items.length;
    const undoButton = $("undoChange");
    const redoButton = $("redoChange");
    if (undoButton) undoButton.disabled = historyIndex <= 0;
    if (redoButton) redoButton.disabled = historyIndex < 0 || historyIndex >= history.length - 1;
  }

  function contentShapes() {
    const shapes = state.shapes.slice();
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
      if (haloColor(shape)) drawHalo(ctx, shape, haloColor(shape));
      drawShape(ctx, shape);
    });
    drawDraft(ctx);
    ctx.restore();
    drawScreenChrome(ctx);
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
      activeHandles().forEach((handle) => drawHandle(ctx, handle.x, handle.y));
    }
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
    if (state.tool !== "select" || !state.selection) return [];
    const sel = selectedObject();
    if (!sel) return [];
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

  function hitLayer(x, y) {
    for (let i = state.layers.length - 1; i >= 0; i--) {
      const layer = state.layers[i];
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
      const snapped = snapPoint(snapGuides(), pos.world.x, pos.world.y, state.zoom);
      const point = snapped || pos.world;
      showSnap(snapped);
      state.draft = { type: "line", x1: point.x, y1: point.y, x2: point.x, y2: point.y };
      state.interaction = { mode: "line", pointerId: event.pointerId };
      capture(event);
      requestRender();
      return;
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
    if (state.tool === "arc") { handleArcClick(pos); return; }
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
    updateHover(pos.world);
    updateArcPreview(pos);
    updateCursor(pos);
  }

  function onPointerUp(event) {
    if (event.button !== 0) return;
    const interaction = state.interaction;
    if (!interaction || interaction.pointerId !== event.pointerId) return;
    const pos = eventPos(event);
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
    state.interaction = null;
    state.snapPreview = null;
    if (changed) {
      commitChange();
      setStatus(snapped ? "已移动，" + snapLabel(snapped) : "已移动");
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
    if (interaction.mode === "shape-handle") {
      const shape = state.shapes.find((item) => item.id === interaction.id);
      return shape && JSON.stringify(shape) !== JSON.stringify(interaction.orig);
    }
    if (interaction.mode === "resize") {
      const layer = state.layers.find((item) => item.id === interaction.id);
      return layer && JSON.stringify(layer) !== JSON.stringify(interaction.orig);
    }
    return false;
  }

  function applyDrag(interaction, event, world) {
    const dx = world.x - interaction.startWorld.x;
    const dy = world.y - interaction.startWorld.y;
    if (interaction.mode === "move-many") {
      (interaction.shapes || []).forEach((item) => {
        const shape = state.shapes.find((entry) => entry.id === item.id);
        if (shape) Object.assign(shape, G.translateShape(item.orig, dx, dy));
      });
      (interaction.layers || []).forEach((item) => {
        const layer = state.layers.find((entry) => entry.id === item.id);
        if (!layer) return;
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
          if (!layer) return;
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
    if (interaction.mode === "resize") {
      const layer = state.layers.find((item) => item.id === interaction.id);
      if (!layer) return;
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
      layers: items.filter((item) => item.kind === "layer").map((item) => ({ id: item.obj.id, orig: clone(item.obj) })),
      startWorld: pos.world,
      startScreen: pos,
      pointerId: event.pointerId,
    };
    capture(event);
  }

  function handleSelectDown(event, pos) {
    const single = selectedObject();
    const handle = hitActiveHandle(pos.sx, pos.sy);
    if (handle && single && single.kind === "layer") {
      state.interaction = {
        mode: "resize", id: single.obj.id, handle, orig: clone(single.obj),
        startWorld: pos.world, startScreen: pos, pointerId: event.pointerId,
      };
      capture(event);
      return;
    }
    if (handle && single && single.kind === "shape") {
      state.interaction = {
        mode: "shape-handle", id: single.obj.id, handle, orig: clone(single.obj),
        startWorld: pos.world, startScreen: pos, pointerId: event.pointerId,
      };
      capture(event);
      return;
    }
    const shape = G.hitTestShape(state.shapes, pos.world.x, pos.world.y, G.HIT_SCREEN_PX / state.zoom);
    if (shape) {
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
    if (state.tool === "line" || state.tool === "ellipse") {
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

  function updateCursor(pos) {
    if (state.tool !== "select") {
      scroller.style.cursor = "crosshair";
      return;
    }
    const handle = hitActiveHandle(pos.sx, pos.sy);
    if (handle) { scroller.style.cursor = HANDLE_CURSOR[handle] || "crosshair"; return; }
    const hit = G.hitTestShape(state.shapes, pos.world.x, pos.world.y, G.HIT_SCREEN_PX / state.zoom);
    scroller.style.cursor = hit || hitLayer(pos.world.x, pos.world.y) ? "move" : "default";
  }

  function restoreInteraction() {
    const interaction = state.interaction;
    if (!interaction) return;
    if (interaction.mode === "line" || interaction.mode === "ellipse" || interaction.mode === "marquee") {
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
    if (interaction.orig && interaction.mode === "shape-handle") {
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
    state.tool = tool;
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
      const button = document.createElement("button");
      button.type = "button";
      button.className = "layer-item";
      if (isSelected("layer", layer.id)) button.classList.add("selected");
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
      button.append(thumb, text);
      button.addEventListener("click", (event) => {
        if (event.shiftKey) toggleSelection("layer", layer.id);
        else selectOnly("layer", layer.id);
        syncProps();
        renderLayers();
        requestRender();
      });
      layerList.appendChild(button);
    }
    updateActionButtons();
  }

  function swapLayer(direction) {
    const index = selectedLayerIndex();
    const next = index + direction;
    if (index < 0 || next < 0 || next >= state.layers.length) return;
    const current = state.layers[index];
    state.layers[index] = state.layers[next];
    state.layers[next] = current;
    commitChange();
    renderLayers();
    requestRender();
  }

  function moveLayerEnd(toTop) {
    const index = selectedLayerIndex();
    if (index < 0) return;
    const [layer] = state.layers.splice(index, 1);
    if (toTop) state.layers.push(layer);
    else state.layers.unshift(layer);
    commitChange();
    renderLayers();
    requestRender();
  }

  function makeBackground() {
    const index = selectedLayerIndex();
    if (index < 0) return;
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
    if (index < 0) return;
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
    const layerIds = new Set(items.filter((item) => item.kind === "layer").map((item) => item.obj.id));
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
        : "选择直线、椭圆、圆弧或图片后，在这里修改。样式和几何都要点对应按钮后才生效。";
      fields.appendChild(note);
      return;
    }
    const specs = sel.kind === "layer"
      ? [["x", "X"], ["y", "Y"], ["width", "宽度"], ["height", "高度"]]
      : sel.obj.type === "line"
        ? [["x1", "X1"], ["y1", "Y1"], ["x2", "X2"], ["y2", "Y2"]]
        : sel.obj.type === "arc"
          ? [["cx", "圆心 X"], ["cy", "圆心 Y"], ["r", "半径"], ["startAngle", "起始角 °"], ["endAngle", "终点角 °"]]
          : sel.obj.type === "ellipse"
            ? [["cx", "圆心 X"], ["cy", "圆心 Y"], ["rx", "横半径"], ["ry", "纵半径"]]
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
      input.value = formatNum(sel.obj[name]);
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          applyGeometry();
        }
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
    if (!changed) {
      setStatus("样式未改变");
      return;
    }
    commitChange();
    syncBounds(anchorPoint());
    setStatus(items.length > 1 ? "已应用样式到 " + items.length + " 个图元" : "已应用样式");
    requestRender();
  }

  function applyGeometry() {
    const sel = selectedObject();
    if (!sel) return;
    const values = readGeom();
    if (!values) { setStatus("请输入有效数字"); return; }
    if (sel.kind === "layer") {
      const next = G.applyAspectSize(
        { w: sel.obj.width, h: sel.obj.height },
        { x: values.x, y: values.y, w: values.width, h: values.height },
        sel.obj.naturalWidth,
        sel.obj.naturalHeight,
        sel.obj.keepAspect !== false
      );
      if (!next) { setStatus("请输入有效的位置和尺寸"); return; }
      sel.obj.x = next.x;
      sel.obj.y = next.y;
      sel.obj.width = next.w;
      sel.obj.height = next.h;
    } else if (sel.obj.type === "line") {
      Object.assign(sel.obj, values);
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
    commitChange();
    syncBounds(anchorPoint());
    refreshGeomNumbers();
    setStatus("已应用几何");
    requestRender();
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
    const file = await pickFiles("image/*,.png,.jpg,.jpeg,.gif,.webp,.bmp", false);
    if (!file) return;
    try {
      await attachImage(layer, file, layer.isBackground ? "background" : "keep");
      commitChange();
      syncBounds(anchorPoint());
      renderLayers();
      syncProps();
      setStatus(layer.isBackground ? "已更换背景，尺寸改为图片像素" : "已更换图片，位置和尺寸保留");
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
    const jsonIndex = files.findIndex((file) => /\.json$/i.test(file.name));
    if (jsonIndex >= 0) {
      const handle = handles[jsonIndex] && handles[jsonIndex].kind !== "directory" ? handles[jsonIndex] : null;
      const companions = files.filter((file, index) => index !== jsonIndex && isImageFile(file));
      await loadProjectFile(files[jsonIndex], handle, companions);
      if (files.filter((file) => /\.json$/i.test(file.name)).length > 1) setStatus("已打开第一个项目文件");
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
      if (canUsePicker("showOpenFilePicker")) {
        const [handle] = await window.showOpenFilePicker({
          multiple: false,
          types: [{ description: "标注项目", accept: { "application/json": [".json"] } }],
        });
        chosen = { file: await handle.getFile(), handle };
      } else {
        const file = await pickFiles(".json,.annot.json,application/json", false);
        if (file) chosen = { file, handle: null };
      }
    } catch (err) {
      if (err && err.name === "AbortError") return;
      setStatus("打开失败");
      return;
    }
    if (!chosen) return;
    await loadProjectFile(chosen.file, chosen.handle, []);
  }

  async function loadProjectFile(file, handle, companions) {
    let data;
    try { data = JSON.parse(await file.text()); } catch (err) { setStatus("无法识别项目文件"); return; }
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

  function suggestProjectName() {
    return /\.json$/i.test(state.projectName) ? state.projectName : "未命名.annot.json";
  }

  function projectDownloadName() {
    const name = suggestProjectName();
    if (/\.annot\.json$/i.test(name)) return name;
    return name.replace(/\.json$/i, "") + ".annot.json";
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
    const text = JSON.stringify(G.serializeProject(state.layers, state.shapes), null, 2);
    const filename = projectDownloadName();
    const usePicker = canUsePicker("showSaveFilePicker") || (state.projectHandle && state.projectHandle.createWritable);
    let wroteFile = false;
    if (!usePicker) downloadBlob(new Blob([text], { type: "application/json" }), filename);
    try {
      if (state.projectHandle && state.projectHandle.createWritable && canUsePicker("showSaveFilePicker")) {
        const writable = await state.projectHandle.createWritable();
        await writable.write(text);
        await writable.close();
        wroteFile = true;
      } else if (canUsePicker("showSaveFilePicker")) {
        const started = performance.now();
        try {
          const handle = await window.showSaveFilePicker({
            suggestedName: filename,
            types: [{ description: "标注项目", accept: { "application/json": [".json"] } }],
          });
          const writable = await handle.createWritable();
          await writable.write(text);
          await writable.close();
          state.projectHandle = handle;
          state.projectName = handle.name;
          wroteFile = true;
        } catch (err) {
          if (err && err.name === "AbortError" && performance.now() - started > 500) {
            setStatus("已取消保存");
            return false;
          }
          downloadBlob(new Blob([text], { type: "application/json" }), filename);
        }
      }
      try { await persistSnapshot(); } catch (err) { /* the file download still counts */ }
      rememberSaved();
      const summary = state.layers.length + " 个图层，" + state.shapes.length + " 个图元";
      setStatus((wroteFile ? "已保存 " : "已下载 ") + filename + "（" + summary + "）" + imagePathNote());
      if (!wroteFile) {
        await openModal({
          title: "已保存",
          message: "已下载 " + filename + "（" + summary + "）。请到浏览器的下载栏查看。这次内容也留在当前浏览器里，刷新页面会自动恢复。",
          buttons: [{ id: "ok", label: "好", primary: true }],
        });
      }
      return true;
    } catch (err) {
      setStatus("保存失败");
      return false;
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
          const name = suggestProjectName().replace(/\.annot\.json$/i, "").replace(/\.json$/i, "") + ".png";
          try {
            const bytes = await renderPng(size, dpi);
            if (canUsePicker("showSaveFilePicker")) {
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
