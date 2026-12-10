const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const G = require("../js/geometry.js");

test("locks the axis with the larger offset, and horizontal when equal", () => {
  assert.deepEqual(G.lockAxis(0, 0, 30, 10), { x: 30, y: 0 });
  assert.deepEqual(G.lockAxis(0, 0, 4, 9), { x: 0, y: 9 });
  assert.deepEqual(G.lockAxis(5, 5, 8, 2), { x: 8, y: 5 });
  assert.deepEqual(G.lockAxis(0, 0, 7, -7), { x: 7, y: 0 });
});

test("line shorter than 1 pixel is the caller's reject threshold", () => {
  assert.ok(G.lineLength(0, 0, 0.6, 0.6) < 1);
  assert.equal(G.lineLength(0, 0, 1, 0), 1);
});

test("intersects infinite lines, including extensions, and rejects parallels", () => {
  const hit = G.intersectInfinite(0, 0, 10, 0, 20, -5, 20, 5);
  assert.ok(Math.abs(hit.x - 20) < 1e-9);
  assert.ok(Math.abs(hit.y - 0) < 1e-9);
  const cross = G.intersectInfinite(0, 0, 10, 10, 0, 10, 10, 0);
  assert.ok(Math.abs(cross.x - 5) < 1e-9);
  assert.ok(Math.abs(cross.y - 5) < 1e-9);
  assert.equal(G.intersectInfinite(0, 0, 10, 0, 0, 5, 10, 5), null);
  assert.equal(G.intersectInfinite(0, 0, 10, 0, 2, 0, 8, 0), null);
  assert.equal(G.intersectInfinite(1, 1, 1, 1, 0, 0, 4, 0), null);
});

test("angles start at 3 o'clock and increase clockwise with y down", () => {
  assert.ok(Math.abs(G.angleAt(0, 0, 10, 0) - 0) < 1e-9);
  assert.ok(Math.abs(G.angleAt(0, 0, 0, 10) - 90) < 1e-9);
  assert.ok(Math.abs(G.angleAt(0, 0, -10, 0) - 180) < 1e-9);
  assert.ok(Math.abs(G.angleAt(0, 0, 0, -10) - 270) < 1e-9);
});

test("minor arc stays within 180 and exactly 180 is clockwise", () => {
  const quarter = G.arcRenderParams(0, 90);
  assert.equal(quarter.anticlockwise, false);
  assert.ok(Math.abs(quarter.sweep - 90) < 1e-9);

  const majorRequest = G.arcRenderParams(0, 270);
  assert.equal(majorRequest.anticlockwise, true);
  assert.ok(Math.abs(majorRequest.sweep - 90) < 1e-9);
  assert.equal(G.angleOnMinorArc(0, 270, 315), true);
  assert.equal(G.angleOnMinorArc(0, 270, 90), false);

  const half = G.arcRenderParams(10, 190);
  assert.equal(half.anticlockwise, false);
  assert.ok(Math.abs(half.sweep - 180) < 1e-9);

  const justOver = G.arcRenderParams(0, 180.0001);
  assert.equal(justOver.anticlockwise, true);
  assert.ok(justOver.sweep < 180);
});

test("minor-arc bounds use the short side only", () => {
  const box = G.shapeBounds({ type: "arc", cx: 0, cy: 0, r: 10, startAngle: 0, endAngle: 90, lineWidth: 0 });
  assert.ok(box.x >= -1e-6);
  assert.ok(Math.abs(box.y) < 1e-6);
  assert.ok(Math.abs(box.w - 10) < 1e-6);
  assert.ok(Math.abs(box.h - 10) < 1e-6);
});

test("arc center snaps to a two-line crossing within 10 screen pixels", () => {
  const shapes = [
    { type: "line", x1: 0, y1: 0, x2: 100, y2: 0 },
    { type: "line", x1: 40, y1: -30, x2: 40, y2: 30 },
  ];
  const hit = G.nearestIntersection(shapes, 44, 0, 2);
  assert.equal(hit.x, 40);
  assert.equal(hit.y, 0);
  assert.equal(G.nearestIntersection(shapes, 45.01, 0, 2), null);
  const edge = G.nearestIntersection(shapes, 50, 0, 1);
  assert.equal(edge.x, 40);
  assert.equal(G.nearestIntersection(shapes, 50.01, 0, 1), null);
  assert.equal(G.nearestIntersection([
    { type: "line", x1: 0, y1: 0, x2: 10, y2: 0 },
    { type: "line", x1: 0, y1: 5, x2: 10, y2: 5 },
  ], 0, 2, 1), null);
  const extension = G.nearestIntersection([
    { type: "line", x1: 0, y1: 0, x2: 10, y2: 0 },
    { type: "line", x1: 20, y1: -4, x2: 20, y2: -1 },
  ], 20, 2, 1);
  assert.equal(extension.x, 20);
  assert.equal(extension.y, 0);
});

test("ellipse bounds, hit test and copy keep the radii", () => {
  const ellipse = { id: "e", type: "ellipse", cx: 10, cy: 20, rx: 30, ry: 10, lineWidth: 0 };
  const box = G.shapeBounds(ellipse);
  assert.deepEqual(box, { x: -20, y: 10, w: 60, h: 20 });
  assert.equal(G.hitTestShape([ellipse], 40, 20, 1).id, "e");
  assert.equal(G.hitTestShape([ellipse], 10, 20, 1), null);
  assert.equal(G.hitTestShape([ellipse], 10, 32, 1), null);
  const moved = G.translateShape(ellipse, 5, 5);
  assert.equal(moved.cx, 15);
  assert.equal(moved.rx, 30);
  assert.equal(moved.ry, 10);
});

test("hit testing prefers the top shape and stays on the minor arc", () => {
  const line = { id: "l", type: "line", x1: 0, y1: 0, x2: 10, y2: 0, lineWidth: 2 };
  const cover = { id: "c", type: "line", x1: 0, y1: 0, x2: 10, y2: 0, lineWidth: 2 };
  assert.equal(G.hitTestShape([line, cover], 5, 0, 1).id, "c");
  const arc = { id: "a", type: "arc", cx: 0, cy: 0, r: 10, startAngle: 0, endAngle: 90, lineWidth: 2 };
  assert.equal(G.hitTestShape([arc], 10, 0, 1).id, "a");
  assert.equal(G.hitTestShape([arc], 0, -10, 1), null);
  assert.equal(G.hitTestShape([arc], -10, 0, 1), null);
});

test("canvas is the background rect, expanded by outside content, else 800x600", () => {
  assert.deepEqual(G.computeCanvasBounds([], []), { x: 0, y: 0, w: 800, h: 600 });
  const backgroundOnly = G.computeCanvasBounds([
    { x: 20, y: 30, width: 100, height: 50, isBackground: true },
  ], []);
  assert.deepEqual(backgroundOnly, { x: 20, y: 30, w: 100, h: 50 });
  const expanded = G.computeCanvasBounds([
    { x: 0, y: 0, width: 100, height: 80, isBackground: true },
    { x: 124, y: 104, width: 10, height: 12, isBackground: false },
  ], [{ type: "line", x1: -10, y1: 0, x2: 10, y2: 0, lineWidth: 2 }]);
  assert.equal(expanded.x, -11);
  assert.equal(expanded.y, -1);
  assert.equal(expanded.w, 145);
  assert.equal(expanded.h, 117);
  const noBackground = G.computeCanvasBounds([
    { x: 900, y: 10, width: 20, height: 20, isBackground: false },
  ], []);
  assert.equal(noBackground.x, 0);
  assert.equal(noBackground.y, 0);
  assert.equal(noBackground.w, 920);
  assert.equal(noBackground.h, 600);
});

test("aspect resize uses height on vertical edges and width elsewhere", () => {
  const corner = G.resizeRect("se", { x: 0, y: 0, w: 200, h: 100 }, 20, 50, true, 200, 100);
  assert.deepEqual(corner, { x: 0, y: 0, w: 220, h: 110 });
  const top = G.resizeRect("n", { x: 0, y: 0, w: 200, h: 100 }, 0, -20, true, 200, 100);
  assert.deepEqual(top, { x: -20, y: -20, w: 240, h: 120 });
  const east = G.resizeRect("e", { x: 0, y: 0, w: 200, h: 100 }, 20, 0, true, 200, 100);
  assert.equal(east.w, 220);
  assert.equal(east.h, 110);
  assert.equal(east.x, 0);
  const free = G.resizeRect("se", { x: 0, y: 0, w: 200, h: 100 }, 15, 7, false, 200, 100);
  assert.deepEqual(free, { x: 0, y: 0, w: 215, h: 107 });
  const clamped = G.resizeRect("w", { x: 0, y: 0, w: 40, h: 20 }, 500, 0, false, 40, 20);
  assert.equal(clamped.w, 1);
  assert.equal(clamped.x, 39);
});

test("typed geometry uses width when both sides change", () => {
  const both = G.applyAspectSize({ w: 200, h: 100 }, { x: 1, y: 2, w: 300, h: 40 }, 200, 100, true);
  assert.deepEqual(both, { x: 1, y: 2, w: 300, h: 150 });
  const heightOnly = G.applyAspectSize({ w: 200, h: 100 }, { x: 0, y: 0, w: 200, h: 50 }, 200, 100, true);
  assert.deepEqual(heightOnly, { x: 0, y: 0, w: 100, h: 50 });
  const unlocked = G.applyAspectSize({ w: 200, h: 100 }, { x: 0, y: 0, w: 80, h: 70 }, 200, 100, false);
  assert.deepEqual(unlocked, { x: 0, y: 0, w: 80, h: 70 });
  assert.equal(G.applyAspectSize({ w: 10, h: 10 }, { x: 0, y: 0, w: 0, h: 10 }, 10, 10, false), null);
});

test("the first image is the origin background and later images step outside by 24", () => {
  assert.deepEqual(G.initialImagePlacement(false, { x: 0, y: 0, w: 800, h: 600 }), {
    x: 0, y: 0, isBackground: true,
  });
  assert.deepEqual(G.initialImagePlacement(true, { x: 0, y: 0, w: 1000, h: 800 }), {
    x: 1024, y: 824, isBackground: false,
  });
});

test("copy translation keeps style and shifts geometry by the requested offset", () => {
  const line = G.translateShape({
    id: "a", type: "line", x1: 1, y1: 2, x2: 3, y2: 4, color: "#1d4ed8", lineStyle: "dashed", lineWidth: 4,
  }, G.COPY_OFFSET, G.COPY_OFFSET);
  assert.equal(line.x1, 21);
  assert.equal(line.y2, 24);
  assert.equal(line.color, "#1d4ed8");
  assert.equal(line.lineStyle, "dashed");
  const arc = G.translateShape({ type: "arc", cx: 5, cy: 6, r: 7, startAngle: 1, endAngle: 2 }, 20, 20);
  assert.equal(arc.cx, 25);
  assert.equal(arc.r, 7);
});

test("project json keeps paths and geometry but not image pixels", () => {
  const raw = G.serializeProject([
    {
      id: "img-1", path: "C:/plates/section.png", x: 0, y: 0, width: 40, height: 20,
      naturalWidth: 40, naturalHeight: 20, isBackground: true, keepAspect: true,
    },
    {
      id: "img-2", path: "contour.png", x: 64, y: 44, width: 10, height: 10,
      naturalWidth: 10, naturalHeight: 10, isBackground: true, keepAspect: false,
    },
  ], [
    { id: "s1", type: "line", x1: 0, y1: 0, x2: 5, y2: 0, color: "#1d4ed8", lineStyle: "solid", lineWidth: 2 },
    { id: "s2", type: "ellipse", cx: 8, cy: 9, rx: 4, ry: 2, color: "#7c3aed", lineStyle: "solid", lineWidth: 2 },
  ]);
  assert.equal(JSON.stringify(raw).includes("data:"), false);
  const parsed = G.parseProject(raw);
  assert.equal(parsed.layers.length, 2);
  assert.equal(parsed.layers.filter((layer) => layer.isBackground).length, 1);
  assert.equal(parsed.layers[0].isBackground, true);
  assert.equal(parsed.layers[0].path, "C:/plates/section.png");
  assert.equal(parsed.layers[1].keepAspect, false);
  assert.equal(parsed.layers[0].locked, false);
  raw.layers[0].locked = true;
  assert.equal(G.parseProject(raw).layers[0].locked, true);
  assert.equal(parsed.shapes[0].type, "line");
  assert.equal(parsed.shapes[1].type, "ellipse");
  assert.equal(parsed.shapes[1].rx, 4);
  assert.equal(parsed.shapes[1].ry, 2);
  assert.throws(() => G.parseProject({}), /无法识别项目文件/);
});

test("export pixel size is not scaled and rejects an edge over 20000", () => {
  assert.deepEqual(G.exportPixelSize({ w: 800, h: 600.2 }), { ok: true, width: 800, height: 601 });
  const refused = G.exportPixelSize({ w: 20000.1, h: 10 });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /20000/);
});

test("crc32 matches the PNG vector and dpi is stored without resizing", () => {
  assert.equal(G.crc32(Buffer.from("123456789")), 0xcbf43926);
  const png = makePng(2, 3);
  const stamped = G.injectPngDpi(png, 300);
  assert.equal(stamped.length > png.length, true);
  assert.equal(G.readPngDpi(stamped), 300);
  assert.equal(G.readPngDpi(G.injectPngDpi(stamped, 72)), 72);
  const chunks = walk(Buffer.from(stamped));
  assert.ok(chunks.some((chunk) => chunk.type === "pHYs"));
  const ihdr = chunks.find((chunk) => chunk.type === "IHDR");
  assert.equal(ihdr.data.readUInt32BE(0), 2);
  assert.equal(ihdr.data.readUInt32BE(4), 3);
});

test("marquee hits a crossing line or arc and misses the rest", () => {
  const rect = { x: 0, y: 0, w: 20, h: 20 };
  assert.equal(G.shapeHitsRect({ type: "line", x1: -10, y1: 10, x2: 30, y2: 10 }, rect), true);
  assert.equal(G.shapeHitsRect({ type: "line", x1: 40, y1: 40, x2: 50, y2: 40 }, rect), false);
  assert.equal(G.shapeHitsRect({ type: "arc", cx: 0, cy: 0, r: 10, startAngle: 0, endAngle: 90, lineWidth: 2 }, rect), true);
  assert.equal(G.shapeHitsRect({ type: "arc", cx: 0, cy: 0, r: 10, startAngle: 180, endAngle: 270, lineWidth: 2 }, rect), false);
  assert.equal(G.layerHitsRect({ x: 10, y: 10, width: 30, height: 5 }, rect), true);
  assert.equal(G.layerHitsRect({ x: 30, y: 30, width: 8, height: 8 }, rect), false);
});

test("snap catches an endpoint, a line, and a crossing within 10 screen pixels", () => {
  const shapes = [
    { id: "h", type: "line", x1: 0, y1: 0, x2: 100, y2: 0 },
    { id: "v", type: "line", x1: 40, y1: -20, x2: 40, y2: 30 },
  ];
  const endpoint = G.snapPoint(shapes, -3, 3, 1);
  assert.equal(endpoint.kind, "endpoint");
  assert.equal(endpoint.x, 0);
  assert.equal(endpoint.y, 0);
  const onLine = G.snapPoint(shapes, 70, 6, 1);
  assert.equal(onLine.kind, "line");
  assert.equal(onLine.y, 0);
  const extension = [
    { id: "h", type: "line", x1: 0, y1: 0, x2: 30, y2: 0 },
    { id: "v", type: "line", x1: 40, y1: 10, x2: 40, y2: 30 },
  ];
  const crossing = G.snapPoint(extension, 42, 2, 1);
  assert.equal(crossing.kind, "intersection");
  assert.equal(crossing.x, 40);
  assert.equal(crossing.y, 0);
  const nearerLine = G.snapPoint(shapes, 36, 4, 1);
  assert.equal(nearerLine.kind, "intersection");
  assert.equal(nearerLine.x, 40);
  assert.equal(nearerLine.y, 0);
  assert.equal(G.snapPoint(shapes, 70, 12, 1), null);
  const along = G.snapAlongAxis(shapes, 0, 10, 42, 10, 1);
  assert.equal(along.x, 40);
  assert.equal(along.y, 10);
});

test("arc radius snaps tangent to a line and the end snaps onto that line", () => {
  const shapes = [{ id: "h", type: "line", x1: -20, y1: 30, x2: 80, y2: 30 }];
  const radius = G.snapArcRadius(0, 0, 28, 12, shapes, 1);
  assert.equal(radius.kind, "tangent");
  assert.ok(Math.abs(radius.radius - 30) < 1e-6);
  const end = G.snapArcEnd(0, 0, 30, 2, 29, shapes, 1);
  assert.equal(end.kind, "line");
  assert.ok(Math.abs(end.y - 30) < 1e-6);
});

test("moving a line or an arc snaps until it touches the other line", () => {
  const other = [{ id: "h", type: "line", x1: 0, y1: 0, x2: 80, y2: 0 }];
  const parallel = G.snapMove([
    { id: "m", type: "line", x1: 10, y1: 4, x2: 50, y2: 4 },
  ], [], other, 1);
  assert.equal(parallel.kind, "line");
  assert.equal(parallel.dy, -4);
  assert.equal(parallel.dx, 0);
  const arc = G.snapMove([
    { id: "a", type: "arc", cx: 20, cy: -14, r: 10, startAngle: 0, endAngle: 180 },
  ], [], other, 1);
  assert.equal(arc.kind, "tangent");
  assert.ok(Math.abs(arc.dx) < 1e-9);
  assert.ok(Math.abs(arc.dy - 4) < 1e-9);
});

test("file uris become absolute paths and fakepath is rejected", () => {
  assert.equal(G.fileUriToPath("file:///C:/plates/section%20a.png"), "C:\\plates\\section a.png");
  assert.equal(G.fileUriToPath("file:///home/me/section.png"), "/home/me/section.png");
  assert.equal(G.isAbsolutePath("C:\\plates\\a.png"), true);
  assert.equal(G.isAbsolutePath("/home/me/a.png"), true);
  assert.equal(G.isAbsolutePath("section.png"), false);
  assert.equal(G.isAbsolutePath("C:\\fakepath\\a.png"), false);
});

test("zoom keeps the world point under the anchor", () => {
  const next = G.zoomScroll({ x: -20, y: 5, w: 800, h: 600 }, 40, 10, 1, 2, 100, 30);
  assert.equal(next.zoom, 2);
  const before = G.worldFromScreen({ x: -20, y: 5, w: 800, h: 600 }, 40, 10, 1, 100, 30);
  const after = G.worldFromScreen({ x: -20, y: 5, w: 800, h: 600 }, next.scrollLeft, next.scrollTop, next.zoom, 100, 30);
  assert.ok(Math.abs(before.x - after.x) < 1e-9);
  assert.ok(Math.abs(before.y - after.y) < 1e-9);
  assert.equal(G.zoomScroll({ x: 0, y: 0, w: 10, h: 10 }, 0, 0, 1, 100, 0, 0).zoom, G.MAX_ZOOM);
});

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(G.crc32(body), 8 + data.length);
  return out;
}

function makePng(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(height * (1 + width * 3), 255);
  for (let y = 0; y < height; y++) raw[y * (1 + width * 3)] = 0;
  const idat = zlib.deflateSync(raw);
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function walk(bytes) {
  const chunks = [];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString("ascii");
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    const crc = bytes.readUInt32BE(offset + 8 + length);
    assert.equal(crc, G.crc32(Buffer.concat([Buffer.from(type), data])));
    chunks.push({ type, data });
    offset += 12 + length;
    if (type === "IEND") break;
  }
  return chunks;
}

test("rectangle is a stroke, and shift makes a square from the dragged corner", () => {
  const square = G.rectangleFromCorners(0, 0, 3, 10, true);
  assert.equal(square.w, 10);
  assert.equal(square.h, 10);
  const flipped = G.rectangleFromCorners(5, 5, 1, 2, false);
  assert.deepEqual(flipped, { x: 1, y: 2, w: 4, h: 3 });
  const rect = { type: "rect", x: 0, y: 0, w: 100, h: 80 };
  assert.equal(G.hitTestShape([rect], 50, 0, 2).type, "rect");
  assert.equal(G.hitTestShape([rect], 50, 40, 2), null);
  const parsed = G.parseProject(G.serializeProject([], [Object.assign({ id: "r" }, rect, G.DEFAULT_STYLE.rect)]));
  assert.equal(parsed.shapes[0].type, "rect");
  assert.equal(parsed.shapes[0].w, 100);
});

test("emf keeps each primitive as its own record so Visio can ungroup it", () => {
  const bytes = Buffer.from(G.buildEmf([
    { type: "line", x1: 0, y1: 0, x2: 40, y2: 0, color: "#1d4ed8", lineStyle: "solid", lineWidth: 2 },
    { type: "line", x1: 0, y1: 10, x2: 10, y2: 20, color: "#1d4ed8", lineStyle: "solid", lineWidth: 2 },
    { type: "rect", x: 5, y: 5, w: 20, h: 12, color: "#b45309", lineStyle: "solid", lineWidth: 2 },
    { type: "ellipse", cx: 30, cy: 30, rx: 8, ry: 4, color: "#7c3aed", lineStyle: "solid", lineWidth: 2 },
    { type: "arc", cx: 0, cy: 0, r: 10, startAngle: 0, endAngle: 90, color: "#16a34a", lineStyle: "solid", lineWidth: 2 },
  ]));
  assert.equal(bytes.readUInt32LE(40), 0x464D4520);
  assert.equal(bytes.readUInt32LE(48), bytes.length);
  const found = [];
  let offset = 0;
  while (offset + 8 <= bytes.length) {
    const type = bytes.readUInt32LE(offset);
    const size = bytes.readUInt32LE(offset + 4);
    assert.ok(size >= 8 && offset + size <= bytes.length);
    found.push(type);
    offset += size;
    if (type === 14) break;
  }
  assert.equal(offset, bytes.length);
  assert.equal(found.filter((type) => type === 4).length, 3);
  assert.equal(found.filter((type) => type === 54).length, 0);
  assert.equal(found.filter((type) => type === 95).length, 0);
  assert.ok(found.includes(38));
  assert.ok(found.includes(2));
  const minor = Buffer.from(G.buildEmf([
    { type: "arc", cx: 0, cy: 0, r: 10, startAngle: 0, endAngle: 270, color: "#16a34a", lineStyle: "solid", lineWidth: 2 },
  ]));
  let upward = false;
  for (let cursor = 0; cursor + 8 <= minor.length;) {
    const type = minor.readUInt32LE(cursor);
    const size = minor.readUInt32LE(cursor + 4);
    if (type === 2) {
      const startY = minor.readInt32LE(cursor + 32);
      const controlY = minor.readInt32LE(cursor + 40);
      upward = controlY < startY;
    }
    cursor += size;
  }
  assert.equal(upward, true);
  assert.equal(G.buildEmf([]), null);
  const withPhoto = Buffer.from(G.buildEmf([], [{
    x: 0, y: 0, width: 10, height: 8, pixelWidth: 1, pixelHeight: 1, rgba: new Uint8Array([255, 0, 0, 255]),
  }]));
  let photo = null;
  for (let cursor = 0; cursor + 8 <= withPhoto.length;) {
    const type = withPhoto.readUInt32LE(cursor);
    const size = withPhoto.readUInt32LE(cursor + 4);
    if (type === 81) photo = withPhoto.subarray(cursor, cursor + size);
    cursor += size;
  }
  assert.ok(photo);
  assert.equal(photo.readUInt32LE(8 + 48), 120);
  assert.equal(photo[8 + 112], 0);
  assert.equal(photo[8 + 113], 0);
  assert.equal(photo[8 + 114], 255);
});

test("magnify view is the source size times the scale and survives the project file", () => {
  const shape = { type: "magnify", x: 10, y: 20, w: 30, h: 40, vx: 80, vy: 5, scale: 3, color: "#ffffff", lineStyle: "dashed", lineWidth: 2 };
  const view = G.magnifyViewBox(shape);
  assert.equal(view.w, 90);
  assert.equal(view.h, 120);
  assert.equal(G.magnifyScale({ scale: 9 }), 8);
  const saved = G.serializeProject([], [Object.assign({ id: "m1" }, shape)]);
  const loaded = G.parseProject(saved);
  assert.equal(loaded.shapes[0].type, "magnify");
  assert.equal(loaded.shapes[0].scale, 3);
  assert.equal(loaded.shapes[0].vx, 80);
  const links = G.magnifyLinks(shape);
  assert.equal(links.length, 2);
  assert.equal(links[0][0], 40);
  assert.equal(links[0][2], 80);
});
