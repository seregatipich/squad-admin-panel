import { describe, expect, it } from 'vitest';
import { formFromSettings, isValidIpOrCidr, settingsFromForm } from './helpers';

describe('isValidIpOrCidr', () => {
  it('accepts a bare IPv4 address', () => {
    expect(isValidIpOrCidr('10.0.0.5')).toBe(true);
  });

  it('accepts an IPv4 CIDR block with all-zero host bits', () => {
    expect(isValidIpOrCidr('192.168.0.0/16')).toBe(true);
    expect(isValidIpOrCidr('10.0.0.0/8')).toBe(true);
  });

  it('rejects an IPv4 CIDR with nonzero host bits', () => {
    expect(isValidIpOrCidr('10.0.0.1/8')).toBe(false);
  });

  it('accepts a bare IPv6 address and an IPv6 CIDR block', () => {
    expect(isValidIpOrCidr('::1')).toBe(true);
    expect(isValidIpOrCidr('2001:db8::/32')).toBe(true);
  });

  it('rejects an IPv6 CIDR with nonzero host bits', () => {
    expect(isValidIpOrCidr('2001:db8::1/32')).toBe(false);
  });

  it('rejects junk input', () => {
    expect(isValidIpOrCidr('999.1.2.3')).toBe(false);
    expect(isValidIpOrCidr('abc')).toBe(false);
    expect(isValidIpOrCidr('')).toBe(false);
  });

  it('rejects an out-of-range prefix', () => {
    expect(isValidIpOrCidr('10.0.0.0/33')).toBe(false);
    expect(isValidIpOrCidr('2001:db8::/129')).toBe(false);
  });

  it('accepts an IPv6 address with an embedded IPv4 literal, matching node:net.isIP', () => {
    expect(isValidIpOrCidr('::ffff:192.0.2.1')).toBe(true);
    expect(isValidIpOrCidr('::ffff:192.0.2.1/128')).toBe(true);
  });
});

const SETTINGS = {
  shared_ip: 50,
  shared_name: 25,
  created_after_last_ban: 15,
  close_steam_id: 10,
  close_steam_id_range: 10000,
  coplay: -30,
  coplay_min_hours: 10,
  max_candidates: 1000,
};

describe('settingsFromForm', () => {
  it('round-trips the stored scoring', () => {
    expect(settingsFromForm(formFromSettings(SETTINGS))).toEqual({ ok: true, body: SETTINGS });
  });

  it('refuses what validate_settings refuses', () => {
    const form = formFromSettings(SETTINGS);
    for (const bad of [
      { shared_ip: '1001' },
      { coplay: '-1001' },
      { shared_name: '1.5' },
      { shared_name: '' },
      { max_candidates: '0' },
      { max_candidates: '1001' },
      { close_steam_id_range: '-1' },
      { coplay_min_hours: '-1' },
    ]) {
      expect(settingsFromForm({ ...form, ...bad })).toMatchObject({ ok: false });
    }
    expect(settingsFromForm({ ...form, coplay: '-1000', max_candidates: '1' })).toMatchObject({
      ok: true,
    });
  });
});
