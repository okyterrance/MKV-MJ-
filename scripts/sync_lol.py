#!/usr/bin/env python3
"""
MK Village — ARAM: Mayhem (KIWI) Local LCU Sync Script
Zero external dependencies (Python 3 stdlib only).
Connects to the local League of Legends client (LCU API), reads the tracked
roster from MK Village, fetches new ARAM: Mayhem (gameMode=KIWI / queueId=2400)
matches with full 10-player stats, items, and augments, and pushes them to
MK Village with automatic gameId deduplication.
"""

import argparse
import base64
import datetime
import json
import os
import re
import ssl
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_MKV_URL = os.environ.get("MKV_URL", "https://mkvillage.com").rstrip("/")
DEFAULT_SYNC_TOKEN = os.environ.get("MKV_SYNC_TOKEN", "").strip()
HK_TZ = datetime.timezone(datetime.timedelta(hours=8))

LCU_SSL_CTX = ssl._create_unverified_context()


def find_lcu_credentials():
    candidates = [
        "/Applications/League of Legends.app/Contents/LoL/lockfile",
        os.path.expanduser("~/Applications/League of Legends.app/Contents/LoL/lockfile"),
        r"C:\Riot Games\League of Legends\lockfile",
        r"D:\Riot Games\League of Legends\lockfile",
    ]
    for path in candidates:
        if os.path.exists(path):
            try:
                raw = open(path, "r", encoding="utf-8").read().strip()
                parts = raw.split(":")
                if len(parts) >= 4 and parts[2].isdigit():
                    return parts[2], parts[3]
            except OSError:
                pass

    # Fallback: scan running process args on macOS / Linux
    try:
        out = subprocess.check_output(["ps", "-Ax", "-o", "args"], text=True, stderr=subprocess.DEVNULL)
        for line in out.splitlines():
            if "LeagueClientUx" in line and "--app-port=" in line and "--remoting-auth-token=" in line:
                port_m = re.search(r"--app-port=(\d+)", line)
                tok_m = re.search(r"--remoting-auth-token=([\w-]+)", line)
                if port_m and tok_m:
                    return port_m.group(1), tok_m.group(1)
    except Exception:
        pass

    raise RuntimeError("搵唔到運行中嘅《英雄聯盟》客戶端，請先開啟並登入 LoL 客戶端再重試。")


def lcu_get(port, token, endpoint):
    auth = base64.b64encode(f"riot:{token}".encode("utf-8")).decode("ascii")
    req = urllib.request.Request(
        f"https://127.0.0.1:{port}{endpoint}",
        headers={"Authorization": f"Basic {auth}", "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, context=LCU_SSL_CTX, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _curl_json(url, method="GET", headers=None, payload=None, timeout=30):
    cmd = ["curl", "-sSL", "--fail-with-body", "--max-time", str(timeout), "-X", method]
    for k, v in (headers or {}).items():
        cmd.extend(["-H", f"{k}: {v}"])
    input_bytes = None
    if payload is not None:
        input_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        cmd.extend(["--data-binary", "@-"])
    cmd.append(url)
    proc = subprocess.run(cmd, input=input_bytes, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    out = proc.stdout.decode("utf-8", errors="replace").strip()
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"curl 請求失敗 ({proc.returncode}): {(out or err)[:200]}")
    return json.loads(out) if out else {}


def _is_ssl_cert_error(exc):
    msg = str(exc)
    if "CERTIFICATE_VERIFY_FAILED" in msg or "unable to get local issuer certificate" in msg:
        return True
    reason = getattr(exc, "reason", None)
    return isinstance(reason, ssl.SSLError)


def mkv_request(base_url, sync_token, path, method="GET", payload=None):
    url = f"{base_url.rstrip('/')}{path}"
    headers = {
        "Authorization": f"Bearer {sync_token}",
        "Accept": "application/json",
        "User-Agent": "MKV-LoL-Sync/1.0",
    }
    data = None
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"MK Village API 錯誤 ({e.code}): {body[:200]}") from e
    except Exception as e:
        if _is_ssl_cert_error(e):
            return _curl_json(url, method=method, headers=headers, payload=payload, timeout=30)
        raise


def normalize_rarity(raw):
    val = str(raw or "").strip().lower()
    if val in ("kprismatic", "prismatic", "2"):
        return "prismatic"
    if val in ("kgold", "gold", "1"):
        return "gold"
    if val in ("ksilver", "silver", "0"):
        return "silver"
    if val in ("keventchoice", "eventchoice", "4"):
        return "prismatic"
    return "silver"


def detect_transmute(name, alias=""):
    combined = f"{name} {alias}".lower()
    is_transmute = ("質變" in str(name)) or ("质变" in str(name)) or ("transmute" in combined)
    if not is_transmute:
        return False, ""
    if ("稜鏡" in str(name)) or ("棱镜" in str(name)) or ("prismatic" in combined):
        return True, "prismatic"
    if ("大混亂" in str(name)) or ("混沌" in str(name)) or ("chaos" in combined):
        return True, "chaos"
    if ("金" in str(name)) or ("gold" in combined):
        return True, "gold"
    if ("銀" in str(name)) or ("silver" in combined):
        return True, "silver"
    return True, "other"


# Known completed Enchanter / Heal-Shield / Utility Support item base IDs (id % 10000)
# Deliberately excludes pure Tank items so Blitzcrank / tank supports do not count.
SUPPORT_ITEM_BASE_IDS = {
    6617,  # 月之石再生裝置 (Moonstone Renewer)
    3504,  # 熾灼魔器 (Ardent Censer)
    6616,  # 流水之杖 (Staff of Flowing Water)
    3107,  # 贖罪神石 (Redemption)
    3222,  # 米凱爾的祝福 (Mikael's Blessing)
    6620,  # 希利亞的迴響 (Echoes of Helia)
    6621,  # 黎明核心 (Dawncore)
    2065,  # 蘇瑞亞的戰歌 (Shurelya's Battlesong)
    4005,  # 帝王命令 (Imperial Mandate)
    4011,  # 花曉之劍 / 破曉之劍 (Sword of Blossoming Dawn)
}


def detect_support_item(item_id, name="", description="", price_total=0):
    base_id = int(item_id or 0) % 10000
    if base_id in SUPPORT_ITEM_BASE_IDS:
        return True
    desc = str(description or "")
    # Any completed legendary item (>= 1800g) granting Heal & Shield Power is an enchanter support item
    if int(price_total or 0) >= 1800 and (
        ("治療與護盾" in desc)
        or ("治疗与护盾" in desc)
        or ("heal and shield power" in desc.lower())
    ):
        return True
    return False


def load_static_maps(port, token):
    champs = {}
    items = {}
    augments = {}

    try:
        for c in lcu_get(port, token, "/lol-game-data/assets/v1/champion-summary.json"):
            cid = int(c.get("id") or 0)
            if cid > 0:
                champs[cid] = str(c.get("name") or cid)
    except Exception:
        pass

    try:
        for it in lcu_get(port, token, "/lol-game-data/assets/v1/items.json"):
            iid = int(it.get("id") or 0)
            if iid > 0:
                iname = str(it.get("name") or iid)
                items[iid] = {
                    "name": iname,
                    "isSupport": detect_support_item(
                        iid,
                        iname,
                        it.get("description", ""),
                        it.get("priceTotal", 0),
                    ),
                }
    except Exception:
        pass

    try:
        for aug in lcu_get(port, token, "/lol-game-data/assets/v1/cherry-augments.json"):
            aid = int(aug.get("id") or 0)
            if aid > 0:
                name = str(aug.get("nameTRA") or aug.get("augmentNameId") or f"Augment #{aid}")
                alias = str(aug.get("augmentNameId") or "")
                augments[aid] = {
                    "name": name,
                    "rarity": normalize_rarity(aug.get("rarity")),
                    "alias": alias,
                }
    except Exception:
        pass

    # Supplement from CommunityDragon zh_tw (optional, never blocks sync)
    try:
        cd_url = "https://raw.communitydragon.org/latest/cdragon/augments/zh_tw.json"
        try:
            req = urllib.request.Request(cd_url, headers={"User-Agent": "MKV-LoL-Sync/1.0"})
            with urllib.request.urlopen(req, timeout=10) as resp:
                cd_data = json.loads(resp.read().decode("utf-8"))
        except Exception as e:
            if _is_ssl_cert_error(e):
                cd_data = _curl_json(cd_url, headers={"User-Agent": "MKV-LoL-Sync/1.0"}, timeout=10)
            else:
                raise
        cd_list = cd_data.get("augments", cd_data) if isinstance(cd_data, dict) else cd_data
        if isinstance(cd_list, list):
            for aug in cd_list:
                aid = int(aug.get("id") or 0)
                if aid <= 0:
                    continue
                cd_name = str(aug.get("name") or "").strip()
                cd_alias = str(aug.get("alias") or aug.get("apiName") or "").strip()
                cd_rarity = normalize_rarity(aug.get("rarity"))
                if aid not in augments:
                    augments[aid] = {
                        "name": cd_name or cd_alias or f"Augment #{aid}",
                        "rarity": cd_rarity,
                        "alias": cd_alias,
                    }
                else:
                    if cd_name and (augments[aid]["name"].startswith("Augment #") or augments[aid]["name"] == augments[aid]["alias"]):
                        augments[aid]["name"] = cd_name
                    if cd_alias and not augments[aid]["alias"]:
                        augments[aid]["alias"] = cd_alias
    except Exception:
        pass

    return champs, items, augments


def build_local_identity_index(port, token):
    idx = {}
    try:
        me = lcu_get(port, token, "/lol-summoner/v1/current-summoner")
        if me.get("puuid") and me.get("gameName"):
            rid = f"{me['gameName']}#{me.get('tagLine', '')}".rstrip("#")
            idx[rid.lower()] = (me["puuid"], rid)
            idx[me["gameName"].lower()] = (me["puuid"], rid)
    except Exception:
        pass

    try:
        friends = lcu_get(port, token, "/lol-chat/v1/friends")
        for f in friends:
            puuid = f.get("puuid")
            gname = f.get("gameName") or ""
            gtag = f.get("gameTag") or ""
            if puuid and gname:
                rid = f"{gname}#{gtag}" if gtag else gname
                idx[rid.lower()] = (puuid, rid)
                idx.setdefault(gname.lower(), (puuid, rid))
    except Exception:
        pass

    return idx


def resolve_puuid(port, token, riot_id, local_idx):
    key = riot_id.strip().lower()
    if key in local_idx:
        return local_idx[key]

    if "#" in riot_id:
        gname, gtag = riot_id.split("#", 1)
        try:
            q = urllib.parse.urlencode({"gameName": gname.strip(), "tagLine": gtag.strip()})
            res = lcu_get(port, token, f"/lol-summoner/v1/alias/lookup?{q}")
            if res.get("puuid"):
                resolved_rid = f"{res.get('gameName', gname).strip()}#{res.get('tagLine', gtag).strip()}"
                return res["puuid"], resolved_rid
        except Exception:
            pass

    try:
        q = urllib.parse.quote(riot_id.strip(), safe="")
        res = lcu_get(port, token, f"/lol-summoner/v1/summoners?name={q}")
        if res.get("puuid"):
            gname = res.get("gameName") or ""
            gtag = res.get("tagLine") or ""
            resolved_rid = f"{gname}#{gtag}" if gname and gtag else riot_id.strip()
            return res["puuid"], resolved_rid
    except Exception:
        pass

    return None, riot_id.strip()


MIN_CREATION_MS = int(datetime.datetime(2027, 1, 1, 0, 0, 0, tzinfo=HK_TZ).timestamp() * 1000)


def fetch_player_mayhem_ids(port, token, puuid, existing_ids, max_games=200, full_scan=False):
    found = []
    page_size = 20
    consecutive_all_seen = 0

    for beg in range(0, max_games, page_size):
        end = beg + page_size - 1
        try:
            hist = lcu_get(
                port,
                token,
                f"/lol-match-history/v1/products/lol/{urllib.parse.quote(puuid, safe='')}/matches?begIndex={beg}&endIndex={end}",
            )
        except Exception:
            break

        games = hist.get("games", {}).get("games", []) if isinstance(hist, dict) else []
        if not games:
            break

        page_kiwi = 0
        page_new = 0
        reached_pre_2027 = False
        for g in games:
            creation_ms = int(g.get("gameCreation") or 0)
            if creation_ms > 0 and creation_ms < MIN_CREATION_MS:
                reached_pre_2027 = True
                continue
            if g.get("gameMode") == "KIWI" or int(g.get("queueId") or 0) == 2400:
                page_kiwi += 1
                gid = str(g.get("gameId") or "").strip()
                if gid and gid not in existing_ids:
                    found.append(gid)
                    page_new += 1

        if reached_pre_2027 or len(games) < page_size:
            break

        if not full_scan and page_kiwi > 0 and page_new == 0:
            consecutive_all_seen += 1
            if consecutive_all_seen >= 2:
                break
        else:
            consecutive_all_seen = 0

    return found


def build_match_payload(detail, champs, items_map, augments_map):
    game_id = str(detail.get("gameId") or "").strip()
    creation_ms = int(detail.get("gameCreation") or 0)
    if creation_ms > 0 and creation_ms < MIN_CREATION_MS:
        return None
    dt = datetime.datetime.fromtimestamp(creation_ms / 1000.0, tz=HK_TZ) if creation_ms > 0 else datetime.datetime.now(tz=HK_TZ)
    if dt.year < 2027:
        return None

    id_map = {}
    for pi in detail.get("participantIdentities", []):
        p = pi.get("player", {}) or {}
        gname = str(p.get("gameName") or "").strip()
        gtag = str(p.get("tagLine") or "").strip()
        riot_id = f"{gname}#{gtag}" if gname and gtag else (gname or str(p.get("summonerName") or "?"))
        id_map[pi.get("participantId")] = {
            "puuid": str(p.get("puuid") or "").strip(),
            "riotId": riot_id,
        }

    raw_participants = detail.get("participants", [])
    team_dmg = {100: 0, 200: 0}
    for p in raw_participants:
        tid = int(p.get("teamId") or 100)
        st = p.get("stats", {}) or {}
        team_dmg[tid] = team_dmg.get(tid, 0) + max(0, int(st.get("totalDamageDealtToChampions") or 0))

    participants = []
    for p in raw_participants:
        st = p.get("stats", {}) or {}
        ident = id_map.get(p.get("participantId"), {"puuid": "", "riotId": "?"})
        tid = int(p.get("teamId") or 100)
        cid = int(p.get("championId") or 0)
        dmg = max(0, int(st.get("totalDamageDealtToChampions") or 0))
        t_total = team_dmg.get(tid, 0)
        dmg_share = round(dmg / t_total, 4) if t_total > 0 else 0.0

        p_items = []
        for slot in range(6):
            iid = int(st.get(f"item{slot}") or 0)
            if iid > 0:
                meta = items_map.get(iid)
                if isinstance(meta, dict):
                    iname = meta.get("name", str(iid))
                    is_sup = bool(meta.get("isSupport"))
                else:
                    iname = str(meta) if meta else str(iid)
                    is_sup = detect_support_item(iid, iname)
                p_items.append({"id": iid, "name": iname, "isSupport": is_sup})

        p_augments = []
        for slot in range(1, 7):
            aid = int(st.get(f"playerAugment{slot}") or 0)
            if aid > 0:
                meta = augments_map.get(aid, {"name": f"增幅 #{aid}", "rarity": "silver", "alias": ""})
                is_tm, tm_type = detect_transmute(meta["name"], meta.get("alias", ""))
                p_augments.append({
                    "id": aid,
                    "name": meta["name"],
                    "rarity": meta["rarity"],
                    "isTransmute": is_tm,
                    "transmuteType": tm_type,
                })

        participants.append({
            "puuid": ident["puuid"],
            "riotId": ident["riotId"],
            "teamId": tid,
            "win": bool(st.get("win")),
            "championId": cid,
            "championName": champs.get(cid, str(cid)),
            "kills": max(0, int(st.get("kills") or 0)),
            "deaths": max(0, int(st.get("deaths") or 0)),
            "assists": max(0, int(st.get("assists") or 0)),
            "damageToChampions": dmg,
            "damageShare": dmg_share,
            "damageTaken": max(0, int(st.get("totalDamageTaken") or 0)),
            "items": p_items,
            "augments": p_augments,
        })

    return {
        "gameId": game_id,
        "gameCreation": creation_ms,
        "date": dt.strftime("%Y-%m-%d"),
        "dateTime": dt.strftime("%Y-%m-%d %H:%M"),
        "year": dt.strftime("%Y"),
        "durationSec": max(0, int(detail.get("gameDuration") or 0)),
        "queueId": int(detail.get("queueId") or 2400),
        "gameMode": str(detail.get("gameMode") or "KIWI"),
        "participants": participants,
    }


def main():
    parser = argparse.ArgumentParser(description="MK Village ARAM: Mayhem LCU Sync")
    parser.add_argument("--url", default=DEFAULT_MKV_URL, help="MK Village base URL")
    parser.add_argument("--token", default=DEFAULT_SYNC_TOKEN, help="MK Village LoL Sync Token")
    parser.add_argument("--max-games", type=int, default=200, help="Max recent games to scan per player")
    parser.add_argument("--full", action="store_true", help="Disable early-stop and scan full history window")
    args = parser.parse_args()

    if not args.token:
        print("❌ 缺少 Sync Token。請到 MK Village → 英雄聯盟 → 設定下載同步檔或設定 MKV_SYNC_TOKEN。", file=sys.stderr)
        sys.exit(1)

    print("🔗 正在連接本機《英雄聯盟》客戶端...")
    port, lcu_token = find_lcu_credentials()
    print(f"✅ 已連接 LCU (Port {port})")

    print("📚 正在讀取繁體中文英雄／裝備／增幅裝置對照表...")
    champs, items_map, augments_map = load_static_maps(port, lcu_token)
    print(f"   英雄 {len(champs)} 隻 · 裝備 {len(items_map)} 件 · 增幅裝置 {len(augments_map)} 個")

    print(f"☁️  正在從 {args.url} 讀取追蹤名單...")
    roster_res = mkv_request(args.url, args.token, "/api/lol/sync/roster")
    roster = roster_res.get("players", [])
    existing_ids = set(str(x) for x in roster_res.get("existingGameIds", []))
    print(f"   追蹤玩家 {len(roster)} 位 · 伺服器已有 {len(existing_ids)} 場紀錄")

    if not roster:
        print("⚠️  追蹤名單係空嘅，請先去網站「設定」加入 Riot ID。")
        return

    local_idx = build_local_identity_index(port, lcu_token)
    resolved_updates = []
    new_game_ids = []
    seen_new = set()

    for p in roster:
        rid = str(p.get("riotId") or "").strip()
        puuid = str(p.get("puuid") or "").strip()
        if not puuid:
            puuid, canonical_rid = resolve_puuid(port, lcu_token, rid, local_idx)
            if puuid:
                resolved_updates.append({"id": p.get("id"), "riotId": canonical_rid, "puuid": puuid})
            else:
                print(f"   ⚠️  搵唔到 {rid}（請確認 Riot ID 拼寫或同區）")
                continue

        gids = fetch_player_mayhem_ids(port, lcu_token, puuid, existing_ids, max_games=args.max_games, full_scan=args.full)
        added_here = 0
        for gid in gids:
            if gid not in seen_new:
                seen_new.add(gid)
                new_game_ids.append(gid)
                added_here += 1
        print(f"   • {rid}: 發現 {added_here} 場新大混戰")

    print(f"\n📦 準備下載 {len(new_game_ids)} 場新對戰詳情...")
    matches_to_push = []
    for i, gid in enumerate(new_game_ids, start=1):
        try:
            detail = lcu_get(port, lcu_token, f"/lol-match-history/v1/games/{gid}")
            payload = build_match_payload(detail, champs, items_map, augments_map)
            if payload and payload.get("participants"):
                matches_to_push.append(payload)
            if i % 10 == 0 or i == len(new_game_ids):
                print(f"   進度 {i}/{len(new_game_ids)}")
        except Exception as e:
            print(f"   ⚠️  跳過 gameId={gid}: {e}")

    total_added = 0
    total_skipped = 0
    batch_size = 25

    if not matches_to_push:
        res = mkv_request(
            args.url,
            args.token,
            "/api/lol/sync",
            method="POST",
            payload={"resolvedPlayers": resolved_updates, "matches": []},
        )
        print(f"\n✅ 同步完成！沒有新場次（目前累計 {res.get('totalMatches', len(existing_ids))} 場）。")
        return

    for start in range(0, len(matches_to_push), batch_size):
        chunk = matches_to_push[start : start + batch_size]
        res = mkv_request(
            args.url,
            args.token,
            "/api/lol/sync",
            method="POST",
            payload={
                "resolvedPlayers": resolved_updates if start == 0 else [],
                "matches": chunk,
            },
        )
        total_added += int(res.get("added") or 0)
        total_skipped += int(res.get("skipped") or 0)
        print(f"   已上載批次 {start + 1}–{start + len(chunk)}（新增 {res.get('added', 0)}）")

    print(f"\n🎉 同步完成！共新增 {total_added} 場大混戰（跳過重複 {total_skipped} 場）。")
    print(f"👉 即刻開啟 {args.url} 查看最新統計！")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"\n❌ 同步失敗: {exc}", file=sys.stderr)
        sys.exit(1)
