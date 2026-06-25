import { describe, it, expect } from 'vitest';
import {
  buildHashtags,
  buildCaption,
  buildPostingNotes,
} from '../posting-package.js';

describe('buildHashtags', () => {
  it('emits the six tags in fixed order with the category tag at index 2', () => {
    expect(buildHashtags('fitness-tools')).toEqual([
      '#tiktokshop',
      '#healthiswealth',
      '#fitnesstools',
      '#healthfinds',
      '#tiktokmademebuyit',
      '#wellness',
    ]);
  });

  it('strips every hyphen from the category tag', () => {
    expect(buildHashtags('sleep-wellness')).toContain('#sleepwellness');
  });

  it('leaves a hyphen-free category unchanged', () => {
    expect(buildHashtags('supplements')[2]).toBe('#supplements');
  });

  it('keeps the leading two tags fixed regardless of category', () => {
    expect(buildHashtags('anything').slice(0, 2)).toEqual([
      '#tiktokshop',
      '#healthiswealth',
    ]);
  });

  it('keeps the trailing three tags fixed regardless of category', () => {
    expect(buildHashtags('anything').slice(-3)).toEqual([
      '#healthfinds',
      '#tiktokmademebuyit',
      '#wellness',
    ]);
  });
});

describe('buildCaption', () => {
  const hashtags = ['#a', '#b', '#c'];

  it('includes the affiliate CTA block when access is live', () => {
    expect(buildCaption('Magnesium Glycinate', hashtags, true)).toBe(
      'Magnesium Glycinate\n\n🔗 Link in bio or search TikTok Shop\n\n#a #b #c',
    );
  });

  it('omits the CTA during the pilot phase', () => {
    expect(buildCaption('Magnesium Glycinate', hashtags, false)).toBe(
      'Magnesium Glycinate\n\n#a #b #c',
    );
  });

  it('does not mention the link CTA when access is off', () => {
    expect(buildCaption('Foam Roller', hashtags, false)).not.toContain(
      'Link in bio',
    );
  });

  it('joins hashtags with single spaces', () => {
    expect(buildCaption('X', ['#one', '#two'], false)).toContain('#one #two');
  });
});

describe('buildPostingNotes', () => {
  const base = {
    productName: 'Sleep Tracker Ring',
    category: 'sleep-wellness',
    score: 87,
    shopPerformanceScore: 96,
    suggestedPostTimeLabel: '6/25/2026, 7:00:00 AM',
  };

  it('interpolates every product field into the header', () => {
    const notes = buildPostingNotes({ ...base, hasAffiliateAccess: true });

    expect(notes).toContain('Product: Sleep Tracker Ring');
    expect(notes).toContain('Category: sleep-wellness');
    expect(notes).toContain('Score: 87');
    expect(notes).toContain('Shop performance: 96%');
    expect(notes).toContain('Suggested post time: 6/25/2026, 7:00:00 AM');
  });

  it('uses the affiliate action item when access is live', () => {
    const notes = buildPostingNotes({ ...base, hasAffiliateAccess: true });

    expect(notes).toContain('- [ ] Add TikTok Shop product link');
    expect(notes).not.toContain('NO affiliate link');
  });

  it('uses the pilot-phase reminder when access is off', () => {
    const notes = buildPostingNotes({ ...base, hasAffiliateAccess: false });

    expect(notes).toContain(
      '- [ ] NO affiliate link (pilot phase — building subscribers)',
    );
    expect(notes).not.toContain('- [ ] Add TikTok Shop product link');
  });

  it('separates the header from the checklist with a blank line', () => {
    const notes = buildPostingNotes({ ...base, hasAffiliateAccess: true });

    expect(notes).toContain('Shop performance: 96%\n\nPosting checklist:');
  });

  it('orders the checklist with the affiliate item first', () => {
    const notes = buildPostingNotes({ ...base, hasAffiliateAccess: true });
    const lines = notes.split('\n');
    const checklistStart = lines.indexOf('Posting checklist:');

    expect(lines.slice(checklistStart + 1)).toEqual([
      '- [ ] Add TikTok Shop product link',
      '- [ ] Verify video plays correctly',
      '- [ ] Copy caption from caption.txt',
      '- [ ] Post at suggested time for best reach',
    ]);
  });
});
