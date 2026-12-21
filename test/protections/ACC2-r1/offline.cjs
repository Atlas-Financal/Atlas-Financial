'use strict';
// The invented transport uses loopback HTTP only.
const net = require('node:net');
const connect = net.Socket.prototype.connect;
const listen = net.Server.prototype.listen;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (options?.host !== '127.0.0.1') throw Error('B2 external connection blocked');
  return connect.apply(this, args);
};
net.Server.prototype.listen = function (...args) {
  if ((args[0]?.host || args[1]) !== '127.0.0.1') throw Error('B2 nonlocal server blocked');
  return listen.apply(this, args);
};
for (const key of Object.keys(process.env)) {
  if (!['SystemRoot', 'WINDIR', 'SystemDrive'].includes(key)) delete process.env[key];
}
