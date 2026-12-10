(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.WeldGeom = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const MIN_ZOOM = 0.05;
  const MAX_ZOOM = 16;
  const EMPTY_CANVAS = { x: 0, y: 0, w: 800, h: 600 };
  const NEW_IMAGE_GAP = 24;
  const COPY_OFFSET = 20;
  const SNAP_SCREEN_PX = 10;
  const HIT_SCREEN_PX = 6;

  const DEFAULT_STYLE = {
    line: { color: "#1d4ed8", lineStyle: "solid", lineWidth: 2 },
    arc: { color: "#16a34a", lineStyle: "solid", lineWidth: 2 },
    ellipse: { color: "#7c3aed", lineStyle: "solid", lineWidth: 2 },
    rect: { color: "#b45309", lineStyle: "solid", lineWidth: 2 },
    intersection: { color: "#dc2626", lineStyle: "solid", lineWidth: 2 },
    magnify: { color: "#ffffff", lineStyle: "dashed", lineWidth: 2 },
  };

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function normDeg(deg) {
    if (!Number.isFinite(deg)) return 0;
    let value = deg % 360;
    if (value < 0) value += 360;
    if (value === 360) value = 0;
    return value;
  }

  function rad(deg) {
    return (deg * Math.PI) / 180;
  }

  function lockAxis(x0, y0, x1, y1) {
    if (Math.abs(x1 - x0) >= Math.abs(y1 - y0)) return { x: x1, y: y0 };
    return { x: x0, y: y1 };
  }

  function lineLength(x1, y1, x2, y2) {
    return Math.hypot(x2 - x1, y2 - y1);
  }

  function intersectInfinite(x1, y1, x2, y2, x3, y3, x4, y4) {
    const d1x = x2 - x1;
    const d1y = y2 - y1;
    const d2x = x4 - x3;
    const d2y = y4 - y3;
    const cross = d1x * d2y - d1y * d2x;
    const scale = Math.hypot(d1x, d1y) * Math.hypot(d2x, d2y);
    if (scale === 0 || Math.abs(cross) <= 1e-9 * scale) return null;
    const t = ((x3 - x1) * d2y - (y3 - y1) * d2x) / cross;
    return { x: x1 + t * d1x, y: y1 + t * d1y };
  }

  function angleAt(cx, cy, x, y) {
    let deg = (Math.atan2(y - cy, x - cx) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    return deg;
  }

  function clockwiseSweep(startDeg, endDeg) {
    return (normDeg(endDeg) - normDeg(startDeg) + 360) % 360;
  }

  function arcRenderParams(startDeg, endDeg) {
    const start = normDeg(startDeg);
    const end = normDeg(endDeg);
    const cw = (end - start + 360) % 360;
    return {
      start,
      end,
      sweep: cw === 0 ? 0 : cw <= 180 ? cw : 360 - cw,
      anticlockwise: cw > 180,
    };
  }

  function angleOnMinorArc(startDeg, endDeg, angleDeg, eps) {
    const tolerance = eps == null ? 1e-6 : eps;
    const start = normDeg(startDeg);
    const angle = normDeg(angleDeg);
    const cw = clockwiseSweep(start, endDeg);
    if (cw <= tolerance) {
      const from = (angle - start + 360) % 360;
      return from <= tolerance || 360 - from <= tolerance;
    }
    if (cw <= 180) {
      const from = (angle - start + 360) % 360;
      return from <= cw + tolerance;
    }
    const ccw = 360 - cw;
    const back = (start - angle + 360) % 360;
    return back <= ccw + tolerance;
  }

  function pointOnCircle(cx, cy, r, deg) {
    const a = rad(deg);
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  }

  function markerMetrics(lineWidth) {
    const width = Number.isFinite(lineWidth) ? lineWidth : 2;
    const radius = Math.max(4, width * 2);
    const arm = radius + Math.max(3, width);
    return { radius, arm };
  }

  function dashPattern(style, lineWidth) {
    const width = Math.max(1, lineWidth || 1);
    if (style === "dashed") return [4 * width, 2.5 * width];
    if (style === "dashdot") return [4 * width, 2 * width, Math.max(0.8, width * 0.6), 2 * width];
    return [];
  }

  function unionRects(rects) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const rect of rects) {
      if (!rect || ![rect.x, rect.y, rect.w, rect.h].every(Number.isFinite)) continue;
      minX = Math.min(minX, rect.x);
      minY = Math.min(minY, rect.y);
      maxX = Math.max(maxX, rect.x + rect.w);
      maxY = Math.max(maxY, rect.y + rect.h);
    }
    if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 0, h: 0 };
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }

  function shapeBounds(shape) {
    if (!shape) return null;
    const pad = (Number(shape.lineWidth) || 0) / 2;
    if (shape.type === "line") {
      return {
        x: Math.min(shape.x1, shape.x2) - pad,
        y: Math.min(shape.y1, shape.y2) - pad,
        w: Math.abs(shape.x2 - shape.x1) + pad * 2,
        h: Math.abs(shape.y2 - shape.y1) + pad * 2,
      };
    }
    if (shape.type === "intersection") {
      const reach = markerMetrics(shape.lineWidth).arm + pad;
      return { x: shape.x - reach, y: shape.y - reach, w: reach * 2, h: reach * 2 };
    }
    if (shape.type === "rect") {
      const w = Number(shape.w);
      const h = Number(shape.h);
      if (!(w > 0) || !(h > 0)) return { x: shape.x - pad, y: shape.y - pad, w: pad * 2, h: pad * 2 };
      return { x: shape.x - pad, y: shape.y - pad, w: w + pad * 2, h: h + pad * 2 };
    }
    if (shape.type === "magnify" && shape.w > 0 && shape.h > 0) {
      const view = magnifyViewBox(shape);
      return unionRects([
        { x: shape.x - pad, y: shape.y - pad, w: shape.w + pad * 2, h: shape.h + pad * 2 },
        { x: view.x - pad, y: view.y - pad, w: view.w + pad * 2, h: view.h + pad * 2 },
      ]);
    }
    if (shape.type === "ellipse") {
      const rx = Number(shape.rx);
      const ry = Number(shape.ry);
      if (!(rx > 0) || !(ry > 0)) {
        return { x: shape.cx - pad, y: shape.cy - pad, w: pad * 2, h: pad * 2 };
      }
      return { x: shape.cx - rx - pad, y: shape.cy - ry - pad, w: rx * 2 + pad * 2, h: ry * 2 + pad * 2 };
    }
    if (shape.type === "arc") {
      const params = arcRenderParams(shape.startAngle, shape.endAngle);
      if (params.sweep === 0 || !(shape.r > 0)) {
        return { x: shape.cx - pad, y: shape.cy - pad, w: pad * 2, h: pad * 2 };
      }
      const end = params.anticlockwise ? params.start - params.sweep : params.start + params.sweep;
      const angles = [params.start, normDeg(end)];
      for (const cardinal of [0, 90, 180, 270]) {
        if (angleOnMinorArc(shape.startAngle, shape.endAngle, cardinal)) angles.push(cardinal);
      }
      const box = unionRects(angles.map((deg) => {
        const point = pointOnCircle(shape.cx, shape.cy, shape.r, deg);
        return { x: point.x, y: point.y, w: 0, h: 0 };
      }));
      return { x: box.x - pad, y: box.y - pad, w: box.w + pad * 2, h: box.h + pad * 2 };
    }
    return null;
  }

  function computeCanvasBounds(layers, shapes) {
    const list = Array.isArray(layers) ? layers : [];
    const background = list.find((layer) => layer && layer.isBackground);
    const base = background
      ? { x: background.x, y: background.y, w: background.width, h: background.height }
      : { x: EMPTY_CANVAS.x, y: EMPTY_CANVAS.y, w: EMPTY_CANVAS.w, h: EMPTY_CANVAS.h };
    const rects = [base];
    for (const layer of list) {
      if (!layer || layer === background) continue;
      rects.push({ x: layer.x, y: layer.y, w: layer.width, h: layer.height });
    }
    for (const shape of shapes || []) {
      const box = shapeBounds(shape);
      if (box) rects.push(box);
    }
    return unionRects(rects);
  }

  function resizeRect(handle, start, dx, dy, keepAspect, natW, natH) {
    const minSize = 1;
    const movesW = handle.indexOf("w") >= 0;
    const movesE = handle.indexOf("e") >= 0;
    const movesN = handle.indexOf("n") >= 0;
    const movesS = handle.indexOf("s") >= 0;
    const ratioOk = Boolean(keepAspect && natW > 0 && natH > 0);
    if ((handle === "n" || handle === "s") && ratioOk) {
      const h = Math.max(minSize, handle === "s" ? start.h + dy : start.h - dy);
      const w = Math.max(minSize, h * (natW / natH));
      return {
        x: start.x + (start.w - w) / 2,
        y: handle === "s" ? start.y : start.y + start.h - h,
        w,
        h,
      };
    }
    if (ratioOk) {
      const w = Math.max(minSize, movesW ? start.w - dx : start.w + dx);
      const h = Math.max(minSize, w * (natH / natW));
      let y = start.y + (start.h - h) / 2;
      if (movesN) y = start.y + start.h - h;
      else if (movesS) y = start.y;
      return {
        x: movesW ? start.x + start.w - w : start.x,
        y,
        w,
        h,
      };
    }
    let w = start.w;
    let h = start.h;
    if (movesE) w = start.w + dx;
    if (movesW) w = start.w - dx;
    if (movesS) h = start.h + dy;
    if (movesN) h = start.h - dy;
    w = Math.max(minSize, w);
    h = Math.max(minSize, h);
    return {
      x: movesW ? start.x + start.w - w : start.x,
      y: movesN ? start.y + start.h - h : start.y,
      w,
      h,
    };
  }

  function applyAspectSize(current, next, natW, natH, keepAspect) {
    let w = Number(next.w);
    let h = Number(next.h);
    const x = Number(next.x);
    const y = Number(next.y);
    if (![x, y, w, h].every(Number.isFinite) || w < 1 || h < 1) return null;
    if (keepAspect && natW > 0 && natH > 0) {
      const widthChanged = Math.abs(w - current.w) > 1e-6;
      const heightChanged = Math.abs(h - current.h) > 1e-6;
      if (widthChanged) h = w * (natH / natW);
      else if (heightChanged) w = h * (natW / natH);
      if (w < 1 || h < 1) return null;
    }
    return { x, y, w, h };
  }

  function isAbsolutePath(value) {
    return typeof value === "string"
      && !/fakepath/i.test(value)
      && (/^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\") || (value.startsWith("/") && !value.startsWith("//")));
  }

  function fileUriToPath(uri) {
    if (typeof uri !== "string") return "";
    const trimmed = uri.trim();
    if (!trimmed || trimmed.startsWith("#")) return "";
    if (!/^file:/i.test(trimmed)) return isAbsolutePath(trimmed) ? trimmed : "";
    let path = trimmed.replace(/^file:(?:\/\/)?/i, "");
    path = path.replace(/^localhost/i, "");
    try { path = decodeURIComponent(path); } catch (err) { /* keep the raw path */ }
    if (/^\/[a-zA-Z]:/.test(path)) path = path.slice(1);
    if (/^[a-zA-Z]:[\\/]/.test(path) || path.startsWith("\\\\")) return path.replace(/\//g, "\\");
    if (path.startsWith("/")) return path;
    return "";
  }

  function initialImagePlacement(hasImageAlready, contentBounds) {
    if (!hasImageAlready) return { x: 0, y: 0, isBackground: true };
    return {
      x: contentBounds.x + contentBounds.w + NEW_IMAGE_GAP,
      y: contentBounds.y + contentBounds.h + NEW_IMAGE_GAP,
      isBackground: false,
    };
  }

  function normalizeRect(x1, y1, x2, y2) {
    return {
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      w: Math.abs(x2 - x1),
      h: Math.abs(y2 - y1),
    };
  }

  function rectsIntersect(a, b) {
    return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
  }

  function segmentsIntersect(x1, y1, x2, y2, x3, y3, x4, y4) {
    const d1x = x2 - x1;
    const d1y = y2 - y1;
    const d2x = x4 - x3;
    const d2y = y4 - y3;
    const cross = d1x * d2y - d1y * d2x;
    if (Math.abs(cross) <= 1e-12) {
      const area = (x3 - x1) * d1y - (y3 - y1) * d1x;
      if (Math.abs(area) > 1e-7) return false;
      const len2 = d1x * d1x + d1y * d1y;
      if (len2 === 0) return Math.hypot(x3 - x1, y3 - y1) <= 1e-7 || Math.hypot(x4 - x1, y4 - y1) <= 1e-7;
      const t3 = ((x3 - x1) * d1x + (y3 - y1) * d1y) / len2;
      const t4 = ((x4 - x1) * d1x + (y4 - y1) * d1y) / len2;
      const lo = Math.min(t3, t4);
      const hi = Math.max(t3, t4);
      return hi >= -1e-7 && lo <= 1 + 1e-7;
    }
    const t = ((x3 - x1) * d2y - (y3 - y1) * d2x) / cross;
    const u = ((x3 - x1) * d1y - (y3 - y1) * d1x) / cross;
    return t >= -1e-8 && t <= 1 + 1e-8 && u >= -1e-8 && u <= 1 + 1e-8;
  }

  function segmentHitsRect(x1, y1, x2, y2, rect) {
    if (pointInRect(x1, y1, rect) || pointInRect(x2, y2, rect)) return true;
    const left = rect.x;
    const top = rect.y;
    const right = rect.x + rect.w;
    const bottom = rect.y + rect.h;
    return segmentsIntersect(x1, y1, x2, y2, left, top, right, top)
      || segmentsIntersect(x1, y1, x2, y2, right, top, right, bottom)
      || segmentsIntersect(x1, y1, x2, y2, right, bottom, left, bottom)
      || segmentsIntersect(x1, y1, x2, y2, left, bottom, left, top);
  }

  function shapeHitsRect(shape, rect) {
    if (!shape || !rect || !(rect.w > 0) || !(rect.h > 0)) return false;
    if (shape.type === "line") return segmentHitsRect(shape.x1, shape.y1, shape.x2, shape.y2, rect);
    if (shape.type === "intersection") return pointInRect(shape.x, shape.y, rect);
    if (shape.type === "rect" && shape.w > 0 && shape.h > 0) {
      return rectEdges(shape).some((edge) => segmentHitsRect(edge.x1, edge.y1, edge.x2, edge.y2, rect));
    }
    if (shape.type === "magnify" && shape.w > 0 && shape.h > 0) {
      const view = magnifyViewBox(shape);
      return rectsIntersect({ x: shape.x, y: shape.y, w: shape.w, h: shape.h }, rect) || rectsIntersect(view, rect);
    }
    if (shape.type === "ellipse" && shape.rx > 0 && shape.ry > 0) {
      return sampledCurveHitsRect(64, (t) => ({
        x: shape.cx + shape.rx * Math.cos(t * Math.PI * 2),
        y: shape.cy + shape.ry * Math.sin(t * Math.PI * 2),
      }), rect);
    }
    if (shape.type === "arc" && shape.r > 0) {
      const params = arcRenderParams(shape.startAngle, shape.endAngle);
      if (!(params.sweep > 0)) return false;
      const sign = params.anticlockwise ? -1 : 1;
      const steps = Math.max(12, Math.ceil(params.sweep / 4));
      return sampledCurveHitsRect(steps, (t) => pointOnCircle(shape.cx, shape.cy, shape.r, params.start + sign * params.sweep * t), rect);
    }
    return false;
  }

  function sampledCurveHitsRect(steps, pointAt, rect) {
    let prev = null;
    for (let i = 0; i <= steps; i++) {
      const point = pointAt(i / steps);
      if (pointInRect(point.x, point.y, rect)) return true;
      if (prev && segmentHitsRect(prev.x, prev.y, point.x, point.y, rect)) return true;
      prev = point;
    }
    return false;
  }

  function layerHitsRect(layer, rect) {
    if (!layer || !rect) return false;
    return rectsIntersect(rect, { x: layer.x, y: layer.y, w: layer.width, h: layer.height });
  }

  function rectEdges(shape) {
    const right = shape.x + shape.w;
    const bottom = shape.y + shape.h;
    return [
      { type: "line", x1: shape.x, y1: shape.y, x2: right, y2: shape.y },
      { type: "line", x1: right, y1: shape.y, x2: right, y2: bottom },
      { type: "line", x1: right, y1: bottom, x2: shape.x, y2: bottom },
      { type: "line", x1: shape.x, y1: bottom, x2: shape.x, y2: shape.y },
    ];
  }

  function rectangleFromCorners(x1, y1, x2, y2, square) {
    let dx = x2 - x1;
    let dy = y2 - y1;
    if (square) {
      const side = Math.max(Math.abs(dx), Math.abs(dy));
      dx = (dx < 0 ? -1 : 1) * side;
      dy = (dy < 0 ? -1 : 1) * side;
    }
    return {
      x: dx < 0 ? x1 + dx : x1,
      y: dy < 0 ? y1 + dy : y1,
      w: Math.abs(dx),
      h: Math.abs(dy),
    };
  }

  function magnifyScale(shape) {
    const scale = Math.round(Number(shape && shape.scale));
    return clamp(Number.isFinite(scale) ? scale : 3, 2, 8);
  }

  function magnifyViewBox(shape) {
    const scale = magnifyScale(shape);
    return { x: Number(shape.vx), y: Number(shape.vy), w: shape.w * scale, h: shape.h * scale };
  }

  function magnifyLinks(shape) {
    const source = { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
    const view = magnifyViewBox(shape);
    const dx = (view.x + view.w / 2) - (source.x + source.w / 2);
    const dy = (view.y + view.h / 2) - (source.y + source.h / 2);
    if (Math.abs(dx) >= Math.abs(dy)) {
      if (dx >= 0) {
        return [
          [source.x + source.w, source.y, view.x, view.y],
          [source.x + source.w, source.y + source.h, view.x, view.y + view.h],
        ];
      }
      return [
        [source.x, source.y, view.x + view.w, view.y],
        [source.x, source.y + source.h, view.x + view.w, view.y + view.h],
      ];
    }
    if (dy >= 0) {
      return [
        [source.x, source.y + source.h, view.x, view.y],
        [source.x + source.w, source.y + source.h, view.x + view.w, view.y],
      ];
    }
    return [
      [source.x, source.y, view.x, view.y + view.h],
      [source.x + source.w, source.y, view.x + view.w, view.y + view.h],
    ];
  }

  function layerEdgeLines(layer) {
    const left = layer.x;
    const top = layer.y;
    const right = layer.x + layer.width;
    const bottom = layer.y + layer.height;
    return [
      { type: "line", x1: left, y1: top, x2: right, y2: top },
      { type: "line", x1: right, y1: top, x2: right, y2: bottom },
      { type: "line", x1: right, y1: bottom, x2: left, y2: bottom },
      { type: "line", x1: left, y1: bottom, x2: left, y2: top },
    ];
  }

  function nearestIntersection(shapes, x, y, zoom) {
    const limit = SNAP_SCREEN_PX / (zoom || 1);
    const lines = [];
    for (const shape of shapes || []) {
      if (shape && shape.type === "line") lines.push(shape);
    }
    let best = null;
    let bestDist = limit;
    for (let i = 0; i < lines.length; i++) {
      for (let j = i + 1; j < lines.length; j++) {
        const a = lines[i];
        const b = lines[j];
        const point = intersectInfinite(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1, b.x2, b.y2);
        if (!point) continue;
        const dist = Math.hypot(point.x - x, point.y - y);
        if (dist <= bestDist + 1e-9) {
          best = point;
          bestDist = dist;
        }
      }
    }
    return best ? { x: best.x, y: best.y, distance: bestDist } : null;
  }

  function distToEllipse(px, py, cx, cy, rx, ry) {
    if (!(rx > 0) || !(ry > 0)) return Infinity;
    const nx = (px - cx) / rx;
    const ny = (py - cy) / ry;
    const len = Math.hypot(nx, ny);
    if (len === 0) return Math.min(rx, ry);
    return Math.hypot(px - (cx + (nx / len) * rx), py - (cy + (ny / len) * ry));
  }

  function closestOnSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return { x: x1, y: y1, t: 0 };
    const t = clamp(((px - x1) * dx + (py - y1) * dy) / len2, 0, 1);
    return { x: x1 + t * dx, y: y1 + t * dy, t };
  }

  function footOnInfinite(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return { x: x1, y: y1, t: 0, length: 0 };
    const t = ((px - x1) * dx + (py - y1) * dy) / len2;
    return { x: x1 + t * dx, y: y1 + t * dy, t, length: Math.sqrt(len2) };
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const foot = closestOnSegment(px, py, x1, y1, x2, y2);
    return Math.hypot(px - foot.x, py - foot.y);
  }

  function snapRank(kind) {
    if (kind === "endpoint") return 0;
    if (kind === "intersection") return 1;
    if (kind === "center") return 2;
    if (kind === "midpoint") return 3;
    if (kind === "tangent") return 4;
    if (kind === "line") return 5;
    if (kind === "arc") return 6;
    if (kind === "ellipse") return 7;
    return 8;
  }

  function preferSnap(best, next) {
    if (!best) return next;
    const nextIsIntersection = next.kind === "intersection";
    const bestIsIntersection = best.kind === "intersection";
    if (nextIsIntersection !== bestIsIntersection) return nextIsIntersection ? next : best;
    if (next.distance < best.distance - 1e-6) return next;
    if (Math.abs(next.distance - best.distance) <= 1e-6 && snapRank(next.kind) < snapRank(best.kind)) return next;
    return best;
  }

  function offerSnap(best, x, y, kind, distance) {
    if (!Number.isFinite(distance)) return best;
    return preferSnap(best, { x, y, kind, distance });
  }

  function keyPoints(shape) {
    if (!shape) return [];
    if (shape.type === "line") {
      return [
        { x: shape.x1, y: shape.y1, kind: "endpoint" },
        { x: shape.x2, y: shape.y2, kind: "endpoint" },
        { x: (shape.x1 + shape.x2) / 2, y: (shape.y1 + shape.y2) / 2, kind: "midpoint" },
      ];
    }
    if (shape.type === "arc" && shape.r > 0) {
      const params = arcRenderParams(shape.startAngle, shape.endAngle);
      const end = params.anticlockwise ? params.start - params.sweep : params.start + params.sweep;
      const start = pointOnCircle(shape.cx, shape.cy, shape.r, params.start);
      const stop = pointOnCircle(shape.cx, shape.cy, shape.r, end);
      return [
        { x: shape.cx, y: shape.cy, kind: "center" },
        { x: start.x, y: start.y, kind: "endpoint" },
        { x: stop.x, y: stop.y, kind: "endpoint" },
      ];
    }
    if (shape.type === "rect" && shape.w > 0 && shape.h > 0) {
      const right = shape.x + shape.w;
      const bottom = shape.y + shape.h;
      return [
        { x: shape.x, y: shape.y, kind: "endpoint" },
        { x: right, y: shape.y, kind: "endpoint" },
        { x: right, y: bottom, kind: "endpoint" },
        { x: shape.x, y: bottom, kind: "endpoint" },
        { x: shape.x + shape.w / 2, y: shape.y + shape.h / 2, kind: "center" },
      ];
    }
    if (shape.type === "ellipse" && shape.rx > 0 && shape.ry > 0) {
      return [
        { x: shape.cx, y: shape.cy, kind: "center" },
        { x: shape.cx + shape.rx, y: shape.cy, kind: "endpoint" },
        { x: shape.cx - shape.rx, y: shape.cy, kind: "endpoint" },
        { x: shape.cx, y: shape.cy + shape.ry, kind: "endpoint" },
        { x: shape.cx, y: shape.cy - shape.ry, kind: "endpoint" },
      ];
    }
    if (shape.type === "intersection") return [{ x: shape.x, y: shape.y, kind: "intersection" }];
    if (shape.type === "magnify" && shape.w > 0 && shape.h > 0) {
      const view = magnifyViewBox(shape);
      return [
        { x: shape.x, y: shape.y, kind: "endpoint" },
        { x: shape.x + shape.w, y: shape.y, kind: "endpoint" },
        { x: shape.x + shape.w, y: shape.y + shape.h, kind: "endpoint" },
        { x: shape.x, y: shape.y + shape.h, kind: "endpoint" },
        { x: view.x, y: view.y, kind: "endpoint" },
        { x: view.x + view.w, y: view.y, kind: "endpoint" },
        { x: view.x + view.w, y: view.y + view.h, kind: "endpoint" },
        { x: view.x, y: view.y + view.h, kind: "endpoint" },
      ];
    }
    return [];
  }

  function nearestOnShape(shape, x, y) {
    if (!shape) return null;
    if (shape.type === "line") {
      const foot = closestOnSegment(x, y, shape.x1, shape.y1, shape.x2, shape.y2);
      return { x: foot.x, y: foot.y, distance: Math.hypot(x - foot.x, y - foot.y), kind: "line" };
    }
    if (shape.type === "arc" && shape.r > 0) {
      const angle = angleAt(shape.cx, shape.cy, x, y);
      if (!angleOnMinorArc(shape.startAngle, shape.endAngle, angle, 0.4)) return null;
      const point = pointOnCircle(shape.cx, shape.cy, shape.r, angle);
      return { x: point.x, y: point.y, distance: Math.hypot(x - point.x, y - point.y), kind: "arc" };
    }
    if (shape.type === "ellipse" && shape.rx > 0 && shape.ry > 0) {
      const nx = (x - shape.cx) / shape.rx;
      const ny = (y - shape.cy) / shape.ry;
      const len = Math.hypot(nx, ny);
      if (len === 0) return null;
      const point = { x: shape.cx + (nx / len) * shape.rx, y: shape.cy + (ny / len) * shape.ry };
      return { x: point.x, y: point.y, distance: Math.hypot(x - point.x, y - point.y), kind: "ellipse" };
    }
    return null;
  }

  function collectSnapTargets(shapes, options) {
    const ignore = options && options.ignoreIds;
    const list = [];
    const points = [];
    for (const shape of shapes || []) {
      if (!shape || (ignore && ignore.has(shape.id))) continue;
      list.push(shape);
      keyPoints(shape).forEach((point) => points.push(point));
      if (shape.type === "rect") rectEdges(shape).forEach((edge) => list.push(edge));
    }
    const lines = list.filter((shape) => shape.type === "line");
    for (let i = 0; i < lines.length; i++) {
      for (let j = i + 1; j < lines.length; j++) {
        const point = intersectInfinite(lines[i].x1, lines[i].y1, lines[i].x2, lines[i].y2, lines[j].x1, lines[j].y1, lines[j].x2, lines[j].y2);
        if (point) points.push({ x: point.x, y: point.y, kind: "intersection" });
      }
    }
    return { shapes: list, points };
  }

  function snapTolerance(zoom) {
    return SNAP_SCREEN_PX / (zoom || 1);
  }

  function snapPoint(shapes, x, y, zoom, options) {
    const tol = snapTolerance(zoom);
    const bag = collectSnapTargets(shapes, options);
    let best = null;
    const offer = (px, py, kind) => {
      const distance = Math.hypot(px - x, py - y);
      if (distance > tol + 1e-9) return;
      best = offerSnap(best, px, py, kind, distance);
    };
    bag.points.forEach((point) => offer(point.x, point.y, point.kind));
    bag.shapes.forEach((shape) => {
      const near = nearestOnShape(shape, x, y);
      if (near && near.distance <= tol + 1e-9) best = offerSnap(best, near.x, near.y, near.kind, near.distance);
    });
    return best;
  }

  function snapAlongAxis(shapes, x0, y0, x1, y1, zoom, options) {
    const tol = snapTolerance(zoom);
    const horizontal = Math.abs(x1 - x0) >= Math.abs(y1 - y0);
    const bag = collectSnapTargets(shapes, options);
    let best = null;
    const offer = (x, y, kind) => {
      const off = horizontal ? Math.abs(y - y0) : Math.abs(x - x0);
      if (off > tol) return;
      const feature = Math.hypot(x - x1, y - y1);
      if (feature > tol + 1e-9) return;
      const px = horizontal ? x : x0;
      const py = horizontal ? y0 : y;
      best = offerSnap(best, px, py, kind, feature);
    };
    bag.points.forEach((point) => offer(point.x, point.y, point.kind));
    bag.shapes.forEach((shape) => {
      if (shape.type !== "line") return;
      const foot = footOnInfinite(x1, y1, shape.x1, shape.y1, shape.x2, shape.y2);
      if (foot.t < -0.02 || foot.t > 1.02) return;
      offer(foot.x, foot.y, "line");
    });
    return best;
  }

  function lineNormal(x1, y1, x2, y2) {
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (len === 0) return null;
    return { x: -(y2 - y1) / len, y: (x2 - x1) / len, length: len };
  }

  function circleLineHits(cx, cy, r, x1, y1, x2, y2, infinite) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const a = dx * dx + dy * dy;
    if (a === 0 || !(r > 0)) return [];
    const fx = x1 - cx;
    const fy = y1 - cy;
    const b = 2 * (fx * dx + fy * dy);
    const c = fx * fx + fy * fy - r * r;
    const disc = b * b - 4 * a * c;
    if (disc < 0) return [];
    const root = Math.sqrt(disc);
    const hits = [];
    [-b - root, -b + root].forEach((twice) => {
      const t = twice / (2 * a);
      if (!infinite && (t < -1e-6 || t > 1 + 1e-6)) return;
      hits.push({ x: x1 + t * dx, y: y1 + t * dy, t });
    });
    return hits;
  }

  function snapArcRadius(cx, cy, x, y, shapes, zoom, options) {
    const tol = snapTolerance(zoom);
    const radius = Math.hypot(x - cx, y - cy);
    let best = null;
    const pointed = snapPoint(shapes, x, y, zoom, options);
    if (pointed) {
      best = {
        x: pointed.x,
        y: pointed.y,
        kind: pointed.kind,
        distance: pointed.distance,
        radius: Math.hypot(pointed.x - cx, pointed.y - cy),
        angle: angleAt(cx, cy, pointed.x, pointed.y),
      };
    }
    const bag = collectSnapTargets(shapes, options);
    bag.shapes.forEach((shape) => {
      if (shape.type !== "line") return;
      const normal = lineNormal(shape.x1, shape.y1, shape.x2, shape.y2);
      if (!normal) return;
      const signed = (cx - shape.x1) * normal.x + (cy - shape.y1) * normal.y;
      const dist = Math.abs(signed);
      if (dist < 1) return;
      const gap = Math.abs(radius - dist);
      if (gap > tol) return;
      const foot = footOnInfinite(cx, cy, shape.x1, shape.y1, shape.x2, shape.y2);
      if (foot.t < -0.02 || foot.t > 1.02) return;
      if (best && gap >= best.distance - 1e-9) return;
      best = {
        x: foot.x,
        y: foot.y,
        kind: "tangent",
        distance: gap,
        radius: dist,
        angle: angleAt(cx, cy, foot.x, foot.y),
      };
    });
    bag.shapes.forEach((shape) => {
      if (shape.type !== "arc" || !(shape.r > 0)) return;
      const d = Math.hypot(shape.cx - cx, shape.cy - cy);
      if (d < 1e-6) return;
      [d + shape.r, Math.abs(d - shape.r)].forEach((candidate) => {
        if (candidate < 1) return;
        const gap = Math.abs(radius - candidate);
        if (gap > tol || (best && gap >= best.distance - 1e-9)) return;
        const angle = angleAt(cx, cy, shape.cx, shape.cy);
        const point = pointOnCircle(cx, cy, candidate, angle);
        const touchAngle = angleAt(shape.cx, shape.cy, point.x, point.y);
        if (!angleOnMinorArc(shape.startAngle, shape.endAngle, touchAngle, 0.6)) return;
        best = { x: point.x, y: point.y, kind: "tangent", distance: gap, radius: candidate, angle };
      });
    });
    return best;
  }

  function snapArcEnd(cx, cy, r, x, y, shapes, zoom, options) {
    if (!(r > 0)) return null;
    const tol = snapTolerance(zoom);
    const cursor = angleAt(cx, cy, x, y);
    let best = null;
    const offer = (deg, kind) => {
      let delta = Math.abs(normDeg(deg) - normDeg(cursor));
      if (delta > 180) delta = 360 - delta;
      const chord = 2 * r * Math.sin((delta * Math.PI / 180) / 2);
      if (chord > tol + 1e-9) return;
      if (best && chord >= best.distance - 1e-9) return;
      const point = pointOnCircle(cx, cy, r, deg);
      best = { x: point.x, y: point.y, angle: normDeg(deg), distance: chord, kind };
    };
    const bag = collectSnapTargets(shapes, options);
    bag.points.forEach((point) => {
      if (Math.abs(Math.hypot(point.x - cx, point.y - cy) - r) <= tol) offer(angleAt(cx, cy, point.x, point.y), point.kind);
    });
    bag.shapes.forEach((shape) => {
      if (shape.type === "line") {
        circleLineHits(cx, cy, r, shape.x1, shape.y1, shape.x2, shape.y2, true).forEach((hit) => {
          if (hit.t < -0.02 || hit.t > 1.02) return;
          offer(angleAt(cx, cy, hit.x, hit.y), "line");
        });
      } else if (shape.type === "arc" && shape.r > 0) {
        const dx = shape.cx - cx;
        const dy = shape.cy - cy;
        const d = Math.hypot(dx, dy);
        if (d === 0 || d > r + shape.r || d < Math.abs(r - shape.r)) return;
        const a = (r * r - shape.r * shape.r + d * d) / (2 * d);
        const h2 = r * r - a * a;
        if (h2 < -1e-6) return;
        const h = Math.sqrt(Math.max(0, h2));
        const xm = cx + (a * dx) / d;
        const ym = cy + (a * dy) / d;
        const rx = (-dy * h) / d;
        const ry = (dx * h) / d;
        const hits = h === 0 ? [{ x: xm, y: ym }] : [{ x: xm + rx, y: ym + ry }, { x: xm - rx, y: ym - ry }];
        hits.forEach((hit) => {
          if (!angleOnMinorArc(shape.startAngle, shape.endAngle, angleAt(shape.cx, shape.cy, hit.x, hit.y), 0.6)) return;
          offer(angleAt(cx, cy, hit.x, hit.y), "arc");
        });
      }
    });
    return best;
  }

  function snapEllipseRadii(cx, cy, rx, ry, shapes, zoom, circle) {
    const tol = snapTolerance(zoom);
    let best = null;
    const consider = (nextRx, nextRy, distance, kind, x, y) => {
      if (!(nextRx >= 0.5) || !(nextRy >= 0.5) || distance > tol) return;
      if (best && distance >= best.distance - 1e-9) return;
      best = { rx: nextRx, ry: nextRy, distance, kind, x, y };
    };
    const bag = collectSnapTargets(shapes, null);
    bag.shapes.forEach((shape) => {
      if (shape.type !== "line") return;
      const normal = lineNormal(shape.x1, shape.y1, shape.x2, shape.y2);
      if (!normal) return;
      const signed = (cx - shape.x1) * normal.x + (cy - shape.y1) * normal.y;
      const dist = Math.abs(signed);
      const foot = footOnInfinite(cx, cy, shape.x1, shape.y1, shape.x2, shape.y2);
      if (foot.t < -0.02 || foot.t > 1.02 || dist < 0.5) return;
      if (circle) {
        consider(dist, dist, Math.abs(rx - dist), "tangent", foot.x, foot.y);
        return;
      }
      if (Math.abs(normal.y) < 0.3) consider(dist / Math.max(0.25, Math.abs(normal.x)), ry, Math.abs(rx - dist), "tangent", foot.x, foot.y);
      else if (Math.abs(normal.x) < 0.3) consider(rx, dist / Math.max(0.25, Math.abs(normal.y)), Math.abs(ry - dist), "tangent", foot.x, foot.y);
    });
    [
      { x: cx + rx, y: cy, axis: "x" },
      { x: cx - rx, y: cy, axis: "x" },
      { x: cx, y: cy + ry, axis: "y" },
      { x: cx, y: cy - ry, axis: "y" },
    ].forEach((cardinal) => {
      const hit = snapPoint(shapes, cardinal.x, cardinal.y, zoom, null);
      if (!hit) return;
      if (cardinal.axis === "x" && Math.abs(hit.y - cy) <= tol) {
        const next = Math.abs(hit.x - cx);
        consider(circle ? next : next, circle ? next : ry, Math.abs(next - rx), hit.kind, hit.x, hit.y);
      }
      if (cardinal.axis === "y" && Math.abs(hit.x - cx) <= tol) {
        const next = Math.abs(hit.y - cy);
        consider(circle ? next : rx, circle ? next : next, Math.abs(next - ry), hit.kind, hit.x, hit.y);
      }
    });
    return best;
  }

  function parallelCorrection(moving, target, tol) {
    const normal = lineNormal(target.x1, target.y1, target.x2, target.y2);
    const movingLen = Math.hypot(moving.x2 - moving.x1, moving.y2 - moving.y1);
    if (!normal || movingLen === 0) return null;
    const cross = (moving.x2 - moving.x1) * (target.y2 - target.y1) - (moving.y2 - moving.y1) * (target.x2 - target.x1);
    if (Math.abs(cross) > 0.087 * movingLen * normal.length) return null;
    const signed = (moving.x1 - target.x1) * normal.x + (moving.y1 - target.y1) * normal.y;
    if (Math.abs(signed) > tol) return null;
    const midX = (moving.x1 + moving.x2) / 2;
    const midY = (moving.y1 + moving.y2) / 2;
    const foot = footOnInfinite(midX, midY, target.x1, target.y1, target.x2, target.y2);
    if (foot.t < -0.25 || foot.t > 1.25) return null;
    return { dx: -signed * normal.x, dy: -signed * normal.y, x: foot.x, y: foot.y, kind: "line", distance: Math.abs(signed) };
  }

  function tangentCorrection(shape, line, tol) {
    const normal = lineNormal(line.x1, line.y1, line.x2, line.y2);
    if (!normal) return null;
    const signed = (shape.cx - line.x1) * normal.x + (shape.cy - line.y1) * normal.y;
    let support = 0;
    if (shape.type === "arc") support = shape.r;
    else if (shape.type === "ellipse") support = Math.sqrt((shape.rx * normal.x) ** 2 + (shape.ry * normal.y) ** 2);
    else return null;
    if (!(support > 0)) return null;
    const gap = Math.abs(signed) - support;
    if (Math.abs(gap) > tol) return null;
    const side = signed >= 0 ? 1 : -1;
    const delta = side * support - signed;
    const foot = footOnInfinite(shape.cx + delta * normal.x, shape.cy + delta * normal.y, line.x1, line.y1, line.x2, line.y2);
    if (foot.t < -0.02 || foot.t > 1.02) return null;
    return { dx: delta * normal.x, dy: delta * normal.y, x: foot.x, y: foot.y, kind: "tangent", distance: Math.abs(gap) };
  }

  function snapMove(movingShapes, movingLayers, otherShapes, zoom) {
    const tol = snapTolerance(zoom);
    const points = [];
    (movingShapes || []).forEach((shape) => keyPoints(shape).forEach((point) => points.push(point)));
    (movingLayers || []).forEach((layer) => {
      const right = layer.x + layer.width;
      const bottom = layer.y + layer.height;
      const midX = layer.x + layer.width / 2;
      const midY = layer.y + layer.height / 2;
      points.push(
        { x: layer.x, y: layer.y, kind: "endpoint" },
        { x: right, y: layer.y, kind: "endpoint" },
        { x: layer.x, y: bottom, kind: "endpoint" },
        { x: right, y: bottom, kind: "endpoint" },
        { x: midX, y: layer.y, kind: "midpoint" },
        { x: midX, y: bottom, kind: "midpoint" },
        { x: layer.x, y: midY, kind: "midpoint" },
        { x: right, y: midY, kind: "midpoint" }
      );
    });
    const bag = collectSnapTargets(otherShapes, null);
    let best = null;
    const offer = (dx, dy, kind, x, y) => {
      const distance = Math.hypot(dx, dy);
      if (distance > tol + 1e-9) return;
      best = preferSnap(best, { dx, dy, distance, kind, x, y });
    };
    points.forEach((point) => {
      bag.points.forEach((target) => offer(target.x - point.x, target.y - point.y, target.kind, target.x, target.y));
      bag.shapes.forEach((shape) => {
        const near = nearestOnShape(shape, point.x, point.y);
        if (near) offer(near.x - point.x, near.y - point.y, near.kind, near.x, near.y);
      });
    });
    const movingLines = (movingShapes || []).filter((shape) => shape.type === "line");
    (movingLayers || []).forEach((layer) => layerEdgeLines(layer).forEach((edge) => movingLines.push(edge)));
    movingLines.forEach((line) => {
      bag.shapes.forEach((shape) => {
        if (shape.type !== "line") return;
        const correction = parallelCorrection(line, shape, tol);
        if (correction) offer(correction.dx, correction.dy, correction.kind, correction.x, correction.y);
      });
    });
    (movingShapes || []).forEach((shape) => {
      if (shape.type !== "arc" && shape.type !== "ellipse") return;
      bag.shapes.forEach((other) => {
        if (other.type !== "line") return;
        const correction = tangentCorrection(shape, other, tol);
        if (correction) offer(correction.dx, correction.dy, correction.kind, correction.x, correction.y);
      });
    });
    return best;
  }

  function hitTestShape(shapes, x, y, tolWorld) {
    const list = shapes || [];
    for (let i = list.length - 1; i >= 0; i--) {
      const shape = list[i];
      if (!shape) continue;
      if (shape.type === "line") {
        if (distToSegment(x, y, shape.x1, shape.y1, shape.x2, shape.y2) <= tolWorld) return shape;
      } else if (shape.type === "intersection") {
        const reach = Math.max(markerMetrics(shape.lineWidth).arm, tolWorld);
        if (Math.hypot(shape.x - x, shape.y - y) <= reach) return shape;
      } else if (shape.type === "rect" && shape.w > 0 && shape.h > 0) {
        if (rectEdges(shape).some((edge) => distToSegment(x, y, edge.x1, edge.y1, edge.x2, edge.y2) <= tolWorld)) return shape;
      } else if (shape.type === "magnify" && shape.w > 0 && shape.h > 0) {
        const view = magnifyViewBox(shape);
        const inside = pointInRect(x, y, { x: shape.x, y: shape.y, w: shape.w, h: shape.h }) || pointInRect(x, y, view);
        const nearLink = magnifyLinks(shape).some((link) => distToSegment(x, y, link[0], link[1], link[2], link[3]) <= tolWorld);
        if (inside || nearLink) return shape;
      } else if (shape.type === "ellipse") {
        if (distToEllipse(x, y, shape.cx, shape.cy, shape.rx, shape.ry) <= tolWorld) return shape;
      } else if (shape.type === "arc" && shape.r > 0) {
        const dist = Math.abs(Math.hypot(x - shape.cx, y - shape.cy) - shape.r);
        if (dist <= tolWorld && angleOnMinorArc(shape.startAngle, shape.endAngle, angleAt(shape.cx, shape.cy, x, y), 0.2)) {
          return shape;
        }
      }
    }
    return null;
  }

  function translateShape(shape, dx, dy) {
    if (shape.type === "line") {
      return Object.assign({}, shape, {
        x1: shape.x1 + dx,
        y1: shape.y1 + dy,
        x2: shape.x2 + dx,
        y2: shape.y2 + dy,
      });
    }
    if (shape.type === "arc") return Object.assign({}, shape, { cx: shape.cx + dx, cy: shape.cy + dy });
    if (shape.type === "ellipse") return Object.assign({}, shape, { cx: shape.cx + dx, cy: shape.cy + dy });
    if (shape.type === "rect") return Object.assign({}, shape, { x: shape.x + dx, y: shape.y + dy });
    if (shape.type === "magnify") {
      return Object.assign({}, shape, { x: shape.x + dx, y: shape.y + dy, vx: shape.vx + dx, vy: shape.vy + dy });
    }
    if (shape.type === "intersection") return Object.assign({}, shape, { x: shape.x + dx, y: shape.y + dy });
    return Object.assign({}, shape);
  }

  function pointInRect(x, y, rect) {
    return x >= rect.x && y >= rect.y && x <= rect.x + rect.w && y <= rect.y + rect.h;
  }

  function isHexColor(value) {
    return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
  }

  function cleanStyle(raw, fallback) {
    const style = raw || {};
    const lineStyle = style.lineStyle === "dashed" || style.lineStyle === "dashdot" ? style.lineStyle : "solid";
    let lineWidth = Number(style.lineWidth);
    if (!Number.isFinite(lineWidth)) lineWidth = fallback.lineWidth;
    lineWidth = clamp(Math.round(lineWidth), 1, 20);
    return {
      color: isHexColor(style.color) ? style.color.toLowerCase() : fallback.color,
      lineStyle,
      lineWidth,
    };
  }

  function parseProject(data) {
    if (!data || typeof data !== "object" || !Array.isArray(data.layers) || !Array.isArray(data.shapes)) {
      throw new Error("无法识别项目文件");
    }
    const warnings = [];
    const layers = [];
    data.layers.forEach((raw, index) => {
      if (!raw || typeof raw !== "object") {
        warnings.push("已跳过无效图层");
        return;
      }
      const width = Number(raw.width);
      const height = Number(raw.height);
      const x = Number(raw.x);
      const y = Number(raw.y);
      if (![width, height, x, y].every(Number.isFinite) || width < 1 || height < 1) {
        warnings.push("已跳过尺寸无效的图层");
        return;
      }
      const naturalWidth = Number(raw.naturalWidth);
      const naturalHeight = Number(raw.naturalHeight);
      layers.push({
        id: raw.id != null ? String(raw.id) : "layer-" + index,
        path: raw.path != null ? String(raw.path) : "",
        x,
        y,
        width,
        height,
        naturalWidth: Number.isFinite(naturalWidth) && naturalWidth > 0 ? naturalWidth : width,
        naturalHeight: Number.isFinite(naturalHeight) && naturalHeight > 0 ? naturalHeight : height,
        order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : index,
        isBackground: Boolean(raw.isBackground),
        keepAspect: raw.keepAspect !== false,
        locked: Boolean(raw.locked),
        imageFile: raw.imageFile != null ? String(raw.imageFile) : "",
      });
    });
    layers.sort((a, b) => a.order - b.order);
    let backgroundSeen = false;
    for (const layer of layers) {
      if (!layer.isBackground) continue;
      if (backgroundSeen) layer.isBackground = false;
      else backgroundSeen = true;
    }
    const shapes = [];
    data.shapes.forEach((raw, index) => {
      if (!raw || typeof raw !== "object") {
        warnings.push("已跳过无效图元");
        return;
      }
      const id = raw.id != null ? String(raw.id) : "shape-" + index;
      if (raw.type === "line") {
        const coords = [raw.x1, raw.y1, raw.x2, raw.y2].map(Number);
        if (!coords.every(Number.isFinite)) {
          warnings.push("已跳过无效直线");
          return;
        }
        shapes.push(Object.assign({ id, type: "line", x1: coords[0], y1: coords[1], x2: coords[2], y2: coords[3] }, cleanStyle(raw, DEFAULT_STYLE.line)));
      } else if (raw.type === "intersection") {
        const x = Number(raw.x);
        const y = Number(raw.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          warnings.push("已跳过无效交点");
          return;
        }
        shapes.push(Object.assign({ id, type: "intersection", x, y }, cleanStyle(raw, DEFAULT_STYLE.intersection)));
      } else if (raw.type === "ellipse") {
        const cx = Number(raw.cx);
        const cy = Number(raw.cy);
        const rx = Number(raw.rx);
        const ry = Number(raw.ry);
        if (![cx, cy, rx, ry].every(Number.isFinite) || rx <= 0 || ry <= 0) {
          warnings.push("已跳过无效椭圆");
          return;
        }
        shapes.push(Object.assign({ id, type: "ellipse", cx, cy, rx, ry }, cleanStyle(raw, DEFAULT_STYLE.ellipse)));
      } else if (raw.type === "rect") {
        const x = Number(raw.x);
        const y = Number(raw.y);
        const w = Number(raw.w);
        const h = Number(raw.h);
        if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) {
          warnings.push("已跳过无效矩形");
          return;
        }
        shapes.push(Object.assign({ id, type: "rect", x, y, w, h }, cleanStyle(raw, DEFAULT_STYLE.rect)));
      } else if (raw.type === "magnify") {
        const x = Number(raw.x);
        const y = Number(raw.y);
        const w = Number(raw.w);
        const h = Number(raw.h);
        const vx = Number(raw.vx);
        const vy = Number(raw.vy);
        if (![x, y, w, h, vx, vy].every(Number.isFinite) || w <= 0 || h <= 0) {
          warnings.push("已跳过无效放大");
          return;
        }
        shapes.push(Object.assign({
          id, type: "magnify", x, y, w, h, vx, vy, scale: magnifyScale(raw),
        }, cleanStyle(raw, DEFAULT_STYLE.magnify)));
      } else if (raw.type === "arc") {
        const cx = Number(raw.cx);
        const cy = Number(raw.cy);
        const r = Number(raw.r);
        const startAngle = Number(raw.startAngle);
        const endAngle = Number(raw.endAngle);
        if (![cx, cy, r, startAngle, endAngle].every(Number.isFinite) || r <= 0) {
          warnings.push("已跳过无效圆弧");
          return;
        }
        shapes.push(Object.assign({
          id,
          type: "arc",
          cx,
          cy,
          r,
          startAngle: normDeg(startAngle),
          endAngle: normDeg(endAngle),
        }, cleanStyle(raw, DEFAULT_STYLE.arc)));
      } else {
        warnings.push("已跳过未知图元");
      }
    });
    return { layers, shapes, warnings };
  }

  function serializeProject(layers, shapes) {
    return {
      format: "weld-annot",
      version: 1,
      layers: (layers || []).map((layer, order) => ({
        id: layer.id,
        path: layer.path || "",
        x: layer.x,
        y: layer.y,
        width: layer.width,
        height: layer.height,
        naturalWidth: layer.naturalWidth,
        naturalHeight: layer.naturalHeight,
        order,
        isBackground: Boolean(layer.isBackground),
        keepAspect: layer.keepAspect !== false,
        locked: Boolean(layer.locked),
        imageFile: layer.imageFile || "",
      })),
      shapes: (shapes || []).map((shape) => {
        const style = { color: shape.color, lineStyle: shape.lineStyle, lineWidth: shape.lineWidth };
        if (shape.type === "line") {
          return Object.assign({ id: shape.id, type: "line", x1: shape.x1, y1: shape.y1, x2: shape.x2, y2: shape.y2 }, style);
        }
        if (shape.type === "intersection") {
          return Object.assign({ id: shape.id, type: "intersection", x: shape.x, y: shape.y }, style);
        }
        if (shape.type === "ellipse") {
          return Object.assign({
            id: shape.id,
            type: "ellipse",
            cx: shape.cx,
            cy: shape.cy,
            rx: shape.rx,
            ry: shape.ry,
          }, style);
        }
        if (shape.type === "rect") {
          return Object.assign({ id: shape.id, type: "rect", x: shape.x, y: shape.y, w: shape.w, h: shape.h }, style);
        }
        if (shape.type === "magnify") {
          return Object.assign({
            id: shape.id,
            type: "magnify",
            x: shape.x,
            y: shape.y,
            w: shape.w,
            h: shape.h,
            vx: shape.vx,
            vy: shape.vy,
            scale: magnifyScale(shape),
          }, style);
        }
        return Object.assign({
          id: shape.id,
          type: "arc",
          cx: shape.cx,
          cy: shape.cy,
          r: shape.r,
          startAngle: shape.startAngle,
          endAngle: shape.endAngle,
        }, style);
      }),
    };
  }

  function emfColor(hex) {
    const match = /^#?([0-9a-f]{6})$/i.exec(hex || "");
    if (!match) return 0;
    const value = parseInt(match[1], 16);
    return (value & 255) << 16 | (value >> 8 & 255) << 8 | (value >> 16 & 255);
  }

  function buildEmf(shapes, pictures) {
    const scale = 100;
    const items = (shapes || []).filter((shape) => {
      if (!shape) return false;
      if (shape.type === "line") return true;
      if (shape.type === "rect" || shape.type === "magnify") return shape.w > 0 && shape.h > 0;
      if (shape.type === "ellipse") return shape.rx > 0 && shape.ry > 0;
      if (shape.type === "arc") return shape.r > 0 && arcRenderParams(shape.startAngle, shape.endAngle).sweep > 0;
      return shape.type === "intersection";
    });
    const photos = (pictures || []).filter((picture) => {
      return picture && picture.pixelWidth > 0 && picture.pixelHeight > 0 && picture.width > 0 && picture.height > 0 && picture.rgba;
    });
    if (!items.length && !photos.length) return null;
    const rects = items.map((shape) => shapeBounds(shape)).filter(Boolean);
    photos.forEach((picture) => rects.push({ x: picture.x, y: picture.y, w: picture.width, h: picture.height }));
    const box = unionRects(rects);
    const pad = 2;
    const originX = box.x - pad;
    const originY = box.y - pad;
    const devW = Math.max(1, Math.round((box.w + pad * 2) * scale));
    const devH = Math.max(1, Math.round((box.h + pad * 2) * scale));
    const X = (value) => Math.round((value - originX) * scale);
    const Y = (value) => Math.round((value - originY) * scale);
    const records = [];
    const addRecord = (type, words) => {
      const size = 8 + words.length * 4;
      const bytes = new Uint8Array(size);
      const view = new DataView(bytes.buffer);
      view.setUint32(0, type, true);
      view.setUint32(4, size, true);
      words.forEach((word, index) => view.setUint32(8 + index * 4, word >>> 0, true));
      records.push(bytes);
    };
    const addRaw = (type, payload) => {
      const size = (8 + payload.length + 3) & ~3;
      const bytes = new Uint8Array(size);
      const view = new DataView(bytes.buffer);
      view.setUint32(0, type, true);
      view.setUint32(4, size, true);
      bytes.set(payload, 8);
      records.push(bytes);
    };
    const stretchImage = (picture) => {
      const xDest = X(picture.x);
      const yDest = Y(picture.y);
      const cxDest = Math.max(1, X(picture.x + picture.width) - xDest);
      const cyDest = Math.max(1, Y(picture.y + picture.height) - yDest);
      const pw = picture.pixelWidth | 0;
      const ph = picture.pixelHeight | 0;
      const stride = (pw * 3 + 3) & ~3;
      const bitsSize = stride * ph;
      const payload = new Uint8Array(112 + bitsSize);
      const view = new DataView(payload.buffer);
      view.setInt32(0, xDest, true);
      view.setInt32(4, yDest, true);
      view.setInt32(8, xDest + cxDest - 1, true);
      view.setInt32(12, yDest + cyDest - 1, true);
      view.setInt32(16, xDest, true);
      view.setInt32(20, yDest, true);
      view.setInt32(24, 0, true);
      view.setInt32(28, 0, true);
      view.setInt32(32, pw, true);
      view.setInt32(36, ph, true);
      view.setUint32(40, 80, true);
      view.setUint32(44, 40, true);
      view.setUint32(48, 120, true);
      view.setUint32(52, bitsSize, true);
      view.setUint32(56, 0, true);
      view.setUint32(60, 0x00CC0020, true);
      view.setInt32(64, cxDest, true);
      view.setInt32(68, cyDest, true);
      view.setUint32(72, 40, true);
      view.setInt32(76, pw, true);
      view.setInt32(80, ph, true);
      view.setUint16(84, 1, true);
      view.setUint16(86, 24, true);
      view.setUint32(88, 0, true);
      view.setUint32(92, bitsSize, true);
      const rgba = picture.rgba;
      const bits = payload.subarray(112);
      for (let y = 0; y < ph; y++) {
        const src = (ph - 1 - y) * pw * 4;
        const dst = y * stride;
        for (let x = 0; x < pw; x++) {
          bits[dst + x * 3] = rgba[src + x * 4 + 2];
          bits[dst + x * 3 + 1] = rgba[src + x * 4 + 1];
          bits[dst + x * 3 + 2] = rgba[src + x * 4];
        }
      }
      addRaw(81, payload);
    };
    addRecord(17, [1]);
    addRecord(10, [0, 0]);
    addRecord(9, [devW, devH]);
    addRecord(12, [0, 0]);
    addRecord(11, [devW, devH]);
    photos.forEach(stretchImage);
    let nextHandle = 1;
    const pens = new Map();
    const selectPen = (shape) => {
      const key = [shape.color || "", shape.lineStyle || "", shape.lineWidth || ""].join("|");
      let handle = pens.get(key);
      if (!handle) {
        handle = nextHandle++;
        const width = Math.max(1, Math.round((Number(shape.lineWidth) || 1) * scale));
        const style = shape.lineStyle === "dashed" ? 1 : shape.lineStyle === "dashdot" ? 3 : 0;
        addRecord(38, [handle, style, width, 0, emfColor(shape.color)]);
        pens.set(key, handle);
      }
      addRecord(37, [handle]);
    };
    const curvePoints = (shape, worldPoints) => {
      selectPen(shape);
      const logical = worldPoints.map((point) => [X(point[0]), Y(point[1])]);
      let left = Infinity;
      let top = Infinity;
      let right = -Infinity;
      let bottom = -Infinity;
      logical.forEach(([x, y]) => {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      });
      const pad = Math.max(1, Math.round((Number(shape.lineWidth) || 1) * scale));
      const words = [left - pad, top - pad, right + pad, bottom + pad, logical.length];
      logical.forEach(([x, y]) => words.push(x, y));
      return words;
    };
    const polyline = (shape, worldPoints) => addRecord(4, curvePoints(shape, worldPoints));
    const polyBezier = (shape, worldPoints) => addRecord(2, curvePoints(shape, worldPoints));
    const bezierSpan = (cx, cy, rx, ry, startDeg, sweepDeg) => {
      const theta = rad(sweepDeg);
      const kappa = Math.abs(sweepDeg) < 1e-6 ? 0 : (4 / 3) * Math.tan(theta / 4);
      const at = (deg) => ({
        x: cx + rx * Math.cos(rad(deg)),
        y: cy + ry * Math.sin(rad(deg)),
      });
      const start = at(startDeg);
      const end = at(startDeg + sweepDeg);
      const a0 = rad(startDeg);
      const a1 = rad(startDeg + sweepDeg);
      return [
        start,
        { x: start.x + kappa * (-rx * Math.sin(a0)), y: start.y + kappa * (ry * Math.cos(a0)) },
        { x: end.x - kappa * (-rx * Math.sin(a1)), y: end.y - kappa * (ry * Math.cos(a1)) },
        end,
      ];
    };
    const bezierChain = (cx, cy, rx, ry, startDeg, sweepDeg) => {
      const points = [];
      let remain = Math.abs(sweepDeg);
      const sign = sweepDeg < 0 ? -1 : 1;
      let cursor = startDeg;
      while (remain > 1e-6) {
        const step = Math.min(90, remain);
        const span = bezierSpan(cx, cy, rx, ry, cursor, sign * step);
        if (!points.length) points.push([span[0].x, span[0].y]);
        points.push([span[1].x, span[1].y], [span[2].x, span[2].y], [span[3].x, span[3].y]);
        cursor += sign * step;
        remain -= step;
      }
      return points;
    };
    items.forEach((shape) => {
      if (shape.type === "line") {
        polyline(shape, [[shape.x1, shape.y1], [shape.x2, shape.y2]]);
      } else if (shape.type === "rect") {
        const right = shape.x + shape.w;
        const bottom = shape.y + shape.h;
        polyline(shape, [
          [shape.x, shape.y], [right, shape.y], [right, bottom], [shape.x, bottom], [shape.x, shape.y],
        ]);
      } else if (shape.type === "magnify") {
        const view = magnifyViewBox(shape);
        const right = shape.x + shape.w;
        const bottom = shape.y + shape.h;
        const vRight = view.x + view.w;
        const vBottom = view.y + view.h;
        polyline(shape, [
          [shape.x, shape.y], [right, shape.y], [right, bottom], [shape.x, bottom], [shape.x, shape.y],
        ]);
        polyline(shape, [
          [view.x, view.y], [vRight, view.y], [vRight, vBottom], [view.x, vBottom], [view.x, view.y],
        ]);
        magnifyLinks(shape).forEach((link) => polyline(shape, [[link[0], link[1]], [link[2], link[3]]]));
      } else if (shape.type === "ellipse") {
        polyBezier(shape, bezierChain(shape.cx, shape.cy, shape.rx, shape.ry, 0, 360));
      } else if (shape.type === "arc") {
        const params = arcRenderParams(shape.startAngle, shape.endAngle);
        const sweep = params.anticlockwise ? -params.sweep : params.sweep;
        polyBezier(shape, bezierChain(shape.cx, shape.cy, shape.r, shape.r, params.start, sweep));
      } else if (shape.type === "intersection") {
        const marker = markerMetrics(shape.lineWidth);
        polyBezier(shape, bezierChain(shape.x, shape.y, marker.radius, marker.radius, 0, 360));
        polyline(shape, [[shape.x - marker.arm, shape.y], [shape.x + marker.arm, shape.y]]);
        polyline(shape, [[shape.x, shape.y - marker.arm], [shape.x, shape.y + marker.arm]]);
      }
    });
    addRecord(14, [0, 0, 20]);
    const headerSize = 88;
    const body = records.reduce((sum, record) => sum + record.length, 0);
    const total = headerSize + body;
    const frameW = Math.max(1, Math.round(devW / scale * 2540 / 96));
    const frameH = Math.max(1, Math.round(devH / scale * 2540 / 96));
    const header = new Uint8Array(headerSize);
    const view = new DataView(header.buffer);
    view.setUint32(0, 1, true);
    view.setUint32(4, headerSize, true);
    view.setInt32(8, 0, true);
    view.setInt32(12, 0, true);
    view.setInt32(16, devW - 1, true);
    view.setInt32(20, devH - 1, true);
    view.setInt32(24, 0, true);
    view.setInt32(28, 0, true);
    view.setInt32(32, frameW, true);
    view.setInt32(36, frameH, true);
    view.setUint32(40, 0x464D4520, true);
    view.setUint32(44, 0x00010000, true);
    view.setUint32(48, total, true);
    view.setUint32(52, records.length + 1, true);
    view.setUint16(56, nextHandle, true);
    view.setUint16(58, 0, true);
    view.setUint32(72, devW, true);
    view.setUint32(76, devH, true);
    view.setUint32(80, Math.max(1, Math.round(devW / scale * 25.4 / 96)), true);
    view.setUint32(84, Math.max(1, Math.round(devH / scale * 25.4 / 96)), true);
    const file = new Uint8Array(total);
    file.set(header, 0);
    let offset = headerSize;
    records.forEach((record) => {
      file.set(record, offset);
      offset += record.length;
    });
    return file;
  }

  function exportPixelSize(bounds) {
    const width = Math.ceil(bounds.w);
    const height = Math.ceil(bounds.h);
    if (width > 20000 || height > 20000) return { ok: false, message: "单边超过 20000 像素，已拒绝导出" };
    if (width < 1 || height < 1) return { ok: false, message: "画布尺寸无效，无法导出" };
    return { ok: true, width, height };
  }

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function readU32(bytes, offset) {
    return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
  }

  function writeU32(bytes, offset, value) {
    bytes[offset] = (value >>> 24) & 0xff;
    bytes[offset + 1] = (value >>> 16) & 0xff;
    bytes[offset + 2] = (value >>> 8) & 0xff;
    bytes[offset + 3] = value & 0xff;
  }

  function pngChunks(bytes) {
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) throw new Error("不是 PNG 文件");
    const chunks = [];
    let offset = 8;
    while (offset + 12 <= bytes.length) {
      const length = readU32(bytes, offset);
      const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
      const next = offset + 12 + length;
      if (next > bytes.length) throw new Error("PNG 块损坏");
      chunks.push({ type, length, start: offset, dataStart: offset + 8, next });
      offset = next;
      if (type === "IEND") break;
    }
    if (!chunks.some((chunk) => chunk.type === "IEND")) throw new Error("PNG 缺少 IEND");
    return chunks;
  }

  function injectPngDpi(bytes, dpi) {
    const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const chunks = pngChunks(source);
    const ppm = Math.round(dpi / 0.0254);
    const typeAndData = new Uint8Array(13);
    typeAndData.set([112, 72, 89, 115], 0);
    writeU32(typeAndData, 4, ppm);
    writeU32(typeAndData, 8, ppm);
    typeAndData[12] = 1;
    const chunk = new Uint8Array(21);
    writeU32(chunk, 0, 9);
    chunk.set(typeAndData, 4);
    writeU32(chunk, 17, crc32(typeAndData));
    let size = 8 + chunk.length;
    const kept = [];
    for (const part of chunks) {
      if (part.type === "pHYs") continue;
      kept.push(part);
      size += part.next - part.start;
    }
    const out = new Uint8Array(size);
    out.set(source.subarray(0, 8), 0);
    let cursor = 8;
    for (const part of kept) {
      if (part.type === "IEND") {
        out.set(chunk, cursor);
        cursor += chunk.length;
      }
      out.set(source.subarray(part.start, part.next), cursor);
      cursor += part.next - part.start;
    }
    return out;
  }

  function readPngDpi(bytes) {
    const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    for (const part of pngChunks(source)) {
      if (part.type !== "pHYs" || part.length < 9) continue;
      return Math.round(readU32(source, part.dataStart) * 0.0254);
    }
    return null;
  }

  function worldFromScreen(bounds, scrollLeft, scrollTop, zoom, sx, sy) {
    return {
      x: bounds.x + (scrollLeft + sx) / zoom,
      y: bounds.y + (scrollTop + sy) / zoom,
    };
  }

  function screenFromWorld(bounds, scrollLeft, scrollTop, zoom, x, y) {
    return {
      x: (x - bounds.x) * zoom - scrollLeft,
      y: (y - bounds.y) * zoom - scrollTop,
    };
  }

  function zoomScroll(bounds, scrollLeft, scrollTop, oldZoom, newZoom, sx, sy) {
    const zoom = clamp(newZoom, MIN_ZOOM, MAX_ZOOM);
    const world = worldFromScreen(bounds, scrollLeft, scrollTop, oldZoom, sx, sy);
    return {
      zoom,
      scrollLeft: (world.x - bounds.x) * zoom - sx,
      scrollTop: (world.y - bounds.y) * zoom - sy,
    };
  }

  return {
    MIN_ZOOM,
    MAX_ZOOM,
    EMPTY_CANVAS,
    NEW_IMAGE_GAP,
    COPY_OFFSET,
    SNAP_SCREEN_PX,
    HIT_SCREEN_PX,
    DEFAULT_STYLE,
    clamp,
    normDeg,
    rad,
    lockAxis,
    lineLength,
    intersectInfinite,
    angleAt,
    clockwiseSweep,
    arcRenderParams,
    angleOnMinorArc,
    pointOnCircle,
    markerMetrics,
    dashPattern,
    unionRects,
    shapeBounds,
    computeCanvasBounds,
    resizeRect,
    applyAspectSize,
    initialImagePlacement,
    isAbsolutePath,
    fileUriToPath,
    nearestIntersection,
    normalizeRect,
    rectsIntersect,
    segmentHitsRect,
    shapeHitsRect,
    layerHitsRect,
    layerEdgeLines,
    rectEdges,
    rectangleFromCorners,
    magnifyScale,
    magnifyViewBox,
    magnifyLinks,
    buildEmf,
    snapPoint,
    snapAlongAxis,
    snapArcRadius,
    snapArcEnd,
    snapEllipseRadii,
    snapMove,
    distToEllipse,
    distToSegment,
    hitTestShape,
    translateShape,
    pointInRect,
    parseProject,
    serializeProject,
    exportPixelSize,
    crc32,
    injectPngDpi,
    readPngDpi,
    worldFromScreen,
    screenFromWorld,
    zoomScroll,
    isHexColor,
    cleanStyle,
  };
});
