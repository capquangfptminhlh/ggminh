'use strict';

const assert = require('node:assert/strict');
const {once} = require('node:events');
const net = require('node:net');
const test = require('node:test');
const {createNativeProxyCheck} = require('../src/native/proxyCheck');

async function withProxy(handle, run) {
  const server = net.createServer(handle);
  await once(server.listen(0, '127.0.0.1'), 'listening');
  try {
    await run({type:'http', host:'127.0.0.1', port:server.address().port});
  } finally {
    await once(server.close(), 'close');
  }
}

const check = createNativeProxyCheck();

test('checks HTTP CONNECT to the fixed target without returning credentials or server headers', async () => {
  let request;
  await withProxy(socket => socket.once('data', bytes => {
    request = String(bytes);
    socket.end('HTTP/1.1 200 Connection established\r\nX-Private: internal-value\r\n\r\n');
  }), async input => {
    const result = await check({...input, user:'sample-user', pass:'sample-pass', destination:'https://private.invalid'});
    assert.equal(result.status, 'ok');
    assert(Number.isInteger(result.durationMs) && result.durationMs >= 0);
    assert.deepEqual(Object.keys(result).sort(), ['durationMs', 'status']);
  });
  assert.match(request, /^CONNECT example\.com:443 HTTP\/1\.1\r\nHost: example\.com:443\r\n/);
  assert(request.includes('Proxy-Authorization: Basic ' + Buffer.from('sample-user:sample-pass').toString('base64')));
  assert(!request.includes('private.invalid'));
});

test('distinguishes HTTP authentication, refusal and malformed replies', async () => {
  for (const [reply,status] of [
    ['HTTP/1.1 407 Proxy Authentication Required', 'auth'],
    ['HTTP/1.1 403 Forbidden', 'refused'],
    ['HTTP/1.1 502 Bad Gateway', 'refused'],
    ['Invalid response', 'protocol']
  ]) {
    await withProxy(socket => socket.once('data', () => socket.end(reply + '\r\n\r\n')),
      async input => assert.equal((await check(input)).status,status));
  }
});

test('checks SOCKS5 credentials and distinguishes SOCKS5 authorization failures', async () => {
  for (const [authResult,status] of [[0,'ok'], [1,'auth']]) {
    const requests = [];
    await withProxy(socket => {
      let step = 0;
      socket.on('data', bytes => {
        requests.push(bytes);
        if (step === 0) socket.write(Buffer.from([5,2]));
        else if (step === 1) socket.write(Buffer.from([1,authResult]));
        else socket.end(Buffer.from([5,0,0,1,127,0,0,1,0,0]));
        step++;
      });
    }, async input => assert.equal((await check({...input,type:'socks5',user:'u',pass:'p'})).status,status));
    assert.deepEqual(requests.slice(0,2), [Buffer.from([5,1,2]),Buffer.from([1,1,117,1,112])]);
    if (authResult === 0) {
      assert.deepEqual(requests[2],Buffer.concat([Buffer.from([5,1,0,3,11]),Buffer.from('example.com'),Buffer.from([1,187])]));
    }
  }
});

test('validates input, bounds concurrent checks and releases the slot after a timeout', async () => {
  const limited = createNativeProxyCheck({timeoutMs:150});
  let attempts = 0;
  await withProxy(socket => {
    attempts++;
    socket.resume();
  }, async input => {
    for (const invalid of [null, [], {...input,type:'direct'}, {...input,host:'host/path'},
      {...input,port:65536}, {...input,port:'2e1'}, {...input,user:'name'}, {...input,user:'name:other',pass:'p'},
      {...input,user:'u',pass:'p\r\nq'}, {...input,user:'u',pass:'á'.repeat(128)}]) {
      const result = await limited(invalid);
      assert.equal(result.status,'invalid');
      assert.equal(typeof result.message,'string');
    }
    assert.equal(attempts,0);
    const first = limited(input);
    assert.deepEqual(await limited(input),{status:'busy'});
    const result = await first;
    assert.equal(result.status,'timeout');
    assert(result.durationMs >= 100);
    assert.equal((await limited(input)).status,'timeout');
    assert.equal(attempts,2);
  });
  const closed = net.createServer();
  await once(closed.listen(0,'127.0.0.1'),'listening');
  const {port} = closed.address();
  await once(closed.close(),'close');
  assert.equal((await check({type:'http',host:'127.0.0.1',port})).status,'unreachable');
});
