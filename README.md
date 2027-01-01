# 摸文風聯 | MKVillage 麻雀聯賽系統 (2027)

私人麻雀聯賽計分網站及 2027 空白 Excel 範本。

## 2027 賽季計分規則（強化方案 B）
- **出勤底分**：每出賽 1 圈 `+4 分`
- **番數分（達標門檻 45%）**：
  - 正番（總番數 ≥ 0）：未達 45% 按 `出賽率 / 45%` 折讓；達標後加乘 `1 + (出賽率 - 45%)`
  - 負番（總番數 < 0）：未達 45% 照扣；達標後享常客護盾 `MAX(0.5, 1 - (出賽率 - 45%))`
- **金額換算**：`HKD = 總番數 / 3`

## 2027 初始名單（8 人）
`Bao`、`Kwan`、`Terrance`、`John Choi`、`Him`、`Harry`、`Jo9`、`青雲哥`（支援於網站內隨時新增玩家與更改所屬球隊）。

## 連接 `mkvillage.com`（Cloudflare 免費 Worker 代理）
1. 登入 Cloudflare Dashboard → **Workers & Pages** → **Create Worker**
2. 貼上以下程式碼並部署：

```javascript
export default {
  async fetch(request) {
    const url = new URL(request.url);
    const target = new URL('https://mkv-mj-league-380215696575.asia-south1.run.app');
    target.pathname = url.pathname;
    target.search = url.search;
    return fetch(new Request(target.toString(), {
      method: request.method,
      headers: request.headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      redirect: 'manual',
    }));
  },
};
```

3. 於 Cloudflare 域名 `mkvillage.com` → **Workers Routes** 新增路由：`mkvillage.com/*` 及 `www.mkvillage.com/*`，綁定至該 Worker 即可免費使用 HTTPS 與 Google 登入。

## 2027 Excel 檔案
專案根目錄附有 [MKV_MJ_2027.xlsx](./MKV_MJ_2027.xlsx)（保留原格式、已套用強化方案 B 45% 公式、隱藏球隊名單及保留番表）。
