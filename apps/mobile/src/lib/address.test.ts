import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  candidates,
  isOnTailnet,
  isPrivate,
  isSafe,
  pageTitle,
  sessionCookie,
} from './address.ts';

const origins = (typed: string) => candidates(typed).map((url) => url.origin);

test('an address without a scheme is tried over https first', () => {
  assert.deepEqual(origins(' nas.local:8080 '), [
    'https://nas.local:8080',
    'http://nas.local:8080',
  ]);
  assert.deepEqual(origins('192.168.1.5:8080/albums/3'), [
    'https://192.168.1.5:8080',
    'http://192.168.1.5:8080',
  ]);
});

test('a scheme that was typed is kept', () => {
  assert.deepEqual(origins('http://nas:8080/'), ['http://nas:8080']);
  assert.deepEqual(origins('HTTPS://photos.example.com'), [
    'https://photos.example.com',
  ]);
});

test('nonsense has no candidates', () => {
  assert.deepEqual(origins(''), []);
  assert.deepEqual(origins('my photos'), []);
});

test('private hosts', () => {
  for (const host of [
    'nas',
    'nas.local',
    'nas.tail1234.ts.net',
    '10.0.0.2',
    '172.16.0.1',
    '192.168.1.5',
    '100.100.1.1',
    '127.0.0.1',
    '[::1]',
    '[fd7a:115c::1]',
  ]) {
    assert.equal(isPrivate(host), true, host);
  }
  for (const host of [
    'photos.example.com',
    '8.8.8.8',
    '172.32.0.1',
    '100.128.0.1',
    '[2606:4700::1]',
    'local.example.com',
  ]) {
    assert.equal(isPrivate(host), false, host);
  }
});

test('plain http is only used if asked for, or on a private host', () => {
  const safe = (typed: string, found: string) => isSafe(new URL(found), typed);
  assert.equal(safe('photos.example.com', 'https://photos.example.com'), true);
  assert.equal(safe('photos.example.com', 'http://photos.example.com'), false);
  assert.equal(safe('nas.local:8080', 'http://nas.local:8080'), true);
  assert.equal(safe('http://example.com', 'http://example.com'), true);
  // Redirected from HTTPS, which was asked for.
  assert.equal(safe('https://example.com', 'http://example.com'), false);
  assert.equal(safe(' HTTPS://nas.local', 'http://nas.local'), false);
});

test('the session is found among other cookies', () => {
  assert.equal(
    sessionCookie('photos_bbd790a8=50aa; Path=/; HttpOnly; Max-Age=2592000'),
    'photos_bbd790a8=50aa',
  );
  assert.equal(
    sessionCookie(
      'proxy=1; Expires=Thu, 01 Jan 2026 00:00:00 GMT, photos_0a=ff, b=2',
    ),
    'photos_0a=ff',
  );
  assert.equal(sessionCookie('photos_bbd790a8=; Max-Age=0'), null);
  assert.equal(sessionCookie(null), null);
});

test('titles are unescaped once', () => {
  assert.equal(pageTitle('<title>Bo &amp; family</title>'), 'Bo & family');
  assert.equal(pageTitle('<title>&amp;lt;</title>'), '&lt;');
  assert.equal(pageTitle('<p>no title</p>'), null);
});

test('hosts on a tailnet', () => {
  for (const host of [
    '100.64.0.1',
    '100.127.255.1',
    '[fd7a:115c:a1e0::1]',
    'nas.tail1234.ts.net',
    'NAS',
  ]) {
    assert.ok(isOnTailnet(host), host);
  }
  for (const host of [
    '100.63.0.1',
    '100.128.0.1',
    '192.168.1.5',
    '[fd00::1]',
    'localhost',
    'nas.local',
    'photos.example.com',
    'ts.net.example.com',
  ]) {
    assert.ok(!isOnTailnet(host), host);
  }
});
