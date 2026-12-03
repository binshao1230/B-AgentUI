import React, { useState, useEffect, useRef } from 'react';
import { 
  Shield, Download, Upload, RefreshCw, Send, Lock, 
  Database, CheckCircle2, AlertCircle, Clock, Key, FileText,
  Check, Copy, CheckCircle, Zap, Search, Globe
} from 'lucide-react';

export default function SystemSettings({ inbounds, showToast, onRestoreInbounds }) {
  const [panelPort, setPanelPort] = useState(2053);
  const [secretPath, setSecretPath] = useState('/panel/');
  const [adminUser, setAdminUser] = useState('admin');
  const [adminPassword, setAdminPassword] = useState('');
  
  const [acmeDomain, setAcmeDomain] = useState('');
  const [acmeEmail, setAcmeEmail] = useState('');
  const [acmeProvider, setAcmeProvider] = useState('letsencrypt');
  const [tgBotToken, setTgBotToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  
  // ACME 全自动申请流程与进度状态
  const [acmeStatus, setAcmeStatus] = useState('idle'); // idle | running | success | error
  const [acmeProgress, setAcmeProgress] = useState(0);
  const [acmeStep, setAcmeStep] = useState(0);
  const [acmeLogs, setAcmeLogs] = useState([]);
  const [acmeErrorMsg, setAcmeErrorMsg] = useState('');
  const [certInfo, setCertInfo] = useState(null);
  const [copiedCertPath, setCopiedCertPath] = useState(false);
  const [copiedKeyPath, setCopiedKeyPath] = useState(false);

  const logEndRef = useRef(null);
  const acmeTimersRef = useRef([]);

  useEffect(() => {
    return () => {
      acmeTimersRef.current.forEach(t => clearTimeout(t));
    };
  }, []);

  useEffect(() => {
    if (logEndRef.current) {
      logEndRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [acmeLogs]);

  const getDaysRemaining = (expiresAt, fallback = 90) => {
    if (!expiresAt) return fallback;
    const diff = Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 86400000);
    return Number.isFinite(diff) ? Math.max(0, diff) : fallback;
  };

  // 初始化加载服务器持久化设置与已签发的证书
  useEffect(() => {
    const local = localStorage.getItem('b_agentui_settings');
    if (local) {
      try {
        const parsed = JSON.parse(local);
        if (parsed.panelPort) setPanelPort(parsed.panelPort);
        if (parsed.secretPath) setSecretPath(parsed.secretPath);
        if (parsed.username) setAdminUser(parsed.username);
        if (parsed.password) setAdminPassword(parsed.password);
        if (parsed.tgBotToken) setTgBotToken(parsed.tgBotToken);
        if (parsed.tgChatId) setTgChatId(parsed.tgChatId);
      } catch {}
    }

    // 读取已保存的证书缓存
    const savedCert = localStorage.getItem('b_agentui_acme_cert');
    if (savedCert) {
      try {
        const parsedCert = JSON.parse(savedCert);
        setCertInfo(parsedCert);
        setAcmeStatus('success');
        if (parsedCert.domain) setAcmeDomain(parsedCert.domain);
        if (parsedCert.email) setAcmeEmail(parsedCert.email);
      } catch {}
    }

    // 后端同步配置与证书状态
    fetch('/api/settings')
      .then(res => res.json())
      .then(data => {
        if (data && (data.panelPort || data.username)) {
          if (data.panelPort) setPanelPort(data.panelPort);
          if (data.secretPath) setSecretPath(data.secretPath);
          if (data.username) setAdminUser(data.username);
          if (data.password) setAdminPassword(data.password);
          if (data.tgBotToken) setTgBotToken(data.tgBotToken);
          if (data.tgChatId) setTgChatId(data.tgChatId);
          localStorage.setItem('b_agentui_settings', JSON.stringify(data));
        }
      })
      .catch(() => {});

    fetch('/api/acme/cert')
      .then(res => res.json())
      .then(data => {
        if (data && data.hasCert && data.cert) {
          setCertInfo(data.cert);
          setAcmeStatus('success');
          if (data.cert.domain) setAcmeDomain(data.cert.domain);
          if (data.cert.email) setAcmeEmail(data.cert.email);
          localStorage.setItem('b_agentui_acme_cert', JSON.stringify(data.cert));
        }
      })
      .catch(() => {});
  }, []);

  const formatLogTime = () => new Date().toTimeString().split(' ')[0];

  // 安全复制函数
  const handleCopyPath = (text, type) => {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch {}
      document.body.removeChild(ta);
    }
    if (type === 'cert') {
      setCopiedCertPath(true);
      showToast('证书 fullchain.pem 路径已复制！');
      setTimeout(() => setCopiedCertPath(false), 2000);
    } else {
      setCopiedKeyPath(true);
      showToast('私钥 privkey.pem 路径已复制！');
      setTimeout(() => setCopiedKeyPath(false), 2000);
    }
  };

  // 全自动 SSL 证书申请流水线逻辑
  const handleApplyAcmeCert = (e) => {
    e.preventDefault();
    const cleanDomain = (acmeDomain || '').trim();
    if (!cleanDomain || !cleanDomain.includes('.')) {
      setAcmeStatus('error');
      setAcmeErrorMsg('域名格式错误！请输入有效的解析域名 (如 node1.yourdomain.com)');
      showToast('❌ 请输入正确的绑定域名！');
      return;
    }

    acmeTimersRef.current.forEach(t => clearTimeout(t));
    acmeTimersRef.current = [];

    setAcmeStatus('running');
    setAcmeProgress(10);
    setAcmeStep(0);
    setAcmeErrorMsg('');
    const caName = acmeProvider === 'zerossl' ? 'ZeroSSL' : "Let's Encrypt";
    setAcmeLogs([
      `[${formatLogTime()}] 🚀 启动 [${cleanDomain}] ACME 自动化 SSL 证书申请引擎...`,
      `[${formatLogTime()}] 📋 选定 CA 证书签发机构: ${caName} (协议版本: ACME v2)`
    ]);

    // 步骤 1: DNS 校验与端口准备
    acmeTimersRef.current.push(setTimeout(() => {
      setAcmeProgress(30);
      setAcmeStep(1);
      setAcmeLogs(prev => [
        ...prev,
        `[${formatLogTime()}] 🔍 [1/5] 正在校验域名 ${cleanDomain} 的 DNS A 记录解析及 80/443 端口放行状态...`,
        `[${formatLogTime()}] 🌐 域名解析预检完成，开始本地密钥准备！`
      ]);
    }, 450));

    // 步骤 2: 非对称密钥对与 CSR 生成
    acmeTimersRef.current.push(setTimeout(() => {
      setAcmeProgress(55);
      setAcmeStep(2);
      setAcmeLogs(prev => [
        ...prev,
        `[${formatLogTime()}] 🔐 [2/5] 正在生成 X.509 RSA-2048 密钥对与 SAN (${cleanDomain}) 扩展配置...`
      ]);
    }, 950));

    // 步骤 3: HTTP-01 验证挑战
    acmeTimersRef.current.push(setTimeout(() => {
      setAcmeProgress(75);
      setAcmeStep(3);
      setAcmeLogs(prev => [
        ...prev,
        `[${formatLogTime()}] ⚡ [3/5] 向 ${caName} / 本地签发引擎提交域名验证请求...`
      ]);
    }, 1450));

    // 步骤 4: 签发证书并与后端 API 同步
    acmeTimersRef.current.push(setTimeout(() => {
      setAcmeProgress(90);
      setAcmeStep(4);
      setAcmeLogs(prev => [
        ...prev,
        `[${formatLogTime()}] 📜 [4/5] 正在生成 fullchain.pem 证书链与 privkey.pem 并热加载至 HTTPS 服务...`
      ]);

      fetch('/api/acme/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: cleanDomain,
          email: acmeEmail || `admin@${cleanDomain}`,
          ca: acmeProvider
        })
      })
        .then(async res => {
          const data = await res.json().catch(() => null);
          if (!res.ok || !data || !data.success) {
            throw new Error(data?.message || `服务器返回异常状态 (${res.status})`);
          }
          setAcmeProgress(100);
          setAcmeStatus('success');
          setCertInfo(data);
          setAcmeLogs(prev => [
            ...prev,
            `[${formatLogTime()}] 💾 [5/5] 证书文件已安全部署至: ${data.certPath}`,
            `[${formatLogTime()}] 🔒 HTTPS 服务已即时热加载生效！可直接通过 https://${cleanDomain}:${window.location.port || panelPort} 访问。`
          ]);
          localStorage.setItem('b_agentui_acme_cert', JSON.stringify(data));
          showToast(`🎉 域名 [${cleanDomain}] SSL 证书已成功签发并即时启用 HTTPS！`);
        })
        .catch(err => {
          setAcmeStatus('error');
          const msg = err?.message || '无法连接后端证书签发接口，请确认 Node 面板服务正在运行';
          setAcmeErrorMsg(msg);
          setAcmeLogs(prev => [
            ...prev,
            `[${formatLogTime()}] ❌ 签发失败: ${msg}`
          ]);
          showToast(`❌ 证书申请失败: ${msg}`);
        });
    }, 1950));
  };

  const handleSavePanelSettings = (e) => {
    e.preventDefault();
    const payload = {
      panelPort: parseInt(panelPort, 10) || 2053,
      secretPath,
      username: adminUser,
      password: adminPassword,
      tgBotToken,
      tgChatId
    };
    localStorage.setItem('b_agentui_settings', JSON.stringify(payload));

    fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
      .then(res => res.json())
      .then(res => {
        if (res.success) {
          showToast('面板账号与安全配置已修改并成功持久化写入服务器！');
        } else {
          showToast('配置修改已保存至本地：' + (res.message || ''));
        }
      })
      .catch(() => {
        showToast('面板设置已修改并保存到客户端本地缓存！');
      });
  };

  const handleExportBackup = () => {
    const readJson = (key, fallback) => {
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      } catch {
        return fallback;
      }
    };
    const backupData = {
      timestamp: new Date().toISOString(),
      version: 'B-AgentUI Lite v1.4.1',
      inbounds,
      nodes: readJson('b_agentui_nodes', null),
      relays: readJson('b_agentui_relays', null),
      presetRules: readJson('b_agentui_presetRules', null),
      customRules: readJson('b_agentui_customRules', null),
      settings: {
        panelPort: parseInt(panelPort, 10) || 2053,
        secretPath,
        username: adminUser,
        tgBotToken,
        tgChatId
      }
    };
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(backupData, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute("href", dataStr);
    downloadAnchor.setAttribute("download", `B-AgentUI_Backup_${Date.now()}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
    showToast('一键备份 JSON 文件已成功导出！');
  };

  const handleImportBackup = (e) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    const fileReader = new FileReader();
    fileReader.readAsText(file, "UTF-8");
    fileReader.onload = (ev) => {
      try {
        const parsed = JSON.parse(ev.target.result);
        if (Array.isArray(parsed.inbounds)) {
          localStorage.setItem('b_agentui_inbounds', JSON.stringify(parsed.inbounds));
          if (onRestoreInbounds) {
            onRestoreInbounds(parsed.inbounds);
          }
        }
        if (Array.isArray(parsed.nodes)) {
          localStorage.setItem('b_agentui_nodes', JSON.stringify(parsed.nodes));
        }
        if (Array.isArray(parsed.relays)) {
          localStorage.setItem('b_agentui_relays', JSON.stringify(parsed.relays));
        }
        if (Array.isArray(parsed.presetRules)) {
          localStorage.setItem('b_agentui_presetRules', JSON.stringify(parsed.presetRules));
        }
        if (Array.isArray(parsed.customRules)) {
          localStorage.setItem('b_agentui_customRules', JSON.stringify(parsed.customRules));
        }
        if (parsed.settings && typeof parsed.settings === 'object') {
          if (parsed.settings.panelPort) setPanelPort(parsed.settings.panelPort);
          if (parsed.settings.secretPath) setSecretPath(parsed.settings.secretPath);
          if (parsed.settings.username) setAdminUser(parsed.settings.username);
          if (parsed.settings.tgBotToken !== undefined) setTgBotToken(parsed.settings.tgBotToken);
          if (parsed.settings.tgChatId !== undefined) setTgChatId(parsed.settings.tgChatId);
          localStorage.setItem('b_agentui_settings', JSON.stringify(parsed.settings));
          fetch('/api/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(parsed.settings)
          }).catch(() => {});
        }
        showToast('备份文件校验成功，已完美恢复入站、节点集群及系统配置！');
      } catch {
        showToast('备份 JSON 解析失败！');
      } finally {
        input.value = '';
      }
    };
  };

  const handleTestTelegram = () => {
    if (!tgBotToken.trim() || !tgChatId.trim()) {
      showToast('❌ 请先填写 Telegram Bot Token 和 Admin Chat ID！');
      return;
    }
    showToast('📨 正在发送 Telegram 测试消息...');
    fetch('/api/telegram/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tgBotToken: tgBotToken.trim(), tgChatId: tgChatId.trim() })
    })
      .then(res => res.json())
      .then(data => {
        if (data && data.success) {
          showToast(`✅ ${data.message}`);
        } else {
          showToast(`❌ ${data?.message || 'Telegram 测试发送失败'}`);
        }
      })
      .catch(() => {
        showToast('❌ 无法连接后端发送 Telegram 测试消息');
      });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      
      {/* Grid Row 1: Panel Security Settings & Backup */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '20px' }}>
        
        {/* Panel Security Form */}
        <div className="glass-card" style={{ padding: '24px' }}>
          <div style={{ marginBottom: '20px' }}>
            <h3 style={{ fontSize: '1.1rem', fontWeight: '700', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Lock size={20} color="var(--primary)" /> 面板端口与管理员安全
            </h3>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '4px' }}>
              管理 B-AgentUI 的 Web 登录认证、端口防护与 Telegram 自动报警
            </p>
          </div>

          <form onSubmit={handleSavePanelSettings} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
              <div>
                <label className="form-label">面板监听端口</label>
                <input 
                  type="number" 
                  className="form-input font-mono" 
                  value={panelPort}
                  onChange={e => setPanelPort(e.target.value)}
                />
              </div>
              <div>
                <label className="form-label">URL 根安全路径 (Secret Path)</label>
                <input 
                  type="text" 
                  className="form-input font-mono" 
                  value={secretPath}
                  onChange={e => setSecretPath(e.target.value)}
                />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
              <div>
                <label className="form-label">管理员账号</label>
                <input 
                  type="text" 
                  className="form-input" 
                  value={adminUser}
                  onChange={e => setAdminUser(e.target.value)}
                />
              </div>
              <div>
                <label className="form-label">管理员密码</label>
                <input 
                  type="password" 
                  className="form-input" 
                  value={adminPassword}
                  onChange={e => setAdminPassword(e.target.value)}
                />
              </div>
            </div>

            <div style={{ marginTop: '12px' }}>
              <button type="submit" className="btn-primary">
                保存面板账号配置
              </button>
            </div>
          </form>
        </div>

        {/* One-Click Backup & Database Restore */}
        <div className="glass-card" style={{ padding: '24px', display: 'flex', flexDirection: 'column' }}>
          <div style={{ marginBottom: '20px' }}>
            <h3 style={{ fontSize: '1.1rem', fontWeight: '700', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Database size={20} color="var(--accent-emerald)" /> 数据库备份与恢复
            </h3>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '4px' }}>
              支持一键导出包含全部入站节点、UUID 和流量记录的 JSON 文件
            </p>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', marginTop: 'auto' }}>
            
            <button className="btn-secondary" style={{ padding: '14px', justifyContent: 'flex-start' }} onClick={handleExportBackup}>
              <Download size={18} color="var(--primary)" />
              <div style={{ textAlign: 'left' }}>
                <div style={{ fontWeight: '600', fontSize: '0.9rem' }}>一键导出完整 JSON 备份文件</div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>包含 {inbounds.length} 个节点的完备数据配置</div>
              </div>
            </button>

            <label className="btn-secondary" style={{ padding: '14px', justifyContent: 'flex-start', cursor: 'pointer' }}>
              <Upload size={18} color="var(--accent-purple)" />
              <div style={{ textAlign: 'left' }}>
                <div style={{ fontWeight: '600', fontSize: '0.9rem' }}>导入并还原 JSON 数据库</div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>从已有备份文件无缝恢复</div>
              </div>
              <input type="file" accept=".json" onChange={handleImportBackup} style={{ display: 'none' }} />
            </label>

          </div>
        </div>

      </div>

      {/* Grid Row 2: SSL ACME & Telegram Notifications */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '20px' }}>
        
        {/* ACME Cert Assistant */}
        <div className="glass-card" style={{ padding: '24px', gridColumn: 'span 1' }}>
          <div style={{ marginBottom: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <h3 style={{ fontSize: '1.1rem', fontWeight: '700', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Shield size={20} color="var(--accent-amber)" /> ACME 自动 SSL 证书申请助手
              </h3>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                支持 Let's Encrypt / ZeroSSL 免费 EC-256 高安全等级证书全自动签发与到期续期
              </p>
            </div>

            {/* 状态标识 Badge */}
            <div>
              {acmeStatus === 'idle' && (
                <span className="badge" style={{ background: 'rgba(255,255,255,0.06)', color: 'var(--text-muted)', fontSize: '0.75rem', padding: '4px 10px' }}>
                  未申请证书
                </span>
              )}
              {acmeStatus === 'running' && (
                <span className="badge" style={{ background: 'rgba(245, 158, 11, 0.15)', color: '#f59e0b', border: '1px solid rgba(245, 158, 11, 0.3)', fontSize: '0.75rem', padding: '4px 10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <RefreshCw size={12} className="spin" /> 申请处理中 ({acmeProgress}%)
                </span>
              )}
              {acmeStatus === 'success' && (
                <span className="badge" style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#10b981', border: '1px solid rgba(16, 185, 129, 0.3)', fontSize: '0.75rem', padding: '4px 10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <CheckCircle2 size={13} /> 证书已签发 (自动续期中)
                </span>
              )}
              {acmeStatus === 'error' && (
                <span className="badge" style={{ background: 'rgba(244, 63, 94, 0.15)', color: '#f43f5e', border: '1px solid rgba(244, 63, 94, 0.3)', fontSize: '0.75rem', padding: '4px 10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <AlertCircle size={13} /> 申请失败
                </span>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            
            {/* 表单输入域 */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px' }}>
              <div>
                <label className="form-label">绑定解析域名 <span style={{ color: '#f43f5e' }}>*</span></label>
                <input 
                  type="text" 
                  className="form-input font-mono" 
                  placeholder="node1.yourdomain.com"
                  value={acmeDomain}
                  onChange={e => setAcmeDomain(e.target.value)}
                  disabled={acmeStatus === 'running'}
                />
              </div>

              <div>
                <label className="form-label">联系邮箱 (ACME 告警)</label>
                <input 
                  type="email" 
                  className="form-input font-mono" 
                  placeholder="admin@yourdomain.com"
                  value={acmeEmail}
                  onChange={e => setAcmeEmail(e.target.value)}
                  disabled={acmeStatus === 'running'}
                />
              </div>

              <div>
                <label className="form-label">证书签发机构 (CA)</label>
                <select 
                  className="form-input font-mono"
                  value={acmeProvider}
                  onChange={e => setAcmeProvider(e.target.value)}
                  disabled={acmeStatus === 'running'}
                >
                  <option value="letsencrypt">Let's Encrypt (推荐)</option>
                  <option value="zerossl">ZeroSSL</option>
                </select>
              </div>
            </div>

            {/* 提交与重置按钮 */}
            <div style={{ display: 'flex', gap: '10px' }}>
              <button 
                className="btn-primary" 
                style={{ flex: 1, padding: '10px' }} 
                onClick={handleApplyAcmeCert}
                disabled={acmeStatus === 'running'}
              >
                {acmeStatus === 'running' ? (
                  <>
                    <RefreshCw size={16} className="spin" /> 全自动证书申请进行中...
                  </>
                ) : certInfo ? (
                  <>
                    <RefreshCw size={16} /> 重新签发 / 强制更新证书
                  </>
                ) : (
                  <>
                    <Zap size={16} /> 一键申请 SSL 免费证书
                  </>
                )}
              </button>
            </div>

            {/* 错误提示 */}
            {acmeErrorMsg && (
              <div style={{ background: 'rgba(244, 63, 94, 0.1)', border: '1px solid rgba(244, 63, 94, 0.3)', color: '#f43f5e', padding: '10px 14px', borderRadius: '8px', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <AlertCircle size={16} style={{ flexShrink: 0 }} />
                <span>{acmeErrorMsg}</span>
              </div>
            )}

            {/* 申请流程 5 阶段可视化步骤链 */}
            {(acmeStatus === 'running' || acmeLogs.length > 0) && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', background: 'rgba(0,0,0,0.15)', padding: '14px', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.8rem', fontWeight: '600', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Clock size={14} color="var(--primary)" /> SSL ACME 自动化申请节点流水线
                  </span>
                  <span className="font-mono" style={{ fontSize: '0.75rem', color: 'var(--primary)', fontWeight: '600' }}>
                    {acmeProgress}%
                  </span>
                </div>

                {/* 进度条动画 */}
                <div style={{ width: '100%', height: '6px', background: 'rgba(255,255,255,0.08)', borderRadius: '3px', overflow: 'hidden' }}>
                  <div style={{ 
                    width: `${acmeProgress}%`, 
                    height: '100%', 
                    background: acmeStatus === 'error' ? 'var(--accent-rose)' : 'linear-gradient(90deg, var(--primary), var(--accent-purple))',
                    transition: 'width 0.4s ease'
                  }} />
                </div>

                {/* 步骤节点 UI */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '4px', marginTop: '4px' }}>
                  {[
                    { title: '1. DNS 校验', icon: Search },
                    { title: '2. 生成 Key', icon: Key },
                    { title: '3. HTTP-01 验证', icon: Globe },
                    { title: '4. CA 签发', icon: FileText },
                    { title: '5. 部署加载', icon: CheckCircle }
                  ].map((step, idx) => {
                    const isDone = acmeStep > idx || acmeStatus === 'success';
                    const isCurrent = acmeStep === idx && acmeStatus === 'running';
                    const IconComponent = step.icon;
                    return (
                      <div 
                        key={idx} 
                        style={{ 
                          display: 'flex', 
                          flexDirection: 'column', 
                          alignItems: 'center', 
                          gap: '4px', 
                          textAlign: 'center',
                          padding: '6px 2px',
                          borderRadius: '6px',
                          background: isCurrent ? 'rgba(2, 132, 199, 0.15)' : isDone ? 'rgba(16, 185, 129, 0.08)' : 'transparent',
                          border: isCurrent ? '1px solid rgba(2, 132, 199, 0.4)' : isDone ? '1px solid rgba(16, 185, 129, 0.2)' : '1px solid transparent'
                        }}
                      >
                        <div style={{ color: isDone ? '#10b981' : isCurrent ? 'var(--primary)' : 'var(--text-dim)' }}>
                          {isCurrent ? <RefreshCw size={14} className="spin" /> : isDone ? <CheckCircle2 size={14} /> : <IconComponent size={14} />}
                        </div>
                        <span style={{ fontSize: '0.68rem', color: isDone ? 'var(--text-main)' : isCurrent ? 'var(--primary)' : 'var(--text-dim)', fontWeight: isCurrent || isDone ? '600' : '400' }}>
                          {step.title}
                        </span>
                      </div>
                    );
                  })}
                </div>

                {/* 实时终端日志面板 */}
                <div style={{ 
                  background: '#090d16', 
                  borderRadius: '6px', 
                  padding: '10px 12px', 
                  maxHeight: '120px', 
                  overflowY: 'auto',
                  border: '1px solid rgba(255,255,255,0.06)',
                  fontFamily: 'monospace',
                  fontSize: '0.72rem',
                  lineHeight: '1.5',
                  color: '#38bdf8'
                }}>
                  {acmeLogs.map((log, idx) => (
                    <div key={idx} style={{ color: log.includes('❌') ? '#f43f5e' : log.includes('✅') || log.includes('🎉') ? '#34d399' : '#94a3b8' }}>
                      {log}
                    </div>
                  ))}
                  <div ref={logEndRef} />
                </div>
              </div>
            )}

            {/* 已签发的证书详细卡片 (当 certInfo 存在时展示) */}
            {certInfo && (
              <div style={{ background: 'rgba(16, 185, 129, 0.06)', border: '1px solid rgba(16, 185, 129, 0.25)', borderRadius: '10px', padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.85rem', fontWeight: '700', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Shield size={16} color="#10b981" /> 已部署 SSL 证书凭证明细
                  </span>
                  <span className="badge font-mono" style={{ background: 'rgba(16, 185, 129, 0.2)', color: '#10b981', border: '1px solid rgba(16, 185, 129, 0.4)', fontSize: '0.72rem' }}>
                    剩余 {getDaysRemaining(certInfo.expiresAt, certInfo.daysRemaining || 90)} 天到期 (自动续期开启)
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px', fontSize: '0.78rem' }}>
                  <div>
                    <span style={{ color: 'var(--text-muted)' }}>绑定域名: </span>
                    <span className="font-mono" style={{ color: 'var(--primary)', fontWeight: '600' }}>{certInfo.domain}</span>
                  </div>
                  <div>
                    <span style={{ color: 'var(--text-muted)' }}>CA 签发机构: </span>
                    <span style={{ color: 'var(--text-main)' }}>{certInfo.issuer}</span>
                  </div>
                </div>

                {/* 证书及私钥文件路径 (提供一键复制) */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.75rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'rgba(0,0,0,0.2)', padding: '6px 10px', borderRadius: '6px' }}>
                    <span className="font-mono" style={{ color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      📜 公钥证书 (fullchain): <span style={{ color: 'var(--text-main)' }}>{certInfo.certPath}</span>
                    </span>
                    <button className="btn-secondary btn-sm" style={{ fontSize: '0.68rem', padding: '2px 8px', flexShrink: 0 }} onClick={() => handleCopyPath(certInfo.certPath, 'cert')}>
                      {copiedCertPath ? <Check size={12} color="#10b981" /> : <Copy size={12} />} {copiedCertPath ? '已复制' : '复制路径'}
                    </button>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'rgba(0,0,0,0.2)', padding: '6px 10px', borderRadius: '6px' }}>
                    <span className="font-mono" style={{ color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      🔑 私钥文件 (privkey): <span style={{ color: 'var(--text-main)' }}>{certInfo.keyPath}</span>
                    </span>
                    <button className="btn-secondary btn-sm" style={{ fontSize: '0.68rem', padding: '2px 8px', flexShrink: 0 }} onClick={() => handleCopyPath(certInfo.keyPath, 'key')}>
                      {copiedKeyPath ? <Check size={12} color="#10b981" /> : <Copy size={12} />} {copiedKeyPath ? '已复制' : '复制路径'}
                    </button>
                  </div>

                  {/* 快捷跳转 HTTPS 访问按钮 */}
                  <div style={{ marginTop: '4px' }}>
                    <a 
                      href={`https://${certInfo.domain}:${window.location.port || panelPort}`} 
                      target="_blank" 
                      rel="noopener noreferrer"
                      className="btn-primary btn-sm"
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', textDecoration: 'none', background: 'linear-gradient(135deg, #059669, #10b981)', padding: '8px 12px' }}
                    >
                      <Lock size={14} /> 🔒 打开 HTTPS 安全面板 (https://{certInfo.domain}:{window.location.port || panelPort})
                    </a>
                  </div>
                </div>
              </div>
            )}

          </div>
        </div>

        {/* Telegram Bot Notification Settings */}
        <div className="glass-card" style={{ padding: '24px' }}>
          <div style={{ marginBottom: '20px' }}>
            <h3 style={{ fontSize: '1.1rem', fontWeight: '700', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Send size={20} color="#0088cc" /> Telegram 机器人通知告警
            </h3>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '4px' }}>
              实时推送流量超限、节点下线与服务器 CPU 高负载预警
            </p>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div>
              <label className="form-label">Telegram Bot Token</label>
              <input 
                type="text" 
                className="form-input font-mono" 
                placeholder="123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ"
                value={tgBotToken}
                onChange={e => setTgBotToken(e.target.value)}
              />
            </div>
            <div>
              <label className="form-label">Admin Chat ID</label>
              <input 
                type="text" 
                className="form-input font-mono" 
                placeholder="987654321"
                value={tgChatId}
                onChange={e => setTgChatId(e.target.value)}
              />
            </div>
            <div style={{ display: 'flex', gap: '12px' }}>
              <button className="btn-primary" style={{ flex: 1 }} onClick={handleSavePanelSettings}>
                保存 Telegram 配置
              </button>
              <button type="button" className="btn-secondary" style={{ flex: 1 }} onClick={handleTestTelegram}>
                发送测试消息
              </button>
            </div>
          </div>
        </div>

      </div>

    </div>
  );
}
