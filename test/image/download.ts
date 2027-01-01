import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import https, {type RequestOptions} from 'node:https';
import {Readable} from 'node:stream';
import {test, type TestContext} from 'node:test';

import {download} from '../../app/image/download.ts';

const source = 'https://images.example.org/picture.png?q=1#ignore';
const publicIP = '93.184.216.34';
const publicV6 = '2606:4700:4700::1111';

const network = (t: TestContext, addresses: string[], statusCode = 200): RequestOptions[] => {
  const requests: RequestOptions[] = [];

  t.mock.method(dns, 'lookup', (_host: string, options: object) => {
    assert.deepEqual(options, {all: true});

    return Promise.resolve(
      addresses.map(address => ({address, family: address.includes(':') ? 6 : 4})),
    );
  });

  t.mock.method(https, 'get', (options: RequestOptions, respond: (stream: Readable) => void) => {
    requests.push(options);
    const stream = Readable.from([Buffer.from('abc'), Buffer.from('d')]);
    respond(Object.assign(stream, {statusCode, headers: {location: 'https://127.0.0.1/'}}));
    return stream;
  });

  return requests;
};

for (const url of [
  'http://example.org/',
  'https://user:pass@example.org/',
  'https://example.org:8080',
  'https://foo.localhost./',
  'https://service',
  'https://intranet.local/',
  'https://a.internal',
]) {
  test(`blocks non-public URL ${url} before resolution`, async t => {
    const lookup = t.mock.method(dns, 'lookup', () => assert.fail('Unexpected lookup'));

    await assert.rejects(download(url, new AbortController().signal, 4), /public HTTPS/u);

    assert.equal(lookup.mock.callCount(), 0);
  });
}

for (const ip of [
  '127.0.0.1',
  '0.0.0.0',
  '10.1.1.1',
  '100.64.0.1',
  '172.16.0.1',
  '192.168.1.2',
  '169.254.169.254',
  '203.0.113.1',
  '224.1.2.3',
  '255.255.255.255',
  '::1',
  '::ffff:7f00:1',
  'fd00::1',
  '64:ff9b::7f00:1',
  '2001:db8::1',
  '2002:7f00:1::1',
]) {
  test(`rejects mixed DNS answers including ${ip}`, async t => {
    const requests = network(t, [publicIP, ip]);

    await assert.rejects(download(source, new AbortController().signal, 4), /public addresses/u);

    assert.equal(requests.length, 0);
  });
}

test('rejects empty DNS results', async t => {
  const requests = network(t, []);

  await assert.rejects(download(source, new AbortController().signal, 4), /public addresses/u);

  assert.equal(requests.length, 0);
});

test('pins the public IP without changing the TLS identity, Host or request target', async t => {
  const requests = network(t, [publicV6, publicIP]);
  const controller = new AbortController();

  const bytes = await download(source, controller.signal, 4);

  assert.equal(bytes.toString(), 'abcd');
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request?.hostname, publicV6);
  assert.equal(request.servername, 'images.example.org');
  assert.equal(request.rejectUnauthorized, true);
  assert.deepEqual(request.headers, {Host: 'images.example.org'});
  assert.equal(request.path, '/picture.png?q=1');
  assert.equal(request.agent, false);
  controller.abort();
  assert.equal(request.signal?.aborted, true);
});

test('uses no DNS SNI name for a public IP literal', async t => {
  const requests = network(t, [publicV6]);

  await download(`https://[${publicV6}]/pic`, new AbortController().signal, 4);

  assert.equal(requests[0]?.servername, '');
  assert.deepEqual(requests[0]?.headers, {Host: `[${publicV6}]`});
});

test('rejects redirects instead of following their Location', async t => {
  const requests = network(t, [publicIP], 302);

  await assert.rejects(download(source, new AbortController().signal, 4), /HTTP 302/u);

  assert.equal(requests.length, 1);
});

test('caps streamed bytes without relying on Content-Length', async t => {
  network(t, [publicIP]);

  await assert.rejects(download(source, new AbortController().signal, 3), /size limit/u);
});

test('stops during pending DNS resolution', async t => {
  const controller = new AbortController();
  const pending = Promise.withResolvers<never>();
  t.mock.method(dns, 'lookup', () => pending.promise);
  t.mock.method(https, 'get', () => assert.fail('Unexpected request'));

  const result = download(source, controller.signal, 4);
  controller.abort();

  await assert.rejects(result, {name: 'AbortError'});
});
