/* MQTT chat web client core — same protocol as Python POC / KMP shared.
 * Browser: globals mqtt + sodium. Node test: inject via ChatCore.create({mqtt, sodium}).
 * No secret in this file: broker creds arrive sealed after server auth. */
(function (global) {
  "use strict";
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64e = (b) => btoa(String.fromCharCode(...new Uint8Array(b)));
  const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  function canon(obj) {
    if (obj === null || typeof obj !== "object") return JSON.stringify(obj);
    if (Array.isArray(obj)) return "[" + obj.map(canon).join(",") + "]";
    return "{" + Object.keys(obj).sort().map((k) => JSON.stringify(k) + ":" + canon(obj[k])).join(",") + "}";
  }

  async function hkdfAesKey(shared, info) {
    const subtle = global.crypto.subtle;
    const base = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    return subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode(info) },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }

  class ChatCore {
    constructor({ mqtt, sodium, namespace = "", onEvent = () => {} }) {
      this.mqtt = mqtt; this.sodium = sodium; this.ns = namespace; this.onEvent = onEvent;
      this.inbox = []; this.waiters = [];
      this.rooms = {}; this.peers = {}; this.history = {};
    }
    static async create(opts) { await opts.sodium.ready; return new ChatCore(opts); }
    t(s) { return this.ns + s; }

    newIdentity() {
      const s = this.sodium;
      const sign = s.crypto_sign_keypair();
      const xPriv = s.randombytes_buf(32);
      const xPub = s.crypto_scalarmult_base(xPriv);
      this.identity = { edPub: sign.publicKey, edPriv: sign.privateKey, xPub, xPriv };
      return this.identity;
    }
    exportIdentity() {
      return { edPub: b64e(this.identity.edPub), edPriv: b64e(this.identity.edPriv),
               xPub: b64e(this.identity.xPub), xPriv: b64e(this.identity.xPriv), userId: this.userId };
    }
    importIdentity(d) {
      this.identity = { edPub: b64d(d.edPub), edPriv: b64d(d.edPriv),
                        xPub: b64d(d.xPub), xPriv: b64d(d.xPriv) };
      this.userId = d.userId;
    }
    async fingerprint() {
      const h = await global.crypto.subtle.digest("SHA-256", this.identity.edPub);
      return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
    }
    sign(obj) { return b64e(this.sodium.crypto_sign_detached(enc.encode(canon(obj)), this.identity.edPriv)); }
    verify(edPubB64, obj, sigB64) {
      try { return this.sodium.crypto_sign_verify_detached(b64d(sigB64), enc.encode(canon(obj)), b64d(edPubB64)); }
      catch { return false; }
    }
    async sealTo(recipientXPubB64, plaintext) {
      const s = this.sodium, ephPriv = s.randombytes_buf(32);
      const shared = s.crypto_scalarmult(ephPriv, b64d(recipientXPubB64));
      const key = await hkdfAesKey(shared, "mqtt-chat-seal-v1");
      const nonce = global.crypto.getRandomValues(new Uint8Array(12));
      const ct = await global.crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, plaintext);
      return { eph: b64e(s.crypto_scalarmult_base(ephPriv)), nonce: b64e(nonce), ct: b64e(ct) };
    }
    async openSealed(sealed) {
      const shared = this.sodium.crypto_scalarmult(this.identity.xPriv, b64d(sealed.eph));
      const key = await hkdfAesKey(shared, "mqtt-chat-seal-v1");
      return new Uint8Array(await global.crypto.subtle.decrypt(
        { name: "AES-GCM", iv: b64d(sealed.nonce) }, key, b64d(sealed.ct)));
    }

    _dispatch(obj) {
      const i = this.waiters.findIndex((w) => w.pred(obj));
      if (i >= 0) { const [w] = this.waiters.splice(i, 1); w.resolve(obj); }
      else this.inbox.push(obj);
      this.onEvent(obj);
    }
    _wait(pred, timeoutMs = 20000) {
      const i = this.inbox.findIndex(pred);
      if (i >= 0) return Promise.resolve(this.inbox.splice(i, 1)[0]);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve }; this.waiters.push(w);
        setTimeout(() => reject(new Error("等不到 server 回應：檢查 namespace 是否與 server 一致、server 是否在線")), timeoutMs);
      });
    }
    _connect(url, opts = {}) {
      return new Promise((resolve, reject) => {
        const c = this.mqtt.connect(url, { clean: true, connectTimeout: 15000, ...opts });
        c.on("connect", () => resolve(c));
        c.on("error", reject);
      });
    }

    /** initUrl e.g. wss://broker.emqx.io:8084/mqtt ; serverEdPubB64 pinned. */
    async connectInit(initUrl, serverEdPubB64) {
      this.fp = await this.fingerprint();
      this.init = await this._connect(initUrl, { clientId: "chat-web-" + this.fp });
      this.init.on("message", (topic, payload) => {
        const obj = JSON.parse(payload.toString());
        if (topic === this.t("chat/v1/announce")) obj.type = "announce";
        this._dispatch(obj);
      });
      await this.init.subscribeAsync([this.t("chat/v1/announce"), this.t(`chat/v1/ctl/${this.fp}/in`)], { qos: 1 });
      const ann = await this._wait((m) => m.type === "announce");
      const { sig, type, ...core } = ann;
      if (!this.verify(serverEdPubB64, core, sig)) throw new Error("announcement signature invalid");
      if (ann.exp < Date.now() / 1000) throw new Error("announcement expired");
      this.announcement = ann;
      return ann;
    }
    _sendInit(req) { req.sig = this.sign(req); this.init.publish(this.t("chat/v1/server/inbox"), JSON.stringify(req), { qos: 1 }); }
    _sendReal(req) { req.sig = this.sign(req); this.real.publish(this.t("chat/v1/server/inbox"), JSON.stringify(req), { qos: 1 }); }

    async register(invite, nickname) {
      this.nickname = nickname;
      this._sendInit({ type: "register", invite, nickname,
        ed_pub: b64e(this.identity.edPub), x_pub: b64e(this.identity.xPub) });
      const resp = await this._wait((m) => ["registered", "error"].includes(m.type));
      if (resp.type === "error") throw new Error(resp.error);
      this.userId = resp.user_id;
      return this.userId;
    }

    /** wssPort: broker real WebSocket TLS port (EMQX Cloud 8084). */
    async login(wssPort = 8084) {
      this._sendInit({ type: "login_req", user_id: this.userId, fp: this.fp });
      const ch = await this._wait((m) => ["challenge", "error"].includes(m.type));
      if (ch.type === "error") throw new Error(ch.error);
      this._sendInit({ type: "login_resp", user_id: this.userId, fp: this.fp, nonce: ch.nonce });
      let creds = await this._wait((m) => ["broker_creds", "broker_creds_sealed", "error"].includes(m.type));
      if (creds.type === "error") throw new Error(creds.error);
      if (creds.type === "broker_creds_sealed") creds = JSON.parse(dec.decode(await this.openSealed(creds.sealed)));
      const url = `${creds.tls === false ? "ws" : "wss"}://${creds.host}:${creds.ws_port || wssPort}/mqtt`;
      this.real = await this._connect(url, {
        clientId: `chat-web-${this.userId}-${this.fp}`,
        username: creds.username, password: creds.password });
      this.real.on("message", (topic, payload) => this._onReal(JSON.parse(payload.toString())));
      await this.real.subscribeAsync(this.t(`chat/v1/ctl/${this.userId}/in`), { qos: 1 });
      return creds;
    }

    async _onReal(obj) {
      if (obj.type === "room_key") {
        const roomKey = await this.openSealed(obj.sealed_key);
        this.rooms[obj.room_id] = { name: obj.room_name, kind: obj.kind || "group", key: roomKey,
          dmWith: obj.kind === "dm" ? obj.from : undefined };
        for (const m of obj.members) this.peers[m.user_id] = m;
        await this.real.subscribeAsync(this.t(`chat/v1/room/${obj.room_id}`), { qos: 1 });
        this._dispatch(obj);
      } else if (obj.type === "ack") {
        const p = (this.pending ||= {})[obj.msg_id];
        if (p) p.awaiting.delete(obj.from);
        this._dispatch(obj);
      } else if (obj.type === "chat") {
        if (obj.sender === this.userId) return;
        const peer = this.peers[obj.sender], room = this.rooms[obj.room_id];
        if (!peer || !room) return;
        const { sig, ...core } = obj;
        if (!this.verify(peer.ed_pub, core, sig)) return;
        const ack = { type: "ack", msg_id: obj.msg_id, room_id: obj.room_id, from: this.userId };
        ack.sig = this.sign(ack);
        this.real.publish(this.t(`chat/v1/ctl/${obj.sender}/in`), JSON.stringify(ack), { qos: 1 });
        if ((this.seen ||= new Set()).has(obj.msg_id)) return;
        this.seen.add(obj.msg_id);
        const key = await global.crypto.subtle.importKey("raw", room.key, "AES-GCM", false, ["decrypt"]);
        const pt = await global.crypto.subtle.decrypt(
          { name: "AES-GCM", iv: b64d(obj.nonce), additionalData: enc.encode(obj.room_id) }, key, b64d(obj.ct));
        const text = dec.decode(pt);
        (this.history[obj.room_id] ||= []).push({ sender: obj.sender, text, ts: obj.ts });
        this._dispatch({ ...obj, text });
      } else this._dispatch(obj);
    }

    async createRoom(name) {
      this._sendReal({ type: "create_room", user_id: this.userId, fp: this.fp, name });
      const resp = await this._wait((m) => ["room_created", "error"].includes(m.type));
      if (resp.type === "error") throw new Error(resp.error);
      this.rooms[resp.room_id] = { name, key: global.crypto.getRandomValues(new Uint8Array(32)) };
      await this.real.subscribeAsync(this.t(`chat/v1/room/${resp.room_id}`), { qos: 1 });
      return resp.room_id;
    }
    async addMember(roomId, targetUserId) {
      this._sendReal({ type: "add_member", user_id: this.userId, fp: this.fp,
        room_id: roomId, target_user_id: targetUserId });
      const resp = await this._wait((m) => ["member_added", "error"].includes(m.type));
      if (resp.type === "error") throw new Error(resp.error);
      for (const m of resp.members) this.peers[m.user_id] = m;
      const room = this.rooms[roomId];
      for (const m of resp.members) {
        if (m.user_id === this.userId) continue;
        const pkg = { type: "room_key", room_id: roomId, room_name: room.name, from: this.userId,
          sealed_key: await this.sealTo(m.x_pub, room.key), members: resp.members };
        pkg.sig = this.sign(pkg);
        this.real.publish(this.t(`chat/v1/ctl/${m.user_id}/in`), JSON.stringify(pkg), { qos: 1 });
      }
    }
    async searchUsers(query) {
      this._sendReal({ type: "search_users", user_id: this.userId, fp: this.fp, query });
      const resp = await this._wait((m) => ["search_results", "error"].includes(m.type));
      if (resp.type === "error") throw new Error(resp.error);
      return resp.users;
    }
    /** 1-1 chat: server creates/reuses a background two-person room. */
    async openDm(targetUserId) {
      this._sendReal({ type: "open_dm", user_id: this.userId, fp: this.fp, target_user_id: targetUserId });
      const resp = await this._wait((m) => ["dm_opened", "error"].includes(m.type));
      if (resp.type === "error") throw new Error(resp.error);
      for (const m of resp.members) this.peers[m.user_id] = m;
      if (!this.rooms[resp.room_id]) {
        this.rooms[resp.room_id] = { name: "", kind: "dm", dmWith: targetUserId,
          key: global.crypto.getRandomValues(new Uint8Array(32)) };
        await this.real.subscribeAsync(this.t(`chat/v1/room/${resp.room_id}`), { qos: 1 });
        for (const m of resp.members) {
          if (m.user_id === this.userId) continue;
          const pkg = { type: "room_key", room_id: resp.room_id, room_name: "", kind: "dm",
            from: this.userId, sealed_key: await this.sealTo(m.x_pub, this.rooms[resp.room_id].key),
            members: resp.members };
          pkg.sig = this.sign(pkg);
          this.real.publish(this.t(`chat/v1/ctl/${m.user_id}/in`), JSON.stringify(pkg), { qos: 1 });
        }
      }
      return resp.room_id;
    }
    async sendText(roomId, text) {
      const room = this.rooms[roomId];
      const key = await global.crypto.subtle.importKey("raw", room.key, "AES-GCM", false, ["encrypt"]);
      const nonce = global.crypto.getRandomValues(new Uint8Array(12));
      const ct = await global.crypto.subtle.encrypt(
        { name: "AES-GCM", iv: nonce, additionalData: enc.encode(roomId) }, key, enc.encode(text));
      const env = { type: "chat", msg_id: [...global.crypto.getRandomValues(new Uint8Array(16))]
          .map((b) => b.toString(16).padStart(2, "0")).join(""),
        room_id: roomId, sender: this.userId, ts: Math.floor(Date.now() / 1000),
        nonce: b64e(nonce), ct: b64e(ct) };
      env.sig = this.sign(env);
      this.real.publish(this.t(`chat/v1/room/${roomId}`), JSON.stringify(env), { qos: 1 });
      // app-layer ack/retry (broker QoS1 delivery observed lossy on EMQX Serverless WSS)
      const awaiting = new Set(Object.keys(this.peers).filter((u) => u !== this.userId));
      (this.pending ||= {})[env.msg_id] = { env, awaiting };
      let tries = 0;
      const timer = setInterval(() => {
        const p = this.pending[env.msg_id];
        if (!p || p.awaiting.size === 0 || ++tries > 5) { clearInterval(timer); return; }
        this.real.publish(this.t(`chat/v1/room/${roomId}`), JSON.stringify(env), { qos: 1 });
      }, 3000);
      (this.history[roomId] ||= []).push({ sender: this.userId, text, ts: env.ts });
      return env.msg_id;
    }
  }
  global.ChatCore = ChatCore;
  if (typeof module !== "undefined") module.exports = { ChatCore, canon };
})(typeof window !== "undefined" ? window : globalThis);
