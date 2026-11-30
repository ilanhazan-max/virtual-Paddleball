import { t } from './i18n.js?v=dev';

// חיבור ישיר בין שני הטלפונים (WebRTC דרך PeerJS). קוד ה‑QR מכיל את מזהה המשחק.
const PREFIX = 'vmatkot-';
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

// אפשרות לשרת PeerJS עצמאי: ‎?peer=host:port  (ברירת מחדל: השרת הציבורי של PeerJS)
const PEER_PARAM = new URLSearchParams(location.search).get('peer');
export const peerParam = PEER_PARAM;
// שרתי STUN (גילוי הכתובת החיצונית) ושרת הממסר (TURN) של PeerJS, למקרה שאין דרך ישירה
const ICE = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun2.l.google.com:19302'] },
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' },
  ],
  sdpSemantics: 'unified-plan',
};

function peerOptions() {
  if (!PEER_PARAM) return { debug: 1, config: ICE };
  const [host, port] = PEER_PARAM.split(':');
  const secure = location.protocol === 'https:';
  return { host, port: Number(port) || (secure ? 443 : 80), path: '/', secure, debug: 1, config: ICE };
}

// סיכום טכני של מצב החיבור, לאבחון: מצב ICE וסוגי הנתיבים שנמצאו
// (host = רשת מקומית, srflx = דרך האינטרנט, relay = דרך שרת ממסר)
export async function iceSummary(conn) {
  const pc = conn && conn.peerConnection;
  if (!pc) return 'no-pc';
  const local = new Set(), remote = new Set();
  let pair = '';
  try {
    const stats = await pc.getStats();
    stats.forEach((r) => {
      if (r.type === 'local-candidate') local.add(r.candidateType);
      if (r.type === 'remote-candidate') remote.add(r.candidateType);
      if (r.type === 'candidate-pair' && (r.nominated || r.selected)) pair = r.state;
    });
  } catch { /* */ }
  return `ice=${pc.iceConnectionState} gather=${pc.iceGatheringState} local=${[...local].join('+') || '-'} remote=${[...remote].join('+') || '-'}${pair ? ' pair=' + pair : ''}`;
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
  const type = e && e.type;
  if (type === 'peer-unavailable') return t('e.notFound');
  if (type === 'network' || type === 'server-error' || type === 'socket-error' || type === 'socket-closed') return t('e.server');
  if (type === 'browser-incompatible') return t('e.browser');
  if (e && e.message === 'timeout') return t('e.timeout');
  return t('e.generic', { code: type || (e && e.message) || '?' });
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
        this.onStatus(t('s.partnerConnecting'));
        this._bind(conn);
        conn.on('iceStateChanged', async (st) => {
          if (st === 'failed' && this.conn === conn && !this.connected) {
            this.onStatus(t('s.hostLinkFailed'), await iceSummary(conn));
          }
        });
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
      let stage = 'server', conn = null, done = false;
      // כישלון: מצרפים לשגיאה את השלב ואת מצב החיבור, כדי שיופיעו במסך השגיאה
      const fail = async (e) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        e.diag = `try=${i + 1} stage=${stage} err=${e.type || e.message}` + (conn ? ' ' + await iceSummary(conn) : '');
        reject(e);
      };
      this.onStatus(t(i ? 's.retrying' : 's.server'));
      const peer = new Peer(peerOptions());
      this.peer = peer;
      let timer = setTimeout(() => fail(new Error('timeout')), 15000);
      peer.on('error', (e) => fail(e));
      peer.on('open', () => {
        stage = 'find';
        this.onStatus(t('s.finding', { code }));
        conn = peer.connect(PREFIX + code, { reliable: true });
        clearTimeout(timer);
        timer = setTimeout(() => fail(new Error('timeout')), 15000);
        conn.on('iceStateChanged', (st) => {
          if (st === 'checking') { stage = 'direct'; this.onStatus(t('s.direct')); }
          if (st === 'failed') fail(new Error('timeout'));
        });
        this._bind(conn, () => { if (done) return; done = true; clearTimeout(timer); resolve(); });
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
