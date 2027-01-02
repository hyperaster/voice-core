import { useState } from 'react';
import { voiceApi } from '../../api/client';
import type { AuthMeResponse } from '../../api/types';
import { Button, Field, useToast } from '../../components/endfield';

import type { ThemeMode } from '../../hooks/useTheme';

interface AndroidServerBridge {
  getServerUrl?: () => string;
  setServerUrl?: (url: string) => string | boolean | void;
  openServerSetup?: () => void;
}

interface AuthGateProps {
  mode: 'setup' | 'login';
  theme?: ThemeMode;
  onAuthed: (me: AuthMeResponse) => void;
}

export function AuthGate({ mode, theme = 'dark', onAuthed }: AuthGateProps) {
  const { toast } = useToast();
  const bridge =
    typeof window !== 'undefined'
      ? (window as Window & { __EF_ANDROID_BRIDGE__?: AndroidServerBridge }).__EF_ANDROID_BRIDGE__
      : undefined;
  const hasServerBridge = Boolean(bridge?.setServerUrl || bridge?.openServerSetup);

  const [serverUrl, setServerUrl] = useState(() => {
    try {
      return bridge?.getServerUrl?.() || '';
    } catch {
      return '';
    }
  });
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSwitchServer = () => {
    setErr('');
    if (bridge?.setServerUrl) {
      try {
        const res = bridge.setServerUrl(serverUrl.trim());
        if (res === false) {
          setErr('服务器地址切换失败，请检查地址格式');
        } else if (typeof res === 'string' && res.trim()) {
          setErr(res.trim());
        }
      } catch (e2) {
        setErr(e2 instanceof Error ? e2.message : String(e2));
      }
      return;
    }
    bridge?.openServerSetup?.();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (mode === 'setup' && password !== password2) {
      setErr('两次输入的密码不一致');
      return;
    }
    setBusy(true);
    try {
      if (mode === 'setup') {
        await voiceApi.authSetup(username.trim(), password);
        toast('管理员账号创建成功');
      } else {
        await voiceApi.authLogin(username.trim(), password);
      }
      const me = await voiceApi.authMe();
      onAuthed(me);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : String(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ef-anim-fade fixed inset-0 z-[250] bg-[var(--bg)] grid place-items-center p-5 overflow-y-auto">
      <div className="w-full max-w-[430px] bg-[var(--surface)] border border-[var(--border-strong)] border-t-4 border-t-[var(--accent-ui)] shadow-[0_24px_60px_rgba(0,0,0,0.45)]">
        <div className="ef-prts-mask relative px-6 py-5 bg-[var(--panel-head-bg)] text-[var(--panel-head-fg)] border-b border-[var(--panel-head-border)] overflow-hidden">
          <div className="relative z-[1] flex items-center gap-3.5">
            <img
              src={theme === 'light' ? '/icons/icon-light-256.png' : '/icons/icon-dark-256.png'}
              alt="VOICE HUB"
              width={48}
              height={48}
              className="w-[46px] h-[46px] shrink-0 object-cover border border-white/25"
            />
            <div className="min-w-0">
              <div className="ef-mono text-[10.5px] font-bold tracking-[0.12em] opacity-75">
                {mode === 'setup' ? 'FIRST-BOOT // 终端初始化' : 'ACCESS GATE // 身份认证'}
              </div>
              <h1 className="mt-0.5 mb-0.5 text-[22px] font-extrabold tracking-[0.08em]">VOICE HUB</h1>
              <p className="m-0 text-[12px] opacity-78">
                {mode === 'setup' ? '请创建首个管理员账号以完成终端初始化。' : 'ENDFIELD // ACOUSTIC ARCHIVE TERMINAL'}
              </p>
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-6 flex flex-col gap-4">
          {hasServerBridge && (
            <div className="pb-4 border-b border-[var(--border)] flex flex-col gap-1.5">
              <label className="text-[12.5px] font-bold text-[var(--text)]">服务器地址</label>
              <div className="flex items-center gap-2">
                <div className="flex-1 min-w-0">
                  <Field
                    aria-label="服务器地址"
                    value={serverUrl}
                    onChange={e => setServerUrl(e.target.value)}
                  />
                </div>
                <Button type="button" variant="outline" onClick={handleSwitchServer} className="shrink-0">
                  切换连接
                </Button>
              </div>
              <span className="text-[11.5px] text-[var(--text-3)]">填写自托管服务端完整访问地址。</span>
            </div>
          )}
          <Field
            label={mode === 'setup' ? '管理员账号' : '登录账号'}
            allowAutofill
            value={username}
            onChange={e => setUsername(e.target.value)}
            autoComplete="username"
            hint={mode === 'setup' ? '不含空格的管理员登录名。' : undefined}
            required
            autoFocus
          />
          <Field
            label={mode === 'setup' ? '管理员密码' : '登录密码'}
            allowAutofill
            passwordToggle
            hint={mode === 'setup' ? '登录密码长度不少于 6 位字符。' : undefined}
            value={password}
            onChange={e => setPassword(e.target.value)}
            autoComplete={mode === 'setup' ? 'new-password' : 'current-password'}
            minLength={mode === 'setup' ? 6 : undefined}
            required
          />
          {mode === 'setup' && (
            <Field
              label="确认密码"
              allowAutofill
              passwordToggle
              value={password2}
              onChange={e => setPassword2(e.target.value)}
              autoComplete="new-password"
              minLength={6}
              required
            />
          )}
          {err && <div className="ef-telemetry err">{err}</div>}
          <Button type="submit" variant="accent" disabled={busy} className="w-full">
            {busy ? '提交中...' : mode === 'setup' ? 'INITIALIZE // 完成初始化' : 'LOGIN // 登录系统'}
          </Button>
        </form>
      </div>
    </div>
  );
}
