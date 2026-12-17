# Technical setup for an AI-hosted Shopee Live (Vietnam) from a PC: "1 PC + OBS + auto script + 1 person replying to comments"

Research date: 2026-12-17. Official Shopee VN pages are scarce online. Most "how-to" material comes from third-party blogs, and their dates are noted. open.shopee.com refuses automated fetching, so the Open Platform claims come from SDK docs that mirror it.

## 1. How a seller streams to Shopee Live from a PC (RTMP, stream key, specs, limits)

### Takeaway
Shopee VN supports PC streaming through **Shopee Live PC** (live.shopee.vn/pc). You log in with a QR code from the Shopee app, create a session (cover, title, products), click "Tiếp theo", and Shopee shows a **server URL plus a key**. These go into OBS as a "Custom" service. I found no official Shopee figures for resolution, orientation, bitrate or maximum duration. Settle these by testing.

### Cited Findings
- PC flow (GHN blog, published 02/10/2025, updated 20/11/2026): log in at `live.shopee.vn/pc/login` by scanning a QR code with the Shopee app → "Tạo Livestream" → enter cover, title, description, products → "Tiếp theo" → the system shows the "URL máy chủ" and "Khóa". In OBS: Settings → Stream → Service = Custom → paste Server + Stream Key. — [GHN](https://ghn.vn/blogs/tip-ban-hang/cap-nhat-cach-live-shopee-tren-may-tinh-pc)
- Other guides give other paths: Seller Center "Kênh Marketing > Shopee Live" to copy the URL + Stream Key (article dated 19/02/2024, possibly outdated). — [SimplePage](https://simplepage.vn/blog/cach-livestream-shopee-bang-video-co-san/). Shopee's own blog also says to "log in to Shopee Live on PC, take the URL and Stream Key shown on screen, and paste them into OBS", with no video settings given. — [Shopee Blog](https://shopee.vn/blog/cach-livestream-tren-shopee/)
- Third-party guides describe OBS as "software from an intermediary provider, not managed by Shopee". — [FPT Shop](https://fptshop.com.vn/tin-tuc/danh-gia/live-shopee-tren-may-tinh-185813), [Thương Gia Đỏ](https://thuonggiado.vn/huong-dan-livestream-shopee-live-tren-may-tinh-qua-phan-mem-obs.html)
- BytePlus (vendor documentation, updated 14/12/2026) confirms a "Going live on Shopee via RTMP" flow: create the live in the Shopee dashboard to get the RTMP server URL + stream key, then paste them into the push tool. It gives no specs. — [BytePlus: Going live on Shopee via RTMP](https://docs.byteplus.com/en/docs/byteplus-livesaas/going-live-on-shopee-via-rtmp)
- Shopee's official penalty list includes "Khóa quyền sử dụng Shopee Live trên PC" (loss of PC access) as a penalty for replayed content. So PC access is a privilege that can be revoked separately. — [Shopee Help VN](https://help.shopee.vn/portal/10/article/151629)
- Replays are kept for 60 days. Turn on "Hiển thị trên trang chủ Shop" to show them on the shop page. — [GHN](https://ghn.vn/blogs/tip-ban-hang/cap-nhat-cach-live-shopee-tren-may-tinh-pc)
- Video specs: I found no official Shopee figures. Third-party OBS guides (not specific to Shopee) suggest 1080p30 ≈ 3,000–6,000 kbps, and 720p as the safe choice when the connection is weak. — [Quantrimang/OBS](https://quantrimang.com/cong-nghe/dat-do-phan-giai-tuy-chinh-trong-obs-197516), [Restream](https://restream.io/learn/obs-studio/the-best-obs-settings-for-streaming/)
- One guide uses a 9:16 frame for mobile viewers (crop/resize the source in OBS). — [SimplePage](https://simplepage.vn/blog/cach-livestream-shopee-bang-video-co-san/)

### Inferences
- In practice: OBS canvas 720x1280 or 1080x1920 (9:16, since Shopee viewers watch in the vertical app), 30 fps, x264/NVENC CBR, around 2,500–4,500 kbps, keyframe 2 s. **This needs one private test session** to check whether Shopee crops or letterboxes the vertical stream.
- The stream key seems to be created **per session**. Each new live (after "Live Ended") means a new key from Shopee Live PC, which BytePlus also implies: "If a Shopee stream ends, you must start a new stream and set up again" ([BytePlus](https://docs.byteplus.com/en/docs/byteplus-livesaas/going-live-on-shopee-via-rtmp)). For an 8–12 h/day plan, expect someone to create the session again every day or after every drop.

### Gaps
- Eligibility for Shopee Live PC (minimum followers, shop type, Mall or not): no source found.
- Maximum length of one session, and any daily or 24/7 limit: no official source found. Shopee's official violation list **does not mention** 24/7 streaming ([Shopee Help](https://help.shopee.vn/portal/10/article/151629)). A few blogs warn against "treo live" around the clock, but without an official citation.
- Whether Shopee ingests horizontal or vertical streams, and the official bitrate/resolution: unverified.

## 2. Pinning products, product cards, vouchers and flash deals during a PC live; can it be automated?

### Takeaway
On Shopee Live PC, products are added at session creation, and the host can **pin** products while live ([GHN](https://ghn.vn/blogs/tip-ban-hang/cap-nhat-cach-live-shopee-tren-may-tinh-pc)). The Shopee Open Platform does have a Livestream module with APIs to add items, set the displayed item (pin), post comments and read comments. **But the SDK documentation says the module is only open in TW, ID and TH.** So in VN, pinning and vouchers will most likely be clicked by a person in the Shopee Live PC console.

### Cited Findings
- While live you can "pin featured products to the screen" and push vouchers exclusive to the live session. The article does not give the steps. — [GHN](https://ghn.vn/blogs/tip-ban-hang/cap-nhat-cach-live-shopee-tren-may-tinh-pc)
- Livestream module of the Open Platform (`/api/v2/livestream/*`, module=125): `create_session`, `start_session`, `end_session`, `get_session_detail` (returns `stream_url_list` with push URL/key), `add_item_list`, `update_item_list`, `apply_item_set`, `update_show_item` / `delete_show_item` (the displayed item, i.e. pin), `get_latest_comment_list`, `post_comment`, `ban_user_comment`, `get_session_metric`… — [congminh1254/shopee-sdk livestream.md](https://github.com/congminh1254/shopee-sdk/blob/main/docs/managers/livestream.md), [shopee-v2-go](https://pkg.go.dev/github.com/naputt1/shopee-v2-go)
- **Markets:** the SDK documentation says "LiveStream APIs are documented as available only in TW, ID, and TH". There is an error code saying the livestream permission must be enabled for the region. — [shopee-sdk livestream.md](https://github.com/congminh1254/shopee-sdk/blob/main/docs/managers/livestream.md) *(Not checked directly on open.shopee.com because the site blocks fetching.)*
- I found no API in this module for **launching a voucher or flash deal inside the live**. The voucher/promotion APIs are separate modules and not tied to a live session. *(Based on the list above; an omission, not a confirmed fact.)*
- Shopee **penalises** "automation tools for adding to cart" (under "Giao dịch ngoài", Light, 1 point, plus stopping the live / Sao Quả Tạ / account lock) and "using tools to abuse vouchers/promotions" (Severe, 12 points). — [Shopee Help VN](https://help.shopee.vn/portal/10/article/151629)

### Inferences
- If the shop operates in VN, plan on the **moderator clicking** to pin products and push vouchers in the Shopee Live PC tab, synchronised with the script segment (for example, the script announces "giờ mình ghim sản phẩm X" and the screen shows a reminder for the operator).
- Driving the Shopee Live PC console with browser automation (Playwright/extension) to auto-pin is technically possible, but it is not an official channel. The rules penalise "automation tools" (worded around add-to-cart and vouchers) and the wording is broad, so this is a **policy risk**. Do not do it in phase 1.
- Before ruling it out, ask Shopee VN / the account manager to confirm whether the `livestream` module has been opened for VN as of 12/2026.

### Gaps
- Official step-by-step for pinning, live vouchers and "Flash Sale trên Live" on the PC console: no official VN source found.
- Whether the Livestream API is open to VN shops as of 12/2026: unconfirmed.

## 3. Reading comments programmatically

### Takeaway
An official way exists (`v2.livestream.get_latest_comment_list` plus `post_comment`), but it is **probably not open for VN** (see section 2). The most visible unofficial way is a **browser extension that reads comments from the logged-in Shopee Live dashboard tab**. BytePlus does this with its "Live Connector". The fallbacks are screen OCR or reading the DOM of the Shopee Live PC tab.

### Cited Findings
- `get_latest_comment_list` (offset, page_size) fetches the latest comments; `post_comment` posts one; `ban_user_comment`/`unban_user_comment` manage users. No documented rate limit or polling interval. — [shopee-sdk livestream.md](https://github.com/congminh1254/shopee-sdk/blob/main/docs/managers/livestream.md)
- A VN GitHub project (khanhego/livesstream-ai-be) has PRs describing polling `get_latest_comment_list` on a timer with backoff when rate-limited, plus a "Phase 3 — Live console (có điều kiện, DEC-63)" (conditional). — [search result for PR #24/#12/#10](https://github.com/khanhego/livesstream-ai-be/pull/12) *(PR #24 returned 404 when fetched, so details are unverified)*
- BytePlus: the "Live Connector" extension (Chrome/Edge, loaded unpacked in developer mode) **syncs comments from the Shopee live dashboard** into the BytePlus AI live room. Conditions: the Shopee dashboard must stay **open and logged in** (closing it stops comment collection), the extension must run in the same browser profile, and after "Live Ended" sync must be set up again. — [BytePlus](https://docs.byteplus.com/en/docs/byteplus-livesaas/going-live-on-shopee-via-rtmp)
- The VN demo project `ai-live-shopee` has a `COMMENT_SOURCE=mock|shopee`, where the Shopee source is "do later", and the chat-reply feature is paused (ADR-026). The customer's Shopee session is encrypted and kept only on the live machine. — [quangtruong01234/ai-live-shopee](https://github.com/quangtruong01234/ai-live-shopee)
- ToS: the official violation list **does not name** comment-reading tools. It does penalise "automation tools for adding to cart" and "tools to abuse vouchers". — [Shopee Help VN](https://help.shopee.vn/portal/10/article/151629)

### Inferences
- The cheapest workable option for phase 1: the moderator reads comments directly in the Shopee Live PC tab and types or pastes the question into an internal console, which triggers the AI answer. No scraping, no ToS risk.
- Phase 2: an extension or userscript that **only reads** the comment DOM in the logged-in tab (the BytePlus pattern) and pushes it to a local backend, avoiding any automatic actions (add to cart, auto-commenting). A read-only DOM scraper is a grey area. It is not listed as a violation, but it is not officially permitted either.

### Gaps
- Shopee VN's General Terms of Service on scraping/automation in the seller console: not fetched.
- The internal endpoint or websocket that the Shopee Live PC page uses for comments: not researched (deliberately, since it is undocumented).

## 4. Auto-script pipeline: LLM → rotating segments → Vietnamese TTS → lip-sync avatar → injected answers

### Takeaway
The architecture already exists in the open-source reference project `ai-live-shopee` (VN): comment source → priority queue → ReplyEngine (LLM) → Vietnamese TTS → AvatarRenderer → output (OBS Browser Source). A `ShowDirector` generates the script **in real time** from product data. Lip-sync usually runs on LiveTalking (wav2lip/musetalk). HeyGen's old Interactive Avatar has been deprecated in favour of LiveAvatar (WebRTC), and I found no confirmation that it outputs RTMP or supports Vietnamese.

### Cited Findings
- `ai-live-shopee`: Python 3.12/FastAPI. Swappable adapters through env vars: `REPLY_ENGINE` (chain of free models with fallback, Gemini), `TTS_PROVIDER` (`vieneu` on CPU for live use, Gemini free tier only for short tests), `AVATAR_MODE` (`static` image+audio, `livetalking` Wav2Lip/MuseTalk), `OUTPUT_MODE` (`meet`, or `obs` = `/obs` page used as an OBS Browser Source). Latency targets: first line ≤ 5 s, silence between sentences p95 ≤ 1.5 s, comment → speech < 5 s p95. — [ai-live-shopee](https://github.com/quangtruong01234/ai-live-shopee)
- The same project's self-imposed rules: "Chỉ tạo hình và tiếng theo thời gian thực" (only visuals and audio generated in real time), a permanent "AI" label in the frame, one AI host per shop, written consent from the model for face and voice, and answers only from product data (no invented prices, promotions or medical claims). — [ai-live-shopee](https://github.com/quangtruong01234/ai-live-shopee)
- Maturity: 0 stars, 19 commits, DEMO stage (1 customer, streamed via Google Meet; Shopee via OBS not done yet). — [ai-live-shopee](https://github.com/quangtruong01234/ai-live-shopee)
- Shopee penalises "lặp lại từ ngữ vô nghĩa, sáo rỗng" (meaningless, empty repetition; Very light) and "Màn hình tĩnh không có chuyển động" (static screen; Light, 1 point). — [Shopee Help VN](https://help.shopee.vn/portal/10/article/151629)
- HeyGen: Interactive Avatar/Streaming API is deprecated and "sunsetting March 31 2026"; it moved to LiveAvatar (WebRTC). The "Avatar Realtime" broadcast mode returns a `.m3u8` (HLS) URL. Pricing: 1 credit = 5 minutes of streaming. — [HeyGen Streaming API Deprecated](https://docs.heygen.com/docs/streaming-api-deprecated), [HeyGen avatar-realtime](https://developers.heygen.com/avatar-realtime.md)

### Inferences
Suggested pipeline (combine with what Truliva already has, namely Gemini + RAG `rag.document_chunks` + the Pancake Sales Q&A data):
1. **Content source:** product data plus answers taken from RAG (Truliva already has it), kept factual.
2. **ShowDirector:** a segment timeline (opening → introduce product A → demo/USP → Q&A → voucher call-out → switch product). Each segment is generated by the LLM **with a new seed/prompt every round** and a log of the last N sentences to avoid repetition, which counters the "repetitive/empty" violation.
3. **TTS:** Vietnamese TTS (VieNeu on CPU as in the reference project; alternatives such as FPT.AI/Viettel/Zalo TTS were **not checked** in this research).
4. **Avatar:** LiveTalking (wav2lip for speed) → output as a virtual camera or WebRTC/browser page → OBS composites the background, product banner and "AI" label.
5. **Comment injection:** a priority queue. A question from the moderator interrupts the current segment (LiveTalking supports interrupting the avatar mid-sentence).
6. **OBS → RTMP Shopee.**

### Gaps
- Quality of Vietnamese TTS (VieNeu, FPT.AI, Viettel AI, Google/Gemini TTS) for 8–12 h/day, and its cost: not benchmarked in this research.
- Whether HeyGen LiveAvatar supports Vietnamese and RTMP: unconfirmed.

## 5. The human in the loop and staying "live" (avoiding being flagged as recorded content)

### Takeaway
Shopee VN's official rules (effective 15/10/2025) put three relevant risks on the "AI host" model: (1) **replayed / pre-recorded content**, Medium, **3 points**, which can mean stopping the live, deleting the content, **or losing Shopee Live PC access**; (2) **"Streamer không xuất hiện" / "mô hình giả hoặc hình nộm" / "không có người thật"**, Very light, no points but reduced visibility or a stopped live; (3) **not interacting with viewers**, Very light. No rule names AI or digital humans, so **whether an AI avatar counts as a "fake model" is unclear**.

### Cited Findings
- "Nội dung phát lại: Phát nội dung đã được ghi lại trước", Medium, 3 points: "Ngừng livestream/Xóa các nội dung Livestream phát lại/ Khóa quyền sử dụng Shopee Live trên PC". Shopee reviews both ongoing and ended sessions. — [Shopee Help VN](https://help.shopee.vn/portal/10/article/151629)
- "Sử dụng mô hình giả hoặc hình nộm để thay thế Streamer trong phiên Live" and "Không có người phát trực tiếp hoặc không xuất hiện bộ phận cơ thể của người thật", Very light, no points; reminder, reduced visibility, stopped live, or the "Đã Thích" feature locked. — [Shopee Help VN](https://help.shopee.vn/portal/10/article/151629)
- "Streamer does not interact with viewers": Very light. — [Shopee Help VN](https://help.shopee.vn/portal/10/article/151629)
- Points per quarter: ≥6 → 3-day lock on going live; ≥9 → 7 days; ≥12 → 30 days; ≥15 → permanent. Points reset each quarter. The "Đã Thích" lock escalates 3 → 7 → 30 days → permanent. — [Shopee Help VN](https://help.shopee.vn/portal/10/article/151629)
- A third-party summary of the community standards says "pre-recorded content" includes recorded slides, product videos, **recorded audio clips** and old lives; a pre-recorded intro or outro clip counts as Normal. — [TukiGroup](https://tukigroup.vn/tieu-chuan-cong-dong-shopee-live/) *(secondary source)*
- Shopee's own AI host trend: AnyMind (case published 13/07/2026) ran an AI avatar host on Shopee Live for Bio-Essence, with over 300 hours of streaming in 05/2026 in a **hybrid** model (AI handles off-peak hours and repetitive questions; humans handle creative work and big events). It reports GMV/hour +141% after the first month and +299% by 06/2026 (vendor-reported, market unclear, possibly MY), and says that at launch "platform restrictions" capped it at 20 SKUs. — [AnyMind](https://anymindgroup.com/?p=58167)
- Sea/Shopee testing AI celebrity likenesses for live commerce (03/2026), able to speak Vietnamese. — [Stellagent](https://stellagent.ai/insights/shopee-ai-celebrity-live-commerce) *(secondary analysis site; treat with caution)*
- In VN, a labor federation draft report flagged that "most livestream sessions do not clearly inform viewers that they are interacting with AI". — [Lao Động](https://news.laodong.vn/cong-nghe/livestream-nguoi-ao-co-gia-len-toi-37-trieu-dongbuoi-1637112.ldo)

### Inferences
- The moderator's job: (a) read comments and pick questions to inject; (b) pin products and push vouchers as the script runs; (c) monitor status (stream drops, stale avatar, wrong answers) and stop or take over when needed; (d) create a new session or key when the live ends.
- To show it is "live": the avatar answers **by name** the person who commented, within under 10 s; show live elements on screen (clock, viewer count, the comment currently being answered); never loop the same audio or video clip; and ideally have the real moderator appear in a corner or speak occasionally (this addresses the "không có người thật" rule).
- Avoiding recorded material completely: everything, including intros, is generated in real time; there is no backup clip during the live (the reference project only uses a backup video on Meet).
- Clearly label "AI" on screen: both for transparency to buyers (see the Lao Động article) and to reduce impersonation risk.

### Gaps
- No official Shopee VN statement on whether AI hosts / digital humans are allowed or need to be declared. Check directly with the Shopee account manager.

## 6. Hardware, network and reliability for 8–12 h/day

### Takeaway
The bottleneck is the GPU for lip-sync. LiveTalking needs inference fps ≥ 25 to count as real-time: wav2lip256 reaches 60 fps on an RTX 3060, while MuseTalk needs roughly an RTX 3080Ti/3090 (42–45 fps). A 4 GB laptop GPU is too weak (the reference project had to lower fps and resolution).

### Cited Findings
- LiveTalking measurements: wav2lip256 RTX 3060 = 60 fps, 3080Ti = 120 fps; musetalk 3080Ti = 42, 3090 = 45, 4090 = 72 fps. `inferfps` and `finalfps` must be ≥ 25 to be real-time. Tested on Ubuntu 22.04, Python 3.12, PyTorch 2.9.1, CUDA 12.8. — [lipku/LiveTalking](https://github.com/lipku/LiveTalking)
- GTX 1650 Ti 4 GB only runs lip-sync at low fps and resolution; RunPod GPU rental is the fallback. — [ai-live-shopee](https://github.com/quangtruong01234/ai-live-shopee)
- 1080p30 bitrate ≈ 3,000–6,000 kbps; drop to 720p if the connection is weak. — [Quantrimang/OBS](https://quantrimang.com/cong-nghe/dat-do-phan-giai-tuy-chinh-trong-obs-197516)

### Inferences
- Suggested PC: NVIDIA RTX 3060 12GB or better (4060 Ti 16GB/4070 for headroom with MuseTalk), 8-core CPU or more, 32 GB RAM, SSD. Encode OBS with NVENC to keep the CPU free for TTS. Windows works, but LiveTalking is tested on Ubuntu (WSL2 or dual boot).
- Network: a 4–6 Mbps stream needs a stable upload of ≥ 10–20 Mbps (fibre), a wired LAN connection, and a backup line (a second carrier or a 4G/5G router with failover).
- Power: a UPS for ≥ 15–30 min for the PC + router; turn off Windows Update and sleep; a watchdog that restarts LiveTalking/TTS on crash; GPU temperature monitoring; split into 2–3 sessions per day instead of one 12-hour stretch (a new key per session).

### Gaps
- No official Shopee minimum bandwidth or specs found.
- No published field data on 8–12 h/day stability for LiveTalking.

## 7. Open-source / vendor projects for AI live commerce

### Takeaway
**LiveTalking** (formerly metahuman-stream) is the most mature open-source base, with 12k stars, Apache-2.0, RTMP/WebRTC/virtual camera, and it lists "虚拟主播/直播带货" (virtual host / live commerce) as a use case. **ai-live-shopee** is the closest reference for Shopee VN but is still a demo. Commercial options: BytePlus Live (AI live room + Shopee RTMP + comment sync extension), AnyMind AnyLive, HeyGen LiveAvatar.

### Cited Findings
- LiveTalking: 12.0k stars, 2.0k forks, 265 commits, Apache-2.0; models ernerf/musetalk/wav2lip/Ultralight; TTS EdgeTTS/GPT-SoVITS/CosyVoice/Tencent; output WebRTC/RTMP/virtual camera; supports interrupting the avatar mid-speech. Its use-case table names live commerce with "24-hour unattended streaming, LLM generating sales scripts". **Content published on Bilibili/WeChat Channels/Douyin and similar platforms must carry the LiveTalking watermark/logo.** There is a commercial edition (wav2lipls, acceleration, real-time voice interaction). — [lipku/LiveTalking](https://github.com/lipku/LiveTalking)
- LiveTalking RTMP: needs the `rtmpstream` library and an SRS server; `python app.py --transport rtmp --push_url ...`. The FAQ reports RTMP push failures with some ffmpeg versions (users report 4.2.2 is needed). — [LiveTalking docs](https://livetalking-doc.readthedocs.io/en/latest/usage.html), [FAQ](https://livetalking-doc.readthedocs.io/en/latest/faq.html)
- virtual_human_stream: a separate project with RTMP/WebRTC and ernerf/musetalk/wav2lip. — [coder-drinker/virtual_human_stream](https://github.com/coder-drinker/virtual_human_stream)
- ai-live-shopee (VN): demo, 0 stars, 19 commits; it warns that the licenses of Wav2Lip, MuseTalk, S3FD, whisper and the TTS models must be checked before commercial use. — [ai-live-shopee](https://github.com/quangtruong01234/ai-live-shopee)
- BytePlus Live: AI live room → RTMP push to Shopee, with comments synced by the Live Connector extension; PollingChatAPI quota of 120 queries/minute/account (for the BytePlus room, not Shopee). — [BytePlus Shopee RTMP](https://docs.byteplus.com/en/docs/byteplus-livesaas/going-live-on-shopee-via-rtmp), [BytePlus PollingChatAPI](https://docs.byteplus.com/en/byteplus-livesaas/docs/pollingchatapi)
- Market price in VN for a "virtual person" livestream: up to about 37 million VND per session (article title). — [Lao Động](https://news.laodong.vn/cong-nghe/livestream-nguoi-ao-co-gia-len-toi-37-trieu-dongbuoi-1637112.ldo)

### Inferences
- MVP: LiveTalking (wav2lip) + Vietnamese TTS + Gemini/RAG (already in Truliva) + OBS (Browser Source/virtual cam) → RTMP Shopee + a moderator console. The watermark clause for "similar platforms" probably applies to Shopee too, so check it or buy the commercial edition.
- Wav2Lip's license (the original repo restricts commercial use) is a legal risk to clear before going commercial. *(Inference based on the warning in ai-live-shopee, not checked against the Wav2Lip repo itself.)*

### Gaps
- The full list of Chinese "AI主播" repos (Fay, Duix, etc.) and their maturity was not covered in this round.
- BytePlus/AnyMind pricing for VN: not researched.
