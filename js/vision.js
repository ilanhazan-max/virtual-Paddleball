// מצלמה אחורית + זיהוי השחקן השני (TensorFlow.js COCO‑SSD) והערכת מרחק.
const TF_URL = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js';
const COCO_URL = 'https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js';
const LONG_SIDE_FOV = 66;   // שדה ראייה משוער לאורך הצלע הארוכה של מצלמה ראשית בנייד (מעלות)
const PERSON_HEIGHT = 1.7;  // מטר
const PERSON_WIDTH = 0.45;  // רוחב כתפיים משוער, כשרואים רק חלק מהגוף

export const Camera = {
  video: null,
  stream: null,

  async start(video) {
    this.video = video;
    if (this.stream) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return false;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      video.srcObject = this.stream;
      await video.play().catch(() => {});
      return true;
    } catch (e) {
      console.warn('camera', e);
      return false;
    }
  },

  ready() { return !!(this.video && this.video.readyState >= 2 && this.video.videoWidth > 0); },

  focalPx() {
    const v = this.video;
    return Math.max(v.videoWidth, v.videoHeight) / (2 * Math.tan((LONG_SIDE_FOV / 2) * Math.PI / 180));
  },

  // מיפוי מקואורדינטות הווידאו למסך (object-fit: cover)
  coverTransform(sw, sh) {
    const v = this.video;
    const s = Math.max(sw / v.videoWidth, sh / v.videoHeight);
    return { s, ox: (sw - v.videoWidth * s) / 2, oy: (sh - v.videoHeight * s) / 2 };
  },

  // הווידאו ממלא את המסך האמיתי (object-fit: cover). המרה בין נקודה בווידאו לנקודה במסך האמיתי:
  toViewport(x, y) { const { s, ox, oy } = this.coverTransform(innerWidth, innerHeight); return { x: x * s + ox, y: y * s + oy }; },
  toVideo(x, y) { const { s, ox, oy } = this.coverTransform(innerWidth, innerHeight); return { x: (x - ox) / s, y: (y - oy) / s }; },

  // כמה פיקסלי מסך מייצגת מעלה אחת – כדי שהכדור הווירטואלי "יישב" על התמונה האמיתית
  pxPerDeg(sw, sh) {
    if (!this.ready()) return Math.min(sw, sh) / 50;   // בלי מצלמה: לפי הצלע הקצרה (רוחב המסך לאורך)
    const { s } = this.coverTransform(sw, sh);
    return this.focalPx() * s * Math.PI / 180;
  },
};

function iou(a, b) {
  const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const uni = a[2] * a[3] + b[2] * b[3] - inter;
  return uni > 0 ? inter / uni : 0;
}

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('load ' + src));
    document.head.appendChild(s);
  });
}

export const Vision = {
  model: null,
  _loading: null,

  load() {
    if (this.model) return Promise.resolve(this.model);
    if (!this._loading) {
      this._loading = (async () => {
        if (!window.tf) await loadScript(TF_URL);
        if (!window.cocoSsd) await loadScript(COCO_URL);
        this.model = await window.cocoSsd.load({ base: 'lite_mobilenet_v2' });
        return this.model;
      })().catch((e) => { this._loading = null; throw e; });
    }
    return this._loading;
  },

  async detectPeople(video) {
    if (!this.model) return [];
    const preds = await this.model.detect(video, 8, 0.45);
    return preds.filter((p) => p.class === 'person');
  },

  // בחירת השחקן השני מבין כל האנשים בתמונה:
  // עדיפות למי שהנקודה `target` (בקואורדינטות הווידאו – הצלב, או הכיוון הצפוי של השותף) נמצאת עליו,
  // אחר כך למי שקרוב אליה, ו"דביקות" למי שנבחר בפעם הקודמת (prev) – כדי שלא יקפוץ לאדם אחר.
  pickTarget(people, video, target, prev) {
    let best = null, bestCost = Infinity;
    for (const p of people) {
      const [x, y, w, h] = p.bbox;
      let cost = Math.abs(x + w / 2 - target.x) / video.videoWidth;       // מרחק אופקי מהנקודה
      if (target.x >= x && target.x <= x + w) cost -= 0.5;               // הנקודה על האדם
      if (target.y >= y && target.y <= y + h) cost -= 0.1;
      if (prev) cost -= 0.4 * iou(prev, p.bbox);                          // אותו אדם כמו קודם
      cost -= 0.1 * p.score;
      if (cost < bestCost) { bestCost = cost; best = p; }
    }
    return best;
  },

  // ברירת מחדל: מי שעל מרכז התמונה
  async detectPerson(video, target = null, prev = null) {
    const people = await this.detectPeople(video);
    if (!people.length) return null;
    return this.pickTarget(people, video, target || { x: video.videoWidth / 2, y: video.videoHeight / 2 }, prev);
  },

  // מרחק ≈ גובה אמיתי × מוקד / גובה בפיקסלים
  estimateDistance(bbox, video) {
    const f = Camera.focalPx();
    const [, y, w, h] = bbox;
    const vh = video.videoHeight, m = vh * 0.02;
    const fullBody = y > m && y + h < vh - m;
    return fullBody ? (PERSON_HEIGHT * f) / h : (PERSON_WIDTH * f) / w;
  },
};
