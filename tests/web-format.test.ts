import { describe, expect, it } from 'vitest';
import { companyInitials, timeAgo, usd } from '../web/src/format';

describe('company avatar initials', () => {
  it('uses the first letters of two words, or the first two letters of one word', () => {
    expect(companyInitials('Strada Education Foundation')).toBe('SE');
    expect(companyInitials('Firework')).toBe('FI');
    expect(companyInitials('Q')).toBe('Q');
  });

  it('skips punctuation and a leading "The", and never returns an empty avatar', () => {
    expect(companyInitials('The Trade Desk')).toBe('TD');
    expect(companyInitials('AT&T')).toBe('AT');
    expect(companyInitials('  ')).toBe('?');
    expect(companyInitials('Électricité de France')).toBe('ÉD');
  });
});

describe('formatting', () => {
  it('describes how long ago something happened', () => {
    const now = Date.now();
    expect(timeAgo(now - 5_000)).toBe('just now');
    expect(timeAgo(now - 9 * 60_000)).toBe('9 min ago');
    expect(timeAgo(now - 3 * 3_600_000)).toBe('3 h ago');
    expect(timeAgo(now - 86_400_000)).toBe('1 day ago');
  });

  it('shows tiny costs with more decimals', () => {
    expect(usd(0.0012)).toBe('$0.0012');
    expect(usd(1.5)).toBe('$1.50');
  });
});
