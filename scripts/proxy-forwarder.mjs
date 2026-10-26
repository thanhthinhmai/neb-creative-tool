// A local proxy for one upstream proxy: listens on 127.0.0.1:PORT without a
// password and passes everything to UPSTREAM (http://user:pass@host:port or
// socks5://user:pass@host:port). Chrome cannot sign in to a proxy by itself
// and Node's fetch cannot speak SOCKS, so the browser accounts, Claude Code
// and the app's own requests all go through this.
//
// Started detached by lib/proxy/proxy.ts (it outlives the process that
// started it, like the account's Chrome). The upstream comes in the
// environment, never on the command line. GET /__forwarder answers the hash
// of its upstream, so a changed proxy is noticed and this one replaced.
// Nothing ever goes out directly: when the upstream fails, the request fails.

import http from 'node:http';
import net from 'node:net';

const PORT = Number(process.env.FORWARDER_PORT);
const HASH = process.env.FORWARDER_HASH ?? '';
const up = new URL(process.env.FORWARDER_UPSTREAM ?? '');
const isSocks = up.protocol.startsWith('socks');
const user = decodeURIComponent(up.username);
const pass = decodeURIComponent(up.password);
const upPort = Number(up.port) || (isSocks ? 1080 : 8080);
const auth = user ? 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64') : null;

/** A TCP stream to host:port through the upstream. */
function tunnel(host, port) {
  return new Promise((resolve, reject) => {
    const s = net.connect(upPort, up.hostname);
    s.setTimeout(30_000, () => s.destroy(new Error('upstream proxy timed out')));
    s.once('error', reject);
    if (!isSocks) {
      s.once('connect', () => {
        s.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ''}\r\n`);
      });
      let buf = Buffer.alloc(0);
      const onData = (d) => {
        buf = Buffer.concat([buf, d]);
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        s.off('data', onData);
        const status = Number(buf.toString('latin1', 0, end).split(' ')[1]);
        if (status !== 200) return reject(new Error(`upstream proxy answered ${status}`));
        const rest = buf.subarray(end + 4);
        if (rest.length) s.unshift(rest);
        s.setTimeout(0);
        resolve(s);
      };
      s.on('data', onData);
      return;
    }
    // SOCKS5 (RFC 1928), with user/password (RFC 1929) when given.
    let step = 'hello';
    let buf = Buffer.alloc(0);
    s.once('connect', () => s.write(Buffer.from(user ? [5, 2, 0, 2] : [5, 1, 0])));
    const onData = (d) => {
      buf = Buffer.concat([buf, d]);
      if (step === 'hello') {
        if (buf.length < 2) return;
        const method = buf[1];
        buf = buf.subarray(2);
        if (method === 2) {
          step = 'auth';
          const u = Buffer.from(user);
          const p = Buffer.from(pass);
          s.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
          return;
        }
        if (method !== 0) return reject(new Error('socks proxy refused every sign-in method'));
        step = 'connect';
      }
      if (step === 'auth') {
        if (buf.length < 2) return;
        if (buf[1] !== 0) return reject(new Error('socks proxy refused the user/password'));
        buf = buf.subarray(2);
        step = 'connect';
      }
      if (step === 'connect') {
        step = 'reply';
        const h = Buffer.from(host);
        s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, h.length]), h, Buffer.from([port >> 8, port & 255])]));
        return;
      }
      if (step === 'reply') {
        if (buf.length < 5) return;
        if (buf[1] !== 0) return reject(new Error(`socks proxy could not connect (code ${buf[1]})`));
        const len = buf[3] === 1 ? 4 : buf[3] === 4 ? 16 : 1 + buf[4];
        if (buf.length < 4 + len + 2) return;
        s.off('data', onData);
        const rest = buf.subarray(4 + len + 2);
        if (rest.length) s.unshift(rest);
        s.setTimeout(0);
        resolve(s);
      }
    };
    s.on('data', onData);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/__forwarder') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ hash: HASH, pid: process.pid }));
    return;
  }
  // Plain http (rare: almost everything is https through CONNECT).
  let target;
  try {
    target = new URL(req.url);
  } catch {
    res.writeHead(400).end();
    return;
  }
  try {
    const port = Number(target.port) || 80;
    const s = await tunnel(target.hostname, port);
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    const lines = [`${req.method} ${target.pathname}${target.search} HTTP/1.1`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), 'connection: close', '', ''];
    s.write(lines.join('\r\n'));
    req.pipe(s);
    s.pipe(res.socket);
    s.on('error', () => res.socket?.destroy());
  } catch (err) {
    res.writeHead(502, { 'content-type': 'text/plain' }).end(`proxy: ${err.message}`);
  }
});

server.on('connect', async (req, clientSocket, head) => {
  const [host, port] = req.url.split(':');
  clientSocket.on('error', () => {});
  try {
    const s = await tunnel(host, Number(port) || 443);
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head?.length) s.write(head);
    s.pipe(clientSocket);
    clientSocket.pipe(s);
    s.on('error', () => clientSocket.destroy());
    s.on('close', () => clientSocket.destroy());
    clientSocket.on('close', () => s.destroy());
  } catch (err) {
    clientSocket.end(`HTTP/1.1 502 Bad Gateway\r\ncontent-type: text/plain\r\n\r\nproxy: ${err.message}`);
  }
});

server.on('error', (err) => {
  // The port is taken (another forwarder already there): nothing to do.
  console.error(`[forwarder] ${err.message}`);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1');
