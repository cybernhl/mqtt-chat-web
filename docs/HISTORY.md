# mqtt-chat-web 開發沿革

## 開發思考沿革

- 2026-12-25：委託規劃 MQTT relay 式聊天。init broker 引導、broker real 分發、
  server（mqtt client1）做身份驗證與分發、client 拿到 broker real 後登入/註冊、
  認證後直接溝通；初代單 server，後續備援與自動上線。
- 2026-12-26：分發機制定版 B+C（server 簽章公告 broker real＋邀請碼/QR 首次綁定）；
  帳號用金鑰身分＋邀請碼首次綁定（之後可能改，先做初版）；
  離線訊息初代不存 server、第二期 inbox；client/server 都用 SQLite；一對多群組；
  server 在 Sit 私有網路/手機內。公開 web client 無 secret 鐵律。
  Python POC 先行驗證（本機雙 broker demo、relay broker real、web interop 皆 ALL PASS），
  再移植指定語言（KMP/CMP、web JS），原語同規格多實作靠 interop 保證不寫歪。
  EMQX Serverless WSS 遞送偶有遺失 -> app 層 ack/retry（簽章 ack、3 秒重送同 msg_id、
  最多 5 次、接收端去重）。
- 2026-12-27：拆四個 repo（core/server/client/web，先全 public 方便 Actions 審查）；
  core 先 git submodule 搭配、之後改套件發布。
  每個 repo 先放 Python POC 與本沿革紀錄，再更新指定語言實作。
  client 聊天先文字；圖片後加，初步想法：圖片轉 base64 放進 E2EE envelope
  （type=image、mime、寬高、base64 密文），小圖先行並設大小上限，
  大圖之後再做分片或外部儲存＋雜湊引用，避免 MQTT 大 payload。
- 2026-12-27：Pages 由 Sit 啟用 main/root 直接部署（https://cybernhl.github.io/mqtt-chat-web/ 已上線），
  移除 deploy-pages workflow 避免與 branch 部署衝突造成失敗 run。
