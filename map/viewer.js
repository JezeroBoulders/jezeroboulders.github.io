/* Jezero Boulders: zoomable mosaic with the boulder detections.
   Data layout (written by the build step):
     data/tiles/L{0..9}/{x}/{y}.webp   512 px tiles, level L = mosaic downsampled 2^L (L0 = 25 cm/px, delta only; L1..L9 everywhere)
     data/tiles/index.json             which tiles exist
     data/boulders_xy.f32              float32 x,y (mosaic pixels, box centres)
     data/boulders_wh.u16              uint16 w,h (box size, mosaic pixels x 10)                                            */
(function () {
  'use strict';
  var DATA = 'data/', RES0 = 0.25, T = 512, LEVELS = 10, WPX = 76000, HPX = 182000, W = WPX * RES0, H = HPX * RES0;
  var statusEl = document.getElementById('status');
  function say(msg) { if (msg) { statusEl.textContent = msg; statusEl.hidden = false; } else statusEl.hidden = true; }

  // ---- map units are metres from the mosaic's top-left corner (x right, y down is negative)
  var extent = [0, -H, W, 0];
  var proj = new ol.proj.Projection({ code: 'mosaic', units: 'm', extent: extent, metersPerUnit: 1 });
  ol.proj.addProjection(proj);
  var map, view;

  // ---- tile presence (so the browser never asks for tiles that do not exist)
  var presence = {};
  function exists(L, x, y) {
    var rows = presence[L]; if (!rows) return false;
    var runs = rows[y]; if (!runs) return false;
    for (var i = 0; i < runs.length; i++) if (x >= runs[i][0] && x <= runs[i][1]) return true;
    return false;
  }
  function tileLayers() {
    var attribution = 'HiRISE imagery: NASA/JPL/University of Arizona';
    // base: 50 cm/px (L1) and coarser, whole mosaic. z = 0 is coarsest (L9) ... z = 8 is L1.
    var baseRes = []; for (var L = LEVELS - 1; L >= 1; L--) baseRes.push(RES0 * Math.pow(2, L));
    var baseGrid = new ol.tilegrid.TileGrid({ extent: extent, origin: [0, 0], resolutions: baseRes, tileSize: T });
    var base = new ol.layer.Tile({ preload: 1, source: new ol.source.TileImage({
      projection: proj, tileGrid: baseGrid, wrapX: false, transition: 200, attributions: attribution,
      tileUrlFunction: function (tc) { var L = LEVELS - 1 - tc[0]; return exists(L, tc[1], tc[2]) ? DATA + 'tiles/L' + L + '/' + tc[1] + '/' + tc[2] + '.webp' : undefined; } }) });
    // detail: 25 cm/px (L0) over the delta only, drawn on top once the view is closer than 50 cm per screen pixel
    var detailGrid = new ol.tilegrid.TileGrid({ extent: extent, origin: [0, 0], resolutions: [RES0], tileSize: T });
    var detail = new ol.layer.Tile({ maxResolution: RES0 * 2, source: new ol.source.TileImage({
      projection: proj, tileGrid: detailGrid, wrapX: false, transition: 250,
      tileUrlFunction: function (tc) { return exists(0, tc[1], tc[2]) ? DATA + 'tiles/L0/' + tc[1] + '/' + tc[2] + '.webp' : undefined; } }) });
    return [base, detail];
  }

  // ---- boulders: typed arrays and a coarse spatial grid, drawn on one canvas (dots far out, boxes close in)
  var xs, ys, bw, bh, N = 0, order, cellStart, NX, NY, CELL = 250, showPoints = true;
  function setPoints(xy, wh) {
    N = xy.length / 2; xs = new Float32Array(N); ys = new Float32Array(N); bw = new Float32Array(N); bh = new Float32Array(N);
    var cellOf = new Int32Array(N); NX = Math.ceil(W / CELL); NY = Math.ceil(H / CELL);
    var counts = new Int32Array(NX * NY + 1), i;
    for (i = 0; i < N; i++) {
      xs[i] = xy[2 * i] * RES0; ys[i] = -xy[2 * i + 1] * RES0;                // metres
      bw[i] = wh[2 * i] / 10 * RES0; bh[i] = wh[2 * i + 1] / 10 * RES0;
      var cx = Math.min(NX - 1, Math.max(0, Math.floor(xs[i] / CELL))), cy = Math.min(NY - 1, Math.max(0, Math.floor(-ys[i] / CELL)));
      cellOf[i] = cy * NX + cx; counts[cellOf[i] + 1]++;
    }
    for (i = 0; i < NX * NY; i++) counts[i + 1] += counts[i];
    cellStart = counts; order = new Int32Array(N); var fill = counts.slice(0, NX * NY);
    for (i = 0; i < N; i++) order[fill[cellOf[i]]++] = i;
    if (map) map.render();
  }
  var canvas = document.createElement('canvas');
  canvas.style.position = 'absolute'; canvas.style.left = '0'; canvas.style.top = '0'; canvas.style.pointerEvents = 'none';
  function pointLayer() {
    return new ol.layer.Layer({ render: function (fs) {
      var dpr = fs.pixelRatio, w = Math.round(fs.size[0] * dpr), h = Math.round(fs.size[1] * dpr);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      canvas.style.width = fs.size[0] + 'px'; canvas.style.height = fs.size[1] + 'px';
      var ctx = canvas.getContext('2d'); ctx.clearRect(0, 0, w, h);
      if (!showPoints || !N) return canvas;
      var res = fs.viewState.resolution / dpr, c = fs.viewState.center, e = fs.extent;
      var cx0 = Math.max(0, Math.floor(e[0] / CELL)), cx1 = Math.min(NX - 1, Math.floor(e[2] / CELL));
      var cy0 = Math.max(0, Math.floor(-e[3] / CELL)), cy1 = Math.min(NY - 1, Math.floor(-e[1] / CELL));
      var visible = 0, cy, cx, i, k, px, py;
      for (cy = cy0; cy <= cy1; cy++) for (cx = cx0; cx <= cx1; cx++) visible += cellStart[cy * NX + cx + 1] - cellStart[cy * NX + cx];
      var ox = w / 2 - c[0] / res, oy = h / 2 + c[1] / res;
      if (visible > 40000) {                                   // far out: a density heat-map, so the imagery stays visible
        var cnt = new Uint16Array(w * h), sp = visible < 150000 ? 2 : 1, q;
        for (cy = cy0; cy <= cy1; cy++) for (cx = cx0; cx <= cx1; cx++) {
          var a = cellStart[cy * NX + cx], b = cellStart[cy * NX + cx + 1];
          for (k = a; k < b; k++) { i = order[k]; px = (xs[i] / res + ox) | 0; py = (-ys[i] / res + oy) | 0;
            if (px < 0 || py < 0 || px + sp > w || py + sp > h) continue;
            for (q = 0; q < sp; q++) { var r0 = (py + q) * w + px; cnt[r0]++; if (sp > 1) cnt[r0 + 1]++; } }
        }
        var img = ctx.createImageData(w, h), d = img.data, LN = Math.log(25);
        for (i = 0, k = 0; i < cnt.length; i++, k += 4) {
          var c0 = cnt[i]; if (!c0) continue;
          var t = c0 >= 25 ? 1 : Math.log(c0) / LN;                 // 0 at one dot, 1 at 25 or more dots in a pixel
          d[k] = 255; d[k + 1] = 70; d[k + 2] = 60; d[k + 3] = 255 * (0.30 + 0.50 * t);
        }
        ctx.putImageData(img, 0, 0);
      } else {                                                 // close in: each detection as its box (a dot if the box is tiny)
        ctx.lineWidth = Math.max(1, 1.3 * dpr); ctx.strokeStyle = 'rgba(255,70,60,0.95)'; ctx.fillStyle = 'rgba(255,70,60,0.95)';
        for (cy = cy0; cy <= cy1; cy++) for (cx = cx0; cx <= cx1; cx++) {
          var a2 = cellStart[cy * NX + cx], b2 = cellStart[cy * NX + cx + 1];
          for (k = a2; k < b2; k++) { i = order[k]; px = xs[i] / res + ox; py = -ys[i] / res + oy;
            if (px < -40 || py < -40 || px > w + 40 || py > h + 40) continue;
            var sw = bw[i] / res, sh = bh[i] / res;
            if (sw < 4 * dpr && sh < 4 * dpr) ctx.fillRect(px - 1.2 * dpr, py - 1.2 * dpr, 2.4 * dpr, 2.4 * dpr);
            else ctx.strokeRect(px - sw / 2, py - sh / 2, sw, sh); }
        }
      }
      return canvas;
    } });
  }

  // ---- views
  var DELTA = [21207 * RES0, -92142 * RES0, 53971 * RES0, -52712 * RES0];       // delta bounds in metres (from the outline)
  function fitRes(ext, pad) { var s = map.getSize(); return Math.max((ext[2] - ext[0]) / (s[0] * pad), (ext[3] - ext[1]) / (s[1] * pad)); }
  function goTo(ext, pad, ms) { view.animate({ center: [(ext[0] + ext[2]) / 2, (ext[1] + ext[3]) / 2], resolution: fitRes(ext, pad), duration: ms }); }

  function start() {
    view = new ol.View({ projection: proj, center: [W / 2, -H / 2], resolution: 80, minResolution: RES0 / 4, maxResolution: 80,
      extent: [-W * 0.1, -H * 1.1, W * 1.1, H * 0.1], constrainOnlyCenter: true, constrainResolution: false, enableRotation: false, smoothExtentConstraint: true });
    var layers = tileLayers(); layers.push(pointLayer());
    map = new ol.Map({ target: 'map', view: view, layers: layers,
      controls: ol.control.defaults.defaults({ rotate: false }).extend([new ol.control.ScaleLine({ units: 'metric' })]),
      interactions: ol.interaction.defaults.defaults({ altShiftDragRotate: false, pinchRotate: false }) });
    view.setResolution(fitRes([0, -H, W, 0], 0.92));
    document.getElementById('btn-whole').onclick = function () { goTo([0, -H, W, 0], 0.92, 900); };
    document.getElementById('btn-delta').onclick = function () { goTo(DELTA, 0.9, 1200); };
    document.getElementById('tog-boulders').onchange = function (ev) { showPoints = ev.target.checked; map.render(); };
    var readout = document.getElementById('readout');
    function ro() { var r = view.getResolution(); readout.textContent = (r < 1 ? Math.round(r * 100) + ' cm' : r.toFixed(1) + ' m') + ' per screen pixel'; }
    view.on('change:resolution', ro); ro();
    window.jbMap = { map: map, view: view, W: W, H: H, setPoints: setPoints, goTo: goTo, pointCount: function () { return N; } };
  }

  // ---- load everything
  function get(url, type) { return fetch(url).then(function (r) { if (!r.ok) throw new Error(url + ' ' + r.status); return type === 'json' ? r.json() : r.arrayBuffer(); }); }
  start();
  say('Loading the map…');
  get(DATA + 'tiles/index.json', 'json').then(function (idx) {
    presence = idx.levels; if (map) map.getLayers().forEach(function (l) { if (l.getSource && l.getSource() && l.getSource().refresh) l.getSource().refresh(); });
    return Promise.all([get(DATA + 'boulders_xy.f32'), get(DATA + 'boulders_wh.u16')]);
  }).then(function (bufs) {
    // Safety check: positions and box sizes must describe the same boulders. If a cache served one old and one new file
    // (this can happen for a few minutes after the data is updated), fetch fresh copies of both.
    if (bufs[0].byteLength / 8 !== bufs[1].byteLength / 4) {
      var fresh = '?v=' + Date.now();
      return Promise.all([get(DATA + 'boulders_xy.f32' + fresh), get(DATA + 'boulders_wh.u16' + fresh)]);
    }
    return bufs;
  }).then(function (bufs) {
    setPoints(new Float32Array(bufs[0]), new Uint16Array(bufs[1])); say('');
  }).catch(function (err) { say('The map data could not be loaded. Please try again later.'); if (window.console) console.error(err); });
})();
