// Proof-branch probe for #4143, never merged: names the socket whose 'error' has no listener (the uncaught
// `read ECONNRESET` of windows-2025), with its two ends, its role, the test that made it and where, before the
// error is thrown as uncaught.
'use strict';
const net = require('node:net');
const info = new WeakMap();
const frames = () =>
  (new Error().stack || '')
    .split('\n')
    .filter(
      line =>
        /[\\/](packages|tools)[\\/]/.test(line) &&
        !/tcp-error-probe/.test(line) &&
        !/node_modules/.test(line),
    )
    .slice(0, 6)
    .map(line => line.trim().replace(/^at /, ''))
    .join(' <- ');
let currentTest = '';
const servers = new WeakMap();
function endsOf(socket) {
  return `${socket.localAddress}:${socket.localPort} -> ${socket.remoteAddress}:${socket.remotePort}`;
}
function mark(socket, role, made) {
  if (!info.has(socket)) {
    const entry = {
      role,
      test: currentTest,
      made: made || frames(),
      at: Date.now(),
      ends: endsOf(socket),
    };
    info.set(socket, entry);
    socket.once('connect', () => {
      entry.ends = endsOf(socket);
    });
  }
}
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  mark(this, 'client');
  return connect.apply(this, args);
};
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...args) {
  servers.set(this, {test: currentTest, made: frames()});
  return listen.apply(this, args);
};
const serverEmit = net.Server.prototype.emit;
net.Server.prototype.emit = function (event, ...rest) {
  if (event === 'connection' && rest[0] instanceof net.Socket) {
    const made = servers.get(this) || {};
    mark(
      rest[0],
      `accepted by ${JSON.stringify(this.address())} (server made in test ${JSON.stringify(made.test)})`,
      made.made,
    );
  }
  return serverEmit.call(this, event, ...rest);
};
const emit = net.Socket.prototype.emit;
net.Socket.prototype.emit = function (event, ...rest) {
  if (event === 'error' && this.listenerCount('error') === 0) {
    const made = info.get(this) || {};
    process.stderr.write(
      `[tcp-probe] UNHANDLED ${rest[0] && rest[0].code} on a socket ends=${made.ends} role=${made.role} madeIn=${JSON.stringify(made.test)} ageMs=${Date.now() - (made.at || Date.now())} runningNow=${JSON.stringify(currentTest)} madeAt=${made.made}\n`,
    );
  }
  return emit.call(this, event, ...rest);
};
exports.mochaHooks = {
  beforeEach() {
    currentTest = this.currentTest
      ? this.currentTest.fullTitle().slice(0, 200)
      : '';
  },
};
