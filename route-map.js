(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const W = 1360;
  const H = 980;
  const TILE_PX = 512; // 2x Retina Amap tile size (256 logical px)
  const MIN_ZOOM = 3;
  const MAX_ZOOM = 16;

  const MODE_STYLE = {
    ground: { color: '#0b7275', dash: '', label: '市區／接駁路線', width: 7.5 },
    rail:   { color: '#1b5e8a', dash: '18 11', label: '鐵路路線', width: 8 },
    flight: { color: '#c2540a', dash: '16 10', label: '航班航線', width: 7 }
  };

  function el(tag, attrs, parent) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) node.setAttribute(k, String(v));
      }
    }
    if (parent) parent.appendChild(node);
    return node;
  }

  function mercX(lng) {
    return (lng + 180) / 360;
  }

  function mercY(lat) {
    const rad = Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180;
    return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2;
  }

  function invMercY(y) {
    const n = Math.PI - 2 * Math.PI * y;
    return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  }

  function niceDistance(meters) {
    const steps = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000];
    let best = steps[0];
    for (const s of steps) {
      if (s <= meters * 1.15) best = s;
    }
    return best;
  }

  function formatDist(meters) {
    return meters >= 1000 ? `${meters / 1000} km` : `${meters} m`;
  }

  function buildCurvePath(p1, p2, mode) {
    if (mode !== 'flight') {
      return `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} L ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
    }
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const dist = Math.hypot(dx, dy);
    const lift = Math.min(180, dist * 0.22);
    let nx = -dy / (dist || 1);
    let ny = dx / (dist || 1);
    if (ny > 0) { nx = -nx; ny = -ny; }
    const cx = (p1.x + p2.x) / 2 + nx * lift;
    const cy = (p1.y + p2.y) / 2 + ny * lift;
    return `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }

  function computeViewport(stops) {
    const mxArr = stops.map(s => mercX(s.lng));
    const myArr = stops.map(s => mercY(s.lat));
    const minMx = Math.min(...mxArr);
    const maxMx = Math.max(...mxArr);
    const minMy = Math.min(...myArr);
    const maxMy = Math.max(...myArr);
    const midMx = (minMx + maxMx) / 2;
    const midMy = (minMy + maxMy) / 2;
    const spanX = maxMx - minMx;
    const spanY = maxMy - minMy;

    let z = 14;
    if (spanX >= 1e-7 || spanY >= 1e-7) {
      z = MIN_ZOOM;
      for (let cand = MAX_ZOOM; cand >= MIN_ZOOM; cand--) {
        const world = TILE_PX * Math.pow(2, cand);
        if (spanX * world <= W * 0.64 && spanY * world <= H * 0.58) {
          z = cand;
          break;
        }
      }
    }

    const world = TILE_PX * Math.pow(2, z);
    const left = midMx * world - W / 2;
    const top = midMy * world - H / 2;
    const centerLat = invMercY(midMy);

    return {
      z,
      world,
      left,
      top,
      centerLat,
      project(lat, lng) {
        return {
          x: mercX(lng) * world - left,
          y: mercY(lat) * world - top
        };
      }
    };
  }

  function initPlayer(section, mapIndex) {
    const raw = section.dataset.route;
    if (!raw) return;
    let cfg;
    try {
      cfg = JSON.parse(raw);
    } catch {
      return;
    }

    const stops = cfg.stops || [];
    if (!stops.length) return;
    const mode = cfg.mode || 'ground';
    const style = MODE_STYLE[mode] || MODE_STYLE.ground;

    const mapEl = section.querySelector('.rmap');
    const stepsEl = section.querySelector('.rsteps');
    const statusEl = section.querySelector('.rstatus');
    const playBtn = section.querySelector('.rplay');
    const prevBtn = section.querySelector('.rprev');
    const nextBtn = section.querySelector('.rnext');
    if (!mapEl || !stepsEl) return;

    const vp = computeViewport(stops);
    const stopPts = stops.map(s => vp.project(s.lat, s.lng));

    const dayMatch = location.pathname.match(/day-\d{2}/);
    const imgSrc = cfg.img
      ? `../maps/${cfg.img}`
      : (dayMatch ? `../maps/${dayMatch[0]}-${mapIndex + 1}.png` : '');

    // Build exact 1360x980 aligned layers inside .rmap
    mapEl.innerHTML = '';

    if (imgSrc) {
      const baseImg = document.createElement('img');
      baseImg.className = 'rbase';
      baseImg.src = imgSrc;
      baseImg.width = W;
      baseImg.height = H;
      baseImg.alt = section.querySelector('h2')?.textContent || '路線圖';
      baseImg.decoding = 'async';
      mapEl.appendChild(baseImg);
    }

    const svg = el('svg', {
      class: 'rsvg',
      viewBox: `0 0 ${W} ${H}`,
      preserveAspectRatio: 'none',
      'aria-hidden': 'true'
    }, mapEl);

    const routesG = el('g', { class: 'map-routes' }, svg);
    const segPaths = [];
    const segChevrons = [];

    for (let i = 0; i < stopPts.length - 1; i++) {
      const d = buildCurvePath(stopPts[i], stopPts[i + 1], mode);
      el('path', {
        d,
        fill: 'none',
        stroke: '#ffffff',
        'stroke-width': style.width + 8,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        opacity: 0.94
      }, routesG);

      const seg = el('path', {
        d,
        fill: 'none',
        stroke: style.color,
        'stroke-width': style.width,
        'stroke-dasharray': style.dash,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        opacity: 0.58
      }, routesG);
      segPaths.push(seg);

      const len = seg.getTotalLength();
      if (len > 48) {
        const mid = seg.getPointAtLength(len * 0.52);
        const ahead = seg.getPointAtLength(Math.min(len, len * 0.52 + 10));
        const ang = Math.atan2(ahead.y - mid.y, ahead.x - mid.x) * 180 / Math.PI;
        const chev = el('path', {
          d: 'M -10 -8 L 10 0 L -10 8 Z',
          fill: style.color,
          stroke: '#ffffff',
          'stroke-width': 2.5,
          transform: `translate(${mid.x.toFixed(1)} ${mid.y.toFixed(1)}) rotate(${ang.toFixed(1)})`,
          opacity: 0.72
        }, routesG);
        segChevrons.push(chev);
      } else {
        segChevrons.push(null);
      }
    }

    // HUD: mode legend + scale bar
    const hudG = el('g', { class: 'map-hud' }, svg);
    el('rect', {
      x: 22, y: 22, width: 256, height: 52, rx: 14,
      fill: 'rgba(255,255,255,0.94)', stroke: '#bfd6e0', 'stroke-width': 2
    }, hudG);
    el('line', {
      x1: 42, y1: 48, x2: 86, y2: 48,
      stroke: style.color,
      'stroke-width': 6.5,
      'stroke-dasharray': style.dash,
      'stroke-linecap': 'round'
    }, hudG);
    const legendTxt = el('text', {
      x: 100, y: 56,
      fill: '#133047',
      'font-size': 22,
      'font-weight': 700
    }, hudG);
    legendTxt.textContent = style.label;

    // Bottom-left scale bar (adjusted for 2x physical tile pixels)
    const metersPerPx = (156543.03392 * Math.cos(vp.centerLat * Math.PI / 180) / Math.pow(2, vp.z)) / 2;
    const distMeters = niceDistance(metersPerPx * 170);
    const barPx = Math.max(76, Math.min(240, Math.round(distMeters / metersPerPx)));
    const sy = H - 30;
    el('rect', {
      x: 22, y: sy - 38, width: barPx + 44, height: 48, rx: 12,
      fill: 'rgba(255,255,255,0.92)', stroke: '#bfd6e0', 'stroke-width': 2
    }, hudG);
    el('path', {
      d: `M 44 ${sy - 13} V ${sy - 3} H ${44 + barPx} V ${sy - 13}`,
      fill: 'none', stroke: '#133047', 'stroke-width': 3.5
    }, hudG);
    const scaleTxt = el('text', {
      x: 44 + barPx / 2, y: sy - 16,
      fill: '#133047', 'font-size': 20, 'font-weight': 700, 'text-anchor': 'middle'
    }, hudG);
    scaleTxt.textContent = formatDist(distMeters);

    // Pins layer (exact percentage match to 1360x980)
    const pinsLayer = document.createElement('div');
    pinsLayer.className = 'rpins';
    mapEl.appendChild(pinsLayer);

    const pinGroups = [];
    stops.forEach((s, i) => {
      const pt = stopPts[i];
      const existing = pinGroups.find(g => Math.hypot(g.pt.x - pt.x, g.pt.y - pt.y) < 22);
      if (existing) {
        existing.indices.push(i);
      } else {
        pinGroups.push({
          name: s.name,
          preferredPos: s.pos || null,
          pt,
          indices: [i]
        });
      }
    });

    const usedBoxes = [];
    let currentIdx = 0;
    let timer = null;
    let animFrame = null;

    const pinWraps = pinGroups.map(g => {
      const candidates = g.preferredPos
        ? [g.preferredPos, 'top', 'bottom', 'right', 'left']
        : ['top', 'bottom', 'right', 'left'];
      let chosen = candidates[0];
      for (const pos of candidates) {
        const ox = pos === 'right' ? 120 : pos === 'left' ? -120 : 0;
        const oy = pos === 'bottom' ? 54 : pos === 'top' ? -54 : 0;
        const cx = g.pt.x + ox;
        const cy = g.pt.y + oy;
        const inside = cx > 100 && cx < W - 100 && cy > 50 && cy < H - 56;
        const hitsPin = pinGroups.some(o => o !== g && Math.hypot(o.pt.x - cx, o.pt.y - cy) < 82);
        const hitsBox = usedBoxes.some(b => Math.abs(b.x - cx) < 180 && Math.abs(b.y - cy) < 48);
        if (inside && !hitsPin && !hitsBox) {
          chosen = pos;
          usedBoxes.push({ x: cx, y: cy });
          break;
        }
      }

      const wrap = document.createElement('div');
      wrap.className = 'rpin-wrap';
      wrap.style.left = `${(g.pt.x / W * 100).toFixed(4)}%`;
      wrap.style.top = `${(g.pt.y / H * 100).toFixed(4)}%`;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rpin';
      btn.textContent = g.indices.map(i => i + 1).join('/');
      btn.setAttribute('aria-label', g.name);
      btn.addEventListener('click', () => {
        stopPlayback();
        const nextChoice = g.indices.find(idx => idx > currentIdx) ?? g.indices[0];
        goTo(nextChoice, true);
      });

      const label = document.createElement('span');
      label.className = 'rlabel';
      label.dataset.pos = chosen;
      label.textContent = g.name;

      wrap.appendChild(btn);
      wrap.appendChild(label);
      pinsLayer.appendChild(wrap);
      return { wrap, btn, indices: g.indices };
    });

    const slider = document.createElement('span');
    slider.className = 'rslider';
    slider.setAttribute('aria-hidden', 'true');
    mapEl.appendChild(slider);

    stepsEl.innerHTML = '';
    const stepBtns = stops.map((s, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = `${i + 1}　${s.name}`;
      btn.addEventListener('click', () => {
        stopPlayback();
        goTo(i, true);
      });
      stepsEl.appendChild(btn);
      return btn;
    });

    function placeSliderAt(pt) {
      if (!pt) return;
      slider.style.left = `${(pt.x / W * 100).toFixed(4)}%`;
      slider.style.top = `${(pt.y / H * 100).toFixed(4)}%`;
    }

    function updateActiveUI() {
      stepBtns.forEach((btn, i) => {
        btn.setAttribute('aria-current', i === currentIdx ? 'true' : 'false');
      });
      pinWraps.forEach(({ wrap, btn, indices }) => {
        const active = indices.includes(currentIdx);
        wrap.classList.toggle('is-active', active);
        btn.setAttribute('aria-current', active ? 'true' : 'false');
      });
      segPaths.forEach((seg, i) => {
        seg.setAttribute('opacity', i < currentIdx ? '0.96' : '0.58');
        if (segChevrons[i]) {
          segChevrons[i].setAttribute('opacity', i < currentIdx ? '1' : '0.72');
        }
      });
      if (statusEl) {
        const s = stops[currentIdx];
        statusEl.textContent = `${currentIdx + 1}　${s.name}${s.note ? '　' + s.note : ''}`;
      }
    }

    function animateAlongSegment(fromIdx, toIdx) {
      if (animFrame) cancelAnimationFrame(animFrame);
      const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduced || Math.abs(toIdx - fromIdx) !== 1) {
        placeSliderAt(stopPts[toIdx]);
        return;
      }
      const segIdx = Math.min(fromIdx, toIdx);
      const path = segPaths[segIdx];
      if (!path) {
        placeSliderAt(stopPts[toIdx]);
        return;
      }
      const total = path.getTotalLength();
      const forward = toIdx > fromIdx;
      const start = performance.now();
      const duration = 680;

      function tick(now) {
        const t = Math.min(1, (now - start) / duration);
        const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        const dist = forward ? eased * total : (1 - eased) * total;
        const pt = path.getPointAtLength(dist);
        placeSliderAt(pt);
        if (t < 1) {
          animFrame = requestAnimationFrame(tick);
        } else {
          animFrame = null;
        }
      }
      animFrame = requestAnimationFrame(tick);
    }

    function goTo(idx, animate) {
      const prev = currentIdx;
      currentIdx = Math.max(0, Math.min(stops.length - 1, idx));
      updateActiveUI();
      if (animate) {
        animateAlongSegment(prev, currentIdx);
      } else {
        placeSliderAt(stopPts[currentIdx]);
      }
    }

    function stopPlayback() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (playBtn) {
        playBtn.textContent = '播放路線';
        playBtn.setAttribute('aria-pressed', 'false');
      }
    }

    if (playBtn) {
      playBtn.addEventListener('click', () => {
        if (timer) {
          stopPlayback();
          return;
        }
        if (currentIdx >= stops.length - 1) goTo(0, false);
        playBtn.textContent = '暫停';
        playBtn.setAttribute('aria-pressed', 'true');
        timer = setInterval(() => {
          if (currentIdx >= stops.length - 1) {
            stopPlayback();
            return;
          }
          goTo(currentIdx + 1, true);
          if (currentIdx >= stops.length - 1) stopPlayback();
        }, 1400);
      });
    }
    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        stopPlayback();
        goTo(currentIdx - 1, true);
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        stopPlayback();
        goTo(currentIdx + 1, true);
      });
    }

    goTo(0, false);
  }

  function boot() {
    const sections = document.querySelectorAll('.route-player[data-route]');
    sections.forEach((sec, idx) => initPlayer(sec, idx));
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
