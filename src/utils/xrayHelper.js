// Xray Protocol Helpers & Link Generators for B-AgentUI Lite

export function generateUUID() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

export function generateShortId() {
  const chars = '0123456789abcdef';
  let result = '';
  for (let i = 0; i < 8; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

export function generateRealityKeyPair() {
  const randomBytes = (len) => Array.from({ length: len }, () => Math.floor(Math.random() * 256));
  const toBase64Url = (bytes) =>
    btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  const privateKey = toBase64Url(randomBytes(32));
  const publicKey = toBase64Url(randomBytes(32));
  return { privateKey, publicKey };
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function formatUrlHost(host) {
  const trimmed = String(host || '127.0.0.1').trim();
  if (trimmed.includes(':') && !trimmed.startsWith('[')) {
    return `[${trimmed}]`;
  }
  return trimmed;
}

export function formatBytes(bytes, decimals = 2) {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = Math.floor(Math.log(bytes) / Math.log(k));
  if (i < 0) i = 0;
  if (i >= sizes.length) i = sizes.length - 1;
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

function buildNetParams(inbound) {
  let netParams = '';
  if (inbound.network === 'ws') {
    if (inbound.path) netParams += `&path=${encodeURIComponent(inbound.path)}`;
    if (inbound.sni) netParams += `&host=${encodeURIComponent(inbound.sni)}`;
  } else if (inbound.network === 'grpc') {
    const svc = inbound.serviceName || (inbound.path ? inbound.path.replace(/^\//, '') : '');
    if (svc) netParams += `&serviceName=${encodeURIComponent(svc)}`;
  }
  return netParams;
}

function getDefaultHost() {
  return (typeof window !== 'undefined' && window.location?.hostname) || '127.0.0.1';
}

// Generate Protocol Subscription URLs (vless://, vmess://, trojan://, ss://, hysteria2://)
export function generateInboundUrl(inbound, host = getDefaultHost()) {
  const effectiveHost = inbound.address || inbound.ip || host;
  const urlHost = formatUrlHost(effectiveHost);
  const remark = encodeURIComponent(`${inbound.remark} [3X-Lite]`);
  const clientUuid = inbound.clients?.[0]?.id || generateUUID();

  if (inbound.protocol === 'vless') {
    const netParams = buildNetParams(inbound);
    if (inbound.security === 'reality') {
      const pbk = inbound.publicKey || '0123456789abcdef0123456789abcdef01234567';
      const sni = inbound.sni || 'dl.google.com';
      const sid = inbound.shortId || 'a1b2c3d4';
      const fp = inbound.fingerprint || 'chrome';
      const flowParam = inbound.flow && inbound.flow !== 'none' ? `&flow=${encodeURIComponent(inbound.flow)}` : '';
      return `vless://${clientUuid}@${urlHost}:${inbound.port}?type=${inbound.network}&security=reality&pbk=${pbk}&fp=${fp}&sni=${encodeURIComponent(sni)}&sid=${sid}${flowParam}${netParams}#${remark}`;
    } else if (inbound.security === 'tls') {
      return `vless://${clientUuid}@${urlHost}:${inbound.port}?type=${inbound.network}&security=tls&sni=${encodeURIComponent(inbound.sni || effectiveHost)}${netParams}#${remark}`;
    }
    return `vless://${clientUuid}@${urlHost}:${inbound.port}?type=${inbound.network}&security=none${netParams}#${remark}`;
  }

  if (inbound.protocol === 'vmess') {
    const vmessConfig = {
      v: '2',
      ps: `${inbound.remark} [3X-Lite]`,
      add: effectiveHost,
      port: inbound.port,
      id: clientUuid,
      aid: 0,
      scy: 'auto',
      net: inbound.network,
      type: 'none',
      host: inbound.sni || '',
      path: inbound.path || '/',
      tls: inbound.security === 'tls' ? 'tls' : '',
      sni: inbound.sni || ''
    };
    return 'vmess://' + utf8ToBase64(JSON.stringify(vmessConfig));
  }

  if (inbound.protocol === 'trojan') {
    const pass = encodeURIComponent(inbound.password || clientUuid);
    const sni = encodeURIComponent(inbound.sni || effectiveHost);
    const sec = inbound.security === 'none' ? 'none' : 'tls';
    const netParams = buildNetParams(inbound);
    return `trojan://${pass}@${urlHost}:${inbound.port}?type=${inbound.network}&security=${sec}&sni=${sni}${netParams}#${remark}`;
  }

  if (inbound.protocol === 'shadowsocks') {
    const method = inbound.method || '2022-blake3-aes-128-gcm';
    const pass = inbound.password || 'secretPass123';
    const userinfo = utf8ToBase64(`${method}:${pass}`);
    return `ss://${userinfo}@${urlHost}:${inbound.port}#${remark}`;
  }

  if (inbound.protocol === 'hysteria2') {
    const auth = encodeURIComponent(inbound.password || 'secretPass123');
    const sni = encodeURIComponent(inbound.sni || effectiveHost);
    return `hysteria2://${auth}@${urlHost}:${inbound.port}?insecure=1&sni=${sni}#${remark}`;
  }

  return `vless://${clientUuid}@${urlHost}:${inbound.port}#${remark}`;
}

function getTransportYamlLines(inbound) {
  const lines = [`    network: ${inbound.network || 'tcp'}`];
  if (inbound.network === 'ws') {
    lines.push('    ws-opts:');
    lines.push(`      path: ${inbound.path || '/'}`);
    if (inbound.sni) {
      lines.push('      headers:');
      lines.push(`        Host: ${inbound.sni}`);
    }
  } else if (inbound.network === 'grpc') {
    const svc = inbound.serviceName || (inbound.path ? inbound.path.replace(/^\//, '') : 'grpc');
    lines.push('    grpc-opts:');
    lines.push(`      grpc-service-name: ${svc}`);
  }
  return lines;
}

// Generate Clash Meta / Mihomo YAML configuration snippet
export function generateClashMetaYaml(inbound, host = getDefaultHost()) {
  const effectiveHost = inbound.address || inbound.ip || host;
  const clientUuid = inbound.clients?.[0]?.id || generateUUID();
  const safeName = `${inbound.remark} - ${inbound.protocol.toUpperCase()}`.replace(/"/g, '\\"');
  const lines = [
    'proxies:',
    `  - name: "${safeName}"`,
    `    type: ${inbound.protocol === 'shadowsocks' ? 'ss' : inbound.protocol}`,
    `    server: ${effectiveHost}`,
    `    port: ${inbound.port}`,
    '    udp: true'
  ];

  if (inbound.protocol === 'vless') {
    lines.push(`    uuid: ${clientUuid}`);
    const hasTls = inbound.security === 'reality' || inbound.security === 'tls';
    lines.push(`    tls: ${hasTls}`);
    lines.push(...getTransportYamlLines(inbound));
    if (inbound.flow && inbound.flow !== 'none' && inbound.security === 'reality') {
      lines.push(`    flow: ${inbound.flow}`);
    }
    if (hasTls) {
      lines.push(`    servername: ${inbound.sni || effectiveHost}`);
      lines.push(`    client-fingerprint: ${inbound.fingerprint || 'chrome'}`);
    }
    if (inbound.security === 'reality') {
      lines.push('    reality-opts:');
      lines.push(`      public-key: ${inbound.publicKey || ''}`);
      lines.push(`      short-id: ${inbound.shortId || ''}`);
    }
    return lines.join('\n');
  }

  if (inbound.protocol === 'vmess') {
    lines.push(`    uuid: ${clientUuid}`);
    lines.push('    alterId: 0');
    lines.push('    cipher: auto');
    lines.push(`    tls: ${inbound.security === 'tls'}`);
    if (inbound.security === 'tls') {
      lines.push(`    servername: ${inbound.sni || effectiveHost}`);
    }
    lines.push(...getTransportYamlLines(inbound));
    return lines.join('\n');
  }

  if (inbound.protocol === 'trojan') {
    lines.push(`    password: ${inbound.password || clientUuid}`);
    lines.push(`    sni: ${inbound.sni || effectiveHost}`);
    lines.push(...getTransportYamlLines(inbound));
    return lines.join('\n');
  }

  if (inbound.protocol === 'shadowsocks') {
    lines.push(`    cipher: ${inbound.method || '2022-blake3-aes-128-gcm'}`);
    lines.push(`    password: ${inbound.password || 'secretPass123'}`);
    return lines.join('\n');
  }

  if (inbound.protocol === 'hysteria2') {
    lines.push(`    password: ${inbound.password || 'secretPass123'}`);
    lines.push(`    sni: ${inbound.sni || effectiveHost}`);
    lines.push('    skip-cert-verify: true');
    return lines.join('\n');
  }

  return lines.join('\n');
}

// Generate Sing-Box JSON outbound snippet
export function generateSingBoxJson(inbound, host = getDefaultHost()) {
  const effectiveHost = inbound.address || inbound.ip || host;
  const clientUuid = inbound.clients?.[0]?.id || generateUUID();

  const outbound = {
    type: inbound.protocol,
    tag: `${inbound.remark}-out`,
    server: effectiveHost,
    server_port: Number(inbound.port)
  };

  if (inbound.protocol === 'shadowsocks') {
    outbound.method = inbound.method || '2022-blake3-aes-128-gcm';
    outbound.password = inbound.password || 'secretPass123';
    return JSON.stringify({ outbounds: [outbound] }, null, 2);
  }

  if (inbound.protocol === 'trojan') {
    outbound.password = inbound.password || clientUuid;
  } else if (inbound.protocol === 'hysteria2') {
    outbound.password = inbound.password || 'secretPass123';
  } else {
    outbound.uuid = clientUuid;
    if (inbound.protocol === 'vless' && inbound.flow && inbound.flow !== 'none') {
      outbound.flow = inbound.flow;
    }
  }

  if (inbound.network === 'ws') {
    outbound.transport = {
      type: 'ws',
      path: inbound.path || '/',
      ...(inbound.sni ? { headers: { Host: inbound.sni } } : {})
    };
  } else if (inbound.network === 'grpc') {
    outbound.transport = {
      type: 'grpc',
      service_name: inbound.serviceName || (inbound.path ? inbound.path.replace(/^\//, '') : 'grpc')
    };
  }

  if (inbound.security === 'reality' || inbound.security === 'tls' || inbound.protocol === 'hysteria2' || inbound.protocol === 'trojan') {
    outbound.tls = {
      enabled: true,
      server_name: inbound.sni || effectiveHost,
      ...(inbound.protocol === 'hysteria2' ? { insecure: true } : {
        utls: {
          enabled: true,
          fingerprint: inbound.fingerprint || 'chrome'
        }
      }),
      ...(inbound.security === 'reality' ? {
        reality: {
          enabled: true,
          public_key: inbound.publicKey || '',
          short_id: inbound.shortId || ''
        }
      } : {})
    };
  }

  return JSON.stringify({ outbounds: [outbound] }, null, 2);
}

// Initial Preset Inbounds Data
export const initialInbounds = [
  {
    id: 1,
    remark: "HK-VLESS-Reality-Vision",
    protocol: "vless",
    port: 443,
    network: "tcp",
    security: "reality",
    enable: true,
    up: 1425890012,
    down: 18459200400,
    totalLimit: 536870912000,
    expiryTime: Date.now() + 86400000 * 30,
    sni: "dl.google.com",
    publicKey: "q8A-H_1vXzQpL7N0K_3mF-s9yW4eR2tU5iV8oP1zX4A",
    privateKey: "eP1zX4A_q8A-H_1vXzQpL7N0K_3mF-s9yW4eR2tU5iV",
    shortId: "6a8b9c1d",
    fingerprint: "chrome",
    flow: "xtls-rprx-vision",
    clients: [
      { id: "e4d3c2b1-1234-4567-89ab-cdef01234567", email: "user01@3xui.lite", enable: true, up: 512000000, down: 4200000000 }
    ]
  },
  {
    id: 2,
    remark: "US-VMess-WebSocket-TLS",
    protocol: "vmess",
    port: 2083,
    network: "ws",
    path: "/vmess-ws-path",
    security: "tls",
    enable: true,
    up: 842100900,
    down: 9120400100,
    totalLimit: 1073741824000,
    expiryTime: Date.now() + 86400000 * 60,
    sni: "cloudflare.com",
    clients: [
      { id: "a1b2c3d4-5678-90ab-cdef-1234567890ab", email: "user02@3xui.lite", enable: true, up: 210000000, down: 1800000000 }
    ]
  },
  {
    id: 3,
    remark: "JP-Trojan-gRPC-Speed",
    protocol: "trojan",
    port: 8443,
    network: "grpc",
    security: "tls",
    enable: true,
    up: 312004000,
    down: 4120900300,
    totalLimit: 0,
    expiryTime: 0,
    sni: "apple.com",
    password: "TrojanSecurePass2026",
    clients: [
      { id: "TrojanSecurePass2026", email: "vip_user@3xui.lite", enable: true, up: 312004000, down: 4120900300 }
    ]
  },
  {
    id: 4,
    remark: "SG-Hysteria2-QUIC-UDP",
    protocol: "hysteria2",
    port: 30443,
    network: "udp",
    security: "none",
    enable: true,
    up: 1980000000,
    down: 28400000000,
    totalLimit: 2147483648000,
    expiryTime: Date.now() + 86400000 * 15,
    password: "Hys2Passcode998",
    sni: "bing.com",
    clients: [
      { id: "Hys2Passcode998", email: "gaming_user@3xui.lite", enable: true, up: 1980000000, down: 28400000000 }
    ]
  }
];
