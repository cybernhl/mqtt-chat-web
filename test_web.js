/* Node interop test for web core.js against Python server + relay broker real. */
const fs = require("fs");
const mqtt = require("mqtt");
const sodium = require("libsodium-wrappers");
const { ChatCore } = require("./core.js");

(async () => {
  const cfg = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const core = await ChatCore.create({ mqtt, sodium, namespace: cfg.ns });
  core.newIdentity();
  const ann = await core.connectInit("wss://broker.emqx.io:8084/mqtt", cfg.server_pub);
  console.log("PASS web announcement verified, broker_real=" + ann.broker_real.host);
  const uid = await core.register(cfg.invite, "WebUser");
  console.log("USERID " + uid);
  await core.login(8084);
  console.log("PASS web login, sealed creds, WSS to broker real");
  await core._wait((m) => m.type === "room_key", 30000);
  console.log("PASS web received wrapped room key");
  await new Promise((r) => setTimeout(r, 2000));
  await core.sendText(cfg.room_id, "web client 訊息");
  const got = await core._wait((m) => m.type === "chat", 30000);
  if (got.text !== "Python Alice 回覆") throw new Error("bad reply: " + got.text);
  console.log("PASS web decrypted Python client group message");
  console.log("ALL PASS (web core)");
  process.exit(0);
})().catch((e) => { console.error("FAIL", e); process.exit(1); });
