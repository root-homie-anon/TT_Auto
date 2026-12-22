# TikTok Shop Content Engine: Design Doc

Status: design, ready for a build session
Researched: 2026-12-21. Platform rules below change often; re-verify the items in section 10 before relying on them.

## How to use this doc (for the Claude Code session)

This is the agreed design for a content engine that produces ready-to-post TikTok videos for four affiliate channels. Build it in the phases in section 9. Section 3 is a set of hard constraints: treat them as requirements, not suggestions. Section 10 lists what is unverified or undecided; ask the owner about the decisions there before building the stage they affect. Do not add automated publishing, account automation, or any engagement exchange between accounts; those are out of scope by decision.

## 1. Goal and scope

Grow four TikTok channels to the 1,000 followers needed for the standard US TikTok Shop Affiliate Creator account, then sell marketplace products through them, using fully AI-generated content built around real product imagery.

In scope:
- Product selection support (scoring and shortlisting)
- Concept and script generation
- Asset and video generation
- A compliance gate on every video
- A hand-off package per video for manual posting
- A feedback loop fed by manually imported performance data

Out of scope:
- Automated publishing or any login to TikTok accounts (the owner posts by hand)
- LIVE selling (TikTok Shop bans AI-generated voices in LIVE)
- Filmed footage or physical samples
- Offering this as a service to other accounts (possible later; keep per-channel config clean so it can be extracted)

## 2. Channels

| Channel | Niche | Video style | Rollout order |
|---|---|---|---|
| Survival | Preparedness and outdoor gear | Product showcase | 1 |
| Tech | Gadgets and desk/phone accessories | Product showcase | 1 |
| Clothing | Women's clothing | AI avatar wearing the real garment | 2 |
| Wellness | Health and wellness supplements | Product showcase, label facts only | 3 |

Order follows policy risk: survival and tech tolerate synthetic scenes; clothing depends on garment fidelity; supplements is the most restricted category. One ID can verify up to five TikTok Shop creator accounts, so four fit under one owner.

## 3. Platform constraints (hard requirements)

Growth content (non-shoppable) is governed by TikTok's Community Guidelines. Shoppable content is also governed by TikTok Shop's Creator and Content Policy.

1. **No engagement bait.** Content that tricks or manipulates people to raise engagement, including like-for-like promises and false incentives, is ineligible for the For You feed. No "follow to get X", no follow-for-follow, no rewards for engaging.
2. **The product must be the real product.** Shoppable videos must clearly and accurately show the physical product. AI may not fabricate, modify or exaggerate it: no changes to size, color, material, quantity, bundle contents, features or performance.
3. **No generative motion on the product.** Do not run product photos through image-to-video or any model that re-renders the product. Reported prohibited examples: fake 3D visuals from flat products, unrealistic animation of static products, added glow or lighting effects.
4. **Avoid the "Low Quality AIGC" pattern.** Reported triggers: still images only, text-to-speech over stills, no person on screen, AI visuals replacing a real demonstration, many near-identical videos. Motion and variety must be designed in.
5. **No bulk templates.** The same template posted repeatedly is removed as repetitive content. Structure must vary, not just hooks and backgrounds.
6. **Disclose AI.** Fully or significantly AI-generated content gets the AI-generated label. The label is set at post time, so the hand-off package must remind the owner.
7. **No fabricated people or proof.** No fake experts, testimonials, before/after results, or real people's likeness or voice.
8. **Health claims.** Wellness scripts state only what is on the product label (ingredients, serving, format). No benefit, treatment, weight-loss or GLP-1 claims. Reported rule from 2026-10-19: health categories may not use AI to show core product effects.
9. **Enforcement.** Six of the same violation in a rolling 90 days can remove e-commerce permissions and freeze commissions. The compliance gate fails closed.

Account thresholds: 1,000 followers to apply as a US Affiliate Creator; under 5,000, approved creators enter a pilot of at least 30 days with caps on shoppable posts and on which products they can promote. Since 2026-12-15, eligible US creators under 1,000 may get affiliate link sharing only (no shoppable videos).

## 4. Content modes

### 4.1 Growth mode: the pause-lottery (0 to 1,000 followers)

The mechanic kept from the "bubble wrap method": a fast loop the viewer pauses to land on a result, then comments what they got. It earns retention, rewatches and comments. What is dropped: any reward for following and any creator-to-creator follow exchange.

Rules:
- The outcome is real: frames cycle and the pause decides the item. No promise the video does not keep.
- Items are niche category items (for example "hand-crank radio", "water filter"), AI-rendered and generic, not specific listings. This keeps growth videos outside the product-accuracy rule.
- The prompt is a real question tied to the niche, so comments come from future buyers.
- Follows are earned by series structure (numbered episodes, recurring formats), never requested as a trade.
- AI label on every video.

Starting formats per channel:
- Survival: "Power is out for 72 hours. Pause to see the one item you get."
- Tech: "Pause for your desk upgrade under $25."
- Clothing: outfit roulette for a named occasion.
- Wellness: morning-routine or habit roulette. Never outcomes or conditions.

Comment tallies are demand data: the categories people say they got or wanted feed product selection (section 7).

### 4.2 Showcase mode: shoppable videos (survival, tech, wellness)

- Product pixels come only from the listing's real photos and seller video, used untouched.
- Motion comes from everything around the product: AI-generated scenes and environments, camera moves over the untouched photo, compositing, text and spec overlays, AI voiceover.
- Seller video is the only source of real product motion, so listings that have it are preferred.
- Structure rotates across formats: comparison, use-case scenario, spec breakdown, "three things nobody mentions", problem then product.

### 4.3 Avatar mode: clothing

- One consistent AI avatar (same face and body every video) so the channel reads as a persona. Must not resemble a real person.
- Virtual try-on driven by the listing's real product photos, so the avatar wears the actual garment.
- Only listings with clean multi-angle photos are eligible.
- Fidelity check compares the rendered garment with the listing: color, print, length, neckline, sleeve, fit. Any drift is a reject.

## 5. Pipeline

One pipeline, a config per channel. Each stage is an agent with a defined input and output so stages can be rebuilt independently.

| Stage | Input | Output |
|---|---|---|
| 1. Product intake and scoring | Listing data (see 10.1), comment tallies | Ranked shortlist per channel |
| 2. Concept | Shortlist item or growth category, channel config, format history | Concept: mode, format, hook, beat list |
| 3. Script | Concept, listing facts | Voiceover script, on-screen text, caption, hashtags |
| 4. Asset generation | Script, listing media | Scenes, voiceover audio, avatar/try-on renders |
| 5. Assembly | Assets | Vertical 9:16 video with captions |
| 6. Compliance gate | Video, script, listing | Pass with report, or reject with reasons |
| 7. Packaging | Passed video | Hand-off package (section 6) |
| 8. Feedback | Imported metrics and comments | Updated scores, format weights |

Scoring signal for stage 1: commission rate x price x sales velocity, discounted for creator saturation and policy risk, with eligibility filters for media quality (enough real photos; seller video preferred; multi-angle for clothing).

Compliance gate checks (fail closed):
- Engagement-bait phrase and pattern scan on script, on-screen text and caption
- Product pixel integrity: product regions match source listing media
- Claims check: every factual statement traceable to the listing or label; wellness restricted to label facts
- Garment fidelity check (clothing)
- Similarity check against the channel's last N videos to block near-duplicates
- No real-person likeness or voice; no fabricated testimonial or before/after
- AI-label reminder present in the package

## 6. Hand-off package

One folder per video:
- `video.mp4` (9:16, captions burned in or as sidecar)
- `caption.txt` (caption and hashtags)
- `post.md` (channel, mode, product link or ID to attach if shoppable, reminder to set the AI-generated label)
- `compliance.json` (each check, result, evidence)
- `meta.json` (IDs for concept, format, product; used by the feedback loop)

## 7. Feedback loop (manual import)

No platform integration. The owner exports or pastes per-video metrics (views, average watch time, completion, comments, follows, and for shoppable videos clicks and orders) and comment text. The engine then:
- Tallies comment answers by category to steer product selection (`npm run feedback`, columns in its usage text)
- Reweights formats by retention and follow rate per channel
- Flags formats whose reach collapses (possible feed-eligibility problem) for review

## 8. Suggested layout

```
engine/
  channels/        # one config per channel: niche, mode, formats, claim rules
  stages/          # one module per pipeline stage
  adapters/        # model/vendor adapters (video, image, voice, try-on)
  compliance/      # gate rules and checks
  data/            # listings, shortlists, metrics imports
  out/             # hand-off packages
```

Keep model vendors behind adapters; no vendor is chosen yet (section 10.3). The owner's build machine runs Windows.

## 9. Build phases

1. **Growth mode for survival and tech.** Stages 2 to 7 for pause-lottery videos. Done when a batch of varied, labeled, gate-passing videos is produced from channel config alone.
2. **Showcase mode for survival and tech.** Listing intake, product pixel integrity check, format rotation. Done when shoppable packages pass the gate with real listing media untouched.
3. **Feedback loop.** Metrics and comment import, tallies, reweighting.
4. **Clothing avatar mode.** Avatar, try-on, fidelity check.
5. **Wellness.** Only after re-verifying supplement rules (10.2).

## 10. Open items

### 10.1 Product data source (decision needed)
Not decided whether product discovery is automated or the owner supplies listings. Marketplace data access (commission, sales velocity, saturation) by API versus third-party tools is unverified. Default for v1: the owner supplies listing links or an export, and stage 1 scores what it is given. Keep intake behind an adapter so an automated source can replace it.

### 10.2 To verify against official pages
- Current TikTok Shop AIGC policy text, line by line (several details in section 3 come from third-party summaries)
- Current dietary supplement and health-content rules for creators
- Current pilot limits under 5,000 followers
- Whether the 2024 account-level For You ineligibility policy for repeat offenders is still in force

### 10.3 Vendor choices (decision needed)
Video, image, voice and virtual try-on models are not selected. Constraint on any choice: it must be able to composite untouched product pixels rather than regenerate them.

### 10.4 Known risk
The pause-lottery is a prompt to interact. It is designed to stay on the right side of the engagement-bait rule (real outcome, no incentive, real question), but that line is TikTok's to draw. Watch early reach per format and drop any format that gets suppressed.

## 11. Sources

Primary:
- TikTok Shop Creator and Content Policy Guide: https://seller-us.tiktok.com/university/essay?knowledge_id=4984474064766737&lang=en
- TikTok Community Guidelines, Integrity and Authenticity: https://www.tiktok.com/community-guidelines/en/integrity-authenticity/

Secondary (verify before relying on details):
- Affiliate link sharing under 1,000 followers: https://www.affiversemedia.com/tiktok-shop-affiliate-link-sharing/
- Affiliate requirements and pilot: https://www.toptal.com/creator/post/tiktok-shop-affiliate
- Five creator accounts per ID: https://virlo.ai/blog/tiktok-shop-affiliate-program
- Low Quality AIGC triggers: https://digitalshaheens.com/blog/tiktok-shop-low-quality-content-aigc-violation
- July 2026 AI content update: https://parker-lambert.com/news/tiktok-shops-july-2026-ai-content-update-what-sellers-and-creators-need-to-know/
- AI video rules summary incl. health categories: https://aliteq.com/tiktok-shop-and-meta-ai-video-ad-rules
- Creator enforcement (six violations in 90 days): https://ppc.land/tiktok-shop-bans-minors-from-selling-in-creator-videos-and-livestreams/
