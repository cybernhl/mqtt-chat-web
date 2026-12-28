/* Public deployment config — NOT secrets. Server public key is public by
 * design (clients pin it to verify announcements). Never put invite codes,
 * broker credentials, or private keys here: this file is served publicly. */
window.CHAT_CONFIG = {
  initUrl: "wss://broker.emqx.io:8084/mqtt",
  namespace: "mqtt-chat-test/",
  serverPub: "Udl/8Fvq7+32Xom6od1pMGS+i50mfglv7MmHQwm+zsg=",
};
