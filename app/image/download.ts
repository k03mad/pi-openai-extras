import dns from 'node:dns/promises';
import type {IncomingMessage} from 'node:http';
import https from 'node:https';
import {BlockList, isIP} from 'node:net';
import {aborted} from 'node:util';

const blocked = new BlockList();
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const) {
  blocked.addSubnet(address, bits, address.includes(':') ? 'ipv6' : 'ipv4');
}

const isPublic = (address: string): boolean =>
  isIP(address) === 4
    ? !blocked.check(address)
    : globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');

export const download = async (
  source: string,
  abort: AbortSignal,
  limit: number,
): Promise<Buffer> => {
  abort.throwIfAborted();
  const url = new URL(source);
  const host = url.hostname.replace(/\.+$/u, '').replaceAll(/^\[|\]$/gu, '');

  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    /(^|\.)(localhost|local|internal|intranet|lan|corp|home\.arpa)$/iu.test(host) ||
    (!host.includes('.') && !isIP(host))
  ) {
    throw new Error('Expected a public HTTPS image URL');
  }

  const signal = AbortSignal.any([abort, AbortSignal.timeout(30_000)]);

  const addresses = await Promise.race([
    dns.lookup(host, {all: true}),
    aborted(signal, url).then(() => {
      throw signal.reason;
    }),
  ]);

  const [first] = addresses;

  if (!first || addresses.some(({address}) => !isPublic(address))) {
    throw new Error('Image URL must resolve only to public addresses');
  }

  // connect to the vetted IP directly, retaining the original TLS identity and Host
  signal.throwIfAborted();

  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    https
      .get(
        {
          agent: false,
          hostname: first.address,
          servername: isIP(host) ? '' : host,
          rejectUnauthorized: true,
          headers: {Host: url.host},
          path: url.pathname + url.search,
          signal,
        },
        resolve,
      )
      .on('error', reject);
  });

  if (response.statusCode !== 200) {
    response.destroy();
    throw new Error(`Image download failed (HTTP ${response.statusCode})`);
  }

  const chunks: Buffer[] = [];
  let bytes = 0;

  for await (const chunk of response) {
    bytes += chunk.length;

    if (bytes > limit) {
      throw new Error('Image exceeds the file size limit');
    }

    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
};
