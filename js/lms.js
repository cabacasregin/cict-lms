// CICT LMS layer: Google sign-in, cloud progress sync, classes, announcements,
// assignments, grading and a gradebook. Runs on Firebase's free Spark plan with
// no servers: every permission is enforced by firestore.rules.
import cfg from './firebase-config.js';

const CAD = window.CAD;
const SDK = 'https://www.gstatic.com/firebasejs/11.0.2/';
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const linkify = t => esc(t).replace(/https:\/\/[^\s<]+/g, u => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
const when = ts => { const d = ts?.toDate ? ts.toDate() : ts instanceof Date ? ts : null; return d ? d.toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' }) : '—'; };
const configured = !!(cfg?.firebase?.apiKey && !/^YOUR/.test(cfg.firebase.apiKey));
const domains = (cfg.allowedDomains || []).map(d => d.toLowerCase());

const LMS = window.LMS = { configured, ready: !configured, user: null, role: null, profile: null };
let fb, auth, db, rt = 0, pushTimer = null, suppress = false, wasSignedIn = false;

/* ---------- small UI helpers ---------- */
function toast(msg, bad) {
  let t = $('#lms-toast'); if (!t) { t = document.createElement('div'); t.id = 'lms-toast'; t.setAttribute('role', 'status'); document.body.append(t); }
  t.textContent = msg; t.className = 'lms-toast on' + (bad ? ' bad' : ''); clearTimeout(t._h); t._h = setTimeout(() => t.className = 'lms-toast', 3800);
}
const fail = e => { console.error(e); toast(e?.code === 'permission-denied' ? 'You do not have permission to do that.' : (e?.message || 'Something went wrong.'), true); };
const crumb = (...parts) => `<nav class="crumb" aria-label="Breadcrumb"><a href="#">Dashboard</a>${parts.map(([t, h]) => ` <span>›</span> ${h ? `<a href="${h}">${esc(t)}</a>` : esc(t)}`).join('')}</nav>`;
const page = (main, html, cls = '') => { main.innerHTML = `<div class="mw lms ${cls}">${html}</div>`; };
const busy = async (btn, fn) => { const o = btn.innerHTML; btn.disabled = true; btn.textContent = 'Working…'; try { await fn(); } catch (e) { fail(e); } finally { if (btn.isConnected) { btn.disabled = false; btn.innerHTML = o; } } };
// Async render guarded against stale results when the user navigates mid-load.
async function render(main, fn) {
  const t = ++rt; page(main, '<p class="note">Loading…</p>');
  try { const r = await fn(); if (t !== rt) return; page(main, r.html, r.cls); r.bind && r.bind(main.firstElementChild); }
  catch (e) { if (t !== rt) return; console.error(e); page(main, `<h1>Could not load this page</h1><p class="note">${esc(e.code === 'permission-denied' ? 'You do not have access to this page.' : e.message)}</p><p><a class="btn" href="#">Back to the course</a></p>`); }
}
const rerender = () => CAD.route();

/* ---------- progress maths shared by student and instructor views ---------- */
function stats(p) {
  const done = p?.done || {}, quiz = p?.quiz || {};
  const units = CAD.U.map(u => CAD.KINDS.filter(([k]) => done[u.id + '-' + k]).length);
  let qr = 0, qt = 0;
  CAD.U.forEach(u => { const f = quiz[u.id + '-quiz']?.first || {}; u.q.forEach((_, i) => { qt++; if (f[i] == 1) qr++; }); });
  const total = units.reduce((a, b) => a + b, 0);
  return { units, total, pct: Math.round(total / CAD.LS.length * 100), quiz: qr, quizOf: qt };
}

/* ---------- Firebase boot ---------- */
async function boot() {
  const [app, a, f] = await Promise.all(['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js'].map(m => import(SDK + m)));
  fb = { ...a, ...f };
  const fa = app.initializeApp(cfg.firebase);
  auth = a.getAuth(fa);
  try { db = f.initializeFirestore(fa, { localCache: f.persistentLocalCache({ tabManager: f.persistentMultipleTabManager() }) }); }
  catch { db = f.getFirestore(fa); }
  if (cfg.emulators) { a.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true }); f.connectFirestoreEmulator(db, '127.0.0.1', 8080); }
  a.onAuthStateChanged(auth, onAuth);
  addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  addEventListener('pagehide', flush);
}

async function onAuth(u) {
  if (u && domains.length && !domains.includes((u.email || '').split('@')[1]?.toLowerCase())) {
    LMS.authErr = `${esc(u.email)} isn't a ${domains.map(d => '@' + d).join(' or ')} account. Sign in with your school Google account.`;
    await fb.signOut(auth); return;
  }
  LMS.user = null; LMS.role = null; LMS.profile = null;
  if (u) {
    // Load role and profile before exposing the user, so no view renders with a half-known account.
    LMS.ready = false; wasSignedIn = true;
    let role = null, profile = {};
    try { const s = await fb.getDoc(fb.doc(db, 'staff', u.email.toLowerCase())); role = s.exists() ? (s.data().role || 'instructor') : null; } catch { }
    try { const p = await fb.getDoc(fb.doc(db, 'users', u.uid)); profile = p.exists() ? p.data() : {}; } catch (e) { fail(e); }
    if (auth.currentUser?.uid !== u.uid) return; // signed out meanwhile
    Object.assign(LMS, { user: u, role, profile });
    mergeProgress(u.uid, profile.progress || {});
    push();
  } else if (wasSignedIn) {
    wasSignedIn = false;
    CAD.replace({}); // shared lab PCs: wipe the previous student's local copy
  }
  LMS.ready = true; acct(); CAD.route(); booted();
}

// Same person on this browser → the cloud copy wins. A guest who signs in → keep both.
function mergeProgress(uid, r) {
  const s = CAD.ST();
  suppress = true;
  if (s.owner === uid || (s.owner && s.owner !== uid)) CAD.replace({ ...r, owner: uid });
  else {
    const notes = { ...s.notes }; Object.entries(r.notes || {}).forEach(([k, v]) => { if (v) notes[k] = v; });
    CAD.replace({ done: { ...(r.done || {}), ...s.done }, notes, quiz: { ...s.quiz, ...(r.quiz || {}) }, last: s.last || r.last, owner: uid });
  }
  suppress = false;
}

LMS.dirty = () => { if (!LMS.user || suppress) return; setSync('Saving…'); clearTimeout(pushTimer); pushTimer = setTimeout(push, 2500); };
function flush() { if (pushTimer) { clearTimeout(pushTimer); push(); } }
async function push() {
  pushTimer = null; const u = LMS.user; if (!u) return;
  const s = CAD.ST();
  try {
    await fb.setDoc(fb.doc(db, 'users', u.uid), {
      name: u.displayName || '', email: u.email, photo: u.photoURL || '',
      progress: { done: s.done || {}, notes: s.notes || {}, quiz: s.quiz || {}, last: s.last || '' },
      updatedAt: fb.serverTimestamp()
    }, { mergeFields: ['name', 'email', 'photo', 'progress', 'updatedAt'] });
    setSync('Saved');
  } catch (e) { setSync('Not saved'); fail(e); }
}
function setSync(t) { const e = $('#lms-sync'); if (e) e.textContent = t; }

const AUTH_ERR = {
  'auth/popup-blocked': 'Your browser blocked the Google sign-in window. Allow pop-ups for this site, then try again.',
  'auth/unauthorized-domain': 'This web address is not authorized for sign-in yet. Add it under Firebase → Authentication → Settings → Authorized domains.',
  'auth/network-request-failed': 'Could not reach Google. Check your internet connection and try again.',
  'auth/operation-not-allowed': 'Google sign-in is not enabled for this project yet (Firebase → Authentication → Sign-in method).'
};
async function signIn(btn) {
  const p = new fb.GoogleAuthProvider();
  p.setCustomParameters({ prompt: 'select_account', ...(domains.length === 1 ? { hd: domains[0] } : {}) });
  LMS.authErr = '';
  const old = btn && btn.innerHTML; if (btn) { btn.disabled = true; btn.textContent = 'Opening Google…'; }
  try { await fb.signInWithPopup(auth, p); }
  catch (e) {
    if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') {
      console.error(e); LMS.authErr = AUTH_ERR[e.code] || esc(e.message || 'Sign-in failed. Please try again.');
      if ($('.login')) CAD.route(); else toast(LMS.authErr.replace(/<[^>]+>/g, ''), true);
    }
  } finally { if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = old; } }
}
function booted() { document.documentElement.classList.add('booted'); }
async function signOutNow() { flush(); try { localStorage.removeItem(VIEW_KEY); } catch { } await fb.signOut(auth); location.hash = ''; }
LMS.signIn = () => signIn();

/* ---------- instructor / student view ---------- */
// Staff see an instructor workspace by default and can preview exactly what students see.
const VIEW_KEY = 'cict-view';
LMS.mode = () => { if (!LMS.role) return 'student'; try { return localStorage.getItem(VIEW_KEY) === 'student' ? 'student' : 'instructor'; } catch { return 'instructor'; } };
LMS.setMode = m => {
  try { localStorage.setItem(VIEW_KEY, m); } catch { }
  acct();
  if (location.hash && location.hash !== '#') location.hash = ''; else CAD.route();
};
document.addEventListener('click', e => { const t = e.target.closest('[data-switch]'); if (t) { e.preventDefault(); LMS.setMode(t.dataset.switch); } });
function viewbar() {
  const v = $('#viewbar'); if (!v) return;
  const on = !!(LMS.user && LMS.role && LMS.mode() === 'student');
  v.hidden = !on; document.body.classList.toggle('has-vb', on);
  if (on) v.innerHTML = `<span>${CAD.NI.eye} <b>Student view.</b> This is exactly what your students see.</span><a class="btn sm pri" href="#" data-switch="instructor">Back to instructor view</a>`;
}

/* ---------- top bar account menu and sidebar links ---------- */
function acct() {
  const el = $('#acct'); if (!el || !configured || !LMS.ready) return;
  viewbar();
  const u = LMS.user;
  if (!u) { el.innerHTML = `<a class="btn gsi" href="#/signin">${G} Sign in</a>`; return; }
  const av = u.photoURL ? `<img src="${esc(u.photoURL)}" alt="" referrerpolicy="no-referrer">` : `<span>${esc((u.displayName || u.email)[0].toUpperCase())}</span>`;
  const inst = LMS.mode() === 'instructor';
  el.innerHTML = `<button class="avb" id="lms-av" aria-haspopup="true" aria-expanded="false" aria-label="Account">${av}</button>
  <div class="acm" id="lms-m" hidden><div class="who"><b>${esc(u.displayName || '')}</b><small>${esc(u.email)}</small><small>${LMS.role ? esc(LMS.role[0].toUpperCase() + LMS.role.slice(1)) : 'Student'} · <span id="lms-sync">Saved</span></small></div>
  ${LMS.role ? `<button data-switch="${inst ? 'student' : 'instructor'}">${CAD.NI.eye} Switch to ${inst ? 'student' : 'instructor'} view</button>` : ''}
  <a href="#">Dashboard</a>${inst ? '<a href="#/teach">Classes</a><a href="#modules">Modules</a><a href="#/studio/new">Content studio</a>' : '<a href="#/classes">My classes</a>'}${LMS.role === 'admin' && inst ? '<a href="#/admin">Admin</a>' : ''}<button id="lms-out">Sign out</button></div>`;
  const m = $('#lms-m'), b = $('#lms-av');
  const set = o => { m.hidden = !o; b.setAttribute('aria-expanded', o); };
  b.onclick = e => { e.stopPropagation(); set(m.hidden); };
  document.addEventListener('click', e => { if (!el.contains(e.target)) set(false); });
  m.addEventListener('click', e => { if (e.target.closest('a,[data-switch]')) set(false); });
  $('#lms-out').onclick = signOutNow;
}
// Sidebar items for students, and the instructor workspace.
LMS.sideHtml = (cur, item) => (!LMS.user || !item) ? '' : item('#/classes', 'classes', 'My classes', /^\/class/.test(String(cur || '')));
LMS.instNav = (cur, item) => {
  const c = String(cur || '');
  return item('#', 'home', 'Dashboard', c === '/dashboard') + item('#/teach', 'teach', 'Classes', /^\/teach/.test(c))
    + item('#modules', 'grid', 'Modules', /^\/(modules|build|m)(\/|$)/.test(c)) + item('#/studio/new', 'spark', 'Content studio', /^\/studio/.test(c))
    + (LMS.role === 'admin' ? item('#/admin', 'admin', 'Admin', /^\/admin/.test(c)) : '')
    + `<a class="pn-i pn-sw" href="#" data-switch="student">${CAD.NI.eye}<span>Preview as student</span></a>`;
};

/* ---------- gate and router ---------- */
LMS.gate = (main, h) => {
  if (!configured || !cfg.requireSignIn) return false;
  if (!LMS.ready) { main.innerHTML = ''; return true; } // the splash screen covers this moment
  if (LMS.user) return false;
  signInPage(main, true); return true;
};
LMS.route = (h, main) => {
  if (!configured) return page(main, notConfigured());
  if (!LMS.ready) { main.innerHTML = ''; return; }
  if (!LMS.user) return signInPage(main);
  const [a, b, c, d] = h.split('/').filter(Boolean);
  if (a === 'signin') { location.hash = ''; return; }
  const inst = LMS.mode() === 'instructor', run = (fn, ...args) => content().then(m => m[fn](main, ...args)).catch(e => { console.error(e); page(main, `<h1>Could not load this page</h1><p class="note">${esc(e.message)}</p><p><a class="btn" href="#">Back to the dashboard</a></p>`); });
  if (a === 'dashboard') return run(inst ? 'instructorDash' : 'studentDash');
  if (a === 'modules') return run(inst ? 'myModules' : 'catalog');
  if (a === 'm' && b) return run('viewModule', b, c);
  if (a === 'build' && LMS.role) return run(b ? 'editModule' : 'myModules', b);
  if (a === 'studio' && LMS.role) return run('studio', b, c, d);
  if (a === 'classes') return myClasses(main);
  if (a === 'class' && b) return studentClass(main, b);
  if (a === 'teach' && LMS.role) return !b ? teachHome(main) : c === 'a' && d ? grading(main, b, d) : teachSection(main, b, c || 'roster');
  if (a === 'admin' && LMS.role === 'admin') return adminPage(main);
  page(main, `<h1>Page not found</h1><p><a class="btn" href="#">Back to the dashboard</a></p>`);
};

const content = () => import('./content.js');
const G = '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';

const FEAT = [
  ['<circle cx="12" cy="12" r="9"/><path d="m10 8.5 5 3.5-5 3.5z"/>', 'Learn by doing', 'Animations, live diagrams and lab benches for every concept'],
  ['<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/>', 'Your classes in one place', 'Announcements, assignments, grades and feedback'],
  ['<path d="M20 7 9.5 17.5 4 12"/>', 'Progress that follows you', 'Continue on any lab PC, laptop or phone']
];
const ico = (d, s = 20) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
function signInPage(main, gated) {
  document.body.classList.add('auth');
  const dom = domains.map(d => '@' + d).join(' or ');
  main.innerHTML = `<div class="login">
  <section class="login-brand" aria-label="About CICT Learning Modules">
    <div class="lb-top"><span class="mark cict">CICT</span><span><b>CICT Learning Modules</b><small>West Visayas State University</small></span></div>
    <div class="lb-mid"><p class="lb-eye">College of Information and Communications Technology</p><h1>CICT Learning Modules</h1>
      <p class="lb-lede">Interactive, self-paced modules for CICT students. Watch each concept come alive, experiment on hands-on lab benches, check your understanding, and keep up with your classes, all in one place.</p>
      <ul class="lb-feats">${FEAT.map(([ic, t, d]) => `<li><span class="lb-ic">${ico(ic)}</span><span><b>${t}</b><small>${d}</small></span></li>`).join('')}</ul>
      <p class="lb-sec">Available modules</p>
      <div class="lb-mod"><span class="mark mbadge">CAD</span><span><b>Cloud Applications Development</b><small>BSIS 3 · 8 units · 32 lessons · about 5 hours</small>
        <span class="lb-tags"><i>Containers</i><i>Kubernetes</i><i>CI/CD</i><i>Serverless</i></span></span></div>
      <p class="lb-more">More CICT modules will be added here.</p></div>
    <p class="lb-foot">© ${new Date().getFullYear()} WVSU College of ICT</p>
  </section>
  <section class="login-panel"><div class="login-card">
    <span class="mark cict lc-mark">CICT</span>
    <h2>Sign in</h2>
    <p class="lc-sub">Welcome to CICT Learning Modules. Use your ${dom ? 'WVSU ' : ''}Google account to open your modules, classes and grades.</p>
    ${LMS.authErr ? `<div class="login-err" role="alert">${LMS.authErr}</div>` : ''}
    <button class="btn gsi wide" id="lms-in2">${G}<span>Continue with Google</span></button>
    ${dom ? `<p class="lc-note"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg> Only ${dom} accounts can sign in.</p>` : ''}
    <div class="lc-help"><b>First time here?</b><span>Students: sign in, open <i>My classes</i>, and enter the join code from your instructor.</span><span>Instructors: ask the admin to add your email as staff.</span></div>
    ${gated ? '' : '<a class="lc-guest" href="#">Browse the modules without signing in</a>'}
  </div></section></div>`;
  const b = $('#lms-in2'); b.onclick = () => signIn(b);
}
function notConfigured() {
  return `<h1>Accounts are not set up yet</h1><p>This copy of the course runs in local-only mode: progress stays in this browser.</p>
  <p class="note">To enable Google sign-in, classes and grading, add your Firebase project's web config to <code>js/firebase-config.js</code>. The README has step-by-step setup.</p><p><a class="btn" href="#">Back to the course</a></p>`;
}

/* ---------- student: my classes ---------- */
function myClasses(main) {
  render(main, async () => {
    const ids = Object.keys(LMS.profile?.sections || {});
    const rows = await Promise.all(ids.map(async id => { try { const s = await fb.getDoc(fb.doc(db, 'sections', id)); return s.exists() ? { id, ...s.data() } : { id, gone: 1 }; } catch { return { id, gone: 1 }; } }));
    const gone = rows.filter(r => r.gone);
    if (gone.length) { const upd = {}; gone.forEach(g => upd['sections.' + g.id] = fb.deleteField()); fb.updateDoc(fb.doc(db, 'users', LMS.user.uid), upd).catch(() => { }); gone.forEach(g => delete LMS.profile.sections[g.id]); }
    const live = rows.filter(r => !r.gone), st = stats(CAD.ST());
    return {
      html: `${crumb(['My classes'])}<div class="lhead"><h1>My classes</h1><p class="ld">You have completed ${st.total} of ${CAD.LS.length} lessons (${st.pct}%) and got ${st.quiz} of ${st.quizOf} quiz questions right on the first try.</p></div>
      <form class="panel joinf" id="jf"><label for="jc"><b>Join a class</b><span class="note">Enter the code your instructor gave you.</span></label>
      <div class="row"><input id="jc" maxlength="8" autocomplete="off" placeholder="e.g. K7Q4ZP" required><button class="btn pri">Join</button></div></form>
      <div class="cards">${live.length ? live.map(s => `<a class="card2" href="#/class/${s.id}"><b>${esc(s.name)}</b><span class="note">${esc(s.term || '')} · ${esc(s.ownerName || '')}</span>${s.archived ? '<span class="pill">Archived</span>' : ''}</a>`).join('') : '<p class="note">You have not joined a class yet.</p>'}</div>`,
      bind: () => { $('#jf').onsubmit = e => { e.preventDefault(); busy(e.submitter || $('#jf button'), () => join($('#jc').value)); }; }
    };
  });
}
async function join(raw) {
  const code = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''), u = LMS.user;
  if (!code) return;
  const jc = await fb.getDoc(fb.doc(db, 'joinCodes', code)).catch(() => null);
  if (!jc || !jc.exists()) { toast('No class uses that code. Check it with your instructor.', true); return; }
  const sid = jc.data().sectionId;
  if (LMS.profile.sections?.[sid]) { location.hash = '/class/' + sid; return; }
  try {
    await fb.setDoc(fb.doc(db, 'sections', sid, 'members', u.uid), { name: u.displayName || '', email: u.email, photo: u.photoURL || '', code, joinedAt: fb.serverTimestamp() });
  } catch (e) { if (e.code === 'permission-denied') { toast('That class is closed to new students.', true); return; } throw e; }
  await fb.setDoc(fb.doc(db, 'users', u.uid), { sections: { [sid]: true } }, { merge: true });
  (LMS.profile.sections ||= {})[sid] = true;
  toast('Joined ' + (jc.data().name || 'the class') + '.');
  location.hash = '/class/' + sid;
}

/* ---------- student: one class ---------- */
function studentClass(main, sid) {
  render(main, async () => {
    const uid = LMS.user.uid, base = ['sections', sid];
    const s = await fb.getDoc(fb.doc(db, ...base));
    if (!s.exists()) throw new Error('This class no longer exists.');
    const S = s.data();
    const [an, as] = await Promise.all([fb.getDocs(fb.collection(db, ...base, 'announcements')), fb.getDocs(fb.collection(db, ...base, 'assignments'))]);
    const mods = (await Promise.all((S.moduleIds || []).map(async id => {
      if (id === 'cad') return { id, title: 'Cloud Applications Development', href: '#cad', badge: 'CAD', note: 'Built-in module · 8 units · 32 lessons' };
      try { const m = await fb.getDoc(fb.doc(db, 'modules', id)); return m.exists() ? { id, title: m.data().title, href: '#/m/' + id, badge: m.data().code || m.data().title.slice(0, 3).toUpperCase(), note: m.data().description || '' } : null; } catch { return null; }
    }))).filter(Boolean);
    const anns = an.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.at?.seconds || 0) - (a.at?.seconds || 0));
    const asg = as.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.due?.seconds || 9e12) - (b.due?.seconds || 9e12));
    const subs = Object.fromEntries(await Promise.all(asg.map(async a => { const x = await fb.getDoc(fb.doc(db, ...base, 'assignments', a.id, 'submissions', uid)); return [a.id, x.exists() ? x.data() : null]; })));
    const pts = asg.reduce((t, a) => t + (subs[a.id]?.grade != null ? +a.points || 0 : 0), 0), got = asg.reduce((t, a) => t + (+subs[a.id]?.grade || 0), 0);
    return {
      html: `${crumb(['My classes', '#/classes'], [S.name])}<div class="lhead"><span class="kind">${esc(S.term || 'Class')}</span><h1>${esc(S.name)}</h1><p class="ld">Instructor: ${esc(S.ownerName || '')}${pts ? ` · Graded so far: <b>${got} / ${pts}</b>` : ''}</p></div>
      ${mods.length ? `<h2 class="h2s">Modules</h2><div class="cards">${mods.map(m => `<a class="card2 modc" href="${m.href}"><span class="mark mbadge sm">${esc(m.badge)}</span><b>${esc(m.title)}</b><span class="note">${esc(m.note.slice(0, 110))}</span></a>`).join('')}</div>` : ''}
      <h2 class="h2s">Announcements</h2>${anns.length ? anns.map(a => `<article class="ann"><h3>${esc(a.title)}</h3><p class="note">${when(a.at)} · ${esc(a.by || '')}</p><div class="pre">${linkify(a.body)}</div></article>`).join('') : '<p class="note">No announcements yet.</p>'}
      <h2 class="h2s">Assignments</h2>${asg.length ? asg.map(a => assignCard(a, subs[a.id])).join('') : '<p class="note">No assignments yet.</p>'}
      <p class="foot"><button class="btn" id="leave">Leave this class</button></p>`,
      bind: m => {
        $$('form.subf', m).forEach(f => f.onsubmit = e => {
          e.preventDefault(); const link = f.link.value.trim(), text = f.text.value.trim();
          if (!link && !text) return toast('Add a link or some text first.', true);
          if (link && !/^https:\/\//.test(link)) return toast('Links must start with https://', true);
          busy(f.querySelector('button'), async () => {
            await fb.setDoc(fb.doc(db, ...base, 'assignments', f.dataset.a, 'submissions', uid), { name: LMS.user.displayName || '', email: LMS.user.email, link, text, submittedAt: fb.serverTimestamp() });
            toast('Submitted.'); rerender();
          });
        });
        $('#leave').onclick = e => { if (!confirm('Leave ' + S.name + '? Your submissions stay with your instructor.')) return; busy(e.target, async () => {
          await fb.deleteDoc(fb.doc(db, ...base, 'members', uid));
          await fb.updateDoc(fb.doc(db, 'users', uid), { ['sections.' + sid]: fb.deleteField() }); delete LMS.profile.sections[sid]; location.hash = '/classes';
        }); };
      }
    };
  });
}
function assignCard(a, s) {
  const due = a.due?.toDate?.(), late = s && due && s.submittedAt?.toDate?.() > due, graded = s && s.grade != null;
  const status = graded ? `<span class="pill ok">Graded ${esc(s.grade)} / ${esc(a.points)}</span>` : s ? `<span class="pill ${late ? 'warn' : 'ok'}">${late ? 'Submitted late' : 'Submitted'}</span>` : due && due < new Date() ? '<span class="pill bad">Missing</span>' : '<span class="pill">Not submitted</span>';
  const unit = a.unit ? CAD.U.find(u => u.id === a.unit) : null;
  return `<article class="asg"><div class="asgh"><h3>${esc(a.title)}</h3>${status}</div>
  <p class="note">Due ${due ? when(due) : 'any time'} · ${esc(a.points || 0)} points${unit ? ` · <a href="#${unit.id}-watch">Unit: ${esc(unit.t)}</a>` : ''}</p>
  <div class="pre">${linkify(a.instructions || '')}</div>
  ${graded && s.feedback ? `<div class="fbk"><b>Feedback</b><div class="pre">${linkify(s.feedback)}</div></div>` : ''}
  ${s ? `<p class="note">Your submission (${when(s.submittedAt)}): ${s.link ? `<a href="${esc(s.link)}" target="_blank" rel="noopener">${esc(s.link)}</a>` : ''}</p>${s.text ? `<div class="pre subtext">${esc(s.text)}</div>` : ''}` : ''}
  ${graded ? '' : `<form class="subf" data-a="${a.id}"><label>Link to your work <span class="note">(Google Drive, GitHub, Docs… must be shared with your instructor)</span><input name="link" type="url" placeholder="https://" value="${esc(s?.link || '')}"></label>
  <label>Answer or comments<textarea name="text" rows="4">${esc(s?.text || '')}</textarea></label><button class="btn pri">${s ? 'Resubmit' : 'Submit'}</button></form>`}</article>`;
}

/* ---------- instructor: sections ---------- */
const CODE_AB = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => CODE_AB[b % CODE_AB.length]).join('');
async function makeCode(sid, name) {
  for (let i = 0; i < 5; i++) {
    const c = newCode(), ref = fb.doc(db, 'joinCodes', c);
    if ((await fb.getDoc(ref).catch(() => ({ exists: () => true }))).exists()) continue;
    await fb.setDoc(ref, { sectionId: sid, ownerUid: LMS.user.uid, name }); return c;
  }
  throw new Error('Could not generate a unique join code; try again.');
}
async function createSection(name, term) {
  const ref = fb.doc(fb.collection(db, 'sections')), u = LMS.user;
  await fb.setDoc(ref, { name, term: term || '', code: '', ownerUid: u.uid, ownerName: u.displayName || u.email, ownerEmail: u.email, archived: false, moduleIds: [], createdAt: fb.serverTimestamp() });
  const code = await makeCode(ref.id, name); await fb.updateDoc(ref, { code });
  return { id: ref.id, code };
}
LMS.createSection = createSection;
function teachHome(main) {
  render(main, async () => {
    const q = LMS.role === 'admin' ? fb.collection(db, 'sections') : fb.query(fb.collection(db, 'sections'), fb.where('ownerUid', '==', LMS.user.uid));
    const list = (await fb.getDocs(q)).docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.archived - b.archived) || (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
    return {
      html: `${crumb(['Classes'])}<div class="lhead"><h1>Classes</h1><p class="ld">Create a section for each class you handle, then share its join code with students.</p></div>
      <form class="panel grid2" id="nf"><label>Section name<input name="name" required maxlength="80" placeholder="BSIS 3-A · Cloud Applications Development"></label>
      <label>Term<input name="term" maxlength="40" placeholder="1st Sem AY 2026–2027"></label><div><button class="btn pri">Create section</button></div></form>
      <div class="cards">${list.length ? list.map(s => `<a class="card2" href="#/teach/${s.id}"><b>${esc(s.name)}</b><span class="note">${esc(s.term || '')}${LMS.role === 'admin' && s.ownerUid !== LMS.user.uid ? ' · ' + esc(s.ownerName) : ''}</span><span class="code">${esc(s.code)}</span>${s.archived ? '<span class="pill">Archived</span>' : ''}</a>`).join('') : '<p class="note">No sections yet.</p>'}</div>`,
      bind: () => { $('#nf').onsubmit = e => { e.preventDefault(); const f = e.target; busy(f.querySelector('button'), async () => {
        const r = await createSection(f.name.value.trim(), f.term.value.trim());
        location.hash = '/teach/' + r.id;
      }); }; }
    };
  });
}

function teachSection(main, sid, tab) {
  render(main, async () => {
    const base = ['sections', sid], s = await fb.getDoc(fb.doc(db, ...base));
    if (!s.exists()) throw new Error('Section not found.');
    const S = s.data(), T = { roster: 'Roster & gradebook', assignments: 'Assignments', announcements: 'Announcements', settings: 'Settings' };
    const head = `${crumb(['Teaching', '#/teach'], [S.name])}<div class="lhead"><span class="kind">${esc(S.term || 'Section')}</span><h1>${esc(S.name)}</h1>
      <p class="ld">Join code <span class="code big2">${esc(S.code)}</span> <button class="btn sm" id="cp">Copy</button>${S.archived ? ' <span class="pill">Archived: students cannot join</span>' : ''}</p></div>
      <div class="tabs" role="tablist">${Object.entries(T).map(([k, v]) => `<a class="tab ${k === tab ? 'on' : ''}" role="tab" aria-selected="${k === tab}" href="#/teach/${sid}/${k}">${v}</a>`).join('')}</div>`;
    const body = await ({ roster, assignments, announcements, settings }[tab] || roster)(sid, S);
    return { html: head + `<div class="tabp">${body.html}</div>`, bind: m => { $('#cp').onclick = () => navigator.clipboard?.writeText(S.code).then(() => toast('Code copied.')); body.bind && body.bind(m); } };
  });
}

async function loadMembers(sid) { return (await fb.getDocs(fb.collection(db, 'sections', sid, 'members'))).docs.map(d => ({ uid: d.id, ...d.data() })).sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email)); }
async function loadAssignments(sid) { return (await fb.getDocs(fb.collection(db, 'sections', sid, 'assignments'))).docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.due?.seconds || 9e12) - (b.due?.seconds || 9e12)); }

async function roster(sid, S) {
  const [mem, asg] = await Promise.all([loadMembers(sid), loadAssignments(sid)]);
  const [profiles, subs] = await Promise.all([
    Promise.all(mem.map(m => fb.getDoc(fb.doc(db, 'users', m.uid)).then(d => d.exists() ? d.data() : {}).catch(() => ({})))),
    Promise.all(asg.map(a => fb.getDocs(fb.collection(db, 'sections', sid, 'assignments', a.id, 'submissions')).then(q => Object.fromEntries(q.docs.map(d => [d.id, d.data()])))))
  ]);
  const rows = mem.map((m, i) => ({ m, p: profiles[i], st: stats(profiles[i].progress), g: asg.map((a, j) => subs[j][m.uid]) }));
  const avg = rows.length ? Math.round(rows.reduce((t, r) => t + r.st.pct, 0) / rows.length) : 0;
  const cell = (s, a) => !s ? (a.due?.toDate?.() < new Date() ? '<span class="v-bad">missing</span>' : '—') : s.grade != null ? `<b>${esc(s.grade)}</b>` : '<span class="v-warn">to grade</span>';
  const csv = () => {
    const head = ['Name', 'Email', 'Progress %', ...CAD.U.map((u, i) => 'Unit ' + (i + 1)), 'Quiz first-try', ...asg.map(a => `${a.title} (/${a.points})`), 'Last active'];
    const lines = rows.map(r => [r.m.name, r.m.email, r.st.pct, ...r.st.units.map(x => x + '/4'), `${r.st.quiz}/${r.st.quizOf}`, ...r.g.map(s => s?.grade ?? (s ? 'submitted' : '')), r.p.updatedAt?.toDate?.().toISOString() || '']);
    return [head, ...lines].map(l => l.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  };
  return {
    html: `<div class="mets2"><div><b>${mem.length}</b><span>students</span></div><div><b>${avg}%</b><span>average progress</span></div><div><b>${asg.length}</b><span>assignments</span></div>
    <div><b>${subs.reduce((t, x) => t + Object.values(x).filter(s => s.grade == null).length, 0)}</b><span>waiting to be graded</span></div></div>
    <p class="row"><button class="btn" id="csv">Download gradebook (CSV)</button><button class="btn" id="rf">Refresh</button></p>
    ${mem.length ? `<div class="tw"><table class="gb"><thead><tr><th>Student</th><th>Progress</th>${CAD.U.map((u, i) => `<th title="${esc(u.t)}">U${i + 1}</th>`).join('')}<th>Quiz</th>${asg.map(a => `<th title="${esc(a.title)}"><a href="#/teach/${sid}/a/${a.id}">${esc(a.title.slice(0, 14))}</a><small>/${esc(a.points)}</small></th>`).join('')}<th>Last active</th><th></th></tr></thead>
    <tbody>${rows.map(r => `<tr><td><b>${esc(r.m.name)}</b><small>${esc(r.m.email)}</small></td><td><div class="bar"><i style="width:${r.st.pct}%"></i></div><small>${r.st.pct}%</small></td>
    ${r.st.units.map(x => `<td class="${x == 4 ? 'v-ok' : ''}">${x}/4</td>`).join('')}<td>${r.st.quiz}/${r.st.quizOf}</td>${r.g.map((s, j) => `<td>${cell(s, asg[j])}</td>`).join('')}
    <td><small>${when(r.p.updatedAt)}</small></td><td><button class="btn sm rm" data-u="${r.m.uid}" data-n="${esc(r.m.name)}">Remove</button></td></tr>`).join('')}</tbody></table></div>`
      : `<p class="note">No students yet. Share the join code <b>${esc(S.code)}</b>; students sign in, open <i>My classes</i> and enter it.</p>`}`,
    bind: m => {
      $('#rf').onclick = rerender;
      $('#csv').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + csv()], { type: 'text/csv' })); a.download = S.name.replace(/[^\w-]+/g, '_') + '_gradebook.csv'; a.click(); };
      $$('.rm', m).forEach(b => b.onclick = () => { if (confirm(`Remove ${b.dataset.n} from this section?`)) busy(b, async () => { await fb.deleteDoc(fb.doc(db, 'sections', sid, 'members', b.dataset.u)); rerender(); }); });
    }
  };
}

async function assignments(sid) {
  const asg = await loadAssignments(sid);
  const counts = await Promise.all(asg.map(a => fb.getDocs(fb.collection(db, 'sections', sid, 'assignments', a.id, 'submissions')).then(q => [q.size, q.docs.filter(d => d.data().grade == null).length])));
  return {
    html: `<form class="panel grid2" id="af"><label class="full">Title<input name="title" required maxlength="120" placeholder="Lab 3: Deploy a container to Cloud Run"></label>
    <label class="full">Instructions<textarea name="instructions" rows="5" placeholder="What to do and what to submit. Links are clickable."></textarea></label>
    <label>Due<input name="due" type="datetime-local"></label><label>Points<input name="points" type="number" min="0" max="1000" value="10" required></label>
    <label>Related unit<select name="unit"><option value="">None</option>${CAD.U.map((u, i) => `<option value="${u.id}">Unit ${i + 1}: ${esc(u.t)}</option>`).join('')}</select></label>
    <div><button class="btn pri">Post assignment</button></div></form>
    ${asg.map((a, i) => `<article class="asg"><div class="asgh"><h3><a href="#/teach/${sid}/a/${a.id}">${esc(a.title)}</a></h3><span class="pill">${counts[i][0]} submitted · ${counts[i][1]} to grade</span></div>
    <p class="note">Due ${a.due ? when(a.due) : 'any time'} · ${esc(a.points)} points</p><div class="pre">${linkify(a.instructions || '')}</div>
    <p class="row"><a class="btn pri sm" href="#/teach/${sid}/a/${a.id}">Grade submissions</a><button class="btn sm del" data-a="${a.id}">Delete</button></p></article>`).join('') || '<p class="note">No assignments yet.</p>'}`,
    bind: m => {
      $('#af').onsubmit = e => { e.preventDefault(); const f = e.target; busy(f.querySelector('button'), async () => {
        await fb.addDoc(fb.collection(db, 'sections', sid, 'assignments'), { title: f.title.value.trim(), instructions: f.instructions.value.trim(), points: +f.points.value || 0, unit: f.unit.value,
          due: f.due.value ? fb.Timestamp.fromDate(new Date(f.due.value)) : null, createdAt: fb.serverTimestamp(), by: LMS.user.displayName || '' });
        toast('Assignment posted.'); rerender();
      }); };
      $$('.del', m).forEach(b => b.onclick = () => { if (confirm('Delete this assignment and all its submissions?')) busy(b, async () => {
        const ref = fb.doc(db, 'sections', sid, 'assignments', b.dataset.a), q = await fb.getDocs(fb.collection(ref, 'submissions')), w = fb.writeBatch(db);
        q.docs.forEach(d => w.delete(d.ref)); w.delete(ref); await w.commit(); rerender();
      }); });
    }
  };
}

async function announcements(sid) {
  const list = (await fb.getDocs(fb.collection(db, 'sections', sid, 'announcements'))).docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.at?.seconds || 0) - (a.at?.seconds || 0));
  return {
    html: `<form class="panel grid2" id="nf2"><label class="full">Title<input name="title" required maxlength="120"></label><label class="full">Message<textarea name="body" rows="4" required></textarea></label><div><button class="btn pri">Post announcement</button></div></form>
    ${list.map(a => `<article class="ann"><h3>${esc(a.title)}</h3><p class="note">${when(a.at)} · ${esc(a.by || '')}</p><div class="pre">${linkify(a.body)}</div><button class="btn sm del" data-a="${a.id}">Delete</button></article>`).join('') || '<p class="note">No announcements yet.</p>'}`,
    bind: m => {
      $('#nf2').onsubmit = e => { e.preventDefault(); const f = e.target; busy(f.querySelector('button'), async () => {
        await fb.addDoc(fb.collection(db, 'sections', sid, 'announcements'), { title: f.title.value.trim(), body: f.body.value.trim(), by: LMS.user.displayName || '', at: fb.serverTimestamp() }); rerender();
      }); };
      $$('.del', m).forEach(b => b.onclick = () => confirm('Delete this announcement?') && busy(b, async () => { await fb.deleteDoc(fb.doc(db, 'sections', sid, 'announcements', b.dataset.a)); rerender(); }));
    }
  };
}

async function myModuleList() {
  const q = LMS.role === 'admin' ? fb.collection(db, 'modules') : fb.query(fb.collection(db, 'modules'), fb.where('ownerUid', '==', LMS.user.uid));
  return (await fb.getDocs(q)).docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.title.localeCompare(b.title));
}
async function settings(sid, S) {
  const mine = await myModuleList().catch(() => []), sel = new Set(S.moduleIds || []);
  return {
    html: `<form class="panel grid2" id="sf"><label>Section name<input name="name" required maxlength="80" value="${esc(S.name)}"></label><label>Term<input name="term" maxlength="40" value="${esc(S.term || '')}"></label><div><button class="btn pri">Save</button></div></form>
    <div class="panel stack"><h3>Join code</h3><p class="note">Generate a new code if the old one leaked. Students already in the section stay in it.</p><p><button class="btn" id="rot">New join code</button></p>
    <h3>Archive</h3><p class="note">Archived sections stay readable but nobody new can join.</p><p><button class="btn" id="arc">${S.archived ? 'Reopen section' : 'Archive section'}</button></p></div>
    <div class="panel stack"><h3>Modules for this class</h3><p class="note">Students see the modules you tick here on their class page.</p>
    ${[{ id: 'cad', title: 'Cloud Applications Development (built-in)' }, ...mine].map(m => `<label class="ck"><input type="checkbox" class="mchk" value="${esc(m.id)}" ${sel.has(m.id) ? 'checked' : ''}> <span>${esc(m.title)}${m.published === false ? ' <span class="pill">Draft</span>' : ''}</span></label>`).join('')}
    ${mine.length ? '' : '<p class="note">Modules you create under <a href="#modules">Modules</a> will appear here.</p>'}<p><button class="btn pri" id="msave">Save modules</button></p></div>`,
    bind: () => {
      const ref = fb.doc(db, 'sections', sid);
      $('#msave').onclick = e => busy(e.target, async () => { await fb.updateDoc(ref, { moduleIds: $$('.mchk').filter(c => c.checked).map(c => c.value) }); toast('Modules saved.'); });
      $('#sf').onsubmit = e => { e.preventDefault(); const f = e.target; busy(f.querySelector('button'), async () => { await fb.updateDoc(ref, { name: f.name.value.trim(), term: f.term.value.trim() }); toast('Saved.'); rerender(); }); };
      $('#rot').onclick = e => busy(e.target, async () => { const code = await makeCode(sid, S.name); await fb.updateDoc(ref, { code }); if (S.code) await fb.deleteDoc(fb.doc(db, 'joinCodes', S.code)).catch(() => { }); toast('New code: ' + code); rerender(); });
      $('#arc').onclick = e => busy(e.target, async () => { await fb.updateDoc(ref, { archived: !S.archived }); rerender(); });
    }
  };
}

/* ---------- instructor: grade one assignment ---------- */
function grading(main, sid, aid) {
  render(main, async () => {
    const aref = fb.doc(db, 'sections', sid, 'assignments', aid);
    const [s, a, mem, q] = await Promise.all([fb.getDoc(fb.doc(db, 'sections', sid)), fb.getDoc(aref), loadMembers(sid), fb.getDocs(fb.collection(aref, 'submissions'))]);
    if (!a.exists()) throw new Error('Assignment not found.');
    const S = s.data(), A = a.data(), subs = Object.fromEntries(q.docs.map(d => [d.id, d.data()])), due = A.due?.toDate?.();
    const people = [...mem, ...Object.keys(subs).filter(u => !mem.find(m => m.uid === u)).map(u => ({ uid: u, name: subs[u].name, email: subs[u].email, left: 1 }))];
    return {
      html: `${crumb(['Teaching', '#/teach'], [S.name, `#/teach/${sid}/assignments`], [A.title])}<div class="lhead"><h1>${esc(A.title)}</h1><p class="ld">Due ${due ? when(due) : 'any time'} · ${esc(A.points)} points · ${q.size} of ${mem.length} submitted</p></div>
      ${people.map(p => { const x = subs[p.uid], late = x && due && x.submittedAt?.toDate?.() > due;
        return `<article class="asg"><div class="asgh"><h3>${esc(p.name || p.email)}${p.left ? ' <small class="note">(left section)</small>' : ''}</h3>${!x ? '<span class="pill bad">No submission</span>' : x.grade != null ? `<span class="pill ok">${esc(x.grade)} / ${esc(A.points)}</span>` : `<span class="pill ${late ? 'warn' : ''}">${late ? 'Late' : 'Submitted'}</span>`}</div>
        ${x ? `<p class="note">${esc(p.email)} · ${when(x.submittedAt)}</p>${x.link ? `<p><a href="${esc(x.link)}" target="_blank" rel="noopener">${esc(x.link)}</a></p>` : ''}${x.text ? `<div class="pre subtext">${esc(x.text)}</div>` : ''}
        <form class="grf grid2" data-u="${p.uid}"><label>Score<input name="grade" type="number" step="0.5" min="0" max="${esc(A.points)}" value="${x.grade ?? ''}" required></label><label class="full">Feedback<textarea name="feedback" rows="2">${esc(x.feedback || '')}</textarea></label>
        <div class="row"><button class="btn pri">Save grade</button>${x.grade != null ? '<button type="button" class="btn ret">Return for resubmission</button>' : ''}</div></form>` : ''}</article>`; }).join('') || '<p class="note">No students yet.</p>'}`,
      bind: m => {
        $$('.grf', m).forEach(f => {
          const ref = fb.doc(aref, 'submissions', f.dataset.u);
          f.onsubmit = e => { e.preventDefault(); busy(f.querySelector('.pri'), async () => { await fb.updateDoc(ref, { grade: +f.grade.value, feedback: f.feedback.value.trim(), gradedAt: fb.serverTimestamp(), gradedBy: LMS.user.displayName || '' }); toast('Grade saved.'); rerender(); }); };
          const r = f.querySelector('.ret'); if (r) r.onclick = () => busy(r, async () => { await fb.updateDoc(ref, { grade: fb.deleteField(), gradedAt: fb.deleteField(), gradedBy: fb.deleteField() }); toast('Returned; the student can resubmit.'); rerender(); });
        });
      }
    };
  });
}

/* ---------- admin: who is staff ---------- */
function adminPage(main) {
  render(main, async () => {
    const list = (await fb.getDocs(fb.collection(db, 'staff'))).docs.map(d => ({ email: d.id, ...d.data() })).sort((a, b) => a.email.localeCompare(b.email));
    return {
      html: `${crumb(['Admin'])}<div class="lhead"><h1>Staff accounts</h1><p class="ld">Instructors can create sections and grade. Admins can also manage staff and see every section.</p></div>
      <form class="panel grid2" id="sf"><label>Google account email<input name="email" type="email" required placeholder="instructor@wvsu.edu.ph"></label><label>Role<select name="role"><option value="instructor">Instructor</option><option value="admin">Admin</option></select></label><div><button class="btn pri">Add or update</button></div></form>
      <div class="tw"><table class="gb"><thead><tr><th>Email</th><th>Role</th><th></th></tr></thead><tbody>${list.map(s => `<tr><td>${esc(s.email)}</td><td>${esc(s.role)}</td><td>${s.email === LMS.user.email.toLowerCase() ? '<small class="note">you</small>' : `<button class="btn sm rm" data-e="${esc(s.email)}">Remove</button>`}</td></tr>`).join('')}</tbody></table></div>`,
      bind: m => {
        $('#sf').onsubmit = e => { e.preventDefault(); const f = e.target; busy(f.querySelector('button'), async () => { await fb.setDoc(fb.doc(db, 'staff', f.email.value.trim().toLowerCase()), { role: f.role.value, addedBy: LMS.user.email, addedAt: fb.serverTimestamp() }); rerender(); }); };
        $$('.rm', m).forEach(b => b.onclick = () => confirm('Remove ' + b.dataset.e + ' from staff?') && busy(b, async () => { await fb.deleteDoc(fb.doc(db, 'staff', b.dataset.e)); rerender(); }));
      }
    };
  });
}

/* ---------- start ---------- */
LMS.h = { esc, linkify, when, toast, fail, crumb, page, render, busy, rerender, G, $, $$, stats, cfg, get fb() { return fb; }, get db() { return db; } };
if (configured) boot().catch(e => { console.error(e); LMS.ready = true; booted(); toast('Could not reach Firebase; working offline in this browser.', true); CAD.route(); });
else { acct(); booted(); }
