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
  if (e && e.relayFailed) return t('e.relayFailed');
  if (e && e.message === 'timeout') return t('e.timeout');
  return t('e.generic', { code: type || (e && e.message) || '?' });
}

// ---- חיבור דרך השרת (גיבוי) ----
// כשהרשת חוסמת חיבור ישיר בין הטלפונים (נפוץ ברשתות ביתיות/אורחים), מעבירים את הודעות המשחק
// דרך שרת ההתחברות של PeerJS, שכבר מחובר לשני הטלפונים. השרת מעביר הודעות מסוג CANDIDATE לכל
// מזהה – מסמנים את ההודעות שלנו ב‑connectionId מיוחד ומאזינים להן ישירות על החיבור לשרת.
const RELAY_ID = 'vmrelay';
const RELAY_AFTER = 6000;      // אחרי כמה זמן מתחילים (במקביל) גם חיבור דרך השרת
const JOIN_TIMEOUT = 30000;    // סך כל הזמן לניסיון התחברות
const PING_MS = 3000;          // "אות חיים" בחיבור דרך השרת
const LOST_MS = 15000;         // בלי אות חיים זמן כזה – החיבור נחשב מנותק

export class Net {
  constructor() {
    this.peer = null;
    this.conn = null;             // חיבור ישיר (DataConnection)
    this.relay = null;            // מזהה השותף כשמחוברים דרך השרת
    this.connected = false;       // true רק אחרי שחיבור (ישיר או דרך השרת) נפתח בפועל
    this.via = null;              // 'direct' | 'relay'
    this.onMessage = () => {};
    this.onOpen = () => {};
    this.onClose = () => {};
    this.onStatus = () => {};     // עדכוני שלבים למסך
    this._relayWait = null;
  }

  host(attempt = 0) {
    return new Promise((resolve, reject) => {
      const code = makeCode();
      const peer = new Peer(PREFIX + code, peerOptions());
      this.peer = peer;
      this._listenRelay(peer);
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
      // השרת מתווך את ההתחברות (ובגיבוי – גם את המשחק); אם הקשר אליו נפל, מתחברים שוב
      peer.on('disconnected', () => { try { if (!peer.destroyed) peer.reconnect(); } catch { /* */ } });
    });
  }

  // התחברות: חיבור ישיר, ובמקביל (אחרי כמה שניות) גם חיבור דרך השרת – מה שנפתח קודם מנצח.
  // ברשתות מסוימות החיבור הישיר לוקח זמן רב (ואז לא מוותרים עליו מוקדם מדי);
  // ברשתות אחרות הוא חסום לגמרי (ואז החיבור דרך השרת מציל את המצב).
  async join(code) {
    for (let i = 0; i < 2; i++) {
      try {
        await this._joinOnce(code, i);
        return;
      } catch (e) {
        this._reset();
        if (e && e.type === 'peer-unavailable' && i === 0) {
          // ייתכן שהשחקן הראשי רק עכשיו התחבר מחדש לשרת – מנסים שוב פעם אחת
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        throw e;
      }
    }
  }

  _joinOnce(code, i) {
    return new Promise((resolve, reject) => {
      let stage = 'server', conn = null, settled = false, relayTried = false, helloTimer = null;
      const dst = PREFIX + code;
      const finish = () => { clearTimeout(timer); clearTimeout(relayTimer); clearInterval(helloTimer); this._relayWait = null; };
      // כישלון: מצרפים לשגיאה את השלב ואת מצב החיבור, כדי שיופיעו במסך השגיאה
      const fail = async (e) => {
        if (settled) return;
        settled = true;
        finish();
        if (relayTried && e.message === 'timeout') e.relayFailed = true;
        e.diag = `try=${i + 1} stage=${stage} err=${e.type || e.message}` + (conn ? ' ' + await iceSummary(conn) : '') +
          (relayTried ? ' relay=no-answer' : '');
        reject(e);
      };
      const win = (via) => {
        if (settled) return;
        settled = true;
        finish();
        if (via === 'relay' && this.conn) this._drop(this.conn);   // החיבור הישיר כבר לא נחוץ
        resolve();
      };
      // חיבור דרך השרת: שולחים "שלום" לשחקן הראשי כל 2 שניות עד שהוא עונה
      const startRelay = () => {
        if (relayTried || settled) return;
        relayTried = true;
        this.onStatus(t('s.relay'));
        this._relayWait = {
          resolve: (src) => { this._startRelay(src); if (!this._opened) { this._opened = true; this.onOpen(); } win('relay'); },
          reject: () => {},           // השחקן הראשי כבר מחובר ישירות – ממשיכים לחכות לחיבור הישיר
        };
        this._relaySend(dst, { t: '__hello' });
        helloTimer = setInterval(() => this._relaySend(dst, { t: '__hello' }), 2000);
      };

      this.onStatus(t(i ? 's.retrying' : 's.server'));
      const peer = new Peer(peerOptions());
      this.peer = peer;
      this._listenRelay(peer);
      let relayTimer = null;
      let timer = setTimeout(() => fail(new Error('timeout')), 15000);
      peer.on('error', (e) => { if (e.type === 'peer-unavailable' || !peer.open) fail(e); else console.warn(e); });
      peer.on('open', () => {
        stage = 'find';
        this.onStatus(t('s.finding', { code }));
        conn = peer.connect(dst, { reliable: true });
        clearTimeout(timer);
        timer = setTimeout(() => fail(new Error('timeout')), JOIN_TIMEOUT);
        relayTimer = setTimeout(startRelay, RELAY_AFTER);
        conn.on('iceStateChanged', (st) => {
          if (st === 'checking') { stage = 'direct'; if (!relayTried) this.onStatus(t('s.direct')); }
          if (st === 'failed') startRelay();            // החיבור הישיר נכשל – לא מחכים, עוברים לשרת
        });
        this._bind(conn, () => win('direct'));
      });
    });
  }

  // ---- חיבור דרך השרת ----
  _relaySend(dst, m) {
    try { this.peer.socket.send({ type: 'CANDIDATE', dst, payload: { connectionId: RELAY_ID, vm: m } }); } catch { /* */ }
  }

  _listenRelay(peer) {
    peer.socket.on('message', (d) => {
      if (!d || d.type !== 'CANDIDATE' || !d.payload || d.payload.connectionId !== RELAY_ID) return;
      // PeerJS שומר הודעות שהוא לא מזהה; מנקים כדי שלא יצטברו
      try { peer._lostMessages && peer._lostMessages.delete(RELAY_ID); } catch { /* */ }
      this._onRelay(d.src, d.payload.vm);
    });
  }

  _onRelay(src, m) {
    if (!m || !m.t) return;
    if (m.t === '__hello') {                      // אצל השחקן הראשי: השותף מבקש חיבור דרך השרת
      if (this.relay === src) { this._relaySend(src, { t: '__ok' }); return; }       // "שלום" חוזר
      if (this.connected) {
        // כבר מחוברים ישירות – לאותו שותף זה רק "שלום" מאוחר; לאחר – המשחק תפוס
        this._relaySend(src, { t: this.conn && this.conn.peer === src ? '__direct' : '__busy' });
        return;
      }
      if (this.conn) this._drop(this.conn);       // ניסיון החיבור הישיר שעוד לא נפתח
      this._startRelay(src);
      this._relaySend(src, { t: '__ok' });
      if (!this._opened) { this._opened = true; this.onOpen(); }
      return;
    }
    if (m.t === '__ok') {
      if (this._relayWait) { this._relayWait.resolve(src); return; }
      // החיבור הישיר נפתח אצלי, אבל השחקן הראשי כבר עבר לשרת – עוברים גם אני (בלי ניתוק)
      if (!this.relay && this.connected) { const c = this.conn; this.relay = src; this._startRelay(src); if (c) this._drop(c); }
      return;
    }
    if (m.t === '__busy' || m.t === '__direct') { if (this._relayWait) this._relayWait.reject(new Error(m.t)); return; }
    if (src !== this.relay) return;
    this._seen = performance.now();
    if (m.t === '__ping') return;
    if (m.t === '__bye') { this._lostRelay(); return; }
    this.onMessage(m);
  }

  _startRelay(src) {
    this.relay = src;
    this.connected = true;
    this.via = 'relay';
    this._seen = performance.now();
    clearInterval(this._ping);
    this._ping = setInterval(() => {
      this._relaySend(this.relay, { t: '__ping' });
      if (performance.now() - this._seen > LOST_MS) this._lostRelay();
    }, PING_MS);
  }

  _lostRelay() {
    if (!this.relay) return;
    clearInterval(this._ping);
    this.relay = null; this._opened = false;
    if (this.connected) { this.connected = false; this.onClose(); }
  }

  // ---- חיבור ישיר ----
  _bind(conn, cb) {
    this.conn = conn;
    conn.on('open', () => {
      if (this.conn !== conn || this.relay) return;
      this.connected = true;
      this.via = 'direct';
      this._opened = true;
      this.onOpen();
      if (cb) cb();
    });
    conn.on('data', (d) => { if (this.conn === conn) this.onMessage(d); });
    conn.on('close', () => {
      // ניתוק נחשב רק אם החיבור הזה באמת נפתח והוא החיבור הפעיל.
      // נותנים 3 שניות חסד: ייתכן שהשחקן הראשי בדיוק עבר לחיבור דרך השרת.
      if (this.conn !== conn) return;
      if (!this.connected) { this.conn = null; return; }
      setTimeout(() => {
        if (this.conn === conn && this.connected && !this.relay) { this.connected = false; this._opened = false; this.onClose(); }
      }, 3000);
    });
    conn.on('error', (e) => console.warn('conn', e));
  }

  _drop(conn) {
    if (this.conn === conn) this.conn = null;
    try { conn.close(); } catch { /* */ }
  }

  _reset() {
    clearInterval(this._ping);
    try { if (this.relay) this._relaySend(this.relay, { t: '__bye' }); } catch { /* */ }
    try { if (this.conn) this.conn.close(); } catch { /* */ }
    try { if (this.peer) this.peer.destroy(); } catch { /* */ }
    this.conn = null; this.peer = null; this.connected = false; this.relay = null; this._opened = false; this.via = null;
  }

  send(msg) {
    if (this.relay) this._relaySend(this.relay, msg);
    else if (this.conn && this.conn.open) this.conn.send(msg);
  }

  close() {
    this.connected = false;
    this._reset();
  }
}
