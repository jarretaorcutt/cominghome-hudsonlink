/* Coming Home — 3D + polish layer.
   One module for every page. Config comes from the <script data-fx> tag:
     data-fx="landing" | "guide"
     data-state, data-mount ("#intro" | "splash"), data-title, data-sub
     data-bg, data-top, data-side, data-edge, data-glow, data-pin, data-ink, data-font
     data-reveal (CSS selector for scroll reveals)
   Everything is progressive: no WebGL, Save-Data, or an error leaves the page exactly as it was. */

const S = document.querySelector('script[data-fx]');
const D = (S && S.dataset) || {};
const BASE = new URL('./', import.meta.url);
const mq = q => window.matchMedia && matchMedia(q).matches;
const REDUCE = mq('(prefers-reduced-motion: reduce)');
const conn = navigator.connection || {};
const LITE = !!conn.saveData || /(^|-)2g$/.test(conn.effectiveType || '');
const SMALL = mq('(max-width: 720px)');
const DPR = Math.min(window.devicePixelRatio || 1, SMALL ? 1.5 : 2);

function hasGL() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); }
  catch (e) { return false; }
}
function css(text) { const s = document.createElement('style'); s.textContent = text; document.head.appendChild(s); }
const ease = t => 1 - Math.pow(1 - Math.min(Math.max(t, 0), 1), 3);
const ready = fn => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', fn) : fn());

let depsP = null;
function deps() {
  depsP = depsP || Promise.all([
    import(new URL('three.module.min.js', BASE).href),
    fetch(new URL('geo.json', BASE)).then(r => r.json()),
  ]);
  return depsP;
}

/* ------------------------------------------------------------------ shared 3D helpers */

function bboxOf(polys) {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const p of polys) for (const [x, y] of p[0]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 };
}

function shapesOf(T, polys) {
  return polys.map(p => {
    const sh = new T.Shape(p[0].map(([x, y]) => new T.Vector2(x, -y)));
    for (const h of p.slice(1)) sh.holes.push(new T.Path(h.map(([x, y]) => new T.Vector2(x, -y))));
    return sh;
  });
}

function outline(T, polys, z, mat) {
  const pts = [];
  for (const p of polys) for (const r of p) for (let i = 0; i < r.length; i++) {
    const a = r[i], b = r[(i + 1) % r.length];
    pts.push(a[0], -a[1], z, b[0], -b[1], z);
  }
  const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(pts, 3));
  return new T.LineSegments(g, mat);
}

function inside(polys, x, y) {
  let hit = false;
  for (const p of polys) {
    let inPoly = false;
    p.forEach((r, ri) => {
      let c = false;
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [xi, yi] = r[i], [xj, yj] = r[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
      }
      if (ri === 0) inPoly = c; else if (c) inPoly = false;
    });
    if (inPoly) hit = true;
  }
  return hit;
}

/* glowing vertical beam + pulse ring for a pin */
function makePin(T, color, height, radius) {
  const g = new T.Group();
  const beamMat = new T.ShaderMaterial({
    transparent: true, depthWrite: false, blending: T.AdditiveBlending,
    uniforms: { c: { value: new T.Color(color) }, a: { value: 0 } },
    vertexShader: 'varying float vy; void main(){ vy = uv.y; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: 'uniform vec3 c; uniform float a; varying float vy; void main(){ gl_FragColor = vec4(c, a*pow(1.-vy,1.6)*.9); }',
  });
  const beam = new T.Mesh(new T.CylinderGeometry(radius * .35, radius * .35, height, 10, 1, true), beamMat);
  beam.rotation.x = Math.PI / 2; beam.position.z = height / 2;
  // cylinder uv.y runs bottom->top after rotation it is base->tip
  g.add(beam);
  const dot = new T.Mesh(new T.SphereGeometry(radius * 1.1, 16, 12),
    new T.MeshBasicMaterial({ color, transparent: true, opacity: 0 }));
  g.add(dot);
  const ringMat = new T.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false, blending: T.AdditiveBlending, side: T.DoubleSide });
  const ring = new T.Mesh(new T.RingGeometry(radius * 1.6, radius * 2.1, 40), ringMat);
  ring.position.z = .01; g.add(ring);
  g.userData = { beamMat, dot, ring, ringMat, phase: Math.random() * 6 };
  return g;
}
function tickPin(p, t, show) {
  const u = p.userData;
  u.beamMat.uniforms.a.value = .85 * show;
  u.dot.material.opacity = show;
  const k = ((t * .55 + u.phase) % 1);
  u.ring.scale.setScalar(1 + k * 3.2);
  u.ringMat.opacity = (1 - k) * .75 * show;
}

function radialTexture(T, inner, outer) {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const x = c.getContext('2d'); const g = x.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, inner); g.addColorStop(1, outer); x.fillStyle = g; x.fillRect(0, 0, 256, 256);
  const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; return t;
}

/* shared renderer lifecycle: resize, visibility, pause, dispose */
function stage(T, host, { fov = 32, onFrame, staticFrame }) {
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(DPR);
  renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  const cv = renderer.domElement; cv.className = 'fx-canvas'; cv.setAttribute('aria-hidden', 'true');
  host.appendChild(cv);
  const camera = new T.PerspectiveCamera(fov, 1, .1, 2000); camera.up.set(0, 0, 1);
  const scene = new T.Scene();
  let w = 0, h = 0, raf = 0, running = false, visible = true, armed = false, t0 = performance.now(), last = 0;
  function size() {
    const r = host.getBoundingClientRect(); w = Math.max(1, r.width); h = Math.max(1, r.height);
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    if (armed && !running) frame(last);
  }
  function frame(now) {
    const t = (now - t0) / 1000; last = now;
    onFrame(t, w, h);
    renderer.render(scene, camera);
  }
  function loop(now) { if (!running) return; frame(now); raf = requestAnimationFrame(loop); }
  function start() { if (!armed || running || REDUCE || !visible || document.hidden) return; running = true; raf = requestAnimationFrame(loop); }
  function stop() { running = false; cancelAnimationFrame(raf); }
  const ro = new ResizeObserver(size); ro.observe(host);
  const io = new IntersectionObserver(es => { visible = es[0].isIntersecting; visible ? start() : stop(); }); io.observe(host);
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  queueMicrotask(() => {
    armed = true; size();
    if (REDUCE) frame(performance.now() + 1e6);
    start();
  });
  const api = {
    renderer, scene, camera, start, stop, redraw: () => { if (armed && !running) frame(performance.now()); },
    get size() { return { w, h }; },
    dispose() {
      stop(); ro.disconnect(); io.disconnect();
      scene.traverse(o => { if (o.geometry) o.geometry.dispose(); const m = o.material; if (m) (Array.isArray(m) ? m : [m]).forEach(x => { if (x.map) x.map.dispose(); x.dispose(); }); });
      renderer.dispose(); renderer.forceContextLoss(); cv.remove();
    },
  };
  (window.__fxs = window.__fxs || []).push(api);
  return api;
}

function labelLayer(host) {
  const L = document.createElement('div'); L.className = 'fx-labels'; L.setAttribute('aria-hidden', 'true'); host.appendChild(L);
  return L;
}

/* ------------------------------------------------------------------ guide: the state, rising in 3D */

async function stateScene(host, opts) {
  const [T, geo] = await deps();
  const polys = geo.states[opts.state]; if (!polys) return null;
  const bb = bboxOf(polys);
  const md = Math.max(bb.w, bb.h);
  const k = 10 / md;                       // the state's long side becomes 10 world units
  const depth = md * .07, bevel = md * .006;

  const pal = opts.pal;
  const root = new T.Group();
  root.scale.set(k, k, k);
  root.position.set(-bb.cx * k, bb.cy * k, 0);

  // context: every other state as faint lines on the floor
  const ctxMat = new T.LineBasicMaterial({ color: pal.edge, transparent: true, opacity: .16 });
  const others = Object.entries(geo.states).filter(([n]) => n !== opts.state).flatMap(([, p]) => p);
  root.add(outline(T, others, 0, ctxMat));

  // the state slab
  const geom = new T.ExtrudeGeometry(shapesOf(T, polys), { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 1 });
  const topMat = new T.MeshStandardMaterial({ color: pal.top, roughness: .48, metalness: .25, emissive: pal.top, emissiveIntensity: .18 });
  const sideMat = new T.MeshStandardMaterial({ color: pal.side, roughness: .7, metalness: .15 });
  const slab = new T.Mesh(geom, [topMat, sideMat]);
  const lift = new T.Group(); lift.add(slab);
  const topZ = depth + bevel;
  const edge = outline(T, polys, topZ + .02 / k, new T.LineBasicMaterial({ color: pal.edge, transparent: true, opacity: .95 }));
  lift.add(edge);
  root.add(lift);

  // data field: twinkling dots across the top surface
  const step = md / (SMALL ? 46 : 64), pos = [], ph = [];
  for (let x = bb.x0; x <= bb.x1; x += step) for (let y = bb.y0; y <= bb.y1; y += step) {
    if (inside(polys, x, y)) { pos.push(x, -y, topZ + .03 / k); ph.push(Math.random() * 6.28); }
  }
  const dg = new T.BufferGeometry();
  dg.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  dg.setAttribute('ph', new T.Float32BufferAttribute(ph, 1));
  const dotMat = new T.ShaderMaterial({
    transparent: true, depthWrite: false, blending: T.AdditiveBlending,
    uniforms: { t: { value: 0 }, c: { value: new T.Color(pal.glow) }, s: { value: DPR * (SMALL ? 2.2 : 2.6) }, a: { value: 0 } },
    vertexShader: 'attribute float ph; uniform float t; uniform float s; varying float tw; void main(){ tw = .35+.65*pow(.5+.5*sin(t*1.3+ph),3.); vec4 mv = modelViewMatrix*vec4(position,1.); gl_PointSize = s*(9./-mv.z)*(.6+tw); gl_Position = projectionMatrix*mv; }',
    fragmentShader: 'uniform vec3 c; uniform float a; varying float tw; void main(){ float d = length(gl_PointCoord-.5); if(d>.5) discard; gl_FragColor = vec4(c, a*tw*smoothstep(.5,.0,d)); }',
  });
  lift.add(new T.Points(dg, dotMat));

  // pins + labels
  const L = labelLayer(host);
  const pins = (geo.pins[opts.state] || []).map((p, i) => {
    const m = makePin(T, pal.pin, md * .16, md * .006);
    m.position.set(p.x, -p.y, topZ);
    lift.add(m);
    const el = document.createElement('span'); el.className = 'fx-label'; el.textContent = p.n; L.appendChild(el);
    return { m, el, i };
  });

  // floor glow
  const glow = new T.Mesh(new T.PlaneGeometry(md * 2.6, md * 2.6),
    new T.MeshBasicMaterial({ map: radialTexture(T, pal.glow, 'rgba(0,0,0,0)'), transparent: true, opacity: .32, depthWrite: false, blending: T.AdditiveBlending }));
  glow.position.set(bb.cx, -bb.cy, -.01); root.add(glow);

  // drifting motes
  const N = SMALL ? 140 : 260, mp = new Float32Array(N * 3), ms = [];
  for (let i = 0; i < N; i++) { mp[i * 3] = (Math.random() - .5) * 22; mp[i * 3 + 1] = (Math.random() - .5) * 16; mp[i * 3 + 2] = Math.random() * 6; ms.push(.2 + Math.random() * .6); }
  const motesG = new T.BufferGeometry(); motesG.setAttribute('position', new T.BufferAttribute(mp, 3));
  const motes = new T.Points(motesG, new T.PointsMaterial({ color: pal.glow, size: .05, transparent: true, opacity: .55, depthWrite: false, blending: T.AdditiveBlending }));

  const st = stage(T, host, {
    fov: 30,
    onFrame(t, w, h) {
      const rise = REDUCE ? 1 : ease((t - .2) / 1.8);
      lift.scale.z = .02 + .98 * rise;
      lift.position.z = (1 - rise) * -2 / k;
      dotMat.uniforms.t.value = t; dotMat.uniforms.a.value = rise;
      edge.material.opacity = .25 + .7 * rise;
      const yaw = (REDUCE ? 0 : Math.sin(t * .16) * .2) + px * .18;
      const tilt = .92 - py * .08;
      const halfW = 5 * bb.w / md; const dist = Math.max(22.5 * (bb.h > bb.w * 1.05 ? 1.12 : 1), 1.22 * halfW / (Math.tan(15 * Math.PI / 180) * (w / h)));
      const tz = opts.offsetY || 0;
      camera.position.set(Math.sin(yaw) * dist * Math.cos(tilt), -Math.cos(yaw) * dist * Math.cos(tilt) + tz, dist * Math.sin(tilt));
      camera.lookAt(0, tz, 0);
      // motes
      const a = motesG.attributes.position.array;
      for (let i = 0; i < N; i++) { a[i * 3 + 2] += .004 * ms[i]; if (a[i * 3 + 2] > 6) a[i * 3 + 2] = 0; }
      motesG.attributes.position.needsUpdate = true;
      // pins + labels
      const v = new T.Vector3();
      const av = opts.avoid && opts.avoid.getBoundingClientRect(), hr = host.getBoundingClientRect();
      pins.forEach(p => {
        const show = REDUCE ? 1 : ease((t - 1.7 - p.i * .18) / .6);
        tickPin(p.m, t, show);
        p.m.scale.z = show;
        p.m.getWorldPosition(v); v.project(camera);
        const lx = (v.x * .5 + .5) * w, ly = (-v.y * .5 + .5) * h;
        p.el.style.transform = `translate(${lx}px,${ly}px)`;
        const X = lx + hr.left, Y = ly + hr.top - 30;
        const under = av && X > av.left - 20 && X < av.right + 20 && Y > av.top - 10 && Y < av.bottom + 10;
        p.el.style.opacity = show * (v.z < 1 ? 1 : 0) * (under ? .12 : 1);
      });
    },
  });
  const { scene, camera } = st;
  scene.add(root); scene.add(motes);
  scene.add(new T.AmbientLight(0xffffff, .55));
  const key = new T.DirectionalLight(0xffffff, 1.6); key.position.set(-6, -10, 14); scene.add(key);
  const rim = new T.DirectionalLight(pal.glow, 1.4); rim.position.set(9, 8, 4); scene.add(rim);

  let px = 0, py = 0, tx = 0, ty = 0, alive = true;
  const onMove = e => { tx = (e.clientX / innerWidth - .5) * 2; ty = (e.clientY / innerHeight - .5) * 2; };
  addEventListener('pointermove', onMove, { passive: true });
  (function damp() { px += (tx - px) * .05; py += (ty - py) * .05; if (alive) requestAnimationFrame(damp); })();
  return { ...st, dispose() { alive = false; removeEventListener('pointermove', onMove); L.remove(); st.dispose(); } };
}

/* ------------------------------------------------------------------ landing: the cohort network */

async function mapScene(host, opts) {
  const [T, geo] = await deps();
  const FEAT = opts.featured;           // {state: {color, href, college, ext}}
  const all = Object.values(geo.states).flat();
  const bb = bboxOf(all);
  const k = 100 / bb.w;
  const root = new T.Group(); root.scale.set(k, k, k); root.position.set(-bb.cx * k, bb.cy * k, 0);

  const baseMat = new T.MeshStandardMaterial({ color: opts.base, roughness: .85, metalness: .1, emissive: opts.base, emissiveIntensity: .25 });
  const baseSide = new T.MeshStandardMaterial({ color: opts.baseSide, roughness: .9 });
  const nonFeat = Object.entries(geo.states).filter(([n]) => !FEAT[n]).flatMap(([, p]) => p);
  root.add(new T.Mesh(new T.ExtrudeGeometry(shapesOf(T, nonFeat), { depth: 1.6, bevelEnabled: false, curveSegments: 1 }), [baseMat, baseSide]));
  root.add(outline(T, nonFeat, 1.62, new T.LineBasicMaterial({ color: opts.line, transparent: true, opacity: .5 })));

  const feats = [];
  for (const [name, f] of Object.entries(FEAT)) {
    const polys = geo.states[name]; if (!polys) continue;
    const col = new T.Color(f.color);
    const top = new T.MeshStandardMaterial({ color: col, roughness: .4, metalness: .3, emissive: col, emissiveIntensity: .35 });
    const side = new T.MeshStandardMaterial({ color: col.clone().multiplyScalar(.55), roughness: .6 });
    const g = new T.Group();
    const mesh = new T.Mesh(new T.ExtrudeGeometry(shapesOf(T, polys), { depth: 6, bevelEnabled: true, bevelThickness: .6, bevelSize: .5, bevelSegments: 2, curveSegments: 1 }), [top, side]);
    mesh.userData.state = name; g.add(mesh);
    const ol = outline(T, polys, 6.65, new T.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: .75 }));
    g.add(ol); root.add(g);
    feats.push({ name, f, g, mesh, top, lift: 0, target: 0 });
  }

  // cohort network: Hudson Link hub -> the five colleges
  const hub = geo.sites.find(s => s.hub);
  const z0 = 6.8, L = labelLayer(host);
  const arcs = [], pins = [];
  const pinAt = (s, i) => {
    const m = makePin(T, opts.pin, 34, .9); m.position.set(s.x, -s.y, z0); root.add(m);
    const el = document.createElement('span'); el.className = 'fx-label' + (s.hub ? ' fx-hub' : ''); el.textContent = s.n; L.appendChild(el);
    const off = { 'Hudson Link': '-30px 0 0 -112px', 'Yale': '10px 0 0 12px', 'Tufts': '-42px 0 0 14px', 'Goucher': '6px 0 0 -76px' }[s.n]; if (off) el.style.margin = off;
    pins.push({ m, el, i, s });
  };
  geo.sites.forEach(pinAt);
  geo.sites.filter(s => !s.hub).forEach((s, i) => {
    const a = new T.Vector3(hub.x, -hub.y, z0), b = new T.Vector3(s.x, -s.y, z0);
    const mid = a.clone().lerp(b, .5); mid.z += Math.max(30, a.distanceTo(b) * .38);
    const curve = new T.QuadraticBezierCurve3(a, mid, b);
    const mat = new T.ShaderMaterial({
      transparent: true, depthWrite: false, blending: T.AdditiveBlending,
      uniforms: { t: { value: 0 }, c: { value: new T.Color(opts.arc) }, o: { value: i * .21 }, a: { value: 0 } },
      vertexShader: 'varying float u; void main(){ u = uv.x; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: 'uniform float t; uniform vec3 c; uniform float o; uniform float a; varying float u; void main(){ float head = fract(t*.22+o); float d = u-head; float pulse = exp(-d*d*900.) + .5*exp(-(d+.04)*(d+.04)*300.); float base = .5; float grow = step(u, a); gl_FragColor = vec4(c, (base+1.6*pulse)*grow); }',
    });
    const tube = new T.Mesh(new T.TubeGeometry(curve, 120, 1.1, 8, false), mat);
    root.add(tube); arcs.push(mat);
  });

  const tip = document.createElement('div'); tip.className = 'fx-tip'; tip.setAttribute('aria-hidden', 'true'); host.appendChild(tip);
  const ray = new T.Raycaster(), mouse = new T.Vector2(-9, -9);
  let hovered = null, px = 0, py = 0, tx = 0, ty = 0;

  const st = stage(T, host, {
    fov: 28,
    onFrame(t, w, h) {
      px += (tx - px) * .06; py += (ty - py) * .06;
      const narrow = w / h < 1.25;
      const dist = narrow ? 262 : 172;
      const yaw = (REDUCE ? 0 : Math.sin(t * .12) * .06) + px * .08;
      const tilt = 1.02 - py * .05;
      const cx = narrow ? 2 : 9, cy = narrow ? -2 : -1;
      camera.position.set(cx + Math.sin(yaw) * dist * Math.cos(tilt), cy - Math.cos(yaw) * dist * Math.cos(tilt), dist * Math.sin(tilt));
      camera.lookAt(cx, cy, 0);
      const grow = REDUCE ? 1 : ease((t - .3) / 2.2);
      arcs.forEach(m => { m.uniforms.t.value = t; m.uniforms.a.value = grow; });
      feats.forEach(F => {
        F.target = (hovered === F.name || opts.ext.active === F.name) ? 1 : 0;
        F.lift += (F.target - F.lift) * (REDUCE ? 1 : .12);
        F.g.position.z = F.lift * 4;
        F.top.emissiveIntensity = .35 + F.lift * .5;
      });
      const v = new T.Vector3();
      pins.forEach(p => {
        const show = REDUCE ? 1 : ease((t - .6 - p.i * .15) / .6);
        tickPin(p.m, t, show);
        const F = feats.find(F => F.name === p.s.state);
        p.m.position.z = z0 + (F ? F.lift * 4 : 0);
        p.m.getWorldPosition(v); v.project(camera);
        p.el.style.transform = `translate(${(v.x * .5 + .5) * w}px,${(-v.y * .5 + .5) * h}px)`;
        p.el.style.opacity = show;
      });
    },
  });
  const { scene, camera, renderer } = st;
  scene.add(root);
  scene.add(new T.HemisphereLight(0xffffff, 0x220a16, 1.1));
  const key = new T.DirectionalLight(0xffffff, 1.7); key.position.set(-40, -80, 120); scene.add(key);
  const rim = new T.DirectionalLight(opts.arc, 1.2); rim.position.set(80, 60, 30); scene.add(rim);

  const cv = renderer.domElement;
  function pick(e) {
    const r = cv.getBoundingClientRect();
    mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(mouse, camera);
    const hit = ray.intersectObjects(feats.map(F => F.mesh), false)[0];
    return hit ? feats.find(F => F.mesh === hit.object) : null;
  }
  addEventListener('pointermove', e => { tx = (e.clientX / innerWidth - .5) * 2; ty = (e.clientY / innerHeight - .5) * 2; }, { passive: true });
  cv.addEventListener('pointermove', e => {
    const F = pick(e); hovered = F ? F.name : null;
    cv.style.cursor = F ? 'pointer' : '';
    if (F) {
      const r = host.getBoundingClientRect();
      tip.innerHTML = `<b>${F.name}</b><span>${F.f.college}</span><i>${F.f.ext ? 'Open on tmcc.edu ↗' : 'Open the guide →'}</i>`;
      tip.style.transform = `translate(${e.clientX - r.left + 16}px,${e.clientY - r.top + 12}px)`;
      tip.classList.add('on');
    } else tip.classList.remove('on');
    st.redraw();
  });
  cv.addEventListener('pointerleave', () => { hovered = null; tip.classList.remove('on'); st.redraw(); });
  cv.addEventListener('click', e => {
    const F = pick(e); if (!F) return;
    if (F.f.ext) window.open(F.f.href, '_blank', 'noopener'); else location.href = F.f.href;
  });
  return st;
}

/* ------------------------------------------------------------------ guide splash (for guides without one) */

function makeSplash() {
  const el = document.createElement('div'); el.id = 'fx-splash'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', D.title || 'Coming Home');
  el.innerHTML = `<div class="fx-splash-card"><p class="fx-kick">Coming Home</p><h2 class="fx-title">${D.title || ''}</h2><p class="fx-sub">${D.sub || ''}</p><button type="button" class="fx-enter">Enter the guide</button></div>`;
  document.body.appendChild(el);
  document.documentElement.classList.add('fx-locked');
  const close = () => {
    el.classList.add('hide'); document.documentElement.classList.remove('fx-locked');
    removeEventListener('keydown', onKey);
  };
  const onKey = e => { if (e.key === 'Escape' || e.key === 'Enter') close(); };
  el.querySelector('.fx-enter').addEventListener('click', close);
  addEventListener('keydown', onKey);
  setTimeout(() => el.querySelector('.fx-enter').focus({ preventScroll: true }), 50);
  return el;
}

/* ------------------------------------------------------------------ polish: progress bar, reveals, back-to-top */

function polish() {
  const c = D.glow || '#00B5D1';
  css(`.fx-progress{position:fixed;left:0;top:0;height:3px;width:100%;transform-origin:0 50%;transform:scaleX(0);background:linear-gradient(90deg,${c},${D.edge || c});z-index:2147483000;pointer-events:none}
.fx-top{position:fixed;right:18px;bottom:18px;z-index:250;width:46px;height:46px;border-radius:50%;border:0;cursor:pointer;background:${D.top || '#222'};color:#fff;box-shadow:0 6px 24px rgba(0,0,0,.25);opacity:0;transform:translateY(12px) scale(.9);transition:opacity .25s,transform .25s;font-size:20px;line-height:46px}
.fx-top.on{opacity:.92;transform:none}.fx-top:hover{opacity:1}.fx-top:focus-visible{outline:3px solid ${c};outline-offset:3px}
.fx-r{opacity:0;transform:translateY(18px);transition:opacity .7s cubic-bezier(.2,.7,.2,1),transform .7s cubic-bezier(.2,.7,.2,1)}
.fx-r.fx-in{opacity:1;transform:none}
@media print{.fx-progress,.fx-top,#fx-splash{display:none!important}.fx-r{opacity:1!important;transform:none!important}}`);
  const bar = document.createElement('div'); bar.className = 'fx-progress'; document.body.appendChild(bar);
  const top = document.createElement('button'); top.className = 'fx-top'; top.type = 'button'; top.setAttribute('aria-label', 'Back to top'); top.textContent = '↑';
  top.addEventListener('click', () => scrollTo({ top: 0, behavior: REDUCE ? 'auto' : 'smooth' }));
  document.body.appendChild(top);
  let tick = false;
  const upd = () => {
    tick = false;
    const de = document.documentElement, max = de.scrollHeight - innerHeight;
    bar.style.transform = `scaleX(${max > 0 ? Math.min(1, scrollY / max) : 0})`;
    top.classList.toggle('on', scrollY > innerHeight * 1.2);
  };
  addEventListener('scroll', () => { if (!tick) { tick = true; requestAnimationFrame(upd); } }, { passive: true });
  upd();

  if (!REDUCE && D.reveal) {
    // plain scroll check (no IntersectionObserver): content can never get stuck hidden
    let pending = [];
    const arm = () => document.querySelectorAll(D.reveal).forEach(el => {
      if (el.dataset.fxr) return; el.dataset.fxr = '1';
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.top < innerHeight) return;   // already on screen: leave it alone
      el.classList.add('fx-r'); pending.push(el);
    });
    const check = () => {
      if (!pending.length) return;
      const lim = innerHeight * .97, show = [];
      pending = pending.filter(el => { const r = el.getBoundingClientRect(); if (r.height > 0 && r.top < lim && r.bottom > 0) { show.push(el); return false; } return el.isConnected; });
      show.forEach((el, i) => { el.style.transitionDelay = Math.min(i * 45, 360) + 'ms'; el.classList.add('fx-in'); });
    };
    let q = false; const sched = () => { if (!q) { q = true; requestAnimationFrame(() => { q = false; check(); }); } };
    arm(); check();
    addEventListener('scroll', sched, { passive: true }); addEventListener('resize', sched);
    document.addEventListener('click', () => setTimeout(sched, 60), true);      // tabs / accordions / nav jumps
    addEventListener('hashchange', () => setTimeout(sched, 60));
    addEventListener('beforeprint', () => { pending.forEach(el => el.classList.add('fx-in')); pending = []; });
    setInterval(sched, 700);                                                   // safety net
    new MutationObserver(() => { arm(); sched(); }).observe(document.body, { childList: true, subtree: true });
  }
}

/* ------------------------------------------------------------------ boot */

const GUIDE_CSS = () => css(`
.fx-host{position:absolute;inset:0;z-index:0;overflow:hidden;pointer-events:none}
.fx-canvas{position:absolute;inset:0;width:100%!important;height:100%!important;display:block;opacity:0;animation:fxIn 1.4s ease .1s forwards}
@keyframes fxIn{to{opacity:1}}
.fx-labels{position:absolute;inset:0;pointer-events:none;z-index:2}
.fx-label{position:absolute;left:0;top:0;margin:-34px 0 0 10px;font:600 11px/1 ${D.font || 'system-ui,sans-serif'};letter-spacing:.14em;text-transform:uppercase;color:${D.ink || '#fff'};white-space:nowrap;text-shadow:0 1px 8px rgba(0,0,0,.55);opacity:0;will-change:transform}
.fx-label::before{content:"";position:absolute;left:-10px;top:5px;width:6px;height:1px;background:currentColor;opacity:.7}
.fx-scrim{position:absolute;inset:0;z-index:0;pointer-events:none;background:radial-gradient(ellipse 62% 46% at 50% 48%,${D.bg || '#000'}d9 0%,${D.bg || '#000'}66 55%,transparent 80%)}
@media (max-width:720px){.fx-label{font-size:9px;letter-spacing:.1em}}
#fx-splash{position:fixed;inset:0;z-index:300;display:flex;align-items:center;justify-content:center;background:${D.bg || '#111'};color:${D.ink || '#fff'};transition:opacity .7s ease,visibility .7s ease}
#fx-splash.hide{opacity:0;visibility:hidden;pointer-events:none}
.fx-locked,.fx-locked body{overflow:hidden}
.fx-splash-card{position:relative;z-index:2;text-align:center;padding:2rem;max-width:860px}
.fx-kick{font:600 .78rem/1 ${D.font || 'system-ui,sans-serif'};letter-spacing:.28em;text-transform:uppercase;margin:0 0 1.2rem;opacity:0;animation:fxUp .8s ease .3s forwards;color:${D.glow || '#fff'}}
.fx-title{font:700 clamp(2.6rem,8vw,5.6rem)/.98 ${D.font || 'system-ui,sans-serif'};margin:0 0 .8rem;letter-spacing:-.01em;opacity:0;animation:fxUp .8s ease .5s forwards;color:${D.ink || '#fff'}}
.fx-sub{font:400 1.05rem/1.5 ${D.font || 'system-ui,sans-serif'};opacity:0;animation:fxUp .8s ease .7s forwards;margin:0 0 2.2rem;color:${D.ink || '#fff'}}
.fx-sub{opacity:0}
.fx-enter{font:700 1rem/1 ${D.font || 'system-ui,sans-serif'};padding:1rem 2.2rem;border:0;border-radius:999px;cursor:pointer;background:${D.ink || '#fff'};color:${D.bg || '#111'};opacity:0;animation:fxUp .8s ease .9s forwards;transition:transform .2s}
.fx-enter:hover{transform:translateY(-2px)}.fx-enter:focus-visible{outline:3px solid ${D.glow || '#fff'};outline-offset:4px}
@keyframes fxUp{from{opacity:0;transform:translateY(14px)}to{opacity:.95;transform:none}}
#intro .intro-card{position:relative;z-index:2}
`);

function guideBoot() {
  polish();
  const canGL = !LITE && hasGL();
  let mount = null;
  if (D.mount === '#intro') {
    mount = document.querySelector('#intro');
    if (!mount || mount.classList.contains('hide')) mount = null;
  } else if (D.mount === 'splash' && canGL) {
    mount = makeSplash();
  }
  if (!mount || !canGL) return;
  GUIDE_CSS();
  const host = document.createElement('div'); host.className = 'fx-host';
  const scrim = document.createElement('div'); scrim.className = 'fx-scrim';
  mount.prepend(scrim); mount.prepend(host);
  const pal = { top: D.top, side: D.side, edge: D.edge, glow: D.glow, pin: D.pin || D.edge };
  const sx = parseFloat(D.shift || 0);
  if (sx) { const place = () => { host.style.transform = innerWidth > 900 ? `translateX(${sx * 100}%)` : ''; }; place(); addEventListener('resize', place); }
  stateScene(host, { state: D.state, pal, offsetY: -1.2, avoid: mount.querySelector('.intro-card, .fx-splash-card, .hero h1') }).then(sc => {
    if (!sc) return;
    // when the overlay closes, stop drawing and free the GPU
    const done = () => setTimeout(() => sc.dispose(), 900);
    if (mount.classList.contains('hide')) return done();
    new MutationObserver((m, o) => { if (mount.classList.contains('hide') || !mount.isConnected) { o.disconnect(); done(); } })
      .observe(mount, { attributes: true, attributeFilter: ['class', 'style'] });
  }).catch(e => console.warn('[fx]', e));
}

function landingBoot() {
  const host = document.querySelector('.fx-map');
  if (!host) return;
  if (LITE || !hasGL()) { host.remove(); return; }
  css(`.fx-canvas{position:absolute;inset:0;width:100%!important;height:100%!important;display:block;opacity:0;animation:fxIn 1.6s ease .1s forwards}
@keyframes fxIn{to{opacity:1}}
.fx-labels{position:absolute;inset:0;pointer-events:none;z-index:2}
.fx-label{position:absolute;left:0;top:0;margin:-46px 0 0 8px;font:600 10px/1 Inter,system-ui,sans-serif;letter-spacing:.14em;text-transform:uppercase;color:#fff;white-space:nowrap;text-shadow:0 1px 6px rgba(0,0,0,.6);opacity:0}
.fx-label.fx-hub{color:#7fe3f2}
.fx-tip{position:absolute;left:0;top:0;z-index:3;pointer-events:none;background:#fff;color:#23202a;border-radius:10px;padding:.6rem .8rem;box-shadow:0 10px 30px rgba(0,0,0,.3);display:grid;gap:.15rem;font:400 .8rem/1.3 Inter,system-ui,sans-serif;opacity:0;transition:opacity .15s;min-width:170px}
.fx-tip.on{opacity:1}.fx-tip b{font:600 1rem/1.2 Fraunces,Georgia,serif}.fx-tip span{color:#6f6b7a}.fx-tip i{font-style:normal;font-weight:600;color:#6B1339;margin-top:.2rem}
@media (max-width:720px){.fx-label{font-size:8px;margin-top:-30px}.fx-tip{display:none}}`);
  const ext = { active: null };
  const featured = {};
  document.querySelectorAll('.card[data-state]').forEach(c => {
    featured[c.dataset.state] = { color: c.style.getPropertyValue('--c').trim(), href: c.getAttribute('href'), college: c.dataset.college, ext: c.target === '_blank' };
    c.addEventListener('pointerenter', () => { ext.active = c.dataset.state; });
    c.addEventListener('pointerleave', () => { ext.active = null; });
    c.addEventListener('focus', () => { ext.active = c.dataset.state; });
    c.addEventListener('blur', () => { ext.active = null; });
  });
  mapScene(host, { featured, ext, base: '#5b2440', baseSide: '#2a0d1b', line: '#c07a9a', pin: '#ffffff', arc: '#00B5D1' })
    .catch(e => { console.warn('[fx]', e); host.remove(); });
}

ready(() => { try { D.fx === 'landing' ? landingBoot() : guideBoot(); } catch (e) { console.warn('[fx]', e); } });
