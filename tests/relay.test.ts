import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  AcmiSnapshot,
  AttemptRateLimiter,
  getClientIp,
  isHostAndPortWhitelisted,
  isPrivateOrRestrictedIp,
  parseBooleanEnv,
  parseBoundedInt,
  parseTrustedProxyIps,
  trustForwardedHeaders,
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

  test('prefers the proxy-overwritten client-IP header over spoofable XFF', () => {
    // Cloudflare appends the real address to a client-supplied
    // X-Forwarded-For, so the first entry is attacker-controlled; the
    // single-value header it overwrites (CF-Connecting-IP) is not.
    assert.equal(getClientIp('1.2.3.4, 203.0.113.7', '10.0.0.9', true, '203.0.113.7'), '203.0.113.7');
    assert.equal(getClientIp('1.2.3.4', '10.0.0.9', true, '2001:db8::1'), '2001:db8::1');
  });

  test('ignores the client-IP header without proxy trust or when invalid', () => {
    assert.equal(getClientIp('1.2.3.4', '10.0.0.9', false, '203.0.113.7'), '10.0.0.9');
    assert.equal(getClientIp('1.2.3.4, 10.0.0.1', '10.0.0.9', true, 'not-an-ip'), '1.2.3.4');
    assert.equal(getClientIp(undefined, '10.0.0.9', true, ''), '10.0.0.9');
  });
});

describe('parseTrustedProxyIps', () => {
  test('unset or empty means unconfigured and trusts nobody by itself', () => {
    for (const raw of [undefined, '', '  ', ', ,']) {
      const list = parseTrustedProxyIps(raw);
      assert.equal(list.configured, false);
      assert.equal(list.validEntries, 0);
      assert.equal(list.isTrusted('127.0.0.1'), false);
    }
  });

  test('matches exact IPv4 and IPv6 addresses', () => {
    const list = parseTrustedProxyIps('127.0.0.1, ::1');
    assert.equal(list.configured, true);
    assert.equal(list.validEntries, 2);
    assert.equal(list.isTrusted('127.0.0.1'), true);
    assert.equal(list.isTrusted('127.0.0.2'), false);
    assert.equal(list.isTrusted('::1'), true);
    assert.equal(list.isTrusted('::2'), false);
    assert.equal(list.isTrusted(undefined), false);
    assert.equal(list.isTrusted('not-an-ip'), false);
  });

  test('matches CIDR ranges including boundaries', () => {
    const list = parseTrustedProxyIps('10.0.0.0/8, 192.168.1.0/24, 2001:db8::/32');
    assert.equal(list.isTrusted('10.0.0.0'), true);
    assert.equal(list.isTrusted('10.255.255.255'), true);
    assert.equal(list.isTrusted('11.0.0.0'), false);
    assert.equal(list.isTrusted('192.168.1.255'), true);
    assert.equal(list.isTrusted('192.168.2.1'), false);
    assert.equal(list.isTrusted('2001:db8:ffff::1'), true);
    assert.equal(list.isTrusted('2001:db9::1'), false);
  });

  test('normalises IPv4-mapped IPv6 peers and entries', () => {
    const list = parseTrustedProxyIps('127.0.0.1, 10.0.0.0/8');
    assert.equal(list.isTrusted('::ffff:127.0.0.1'), true);
    assert.equal(list.isTrusted('::ffff:10.1.2.3'), true);
    assert.equal(list.isTrusted('::ffff:11.1.2.3'), false);
    const mapped = parseTrustedProxyIps('::ffff:127.0.0.1, ::ffff:10.0.0.0/104');
    assert.equal(mapped.isTrusted('127.0.0.1'), true);
    assert.equal(mapped.isTrusted('10.9.9.9'), true);
    assert.equal(mapped.isTrusted('11.9.9.9'), false);
  });

  test('invalid entries are ignored and reported; valid ones still apply', () => {
    const list = parseTrustedProxyIps('nonsense, 127.0.0.1, 10.0.0.0/33, 999.1.1.1, ::1/129, 10.0.0.0/-1');
    assert.equal(list.configured, true);
    assert.equal(list.validEntries, 1);
    assert.deepEqual(list.invalidEntries, [
      'nonsense',
      '10.0.0.0/33',
      '999.1.1.1',
      '::1/129',
      '10.0.0.0/-1',
    ]);
    assert.equal(list.isTrusted('127.0.0.1'), true);
    assert.equal(list.isTrusted('10.0.0.1'), false);
  });

  test('configured list supersedes the TRUST_PROXY boolean', () => {
    const list = parseTrustedProxyIps('127.0.0.1');
    // Listed peer trusted even without the boolean; unlisted peer not
    // trusted even with it.
    assert.equal(trustForwardedHeaders('127.0.0.1', false, list), true);
    assert.equal(trustForwardedHeaders('203.0.113.9', true, list), false);
    // All-invalid list trusts nobody, boolean notwithstanding (fail closed).
    const broken = parseTrustedProxyIps('not-an-ip');
    assert.equal(trustForwardedHeaders('127.0.0.1', true, broken), false);
    // Unconfigured: legacy boolean behaviour unchanged.
    const unset = parseTrustedProxyIps(undefined);
    assert.equal(trustForwardedHeaders('203.0.113.9', true, unset), true);
    assert.equal(trustForwardedHeaders('203.0.113.9', false, unset), false);
    assert.equal(trustForwardedHeaders('203.0.113.9', true, undefined), true);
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
        groundUnits: { friendly: true, enemy: false },
      },
    ]);
    assert.deepEqual(entry, {
      id: 'srv-1',
      name: 'Example',
      kind: 'TACVIEW_ACMI',
      theaterId: 'caucasus',
      notes: 'public note',
      groundUnits: { friendly: true, enemy: false },
      allowedGroundModes: ['friendly', 'none'],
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


describe('AcmiSnapshot (shared-upstream late-joiner state)', () => {
  test('merges attributes, partial T= records, globals and frame time', () => {
    const snap = new AcmiSnapshot();
    snap.feed(
      'XtraLib.Stream.0\nTacview.RealTimeTelemetry.0\nFileType=text/acmi/tacview\nFileVersion=2.2\n' +
        '0,ReferenceLongitude=41,ReferenceLatitude=42,ReferenceTime=2026-12-07T14:00:00Z\n' +
        '#100\n' +
        'abc,Name=Viper,Type=Air+FixedWing,Coalition=Blue,T=0.1|0.2|3000|0|0|90\n' +
        'def,Name=Bandit,Type=Air+FixedWing,Coalition=Red,T=0.5|0.6|6000\n'
    );
    // Delta-only update: partial T= and a callsign; Name/Type must survive.
    snap.feed('#101\nabc,CallSign=Viper 1-1,T=0.11||3100\n');
    const rendered = snap.render();
    assert.match(rendered, /0,ReferenceLongitude=41,ReferenceLatitude=42/);
    assert.match(rendered, /#101/);
    assert.match(rendered, /abc,Name=Viper,Type=Air\+FixedWing,Coalition=Blue,T=0\.11\|0\.2\|3100\|0\|0\|90,CallSign=Viper 1-1/);
    assert.match(rendered, /def,Name=Bandit/);
    assert.equal(snap.entityCount, 2);
  });

  test('removals delete entities and events are not replayed', () => {
    const snap = new AcmiSnapshot();
    snap.feed('#10\nabc,Name=Viper,T=0|0|100\ndef,Name=Bandit,T=1|1|200\n0,Event=Message|hello\n');
    snap.feed('#11\n-abc\n');
    const rendered = snap.render();
    assert.doesNotMatch(rendered, /Viper/);
    assert.match(rendered, /Bandit/);
    assert.doesNotMatch(rendered, /Event=/);
    assert.equal(snap.entityCount, 1);
  });

  test('escaped commas and backslashes round-trip; split chunks and continuations work', () => {
    const snap = new AcmiSnapshot();
    snap.feed('#5\nabc,Name=Viper\\, Lead,Pilot=C:\\\\Pilot,T=0|0|100\\\n');
    snap.feed(',Type=Air+FixedWing\n');
    const rendered = snap.render();
    assert.match(rendered, /Name=Viper\\, Lead/);
    assert.match(rendered, /Pilot=C:\\\\Pilot/);
    assert.match(rendered, /Type=Air\+FixedWing/);
  });

  test('oversized upstream line is rejected', () => {
    const snap = new AcmiSnapshot();
    assert.throws(() => snap.feed(`abc,Name=${'x'.repeat(1000001)}`), /exceeds size limit/);
  });
});
