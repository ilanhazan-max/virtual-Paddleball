// בדיקת כיוון החיישן בעזרת המצלמה.
// כשמסובבים את הטלפון ימינה, התמונה במצלמה זזה שמאלה – זו פיזיקה ולא תלוי בטלפון.
// משווים את התזוזה האופקית של התמונה בין שני פריימים עוקבים לשינוי שהחיישן מדווח באותו זמן.
// אם בכמה מדידות ברצף הם "לא מסכימים" – סימן החיישן הפוך בטלפון הזה, והופכים אותו.
const W = 96;          // רוחב התמונה המוקטנת
const MAX_SHIFT = 12;  // התזוזה המקסימלית שנבדקת (פיקסלים בתמונה המוקטנת)
const NEED = 6;        // כמה מדידות טובות צריך כדי להחליט
const AGREE = 0.8;     // איזה חלק מהן צריך להסכים

export const FlowCheck = {
  canvas: null, ctx: null, prev: null, prevYaw: 0, votes: [], result: null,

  reset() { this.prev = null; this.votes = []; this.result = null; },

  // source: וידאו או קנבס; yaw: הכיוון שהחיישן מדווח (מעלות); pxPerDeg: פיקסלים למעלה בתמונת המקור
  // מחזיר null עד שיש החלטה, אחר כך 'ok' (החיישן תקין) או 'inverted' (הפוך)
  step(source, yaw, pxPerDeg) {
    const sw = source.videoWidth || source.width, sh = source.videoHeight || source.height;
    if (!sw || !sh) return this.result;
    const h = Math.max(8, Math.round(W * sh / sw));
    if (!this.canvas) { this.canvas = document.createElement('canvas'); this.ctx = this.canvas.getContext('2d', { willReadFrequently: true }); }
    if (this.canvas.width !== W || this.canvas.height !== h) { this.canvas.width = W; this.canvas.height = h; this.prev = null; }
    this.ctx.drawImage(source, 0, 0, W, h);
    const px = this.ctx.getImageData(0, 0, W, h).data;
    const gray = new Float32Array(W * h);
    for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = px[j] * 0.3 + px[j + 1] * 0.59 + px[j + 2] * 0.11;

    if (this.prev && this.result === null) {
      const dyaw = ((yaw - this.prevYaw + 540) % 360) - 180;
      if (Math.abs(dyaw) > 1.5 && Math.abs(dyaw) < 12) {           // סיבוב ברור אבל לא חד מדי
        const s = bestShift(this.prev, gray, W, h);
        const shiftDeg = s / (pxPerDeg * W / sw);
        if (Math.abs(shiftDeg) > 0.7) {
          // חיישן תקין: סיבוב ימינה (dyaw חיובי) מזיז את התמונה שמאלה (shift שלילי)
          this.votes.push(Math.sign(shiftDeg) === Math.sign(dyaw) ? 'inverted' : 'ok');
          if (this.votes.length >= NEED) {
            const inv = this.votes.filter((v) => v === 'inverted').length / this.votes.length;
            if (inv >= AGREE) this.result = 'inverted';
            else if (inv <= 1 - AGREE) this.result = 'ok';
            else this.votes.shift();                                 // לא חד־משמעי – ממשיכים למדוד
          }
        }
      }
    }
    this.prev = gray;
    this.prevYaw = yaw;
    return this.result;
  },
};

// התזוזה האופקית (בפיקסלים) שבה הפריים הנוכחי b הכי דומה לקודם a: a[x] ≈ b[x + s]
export function bestShift(a, b, w, h) {
  let best = 0, bestErr = Infinity;
  for (let s = -MAX_SHIFT; s <= MAX_SHIFT; s++) {
    let err = 0, n = 0;
    for (let y = 1; y < h; y += 2) {
      const row = y * w;
      for (let x = MAX_SHIFT; x < w - MAX_SHIFT; x++) { err += Math.abs(a[row + x] - b[row + x + s]); n++; }
    }
    err /= n;
    if (err < bestErr) { bestErr = err; best = s; }
  }
  return best;
}
