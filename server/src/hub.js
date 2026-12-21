/* Поиск соперника, комнаты по коду, матчи в реальном времени, профили и таблица лидеров.
   Личность игрока: случайные id и ключ, которые телефон создаёт сам; сервер хранит только хэш ключа. */
const ROOM_LIFE = 30 * 60000;
const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const COUNTDOWN = 3500;   // мс до старта
const MIN_RUN = 12000;    // быстрее долететь до портала нельзя
const AWAY = 20000;       // сколько ждём отключившегося
const MAX_MATCH = 15 * 60000;

/* Админ: игрок с этим ником (ник уникален и защищён ключом телефона). Меняется здесь. */
const ADMIN_NICK = 'Абобус228';
const EVENTS = ['green', 'jackpot', 'egg', 'calves', 'coins', 'shop'];
const FX = ['text', 'cow', 'shake', 'disco', 'cows', 'confetti', 'fire'];
const CORS = {'access-control-allow-origin': '*', 'content-type': 'application/json', 'cache-control': 'no-store'};

const hex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const cleanName = s => String(s || '').replace(/[\u0000-\u001f<>&"'`​-‏‪-‮]/g, '').trim().slice(0, 16) || 'Корова';
/* одинаковые на вид буквы считаются одной, чтобы чужой ник нельзя было подделать */
const LOOK = {'а':'a','в':'b','е':'e','ё':'e','к':'k','м':'m','н':'h','о':'o','р':'p','с':'c','т':'t','у':'y','х':'x','і':'i'};
const nickKey = s => [...String(s).toLowerCase()].map(c => LOOK[c] || c).join('').replace(/0/g, 'o');
const NICK_RE = /^[A-Za-zА-Яа-яЁёІіЎў0-9_.]{3,16}$/;
const cleanSkin = s => /^[a-z]{1,16}$/.test(s) ? s : 'classic';
const num = (v, max) => Math.max(0, Math.min(max, Math.floor(+v) || 0));

export class Hub {
  constructor(ctx) {
    this.storage = ctx.storage;
    this.players = new Map();  // id -> профиль
    this.socks = new Map();    // id -> сокет
    this.matches = new Map();  // id игрока -> матч
    this.rooms = new Map();    // код -> {host, until}
    this.queue = null;         // id ожидающего соперника
    this.subs = new Set();     // кто смотрит топ
    this.pushT = null;
    this.ev = new Map();       // id события -> до какого времени (мс)
    this.gift = null;          // {id, amount, until}
    this.fxs = [];             // разовые эффекты от админа {id, kind, text, until}
    this.nicks = new Map();    // ключ занятого ника -> id
    ctx.blockConcurrencyWhile(async () => {
      const saved = await this.storage.get('ev');
      if (saved) { this.ev = new Map(saved.ev || []); this.gift = saved.gift || null; }
      for (const [k, v] of await this.storage.list({prefix: 'p:'})) {
        this.players.set(k.slice(2), v);
        if (v.reg) this.nicks.set(nickKey(v.name), k.slice(2));
      }
    });
  }

  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/') return new Response('{"app":"cow-rake","ready":true}', {headers: {'content-type': 'application/json'}});
    if (url.pathname === '/ev') return new Response(JSON.stringify(this.evMsg()), {headers: CORS});
    if (url.pathname !== '/ws' || req.headers.get('upgrade') !== 'websocket') return new Response('not found', {status: 404});
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    this.connect(server, String(req.headers.get('cf-ipcountry') || ''));
    return new Response(null, {status: 101, webSocket: client});
  }

  isAdmin(id) { const p = this.players.get(id); return !!(p && p.reg && nickKey(p.name) === nickKey(ADMIN_NICK)); }
  evMsg() {
    const now = Date.now(), ev = [];
    for (const [id, until] of this.ev) if (until > now) ev.push({id, left: Math.ceil((until - now) / 1000)});
    const g = this.gift && this.gift.until > now ? {id: this.gift.id, amount: this.gift.amount, left: Math.ceil((this.gift.until - now) / 1000)} : null;
    this.fxs = this.fxs.filter(f => f.until > now);
    return {t: 'ev', ev, gift: g, fx: this.fxs.map(f => ({id: f.id, kind: f.kind, text: f.text, left: Math.ceil((f.until - now) / 1000)}))};
  }
  evSave() { this.storage.put('ev', {ev: [...this.ev], gift: this.gift}); }
  admin(id, msg) {
    if (!this.isAdmin(id)) return;
    const now = Date.now(), name = String(msg.ev || '');
    if (msg.op === 'on' && EVENTS.includes(name)) this.ev.set(name, now + Math.max(1, Math.min(1440, +msg.min || 1)) * 60000);
    else if (msg.op === 'off') this.ev.delete(name);
    else if (msg.op === 'alloff') { this.ev.clear(); this.gift = null; this.fxs = []; }
    else if (msg.op === 'fx' && FX.includes(String(msg.kind))) {
      const text = String(msg.text || '').replace(/[<>]/g, '').slice(0, 80);
      this.fxs.push({id: now, kind: String(msg.kind), text, until: now + 60000});
      this.fxs = this.fxs.slice(-6);
    }
    else if (msg.op === 'gift') this.gift = {id: String(now), amount: Math.max(1, Math.min(1e9, Math.floor(+msg.amount) || 0)), until: now + 10 * 60000};
    else return;
    this.evSave();
    this.to(id, this.evMsg());
  }

  connect(ws, cc) {
    let id = null, count = 0, from = Date.now(), chain = Promise.resolve();
    const handle = async data => {
      if (typeof data !== 'string' || data.length > 9000) return ws.close(1009, 'big');
      if (Date.now() - from > 10000) { from = Date.now(); count = 0; }
      if (++count > 150) return ws.close(1008, 'flood');
      const m = JSON.parse(data);
      if (m.t !== 'photo' && data.length > 1500) return ws.close(1009, 'big');
      if (!id) {
        if (m.t !== 'auth') return;
        id = await this.auth(m);
        if (!id) { this.send(ws, {t: 'denied'}); return ws.close(1008, 'auth'); }
        const old = this.socks.get(id);
        this.socks.set(id, ws);
        if (old && old !== ws) { this.send(old, {t: 'replaced'}); try { old.close(4000, 'replaced'); } catch (e) {} }
        return this.hello(id, cc);
      }
      if (this.socks.get(id) === ws) this.message(id, m);
    };
    ws.addEventListener('message', e => { chain = chain.then(() => handle(e.data)).catch(() => {}); });
    const gone = () => { if (id && this.socks.get(id) === ws) { this.subs.delete(id); this.socks.delete(id); this.disconnected(id); } };
    ws.addEventListener('close', gone);
    ws.addEventListener('error', gone);
  }

  async auth(m) {
    const id = String(m.id || ''), key = String(m.key || '');
    if (!/^[a-z0-9]{12,32}$/.test(id) || !/^[a-z0-9]{20,64}$/.test(key)) return null;
    const hash = await sha(key);
    let p = this.players.get(id);
    if (p && p.hash !== hash) return null;
    if (!p) p = {hash, wins: 0, losses: 0, points: 1000, time: 0};
    if (!p.reg) {
      const name = cleanName(m.name);
      p.name = this.nicks.has(nickKey(name)) ? 'Корова' : name;
    }
    p.skin = cleanSkin(m.skin);
    const s = m.stats || {};
    if (/^[A-Z]{2}$/.test(String(s.country || ''))) p.country = s.country;
    p.world = num(s.world, 10); p.far = num(s.far, 10000000); p.level = num(s.level, 9999);
    this.players.set(id, p);
    await this.storage.put('p:' + id, p);
    return id;
  }

  send(ws, msg) { try { ws.send(JSON.stringify(msg)); } catch (e) {} }
  to(id, msg) { const ws = this.socks.get(id); if (ws) this.send(ws, msg); }

  ranked() { return [...this.players].sort((a, b) => b[1].wins - a[1].wins || a[1].losses - b[1].losses || b[1].points - a[1].points); }
  topMsg(id) {
    const all = this.ranked(), played = all.filter(x => x[1].wins + x[1].losses > 0);
    return {t: 'top', total: played.length, list: played.slice(0, 50).map((x, i) => this.card(x[0], i + 1)), me: this.card(id)};
  }
  pushTop() {
    if (this.pushT) return;
    this.pushT = setTimeout(() => {
      this.pushT = null;
      for (const id of this.subs) { if (this.socks.has(id) && this.players.has(id)) this.to(id, this.topMsg(id)); else this.subs.delete(id); }
    }, 300);
  }
  card(id, rank) {
    const p = this.players.get(id);
    return {id, reg: !!p.reg, name: p.name, skin: p.skin, wins: p.wins, losses: p.losses, points: p.points,
      time: p.time, pv: p.pv || 0, country: p.country || '', world: p.world, far: p.far, level: p.level, rank: rank || this.ranked().findIndex(x => x[0] === id) + 1};
  }

  async register(id, raw) {
    const p = this.players.get(id), name = String(raw || '');
    const no = m => this.to(id, {t: 'reg', ok: false, m});
    if (p.reg) return this.to(id, {t: 'reg', ok: true, me: this.card(id), admin: this.isAdmin(id)});
    if (!NICK_RE.test(name)) return no('От 3 до 16 символов: буквы, цифры, _ и точка.');
    const key = nickKey(name);
    if (this.nicks.has(key) || /^(bot|бот)/i.test(name)) return no('Этот ник уже занят.');
    this.nicks.set(key, id);
    p.name = name;
    p.reg = true;
    await this.storage.put('p:' + id, p);
    this.pushTop();
    this.to(id, {t: 'reg', ok: true, me: this.card(id), admin: this.isAdmin(id)});
  }

  async rename(id, raw) {
    const p = this.players.get(id), name = String(raw || '');
    const no = m => this.to(id, {t: 'reg', ok: false, m});
    if (!p || !p.reg) return no('Сначала займи ник.');
    if (!NICK_RE.test(name)) return no('От 3 до 16 символов: буквы, цифры, _ и точка.');
    const key = nickKey(name), owner = this.nicks.get(key);
    if ((owner && owner !== id) || /^(bot|бот)/i.test(name)) return no('Этот ник уже занят.');
    this.nicks.delete(nickKey(p.name));
    this.nicks.set(key, id);
    p.name = name;
    await this.storage.put('p:' + id, p);
    this.pushTop();
    this.to(id, {t: 'reg', ok: true, me: this.card(id), admin: this.isAdmin(id)});
  }

  hello(id, cc) {
    this.to(id, {t: 'hello', me: this.card(id), online: this.socks.size, cc, admin: this.isAdmin(id)});
    this.to(id, this.evMsg());
    const m = this.matches.get(id);
    if (m && !m.over) {
      clearTimeout(m.away.get(id));
      m.away.delete(id);
      this.to(m.other(id), {t: 'back'});
      return this.to(id, this.startMsg(m, id, true));
    }
    this.to(id, this.waiting(id) || {t: 'idle'});
  }

  room(code) {
    const r = this.rooms.get(code);
    if (r && r.until < Date.now()) { this.rooms.delete(code); return; }
    return r;
  }
  roomOf(id) { for (const [code, r] of this.rooms) if (r.host === id && this.room(code)) return code; }
  waiting(id) {
    if (this.queue === id) return {t: 'waiting', kind: 'queue'};
    const code = this.roomOf(id);
    return code ? {t: 'waiting', kind: 'room', code} : null;
  }
  unwait(id) {
    if (this.queue === id) this.queue = null;
    const code = this.roomOf(id);
    if (code) this.rooms.delete(code);
  }

  startMsg(m, id, resumed) {
    return {t: 'start', mid: m.id, seed: m.seed, host: m.ids[0] === id, wait: Math.max(0, m.at - Date.now()),
      elapsed: Math.max(0, Date.now() - m.at), resumed: !!resumed, opp: this.card(m.other(id))};
  }

  start(a, b) {
    for (const id of [a, b]) { this.unwait(id); this.leave(id); }
    const m = {id: crypto.randomUUID(), ids: [a, b], seed: crypto.getRandomValues(new Uint32Array(1))[0],
      at: Date.now() + COUNTDOWN, over: false, away: new Map(), rematch: new Set(),
      other: id => (id === a ? b : a)};
    m.limit = setTimeout(() => this.finish(m, null, 'timeout'), MAX_MATCH);
    for (const id of m.ids) this.matches.set(id, m);
    for (const id of m.ids) this.to(id, this.startMsg(m, id));
  }

  /* победитель = id, или null если никто */
  finish(m, winner, reason) {
    if (m.over) return;
    m.over = true;
    clearTimeout(m.limit);
    for (const t of m.away.values()) clearTimeout(t);
    const time = Math.max(0, Date.now() - m.at) / 1000;
    if (winner) {
      const w = this.players.get(winner), l = this.players.get(m.other(winner));
      const gain = Math.max(8, Math.min(45, Math.round(25 + (l.points - w.points) / 20)));
      w.wins++; w.points += gain;
      l.losses++; l.points = Math.max(0, l.points - Math.round(gain * .7));
      if (reason === 'portal') w.time = w.time ? Math.min(w.time, time) : time;
      for (const id of m.ids) this.storage.put('p:' + id, this.players.get(id));
      this.pushTop();
    }
    for (const id of m.ids) {
      if (this.matches.get(id) !== m) continue;
      this.to(id, {t: 'over', mid: m.id, win: winner === id, draw: !winner, reason, time, me: this.card(id), opp: this.card(m.other(id))});
    }
  }

  /* выйти из матча: незаконченный считается проигранным */
  leave(id) {
    const m = this.matches.get(id);
    if (!m) return;
    if (!m.over) this.finish(m, m.other(id), 'left');
    this.matches.delete(id);
    if (this.matches.get(m.other(id)) === m) this.to(m.other(id), {t: 'gone'});
  }

  disconnected(id) {
    this.unwait(id);
    const m = this.matches.get(id);
    if (!m) return;
    if (m.over) return this.leave(id);
    this.to(m.other(id), {t: 'away', seconds: AWAY / 1000});
    m.away.set(id, setTimeout(() => this.finish(m, this.socks.has(m.other(id)) ? m.other(id) : null, 'left'), AWAY));
  }

  message(id, msg) {
    const m = this.matches.get(id), live = m && !m.over;
    if (msg.skin) this.players.get(id).skin = cleanSkin(msg.skin);
    switch (msg.t) {
      case 'reg': return this.register(id, msg.name);
      case 'ren': return this.rename(id, msg.name);
      case 'ping': return this.to(id, {t: 'pong', online: this.socks.size});
      case 'find': {
        if (live) return this.to(id, this.startMsg(m, id, true));
        this.leave(id); this.unwait(id);
        const other = this.queue;
        if (other && other !== id && this.socks.has(other)) return this.start(other, id);
        this.queue = id;
        return this.to(id, this.waiting(id));
      }
      case 'create': {
        if (live) return this.to(id, this.startMsg(m, id, true));
        this.leave(id); this.unwait(id);
        let code;
        do code = Array.from(crypto.getRandomValues(new Uint8Array(5)), b => ABC[b % 32]).join(''); while (this.rooms.has(code));
        this.rooms.set(code, {host: id, until: Date.now() + ROOM_LIFE});
        return this.to(id, this.waiting(id));
      }
      case 'join': {
        if (live) return this.to(id, this.startMsg(m, id, true));
        const code = String(msg.code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), r = this.room(code);
        if (!r) return this.to(id, {t: 'err', m: 'Комната не найдена. Проверь код.'});
        if (r.host === id) return this.to(id, {t: 'err', m: 'Это твоя комната, отправь код другу.'});
        if (!this.socks.has(r.host)) return this.to(id, {t: 'err', m: 'Друг сейчас не в сети.'});
        return this.start(r.host, id);
      }
      case 'cancel': this.unwait(id); return this.to(id, {t: 'idle'});
      case 'pos':
        if (live) this.to(m.other(id), {t: 'pos', d: num(msg.d, 100000), x: +msg.x || 0, y: +msg.y || 0});
        return;
      case 'moo': if (live) this.to(m.other(id), {t: 'moo'}); return;
      case 'finish':
        if (live && msg.mid === m.id && Date.now() - m.at >= MIN_RUN) this.finish(m, id, 'portal');
        return;
      case 'rematch': {
        if (!m || !m.over || msg.mid !== m.id || this.matches.get(m.other(id)) !== m) return;
        m.rematch.add(id);
        if (m.rematch.has(m.other(id))) return this.start(m.ids[1], m.ids[0]);
        return this.to(m.other(id), {t: 'rematch'});
      }
      case 'leave': this.leave(id); return this.to(id, {t: 'idle'});
      case 'top': this.subs.add(id); return this.to(id, this.topMsg(id));
      case 'adm': this.admin(id, msg); return;
      case 'photo': {
        const d = String(msg.data || ''), p = this.players.get(id);
        if (!p || d.length > 8000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(d)) return;
        p.photo = d; p.pv = Date.now();
        this.storage.put('p:' + id, p);
        this.to(id, {t: 'photoOk', pv: p.pv});
        this.pushTop();
        return;
      }
      case 'photos': {
        const map = {};
        for (const pid of (Array.isArray(msg.ids) ? msg.ids : []).slice(0, 20)) {
          const q = this.players.get(String(pid));
          if (q && q.photo) map[pid] = {pv: q.pv || 0, data: q.photo};
        }
        return this.to(id, {t: 'photos', map});
      }
      case 'player': {
        const pid = String(msg.id || '');
        if (this.players.has(pid)) this.to(id, {t: 'player', player: this.card(pid)});
        return;
      }
    }
  }
}
