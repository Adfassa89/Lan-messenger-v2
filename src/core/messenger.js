'use strict';

// Group arena games: one PC runs the game, everyone in the group can join.
const { Scores, monthOf, prevMonth, GAMES: SOLO_GAMES } = require('../shared/scores');
const ARENA_GAMES = ['warlock', 'pudgewars', 'thirteen', 'tank', 'muushig'];
const DIRECT_ONLY = ['tank']; // two-player games: private chats only
// Game invites, boards and results are cleared from every chat this long after
// the game was last played, and all of them when the app is updated.
const GAME_KEEP = 6 * 3600000;
// Results posted by the arena games before they were marked as such.
const GAME_RESULT_RE = /^(🔥 Warlock|🪝 Pudge Wars|🃏 13|🪖 (Tank|Танк)) – /u;
const isGameMsg = (m) => !!m && (m.kind === 'game' || m.gameResult || (m.kind === 'text' && GAME_RESULT_RE.test(m.text || '')));
// The heart of the app: keeps track of people on the network, delivers
// messages reliably (queued until the other PC confirms it received them)
// and stores history. It has no user interface and no Electron dependency,
// so it can be tested on its own.

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const { Link, connect } = require('./protocol');
const { Discovery, localAddresses, parseHost } = require('./discovery');
const { Store } = require('./store');
const { FileTransfers } = require('./files');
const Games = require('../shared/games');

const OFFLINE_AFTER = 17000;
const ACK_TIMEOUT = 20000;
const PING_INTERVAL = 8000;
const GOSSIP_EVERY = 7; // pings between sharing the list of online PCs (about a minute)
const MAX_GOSSIP = 500;
const LEARN_RETRY = 5 * 60000; // try an address learned from others at most every 5 minutes
const REVERSE_TIMEOUT = 8000;
const MAX_TEXT = 20000;
const MAX_AVATAR = 96 * 1024;
const MAX_FOLDER_FILES = 20000;
const VOICE_MAX = 25 * 1024 * 1024;
// Message types that are queued until the other PC confirms them.
const RELIABLE = new Set(['msg', 'read', 'react', 'edit', 'unsend', 'pin', 'vote', 'uack', 'game-move', 'file-cancel']);

const uuid = () => crypto.randomUUID();
const hashOf = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

function defaultSettings(downloadDir) {
  return {
    theme: 'system',
    style: 'indigo',
    language: 'mn',
    downloadDir,
    autoAccept: true,
    autoAcceptMaxMB: 100,
    notifications: true,
    sound: true,
    minimizeToTray: true,
    startWithWindows: true,
    trayHintShown: false,
    autoAway: true,
    enterToSend: true,
    autoUpdate: true,
    internetUpdates: true,
    updateEvery: 'day',
    textSize: 100,
    micBoost: 100,
    autoLockMinutes: 0, // lock the window after this many idle minutes (0 = never)
    autoRestart: true, // install a downloaded update by itself when the PC is not in use
    downloadsClearedAt: 0,
  };
}

function preview(msg) {
  if (msg.deleted) return '🚫';
  if (msg.kind === 'call') return msg.call.missed ? '📵' : '📞';
  if (msg.kind === 'game') return '🎮';
  if (msg.kind === 'poll') return `📊 ${msg.poll.question}`;
  if (msg.kind === 'file') {
    if (msg.file.voice) return '🎤';
    return `${msg.file.folder ? '📁' : '📎'} ${msg.file.name}`;
  }
  const t = (msg.text || '').replace(/\s+/g, ' ').slice(0, 120);
  return msg.urgent ? `🚨 ${t}` : t;
}

// Keeps only the fields a reply quote needs, from untrusted input.
function cleanReply(r) {
  if (!r || typeof r.id !== 'string') return undefined;
  return {
    id: r.id.slice(0, 64),
    from: String(r.from || '').slice(0, 64),
    fromName: String(r.fromName || '').slice(0, 60),
    preview: String(r.preview || '').slice(0, 160),
  };
}

function cleanPoll(p) {
  if (!p || typeof p.question !== 'string' || !Array.isArray(p.options)) return null;
  const options = p.options.map((o) => String(o).trim().slice(0, 120)).filter(Boolean).slice(0, 12);
  if (options.length < 2) return null;
  return { question: p.question.trim().slice(0, 300), options, multi: !!p.multi, votes: {} };
}

function walkFolder(root) {
  const entries = [];
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    for (const d of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) stack.push(r);
      else if (d.isFile()) {
        entries.push({ rel: r, size: fs.statSync(path.join(root, r)).size });
        if (entries.length > MAX_FOLDER_FILES) throw new Error(`Folder has more than ${MAX_FOLDER_FILES} files`);
      }
    }
  }
  entries.sort((a, b) => a.rel.localeCompare(b.rel));
  return entries;
}

class Messenger extends EventEmitter {
  constructor({
    dataDir,
    cipher = null,
    downloadDir = path.join(os.homedir(), 'Downloads', 'LAN Messenger 2'),
    tcpPort = 50101,
    udpPort = 50100,
    broadcast = true,
    appVersion = '2.0.0',
    defaultName = os.userInfo().username || os.hostname(),
  }) {
    super();
    this.store = new Store(dataDir, { cipher });
    this.dataDir = dataDir;
    this.defaultDownloadDir = downloadDir; // this Windows user's own Downloads folder
    this.tcpPort = tcpPort;
    this.udpPort = udpPort;
    this.appVersion = appVersion;

    const config = this.store.get('config', {});
    if (!config.id) config.id = uuid();
    if (!config.name) config.name = defaultName;
    if (config.dept === undefined) config.dept = '';
    if (!config.status) config.status = 'online';
    config.settings = { ...defaultSettings(downloadDir), ...(config.settings || {}) };
    // Starting with Windows became the default in 2.2: switch it on once for
    // people who installed an earlier version (they can turn it off again).
    if (!config.autostartDefaulted) {
      config.settings.startWithWindows = true;
      config.autostartDefaulted = true;
    }
    // Mongolian became the default language in 2.23: switch it on once for
    // people who installed an earlier version (they can choose English again).
    if (!config.mongolianDefaulted) {
      config.settings.language = 'mn';
      config.mongolianDefaulted = true;
    }
    if (!Array.isArray(config.manualPeers)) config.manualPeers = [];
    this.store.set('config', config);
    this.config = config;

    this.contacts = this.store.get('contacts', {});
    this.groups = this.store.get('groups', {});
    this.convs = this.store.get('conversations', {});
    this.outbox = this.store.get('outbox', []);
    this.offers = this.store.get('offers', {});
    this.scheduled = this.store.get('scheduled', []);
    this.scores = new Scores(this.store.get('scores', [])); // solo games: everyone's best scores
    this.scoreSync = new Map(); // peerId -> { diff, sent }: when we last sent our list there

    this.peers = new Map();
    for (const c of Object.values(this.contacts)) this.peers.set(c.id, { ...c, online: false, status: 'offline' });

    this.out = new Map(); // peerId -> outbound link state
    this.ackTimers = new Map(); // `${peerId}:${rid}` -> timer
    this.inbound = new Set();
    this.inboundChat = new Map(); // peerId -> Set of chat links that peer opened to us
    this.reverseWaits = new Map(); // token -> { peerId, resolve, timer }
    this.clockGames = new Map(); // game message id -> conv, for timed chess and checkers
    this.seen = new Map(); // rid -> time, to drop duplicates
    // Set by the app: true while a game's window is open, so it is not cleared mid-game.
    this.gameInUse = () => false;
    this.learnTried = new Map(); // "host:port" -> when we last tried an address other PCs told us about
    this.avatarAsked = new Map(); // peerId -> time
    this.files = new FileTransfers(this);
    this.broadcastEnabled = broadcast;
    this.infoExtras = {}; // extra fields announced to peers (set by the app)
    this.updatePackage = null; // { version, meta, size, open(start) } when we can share an update
    this.started = false;
    this._pruneOffers();
  }

  get id() { return this.config.id; }
  get settings() { return this.config.settings; }

  // ------------------------------------------------------------------ life cycle
  async start() {
    this.server = net.createServer((socket) => this._onInbound(socket));
    this.server.on('error', (err) => this.emit('warning', `Server: ${err.message}`));
    this.port = await new Promise((resolve, reject) => {
      // Windows briefly out of network buffers (ENOBUFS, e.g. another program
      // holding thousands of connections) or the network not up yet: wait and
      // try again, about half a minute in all, before giving up.
      const TRANSIENT = ['ENOBUFS', 'EADDRNOTAVAIL', 'ENETDOWN', 'ENOMEM', 'EMFILE'];
      let waits = 0;
      const tryListen = (port, fallback) => {
        const onError = (err) => {
          // Port taken, or reserved by Windows (EACCES): let the system pick one.
          if (fallback && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) tryListen(0, false);
          else if (TRANSIENT.includes(err.code) && waits < 6) {
            const delay = 1000 * 2 ** Math.min(waits++, 4);
            this.emit('warning', `Network not ready (${err.code}), trying again in ${delay / 1000} s`);
            setTimeout(() => tryListen(port, fallback), delay);
          } else reject(err);
        };
        this.server.once('error', onError);
        this.server.listen(port, '0.0.0.0', () => {
          this.server.off('error', onError);
          resolve(this.server.address().port);
        });
      };
      tryListen(this.tcpPort, true);
    });

    this.discovery = new Discovery({
      port: this.udpPort,
      broadcast: this.broadcastEnabled,
      getInfo: () => this._info(),
      getManualHosts: () => this.config.manualPeers,
      // A PC whose firewall blocks incoming traffic only hears replies to its
      // own questions, so keep answering until we are connected to it.
      shouldAnswer: (id) => !this._liveLink(id),
    });
    this.discovery.on('peer', (p) => this._touchPeer(p));
    this.discovery.on('bye', (id) => this._setOffline(id));
    this.discovery.on('warning', (w) => this.emit('warning', w));
    this.discovery.start();

    this.sweepTimer = setInterval(() => this._sweep(), 3000);
    this.pingTimer = setInterval(() => this._pingAll(), PING_INTERVAL);
    this.scheduleTimer = setInterval(() => this._runScheduled(), 5000);
    // A new version of the app starts with no game history at all.
    // After an update this runs at once; otherwise a little later, so opening
    // every chat's history does not slow down the start.
    const updated = this.config.gamesClearedFor !== this.appVersion;
    if (updated) {
      this.purgeGames({ all: true });
      this.config.gamesClearedFor = this.appVersion;
      this.store.touch('config');
    } else this.purgeSoon = setTimeout(() => this.started && this.purgeGames(), 60000);
    this.purgeTimer = setInterval(() => this.purgeGames(), 10 * 60000);
    this._findClockGames();
    this.clockTimer = setInterval(() => this.clockGames.size && this._checkClocks(), 500);
    this.started = true;
    setTimeout(() => this._probeManual(), 500);
    setTimeout(() => this._runScheduled(), 1500);
  }

  async stop() {
    if (!this.started) return;
    this.started = false;
    clearInterval(this.sweepTimer);
    clearInterval(this.pingTimer);
    clearInterval(this.scheduleTimer);
    clearInterval(this.clockTimer);
    clearInterval(this.purgeTimer);
    clearTimeout(this.purgeSoon);
    clearTimeout(this.shareTimer);
    this.shareTimer = null;
    for (const t of this.ackTimers.values()) clearTimeout(t);
    this.ackTimers.clear();
    for (const st of this.out.values()) {
      clearTimeout(st.retryTimer);
      if (st.link) st.link.close();
    }
    for (const l of this.inbound) l.close();
    for (const w of this.reverseWaits.values()) clearTimeout(w.timer);
    this.reverseWaits.clear();
    this.files.stop();
    this.discovery.stop();
    await new Promise((r) => this.server.close(() => r()));
    this.store.flush();
  }

  _info() {
    return {
      id: this.id,
      name: this.config.name,
      dept: this.config.dept,
      status: this.config.status,
      port: this.port,
      app: this.appVersion,
      av: this.config.avatarHash || '',
      ...this.infoExtras,
    };
  }

  _hello(purpose) {
    return { ...this._info(), purpose };
  }

  // ------------------------------------------------------------------ state for the UI
  getState() {
    const avatars = {};
    for (const c of Object.values(this.contacts)) if (c.avatar) avatars[c.id] = c.avatar;
    if (this.config.avatar) avatars[this.id] = this.config.avatar;
    return {
      me: { ...this._info(), addresses: localAddresses() },
      settings: this.settings,
      manualPeers: this.config.manualPeers,
      peers: this.listPeers(),
      groups: Object.values(this.groups),
      convs: Object.values(this.convs),
      scheduled: this.scheduled,
      avatars,
    };
  }

  listPeers() {
    const hidden = this.config.hiddenPeers || {};
    return [...this.peers.values()].filter((p) => !hidden[p.id]).map((p) => ({
      id: p.id, name: p.name, dept: p.dept || '', host: p.host, port: p.port,
      online: !!p.online, status: p.online ? p.status : 'offline', lastSeen: p.lastSeen || 0,
      app: p.app || '',
    }));
  }

  // ------------------------------------------------------------------ peers
  _touchPeer(info, { fromLink = false } = {}) {
    if (!info || !info.id || info.id === this.id) return;
    const now = Date.now();
    const prev = this.peers.get(info.id);
    const wasOnline = prev && prev.online;
    const p = prev ? { ...prev } : { id: info.id };
    let changed = !wasOnline;
    for (const k of ['name', 'dept', 'status', 'host', 'port', 'app']) {
      if (info[k] !== undefined && info[k] !== '' && p[k] !== info[k]) {
        if (k === 'host' && fromLink && prev && prev.host && prev.online) continue;
        p[k] = info[k];
        changed = true;
      }
    }
    if (info.dept === '' && p.dept) { p.dept = ''; changed = true; }
    for (const k of ['upd', 'em']) if (info[k] !== undefined) p[k] = info[k];
    p.online = true;
    p.lastSeen = now;
    this.peers.set(p.id, p);

    const c = this.contacts[p.id];
    if (!c || changed || now - (c.lastSeen || 0) > 60000) {
      this.contacts[p.id] = {
        ...(c || {}), id: p.id, name: p.name, dept: p.dept || '', host: p.host, port: p.port, lastSeen: now,
      };
      this.store.touch('contacts');
    }
    if (typeof info.av === 'string') this._checkAvatar(p.id, info.av);
    if (changed) this.emit('peers', this.listPeers());
    if (!wasOnline) this._shareSoon();
    if (this.outbox.some((e) => e.peerId === p.id)) this._flush(p.id);
    else if (!wasOnline) this._keepLink(p);
  }

  _setOffline(id) {
    const p = this.peers.get(id);
    if (!p || !p.online) return;
    p.online = false;
    this.emit('peers', this.listPeers());
  }

  _sweep() {
    const now = Date.now();
    let changed = false;
    for (const p of this.peers.values()) {
      if (p.online && now - p.lastSeen > OFFLINE_AFTER) {
        p.online = false;
        changed = true;
      }
    }
    if (changed) this.emit('peers', this.listPeers());
    for (const [rid, t] of this.seen) if (now - t > 3600000) this.seen.delete(rid);
  }

  _pingAll() {
    const links = new Set();
    for (const st of this.out.values()) if (st.link && !st.link.closed) links.add(st.link);
    for (const l of this.inbound) if (l.key && l.purpose === 'chat') links.add(l);
    for (const l of links) l.sendJson({ type: 'ping', ...this._presence() });
    // About once a minute, tell connected PCs who else is online and where,
    // so PCs on other network sections (which broadcasts do not reach) find each other.
    this.gossipTick = (this.gossipTick || 0) + 1;
    if (this.gossipTick % GOSSIP_EVERY === 1) this._sharePeers(links);
    this._keepLinks();
    this._probeManual();
  }

  // Keeps a connection open to every PC that is online. If Windows Firewall
  // blocks incoming connections on one of the two PCs, the connection the
  // other way still carries everything in both directions.
  _keepLinks() {
    for (const p of this.peers.values()) this._keepLink(p);
  }

  _keepLink(p) {
    if (!this.started || !p.online || !p.host || this._liveLink(p.id)) return;
    const st = this._outState(p.id);
    if (st.connecting || Date.now() < st.backoffUntil) return;
    this._ensureLink(p.id).catch(() => {
      st.failures++;
      st.backoffUntil = Date.now() + Math.min(60000, 2000 * 2 ** Math.min(st.failures, 5));
    });
  }

  // Any open chat connection with this peer, whichever PC opened it.
  _liveLink(peerId) {
    const st = this.out.get(peerId);
    if (st && st.link && !st.link.closed) return st.link;
    const set = this.inboundChat.get(peerId);
    if (set) for (const l of set) if (!l.closed) return l;
    return null;
  }

  _presence() {
    return { name: this.config.name, dept: this.config.dept, status: this.config.status, av: this.config.avatarHash || '', sc: this.scores.hash() };
  }

  _chatLinks() {
    const links = new Set();
    for (const st of this.out.values()) if (st.link && !st.link.closed) links.add(st.link);
    for (const l of this.inbound) if (l.key && l.purpose === 'chat' && !l.closed) links.add(l);
    return links;
  }

  // Someone new came online: pass the news on soon (several arrivals share one message).
  _shareSoon() {
    if (this.shareTimer || !this.started) return;
    this.shareTimer = setTimeout(() => { this.shareTimer = null; if (this.started) this._sharePeers(this._chatLinks()); }, 3000);
  }

  _sharePeers(links) {
    const online = [...this.peers.values()].filter((p) => p.online && p.host && p.port).slice(0, MAX_GOSSIP);
    if (!online.length) return;
    for (const l of links) {
      const to = l.peer && l.peer.id;
      const list = online.filter((p) => p.id !== to).map((p) => [p.id, p.host, p.port]);
      if (list.length) l.sendJson({ type: 'peers', list });
    }
  }

  // Someone told us about PCs we may not see ourselves: try to reach the ones we do not know yet.
  _learnPeers(from, list) {
    if (!Array.isArray(list)) return;
    const now = Date.now();
    let tries = 0;
    for (const e of list.slice(0, MAX_GOSSIP)) {
      if (!Array.isArray(e) || tries >= 20) break;
      const [id, host, port] = e;
      if (typeof id !== 'string' || id === this.id || id === from || typeof host !== 'string') continue;
      if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) continue;
      const known = this.peers.get(id);
      if (known && known.online && this._liveLink(id)) continue;
      const key = `${host}:${port}`;
      if (now - (this.learnTried.get(key) || 0) < LEARN_RETRY) continue;
      this.learnTried.set(key, now);
      tries++;
      this.discovery.ping(host);
      this.probe(host, port);
    }
  }

  // Manually added hosts are also tried over TCP, in case UDP is blocked.
  _probeManual() {
    const now = Date.now();
    for (const entry of this.config.manualPeers) {
      const t = parseHost(entry, this.tcpPort);
      if (!t) continue;
      const known = [...this.peers.values()].some((p) => p.host === t.host && p.online && now - p.lastSeen < 12000);
      if (!known) this.probe(t.host, this.tcpPort);
    }
  }

  async probe(host, port = this.tcpPort) {
    try {
      const link = await connect(host, port, this._hello('probe'), { timeout: 3000 });
      this._touchPeer({ ...link.peer, host: link.remoteAddress || host });
      link.close();
      return link.peer.id;
    } catch {
      return null;
    }
  }

  addManualPeer(entry) {
    const e = String(entry || '').trim();
    if (!parseHost(e, 0)) throw new Error('Enter an IP address or computer name, e.g. 192.168.1.20');
    if (!this.config.manualPeers.includes(e)) this.config.manualPeers.push(e);
    this.store.touch('config');
    this.discovery.ping(e);
    const t = parseHost(e, this.tcpPort);
    return this.probe(t.host, this.tcpPort);
  }

  removeManualPeer(entry) {
    this.config.manualPeers = this.config.manualPeers.filter((e) => e !== entry);
    this.store.touch('config');
  }

  // A duplicate of someone (e.g. an old account of the same person): its chat
  // moves into the other one's, and it stays out of every list for good, also
  // when it comes online again. Its new messages arrive in the other chat.
  mergeContact(fromId, intoId) {
    if (!fromId || !intoId || fromId === intoId || fromId === this.id) throw new Error('Choose another person');
    const moved = this.store.messages(fromId, { limit: Infinity }) || [];
    for (const m of moved) if (!this.store.hasMessage(intoId, m.id)) this.store.addMessage(intoId, { ...m, mergedFrom: fromId });
    this.store.clearHistory(fromId);
    const old = this.convs[fromId];
    if (old) {
      const c = this.convs[intoId] || { id: intoId, type: 'direct', unread: 0 };
      c.unread = (c.unread || 0) + (old.unread || 0);
      if ((old.lastTs || 0) > (c.lastTs || 0)) Object.assign(c, { lastTs: old.lastTs, lastText: old.lastText, lastFrom: old.lastFrom });
      this.convs[intoId] = c;
      delete this.convs[fromId];
      this.store.touch('conversations');
      this.emit('conv', c);
    }
    this.config.hiddenPeers = { ...(this.config.hiddenPeers || {}), [fromId]: intoId };
    this.store.touch('config');
    this.outbox = this.outbox.filter((e) => e.peerId !== fromId);
    this.store.set('outbox', this.outbox);
    this.emit('peers', this.listPeers());
    this.emit('convs-changed');
    return moved.length;
  }

  // Remove someone from the lists, also while they are online; they come
  // back if they send you a message.
  hideContact(id) {
    this.config.hiddenPeers = { ...(this.config.hiddenPeers || {}), [id]: true };
    this.store.touch('config');
    this.emit('peers', this.listPeers());
  }

  forgetContact(id) {
    delete this.contacts[id];
    this.peers.delete(id);
    this.outbox = this.outbox.filter((e) => e.peerId !== id);
    this.store.set('outbox', this.outbox);
    this.store.touch('contacts');
    this.emit('peers', this.listPeers());
  }

  // ------------------------------------------------------------------ avatars
  _checkAvatar(peerId, hash) {
    const c = this.contacts[peerId];
    if (!c) return;
    if (!hash) {
      if (c.avatar) {
        delete c.avatar;
        delete c.avatarHash;
        this.store.touch('contacts');
        this.emit('avatar', { id: peerId, data: null });
      }
      return;
    }
    if (c.avatarHash === hash) return;
    const last = this.avatarAsked.get(peerId) || 0;
    if (Date.now() - last < 30000) return;
    this.avatarAsked.set(peerId, Date.now());
    this._sendNow(peerId, { type: 'avatar-get' });
  }

  _onAvatar(peerId, obj) {
    const data = String(obj.data || '');
    if (!/^data:image\/(png|jpeg|webp);base64,/.test(data) || data.length > MAX_AVATAR) return;
    if (hashOf(data) !== obj.hash) return;
    const c = this.contacts[peerId];
    if (!c) return;
    c.avatar = data;
    c.avatarHash = obj.hash;
    this.store.touch('contacts');
    this.emit('avatar', { id: peerId, data });
  }

  setAvatar(dataUrl) {
    if (dataUrl) {
      if (!/^data:image\/(png|jpeg|webp);base64,/.test(dataUrl) || dataUrl.length > MAX_AVATAR) {
        throw new Error('Picture is too large');
      }
      this.config.avatar = dataUrl;
      this.config.avatarHash = hashOf(dataUrl);
    } else {
      delete this.config.avatar;
      delete this.config.avatarHash;
    }
    this.store.touch('config');
    this.emit('avatar', { id: this.id, data: dataUrl || null });
    this._announcePresence();
  }

  // ------------------------------------------------------------------ high scores
  // A finished solo game. Saves it if it is this person's best of the month
  // and tells everyone online. Returns what the end screen shows.
  addScore(game, score) {
    if (!SOLO_GAMES.includes(game)) throw new Error('Unknown game');
    const s = Math.floor(Number(score) || 0);
    const before = this.scores.ranking(game).find((r) => r.p === this.id);
    const rec = s > 0 ? this.scores.add(game, this.id, this.config.name, s) : null;
    if (rec) {
      this._saveScores();
      for (const p of this.peers.values()) if (p.online) this._sendNow(p.id, { type: 'scores', live: true, list: [rec] });
    }
    return { best: before ? before.s : 0, isBest: !!rec && (!before || s > before.s), isMonthBest: !!rec };
  }

  // The rankings for the game window, with names as they are now.
  scoreBoard(game) {
    if (!SOLO_GAMES.includes(game)) throw new Error('Unknown game');
    const month = monthOf(Date.now());
    const hidden = this.config.hiddenPeers || {};
    const rows = (list) => list.filter((r) => !hidden[r.p]).slice(0, 100).map((r) => ({
      id: r.p, name: r.p === this.id ? this.config.name : ((this.peers.get(r.p) || {}).name || r.n), score: r.s, ts: r.t,
    }));
    return { me: this.id, month: rows(this.scores.ranking(game, month)), all: rows(this.scores.ranking(game)), champion: rows(this.scores.ranking(game, prevMonth(month)))[0] || null };
  }

  _saveScores() {
    this.store.set('scores', this.scores.list());
    this.emit('scores');
  }

  // Another PC's checksum differs from ours: send it our list (it does the
  // same for us). Only when it still differs at the next ping, as a new
  // record may be on its way, and at most once in 10 minutes per PC.
  _checkScores(peerId, hash, link) {
    const st = this.scoreSync.get(peerId) || { diff: 0, sent: 0 };
    this.scoreSync.set(peerId, st);
    if (hash === this.scores.hash()) { st.diff = 0; return; }
    st.diff++;
    if (st.diff < 2 || Date.now() - st.sent < 10 * 60000 || !this.scores.map.size) return;
    st.diff = 0;
    st.sent = Date.now();
    link.sendJson({ type: 'scores', list: this.scores.list() });
  }

  _onScores(peerId, obj) {
    // A new record is only taken from the person who made it.
    const list = obj.live ? (Array.isArray(obj.list) ? obj.list : []).filter((r) => r && r.p === peerId) : obj.list;
    const tops = obj.live ? new Map(SOLO_GAMES.map((g) => [g, (this.scores.ranking(g)[0] || {}).p])) : null;
    const added = this.scores.merge(list).filter((r) => r.p !== this.id || !obj.live);
    if (!added.length) return;
    this._saveScores();
    // Someone just took first place from this person.
    if (tops) for (const r of added) if (tops.get(r.g) === this.id && this.scores.ranking(r.g)[0].p === r.p) this.emit('score-beaten', { game: r.g, peerId, score: r.s });
  }

  // ------------------------------------------------------------------ connections
  _onInbound(socket) {
    const link = new Link(socket, this._hello('server'));
    this.inbound.add(link);
    link.on('close', () => this.inbound.delete(link));
    link.on('ready', (h) => {
      link.purpose = h.purpose;
      if (h.purpose === 'file') return this.files.serve(link, h);
      if (h.purpose === 'file-back') return this._onDialBack(link, h);
      if (h.purpose === 'chat') {
        // Another PC reached us: incoming connections work (firewall is fine).
        if (!/^(127\.|::1$)/.test(link.remoteAddress)) this.inboundOk = true;
        link.on('json', (obj) => this._onWire(h.id, obj, link));
        let set = this.inboundChat.get(h.id);
        if (!set) this.inboundChat.set(h.id, (set = new Set()));
        set.add(link);
        link.on('close', () => {
          set.delete(link);
          if (!set.size && this.inboundChat.get(h.id) === set) this.inboundChat.delete(h.id);
        });
      }
      // Also sends anything waiting for this peer, over this connection if needed.
      this._touchPeer({ ...h, host: link.remoteAddress }, { fromLink: true });
      if (h.purpose === 'chat' && this.outbox.some((e) => e.peerId === h.id)) this._flush(h.id);
    });
  }

  _outState(peerId) {
    let st = this.out.get(peerId);
    if (!st) {
      st = { link: null, connecting: null, inflight: new Set(), failures: 0, backoffUntil: 0, flushing: false, again: false, retryTimer: null };
      this.out.set(peerId, st);
    }
    return st;
  }

  _ensureLink(peerId) {
    const st = this._outState(peerId);
    const live = this._liveLink(peerId);
    if (live) {
      if (st.link !== live) this._useLink(peerId, st, live);
      return Promise.resolve(live);
    }
    if (st.connecting) return st.connecting;
    const peer = this.peers.get(peerId);
    if (!peer || !peer.host) return Promise.reject(new Error('Unknown address'));
    st.connecting = connect(peer.host, peer.port, this._hello('chat'), {
      setup: (link) => {
        if (link.peer.id !== peerId) throw new Error('Unexpected peer at this address');
        link.on('json', (obj) => this._onWire(peerId, obj, link));
      },
    }).then((link) => {
      st.failures = 0;
      st.backoffUntil = 0;
      this._useLink(peerId, st, link);
      return link;
    }).finally(() => {
      st.connecting = null;
    });
    return st.connecting;
  }

  // Sends this peer's messages over `link` (opened by either PC).
  _useLink(peerId, st, link) {
    st.link = link;
    link.on('close', () => {
      if (st.link !== link) return;
      st.link = null;
      st.inflight.clear();
      for (const [k, t] of this.ackTimers) {
        if (k.startsWith(`${peerId}:`)) {
          clearTimeout(t);
          this.ackTimers.delete(k);
        }
      }
      if (this.started && this.outbox.some((e) => e.peerId === peerId)) this._scheduleRetry(peerId, 1000);
    });
  }

  // Asks a peer we cannot connect to (its firewall blocks us) to connect to
  // us instead, for a file or update download. Resolves with that link.
  reverseConnect(peerId) {
    const link = this._liveLink(peerId);
    if (!link) return Promise.reject(new Error('Could not reach sender'));
    const token = uuid();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.reverseWaits.delete(token);
        reject(new Error('Could not reach sender'));
      }, REVERSE_TIMEOUT);
      this.reverseWaits.set(token, { peerId, resolve, timer });
      link.sendJson({ type: 'dial-back', token });
    });
  }

  _onDialBack(link, h) {
    const w = this.reverseWaits.get(h.token);
    if (!w || w.peerId !== h.id) return link.close();
    this.reverseWaits.delete(h.token);
    clearTimeout(w.timer);
    w.resolve(link);
  }

  // The other PC asked us to connect to it so it can download from us.
  _dialBack(peerId, token) {
    const peer = this.peers.get(peerId);
    if (!peer || !peer.host || typeof token !== 'string' || token.length > 64) return;
    connect(peer.host, peer.port, { ...this._hello('file-back'), token }, {
      setup: (link) => {
        if (link.peer.id !== peerId) throw new Error('Unexpected peer at this address');
        this.files.serve(link, link.peer);
      },
    }).catch((err) => this.emit('warning', `Dial back to ${peerId} failed: ${err.message}`));
  }

  _scheduleRetry(peerId, delay) {
    const st = this._outState(peerId);
    clearTimeout(st.retryTimer);
    st.retryTimer = setTimeout(() => this._flush(peerId), delay);
  }

  async _flush(peerId) {
    if (!this.started) return;
    const st = this._outState(peerId);
    if (st.flushing) {
      st.again = true;
      return;
    }
    const peer = this.peers.get(peerId);
    if (!peer || !peer.online) return;
    if (Date.now() < st.backoffUntil && !this._liveLink(peerId)) {
      return this._scheduleRetry(peerId, st.backoffUntil - Date.now() + 20);
    }
    const todo = () => this.outbox.filter((e) => e.peerId === peerId && !st.inflight.has(e.rid));
    if (!todo().length) return;

    st.flushing = true;
    try {
      const link = await this._ensureLink(peerId);
      for (const e of todo()) {
        st.inflight.add(e.rid);
        link.sendJson({ ...e.wire, rid: e.rid });
        const key = `${peerId}:${e.rid}`;
        clearTimeout(this.ackTimers.get(key));
        this.ackTimers.set(key, setTimeout(() => {
          this.ackTimers.delete(key);
          link.close(new Error('No acknowledgement'));
        }, ACK_TIMEOUT));
      }
    } catch {
      st.failures++;
      const delay = Math.min(30000, 1000 * 2 ** Math.min(st.failures, 5));
      st.backoffUntil = Date.now() + delay;
      this._scheduleRetry(peerId, delay + 20);
    } finally {
      st.flushing = false;
      if (st.again) {
        st.again = false;
        this._flush(peerId);
      }
    }
  }

  _enqueue(peerId, wire, rid = wire.id || uuid()) {
    this.outbox.push({ peerId, rid, wire });
    this.store.set('outbox', this.outbox);
    this._flush(peerId);
  }

  // Ephemeral (not queued) message to anyone currently online.
  _sendNow(peerId, wire) {
    const peer = this.peers.get(peerId);
    if (!peer || !peer.online) return;
    this._ensureLink(peerId).then((link) => link.sendJson(wire)).catch(() => {});
  }

  _announcePresence() {
    if (!this.started) return;
    this.discovery.announce();
    const ids = new Set([...this.out.keys(), ...this.inboundChat.keys()]);
    for (const peerId of ids) this._sendNow(peerId, { type: 'presence', ...this._presence() });
  }

  // ------------------------------------------------------------------ incoming
  _onWire(peerId, obj, link) {
    if (!obj || typeof obj.type !== 'string') return;
    const peer = this.peers.get(peerId);
    if (peer) {
      peer.lastSeen = Date.now();
      if (!peer.online) this._touchPeer({ id: peerId });
    }
    switch (obj.type) {
      case 'ack': return this._onAck(peerId, obj.rid);
      case 'ping':
      case 'presence':
        if (peer && (obj.name !== peer.name || obj.status !== peer.status || obj.dept !== peer.dept)) {
          this._touchPeer({ id: peerId, name: obj.name, dept: obj.dept, status: obj.status });
        }
        if (typeof obj.av === 'string') this._checkAvatar(peerId, obj.av);
        if (typeof obj.sc === 'string') this._checkScores(peerId, obj.sc, link);
        return;
      case 'scores':
        return this._onScores(peerId, obj);
      case 'typing': {
        const conv = obj.group ? `g:${obj.group}` : peerId;
        if (obj.group && !this.groups[obj.group]) return;
        return this.emit('typing', { conv, peerId });
      }
      case 'avatar-get':
        if (this.config.avatar) link.sendJson({ type: 'avatar', hash: this.config.avatarHash, data: this.config.avatar });
        return;
      case 'avatar':
        return this._onAvatar(peerId, obj);
      case 'peers':
        return this._learnPeers(peerId, obj.list);
      case 'dial-back':
        return this._dialBack(peerId, obj.token);
      case 'rtc':
        if (typeof obj.sid === 'string' && obj.data && typeof obj.data === 'object') {
          this.emit('rtc', { peerId, sid: obj.sid, data: obj.data });
        }
        return;
      default:
        break;
    }
    if (!RELIABLE.has(obj.type) || typeof obj.rid !== 'string') return;
    const dupKey = `${peerId}:${obj.rid}`;
    if (!this.seen.has(dupKey)) {
      this.seen.set(dupKey, Date.now());
      try {
        if (obj.type === 'msg') this._onMsg(peerId, obj);
        else if (obj.type === 'read') this._onRead(peerId, obj);
        else this._onMeta(peerId, obj);
      } catch (err) {
        this.emit('warning', `Bad message from ${peerId}: ${err.message}`);
      }
    }
    // Acknowledge even duplicates: the sender clearly missed our first ack.
    link.sendJson({ type: 'ack', rid: obj.rid });
  }

  _onAck(peerId, rid) {
    const key = `${peerId}:${rid}`;
    clearTimeout(this.ackTimers.get(key));
    this.ackTimers.delete(key);
    const st = this._outState(peerId);
    st.inflight.delete(rid);
    const i = this.outbox.findIndex((e) => e.peerId === peerId && e.rid === rid);
    if (i < 0) return;
    const [entry] = this.outbox.splice(i, 1);
    this.store.set('outbox', this.outbox);
    if (entry.wire.type === 'msg') {
      const conv = entry.conv || this._convForWire(entry.wire, peerId);
      const msg = this.store.getMessage(conv, entry.wire.id);
      if (msg) {
        if (!msg.deliveredTo.includes(peerId)) msg.deliveredTo.push(peerId);
        this._recomputeStatus(conv, msg);
      }
    }
  }

  _convForWire(wire, peerId) {
    if (wire.broadcast) return 'broadcast';
    if (wire.group) return `g:${wire.group.id}`;
    return peerId;
  }

  // Which chat a small "meta" message (reaction, vote, ...) belongs to.
  _scopeConv(peerId, w) {
    if (w.broadcast) return 'broadcast';
    if (typeof w.group === 'string') return this.groups[w.group] ? `g:${w.group}` : null;
    return peerId;
  }

  _scope(conv) {
    const type = this._convType(conv);
    if (type === 'group') return { group: conv.slice(2) };
    if (type === 'broadcast') return { broadcast: true };
    return {};
  }

  _recomputeStatus(conv, msg) {
    const total = (msg.recipients || []).length;
    let status;
    if (total && msg.readBy.length >= total) status = 'read';
    else if (total && msg.deliveredTo.length >= total) status = 'delivered';
    else if (msg.deliveredTo.length) status = 'partial';
    else status = 'queued';
    this.store.updateMessage(conv, msg.id, { status });
    this.emit('message', { conv, msg, isNew: false });
  }

  _onMsg(peerId, w) {
    const kind = ['text', 'file', 'system', 'poll', 'game'].includes(w.kind) ? w.kind : 'text';
    const hidden = (this.config.hiddenPeers || {})[peerId];
    let conv = typeof hidden === 'string' && !w.broadcast && !w.group ? hidden : peerId;
    if (hidden === true && !w.broadcast && !w.group) {
      delete this.config.hiddenPeers[peerId];
      this.store.touch('config');
      this.emit('peers', this.listPeers());
    }
    let type = 'direct';
    if (w.broadcast) {
      conv = 'broadcast';
      type = 'broadcast';
    } else if (w.group && typeof w.group.id === 'string') {
      const members = Array.isArray(w.group.members) ? w.group.members.filter((x) => typeof x === 'string') : [];
      if (!members.includes(this.id) && !this.groups[w.group.id]) return;
      conv = `g:${w.group.id}`;
      type = 'group';
      this.groups[w.group.id] = { id: w.group.id, name: String(w.group.name || 'Group').slice(0, 80), members };
      if (!members.includes(this.id)) delete this.groups[w.group.id];
      this.store.touch('groups');
      this.emit('groups', Object.values(this.groups));
    }
    if (this.store.hasMessage(conv, w.id)) return;
    const peer = this.peers.get(peerId);
    const msg = {
      id: String(w.id),
      from: peerId,
      fromName: (peer && peer.name) || String(w.fromName || 'Unknown'),
      ts: Date.now(),
      sentTs: Number(w.ts) || Date.now(),
      kind,
      text: String(w.text || '').slice(0, MAX_TEXT),
      status: 'received',
      read: false,
    };
    const reply = cleanReply(w.replyTo);
    if (reply) msg.replyTo = reply;
    if (w.urgent && kind === 'text') msg.urgent = true;
    if (w.gameResult && kind === 'text') msg.gameResult = true;
    if (w.announce && kind === 'text' && typeof w.announce === 'object') msg.announce = { title: String(w.announce.title || '').slice(0, 120), confirm: !!w.announce.confirm };
    if (Array.isArray(w.mentions) && type === 'group') msg.mentions = w.mentions.filter((x) => typeof x === 'string').slice(0, 50);
    if (w.fwd && typeof w.fwd.name === 'string') msg.fwd = { name: w.fwd.name.slice(0, 80) };
    if (kind === 'file') {
      if (!w.file || typeof w.file.tid !== 'string') return;
      msg.file = { tid: w.file.tid, name: String(w.file.name || 'file'), size: Number(w.file.size) || 0, state: 'offered' };
      if (w.file.folder) {
        msg.file.folder = true;
        msg.file.count = Number(w.file.count) || 0;
      }
      if (w.file.voice) {
        msg.file.voice = true;
        msg.file.duration = Number(w.file.duration) || 0;
      }
    }
    if (kind === 'poll') {
      msg.poll = cleanPoll(w.poll);
      if (!msg.poll) return;
    }
    if (kind === 'game' && w.game && ARENA_GAMES.includes(w.game.type)) {
      // Warlock / Pudge Wars: an arena for a group or two people, run by the PC that opened it.
      if (type !== 'group' && type !== 'direct') return;
      if (DIRECT_ONLY.includes(w.game.type) && type !== 'direct') return;
      msg.game = { type: w.game.type, host: peerId };
    } else if (kind === 'game') {
      // Two-player games: between the two people of a private chat, or two
      // members of a group (everyone else in the group watches).
      const g = w.game || {};
      const players = Array.isArray(g.players) ? g.players : [];
      if (!Games.TYPES.includes(g.type) || players.length !== 2 || players[0] === players[1] || !players.includes(peerId)) return;
      if (type === 'direct' && !players.includes(this.id)) return;
      if (type === 'group') {
        const grp = this.groups[conv.slice(2)];
        if (!grp || !players.every((p) => p === this.id || grp.members.includes(p))) return;
      } else if (type !== 'direct') return;
      msg.game = { type: g.type, players: [players[0], players[1]], moves: [], at: Date.now() };
      const clock = Games.cleanClock(g.clock);
      if (g.type === 'tetris' && Games.bestOf(g) > 1) msg.game.bestOf = Games.bestOf(g);
      if (clock && Games.CLOCKED.includes(g.type)) {
        msg.game.clock = clock;
        this.clockGames.set(msg.id, conv);
      }
    }
    this.store.addMessage(conv, msg);
    this._bumpConv(conv, type, msg, kind !== 'system');
    this.emit('message', { conv, msg, isNew: true, incoming: true });

    if (kind === 'file') {
      const f = msg.file;
      const auto = f.voice
        ? f.size <= VOICE_MAX
        : this.settings.autoAccept && (!(this.settings.autoAcceptMaxMB > 0) || f.size <= this.settings.autoAcceptMaxMB * 1024 * 1024);
      if (auto) setImmediate(() => this.files.download(conv, msg.id));
    }
  }

  _onRead(peerId, w) {
    const conv = w.broadcast ? 'broadcast' : w.group ? `g:${w.group}` : peerId;
    for (const id of Array.isArray(w.ids) ? w.ids : []) {
      const msg = this.store.getMessage(conv, id);
      if (!msg || msg.from !== this.id) continue;
      if (!msg.readBy.includes(peerId)) msg.readBy.push(peerId);
      if (!msg.deliveredTo.includes(peerId)) msg.deliveredTo.push(peerId);
      // When it was read ("Seen by" in groups): the reader's own time, if believable.
      const at = Number(w.at);
      msg.readAt = msg.readAt || {};
      if (!msg.readAt[peerId]) msg.readAt[peerId] = at > msg.ts - 60000 && at < Date.now() + 60000 ? at : Date.now();
      this._recomputeStatus(conv, msg);
    }
  }

  _onMeta(peerId, w) {
    const conv = this._scopeConv(peerId, w);
    if (!conv) return;
    const msg = typeof w.id === 'string' ? this.store.getMessage(conv, w.id) : null;
    if (!msg) return;
    switch (w.type) {
      case 'react':
        this._applyReaction(conv, msg, peerId, w.emoji, !!w.on);
        break;
      case 'edit':
        if (msg.from !== peerId || msg.kind !== 'text' || msg.deleted) return;
        this._applyEdit(conv, msg, w.text);
        break;
      case 'unsend':
        if (msg.from !== peerId) return;
        this._applyUnsend(conv, msg);
        break;
      case 'pin':
        this._applyPin(conv, msg, peerId, !!w.on);
        break;
      case 'file-cancel':
        if (msg.from !== peerId || msg.kind !== 'file') return;
        this._markSendCancelled(conv, msg);
        break;
      case 'vote':
        this._applyVote(conv, msg, peerId, w.choices);
        break;
      case 'game-move':
        this._applyGameMove(conv, msg, peerId, w.m, w.n, Number(w.t));
        break;
      case 'uack':
        if (msg.from !== this.id || (!msg.urgent && !msg.announce)) return;
        msg.acks = msg.acks || [];
        msg.ackAt = msg.ackAt || {};
        if (!msg.acks.includes(peerId)) msg.acks.push(peerId);
        if (!msg.ackAt[peerId]) msg.ackAt[peerId] = Date.now();
        this.store.updateMessage(conv, msg.id, { acks: msg.acks, ackAt: msg.ackAt });
        this.emit('message', { conv, msg, isNew: false });
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------------ conversations
  _convType(conv) {
    if (conv === 'broadcast') return 'broadcast';
    if (conv.startsWith('g:')) return 'group';
    return 'direct';
  }

  _bumpConv(conv, type, msg, countUnread) {
    const c = this.convs[conv] || { id: conv, type, unread: 0 };
    c.lastTs = msg.ts;
    c.lastText = preview(msg);
    c.lastFrom = msg.from;
    if (countUnread && msg.from !== this.id) c.unread = (c.unread || 0) + 1;
    if (countUnread && msg.from !== this.id && (msg.mentions || []).includes(this.id)) c.mention = true;
    this.convs[conv] = c;
    this.store.touch('conversations');
    this.emit('conv', c);
  }

  _refreshPreview(conv) {
    const c = this.convs[conv];
    if (!c) return;
    const [last] = this.store.messages(conv, { limit: 1 });
    c.lastText = last ? preview(last) : '';
    this.store.touch('conversations');
    this.emit('conv', c);
  }

  recipients(conv) {
    const type = this._convType(conv);
    if (type === 'direct') return [conv];
    if (type === 'group') {
      const g = this.groups[conv.slice(2)];
      return g ? g.members.filter((m) => m !== this.id) : [];
    }
    return [...this.peers.keys()];
  }

  _wireFor(conv, msg) {
    const wire = { type: 'msg', id: msg.id, ts: msg.ts, kind: msg.kind, text: msg.text, fromName: this.config.name };
    if (msg.file) {
      const f = msg.file;
      wire.file = { tid: f.tid, name: f.name, size: f.size };
      if (f.folder) Object.assign(wire.file, { folder: true, count: f.count });
      if (f.voice) Object.assign(wire.file, { voice: true, duration: f.duration });
    }
    if (msg.replyTo) wire.replyTo = msg.replyTo;
    if (msg.urgent) wire.urgent = true;
    if (msg.gameResult) wire.gameResult = true;
    if (msg.mentions) wire.mentions = msg.mentions;
    if (msg.announce) wire.announce = msg.announce;
    if (msg.fwd) wire.fwd = msg.fwd;
    if (msg.poll) wire.poll = { question: msg.poll.question, options: msg.poll.options, multi: msg.poll.multi };
    if (msg.game) {
      wire.game = { type: msg.game.type, players: msg.game.players };
      if (msg.game.clock) wire.game.clock = msg.game.clock;
      if (msg.game.bestOf) wire.game.bestOf = msg.game.bestOf;
      if (ARENA_GAMES.includes(msg.game.type)) wire.game = { type: msg.game.type };
    }
    const type = this._convType(conv);
    if (type === 'broadcast') wire.broadcast = true;
    if (type === 'group') wire.group = this.groups[conv.slice(2)];
    return wire;
  }

  _sendMsg(conv, fields, recipients = this.recipients(conv)) {
    const type = this._convType(conv);
    if (type === 'group' && !this.groups[conv.slice(2)]) throw new Error('You are not a member of this group');
    const msg = {
      id: uuid(),
      from: this.id,
      fromName: this.config.name,
      ts: Date.now(),
      kind: 'text',
      text: '',
      status: 'queued',
      recipients,
      deliveredTo: [],
      readBy: [],
      ...fields,
    };
    this.store.addMessage(conv, msg);
    this._bumpConv(conv, type, msg, false);
    this.emit('message', { conv, msg, isNew: true });
    const wire = this._wireFor(conv, msg);
    for (const peerId of recipients) {
      this.outbox.push({ peerId, rid: msg.id, wire, conv });
    }
    this.store.set('outbox', this.outbox);
    for (const peerId of recipients) this._flush(peerId);
    if (!recipients.length) this._recomputeStatus(conv, msg);
    return msg;
  }

  // Sends a small reliable update (reaction, edit, ...) to everyone in the chat.
  _sendMeta(conv, wire) {
    const full = { ...wire, ...this._scope(conv) };
    for (const peerId of this.recipients(conv)) this._enqueue(peerId, full, uuid());
  }

  _replyRef(conv, replyToId) {
    if (!replyToId) return undefined;
    const r = this.store.getMessage(conv, replyToId);
    if (!r) return undefined;
    return { id: r.id, from: r.from, fromName: r.from === this.id ? this.config.name : r.fromName, preview: preview(r).slice(0, 160) };
  }

  // An announcement: shows who has read it, and (if asked) who has confirmed
  // "read and understood". Goes to everyone in the chat, also people offline.
  sendAnnouncement(conv, { title, text, confirm } = {}) {
    const body = String(text || '').trim();
    if (!body) throw new Error('Message cannot be empty');
    if (body.length > MAX_TEXT) throw new Error(`Message is too long (max ${MAX_TEXT} characters)`);
    const fields = { kind: 'text', text: body, announce: { title: String(title || '').trim().slice(0, 120), confirm: !!confirm }, acks: [], ackAt: {} };
    return this._sendMsg(conv, fields);
  }

  sendText(conv, text, { replyTo, urgent, mentions, fwd } = {}) {
    const t = String(text || '').trim();
    if (!t) return null;
    if (t.length > MAX_TEXT) throw new Error(`Message is too long (max ${MAX_TEXT} characters)`);
    const fields = { kind: 'text', text: t };
    // @mentions: only members of this group.
    if (Array.isArray(mentions) && this._convType(conv) === 'group') {
      const g = this.groups[conv.slice(2)];
      const ok = [...new Set(mentions)].filter((id) => g && g.members.includes(id) && id !== this.id).slice(0, 50);
      if (ok.length) fields.mentions = ok;
    }
    if (fwd && typeof fwd.name === 'string') fields.fwd = { name: fwd.name.slice(0, 80) };
    const reply = this._replyRef(conv, replyTo);
    if (reply) fields.replyTo = reply;
    if (urgent) {
      fields.urgent = true;
      fields.acks = [];
    }
    return this._sendMsg(conv, fields);
  }

  sendFiles(conv, paths, { replyTo, voice, duration, fwd } = {}) {
    const sent = [];
    for (const p of paths) {
      let stat;
      try {
        stat = fs.statSync(p);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        sent.push(this.sendFolder(conv, p));
        continue;
      }
      if (!stat.isFile()) continue;
      const tid = uuid();
      const name = path.basename(p);
      const recipients = this.recipients(conv);
      const file = { tid, name, size: stat.size, path: p, state: 'sent' };
      if (voice) Object.assign(file, { voice: true, duration: Number(duration) || 0 });
      const fields = { kind: 'file', file };
      if (fwd && typeof fwd.name === 'string') fields.fwd = { name: fwd.name.slice(0, 80) };
      const reply = this._replyRef(conv, replyTo);
      if (reply) fields.replyTo = reply;
      const msg = this._sendMsg(conv, fields, recipients);
      this.offers[tid] = { path: p, name, size: stat.size, allowed: recipients, conv, msgId: msg.id, ts: Date.now() };
      this.store.touch('offers');
      sent.push(msg);
    }
    return sent;
  }

  sendFolder(conv, dir) {
    const entries = walkFolder(dir);
    if (!entries.length) throw new Error('This folder is empty');
    const size = entries.reduce((n, e) => n + e.size, 0);
    const tid = uuid();
    const name = path.basename(dir);
    const recipients = this.recipients(conv);
    const msg = this._sendMsg(conv, {
      kind: 'file',
      file: { tid, name, size, path: dir, state: 'sent', folder: true, count: entries.length },
    }, recipients);
    this.offers[tid] = { path: dir, name, size, folder: true, entries, allowed: recipients, conv, msgId: msg.id, ts: Date.now() };
    this.store.touch('offers');
    return msg;
  }

  createPoll(conv, question, options, multi = false) {
    const poll = cleanPoll({ question, options, multi });
    if (!poll || !poll.question) throw new Error('A poll needs a question and at least 2 options');
    return this._sendMsg(conv, { kind: 'poll', text: '', poll });
  }

  _pruneOffers() {
    const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
    let changed = false;
    for (const [tid, o] of Object.entries(this.offers)) {
      if (o.ts < cutoff) {
        delete this.offers[tid];
        changed = true;
      }
    }
    if (changed) this.store.touch('offers');
  }

  acceptFile(conv, msgId) { return this.files.download(conv, msgId); }

  cancelFile(conv, msgId) {
    const msg = this.store.getMessage(conv, msgId);
    if (msg && msg.file) this.files.cancel(msg.file.tid);
  }

  // The sender stops a file or folder: transfers in progress end, and nobody
  // can download it any more.
  cancelSend(conv, msgId) {
    const msg = this.store.getMessage(conv, msgId);
    if (!msg || msg.kind !== 'file' || msg.from !== this.id) throw new Error('File not found');
    if (msg.file.state === 'cancelled') return;
    delete this.offers[msg.file.tid];
    this.store.touch('offers');
    this.files.stopUploads(msg.file.tid);
    this._markSendCancelled(conv, msg);
    this._sendMeta(conv, { type: 'file-cancel', id: msgId });
  }

  _markSendCancelled(conv, msg) {
    if (msg.from !== this.id) this.files.cancel(msg.file.tid, 'sender');
    const updated = this.store.updateMessage(conv, msg.id, { file: { state: 'cancelled', error: null } });
    if (updated) this.emit('message', { conv, msg: updated, isNew: false });
  }

  markRead(conv) {
    const c = this.convs[conv];
    if (c && (c.unread || c.mention)) {
      c.unread = 0;
      c.mention = false;
      this.store.touch('conversations');
      this.emit('conv', c);
    }
    const unread = this.store.messages(conv, { limit: 500 }).filter((m) => m.from !== this.id && m.read === false);
    if (!unread.length) return;
    const bySender = new Map();
    for (const m of unread) {
      this.store.updateMessage(conv, m.id, { read: true });
      if (!bySender.has(m.from)) bySender.set(m.from, []);
      bySender.get(m.from).push(m.id);
    }
    const type = this._convType(conv);
    for (const [peerId, ids] of bySender) {
      const wire = { type: 'read', ids, at: Date.now() };
      if (type === 'group') wire.group = conv.slice(2);
      if (type === 'broadcast') wire.broadcast = true;
      this._enqueue(peerId, wire, uuid());
    }
  }

  sendTyping(conv) {
    const type = this._convType(conv);
    if (type === 'broadcast') return;
    const wire = { type: 'typing' };
    if (type === 'group') wire.group = conv.slice(2);
    for (const peerId of this.recipients(conv)) this._sendNow(peerId, wire);
  }

  loadMessages(conv, opts) {
    return this.store.messages(conv, opts);
  }

  search(query) {
    const q = String(query || '').trim();
    if (q.length < 2) return [];
    return this.store.search(q);
  }

  deleteMessage(conv, id) {
    this.store.deleteMessage(conv, id);
    this._refreshPreview(conv);
  }

  // Mute a chat: no sound or pop-up (an @mention still comes through).
  // until: a time, -1 for always, 0 to unmute.
  muteConv(conv, until) {
    const c = this.convs[conv] || { id: conv, type: this._convType(conv), unread: 0 };
    const u = Number(until);
    c.muteUntil = u === -1 ? -1 : u > Date.now() ? u : 0;
    this.convs[conv] = c;
    this.store.touch('conversations');
    this.emit('conv', c);
    return c;
  }

  isMuted(conv) {
    const c = this.convs[conv];
    return !!c && (c.muteUntil === -1 || (c.muteUntil || 0) > Date.now());
  }

  // Forward a message (text or a file this PC has) to another chat.
  forward(fromConv, msgId, toConv) {
    const m = this.store.getMessage(fromConv, msgId);
    if (!m || m.deleted) throw new Error('Message not found');
    const name = m.fwd ? m.fwd.name : (m.from === this.id ? this.config.name : m.fromName || 'Someone');
    if (m.kind === 'text' && !m.urgent) return this.sendText(toConv, m.text, { fwd: { name } });
    if (m.kind === 'file') {
      if (!m.file.path || !fs.existsSync(m.file.path)) throw new Error('Download the file first');
      return this.sendFiles(toConv, [m.file.path], { fwd: { name } })[0] || null;
    }
    throw new Error('This message cannot be forwarded');
  }

  // Where received files go. The folder in Settings belongs to whichever
  // Windows user set it; an account used from another Windows user of the PC
  // may not be allowed to write there, so then this user's own Downloads is used.
  saveDir() {
    for (const dir of [this.settings.downloadDir, this.defaultDownloadDir]) {
      if (!dir) continue;
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.accessSync(dir, fs.constants.W_OK);
        return dir;
      } catch { /* not allowed here: try the next */ }
    }
    return this.defaultDownloadDir;
  }

  // ------------------------------------------------------------------ storage
  // Which files of the chats are on this PC, and how much room each chat takes.
  // Only files the app itself put there count as removable: received files in
  // the download folder and the app's own copies (screenshots, voice messages).
  _ownedFile(p) {
    if (!p) return false;
    const inside = (dir) => dir && path.resolve(p).toLowerCase().startsWith(path.resolve(dir).toLowerCase() + path.sep);
    return inside(this.settings.downloadDir) || inside(this.defaultDownloadDir) || inside(path.join(this.dataDir || '', 'attachments'));
  }

  _sizeOf(p) {
    try {
      const st = fs.statSync(p);
      if (!st.isDirectory()) return st.size;
      let n = 0;
      for (const e of walkFolder(p)) n += e.size;
      return n;
    } catch { return 0; }
  }

  storageReport() {
    const chats = [];
    for (const conv of this.store.allConversationIds()) {
      const list = this.store.messages(conv, { limit: Infinity }) || [];
      const r = { conv, messages: list.length, history: 0, files: 0, voice: 0, filesCount: 0, voiceCount: 0, oldest: 0 };
      try { r.history = fs.statSync(path.join(this.store.historyDir, `${String(conv).replace(/[^a-zA-Z0-9_-]/g, '_')}.json`)).size; } catch { /* none */ }
      for (const m of list) {
        if (m.kind !== 'file' || !m.file || !m.file.path || !this._ownedFile(m.file.path)) continue;
        const size = this._sizeOf(m.file.path);
        if (!size) continue;
        if (m.file.voice) { r.voice += size; r.voiceCount++; } else { r.files += size; r.filesCount++; }
        if (!r.oldest || m.ts < r.oldest) r.oldest = m.ts;
      }
      if (r.messages || r.files || r.voice) chats.push(r);
    }
    return chats.sort((a, b) => (b.files + b.voice + b.history) - (a.files + a.voice + a.history));
  }

  // Removes old files from this PC (the messages stay, marked as removed).
  // kinds: 'voice', 'files'; olderThanDays: 0 = all; conv: one chat or all.
  cleanStorage({ olderThanDays = 90, kinds = ['voice', 'files'], conv = null } = {}) {
    const before = Date.now() - Math.max(0, Number(olderThanDays) || 0) * 86400000;
    let freed = 0;
    let count = 0;
    for (const c of conv ? [conv] : this.store.allConversationIds()) {
      for (const m of this.store.messages(c, { limit: Infinity }) || []) {
        if (m.kind !== 'file' || !m.file || !m.file.path || m.ts > before) continue;
        if (!kinds.includes(m.file.voice ? 'voice' : 'files') || !this._ownedFile(m.file.path)) continue;
        const size = this._sizeOf(m.file.path);
        try { fs.rmSync(m.file.path, { recursive: true, force: true }); } catch { continue; }
        freed += size;
        count++;
        const file = { ...m.file, path: null, state: 'removed', removedAt: Date.now() };
        this.store.updateMessage(c, m.id, { file });
        this.emit('message', { conv: c, msg: this.store.getMessage(c, m.id), isNew: false });
      }
    }
    return { freed, count };
  }

  // ------------------------------------------------------------------ sections
  // Your own way of sorting people in the sidebar ("Геологич", "Төлөвлөгч"…).
  // Personal: only on this PC, in this account; one section per person.
  getSections() {
    const d = this.store.get('sections', null) || {};
    return { list: Array.isArray(d.list) ? d.list : [], members: d.members && typeof d.members === 'object' ? d.members : {} };
  }

  setSections(data) {
    const list = (Array.isArray(data && data.list) ? data.list : [])
      .filter((s) => s && typeof s.id === 'string' && s.id.length <= 40)
      .map((s) => ({ id: s.id, name: String(s.name || '').trim().slice(0, 60) || 'Section' }))
      .slice(0, 50);
    const ids = new Set(list.map((s) => s.id));
    const members = {};
    for (const [peer, sec] of Object.entries((data && data.members) || {})) if (ids.has(sec) && typeof peer === 'string') members[peer] = sec;
    this.store.set('sections', { list, members });
    return { list, members };
  }

  // Saved messages (bookmarks), only on this PC.
  toggleSaved(conv, msgId) {
    const list = this.store.get('saved', []);
    const i = list.findIndex((x) => x.conv === conv && x.id === msgId);
    if (i >= 0) list.splice(i, 1);
    else list.unshift({ conv, id: msgId, at: Date.now() });
    this.store.set('saved', list);
    return i < 0;
  }

  savedMessages() {
    const out = [];
    for (const s of this.store.get('saved', [])) {
      const msg = this.store.getMessage(s.conv, s.id);
      if (msg) out.push({ conv: s.conv, at: s.at, msg });
    }
    return out;
  }

  savedIds() {
    return this.store.get('saved', []).map((x) => `${x.conv}|${x.id}`);
  }

  // The results an arena game posts to its chat (removed with the other game messages).
  sendGameResult(conv, text) {
    const t = String(text || '').trim().slice(0, 2000);
    if (!t) return null;
    return this._sendMsg(conv, { kind: 'text', text: t, gameResult: true });
  }

  // Removes game invites, boards and results from this PC's chats: those not
  // played for GAME_KEEP, or all of them. Only this PC's copy changes.
  purgeGames({ all = false, now = Date.now() } = {}) {
    const removed = [];
    for (const conv of this.store.allConversationIds()) {
      const list = this.store.messages(conv, { limit: Infinity }) || [];
      const ids = list.filter((m) => isGameMsg(m) && !this.gameInUse(m.id)
        && (all || now - Math.max(m.ts || 0, (m.game && m.game.at) || 0) >= GAME_KEEP)).map((m) => m.id);
      if (!ids.length) continue;
      for (const id of ids) {
        this.store.deleteMessage(conv, id);
        this.clockGames.delete(id);
      }
      const gone = new Set(ids);
      const before = this.outbox.length;
      this.outbox = this.outbox.filter((e) => !gone.has(e.rid) && !(e.wire && gone.has(e.wire.id)));
      if (this.outbox.length !== before) this.store.set('outbox', this.outbox);
      const c = this.convs[conv];
      if (c && c.pins) c.pins = c.pins.filter((id) => !gone.has(id));
      this._refreshPreview(conv);
      removed.push({ conv, ids });
    }
    if (removed.length) this.emit('purged', removed);
    return removed;
  }

  clearConversation(conv) {
    this.store.clearHistory(conv);
    const c = this.convs[conv];
    if (c) {
      c.lastText = '';
      c.unread = 0;
      c.pins = [];
      this.store.touch('conversations');
      this.emit('conv', c);
    }
  }

  // Settings → Delete all chat history: every chat's messages on this PC go;
  // people, groups and settings stay. Other people's copies are not touched.
  clearAllHistory() {
    let n = 0;
    for (const conv of this.store.allConversationIds()) {
      n += (this.store.messages(conv, { limit: Infinity }) || []).length;
      this.clearConversation(conv);
      const c = this.convs[conv];
      if (c) { c.mention = false; c.lastTs = c.lastTs || 0; }
    }
    this.clockGames.clear();
    this.store.set('saved', []);
    this.store.touch('conversations');
    this.store.flush();
    this.emit('purged-all');
    return n;
  }

  // ------------------------------------------------------------------ reactions, edits, pins, polls, alerts
  _applyReaction(conv, msg, who, emoji, on) {
    const e = String(emoji || '');
    if (!e || e.length > 16) return;
    const reactions = msg.reactions || {};
    const list = reactions[e] || [];
    const has = list.includes(who);
    if (on && !has) list.push(who);
    if (!on && has) list.splice(list.indexOf(who), 1);
    if (list.length) reactions[e] = list;
    else delete reactions[e];
    msg.reactions = reactions;
    this.store.updateMessage(conv, msg.id, {});
    this.emit('message', { conv, msg, isNew: false });
  }

  react(conv, msgId, emoji) {
    const msg = this.store.getMessage(conv, msgId);
    if (!msg || msg.deleted) return;
    const on = !((msg.reactions || {})[emoji] || []).includes(this.id);
    this._applyReaction(conv, msg, this.id, emoji, on);
    this._sendMeta(conv, { type: 'react', id: msgId, emoji, on });
  }

  _applyEdit(conv, msg, text) {
    const t = String(text || '').trim().slice(0, MAX_TEXT);
    if (!t) return;
    msg.text = t;
    msg.edited = Date.now();
    this.store.updateMessage(conv, msg.id, {});
    this.emit('message', { conv, msg, isNew: false });
    this._refreshPreview(conv);
  }

  editMessage(conv, msgId, text) {
    const msg = this.store.getMessage(conv, msgId);
    if (!msg || msg.from !== this.id || msg.kind !== 'text' || msg.deleted) throw new Error('This message cannot be edited');
    const t = String(text || '').trim();
    if (!t) throw new Error('Message cannot be empty');
    this._applyEdit(conv, msg, t);
    this._sendMeta(conv, { type: 'edit', id: msgId, text: t });
  }

  _applyUnsend(conv, msg) {
    if (msg.file) {
      if (this.files.isActive(msg.file.tid)) this.files.cancel(msg.file.tid);
      if (this.offers[msg.file.tid]) {
        delete this.offers[msg.file.tid];
        this.store.touch('offers');
      }
    }
    Object.assign(msg, { deleted: true, text: '', kind: 'text', urgent: false });
    delete msg.file;
    delete msg.poll;
    delete msg.reactions;
    delete msg.replyTo;
    this.store.updateMessage(conv, msg.id, {});
    this.emit('message', { conv, msg, isNew: false });
    this._refreshPreview(conv);
  }

  unsendMessage(conv, msgId) {
    const msg = this.store.getMessage(conv, msgId);
    if (!msg || msg.from !== this.id) throw new Error('You can only delete your own messages for everyone');
    this._applyUnsend(conv, msg);
    this._sendMeta(conv, { type: 'unsend', id: msgId });
  }

  _applyPin(conv, msg, who, on) {
    const c = this.convs[conv] || { id: conv, type: this._convType(conv), unread: 0 };
    c.pins = (c.pins || []).filter((p) => p.id !== msg.id);
    if (on) c.pins.push({ id: msg.id, by: who, ts: Date.now() });
    c.pins = c.pins.slice(-50);
    this.convs[conv] = c;
    this.store.touch('conversations');
    this.emit('conv', c);
  }

  pinMessage(conv, msgId, on) {
    const msg = this.store.getMessage(conv, msgId);
    if (!msg) return;
    this._applyPin(conv, msg, this.id, !!on);
    this._sendMeta(conv, { type: 'pin', id: msgId, on: !!on });
  }

  _applyVote(conv, msg, who, choices) {
    if (msg.kind !== 'poll' || !msg.poll) return;
    let c = (Array.isArray(choices) ? choices : [])
      .map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < msg.poll.options.length);
    c = [...new Set(c)];
    if (!msg.poll.multi) c = c.slice(0, 1);
    msg.poll.votes = msg.poll.votes || {};
    if (c.length) msg.poll.votes[who] = c;
    else delete msg.poll.votes[who];
    this.store.updateMessage(conv, msg.id, {});
    this.emit('message', { conv, msg, isNew: false });
  }

  vote(conv, msgId, choices) {
    const msg = this.store.getMessage(conv, msgId);
    if (!msg || msg.kind !== 'poll') return;
    this._applyVote(conv, msg, this.id, choices);
    this._sendMeta(conv, { type: 'vote', id: msgId, choices: msg.poll.votes[this.id] || [] });
  }

  ackUrgent(conv, msgId) {
    const msg = this.store.getMessage(conv, msgId);
    if (!msg || (!msg.urgent && !msg.announce) || msg.from === this.id || msg.acked) return;
    this.store.updateMessage(conv, msgId, { acked: Date.now() });
    this.emit('message', { conv, msg, isNew: false });
    this._enqueue(msg.from, { type: 'uack', id: msgId, ...this._scope(conv) }, uuid());
  }

  // ------------------------------------------------------------------ games
  // side: 'first' (white / dark pieces), 'second' or 'random'. In chess and
  // checkers the inviter chooses (random by default); otherwise the inviter starts.
  // clock: { base, inc } in ms for timed chess or checkers, or nothing for no time limit.
  // A two-player game in a private chat, or in a group against a chosen member
  // (the rest of the group can watch).
  createGame(conv, type, { side = 'random', clock, bestOf, opponent } = {}) {
    const kind = this._convType(conv);
    if (kind === 'broadcast') throw new Error('Games can be played in group and private chats');
    if (!Games.TYPES.includes(type)) throw new Error('Unknown game');
    let other = conv;
    if (kind === 'group') {
      const g = this.groups[conv.slice(2)];
      if (!g || !opponent || opponent === this.id || !g.members.includes(opponent)) throw new Error('Choose who to play with');
      other = opponent;
    }
    const choose = type === 'chess' || type === 'checkers';
    const first = !choose || side === 'first' || (side !== 'second' && Math.random() < 0.5);
    const players = first ? [this.id, other] : [other, this.id];
    const game = { type, players, moves: [] };
    const c = Games.CLOCKED.includes(type) ? Games.cleanClock(clock) : null;
    if (c) game.clock = c;
    if (type === 'tetris' && Games.bestOf({ bestOf }) > 1) game.bestOf = Games.bestOf({ bestOf });
    const msg = this._sendMsg(conv, { kind: 'game', text: '', game });
    const stored = this.store.getMessage(conv, msg.id);
    if (stored && stored.game) {
      stored.game.at = Date.now();
      this.store.updateMessage(conv, msg.id, {});
      if (c) this.clockGames.set(msg.id, conv);
    }
    return stored || msg;
  }

  // "/warlock" or "/pudge" in a group or private chat: opens an arena the chat can join.
  createWarlock(conv, type = 'warlock') {
    if (this._convType(conv) === 'broadcast') throw new Error('Arena games can be played in group and private chats');
    if (!ARENA_GAMES.includes(type)) throw new Error('Unknown game');
    if (DIRECT_ONLY.includes(type) && this._convType(conv) !== 'direct') throw new Error('This game is for two people: start it in a private chat');
    return this._sendMsg(conv, { kind: 'game', text: '', game: { type, host: this.id } });
  }

  // Timed chess: whoever's clock reaches zero loses. The player out of time
  // claims it at once; the other PC claims it a little later in case that PC
  // is switched off or the app is closed.
  _checkClocks() {
    const now = Date.now();
    for (const [id, conv] of this.clockGames) {
      const msg = this.store.getMessage(conv, id);
      const g = msg && msg.game;
      if (!g || !g.clock) { this.clockGames.delete(id); continue; }
      let r;
      try { r = Games.replay(g.type, g.moves, g); } catch { this.clockGames.delete(id); continue; }
      if (r.status.over) { this.clockGames.delete(id); continue; }
      if (r.clock.running === null) continue;
      const left = r.clock.left[r.clock.running] - (now - (g.at || msg.ts));
      const me = g.players.indexOf(this.id);
      if (me >= 0 && left <= 0 && (r.clock.running === me || left <= -3000)) {
        try { this.gameMove(conv, id, { timeout: true }); } catch { /* someone else was faster */ }
      }
    }
  }

  // After a restart, find timed games that are still being played.
  _findClockGames() {
    for (const conv of Object.keys(this.convs)) {
      if (this._convType(conv) !== 'direct') continue;
      for (const m of this.store.messages(conv, { limit: 300 })) {
        if (m.kind === 'game' && m.game && m.game.clock) this.clockGames.set(m.id, conv);
      }
    }
  }

  // Adds a move after checking it against the game rules.
  _applyGameMove(conv, msg, who, move, n, spent) {
    if (msg.kind !== 'game' || !msg.game) return false;
    const g = msg.game;
    const p = g.players.indexOf(who);
    if (p < 0) return false;
    if (Number.isInteger(n) && n < g.moves.length) return false; // already have it
    const entry = { p, m: move && typeof move === 'object' ? move : {} };
    if (g.clock && Number.isFinite(spent)) entry.t = Math.max(0, Math.round(spent));
    try {
      Games.play(g.type, g.moves, entry, g);
    } catch (err) {
      this.emit('warning', `Rejected game move from ${who}: ${err.message}`);
      return false;
    }
    g.moves.push(entry);
    g.at = Date.now(); // when this position started, for the clocks
    this.store.updateMessage(conv, msg.id, {});
    this.emit('message', { conv, msg, isNew: false });
    // Only the players hear about each move; the rest of a group just sees the board change.
    if (who !== this.id && g.players.includes(this.id)) {
      const c = this.convs[conv];
      if (c) {
        c.lastTs = Date.now();
        c.lastText = '🎮';
        c.lastFrom = who;
        c.unread = (c.unread || 0) + 1;
        this.store.touch('conversations');
        this.emit('conv', c);
      }
      this.emit('game-turn', { conv, msg });
    }
    return true;
  }

  gameMove(conv, msgId, move) {
    const msg = this.store.getMessage(conv, msgId);
    if (!msg || msg.kind !== 'game') throw new Error('Game not found');
    const g = msg.game;
    const n = g.moves.length;
    // Time spent thinking about this move, measured here.
    const spent = g.clock ? Date.now() - (g.at || msg.ts) : undefined;
    if (g.clock && move && !move.timeout && !move.draw) {
      const r = Games.replay(g.type, g.moves, g);
      const me = g.players.indexOf(this.id);
      if (r.clock && r.clock.running === me && r.clock.left[me] - spent <= 0) {
        this.gameMove(conv, msgId, { timeout: true });
        throw new Error('Your time is up');
      }
    }
    if (!this._applyGameMove(conv, msg, this.id, move, n, spent)) throw new Error('That move is not allowed');
    this._sendMeta(conv, { type: 'game-move', id: msgId, m: move, n, ...(spent !== undefined ? { t: spent } : {}) });
  }

  // ------------------------------------------------------------------ scheduled messages
  scheduleMessage(conv, text, at, { urgent } = {}) {
    const t = String(text || '').trim();
    if (!t) throw new Error('Message cannot be empty');
    const when = Number(at);
    if (!when || when < Date.now() - 60000) throw new Error('Choose a time in the future');
    const item = { id: uuid(), conv, text: t.slice(0, MAX_TEXT), at: when, urgent: !!urgent, created: Date.now() };
    this.scheduled.push(item);
    this.scheduled.sort((a, b) => a.at - b.at);
    this.store.set('scheduled', this.scheduled);
    this.emit('scheduled', this.scheduled);
    return item;
  }

  cancelScheduled(id) {
    this.scheduled = this.scheduled.filter((s) => s.id !== id);
    this.store.set('scheduled', this.scheduled);
    this.emit('scheduled', this.scheduled);
  }

  _runScheduled() {
    const now = Date.now();
    const due = this.scheduled.filter((s) => s.at <= now);
    if (!due.length) return;
    this.scheduled = this.scheduled.filter((s) => s.at > now);
    this.store.set('scheduled', this.scheduled);
    for (const s of due) {
      try {
        this.sendText(s.conv, s.text, { urgent: s.urgent });
      } catch (err) {
        this.emit('warning', `Scheduled message failed: ${err.message}`);
      }
    }
    this.emit('scheduled', this.scheduled);
  }

  // ------------------------------------------------------------------ screen sharing and call signalling
  sendRtc(peerId, sid, data) {
    this._sendNow(peerId, { type: 'rtc', sid, data });
  }

  // Adds a call to this PC's chat history. Each PC records its own view of
  // the call, so nothing is sent over the network.
  logCall(conv, { video = false, outgoing = false, duration = 0, missed = false, declined = false, peerId } = {}) {
    const type = this._convType(conv);
    const from = outgoing ? this.id : (peerId || conv);
    const peer = this.peers.get(from);
    const msg = {
      id: uuid(),
      from,
      fromName: outgoing ? this.config.name : (peer && peer.name) || 'Unknown',
      ts: Date.now(),
      kind: 'call',
      text: '',
      status: outgoing ? 'delivered' : 'received',
      read: outgoing || !missed,
      call: { video: !!video, outgoing: !!outgoing, duration: Math.max(0, Math.round(duration)), missed: !!missed, declined: !!declined },
    };
    this.store.addMessage(conv, msg);
    this._bumpConv(conv, type, msg, !outgoing && missed);
    this.emit('message', { conv, msg, isNew: true });
    return msg;
  }

  // ------------------------------------------------------------------ app updates shared between PCs
  fetchUpdate(peerId, dest, { fs: ofs = fs, onProgress } = {}) {
    return this.files.fetchUpdate(peerId, dest, ofs, onProgress);
  }

  // ------------------------------------------------------------------ groups
  createGroup(name, memberIds) {
    const members = [...new Set([this.id, ...memberIds.filter((m) => this.peers.has(m))])];
    if (members.length < 2) throw new Error('Choose at least one person for the group');
    const g = { id: uuid(), name: String(name || '').trim().slice(0, 80) || 'New group', members };
    this.groups[g.id] = g;
    this.store.touch('groups');
    this.emit('groups', Object.values(this.groups));
    const conv = `g:${g.id}`;
    this._sendMsg(conv, { kind: 'system', text: `${this.config.name} created the group "${g.name}"` });
    return conv;
  }

  updateGroup(groupId, { name, addMembers = [] }) {
    const g = this.groups[groupId];
    if (!g) throw new Error('Group not found');
    const before = new Set(g.members);
    const added = addMembers.filter((m) => !before.has(m) && this.peers.has(m));
    if (name && name.trim()) g.name = name.trim().slice(0, 80);
    g.members.push(...added);
    this.store.touch('groups');
    this.emit('groups', Object.values(this.groups));
    const names = added.map((m) => this.peers.get(m).name);
    const text = names.length
      ? `${this.config.name} added ${names.join(', ')}`
      : `${this.config.name} renamed the group to "${g.name}"`;
    this._sendMsg(`g:${groupId}`, { kind: 'system', text });
  }

  leaveGroup(groupId) {
    const g = this.groups[groupId];
    if (!g) return;
    const conv = `g:${groupId}`;
    const recipients = g.members.filter((m) => m !== this.id);
    g.members = recipients;
    this._sendMsg(conv, { kind: 'system', text: `${this.config.name} left the group` }, recipients);
    delete this.groups[groupId];
    delete this.convs[conv];
    this.store.touch('groups');
    this.store.touch('conversations');
    this.emit('groups', Object.values(this.groups));
  }

  // ------------------------------------------------------------------ profile / settings
  setProfile({ name, dept, status }) {
    if (typeof name === 'string' && name.trim()) this.config.name = name.trim().slice(0, 60);
    if (typeof dept === 'string') this.config.dept = dept.trim().slice(0, 60);
    if (['online', 'away', 'busy'].includes(status)) this.config.status = status;
    this.store.touch('config');
    this._announcePresence();
    this.emit('me', this.getState().me);
  }

  // Every file and folder shared in one chat, newest first (the chat's Files tab).
  chatFiles(conv) {
    return this.store.messages(conv, { limit: 1e9 })
      .filter((m) => m.kind === 'file' && m.file && !m.file.voice && !m.deleted)
      .reverse()
      .slice(0, 3000)
      .map((m) => ({ id: m.id, conv, from: m.from, fromName: m.fromName, ts: m.ts, file: { ...m.file } }));
  }

  // Files received from others that were downloaded or are downloading, like a
  // browser's download list, newest first.
  downloads() {
    const out = [];
    const since = this.settings.downloadsClearedAt || 0;
    for (const conv of Object.keys(this.convs)) {
      for (const m of this.store.messages(conv, { limit: 1e9 })) {
        if (m.kind !== 'file' || !m.file || m.file.voice || m.deleted || m.from === this.id) continue;
        const f = m.file;
        if (!['downloading', 'done', 'failed'].includes(f.state)) continue;
        const at = f.doneAt || m.ts;
        if (at <= since && f.state !== 'downloading') continue;
        out.push({ id: m.id, conv, from: m.from, fromName: m.fromName, ts: m.ts, at, file: { ...f } });
      }
    }
    out.sort((a, b) => b.at - a.at);
    return out.slice(0, 1000);
  }

  setSettings(patch) {
    for (const [k, v] of Object.entries(patch || {})) {
      if (k in this.config.settings) this.config.settings[k] = v;
    }
    this.store.touch('config');
    return this.settings;
  }
}

module.exports = { Messenger, preview };
