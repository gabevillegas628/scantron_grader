/* Reads Scantron 882-E (side 1) sheets from a grayscale page image.
   Sheet coordinates: u = distance right of the black timing marks, v = question row,
   both in units of one row spacing. Question n sits at v = n; the KEY row is v = 0. */
const Omr = (() => {
  const COL_U = [3.373, 5.355, 7.355, 9.325, 11.29];
  const BLOCKS = [[20.66, -4.71], [20.66, 53.09]];
  const TICKS = new Set([-5, -4, -3, -2]); for (let i = 1; i <= 49; i++) TICKS.add(i);
  const TS = 12, TW = 18, TH = 10;             // template samples per unit, half sizes below
  const RECT = { u0: -2.2, v0: -8, w: 25, h: 63, s: 24 };
  let TPL = null, REF_BASE = null;
  const setTemplate = t => { TPL = t.tpl; REF_BASE = t.base; };

  // Flatten uneven lighting: divide by the local paper brightness. Returns ink 0..255.
  function toInk(g, w, h) {
    const B = Math.max(24, Math.round(Math.max(w, h) / 40));
    const bw = Math.ceil(w / B), bh = Math.ceil(h / B);
    let bg = new Float32Array(bw * bh);
    const hist = new Uint32Array(256);
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      hist.fill(0); let n = 0;
      const x1 = Math.min(w, (bx + 1) * B), y1 = Math.min(h, (by + 1) * B);
      for (let y = by * B; y < y1; y += 2) for (let x = bx * B; x < x1; x += 2) { hist[g[y * w + x]]++; n++; }
      let c = 0, v = 255; for (; v > 0; v--) { c += hist[v]; if (c >= n * 0.25) break; }
      bg[by * bw + bx] = v;
    }
    // A block that is mostly ink borrows its brightness from its neighbours.
    const m = new Float32Array(bw * bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const a = [];
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < bw && Y < bh) a.push(bg[Y * bw + X]);
      }
      a.sort((p, q) => p - q);
      m[y * bw + x] = Math.max(bg[y * bw + x], a[Math.floor(a.length * 0.6)], 40);
    }
    bg = m;
    const ink = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const fy = Math.min(bh - 1, Math.max(0, (y + 0.5) / B - 0.5)), y0 = Math.floor(fy), y1 = Math.min(bh - 1, y0 + 1), ty = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = Math.min(bw - 1, Math.max(0, (x + 0.5) / B - 0.5)), x0 = fx | 0, x1 = x0 + 1 < bw ? x0 + 1 : x0, tx = fx - x0;
        const b = (bg[y0 * bw + x0] * (1 - tx) + bg[y0 * bw + x1] * tx) * (1 - ty) + (bg[y1 * bw + x0] * (1 - tx) + bg[y1 * bw + x1] * tx) * ty;
        const r = 1 - g[y * w + x] / b;
        ink[y * w + x] = r <= 0 ? 0 : r * 255;
      }
    }
    return ink;
  }

  function components(ink, w, h, thr) {
    const lab = new Uint8Array(w * h), stack = new Int32Array(w * h), out = [];
    for (let i = 0; i < w * h; i++) {
      if (lab[i] || ink[i] < thr) continue;
      let sp = 0, n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
      stack[sp++] = i; lab[i] = 1;
      while (sp) {
        const p = stack[--sp], x = p % w, y = (p / w) | 0;
        n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
        if (x > 0 && !lab[p - 1] && ink[p - 1] >= thr) { lab[p - 1] = 1; stack[sp++] = p - 1; }
        if (x < w - 1 && !lab[p + 1] && ink[p + 1] >= thr) { lab[p + 1] = 1; stack[sp++] = p + 1; }
        if (y > 0 && !lab[p - w] && ink[p - w] >= thr) { lab[p - w] = 1; stack[sp++] = p - w; }
        if (y < h - 1 && !lab[p + w] && ink[p + w] >= thr) { lab[p + w] = 1; stack[sp++] = p + w; }
      }
      if (n < 20 || n > 20000) continue;
      const cx = sx / n, cy = sy / n, a = sxx / n - cx * cx + 1 / 12, c = syy / n - cy * cy + 1 / 12, b = sxy / n - cx * cy;
      const t = Math.sqrt((a - c) * (a - c) / 4 + b * b), l1 = (a + c) / 2 + t, l2 = Math.max(1 / 12, (a + c) / 2 - t);
      const L = Math.sqrt(12 * l1), W = Math.sqrt(12 * l2), ang = 0.5 * Math.atan2(2 * b, a - c);
      out.push({ x: cx, y: cy, n, L, W, dx: Math.cos(ang), dy: Math.sin(ang), solid: n / (L * W) });
    }
    return out;
  }

  // Find columns of evenly spaced timing marks; one per sheet on the page.
  function tickColumns(comps) {
    const c = comps.filter(k => k.L >= 14 && k.L / k.W > 3 && k.L / k.W < 16 && k.solid > 0.75);
    const used = new Set(), cols = [];
    for (let tries = 0; tries < 8; tries++) {
      let best = null;
      for (let i = 0; i < c.length; i += 1) {
        const s = c[i]; if (used.has(s) || s.seen === tries) continue;
        const chain = [s]; s.seen = tries;
        for (const dir of [1, -1]) {
          let cur = s, stepx = -s.dy * dir * s.L * 0.82, stepy = s.dx * dir * s.L * 0.82, known = false;
          for (;;) {
            let nb = null, nd = 1e9, nk = 1;
            for (let k = 1; k <= 3 && !nb; k++) {
              const px = cur.x + stepx * k, py = cur.y + stepy * k, tol = s.L * (known ? 0.18 : 0.28);
              for (const q of c) {
                if (used.has(q) || q === cur) continue;
                const d = Math.hypot(q.x - px, q.y - py);
                if (d < tol && d < nd && Math.abs(q.L / cur.L - 1) < 0.25 && Math.abs(q.dx * cur.dx + q.dy * cur.dy) > 0.98) { nb = q; nd = d; nk = k; }
              }
            }
            if (!nb || chain.includes(nb)) break;
            const f = known ? 0.3 : 1;
            stepx += f * ((nb.x - cur.x) / nk - stepx); stepy += f * ((nb.y - cur.y) / nk - stepy); known = true;
            nb.seen = tries; dir > 0 ? chain.push(nb) : chain.unshift(nb); cur = nb;
          }
        }
        if (!best || chain.length > best.length) best = chain;
      }
      if (!best || best.length < 25) break;
      best.forEach(q => used.add(q)); cols.push(best);
    }
    return cols;
  }

  function indexTicks(chain) {
    const n = chain.length, steps = [];
    for (let i = 1; i < n; i++) steps.push(Math.hypot(chain[i].x - chain[i - 1].x, chain[i].y - chain[i - 1].y));
    const p = steps.slice().sort((a, b) => a - b)[Math.floor(steps.length / 2)];
    const k = [0]; for (let i = 1; i < n; i++) k.push(k[i - 1] + Math.max(1, Math.round(steps[i - 1] / p)));
    const last = k[n - 1]; let best = null;
    for (const flip of [false, true]) for (let s = -8; s <= 55; s++) {
      const idx = k.map(q => s + (flip ? last - q : q));
      const have = new Set(idx); let sc = 0;
      for (const i of have) sc += TICKS.has(i) ? 1 : -2;
      const lo = Math.min(...idx), hi = Math.max(...idx);
      for (let i = lo; i <= hi; i++) if (TICKS.has(i) && !have.has(i)) sc -= 0.5;
      if (!best || sc > best.sc) best = { sc, idx };
    }
    return { pitch: p, ...best };
  }

  function solve(A, b) {
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let i = 0; i < n; i++) {
      let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
      [M[i], M[p]] = [M[p], M[i]]; if (Math.abs(M[i][i]) < 1e-12) return null;
      for (let r = 0; r < n; r++) if (r !== i) { const f = M[r][i] / M[i][i]; for (let c = i; c <= n; c++) M[r][c] -= f * M[i][c]; }
    }
    return M.map((r, i) => r[n] / r[i]);
  }
  function lsq(rows, y, wt) {
    const n = rows[0].length, A = Array.from({ length: n }, () => new Array(n).fill(0)), b = new Array(n).fill(0);
    rows.forEach((r, k) => { for (let i = 0; i < n; i++) { b[i] += wt[k] * r[i] * y[k]; for (let j = 0; j < n; j++) A[i][j] += wt[k] * r[i] * r[j]; } });
    for (let i = 0; i < n; i++) A[i][i] += 1e-6;
    return solve(A, b);
  }
  function homography(src, dst) {
    const A = [], b = [];
    src.forEach(([u, v], i) => { const [x, y] = dst[i];
      A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); b.push(x); A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); b.push(y); });
    return solve(A, b);
  }
  const applyH = (H, u, v) => { const d = H[6] * u + H[7] * v + 1; return [(H[0] * u + H[1] * v + H[2]) / d, (H[3] * u + H[4] * v + H[5]) / d]; };

  function locate(chain, comps) {
    const t = indexTicks(chain);
    if (t.sc < 22) return null;
    // Straight line fit of the timing marks: position = origin + v * step.
    const r = t.idx.map(i => [1, i]), one = t.idx.map(() => 1);
    const [ox, vx] = lsq(r, chain.map(c => c.x), one), [oy, vy] = lsq(r, chain.map(c => c.y), one);
    // Right-hand direction: a sheet is never mirrored, so it is the step turned a quarter turn.
    // The marks' own long axis gives the true direction if the page is slightly sheared.
    let ax = 0, ay = 0; for (const c of chain) { const s = c.dx * vy - c.dy * vx > 0 ? 1 : -1; ax += s * c.dx; ay += s * c.dy; }
    const p = Math.hypot(vx, vy), al = Math.hypot(ax, ay), ux = ax / al * p, uy = ay / al * p;
    const guess = (u, v) => [ox + v * vx + u * ux, oy + v * vy + u * uy];
    const found = BLOCKS.map(([u, v]) => {
      const [x, y] = guess(u, v); let b = null, bd = p * 3;
      for (const c of comps) {
        const d = Math.hypot(c.x - x, c.y - y);
        if (d < bd && c.solid > 0.8 && c.L > p * 0.9 && c.L < p * 1.5 && c.L / c.W < 2.1) { b = c; bd = d; }
      }
      return b;
    });
    const at = v => [ox + v * vx, oy + v * vy];
    let H;
    if (found[0] && found[1]) H = homography([[0, 1], [0, 49], ...BLOCKS], [at(1), at(49), [found[0].x, found[0].y], [found[1].x, found[1].y]]);
    else H = [ux, vx, ox, uy, vy, oy, 0, 0];
    return { H, warp: null, pitch: p, ticks: chain.length, blocks: found.filter(Boolean).length };
  }

  const basis = (u, v) => { const a = (u - 7) / 5, b = (v - 25) / 25; return [1, a, b, a * b, b * b, b * b * b]; };
  function mapper(loc) {
    const { H, warp } = loc;
    return (u, v) => {
      if (warp) { const f = basis(Math.max(-1, Math.min(14, u)), Math.max(-1, Math.min(52, v))); let du = 0, dv = 0; for (let i = 0; i < f.length; i++) { du += warp[0][i] * f[i]; dv += warp[1][i] * f[i]; } u += du; v += dv; }
      return applyH(H, u, v);
    };
  }
  function sampler(img, w, h) {
    return (x, y) => {
      if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) return 0;
      const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
      return (img[i] * (1 - fx) + img[i + 1] * fx) * (1 - fy) + (img[i + w] * (1 - fx) + img[i + w + 1] * fx) * fy;
    };
  }
  // One bubble resampled to a TW x TH grid.
  function patch(S, M, u, v, out) {
    // The map is locally flat, so three corners are enough.
    const [x0, y0] = M(u - 0.75, v - TH / 24), [x1, y1] = M(u + 0.75, v - TH / 24), [x2, y2] = M(u - 0.75, v + TH / 24);
    for (let j = 0, k = 0; j < TH; j++) for (let i = 0; i < TW; i++, k++) {
      const a = (i + 0.5) / TW, b = (j + 0.5) / TH;
      out[k] = S(x0 + a * (x1 - x0) + b * (x2 - x0), y0 + a * (y1 - y0) + b * (y2 - y0));
    }
    return out;
  }
  function ncc(a, t) {
    let ma = 0; for (const x of a) ma += x; ma /= a.length;
    let s = 0, sa = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - ma; s += d * t[i]; sa += d * d; }
    return sa < 1 ? 0 : s / Math.sqrt(sa);
  }

  // Slide the printed bubble shapes over the page to correct for curl, stretch and skew.
  function refine(loc, S) {
    if (!TPL) return 0;
    const buf = new Float32Array(TW * TH), tz = TPL.map(t => { const m = t.reduce((a, b) => a + b) / t.length, z = t.map(x => x - m), n = Math.sqrt(z.reduce((a, b) => a + b * b, 0)); return z.map(x => x / n); });
    let q = 0;
    for (let pass = 0; pass < 3; pass++) {
      const M = mapper(loc), R = pass === 0 ? 0.6 : pass === 1 ? 0.25 : 0.12, st = pass === 0 ? 0.12 : pass === 1 ? 0.0833 : 0.04;
      const rows = [], du = [], dv = [], wt = [], qs = [];
      for (let c = 0; c < 5; c++) for (let band = 0; band < 7; band++) {
        const v0 = 1 + band * 7, vs = pass === 0 ? [0, 2, 4, 6] : [0, 1, 2, 3, 4, 5, 6];
        let best = -1, bu = 0, bv = 0;
        for (let a = -R; a <= R + 1e-6; a += st) for (let b = -Math.min(R, 0.4); b <= Math.min(R, 0.4) + 1e-6; b += st) {
          const r = vs.map(k => ncc(patch(S, M, COL_U[c] + a, v0 + k + b, buf), tz[c])).sort((x, y) => y - x);
          const n = Math.ceil(r.length * 0.7); let s = 0; for (let i = 0; i < n; i++) s += r[i]; s /= n;
          if (s > best) { best = s; bu = a; bv = b; }
        }
        rows.push(basis(COL_U[c], v0 + 3)); du.push(bu); dv.push(bv); wt.push(Math.max(0, best - 0.3) ** 2 + 1e-6); qs.push(best);
      }
      // Drop patches that disagree with the overall trend, then refit.
      for (let k = 0; k < 2; k++) {
        const fu = lsq(rows, du, wt), fv = lsq(rows, dv, wt); if (!fu || !fv) return 0;
        if (k === 0) rows.forEach((r, i) => { const e = Math.hypot(du[i] - r.reduce((s, x, j) => s + x * fu[j], 0), dv[i] - r.reduce((s, x, j) => s + x * fv[j], 0)); if (e > 0.2) wt[i] *= 0.02; });
        else loc.warp = loc.warp ? [loc.warp[0].map((x, i) => x + fu[i]), loc.warp[1].map((x, i) => x + fv[i])] : [fu, fv];
      }
      q = qs.sort((a, b) => a - b)[Math.floor(qs.length / 2)];
    }
    return q;
  }

  // Average ink inside each bubble's marking area, less what is printed there.
  function measure(loc, S) {
    const M = mapper(loc), buf = new Float32Array(TW * TH), raw = [];
    for (let v = 0; v <= 50; v++) raw.push(COL_U.map(u => {
      patch(S, M, u, v, buf);
      // Best 6-line window, so a mark drawn a little high or low still counts in full.
      const line = []; for (let j = 0; j < TH; j++) { let s = 0; for (let i = 1; i < TW - 1; i++) s += buf[j * TW + i]; line.push(s); }
      let best = 0; for (let j = 0; j + 6 <= TH; j++) best = Math.max(best, line.slice(j, j + 6).reduce((a, b) => a + b));
      return best / (6 * (TW - 2) * 255);
    }));
    const pct = (a, p) => a.slice().sort((x, y) => x - y)[Math.floor((a.length - 1) * p)];
    const p25 = COL_U.map((_, c) => pct(raw.slice(1).map(r => r[c]), 0.25));
    const ref = REF_BASE || p25, k = pct(p25.map((b, c) => b / ref[c]), 0.5);
    const base = p25.map((b, c) => Math.min(b, ref[c] * k * 1.25));
    return { score: raw.map(r => r.map((x, c) => Math.max(0, x - base[c]))), base };
  }

  /* Turn ink into answers. flag: '' sure, 'faint', 'erasure', 'multi', 'blank' */
  function decide(score) {
    const tops = score.slice(1).map(r => Math.max(...r)).filter(x => x > 0.09).sort((a, b) => a - b);
    const full = tops.length >= 3 ? tops[Math.floor(tops.length / 2)] : 0.25;
    // Most bubbles are empty, so the 70th percentile of all of them is this sheet's smudge level.
    const all = score.slice(1).flat().sort((a, b) => a - b), noise = all[Math.floor(all.length * 0.7)];
    const lo = Math.max(0.025, noise * 2.5, full * 0.2), hi = Math.max(0.07, full * 0.45);
    return score.map(r => {
      const top = Math.max(...r), marks = [], weak = [];
      r.forEach((x, c) => { if (x >= hi && x >= top * 0.5) marks.push(c); else if (x >= lo) weak.push(c); });
      let flag = '';
      if (!marks.length) {
        const second = r.slice().sort((a, b) => b - a)[1], best = r.indexOf(top);
        if (weak.length) { marks.push(best); if (second > top * 0.3 || top < lo * 1.3 || top < full * 0.35) flag = 'faint'; }
        else if (top > Math.max(0.012, noise * 1.5) && top > second * 2.5) { marks.push(best); flag = 'faint'; }
        else flag = 'blank';
      }
      else if (weak.length) flag = 'erasure';
      else if (marks.length > 1) flag = 'multi';
      return { marks: marks.map(c => 'ABCDE'[c]).join(''), flag };
    });
  }

  function rectify(loc, S) {
    const M = mapper(loc), W = RECT.w * RECT.s, H = RECT.h * RECT.s, out = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const [X, Y] = M(RECT.u0 + (x + 0.5) / RECT.s, RECT.v0 + (y + 0.5) / RECT.s); out[y * W + x] = 255 - S(X, Y); }
    return { w: W, h: H, data: out };
  }

  function analyze(g, w, h) {
    const ink = toInk(g, w, h), S = sampler(ink, w, h), sheets = [];
    let comps, cols = [];
    for (const thr of [115, 80, 160]) { comps = components(ink, w, h, thr); cols = tickColumns(comps); if (cols.length) break; }
    for (const col of cols) {
      const loc = locate(col, comps); if (!loc) continue;
      const quality = refine(loc, S);
      if (TPL && quality < 0.45) { sheets.push({ rejected: true, quality }); continue; }
      const m = measure(loc, S), d = decide(m.score), [cx, cy] = applyH(loc.H, 8, 25);
      sheets.push({ quality, pitch: loc.pitch, ticks: loc.ticks, blocks: loc.blocks, score: m.score, base: m.base, rows: d.slice(1), keyMark: d[0].marks.includes('E') && d[0].flag !== 'faint', rect: rectify(loc, S), cx, cy, loc });
    }
    sheets.sort((a, b) => a.rejected || b.rejected ? 0 : Math.abs(a.cy - b.cy) > Math.abs(a.cx - b.cx) ? a.cy - b.cy : a.cx - b.cx);
    return sheets;
  }
  return { analyze, setTemplate, decide, COL_U, RECT, _: { toInk, sampler, components, tickColumns, locate, mapper, patch, measure, TW, TH } };
})();
if (typeof module !== 'undefined') module.exports = Omr;
