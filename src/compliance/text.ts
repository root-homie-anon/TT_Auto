import type { Script } from '../stages/types.js';

// Phrase rules for everything a viewer reads or hears. Over-blocking costs a rewrite; under-blocking
// costs an account strike, so the patterns lean strict.

/** Design doc 3.1: no reward, trade or trick for engagement. Asking a real question is fine. */
const ENGAGEMENT_BAIT: readonly RegExp[] = [
  /\bfollow(?:ing)?\s+(?:me|us|for|to|if|and|back|4|this|my|our|along)\b/,
  /\bfollow\s*[.!]*$/,
  /\b(?:f4f|l4l|follow\s*4\s*follow|like\s*(?:for|4)\s*like)\b/,
  /\blike\s+(?:if|this|and|to|for)\b/,
  /\bdouble\s*-?\s*tap\b/,
  /\b(?:smash|hit|tap)\s+(?:that\s+|the\s+)?(?:like|follow|share|heart)\b/,
  /\b(?:comment|tag|share|save|repost|like)\b[^.!?]{0,40}\b(?:to|and|for)\s+(?:get|win|receive|unlock|enter|claim|a\s+chance|a\s+free|the\s+link)\b/,
  /\btag\s+(?:a|your|\d+|someone)\b/,
  /\b(?:giveaway|prizes?|win|winners?|reward(?:s|ed)?|free\s+gift)\b/,
  /\bshare\s+(?:this|with)\b/,
];

/** Design doc 3.7: no invented people, experience or results. */
const FABRICATED_PROOF: readonly RegExp[] = [
  /\bbefore\s*(?:and|&|\/)\s*after\b/,
  /\bi(?:'ve|\s+have)?\s+(?:tried|tested|used|bought|been\s+using|lost)\b/,
  /\b(?:changed|saved)\s+my\s+life\b/,
  /\b(?:doctors?|experts?|scientists?|dermatologists?|nutritionists?)\s+(?:recommend|agree|say|approve|swear)\w*\b/,
  /\b(?:doctor|expert|dermatologist)[\s-]+(?:recommended|approved)\b/,
  /\b(?:clinically|scientifically|medically)\s+(?:proven|tested)\b/,
  /\bas\s+an?\s+(?:doctor|nurse|expert|pharmacist|dietitian|nutritionist)\b/,
  /\b(?:my|our)\s+(?:customers?|clients?|patients?)\s+(?:say|said|love|loved)\b/,
];

/** TikTok Shop bans game-of-chance framing in videos even when nothing can be won. */
const CHANCE_GAME: readonly RegExp[] = [
  /\b(?:lottery|lotto|roulette|raffles?|sweepstakes?|jackpot|casino|slot\s+machines?|claw\s+machines?)\b/,
  /\b(?:gambl(?:e|es|ed|ing|er|ers)|wagers?)\b/,
  /\blucky\s+(?:draw|spin|wheel|scoops?|dip)\b/,
  /\b(?:spin|spinning)\s+(?:the|a|to|for)\b/,
  /\bplace\s+your\s+bets?\b/,
];

/** Lower-case, one space between words, no invisible characters or typographic quotes to hide behind. */
export function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/[‘’]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every piece of text in the video and its caption; hashtags count, because viewers read them. */
export function scriptTexts(script: Script): string[] {
  const tags = script.hashtags.map((h) => h.slice(1).replace(/_/g, ' '));
  return [script.voiceover, ...script.onScreen, script.caption, ...tags].map(normalize);
}

export function findEngagementBait(texts: readonly string[]): string[] {
  return findAll(texts, ENGAGEMENT_BAIT);
}

export function findFabricatedProof(texts: readonly string[]): string[] {
  return findAll(texts, FABRICATED_PROOF);
}

export function findChanceGame(texts: readonly string[]): string[] {
  return findAll(texts, CHANCE_GAME);
}

/** Channel-banned phrases in any inflection: "treat" also catches "treats" and "treatment". */
export function findBannedPhrases(texts: readonly string[], phrases: readonly string[]): string[] {
  return findAll(texts, phrases.map(phrasePattern));
}

function findAll(texts: readonly string[], patterns: readonly RegExp[]): string[] {
  return [
    ...new Set(
      texts.flatMap((t) =>
        patterns.map((p) => p.exec(t)?.[0].trim()).filter((m) => m !== undefined),
      ),
    ),
  ];
}

function phrasePattern(phrase: string): RegExp {
  const words = normalize(phrase)
    .split(/[\s-]+/)
    .map((w) => {
      const stem = w.replace(/e$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return `${stem}(?:e|es|ed|s|ing|er|ers|ment|ments)?`;
    });
  // Letters only on both sides: "heal" must not fire inside "health".
  return new RegExp(`(?<![\\p{L}\\p{N}])${words.join('[\\s-]*')}(?![\\p{L}\\p{N}])`, 'u');
}
