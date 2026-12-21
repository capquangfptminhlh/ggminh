'use strict';

const net = require('node:net');
const {checkProxyTunnel} = require('../engine/proxyLaunchPreflight');
const {validateProxy} = require('../health/proxyValidation');

function invalid(message) {
  return {status:'invalid',message};
}

function proxyInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !['http','socks5'].includes(input.type)) return invalid('Hãy chọn HTTP hoặc SOCKS5.');

  const {type, user = '', pass = ''} = input;
  let host = typeof input.host === 'string' ? input.host.trim() : '';
  if (host.startsWith('[') && host.endsWith(']') && net.isIPv6(host.slice(1,-1))) host = host.slice(1,-1);
  const port = typeof input.port === 'string' ? input.port.trim() : input.port;
  const numericPort = typeof port === 'string' && /^\d{1,5}$/.test(port) ? Number(port) : port;
  const config = validateProxy({type,host,port:typeof numericPort === 'number' ? numericPort : NaN});
  if (!config.ok) return invalid(config.message);

  if (typeof user !== 'string' || typeof pass !== 'string' || Boolean(user) !== Boolean(pass)) {
    return invalid('Nhập cả tên đăng nhập và mật khẩu nếu proxy yêu cầu xác thực.');
  }
  if (user.length > 255 || pass.length > 255 || Buffer.byteLength(user) > 255 ||
      Buffer.byteLength(pass) > 255 || /[\x00-\x1f\x7f]/.test(user+pass)) {
    return invalid('Thông tin xác thực tối đa 255 byte mỗi trường và không chứa ký tự điều khiển.');
  }
  if (type === 'http' && user.includes(':')) return invalid('Tên đăng nhập HTTP không được chứa dấu hai chấm.');
  return {config,credentials:user ? {user,pass} : null};
}

function createNativeProxyCheck({timeoutMs = 5000} = {}) {
  let running = false;
  return async input => {
    if (running) return {status:'busy'};
    const request = proxyInput(input);
    if (request.status === 'invalid') return request;

    running = true;
    const start = performance.now();
    try {
      const status = await checkProxyTunnel(request.config,{credentials:request.credentials,timeoutMs});
      return {status,durationMs:Math.round(performance.now() - start)};
    } finally {
      running = false;
    }
  };
}

// Profiles accept only explicit, unauthenticated endpoints. The standalone
// checker can still test credentials without saving them.
function profileProxy(input) {
  if (input && input.type === 'direct' && Object.keys(input).length === 1) return {type:'direct'};
  if (!input || Object.keys(input).some(key => !['type','host','port'].includes(key)) ||
      typeof input.host !== 'string' || !Number.isInteger(input.port))
    throw Error('Cấu hình proxy không hợp lệ. Chỉ hỗ trợ proxy không cần đăng nhập.');
  const {config,message} = proxyInput(input);
  if (!config) throw Error(message);
  return {type:config.type,host:config.host,port:config.port};
}

module.exports = {createNativeProxyCheck,profileProxy};
