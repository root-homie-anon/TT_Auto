# TikTok policy check, 2026-12-22

Answers design section 10.2 from TikTok's own US pages. Pages were read as extracted text and searched by topic, not reviewed line by line, and text inside their example images was not read. "Not found" means those searches did not turn it up, not that no rule exists. Where a reading is ours, it says so.

## The finding that changes the plan

**Showcase mode as designed (section 4.2: camera moves over untouched product photos, AI scenes, AI voiceover, nobody on screen) looks non-compliant.** Two pages, both updated 2026-12-18:

- [Requirements for High-Quality Videos and LIVEs](https://seller-us.tiktok.com/university/essay?knowledge_id=4581457528243969&lang=en), "When Posting a Video": "Do not use still, looping, or scrolling images through the entire video without featuring your face and the physical product."
- [Content Policy](https://seller-us.tiktok.com/university/essay?knowledge_id=6837891779151617&lang=en) prohibits "Content that lacks active engagement, such as videos or LIVEs where the creator does not speak, interact with viewers, appear on screen, or meaningfully present or demonstrate the product." It adds that AI content "may be considered misleading or low-quality if it replaces real product demonstration with synthetic visuals that do not help shoppers understand the product accurately."

Our reading: real footage of the real product has to carry each shoppable video, either the seller's video (with permission to use it) or a short clip the owner films with a sample. Filming and samples are out of scope by the owner's decision, so seller video is the option that fits today. It does not show the creator's face, so some risk remains. AI can still do scenes, captions, script and narration around it. Avatar mode (4.3) carries the same risk, because an AI person is not the creator demonstrating the item.

Growth mode is not shoppable, so these Shop rules do not directly govern it.

## Design rules against the official text

| Design rule | Official text | Status |
|---|---|---|
| 3.1 No engagement bait | Community Guidelines ban fake engagement and tricking the recommendation system. The Shop guide lists "encouraging viewers to like, follow, comment, and share" as a best practice. | Our rule is stricter than the text found. Keep it. The quoted like-for-like wording was not found. |
| 3.2 Real product, unaltered | [AIGC requirements](https://seller-us.tiktok.com/university/essay?knowledge_id=491489038501663&lang=en) (2026-09-02): no altering "size, color, material, quantity, bundle contents, features, compatibility, safety attributes, or performance". | Confirmed. Compatibility and safety attributes are missing from our list. |
| 3.3 No generative motion on the product | Same page bans AI that would "make a static product appear animated" and turning "flat (2D) products into fake 3D or rotating visuals". Adjusting lighting and changing backgrounds is permitted if product information is unaltered. | Confirmed |
| 3.4 Low-quality AIGC pattern | See above. | Confirmed, and stronger than designed |
| 3.5 No bulk templates | Content Policy: posts from the same template with "only minimal edits such as minor changes to poses, background, introduction" count as repetitive, even with different music or voiceover. | Confirmed |
| 3.6 Label AI | [Community Guidelines](https://www.tiktok.com/community-guidelines/en/integrity-authenticity/) (effective 2026-09-24) require a label on realistic AI scenes or people. The AIGC page accepts the posting toggle or on-video text. | Confirmed |
| 3.7 No fabricated people or proof | AIGC page: no fake professionals, no use of another person's likeness or voice without permission. | Confirmed |
| 3.8 Health claims | [Health requirements](https://seller-us.tiktok.com/university/essay?knowledge_id=4545471832983342&lang=en) (2026-10-30): no medical claims, no weight-change promises, no GLP-1 products except ones marketed as support for people using those medicines. | Confirmed |
| 3.8 Rule from 2026-10-19 on AI in health videos | Reported by third parties and attributed to TikTok Shop Academy. | Not found on the official pages searched |
| 3.9 Six violations in 90 days | [Creator Health Rating](https://seller-us.tiktok.com/university/essay?identity=1&role=2&knowledge_id=5054301796321070&lang=en) (2026-10-12): a 0 to 1,000 score with penalties at 150, 100, 50 and 0; deductions reset after 90 days. [Enforcement policy](https://seller-us.tiktok.com/university/essay?knowledge_id=6837869503317761&lang=en) (2026-10-09) allows permanent withholding of commissions. | Six-violation count not found |
| Thresholds: 1,000 to apply, pilot under 5,000 | [Eligibility](https://seller-us.tiktok.com/university/essay?knowledge_id=6939143037667118&lang=en) (2026-09-25) and [Pilot](https://seller-us.tiktok.com/university/essay?knowledge_id=5526872163927850&lang=en) (2026-12-11): at least 30 days, 3 shoppable videos a day and 3 shoppable LIVEs a week. | Confirmed |
| Link sharing under 1,000 since 2026-12-15 | | Not found on the official pages searched |
| Account-level For You ineligibility | Community Guidelines let TikTok restrict an account's reach in the For You feed for deceptive behavior. | The 2024 repeat-offender rule was not found |

## New to the design

1. **Mass-produced content has its own penalty.** Accounts that "frequently publish and mass-produce low-cost content" and repeatedly break content policy become Extended Pilot Creators: 3 shoppable videos a week instead of 3 a day (Pilot page). Volume is a risk here, not a strength.
2. **Game-of-chance framing is banned in Shop videos** "even when creators are not engaging viewers or offering a chance to win a prize" (Content Policy). The pause mechanic is meant for non-shoppable videos, so keep it off shoppable ones. The gate now also rejects lottery, roulette, raffle and lucky-draw wording in every video.

## Changes needed

- Done on this branch: the `chance-game` gate check, and the same rule in the writer prompt.
- Before any showcase build: decide where real product footage comes from (design 10.1 and 4.2). The gate already rejects all showcase videos.
- When the showcase gate is built: require real product footage, and check compatibility and safety claims.
- Before wellness: confirm the 2026-10-19 rule in the TikTok Shop app or with support.
