// מנוע המשחק: הגשה, חבטה, מעוף הכדור, זיהוי פסילות ותצוגה במציאות רבודה.
import { Sensors, wrap180 } from './sensors.js?v=dev';
import { Camera, Vision } from './vision.js?v=dev';
import { Sfx, vibrate } from './sfx.js?v=dev';
import { t } from './i18n.js?v=dev';
import { View } from './view.js?v=dev';

const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);

const LIFT = 8;           // הגבהה טבעית של החבטה (מעלות)
const HIT_PLANE = 0.55;   // מרחק נקודת החבטה מהגוף (מטר)
const BALL_R = 0.045;     // רדיוס תצוגה של הכדור (מוגדל מעט לנראות)
const ARC = 0.5;          // גובה קשת המעוף (מטר)
const PITCH_MIN = -15, PITCH_MAX = 45;
const MIN_DIST = 1.5;     // מרחק מינימלי לחישוב המסלול
const REACH = 30;         // סיבוב כמו הגה מזיז את ראש המטקה לצדדים – כך מגיעים לכדור שבא מהצד.
                          // זה לא משנה את כיוון הכדור: את הכיוון קובעת רק זווית גב הטלפון ביחס לרשת.
const ROLL_DEADZONE = 4;  // הטיה קטנה מזו נחשבת כטלפון ישר

// ראש המחבט נע סביב היד, כמו מטקה אמיתית: הטיה ימינה מזיזה אותו ימינה (ומעט למטה).
// כך אפשר להגיע לכדור שמגיע לצד בלי לסובב את כל הגוף.
export function racketPoint(aim) {
  // הטיה ביחס לאחיזה הרגילה (סיבוב כמו הגה) – לא ההטיה המוחלטת, כדי שאחיזה מאוזנת לא תזיז את המטקה
  let r = clamp(aim.rollRel ?? aim.roll ?? 0, -75, 75);
  r = Math.sign(r) * Math.max(0, Math.abs(r) - ROLL_DEADZONE) * D2R;
  return { yaw: aim.yaw + REACH * Math.sin(r), pitch: aim.pitch - REACH * (1 - Math.cos(r)) };
}

// הטלה למסך: זווית בעולם -> נקודה על המסך, כולל סיבוב התמונה כשהטלפון מוטה
function projector(view, W, H, ppd) {
  const r = (view.roll || 0) * D2R, c = Math.cos(r), s = Math.sin(r);
  return (yaw, pitch) => {
    const dx = wrap180(yaw - view.yaw) * ppd, dy = -(pitch - view.pitch) * ppd;
    return { x: W / 2 + dx * c + dy * s, y: H / 2 - dx * s + dy * c };
  };
}
const lerpAngle = (a, b, t) => a + wrap180(b - a) * t;

// כמה מטרים הצידה הכדור מגיע אל השותף: הכדור ממשיך בכיוון החבטה (מעט מרוכך) לאורך המרחק ביניהם.
function lateralAt(D, yaw) {
  return Math.max(0.3, D - 2 * HIT_PLANE) * Math.tan(clamp(yaw * 0.9, -60, 60) * D2R);
}

// נקודת ההגעה אצל המקבל (במערכת שלו), לפי כיוון החבטה של החובט ונקודת הפגיעה שלו (sx).
// הכדור יוצא מהמטקה וממשיך בקו ישר בכיוון החבטה, כך שהסטייה הכוללת הצידה היא sx + lateralAt.
// השחקנים עומדים פנים אל פנים: ימינה אצל החובט = שמאלה אצל המקבל.
// הזווית נמדדת כאילו המקבל תופס את הכדור במרחק הושטה + צעד (REACH_DIST) – כך כדור שהגיע
// רחוק הצידה עדיין בהישג יד, אבל ברור לשני השחקנים לאיזה צד הוא הלך.
function arrival(yaw, pitch, D, sx = 0) {
  return {
    ty: clamp(-Math.atan2(sx + lateralAt(D, yaw), REACH_DIST) * R2D, -45, 45),
    tp: clamp((pitch - LIFT) * 0.8, -25, 30),
  };
}

// racket: רדיוס המטקה על המסך, כחלק מרוחב המסך – זהה בכל הטלפונים (אזור הפגיעה במעלות נגזר ממנו,
//         כך שמה שרואים על המסך הוא מה שאפשר לפגוע בו, באייפון ובאנדרואיד כאחד);
// hitRadius: גודל אזור הפגיעה (מעלות) – משמש רק לכדרור; window: חלון הזמן לחבטה (חלק מזמן המעוף);
// slow: מהירות ההילוך האיטי כשהכדור מתקרב (1 = בלי האטה)
export const LEVELS = {
  easy:   { racket: 0.76, hitRadius: 26, window: [0.4, 1.4],  speedMul: 0.75, slow: 0.5 },
  normal: { racket: 0.58, hitRadius: 20, window: [0.5, 1.3],  speedMul: 0.9,  slow: 0.65 },
  hard:   { racket: 0.38, hitRadius: 13, window: [0.7, 1.15], speedMul: 1.2,  slow: 0.85 },
};
const SLOW_FROM = 0.55;
const STALL_MS = 9000;    // שני השחקנים "מחכים" זמן רב בלי שקורה דבר – מסנכרנים מחדש   // מאיזה חלק של המעוף מתחיל ההילוך האיטי

// ---- קיר (שחקן יחיד) ----
const EYE_H = 1.4;        // גובה העיניים מעל הרצפה (לציור הקיר והרשת)

// ---- רשת (שני שחקנים) ----
const NET_H = 1.0;                 // גובה הרשת מהרצפה (מטר)
const NET_TOP = NET_H - EYE_H;     // ביחס לגובה העיניים
const NET_HALF = 2.5;              // חצי רוחב הרשת
const HAND_Z = -0.15;              // גובה נקודת החבטה ביחס לעיניים (בערך גובה החזה)
const PITCH_MIN_DUO = -40;         // בשני שחקנים – חבטה נמוכה נעצרת ברשת

// ---- מסלול משותף (שני שחקנים) ----
// מסלול אחד מוגדר ב"מגרש" משותף: החובט ב‑0 ומביט לאורך ציר y, השותף במרחק D ממנו.
// הכדור יוצא מהמטקה (sx, HIT_PLANE, sz) ומגיע לנקודת התפיסה – בהישג יד, catchDist לפני השותף.
// אופקית: קו ישר. אנכית: קשת שגובהה יחסי למרחק בין השחקנים.
// המסלול נשלח לשותף כמו שהוא, וכל טלפון מצייר אותו מנקודת המבט שלו – כך שניהם רואים אותה תנועה.
const catchDist = (D) => clamp(D * 0.32, HIT_PLANE, 0.8);
const MAX_SIDE = 0.75;   // הסטייה הצידה המרבית בנקודת התפיסה (מטר)
function pathPoint(path, p) {
  const yEnd = path.D - catchDist(path.D);
  return {
    x: path.sx + (path.ex - path.sx) * p,
    y: HIT_PLANE + (yEnd - HIT_PLANE) * p,
    z: path.sz + (path.ez - path.sz) * p + path.arc * 4 * p * Math.max(0, 1 - p),
  };
}
const WALL_REACH = 1.2;   // הכדור שחוזר מהקיר נמדד כאילו נתפס במרחק זה (כולל צעד לצד)
const REACH_DIST = 1.0;   // לכדור שמגיע מהשותף: זווית רחבה מהטיית הטלפון – כדי להגיע אליו מניפים את היד
const WALL_SLOW = 1.15;   // הכדור מאבד מעט מהירות בפגיעה בקיר

// ---- כדרור על הרצפה ----
const DRIB = {
  H: 0.85,        // גובה המחבט (הטלפון) מעל הרצפה
  G: 6,           // "כבידה" מואטת, כדי שיהיה זמן להגיב
  E: 0.8,         // כמה מהמהירות נשמרת בקפיצה מהרצפה
  ZONE: 0.35,     // הכדור בטווח חבטה כשהוא עד 35 ס"מ מתחת למחבט
  MIN_V: 1.3,     // מתחת למהירות זו אחרי קפיצה – הכדור "מת"
  LOST: 0.5,      // אם הכדור התרחק יותר מזה הצידה – ברח
  DOWN: -55,      // מצלמה מכוונת לרצפה (מעלות) – נכנסים למצב כדרור
  UP: -35,        // הרמת הטלפון מעל זה – יוצאים ממצב כדרור
};

// סיבות פסילה – הטקסט ב‑strings.js תחת r.* (לי) ו‑ro.* (לשותף)

export class Game {
  static newState(settings, server) {
    const n = settings.balls;
    return { balls: { A: n, B: n }, server, rally: 0, best: 0, hits: { A: 0, B: 0 } };
  }

  constructor({ canvas, hud, net, me, solo, dist, settings, onOver }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.hud = hud;
    this.net = net;
    this.me = me;
    this.other = me === 'A' ? 'B' : 'A';
    this.solo = solo;
    this.dist = clamp(dist || 2.5, 1, 6);
    this.settings = settings;
    this.level = LEVELS[settings.level] || LEVELS.normal;
    this.onOver = onOver;
    this.phase = 'idle';
    this.ball = null;
    this.S = null;
    this.timers = [];
    this.alive = true;
    this._seenAt = 0;            // מתי השותף זוהה לאחרונה במצלמה (לחץ ולנעילה)
    this._partnerHead = null;    // כיוון הראש של השותף (לציור החץ)
    this._arrowPos = null;
    if (!solo && Camera.stream) Vision.load().catch(() => {});   // העיגון לשותף צריך את מודל הזיהוי
    this.drib = null;           // מצב כדרור
    this.dribBest = 0;
    this._downSince = 0;
    this._lastT = performance.now();
    this._lastDetect = 0;       // עיגון לשותף בעזרת זיהוי תמונה
    this._detecting = false;

    Sensors.onSwing = (s) => this.onSwing(s);
    this._rs = () => this.resize();
    window.addEventListener('resize', this._rs);
    this._pd = () => { if (!Sensors.hasMotion && !Sensors.hasOrientation) Sensors.fakeSwing(); };   // נגיעה = חבטה רק במחשב
    window.addEventListener('pointerdown', this._pd);
    this.resize();
    this._loop = () => this.frame();
    requestAnimationFrame(this._loop);

    hud.meName.textContent = t('hud.you');
    hud.oppName.textContent = t(solo ? 'hud.wall' : 'hud.partner');
    const oppSub = hud.oppName.parentElement.querySelector('small');
    if (oppSub) oppSub.textContent = solo ? '' : t('hud.balls');
  }

  destroy() {
    this.alive = false;
    this.timers.forEach(clearTimeout);
    this.timers = [];
    Sensors.onSwing = null;
    window.removeEventListener('resize', this._rs);
    window.removeEventListener('pointerdown', this._pd);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  later(fn, ms) {
    const id = setTimeout(() => { if (this.alive) fn(); }, ms);
    this.timers.push(id);
    return id;
  }

  // מעקב אחרי זמן הכניסה לכל מצב – לזיהוי "תקיעה"
  get phase() { return this._phase; }
  set phase(v) { if (v !== this._phase) { this._phase = v; this._phaseSince = performance.now(); } }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    this.W = View.w(); this.H = View.h();   // שכבת הממשק – תמיד לאורך
    this.canvas.width = this.W * dpr; this.canvas.height = this.H * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  handles(t) { return t === 'ball' || t === 'fault' || t === 'resync' || t === 'resyncReq'; }

  send(m) { if (!this.solo && this.net) this.net.send(m); }

  // ---------- זרימת המשחק ----------
  begin(S) {
    this.S = S;
    this.updateHUD();
    if (this.solo) this.say(t('g.wallGame'), t('g.youHave', { n: S.balls[this.me] }));
    else this.say(t(S.server === this.me ? 'g.youStart' : 'g.partnerStarts'), t('g.eachHas', { n: S.balls.A }));
    this.later(() => this.enterServe(), 1800);
  }

  enterServe() {
    // ההגשה של השותף כבר הגיעה (ההודעה על הפסילה התעכבה ברשת) – לא מוחקים כדור שבדרך
    if (this.phase === 'incoming' || this.phase === 'outgoing') return;
    this.ball = null;
    if (this.S.server === this.me) {
      this.phase = 'serve';
      Sfx.serve();
      this.say(t('g.yourServe'), t(this.solo ? 'g.serveWall' : 'g.serveDuo'));
    } else {
      this.phase = 'waitServe';
      this.say(t('g.partnerServing'), t('g.getReady'));
    }
  }

  onSwing({ power, aim, t }) {
    if (!this.alive) return;
    if (this.phase === 'dribble') { this.dribbleSwing(power); return; }
    if (this.phase === 'serve') {
      // בהגשה הכדור יוצא מהמטקה (שם הוא מוצג לפני החבטה) וממשיך בקו ישר בכיוון החבטה
      const rp = racketPoint(aim);
      const strike = this.solo ? { x: 0, z: HAND_Z }
        : { x: HIT_PLANE * Math.tan(rp.yaw * D2R), z: HIT_PLANE * Math.tan(rp.pitch * D2R) };
      this.hitBall({ yaw: aim.yaw, pitch: aim.pitch + LIFT }, power, strike, aim);
      return;
    }
    if (this.phase !== 'incoming' || !this.ball) return;
    const b = this.ball;
    // ההתקדמות ברגע תחילת התנועה (האירוע מגיע כ‑120ms אחריה)
    const p = b.p - ((performance.now() - t) / b.T) * this.rate(b.p);
    const [w0, w1] = this.level.window;
    if (p < w0) return;                         // מוקדם מדי – מתעלמים, ואפשר לחבוט שוב
    if (p > w1) return;                         // מאוחר – יטופל כפסילה בהמשך
    const pos = this.inPos(b, Math.min(p, 1.05));
    const rp = racketPoint(aim);                // ראש המחבט, כולל הטיית הטלפון
    const dy = wrap180(rp.yaw - pos.yaw), dp = rp.pitch - pos.pitch;
    const err = Math.hypot(dy, dp);
    if (err > this.hitDeg()) { this.fault(this.me, 'miss'); return; }
    const timing = (p - 0.95) * 30;
    let dir;
    // הכיוון הצידה נקבע רק לפי זווית פני המטקה – גב הטלפון – ביחס לרשת (או לקיר):
    // גב מקביל לרשת (מכוון אל השותף) – הכדור חוזר ישר; גב בזווית – הכדור נוטה לאותו צד.
    // סיבוב כמו הגה לא משנה את כיוון גב הטלפון, ולכן לא מסיט את הכדור – הוא רק מזיז את ראש המטקה.
    // aim.yaw נמדד מכיוון המצלמה האחורית, ולכן נכון בכל אחיזה: אנכית, מאוזנת או ביניים.
    if (this.solo) {
      dir = { yaw: aim.yaw * 0.9 + timing * 0.2 + rand(-1, 1), pitch: aim.pitch * 0.4 + dp * 0.6 + LIFT };
    } else {
      dir = { yaw: aim.yaw * 0.9 + timing * 0.2 + rand(-1, 1), pitch: dp * 0.8 + LIFT + rand(-1, 1) };
    }
    this.hitBall(dir, power, { x: pos.x, z: pos.z }, aim);
  }

  // strike: נקודת הפגיעה במטרים (במערכת שלי); aim0: כיוון הטלפון ברגע החבטה
  hitBall(dir, power, strike, aim0) {
    Sfx.hit();
    const bounds = this.settings.bounds;
    const base = { kind: 'out', t0: performance.now(), sx: strike.x, sz: strike.z, aim0: { ...aim0 } };
    const pitchMin = this.solo ? PITCH_MIN : PITCH_MIN_DUO;
    if (Math.abs(dir.yaw) > bounds || dir.pitch < pitchMin || dir.pitch > PITCH_MAX) {
      this.ball = { ...base, T: 900, yaw: clamp(dir.yaw, -70, 70), pitch: dir.pitch, wild: true };
      this.fault(this.me, this.solo ? 'wall' : 'out');
      return;
    }
    const speed = clamp(5 + (power - this.settings.sens) * 0.45, 5, 18) * this.level.speedMul;
    let path = null;
    if (!this.solo) {
      path = this.duoPath(strike, dir);
      // הרשת באמצע: בודקים את גובה הכדור על המסלול עצמו (מה שרואים = מה שקורה)
      const yEnd = path.D - catchDist(path.D);
      const atNet = pathPoint(path, clamp((path.D / 2 - HIT_PLANE) / (yEnd - HIT_PLANE), 0, 1));
      if (atNet.z < NET_TOP + 0.03) {
        this.ball = { ...base, T: 900, yaw: dir.yaw, pitch: dir.pitch, net: true, nx: atNet.x, nz: Math.max(atNet.z, -EYE_H + 0.05) };
        this.fault(this.me, 'net');
        return;
      }
    }
    this.S.rally += 1;
    this.S.hits[this.me] += 1;
    this.phase = 'outgoing';
    this.updateHUD();
    this.say('', '');

    if (this.solo) {
      // אל הקיר: הכדור ממשיך בקו ישר בכיוון החבטה עד הקיר
      const leg = this.dist - HIT_PLANE;
      const T = clamp(0.35 + (leg / speed) * 1.6, 0.6, 1.8);
      const ex = strike.x + leg * Math.tan(dir.yaw * D2R);
      const ez = clamp(strike.z + leg * Math.tan((dir.pitch - LIFT) * D2R), -EYE_H + 0.2, 1.5);
      this.ball = { ...base, T: T * 1000, yaw: dir.yaw, pitch: dir.pitch, speed, ex, ez };
      this.later(() => this.wallBounce(this.ball && this.ball.kind === 'out' ? this.ball : { ...base, yaw: dir.yaw, pitch: dir.pitch, ex, ez, T: T * 1000 }), T * 1000);
      return;
    }

    const T = clamp(0.5 + (this.dist / speed) * 1.6, 0.9, 2.8);
    this.ball = { ...base, T: T * 1000, yaw: dir.yaw, pitch: dir.pitch, speed, path, ex: path.ex, ez: path.ez };
    this.send({ t: 'ball', path, T, speed, rally: this.S.rally, yaw: dir.yaw, pitch: dir.pitch, sx: strike.x, sz: strike.z });
  }

  // המסלול המשותף לחבטה: מהמטקה, בקו ישר בכיוון החבטה, עד נקודת התפיסה של השותף
  duoPath(strike, dir) {
    const D = this.span, cd = catchDist(D);
    const travel = Math.max(0.3, D - cd - HIT_PLANE);
    const tp = clamp((dir.pitch - LIFT) * 0.8, -30, 20);              // גובה ההגעה: עד מעט מעל הראש; חבטה מוחצת – נמוכה
    return {
      D,
      sx: strike.x,
      sz: clamp(strike.z, -0.45, 0.3),
      // עד כ‑75 ס"מ הצידה בנקודת התפיסה – הושטת יד וצעד (המסלול נשאר ישר; רק הזווית מוגבלת)
      ex: clamp(strike.x + travel * Math.tan(clamp(dir.yaw * 0.9, -60, 60) * D2R), -MAX_SIDE, MAX_SIDE),
      ez: cd * Math.tan(tp * D2R),
      // קשת יחסית למרחק (כ‑20% ממנו); חבטה כלפי מעלה – גבוהה יותר (לוב), כלפי מטה – שטוחה יותר
      arc: 0.2 * D * clamp(1 + (dir.pitch - LIFT) / 30, 0, 1.6),
    };
  }

  // פגיעה בקיר: זווית הפגיעה = זווית ההחזרה. הכדור ממשיך באותה נטייה הצידה,
  // ולכן חוזר אליך מוסט פי שניים לאותו צד שאליו חבטת.
  wallBounce(shot) {
    if (this.phase !== 'outgoing' && this.phase !== 'waitReturn') return;
    Sfx.wall();
    const leg = this.dist - HIT_PLANE;
    const xBack = shot.ex + leg * Math.tan(shot.yaw * D2R);
    this.wallFlash = { x: shot.ex, z: shot.ez, t: performance.now() };
    this.startIncoming({
      ty: clamp(Math.atan2(xBack, WALL_REACH) * R2D, -40, 40),
      tp: clamp((shot.pitch - LIFT) * 0.6, -25, 30),
      sx: shot.ex, sz: shot.ez,
      T: (shot.T / 1000) * WALL_SLOW,
    });
  }

  receiveBall(m) {
    this.S.rally = m.rally;
    if (m.path) { this.startIncoming({ path: m.path, T: m.T }); return; }
    this.startIncoming({
      ...arrival(m.yaw, m.pitch, this.span, m.sx || 0),
      sx: -(m.sx || 0),                                    // נקודת הפגיעה אצלו, בתמונת מראה
      sz: m.sz || 0,
      T: m.T,                                              // בשניות
    });
  }

  startIncoming({ ty, tp, sx, sz, T, path = null }) {
    // כדור הגיע – ביטול ההמתנה לפסילה הקודמת, אם עדיין לא הסתיימה
    clearTimeout(this._serveTimer); clearTimeout(this._newBallTimer);
    this.ball = { kind: 'in', t0: performance.now(), T: T * 1000, ty, tp, sx, sz, path, p: 0, locked: false };
    this.phase = 'incoming';
    this.updateHUD();
    this.say('', '');
    Sfx.incoming();
  }

  onNet(m) {
    if (!this.alive || !this.S) return;
    if (m.t === 'ball') this.receiveBall(m);
    else if (m.t === 'fault') {
      // פסילה ישנה או כפולה (הגיעה באיחור) לא דורסת מצב חדש יותר
      if ((m.S.seq || 0) <= (this.S.seq || 0)) return;
      this.applyFault(m.S, m.who, m.reason);
    }
    else if (m.t === 'resyncReq') { if (this.me === 'A') this.resync(); }
    else if (m.t === 'resync') this.applyResync(m.S);
  }

  // עצירה זמנית (הקשר עם השותף נותק): בלי כדור, בלי טיימרים – ממתינים לסנכרון אחרי ההתחברות מחדש
  pause() {
    this.timers.forEach(clearTimeout); this.timers = [];
    this.ball = null; this.waiting = null;
    this.phase = 'paused';
    this.say('', '');
  }

  // ---------- סנכרון מחדש ----------
  // אם שני הצדדים מחכים זה לזה (למשל אחרי הודעה שהתעכבה ברשת), השחקן הראשי (A) קובע את המצב:
  // שולח את המצב שלו, ושניהם מתחילים מחדש מאותה הגשה. השחקן השני רק מבקש סנכרון.
  checkStall(now) {
    if (this.solo || !this.S) return;
    const waiting = this.phase === 'waitServe' || this.phase === 'waitReturn';
    if (!waiting || now - this._phaseSince < STALL_MS || now - (this._lastResync || 0) < STALL_MS) return;
    this._lastResync = now;
    if (this.me === 'A') this.resync();
    else this.send({ t: 'resyncReq' });
  }

  resync() {
    const S = JSON.parse(JSON.stringify(this.S));
    S.seq = (S.seq || 0) + 1;
    S.rally = 0;
    this.send({ t: 'resync', S });
    this.applyResync(S);
  }

  applyResync(S) {
    this.timers.forEach(clearTimeout); this.timers = [];
    this.ball = null; this.waiting = null;
    this.S = S;
    this._lastResync = performance.now();
    this.updateHUD();
    this.phase = 'idle';
    this.enterServe();
  }

  fault(who, reason) {
    if (this.phase === 'fault' || this.phase === 'over') return;
    const S = JSON.parse(JSON.stringify(this.S));
    S.balls[who] = Math.max(0, S.balls[who] - 1);
    S.best = Math.max(S.best, S.rally);
    S.rally = 0;
    S.server = who;                 // מי שנפסל מרים כדור חדש ומגיש
    S.seq = (S.seq || 0) + 1;       // מספור – כדי לזהות הודעות פסילה ישנות
    this.send({ t: 'fault', who, reason, S });
    this.applyFault(S, who, reason);
  }

  applyFault(S, who, reason) {
    this.S = S;
    this.phase = 'fault';
    if (this.ball && !this.ball.wild && !this.ball.net) this.ball = null;
    Sfx.fault();
    const mine = who === this.me;
    const why = mine ? t('r.' + reason) : t(reason === 'out' || reason === 'net' ? 'ro.' + reason : 'ro.miss');
    this.say(t(mine ? 'g.fault' : 'g.partnerFault'), why, true);
    this.updateHUD();
    if (S.balls[who] <= 0) {
      this.later(() => this.finish(), 2400);
    } else {
      this._newBallTimer = this.later(() => { this.say(t('g.newBall'), t(mine ? 'g.ballsLeftYou' : 'g.ballsLeftPartner', { n: S.balls[who] })); }, 1600);
      this._serveTimer = this.later(() => this.enterServe(), 3000);
    }
  }

  finish() {
    this.phase = 'over';
    this.ball = null;
    if (this.solo) {
      this.onOver({ S: { ...this.S, dribbleBest: this.dribBest }, winner: null, me: this.me, solo: true });
      return;
    }
    const winner = this.S.balls.A <= 0 ? 'B' : 'A';
    if (winner === this.me) Sfx.win();
    this.onOver({ S: this.S, winner, me: this.me });
  }

  // קצב ההתקדמות של כדור מתקרב: בהילוך איטי כשהוא קרוב, כדי שיהיה זמן לכוון
  rate(p) { return p < SLOW_FROM ? 1 : this.level.slow; }

  // ההתקדמות של כדור (0 = יצא, 1 = הגיע). לכדור מתקרב היא נצברת בכל פריים, בגלל ההילוך האיטי.
  progress(b, now) { return b.kind === 'in' ? b.p : (now - b.t0) / b.T; }

  // ---------- עיגון לשותף ----------
  // חיישן הכיוון של הטלפון נסחף לאט. כשהשותף נראה במצלמה, מודדים איפה הוא באמת
  // ומתקנים בהדרגה את כיוון הייחוס, כך ש"לכיוון השותף" במשחק = לכיוון השותף במציאות.
  // force: לחיצה על 🎯 – נעילה מלאה על השותף שזוהה, גם אם רחוק מהמרכז
  async anchorToPartner(force = false) {
    this._detecting = true;
    let locked = false;
    try {
      const aim = Sensors.aim();
      // מחפשים את האדם שנמצא בכיוון שבו השותף אמור להיות (כיוון 0) – לא סתם את הגדול ביותר בתמונה
      const exp = projector(aim, this.W, this.H, Camera.pxPerDeg(innerWidth, innerHeight))(0, 0);
      const ev = View.toViewport(exp.x, exp.y);
      const person = await Vision.detectPerson(Camera.video, Camera.toVideo(ev.x, ev.y), this._partnerBox);
      if (person) this._partnerBox = person.bbox;
      if (person && person.score > 0.55) {
        const { W, H } = this;
        const ppd = Camera.pxPerDeg(innerWidth, innerHeight);
        const { s, ox, oy } = Camera.coverTransform(innerWidth, innerHeight);   // הווידאו ממלא את המסך האמיתי
        const [x, y, w, h] = person.bbox;
        const r = (aim.roll || 0) * D2R, cr = Math.cos(r), sr = Math.sin(r);
        // נקודה בתמונה -> כיוון בעולם (ביטול הסיבוב של התמונה בהטיה)
        const toAngles = (vx, vy) => {
          const c = View.fromViewport(vx * s + ox, vy * s + oy), X = c.x - W / 2, Y = c.y - H / 2;
          return { yaw: aim.yaw + (X * cr - Y * sr) / ppd, pitch: aim.pitch - (X * sr + Y * cr) / ppd };
        };
        const partnerYaw = toAngles(x + w / 2, y + h * 0.4).yaw;
        const head = toAngles(x + w / 2, y);
        // ברגעים "רגועים" (הגשה, המתנה להגשה, אחרי פסילה) – השותף מול המצלמה, ונועלים עליו כמעט לגמרי.
        // באמצע ראלי – תיקון עדין, כדי שהתמונה לא תקפוץ.
        const calm = force || ['serve', 'waitServe', 'fault', 'idle'].includes(this.phase);
        // בזמן שכדור באוויר לא מזיזים את העולם הווירטואלי – אחרת הכדור נראה מתעקל
        const inFlight = !force && (this.phase === 'outgoing' || this.phase === 'incoming');
        const limit = force ? 60 : calm ? 45 : 30, k = force ? 1 : calm ? 0.8 : inFlight ? 0 : 0.3;
        if (Math.abs(partnerYaw) < limit) {
          Sensors.nudge(partnerYaw * k);
          this.anchorErr = partnerYaw * (1 - k);
          this._partnerHead = { yaw: head.yaw - partnerYaw * k, pitch: head.pitch };
          this._seenAt = performance.now();
          locked = true;
        }
      }
    } catch (e) { console.warn(e); }
    this._detecting = false;
    this._lastDetect = performance.now();
    return locked;
  }

  // לחיצה על 🎯 במשחק זוגי: נעילה על השותף אם הוא נראה במצלמה
  async lockOnPartner() {
    if (this.solo || !Vision.model || !Camera.ready()) return false;
    while (this._detecting) await new Promise((r) => setTimeout(r, 30));
    return this.anchorToPartner(true);
  }

  partnerSeen(ms = 2000) { return performance.now() - this._seenAt < ms; }

  // ---------- כדרור על הרצפה (שחקן יחיד) ----------
  // מכוונים את המצלמה לרצפה, והטלפון הופך למחבט שמעל הכדור.
  // מיקום הכדור על הרצפה נמדד בצירי הטלפון: bx ימינה, by לכיוון החלק העליון של הטלפון.
  enterDribble() {
    this.phase = 'dribble';
    this.ball = null;
    this.drib = { z: DRIB.H - 0.12, vz: -2.6, bx: 0, by: 0, vx: 0, vy: 0, count: 0 };
    Sfx.serve();
    this.say(t('g.dribble'), t('g.dribbleHint'));
    this.updateHUD();
  }

  // אזור הפגיעה במעלות: גודל המטקה על המסך (חלק קבוע מרוחב המסך) מחולק בקנה המידה של המצלמה
  hitDeg() {
    return clamp(this.level.racket * View.w() / Camera.pxPerDeg(innerWidth, innerHeight), 8, 40);
  }

  dribbleCatchR() { return 0.14 * (this.level.hitRadius / 15); }

  dribbleSwing(power) {
    const d = this.drib; if (!d) return;
    const gap = DRIB.H - d.z;
    if (gap > DRIB.ZONE) return;                         // הכדור רחוק מהמחבט – תנועה מקרית
    if (Math.hypot(d.bx, d.by) > this.dribbleCatchR()) {
      this.say('', t('g.dribbleMiss'));
      return;
    }
    // הכדור נדחף לרצפה; זווית הטלפון (הכיוון של גב הטלפון) קובעת לאן הוא יסטה
    const t = Sensors.floorTilt();
    const speed = 2.4 + clamp(power - this.settings.sens, 0, 25) * 0.07;
    const nx = -Math.sin(t.gamma * D2R), ny = Math.sin(t.beta * D2R);
    d.vz = -speed;
    d.vx = nx * speed * 0.6 + d.bx * 1.5;              // פגיעה לא במרכז מסיטה את הכדור החוצה
    d.vy = ny * speed * 0.6 + d.by * 1.5;
    d.count += 1;
    this.dribBest = Math.max(this.dribBest, d.count);
    Sfx.hit();
    this.say(String(d.count), '');
    this.updateHUD();
  }

  stepDribble(dt) {
    const d = this.drib; if (!d) return;
    d.vz -= DRIB.G * dt;
    d.z += d.vz * dt;
    d.bx += d.vx * dt;
    d.by += d.vy * dt;
    const r = 0.03;
    if (d.z <= r && d.vz < 0) {                          // קפיצה מהרצפה
      d.z = r;
      d.vz = -d.vz * DRIB.E;
      d.vx *= 0.85; d.vy *= 0.85;
      Sfx.floor();
      if (d.vz < DRIB.MIN_V) { this.dribbleEnd(t('g.dribStopped')); return; }
    }
    if (d.z >= DRIB.H - 0.03 && d.vz > 0) {              // נגע במחבט בלי חבטה – נופל חלש
      d.z = DRIB.H - 0.03;
      d.vz = -d.vz * 0.5;
    }
    if (Math.hypot(d.bx, d.by) > DRIB.LOST) this.dribbleEnd(t('g.dribEscaped'));
  }

  dribbleEnd(why) {
    const n = this.drib ? this.drib.count : 0;
    this.drib = null;
    this.phase = 'dribbleWait';
    Sfx.fault();
    this.say(why, t('g.dribCount', { n, best: this.dribBest }), true);
    this.later(() => {
      if (this.phase !== 'dribbleWait') return;
      if (Sensors.floorTilt().elev < DRIB.UP) this.enterDribble();
      else this.enterServe();
    }, 1800);
  }

  exitDribble() {
    this.drib = null;
    this.enterServe();
    this.updateHUD();
  }

  // ---------- גיאומטריה ----------
  // מסלול אחד משותף: מנקודת הפגיעה אצל החובט אל נקודת ההגעה אצל המקבל.
  // כל שחקן מצייר אותו במערכת הצירים שלו (x ימינה, y קדימה, z למעלה).
  // מול קיר: המסלול הוא מנקודת החבטה עד הקיר וחזרה, ולכן "המרחק" הוא הקיר ועוד נקודת החבטה
  get span() { return this.solo ? Math.max(this.dist, 1) + HIT_PLANE : Math.max(this.dist, MIN_DIST); }

  static toAngles(x, y, z) {
    return { x, y, z, yaw: Math.atan2(x, y) * R2D, pitch: Math.atan2(z, y) * R2D, d: Math.hypot(x, y, z) };
  }

  // הכדור המתקרב, אצל המקבל
  inPos(b, p) {
    if (b.path) {   // אותו מסלול כמו אצל החובט, מנקודת המבט של המקבל (מולו: x הפוך, y = D - y)
      const q = pathPoint(b.path, p);
      return Game.toAngles(-q.x, Math.max(0.08, b.path.D - q.y), q.z);
    }
    const D = this.span;
    const xe = HIT_PLANE * Math.tan(b.ty * D2R), ze = HIT_PLANE * Math.tan(b.tp * D2R);
    const x = b.sx + (xe - b.sx) * p;
    const y = Math.max(0.08, (D - HIT_PLANE) - (D - 2 * HIT_PLANE) * p);
    const z = b.sz + (ze - b.sz) * p + ARC * 4 * p * Math.max(0, 1 - p);
    return Game.toAngles(x, y, z);
  }

  // הכדור המתרחק, אצל החובט
  outPos(b, p) {
    if (b.path && !b.net && !b.wild) { const q = pathPoint(b.path, p); return Game.toAngles(q.x, q.y, q.z); }
    const D = this.span;
    if (b.net) {    // נתקע ברשת: עף עד הרשת ונופל לרצפה
      const yN = D / 2 - 0.05;
      if (p < 0.55) {
        const q = p / 0.55;
        return Game.toAngles(b.sx + (b.nx - b.sx) * q, HIT_PLANE + (yN - HIT_PLANE) * q, b.sz + (b.nz - b.sz) * q);
      }
      const q = (p - 0.55) / 0.45;
      return Game.toAngles(b.nx, yN - 0.1 * q, b.nz + (-EYE_H + 0.05 - b.nz) * q * q);
    }
    if (b.wild) {   // חבטה מחוץ לתחום: הכדור ממשיך בכיוון החבטה
      const far = D * 2;
      const x = b.sx + far * Math.tan(b.yaw * D2R) * p;
      const z = b.sz + far * Math.tan((b.pitch - LIFT) * D2R) * p + ARC * 4 * p * (1 - p);
      return Game.toAngles(x, HIT_PLANE + (far - HIT_PLANE) * p, z);
    }
    const x = b.sx + (b.ex - b.sx) * p;
    const y = HIT_PLANE + (D - 2 * HIT_PLANE) * p;
    const z = b.sz + (b.ez - b.sz) * p + ARC * 4 * p * (1 - p);
    return Game.toAngles(x, y, z);
  }

  // ---------- תצוגה ----------
  frame() {
    if (!this.alive) return;
    requestAnimationFrame(this._loop);
    const now = performance.now();
    const dt = Math.min(0.05, (now - this._lastT) / 1000);
    this._lastT = now;
    if (this.solo) {
      const elev = Sensors.floorTilt().elev;
      if (this.phase === 'serve' && elev < DRIB.DOWN) {
        if (!this._downSince) this._downSince = now;
        if (now - this._downSince > 400) this.enterDribble();
      } else this._downSince = 0;
      if ((this.phase === 'dribble' || this.phase === 'dribbleWait') && elev > DRIB.UP) this.exitDribble();
      if (this.phase === 'dribble') this.stepDribble(dt);
    }
    if (!this.solo && !this._detecting && now - this._lastDetect > 500 && Vision.model && Camera.ready()) {
      this.anchorToPartner();
    }
    this.checkStall(now);
    const b = this.ball;
    if (b) {
      if (b.kind === 'in') b.p += (dt * 1000 / b.T) * this.rate(b.p);
      const p = this.progress(b, now);
      if (b.kind === 'in' && this.phase === 'incoming' && p > this.level.window[1] + 0.05) this.fault(this.me, 'late');
      else if (b.kind === 'out' && p >= 1) {
        // הכדור "מחכה" אצל השותף עד שיחזיר אותו – רואים בדיוק לאן הגיע
        if (!b.wild && !b.net && !this.solo) this.waiting = { x: b.ex, z: b.ez, y: b.path ? b.path.D - catchDist(b.path.D) : null };
        this.ball = null;
        if (this.phase === 'outgoing') this.phase = 'waitReturn';
      }
    }
    if (this.phase !== 'waitReturn') this.waiting = null;
    this.draw(now);
  }

  draw(now) {
    const { ctx, W, H } = this;
    ctx.clearRect(0, 0, W, H);
    const aim = Sensors.aim();
    const ppd = Camera.pxPerDeg(innerWidth, innerHeight);   // קנה המידה של הווידאו על המסך האמיתי
    const proj = projector(aim, W, H, ppd);
    const rp = racketPoint(aim);
    const radius = (d) => Math.max(3, Math.atan(BALL_R / d) * R2D * ppd);
    const b = this.ball;

    if (this.phase === 'dribble' || this.phase === 'dribbleWait') { this.drawDribble(ppd, radius); return; }
    if (this.solo) this.drawWall(proj, now);
    else {
      this.drawNet(proj);
      this.drawPartnerArrow(proj, now);
    }
    if (this.hud.recenter) this.hud.recenter.classList.toggle('locked', !this.solo && this.partnerSeen());

    let hot = false;
    if (b && b.kind === 'in') {
      const p = b.p;
      const pos = this.inPos(b, Math.min(p, 1.05));
      const err = Math.hypot(wrap180(rp.yaw - pos.yaw), rp.pitch - pos.pitch);
      hot = p > this.level.window[0] - 0.1 && err < this.hitDeg();
      if (hot && !b.locked) { b.locked = true; vibrate(30); Sfx.lock(); }   // "נעילה": המחבט על הכדור
      if (!hot && err > this.hitDeg() * 1.3) b.locked = false;
    }
    const rs = proj(rp.yaw, rp.pitch);         // הטיה מזיזה את המחבט על המסך לצד ההטיה
    this.drawRacket(rs.x, rs.y, this.hitDeg() * ppd, hot);

    if (this.phase === 'serve') {
      const bob = Math.sin(now / 280) * 5;
      this.drawBall(rs.x, rs.y + bob, radius(HIT_PLANE));   // הכדור על המחבט
    }

    // הכדור אצל השותף: לפני ההגשה שלו (ביד שלו), או אחרי החבטה שלי (במקום שבו הגיע)
    if (!this.solo && (this.phase === 'waitServe' || (this.phase === 'waitReturn' && this.waiting))) {
      const D = this.span;
      const at = this.phase === 'waitServe' ? { x: 0, z: HAND_Z } : this.waiting;
      const a = Game.toAngles(at.x, at.y || D - HIT_PLANE, at.z + Math.sin(now / 300) * 0.02);
      const s = proj(a.yaw, a.pitch), r = radius(a.d);
      if (s.x > -r && s.x < W + r && s.y > -r && s.y < H + r) {
        const pulse = (now % 1200) / 1200;
        ctx.save();
        ctx.strokeStyle = `rgba(255,210,63,${1 - pulse})`; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(s.x, s.y, r + 6 + pulse * 30, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
        this.drawBall(s.x, s.y, r);
        if (this.phase === 'waitServe') {
          ctx.save();
          ctx.font = 'bold 15px system-ui, sans-serif'; ctx.textAlign = 'center';
          ctx.fillStyle = '#fff'; ctx.shadowColor = '#000'; ctx.shadowBlur = 4;
          ctx.fillText(t('g.serving'), s.x, s.y - r - 14);
          ctx.restore();
        }
      } else this.drawArrow(s.x, s.y);
    }

    if (b && b.kind === 'in') {
      const p = b.p;
      if (p > 0.15 && p < 1) {   // סימון נקודת ההגעה הצפויה, וקו מנחה מהמחבט אליה
        const end = this.inPos(b, Math.min(1, this.level.window[0] + 0.35)), e = proj(end.yaw, end.pitch);
        ctx.save();
        ctx.globalAlpha = 0.35 + 0.5 * p;
        ctx.strokeStyle = '#ffd23f'; ctx.setLineDash([6, 6]); ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(e.x, e.y, Math.max(16, radius(end.d) * 1.6), 0, Math.PI * 2); ctx.stroke();
        if (!hot) {
          ctx.globalAlpha = 0.5; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(rs.x, rs.y); ctx.lineTo(e.x, e.y); ctx.stroke();
        }
        ctx.restore();
      }
      const pos = this.inPos(b, p), s = proj(pos.yaw, pos.pitch), r = radius(pos.d);
      if (s.x > -r && s.x < W + r && s.y > -r && s.y < H + r) {
        this.drawBall(s.x, s.y, r);
        if (p > 0.4 && p < 1) {   // טבעת תזמון שמתכווצת אל הכדור
          ctx.save();
          ctx.strokeStyle = '#ffffffcc'; ctx.lineWidth = 3;
          ctx.beginPath(); ctx.arc(s.x, s.y, r + (1 - p) * 120, 0, Math.PI * 2); ctx.stroke();
          ctx.restore();
        }
      } else {
        this.drawArrow(s.x, s.y);
      }
    }

    if (b && b.kind === 'out') {
      // הכדור מצויר במקומו האמיתי בעולם. רק בזמן ההנפה עצמה (הטלפון מסתובב בחדות) מציירים אותו
      // ביחס לכיוון שלפני ההנפה, עם מעבר קצר – כדי שקפיצת הטלפון לא תעקם את תחילת המסלול.
      const p = Math.min(1, (now - b.t0) / b.T);
      const k = Math.min(1, p / 0.15), blend = k * k * (3 - 2 * k);   // מעבר קצר שמכסה רק את ההנפה עצמה
      const view = {
        yaw: lerpAngle(b.aim0.yaw, aim.yaw, blend),
        pitch: b.aim0.pitch + (aim.pitch - b.aim0.pitch) * blend,
        roll: lerpAngle(b.aim0.roll || 0, aim.roll || 0, blend),
      };
      const vproj = projector(view, W, H, ppd);
      for (let i = 6; i >= 1; i--) {   // שובל
        const q = p - i * 0.035;
        if (q <= 0) continue;
        const tp = this.outPos(b, q), ts = vproj(tp.yaw, tp.pitch);
        ctx.save();
        ctx.globalAlpha = 0.35 * (1 - i / 7);
        ctx.fillStyle = '#ffd23f';
        ctx.beginPath(); ctx.arc(ts.x, ts.y, radius(tp.d) * (1 - i * 0.08), 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      const pos = this.outPos(b, p), s = vproj(pos.yaw, pos.pitch);
      this.drawBall(s.x, s.y, radius(pos.d));
    }
  }

  // חץ צהוב מעל ראש השותף – מראה שהמשחק "רואה" אותו ומעוגן אליו
  drawPartnerArrow(proj, now) {
    const h = this._partnerHead;
    if (!h || !this.partnerSeen(1200)) { this._arrowPos = null; return; }
    const tg = proj(h.yaw, h.pitch);
    this._arrowPos = this._arrowPos
      ? { x: this._arrowPos.x + (tg.x - this._arrowPos.x) * 0.3, y: this._arrowPos.y + (tg.y - this._arrowPos.y) * 0.3 }
      : tg;
    const { ctx } = this, x = this._arrowPos.x, tipY = Math.max(48, this._arrowPos.y - 8) + Math.sin(now / 220) * 4;
    ctx.save();
    ctx.translate(x, tipY);
    ctx.fillStyle = '#ffd23f'; ctx.strokeStyle = '#00000099'; ctx.lineWidth = 2; ctx.shadowColor = '#000'; ctx.shadowBlur = 6;
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(-11, -14); ctx.lineTo(-4, -14); ctx.lineTo(-4, -27); ctx.lineTo(4, -27); ctx.lineTo(4, -14); ctx.lineTo(11, -14); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  // רשת וירטואלית בגובה מטר, באמצע בין השחקנים
  drawNet(proj) {
    const { ctx } = this;
    const Y = this.span / 2, lo = -EYE_H, hi = NET_TOP;
    const pt = (x, z) => { const a = Game.toAngles(x, Y, z); return proj(a.yaw, a.pitch); };
    const seg = (x0, z0, x1, z1, n = 1) => {
      ctx.beginPath();
      for (let i = 0; i <= n; i++) {
        const q = pt(x0 + (x1 - x0) * i / n, z0 + (z1 - z0) * i / n);
        if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y);
      }
      ctx.stroke();
    };
    ctx.save();
    ctx.strokeStyle = '#ffffff38'; ctx.lineWidth = 1;
    for (let x = -NET_HALF; x <= NET_HALF + 1e-6; x += 0.1) seg(x, lo, x, hi);
    for (let z = lo; z <= hi + 1e-6; z += 0.1) seg(-NET_HALF, z, NET_HALF, z, 10);
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 4;
    seg(-NET_HALF, hi, NET_HALF, hi, 16);                // סרט עליון
    ctx.strokeStyle = '#c9c9c9'; ctx.lineWidth = 7;
    seg(-NET_HALF, lo, -NET_HALF, hi + 0.02); seg(NET_HALF, lo, NET_HALF, hi + 0.02);   // עמודים
    ctx.restore();
  }

  // קיר וירטואלי במרחק שנבחר, עם התחום המותר מודגש
  drawWall(proj, now) {
    const { ctx } = this;
    const Y = this.dist, lo = -EYE_H, hi = 1.5, half = 3;
    const pt = (x, z) => { const a = Game.toAngles(x, Y, z); return proj(a.yaw, a.pitch); };
    const line = (x0, z0, x1, z1) => {
      ctx.beginPath();
      for (let i = 0; i <= 12; i++) {
        const q = pt(x0 + (x1 - x0) * i / 12, z0 + (z1 - z0) * i / 12);
        if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y);
      }
      ctx.stroke();
    };
    const bx = (Y - HIT_PLANE) * Math.tan(this.settings.bounds * D2R);
    ctx.save();
    // התחום המותר
    ctx.fillStyle = '#5ad1ff22';
    ctx.beginPath();
    [[-bx, lo], [bx, lo], [bx, hi], [-bx, hi]].forEach(([x, z], i) => { const q = pt(x, z); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
    ctx.closePath(); ctx.fill();
    // רשת הקיר
    ctx.strokeStyle = '#ffffff30'; ctx.lineWidth = 1;
    for (let z = lo; z <= hi + 1e-6; z += 0.5) line(-half, z, half, z);
    for (let x = -half; x <= half + 1e-6; x += 0.5) line(x, lo, x, hi);
    ctx.strokeStyle = '#5ad1ffcc'; ctx.lineWidth = 3;
    line(-bx, lo, -bx, hi); line(bx, lo, bx, hi);
    ctx.strokeStyle = '#ffffff90'; ctx.lineWidth = 2;
    line(-half, lo, half, lo);                         // קו הרצפה
    // סימון מקום הפגיעה בקיר
    const f = this.wallFlash;
    if (f && now - f.t < 500) {
      const q = pt(f.x, f.z), k = (now - f.t) / 500;
      ctx.strokeStyle = `rgba(255,210,63,${1 - k})`; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(q.x, q.y, 8 + k * 40, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.restore();
  }

  // תצוגת כדרור: המצלמה מסתכלת על הרצפה, הכדור קופץ בין הרצפה למחבט
  drawDribble(ppd, radius) {
    const { ctx, W, H } = this;
    const t = Sensors.floorTilt();
    // נקודה על הרצפה/באוויר (bx,by בצירי הטלפון, dist = מרחק מהמצלמה) -> מסך
    const scr = (bx, by, dist) => ({
      x: W / 2 + (Math.atan2(bx, dist) * R2D + t.gamma) * ppd,
      y: H / 2 - (Math.atan2(by, dist) * R2D - t.beta) * ppd,
    });
    const d = this.drib;
    const catchR = this.dribbleCatchR();
    const near = d && DRIB.H - d.z < DRIB.ZONE;
    const under = d && Math.hypot(d.bx, d.by) <= catchR;
    // המחבט: הקו האנכי מתחת לטלפון, באזור החבטה
    const c = scr(0, 0, DRIB.ZONE);
    const rr = Math.atan2(catchR, DRIB.ZONE) * R2D * ppd;
    ctx.save();
    ctx.lineWidth = 4;
    ctx.strokeStyle = near && under ? '#3dff7a' : '#ffffff88';
    ctx.fillStyle = near && under ? '#3dff7a22' : '#ffffff10';
    ctx.beginPath(); ctx.arc(c.x, c.y, rr, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.restore();
    if (!d) return;
    // צל על הרצפה – עוזר להבין איפה הכדור ובאיזה גובה
    const sh = scr(d.bx, d.by, DRIB.H), sr = radius(DRIB.H) * 1.3;
    ctx.save();
    ctx.fillStyle = `rgba(0,0,0,${0.25 + 0.35 * (1 - d.z / DRIB.H)})`;
    ctx.beginPath(); ctx.ellipse(sh.x, sh.y, sr, sr * 0.8, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    const dist = Math.max(0.06, DRIB.H - d.z);
    const p = scr(d.bx, d.by, dist);
    this.drawBall(p.x, p.y, radius(dist));
    // מד גובה בצד המסך: האזור הירוק = טווח החבטה
    const x0 = W - 26, top = H * 0.25, bot = H * 0.75;
    const zy = (z) => bot - (z / DRIB.H) * (bot - top);
    ctx.save();
    ctx.fillStyle = '#00000080'; ctx.fillRect(x0 - 8, top - 6, 16, bot - top + 12);
    ctx.fillStyle = '#3dff7a66'; ctx.fillRect(x0 - 8, top - 6, 16, zy(DRIB.H - DRIB.ZONE) - top + 6);
    ctx.fillStyle = '#ffd23f';
    ctx.beginPath(); ctx.arc(x0, zy(d.z), 7, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  drawRacket(x, y, r, hot) {
    const ctx = this.ctx;
    ctx.save();
    ctx.lineWidth = 4;
    ctx.strokeStyle = hot ? '#3dff7a' : '#ffffff88';
    ctx.fillStyle = hot ? '#3dff7a22' : '#ffffff10';
    ctx.beginPath(); ctx.ellipse(x, y, r * 0.85, r, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x, y + r); ctx.lineTo(x, y + r * 1.6); ctx.lineWidth = 10; ctx.stroke();
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x - 10, y); ctx.lineTo(x + 10, y); ctx.moveTo(x, y - 10); ctx.lineTo(x, y + 10); ctx.stroke();
    ctx.restore();
  }

  drawBall(x, y, r) {
    const ctx = this.ctx;
    ctx.save();
    ctx.shadowColor = '#ffd23f'; ctx.shadowBlur = Math.max(8, r);
    const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.35, r * 0.1, x, y, r);
    g.addColorStop(0, '#fffbe0'); g.addColorStop(0.45, '#ffd23f'); g.addColorStop(1, '#e07b00');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  drawArrow(tx, ty) {
    const { ctx, W, H } = this;
    const cx = W / 2, cy = H / 2, m = 40;
    const ang = Math.atan2(ty - cy, tx - cx);
    const k = Math.min(Math.abs((W / 2 - m) / Math.cos(ang)), Math.abs((H / 2 - m) / Math.sin(ang)));
    const x = cx + Math.cos(ang) * k, y = cy + Math.sin(ang) * k;
    ctx.save();
    ctx.translate(x, y); ctx.rotate(ang);
    ctx.fillStyle = '#ffd23f'; ctx.shadowColor = '#000'; ctx.shadowBlur = 6;
    ctx.beginPath(); ctx.moveTo(22, 0); ctx.lineTo(-12, -16); ctx.lineTo(-12, 16); ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  say(text, sub = '', flash = false) {
    this.hud.msg.textContent = text;
    this.hud.sub.textContent = sub;
    if (flash) {
      this.hud.msg.classList.remove('flash');
      void this.hud.msg.offsetWidth;
      this.hud.msg.classList.add('flash');
    }
  }

  updateHUD() {
    const S = this.S; if (!S) return;
    this.hud.me.textContent = S.balls[this.me];
    this.hud.opp.textContent = this.solo ? '🧱' : S.balls[this.other];
    if (this.drib) {
      this.hud.rally.textContent = this.drib.count;
      this.hud.best.textContent = t('hud.dribBest', { n: this.dribBest });
    } else {
      this.hud.rally.textContent = S.rally;
      this.hud.best.textContent = t('hud.best', { n: Math.max(S.best, S.rally) });
    }
  }
}
