# AI MC / digital-human livestream tools for Shopee Vietnam: vendors, costs, feasibility

Research date: 2026-12-17. Prices are as shown on vendor pages when fetched (page dates noted). FX used for conversions (assumption, not sourced): 1 USD ≈ 26,000 VND, 1 CNY ≈ 3,600 VND. Almost all vendor information is self-published marketing and is flagged as such.

## 1. Which vendors offer AI live-commerce hosts that work in Vietnamese, and what do they cost?

### Takeaway
A crowded market of Vietnamese turnkey "AI live Shopee" services already exists, priced at roughly 1–8 million VND/month per shop (some plus a 1% revenue share), compared with ~8M VND/month for a self-run PC app (TNova). Most are scripted avatar video plus FAQ-style comment replies, not fully LLM-driven hosts. International real-time avatar APIs (HeyGen LiveAvatar, Akool) cost far more at 8–12 h/day and do not document Vietnamese or Shopee/RTMP output.

### Cited Findings

**Vietnamese turnkey services (all vendor marketing claims, unverified)**
- **MKT Software** (page dated 13/09/2026): Basic 3.5M VND/400 h, Standard 5M/400 h, Professional 6.5M/500 h, Premium 8M/500 h per shop per month. The page does not state VAT or setup fees. Basic shows products as images, Standard and above let the "AI Host" hold or point at products, and Premium is filmed on green screen. Claims AI auto-comments, AI replies to comments, and "deploy with a Shopee partner", with content reviewed before airing. Says nothing on output method or hardware. Setup ~2–3 days. — [mktsoftware.vn](https://mktsoftware.vn/ai-livestream-shopee)
- A third-party forum post quotes the same provider at 2.8–6M VND for 400 h, so prices are inconsistent. — [kenhsinhvien.vn](https://kenhsinhvien.vn/t/dich-vu-ai-livestream-shopee-la-gi-bang-gia-ai-live-24-7.962452/)
- **ViAI** (page dated 18/11/2026): the package names, hours and prices match MKT Software exactly (3.5M/5M/6.5M/8M VND, 400–500 h). Prices exclude VAT. Headline rate "từ ~9.000đ/giờ". Each package includes 10 SKU videos and 5 interactive videos, and extra SKU videos cost 24–30k VND each. A "Gen AI real-person avatar" from the shop's own face is free on PRO/PREMIUM and a paid add-on on BASIC/STANDARD. The AI answers FAQ about price, variants and promotions and pins hot products. Claims shops register on a whitelist of accounts Shopee approved for AI live and that it supports shops contractually if a penalty happens. The page warns that unofficial AI-live tools risk warnings or restrictions. Free 3–7-day trial only if shop GMV > 150M VND/month. Output method and hardware are not stated. — [viai.vn](https://viai.vn/ai-live-shopee)
- **QORAI Live** (Shopee only, TikTok "sắp ra mắt"): Basic 2,079,999đ first month then 999,999đ/month; Pro 3.11M then 1.49M; Plus 4.61M then 2.99M (including setup and VAT), **plus 1% of livestream GMV** (excluding returns and cancellations, pre-VAT). One-time virtual KOL setup 1–1.5M VND (20–60 videos). Claims lip-synced digital human, natural Vietnamese, real-time AI comment replies (model not named), auto product pinning and live-basket adds, auto-recovery, and 24/7. Claims "10+ shop thực tế" and compliance with Shopee AI policy, including AI labeling. Output and hardware not stated. — [live.qorai.io](https://live.qorai.io/)
- **TNova** (TikTok Shop + Shopee): 7.98M VND/month for 1 concurrent live (excluding 10% VAT); 15.18M for 2, 33.8M for 5, 63.8M for 10. "TNova live hộ" (they operate it) costs +5M VND per live per month. Prepaid: 6 months 40.698M, 12 months 71.82M for 1 live. Unlimited custom MCs, Vietnamese voices with selectable speed, and automatic product pinning. The MC answers from a shop-approved Q&A set and drafts new answers for unknown questions from product info "in a few seconds" (LLM not named). Runs as a Windows app on your PC (Win10/11 64-bit, ≥16 GB RAM, NVIDIA RTX recommended; rendering is done on TNova servers, so lower specs can work, wired internet recommended) and outputs "straight into the platform's live software", with no RTMP/OBS mentioned. Real-person face/voice cloning not mentioned. — [tnova.vn](https://tnova.vn/)
- **FixEcom**: 4,212,000đ/month including VAT, at least 18 h/day guaranteed (24 h not guaranteed because of maintenance windows), no seller hardware needed. Claims to be an "SSP chính thức của Shopee" and that AI Livestream is a feature Shopee "chính thức cấp phép". Warns that "treo live" (looping video through OBS with no real presenter) violates Shopee policy and can lock live features. Page "cập nhật tháng 7/2026". — [fixecom.vn](https://fixecom.vn/dao-tao/livestream-ai-shopee-live/)
- **Go Media**: Starter ~4.9M VND/month for 120 h on 1 channel, Pro 24/7 ~9.9M (from the search snippet only, because the site failed DNS on fetch). — [gonetwork.vn](https://gonetwork.vn/ai-livestream-24-7/)
- **LIVI AI** (software): ~499k VND/month for individuals and new shops, 1.299M VND/month for businesses (search snippet only, not fetched). — [livistream.com](https://www.livistream.com/)
- Other VN listings found but not fetched: Promaxshop "phần mềm livestream AI treo live realtime Shopee" — [promaxshop.vn](https://promaxshop.vn/products/phan-mem-livestream-ai-treo-live-realtime-shopee-do-gia-dung); Genpio — [genpio.com](https://genpio.com/platforms/shopee).
- **Syntopia** (international, Shopee guide publisher): "Syntopia BOX" runs on your own PC, "Syntopia Cloud" is also offered, and it claims to go live on Shopee and other platforms "from US$2.26/hour" (≈59k VND/h). Vietnamese support is not confirmed. — [syntopia.ai](https://syntopia.ai/is-ai-live-selling-allowed-on-shopee/)

**International real-time avatar APIs**
- **HeyGen LiveAvatar** (liveavatar.com, separate billing from HeyGen video plans): Free 10 credits; Essential $99/month for 1,100 credits; Business $475/month for 6,000 credits; Enterprise custom ("down to $0.01/min"). LITE mode (bring your own LLM + TTS) costs 1 credit/min and FULL mode (managed ASR + LLM + voice) costs 2 credits/min. Per-minute: Essential $0.09 LITE/$0.18 FULL; Business ≈$0.079/$0.158. Overage $0.095 (Essential) / $0.09 (Business) per credit. **Max session 20 min (Essential), 60 min (Business).** 1 custom avatar included (720p Essential, 1080p Business), extra avatar slots $49/month. The page mentions neither Vietnamese nor RTMP/OBS output. — [liveavatar.com/pricing](https://www.liveavatar.com/pricing); HeyGen help center confirms LiveAvatar uses its own credits and lists $49/month slots — [help.heygen.com](https://help.heygen.com/en/articles/12758516-introducing-liveavatar)
- HeyGen removed free API credits in Feb 2026 (third-party claim). — [magichour.ai](https://magichour.ai/blog/heygen-pricing)
- **Akool Streaming Avatar**: roughly 1–1.2 credits per 10 s at 1080p (≈6–7.2 credits/min), custom pricing for enterprise, and a 5-min free streaming session on the Free tier. Session limits apply per plan (e.g. up to 15 min on a paid tier, from a third-party source). The USD price per credit was not found, and Vietnamese support for streaming is not confirmed. — [akool.com/api-pricing](https://www.akool.com/api-pricing); [wavespeed.ai](https://wavespeed.ai/blog/cost-and-billing/akool-pricing-2026/)
- D-ID, Tavus, Synthesia: not researched in depth within the call budget (Synthesia is not a live product). See Gaps.

**Chinese digital-human live vendors**
- No official public price lists were found for Silicon Intelligence (硅基智能) or Baidu Huiboxing (慧播星). Silicon Intelligence reportedly earns more than half its revenue from government-type full-package projects, which suggests project-based pricing. — [jiemian.com](https://www.jiemian.com/article/13046057.html) (from search snippet, not fetched)
- Tencent Cloud's digital human (数智人) is sold offline, so you contact sales. Image customization, broadcast and interaction services are bought in combination. One Tencent billing example works out to ≈6 CNY/min (≈21.6k VND/min) for generation, but it is unclear whether that applies to live. — [tencentcloud.com/products/ivh](https://www.tencentcloud.com/zh/products/ivh); [cloud.tencent.com doc](https://cloud.tencent.com/document/product/267/83218)
- Third-party claims for Tencent Zhiying SaaS conflict (from 19.9 CNY/month to 299–1,999 CNY/month on the same site), so they are low reliability. — [tixiaolu.com](https://www.tixiaolu.com/v2/posts/v2-a0b5e381.html)
- A vendor-published Chinese merchant case puts the first year at ~7,600 CNY (PC upgrade 2,800 + software 4,800/year), against a human live room costed at ~281k–408k CNY/year. Unverified, and the attribution to this exact article comes from a search snippet. — [bilibili cv51540855](https://www.bilibili.com/read/cv51540855); [juejin.cn](https://juejin.cn/post/7538098344372322304)

**Vietnamese press context**
- Lao Động: "Livestream bằng người ảo có giá lên tới 37 triệu đồng/buổi" (date not retrieved, likely an older article). — [laodong.vn](https://news.laodong.vn/cong-nghe/livestream-bang-nguoi-ao-co-gia-len-toi-37-trieu-dongbuoi-1637112.ldo)
- Brands Vietnam traces virtual characters in VN live commerce from late 2023 to AI + real-host hybrid models in 2025–2026, and cites an 18-hour live with 900+ orders, ~600 buyers and 150M+ VND revenue (from the search snippet, because the page returned 403). — [brandsvietnam.com](https://www.brandsvietnam.com/congdong/topic/ai-livestream-khi-phien-live-duoc-van-hanh-boi-ai)
- Znews: AI first used in selling at HCMC's 2023 online shopping festival (Aeyes Global). It says the technology is still weak on interaction and that avatar glitches can hurt brand trust. — [znews.vn](https://znews.vn/nguoi-ao-livestream-ban-hang-o-viet-nam-post1451576.html)
- Saigon Times: VN has ~70–80k selling livestreams/day across online platforms and 2–3k/day on e-commerce marketplaces. — [thesaigontimes.vn](https://thesaigontimes.vn/saigontimes/nhan-luc-ao-ho-tro-livestream-cho-vao-tuong-lai-phat-trien/)

### Inferences
- MKT Software and ViAI publish identical package tables, which suggests a shared white-label or Shopee-partner program rather than independent products. This is worth asking about when getting quotes.
- For a water-purifier seller running ~300 h/month, the VN turnkey services land at ~1–8M VND/month. That is an order of magnitude cheaper than LiveAvatar at the same hours (see section 3).
- "Real-time comment replies" from VN vendors are mostly FAQ/Q&A-set matching. Only TNova explicitly describes generating new answers for unknown questions. None names its LLM. Water purifiers get technical questions (TDS, filter life, installation, warranty), so the quality of out-of-FAQ answers is the key thing to test in a trial.

### Gaps
- No independent quality review of Vietnamese TTS/lip-sync from any VN vendor. Judging needs demos or trials.
- D-ID, Tavus, JD Yanxi, Xiaoice, Alibaba and Baidu Huiboxing pricing and Vietnamese support were not found or not researched within budget.
- Akool's USD price per credit and Vietnamese streaming support were not confirmed.
- Go Media and LIVI AI prices come from search snippets only.

## 2. Shopee compatibility: output method, policy and whitelist

### Takeaway
Shopee Live on PC gives a server URL and stream key for OBS (RTMP), so technically any avatar can be pushed. However, Shopee (at least PH/SG; VN page exists but could not be read) requires sellers to declare AI use and be whitelisted, and looping pre-recorded video ("treo live") is penalised. Vendors that claim to be Shopee partners sell whitelist access as part of the package.

### Cited Findings
- Shopee VN blog: on Shopee Live PC the system shows a server URL + stream key. You paste them into OBS (Stream → Custom streaming server) and press Start Streaming. — [shopee.vn/blog](https://shopee.vn/blog/cach-livestream-tren-shopee/)
- BytePlus LiveSaaS documents "Going live on Shopee via RTMP": the URL/key must match the values shown in the dashboard and the Shopee session must actually be started. — [docs.byteplus.com](https://docs.byteplus.com/en/docs/byteplus-livesaas/going-live-on-shopee-via-rtmp)
- Shopee PH Seller Education "Guidelines for Using AI on Shopee Live" (updated 24/02/2026, per search snippet, because the page did not render): from 25/02, AI use in livestreams must be declared via a form, a whitelist process monitors AI-generated content, and sellers get the form from their KAM. — [seller.shopee.ph](https://seller.shopee.ph/edu/article/25213)
- Shopee SG Live Partner Program: sellers submit a signed contract and AI whitelist application at least 1 week before the first AI livestream (per search snippet). — [seller.shopee.sg](https://seller.shopee.sg/edu/article/24674/Shopee-Live-Partner-Program)
- Shopee VN has a corresponding seller-education article at banhang.shopee.vn/edu/article/25212. The content could not be retrieved (JS-rendered). — [banhang.shopee.vn](https://banhang.shopee.vn/edu/article/25212); URL listed by [syntopia.ai](https://syntopia.ai/is-ai-live-selling-allowed-on-shopee/)
- Conflict: Syntopia (dated 11/10/2026, marketing) says Shopee has no dedicated AI host policy and that AI/looped lives are allowed under general rules. This contradicts the PH/SG whitelist pages. — [syntopia.ai](https://syntopia.ai/is-ai-live-selling-allowed-on-shopee/)
- Third-party summaries say Shopee flags low-interaction streams, pre-recorded AI video and the same AI host across multiple accounts, and that hosts must respond to viewers in real time. — [syntopia.ai guide](https://syntopia.ai/shopee-live-selling-ai-guide/); [livebuzzstudio.com](https://livebuzzstudio.com/vi/shopee-live-rules-vi/)
- AI video labeling on Shopee reportedly required from 06/2026 (secondary source). — [veonib.com](https://veonib.com/articles/2026-07-08/shopee-video-in-2026-ai-policy-api-and-seller-strategies.html)
- Vietnamese article: TikTok Shop and Shopee are tightening rules on AI content. — [nongthonviet.vn](https://nongthonviet.vn/tiktok-shop-shopee-siet-noi-dung-ai-nguoi-ban-nong-san-can-luu-y-gi-46612.html)
- Shopee stream key is a secret: anyone with URL + key can push to your live room. — [Shopee RTMP search results / BytePlus docs](https://docs.byteplus.com/en/docs/byteplus-livesaas/going-live-on-shopee-via-rtmp)

### Inferences
- A DIY pipeline (avatar → OBS → Shopee RTMP) is technically straightforward. The real blocker is policy: without whitelist registration through the KAM or a partner, an AI live (especially one that loops) risks penalties. Truliva should ask its Shopee KAM about the VN AI-live declaration form before spending money.
- Vendors' "whitelist included" claims (ViAI, FixEcom) may be their main value over DIY.

### Gaps
- The exact text of Shopee VN's AI-live rules (article 25212), the penalties and the effective date could not be read. It needs a login or browser.
- Whether Shopee VN accepts self-built AI hosts or only partner vendors is unknown.

## 3. Build-it-yourself: component costs and hardware

### Takeaway
A DIY stack (Gemini Flash-Lite for comment replies + Google/ElevenLabs/Vbee TTS + MuseTalk-type lip-sync on a local RTX GPU + OBS) has low running cost, roughly 0–15M VND/month depending on how much audio is generated live versus pre-rendered. It needs a one-time GPU PC, engineering effort, and Shopee whitelist approval. Hosted real-time avatars (LiveAvatar) at 300 h/month cost ~40–83M VND/month.

### Cited Findings
**LLM (comment reading and replies)**
- Gemini API paid tier per 1M tokens: 2.5 Flash-Lite $0.10 in / $0.40 out; 3 Flash Preview $0.50 / $3.00; 3.6 Flash and 3.8 Flash $0.75 / $3.75 through 31/12/2026, then $1.50 / $7.50. All have free tiers. — [aistudio.google.com/docs/pricing](https://aistudio.google.com/docs/pricing)
- Truliva's existing `GEMINI_API_KEY` is Free Tier and shared by local, sandbox and production (embed limit 100 req/min). — project CLAUDE.md (internal)

**Vietnamese TTS**
- Google Cloud TTS Chirp 3: HD costs $30 per 1M characters (≈780k VND), with spaces counted. Instant custom voice costs $60/1M, and Gemini 2.5 Flash TTS $16/1M (localized pricing pages, not checked against the English table). — [cloud.google.com TTS pricing](https://cloud.google.com/text-to-speech/pricing)
- Gemini Flash TTS (per 1M tokens): 2.5 Flash Preview TTS $0.50 text in / $10 audio out; 3.8 Flash TTS $0.50 / $9 through 2026. Gemini 2.5 Flash Native Audio (Live API) $3 audio in / $12 audio out. — [aistudio.google.com/docs/pricing](https://aistudio.google.com/docs/pricing)
- ElevenLabs API: Flash/Turbo $0.04 per 1K chars, Multilingual v2/v3 $0.08 per 1K chars. Plans: Creator $22 for 275k chars, Pro $99 for 1.238M, Scale $299 for 3.738M, Business $990 for 12.375M (v2/v3 chars). The pricing page does not name Vietnamese. It gives only language counts (v3 70+, v2 29, Flash 32). — [elevenlabs.io/pricing/api](https://elevenlabs.io/pricing/api)
- Vbee: Realtime API max 300 characters per request, Batch API for long text. Pricing was updated in 05/2025 and 01/02/04-2026, but per-character API rates were not found. App add-on example: 1.5M chars for USD 8.59 (app price, not API). — [api-docs.vbee.vn](https://api-docs.vbee.vn/vbee-api/text-to-speech/realtime-api); [help.vbee.vn](https://help.vbee.vn/docs); [App Store](https://apps.apple.com/app/id6737223131)
- FPT.AI TTS: pricing page says "contact for detailed pricing" (1900 638 399). It has voices banmai (northern female) and lannhi (southern female), and the endpoint returns a link to the audio file. — [docs.fpt.ai tts-pricing](https://docs.fpt.ai/docs/en/speech/documentation/tts-pricing); [docs.fpt.ai TTS](https://docs.fpt.ai/docs/en/speech/api/text-to-speech)
- Viettel AI and Zalo AI TTS: not researched (budget).

**Avatar / lip-sync**
- MuseTalk (open source): real-time 30 FPS face generation at 256×256 on an NVIDIA V100. — [arXiv 2410.10122](https://arxiv.org/html/2410.10122v3); [GitHub TMElyralab/MuseTalk](https://github.com/TMElyralab/MuseTalk)
- MuseTalk 1.5 README: up to 4x speedup on RTX 5090. — [huggingface MuseTalk1.5](https://huggingface.co/marcosremar2/MuseTalk1.5)
- Unofficial: minimum 8 GB VRAM, RTX 4090 (24 GB) ideal. Notes jitter from single-frame generation in live use. — [github.com/herehere14/MuseTalk](https://github.com/herehere14/MuseTalk)
- NVIDIA Maxine LipSync NIM (a different product): RTX 4090 at 1080p does 56 FPS for 1 stream and 31 FPS for 2 concurrent streams. — [docs.nvidia.com Maxine LipSync](https://docs.nvidia.com/nim/maxine/lipsync/performance-results)
- TNova's commercial app asks for Win10/11, ≥16 GB RAM and an NVIDIA RTX GPU, with cloud-side rendering. — [tnova.vn](https://tnova.vn/)

### Inferences (calculations; assumptions flagged)
- **Hours assumed:** 10 h/day × 30 = 300 h = 18,000 min/month.
- **LiveAvatar Business:** LITE needs 18,000 credits, so $475 + 12,000 × $0.09 = **$1,555/month (≈40M VND)**. FULL needs 36,000 credits, so $475 + 30,000 × $0.09 = **$3,175/month (≈83M VND)**. Sessions are also capped at 60 min, which needs a reconnect, and there is no documented RTMP, so you would likely capture a browser window into OBS. Vietnamese is unconfirmed.
- **TTS if every second is generated live:** assuming ~800 characters per minute of Vietnamese speech (an assumption, not sourced), 18,000 min ≈ 14.4M chars/month. That is ≈$432 (≈11M VND) on Google Chirp 3 HD and ≈$576 (≈15M VND) on ElevenLabs Flash. In practice the product-pitch script can be pre-rendered once and looped, with only comment replies generated live. That cuts TTS to a small fraction, likely under 1–2M VND/month.
- **LLM for replies:** at Flash-Lite prices, even 10k replies/month × ~2k tokens is about 20M input tokens ≈ $2 plus output ≈ $1–2, so it is negligible. Truliva could reuse its existing RAG (product/warranty knowledge) for grounded answers, but should not share the Free-Tier key that the production Messenger bot depends on.
- **Hardware (assumption, not priced from a source):** a PC with an RTX 4070 Ti/4080/4090 class GPU (12–24 GB VRAM), 32 GB RAM and wired internet. Running 10 h/day at ~400 W uses ~120 kWh/month (electricity cost not sourced). Upload for a 1080p vertical stream is typically ~4–6 Mbps sustained (general knowledge, not sourced).
- **Typical monthly total for a small/medium seller (inference):**
  - Turnkey VN vendor: 1–8M VND/month (+VAT, ± 1% GMV for QORAI), no GPU needed.
  - TNova self-run: ~8.8M VND/month including VAT, on an existing mid-range PC.
  - DIY: ~1–15M VND/month variable, plus a one-time PC and staff/dev time.
  - Hosted interactive avatar API (LiveAvatar): ~40–83M VND/month.

### Gaps
- No sourced Vietnamese PC/GPU retail prices or electricity tariff.
- No measured MuseTalk FPS on consumer RTX cards or quality data for Vietnamese phonemes (Vietnamese is tonal, and lip-sync models trained mostly on Chinese/English may look off). Needs a test.
- Vbee, FPT.AI, Viettel and Zalo per-character API rates were not published or not found.
- OBS plugin options (e.g. for reading Shopee comments) were not researched. Shopee does not appear to offer a public comment-reading API for live, which is unverified and important for DIY real-time interaction.

## 4. Rights and consent for cloning a staff member's face or voice

### Takeaway
Vietnam's Personal Data Protection Law 91/2025/QH15 (in force 01/01/2026, guided by Decree 356/2025/NĐ-CP) treats biometric data as sensitive and has specific provisions for advertising and AI. Cloning an employee's face and voice for an AI MC should therefore rest on explicit, written, purpose-specific consent with withdrawal terms, separate from the labour contract. Specific deepfake/virtual-human advertising rules were not found.

### Cited Findings
- Law 91/2025/QH15 on Personal Data Protection was passed 26/06/2025 and takes effect 01/01/2026. — [thuvienphapluat.vn](https://thuvienphapluat.vn/van-ban/Bo-may-hanh-chinh/Luat-Bao-ve-du-lieu-ca-nhan-2025-so-91-2025-QH15-625628.aspx); [KPMG](https://kpmg.com/vn/vi/home/phan-tich-chuyen-sau/2025/06/vietnam-new-personal-data-protection-law.html)
- Biometric data counts as sensitive personal data. Ordinary portrait photos are often treated as basic personal data, so the two need to be distinguished. — [luatminhkhue.vn](https://luatminhkhue.vn/thong-tin-sinh-trac-hoc-cua-cong-dan-gom-nhung-gi.aspx); [PwC](https://www.pwc.com/vn/vn/publications/legal-news-brief/250811-personal-data-protection-law.html)
- The law includes sector provisions for advertising, social networks, AI and metaverse (content not detailed in sources found). Fines go up to 10x the revenue from illegal personal-data trading. — [EY legal alert](https://www.ey.com/content/dam/ey-unified-site/ey-com/vi-vn/technical/tax/documents/legal-alert-july-2025-personal-data-protection-law-vn.pdf)
- Decree 356/2025/NĐ-CP (issued 31/12/2025) details implementation. — [vbpl.moj.gov.vn](https://vbpl.moj.gov.vn/TW/Lists/vbpq/Attachments/187276/ND.356.2025.doc)
- Shopee's rules prohibit "unauthorised likeness". — [syntopia.ai](https://syntopia.ai/is-ai-live-selling-allowed-on-shopee/)
- ViAI offers to generate a "real-person avatar" from the shop's own face. — [viai.vn](https://viai.vn/ai-live-shopee)

### Inferences
- Practical safeguards: get a separate written consent covering face and voice cloning, the platforms, the duration, compensation and the right to revoke with deletion. Add a clause on what happens when the employee leaves. Put contractual limits on the vendor's reuse and retention of the source footage and voice model. Label the stream as AI, per Shopee's declaration and labeling requirements.
- A stock or synthetic avatar avoids most consent risk. A cloned real employee raises trust but adds legal and offboarding risk.
- Civil Code right-to-image (Art. 32) almost certainly applies too, but it was not verified with a source in this session.

### Gaps
- No source found on Vietnamese rules specific to deepfakes or virtual humans in advertising, or on Advertising Law requirements for AI presenters.
- The exact consent-form requirements for sensitive data under Decree 356/2025 were not read in full text.
