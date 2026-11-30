import { describe, expect, it } from 'bun:test';
import { deployStopWords, diagnosisSpeaksFor } from './deploy-stop';

describe('a stopped deploy says why without the diagnosis, and what to do (BR-106)', () => {
  it('a part that won’t start is the diagnosis’s to explain; the certificate is not', () => {
    expect(diagnosisSpeaksFor({ key: 'start' })).toBe(true);
    expect(diagnosisSpeaksFor({ key: 'health' })).toBe(true);
    expect(diagnosisSpeaksFor({ key: 'image' })).toBe(true);
    expect(diagnosisSpeaksFor({ key: 'https' })).toBe(false);
  });

  it('a certificate failure names the address, what Let’s Encrypt said, and leads to the address', () => {
    expect(
      deployStopWords(
        { key: 'https', title: 'HTTPS certificate' },
        { part: 'web', host: 'shop.example.com', certError: 'DNS problem: NXDOMAIN looking up A for shop.example.com.', reading: 'none' },
      ),
    ).toEqual({
      headline: 'shop.example.com has no HTTPS certificate yet.',
      cause:
        'The certificate couldn’t be issued. Let’s Encrypt said “DNS problem: NXDOMAIN looking up A for shop.example.com”. Usually the address doesn’t point at your server yet, or port 80 can’t be reached from the internet. The app itself is running.',
      lead: 'address',
    });
  });

  it('a part with no answer yet leads with starting it again, and never blames anything', () => {
    const w = deployStopWords({ key: 'start', title: 'Start web' }, { part: 'web', host: null, certError: null, reading: 'none' });
    expect(w.headline).toBe('web stopped at “Start web”.');
    expect(w.lead).toBe('retry');
    expect(deployStopWords({ key: 'health', title: 'Health check' }, { part: null, host: null, certError: null, reading: 'error' }).cause).toBe(
      'swarmy couldn’t read why just now. Starting it again is safe: nothing about it changes.',
    );
  });
});
