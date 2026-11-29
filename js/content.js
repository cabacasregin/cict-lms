// CICT Learning Modules: role dashboards, module catalog and viewer, the instructor's module
// builder, and the AI content studio. Loaded on demand by lms.js (after sign-in).
const L = window.LMS, H = L.h, CAD = window.CAD;
const { esc, linkify, when, toast, fail, crumb, render, busy, rerender } = H;
const fb = H.fb, db = H.db;
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];

/* ================= shared helpers ================= */
const col = (...p) => fb.collection(db, ...p);
const mapDocs = q => q.docs.map(d => ({ id: d.id, ...d.data() }));
const byOrder = (a, b) => (a.order || 0) - (b.order || 0);
const first = () => (L.user.displayName || '').split(' ')[0] || 'there';
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const badge = m => esc((m.code || m.title.split(/\s+/).map(w => w[0]).join('')).slice(0, 4).toUpperCase());
const dk = id => 'x:' + id; // progress key for a material inside the learner's synced progress
const svg = d => `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const TYPES = {
  text: { label: 'Reading', ico: svg('<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h7"/>') },
  link: { label: 'Link', ico: svg('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>') },
  video: { label: 'Video', ico: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>') },
  interactive: { label: 'Interactive', ico: svg('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>') }
};
const MAX_HTML = 250000;

// Modal form. Resolves with the field values, or null when cancelled.
function ask({ title, intro = '', fields, submit = 'Save' }) {
  return new Promise(res => {
    const d = document.createElement('dialog'); d.className = 'dlg';
    const field = x => `<label>${esc(x.label)}${x.type === 'textarea'
      ? `<textarea name="${x.name}" rows="${x.rows || 4}" maxlength="${x.max || 5000}" ${x.required ? 'required' : ''} placeholder="${esc(x.placeholder || '')}">${esc(x.value || '')}</textarea>`
      : x.type === 'select'
        ? `<select name="${x.name}">${x.options.map(o => `<option value="${esc(o[0])}" ${o[0] === x.value ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select>`
        : `<input name="${x.name}" type="${x.type || 'text'}" maxlength="${x.max || 200}" ${x.required ? 'required' : ''} placeholder="${esc(x.placeholder || '')}" value="${esc(x.value || '')}">`}${x.hint ? `<span class="note">${esc(x.hint)}</span>` : ''}</label>`;
    d.innerHTML = `<form class="dlg-f"><h2>${esc(title)}</h2>${intro ? `<p class="note">${esc(intro)}</p>` : ''}${fields.map(field).join('')}<div class="row end"><button type="button" class="btn" data-x>Cancel</button><button class="btn pri">${esc(submit)}</button></div></form>`;
    document.body.append(d);
    let out = null;
    d.addEventListener('close', () => { d.remove(); res(out); });
    $('[data-x]', d).onclick = () => d.close();
    $('form', d).onsubmit = e => { e.preventDefault(); out = Object.fromEntries(new FormData(e.target).entries()); d.close(); };
    d.showModal(); const f = $('input,textarea', d); if (f) f.focus();
  });
}
const httpsOk = u => !u || /^https:\/\/\S+$/.test(u);

// Small, safe markdown subset: headings, lists, bold, code, links, paragraphs.
function md(src) {
  const inline = t => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[\s(])(https:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  let html = '', list = '', para = [], code = null;
  const endList = () => { if (list) { html += `</${list}>`; list = ''; } };
  const endPara = () => { if (para.length) { html += `<p>${para.map(inline).join('<br>')}</p>`; para = []; } };
  for (const line of String(src || '').replace(/\r/g, '').split('\n')) {
    if (/^```/.test(line)) { if (code === null) { endPara(); endList(); code = []; } else { html += `<pre><code>${esc(code.join('\n'))}</code></pre>`; code = null; } continue; }
    if (code !== null) { code.push(line); continue; }
    let m;
    if (!line.trim()) { endPara(); endList(); }
    else if ((m = line.match(/^(#{1,3})\s+(.*)/))) { endPara(); endList(); html += `<h${m[1].length + 2}>${inline(m[2])}</h${m[1].length + 2}>`; }
    else if ((m = line.match(/^\s*[-*]\s+(.*)/))) { endPara(); if (list !== 'ul') { endList(); html += '<ul>'; list = 'ul'; } html += `<li>${inline(m[1])}</li>`; }
    else if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) { endPara(); if (list !== 'ol') { endList(); html += '<ol>'; list = 'ol'; } html += `<li>${inline(m[1])}</li>`; }
    else { endList(); para.push(line); }
  }
  if (code !== null) html += `<pre><code>${esc(code.join('\n'))}</code></pre>`;
  endPara(); endList(); return html;
}

// Interactive content is untrusted (AI or pasted code). It runs in a sandboxed iframe with no
// access to this page, and a Content-Security-Policy that blocks every network request.
export function sandboxDoc(html) {
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'">`;
  const rs = `<script>(function(){function s(){try{parent.postMessage({cictH:document.documentElement.scrollHeight},'*')}catch(e){}}addEventListener('load',s);addEventListener('resize',s);if(window.ResizeObserver)new ResizeObserver(s).observe(document.documentElement)})()<\/script>`;
  let h = String(html || '');
  if (/<head[\s>]/i.test(h)) h = h.replace(/<head([^>]*)>/i, m => m + csp);
  else if (/<html[\s>]/i.test(h)) h = h.replace(/<html([^>]*)>/i, m => m + '<head>' + csp + '</head>');
  else h = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' + csp + '</head><body>' + h + '</body></html>';
  return /<\/body>/i.test(h) ? h.replace(/<\/body>/i, rs + '</body>') : h + rs;
}
const frames = new Set();
addEventListener('message', e => {
  for (const f of frames) {
    if (!f.isConnected) { frames.delete(f); continue; }
    if (e.source !== f.contentWindow) continue;
    const h = +e.data?.cictH; if (h > 0) f.style.height = Math.min(+f.dataset.max, Math.max(+f.dataset.min, h + 4)) + 'px';
  }
});
function mountFrame(f, html, min = 360, max = 1400) {
  f.dataset.min = min; f.dataset.max = max; f.style.height = min + 'px'; frames.add(f); f.srcdoc = sandboxDoc(html);
}
const frameTag = (id, title) => `<iframe id="${id}" class="ia-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" title="${esc(title)}"></iframe>`;

function embedUrl(u) {
  let m;
  if ((m = u.match(/^https:\/\/(?:www\.)?youtube\.com\/watch\?(?:[^#]*&)?v=([\w-]{11})/)) || (m = u.match(/^https:\/\/youtu\.be\/([\w-]{11})/)) || (m = u.match(/^https:\/\/(?:www\.)?youtube\.com\/embed\/([\w-]{11})/))) return `https://www.youtube-nocookie.com/embed/${m[1]}`;
  if ((m = u.match(/^https:\/\/drive\.google\.com\/file\/d\/([\w-]+)/))) return `https://drive.google.com/file/d/${m[1]}/preview`;
  return null;
}

async function loadModule(mid) {
  const m = await fb.getDoc(fb.doc(db, 'modules', mid));
  if (!m.exists()) throw new Error('This module is not available.');
  const [us, ms] = await Promise.all([fb.getDocs(col('modules', mid, 'units')), fb.getDocs(col('modules', mid, 'materials'))]);
  const units = mapDocs(us).sort(byOrder), all = mapDocs(ms).sort(byOrder);
  units.forEach(u => u.mats = all.filter(x => x.unitId === u.id));
  return { M: { id: mid, ...m.data() }, units, mats: units.flatMap(u => u.mats) };
}
async function loadMyModules() {
  const q = L.role === 'admin' ? col('modules') : fb.query(col('modules'), fb.where('ownerUid', '==', L.user.uid));
  return mapDocs(await fb.getDocs(q)).sort((a, b) => a.title.localeCompare(b.title));
}
const touch = mid => fb.updateDoc(fb.doc(db, 'modules', mid), { updatedAt: fb.serverTimestamp() });
const status = m => m.published ? '<span class="pill st-done">Published</span>' : '<span class="pill">Draft</span>';

/* ================= dashboards ================= */
async function sectionInfo(s) {
  let students;
  try { students = (await fb.getCountFromServer(col('sections', s.id, 'members'))).data().count; }
  catch { students = (await fb.getDocs(col('sections', s.id, 'members'))).size; }
  const asg = mapDocs(await fb.getDocs(col('sections', s.id, 'assignments'))).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)).slice(0, 8);
  const grade = [];
  await Promise.all(asg.map(async a => {
    const q = await fb.getDocs(col('sections', s.id, 'assignments', a.id, 'submissions'));
    const n = q.docs.filter(d => d.data().grade == null).length;
    if (n) grade.push({ sid: s.id, section: s.name, aid: a.id, title: a.title, n });
  }));
  return { s, students, grade };
}

async function addClass() {
  const v = await ask({ title: 'Add a class', intro: 'Students join with a code that is created for you.', submit: 'Create class',
    fields: [{ name: 'name', label: 'Class name', required: true, max: 80, placeholder: 'BSIS 3-A · Cloud Applications Development' }, { name: 'term', label: 'Term', max: 40, placeholder: '1st Sem AY 2026–2027' }] });
  if (!v) return;
  try { const r = await L.createSection(v.name.trim(), v.term.trim()); toast('Class created. Join code: ' + r.code); location.hash = '/teach/' + r.id; } catch (e) { fail(e); }
}
async function addModule() {
  const v = await ask({ title: 'New module', intro: 'A module holds units, and each unit holds materials and interactive content. It stays a draft until you publish it.', submit: 'Create module',
    fields: [{ name: 'title', label: 'Module title', required: true, max: 120, placeholder: 'Database Systems' }, { name: 'description', label: 'Short description', type: 'textarea', rows: 3, max: 2000 },
      { name: 'code', label: 'Badge text', max: 4, hint: 'Up to 4 letters shown on the module icon, e.g. DBS', placeholder: 'DBS' }] });
  if (!v) return;
  try {
    const ref = await fb.addDoc(col('modules'), { title: v.title.trim(), description: v.description.trim(), code: v.code.trim().toUpperCase(), ownerUid: L.user.uid, ownerName: L.user.displayName || L.user.email, published: false, createdAt: fb.serverTimestamp(), updatedAt: fb.serverTimestamp() });
    toast('Module created.'); location.hash = '/build/' + ref.id;
  } catch (e) { fail(e); }
}

export function instructorDash(main) {
  render(main, async () => {
    const admin = L.role === 'admin', uid = L.user.uid;
    const [sq, mods] = await Promise.all([
      fb.getDocs(admin ? col('sections') : fb.query(col('sections'), fb.where('ownerUid', '==', uid))), loadMyModules()]);
    const sections = mapDocs(sq).sort((a, b) => ((a.archived ? 1 : 0) - (b.archived ? 1 : 0)) || (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
    const info = await Promise.all(sections.filter(s => !s.archived).map(sectionInfo));
    const students = info.reduce((t, i) => t + i.students, 0), grade = info.flatMap(i => i.grade), toGrade = grade.reduce((t, g) => t + g.n, 0);
    const pub = mods.filter(m => m.published).length;
    const empty = !sections.length && !mods.length;
    return {
      html: `<header class="dhead"><div><p class="eyebrow">Instructor view</p><h1>Welcome, ${esc(first())}</h1><p class="ld">Manage your classes, build modules, and create interactive content.</p></div></header>
      <div class="qa"><button class="btn pri lg" id="qa-class">+ Add class</button><button class="btn lg" id="qa-mod">+ New module</button><a class="btn lg gold" href="#/studio/new">${CAD.NI.spark} Create interactive content</a></div>
      <section class="stats" aria-label="Overview">
        <div class="stat"><span class="si b">${CAD.NI.classes}</span><div><span>Classes</span><b>${info.length}</b></div></div>
        <div class="stat"><span class="si g">${CAD.NI.path}</span><div><span>Students</span><b>${students}</b></div></div>
        <div class="stat"><span class="si o">${CAD.NI.teach}</span><div><span>To grade</span><b>${toGrade}</b></div></div>
        <div class="stat"><span class="si b">${CAD.NI.grid}</span><div><span>Modules</span><b>${pub}/${mods.length}</b><small>published</small></div></div></section>
      ${empty ? `<section class="card start"><div class="ch"><h2>Getting started</h2></div><ol class="steps">
        <li><b>Add a class.</b> You get a join code to share with students.</li>
        <li><b>Create a module.</b> Add units and materials: readings, links, videos.</li>
        <li><b>Use the content studio.</b> Describe an activity and let AI draft it as interactive content.</li>
        <li><b>Preview as a student.</b> Use the button in the sidebar to see what students see.</li></ol></section>` : ''}
      <div class="dgrid"><section class="card"><div class="ch"><h2>Your classes</h2><a class="lnk" href="#/teach">All classes</a></div>
        ${info.length ? `<div class="lrows">${info.map(i => `<a class="listrow" href="#/teach/${i.s.id}"><span><b>${esc(i.s.name)}</b><small>${esc(i.s.term || '')}${admin && i.s.ownerUid !== uid ? ' · ' + esc(i.s.ownerName) : ''} · code <span class="code">${esc(i.s.code)}</span></small></span><span class="pill">${plural(i.students, 'student')}</span></a>`).join('')}</div>` : '<p class="note">No classes yet. Use <b>Add class</b> to create one.</p>'}</section>
        <section class="card"><div class="ch"><h2>Needs grading</h2></div>
        ${grade.length ? `<div class="lrows">${grade.map(g => `<a class="listrow" href="#/teach/${g.sid}/a/${g.aid}"><span><b>${esc(g.title)}</b><small>${esc(g.section)}</small></span><span class="pill warn">${g.n} to grade</span></a>`).join('')}</div>` : '<p class="note">You are all caught up. New submissions will show up here.</p>'}</section></div>
      <section class="card"><div class="ch"><h2>Your modules</h2><a class="lnk" href="#modules">Manage modules</a></div>
        ${mods.length ? `<div class="lrows">${mods.map(m => `<a class="listrow" href="#/build/${m.id}"><span class="mark mbadge sm">${badge(m)}</span><span><b>${esc(m.title)}</b><small>${esc((m.description || 'No description yet').slice(0, 90))}</small></span>${status(m)}</a>`).join('')}</div>` : '<p class="note">No modules yet. Use <b>New module</b> to start building.</p>'}</section>`,
      bind: m => { $('#qa-class', m).onclick = addClass; $('#qa-mod', m).onclick = addModule; }
    };
  });
}

async function mySections() {
  const ids = Object.keys(L.profile?.sections || {});
  const rows = await Promise.all(ids.map(async id => { try { const s = await fb.getDoc(fb.doc(db, 'sections', id)); return s.exists() ? { id, ...s.data() } : null; } catch { return null; } }));
  return rows.filter(Boolean);
}
async function dueList(sections) {
  const out = [];
  await Promise.all(sections.filter(s => !s.archived).map(async s => {
    const asg = await fb.getDocs(col('sections', s.id, 'assignments'));
    await Promise.all(asg.docs.map(async d => {
      const sub = await fb.getDoc(fb.doc(db, 'sections', s.id, 'assignments', d.id, 'submissions', L.user.uid));
      if (!sub.exists()) out.push({ sid: s.id, section: s.name, title: d.data().title, points: d.data().points, due: d.data().due?.toDate?.() || null });
    }));
  }));
  return out.sort((x, y) => (x.due ? x.due.getTime() : 9e15) - (y.due ? y.due.getTime() : 9e15));
}

export function studentDash(main) {
  render(main, async () => {
    const [sections, mods] = await Promise.all([mySections(), fb.getDocs(fb.query(col('modules'), fb.where('published', '==', true))).then(mapDocs)]);
    const due = await dueList(sections), now = new Date();
    const nx = CAD.nextUp(), n = CAD.allDone(), tot = CAD.LS.length, [qr, qt] = CAD.qStats();
    return {
      html: `<header class="dhead"><div><p class="eyebrow">Student dashboard</p><h1>Welcome back, ${esc(first())}</h1><p class="ld">Here is what is next across your classes and modules.</p></div>
        <a class="btn pri lg" href="#${n ? nx.id : 'cad'}">${n ? 'Resume learning' : 'Start learning'} →</a></header>
      <section class="stats" aria-label="Your progress">
        <div class="stat"><div class="ring">${CAD.ringSvg(n / tot, 56, 6, 'var(--orange)', 'var(--line)')}<b>${Math.round(n / tot * 100)}%</b></div><div><span>CAD progress</span><b>${n} / ${tot}</b><small>lessons</small></div></div>
        <div class="stat"><span class="si g">${CAD.IC.quiz}</span><div><span>Quiz, first try</span><b>${qr} / ${qt}</b><small>correct</small></div></div>
        <div class="stat"><span class="si b">${CAD.NI.classes}</span><div><span>Classes</span><b>${sections.length}</b><small>joined</small></div></div>
        <div class="stat"><span class="si o">${CAD.NI.clock}</span><div><span>To do</span><b>${due.length}</b><small>assignments</small></div></div></section>
      <div class="dgrid">${CAD.contCard(nx)}
        <section class="card"><div class="ch"><h2>To do</h2><a class="lnk" href="#/classes">My classes</a></div>
        ${due.length ? `<div class="lrows">${due.slice(0, 6).map(d => `<a class="listrow" href="#/class/${d.sid}"><span><b>${esc(d.title)}</b><small>${esc(d.section)} · ${esc(d.points || 0)} pts</small></span><span class="pill ${d.due && d.due < now ? 'bad' : ''}">${d.due ? (d.due < now ? 'Overdue · ' : 'Due ') + when(d.due) : 'No due date'}</span></a>`).join('')}</div>` : `<p class="note">${sections.length ? 'Nothing due. Nice work!' : 'Join a class to see assignments here.'}</p>`}</section></div>
      ${sections.length ? '' : `<section class="card start"><div class="ch"><h2>Join your class</h2></div><p>Ask your instructor for the join code, then open <a href="#/classes">My classes</a> and enter it.</p></section>`}
      <section class="card"><div class="ch"><h2>Modules</h2><a class="lnk" href="#modules">Browse all</a></div><div class="lrows">
        <a class="listrow" href="#cad"><span class="mark mbadge sm">CAD</span><span><b>Cloud Applications Development</b><small>Built-in module · ${Math.round(n / tot * 100)}% complete</small></span><span class="pill ${n ? 'st-cur' : ''}">${n ? 'In progress' : 'Not started'}</span></a>
        ${mods.map(m => `<a class="listrow" href="#/m/${m.id}"><span class="mark mbadge sm">${badge(m)}</span><span><b>${esc(m.title)}</b><small>${esc((m.description || '').slice(0, 90))}</small></span></a>`).join('')}</div></section>`
    };
  });
}

/* ================= catalog and viewer ================= */
const modCard = m => `<article class="mcard"><div class="mc-top"><span class="mark mbadge lg">${badge(m)}</span></div><p class="tag2">By ${esc(m.ownerName || 'CICT')}</p>
  <h2><a href="#/m/${m.id}">${esc(m.title)}</a></h2><p class="note">${esc(m.description || '')}</p><div class="row"><a class="btn pri" href="#/m/${m.id}">Open module →</a></div></article>`;

export function catalog(main) {
  render(main, async () => {
    const mods = mapDocs(await fb.getDocs(fb.query(col('modules'), fb.where('published', '==', true)))).sort((a, b) => a.title.localeCompare(b.title));
    return { html: `<header class="dhead"><div><p class="eyebrow">College of Information and Communications Technology · West Visayas State University</p><h1>CICT Learning Modules</h1>
      <p class="ld">Interactive, self-paced modules for CICT students. Open a module to work through its units.</p></div></header>
      <div class="modgrid">${CAD.cadCard()}${mods.map(modCard).join('')}${mods.length ? '' : '<article class="mcard soon"><span class="mark mbadge lg ghost">+</span><h2>More modules coming</h2><p class="note">New CICT modules will appear here as instructors publish them.</p></article>'}</div>` };
  });
}

export function viewModule(main, mid, matId) {
  render(main, async () => {
    const { M, units, mats } = await loadModule(mid);
    const draft = !M.published ? '<div class="draftbar">Draft: students cannot see this module until you publish it.</div>' : '';
    const done = mats.filter(x => CAD.done(dk(x.id))).length;
    if (!matId) {
      const nx = mats.find(x => !CAD.done(dk(x.id))) || mats[0];
      return { html: `${crumb(['Modules', '#modules'], [M.title])}${draft}
        <header class="dhead"><div><p class="eyebrow"><span class="mark mbadge xs">${badge(M)}</span> Module · ${esc(M.ownerName || '')}</p><h1>${esc(M.title)}</h1><p class="ld">${esc(M.description || '')}</p></div>
        ${nx ? `<a class="btn pri lg" href="#/m/${mid}/${nx.id}">${done ? 'Resume' : 'Start module'} →</a>` : ''}</header>
        ${mats.length ? `<div class="bar mbar"><i style="width:${done / mats.length * 100}%"></i></div><p class="note">${done} of ${plural(mats.length, 'item')} complete</p>` : ''}
        ${units.length ? units.map((u, i) => `<section class="card unitc"><div class="ch"><h2>Unit ${i + 1}: ${esc(u.title)}</h2><span class="pill">${u.mats.filter(x => CAD.done(dk(x.id))).length}/${u.mats.length}</span></div>
          ${u.summary ? `<p class="note">${esc(u.summary)}</p>` : ''}
          <ol class="mats">${u.mats.map(x => `<li><a href="#/m/${mid}/${x.id}"><span class="dn ${CAD.done(dk(x.id)) ? 'on' : ''}">${CAD.done(dk(x.id)) ? CAD.CHK : ''}</span><span><b>${esc(x.title)}</b><small>${TYPES[x.type]?.ico || ''} ${TYPES[x.type]?.label || ''}</small></span></a></li>`).join('') || '<li class="note">No materials in this unit yet.</li>'}</ol></section>`).join('') : '<section class="card"><p class="note">This module has no units yet.</p></section>'}` };
    }
    const i = mats.findIndex(x => x.id === matId); if (i < 0) throw new Error('That item is not in this module.');
    const x = mats[i], u = units.find(u => u.id === x.unitId), pv = mats[i - 1], nx = mats[i + 1], dn = CAD.done(dk(x.id));
    let body = '';
    if (x.type === 'text') body = `<div class="prose">${md(x.body)}</div>`;
    else if (x.type === 'interactive') body = `<div class="ia">${frameTag('ia', x.title)}</div><p class="note">This activity runs in a protected frame and cannot access your account.</p>`;
    else {
      const emb = x.type === 'video' && embedUrl(x.url || '');
      body = `${x.body ? `<div class="prose">${md(x.body)}</div>` : ''}${emb ? `<div class="vid"><iframe src="${esc(emb)}" title="${esc(x.title)}" allow="fullscreen; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>` : ''}
        ${x.url ? `<p><a class="btn ${emb ? '' : 'pri'}" href="${esc(x.url)}" target="_blank" rel="noopener">Open ${x.type === 'video' ? 'video' : 'link'} ↗</a></p>` : ''}`;
    }
    return { html: `${crumb(['Modules', '#modules'], [M.title, '#/m/' + mid], [u ? u.title : x.title])}${draft}
      <div class="lhead"><span class="kind">${TYPES[x.type]?.ico || ''} ${TYPES[x.type]?.label || ''} · item ${i + 1} of ${mats.length}</span><h1>${esc(x.title)}</h1></div>${body}
      <div class="lnav">${pv ? `<a class="btn" href="#/m/${mid}/${pv.id}">← Previous</a>` : `<a class="btn" href="#/m/${mid}">← Module</a>`}
      <button class="btn ${dn ? 'done' : 'pri'}" id="mk">${dn ? 'Completed ✓' : nx ? 'Complete and continue →' : 'Complete the module'}</button>${nx ? `<a class="btn" href="#/m/${mid}/${nx.id}">Next →</a>` : `<a class="btn" href="#/m/${mid}">Module overview</a>`}</div>`,
    bind: m => {
      if (x.type === 'interactive') mountFrame($('#ia', m), x.html || '', 420, 1200);
      $('#mk', m).onclick = () => { const was = CAD.done(dk(x.id)); CAD.toggle(dk(x.id)); if (was) rerender(); else location.hash = nx ? `/m/${mid}/${nx.id}` : `/m/${mid}`; };
    } };
  });
}

/* ================= instructor: modules and the builder ================= */
export function myModules(main) {
  render(main, async () => {
    const mods = await loadMyModules();
    return {
      html: `<header class="dhead"><div><p class="eyebrow">Instructor view</p><h1>Modules</h1><p class="ld">Build modules from units and materials. Publish a module when students should see it.</p></div>
        <div class="row"><button class="btn pri lg" id="nm">+ New module</button><a class="btn lg gold" href="#/studio/new">${CAD.NI.spark} Content studio</a></div></header>
      <div class="modgrid"><article class="mcard"><div class="mc-top"><span class="mark mbadge lg">CAD</span><span class="pill">Built-in</span></div><p class="tag2">BSIS 3 · 8 units · 32 lessons</p><h2><a href="#cad">Cloud Applications Development</a></h2>
        <p class="note">The built-in course. Attach it to a class from the class settings, or open it to review the lessons.</p><div class="row"><a class="btn" href="#cad">Open module</a></div></article>
      ${mods.map(m => `<article class="mcard"><div class="mc-top"><span class="mark mbadge lg">${badge(m)}</span>${status(m)}</div><p class="tag2">${L.role === 'admin' && m.ownerUid !== L.user.uid ? esc(m.ownerName) : 'Your module'} · updated ${when(m.updatedAt)}</p>
        <h2><a href="#/build/${m.id}">${esc(m.title)}</a></h2><p class="note">${esc(m.description || 'No description yet.')}</p><div class="row"><a class="btn pri" href="#/build/${m.id}">Edit module</a><a class="btn" href="#/m/${m.id}">Preview</a></div></article>`).join('')}
      ${mods.length ? '' : '<article class="mcard soon"><span class="mark mbadge lg ghost">+</span><h2>Create your first module</h2><p class="note">Click <b>New module</b>, then add units and materials.</p></article>'}</div>`,
      bind: m => { $('#nm', m).onclick = addModule; }
    };
  });
}

const matFields = (type, x = {}) => [
  { name: 'title', label: 'Title', required: true, max: 120, value: x.title },
  ...(type === 'text' ? [{ name: 'body', label: 'Content', type: 'textarea', rows: 12, max: 50000, required: true, value: x.body, hint: 'Supports # headings, - lists, **bold**, `code`, and https:// links.' }]
    : [{ name: 'url', label: type === 'video' ? 'Video link' : 'Link', type: 'url', required: true, max: 600, value: x.url, placeholder: 'https://', hint: type === 'video' ? 'YouTube and Google Drive links play inside the page; other links open in a new tab.' : 'Google Drive, Docs, Slides, GitHub… (https only)' },
      { name: 'body', label: 'Description (optional)', type: 'textarea', rows: 4, max: 20000, value: x.body }])];

export function editModule(main, mid) {
  render(main, async () => {
    const { M, units } = await loadModule(mid);
    const mref = fb.doc(db, 'modules', mid), mat = (...p) => fb.doc(db, 'modules', mid, ...p);
    const nextOrder = list => (list.reduce((t, x) => Math.max(t, x.order || 0), 0)) + 1;
    return {
      html: `${crumb(['Modules', '#modules'], [M.title])}
      <header class="dhead"><div><p class="eyebrow">Module builder</p><h1><span class="mark mbadge xs">${badge(M)}</span> ${esc(M.title)} ${status(M)}</h1><p class="ld">${esc(M.description || 'Add a description in Settings.')}</p></div>
        <div class="row"><button class="btn ${M.published ? '' : 'pri'}" id="pub">${M.published ? 'Unpublish' : 'Publish'}</button><a class="btn" href="#/m/${mid}">Preview</a><button class="btn" id="set">Settings</button><button class="btn danger" id="del">Delete</button></div></header>
      ${units.map((u, i) => `<section class="card unitc"><div class="ch"><div><span class="tag2">Unit ${i + 1}</span><h2>${esc(u.title)}</h2></div>
        <div class="row tight"><button class="btn sm" data-act="unit-up" data-id="${u.id}" aria-label="Move unit up" ${i ? '' : 'disabled'}>↑</button><button class="btn sm" data-act="unit-down" data-id="${u.id}" aria-label="Move unit down" ${i < units.length - 1 ? '' : 'disabled'}>↓</button>
        <button class="btn sm" data-act="unit-edit" data-id="${u.id}">Edit</button><button class="btn sm danger" data-act="unit-del" data-id="${u.id}">Delete</button></div></div>
        ${u.summary ? `<p class="note">${esc(u.summary)}</p>` : ''}
        <ol class="bmats">${u.mats.map((x, j) => `<li><span class="bm-t">${TYPES[x.type]?.ico || ''}<span><b>${esc(x.title)}</b><small>${TYPES[x.type]?.label || x.type}</small></span></span>
          <span class="row tight"><button class="btn sm" data-act="mat-up" data-id="${x.id}" data-unit="${u.id}" aria-label="Move up" ${j ? '' : 'disabled'}>↑</button><button class="btn sm" data-act="mat-down" data-id="${x.id}" data-unit="${u.id}" aria-label="Move down" ${j < u.mats.length - 1 ? '' : 'disabled'}>↓</button>
          <button class="btn sm" data-act="mat-edit" data-id="${x.id}" data-type="${x.type}">${x.type === 'interactive' ? 'Open in studio' : 'Edit'}</button><button class="btn sm danger" data-act="mat-del" data-id="${x.id}">Delete</button></span></li>`).join('') || '<li class="note">No materials yet. Add one below.</li>'}</ol>
        <div class="row addrow"><span class="note">Add:</span><button class="btn sm" data-act="mat-add" data-type="text" data-unit="${u.id}">+ Reading</button><button class="btn sm" data-act="mat-add" data-type="link" data-unit="${u.id}">+ Link</button><button class="btn sm" data-act="mat-add" data-type="video" data-unit="${u.id}">+ Video</button>
        <a class="btn sm gold" href="#/studio/${mid}/new/${u.id}">${CAD.NI.spark} Interactive (AI studio)</a></div></section>`).join('')}
      ${units.length ? '' : '<section class="card start"><p><b>No units yet.</b> Units group related materials, like chapters. Add your first one to start building.</p></section>'}
      <p><button class="btn pri lg" id="au">+ Add unit</button></p>`,
      bind: m => {
        const unitOf = id => units.find(u => u.id === id);
        const swap = async (list, id, dir, path) => {
          const i = list.findIndex(x => x.id === id), j = i + dir; if (j < 0 || j >= list.length) return;
          const w = fb.writeBatch(db); w.update(mat(path, list[i].id), { order: list[j].order }); w.update(mat(path, list[j].id), { order: list[i].order }); await w.commit(); rerender();
        };
        const act = async (b) => {
          const { act: a, id, unit, type } = b.dataset;
          if (a === 'unit-up' || a === 'unit-down') return swap(units, id, a === 'unit-up' ? -1 : 1, 'units');
          if (a === 'mat-up' || a === 'mat-down') return swap(unitOf(unit).mats, id, a === 'mat-up' ? -1 : 1, 'materials');
          if (a === 'unit-edit') {
            const u = unitOf(id), v = await ask({ title: 'Edit unit', fields: [{ name: 'title', label: 'Unit title', required: true, max: 120, value: u.title }, { name: 'summary', label: 'Summary', type: 'textarea', rows: 3, max: 1000, value: u.summary }] });
            if (v) { await fb.updateDoc(mat('units', id), { title: v.title.trim(), summary: v.summary.trim() }); await touch(mid); rerender(); } return;
          }
          if (a === 'unit-del') {
            const u = unitOf(id); if (!confirm(`Delete "${u.title}" and its ${plural(u.mats.length, 'material')}?`)) return;
            const w = fb.writeBatch(db); u.mats.forEach(x => w.delete(mat('materials', x.id))); w.delete(mat('units', id)); await w.commit(); await touch(mid); rerender(); return;
          }
          if (a === 'mat-add') {
            const v = await ask({ title: 'Add ' + TYPES[type].label.toLowerCase(), fields: matFields(type), submit: 'Add' }); if (!v) return;
            if (!httpsOk(v.url)) return toast('Links must start with https://', true);
            const data = { unitId: unit, type, title: v.title.trim(), order: nextOrder(unitOf(unit).mats), updatedAt: fb.serverTimestamp() };
            if (v.body) data.body = v.body.trim(); if (v.url) data.url = v.url.trim();
            await fb.addDoc(fb.collection(db, 'modules', mid, 'materials'), data); await touch(mid); toast('Added.'); rerender(); return;
          }
          if (a === 'mat-edit') {
            if (type === 'interactive') { location.hash = `/studio/${mid}/${id}`; return; }
            const x = units.flatMap(u => u.mats).find(x => x.id === id), v = await ask({ title: 'Edit ' + TYPES[type].label.toLowerCase(), fields: matFields(type, x) }); if (!v) return;
            if (!httpsOk(v.url)) return toast('Links must start with https://', true);
            await fb.updateDoc(mat('materials', id), { title: v.title.trim(), body: (v.body || '').trim(), ...(type !== 'text' ? { url: v.url.trim() } : {}), updatedAt: fb.serverTimestamp() }); await touch(mid); rerender(); return;
          }
          if (a === 'mat-del') { if (!confirm('Delete this material?')) return; await fb.deleteDoc(mat('materials', id)); await touch(mid); rerender(); }
        };
        m.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b && !b.disabled) busy(b, () => act(b)); });
        $('#au', m).onclick = async () => {
          const v = await ask({ title: 'Add unit', fields: [{ name: 'title', label: 'Unit title', required: true, max: 120, placeholder: 'Unit 1: Getting started' }, { name: 'summary', label: 'Summary (optional)', type: 'textarea', rows: 3, max: 1000 }], submit: 'Add unit' });
          if (!v) return;
          try { await fb.addDoc(fb.collection(db, 'modules', mid, 'units'), { title: v.title.trim(), summary: v.summary.trim(), order: nextOrder(units) }); await touch(mid); rerender(); } catch (e) { fail(e); }
        };
        $('#pub', m).onclick = e => busy(e.target, async () => {
          if (!M.published && !confirm('Publish this module? All signed-in students will be able to open it.')) return;
          await fb.updateDoc(mref, { published: !M.published, updatedAt: fb.serverTimestamp() }); toast(M.published ? 'Module is now a draft.' : 'Module published.'); rerender();
        });
        $('#set', m).onclick = async () => {
          const v = await ask({ title: 'Module settings', fields: [{ name: 'title', label: 'Title', required: true, max: 120, value: M.title }, { name: 'description', label: 'Description', type: 'textarea', rows: 3, max: 2000, value: M.description },
            { name: 'code', label: 'Badge text', max: 4, value: M.code, hint: 'Up to 4 letters shown on the module icon' }] });
          if (v) try { await fb.updateDoc(mref, { title: v.title.trim(), description: v.description.trim(), code: v.code.trim().toUpperCase(), updatedAt: fb.serverTimestamp() }); rerender(); } catch (e) { fail(e); }
        };
        $('#del', m).onclick = e => { if (!confirm(`Delete "${M.title}" and everything in it? This cannot be undone.`)) return; busy(e.target, async () => {
          const ops = [...units.flatMap(u => u.mats.map(x => mat('materials', x.id))), ...units.map(u => mat('units', u.id))];
          for (let i = 0; i < ops.length; i += 400) { const w = fb.writeBatch(db); ops.slice(i, i + 400).forEach(r => w.delete(r)); await w.commit(); }
          await fb.deleteDoc(mref); toast('Module deleted.'); location.hash = 'modules';
        }); };
      }
    };
  });
}

/* ================= AI content studio ================= */
const FENCE = '`'.repeat(3);
const INTERACTIONS = {
  sim: 'a simulation with sliders and toggles that update live numbers and a simple chart or visual',
  anim: 'a step-by-step animation with Play, Pause, Step and Reset controls and a caption explaining each step',
  diagram: 'an interactive diagram where selecting each part reveals what it does and how it connects to the others',
  quiz: 'a short interactive quiz or flashcard set with instant feedback, explanations and a score',
  match: 'a drag-and-drop (also keyboard-operable) matching or ordering activity with instant feedback',
  other: 'whatever interaction teaches this topic best'
};
const RULES = [
  'One self-contained HTML document: inline <style> and <script> only. No external libraries, fonts, images, iframes or network requests (it runs in a sandbox that blocks them).',
  'Do not use localStorage, sessionStorage, cookies, alert(), confirm(), prompt(), fetch, XMLHttpRequest or WebSocket.',
  'Responsive from 360px wide; every control has a visible label; fully keyboard operable with a visible focus ring; text contrast of at least 4.5:1.',
  'Support light and dark mode with prefers-color-scheme. Palette: blue #045ba8, gold #fdc700, orange #f48128, green #2f9e44. Use system-ui fonts.',
  'Open with a one-sentence learning goal and short "how to use" instructions. Update numbers, visuals and a plain-language caption live as the learner interacts, so each change shows cause and effect.',
  'Keep it under 40 KB, with readable code and no placeholder text.'
];
const SYSTEM = `You are an expert instructional designer and front-end developer who builds small, polished, self-contained interactive learning objects for college students. Reply with exactly one complete HTML document inside a single ${FENCE}html code block and nothing else.`;
const buildPrompt = f => [`Create an interactive learning object about: ${f.topic}`, `Audience: ${f.level} CICT (Information and Communications Technology) college students.`, `Interaction style: ${INTERACTIONS[f.type]}.`,
  f.extra ? `Extra requirements: ${f.extra}` : '', 'Requirements:', ...RULES.map(r => '- ' + r)].filter(Boolean).join('\n');
const refinePrompt = (html, change) => `Here is the current HTML document:\n\n${FENCE}html\n${html}\n${FENCE}\n\nApply this change: ${change}\n\nKeep everything else working and follow the same requirements as before. Reply with the complete updated HTML document in a single ${FENCE}html code block.`;
function extractHtml(t) {
  const m = t.match(/```(?:html)?[ \t]*\n([\s\S]*?)(?:```|$)/i);
  let h = m ? m[1] : t; const i = h.search(/<!doctype|<html/i); if (i > 0) h = h.slice(i);
  return h.trim();
}
const MODELS = [['claude-sonnet-5-5', 'Claude Sonnet 5.5 (recommended)'], ['claude-opus-5-5', 'Claude Opus 5.5 (best quality, slower)'], ['claude-haiku-5-5', 'Claude Haiku 5.5 (fastest, lowest cost)']];
const KEY = 'cict-ai-key', MODEL = 'cict-ai-model', DRAFT = 'cict-studio-draft';
const store = {
  get: k => { try { return sessionStorage.getItem(k) || localStorage.getItem(k) || ''; } catch { return ''; } },
  set: (k, v, remember) => { try { sessionStorage.removeItem(k); localStorage.removeItem(k); (remember ? localStorage : sessionStorage).setItem(k, v); } catch { } },
  del: k => { try { sessionStorage.removeItem(k); localStorage.removeItem(k); } catch { } }
};
function aiError(status, msg) {
  if (status === 401) return 'The AI service rejected that API key. Check it in "AI connection".';
  if (status === 403) return 'This API key is not allowed to use that model or feature.' + (msg ? ' ' + msg : '');
  if (status === 429) return 'Rate limit reached or credit used up. Wait a moment and try again, or check your Anthropic billing.';
  if (status === 400) return 'The AI service could not accept the request. ' + (msg || '');
  if (status >= 500) return 'The AI service is busy right now. Please try again in a minute.';
  return msg || 'The AI request failed.';
}
async function streamClaude({ key, model, system, user, signal, onText }) {
  let r;
  try {
    r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', signal,
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model, max_tokens: 16000, stream: true, system, messages: [{ role: 'user', content: user }] }) });
  } catch (e) { if (e.name === 'AbortError') throw e; throw new Error('Could not reach the AI service. Check your connection; a school network filter may be blocking api.anthropic.com.'); }
  if (!r.ok) { let m = ''; try { m = (await r.json()).error?.message || ''; } catch { } throw new Error(aiError(r.status, m)); }
  const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '', text = '', cut = false;
  for (;;) {
    const { done, value } = await rd.read(); if (done) break;
    buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const ev = buf.slice(0, i); buf = buf.slice(i + 2);
      const line = ev.split('\n').find(l => l.startsWith('data:')); if (!line) continue;
      let j; try { j = JSON.parse(line.slice(5)); } catch { continue; }
      if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') { text += j.delta.text; onText(text); }
      else if (j.type === 'message_delta' && j.delta?.stop_reason === 'max_tokens') cut = true;
      else if (j.type === 'error') throw new Error(aiError(0, j.error?.message));
    }
  }
  return { text, cut };
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch {
    const a = document.createElement('textarea'); a.value = t; a.style.cssText = 'position:fixed;opacity:0'; document.body.append(a); a.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { } a.remove(); return ok;
  }
}
const EXAMPLE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Autoscaling playground</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--ink:#1c2430;--mute:#5a6270;--card:#f4f7fb;--line:#dde4ee;--blue:#045ba8;--orange:#f48128;--green:#2f9e44}
@media(prefers-color-scheme:dark){:root{--bg:#0a1626;--ink:#e9eef5;--mute:#a3b3c8;--card:#112239;--line:#26405f}}
*{box-sizing:border-box}body{margin:0;padding:16px;font:16px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--ink)}
h1{font-size:22px;margin:0 0 4px}p{margin:.3em 0;color:var(--mute)}
.panel{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;margin-top:14px}
label{display:flex;justify-content:space-between;font-weight:600;margin-top:8px}input[type=range]{width:100%;height:36px;accent-color:var(--blue)}
.pods{display:flex;flex-wrap:wrap;gap:6px;min-height:34px;margin-top:8px}.pod{width:26px;height:26px;border-radius:6px;background:var(--green)}.pod.hot{background:var(--orange)}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:10px}.stats b{display:block;font-size:24px}
input:focus-visible{outline:3px solid var(--orange);outline-offset:2px}
</style></head><body>
<h1>Autoscaling playground</h1><p>Goal: see how an autoscaler adds pods as traffic grows. Drag the sliders and watch the pods, load and cost change.</p>
<div class="panel"><label for="rps">Traffic <output id="rpsv"></output></label><input id="rps" type="range" min="0" max="2000" step="50" value="200">
<label for="cap">Capacity per pod <output id="capv"></output></label><input id="cap" type="range" min="50" max="300" step="10" value="100">
<div class="pods" id="pods" aria-label="Running pods"></div>
<div class="stats"><div><span>Pods</span><b id="n">0</b></div><div><span>Load per pod</span><b id="l">0%</b></div><div><span>Monthly cost</span><b id="c">0</b></div></div>
<p id="msg" role="status"></p></div>
<script>
var $=function(i){return document.getElementById(i)};
function run(){var r=+$('rps').value,c=+$('cap').value,n=Math.max(1,Math.ceil(r/(c*0.7))),load=Math.round(r/(n*c)*100);
$('rpsv').textContent=r+' req/s';$('capv').textContent=c+' req/s';$('n').textContent=n;$('l').textContent=load+'%';$('c').textContent='\\u20B1'+(n*1200).toLocaleString('en-PH');
var h='';for(var i=0;i<Math.min(n,60);i++)h+='<span class="pod'+(load>85?' hot':'')+'"></span>';$('pods').innerHTML=h;
$('msg').textContent=r===0?'No traffic: one pod stays warm.':load>85?'Pods are running hot: add capacity.':'Scaled to '+n+' pod'+(n>1?'s':'')+' to keep each near 70% busy.'}
$('rps').oninput=run;$('cap').oninput=run;run();
<\/script></body></html>`;

export function studio(main, mid, matId, unitHint) {
  render(main, async () => {
    const editing = matId && matId !== 'new' ? matId : null;
    const mods = await loadMyModules();
    let curMod = mid && mid !== 'new' ? mid : '', mat = null, loaded = null;
    if (curMod) loaded = await loadModule(curMod);
    if (editing) {
      mat = loaded.mats.find(x => x.id === editing);
      if (!mat || mat.type !== 'interactive') throw new Error('That item is not interactive content.');
    }
    const draft = (() => { try { return editing ? null : JSON.parse(sessionStorage.getItem(DRAFT) || 'null'); } catch { return null; } })() || {};
    const unitTitle = mat && loaded.units.find(u => u.id === mat.unitId)?.title;
    return {
      cls: 'wide',
      html: `${crumb(...(loaded ? [['Modules', '#modules'], [loaded.M.title, '#/build/' + curMod], ['Content studio']] : [['Content studio']]))}
      <div class="lhead"><h1>${CAD.NI.spark} Interactive content studio</h1><p class="ld">Describe what you want, let AI draft it, then preview, refine and save it to a module.${editing ? ' You are editing <b>' + esc(mat.title) + '</b>.' : ''}</p></div>
      <div class="studio"><div class="st-left">
        <section class="card"><h2>1 · Describe it</h2>
          <label>Title<input id="s-title" maxlength="120" placeholder="Autoscaling playground" value="${esc(mat?.title || draft.title || '')}"></label>
          <label>What should students learn or explore?<textarea id="s-topic" rows="3" maxlength="1500" placeholder="e.g. How a Kubernetes autoscaler adds pods as CPU load rises, and what it costs">${esc(draft.topic || '')}</textarea></label>
          <div class="grid2"><label>Interaction<select id="s-type">${[['sim', 'Simulation with sliders'], ['anim', 'Step-by-step animation'], ['diagram', 'Diagram explorer'], ['quiz', 'Quiz or flashcards'], ['match', 'Drag-and-drop matching'], ['other', 'Let AI decide']].map(o => `<option value="${o[0]}" ${o[0] === (draft.type || 'sim') ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></label>
          <label>Level<select id="s-level">${['beginner', 'intermediate', 'advanced'].map(o => `<option ${o === (draft.level || 'beginner') ? 'selected' : ''}>${o}</option>`).join('')}</select></label></div>
          <label>Extra requirements (optional)<textarea id="s-extra" rows="2" maxlength="1500" placeholder="e.g. Show cost in pesos. Use a slider for CPU load.">${esc(draft.extra || '')}</textarea></label>
          <div class="row"><button class="btn pri" id="s-gen">${CAD.NI.spark} Generate with AI</button><button class="btn" id="s-copy">Copy prompt</button><button class="btn" id="s-stop" hidden>Stop</button></div>
          <p class="note" id="s-status" role="status" aria-live="polite">No API key? Use <b>Copy prompt</b>, paste it into any AI chat, then paste the HTML it gives you into the Code tab.</p>
          <details id="s-ai" class="ai"><summary>AI connection</summary>
            <label>Anthropic API key<input id="s-key" type="password" autocomplete="off" placeholder="sk-ant-…" value=""></label>
            <label>Model<select id="s-model">${MODELS.map(o => `<option value="${o[0]}" ${o[0] === (store.get(MODEL) || MODELS[0][0]) ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></label>
            <label class="ck"><input type="checkbox" id="s-rem"> <span>Remember the key on this device</span></label>
            <p class="note" id="s-keyst"></p>
            <p class="note">The key stays in this browser and is sent only to api.anthropic.com. It is never saved to the LMS database. Usage is billed to your Anthropic account, so use a key with a spending limit and do not save it on shared computers.</p>
            <p><button class="btn sm" id="s-keyrm">Remove saved key</button></p></details></section>
        <section class="card"><h2>2 · Refine</h2><label>What should change?<textarea id="s-ref" rows="2" maxlength="1500" placeholder="e.g. Make the slider range larger and add a reset button"></textarea></label>
          <div class="row"><button class="btn" id="s-apply" disabled>Apply changes</button><button class="btn sm" id="s-ex">Load example</button></div></section>
      </div><div class="st-right">
        <section class="card"><div class="tabs" role="tablist"><button class="tab on" role="tab" data-v="p">Preview</button><button class="tab" role="tab" data-v="c">Code</button></div>
          <div id="s-pv" class="ia">${frameTag('s-frame', 'Preview of the interactive content')}<p class="ia-empty" id="s-empty">Your interactive content will appear here.</p></div>
          <div id="s-cd" hidden><textarea id="s-code" class="code" spellcheck="false" placeholder="Paste or edit the HTML here"></textarea><p class="note" id="s-len"></p></div></section>
        <section class="card"><h2>3 · Save</h2>
          ${editing ? `<p class="note">Saving changes to <b>${esc(mat.title)}</b> in <b>${esc(loaded.M.title)}</b>${unitTitle ? ' › ' + esc(unitTitle) : ''}.</p>`
            : mods.length ? `<div class="grid2"><label>Module<select id="d-mod"><option value="">Choose a module…</option>${mods.map(m => `<option value="${m.id}" ${m.id === curMod ? 'selected' : ''}>${esc(m.title)}</option>`).join('')}</select></label><label>Unit<select id="d-unit" disabled><option>Choose a module first</option></select></label></div>`
              : '<p class="note">You need a module to save into. <a href="#modules">Create a module</a> first. Your work here is kept until you close this tab.</p>'}
          <div class="row"><button class="btn pri" id="s-save" disabled>${editing ? 'Save changes' : 'Save to module'}</button><button class="btn" id="s-dl" disabled>Download .html</button></div></section>
      </div></div>`,
      bind: m => {
        const g = id => $('#' + id, m);
        let html = mat?.html || draft.html || '', ctrl = null, timer = null;
        const form = () => ({ title: g('s-title').value.trim(), topic: g('s-topic').value.trim(), type: g('s-type').value, level: g('s-level').value, extra: g('s-extra').value.trim() });
        const say = (t, bad) => { const e = g('s-status'); e.textContent = t; e.classList.toggle('bad', !!bad); };
        const keySt = () => { const k = store.get(KEY); g('s-keyst').textContent = k ? `A key is saved (${k.slice(0, 7)}…${k.slice(-4)}).` : 'No key saved yet.'; };
        const persist = () => { if (!editing) try { sessionStorage.setItem(DRAFT, JSON.stringify({ ...form(), html })); } catch { } };
        const refreshButtons = () => {
          const has = html.trim().length > 0, tooBig = html.length > MAX_HTML;
          g('s-apply').disabled = !has; g('s-dl').disabled = !has; g('s-empty').hidden = has;
          g('s-len').textContent = `${html.length.toLocaleString()} of ${MAX_HTML.toLocaleString()} characters${tooBig ? ': too large to save, ask AI to make it smaller' : ''}`;
          const dest = editing || (g('d-mod') && g('d-mod').value && g('d-unit').value);
          g('s-save').disabled = !has || tooBig || !dest;
        };
        const preview = () => { if (html.trim()) mountFrame(g('s-frame'), html, 480, 900); else g('s-frame').removeAttribute('srcdoc'); refreshButtons(); };
        const setHtml = (v, { code = true, prev = true } = {}) => { html = v; if (code) g('s-code').value = v; if (prev) preview(); else refreshButtons(); persist(); };
        const tab = v => { $$('.tab', m).forEach(t => { t.classList.toggle('on', t.dataset.v === v); t.setAttribute('aria-selected', t.dataset.v === v); }); g('s-pv').hidden = v !== 'p'; g('s-cd').hidden = v !== 'c'; };
        $$('.tab', m).forEach(t => t.onclick = () => tab(t.dataset.v));
        g('s-code').value = html; keySt(); preview();
        g('s-code').oninput = () => { html = g('s-code').value; refreshButtons(); persist(); clearTimeout(timer); timer = setTimeout(preview, 450); };
        ['s-title', 's-topic', 's-type', 's-level', 's-extra'].forEach(id => g(id).addEventListener('input', persist));
        g('s-ex').onclick = () => { if (html.trim() && !confirm('Replace the current content with the example?')) return; if (!g('s-title').value) g('s-title').value = 'Autoscaling playground'; setHtml(EXAMPLE); tab('p'); say('Example loaded. Try the sliders, then use Refine or edit the code.'); };

        const need = () => { const f = form(); if (!f.topic) { say('Describe what students should learn first.', true); g('s-topic').focus(); return null; } return f; };
        g('s-copy').onclick = async () => { const f = need(); if (!f) return; say((await copyText(SYSTEM + '\n\n' + buildPrompt(f))) ? 'Prompt copied. Paste it into an AI chat, then paste the HTML reply into the Code tab.' : 'Could not copy automatically.', false); };
        const run = async (user, label) => {
          const saved = g('s-key').value.trim() || store.get(KEY);
          if (!saved) { g('s-ai').open = true; g('s-key').focus(); say('Add your Anthropic API key under "AI connection", or use Copy prompt.', true); return; }
          if (g('s-key').value.trim()) { if (!/^sk-ant-/.test(saved)) { say('That does not look like an Anthropic API key (it should start with sk-ant-).', true); g('s-ai').open = true; return; } store.set(KEY, saved, g('s-rem').checked); g('s-key').value = ''; keySt(); }
          store.set(MODEL, g('s-model').value, true);
          ctrl = new AbortController(); [g('s-gen'), g('s-apply'), g('s-copy')].forEach(b => b.disabled = true); g('s-stop').hidden = false; tab('c');
          let raf = 0;
          try {
            say(label + '…');
            const { text, cut } = await streamClaude({ key: saved, model: g('s-model').value, system: SYSTEM, user, signal: ctrl.signal,
              onText: t => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { g('s-code').value = extractHtml(t); say(`${label}… ${t.length.toLocaleString()} characters`); }); } });
            cancelAnimationFrame(raf);
            const out = extractHtml(text);
            if (!/<\w+/.test(out)) throw new Error('The AI did not return HTML. Try again or rephrase your description.');
            setHtml(out); tab('p');
            say(cut ? 'The reply was cut off at the length limit, so the page may be incomplete. Ask for a simpler version.' : 'Done. Try it out, then Refine or edit the code.', cut);
          } catch (e) { cancelAnimationFrame(raf); g('s-code').value = html; if (e.name === 'AbortError') say('Stopped.'); else { console.error(e); say(e.message, true); } tab(html ? 'p' : 'c'); }
          finally { ctrl = null; g('s-gen').disabled = false; g('s-copy').disabled = false; g('s-stop').hidden = true; refreshButtons(); }
        };
        g('s-gen').onclick = () => { const f = need(); if (!f) return; if (html.trim() && !confirm('Generate a new version and replace the current content?')) return; if (!g('s-title').value) g('s-title').value = f.topic.slice(0, 60); run(buildPrompt(f), 'Generating'); };
        g('s-apply').onclick = () => { const c = g('s-ref').value.trim(); if (!c) { say('Describe what should change.', true); g('s-ref').focus(); return; } run(refinePrompt(html, c), 'Applying changes'); g('s-ref').value = ''; };
        g('s-stop').onclick = () => ctrl && ctrl.abort();
        g('s-keyrm').onclick = () => { store.del(KEY); keySt(); toast('Saved key removed.'); };

        const dm = g('d-mod'), du = g('d-unit');
        const fillUnits = async (id, pick) => {
          if (!id) { du.innerHTML = '<option>Choose a module first</option>'; du.disabled = true; refreshButtons(); return; }
          du.disabled = true; du.innerHTML = '<option>Loading…</option>';
          try {
            const us = mapDocs(await fb.getDocs(col('modules', id, 'units'))).sort(byOrder);
            du.innerHTML = us.length ? us.map(u => `<option value="${u.id}" ${u.id === pick ? 'selected' : ''}>${esc(u.title)}</option>`).join('') : '<option value="">This module has no units yet</option>';
            du.disabled = !us.length;
          } catch (e) { fail(e); }
          refreshButtons();
        };
        if (dm) { dm.onchange = () => fillUnits(dm.value); du.onchange = refreshButtons; if (curMod) fillUnits(curMod, unitHint); }

        g('s-save').onclick = e => busy(e.target, async () => {
          const title = g('s-title').value.trim(); if (!title) { say('Give it a title first.', true); g('s-title').focus(); return; }
          if (html.length > MAX_HTML) return;
          if (editing) await fb.updateDoc(fb.doc(db, 'modules', curMod, 'materials', editing), { title, html, updatedAt: fb.serverTimestamp() });
          else {
            const target = dm.value, unit = du.value, ms = mapDocs(await fb.getDocs(col('modules', target, 'materials'))).filter(x => x.unitId === unit);
            await fb.addDoc(col('modules', target, 'materials'), { unitId: unit, type: 'interactive', title, order: ms.reduce((t, x) => Math.max(t, x.order || 0), 0) + 1, html, updatedAt: fb.serverTimestamp() });
            curMod = target;
          }
          await touch(curMod); try { sessionStorage.removeItem(DRAFT); } catch { }
          toast('Saved to the module.'); location.hash = '/build/' + curMod;
        });
        g('s-dl').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' })); a.download = ((g('s-title').value || 'interactive').replace(/[^\w-]+/g, '_')) + '.html'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); };
      }
    };
  });
}
