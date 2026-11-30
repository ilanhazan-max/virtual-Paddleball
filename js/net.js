// חיבור ישיר בין שני הטלפונים (WebRTC דרך PeerJS). קוד ה‑QR מכיל את מזהה המשחק.
const PREFIX = 'vmatkot-';
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

// אפשרות לשרת PeerJS עצמאי: ‎?peer=host:port  (ברירת מחדל: השרת הציבורי של PeerJS)
const PEER_PARAM = new URLSearchParams(location.search).get('peer');
export const peerParam = PEER_PARAM;
function peerOptions() {
  if (!PEER_PARAM) return { debug: 1 };
  const [host, port] = PEER_PARAM.split(':');
  const secure = location.protocol === 'https:';
  return { host, port: Number(port) || (secure ? 443 : 80), path: '/', secure, debug: 1 };
}

export function makeCode() {
  let s = '';
  for (let i = 0; i < 6; i++) s += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return s;
}

export function parseCode(text) {
  if (!text) return null;
  try {
    const u = new URL(text);
    const j = u.searchParams.get('join');
    if (j) return j.toLowerCase();
  } catch { /* לא כתובת */ }
  const m = text.trim().toLowerCase().match(/^[a-z0-9]{6}$/);
  return m ? m[0] : null;
}

// הודעות שגיאה ברורות לפי סוג הבעיה
export function describeError(e) {
  const t = e && e.type;
  if (t === 'peer-unavailable') return 'המשחק לא נמצא. ודא שהשחקן הראשי עדיין במסך עם קוד ה‑QR ושהקוד נכון.';
  if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed')
    return 'אין חיבור לשרת ההתחברות. בדוק את חיבור האינטרנט ונסה שוב.';
  if (t === 'browser-incompatible') return 'הדפדפן לא תומך בחיבור ישיר. נסה Chrome או Safari מעודכנים.';
  if (e && e.message === 'timeout') return 'החיבור הישיר בין הטלפונים לא הצליח. נסו ששני הטלפונים יהיו באותה רשת Wi‑Fi, או ששניהם על גלישה סלולרית.';
  return 'החיבור נכשל (' + (t || (e && e.message) || 'שגיאה') + '). נסה שוב.';
}

export class Net {
  constructor() {
    this.peer = null;
    this.conn = null;
    this.connected = false;       // true רק אחרי שהחיבור הישיר נפתח בפועל
    this.onMessage = () => {};
    this.onOpen = () => {};
    this.onClose = () => {};
    this.onStatus = () => {};     // עדכוני שלבים למסך
  }

  host(attempt = 0) {
    return new Promise((resolve, reject) => {
      const code = makeCode();
      const peer = new Peer(PREFIX + code, peerOptions());
      this.peer = peer;
      peer.on('open', () => resolve(code));
      peer.on('connection', (conn) => {
        // רק שותף אחד – אבל ניסיון קודם שלא נפתח (נתקע או נכשל) לא חוסם ניסיון חדש
        if (this.connected) { conn.close(); return; }
        if (this.conn) this._drop(this.conn);
        this.onStatus('השחקן השני מתחבר…');
        this._bind(conn);
      });
      peer.on('error', (e) => {
        if (e.type === 'unavailable-id' && attempt < 3) {
          peer.destroy();
          this.host(attempt + 1).then(resolve, reject);
        } else if (!peer.open) reject(e);
        else console.warn(e);
      });
      // השרת מתווך רק את ההתחברות; אם הקשר אליו נפל (למשל מסך כבוי) – מתחברים שוב
      peer.on('disconnected', () => { try { if (!peer.destroyed) peer.reconnect(); } catch { /* */ } });
    });
  }

  // ניסיון התחברות, עם ניסיון חוזר אוטומטי אם החיבור הישיר לא נפתח בזמן
  async join(code, attempts = 2) {
    let last;
    for (let i = 0; i < attempts; i++) {
      try {
        await this._joinOnce(code, i);
        return;
      } catch (e) {
        last = e;
        this._reset();
        if (e && e.type === 'peer-unavailable' && i === 0) {
          // ייתכן שהשחקן הראשי רק עכשיו התחבר מחדש לשרת – מנסים שוב פעם אחת
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        if (!(e && e.message === 'timeout')) break;
      }
    }
    throw last;
  }

  _joinOnce(code, i) {
    return new Promise((resolve, reject) => {
      this.onStatus(i ? 'מנסה שוב…' : 'מתחבר לשרת ההתחברות…');
      const peer = new Peer(peerOptions());
      this.peer = peer;
      let timer = setTimeout(() => reject(new Error('timeout')), 15000);
      peer.on('error', (e) => { clearTimeout(timer); reject(e); });
      peer.on('open', () => {
        this.onStatus('מחפש את המשחק ' + code + '…');
        const conn = peer.connect(PREFIX + code, { reliable: true });
        clearTimeout(timer);
        timer = setTimeout(() => reject(new Error('timeout')), 15000);
        conn.on('iceStateChanged', (st) => {
          if (st === 'checking') this.onStatus('יוצר חיבור ישיר בין הטלפונים…');
          if (st === 'failed') { clearTimeout(timer); reject(new Error('timeout')); }
        });
        this._bind(conn, () => { clearTimeout(timer); resolve(); });
      });
    });
  }

  _bind(conn, cb) {
    this.conn = conn;
    conn.on('open', () => {
      if (this.conn !== conn) return;
      this.connected = true;
      this.onOpen();
      if (cb) cb();
    });
    conn.on('data', (d) => { if (this.conn === conn) this.onMessage(d); });
    conn.on('close', () => {
      // ניתוק נחשב רק אם החיבור הזה באמת נפתח והוא החיבור הפעיל
      if (this.conn === conn && this.connected) { this.connected = false; this.onClose(); }
      else if (this.conn === conn) this.conn = null;
    });
    conn.on('error', (e) => console.warn('conn', e));
  }

  _drop(conn) {
    if (this.conn === conn) this.conn = null;
    try { conn.close(); } catch { /* */ }
  }

  _reset() {
    try { if (this.conn) this.conn.close(); } catch { /* */ }
    try { if (this.peer) this.peer.destroy(); } catch { /* */ }
    this.conn = null; this.peer = null; this.connected = false;
  }

  send(msg) {
    if (this.conn && this.conn.open) this.conn.send(msg);
  }

  close() {
    this.connected = false;
    this._reset();
  }
}
