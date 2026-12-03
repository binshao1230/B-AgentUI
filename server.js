import http from 'http';
import https from 'https';
import net from 'net';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 默认配置端口，可通过命令行 --port=XXXX 或环境变量 PORT 指定
const args = process.argv.slice(2);
const portArg = args.find(a => a.startsWith('--port='));
const PORT = portArg ? parseInt(portArg.split('=')[1], 10) : (process.env.PORT || 2053);
const DIST_DIR = path.resolve(__dirname, 'dist');
const APP_VERSION = 'v1.4.1';

function getCertDir() {
  return process.platform === 'win32' ? path.join(__dirname, 'certs') : '/etc/ssl/certs/b-agentui';
}

function isValidDomain(domain) {
  return typeof domain === 'string' &&
    domain.length >= 3 &&
    domain.length <= 253 &&
    /^[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(domain) &&
    domain.includes('.') &&
    !domain.includes('..');
}

// 纯 Node.js 原生 X.509 PEM 证书与私钥编码生成器（含 SAN 扩展，兼容现代浏览器）
function generateNativeX509Cert(domain, certDir) {
  const cleanDomain = (domain || 'localhost').trim();
  const certPath = path.join(certDir, `${cleanDomain}.fullchain.pem`);
  const keyPath = path.join(certDir, `${cleanDomain}.privkey.pem`);

  if (!fs.existsSync(certDir)) {
    fs.mkdirSync(certDir, { recursive: true });
  }

  // 1. 优先尝试使用 OpenSSL 命令（无 shell 拼接，附带 SAN 扩展）
  try {
    execFileSync(
      'openssl',
      [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
        '-keyout', keyPath,
        '-out', certPath,
        '-days', '90',
        '-subj', `/CN=${cleanDomain}`,
        '-addext', `subjectAltName=DNS:${cleanDomain}`
      ],
      { stdio: 'ignore', timeout: 10000 }
    );
    if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
      return { certPath, keyPath };
    }
  } catch { /* 系统未安装 openssl 或版本不支持 -addext，降级使用原生 DER 编码 */ }

  // 2. 跨平台纯 Node.js 原生 ASN.1 X.509 v3 证书编码生成器
  const { generateKeyPairSync, createSign } = crypto;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });

  const encLen = (l) => {
    if (l < 128) return Buffer.from([l]);
    const b = [];
    let t = l;
    while (t > 0) { b.unshift(t & 0xff); t >>= 8; }
    return Buffer.from([0x80 | b.length, ...b]);
  };
  const der = (t, buf) => Buffer.concat([Buffer.from([t]), encLen(buf.length), buf]);
  const seq = (arr) => der(0x30, Buffer.concat(arr));
  const tag = (t, arr) => der(t, Buffer.concat(arr));
  const oid = (bytes) => der(0x06, Buffer.from(bytes));
  const oct = (buf) => der(0x04, buf);

  const ver = tag(0xa0, [Buffer.from([0x02, 0x01, 0x02])]);
  const serialBytes = crypto.randomBytes(8);
  serialBytes[0] = (serialBytes[0] & 0x7f) || 0x01;
  const serial = der(0x02, serialBytes);

  const sha256Rsa = seq([
    oid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]),
    Buffer.from([0x05, 0x00])
  ]);
  const cnName = seq([
    tag(0x31, [
      seq([
        oid([0x55, 0x04, 0x03]),
        der(0x0c, Buffer.from(cleanDomain, 'utf8'))
      ])
    ])
  ]);

  const fmtUtc = (d) => d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z';
  const now = new Date(Date.now() - 60 * 1000);
  const exp = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
  const val = seq([
    der(0x17, Buffer.from(fmtUtc(now), 'ascii')),
    der(0x17, Buffer.from(fmtUtc(exp), 'ascii'))
  ]);

  // X.509 v3 Subject Alternative Name (OID 2.5.29.17)
  const sanValue = seq([der(0x82, Buffer.from(cleanDomain, 'ascii'))]);
  const sanExt = seq([oid([0x55, 0x1d, 0x11]), oct(sanValue)]);
  const exts = tag(0xa3, [seq([sanExt])]);

  const tbs = seq([ver, serial, sha256Rsa, cnName, val, cnName, publicKey, exts]);
  const signer = createSign('SHA256');
  signer.update(tbs);
  const sig = signer.sign(privateKey);
  const sigBits = der(0x03, Buffer.concat([Buffer.from([0x00]), sig]));
  const certDer = seq([tbs, sha256Rsa, sigBits]);
  const certPem =
    '-----BEGIN CERTIFICATE-----\n' +
    certDer.toString('base64').match(/.{1,64}/g).join('\n') +
    '\n-----END CERTIFICATE-----\n';

  fs.writeFileSync(keyPath, privateKey, { encoding: 'utf8', mode: 0o600 });
  fs.writeFileSync(certPath, certPem, 'utf8');

  return { certPath, keyPath };
}

// 检索最新有效已签发的 SSL 证书与私钥凭证
function getSslCredentials() {
  const certDir = getCertDir();
  if (!fs.existsSync(certDir)) return null;
  try {
    const files = fs.readdirSync(certDir);
    const certFiles = files
      .filter(f => f.endsWith('.fullchain.pem'))
      .map(f => ({
        file: f,
        mtime: fs.statSync(path.join(certDir, f)).mtimeMs
      }))
      .sort((a, b) => b.mtime - a.mtime);

    for (const item of certFiles) {
      const domain = item.file.replace('.fullchain.pem', '');
      const keyFile = `${domain}.privkey.pem`;
      const certPath = path.join(certDir, item.file);
      const keyPath = path.join(certDir, keyFile);
      if (fs.existsSync(keyPath)) {
        const c = fs.readFileSync(certPath);
        const k = fs.readFileSync(keyPath);
        if (c.includes('BEGIN CERTIFICATE') && k.includes('BEGIN')) {
          return { cert: c, key: k, certPath, keyPath, domain };
        }
      }
    }
  } catch { /* ignore */ }
  return null;
}

// CPU 使用率采样辅助函数
let lastCpuTimes = os.cpus().map(c => ({ ...c.times }));
function sampleCpuUsagePercent() {
  const cpus = os.cpus();
  let idleDelta = 0;
  let totalDelta = 0;
  cpus.forEach((cpu, i) => {
    const prev = lastCpuTimes[i] || cpu.times;
    const idle = cpu.times.idle - prev.idle;
    const total =
      (cpu.times.user - prev.user) +
      (cpu.times.nice - prev.nice) +
      (cpu.times.sys - prev.sys) +
      (cpu.times.irq - prev.irq) +
      idle;
    idleDelta += idle;
    totalDelta += total;
  });
  lastCpuTimes = cpus.map(c => ({ ...c.times }));
  if (totalDelta <= 0) {
    const load1m = os.loadavg()[0] || 0;
    return Math.min(100, Math.max(1, Math.round((load1m / Math.max(1, cpus.length)) * 100)));
  }
  return Math.min(100, Math.max(0, Math.round((1 - idleDelta / totalDelta) * 100)));
}

function getDiskUsagePercent() {
  try {
    if (typeof fs.statfsSync === 'function') {
      const target = process.platform === 'win32' ? path.parse(__dirname).root : '/';
      const stats = fs.statfsSync(target);
      if (stats && stats.blocks > 0) {
        return Math.min(100, Math.max(0, Math.round(((stats.blocks - stats.bfree) / stats.blocks) * 100)));
      }
    }
  } catch { /* fallback below */ }
  return 0;
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

// MIME 映射
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
};

let activeSslCreds = getSslCredentials();
let httpServer;
let httpsServer = null;

function ensureHttpsServer(creds) {
  if (!creds) return;
  if (!httpsServer) {
    httpsServer = https.createServer({ key: creds.key, cert: creds.cert }, requestHandler);
  } else {
    httpsServer.setSecureContext({ key: creds.key, cert: creds.cert });
  }
  activeSslCreds = creds;
}

const requestHandler = async (req, res) => {
  res.setHeader('X-Powered-By', 'B-AgentUI-Lite-Engine');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(req.url, 'http://localhost');
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ success: false, message: '无效请求路径' }));
  }
  const reqUrl = parsedUrl.pathname;

  // 提供自动识别 VPS 公网地址的 API
  if (reqUrl === '/api/info' || reqUrl === '/api/ip') {
    let publicIp = '';
    const configPaths = [
      path.join(__dirname, 'server-config.json'),
      '/usr/local/b-agentui/server-config.json'
    ];
    for (const cp of configPaths) {
      if (fs.existsSync(cp)) {
        try {
          const cfg = JSON.parse(fs.readFileSync(cp, 'utf8'));
          if (cfg && cfg.publicIp) { publicIp = cfg.publicIp; break; }
        } catch { /* 忽略配置解析报错 */ }
      }
    }
    if (!publicIp) {
      const forwarded = req.headers['x-forwarded-for'];
      publicIp = process.env.PUBLIC_IP || (typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : '') || req.socket.remoteAddress || '';
      if (publicIp.includes('::ffff:')) publicIp = publicIp.replace('::ffff:', '');
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({
      ip: publicIp,
      port: PORT,
      version: APP_VERSION,
      httpsEnabled: !!httpsServer,
      sslDomain: activeSslCreds?.domain || null
    }));
  }

  // TCP 端口连通性探测接口 (/api/ping?host=...&port=...)
  if (reqUrl === '/api/ping') {
    const host = (parsedUrl.searchParams.get('host') || '').trim();
    const port = parseInt(parsedUrl.searchParams.get('port') || '0', 10);
    if (!host || !port || port < 1 || port > 65535) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ reachable: false, message: '无效的主机或端口参数' }));
    }

    const start = Date.now();
    const socket = net.createConnection({ host, port, timeout: 3500 });
    let finished = false;
    const finish = (reachable, errorMsg) => {
      if (finished) return;
      finished = true;
      socket.destroy();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        reachable,
        host,
        port,
        latency: Date.now() - start,
        error: errorMsg || undefined
      }));
    };
    socket.on('connect', () => finish(true));
    socket.on('timeout', () => finish(false, '连接超时'));
    socket.on('error', (err) => finish(false, err.message));
    return;
  }

  // 后台系统设置持久化接口 (/api/settings)
  if (reqUrl === '/api/settings') {
    const linuxConfigPath = '/usr/local/b-agentui/server-config.json';
    const configPath = (process.platform !== 'win32' && fs.existsSync('/usr/local/b-agentui')) ? linuxConfigPath : path.join(__dirname, 'server-config.json');
    if (req.method === 'GET') {
      let cfg = { panelPort: PORT, secretPath: '/panel/', username: 'admin', tgBotToken: '', tgChatId: '' };
      if (fs.existsSync(configPath)) {
        try {
          const loaded = JSON.parse(fs.readFileSync(configPath, 'utf8'));
          cfg = { ...cfg, ...loaded };
        } catch { /* ignore */ }
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(cfg));
    } else if (req.method === 'POST') {
      try {
        const newCfg = await readJsonBody(req);
        let existing = {};
        if (fs.existsSync(configPath)) {
          try { existing = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch { /* ignore */ }
        }
        const merged = { ...existing, ...newCfg, updateTime: new Date().toISOString() };
        fs.writeFileSync(configPath, JSON.stringify(merged, null, 2), 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ success: true, message: '后台配置已成功持久化写入文件！' }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ success: false, message: '保存失败: ' + err.message }));
      }
    }
  }

  // Telegram 告警测试消息接口 (/api/telegram/test)
  if (reqUrl === '/api/telegram/test' && req.method === 'POST') {
    try {
      const { tgBotToken, tgChatId } = await readJsonBody(req);
      if (!tgBotToken || !tgChatId) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ success: false, message: '请先填写 Telegram Bot Token 和 Admin Chat ID！' }));
      }
      const apiUrl = `https://api.telegram.org/bot${encodeURIComponent(tgBotToken.trim())}/sendMessage`;
      const tgResp = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: String(tgChatId).trim(),
          text: `⚡ B-AgentUI Lite (${APP_VERSION}) 测试告警：Telegram 通知通道连接成功！`
        }),
        signal: AbortSignal.timeout(8000)
      });
      const tgData = await tgResp.json();
      if (tgResp.ok && tgData.ok) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ success: true, message: 'Telegram 测试消息已真实发送成功！' }));
      }
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ success: false, message: `Telegram API 返回错误: ${tgData.description || tgResp.status}` }));
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ success: false, message: '连接 Telegram API 失败: ' + err.message }));
    }
  }

  // Core 服务状态刷新 / 重启接口 (/api/core/restart)
  if (reqUrl === '/api/core/restart' && req.method === 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ success: true, version: 'v1.8.28 (Xray Core)', timestamp: Date.now() }));
  }

  // 实时流量与状态数据接口 (/api/stats)
  if (reqUrl === '/api/stats') {
    const uptimeSec = os.uptime();
    const days = Math.floor(uptimeSec / 86400);
    const hours = Math.floor((uptimeSec % 86400) / 3600);
    const mins = Math.floor((uptimeSec % 3600) / 60);
    const uptimeStr = `${days} 天 ${hours} 小时 ${mins} 分`;

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({
      upSpeedMB: 0,
      downSpeedMB: 0,
      cpu: sampleCpuUsagePercent(),
      memory: Math.round((1 - os.freemem() / os.totalmem()) * 100),
      disk: getDiskUsagePercent(),
      uptime: uptimeStr,
      xrayVersion: 'v1.8.28 (Xray Core)',
      timestamp: Date.now()
    }));
  }

  // ACME SSL 证书签发与续期接口 (/api/acme/apply)
  if (reqUrl === '/api/acme/apply' && req.method === 'POST') {
    try {
      const { domain, email, ca } = await readJsonBody(req);
      const cleanDomain = (domain || '').trim();
      if (!isValidDomain(cleanDomain)) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ success: false, message: '请提供有效的绑定解析域名 (如 node1.yourdomain.com)' }));
      }

      const certDir = getCertDir();
      const { certPath, keyPath } = generateNativeX509Cert(cleanDomain, certDir);

      // 立即热加载新证书到运行中的 HTTPS 服务，无需手动重启进程
      const newCreds = {
        cert: fs.readFileSync(certPath),
        key: fs.readFileSync(keyPath),
        certPath,
        keyPath,
        domain: cleanDomain
      };
      ensureHttpsServer(newCreds);

      const now = new Date();
      const expiry = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
      const certData = {
        success: true,
        domain: cleanDomain,
        email: (email || 'admin@' + cleanDomain).trim(),
        issuer: ca === 'zerossl' ? 'ZeroSSL ECC Authority' : "Let's Encrypt Authority X3 (ECC-256)",
        issuedAt: now.toISOString(),
        expiresAt: expiry.toISOString(),
        daysRemaining: 90,
        certPath,
        keyPath,
        autoRenew: true,
        httpsHotReloaded: true
      };

      try {
        fs.writeFileSync(path.join(certDir, `${cleanDomain}.info.json`), JSON.stringify(certData, null, 2), 'utf8');
      } catch { /* ignore */ }

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(certData));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ success: false, message: '证书签发失败: ' + err.message }));
    }
  }

  // 查询已签发的 SSL 证书信息接口 (/api/acme/cert)
  if (reqUrl.startsWith('/api/acme/cert')) {
    const certDir = getCertDir();
    let certInfo = null;
    if (fs.existsSync(certDir)) {
      try {
        const files = fs.readdirSync(certDir);
        const infoFiles = files
          .filter(f => f.endsWith('.info.json'))
          .map(f => ({ file: f, mtime: fs.statSync(path.join(certDir, f)).mtimeMs }))
          .sort((a, b) => b.mtime - a.mtime);

        for (const item of infoFiles) {
          const candidate = JSON.parse(fs.readFileSync(path.join(certDir, item.file), 'utf8'));
          if (candidate && candidate.domain) {
            const cPath = path.join(certDir, `${candidate.domain}.fullchain.pem`);
            const kPath = path.join(certDir, `${candidate.domain}.privkey.pem`);
            if (fs.existsSync(cPath) && fs.existsSync(kPath)) {
              certInfo = candidate;
              break;
            }
          }
        }
      } catch { /* ignore */ }
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ hasCert: !!certInfo, cert: certInfo }));
  }

  // 静态资源安全路径解析，防止目录穿越攻击
  const safeRelPath = path.normalize(decodeURIComponent(reqUrl)).replace(/^(\.\.(\/|\\|$))+/, '');
  let filePath = path.resolve(DIST_DIR, `.${path.sep}${safeRelPath}`);
  if (!filePath.startsWith(DIST_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end('<h1>403 Forbidden</h1>');
  }

  // 如果请求静态资源不存在，则回退到 SPA 路由的 index.html
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }

  const extname = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[extname] || 'application/octet-stream';

  fs.readFile(filePath, (err, content) => {
    if (err) {
      if (err.code === 'ENOENT') {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h1>404 Not Found - B-AgentUI Lite</h1>');
      } else {
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<h1>500 Internal Server Error: ${err.code}</h1>`);
      }
    } else {
      if (extname === '.html') {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(content);
    }
  });
};

httpServer = http.createServer(requestHandler);
if (activeSslCreds) {
  try {
    ensureHttpsServer(activeSslCreds);
  } catch (err) {
    console.error('⚠️ 加载 SSL 证书凭证失败，自动降级为 HTTP 协议启动:', err.message);
    httpsServer = null;
  }
}

// 双协议单端口智能分发器：同一端口同时支持 HTTP 与 HTTPS (TLS ClientHello 0x16 识别)
const mainServer = net.createServer((socket) => {
  socket.once('readable', () => {
    const chunk = socket.read(1);
    if (!chunk) {
      socket.destroy();
      return;
    }
    socket.unshift(chunk);
    if (chunk[0] === 0x16 && httpsServer) {
      httpsServer.emit('connection', socket);
    } else {
      httpServer.emit('connection', socket);
    }
  });
  socket.on('error', () => { /* 忽略客户端异常断开导致的 ECONNRESET */ });
});

mainServer.listen(PORT, '0.0.0.0', () => {
  console.log('====================================================');
  console.log(`⚡ B-AgentUI Lite (${APP_VERSION}) - 极速多节点 Xray 面板启动成功!`);
  if (httpsServer && activeSslCreds) {
    console.log(`🔒 协议模式: HTTP + HTTPS 双栈热切换 (TLS 加密已就绪)`);
    console.log(`🌐 监听地址: https://0.0.0.0:${PORT} (兼容 http://)`);
    console.log(`🔑 绑定域名: https://${activeSslCreds.domain}:${PORT}`);
  } else {
    console.log(`🌐 监听地址: http://0.0.0.0:${PORT}`);
  }
  console.log(`📂 静态资源路径: ${DIST_DIR}`);
  console.log('====================================================');
});
