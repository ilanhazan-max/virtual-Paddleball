// חיישני תנועה: כיוון המצלמה האחורית (יאו/פיץ'), הטיית הטלפון (roll) וזיהוי תנועת חבטה.
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
export const wrap180 = (a) => ((a % 360) + 540) % 360 - 180;

export const Sensors = {
  heading: 0, elev: 0,          // כיוון המצלמה האחורית בעולם (מעלות)
  roll: 0,                      // הטיית הטלפון סביב ציר המצלמה: חיובי = החלק העליון נוטה ימינה
  beta: 0, gamma: 0,            // הזוויות הגולמיות של הדפדפן (לכדרור, כשהטלפון שטוח)
  refHeading: 0, refElev: 0,    // כיוון הייחוס – לעבר השחקן השני (נקבע בכיול)
  // בחלק מהטלפונים חיישן הכיוון מדווח סיבוב בסימן הפוך. ‎-1 = הפוך (נקבע בבדיקה מול המצלמה, ונשמר)
  yawSign: (() => { try { return localStorage.getItem('vm-yawsign') === '-1' ? -1 : 1; } catch { return 1; } })(),
  hasOrientation: false,
  hasMotion: false,
  // מקור הכיוון: ג'ירו בלבד נסחף לאט עם הזמן. לכן מעדיפים כיוון מוחלט (מצפן):
  absolute: false,              // אנדרואיד: deviceorientationabsolute – יחסית לצפון, בלי סחיפה
  compass: false,               // אייפון: webkitCompassHeading מתקן את הסחיפה בהדרגה
  compassOffset: 0,
  _absAt: 0,
  swingThreshold: 14,           // סף עוצמה לזיהוי חבטה
  onSwing: null,
  history: [],                  // [{t, yaw, pitch, roll}] – לשליפת הכיוון רגע לפני החבטה
  mouse: { yaw: 0, pitch: 0, roll: 0, down: false },  // מצב מחשב שולחני (ללא חיישנים); F = מצלמה לרצפה
  refMouse: { yaw: 0, pitch: 0 },
  _swing: null,
  _lastSwing: 0,
  _started: false,

  // באייפון שתי הבקשות חייבות לצאת באותה נגיעה: בקשה שנשלחת אחרי שהראשונה נענתה כבר לא נחשבת
  // חלק מהנגיעה ונדחית בשקט – ואז אין נתוני תנועה, והחבטה לא נקלטת. לכן שולחים את שתיהן מיד, יחד.
  async requestPermission() {
    const asks = [];
    try {
      if (typeof DeviceMotionEvent !== 'undefined' && DeviceMotionEvent.requestPermission)
        asks.push(DeviceMotionEvent.requestPermission());
    } catch (e) { console.warn(e); }
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission)
        asks.push(DeviceOrientationEvent.requestPermission());
    } catch (e) { console.warn(e); }
    const results = await Promise.allSettled(asks);
    results.forEach((r) => { if (r.status === 'rejected') console.warn(r.reason); });
    return !results.some((r) => r.status === 'fulfilled' && r.value === 'denied');
  },

  start() {
    if (this._started) return;
    this._started = true;
    window.addEventListener('deviceorientationabsolute', (e) => this._onOrientation(e, true));
    window.addEventListener('deviceorientation', (e) => this._onOrientation(e, !!e.absolute));
    window.addEventListener('devicemotion', (e) => this._onMotion(e));
    // גיבוי למחשב: העכבר מזיז את "המבט", רווח/קליק = חבטה, Q/E = הטיה שמאלה/ימינה
    window.addEventListener('pointermove', (e) => {
      if (this.hasOrientation) return;
      const W = innerWidth, H = innerHeight;
      this.mouse.yaw = ((e.clientX - W / 2) / W) * 50;
      this.mouse.pitch = (-(e.clientY - H / 2) / W) * 50;
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space') { e.preventDefault(); this.fakeSwing(); }
      if (e.code === 'KeyQ') this.mouse.roll = -35;
      if (e.code === 'KeyE') this.mouse.roll = 35;
      if (e.code === 'KeyF') this.mouse.down = !this.mouse.down;
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'KeyQ' || e.code === 'KeyE') this.mouse.roll = 0;
    });
  },

  fakeSwing(power = 22) { this._emitSwing(power, performance.now()); },

  // וקטור הכיוון של המצלמה האחורית (‎-Z של המכשיר) במערכת העולם,
  // לפי סדר הסיבובים של W3C: ‏Rz(alpha)·Rx(beta)·Ry(gamma). עמיד גם כשהטלפון זקוף.
  _onOrientation(e, isAbsolute = false) {
    if (e.alpha == null || e.beta == null) return;
    const now = performance.now();
    if (isAbsolute) { this._absAt = now; this.absolute = true; }
    else if (this._absAt && now - this._absAt < 1000) return;   // יש מקור מוחלט – מתעלמים מהיחסי
    this.hasOrientation = true;
    this.beta = e.beta; this.gamma = e.gamma || 0;
    const a = e.alpha * D2R, b = e.beta * D2R, g = (e.gamma || 0) * D2R;
    const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(g), sg = Math.sin(g);
    const x = -ca * sg - sa * sb * cg;   // מזרח
    const y = -sa * sg + ca * sb * cg;   // צפון
    const z = -cb * cg;                  // מעלה
    let heading = this.yawSign * Math.atan2(x, y) * R2D;   // 0 = צפון, עם כיוון השעון (אחרי תיקון סימן)
    const elev = Math.asin(Math.max(-1, Math.min(1, z))) * R2D;
    // גיבוי לזיהוי חבטה כשאין נתוני תנועה (למשל באייפון בלי הרשאת תנועה): הנפה חדה מסובבת
    // את הטלפון מהר מאוד – מודדים את מהירות הסיבוב של כיוון המצלמה בין שני אירועים
    if (this._prevF && !(this._motionAt && now - this._motionAt < 1500)) {
      const dt = (now - this._prevT) / 1000;
      if (dt > 0.004 && dt < 0.2) {
        const dot = Math.max(-1, Math.min(1, x * this._prevF[0] + y * this._prevF[1] + z * this._prevF[2]));
        this._feedSwing((Math.acos(dot) * R2D / dt) / 25, now);   // אותו קנה מידה כמו rotationRate
      }
    }
    this._prevF = [x, y, z]; this._prevT = now;
    // אייפון: תיקון הסחיפה לפי המצפן (רק כשהטלפון כמעט זקוף והמצפן מדויק מספיק)
    if (!isAbsolute && e.webkitCompassHeading != null && Math.abs(elev) < 50 &&
        e.webkitCompassAccuracy != null && e.webkitCompassAccuracy >= 0 && e.webkitCompassAccuracy < 45) {
      const err = wrap180(e.webkitCompassHeading - heading - this.compassOffset);
      this.compassOffset = wrap180(this.compassOffset + (this.compass ? err * 0.03 : err));
      this.compass = true;
    }
    if (!isAbsolute) heading = wrap180(heading + this.compassOffset);
    // הטיה: הזווית בין ה"למעלה" של הטלפון (‎+Y של המכשיר) לבין ה"למעלה" האופקי של המצלמה
    const ux = -sa * cb, uy = ca * cb, uz = sb;          // ‎+Y של המכשיר בעולם
    const h = Math.hypot(x, y);
    if (h > 0.15) {                                      // לא מוגדר כשהמצלמה מכוונת ישר למעלה/למטה
      const rx = y / h, ry = -x / h;                     // ימין אופקי של המצלמה
      const lx = ry * z, ly = -rx * z, lz = rx * y - ry * x;  // למעלה של המצלמה, ללא הטיה (ימין × קדימה)
      const roll = Math.atan2(ux * rx + uy * ry, ux * lx + uy * ly + uz * lz) * R2D;
      this.roll = wrap180(this.roll + wrap180(roll - this.roll) * 0.6);
      // "אחיזה רגילה": ממוצע איטי של ההטיה (כ‑2.5 שניות). הטיה רגעית ביחס אליה – כמו הגה – מזיזה
      // את ראש המטקה; מי שמחזיק מאוזן או באלכסון באופן קבוע – המטקה אצלו נשארת במרכז.
      const dtR = this._rollT ? Math.min(0.2, (now - this._rollT) / 1000) : 0;
      this._rollT = now;
      if (this.rollBase == null) this.rollBase = this.roll;
      else this.rollBase = wrap180(this.rollBase + wrap180(this.roll - this.rollBase) * (dtR / 2.5));
    }
    // החלקה עדינה (עם טיפול בגלישה של 360°)
    this.heading = wrap180(this.heading + wrap180(heading - this.heading) * 0.6);
    this.elev = this.elev + (elev - this.elev) * 0.6;
    const aim = this.aim();
    this.history.push({ t: now, yaw: aim.yaw, pitch: aim.pitch, roll: aim.roll, rollRel: aim.rollRel });
    while (this.history.length && now - this.history[0].t > 1000) this.history.shift();
  },

  _onMotion(e) {
    const now = performance.now();
    let acc = 0;
    const a = e.acceleration;
    if (a && a.x != null) acc = Math.hypot(a.x, a.y, a.z);
    else if (e.accelerationIncludingGravity && e.accelerationIncludingGravity.x != null) {
      const g = e.accelerationIncludingGravity;
      acc = Math.abs(Math.hypot(g.x, g.y, g.z) - 9.81);
    } else return;
    this.hasMotion = true;
    this._motionAt = now;
    let rot = 0;
    const r = e.rotationRate;
    if (r && r.alpha != null) rot = Math.hypot(r.alpha, r.beta, r.gamma);
    this._feedSwing(Math.max(acc, rot / 25), now);
  },

  // זיהוי חבטה: שיא קצר של תנועה חדה (מחיישן התנועה, או – כגיבוי – מקצב הסיבוב לפי חיישן הכיוון)
  _feedSwing(score, now) {
    if (this._swing) {
      this._swing.peak = Math.max(this._swing.peak, score);
      if (now - this._swing.t0 > 120) {
        const s = this._swing; this._swing = null;
        this._emitSwing(s.peak, s.t0);
      }
    } else if (score > this.swingThreshold && now - this._lastSwing > 650) {
      this._swing = { t0: now, peak: score };
    }
  },

  _emitSwing(power, t0) {
    this._lastSwing = performance.now();
    const aim = this.aimAt(t0 - 100); // הכיוון רגע לפני תחילת התנועה
    if (this.onSwing) this.onSwing({ power, aim, t: t0 });
  },

  // תיקון קטן של כיוון הייחוס (למשל כשזיהוי התמונה מראה שהשותף לא באמצע)
  nudge(deg) { this.refHeading = wrap180(this.refHeading + deg); },

  // הפיכת סימן הכיוון (כשהבדיקה מול המצלמה מראה שהחיישן הפוך). הכיוון הנוכחי והייחוס נשמרים.
  flipYaw() {
    this.yawSign = -this.yawSign;
    this.heading = -this.heading;
    this.refHeading = -this.refHeading;
    this.compass = false; this.compassOffset = 0;   // תיקון המצפן יתחיל מחדש במוסכמה החדשה
    this.history = [];
    try { localStorage.setItem('vm-yawsign', String(this.yawSign)); } catch { /* */ }
  },

  source() {
    // מחזיר מפתח; התרגום ב‑strings.js תחת src.*
    if (this.absolute) return 'abs';
    if (this.compass) return 'gyroCompass';
    if (this.hasOrientation) return 'gyro';
    return 'mouse';
  },

  calibrate() {
    this.refHeading = this.heading;
    this.refElev = this.elev;
    this.refMouse = { ...this.mouse };
    this.history = [];
  },

  // כיוון נוכחי ביחס לשחקן השני: yaw חיובי = ימינה, pitch חיובי = למעלה, roll חיובי = הטיה ימינה
  aim() {
    if (!this.hasOrientation) {
      return { yaw: this.mouse.yaw - this.refMouse.yaw, pitch: this.mouse.pitch - this.refMouse.pitch, roll: this.mouse.roll, rollRel: this.mouse.roll };
    }
    // roll – ההטיה האמיתית (לציור במציאות רבודה); rollRel – ההטיה ביחס לאחיזה הרגילה (להזזת ראש המטקה)
    return { yaw: wrap180(this.heading - this.refHeading), pitch: this.elev - this.refElev, roll: this.roll,
      rollRel: wrap180(this.roll - (this.rollBase ?? this.roll)) };
  },

  // לכדרור: גובה המצלמה המוחלט (‎-90 = ישר לרצפה) והטיית הטלפון השטוח.
  // gamma חיובי = הצד הימני נמוך יותר; beta חיובי = החלק העליון גבוה יותר.
  floorTilt() {
    if (this.hasOrientation) return { elev: this.elev, beta: this.beta, gamma: this.gamma };
    return {
      elev: this.mouse.down ? -88 : 0,
      beta: (this.mouse.pitch - this.refMouse.pitch) * 0.6,
      gamma: -(this.mouse.yaw - this.refMouse.yaw) * 0.6,
    };
  },

  aimAt(t) {
    for (let i = this.history.length - 1; i >= 0; i--) {
      if (this.history[i].t <= t) { const { yaw, pitch, roll, rollRel } = this.history[i]; return { yaw, pitch, roll, rollRel }; }
    }
    return this.aim();
  },
};
