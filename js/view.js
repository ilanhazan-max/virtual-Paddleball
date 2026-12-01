// תצוגה לאורך גם כשהמכשיר מסתובב.
// 1) באנדרואיד: מסך מלא + נעילה לאורך (Screen Orientation API).
// 2) כשאי אפשר לנעול (אייפון, או כשהנעילה נכשלה): אם המסך הסתובב, מסובבים בחזרה את שכבת
//    הממשק (#ui) כך שהיא נשארת קבועה ביחס לטלפון. הווידאו מהמצלמה לא מסובב – הדפדפן כבר
//    מציג אותו נכון ביחס לעולם, וזה מה שצריך כדי שהכדור הווירטואלי יישב על התמונה.
export const View = {
  angle: 0,         // 0 / 90 / 180 / 270 – כמה המסך מסובב ביחס לטלפון
  ui: null,

  init(ui) {
    this.ui = ui;
    const apply = () => this.apply();
    window.addEventListener('resize', apply);
    window.addEventListener('orientationchange', apply);
    if (screen.orientation) screen.orientation.addEventListener('change', apply);
    this.apply();
  },

  current() {
    let a = screen.orientation && typeof screen.orientation.angle === 'number'
      ? screen.orientation.angle : (typeof window.orientation === 'number' ? window.orientation : 0);
    a = ((Math.round(a / 90) * 90) % 360 + 360) % 360;
    return a;
  },

  rotated() { return this.angle === 90 || this.angle === 270; },

  // מידות שכבת הממשק (תמיד לאורך)
  w() { return this.rotated() ? innerHeight : innerWidth; },
  h() { return this.rotated() ? innerWidth : innerHeight; },

  apply() {
    this.angle = this.current();
    const s = this.ui && this.ui.style;
    if (!s) return;
    const W = innerWidth, H = innerHeight;
    if (this.angle === 90) {
      Object.assign(s, { width: H + 'px', height: W + 'px', transformOrigin: '0 0', transform: `translateY(${H}px) rotate(-90deg)` });
    } else if (this.angle === 270) {
      Object.assign(s, { width: H + 'px', height: W + 'px', transformOrigin: '0 0', transform: `translateX(${W}px) rotate(90deg)` });
    } else if (this.angle === 180) {
      Object.assign(s, { width: W + 'px', height: H + 'px', transformOrigin: '50% 50%', transform: 'rotate(180deg)' });
    } else {
      Object.assign(s, { width: '', height: '', transformOrigin: '', transform: '' });
    }
  },

  // נקודה במסך האמיתי (למשל מתמונת המצלמה) -> נקודה בשכבת הממשק
  fromViewport(x, y) {
    const W = innerWidth, H = innerHeight;
    if (this.angle === 90) return { x: H - y, y: x };
    if (this.angle === 270) return { x: y, y: W - x };
    if (this.angle === 180) return { x: W - x, y: H - y };
    return { x, y };
  },

  // ההפך: נקודה בשכבת הממשק -> נקודה במסך האמיתי
  toViewport(x, y) {
    const W = innerWidth, H = innerHeight;
    if (this.angle === 90) return { x: y, y: H - x };
    if (this.angle === 270) return { x: W - y, y: x };
    if (this.angle === 180) return { x: W - x, y: H - y };
    return { x, y };
  },

  // מסך מלא ונעילה לאורך – חייב לקרות בתוך לחיצה של המשתמש
  async lock() {
    try {
      const el = document.documentElement;
      if (!document.fullscreenElement && el.requestFullscreen) await el.requestFullscreen({ navigationUI: 'hide' });
    } catch { /* לא נתמך (למשל אייפון) */ }
    try { if (screen.orientation && screen.orientation.lock) await screen.orientation.lock('portrait'); } catch { /* */ }
    this.apply();
  },
};
