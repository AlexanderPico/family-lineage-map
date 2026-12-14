/* Family ancestry map — static viewer. Data: data/family.json (already filtered for privacy). */
(function () {
  'use strict';
  const COLORS = { paternal: '#2563a8', maternal: '#c2410c', collateral: '#6b7280', self: '#111111' };
  let D, byId = {}, map, layer, lineLayer, focusSet = null, timer = null;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const mid = (e) => (e && e.y0 != null ? (e.y0 + e.y1) / 2 : null);
  const yearText = (e) => (e && e.raw ? e.raw : 'unknown date');
  const META = () => D.meta || {};
  const lineName = (l) => ({ paternal: (META().rootFirst ? META().rootFirst + "'s father's side" : "Father's side"), maternal: (META().rootFirst ? META().rootFirst + "'s mother's side" : "Mother's side"), collateral: 'Wider family', self: (META().rootFirst || 'Me') }[l]);

  /* ---------- password gate: data/family.enc.json is AES-GCM encrypted; the password never leaves the browser ---------- */
  const b64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
  async function decrypt(pw, blob) {
    const km = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64(blob.salt), iterations: blob.iter, hash: 'SHA-256' }, km, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(blob.iv), additionalData: new TextEncoder().encode('family-ancestry-map-v1') }, key, b64(blob.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  }
  fetch('data/family.enc.json').then((r) => r.json()).then(async (blob) => {
    const saved = sessionStorage.getItem('fam_pw');
    if (saved) { try { D = await decrypt(saved, blob); $('#gate').remove(); return init(); } catch (e) { sessionStorage.removeItem('fam_pw'); } }
    $('#gate').hidden = false;
    $('#gateform').onsubmit = async (ev) => {
      ev.preventDefault(); const pw = $('#gatepw').value; $('#gatemsg').textContent = 'Unlocking…';
      try { D = await decrypt(pw, blob); sessionStorage.setItem('fam_pw', pw); $('#gate').remove(); init(); }
      catch (e) { $('#gatemsg').textContent = 'Wrong password, try again.'; }
    };
  }).catch((e) => { $('#gatemsg').textContent = 'Could not load the data file: ' + e + '. (Serve over http(s); opening the file directly will not work.)'; $('#gate').hidden = false; });

  function init() {
    D.people.forEach((p) => (byId[p.id] = p));
    if (META().title) { document.title = META().title; document.querySelector('h1').textContent = META().title; }
    if (!D.people.some((p) => p.line === 'collateral')) { document.querySelector('#f-wider').closest('label').hidden = true; }
    const lbl = (id, t) => { const el = document.querySelector('#' + id); if (el) el.parentElement.lastChild.textContent = ' ' + t; };
    if (META().rootFirst) { lbl('f-paternal', META().rootFirst + "'s father's side"); lbl('f-maternal', META().rootFirst + "'s mother's side"); }
    initTabs(); initMap(); initTimeline(); initPeople(); renderGaps(); renderAbout();
    const years = events().map((e) => e.year);
    const lo = Math.floor(Math.min(...years) / 10) * 10, hi = Math.ceil(Math.max(...years) / 10) * 10;
    const y = $('#year'); y.min = lo; y.max = hi; y.value = hi;
    y.oninput = drawMap; $('#play').onclick = togglePlay;
    ['f-paternal', 'f-maternal', 'f-wider', 'f-lines', 'f-approx'].forEach((id) => ($('#' + id).onchange = drawMap));
    $('#clearfocus').onclick = () => setFocus(null);
    drawMap();
    if (location.hash.startsWith('#p=') && byId[location.hash.slice(3)]) showTab('people', location.hash.slice(3));
  }

  /* ---------- tabs ---------- */
  function initTabs() {
    document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
  }
  function showTab(name, personId) {
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.id === 'tab-' + name));
    if (name === 'map') setTimeout(() => map.invalidateSize(), 50);
    if (name === 'people' && personId) showPerson(personId);
    if (name === 'timeline') drawTimeline();
  }

  /* ---------- events ---------- */
  function events() {
    const out = [], seen = new Set();
    D.people.forEach((p) => {
      [['birth', p.birth], ['death', p.death]].forEach(([k, e]) => {
        if (e && e.place != null && mid(e) != null) out.push({ p, kind: k, e, year: mid(e), place: D.places[e.place] });
      });
      p.spouses.forEach((s) => {
        const key = [p.id, s.id].sort().join('|');
        if (seen.has(key)) return; seen.add(key);
        const e = s.married;
        if (e && e.place != null && mid(e) != null) out.push({ p, other: byId[s.id], kind: 'marriage', e, year: mid(e), place: D.places[e.place] });
      });
    });
    return out;
  }
  function visible(p) {
    if (focusSet) return focusSet.has(p.id);
    const l = p.line;
    if (l === 'self') return true;
    if (l === 'paternal') return $('#f-paternal').checked;
    if (l === 'maternal') return $('#f-maternal').checked;
    return $('#f-wider').checked;
  }

  /* ---------- map ---------- */
  function initMap() {
    map = L.map('map', { worldCopyJump: true }).setView([40, -40], 3);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap contributors', maxZoom: 18 }).addTo(map);
    layer = L.layerGroup().addTo(map); lineLayer = L.layerGroup().addTo(map);
    setTimeout(() => { map.invalidateSize(); map.fitBounds(bounds(), { padding: [30, 30] }); }, 300);
    window.addEventListener('resize', () => map.invalidateSize());
  }
  function bounds() {
    const pts = D.places.filter((p) => p.level !== 'country').map((p) => [p.lat, p.lon]);
    return L.latLngBounds(pts.length ? pts : [[25, -125], [60, 5]]);
  }
  // spread dots sharing one place into a small spiral so they stay clickable
  function jitter(place, idx) {
    if (idx === 0) return [place.lat, place.lon];
    const a = idx * 2.4, r = 0.012 * Math.sqrt(idx);
    return [place.lat + r * Math.sin(a), place.lon + (r * Math.cos(a)) / Math.max(0.3, Math.cos((place.lat * Math.PI) / 180))];
  }
  function drawMap() {
    const yr = +$('#year').value; $('#yearlabel').textContent = yr;
    layer.clearLayers(); lineLayer.clearLayers();
    const approx = $('#f-approx').checked, perPlace = {}; let n = 0;
    const evs = events().filter((x) => x.year <= yr && visible(x.p) && (approx || x.place.level === 'place' || x.place.level === 'county'));
    evs.sort((a, b) => a.year - b.year);
    const birthPos = {};
    evs.forEach((x) => {
      const pi = x.e.place, k = perPlace[pi] = (perPlace[pi] || 0) + 1, pos = jitter(x.place, k - 1);
      if (x.kind === 'birth') birthPos[x.p.id] = pos;
      const c = COLORS[x.p.line] || COLORS.collateral, fuzzy = x.place.level === 'state' || x.place.level === 'country';
      let m;
      if (x.kind === 'marriage') m = L.marker(pos, { icon: L.divIcon({ className: '', html: `<div style="width:11px;height:11px;background:${c};transform:rotate(45deg);opacity:${fuzzy ? .4 : .9}"></div>`, iconSize: [11, 11] }) });
      else m = L.circleMarker(pos, { radius: x.kind === 'birth' ? 6 : 6, color: c, weight: x.kind === 'death' ? 2.5 : 1, fillColor: c, fillOpacity: x.kind === 'birth' ? (fuzzy ? .25 : .8) : 0, opacity: fuzzy ? .5 : 1 });
      const verb = { birth: 'Born', death: 'Died', marriage: 'Married' }[x.kind];
      m.bindPopup(`<b><a class="pl" onclick="window.__go('${x.p.id}')">${esc(x.p.name)}</a></b>${x.other ? ' &amp; ' + esc(x.other.name) : ''}<br>${verb} ${esc(yearText(x.e))}<br>${esc(x.e.place_text || x.place.label)}<br><span class="muted">${lineName(x.p.line)}${fuzzy ? ' · approximate place (' + x.place.level + ')' : ''}</span>`);
      m.addTo(layer); n++;
    });
    if ($('#f-lines').checked) {
      D.people.forEach((p) => {
        const cp = birthPos[p.id]; if (!cp) return;
        p.parents.forEach((pid) => {
          const pp = birthPos[pid]; if (!pp) return;
          if (Math.abs(pp[0] - cp[0]) + Math.abs(pp[1] - cp[1]) < 0.05) return;
          L.polyline([pp, cp], { color: COLORS[p.line] || COLORS.collateral, weight: 1.2, opacity: .45 }).addTo(lineLayer);
        });
      });
    }
    $('#count').textContent = n + ' events shown';
  }
  function togglePlay() {
    const b = $('#play');
    if (timer) { clearInterval(timer); timer = null; b.textContent = '▶ Play'; return; }
    const y = $('#year'); if (+y.value >= +y.max) y.value = y.min;
    b.textContent = '❚❚ Pause';
    timer = setInterval(() => { y.value = Math.min(+y.max, +y.value + 4); drawMap(); if (+y.value >= +y.max) togglePlay(); }, 150);
  }
  function setFocus(id) {
    if (!id) { focusSet = null; $('#focusbox').hidden = true; drawMap(); return; }
    focusSet = new Set(); const stack = [id];
    while (stack.length) { const x = stack.pop(); if (focusSet.has(x) || !byId[x]) continue; focusSet.add(x); byId[x].parents.forEach((q) => stack.push(q)); }
    $('#focusname').textContent = byId[id].name; $('#focusbox').hidden = false;
    showTab('map'); drawMap();
    const pts = events().filter((x) => focusSet.has(x.p.id)).map((x) => [x.place.lat, x.place.lon]);
    if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [30, 30] });
  }

  /* ---------- timeline ---------- */
  function initTimeline() {
    $('#tl-controls').innerHTML = '<label class="chip"><input type="checkbox" id="tl-direct" checked> Direct ancestors only</label><span class="muted">Bars show lifespans. Dashed = death year unknown. Click a bar for the person.</span>';
    $('#tl-direct').onchange = drawTimeline;
  }
  function drawTimeline() {
    const direct = $('#tl-direct').checked;
    let ps = D.people.filter((p) => mid(p.birth) != null && (!direct || p.line !== 'collateral'));
    ps.sort((a, b) => mid(a.birth) - mid(b.birth));
    const W = Math.max(700, $('#timeline').clientWidth - 40), rowH = 14, L0 = 170, top = 24;
    const y0 = Math.floor(Math.min(...ps.map((p) => mid(p.birth))) / 10) * 10, y1 = Math.max(new Date().getFullYear(), ...ps.map((p) => mid(p.death) || 0));
    const x = (y) => L0 + ((y - y0) / (y1 - y0)) * (W - L0 - 10);
    let svg = `<svg width="${W}" height="${top + ps.length * rowH + 10}">`;
    for (let y = Math.ceil(y0 / 50) * 50; y <= y1; y += 50) svg += `<line x1="${x(y)}" x2="${x(y)}" y1="${top - 6}" y2="${top + ps.length * rowH}" stroke="#eee"/><text x="${x(y)}" y="12" font-size="11" text-anchor="middle" fill="#777">${y}</text>`;
    ps.forEach((p, i) => {
      const yy = top + i * rowH, b = mid(p.birth), d = mid(p.death), end = d != null ? d : Math.min(b + 70, y1), c = COLORS[p.line] || COLORS.collateral;
      svg += `<g class="bar" onclick="window.__go('${p.id}')"><text x="${L0 - 6}" y="${yy + 10}" font-size="11" text-anchor="end">${esc(p.name.length > 26 ? p.name.slice(0, 25) + '…' : p.name)}</text>` +
        `<rect x="${x(b)}" y="${yy + 2}" width="${Math.max(2, x(end) - x(b))}" height="9" fill="${c}" ${d == null ? 'fill-opacity=".35" stroke="' + c + '" stroke-dasharray="3 2"' : ''} rx="2"><title>${esc(p.name)} ${esc(yearText(p.birth))} – ${esc(p.death ? yearText(p.death) : '?')}</title></rect></g>`;
    });
    $('#timeline').innerHTML = svg + '</svg>';
  }

  /* ---------- people ---------- */
  function initPeople() {
    const render = () => {
      const q = $('#search').value.trim().toLowerCase();
      $('#plist').innerHTML = D.people.filter((p) => !q || p.name.toLowerCase().includes(q) || p.also.some((a) => a.toLowerCase().includes(q)))
        .map((p) => `<li class="${p.line}" data-id="${p.id}">${esc(p.name)} <span class="muted">${p.birth && p.birth.y0 ? p.birth.y0 : ''}</span></li>`).join('');
      document.querySelectorAll('#plist li').forEach((li) => (li.onclick = () => showPerson(li.dataset.id)));
    };
    $('#search').oninput = render; render();
    window.__go = (id) => showTab('people', id);
  }
  function plink(id) { const p = byId[id]; return p ? `<a class="pl" onclick="window.__go('${id}')">${esc(p.name)}</a>` : ''; }
  function evLine(label, e) {
    if (!e) return '';
    return `<tr><td>${label}</td><td>${esc(yearText(e))}</td><td>${esc(e.place_text || '—')}${e.place != null && D.places[e.place].level !== 'place' ? ' <span class="tag">approx. location</span>' : ''}</td></tr>`;
  }
  function showPerson(id) {
    const p = byId[id]; if (!p) return;
    history.replaceState(null, '', '#p=' + id);
    const sp = p.spouses.map((s) => plink(s.id) + (s.married ? ` <span class="muted">(m. ${esc(yearText(s.married))}${s.married.place_text ? ', ' + esc(s.married.place_text) : ''})</span>` : '')).join('<br>') || '—';
    $('#person').innerHTML = `<h2>${esc(p.name)}</h2><div class="muted">${lineName(p.line)}${p.gen != null ? ' · ' + genName(p.gen) : ''}${p.occupation ? ' · ' + esc(p.occupation) : ''}${p.also.length ? '<br>Also known as: ' + p.also.map(esc).join(', ') : ''}</div>
      <table>${evLine('Born', p.birth)}${evLine('Died', p.death)}</table>
      <p><b>Parents:</b> ${p.parents.map(plink).join(' &amp; ') || '<span class="muted">not in this tree</span>'}<br><b>Spouse(s):</b><br>${sp}<br><b>Children:</b> ${p.children.map(plink).join(', ') || '—'}</p>
      <button class="btn" onclick="window.__focus('${p.id}')">Show this person's ancestors on the map</button>`;
    document.querySelectorAll('#plist li').forEach((li) => li.style.background = li.dataset.id === id ? '#eef2f7' : '');
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.id === 'tab-people'));
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === 'people'));
  }
  window.__focus = (id) => setFocus(id);
  function genName(g) { const who = META().rootFirst ? META().rootFirst + "'s " : ''; return (g === 0 ? '' : who) + (['starting point', 'parent', 'grandparent', 'great-grandparent'][g] || (g - 2) + '× great-grandparent'); }

  /* ---------- gaps ---------- */
  function renderGaps() {
    const direct = D.people.filter((p) => p.line === 'paternal' || p.line === 'maternal');
    const rows = [
      ['No birth date', (p) => mid(p.birth) == null], ['No birth place', (p) => !p.birth || p.birth.place == null],
      ['No death date', (p) => mid(p.death) == null], ['No death place', (p) => !p.death || p.death.place == null],
      ['No known parents (line stops here)', (p) => p.parents.length === 0],
    ];
    let h = `<p>Direct ancestors in this tree: <b>${direct.length}</b> (${direct.filter((p) => p.line === 'paternal').length} on her father's side, ${direct.filter((p) => p.line === 'maternal').length} on her mother's). If you know any of these, tell Alex.</p>`;
    rows.forEach(([label, fn]) => {
      const m = direct.filter(fn).sort((a, b) => (mid(a.birth) || 9999) - (mid(b.birth) || 9999));
      h += `<details><summary><b>${label}</b> — ${m.length}</summary><p>${m.map((p) => plink(p.id) + ` <span class="muted">${p.line === 'paternal' ? "(father's side" : "(mother's side"}${p.birth && p.birth.y0 ? ', b. ' + p.birth.y0 : ''})</span>`).join('<br>')}</p></details>`;
    });
    $('#gaps').innerHTML = h;
  }
  function renderAbout() {
    $('#about').innerHTML = `<p>Built from a curated Geni family tree. <b>${D.people.length}</b> people appear here.</p>
    ${META().about ? '<p>' + esc(META().about) + '</p>' : ''}
    <p style="display:${META().about ? 'none' : 'block'}"><b>Privacy:</b> this page is for family only. The data is encrypted and needs the family password. People who may be living are left out, apart from Alex and his mother. Birth dates show the year only; death places are left out for deaths after 2000. Notes, photos and contact details are not included. Please don't share the password outside the family.</p>
    <p><b>Places:</b> the original places are free text, so they were cleaned and located automatically (OpenStreetMap). Faded dots are approximate (only the state or country was known). Colonial-era place names are shown at today's location. Some may be wrong — use the person page to compare the original text to the dot.</p>
    <p><b>Dates:</b> “about” dates are shown with the original wording; on the map they sit at the middle of a small range.</p>`;
  }
})();
