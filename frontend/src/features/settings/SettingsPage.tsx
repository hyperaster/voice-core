import { useCallback, useEffect, useMemo, useState } from 'react';
import { fmtSize, setMediaToken, voiceApi } from '../../api/client';
import type { AdminSettings, CacheStats, ScanStatus, UserInfo, UserPrefs } from '../../api/types';
import {
  Button,
  Field,
  HeroBanner,
  KpiCard,
  Modal,
  OptionGroup,
  Panel,
  PrefRow,
  Switch,
  useDialog,
  useToast,
} from '../../components/endfield';

interface SettingsPageProps {
  user: UserInfo;
  ffmpeg: boolean;
  prefs: UserPrefs;
  scanStatus: ScanStatus | null;
  onUpdatePrefs: (patch: Partial<UserPrefs>, reloadLibrary?: boolean) => void;
  onUserUpdated: (user: UserInfo) => void;
  onTriggerPollScan: (assumeStarted?: boolean) => void;
  onNotifyStreamChanged?: (streamMode: 'EMAIL' | 'NTFY' | 'NONE') => void;
}

function normalizeRoots(cfg: AdminSettings | null): string[] {
  if (!cfg) return ['/library'];
  if (Array.isArray(cfg.library_roots) && cfg.library_roots.length > 0) {
    const cleaned = cfg.library_roots.map(r => String(r || '').trim()).filter(Boolean);
    if (cleaned.length > 0) return cleaned;
  }
  const single = String(cfg.library_root || '').trim();
  return single ? [single] : ['/library'];
}

export function SettingsPage({
  user,
  ffmpeg,
  prefs,
  scanStatus,
  onUpdatePrefs,
  onUserUpdated,
  onTriggerPollScan,
  onNotifyStreamChanged,
}: SettingsPageProps) {
  const { toast } = useToast();
  const { confirm } = useDialog();

  // Admin Users
  const [users, setUsers] = useState<UserInfo[]>([]);
  const [newUserName, setNewUserName] = useState('');
  const [newUserPass, setNewUserPass] = useState('');
  const [newUserRole, setNewUserRole] = useState<'member' | 'admin'>('member');
  const [editTarget, setEditTarget] = useState<{ mode: 'username' | 'password'; target: UserInfo } | null>(null);
  const [editValue, setEditValue] = useState('');
  const [editErr, setEditErr] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  const [isXl, setIsXl] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1280px)').matches : true,
  );
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1280px)');
    const onChange = (e: MediaQueryListEvent) => setIsXl(e.matches);
    setIsXl(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Admin Settings
  const [adminCfg, setAdminCfg] = useState<AdminSettings | null>(null);
  const [libRoots, setLibRoots] = useState<string[]>(['/library']);
  const [cacheLimitMb, setCacheLimitMb] = useState(512);
  const [proxyEnabled, setProxyEnabled] = useState(false);
  const [proxyUrl, setProxyUrl] = useState('');
  const [scanDepth, setScanDepth] = useState(2);
  const [watchInterval, setWatchInterval] = useState(30);
  const [autoScrape, setAutoScrape] = useState(false);

  const [notifyChannel, setNotifyChannel] = useState<'ntfy' | 'email'>('ntfy');
  const [ntfyEnabled, setNtfyEnabled] = useState(false);
  const [ntfyHost, setNtfyHost] = useState('');
  const [ntfyBase, setNtfyBase] = useState('');
  const [ntfyTopic, setNtfyTopic] = useState('');
  const [ntfyToken, setNtfyToken] = useState('');
  const [mailTo, setMailTo] = useState('');
  const [mailRelayHost, setMailRelayHost] = useState('');
  const [mailFrom, setMailFrom] = useState('');
  const [mailSecurity, setMailSecurity] = useState<'none' | 'starttls' | 'ssl'>('none');
  const [mailUsername, setMailUsername] = useState('');
  const [mailPassword, setMailPassword] = useState('');
  const [mailSubjectPrefix, setMailSubjectPrefix] = useState('[VOICE HUB]');
  const [mailRelayEnvConfigured, setMailRelayEnvConfigured] = useState(false);
  const [mailFromEnvConfigured, setMailFromEnvConfigured] = useState(false);
  const [mailHasPassword, setMailHasPassword] = useState(false);
  const [showAdvancedSmtp, setShowAdvancedSmtp] = useState(false);
  const [publicUrl, setPublicUrl] = useState('');
  const [ntfyTest, setNtfyTest] = useState<{ kind: '' | 'ok' | 'err'; text: string } | null>(null);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const [savingPanel, setSavingPanel] = useState<'' | 'proxy' | 'scanner' | 'ntfy'>('');

  const applyAdminSettings = useCallback((c: AdminSettings) => {
    setAdminCfg(c);
    setLibRoots(normalizeRoots(c));
    setCacheLimitMb(Number(c.cache_limit_mb) || 512);
    setProxyEnabled(c.proxy_enabled !== undefined ? Boolean(c.proxy_enabled) : Boolean((c.proxy_url || '').trim()));
    setProxyUrl(c.proxy_url || '');
    setScanDepth(Number(c.scan_depth) || 2);
    setWatchInterval(Number(c.watch_interval_min) || 0);
    setAutoScrape(Boolean(c.auto_scrape));
    setNotifyChannel(c.notify_channel === 'email' ? 'email' : 'ntfy');
    setNtfyEnabled(Boolean(c.ntfy_enabled));
    setNtfyHost(c.ntfy_host || '');
    setNtfyBase(c.ntfy_base || '');
    setNtfyTopic(c.ntfy_topic || '');
    setNtfyToken(c.ntfy_token || '');
    setMailTo(c.mail_to || '');
    setMailRelayHost(c.mail_relay_host || '');
    setMailFrom(c.mail_from || '');
    const sec = c.mail_security;
    setMailSecurity(sec === 'starttls' || sec === 'ssl' ? sec : 'none');
    setMailUsername(c.mail_username || '');
    setMailPassword('');
    setMailSubjectPrefix(c.mail_subject_prefix || '[VOICE HUB]');
    setMailRelayEnvConfigured(Boolean(c.mail_relay_env_configured));
    setMailFromEnvConfigured(Boolean(c.mail_from_env_configured));
    setMailHasPassword(Boolean(c.mail_has_password));
    setPublicUrl(c.public_url || '');
  }, []);

  const loadAdminSettings = useCallback(async () => {
    if (!user.is_admin) return;
    try {
      const [sRes, cRes] = await Promise.all([
        voiceApi.getAdminSettings(),
        voiceApi.getCacheStats().catch(() => null),
      ]);
      applyAdminSettings(sRes.settings);
      if (cRes) setCacheStats(cRes);
    } catch {}
  }, [user.is_admin, applyAdminSettings]);

  const loadAdminUsers = useCallback(async () => {
    if (!user.is_admin) return;
    try {
      const uRes = await voiceApi.listAdminUsers();
      setUsers(uRes.users || []);
    } catch {}
  }, [user.is_admin]);

  useEffect(() => {
    void loadAdminSettings();
    void loadAdminUsers();
  }, [loadAdminSettings, loadAdminUsers]);

  // Keep the admin users list in sync when the topbar AccountMenu changes our own username.
  useEffect(() => {
    setUsers(prev => prev.map(u => (u.id === user.id ? { ...u, username: user.username } : u)));
  }, [user.id, user.username]);

  const dirtyProxy = useMemo(() => {
    if (!adminCfg) return false;
    const savedOn =
      adminCfg.proxy_enabled !== undefined ? Boolean(adminCfg.proxy_enabled) : Boolean((adminCfg.proxy_url || '').trim());
    return proxyEnabled !== savedOn || proxyUrl.trim() !== (adminCfg.proxy_url || '');
  }, [adminCfg, proxyEnabled, proxyUrl]);

  const dirtyScanner = useMemo(() => {
    if (!adminCfg) return false;
    const savedRoots = normalizeRoots(adminCfg);
    const curRoots = libRoots.map(r => r.trim());
    const rootsChanged =
      curRoots.length !== savedRoots.length || curRoots.some((r, i) => r !== savedRoots[i]);
    return (
      rootsChanged ||
      scanDepth !== (Number(adminCfg.scan_depth) || 2) ||
      cacheLimitMb !== (Number(adminCfg.cache_limit_mb) || 512) ||
      watchInterval !== (Number(adminCfg.watch_interval_min) || 0) ||
      autoScrape !== Boolean(adminCfg.auto_scrape)
    );
  }, [adminCfg, libRoots, scanDepth, cacheLimitMb, watchInterval, autoScrape]);

  const dirtyNtfy = useMemo(() => {
    if (!adminCfg) return false;
    const savedChannel = adminCfg.notify_channel === 'email' ? 'email' : 'ntfy';
    const savedSec =
      adminCfg.mail_security === 'starttls' || adminCfg.mail_security === 'ssl' ? adminCfg.mail_security : 'none';
    return (
      notifyChannel !== savedChannel ||
      ntfyEnabled !== Boolean(adminCfg.ntfy_enabled) ||
      ntfyHost.trim() !== (adminCfg.ntfy_host || '') ||
      ntfyBase.trim() !== (adminCfg.ntfy_base || '') ||
      ntfyTopic.trim() !== (adminCfg.ntfy_topic || '') ||
      ntfyToken.trim() !== (adminCfg.ntfy_token || '') ||
      mailTo.trim() !== (adminCfg.mail_to || '') ||
      mailRelayHost.trim() !== (adminCfg.mail_relay_host || '') ||
      mailFrom.trim() !== (adminCfg.mail_from || '') ||
      mailSecurity !== savedSec ||
      mailUsername.trim() !== (adminCfg.mail_username || '') ||
      mailPassword !== '' ||
      (mailSubjectPrefix.trim() || '[VOICE HUB]') !== (adminCfg.mail_subject_prefix || '[VOICE HUB]') ||
      publicUrl.trim() !== (adminCfg.public_url || '')
    );
  }, [
    adminCfg,
    notifyChannel,
    ntfyEnabled,
    ntfyHost,
    ntfyBase,
    ntfyTopic,
    ntfyToken,
    mailTo,
    mailRelayHost,
    mailFrom,
    mailSecurity,
    mailUsername,
    mailPassword,
    mailSubjectPrefix,
    publicUrl,
  ]);

  useEffect(() => {
    if (!dirtyProxy && !dirtyScanner && !dirtyNtfy) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirtyProxy, dirtyScanner, dirtyNtfy]);

  const handleAdminEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    const { mode, target } = editTarget;
    const isMe = target.id === user.id;
    if (mode === 'username') {
      const next = editValue.trim();
      if (!next) {
        setEditErr('账号名不能为空。');
        return;
      }
      if (/\s/.test(next)) {
        setEditErr('账号名不能包含空格。');
        return;
      }
      if (next.length > 48) {
        setEditErr('账号名不能超过 48 个字符。');
        return;
      }
      if (next === target.username) {
        setEditTarget(null);
        return;
      }
      setEditSaving(true);
      setEditErr('');
      try {
        const r = await voiceApi.updateAdminUser(target.id, { username: next });
        if (r.token) setMediaToken(r.token);
        if (isMe) onUserUpdated(r.user);
        toast('账号名称已更新');
        setEditTarget(null);
        await loadAdminUsers();
      } catch (err) {
        setEditErr(err instanceof Error ? err.message : String(err));
      } finally {
        setEditSaving(false);
      }
    } else {
      if (editValue.length < 6) {
        setEditErr('密码长度不少于 6 位。');
        return;
      }
      setEditSaving(true);
      setEditErr('');
      try {
        const r = await voiceApi.updateAdminUser(target.id, { password: editValue });
        if (isMe && r.token) setMediaToken(r.token);
        toast('密码已重置');
        setEditTarget(null);
      } catch (err) {
        setEditErr(err instanceof Error ? err.message : String(err));
      } finally {
        setEditSaving(false);
      }
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await voiceApi.createAdminUser(newUserName.trim(), newUserPass, newUserRole === 'admin');
      setNewUserName('');
      setNewUserPass('');
      toast('新账号已创建');
      await loadAdminUsers();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    }
  };

  const saveAdminMerged = async (
    panel: 'proxy' | 'scanner' | 'ntfy',
    partial: Partial<AdminSettings>,
    okMsg: string,
  ) => {
    setSavingPanel(panel);
    try {
      const r = await voiceApi.saveAdminSettings({ ...(adminCfg || {}), ...partial });
      setAdminCfg(r.settings);
      if (panel === 'scanner') {
        setLibRoots(normalizeRoots(r.settings));
        setCacheLimitMb(Number(r.settings.cache_limit_mb) || 512);
        window.setTimeout(async () => {
          const fresh = await voiceApi.getCacheStats().catch(() => null);
          if (fresh) setCacheStats(fresh);
        }, 500);
      }
      if (panel === 'ntfy') {
        const enabled = r.settings.ntfy_enabled ?? ntfyEnabled;
        const ch = (r.settings.notify_channel ?? notifyChannel) === 'email' ? 'EMAIL' : 'NTFY';
        onNotifyStreamChanged?.(enabled ? ch : 'NONE');
      }
      toast(okMsg);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPanel('');
    }
  };

  const scanTelemetry = (() => {
    const st = scanStatus;
    if (!st) return { cls: '', text: 'IDLE // 扫盘索引与在线元数据刮削就绪' };
    if (st.last_error) return { cls: 'err', text: `ERROR // ${st.last_error}` };
    if (st.running) {
      return {
        cls: '',
        text: `RUNNING [${st.phase.toUpperCase()}] // ${st.processed}/${st.discovered} · 新增 ${st.added} · 刮削 ${st.scraped} · 当前 ${st.current_item || '-'}`,
      };
    }
    if (st.last_done_at) {
      const skippedText = st.skipped ? ` · 增量跳过 ${st.skipped}` : '';
      return {
        cls: 'ok',
        text: `DONE (${st.last_done_at}) // 发现 ${st.discovered}${skippedText} · 新增 ${st.added} · 刮削 ${st.scraped} · 失败 ${st.scrape_failed} · 清理 ${st.pruned}`,
      };
    }
    return { cls: '', text: 'IDLE // 扫盘索引与在线元数据刮削就绪' };
  })();

  return (
    <section className="ef-anim-page w-full flex flex-col gap-4">
      <HeroBanner
        kicker="SECTOR 03 // SYSTEM & PREFERENCE CONTROL"
        title="SETTINGS // 系统设置"
        desc="统一管理界面显示、音频转码、网络代理、扫盘刮削、通知推送与账号权限。"
      />

      <div className={`grid grid-cols-2 gap-3 ${user.is_admin ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
        <KpiCard
          label="TRANSCODE // 音频转码"
          value={ffmpeg ? 'READY' : 'OFF'}
          tone={ffmpeg ? 'ok' : 'default'}
          sub="FFMPEG 流式转码支持"
        />
        <KpiCard
          label="PROXY // 网络代理"
          value={user.is_admin ? (proxyEnabled ? 'ENABLED' : 'DIRECT') : (prefs.cardDensity || 'STANDARD').toUpperCase()}
          tone={user.is_admin && proxyEnabled ? 'ok' : 'default'}
          sub={user.is_admin ? '元数据刮削网络路由' : '当前档案库显示密度'}
        />
        <KpiCard
          label="ACCOUNTS // 账号权限"
          value={user.is_admin ? users.length || 1 : 'USER'}
          tone="default"
          sub={user.is_admin ? '当前已注册账号总数' : '普通用户个人偏好独立隔离'}
        />
        {user.is_admin && (
          <KpiCard
            label="NOTIFY // 推送通知"
            value={ntfyEnabled ? 'ENABLED' : 'OFF'}
            tone={ntfyEnabled ? 'ok' : 'default'}
            sub={notifyChannel === 'email' ? '邮件转发上新推送状态' : 'NTFY 上新推送状态'}
          />
        )}
      </div>

      {/* 01-06 Settings Panels: single sequential column on half-screen, balanced shortest-column 2-col on fullscreen */}
      {(() => {
        const panelDisplay = (
        <Panel
          idx="01"
          title="DISPLAY // 界面显示设置"
          tag={`${prefs.libraryLayout.toUpperCase()} · ${prefs.pageSize}/PG`}
          bodyClassName="p-4 flex flex-col gap-3"
        >
          <PrefRow
            title="浏览布局模式"
            desc="选择列表的翻页或瀑布流自动追加方式。"
            control={
              <OptionGroup
                value={prefs.libraryLayout}
                onChange={v => {
                  onUpdatePrefs({ libraryLayout: v }, true);
                  toast('设置已保存');
                }}
                options={[
                  { value: 'grid', label: '分页网格' },
                  { value: 'waterfall', label: '瀑布流' },
                ]}
              />
            }
          />
          <PrefRow
            title="卡片显示密度"
            desc="调整列表单行展示的封面尺寸与列数。"
            control={
              <OptionGroup
                value={prefs.cardDensity}
                onChange={v => {
                  onUpdatePrefs({ cardDensity: v });
                  toast('设置已保存');
                }}
                options={[
                  { value: 'comfortable', label: '舒适' },
                  { value: 'standard', label: '标准' },
                  { value: 'compact', label: '紧凑' },
                ]}
              />
            }
          />
          <PrefRow
            title="每页加载数量"
            desc="控制分页模式的单页数量或瀑布流的单次追加数量。"
            control={
              <OptionGroup
                value={prefs.pageSize}
                onChange={v => {
                  onUpdatePrefs({ pageSize: v }, true);
                  toast('设置已保存');
                }}
                options={[
                  { value: 30 as const, label: '30' },
                  { value: 50 as const, label: '50' },
                  { value: 80 as const, label: '80' },
                  { value: 100 as const, label: '100' },
                ]}
              />
            }
          />
        </Panel>
        );

        const panelAudio = (
        <Panel
          idx="02"
          title="AUDIO // 音频转码设置"
          tag={ffmpeg ? 'FFMPEG READY' : 'DIRECT ONLY'}
          bodyClassName="p-4 flex flex-col gap-3"
        >
          <PrefRow
            title="音频转码策略"
            desc="控制默认播放音质，播放浮窗内可随时切换无损。"
            control={
              <OptionGroup
                value={prefs.transcodeMode}
                onChange={v => {
                  onUpdatePrefs({ transcodeMode: v });
                  toast('设置已保存');
                }}
                options={[
                  { value: 'always', label: '默认转码' },
                  { value: 'cellular', label: '仅移动流量' },
                  { value: 'off', label: '默认无损' },
                ]}
              />
            }
          />
          <PrefRow
            title="转码输出格式"
            desc="AAC 同码率音质更优，MP3 终端兼容性更广。"
            control={
              <OptionGroup
                value={prefs.transcodeFormat}
                onChange={v => {
                  onUpdatePrefs({ transcodeFormat: v });
                  toast('设置已保存');
                }}
                options={[
                  { value: 'mp3', label: 'MP3' },
                  { value: 'aac', label: 'AAC' },
                ]}
              />
            }
          />
          <PrefRow
            title="转码目标码率"
            desc="启用音频转码时的目标输出码率。"
            control={
              <OptionGroup
                value={prefs.transcodeBitrate}
                onChange={v => {
                  onUpdatePrefs({ transcodeBitrate: v });
                  toast('设置已保存');
                }}
                options={[
                  { value: 96 as const, label: '96K' },
                  { value: 128 as const, label: '128K' },
                  { value: 192 as const, label: '192K' },
                ]}
              />
            }
          />
          <PrefRow
            title="自动断点续播"
            desc={
              <>
                <div>开启：重新播放专辑时自动定位至上次记录进度。</div>
                <div>关闭：每次播放均从首轨起始位置开始。</div>
              </>
            }
            control={
              <Switch
                checked={prefs.autoResume}
                onCheckedChange={v => {
                  onUpdatePrefs({ autoResume: v });
                  toast('设置已保存');
                }}
              />
            }
          />
          <PrefRow
            title="自动加载字幕"
            desc={
              <>
                <div>开启：自动匹配并同步音轨同目录的字幕文件。</div>
                <div>关闭：保持纯音频播放，不自动加载字幕。</div>
              </>
            }
            control={
              <Switch
                checked={prefs.autoSubtitle}
                onCheckedChange={v => {
                  onUpdatePrefs({ autoSubtitle: v });
                  toast('设置已保存');
                }}
              />
            }
          />
        </Panel>
        );

        const panelProxy = user.is_admin ? (
        <Panel
          idx="03"
          title="PROXY // 网络代理设置"
          tag={dirtyProxy ? 'UNSAVED' : proxyEnabled ? 'ENABLED' : 'DIRECT'}
          tagTone={dirtyProxy ? 'warn' : proxyEnabled ? 'ok' : ''}
          bodyClassName="p-4 flex flex-col gap-3"
        >
          <form
            onSubmit={e => {
              e.preventDefault();
              void saveAdminMerged(
                'proxy',
                {
                  proxy_enabled: proxyEnabled,
                  proxy_url: proxyUrl.trim(),
                },
                '网络代理配置已保存',
              );
            }}
            className="flex flex-col gap-3"
          >
            <PrefRow
              title="启用网络代理"
              desc={
                <>
                  <div>开启：外网请求与在线刮削通过下方代理出口访问。</div>
                  <div>关闭：全部外网请求走容器直连网络。</div>
                </>
              }
              control={<Switch checked={proxyEnabled} onCheckedChange={setProxyEnabled} />}
            />
            <Field
              label="代理服务地址"
              optional
              value={proxyUrl}
              onChange={e => setProxyUrl(e.target.value)}
              hint="用于元数据刮削的 HTTP 或 HTTPS 代理地址。"
            />
            <div className="pt-3 border-t border-[var(--border)] flex items-center justify-between gap-2 flex-wrap">
              {dirtyProxy ? (
                <span className="ef-mono text-[11px] font-bold text-[var(--warn)]">存在未保存修改</span>
              ) : (
                <span className="ef-mono text-[11px] text-[var(--text-3)]">配置已同步</span>
              )}
              <Button type="submit" variant="accent" disabled={!dirtyProxy || savingPanel === 'proxy'}>
                {savingPanel === 'proxy' ? '保存中...' : 'APPLY // 保存'}
              </Button>
            </div>
          </form>
        </Panel>
        ) : null;

        const panelScanner = user.is_admin ? (
        <Panel
          idx="04"
          title="SCANNER // 扫盘刮削设置"
          tag={
            dirtyScanner
              ? 'UNSAVED'
              : scanStatus?.running
                ? scanStatus.phase.toUpperCase()
                : `${libRoots.filter(r => r.trim()).length} ROOTS · D${scanDepth}`
          }
          tagTone={dirtyScanner ? 'warn' : scanStatus?.running ? 'ok' : ''}
          bodyClassName="p-4 flex flex-col gap-4"
        >
          <div className={`ef-telemetry ${scanTelemetry.cls}`}>{scanTelemetry.text}</div>

          {/* 3 Standard Action Cards: 扫描全库 / 刮削数据 / 扫描并刮削 */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <button
              type="button"
              disabled={Boolean(scanStatus?.running)}
              onClick={async () => {
                try {
                  const res = await voiceApi.triggerScan(false, false);
                  toast(res.started === false ? '已有扫描任务正在运行' : '已启动全库增量扫描');
                  onTriggerPollScan(res.started !== false);
                } catch (e) {
                  toast(e instanceof Error ? e.message : String(e));
                }
              }}
              className="ef-pressable p-3.5 text-left bg-[var(--surface-2)] border border-[var(--border-strong)] hover:border-[var(--accent-ui)] cursor-pointer flex flex-col gap-1"
            >
              <span className="ef-mono text-[10.5px] font-bold text-[var(--text-3)]">
                OP.01 // INCREMENTAL INDEX
              </span>
              <span className="text-[14px] font-extrabold text-[var(--text)]">扫描全库</span>
              <span className="text-[12px] text-[var(--text-2)]">
                跳过未变更目录，快速检索新增与变动音声作品。
              </span>
            </button>

            <button
              type="button"
              disabled={Boolean(scanStatus?.running)}
              onClick={async () => {
                try {
                  const res = await voiceApi.triggerScrapeMissing(true);
                  toast(res.started === false ? '已有刮削任务正在运行' : '已启动元数据与分级补全');
                  onTriggerPollScan(res.started !== false);
                } catch (e) {
                  toast(e instanceof Error ? e.message : String(e));
                }
              }}
              className="ef-pressable p-3.5 text-left bg-[var(--surface-2)] border border-[var(--border-strong)] hover:border-[var(--accent-ui)] cursor-pointer flex flex-col gap-1"
            >
              <span className="ef-mono text-[10.5px] font-bold text-[var(--text-3)]">
                OP.02 // METADATA BACKFILL
              </span>
              <span className="text-[14px] font-extrabold text-[var(--text)]">刮削数据</span>
              <span className="text-[12px] text-[var(--text-2)]">
                补齐缺失的作品封面、声优、标签与年龄分级标识。
              </span>
            </button>

            <button
              type="button"
              disabled={Boolean(scanStatus?.running)}
              onClick={async () => {
                try {
                  const res = await voiceApi.triggerScan(true);
                  toast(res.started === false ? '已有扫描任务正在运行' : '已启动扫描并自动刮削');
                  onTriggerPollScan(res.started !== false);
                } catch (e) {
                  toast(e instanceof Error ? e.message : String(e));
                }
              }}
              className="ef-pressable p-3.5 text-left bg-[var(--surface-2)] border border-[var(--border-strong)] hover:border-[var(--accent-ui)] cursor-pointer flex flex-col gap-1"
            >
              <span className="ef-mono text-[10.5px] font-bold text-[var(--text-3)]">
                OP.03 // FULL SYNC
              </span>
              <span className="text-[14px] font-extrabold text-[var(--text)]">扫描并刮削</span>
              <span className="text-[12px] text-[var(--text-2)]">
                入库新目录后自动拉取封面、声优与年龄分级元数据。
              </span>
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-[var(--surface-2)] border border-[var(--border)]">
            <div className="ef-mono text-[11.5px] text-[var(--text-2)]">
              CACHE // 缩略图 {cacheStats ? `${cacheStats.thumbs_files} 个 (${fmtSize(cacheStats.thumbs_bytes) || '0 KB'})` : '—'}
              {' · '}封面 {cacheStats ? `${cacheStats.covers_files} 个 (${fmtSize(cacheStats.covers_bytes) || '0 KB'})` : '—'}
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <div
                title="缩略图磁盘缓存容量上限，单位为 MB，超出后自动按最久未用淘汰"
                className="inline-flex items-center gap-1.5 h-[32px] px-2.5 bg-[var(--surface)] border border-[var(--border-strong)] focus-within:border-[var(--accent-ui)]"
              >
                <span className="text-[12px] font-bold text-[var(--text-2)] whitespace-nowrap">缓存容量上限</span>
                <div className="w-[64px]">
                  <Field
                    type="number"
                    min={32}
                    max={32768}
                    step={64}
                    value={String(cacheLimitMb)}
                    onChange={e => setCacheLimitMb(Math.max(0, Number(e.target.value) || 0))}
                    aria-label="缓存容量上限"
                    className="!h-[30px] !px-1 !border-0 !bg-transparent text-right ef-mono !text-[12px] font-bold"
                  />
                </div>
                <span className="ef-mono text-[11px] font-bold text-[var(--text-3)]">MB</span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={Boolean(scanStatus?.running)}
                onClick={async () => {
                  try {
                    const res = await voiceApi.triggerScan(false, true);
                    toast(res.started === false ? '已有扫描任务正在运行' : '已启动强制全量重扫');
                    onTriggerPollScan(res.started !== false);
                  } catch (e) {
                    toast(e instanceof Error ? e.message : String(e));
                  }
                }}
              >
                ↻ 强制全量重扫
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={clearingCache}
                onClick={async () => {
                  setClearingCache(true);
                  try {
                    const r = await voiceApi.clearThumbCache();
                    toast(`已清理 ${r.removed} 个缩略图缓存 (${fmtSize(r.freed_bytes) || '0 KB'})`);
                    const fresh = await voiceApi.getCacheStats().catch(() => null);
                    if (fresh) setCacheStats(fresh);
                  } catch (e) {
                    toast(e instanceof Error ? e.message : String(e));
                  } finally {
                    setClearingCache(false);
                  }
                }}
              >
                {clearingCache ? '清理中...' : '清理缩略图缓存'}
              </Button>
            </div>
          </div>

          <form
            onSubmit={e => {
              e.preventDefault();
              const cleanRoots = Array.from(new Set(libRoots.map(r => r.trim()).filter(Boolean)));
              if (!cleanRoots.length) {
                toast('至少需要配置一个音声库根目录');
                return;
              }
              const clampedLimit = Math.max(32, Math.min(32768, Math.round(Number(cacheLimitMb) || 512)));
              setCacheLimitMb(clampedLimit);
              void saveAdminMerged(
                'scanner',
                {
                  library_root: cleanRoots[0],
                  library_roots: cleanRoots,
                  scan_depth: scanDepth,
                  cache_limit_mb: clampedLimit,
                  auto_scrape: autoScrape,
                  watch_interval_min: watchInterval,
                },
                '扫盘配置已保存',
              );
            }}
            className="flex flex-col gap-3"
          >
            {/* Unified Multi-Directory Library Roots (100% aligned with ReaderHub) */}
            <div className="flex flex-col gap-2.5 p-3 bg-[var(--surface-2)] border border-[var(--border)]">
              <div className="flex items-center justify-between gap-2">
                <span className="ef-mono text-[11px] font-bold text-[var(--text-3)]">
                  LIBRARIES // 音声库目录列表 ({libRoots.length})
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setLibRoots(prev => [...prev, ''])}
                >
                  + 添加目录
                </Button>
              </div>
              <div className="flex flex-col gap-2.5">
                {libRoots.map((dirPath, idx) => (
                  <div
                    key={idx}
                    className="p-3 bg-[var(--surface)] border border-[var(--border-strong)] flex flex-col gap-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="ef-mono text-[10.5px] font-bold px-1.5 py-0.5 bg-[var(--surface-2)] border border-[var(--border)] text-[var(--text-3)] shrink-0">
                          #{String(idx + 1).padStart(2, '0')}
                        </span>
                        <span className="text-[12.5px] font-bold text-[var(--text)] truncate">
                          音声库目录 {String(idx + 1).padStart(2, '0')}
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={libRoots.length <= 1}
                        onClick={() => setLibRoots(prev => prev.filter((_, i) => i !== idx))}
                      >
                        移除
                      </Button>
                    </div>
                    <Field
                      label="目录挂载路径"
                      value={dirPath}
                      onChange={e => {
                        const val = e.target.value;
                        setLibRoots(prev => prev.map((item, i) => (i === idx ? val : item)));
                      }}
                    />
                  </div>
                ))}
              </div>
              <div className="text-[11.5px] text-[var(--text-2)]">
                支持配置多个容器内挂载目录，扫描时自动按 RJ/VJ 编号去重聚合。
              </div>
            </div>

            <PrefRow
              title="目录扫描深度"
              desc="设置从根目录向下检索作品目录的最大层级。"
              control={
                <OptionGroup
                  value={scanDepth}
                  onChange={setScanDepth}
                  options={[
                    { value: 1, label: '1 层' },
                    { value: 2, label: '2 层' },
                    { value: 3, label: '3 层' },
                    { value: 4, label: '4 层' },
                    { value: 5, label: '5 层' },
                  ]}
                />
              }
            />

            <PrefRow
              title="定时扫描周期"
              desc="按设定周期自动检索新增目录并执行增量入库。"
              control={
                <OptionGroup
                  value={watchInterval}
                  onChange={setWatchInterval}
                  options={[
                    { value: 0, label: '关闭' },
                    { value: 15, label: '15 分钟' },
                    { value: 30, label: '30 分钟' },
                    { value: 60, label: '1 小时' },
                    { value: 360, label: '6 小时' },
                  ]}
                />
              }
            />

            <PrefRow
              title="入库自动刮削"
              desc={
                <>
                  <div>开启：发现新增作品时自动拉取封面、声优与标签。</div>
                  <div>关闭：仅建立本地文件索引，不发起外部请求。</div>
                </>
              }
              control={<Switch checked={autoScrape} onCheckedChange={setAutoScrape} />}
            />

            <div className="pt-3 border-t border-[var(--border)] flex items-center justify-between gap-2 flex-wrap">
              {dirtyScanner ? (
                <span className="ef-mono text-[11px] font-bold text-[var(--warn)]">存在未保存修改</span>
              ) : (
                <span className="ef-mono text-[11px] text-[var(--text-3)]">配置已同步</span>
              )}
              <Button type="submit" variant="accent" disabled={!dirtyScanner || savingPanel === 'scanner'}>
                {savingPanel === 'scanner' ? '保存中...' : 'APPLY // 保存'}
              </Button>
            </div>
          </form>
        </Panel>
        ) : null;

        const buildNotifyPayload = () => ({
          notify_channel: notifyChannel,
          ntfy_enabled: ntfyEnabled,
          ntfy_host: ntfyHost.trim(),
          ntfy_base: ntfyBase.trim(),
          ntfy_topic: ntfyTopic.trim(),
          ntfy_token: ntfyToken.trim(),
          mail_to: mailTo.trim(),
          mail_relay_host: mailRelayHost.trim(),
          mail_from: mailFrom.trim(),
          mail_security: mailSecurity,
          mail_username: mailUsername.trim(),
          mail_password: mailPassword !== '' ? mailPassword : mailHasPassword ? '__KEEP__' : '',
          mail_subject_prefix: mailSubjectPrefix.trim() || '[VOICE HUB]',
          public_url: publicUrl.trim(),
        });

        const panelNtfy = user.is_admin ? (
        <Panel
          idx="05"
          title="NOTIFY // 通知推送设置"
          tag={dirtyNtfy ? 'UNSAVED' : ntfyEnabled ? (notifyChannel === 'email' ? 'EMAIL' : 'NTFY') : 'OFF'}
          tagTone={dirtyNtfy ? 'warn' : ntfyEnabled ? 'ok' : ''}
          bodyClassName="p-4"
        >
          <form
            onSubmit={e => {
              e.preventDefault();
              void saveAdminMerged('ntfy', buildNotifyPayload(), '通知推送配置已保存');
            }}
            className="flex flex-col gap-3.5"
          >
            <PrefRow
              title="启用通知推送"
              desc={
                <>
                  <div>开启：新作品入库时自动通过所选通道发送通知。</div>
                  <div>关闭：停用推送服务，仅在界面记录状态。</div>
                </>
              }
              control={<Switch checked={ntfyEnabled} onCheckedChange={setNtfyEnabled} />}
            />

            <PrefRow
              title="通知渠道"
              desc="单选使用 NTFY 推送或邮件转发通知。"
              control={
                <OptionGroup<'ntfy' | 'email'>
                  options={[
                    { value: 'ntfy', label: 'NTFY 推送' },
                    { value: 'email', label: '邮件转发' },
                  ]}
                  value={notifyChannel}
                  onChange={setNotifyChannel}
                />
              }
            />

            {notifyChannel === 'ntfy' ? (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  <Field
                    label="内网直连地址"
                    value={ntfyHost}
                    onChange={e => setNtfyHost(e.target.value)}
                    hint="同网络环境下优先使用的推送服务地址。"
                  />
                  <Field
                    label="公网备用地址"
                    optional
                    value={ntfyBase}
                    onChange={e => setNtfyBase(e.target.value)}
                    hint="内网不可达时使用的外部回退地址。"
                  />
                  <Field
                    label="推送目标话题"
                    value={ntfyTopic}
                    onChange={e => setNtfyTopic(e.target.value)}
                    hint="不含空格的订阅主题名称。"
                  />
                  <Field
                    label="访问鉴权令牌"
                    optional
                    passwordToggle
                    value={ntfyToken}
                    onChange={e => setNtfyToken(e.target.value)}
                    hint="服务端启用访问控制时填写。"
                  />
                </div>

                <Field
                  label="外网访问地址"
                  optional
                  value={publicUrl}
                  onChange={e => setPublicUrl(e.target.value)}
                  hint="点击通知卡片后跳转的外部服务根地址。"
                />
              </>
            ) : (
              <div className="flex flex-col gap-3.5">
                {mailRelayEnvConfigured && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="ef-tag ok">RELAY READY // 已接入内网邮件中继</span>
                  </div>
                )}

                <div className={`grid grid-cols-1 ${mailRelayEnvConfigured ? '' : 'md:grid-cols-2'} gap-3.5`}>
                  <Field
                    label="通知接收邮箱"
                    type="email"
                    value={mailTo}
                    onChange={e => setMailTo(e.target.value)}
                    hint="接收通知的目标邮箱地址，多个地址用英文逗号分隔。"
                  />
                  {!mailRelayEnvConfigured && (
                    <Field
                      label="中继服务地址"
                      value={mailRelayHost}
                      onChange={e => setMailRelayHost(e.target.value)}
                      hint="填写内网邮件中继或外部 SMTP 服务器地址与端口。"
                    />
                  )}
                </div>

                <div className="border border-[var(--border)] bg-[var(--surface-2)]">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedSmtp(v => !v)}
                    className="w-full px-3 py-2 flex items-center justify-between text-left text-[12px] font-bold text-[var(--text-2)] hover:text-[var(--text)] cursor-pointer"
                  >
                    <span>高级 SMTP 选项</span>
                    <span className="ef-mono text-[11px] text-[var(--text-3)]">
                      {showAdvancedSmtp ? '▲ 收起' : '▼ 展开'}
                    </span>
                  </button>
                  {showAdvancedSmtp && (
                    <div className="p-3 pt-2 border-t border-[var(--border)] flex flex-col gap-3">
                      <PrefRow
                        title="加密模式"
                        desc="内网邮件中继通常选择无加密，外部 SMTP 按服务商要求选择。"
                        control={
                          <OptionGroup<'none' | 'starttls' | 'ssl'>
                            options={[
                              { value: 'none', label: '无加密（内网中继）' },
                              { value: 'starttls', label: 'STARTTLS' },
                              { value: 'ssl', label: 'SSL/TLS' },
                            ]}
                            value={mailSecurity}
                            onChange={setMailSecurity}
                          />
                        }
                      />
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {mailRelayEnvConfigured && (
                          <Field
                            label="中继地址覆盖"
                            optional
                            value={mailRelayHost}
                            onChange={e => setMailRelayHost(e.target.value)}
                            hint="留空沿用环境变量配置的内网邮件中继。"
                          />
                        )}
                        <Field
                          label="自定义发件人"
                          optional
                          value={mailFrom}
                          onChange={e => setMailFrom(e.target.value)}
                          hint={
                            mailFromEnvConfigured
                              ? '已配置环境变量发件人，留空即沿用。'
                              : '留空默认复用首个收件邮箱地址。'
                          }
                        />
                        <Field
                          label="主题前缀"
                          optional
                          value={mailSubjectPrefix}
                          onChange={e => setMailSubjectPrefix(e.target.value)}
                          hint="附加在通知邮件标题最前方的标识前缀。"
                        />
                        <Field
                          label="SMTP 账号"
                          optional
                          value={mailUsername}
                          onChange={e => setMailUsername(e.target.value)}
                          hint="仅外部 SMTP 服务器需要鉴权时填写。"
                        />
                        <Field
                          label="SMTP 密码"
                          optional
                          passwordToggle
                          value={mailPassword}
                          onChange={e => setMailPassword(e.target.value)}
                          hint={
                            mailHasPassword
                              ? '已保存密码，留空保持不变。'
                              : '对应 SMTP 登录密码或授权码。'
                          }
                        />
                      </div>
                      <Field
                        label="外网访问地址"
                        optional
                        value={publicUrl}
                        onChange={e => setPublicUrl(e.target.value)}
                        hint="邮件内「查看详情」按钮跳转的外部服务根地址。"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="pt-3 border-t border-[var(--border)] flex items-center justify-between gap-2 flex-wrap">
              {dirtyNtfy ? (
                <span className="ef-mono text-[11px] font-bold text-[var(--warn)]">存在未保存修改</span>
              ) : (
                <span className="ef-mono text-[11px] text-[var(--text-3)]">配置已同步</span>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  onClick={async () => {
                    setNtfyTest({ kind: '', text: '正在发送测试通知...' });
                    try {
                      const r = await voiceApi.testNtfy(buildNotifyPayload());
                      setNtfyTest({
                        kind: r.ok ? 'ok' : 'err',
                        text: r.detail || (r.ok ? '推送成功' : '推送失败'),
                      });
                    } catch (err) {
                      setNtfyTest({
                        kind: 'err',
                        text: err instanceof Error ? err.message : String(err),
                      });
                    }
                  }}
                >
                  发送测试通知
                </Button>
                <Button type="submit" variant="accent" disabled={!dirtyNtfy || savingPanel === 'ntfy'}>
                  {savingPanel === 'ntfy' ? '保存中...' : 'APPLY // 保存'}
                </Button>
              </div>
            </div>

            {ntfyTest && <div className={`ef-telemetry ${ntfyTest.kind}`}>{ntfyTest.text}</div>}
          </form>
        </Panel>
        ) : null;

        const panelAccount = user.is_admin ? (
        <Panel
          idx="06"
          title="ACCOUNT // 账号权限管理"
          tag={`${users.length} USERS`}
          bodyClassName="p-4 flex flex-col gap-3"
        >
          <form onSubmit={handleCreateUser} className="flex flex-col gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field
                label="新账号名"
                value={newUserName}
                onChange={e => setNewUserName(e.target.value)}
                hint="不含空格的登录用户名。"
                required
              />
              <Field
                label="初始密码"
                passwordToggle
                minLength={6}
                value={newUserPass}
                onChange={e => setNewUserPass(e.target.value)}
                hint="密码长度不少于 6 位。"
                required
              />
            </div>
            <div className="flex items-end justify-between gap-3 flex-wrap">
              <div className="flex flex-col gap-1.5">
                <label className="text-[12.5px] font-bold text-[var(--text)]">账号角色</label>
                <OptionGroup
                  size="md"
                  value={newUserRole}
                  onChange={setNewUserRole}
                  options={[
                    { value: 'member', label: '普通用户' },
                    { value: 'admin', label: '管理员' },
                  ]}
                />
              </div>
              <Button type="submit" variant="accent">
                + 创建账号
              </Button>
            </div>
          </form>

          <div className="flex flex-col gap-2 mt-1">
            {users.map(u => {
              const isMe = u.id === user.id;
              return (
                <div
                  key={u.id}
                  className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 bg-[var(--surface-2)] border border-[var(--border)]"
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-extrabold text-[13.5px] text-[var(--text)]">
                      {u.username}
                    </span>
                    <span className={`ef-tag ${u.is_admin ? 'accent' : ''}`}>
                      {u.is_admin ? 'ADMIN' : 'USER'}
                    </span>
                    {isMe && <span className="ef-tag">当前登录</span>}
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <Switch
                      checked={u.is_admin}
                      title="切换管理员权限"
                      onCheckedChange={async checked => {
                        try {
                          const r = await voiceApi.updateAdminUser(u.id, { is_admin: checked });
                          if (r.token) setMediaToken(r.token);
                          if (isMe) onUserUpdated(r.user);
                          toast('权限已更新');
                          if (!isMe || r.user.is_admin) {
                            await loadAdminUsers();
                          }
                        } catch (err) {
                          toast(err instanceof Error ? err.message : String(err));
                        }
                      }}
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setEditTarget({ mode: 'username', target: u });
                        setEditValue(u.username);
                        setEditErr('');
                      }}
                    >
                      修改账号
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setEditTarget({ mode: 'password', target: u });
                        setEditValue('');
                        setEditErr('');
                      }}
                    >
                      重置密码
                    </Button>
                    {!isMe && (
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={async () => {
                          if (
                            !(await confirm({
                              title: '删除账号',
                              message: `将永久删除账号「${u.username}」及其收藏、听过进度等个人数据，操作不可恢复。`,
                              confirmLabel: '确认删除',
                              danger: true,
                            }))
                          )
                            return;
                          try {
                            await voiceApi.deleteAdminUser(u.id);
                            toast('账号已删除');
                            await loadAdminUsers();
                          } catch (err) {
                            toast(err instanceof Error ? err.message : String(err));
                          }
                        }}
                      >
                        删除
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Panel>
        ) : null;

        const ordered = [
          { key: 'display', node: panelDisplay, h: 310 },
          { key: 'audio', node: panelAudio, h: 540 },
          ...(panelProxy ? [{ key: 'proxy', node: panelProxy, h: 350 }] : []),
          ...(panelScanner
            ? [{ key: 'scanner', node: panelScanner, h: 760 + libRoots.length * 140 }]
            : []),
          ...(panelNtfy ? [{ key: 'ntfy', node: panelNtfy, h: 560 }] : []),
          ...(panelAccount
            ? [{ key: 'account', node: panelAccount, h: 320 + users.length * 78 }]
            : []),
        ];

        if (!isXl) {
          return (
            <div className="flex flex-col gap-4">
              {ordered.map(x => (
                <div key={x.key}>{x.node}</div>
              ))}
            </div>
          );
        }

        const leftCol: typeof ordered = [];
        const rightCol: typeof ordered = [];
        let leftH = 0;
        let rightH = 0;
        for (const item of ordered) {
          if (leftH <= rightH) {
            leftCol.push(item);
            leftH += item.h;
          } else {
            rightCol.push(item);
            rightH += item.h;
          }
        }

        return (
          <div className="grid grid-cols-2 gap-4 items-start">
            <div className="flex flex-col gap-4 min-w-0">
              {leftCol.map(x => (
                <div key={x.key}>{x.node}</div>
              ))}
            </div>
            <div className="flex flex-col gap-4 min-w-0">
              {rightCol.map(x => (
                <div key={x.key}>{x.node}</div>
              ))}
            </div>
          </div>
        );
      })()}

      <Modal
        open={editTarget !== null}
        onClose={() => !editSaving && setEditTarget(null)}
        title={editTarget?.mode === 'username' ? 'ACCOUNT // 修改账号' : 'SECURITY // 重置密码'}
        size="sm"
        dismissOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" disabled={editSaving} onClick={() => setEditTarget(null)}>
              取消
            </Button>
            <Button variant="accent" disabled={editSaving} type="submit" form="ef-admin-user-edit-form">
              {editSaving ? '保存中...' : 'APPLY // 保存'}
            </Button>
          </>
        }
      >
        <form id="ef-admin-user-edit-form" onSubmit={handleAdminEditSubmit} className="flex flex-col gap-3">
          {editTarget && (
            <div className="ef-mono text-[11px] font-bold text-[var(--text-3)]">
              TARGET // {editTarget.target.username}
            </div>
          )}
          {editTarget?.mode === 'username' ? (
            <Field
              label="新账号名"
              value={editValue}
              onChange={e => {
                setEditValue(e.target.value);
                if (editErr) setEditErr('');
              }}
              hint="不含空格的登录用户名。"
              autoFocus
              required
            />
          ) : (
            <Field
              label="新登录密码"
              passwordToggle
              autoComplete="new-password"
              minLength={6}
              value={editValue}
              onChange={e => {
                setEditValue(e.target.value);
                if (editErr) setEditErr('');
              }}
              hint="密码长度不少于 6 位，重置后旧会话将自动失效。"
              autoFocus
              required
            />
          )}
          {editErr && <div className="text-[12px] font-bold text-[var(--danger)]">{editErr}</div>}
        </form>
      </Modal>
    </section>
  );
}
