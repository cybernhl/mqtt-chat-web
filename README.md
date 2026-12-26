# mqtt-chat-web

MQTT 聊天網頁版 client（GitHub Pages）。公開頁面無 secret：
init broker 地址、server 公鑰、protocol 而已；憑證逐人短效、邀請碼一次性綁定。
core.js 與 Python/KMP 同一套 protocol（公告驗簽、邀請註冊、challenge 登入、
密封憑證、room key 包裹、群訊息 E2EE、ack/retry）。
