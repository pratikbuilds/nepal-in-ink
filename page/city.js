// Loads the drawings, follows the pointer, and lays finished tiles on the screen.
// It draws nothing itself: every dot of every tile is inked by Blood code (src/web.blood) running in workers.
'use strict'

/** One worker holding a pen. The text of this function is what the worker runs. */
function pen() {
  const T = 512, all = T * T
  const lines = [], kept = new Map()
  let ink, px, ground, grain, wet, out
  const bytes = (at, n) => new Uint8Array(ink.memory.buffer, at, n)
  const space = n => ink.blood_alloc(n, 16) >>> 0
  const put = data => { const at = space(data.length); bytes(at, data.length).set(data); return at }

  const tasks = {
    start({ module }) {
      ink = new WebAssembly.Instance(module, {}).exports
      ink.__wasm_call_ctors?.()
      px = space(all * 12); ground = space(all * 12); grain = space(all * 4); wet = space(all * 4); out = space(all * 4)
      bytes(wet, all * 4).fill(0)
    },

    /** Unpacks one room: its lines, and its washes at full, half, quarter and eighth size. */
    open({ n, small, size, jpeg, w, h }) {
      const a = put(small), b = space(size)
      const got = ink.ink_unfold(a, small.length, b, size) >>> 0
      if (!got) throw new Error(`The lines of room ${n} are damaged`)
      const drawn = bytes(b, got).slice()
      ink.blood_free(a, small.length); ink.blood_free(b, size)
      const washes = []
      const j = put(jpeg)
      let from = space(w * h * 3)
      if (!ink.ink_unwash(j, jpeg.length, from, w * h * 3)) throw new Error(`The washes of room ${n} are damaged`)
      ink.blood_free(j, jpeg.length)
      for (let i = 0; i < 4; i++) {
        washes.push({ w, h, data: bytes(from, w * h * 3).slice() })
        const hw = w >> 1, hh = h >> 1
        if (i < 3) { const next = space(hw * hh * 3); ink.ink_halve(from, w * h * 3, w, h, next, hw * hh * 3); ink.blood_free(from, w * h * 3); from = next }
        else ink.blood_free(from, w * h * 3)
        w = hw; h = hh
      }
      postMessage({ opened: n, drawn, washes }, [drawn.buffer, ...washes.map(q => q.data.buffer)])
    },

    learn({ n, drawn }) { lines[n] = { at: put(drawn), size: drawn.length } },

    forget({ key }) {
      const had = kept.get(key)
      if (!had) return
      ink.blood_free(had.shade, all * 2)
      for (const w of had.washes) if (w) ink.blood_free(w.at, w.size)
      kept.delete(key)
    },

    /** Inks one tile, once for every beat asked for. */
    async tile({ key, x, y, zoom, parts, beats, keep }) {
      let had = kept.get(key)
      if (!had) {
        had = { shade: space(all * 2), washes: parts.map(p => p.wash && { ...p.wash, at: put(p.wash.data), size: p.wash.data.length }) }
        ink.ink_paper(had.shade, all * 2, T, x, y, zoom)
        kept.set(key, had)
      }
      ink.ink_ground(ground, all, grain, all, had.shade, all * 2)
      parts.forEach((p, i) => {
        const w = had.washes[i]
        if (w && p.time > 0) ink.ink_wash(ground, all, grain, all, T, w.at, w.size, w.w, w.h, w.x, w.y, w.each, p.x, p.y, 0, p.time, zoom)
      })
      const made = []
      for (const beat of beats) {
        ink.ink_copy(ground, all, px, all)
        for (const p of parts) ink.ink_lines(px, all, wet, all, T, lines[p.n].at, lines[p.n].size, p.x, p.y, zoom, 0, Math.round(p.time * 256), beat)
        ink.ink_show(px, all, out, all * 4)
        made.push(await createImageBitmap(new ImageData(new Uint8ClampedArray(bytes(out, all * 4)), T, T)))
      }
      if (!keep) tasks.forget({ key })
      postMessage({ key, made }, made)
    },

    /** Unpacks the people and moving parts of one room. */
    cast({ n, small, size }) {
      const a = put(small), b = space(size)
      const got = ink.ink_unfold(a, small.length, b, size) >>> 0
      if (!got) throw new Error(`The people of room ${n} are damaged`)
      const data = bytes(b, got).slice()
      ink.blood_free(a, small.length); ink.blood_free(b, size)
      postMessage({ cast: n, data }, [data.buffer])
    },

    /** Paints many moving drawings into one picture. */
    async cels({ job, w, h, list }) {
      const n = w * h * 4, at = space(n)
      bytes(at, n).fill(0)
      for (const c of list) {
        const a = put(c.paints), b = put(c.cover), d = put(c.lines)
        ink.ink_cel(at, n, w, c.x, c.y, c.w, c.h, c.fx, c.fy, c.zoom, a, c.paints.length, b, c.cover.length, c.cw, c.ch, c.cell, c.kind, d, c.lines.length)
        ink.blood_free(a, c.paints.length); ink.blood_free(b, c.cover.length); ink.blood_free(d, c.lines.length)
      }
      const pic = await createImageBitmap(new ImageData(new Uint8ClampedArray(bytes(at, n)), w, h))
      ink.blood_free(at, n)
      postMessage({ job, pic }, [pic])
    }
  }
  // One thing after the other, in the order asked. When one goes wrong the others still get their turn.
  let line = Promise.resolve()
  onmessage = ({ data }) => { line = line.then(() => tasks[data.do](data)).catch(e => postMessage({ failed: data.do, n: data.n, why: String(e?.message ?? e) })) }
}

const city = (() => {
  const T = 512
  const DRAW = 6500          // how long a room takes to draw itself, in milliseconds
  const canvas = document.getElementById('sheet')
  const screen = canvas.getContext('2d', { alpha: false })
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
  const phone = matchMedia('(pointer: coarse)').matches
  const pens = []
  const rooms = []
  /** Tiles at one zoom. The first level made is kept for good, as something to show while others are being drawn. */
  const levels = []
  let W = 0, H = 0, dpr = 1
  let edge = { left: 0, top: 0, right: 1, bottom: 1 }
  const view = { x: 0, y: 0, zoom: 1 }
  let least = 0.05, most = 4
  let speed = null, goal = null, touched = false
  let dirty = true, beat = 0, lastBeat = 0, lastTick = 0, moved = 0, stopped = false

  // ---------------------------------------------------------------- loading

  const plain = text => {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text)
    const s = atob(text), b = new Uint8Array(s.length)
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i)
    return b
  }
  /** How much of each file has come, from 0 to 1, by its address. About how large they are is enough for that. */
  const come = {}
  const ROOM = 2.1e6, CAST = 5.2e6, INK = 4.3e5
  // Script tags work from a web server and from a double-clicked file alike. A file that does not come, or comes only in part,
  // is asked for twice more. `came` tells whether it has done its work, `lost` is called when there is no more hope.
  function fetchScript({ src, size, came, lost = () => {}, over = () => {} }, again = 2) {
    const s = document.createElement('script'), began = performance.now()
    // How far a file has come cannot be seen from a script tag, so its share is guessed from the time it takes.
    const guess = setInterval(() => { come[src] = 0.9 * (1 - Math.exp((began - performance.now()) / 1000 * 9e5 / size)) }, 120)
    s.src = src
    s.onload = s.onerror = () => {
      s.remove()
      clearInterval(guess)
      if (came()) { over(); return }
      if (again) setTimeout(fetchScript, 1200, { src, size, came, lost, over }, again - 1)
      else { console.warn(`${src} is missing or damaged`); lost(); over() }
    }
    document.head.append(s)
  }
  /** Files wait here, and come three at a time, so that on a slow line the first rooms are soon complete. */
  const queue = []
  let coming = 0
  function load(file) { queue.push(file); next() }
  function next() {
    while (coming < 3 && queue.length) { coming++; fetchScript({ ...queue.shift(), over() { coming--; next() } }) }
  }
  /** What can be seen at first comes first, and from the back of the sheet to the front. */
  function inTurn() {
    const half = W / 2 / view.zoom, away = r => Math.abs(r.x + r.w / 2 - view.x) < half ? 0 : 1000
    return [...rooms].sort((a, b) => away(a) + a.turn - away(b) - b.turn)
  }

  // ---------------------------------------------------------------- the rose window while all this goes on

  const rose = document.getElementById('loading')
  let shown = 0
  function bloom() {
    if (!rose.isConnected) return
    const part = (list, done, name) => list.reduce((sum, r) => sum + (r.lost || r[done] ? 1 : come[`page/${r.name}${name}.js`] ?? 0), 0) / (list.length || 1)
    const all = 0.08 * (inked ? 1 : come['page/ink.js'] ?? 0) + 0.62 * part(rooms, 'ready', '') + 0.3 * part(rooms, 'staged', '-cast')
    shown = all > 0.9999 && shown > 0.985 ? 1 : shown + (all - shown) * (calm ? 1 : 0.09)
    rose.style.setProperty('--p', shown.toFixed(4))
    rose.setAttribute('aria-valuenow', Math.round(shown * 100))
    // Once there is something to look at it steps aside.
    if (rooms.some(r => r.time > 0)) rose.classList.add('aside')
    if (shown === 1) { rose.classList.add('gone'); setTimeout(() => rose.remove(), 600) } else requestAnimationFrame(bloom)
  }

  const api = {
    /** Called by page/rooms.js with the list of rooms and where they lie. */
    sheet(list) {
      list.forEach((r, n) => rooms.push({ ...r, n, ready: false, born: 0, time: 0 }))
      edge = {
        left: Math.min(...rooms.map(r => r.x)), top: Math.min(...rooms.map(r => r.y)),
        right: Math.max(...rooms.map(r => r.x + r.w)), bottom: Math.max(...rooms.map(r => r.y + r.h))
      }
      resize()
      frameUp()
      load({ src: 'page/ink.js', size: INK, came: () => inked, lost: sorry })
      bloom()
    },
    /** Called by page/ink.js with the compiled Blood code. */
    async ink(text) {
      inked = true
      let module, own
      try { module = await WebAssembly.compile(plain(text)); own = (await WebAssembly.instantiate(module, {})).exports } catch (e) { console.warn(e); sorry(); return }
      own.__wasm_call_ctors?.()
      troupe.use(own)
      const url = URL.createObjectURL(new Blob([`(${pen})()`], { type: 'text/javascript' }))
      const many = Math.max(2, Math.min(phone ? 4 : 10, (navigator.hardwareConcurrency || 4) - 1))
      for (let i = 0; i < many; i++) {
        const worker = new Worker(url)
        const p = { worker, busy: 0 }
        worker.onmessage = e => heard(p, e.data)
        worker.postMessage({ do: 'start', module })
        pens.push(p)
      }
      for (const r of inTurn()) load({ src: `page/${r.name}.js`, size: ROOM, came: () => r.sent, lost: () => lose(r) })
    },
    /** Called by each room's own file with its lines and washes. */
    room(name, size, small, jpeg) {
      const r = rooms.find(q => q.name === name)
      const p = pens[r.n % pens.length]
      const a = plain(small), b = plain(jpeg)
      r.sent = true
      p.worker.postMessage({ do: 'open', n: r.n, small: a, size, jpeg: b, w: r.w >> 1, h: r.h >> 1 }, [a.buffer, b.buffer])
    },
    /** Called by each room's second file with its people and moving parts. */
    cast(name, size, small) {
      const r = rooms.find(q => q.name === name), a = plain(small)
      r.peopled = true
      pens[r.n % pens.length].worker.postMessage({ do: 'cast', n: r.n, small: a, size }, [a.buffer])
    }
  }

  let first = 0, number = 0, inked = false
  /** The people come once every room is there. */
  function crowd() {
    if (!rooms.every(q => q.ready || q.lost)) return
    for (const q of inTurn()) if (q.ready) load({ src: `page/${q.name}-cast.js`, size: CAST, came: () => q.peopled, lost() { q.staged = true } })
  }
  /** A room whose file is missing or damaged is left out, and the others go on without it. */
  function lose(r) {
    r.lost = true
    for (const l of levels) for (const t of l.tiles.values()) t.rooms = t.rooms.filter(q => q !== r)
    if (rooms.every(q => q.lost)) sorry()
    crowd()
  }
  /** Only for when there is nothing at all to show. */
  function sorry() {
    if (document.getElementById('sorry')) return
    rose.remove()
    const p = document.createElement('p')
    p.id = 'sorry'
    p.textContent = 'The drawing could not be loaded. Please reload the page.'
    document.body.append(p)
  }
  /** Pictures of moving drawings that some pen is painting, by number. */
  const lots = new Map()
  function heard(p, m) {
    if (m.opened !== undefined) {
      const r = rooms[m.opened]
      r.washes = m.washes
      for (const q of pens) q.worker.postMessage({ do: 'learn', n: r.n, drawn: m.drawn })
      // The rooms begin one after the other, from the back of the sheet to the front.
      const now = performance.now(), place = [...rooms].sort((a, b) => a.turn - b.turn).indexOf(r)
      if (!first) first = now + 150
      r.born = Math.max(now, first + place * 450)
      r.ready = true
      if (calm) r.time = 1
      crowd()
      return
    }
    if (m.cast !== undefined) { troupe.open(rooms[m.cast], m.data); rooms[m.cast].staged = true; return }
    if (m.failed) {
      console.warn(m.why)
      if (m.failed === 'open') lose(rooms[m.n])
      if (m.failed === 'cast') rooms[m.n].staged = true
      if (m.failed === 'tile' || m.failed === 'cels') p.busy--
      return
    }
    p.busy--
    if (m.job !== undefined) {
      troupe.got(lots.get(m.job), m.pic)
      lots.delete(m.job)
      dirty = true
      return
    }
    const t = m.key && find(m.key)
    if (!t) { m.made.forEach(b => b.close()); return }
    t.pen = p
    t.asked = null
    if (t.beats.length && !t.more) { t.beats.forEach(b => b.close()); t.beats = [] }
    t.beats.push(...m.made)
    t.more = false
    dirty = true
  }

  // ---------------------------------------------------------------- tiles

  const find = key => { for (const l of levels) { const t = l.tiles.get(key); if (t) return t } }

  function level(zoom) {
    let l = levels.find(q => Math.abs(q.zoom / zoom - 1) < 1e-6)
    if (!l) { l = { zoom, tiles: new Map(), base: levels.length === 0 }; levels.push(l) }
    return l
  }

  /** The tiles of a level that can be seen, nearest the middle first. */
  function seen(l, ring = 0) {
    const s = T / l.zoom, hw = W / 2 / view.zoom, hh = H / 2 / view.zoom
    const x0 = Math.floor((view.x - hw) / s) - ring, x1 = Math.floor((view.x + hw) / s) + ring
    const y0 = Math.floor((view.y - hh) / s) - ring, y1 = Math.floor((view.y + hh) / s) + ring
    const list = []
    for (let iy = y0; iy <= y1; iy++) for (let ix = x0; ix <= x1; ix++) {
      const key = `${l.zoom}:${ix}:${iy}`
      let t = l.tiles.get(key)
      if (!t) {
        t = { key, ix, iy, x: ix * s, y: iy * s, beats: [], asked: null, stamp: null, pen: null, used: 0 }
        t.rooms = rooms.filter(r => !r.lost && r.x < t.x + s && r.x + r.w > t.x && r.y < t.y + s && r.y + r.h > t.y)
        l.tiles.set(key, t)
      }
      t.used = performance.now()
      t.far = Math.hypot(t.x + s / 2 - view.x, t.y + s / 2 - view.y)
      list.push(t)
    }
    return list.sort((a, b) => a.far - b.far)
  }

  /** The piece of a room's washes that lies under a tile, at about the size it will be shown. */
  function washUnder(r, t, zoom) {
    if (!r.washes) return null
    let i = 0
    while (i < 3 && 2 * zoom * (2 << i) <= 1.3) i++
    const q = r.washes[i], cell = 2 << i                // dots of the drawing per dot of this wash
    const s = T / zoom
    const x0 = Math.max(0, Math.floor((t.x - r.x) / cell) - 2), y0 = Math.max(0, Math.floor((t.y - r.y) / cell) - 2)
    const x1 = Math.min(q.w, Math.ceil((t.x + s - r.x) / cell) + 2), y1 = Math.min(q.h, Math.ceil((t.y + s - r.y) / cell) + 2)
    const w = x1 - x0, h = y1 - y0
    if (w < 2 || h < 2) return null
    const data = new Uint8Array(w * h * 3)
    for (let y = 0; y < h; y++) data.set(q.data.subarray(((y0 + y) * q.w + x0) * 3, ((y0 + y) * q.w + x1) * 3), y * w * 3)
    return { data, w, h, x: (r.x + x0 * cell - t.x) * zoom, y: (r.y + y0 * cell - t.y) * zoom, each: cell * zoom }
  }

  const stampOf = t => t.rooms.map(r => r.ready ? Math.round(r.time * 255) : -1).join()

  function ask(p, l, t, beats, more) {
    const live = t.rooms.filter(r => r.ready)
    const done = live.every(r => r.time >= 1) && live.length === t.rooms.length
    const first = t.keeper !== p
    const parts = live.map(r => ({ n: r.n, x: t.x - r.x, y: t.y - r.y, time: r.time, wash: first ? washUnder(r, t, l.zoom) : null }))
    // A tile whose rooms are still drawing themselves stays with one pen, which remembers its paper and washes.
    if (t.keeper && (first || t.count !== live.length)) { t.keeper.worker.postMessage({ do: 'forget', key: t.key }); if (!first) parts.forEach((q, i) => { q.wash = washUnder(live[i], t, l.zoom) }) }
    t.keeper = done ? null : p
    t.count = live.length
    t.asked = t.stamp = stampOf(t)
    t.more = more
    p.busy++
    p.worker.postMessage({ do: 'tile', key: t.key, x: t.x, y: t.y, zoom: l.zoom, parts, beats, keep: !done })
  }

  /** The part of the sheet on the screen, with a little more all round. */
  const window_ = (more = 0) => { const w = W / 2 / view.zoom * (1 + more), h = H / 2 / view.zoom * (1 + more); return [view.x - w, view.y - h, view.x + w, view.y + h] }

  /** Gives every idle pen the most useful thing to draw. */
  function hand(now) {
    if (!pens.length || !levels.length) return
    const l = levels[levels.length - 1]
    const list = seen(l)
    const jobs = []
    for (const t of list) {
      if (t.asked !== null) continue
      if (!t.beats.length) jobs.push([0, t])
      else if (t.stamp !== stampOf(t)) jobs.push([1, t])
      else if (!calm && t.rooms.length && t.beats.length < 3 && t.rooms.every(r => r.time >= 1) && performance.now() - moved > 700) jobs.push([2, t])
    }
    // The first look at the whole sheet stays behind everything else, so it has to be finished too.
    if (jobs.length === 0 && l !== levels[0]) for (const t of levels[0].tiles.values()) if (t.asked === null && t.stamp !== stampOf(t)) jobs.push([1, t, levels[0]])
    if (jobs.length === 0) for (const t of seen(l, 1)) if (t.asked === null && !t.beats.length) jobs.push([0, t])
    if (troupe.size) {
      jobs.push(...troupe.wanted(l.zoom, window_(0.1), now, calm))
      if (jobs.length < pens.length * 2) { const lot = troupe.first(levels[0].zoom); if (lot && !jobs.some(j => j[1] === lot)) jobs.push([1.8, lot]) }
    }
    jobs.sort((a, b) => a[0] - b[0])
    for (const [kind, t, at] of jobs) {
      if (t.parts) {
        const p = pens.reduce((a, b) => b.busy < a.busy ? b : a)
        if (p.busy >= 2) break
        p.busy++
        lots.set(++number, t)
        p.worker.postMessage({ ...troupe.order(t), job: number })
        continue
      }
      const own = t.keeper && t.keeper.busy < 2 ? t.keeper : null
      if (t.keeper && !own) continue
      const p = own || pens.reduce((a, b) => b.busy < a.busy ? b : a)
      if (p.busy >= 2) { if (own) continue; break }
      ask(p, at || l, t, kind === 2 ? [1, 2] : [0], kind === 2)
    }
  }

  function tidy() {
    const l = levels[levels.length - 1]
    // Older zooms go once the newest one covers the screen.
    if (levels.length > 2 && seen(l).every(t => t.beats.length)) for (const old of levels.splice(1, levels.length - 2)) clear(old)
    const room = phone ? 60 : 200
    if (l.tiles.size > room && !l.base) for (const t of [...l.tiles.values()].sort((a, b) => a.used - b.used).slice(0, l.tiles.size - room)) drop(l, t)
  }
  function drop(l, t) {
    if (t.keeper) t.keeper.worker.postMessage({ do: 'forget', key: t.key })
    t.beats.forEach(b => b.close())
    l.tiles.delete(t.key)
  }
  function clear(l) { for (const t of [...l.tiles.values()]) drop(l, t) }

  // ---------------------------------------------------------------- the screen

  function paint(now) {
    screen.fillStyle = '#efe6d3'
    screen.fillRect(0, 0, W, H)
    for (const l of levels) {
      const s = view.zoom / l.zoom, still = Math.abs(s - 1) < 1e-6
      const ox = W / 2 - view.x * view.zoom, oy = H / 2 - view.y * view.zoom
      const bx = still ? Math.round(ox) : ox, by = still ? Math.round(oy) : oy
      screen.imageSmoothingEnabled = !still
      screen.imageSmoothingQuality = 'high'
      for (const t of l.tiles.values()) {
        if (!t.beats.length) continue
        const x0 = Math.round(bx + t.ix * T * s), y0 = Math.round(by + t.iy * T * s)
        const x1 = Math.round(bx + (t.ix + 1) * T * s), y1 = Math.round(by + (t.iy + 1) * T * s)
        if (x1 <= 0 || y1 <= 0 || x0 >= W || y0 >= H) continue
        screen.drawImage(t.beats[beat % t.beats.length], x0, y0, x1 - x0, y1 - y0)
      }
    }
    const still = Math.abs(view.zoom / levels[levels.length - 1].zoom - 1) < 1e-6
    const ox = W / 2 - view.x * view.zoom, oy = H / 2 - view.y * view.zoom
    troupe.paint(screen, view.zoom, still ? Math.round(ox) : ox, still ? Math.round(oy) : oy, window_(), still, now, calm)
  }

  function resize() {
    dpr = Math.min(devicePixelRatio || 1, 2)
    W = canvas.width = Math.round(innerWidth * dpr)
    H = canvas.height = Math.round(innerHeight * dpr)
    dirty = true
  }

  /** The first look: the whole sheet on a wide screen, the middle column on a tall one. */
  function frameUp() {
    const w = edge.right - edge.left, h = edge.bottom - edge.top, one = rooms[0].w
    const all = Math.min(W / (w * 1.02), H / (h * 1.12))
    const column = Math.min(W / (one * 1.12), H / (h * 1.05))
    least = all * 0.8
    most = 3 * dpr
    view.zoom = W < H ? column : all
    view.x = (edge.left + edge.right) / 2
    view.y = (edge.top + edge.bottom) / 2 + (document.getElementById('places')?.offsetHeight || 0) * dpr / 4 / view.zoom
    level(view.zoom)
  }

  const clampZoom = z => Math.min(most, Math.max(least, z))
  function clampPlace() {
    view.x = Math.min(edge.right, Math.max(edge.left, view.x))
    view.y = Math.min(edge.bottom, Math.max(edge.top, view.y))
  }
  const under = (sx, sy) => ({ x: view.x + (sx - W / 2) / view.zoom, y: view.y + (sy - H / 2) / view.zoom })
  function zoomAt(sx, sy, zoom) {
    const a = under(sx, sy)
    view.zoom = clampZoom(zoom)
    const b = under(sx, sy)
    view.x += a.x - b.x
    view.y += a.y - b.y
    clampPlace()
  }

  // ---------------------------------------------------------------- going to a place by its name

  let flight = null
  /** Where the view has to be for one landscape, or for all of them, to fill the screen above the names. */
  function placeOf(name) {
    const r = rooms.find(q => q.name === name)
    const a = r ? { left: r.x, top: r.y, right: r.x + r.w, bottom: r.y + r.h } : edge
    const foot = (document.getElementById('places')?.offsetHeight || 0) * dpr
    const zoom = clampZoom(Math.min(W / ((a.right - a.left) * 1.02), (H - foot) / ((a.bottom - a.top) * 1.02)))
    return { x: (a.left + a.right) / 2, y: (a.top + a.bottom) / 2 + foot / 2 / zoom, zoom }
  }
  function go(name) {
    const to = placeOf(name), from = { ...view }
    speed = goal = null; touched = true
    if (calm) { Object.assign(view, to); dirty = true; moved = 0; return }
    // On a long way the view rises first, so that one sees where one is going.
    const far = Math.hypot(to.x - from.x, to.y - from.y) * Math.min(from.zoom, to.zoom) / Math.min(W, H)
    flight = { from, to, start: performance.now(), long: 700 + 500 * Math.min(1, far), rise: Math.min(0.9, far * 0.6) }
  }

  let before = performance.now()
  function frame(now) {
    requestAnimationFrame(frame)
    if (!levels.length) return
    const dt = Math.min(0.05, (now - before) / 1000)
    before = now
    let going = false
    if (flight) {
      const u = Math.min(1, (now - flight.start) / flight.long), t = u < 0 ? 0 : u * u * u * (u * (u * 6 - 15) + 10), { from, to } = flight
      view.zoom = clampZoom(Math.exp(Math.log(from.zoom) * (1 - t) + Math.log(to.zoom) * t - flight.rise * Math.sin(Math.PI * t)))
      view.x = from.x + (to.x - from.x) * t
      view.y = from.y + (to.y - from.y) * t
      if (u >= 1) { Object.assign(view, to); flight = null }
      going = true
    }
    if (goal) {
      const k = 1 - Math.exp(-dt * 13)
      zoomAt(goal.x, goal.y, view.zoom * Math.pow(goal.zoom / view.zoom, k))
      if (Math.abs(Math.log(goal.zoom / view.zoom)) < 0.004) { zoomAt(goal.x, goal.y, goal.zoom); goal = null }
      going = true
    }
    if (speed && !held.size) {
      view.x += speed.x * dt
      view.y += speed.y * dt
      const k = Math.exp(-dt * 4.2)
      speed.x *= k; speed.y *= k
      clampPlace()
      if (Math.hypot(speed.x, speed.y) * view.zoom < 6) speed = null
      going = true
    }
    if (going) { dirty = true; moved = now }
    // A new set of tiles once the zoom has settled, or sooner when the old ones are stretched too far.
    const newest = levels[levels.length - 1], stretch = view.zoom / newest.zoom
    if (Math.abs(stretch - 1) > 1e-6 && ((!goal && held.size < 2 && now - moved > 60) || stretch > 1.6 || stretch < 0.62)) {
      level(view.zoom)
      const l = levels.findIndex(q => Math.abs(q.zoom / view.zoom - 1) < 1e-6)
      if (l !== levels.length - 1 && l > 0) levels.push(levels.splice(l, 1)[0])
      dirty = true
    }
    // Rooms draw themselves twelve times a second, like film shot on twos.
    for (const r of rooms) if (r.ready && r.time < 1) r.time = Math.max(r.time, Math.min(1, Math.floor(Math.max(0, now - r.born) / 83) * 83 / DRAW))
    if (!calm && !stopped && now - lastBeat > 170) { lastBeat = now; beat = (beat + 1) % 3; if (now - moved > 700) dirty = true }
    if (!calm && troupe.tick(now) !== lastTick) { lastTick = troupe.tick(now); if (troupe.size) dirty = true }
    hand(now)
    if (dirty) { dirty = false; paint(now); tidy(); troupe.tidy() }
  }

  // ---------------------------------------------------------------- hands on the sheet

  const held = new Map()
  let grip = null, pinch = null, last = null, down = null, tapped = 0
  const spot = e => ({ x: e.clientX * dpr, y: e.clientY * dpr })

  canvas.addEventListener('pointerdown', e => {
    try { canvas.setPointerCapture(e.pointerId) } catch {}
    const p = spot(e)
    held.set(e.pointerId, p)
    touched = true; speed = null; goal = null; flight = null
    canvas.classList.add('held')
    if (held.size === 1) { grip = under(p.x, p.y); last = { ...p, t: performance.now(), vx: 0, vy: 0 }; down = { ...p, t: performance.now() } }
    if (held.size === 2) {
      const [a, b] = [...held.values()]
      pinch = { far: Math.hypot(a.x - b.x, a.y - b.y), zoom: view.zoom, mid: under((a.x + b.x) / 2, (a.y + b.y) / 2) }
      down = null
    }
  })
  canvas.addEventListener('pointermove', e => {
    if (!held.has(e.pointerId)) return
    const p = spot(e), now = performance.now()
    held.set(e.pointerId, p)
    if (held.size === 1 && grip) {
      const q = under(p.x, p.y)
      view.x += grip.x - q.x; view.y += grip.y - q.y
      const dt = Math.max(8, now - last.t) / 1000
      last = { ...p, t: now, vx: last.vx * 0.5 + (last.x - p.x) / view.zoom / dt * 0.5, vy: last.vy * 0.5 + (last.y - p.y) / view.zoom / dt * 0.5 }
    } else if (held.size === 2 && pinch) {
      const [a, b] = [...held.values()]
      view.zoom = clampZoom(pinch.zoom * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.far))
      const q = under((a.x + b.x) / 2, (a.y + b.y) / 2)
      view.x += pinch.mid.x - q.x; view.y += pinch.mid.y - q.y
    }
    clampPlace()
    moved = now; dirty = true
  })
  const lift = e => {
    if (!held.has(e.pointerId)) return
    const p = held.get(e.pointerId), now = performance.now()
    held.delete(e.pointerId)
    if (held.size === 1) { const q = [...held.values()][0]; grip = under(q.x, q.y); last = { ...q, t: now, vx: 0, vy: 0 }; pinch = null }
    if (held.size === 0) {
      canvas.classList.remove('held')
      grip = pinch = null
      const still = !down || Math.hypot(p.x - down.x, p.y - down.y) < 8 * dpr
      if (down && still && now - down.t < 350) {
        if (now - tapped < 320) { goal = { x: p.x, y: p.y, zoom: clampZoom(view.zoom * 2.2) }; tapped = 0 } else tapped = now
      } else if (now - last.t < 80) speed = { x: last.vx, y: last.vy }
    }
  }
  canvas.addEventListener('pointerup', lift)
  canvas.addEventListener('pointercancel', lift)
  canvas.addEventListener('wheel', e => {
    e.preventDefault()
    touched = true; speed = null; flight = null
    const p = spot(e), by = e.deltaY * (e.deltaMode === 1 ? 33 : 1)
    goal = { x: p.x, y: p.y, zoom: clampZoom((goal ? goal.zoom : view.zoom) * Math.exp(-by * (e.ctrlKey ? 0.012 : 0.0022))) }
  }, { passive: false })
  addEventListener('keydown', e => {
    const push = 700 * dpr / view.zoom, way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    if (way) speed = { x: (speed?.x || 0) + way[0] * push, y: (speed?.y || 0) + way[1] * push }
    else if (e.key === '+' || e.key === '=') goal = { x: W / 2, y: H / 2, zoom: clampZoom((goal ? goal.zoom : view.zoom) * 1.5) }
    else if (e.key === '-' || e.key === '_') goal = { x: W / 2, y: H / 2, zoom: clampZoom((goal ? goal.zoom : view.zoom) / 1.5) }
    else return
    touched = true; flight = null
    e.preventDefault()
  })
  addEventListener('resize', () => {
    const w = W, h = H
    resize()
    // What is drawn stays until the new size is ready, so that nothing goes blank in between.
    if (!touched && rooms.length && (w !== W || h !== H)) { frameUp(); moved = 0 }
  })

  requestAnimationFrame(frame)
  /** For tests and films: jump somewhere, stop the clock, finish the drawing or stop it halfway, and ask whether all is done. */
  api.go = go
  api.look = (x, y, zoom) => { view.x = x; view.y = y; view.zoom = clampZoom(zoom); goal = speed = null; touched = true; moved = 0; dirty = true }
  api.hold = tick => { rose.remove(); troupe.hold(tick); stopped = tick !== null; if (stopped) beat = (tick >> 1) % 3; dirty = true }
  api.finish = (at = 1, people = true) => {
    for (const r of rooms) if (r.ready) {
      r.time = Array.isArray(at) ? at[r.n] : at
      if (r.time < 1) { r.born = Infinity; r.full = undefined } else if (people) r.full = -1e9
    }
  }
  api.settled = () => {
    const l = levels[levels.length - 1]
    return !dirty && !!l && l.zoom === view.zoom && troupe.size === rooms.length && troupe.settled(view.zoom, window_(), performance.now()) &&
      seen(l).every(t => t.asked === null && t.stamp === stampOf(t) && t.beats.length >= (t.rooms.length && t.rooms.every(r => r.time >= 1) ? 3 : 1))
  }
  api.state = () => {
    const l = levels[levels.length - 1]
    const list = l ? seen(l) : []
    return { ready: rooms.filter(r => r.ready).length, time: rooms.map(r => +r.time.toFixed(2)), zoom: view.zoom, x: view.x, y: view.y, levels: levels.length, tiles: list.length, done: list.length > 0 && Math.abs(l.zoom / view.zoom - 1) < 1e-6 && list.every(t => t.beats.length && t.asked === null && t.stamp === stampOf(t)), beats: Math.min(3, ...list.filter(t => t.rooms.length).map(t => t.beats.length)), beat, pens: pens.length, people: troupe.state() }
  }
  return api
})()
