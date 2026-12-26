"""Interop: Python server+Alice (relay broker real) <-> Node web core.js client."""
import json, os, secrets, shutil, subprocess, sys, threading, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import chat_proto
from chat_proto import Server, Client, b64e
from poc_relay_broker import load_env

def main():
    env = load_env("~/.config/relay/emqx.env")
    real = (env["RELAY_EXTERNAL_BROKER_HOST"], int(env["RELAY_EXTERNAL_BROKER_PORT"]))
    init = ("broker.emqx.io", 8883)
    chat_proto.NS = f"chatpoc-{secrets.token_hex(4)}/"
    run = os.path.join(os.path.dirname(os.path.abspath(__file__)), "run-interop")
    shutil.rmtree(run, ignore_errors=True); os.makedirs(run)
    server = Server(os.path.join(run, "server.db"), init, real,
                    env["RELAY_EXTERNAL_BROKER_SERVER_USERNAME"],
                    env["RELAY_EXTERNAL_BROKER_SERVER_PASSWORD"],
                    init_tls=True, real_tls=True,
                    external_real=(env["RELAY_EXTERNAL_BROKER_CLIENT_USERNAME"],
                                   env["RELAY_EXTERNAL_BROKER_CLIENT_PASSWORD"]))
    server.start()
    stop = threading.Event()
    def republish():
        while not stop.wait(3): server.publish_announcement()
    threading.Thread(target=republish, daemon=True).start()

    alice = Client(os.path.join(run, "Alice.db"), init, b64e(server.identity.ed_pub), init_tls=True)
    alice.connect_init(); alice.register(server.create_invite(), "Alice"); alice.login()
    room = alice.create_room("web interop 群")
    print(f"PASS python Alice + room {room}")

    cfg = {"ns": chat_proto.NS, "server_pub": b64e(server.identity.ed_pub),
           "invite": server.create_invite(), "room_id": room}
    cfg_path = os.path.join(run, "cfg.json"); json.dump(cfg, open(cfg_path, "w"))
    node = subprocess.Popen(["node", os.path.expanduser("~/workspace/mqtt-chat/web/test_web.js"), cfg_path],
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    web_uid = None
    for line in node.stdout:
        print("[web]", line.rstrip())
        if line.startswith("USERID "):
            web_uid = line.split()[1]
        if "PASS web login" in line and web_uid:
            alice.add_member(room, web_uid)
            print("PASS python Alice added web user to group")
        if "web client" in line or line.startswith("PASS web received"):
            pass
        # reply once web message arrives (checked below via alice inbox thread)
        if web_uid and not getattr(main, "replied", False):
            try:
                got = alice._wait(lambda m: m.get("type") == "chat", timeout=1)
                assert got["text"] == "web client 訊息", got
                print("PASS python decrypted web client group message")
                alice.send_text(room, "Python Alice 回覆")
                threading.Timer(5, lambda: alice.send_text(room, "Python Alice 回覆")).start()
                main.replied = True
            except TimeoutError:
                pass
    rc = node.wait(); stop.set()
    assert rc == 0, f"node exit {rc}"
    print("ALL PASS (python <-> web interop)")

if __name__ == "__main__":
    main()
