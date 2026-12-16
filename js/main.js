import { Sensors } from './sensors.js?v=dev';
import { Camera, Vision } from './vision.js?v=dev';
import { Net, parseCode, peerParam, describeError } from './net.js?v=dev';
import { Game } from './game.js?v=dev';
import { Sfx } from './sfx.js?v=dev';
import { t, setLang, getLang, applyToPage, LANGS } from './i18n.js?v=dev';
import { View } from './view.js?v=dev';
import { VERSION } from './version.js?v=dev';
import { FlowCheck } from './flowcheck.js?v=dev';

const $ = (id) => document.getElementById(id);
const video = $('cam');
const overlay = $('overlay');
const octx = overlay.getContext('2d');

const app = {
  mode: null,          // 'solo' | 'host' | 'guest'
  net: null,
  me: 'A',
  settings: null,
  myDist: null,
  partnerDist: null,
  ready: false,
  partnerReady: false,
  game: null,
  calibLoop: null,
  scanning: false,
  manualDist: false,
  wakeLock: null,
};

// ---------- כלים ----------
function show(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
  const camScreen = $(id).classList.contains('cam');
  document.body.classList.toggle('cam-on', camScreen && Camera.stream != null);
}

let toastTimer;
function toast(text, ms = 2600) {
  const t = $('toast');
  t.textContent = text; t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

function readSettings() {
  return {
    balls: clamp(parseInt($('set-balls').value, 10) || 5, 1, 30),
    level: $('set-level').value,
    bounds: parseInt($('set-bounds').value, 10),
    sens: parseInt($('set-sens').value, 10),
  };
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const meters = (v) => t('meters', { v: Number(v).toFixed(1) });

// ---------- שפה ----------
View.init($('ui'));
$('app-version').textContent = 'v ' + VERSION;
const langSel = $('set-lang');
// הרשימה כתובה ב‑HTML; משלימים רק שפה שחסרה בה
Object.entries(LANGS).forEach(([code, { name }]) => {
  if ([...langSel.options].some((o) => o.value === code)) return;
  const o = document.createElement('option');
  o.value = code; o.textContent = name;
  langSel.appendChild(o);
});
langSel.value = getLang();
langSel.onchange = () => setLang(langSel.value);
applyToPage();

function clearOverlay() {
  const dpr = window.devicePixelRatio || 1;
  overlay.width = View.w() * dpr; overlay.height = View.h() * dpr;
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.clearRect(0, 0, View.w(), View.h());
}

// הרשאות: חייבות להתבקש בלחיצה של המשתמש (במיוחד ב‑iPhone)
// הרשאות למצלמה ולחיישנים. בזמן ההמתנה מוצגת הודעה – כדי שהמסך לא ייראה קפוא בזמן שחלון ההרשאה פתוח.
// המעבר למסך מלא ונעילת המסך לאורך נעשים רק אחר כך (בלחיצה על "אני מוכן"), כדי שלא יסתירו את חלון ההרשאה.
async function prepareDevice() {
  Sfx.init();
  const wait = setTimeout(() => { $('perm').hidden = false; }, 300);   // רק אם ההרשאה לוקחת זמן
  try {
    const ok = await Sensors.requestPermission();
    Sensors.start();
    if (!ok) toast(t('toast.noSensors'));
    const cam = await Camera.start(video);
    if (!cam) toast(t('toast.noCamera'));
  } finally {
    clearTimeout(wait);
    $('perm').hidden = true;
  }
  try { if ('wakeLock' in navigator) app.wakeLock = await navigator.wakeLock.request('screen'); } catch { /* */ }
}

// ---------- התחברות מחדש באמצע משחק ----------
// אייפון (ולפעמים גם רשת לא יציבה) מנתק את החיבור כשהמסך כבה לרגע או כשעוברים לאפליקציה אחרת.
// במקום לחזור למסך הראשי: עוצרים את המשחק, השחקן השני מתחבר שוב לאותו קוד, והשחקן הראשי מחכה.
// כשהחיבור חוזר – השחקן הראשי שולח את מצב המשחק (ניקוד, כדורים, מי מגיש) וממשיכים מהגשה.
const RECONNECT_MS = 60000;

function startReconnect() {
  if (app.reconnecting || !app.game) return;
  app.reconnecting = true;
  app.game.pause();
  $('reconn-text').textContent = t(app.mode === 'host' ? 'reconn.waitPartner' : 'reconn.trying');
  $('reconn').hidden = false;
  app.reconnDeadline = Date.now() + RECONNECT_MS;
  clearTimeout(app.reconnTimer);
  app.reconnTimer = setTimeout(() => {
    if (!app.reconnecting) return;
    toast(t('reconn.failed'), 5000);
    goHome();
  }, RECONNECT_MS);
  if (app.mode === 'guest') guestRejoin();
}

async function guestRejoin() {
  while (app.reconnecting && Date.now() < app.reconnDeadline) {
    if (app.net) { app.net.onClose = () => {}; app.net.close(); }
    const net = new Net();
    setupNet(net);
    try {
      await net.join(app.joinCode);
      if (app.net === net && app.reconnecting) reconnected();
      return;
    } catch (e) {
      console.warn('rejoin', e);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

function reconnected() {
  if (!app.game) return;
  app.reconnecting = false;
  clearTimeout(app.reconnTimer);
  $('reconn').hidden = true;
  app.game.net = app.net;
  app.net.send({ t: 'hello', v: VERSION });
  toast(t('reconn.ok'), 3000);
  if (app.mode === 'host') app.game.resync();   // השחקן הראשי קובע את מצב המשחק
}

$('btn-reconn-exit').onclick = () => goHome();

// חזרה לאפליקציה (אחרי שהמסך כבה או עברנו לאפליקציה אחרת): אם החיבור נפל – מתחברים מחדש מיד
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !app.game || app.mode === 'solo') return;
  if (!app.net || !app.net.connected) startReconnect();
});

function resetSession() {
  app.reconnecting = false;
  clearTimeout(app.reconnTimer);
  $('reconn').hidden = true;
  stopCalibration();
  app.scanning = false;
  if (app.game) { app.game.destroy(); app.game = null; }
  if (app.net) { app.net.onClose = () => {}; app.net.close(); app.net = null; }
  Object.assign(app, { mode: null, ready: false, partnerReady: false, myDist: null, partnerDist: null, manualDist: false });
  clearOverlay();
}

function goHome() {
  resetSession();
  show('scr-home');
}

// ---------- רשת ----------
function setupNet(net) {
  app.net = net;
  net.onMessage = (m) => route(m);
  if (app.game) app.game.net = net;       // התחברות מחדש באמצע משחק – המשחק ממשיך עם החיבור החדש
  net.onClose = () => {
    if (app.net !== net) return;          // חיבור ישן שהוחלף
    if (app.game) { startReconnect(); return; }   // באמצע משחק – מתחברים מחדש, בלי לאבד את המשחק
    // לפני תחילת המשחק: לא מבטלים את המשחק שנוצר
    stopCalibration();
    clearOverlay();
    app.ready = false; app.partnerReady = false; app.partnerDist = null;
    if (app.mode === 'host') {
      toast(t('toast.partnerLeft'));
      show('scr-host');
      $('host-status').textContent = t('host.waiting');
    } else {
      showJoinError(t('conn.lostBeforeStart'));
    }
  };
  net.onStatus = (text, details) => {
    if (app.mode === 'host') {
      $('host-status').textContent = text;
      $('host-details').hidden = !details;
      $('host-details').textContent = details ? `${details} · v ${VERSION}` : '';
    } else $('connect-status').textContent = text;
  };
}

function route(m) {
  if (!m || !m.t) return;
  if (app.game && app.game.handles(m.t)) { app.game.onNet(m); return; }
  switch (m.t) {
    case 'hello':
      if (m.v && m.v !== VERSION) toast(t('toast.versionMismatch', { v: m.v }), 8000);
      break;
    case 'ready':
      app.partnerReady = true;
      app.partnerDist = m.dist;
      $('calib-partner').textContent = t('calib.partnerReady');
      maybeStart();
      break;
    case 'start':
      startGame(m.S, m.dist, m.settings);
      break;
    case 'rematch':
      startGame(m.S, m.dist, m.settings);
      break;
  }
}

// ---------- מסך פתיחה ----------
$('btn-duo').onclick = () => { $('duo-opts').hidden = !$('duo-opts').hidden; };

$('btn-solo').onclick = async () => {
  await prepareDevice();
  app.mode = 'solo'; app.me = 'A'; app.settings = readSettings();
  goCalibrate();
};

$('btn-host').onclick = async () => {
  await prepareDevice();
  app.mode = 'host'; app.me = 'A'; app.settings = readSettings();
  show('scr-host');
  $('host-status').textContent = t('host.connecting');
  $('qr').innerHTML = '';
  const net = new Net();
  setupNet(net);
  net.onOpen = () => {
    if (app.game) { reconnected(); return; }     // השותף חזר באמצע משחק
    toast(t('toast.joined') + (net.via === 'relay' ? ' · ' + t('toast.viaRelay') : ''), 4000);
    net.send({ t: 'hello', v: VERSION });          // בדיקה ששני הטלפונים מריצים אותה גרסה
    goCalibrate();
  };
  try {
    const code = await net.host();
    const url = `${location.origin}${location.pathname}?join=${code}` + (peerParam ? `&peer=${encodeURIComponent(peerParam)}` : '');
    const qr = window.qrcode(0, 'M');
    qr.addData(url); qr.make();
    $('qr').innerHTML = `<img alt="QR" src="${qr.createDataURL(8, 0)}">`;
    $('host-code').textContent = code;
    $('host-version').textContent = 'v ' + VERSION;
    $('host-status').textContent = t('host.waiting');
  } catch (e) {
    console.error(e);
    $('host-status').textContent = t('host.error');
  }
};

$('btn-join').onclick = async () => {
  await prepareDevice();
  app.mode = 'guest'; app.me = 'B';
  show('scr-join');
  $('join-status').textContent = Camera.stream ? t('join.searching') : t('join.noCam');
  startScan();
};

$('btn-join-manual').onclick = () => {
  const code = parseCode($('join-code').value);
  if (!code) { $('join-status').textContent = t('join.badCode'); return; }
  doJoin(code);
};

document.querySelectorAll('.back').forEach((b) => (b.onclick = goHome));
$('btn-quit').onclick = goHome;
// איפוס כיוון ידני: מכוונים אל השותף (או הקיר) ולוחצים
// במשחק זוגי: אם השותף נראה במצלמה – נועלים עליו (גם אם הוא לא בדיוק במרכז)
$('btn-recenter').onclick = async (e) => {
  e.stopPropagation();
  if (app.game && app.mode !== 'solo' && await app.game.lockOnPartner()) { toast(t('toast.lockedPartner')); return; }
  Sensors.calibrate();
  toast(t(app.mode === 'solo' ? 'toast.recenterSolo' : 'toast.recenterDuo'));
};
$('btn-recenter').onpointerdown = (e) => e.stopPropagation();   // שלא ייחשב כחבטה במחשב
$('btn-home').onclick = goHome;

['bounds', 'sens'].forEach((k) => {
  const el = $('set-' + k);
  el.oninput = () => ($('set-' + k + '-val').textContent = el.value);
});

// הזמנה דרך קישור (סריקה במצלמה הרגילה של הטלפון)
const inviteCode = parseCode(new URLSearchParams(location.search).get('join') || '');
if (inviteCode) {
  history.replaceState(null, '', location.pathname + (peerParam ? `?peer=${encodeURIComponent(peerParam)}` : ''));
  $('invite-code').textContent = inviteCode;
  show('scr-invite');
  $('btn-invite-join').onclick = async () => {
    await prepareDevice();
    app.mode = 'guest'; app.me = 'B';
    doJoin(inviteCode);
  };
}

// ---------- סריקת QR ----------
let barcodeDetector = null;
const scanCanvas = document.createElement('canvas');
const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });

function startScan() {
  app.scanning = true;
  if ('BarcodeDetector' in window) {
    try { barcodeDetector = new window.BarcodeDetector({ formats: ['qr_code'] }); } catch { barcodeDetector = null; }
  }
  scanTick();
}

async function scanTick() {
  if (!app.scanning) return;
  let text = null;
  if (Camera.ready()) {
    if (barcodeDetector) {
      try {
        const codes = await barcodeDetector.detect(video);
        if (codes.length) text = codes[0].rawValue;
      } catch { barcodeDetector = null; }
    }
    if (!text && window.jsQR) {
      const s = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
      scanCanvas.width = Math.round(video.videoWidth * s);
      scanCanvas.height = Math.round(video.videoHeight * s);
      scanCtx.drawImage(video, 0, 0, scanCanvas.width, scanCanvas.height);
      const img = scanCtx.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
      const r = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
      if (r) text = r.data;
    }
  }
  const code = parseCode(text);
  if (code) { app.scanning = false; doJoin(code); return; }
  setTimeout(scanTick, 200);
}

// התחברות למשחק: מסך נפרד שמראה את השלבים, ובמקרה של כישלון – הסבר וכפתור "נסה שוב"
async function doJoin(code) {
  app.scanning = false;
  app.joinCode = code;
  show('scr-connect');
  $('connect-code').textContent = code;
  $('connect-icon').textContent = '🔗';
  $('connect-title').textContent = t('conn.title');
  $('connect-spinner').hidden = false;
  $('connect-error').hidden = true;
  $('connect-details').hidden = true;
  $('connect-actions').hidden = true;
  $('connect-status').textContent = t('conn.connecting');
  if (app.net) { app.net.onClose = () => {}; app.net.close(); }
  const net = new Net();
  setupNet(net);
  try {
    await net.join(code);
    if (app.net !== net) return;          // המשתמש יצא בינתיים
    toast(t(net.via === 'relay' ? 'toast.viaRelay' : 'conn.ok'), 4000);
    net.send({ t: 'hello', v: VERSION });
    goCalibrate();
  } catch (e) {
    console.error(e);
    if (app.net !== net) return;
    app.net = null;
    showJoinError(describeError(e), e && e.diag);
  }
}

function showJoinError(text, diag) {
  if (app.net) { app.net.onClose = () => {}; app.net.close(); app.net = null; }
  show('scr-connect');
  // פרטים טכניים קטנים – כדי לאבחן למה החיבור נכשל (שלב, מצב ICE, סוגי נתיבים, גרסה)
  $('connect-details').textContent = (diag ? diag + ' · ' : '') + 'v ' + VERSION;
  $('connect-details').hidden = false;
  $('connect-code').textContent = app.joinCode || '';
  $('connect-icon').textContent = '⚠️';
  $('connect-title').textContent = t('conn.failTitle');
  $('connect-spinner').hidden = true;
  $('connect-status').textContent = '';
  $('connect-error').textContent = text;
  $('connect-error').hidden = false;
  $('connect-actions').hidden = false;
}

$('btn-connect-retry').onclick = () => { if (app.joinCode) doJoin(app.joinCode); };
$('btn-connect-scan').onclick = () => {
  show('scr-join');
  $('join-status').textContent = Camera.stream ? t('join.searching') : t('join.noCam');
  startScan();
};

// ---------- כיול: זיהוי השותף והערכת מרחק ----------
function goCalibrate() {
  show('scr-calib');
  clearOverlay();
  app.ready = false;
  app.manualDist = false;
  const solo = app.mode === 'solo';
  $('btn-ready').disabled = false;
  $('calib-partner').textContent = solo ? '' : t(app.partnerReady ? 'calib.partnerReady' : 'calib.waitPartner');
  $('calib-title').textContent = t(solo ? 'calib.titleSolo' : 'calib.titleDuo');
  $('calib-hint').textContent = t(solo ? 'calib.hintSolo' : 'calib.hintDuo');
  $('btn-ready').textContent = t(solo ? 'calib.readySolo' : 'calib.readyDuo');
  $('calib-dist').textContent = solo ? meters($('calib-slider').value) : '—';
  $('calib-slider-val').textContent = meters($('calib-slider').value);
  if (!solo && Camera.stream) runDetection();
  showSensorReadout();
  runDirectionCheck();
  // בפעם הראשונה – הדגמה איך להחזיק את הטלפון
  let seen = false;
  try { seen = localStorage.getItem('vm-howto') === '1'; } catch { /* */ }
  if (!seen) showHowto();
}

// קריאת החיישנים בזמן אמת – כדי לוודא שהכיוון נמדד נכון במכשיר
function showSensorReadout() {
  const tick = () => {
    if (!$('scr-calib').classList.contains('active')) return;
    const a = Sensors.aim();
    // סוג החיבור לשותף (ישיר / דרך השרת) – מתעדכן גם אם החיבור עבר מנתיב לנתיב
    const via = app.mode !== 'solo' && app.net && app.net.via;
    $('calib-conn').hidden = !via;
    if (via) $('calib-conn').textContent = t(via === 'relay' ? 'conn.typeRelay' : 'conn.typeDirect');
    $('calib-sensor').textContent =
      t('calib.sensor', { yaw: a.yaw.toFixed(0), roll: (a.roll || 0).toFixed(0), src: t('src.' + Sensors.source()) });
    setTimeout(tick, 200);
  };
  tick();
}

// ---------- בדיקת כיוון החיישן מול המצלמה ----------
// בחלק מהטלפונים חיישן הכיוון מדווח סיבוב בסימן הפוך – ואז כדור שנחבט ימינה מגיע לשותף מהצד הלא נכון.
// בזמן הכיול משווים את תזוזת התמונה לשינוי שהחיישן מדווח, והופכים את הסימן אם צריך.
function runDirectionCheck() {
  FlowCheck.reset();
  const line = $('calib-dir');
  if (!Camera.stream || !Sensors.hasOrientation) { line.hidden = true; return; }
  line.hidden = false;
  line.textContent = t('dir.checking');
  const tick = () => {
    if (!$('scr-calib').classList.contains('active')) return;
    if (Camera.ready()) {
      const res = FlowCheck.step(video, Sensors.aim().yaw, Camera.focalPx() * Math.PI / 180);
      if (res === 'inverted') { Sensors.flipYaw(); line.textContent = t('dir.flipped'); return; }
      if (res === 'ok') { line.textContent = t('dir.ok'); return; }
    }
    setTimeout(tick, 120);
  };
  tick();
}

// ---------- נעילת המסך לאורך ----------
// אתר בדפדפן יכול לנעול את הסיבוב רק במסך מלא. אם יצאו ממסך מלא (למשל בהחלקה מלמעלה),
// כל נגיעה במסך הכיול או במשחק מחזירה את המסך המלא ואת הנעילה לאורך.
document.addEventListener('pointerdown', () => {
  const inPlay = $('scr-game').classList.contains('active') || $('scr-calib').classList.contains('active');
  if (inPlay && document.fullscreenEnabled && !document.fullscreenElement) View.lock();
}, true);

// התקנה כאפליקציה: אפליקציה מותקנת נפתחת במסך מלא ונעולה תמיד לאורך (לפי manifest.json)
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  $('btn-install').hidden = false;
});
$('btn-install').onclick = async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  try { await installPrompt.userChoice; } catch { /* */ }
  installPrompt = null;
  $('btn-install').hidden = true;
};
window.addEventListener('appinstalled', () => { $('btn-install').hidden = true; });

// ---------- הדגמה: איך להחזיק את הטלפון ----------
function showHowto() { $('howto').hidden = false; }
$('btn-howto').onclick = showHowto;
$('btn-howto-calib').onclick = showHowto;
$('btn-howto-ok').onclick = () => {
  $('howto').hidden = true;
  try { localStorage.setItem('vm-howto', '1'); } catch { /* */ }
};

$('calib-slider').oninput = () => {
  const v = parseFloat($('calib-slider').value);
  $('calib-slider-val').textContent = meters(v);
  app.manualDist = true;
  app.myDist = v;
  $('calib-dist').textContent = meters(v) + ' ' + t('calib.manualTag');
};

function stopCalibration() {
  if (app.calibLoop) { clearTimeout(app.calibLoop); app.calibLoop = null; }
}

async function runDetection() {
  stopCalibration();
  const samples = [];
  $('calib-hint').textContent = t('calib.loading');
  try { await Vision.load(); } catch (e) {
    console.error(e);
    $('calib-hint').textContent = t('calib.noModel');
    return;
  }
  let prevBox = null, misses = 0;
  if (!marker.raf) markerLoop();
  const step = async () => {
    if (!$('scr-calib').classList.contains('active') || app.ready) return;
    if (Camera.ready()) {
      // הצלב נמצא במרכז שכבת הממשק; ממירים אותו לנקודה בתמונת המצלמה
      const c = View.toViewport(View.w() / 2, View.h() / 2);
      const target = Camera.toVideo(c.x, c.y);
      let person = null;
      try { person = await Vision.detectPerson(video, target, prevBox); } catch (e) { console.warn(e); }
      if (person) { prevBox = person.bbox; misses = 0; }
      else if (++misses > 4) prevBox = null;                 // אם נעלם לזמן מה – מתחילים מחדש
      setMarker(person);
      if (person) {
        const d = Vision.estimateDistance(person.bbox, video);
        samples.push(d); if (samples.length > 9) samples.shift();
        const med = [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];
        if (!app.manualDist) {
          app.myDist = med;
          $('calib-dist').textContent = meters(med);
          $('calib-slider').value = med.toFixed(1);
          $('calib-slider-val').textContent = meters(med);
        }
        const cx = person.bbox[0] + person.bbox[2] / 2;
        const off = Math.abs(cx - target.x) / video.videoWidth;
        $('calib-hint').textContent =
          t(med < 1.6 ? 'calib.tooClose' : med > 3.8 ? 'calib.tooFar' : off > 0.15 ? 'calib.offCenter' : 'calib.good');
      } else {
        $('calib-hint').textContent = t('calib.searching');
      }
    }
    app.calibLoop = setTimeout(step, 250);
  };
  step();
}

// סימון השחקן השני: חץ קטן מעל הראש (במקום מסגרת). התנועה מוחלקת כדי שלא ירצד.
const marker = { target: null, pos: null, seen: 0, raf: 0 };

function setMarker(person) {
  if (!person) return;                                     // שומרים את המיקום האחרון לרגע קצר
  const [x, y, w] = person.bbox;
  const v = Camera.toViewport(x + w / 2, y);               // אמצע החלק העליון של הדמות
  marker.target = View.fromViewport(v.x, v.y);
  marker.seen = performance.now();
}

function markerLoop() {
  const active = $('scr-calib').classList.contains('active') && !app.ready;
  octx.clearRect(0, 0, View.w(), View.h());
  if (!active) { Object.assign(marker, { raf: 0, pos: null, target: null }); return; }
  marker.raf = requestAnimationFrame(markerLoop);
  const now = performance.now();
  if (!marker.target || now - marker.seen > 900) { marker.pos = null; return; }
  const tg = marker.target;
  marker.pos = marker.pos
    ? { x: marker.pos.x + (tg.x - marker.pos.x) * 0.25, y: marker.pos.y + (tg.y - marker.pos.y) * 0.25 }
    : { ...tg };
  const tipY = Math.max(48, marker.pos.y - 8) + Math.sin(now / 220) * 4;   // אם הראש מחוץ לתמונה – בראש המסך
  drawHeadArrow(octx, marker.pos.x, tipY);
}

function drawHeadArrow(ctx, x, tipY) {
  ctx.save();
  ctx.translate(x, tipY);
  ctx.fillStyle = '#ffd23f';
  ctx.strokeStyle = '#00000099'; ctx.lineWidth = 2;
  ctx.shadowColor = '#000'; ctx.shadowBlur = 6;
  ctx.beginPath();
  ctx.moveTo(0, 0); ctx.lineTo(-13, -16); ctx.lineTo(-5, -16); ctx.lineTo(-5, -32);
  ctx.lineTo(5, -32); ctx.lineTo(5, -16); ctx.lineTo(13, -16); ctx.closePath();
  ctx.fill(); ctx.stroke();
  ctx.restore();
}

$('btn-ready').onclick = () => {
  View.lock();                   // מסך מלא + נעילה לאורך לזמן המשחק (ההרשאות כבר אושרו)
  Sfx.init();
  Sensors.calibrate();           // הכיוון הנוכחי = הכיוון אל השותף
  stopCalibration();
  octx.clearRect(0, 0, View.w(), View.h());
  if (app.myDist == null) app.myDist = parseFloat($('calib-slider').value);
  app.ready = true;
  if (app.mode === 'solo') {
    startGame(Game.newState(app.settings, 'A'), app.myDist, app.settings);   // מול קיר – תמיד אתה מגיש
    return;
  }
  $('btn-ready').disabled = true;
  $('calib-partner').textContent = t(app.partnerReady ? 'calib.starting' : 'calib.waitPartner');
  app.net.send({ t: 'ready', dist: app.myDist });
  maybeStart();
};

function maybeStart() {
  if (app.mode !== 'host' || !app.ready || !app.partnerReady || app.game) return;
  const dists = [app.myDist, app.partnerDist].filter((d) => typeof d === 'number' && d > 0);
  const dist = dists.length ? dists.reduce((a, b) => a + b, 0) / dists.length : 2.5;
  const S = Game.newState(app.settings, Math.random() < 0.5 ? 'A' : 'B'); // הגרלת השחקן המתחיל
  app.net.send({ t: 'start', S, dist, settings: app.settings });
  startGame(S, dist, app.settings);
}

// ---------- משחק ----------
function startGame(S, dist, settings) {
  if (app.game) { app.game.destroy(); app.game = null; }
  app.settings = settings;
  Sensors.swingThreshold = settings.sens;
  show('scr-game');
  app.game = new Game({
    canvas: overlay,
    hud: {
      me: $('hud-me'), opp: $('hud-opp'), rally: $('hud-rally'), best: $('hud-best'),
      msg: $('msg'), sub: $('msg-sub'), meName: $('hud-me-name'), oppName: $('hud-opp-name'), recenter: $('btn-recenter'),
    },
    net: app.net,
    me: app.me,
    solo: app.mode === 'solo',
    dist,
    settings,
    onOver: (r) => showOver(r, dist),
  });
  app.game.begin(S);
}

function showOver({ S, winner, me, solo }, dist) {
  if (solo) {
    $('over-icon').textContent = '🧱';
    $('over-title').textContent = t('over.solo');
    $('over-stats').innerHTML = t('over.wallStats', { best: S.best, hits: S.hits[me], dist: meters(dist) }) +
      (S.dribbleBest ? t('over.dribble', { n: S.dribbleBest }) : '');
  } else {
    const won = winner === me;
    $('over-icon').textContent = won ? '🏆' : '🏓';
    $('over-title').textContent = t(won ? 'over.won' : 'over.partnerWon');
    $('over-stats').innerHTML = t('over.duoStats', { best: S.best, hits: S.hits[me], dist: meters(dist) });
  }
  const canRestart = app.mode !== 'guest';
  $('btn-rematch').hidden = !canRestart;
  $('over-wait').hidden = canRestart;
  show('scr-over');
  $('btn-rematch').onclick = () => {
    View.lock();
    const S2 = Game.newState(app.settings, app.mode === 'solo' ? 'A' : (Math.random() < 0.5 ? 'A' : 'B'));
    if (app.net) app.net.send({ t: 'rematch', S: S2, dist, settings: app.settings });
    startGame(S2, dist, app.settings);
  };
}

window.addEventListener('resize', () => { if (!app.game) clearOverlay(); });
clearOverlay();

// גישה לבדיקות אוטומטיות
window.__vm = app;
