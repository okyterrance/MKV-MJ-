# MK Village

私人朋友積分平台（JPMorganChase 風格設計、支援 iOS 與桌面瀏覽器、4 位數字 PIN 登入）。

## 架構概覽（已為日後整合模組預留結構）

```text
├── server.js               # Express 伺服器：4 位數 PIN 驗證、HttpOnly Session、Firestore Admin API
├── firestore.rules         # 鎖定直連（僅伺服器端 firebase-admin 讀寫）
├── src/
│   ├── main.js             # PIN 登入鎖屏、主控路由與模組切換
│   ├── api.js              # API 請求封裝
│   ├── scoring.js          # 麻雀分數與牌局統計引擎 + Excel 匯出
│   ├── styles.css          # JPMorganChase 單一暖銅色系與無橫向捲動樣式
│   └── modules/
│       ├── hub.js          # 登入後兩格主選單（麻雀計分 / 英雄聯盟計分）
│       ├── mahjong.js      # 麻雀計分完整模組（排名、牌局統計、入番數、番表、設定）
│       └── lol.js          # 英雄聯盟計分模組預留位（方便日後直接整合）
└── MKV_MJ_2027.xlsx        # 2027 空白 Excel 範本
```

## 初始 4 位數 PIN 碼
- 預設初始 PIN：**`2027`**（登入後可於「麻雀計分 → 設定」隨時更改為任意 4 位數字，伺服器會以加鹽 scrypt 雜湊儲存並附防暴力破解限速）。

## 麻雀計分公式（2027）
- **出勤底分**：每出賽 1 圈 `+4 分`
- **番數調整分（門檻 45%）**：
  - 正番（≥ 0）：未達 45% = `(番數 ÷ 10) × (出賽率 ÷ 45%)`；達標 = `(番數 ÷ 10) × (1 + 出賽率 - 45%)`
  - 負番（< 0）：未達 45% = `番數 ÷ 10`；達標 = `(番數 ÷ 10) × MAX(0.5, 1 - (出賽率 - 45%))`
- **金額換算**：`HKD = 番數 ÷ 3`
- **牌局統計（純統計，不計入分數）**：每圈可同步記錄每名玩家的 **食糊、自摸、出衝、特別賞罰** 次數。

## 連接 `mkvillage.com`（Cloudflare 免費 Worker 代理）
1. 登入 Cloudflare → **Workers & Pages** → **Create Worker**（例如 `mkv-proxy`）
2. 貼上以下程式碼並部署：

```javascript
const ORIGIN = 'https://mkv-mj-league-380215696575.asia-south1.run.app';

export default {
  async fetch(request) {
    const incomingUrl = new URL(request.url);
    const targetUrl = new URL(ORIGIN);
    targetUrl.pathname = incomingUrl.pathname;
    targetUrl.search = incomingUrl.search;

    const headers = new Headers(request.headers);
    headers.set('Host', targetUrl.host);
    headers.set('X-Forwarded-Host', incomingUrl.host);
    headers.set('X-Forwarded-Proto', 'https');

    const upstreamRes = await fetch(targetUrl.toString(), {
      method: request.method,
      headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      redirect: 'manual',
    });

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: upstreamRes.headers,
    });
  },
};
```

3. 於 Cloudflare 域名 `mkvillage.com` → **Workers Routes** 加入 `mkvillage.com/*` 與 `www.mkvillage.com/*` 指向該 Worker。
