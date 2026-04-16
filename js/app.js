

let bellBuffer = null;
let bellTimer = null;
let bellAutoEnabled = true;
let bellLatLng = null;

/* global L, EMBEDDED_SOURCES, BUILDINGS_GEOJSON, null */

const DEFAULT_VIEW = { lat: 48.8897, lng: 2.3456, zoom: 17 };

const map = L.map("map").setView([DEFAULT_VIEW.lat, DEFAULT_VIEW.lng], DEFAULT_VIEW.zoom);

function ensureEventPanes() {
  try {
    if (!map.getPane("eventsPane")) {
      map.createPane("eventsPane");
      map.getPane("eventsPane").style.zIndex = 900;
      map.getPane("eventsPane").style.pointerEvents = "none";
    }

function fitAllKeyPoints() {
  // Keep listener + concert + manifestation route + construction visible
  try {
    const b = L.latLngBounds([]);

    // listener
    if (typeof userMarker !== "undefined" && userMarker) b.extend(userMarker.getLatLng());

    // concert source (single source)
    try {
      if (typeof sourceLatLng !== "undefined" && sourceLatLng) b.extend(sourceLatLng);
      else if (typeof src !== "undefined" && src && src.lat && src.lng) b.extend(L.latLng(src.lat, src.lng));
    } catch(e){}

    // construction
    if (typeof constructionLatLng !== "undefined" && constructionLatLng) b.extend(constructionLatLng);

    // manifestation route if active or known
    try {
      const ev = EVENTS && EVENTS.manifestation;
      if (ev && ev.route && ev.route.length) {
        for (const p of ev.route) b.extend(L.latLng(p[0], p[1]));
      }
    } catch(e){}

    if (b.isValid()) {
      const currentZoom = map.getZoom();
      map.fitBounds(b.pad(0.15), { padding: [18,18], maxZoom: Math.min(18, currentZoom) });
    }
  } catch(e){}
}

    if (!map.getPane("eventsMarkerPane")) {
      map.createPane("eventsMarkerPane");
      map.getPane("eventsMarkerPane").style.zIndex = 950;
      map.getPane("eventsMarkerPane").style.pointerEvents = "none";
    }
  } catch(e) {}
}


map.createPane("eventsMarkerPane");
map.getPane("eventsMarkerPane").style.zIndex = 950;
map.getPane("eventsMarkerPane").style.pointerEvents = "none";
map.createPane("eventsPane");
map.getPane("eventsPane").style.zIndex = 900;
map.getPane("eventsPane").style.pointerEvents = "none";

L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: "&copy; OpenStreetMap",
}).addTo(map);

function setStatus(text) {
  const el = document.getElementById("status");
  if (el) el.textContent = text;
}

function renderInstructions() {
  const el = document.getElementById("instructions");
  if (!el) return;

  el.innerHTML = `
    <h3>How to use this map (offline)</h3>
    <ol>
      <li><b>Start audio:</b> click <code>Start audio</code> (top-left). On iPhone/iPad, make sure <b>Silent mode is OFF</b> and your media volume is up.</li>
      <li><b>Place the listener (blue marker):</b> click anywhere on the map. If the listener is not active/visible, event sounds stay muted.</li>
      <li><b>Move the listener:</b> click elsewhere to change position and compare how buildings affect loudness and muffling (low‑pass).</li>
      <li><b>Run events:</b> use the <b>Events</b> panel (bottom-left).</li>
    </ol>
    <div class="sub">
      <div>🪧 <b>Manifestation</b> — moving crowd sound following the route (Start/Stop).</div>
      <div>🚑 <b>Ambulance</b> — moving siren; starts after a short delay (Start/Stop).</div>
      <div>🚧 <b>Road works</b> — jackhammer; manual “play” or auto every 20s.</div>
      <div>🎵 <b>Concert</b> — static source; loud when close.</div>
      <div style="margin-top:6px;"><b>Tip:</b> zoom/pan freely — the map will not auto‑recenter when events start.</div>
    </div>
  `;
}





function dataUriToArrayBuffer(dataUri) {
  const base64 = (dataUri.split(",")[1] || "");
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function decodeAudioDataCompat(ctx, arrayBuffer) {
  return await new Promise((resolve, reject) => {
    try {
      const p = ctx.decodeAudioData(arrayBuffer, resolve, reject);
      if (p && p.then) p.then(resolve).catch(reject);
    } catch (e) {
      reject(e);
    }
  });
}

function clamp01(x){ return Math.max(0, Math.min(1, x)); }
function safeNumber(x, fallback) { const n = Number(x); return Number.isFinite(n) ? n : fallback; }
function attenuation(d, minD, maxD, exponent = 2.2) {
  d = safeNumber(d, Infinity); minD = safeNumber(minD, 0); maxD = safeNumber(maxD, 0);
  if (!Number.isFinite(d)) return 0;
  if (maxD <= minD) return 0;
  if (d <= minD) return 1;
  if (d >= maxD) return 0;
  const t = (d - minD) / (maxD - minD);
  return clamp01(Math.pow(1 - t, exponent));
}

// More perceptible, realistic distance-to-gain mapping for the manifestation (in dB).
// Produces strong near-field changes and a long tail far away.
function manifestationGainFromDistanceMeters(dMeters) {
  // Clamp
  const d = Math.max(1, dMeters);

  // Reference distances (tweakable)
  const dNear = 6;          // ~0 dB around 6m
  const dMid  = 50;         // -12 dB around 50m
  const dFar  = MANIF_FAR_M; // -55 dB at far cutoff

  // Piecewise: near->mid, then mid->far
  let db;
  if (d <= dMid) {
    // -0..-18 dB with a strong curve
    const t = clamp01((d - dNear) / (dMid - dNear));
    // stronger change near: use t^0.65
    db = 0 + (-12) * Math.pow(t, 0.60);
  } else {
    const t = clamp01((d - dMid) / (dFar - dMid));
    // -18..-55 dB (long tail)
    db = -12 + (-33) * Math.pow(t, 0.9);
  }

  // Hard mute beyond far
  if (d >= dFar) db = -120;

  // Convert dB -> linear gain
  const g = Math.pow(10, db / 20);

  // Optional overall gain multiplier
  return Math.min(1, g * MANIF_GAIN);
}

function proximityFromDistance(d, minD, maxD) {
  d = safeNumber(d, Infinity); minD = safeNumber(minD, 0); maxD = safeNumber(maxD, 0);
  if (!Number.isFinite(d)) return 0;
  if (maxD <= minD) return 0;
  if (d <= minD) return 1;
  if (d >= maxD) return 0;
  return 1 - ((d - minD) / (maxD - minD));
}

// 3-band crossfade for a single recording
function bandGainsFromProximity(p) {
  p = clamp01(p);
  const low  = clamp01(0.95 - 0.25 * p);
  const mid  = clamp01((p - 0.28) / 0.45) * 0.85;
  const high = clamp01((p - 0.62) / 0.38) * 0.75;
  return { low, mid, high };
}

function dataUriToArrayBuffer(dataUri) {
  const comma = dataUri.indexOf(",");
  const data = dataUri.slice(comma + 1);
  const bin = atob(data);
  const buf = new ArrayBuffer(bin.length);
  const arr = new Uint8Array(buf);
  for (let i=0;i<bin.length;i++) arr[i] = bin.charCodeAt(i);
  return buf;
}
async function decodeAudioDataSafari(ctx, arrayBuf) {
  return await new Promise((resolve, reject) => ctx.decodeAudioData(arrayBuf, resolve, reject));
}
function smoothParam(param, target, timeConstant = 0.18) {
  const now = audioCtx.currentTime;
  param.cancelScheduledValues(now);
  param.setTargetAtTime(target, now, timeConstant);
}



// ---------- Prevent placing the user marker inside buildings ----------
function pointInRing(pt, ring) {
  // Ray casting; ring is [ [lng,lat], ... ]
  let inside = false;
  const x = pt.lng, y = pt.lat;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const intersect = ((yi > y) !== (yj > y)) &&
      (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygon(pt, geom) {
  if (!geom) return false;
  if (geom.type === "Polygon") {
    const rings = geom.coordinates;
    if (!rings || !rings.length) return false;
    if (!pointInRing(pt, rings[0])) return false;
    // holes
    for (let h = 1; h < rings.length; h++) {
      if (pointInRing(pt, rings[h])) return false;
    }
    return true;
  }
  if (geom.type === "MultiPolygon") {
    for (const poly of geom.coordinates || []) {
      const rings = poly;
      if (!rings || !rings.length) continue;
      if (!pointInRing(pt, rings[0])) continue;
      let inHole = false;
      for (let h = 1; h < rings.length; h++) if (pointInRing(pt, rings[h])) { inHole = true; break; }
      if (!inHole) return true;
    }
    return false;
  }
  return false;
}

function isPointInsideAnyBuilding(pt) {
  const bbs = window.BUILDINGS_BBOXES;
  const feats = window.BUILDINGS_GEOJSON && window.BUILDINGS_GEOJSON.features;
  if (!bbs || !feats) return false;

  // Fast bbox prefilter, then polygon test
  for (let i = 0; i < bbs.length; i++) {
    const bb = bbs[i];
    if (pt.lng < bb.minX || pt.lng > bb.maxX || pt.lat < bb.minY || pt.lat > bb.maxY) continue;
    const geom = feats[i] && feats[i].geometry;
    if (pointInPolygon(pt, geom)) return true;
  }
  return false;
}

// ---------- Occlusion model (buildings) ----------
// We use fast segment-vs-bbox tests over the cadastre buildings bboxes.
// This is an approximation, but it feels realistic: more walls => quieter + more muffled + slightly more reflections.

function bboxIntersects(a, b) {
  return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY);
}

function segmentIntersectsBbox(p1, p2, box) {
  // Liang–Barsky style segment clipping against an axis-aligned bbox
  let t0 = 0, t1 = 1;
  const dx = p2.lng - p1.lng;
  const dy = p2.lat - p1.lat;

  function clip(p, q) {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
    else { if (r < t0) return false; if (r < t1) t1 = r; }
    return true;
  }

  if (
    clip(-dx, p1.lng - box.minX) &&
    clip( dx, box.maxX - p1.lng) &&
    clip(-dy, p1.lat - box.minY) &&
    clip( dy, box.maxY - p1.lat)
  ) return true;

  return false;
}

function metersToDegLat(m){ return m / 111320; }
function metersToDegLng(m, lat){ return m / (111320 * Math.cos(lat * Math.PI/180)); }

function pointInExpandedBbox(p, box, expandMeters) {
  const dLat = metersToDegLat(expandMeters);
  const dLng = metersToDegLng(expandMeters, p.lat);
  return (
    p.lng >= (box.minX - dLng) && p.lng <= (box.maxX + dLng) &&
    p.lat >= (box.minY - dLat) && p.lat <= (box.maxY + dLat)
  );
}

function occlusionBetween(userPos, srcPos) {
  const bbs = window.BUILDINGS_BBOXES;
  if (!bbs || !bbs.length) return { walls: 0, volMul: 1, cutoffHz: 8000, refl: 0.06, canyon: 0 };

  const a = { lng: userPos.lng, lat: userPos.lat };
  const b = { lng: srcPos.lng, lat: srcPos.lat };

  const segBox = {
    minX: Math.min(a.lng, b.lng),
    minY: Math.min(a.lat, b.lat),
    maxX: Math.max(a.lng, b.lng),
    maxY: Math.max(a.lat, b.lat),
  };

  // 1) "Walls": how many building envelopes the direct path crosses (fast bbox approximation)
  let walls = 0;
  for (let i = 0; i < bbs.length; i++) {
    const bb = bbs[i];
    if (!bboxIntersects(segBox, bb)) continue;
    if (segmentIntersectsBbox(a, b, bb)) {
      walls++;
      if (walls >= 8) break;
    }
  }

  // 2) "Canyon": local building density around the listener (drives reflections)
  let density = 0;
  const nearMeters = 35; // around the listener
  const viewBox = {
    minX: a.lng - metersToDegLng(nearMeters, a.lat),
    maxX: a.lng + metersToDegLng(nearMeters, a.lat),
    minY: a.lat - metersToDegLat(nearMeters),
    maxY: a.lat + metersToDegLat(nearMeters),
  };

  for (let i = 0; i < bbs.length; i++) {
    const bb = bbs[i];
    if (!bboxIntersects(viewBox, bb)) continue;
    if (pointInExpandedBbox(a, bb, nearMeters)) density++;
    if (density >= 35) break;
  }
  const canyon = clamp01(density / 25);

  // Realistic mapping (diffraction-friendly):
  const volMul = 0.55 + 0.45 * Math.exp(-0.32 * walls); // never kills sound
  const cutoffHz = 1200 + (8000 - 1200) * Math.exp(-0.55 * walls);

  // Reflections increase with canyon + some with walls
  const refl = clamp01(0.04 + 0.22 * canyon + 0.08 * Math.min(walls, 3) / 3);

  return { walls, volMul, cutoffHz, refl, canyon };
}

// ---------- 1) Show GeoJSON (Arrondissements) ----------
let arrLayer = null;

function initBuildingsLayer() {
  if (!window.BUILDINGS_GEOJSON) {
    setStatus("Error: BUILDINGS_GEOJSON not loaded.");
    return;
  }

  const layer = L.geoJSON(window.BUILDINGS_GEOJSON, {
    style: () => ({
      color: "#111",
      weight: 1.2,
      opacity: 0.8,
      fillColor: "#111",
      fillOpacity: 0.06
    })
  }).addTo(map);

  // Zoom to the GeoJSON neighbourhood on load (tighter framing)
  try {
    const b = layer.getBounds();
    map.fitBounds(b, { padding: [6, 6], maxZoom: 18 });
    const targetZoom = Math.min(18, Math.max(16, map.getZoom() + 1));
    map.setView(b.getCenter(), targetZoom, { animate: false });
  } catch (e) {}

  // Zoom to layer bounds so you definitely see it
  try {
    map.fitBounds(layer.getBounds(), { padding: [18, 18] });
  } catch (e) {}
}

// ---------- 2) Single sound source: Concert ---: Concert ----------
const src = (window.EMBEDDED_SOURCES || [])[0];
if (!src) {
  setStatus("Error: no embedded sound source found.");
}

const sourceLatLng = src ? L.latLng(src.lat, src.lng) : map.getCenter();

// Visible marker + circle
const marker = L.marker(sourceLatLng).addTo(map).bindPopup("🎵 Concert (student recording)");
const circle = L.circle(sourceLatLng, {
  radius: src ? src.maxD : 120,
  color: "#000",
  weight: 3,
  opacity: 0.75,
  fillColor: "#2563eb",
  fillOpacity: 0.10
}).addTo(map);



function triggerConstructionBurst() {
  // fire one burst immediately (if possible)
  try {
    if (!listenerActive) return;
    if (!map.getBounds().pad(0.05).contains(userMarker.getLatLng())) return;

    if (!constructionCtx) {
      if (typeof audioCtx !== "undefined" && audioCtx) constructionCtx = audioCtx;
      else constructionCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (constructionCtx.state === "suspended") return;

    // decode async if needed
    if (!constructionBuffer) return;

    // Ensure graph nodes
    if (!constructionGain) {
      constructionGain = constructionCtx.createGain();
      constructionGain.gain.value = 0.0;

      constructionLP = constructionCtx.createBiquadFilter();
      constructionLP.type = "lowpass";
      constructionLP.frequency.value = 8000;
      constructionLP.Q.value = 0.7;

      constructionPanner = constructionCtx.createStereoPanner ? constructionCtx.createStereoPanner() : null;

      constructionDynGain = constructionCtx.createGain();
      constructionDynGain.gain.value = 1.0;
      constructionHS = constructionCtx.createBiquadFilter();
      constructionHS.type = 'highshelf';
      constructionHS.frequency.value = 2600;
      constructionHS.gain.value = 0;

      // Diffuse/reflection path (helps 'spread' the jackhammer around buildings)
      constructionReflDelay = constructionCtx.createDelay(0.35);
      constructionReflDelay.delayTime.value = 0.06;
      constructionReflLP = constructionCtx.createBiquadFilter();
      constructionReflLP.type = 'lowpass';
      constructionReflLP.frequency.value = 1600;
      constructionReflLP.Q.value = 0.7;
      constructionReflGain = constructionCtx.createGain();
      constructionReflGain.gain.value = 0.0;
      constructionGain.connect(constructionDynGain);
      constructionDynGain.connect(constructionLP);
      constructionLP.connect(constructionHS);

      // Tap reflections from the filtered signal
      try {
        constructionHS.connect(constructionReflDelay);
        constructionReflDelay.connect(constructionReflLP);
        constructionReflLP.connect(constructionReflGain);
      } catch(e) {}

      if (constructionPanner) {
        constructionHS.connect(constructionPanner);
        constructionPanner.connect(constructionCtx.destination);
        // reflections into the same stereo field
        try { constructionReflGain.connect(constructionPanner); } catch(e) {}
      } else {
        constructionHS.connect(constructionCtx.destination);
        try { constructionReflGain.connect(constructionCtx.destination); } catch(e) {}
      }
    }

    const listenerPos = userMarker.getLatLng();
    const d = listenerPos.distanceTo(constructionLatLng);

    let vol = attenuation(d, 3, 160, 1.25);
    vol = Math.min(1, Math.pow(vol, 1.05) * 0.85);

    if (typeof occlusionBetween === "function") {
      try {
        const occ = occlusionBetween(listenerPos, constructionLatLng);
        const w = (occ.walls || 0);
        const wallAtten = Math.pow(0.35, w);
        vol *= (occ.volMul || 1) * wallAtten;
        const baseCut = occ.cutoffHz || 8000;
        const cut = Math.max(220, baseCut * Math.pow(0.55, w));
        constructionLP.frequency.setTargetAtTime(cut, constructionCtx.currentTime, 0.08);
      } catch(e) {}
    }
    if (constructionPanner && typeof bearingRad === "function") {
      try {
        const br = bearingRad(listenerPos, constructionLatLng);
        const pan = Math.max(-1, Math.min(1, Math.sin(br)));
        constructionPanner.pan.setTargetAtTime(pan, constructionCtx.currentTime, 0.10);
      } catch(e) {}
    }

    vol = Math.max(0, Math.min(1, vol));
        try {
          if (d < 220 && vol > 0) {
            const closeFloor = 0.12;
            if (vol < closeFloor) vol = closeFloor;
          }
        } catch(e) {}

    if (vol < 0.06) return;

    const src = constructionCtx.createBufferSource();
    src.buffer = constructionBuffer;
    src.loop = false;
    src.connect(constructionGain);

    const now = constructionCtx.currentTime;
    const peak = Math.min(1, vol * 1.15);
    constructionGain.gain.cancelScheduledValues(now);
    constructionGain.gain.setValueAtTime(0.0, now);
    constructionGain.gain.linearRampToValueAtTime(peak, now + 0.04);
    constructionGain.gain.setValueAtTime(peak, now + 0.40);
    constructionGain.gain.setValueAtTime(peak, now + 8.80);
    constructionGain.gain.linearRampToValueAtTime(0.0, now + 9.70);

    src.start(now + 0.01);
    src.stop(now + 10.20);
  } catch(e) {}
}


function initBell() {
  if (!window.BELL || !window.BELL.points || !window.BELL.points.length) return;
  const pt = window.BELL.points[0];
  bellLatLng = L.latLng(pt.lat, pt.lng);

  // Marker icon
  const bellIcon = L.divIcon({ className: "emoji-icon", html: "🔔", iconSize:[28,28], iconAnchor:[14,14] });
  L.marker(bellLatLng, { icon: bellIcon }).addTo(map).bindPopup("🔔 Church bell (auto)");

  // Schedule autoplay: first after 10s, then every 300s
  if (bellTimer) clearTimeout(bellTimer);
  const initDelay = (window.BELL.initDelaySec || 10) * 1000;
  bellTimer = setTimeout(() => {
    triggerBellOnce();
    // repeating
    setInterval(() => { if (bellAutoEnabled) triggerBellOnce(); }, (window.BELL.periodSec || 300) * 1000);
  }, initDelay);
}

async function ensureBellBuffer() {
  if (bellBuffer) return bellBuffer;
  if (!audioCtx) return null;
  try {
    const uri = window.BELL && window.BELL.audioUri;
    if (!uri) return null;
    bellBuffer = await decodeAudioDataCompat(audioCtx, dataUriToArrayBuffer(uri));
    return bellBuffer;
  } catch(e) {
    return null;
  }
}

async function triggerBellOnce() {
  // Only audible if listener is active/visible and audio is started
  try {
    if (!bellLatLng) return;
    if (!bellAutoEnabled) return;
    if (!listenerActive) return;
    if (!map.getBounds().pad(0.05).contains(userMarker.getLatLng())) return;
    if (!audioCtx || audioCtx.state === "suspended" || audioCtx.state === "closed") return;

    const buf = await ensureBellBuffer();
    if (!buf) return;

    const listenerPos = userMarker.getLatLng();
    const d = map.distance(listenerPos, bellLatLng);

    // Bells carry, but still should fade: near 5m, far 420m
    let vol = (d > 650) ? 0 : attenuation(d, 5, 650, 0.95);
    vol = Math.min(1, Math.pow(vol, 0.45) * 0.513); // reduced bell (-1/3 again)

    // Occlusion by buildings: moderate attenuation + muffling
    let walls = 0;
    let canyon = 0;
    if (typeof occlusionBetween === "function") {
      const occ = occlusionBetween(listenerPos, bellLatLng);
      walls = (occ.walls || 0);
      canyon = (occ.canyon || 0);
      const wallAtt = Math.pow(0.78, walls);
      vol *= (occ.volMul || 1) * wallAtt;

      // Filters
      const lp = audioCtx.createBiquadFilter();
      lp.type = "lowpass";
      lp.Q.value = 0.7;
      const cut = Math.max(700, (occ.cutoffHz || 8000) * Math.pow(0.82, walls));
      lp.frequency.value = cut;

      const hs = audioCtx.createBiquadFilter();
      hs.type = "highshelf";
      hs.frequency.value = 2600;
      const prox = clamp01(1 - (d / 420));
      hs.gain.value = -8 * (1 - prox) - 3 * walls;

      const g = audioCtx.createGain();
      g.gain.value = 0.0;

      const p = audioCtx.createStereoPanner ? audioCtx.createStereoPanner() : null;

      const src = audioCtx.createBufferSource();
      src.buffer = buf;
      src.loop = false;

      src.connect(g);
      g.connect(lp);
      lp.connect(hs);
      if (p) {
        // simple pan
        try {
          const br = bearingRad(listenerPos, bellLatLng);
          p.pan.value = Math.max(-1, Math.min(1, 1.2 * Math.sin(br)));
        } catch(e) {}
        hs.connect(p);
        p.connect(audioCtx.destination);
      } else {
        hs.connect(audioCtx.destination);
      }

      // Envelope: quick fade-in, then let the whole file play
      const now = audioCtx.currentTime;
      const peak = Math.min(1, vol);
      g.gain.setValueAtTime(0.0, now);
      g.gain.linearRampToValueAtTime(peak, now + 0.04);
      // No forced stop: play full buffer length
      src.start(now);
      return;
    }

    // No occlusion function fallback: play simple
    if (vol < 0.01) return;
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    const g = audioCtx.createGain();
    g.gain.value = vol * 0.3111; // reduced bell (-1/3 again)
    src.connect(g);
    g.connect(audioCtx.destination);
    src.start();
  } catch(e) {}
}

function initConstruction() {
  if (!window.CONSTRUCTION || !window.CONSTRUCTION.points || !window.CONSTRUCTION.points.length) return;

  const pt = window.CONSTRUCTION.points[0];
  constructionLatLng = L.latLng(pt.lat, pt.lng);

  // Marker icon (works locally)
  const icon = L.divIcon({
    className: "construction-icon",
    html: "🚧",
    iconSize: [28, 28],
    iconAnchor: [14, 14]
  });

  L.marker(constructionLatLng, { icon }).addTo(map).bindPopup("🚧 Road works (every 20s)");

  // Prepare audio context + graph lazily (on first user gesture: Start audio OR Start event)
  // We keep it silent until listener is active and within range.
  const periodMs = (window.CONSTRUCTION.periodSec || 20) * 1000;

  if (constructionTimer) clearInterval(constructionTimer);
  constructionTimer = setInterval(() => {
    if (!constructionAutoEnabled) return;
    // Only play bursts when listener is active/visible
    if (!listenerActive) return;
    if (!map.getBounds().pad(0.05).contains(userMarker.getLatLng())) return;

    // Ensure ctx
    try {
      if (!constructionCtx) {
        if (typeof audioCtx !== "undefined" && audioCtx) constructionCtx = audioCtx;
        else constructionCtx = new (window.AudioContext || window.webkitAudioContext)();
      }
      if (constructionCtx.state === "suspended") return; // will unlock via user button
    } catch(e) { return; }

    // Decode once
    if (!constructionBuffer) {
      try {
        const uri = window.CONSTRUCTION.audioUri;
        if (!uri) return;
        // reuse helpers
        decodeAudioDataCompat(constructionCtx, dataUriToArrayBuffer(uri)).then(buf => {
          constructionBuffer = buf;
        }).catch(()=>{});
        return;
      } catch(e) { return; }
    }

    // Ensure graph nodes
    if (!constructionGain) {
      constructionGain = constructionCtx.createGain();
      constructionGain.gain.value = 0.0;

      constructionLP = constructionCtx.createBiquadFilter();
      constructionLP.type = "lowpass";
      constructionLP.frequency.value = 8000;
      constructionLP.Q.value = 0.7;

      constructionPanner = constructionCtx.createStereoPanner ? constructionCtx.createStereoPanner() : null;

      constructionGain.connect(constructionLP);
      if (constructionPanner) {
        constructionLP.connect(constructionPanner);
        constructionPanner.connect(constructionCtx.destination);
      } else {
        constructionLP.connect(constructionCtx.destination);
      }
    }

    // Compute volume at trigger time (and apply buildings occlusion)
    const listenerPos = userMarker.getLatLng();
    const d = listenerPos.distanceTo(constructionLatLng);

    // Road works are very loud near: aggressive curve
    let vol = attenuation(d, 3, 160, 1.25);
    // Strong near-field boost: close should feel VERY loud
    vol = Math.min(1, Math.pow(vol, 1.05) * 0.85);

    if (typeof occlusionBetween === "function") {
      try {
                const occ = occlusionBetween(listenerPos, constructionLatLng);
        // Stronger blocking for jackhammer: walls should matter a lot
        const w = (occ.walls || 0);
        const wallAtten = Math.pow(0.35, w); // ~-4 dB per wall
        vol *= (occ.volMul || 1) * wallAtten;
        // Lower cutoff more aggressively when blocked
        const baseCut = occ.cutoffHz || 8000;
        const cut = Math.max(220, baseCut * Math.pow(0.55, w));
        constructionLP.frequency.setTargetAtTime(cut, constructionCtx.currentTime, 0.08);
} catch(e) {}
    }

    if (constructionPanner && typeof bearingRad === "function") {
      try {
        const br = bearingRad(listenerPos, constructionLatLng);
        const pan = Math.max(-1, Math.min(1, Math.sin(br)));
        constructionPanner.pan.setTargetAtTime(pan, constructionCtx.currentTime, 0.10);
      } catch(e) {}
    }

    // If too quiet, don't play
    vol = Math.max(0, Math.min(1, vol));
        try {
          if (d < 220 && vol > 0) {
            const closeFloor = 0.12;
            if (vol < closeFloor) vol = closeFloor;
          }
        } catch(e) {}


    if (vol < 0.06) return;

    // Fire a short burst
    try {
      const src = constructionCtx.createBufferSource();
      src.buffer = constructionBuffer;
      src.loop = false;
      src.connect(constructionGain);

            // attack then sustain (use most of the ~10s sample)
      const now = constructionCtx.currentTime;
      const peak = Math.min(1, vol * 1.15); // MUCH louder when close
      constructionGain.gain.cancelScheduledValues(now);
      constructionGain.gain.setValueAtTime(0.0, now);
      constructionGain.gain.linearRampToValueAtTime(peak, now + 0.04);
      // hold near peak for ~8.8s, then release
      constructionGain.gain.setValueAtTime(peak, now + 0.40);
      constructionGain.gain.setValueAtTime(peak, now + 8.80);
      constructionGain.gain.linearRampToValueAtTime(0.0, now + 9.70);

      src.start(now + 0.01);
      // stop shortly after the end of the envelope
      src.stop(now + 10.20);
    } catch(e) {}
  }, periodMs);
}

const userMarker = L.circleMarker(map.getCenter(), {
  radius: 8,
  color: "#0ea5e9",
  weight: 2,
  fillColor: "#0ea5e9",
  fillOpacity: 0.35,
}).addTo(map);
let listenerActive = false; // becomes true when the user clicks on the map to set the listener


let ambulanceState = null; // {layers, audio, timer}
let ambulanceBuffer = null;
let ambulanceActive = false;
let manifestAutoEnabled = true;
let ambulanceAutoEnabled = true;
const MANIFEST_AUTO_PERIOD_SEC = 120;
const AMBULANCE_AUTO_PERIOD_SEC = 200;
const MANIFEST_INITIAL_DELAY_SEC = 10;
const AMBULANCE_INITIAL_DELAY_SEC = 20;
let autoSequenceArmed = false;
let autoSequenceStarted = false;
let autoManifestTimeout = null;
let autoAmbulanceTimeout = null;

let manifestAutoTimer = null;
let ambulanceAutoTimer = null;
let constructionAutoEnabled = true;
let constructionCtx = null;
let constructionBuffer = null;
let constructionTimer = null;
let constructionGain = null;
let constructionDynGain = null;
let constructionHS = null;
let constructionLP = null;
let constructionPanner = null;
let constructionLatLng = null;

let eventCtx = null;
let eventBufferCache = null;


let autoInitScheduled = false;
let autoInitTimeMs = 0;
const AUTO_MANIFEST_INIT_SEC = 10;
const AUTO_AMB_INIT_SEC = 20;
const AUTO_MANIFEST_PERIOD_SEC = 120;
const AUTO_AMB_PERIOD_SEC = 200;

let _manifestAutoTimer = null;
let _ambAutoTimer = null;
let _autoArmed = false;

function _canAutoRun() {
  try {
    return !!listenerActive && !!audioCtx && audioCtx.state !== "suspended" && audioCtx.state !== "closed";
  } catch(e) { return false; }
}

function _scheduleManifest(delaySec){
  try { if (_manifestAutoTimer) clearTimeout(_manifestAutoTimer); } catch(e){}
  _manifestAutoTimer = setTimeout(() => {
    try {
      if (!manifestAutoEnabled) return;
      if (!_canAutoRun()) { _scheduleManifest(3); return; }
      if (activeEvent) { _scheduleManifest(3); return; }
      startManifestationEvent();
    } catch(e){ _scheduleManifest(5); }
  }, Math.max(0,(delaySec||0)*1000));
}

function _scheduleAmb(delaySec){
  try { if (_ambAutoTimer) clearTimeout(_ambAutoTimer); } catch(e){}
  _ambAutoTimer = setTimeout(() => {
    try {
      if (!ambulanceAutoEnabled) return;
      if (!_canAutoRun()) { _scheduleAmb(3); return; }
      if (ambulanceActive) { _scheduleAmb(3); return; }
      startAmbulanceEvent();
    } catch(e){ _scheduleAmb(5); }
  }, Math.max(0,(delaySec||0)*1000));
}



let _autoCountdownTimer = null;
function startAutoCountdown() {
  try { if (_autoCountdownTimer) clearInterval(_autoCountdownTimer); } catch(e) {}
  _autoCountdownTimer = setInterval(() => {
    try {
      if (!autoInitScheduled) return;
      const dt = (Date.now() - autoInitTimeMs) / 1000;
      const mLeft = Math.max(0, Math.round(AUTO_MANIFEST_INIT_SEC - dt));
      const aLeft = Math.max(0, Math.round(AUTO_AMB_INIT_SEC - dt));
      if (dt > 25) { clearInterval(_autoCountdownTimer); _autoCountdownTimer = null; return; }
      let msg = "Auto: ";
      if (manifestAutoEnabled) msg += "Manifestation in " + mLeft + "s  ";
      if (ambulanceAutoEnabled) msg += "Ambulance in " + aLeft + "s";
      setCtlHint(msg);
    } catch(e) {}
  }, 1000);
}

function scheduleInitialAutoRuns(force=false) {
  // Schedule the very first automatic runs once per page load (unless forced).
  try {
    if (!force && autoInitScheduled) return;
    if (!manifestAutoEnabled && !ambulanceAutoEnabled) return;
    if (!listenerActive) return;
    if (!audioCtx || audioCtx.state === "suspended" || audioCtx.state === "closed") return;

    autoInitScheduled = true;
    autoInitTimeMs = Date.now();

    // Always reschedule from "now" to avoid missing the window
    scheduleInitialAutoRuns(true);

    try { setCtlHint("Auto armed: Manifestation in 10s, Ambulance in 20s (needs listener + audio)."); } catch(e) {}
    try { startAutoCountdown(); } catch(e) {}
  } catch(e) {}
}


function _armAutoOnce(){
  if (_autoArmed) return;
  _autoArmed = true;
  const poll = setInterval(() => {
    if (!_canAutoRun()) return;
    clearInterval(poll);
    scheduleInitialAutoRuns(true);
  }, 500);
}

// ---------- Events UI (Leaflet control so it stays clickable above the map) ----------
const eventsControl = L.control({ position: "bottomleft" });
eventsControl.onAdd = function () {
  const div = L.DomUtil.create("div", "events-ctl");
  div.innerHTML = `
  <div class="events-ctl-title">Events</div>
  <div class="events-ctl-row">
    <button id="ctlManifestation" type="button">🪧 Manifestation</button>
    <button id="ctlStartEvent" type="button">Start</button>
    <button id="ctlStopEvent" type="button" disabled>Stop</button>
    <label class="events-ctl-auto"><input id="ctlManifestAuto" type="checkbox" checked /> auto (120s)</label>
  </div>
  <div class="events-ctl-row" style="margin-top:8px;">
    <button id="ctlAmbulance" type="button">🚑 Ambulance</button>
    <button id="ctlStartAmb" type="button">Start</button>
    <button id="ctlStopAmb" type="button" disabled>Stop</button>
    <label class="events-ctl-auto"><input id="ctlAmbAuto" type="checkbox" checked /> auto (200s)</label>
  </div>
  <div class="events-ctl-row" style="margin-top:8px;">
    <button id="ctlWorksTrigger" type="button">🚧 Road works (play)</button>
    <label class="events-ctl-auto"><input id="ctlWorksAuto" type="checkbox" checked /> auto every 20s</label>
  </div>
  <div class="events-ctl-row" style="margin-top:8px;">
    <button id="ctlBellPlay" type="button">🔔 Bell (play)</button>
    <label class="events-ctl-auto"><input id="ctlBellAuto" type="checkbox" checked /> auto (300s)</label>
  </div>
  <div id="ctlHint" class="events-ctl-hint">Tip: click Start audio, then click the map to place the listener.</div>
`;
  L.DomEvent.disableClickPropagation(div);
  L.DomEvent.disableScrollPropagation(div);
  try { L.DomEvent.disableClickPropagation(div); L.DomEvent.disableScrollPropagation(div); L.DomEvent.on(div,'touchstart mousedown dblclick contextmenu', L.DomEvent.stopPropagation); } catch(e) {}
  return div;
};
eventsControl.addTo(map);

function setCtlHint(t){
  const el = document.getElementById("ctlHint");
  if (el) el.textContent = t;
}
function setCtlButtons(running){
  const startBtn = document.getElementById("ctlStartEvent");
  const stopBtn  = document.getElementById("ctlStopEvent");
  if (startBtn) startBtn.disabled = !!running;
  if (stopBtn)  stopBtn.disabled  = !running;
}

function setAmbButtons(running){
  const startBtn = document.getElementById("ctlStartAmb");
  const stopBtn  = document.getElementById("ctlStopAmb");
  if (startBtn) startBtn.disabled = !!running;
  if (stopBtn)  stopBtn.disabled  = !running;
}


// ---------- Events system (bottom menu) ----------
const EVENTS = {
  manifestation: {
    id: "manifestation",
    label: "Manifestation",
    durationSec: 60,
    // Route: Roundabout near Rue Ramey x Rue Eugène Sue -> Rue Nicolet intersection
    // (You can tweak these coordinates if needed.)
    route: [
      [48.89173596, 2.34436033],
      [48.89172098, 2.34442996],
      [48.89169892, 2.34450687],
      [48.89168120, 2.34459041],
      [48.89167704, 2.34460719],
      [48.89166901, 2.34471052],
      [48.89164799, 2.34474977],
      [48.89123036, 2.34503457],
      [48.89103698, 2.34515769],
      [48.89089656, 2.34525675],
      [48.89081949, 2.34530845],
      [48.89030948, 2.34565369],
      [48.89000666, 2.34586916],
      [48.88978784, 2.34599844],
      [48.88960898, 2.34611156],
      [48.88912482, 2.34638035],
      [48.88891762, 2.34650694]
    ],
    color: "#7c3aed"
  }
};

const AMBULANCE_EVENT = {
  id: "ambulance",
  label: "Ambulance",
  color: "#ef4444",
  durationSec: (window.AMBULANCE && window.AMBULANCE.durationSec) ? window.AMBULANCE.durationSec : 60,
  startDelaySec: (window.AMBULANCE && window.AMBULANCE.startDelaySec) ? window.AMBULANCE.startDelaySec : 10
};

// --- Manifestation audio behaviour (tweakable) ---
const MANIF_NEAR_M = 30;       // ~max loudness within this distance
const MANIF_FAR_M  = 320;      // silent beyond this distance
const MANIF_EXP    = 1.15;     // distance falloff curve
const MANIF_GAIN   = 2.10;     // overall gain multiplier (clamped to 1)     // overall gain multiplier (clamped to 1)     // overall gain multiplier (clamped to 1)
const MANIF_START_THRESHOLD = 0.006; // easier start // easier to start // below this, do not play at all
const MANIF_STOP_HOLD_MS = 600;     // how long to stay below threshold before stopping

let activeEvent = null;
  try { if (reason==='natural' && manifestAutoEnabled) _scheduleManifest(AUTO_MANIFEST_PERIOD_SEC); } catch(e) {}
 // {key, t0, audioNodes, mapLayers}
let eventAnimTimer = null;

function setEventButtonActive(key, isActive) {
  // legacy hook (unused in the current UI)
}

function distBetween(a, b) { return a.distanceTo(b); }

function routeToLatLngs(routeArr) { return routeArr.map(p => L.latLng(p[0], p[1])); }

function buildRouteMeta(routeLatLngs) {
  const segLens = [];
  let total = 0;
  for (let i = 0; i < routeLatLngs.length - 1; i++) {
    const d = routeLatLngs[i].distanceTo(routeLatLngs[i + 1]);
    segLens.push(d);
    total += d;
  }
  return { segLens, total };
}

function routeProgressPoint(routeLatLngs, meta, t01) {
  const segLens = meta.segLens;
  const total = meta.total || 1;
  const target = total * clamp01(t01);
  let acc = 0;
  for (let i = 0; i < segLens.length; i++) {
    const seg = segLens[i] || 1;
    if (acc + seg >= target) {
      const local = (target - acc) / seg;
      const a = routeLatLngs[i], b = routeLatLngs[i + 1];
      return L.latLng(
        a.lat + (b.lat - a.lat) * local,
        a.lng + (b.lng - a.lng) * local
      );
    }
    acc += seg;
  }
  return routeLatLngs[routeLatLngs.length - 1];
}

function routeProgressLatLngs(routeLatLngs, meta, t01) {
  const segLens = meta.segLens;
  const total = meta.total || 1;
  const target = total * clamp01(t01);
  let acc = 0;
  const out = [routeLatLngs[0]];
  for (let i = 0; i < segLens.length; i++) {
    const seg = segLens[i] || 1;
    if (acc + seg >= target) {
      const local = (target - acc) / seg;
      const a = routeLatLngs[i], b = routeLatLngs[i + 1];
      out.push(L.latLng(
        a.lat + (b.lat - a.lat) * local,
        a.lng + (b.lng - a.lng) * local
      ));
      return out;
    }
    out.push(routeLatLngs[i + 1]);
    acc += seg;
  }
  return out;
}

async function ensureAudioStarted() {
  // Use the existing startAudio button logic if audio isn't started
  if (!audioCtx) {
    await startAudio();
  } else {
    try { if (audioCtx.state === "suspended") await audioCtx.resume();
  try { preloadAllEventAudio(); } catch(e) {} } catch(e){}
  }
}

async function startManifestationEvent() {
  ensureEventPanes();

  // Stop any existing event first
  stopActiveEvent('natural');

  const ev = EVENTS.manifestation;
  if (!ev || !ev.route || ev.route.length < 2) {
    setStatus("Manifestation route missing/too short.");
    return;
  }

  // --- Prepare AudioContext + buffer (unlocked by this click) ---
  try {
    if (!eventCtx) {
      // Reuse the main AudioContext if available (more reliable on mobile)
      if (typeof audioCtx !== "undefined" && audioCtx) eventCtx = audioCtx;
      else eventCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (eventCtx.state === "suspended") await eventCtx.resume();

    if (!eventBufferCache) {
      const uri = window.MANIFESTATION_AUDIO_URI;
      if (!uri) throw new Error("MANIFESTATION_AUDIO_URI missing");
      const buf = await decodeAudioDataCompat(eventCtx, dataUriToArrayBuffer(uri));
      eventBufferCache = buf;
    }
  } catch (e) {
    setStatus("Audio init failed:\n" + e + "\n(Movement will still run.)");
  }

  // --- Build event audio graph (source is created ONLY when listener is close enough) ---
  let audioNodes = null;
  if (eventCtx && eventBufferCache) {
    const gain = eventCtx.createGain();
    gain.gain.value = 0.0;

    const lp = eventCtx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 8000;
    lp.Q.value = 0.7;

    const panner = eventCtx.createStereoPanner ? eventCtx.createStereoPanner() : null;

    // reflections (simple)
    const reflDelay = eventCtx.createDelay(0.35);
    reflDelay.delayTime.value = 0.06;
    const reflLP = eventCtx.createBiquadFilter();
    reflLP.type = "lowpass";
    reflLP.frequency.value = 1800;
    reflLP.Q.value = 0.7;
    const reflGain = eventCtx.createGain();
    reflGain.gain.value = 0.0;

    const manifOutputGain = eventCtx.createGain();
    manifOutputGain.gain.value = 4.0; // louder crowd bed // louder near listener // clearer crowd near listener // make it feel like a real crowd when close
    gain.connect(lp);
    if (panner) {
      lp.connect(panner);
      panner.connect(manifOutputGain);
      manifOutputGain.connect(eventCtx.destination);
    } else {
      lp.connect(manifOutputGain);
      manifOutputGain.connect(eventCtx.destination);
    }

    // reflection path taps post-gain (so it respects distance)
    gain.connect(reflDelay);
    reflDelay.connect(reflLP);
    reflLP.connect(reflGain);
    reflGain.connect(lp);

    audioNodes = {
      // dynamic source:
      src: null,
      playing: false,
      lastAudibleMs: 0,
      gain, lp, panner,
      reflDelay, reflLP, reflGain
    };
  }

  // --- Map layers / movement ---
  const routeLatLngs = routeToLatLngs(ev.route);
  const routeMeta = buildRouteMeta(routeLatLngs);

  const paneLine = map.getPane("eventsPane") ? "eventsPane" : undefined;
  const paneMk   = map.getPane("eventsMarkerPane") ? "eventsMarkerPane" : undefined;

  const baseLine = L.polyline(routeLatLngs, { pane: paneLine, color: ev.color, weight: 6, opacity: 0.55 }).addTo(map);
  const progLine = L.polyline([routeLatLngs[0]], { pane: paneLine, color: ev.color, weight: 7, opacity: 0.95 }).addTo(map);

  const manifIcon = L.divIcon({ className: 'emoji-icon', html: '🪧', iconSize:[28,28], iconAnchor:[14,14] });
  const headMarker = L.marker(routeLatLngs[0], { icon: manifIcon, pane: paneMk, interactive: false }).addTo(map);

  const headPulse = L.circleMarker(routeLatLngs[0], {
    pane: paneMk,
    radius: 16,
    color: ev.color,
    weight: 2,
    fillColor: ev.color,
    fillOpacity: 0.12,
    interactive: false
  }).addTo(map);

  
  activeEvent = {
    key: "manifestation",
    t0: Date.now(),
    durationMs: ev.durationSec * 1000,
    routeLatLngs,
    routeMeta,
    audio: audioNodes,
    layers: { baseLine, progLine, headMarker, headPulse },
    _ticks: 0
  };

  if (eventAnimTimer) { try { clearInterval(eventAnimTimer); } catch(e) {} }
  eventAnimTimer = setInterval(() => {
    if (!activeEvent) return;
    activeEvent._ticks++;

    const nowMs = Date.now();
    const t = nowMs - activeEvent.t0;
    const t01 = clamp01(t / activeEvent.durationMs);

    const srcPos = routeProgressPoint(activeEvent.routeLatLngs, activeEvent.routeMeta, t01);

    const partial = routeProgressLatLngs(activeEvent.routeLatLngs, activeEvent.routeMeta, t01);
    activeEvent.layers.progLine.setLatLngs(partial);
    activeEvent.layers.headMarker.setLatLng(srcPos);
    activeEvent.layers.headPulse.setLatLng(srcPos);

    // Make movement obvious: pulse + follow camera
    const baseR = 11 + 4 * Math.sin((t/1000) * Math.PI * 2);
    // headMarker is an icon marker; pulse circle shows motion

    try { activeEvent.layers.headPulse.setRadius(baseR + 6); } catch(e) {}
    // --- Audio follows moving head, BUT only becomes audible near the listener ---
    if (activeEvent.audio && eventCtx && eventBufferCache) {
      const listenerPos = userMarker.getLatLng();

      // If the listener (blue marker) is not set/visible, keep the manifestation silent (like the concert)
      if (!listenerActive || !map.getBounds().pad(0.05).contains(userMarker.getLatLng())) {
        // fade out & stop if needed
        activeEvent.audio.gain.gain.setTargetAtTime(0.0, eventCtx.currentTime, 0.10);
        if (activeEvent.audio.playing && (nowMs - activeEvent.audio.lastAudibleMs) > MANIF_STOP_HOLD_MS) {
          try { activeEvent.audio.src.stop(0); } catch(e) {}
          try { activeEvent.audio.src.disconnect(); } catch(e) {}
          activeEvent.audio.src = null;
          activeEvent.audio.playing = false;
        }
        return;
      }

      const d = listenerPos.distanceTo(srcPos);

      // Base distance envelope (more perceptible)
      let vol = manifestationGainFromDistanceMeters(d);
      // Keep a 'volBase' for reflection gating (0..1)
      let volBase = clamp01(vol);

      // Buildings interaction (occlusion + muffling + reflections)
      if (typeof occlusionBetween === "function") {
        try {
          const occ = occlusionBetween(listenerPos, srcPos);
          vol *= (occ.volMul || 1) * Math.pow(0.42, (occ.walls || 0));
          volBase = clamp01(volBase * occ.volMul);
          // Open space boost: if no walls are crossed, make the near-field rise more obvious
          if ((occ.walls || 0) === 0) { vol = Math.min(1, vol * 1.25); volBase = clamp01(volBase * 1.15); }
          const cutoff = occ.cutoffHz || 8000;
          activeEvent.audio.lp.frequency.setTargetAtTime(cutoff, eventCtx.currentTime, 0.10);

          // reflections are stronger in "canyons" but gated by distance
          const refl = (occ.refl || 0) * volBase;
          activeEvent.audio.reflGain.gain.setTargetAtTime(refl, eventCtx.currentTime, 0.15);
          activeEvent.audio.reflDelay.delayTime.setTargetAtTime(0.04 + 0.06 * (occ.canyon || 0), eventCtx.currentTime, 0.15);
          activeEvent.audio.reflLP.frequency.setTargetAtTime(2600 - 1000 * (occ.canyon || 0) - 350 * Math.min(occ.walls || 0, 4), eventCtx.currentTime, 0.15);
        } catch(e) {}
      }

      // Start/stop policy: do NOT play if below threshold
      if (vol >= MANIF_START_THRESHOLD) {
        activeEvent.audio.lastAudibleMs = nowMs;

        if (!activeEvent.audio.playing) {
          // create a fresh source
          const src = eventCtx.createBufferSource();
          src.buffer = eventBufferCache;
          src.loop = true;
          src.connect(activeEvent.audio.gain);
          src.start(eventCtx.currentTime + 0.02);
          activeEvent.audio.src = src;
          activeEvent.audio.playing = true;
          activeEvent.audio.lastAudibleMs = nowMs;
        }

        activeEvent.vol = Math.max(0, Math.min(1, vol));
        try {
          if (d < 220 && vol > 0) {
            const closeFloor = 0.12;
            if (vol < closeFloor) vol = closeFloor;
          }
        } catch(e) {}

        if (vol < 0.005) vol = 0;
        try { activeEvent.audio.gain.gain.setTargetAtTime(vol, eventCtx.currentTime, 0.06); } catch(e) {}
      } else {
        // fade out
        activeEvent.audio.gain.gain.setTargetAtTime(0.0, eventCtx.currentTime, 0.10);

        // if we've been quiet for a bit, stop the source entirely
        if (activeEvent.audio.playing && (nowMs - activeEvent.audio.lastAudibleMs) > MANIF_STOP_HOLD_MS) {
          try { activeEvent.audio.src.stop(0); } catch(e) {}
          try { activeEvent.audio.src.disconnect(); } catch(e) {}
          activeEvent.audio.src = null;
          activeEvent.audio.playing = false;
        }
      }

      // panning based on bearing
      if (activeEvent.audio.panner && typeof bearingRad === "function") {
        try {
          const br = bearingRad(listenerPos, srcPos);
          const pan = Math.max(-1, Math.min(1, Math.sin(br)));
          activeEvent.audio.panner.pan.setTargetAtTime(pan, eventCtx.currentTime, 0.10);
        } catch(e) {}
      }

      // UI debug (distance+vol) to help you calibrate
      const hint = document.getElementById("ctlHint");
      if (hint && activeEvent._ticks % 10 === 0) {
        const pct = (t01*100).toFixed(0);
        hint.textContent = `Manifestation… ${pct}% · d=${Math.round(d)}m · vol=${vol.toFixed(2)}`;
      }
    } else {
      // no audio available
      const hint = document.getElementById("ctlHint");
      if (hint && activeEvent._ticks % 10 === 0) hint.textContent = "Manifestation moving… (audio unavailable)";
    }

    if (t01 >= 1) stopActiveEvent();
  }, 50);

  try { setCtlButtons(true); } catch(e) {}
  try { setCtlHint("Manifestation moving… (60s). Walk closer to hear it."); } catch(e) {}
  
}

async function startAmbulanceEvent() {
  ensureEventPanes();
  stopAmbulanceEvent();

  if (!listenerActive || !map.getBounds().pad(0.05).contains(userMarker.getLatLng())) {
    setStatus("Listener not active/visible: click the map to place the blue marker.");
    return;
  }

  const amb = window.AMBULANCE;
  if (!amb || !amb.route || amb.route.length < 2) {
    setStatus("Ambulance route missing/too short.");
    return;
  }

  // Audio init (unlocked by click)
  try {
    if (!eventCtx) {
      if (typeof audioCtx !== "undefined" && audioCtx) eventCtx = audioCtx;
      else eventCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (eventCtx.state === "suspended") await eventCtx.resume();

    if (!ambulanceBuffer) {
      const uri = amb.audioUri;
      if (!uri) throw new Error("Ambulance audioUri missing");
      const buf = await decodeAudioDataCompat(eventCtx, dataUriToArrayBuffer(uri));
      ambulanceBuffer = buf;
    }
  } catch (e) {
    setStatus("Ambulance audio init failed:\n" + e);
  }

  // Build audio graph (source created immediately but starts after delay)
  let audio = null;
  if (eventCtx && ambulanceBuffer) {
    const gain = eventCtx.createGain();
    gain.gain.value = 0.0;

    const lp = eventCtx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 8000;
    lp.Q.value = 0.7;

    const panner = eventCtx.createStereoPanner ? eventCtx.createStereoPanner() : null;

    gain.connect(lp);
    if (panner) { lp.connect(panner); panner.connect(eventCtx.destination); }
    else lp.connect(eventCtx.destination);

    const src = eventCtx.createBufferSource();
    src.buffer = ambulanceBuffer;
    src.loop = true;
    src.connect(gain);

    const startDelay = (amb.startDelaySec || 10);
    src.start(eventCtx.currentTime + startDelay);

    audio = { src, gain, lp, panner, startedAt: eventCtx.currentTime + startDelay };
  }

  const routeLatLngs = amb.route.map(p => L.latLng(p[0], p[1]));
  const meta = buildRouteMeta(routeLatLngs);

  const paneLine = map.getPane("eventsPane") ? "eventsPane" : undefined;
  const paneMk   = map.getPane("eventsMarkerPane") ? "eventsMarkerPane" : undefined;

  const baseLine = L.polyline(routeLatLngs, { pane: paneLine, color: AMBULANCE_EVENT.color, weight: 5, opacity: 0.45 }).addTo(map);
  const progLine = L.polyline([routeLatLngs[0]], { pane: paneLine, color: AMBULANCE_EVENT.color, weight: 6, opacity: 0.95 }).addTo(map);

  const ambIcon = L.divIcon({ className: 'emoji-icon', html: '🚑', iconSize:[28,28], iconAnchor:[14,14] });
  const headMarker = L.marker(routeLatLngs[0], { icon: ambIcon, interactive:false }).addTo(map);
  const headPulse = L.circleMarker(routeLatLngs[0], { pane: paneMk, radius: 14, color: AMBULANCE_EVENT.color, weight:2, fillColor: AMBULANCE_EVENT.color, fillOpacity: 0.10, interactive:false }).addTo(map);

  ambulanceActive = true;
  setAmbButtons(true);

  const t0 = Date.now();
  const durationMs = (AMBULANCE_EVENT.durationSec || 60) * 1000;

  if (ambulanceState && ambulanceState.timer) clearInterval(ambulanceState.timer);
  const ambTimer = setInterval(() => {
    if (!ambulanceActive) return;

    const t = Date.now() - t0;
    const t01 = clamp01(t / durationMs);

    const pos = routeProgressPoint(routeLatLngs, meta, t01);
    const partial = routeProgressLatLngs(routeLatLngs, meta, t01);
    progLine.setLatLngs(partial);
    headMarker.setLatLng(pos);
    headPulse.setLatLng(pos);

    // pulse
    const baseR = 14 + 4 * Math.sin((t/1000) * Math.PI * 2);
    try { headPulse.setRadius(baseR); } catch(e){}

    // audio follows ambulance after it has started
    if (audio && eventCtx) {
      const now = eventCtx.currentTime;
      if (now >= (audio.startedAt || 0)) {
        const listenerPos = userMarker.getLatLng();
        const d = listenerPos.distanceTo(pos);

        // Siren should be very loud nearby
        let vol = attenuation(d, 6, 700, 1.00);
        vol = Math.min(1, Math.pow(vol, 0.40) * 3.0);

        // buildings occlusion
        if (typeof occlusionBetween === "function") {
          try {
            const occ = occlusionBetween(listenerPos, pos);
            const w = (occ.walls || 0);
            const wallAtten = Math.pow(0.60, w);
            vol *= (occ.volMul || 1) * wallAtten;
            const cut = Math.max(500, (occ.cutoffHz || 8000) * Math.pow(0.72, w));
            audio.lp.frequency.setTargetAtTime(cut, eventCtx.currentTime, 0.08);
          } catch(e){}
        }

        // require listener visible
        if (!listenerActive || !map.getBounds().pad(0.05).contains(userMarker.getLatLng())) vol = 0;

        vol = Math.max(0, Math.min(1, vol));
        try {
          if (d < 220 && vol > 0) {
            const closeFloor = 0.12;
            if (vol < closeFloor) vol = closeFloor;
          }
        } catch(e) {}

        if (vol < 0.005) vol = 0;
        try { audio.gain.gain.setTargetAtTime(vol, eventCtx.currentTime, 0.06); } catch(e) {}

        if (audio.panner && typeof bearingRad === "function") {
          try {
            const br = bearingRad(listenerPos, pos);
            const pan = Math.max(-1, Math.min(1, Math.sin(br)));
            audio.panner.pan.setTargetAtTime(pan, eventCtx.currentTime, 0.10);
          } catch(e){}
        }
      }
    }

    const hint = document.getElementById("ctlHint");
    if (hint && (t % 500) < 60) {
      hint.textContent = `Ambulance… ${(t01*100).toFixed(0)}% (siren starts +${(window.AMBULANCE.startDelaySec||10)}s)`;
    }

    if (t01 >= 1) { stopAmbulanceEvent(); try { if (ambulanceAutoEnabled) _scheduleAmb(AUTO_AMB_PERIOD_SEC); } catch(e) {} }
  }, 50);

  ambulanceState = {
    timer: ambTimer,
    layers: { baseLine, progLine, headMarker, headPulse },
    audio
  };
}


function stopAmbulanceEvent() {
  ambulanceActive = false;
  setAmbButtons(false);

  // stop timer
  try { if (ambulanceState && ambulanceState.timer) clearInterval(ambulanceState.timer); } catch(e) {}
  if (ambulanceState) ambulanceState.timer = null;

  // stop audio
  try {
    const audio = ambulanceState && ambulanceState.audio;
    if (audio && eventCtx) {
      try { audio.gain.gain.setTargetAtTime(0.0, eventCtx.currentTime, 0.05); } catch(e) {}
      if (audio.src) { try { audio.src.stop(0); } catch(e){} try { audio.src.disconnect(); } catch(e){} }
    }
  } catch(e){}

  // remove layers
  try {
    const Ls = ambulanceState && ambulanceState.layers;
    if (Ls) {
      for (const k of ["baseLine","progLine","headMarker","headPulse"]) {
        try { Ls[k] && Ls[k].remove(); } catch(e){}
      }
    }
  } catch(e){}

  ambulanceState = null;
}



function stopActiveEvent(reason='manual') {
  if (!activeEvent) return;

  if (eventAnimTimer) { try { clearInterval(eventAnimTimer); } catch(e) {} }
  eventAnimTimer = null;

  // stop event audio
  try {
    if (activeEvent.audio && activeEvent.audio.playing && activeEvent.audio.src) {
      try { activeEvent.audio.gain.gain.setTargetAtTime(0.0, eventCtx.currentTime, 0.05); } catch(e) {}
      try { activeEvent.audio.src.stop(0); } catch(e) {}
      try { activeEvent.audio.src.disconnect(); } catch(e) {}
    }
  } catch(e) {}

  if (activeEvent.layers) {
    for (const k of ["baseLine","progLine","headMarker","headPulse"]) {
      try { activeEvent.layers[k].remove(); } catch(e){}
    }
  }

  activeEvent = null;

  try { setCtlButtons(false); } catch(e) {}
  try { setCtlHint("Event stopped. Select Manifestation, then Start."); } catch(e) {}
  try { setStatus("Event stopped."); } catch(e) {}
}



function armAutoSequence() {
  // Arm once; starts when BOTH audio and listener are ready
  if (autoSequenceArmed) return;
  autoSequenceArmed = true;

  const checkReadyAndStart = () => {
    try {
      const audioReady = !!audioCtx && audioCtx.state !== "closed";
      const listenerReady = !!listenerActive && map.getBounds().pad(0.05).contains(userMarker.getLatLng());
      if (!audioReady || !listenerReady) return false;

      if (autoSequenceStarted) return true;
      autoSequenceStarted = true;

      // initial delayed starts
      try { if (autoManifestTimeout) clearTimeout(autoManifestTimeout); } catch(e) {}
      try { if (autoAmbulanceTimeout) clearTimeout(autoAmbulanceTimeout); } catch(e) {}

      autoManifestTimeout = setTimeout(() => {
        try { if (manifestAutoEnabled && !activeEvent) startManifestationEvent(); } catch(e) {}
      }, MANIFEST_INITIAL_DELAY_SEC * 1000);

      autoAmbulanceTimeout = setTimeout(() => {
        try { if (ambulanceAutoEnabled && !ambulanceActive) startAmbulanceEvent(); } catch(e) {}
      }, AMBULANCE_INITIAL_DELAY_SEC * 1000);

      // then periodic timers
      try { refreshAutoTimers(); } catch(e) {}
      return true;
    } catch(e) { return false; }
  };

  // poll until ready (cheap)
  const poll = setInterval(() => {
    if (checkReadyAndStart()) clearInterval(poll);
  }, 500);
}

function refreshAutoTimers() {
  // Clear existing
  try { if (manifestAutoTimer) clearInterval(manifestAutoTimer); } catch(e) {}
  try { if (ambulanceAutoTimer) clearInterval(ambulanceAutoTimer); } catch(e) {}
  manifestAutoTimer = null;
  ambulanceAutoTimer = null;

  if (manifestAutoEnabled) {
    manifestAutoTimer = setInterval(() => {
      try {
        if (!listenerActive) return;
        if (!map.getBounds().pad(0.05).contains(userMarker.getLatLng())) return;
        // start if not already running
        if (!activeEvent) startManifestationEvent();
      } catch(e) {}
    }, MANIFEST_AUTO_PERIOD_SEC * 1000);
  }

  if (ambulanceAutoEnabled) {
    ambulanceAutoTimer = setInterval(() => {
      try {
        if (!listenerActive) return;
        if (!map.getBounds().pad(0.05).contains(userMarker.getLatLng())) return;
        if (!ambulanceActive) startAmbulanceEvent();
      } catch(e) {}
    }, AMBULANCE_AUTO_PERIOD_SEC * 1000);
  }
}

function tryAutoStartEvents() {
  // Immediate attempt (and timers handle repeats)
  try {
    if (!listenerActive) return;
    if (!map.getBounds().pad(0.05).contains(userMarker.getLatLng())) return;

    if (manifestAutoEnabled && !activeEvent) startManifestationEvent();
    if (ambulanceAutoEnabled && !ambulanceActive) startAmbulanceEvent();
  } catch(e) {}

  try { refreshAutoTimers(); } catch(e) {}
}

function wireEventsMenu() {
  const btnSel  = document.getElementById("ctlManifestation");
  const btnStart= document.getElementById("ctlStartEvent");
  const btnStop = document.getElementById("ctlStopEvent");
  const chkMan  = document.getElementById("ctlManifestAuto");

  const btnAmbSel = document.getElementById("ctlAmbulance");
  const btnAmbStart = document.getElementById("ctlStartAmb");
  const btnAmbStop  = document.getElementById("ctlStopAmb");
  const chkAmb = document.getElementById("ctlAmbAuto");

  const btnWorks = document.getElementById("ctlWorksTrigger");
  const chkWorks = document.getElementById("ctlWorksAuto");

  if (chkMan) chkMan.checked = !!manifestAutoEnabled;
  if (chkAmb) chkAmb.checked = !!ambulanceAutoEnabled;

  if (btnSel) btnSel.addEventListener("click", () => setCtlHint("Manifestation selected. Click Start."));
  if (btnStart) btnStart.addEventListener("click", async () => { try { await startManifestationEvent(); } catch(e){ setStatus("Manifestation failed: " + e); } });
  if (btnStop) btnStop.addEventListener("click", () => stopActiveEvent("manual"));

  if (btnAmbSel) btnAmbSel.addEventListener("click", () => setCtlHint("Ambulance selected. Click Start."));
  if (btnAmbStart) btnAmbStart.addEventListener("click", async () => { try { await startAmbulanceEvent(); } catch(e){ setStatus("Ambulance failed: " + e); } });
  if (btnAmbStop) btnAmbStop.addEventListener("click", () => { try { stopAmbulanceEvent(); } catch(e){} });

  if (btnWorks) btnWorks.addEventListener("click", () => { try { triggerConstructionBurst(); } catch(e){} });
  if (chkWorks) chkWorks.addEventListener("change", () => { constructionAutoEnabled = !!chkWorks.checked; });

  if (chkMan) chkMan.addEventListener("change", () => {
    manifestAutoEnabled = !!chkMan.checked;
    if (manifestAutoEnabled) _scheduleManifest(AUTO_MANIFEST_INIT_SEC);
    else { try { if (_manifestAutoTimer) clearTimeout(_manifestAutoTimer); } catch(e){} }
  });
  if (chkAmb) chkAmb.addEventListener("change", () => {
    ambulanceAutoEnabled = !!chkAmb.checked;
    if (ambulanceAutoEnabled) _scheduleAmb(AUTO_AMB_INIT_SEC);
    else { try { if (_ambAutoTimer) clearTimeout(_ambAutoTimer); } catch(e){} }
  });

  const btnBell = document.getElementById("ctlBellPlay");
  const chkBell = document.getElementById("ctlBellAuto");
  if (chkBell) chkBell.checked = !!bellAutoEnabled;
  if (chkBell) chkBell.addEventListener("change", () => { bellAutoEnabled = !!chkBell.checked; });
  if (btnBell) btnBell.addEventListener("click", () => { triggerBellOnce(); });

}


// ---------- Audio engine ----------
let audioCtx = null;

async function startAudio() {
  // If already started, just resume
  if (audioCtx) {
    try { if (audioCtx.state === "suspended") await audioCtx.resume();
  try { preloadAllEventAudio(); } catch(e) {} } catch(e) {}
    const startBtn = document.getElementById("startAudio");
    const stopBtn = document.getElementById("stopAudio");
    if (startBtn) startBtn.disabled = true;
    if (stopBtn) stopBtn.disabled = false;
    return;
  }
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === "suspended") await audioCtx.resume();
  try { preloadAllEventAudio(); } catch(e) {}

  // UI state
  const startBtn = document.getElementById("startAudio");
  const stopBtn = document.getElementById("stopAudio");
  if (startBtn) startBtn.disabled = true;
  if (stopBtn) stopBtn.disabled = false;

  // iOS unlock
  try {
    const unlockBuf = audioCtx.createBuffer(1, 1, 22050);
    const unlockSrc = audioCtx.createBufferSource();
    unlockSrc.buffer = unlockBuf;
    unlockSrc.connect(audioCtx.destination);
    unlockSrc.start(0);
  } catch(e) {}

  const gain = audioCtx.createGain();
  gain.gain.value = 0;

  // Master low-pass for occlusion (muffling)
  const masterLP = audioCtx.createBiquadFilter();
  const masterHS = audioCtx.createBiquadFilter();
  masterHS.type = 'highshelf';
  masterHS.frequency.value = 2600;
  masterHS.gain.value = 0;
  masterLP.type = "lowpass";
  masterLP.frequency.value = 8000;
  masterLP.Q.value = 0.6;

  gain.connect(masterLP);
  // Optional stereo panning (direction)
  const panner = audioCtx.createStereoPanner ? audioCtx.createStereoPanner() : null;
  const concertOutputGain = audioCtx.createGain();
  concertOutputGain.gain.value = 1.1; // balanced // overall loudness boost // overall loudness boost
  masterLP.connect(masterHS);
  if (panner) {
    masterHS.connect(panner);
    panner.connect(concertOutputGain);
    concertOutputGain.connect(audioCtx.destination);
  } else {
    masterHS.connect(concertOutputGain);
    concertOutputGain.connect(audioCtx.destination);
  }

  // Reflection path (urban canyon): short delay + low-pass + gain mixed into masterLP
  const reflDelay = audioCtx.createDelay(0.35);
  reflDelay.delayTime.value = 0.06;
  const reflLP = audioCtx.createBiquadFilter();
  reflLP.type = "lowpass";
  reflLP.frequency.value = 1600;
  reflLP.Q.value = 0.7;
  const reflGain = audioCtx.createGain();
  reflGain.gain.value = 0.0;
  reflDelay.connect(reflLP);
  reflLP.connect(reflGain);
  reflGain.connect(masterLP);

  // multiband filters
  const lowF  = audioCtx.createBiquadFilter(); lowF.type="lowpass";  lowF.frequency.value=400;  lowF.Q.value=0.7;
  const midF  = audioCtx.createBiquadFilter(); midF.type="bandpass"; midF.frequency.value=1400; midF.Q.value=0.9;
  const highF = audioCtx.createBiquadFilter(); highF.type="highpass";highF.frequency.value=3500; highF.Q.value=0.7;

  const lowG  = audioCtx.createGain(); lowG.gain.value=1.0;
  const midG  = audioCtx.createGain(); midG.gain.value=0.0;
  const highG = audioCtx.createGain(); highG.gain.value=0.0;

  lowF.connect(lowG);  lowG.connect(gain);
  midF.connect(midG);  midG.connect(gain);
  highF.connect(highG);highG.connect(gain);

  const buf = await decodeAudioDataSafari(audioCtx, dataUriToArrayBuffer(src.audioUri));
  const node = audioCtx.createBufferSource();
  node.buffer = buf;
  node.loop = true;

  node.connect(lowF);
  node.connect(midF);
  node.connect(highF);
  node.connect(reflDelay);
  node.start(audioCtx.currentTime + 0.05);

  // keep reference so we can stop it
  src._node = node;

  // store on src object for updates
  src._gain = gain;
  src._masterLP = masterLP;
  src._panner = panner;
  src._reflDelay = reflDelay;
  src._reflLP = reflLP;
  src._reflGain = reflGain;
  src._lowG = lowG; src._midG = midG; src._highG = highG;

  setStatus("Audio started. Click/tap map to simulate your position.");
  try { armAutoSequence(); } catch(e) {}
}


function bearingRad(from, to) {
  const φ1 = from.lat * Math.PI/180;
  const φ2 = to.lat * Math.PI/180;
  const Δλ = (to.lng - from.lng) * Math.PI/180;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1)*Math.sin(φ2) - Math.sin(φ1)*Math.cos(φ2)*Math.cos(Δλ);
  return Math.atan2(y, x);
}

function updateForUserPos(latlng) {
  if (!src) return;

  userMarker.setLatLng(latlng);

  const d = latlng.distanceTo(sourceLatLng);
  let vol = (d > src.maxD) ? 0 : attenuation(d, src.minD, src.maxD, src.exponent);
  // Louder in the square: make the concert feel like a real concert when you're close
  vol = Math.min(1, vol * 1.35);
  const occ = occlusionBetween(latlng, sourceLatLng);
  vol *= (occ.volMul || 1) * Math.pow(0.42, (occ.walls || 0));

  // circle feedback
  circle.setStyle({
    opacity: 0.35 + vol * 0.55,
    fillOpacity: 0.05 + vol * 0.25
  });

  if (audioCtx && src._gain) {
    // volume
    const now = audioCtx.currentTime;
    src._gain.gain.cancelScheduledValues(now);
    src._gain.gain.setTargetAtTime(vol, now, 0.12);

    // Occlusion: muffling + reflections
    if (src._masterLP) {
      smoothParam(src._masterLP.frequency, occ.cutoffHz, 0.22);
    }
    if (src._reflGain) {
      // Gate reflections by base volume so the concert isn't audible outside the radius
      smoothParam(src._reflGain.gain, occ.refl * (vol > 0.001 ? vol : 0), 0.25);
      smoothParam(src._reflDelay.delayTime, 0.05 + occ.walls * 0.015, 0.25);
      smoothParam(src._reflLP.frequency, 2000 * Math.pow(0.8, occ.walls), 0.25);
    }

    // direction (stereo pan)
    if (src._panner) {
      const br = bearingRad(latlng, sourceLatLng);
      const pan = Math.max(-1, Math.min(1, Math.sin(br)));
      smoothParam(src._panner.pan, pan, 0.20);
    }

    // multiband crossfade
    const p = proximityFromDistance(d, src.minD, src.maxD);
    const g = bandGainsFromProximity(p);
    smoothParam(src._lowG.gain,  g.low,  0.18);
    smoothParam(src._midG.gain,  g.mid,  0.18);
    smoothParam(src._highG.gain, g.high, 0.18);
  }

  setStatus(`Ready.\nConcert distance: ${d.toFixed(0)} m\nVolume: ${vol.toFixed(2)}\nWalls crossed: ${occ.walls} · canyon: ${occ.canyon.toFixed(2)}\nTip: click Start audio, then click the map.`);
}


async function stopAudio() {
  try { stopActiveEvent(); } catch(e) {}

  try {
    const stopBtn = document.getElementById("stopAudio");
    const startBtn = document.getElementById("startAudio");

    // Stop the playing buffer source if present
    if (src && src._node) {
      try { src._node.stop(0); } catch(e) {}
      try { src._node.disconnect(); } catch(e) {}
      src._node = null;
    }

    // Close AudioContext (releases iOS/Safari audio resources)
    if (audioCtx) {
      try { await audioCtx.close(); } catch(e) {}
      audioCtx = null;
    }

    if (startBtn) startBtn.disabled = false;
    if (stopBtn) stopBtn.disabled = true;

    setStatus("Audio stopped. Click Start audio to play again.");
  } catch (e) {
    setStatus("Stop audio failed:\n" + e);
  }
}

document.getElementById("startAudio").addEventListener("click", () => {
  startAudio().catch(e => setStatus("Start audio failed:\n" + e));
});

document.getElementById("stopAudio").addEventListener("click", () => {
  stopAudio();
});


map.on("click", (e) => {
  const pt = e.latlng;
  listenerActive = true;
  try { _armAutoOnce(); } catch(e) {}
  try { scheduleInitialAutoRuns(false); } catch(e) {}
  try { scheduleInitialAutoRuns(true); } catch(e) {}
  try { armAutoSequence(); } catch(e) {}
  try { tryAutoStartEvents(); } catch(e) {}
  if (isPointInsideAnyBuilding(pt)) {
    setStatus("⛔ Non puoi posizionare l’ascoltatore dentro un palazzo.\nClicca su strada/spazio aperto.");
    return;
  }
  updateForUserPos(pt, "SIM");
});
// boot
initBuildingsLayer();
updateForUserPos(map.getCenter());
wireEventsMenu();
renderInstructions();
try { refreshAutoTimers(); } catch(e) {}
initConstruction();
initBell();
