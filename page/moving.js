// Plays the people and the moving parts of the rooms: picks the right small drawing twelve times a second and lays it in
// its place. It draws nothing itself: every one of them is painted by Blood code (src/clear.blood) in the workers.
'use strict'

const troupe = (() => {
  const BEAT = 1000 / 12
  const AHEAD = 24                       // beats of drawings to have ready before they are needed
  const LOT = 700000                     // most dots in one picture, which holds many drawings
  const GAP = 2                          // bare dots between them
  const small = matchMedia('(pointer: coarse)').matches
  const MOST = small ? 16e6 : 56e6       // most dots kept in all
  const FINE = 0.14, FULL = 0.24         // drops, petals and gleams fade in between these zooms
  const casts = [], pictures = new Set()
  let ink = null, base = 0, dots = 0, clock = null
  let maskAt = 0, maskRoom = 0
  const cut = document.createElement('canvas').getContext('2d'), mask = document.createElement('canvas').getContext('2d')

  /** Reads what src/cast.blood wrote about one room. */
  function open(room, data) {
    const v = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const u16 = at => v.getUint16(at, true), i16 = at => v.getInt16(at, true), u32 = at => v.getUint32(at, true)
    const many = u16(0), actors = u16(2), across = u16(4), down = u16(6), trackSize = u32(8), veilSize = u32(12)
    const heads = 16, notes = heads + many * 32, tracks = notes + actors * 8, index = tracks + trackSize, veil = index + across * down * 2, body = veil + veilSize
    const cels = []
    for (let i = 0; i < many; i++) {
      const h = heads + i * 32, k = 90 / u16(h + 8), cols = u16(h + 16) * 3, at = body + u32(h + 20), cover = u32(h + 24), lines = u32(h + 28)
      cels.push({
        w: u16(h), h: u16(h + 2), ox: i16(h + 4) * k, oy: i16(h + 6) * k, k, cell: u16(h + 10) & 255, kind: u16(h + 10) >> 8, cw: u16(h + 12), ch: u16(h + 14), shade: u16(h + 18),
        paints: data.subarray(at, at + cols), cover: data.subarray(at + cols, at + cols + cover), lines: data.subarray(at + cols + cover, at + cols + cover + lines), pics: []
      })
    }
    for (const c of cels) c.shade = c.shade ? cels[c.shade] : null
    const cast = { room, across, actors: [], index: 0, cloth: 0, blocks: across * down, dots: veilSize / 2 }
    for (let i = 0; i < actors; i++) {
      const from = tracks + u32(notes + i * 8), many = u32(notes + i * 8 + 4), n = many & 0x7fffffff
      const a = { room, n, mote: many !== n, beats: [], cels: [], lots: new Map(), late: (i * 0.618 % 1) * 1100, still: true }
      for (let b = 0; b < n; b++) {
        const t = from + b * 10, c = cels[u16(t)]
        a.beats.push({ cel: c, x: u16(t + 2) / 8, y: u16(t + 4) / 8, deep: u16(t + 6) / 100, hid: u16(t + 8) })
        if (!a.cels.includes(c)) a.cels.push(c)
      }
      const f = a.beats[0]
      a.still = a.beats.every(b => b.x === f.x && b.y === f.y)
      // The box it ever needs, for leaving out what is off the screen.
      a.box = [1e9, 1e9, -1e9, -1e9]
      for (const b of a.beats) for (const c of [b.cel, b.cel.shade]) if (c?.w) {
        a.box[0] = Math.min(a.box[0], b.x + c.ox); a.box[1] = Math.min(a.box[1], b.y + c.oy)
        a.box[2] = Math.max(a.box[2], b.x + c.ox + c.w * c.k); a.box[3] = Math.max(a.box[3], b.y + c.oy + c.h * c.k)
      }
      // Sails, palms and other big parts belong to their room and come with it.
      if (a.cels.some(c => Math.max(c.w, c.h) * c.k > 230)) a.late = 0
      cast.actors.push(a)
    }
    // Drawings that several share are painted once for all of them.
    const users = new Map()
    for (const a of cast.actors) for (const c of a.cels) users.set(c, (users.get(c) ?? 0) + 1)
    const pool = { room, n: 1, beats: [{ x: 0, y: 0 }], cels: [], lots: new Map(), still: false }
    for (const a of cast.actors) {
      for (const c of a.cels) if (users.get(c) > 1) { c.pool = pool; if (!pool.cels.includes(c)) pool.cels.push(c) }
      a.cels = a.cels.filter(c => !c.pool)
    }
    cast.sets = pool.cels.length ? [pool, ...cast.actors] : cast.actors
    // The veil says how far away the room is wherever it ever hides somebody. It was kept as steps from dot to dot.
    const cloth = new Uint16Array(veilSize / 2)
    for (let i = 0, last = 0; i < cloth.length; i++) { if (i % 1024 === 0) last = 65535; last = (last + u16(veil + i * 2)) & 65535; cloth[i] = last }
    const rows = new Uint16Array(cast.blocks)
    for (let i = 0; i < rows.length; i++) rows[i] = u16(index + i * 2)
    cast.keep = { cloth, rows }
    casts.push(cast)
  }

  const place = (ink, data) => { const n = data.length * 2, at = ink.blood_alloc(n, 16) >>> 0; new Uint16Array(ink.memory.buffer, at, data.length).set(data); return at }

  /** The drawings of one actor shared out over a few pictures, for one zoom. */
  function lots(a, zoom) {
    let list = a.lots.get(zoom)
    if (list) return list
    list = []
    let lot = null
    const f = a.beats[0], r = a.room
    // A drawing that nobody ever sees comes without any dots.
    for (const main of a.cels) for (const c of [main.shade, main]) if (c?.w) {
      const s = zoom * c.k, px = (r.x + f.x + c.ox) * zoom, py = (r.y + f.y + c.oy) * zoom
      // What stays in one place is painted to fall exactly on the dots of the screen.
      const fx = a.still ? px - Math.floor(px) : 0, fy = a.still ? py - Math.floor(py) : 0
      const w = Math.ceil(c.w * s + fx), h = Math.ceil(c.h * s + fy)
      if (!lot || lot.dots + w * h > LOT) list.push(lot = { a, zoom, parts: [], dots: 0, asked: false, pic: null, used: 0 })
      lot.parts.push({ c, lot, w, h, fx, fy, x: 0, y: 0 })
      lot.dots += (w + GAP) * (h + GAP)
    }
    for (const l of list) {
      const wide = Math.max(Math.ceil(Math.sqrt(l.dots) * 1.1), ...l.parts.map(p => p.w + GAP))
      let x = 0, y = 0, row = 0
      for (const p of l.parts) {
        if (x + p.w + GAP > wide) { x = 0; y += row; row = 0 }
        p.x = x; p.y = y
        x += p.w + GAP; row = Math.max(row, p.h + GAP)
      }
      l.w = wide; l.h = y + row
    }
    a.lots.set(zoom, list)
    return list
  }
  const lotOf = (a, zoom, c) => lots(c.pool ?? a, zoom).find(l => l.parts.some(p => p.c === c))

  /** Everything a worker needs to paint a picture. */
  function order(lot) {
    lot.asked = true
    return { do: 'cels', w: lot.w, h: lot.h, list: lot.parts.map(p => ({ x: p.x, y: p.y, w: p.w, h: p.h, fx: p.fx, fy: p.fy, zoom: lot.zoom * p.c.k, paints: p.c.paints, cover: p.c.cover, lines: p.c.lines, cw: p.c.cw, ch: p.c.ch, cell: p.c.cell, kind: p.c.kind })) }
  }
  function got(lot, pic) {
    lot.asked = false
    lot.pic = pic
    lot.used = performance.now()
    dots += lot.w * lot.h
    pictures.add(lot)
    for (const p of lot.parts) p.c.pics.push(p)
  }
  function drop(lot) {
    dots -= lot.w * lot.h
    pictures.delete(lot)
    lot.pic.close()
    lot.pic = null
    for (const p of lot.parts) p.c.pics.splice(p.c.pics.indexOf(p), 1)
  }
  function tidy() {
    if (dots <= MOST) return
    for (const l of [...pictures].filter(l => l.zoom !== base).sort((p, q) => p.used - q.used)) { if (dots <= MOST * 0.8) break; if (performance.now() - l.used > 400) drop(l) }
  }

  const tick = now => clock ?? Math.floor(now / BEAT)
  const on = (a, box) => a.room.x + a.box[0] < box[2] && a.room.x + a.box[2] > box[0] && a.room.y + a.box[1] < box[3] && a.room.y + a.box[3] > box[1]

  /** The pictures wanted next, with how much they are wanted: the smaller the number the more. */
  function wanted(zoom, box, now, calm) {
    const jobs = []
    const t = calm ? 0 : tick(now)
    for (const cast of casts) for (const a of cast.actors) {
      if (!on(a, box) || a.mote && zoom < FINE) continue
      let last = null
      for (let j = 0; j < (calm ? 1 : Math.min(AHEAD, a.n)); j++) {
        const c = a.beats[(t + j) % a.n].cel
        if (c === last) continue
        last = c
        for (const q of [c, c.shade]) if (q?.w) {
          const lot = lotOf(a, zoom, q)
          lot.used = now
          if (!lot.pic && !lot.asked && !jobs.some(e => e[1] === lot)) jobs.push([j < 2 ? 0.5 : 1.5, lot])
        }
      }
    }
    return jobs
  }
  /** Those for the first look, which stay for good. */
  function first(zoom) {
    base = zoom
    for (const cast of casts) for (const a of cast.sets) for (const l of lots(a, zoom)) if (!l.pic && !l.asked) return l
    return null
  }

  /** The drawing `c` as it was painted nearest to this zoom. */
  function best(c, zoom) {
    let b = null, far = 1e9
    for (const p of c.pics) { const d = Math.abs(Math.log(p.lot.zoom / zoom)); if (d < far) { far = d; b = p } }
    return b
  }

  /** Makes the canvas for one drawing at a time large enough and puts the drawing on it. */
  function scratch(p) {
    for (const q of [cut.canvas, mask.canvas]) if (q.width < p.w || q.height < p.h) { q.width = Math.max(q.width, p.w); q.height = Math.max(q.height, p.h) }
    cut.globalAlpha = 1
    cut.globalCompositeOperation = 'copy'
    cut.drawImage(p.lot.pic, p.x, p.y, p.w, p.h, 0, 0, p.w, p.h)
  }

  /** Cuts away what the room hides of the drawing. */
  function veiled(cast, p, b, shade) {
    if (!cast.cloth) { cast.cloth = place(ink, cast.keep.cloth); cast.index = place(ink, cast.keep.rows); cast.keep = null }
    const n = p.w * p.h * 4
    if (n > maskRoom) { if (maskAt) ink.blood_free(maskAt, maskRoom); maskRoom = n * 2; maskAt = ink.blood_alloc(maskRoom, 16) >>> 0; new Uint8Array(ink.memory.buffer, maskAt, maskRoom).fill(0) }
    const each = 1 / p.lot.zoom
    ink.ink_hide(maskAt, n, p.w, p.h, each, b.x + p.c.ox - p.fx * each, b.y + p.c.oy - p.fy * each, b.y, b.deep, shade ? 1 : 0, cast.index, cast.blocks, cast.cloth, cast.dots, cast.across)
    mask.putImageData(new ImageData(new Uint8ClampedArray(ink.memory.buffer, maskAt, n).slice(), p.w, p.h), 0, 0)
    cut.globalCompositeOperation = 'destination-out'
    cut.drawImage(mask.canvas, 0, 0, p.w, p.h, 0, 0, p.w, p.h)
  }

  function lay(screen, cast, a, b, c, shade, zoom, ox, oy, still) {
    const hid = (shade ? b.hid >> 2 : b.hid) & 3
    if (hid === 2 || !c.w) return true
    const p = best(c, zoom)
    if (!p) return false
    const s = zoom / p.lot.zoom
    p.lot.used = performance.now()
    let x = ox + (a.room.x + b.x + c.ox) * zoom - p.fx * s, y = oy + (a.room.y + b.y + c.oy) * zoom - p.fy * s
    if (still && a.still) { x = Math.round(x); y = Math.round(y) }
    // Somebody who walks out of the sun turns a little darker and cooler.
    const dim = shade ? 0 : (b.hid >> 4 & 7) / 7
    if (hid === 1 && ink || dim) {
      scratch(p)
      if (dim) { cut.globalCompositeOperation = 'source-atop'; cut.globalAlpha = 0.34 * dim; cut.fillStyle = '#2a2150'; cut.fillRect(0, 0, p.w, p.h); cut.globalAlpha = 1 }
      if (hid === 1 && ink) veiled(cast, p, b, shade)
      screen.drawImage(cut.canvas, 0, 0, p.w, p.h, x, y, p.w * s, p.h * s)
    } else screen.drawImage(p.lot.pic, p.x, p.y, p.w, p.h, x, y, p.w * s, p.h * s)
    return true
  }

  /** Lays everybody on the screen: first the shadows they carry, then themselves, the furthest first. */
  function paint(screen, zoom, ox, oy, box, still, now, calm) {
    if (clock !== null) now = clock * BEAT
    const t = calm ? 0 : tick(now)
    for (const cast of casts) {
      const r = cast.room
      if (r.time < 1) continue
      r.full ??= now
      const list = []
      for (const a of cast.actors) {
        if (!on(a, box) || a.mote && zoom < FINE) continue
        const b = a.beats[t % a.n], seen = a.mote ? Math.min(1, (zoom - FINE) / (FULL - FINE)) : 1, here = Math.min(1, Math.max(0, (now - r.full - a.late) / 600))
        if (here > 0) list.push([a, b, (calm ? 1 : here) * seen])
      }
      list.sort((p, q) => q[1].deep - p[1].deep)
      screen.imageSmoothingEnabled = true
      screen.imageSmoothingQuality = 'high'
      for (const [a, b, here] of list) if (b.cel.shade) { screen.globalAlpha = here; lay(screen, cast, a, b, b.cel.shade, true, zoom, ox, oy, still) }
      for (const [a, b, here] of list) { screen.globalAlpha = here; lay(screen, cast, a, b, b.cel, false, zoom, ox, oy, still) }
      screen.globalAlpha = 1
    }
  }

  return {
    open, wanted, first, order, got, tidy, paint, tick,
    use(instance) { ink = instance },
    get size() { return casts.length },
    /** For tests and films: whether everybody in view is drawn, at exactly this size. */
    settled(zoom, box, now) {
      const t = tick(now)
      return casts.every(cast => cast.actors.every(a => {
        if (cast.room.time < 1 || !on(a, box) || a.mote && zoom < FINE) return true
        const b = a.beats[t % a.n], there = (c, hid) => !c?.w || hid === 2 || c.pics.some(p => p.lot.zoom === zoom)
        return there(b.cel, b.hid & 3) && there(b.cel.shade, b.hid >> 2 & 3)
      }))
    },
    /** For tests and films: holds the clock at one beat, or lets it go again. */
    hold(at) { clock = at },
    /** For tests: where somebody of a room is at a beat. */
    where(name, i, at) { const c = casts.find(c => c.room.name === name), a = c.actors[i], b = a.beats[at % a.n]; return { x: c.room.x + b.x, y: c.room.y + b.y, hid: b.hid, n: a.n } },
    state: () => ({ casts: casts.length, actors: casts.reduce((n, c) => n + c.actors.length, 0), pictures: pictures.size, dots, waiting: casts.reduce((n, c) => n + c.sets.reduce((m, a) => m + [...a.lots.values()].flat().filter(l => l.asked).length, 0), 0) })
  }
})()
