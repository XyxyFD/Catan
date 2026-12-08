// Hex-Geometrie und Kartengenerator. Läuft im Browser (window.ArchipelBoard) und in Node (require).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ArchipelBoard = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Axiale Koordinaten (q, r), "pointy-top" Hexfelder.
  const DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  // Ecken als ganzzahlige Offsets: X = 2q + r + dx, Y = 3r + dy
  const CORNERS = [[0, -2], [1, -1], [1, 1], [0, 2], [-1, 1], [-1, -1]];
  const RESOURCES = ['wood', 'brick', 'sheep', 'wheat', 'ore'];
  const RESOURCE_OF = { forest: 'wood', hills: 'brick', pasture: 'sheep', fields: 'wheat', mountains: 'ore' };
  const LAND_TERRAINS = ['forest', 'hills', 'pasture', 'fields', 'mountains', 'gold', 'desert'];
  const ALL_TERRAINS = ['sea'].concat(LAND_TERRAINS);
  const NUMBERS = [2, 3, 4, 5, 6, 8, 9, 10, 11, 12];
  const NUMBER_SET = [2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12];
  const TERRAIN_CYCLE = ['forest', 'pasture', 'fields', 'hills', 'mountains',
    'forest', 'pasture', 'fields', 'hills', 'mountains',
    'forest', 'pasture', 'fields', 'hills', 'mountains',
    'forest', 'pasture', 'fields'];

  // Spielfeld-Formen: 8 Zeilen, abwechselnd breit (cols) und schmal (cols-1), versetzt.
  //   3 Spieler: 4x8 + 4x7 = 60 Felder (24 Land), 4 Spieler: 4x9 + 4x8 = 68 Felder (30 Land). Der Rest ist Meer.
  // Zahlen sind symmetrisch (2/12, 3/11, 4/10, 5/9, 6/8 gleich oft), Rohstoffe gleich verteilt.
  const SHAPES = {
    3: {
      cols: 8, rowCount: 8,
      terrains: { desert: 2, gold: 2, fields: 4, hills: 4, mountains: 4, pasture: 4, forest: 4 },
      numbers: { 2: 1, 3: 2, 4: 2, 5: 3, 6: 3, 8: 3, 9: 3, 10: 2, 11: 2, 12: 1 },
      harbors: { any: 3, specific: 5 },
    },
    4: {
      cols: 9, rowCount: 8,
      terrains: { desert: 2, gold: 3, fields: 5, hills: 5, mountains: 5, pasture: 5, forest: 5 },
      numbers: { 2: 2, 3: 3, 4: 3, 5: 3, 6: 3, 8: 3, 9: 3, 10: 3, 11: 3, 12: 2 },
      harbors: { any: 4, specific: 5 },
    },
  };
  const MIN_CHANNEL = 2;   // mindestens so viele Wasserfelder zwischen zwei Inseln
  const SIDE_SEA = 1;      // so viele Felder links und rechts bleiben immer Meer
  // Beim Generieren darf Gold nur diese (seltenen) Zahlen tragen – nie 5, 6, 8, 9. Manuelles Tauschen ist unbeschränkt.
  const GOLD_NUMBERS = [2, 3, 4, 10, 11, 12];

  const hk = (q, r) => q + ',' + r;
  const parseHex = k => { const p = k.split(','); return { q: +p[0], r: +p[1] }; };
  const hexDist = (a, b) => (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q + a.r - b.q - b.r)) / 2;
  const neighbors = h => DIRS.map(d => ({ q: h.q + d[0], r: h.r + d[1] }));
  const neighborKeys = k => neighbors(parseHex(k)).map(n => hk(n.q, n.r));
  const isLand = t => !!t && t !== 'sea';
  const isProducing = t => isLand(t) && t !== 'desert';

  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  const pick = a => a[Math.floor(Math.random() * a.length)];
  function weightedPick(items, weights) {
    const total = weights.reduce((s, w) => s + w, 0);
    let x = Math.random() * total;
    for (let i = 0; i < items.length; i++) { x -= weights[i]; if (x <= 0) return items[i]; }
    return items[items.length - 1];
  }

  function shapeCoords(size) {
    const cfg = SHAPES[size], h = Math.floor(cfg.rowCount / 2), out = [];
    for (let i = 0; i < cfg.rowCount; i++) {
      const r = i - h, n = i % 2 === 0 ? cfg.cols : cfg.cols - 1;
      for (let c = 0; c < n; c++) out.push({ q: c - Math.floor(r / 2), r });
    }
    return out;
  }

  // Graph aus Ecken und Kanten – wird aus den Feldern der Karte gebaut, damit auch Spielstände
  // mit früheren Spielfeld-Formen weiter funktionieren.
  const graphCache = new WeakMap();
  function buildGraph(map) {
    const cached = graphCache.get(map.hexes);
    if (cached) return cached;
    const vertices = {}, edges = {}, hexVerts = {}, hexEdges = {};
    for (const key in map.hexes) {
      const { q, r } = map.hexes[key], vs = [];
      for (const [dx, dy] of CORNERS) {
        const X = 2 * q + r + dx, Y = 3 * r + dy, vk = X + ',' + Y;
        vs.push(vk);
        if (!vertices[vk]) vertices[vk] = { key: vk, X, Y, hexes: [], edges: [], adj: [] };
        vertices[vk].hexes.push(key);
      }
      hexVerts[key] = vs;
      const es = [];
      for (let i = 0; i < 6; i++) {
        const a = vs[i], b = vs[(i + 1) % 6];
        const ek = a < b ? a + '|' + b : b + '|' + a;
        es.push(ek);
        if (!edges[ek]) {
          edges[ek] = { key: ek, a, b, hexes: [] };
          vertices[a].edges.push(ek); vertices[b].edges.push(ek);
          vertices[a].adj.push(b); vertices[b].adj.push(a);
        }
        edges[ek].hexes.push(key);
      }
      hexEdges[key] = es;
    }
    const graph = { vertices, edges, hexVerts, hexEdges };
    graphCache.set(map.hexes, graph);
    return graph;
  }

  const SQ3 = Math.sqrt(3);
  const hexCenter = (q, r) => ({ x: SQ3 * (q + r / 2), y: 1.5 * r });
  function vertexPos(vk) { const p = vk.split(','); return { x: (+p[0]) * SQ3 / 2, y: (+p[1]) / 2 }; }

  // ---------- Inselgenerator ----------
  // Inseln wachsen von Startfeldern aus, bis die Landfläche erreicht ist. Dabei halten sie immer
  // MIN_CHANNEL Wasserfelder Abstand zueinander; die Ränder links und rechts bleiben Meer.
  function components(keys, t) {
    const set = new Set(keys), comp = {}, sizes = [];
    for (const k of keys) {
      if (t[k] === 'sea' || comp[k] !== undefined) continue;
      const id = sizes.length, stack = [k];
      let n = 0;
      comp[k] = id;
      while (stack.length) {
        const c = stack.pop(); n++;
        for (const nk of neighborKeys(c)) {
          if (set.has(nk) && t[nk] !== 'sea' && comp[nk] === undefined) { comp[nk] = id; stack.push(nk); }
        }
      }
      sizes.push(n);
    }
    return { comp, sizes };
  }

  function innerKeys(size) {
    const rows = {};
    for (const c of shapeCoords(size)) (rows[c.r] = rows[c.r] || []).push(hk(c.q, c.r));
    return [].concat(...Object.keys(rows).map(r => rows[r].slice(SIDE_SEA, rows[r].length - SIDE_SEA)));
  }

  function tryLayout(size, count) {
    const cfg = SHAPES[size];
    const landTotal = Object.values(cfg.terrains).reduce((s, n) => s + n, 0);
    const allowed = new Set(innerKeys(size)), list = [...allowed];
    const own = new Map(), sizes = [], lakes = new Set();
    const free = (k, i) => {
      if (!allowed.has(k) || own.has(k) || lakes.has(k)) return false;
      const a = parseHex(k);
      for (const [o, j] of own) if (j !== i && hexDist(a, parseHex(o)) <= MIN_CHANNEL) return false;
      return true;
    };
    for (let i = 0; i < count; i++) {
      let best = null, bestScore = -1;
      for (let n = 0; n < 30; n++) {
        const k = pick(list);
        if (!free(k, i)) continue;
        const score = Math.min(99, ...[...own.keys()].map(o => hexDist(parseHex(o), parseHex(k)))) + Math.random();
        if (score > bestScore) { bestScore = score; best = k; }
      }
      if (!best) return null;
      own.set(best, i);
      sizes.push(1);
    }
    // ein Feld an eine Insel anbauen; kleinere Inseln sind eher dran, kompakte Formen bevorzugt
    const grow = islands => {
      for (const i of islands) {
        const front = new Map();
        for (const [k, j] of own) if (j === i) for (const nk of neighborKeys(k)) if (free(nk, i)) front.set(nk, (front.get(nk) || 0) + 1);
        if (!front.size) continue;
        const fk = [...front.keys()];
        own.set(weightedPick(fk, fk.map(k => front.get(k) * front.get(k))), i);
        sizes[i]++;
        return true;
      }
      return false;
    };
    const turnOrder = () => sizes.map((s, i) => [s + Math.random() * 4, i]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
    while (own.size < landTotal) if (!grow(turnOrder())) return null;
    if (Math.min(...sizes) < (count === 2 ? 9 : 6)) return null;
    // manchmal ein See im Inselinneren; das Feld wird am Rand derselben Insel wieder angebaut
    let lakeCount = Math.random() < 0.6 ? (Math.random() < 0.3 ? 2 : 1) : 0;
    while (lakeCount-- > 0) {
      const inner = [...own.keys()].filter(k => neighborKeys(k).every(nk => own.get(nk) === own.get(k)));
      if (!inner.length) break;
      const k = pick(inner), i = own.get(k);
      own.delete(k); lakes.add(k);
      if (!grow([i])) { own.set(k, i); lakes.delete(k); break; }
    }
    const t = {};
    for (const c of shapeCoords(size)) { const k = hk(c.q, c.r); t[k] = own.has(k) ? 'land' : 'sea'; }
    return components(Object.keys(t), t).sizes.length === count ? t : null;
  }

  function countRedAdjacent(assign) {
    let bad = 0;
    for (const k in assign) {
      if (assign[k] !== 6 && assign[k] !== 8) continue;
      for (const nk of neighborKeys(k)) { const v = assign[nk]; if (v === 6 || v === 8) bad++; }
    }
    return bad;
  }

  function assignNumbers(map) {
    const keys = Object.keys(map.hexes).filter(k => isProducing(map.hexes[k].t));
    const goldKeys = keys.filter(k => map.hexes[k].t === 'gold'), otherKeys = keys.filter(k => map.hexes[k].t !== 'gold');
    const pool = [];
    const cfg = SHAPES[map.size];
    for (const n in cfg.numbers) for (let i = 0; i < cfg.numbers[n]; i++) pool.push(+n);
    while (pool.length < keys.length) pool.push(...NUMBER_SET); // nur falls die Anzahl abweicht
    pool.length = keys.length;
    let best = null, bestBad = Infinity;
    for (let t = 0; t < 4000 && bestBad > 0; t++) {
      const rest = shuffle(pool.slice()), assign = {};
      // Gold zuerst: nur erlaubte Zahlen aus dem Vorrat ziehen
      let ok = true;
      for (const k of goldKeys) {
        const i = rest.findIndex(n => GOLD_NUMBERS.includes(n) && Math.random() < 0.5);
        const j = i >= 0 ? i : rest.findIndex(n => GOLD_NUMBERS.includes(n));
        if (j < 0) { ok = false; break; }
        assign[k] = rest.splice(j, 1)[0];
      }
      if (!ok) continue;
      otherKeys.forEach((k, i) => { assign[k] = rest[i]; });
      const bad = countRedAdjacent(assign);
      if (bad < bestBad) { bestBad = bad; best = assign; }
    }
    for (const k in map.hexes) map.hexes[k].n = null;
    for (const k in best) map.hexes[k].n = best[k];
  }

  // Hafen-Kanten: Land neben Meerfeld oder Land am Spielfeldrand (dort liegt das Meer-Rahmenteil)
  function harborEdgeValid(map, ek) {
    const e = buildGraph(map).edges[ek];
    if (!e) return false;
    const ts = e.hexes.map(h => map.hexes[h].t);
    if (ts.length === 1) return isLand(ts[0]);
    return isLand(ts[0]) !== isLand(ts[1]);
  }
  function coastalEdges(map) {
    return Object.keys(buildGraph(map).edges).filter(ek => harborEdgeValid(map, ek));
  }
  // Richtung "aufs Meer hinaus" für eine Hafenkante (Einheits-Koordinaten)
  function harborGeometry(map, ek) {
    const g = buildGraph(map), e = g.edges[ek];
    const a = vertexPos(e.a), b = vertexPos(e.b), mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const landHex = e.hexes.find(h => isLand(map.hexes[h].t)) || e.hexes[0];
    const lh = map.hexes[landHex], lc = hexCenter(lh.q, lh.r);
    let dx = mid.x - lc.x, dy = mid.y - lc.y;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len; dy /= len;
    return { a, b, mid, dir: { x: dx, y: dy } };
  }

  function placeHarbors(map) {
    const g = buildGraph(map), cfg = SHAPES[map.size];
    const types = [];
    for (let i = 0; i < cfg.harbors.any; i++) types.push('any');
    types.push(...shuffle(RESOURCES.slice()).slice(0, cfg.harbors.specific));
    shuffle(types);
    const blocked = new Set(), harbors = [];
    for (const ek of shuffle(coastalEdges(map))) {
      if (harbors.length >= types.length) break;
      const e = g.edges[ek];
      if (blocked.has(e.a) || blocked.has(e.b)) continue;
      harbors.push({ edge: ek, type: types[harbors.length] });
      for (const v of [e.a, e.b]) {
        blocked.add(v);
        g.vertices[v].adj.forEach(x => { blocked.add(x); g.vertices[x].adj.forEach(y => blocked.add(y)); });
      }
    }
    map.harbors = harbors;
  }

  // Meerfeld, in dem das Hafenschild einer Küstenkante liegt (null = liegt auf dem Rahmen)
  const harborSeaHex = (map, ek) => buildGraph(map).edges[ek].hexes.find(h => map.hexes[h].t === 'sea') || null;
  const isBorderHex = (map, k) => neighborKeys(k).some(nk => !map.hexes[nk]);

  // Startplatz des Piraten: ein Meerfeld am Spielfeldrand, in dem kein Hafen liegt.
  function pirateSpots(map) {
    const taken = new Set((map.harbors || []).map(h => harborSeaHex(map, h.edge)));
    const open = Object.keys(map.hexes).filter(k => map.hexes[k].t === 'sea' && !taken.has(k));
    const border = open.filter(k => isBorderHex(map, k));
    return border.length ? border : open;
  }

  // Nach Änderungen im Editor: Zahlen, Räuber, Pirat und Häfen konsistent halten.
  function fixTokens(map) {
    for (const k in map.hexes) { const h = map.hexes[k]; if (!isProducing(h.t)) h.n = null; }
    const keys = Object.keys(map.hexes);
    if (!map.robber || !map.hexes[map.robber] || map.hexes[map.robber].t !== 'desert') {
      // Räuber startet in der Wüste; gibt es keine, auf einem beliebigen Landfeld (sonst fehlt er auf dem Brett)
      map.robber = keys.find(k => map.hexes[k].t === 'desert') || keys.find(k => map.hexes[k].n === 12) || keys.find(k => isLand(map.hexes[k].t)) || null;
    }
    map.harbors = (map.harbors || []).filter(h => harborEdgeValid(map, h.edge));
    const spots = pirateSpots(map);
    if (!spots.includes(map.pirate)) map.pirate = spots.length ? pick(spots) : null;
  }

  function generateMap(size, islands) {
    size = size === 3 ? 3 : 4;
    islands = islands === 3 ? 3 : 2;
    const cfg = SHAPES[size];
    let layout = null;
    for (let a = 0; a < 5000 && !layout; a++) layout = tryLayout(size, islands);
    if (!layout) throw new Error('Konnte keine Karte erzeugen');
    const hexes = {};
    for (const c of shapeCoords(size)) { const k = hk(c.q, c.r); hexes[k] = { q: c.q, r: c.r, t: layout[k] === 'sea' ? 'sea' : null, n: null }; }
    const landKeys = Object.keys(hexes).filter(k => hexes[k].t === null);
    const { comp, sizes } = components(Object.keys(hexes), Object.fromEntries(Object.keys(hexes).map(k => [k, hexes[k].t === 'sea' ? 'sea' : 'land'])));
    // Gold bevorzugt auf kleineren Inseln
    const order = sizes.map((s, i) => i).sort((a, b) => sizes[a] - sizes[b]);
    const free = shuffle(landKeys.slice());
    const take = pred => { const i = free.findIndex(pred); return i >= 0 ? free.splice(i, 1)[0] : free.shift(); };
    for (let i = 0; i < cfg.terrains.gold; i++) { const isl = order[i % order.length]; hexes[take(k => comp[k] === isl)].t = 'gold'; }
    for (let i = 0; i < cfg.terrains.desert; i++) { const isl = order[order.length - 1 - (i % order.length)]; hexes[take(k => comp[k] === isl)].t = 'desert'; }
    const pool = [];
    for (const t of ['fields', 'hills', 'mountains', 'pasture', 'forest']) for (let i = 0; i < cfg.terrains[t]; i++) pool.push(t);
    shuffle(pool);
    free.forEach((k, i) => { hexes[k].t = pool[i % pool.length]; });
    const map = { size, islands, hexes, harbors: [], robber: null, pirate: null };
    assignNumbers(map);
    for (let a = 0; a < 20; a++) { placeHarbors(map); if (map.harbors.length === cfg.harbors.any + cfg.harbors.specific) break; }
    fixTokens(map);
    return map;
  }

  function computeIslands(map) {
    const keys = Object.keys(map.hexes);
    const t = {};
    keys.forEach(k => { t[k] = isLand(map.hexes[k].t) ? 'land' : 'sea'; });
    const { comp, sizes } = components(keys, t);
    return { islandOf: comp, sizes };
  }

  return {
    DIRS, RESOURCES, RESOURCE_OF, LAND_TERRAINS, ALL_TERRAINS, NUMBERS, SHAPES,
    hk, parseHex, hexDist, neighbors, isLand, isProducing, shuffle, pick,
    shapeCoords, buildGraph, hexCenter, vertexPos,
    generateMap, assignNumbers, placeHarbors, fixTokens, coastalEdges, harborEdgeValid, harborGeometry, harborSeaHex, computeIslands,
  };
});
