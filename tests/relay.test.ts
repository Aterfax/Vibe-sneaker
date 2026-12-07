import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  AttemptRateLimiter,
  getClientIp,
  isHostAndPortWhitelisted,
  isPrivateOrRestrictedIp,
  parseBooleanEnv,
  parseBoundedInt,
  sanitizeHostInput,
  toPublicRelayPolicy,
  toPublicServerList,
  type OperatorWhitelistConfig,
} from '../server-utils.ts';

const strictWhitelist: OperatorWhitelistConfig = {
  mode: 'strict',
  allowedHosts: ['*.hoggitworld.com', 'atwar.online', '203.0.113.0/24', 'relay.example.com:42680'],
  allowedPorts: [42674, 42680],
  allowPrivate: false,
};

describe('getClientIp', () => {
  test('ignores spoofed X-Forwarded-For unless proxy trust is enabled', () => {
    assert.equal(getClientIp('1.2.3.4', '10.0.0.9', false), '10.0.0.9');
    assert.equal(getClientIp('1.2.3.4, 10.0.0.1', '10.0.0.9', true), '1.2.3.4');
  });

  test('falls back to the socket address for invalid forwarded values', () => {
    assert.equal(getClientIp('not-an-ip', '10.0.0.9', true), '10.0.0.9');
    assert.equal(getClientIp(undefined, undefined, true), 'unknown');
  });
});

describe('public roster redaction', () => {
  test('host, port and password never reach browsers', () => {
    const [entry] = toPublicServerList([
      {
        id: 'srv-1',
        name: 'Example',
        kind: 'TACVIEW_ACMI',
        host: 'secret.example.com',
        port: 42674,
        password: 'hunter2',
        theaterId: 'caucasus',
        notes: 'public note',
      },
    ]);
    assert.deepEqual(entry, {
      id: 'srv-1',
      name: 'Example',
      kind: 'TACVIEW_ACMI',
      theaterId: 'caucasus',
      notes: 'public note',
    });
  });

  test('policy exposes mode only, not patterns', () => {
    assert.deepEqual(toPublicRelayPolicy(strictWhitelist), {
      mode: 'strict',
      allowPrivate: false,
    });
  });
});

describe('isPrivateOrRestrictedIp', () => {
  test('blocks private, loopback, link-local and reserved IPv4', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.1.1',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '192.0.2.1',
      '198.51.100.1',
      '203.0.113.1',
    ]) {
      assert.equal(isPrivateOrRestrictedIp(ip), true, ip);
    }
    assert.equal(isPrivateOrRestrictedIp('8.8.8.8'), false);
    assert.equal(isPrivateOrRestrictedIp('1.1.1.1'), false);
  });

  test('blocks restricted IPv6 including embedded IPv4 forms', () => {
    for (const ip of [
      '::',
      '::1',
      'fe80::1',
      'fd00::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.1',
      '64:ff9b::a9fe:a9fe',
      '2001:db8::1',
      '2002:7f00:0001::1', // 6to4 embedding 127.0.0.1
      'not-an-ip',
    ]) {
      assert.equal(isPrivateOrRestrictedIp(ip), true, ip);
    }
    assert.equal(isPrivateOrRestrictedIp('2001:4860:4860::8888'), false);
    assert.equal(isPrivateOrRestrictedIp('::ffff:8.8.8.8'), false);
    assert.equal(isPrivateOrRestrictedIp('2002:0808:0808::1'), false);
  });
});

describe('isHostAndPortWhitelisted', () => {
  test('matches wildcard, exact, CIDR and host:port patterns', () => {
    assert.equal(isHostAndPortWhitelisted('gaw.hoggitworld.com', 42674, strictWhitelist), true);
    assert.equal(isHostAndPortWhitelisted('hoggitworld.com', 42674, strictWhitelist), true);
    assert.equal(isHostAndPortWhitelisted('atwar.online', 42674, strictWhitelist), true);
    assert.equal(isHostAndPortWhitelisted('203.0.113.7', 42674, strictWhitelist), true);
    assert.equal(isHostAndPortWhitelisted('relay.example.com', 42680, strictWhitelist), true);
    assert.equal(isHostAndPortWhitelisted('relay.example.com', 42674, strictWhitelist), false);
    assert.equal(isHostAndPortWhitelisted('evil.example.com', 42674, strictWhitelist), false);
    assert.equal(isHostAndPortWhitelisted('gaw.hoggitworld.com.evil.com', 42674, strictWhitelist), false);
  });

  test('open mode allows any host', () => {
    assert.equal(
      isHostAndPortWhitelisted('anything.example.com', 42674, { ...strictWhitelist, mode: 'open' }),
      true
    );
  });
});

describe('AttemptRateLimiter', () => {
  test('allows up to the limit per window, then blocks until it slides', () => {
    const limiter = new AttemptRateLimiter(3, 60_000);
    assert.equal(limiter.allow('1.2.3.4', 0), true);
    assert.equal(limiter.allow('1.2.3.4', 1_000), true);
    assert.equal(limiter.allow('1.2.3.4', 2_000), true);
    assert.equal(limiter.allow('1.2.3.4', 3_000), false);
    assert.equal(limiter.allow('5.6.7.8', 3_000), true); // other clients unaffected
    assert.equal(limiter.allow('1.2.3.4', 61_001), true); // window has slid
  });
});

describe('input parsing helpers', () => {
  test('sanitizeHostInput accepts hostnames and IPs, rejects URLs/userinfo', () => {
    assert.equal(sanitizeHostInput('gaw.hoggitworld.com'), 'gaw.hoggitworld.com');
    assert.equal(sanitizeHostInput(' 8.8.8.8 '), '8.8.8.8');
    assert.equal(sanitizeHostInput('2001:4860:4860::8888'), '2001:4860:4860::8888');
    assert.equal(sanitizeHostInput('https://example.com'), null);
    assert.equal(sanitizeHostInput('user@example.com'), null);
    assert.equal(sanitizeHostInput('example.com:42674'), null);
    assert.equal(sanitizeHostInput(''), null);
    assert.equal(sanitizeHostInput(42), null);
  });

  test('env parsers fall back on invalid values', () => {
    assert.equal(parseBoundedInt('8080', 3000, 1, 65535), 8080);
    assert.equal(parseBoundedInt('99999', 3000, 1, 65535), 3000);
    assert.equal(parseBoundedInt('abc', 3000, 1, 65535), 3000);
    assert.equal(parseBoundedInt(undefined, 3000, 1, 65535), 3000);
    assert.equal(parseBooleanEnv('true'), true);
    assert.equal(parseBooleanEnv('FALSE'), false);
    assert.equal(parseBooleanEnv('maybe', true), true);
    assert.equal(parseBooleanEnv(undefined), false);
  });
});
