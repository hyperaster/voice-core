import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './Button';
import { useDialog } from './Dialog';
import { Field } from './Field';
import { Modal } from './Modal';
import { useToast } from './Toast';

export interface AccountMenuProps {
  username: string;
  statusTone?: 'ok' | 'warn';
  onChangeUsername: (newUsername: string) => Promise<void>;
  onChangePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  onLogout?: () => Promise<void> | void;
  logoutMessage?: string;
}

export function AccountMenu({
  username,
  statusTone = 'ok',
  onChangeUsername,
  onChangePassword,
  onLogout,
  logoutMessage,
}: AccountMenuProps) {
  const { toast } = useToast();
  const { confirm } = useDialog();
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeModal, setActiveModal] = useState<'none' | 'username' | 'password'>('none');

  // Username form
  const [nextName, setNextName] = useState('');
  const [nameErr, setNameErr] = useState('');
  const [savingName, setSavingName] = useState(false);

  // Password form
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [pwErr, setPwErr] = useState('');
  const [savingPw, setSavingPw] = useState(false);

  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ right: number; top: number }>({ right: 12, top: 52 });

  const updatePos = useCallback(() => {
    const btn = btnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    const right = Math.max(8, Math.round(vw - rect.right));
    const top = Math.min(vh - 156, Math.round(rect.bottom + 4));
    setPos({ right, top });
  }, []);

  useLayoutEffect(() => {
    if (!menuOpen) return;
    updatePos();
    const raf = requestAnimationFrame(updatePos);
    return () => cancelAnimationFrame(raf);
  }, [menuOpen, updatePos]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onScroll = () => setMenuOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMenuOpen(false);
      }
    };
    const lastWidth = window.innerWidth;
    const onResize = () => {
      if (window.innerWidth !== lastWidth) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('scroll', onScroll, { capture: true });
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [menuOpen]);

  const openUsernameModal = () => {
    setMenuOpen(false);
    setNextName(username);
    setNameErr('');
    setActiveModal('username');
  };

  const openPasswordModal = () => {
    setMenuOpen(false);
    setCurPw('');
    setNewPw('');
    setPwErr('');
    setActiveModal('password');
  };

  const handleLogoutClick = async () => {
    if (!onLogout) return;
    setMenuOpen(false);
    const ok = await confirm({
      title: '退出当前账号',
      message: logoutMessage || '退出后需重新输入账号密码才能继续使用，确认退出？',
      confirmLabel: '确认退出',
      danger: true,
    });
    if (!ok) return;
    try {
      await onLogout();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    }
  };

  const submitUsername = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = nextName.trim();
    if (!trimmed) {
      setNameErr('账号名不能为空。');
      return;
    }
    if (/\s/.test(trimmed)) {
      setNameErr('账号名不能包含空格。');
      return;
    }
    if (trimmed.length > 48) {
      setNameErr('账号名不能超过 48 个字符。');
      return;
    }
    if (trimmed === username) {
      setActiveModal('none');
      return;
    }
    setSavingName(true);
    setNameErr('');
    try {
      await onChangeUsername(trimmed);
      setActiveModal('none');
      toast('账号名称已更新');
    } catch (err) {
      setNameErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingName(false);
    }
  };

  const submitPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!curPw) {
      setPwErr('请输入当前密码。');
      return;
    }
    if (newPw.length < 6) {
      setPwErr('新密码长度至少为 6 位。');
      return;
    }
    setSavingPw(true);
    setPwErr('');
    try {
      await onChangePassword(curPw, newPw);
      setCurPw('');
      setNewPw('');
      setActiveModal('none');
      toast('密码已修改并刷新登录凭证');
    } catch (err) {
      setPwErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPw(false);
    }
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-fp-keep="1"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title={`当前账号：${username}，点击管理账号、密码或退出登录`}
        onClick={() => setMenuOpen(prev => !prev)}
        className={`ef-pressable inline-flex items-center gap-1.5 h-[30px] px-2 sm:px-2.5 ef-mono text-[11px] font-bold border max-w-[118px] sm:max-w-[152px] cursor-pointer transition-colors ${
          menuOpen
            ? 'border-[var(--accent-ui)] bg-[var(--surface)] text-[var(--text)]'
            : 'border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] hover:border-[var(--accent-ui)]'
        }`}
      >
        <span
          className={`w-[7px] h-[7px] shrink-0 ${
            statusTone === 'warn' ? 'bg-[var(--warn)]' : 'bg-[var(--ok)]'
          }`}
        />
        <span className="truncate">{username}</span>
        <span
          className={`text-[10px] shrink-0 text-[var(--text-2)] transition-transform duration-150 ${
            menuOpen ? 'rotate-180 text-[var(--accent-ui)]' : ''
          }`}
        >
          ▾
        </span>
      </button>

      {menuOpen &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            data-fp-keep="1"
            style={{ right: pos.right, top: pos.top }}
            className="ef-anim-pop fixed z-[320] min-w-[168px] bg-[var(--surface)] border border-[var(--accent-ui)] shadow-[0_12px_32px_rgba(0,0,0,0.5)] flex flex-col"
          >
            <div className="px-3 py-1.5 bg-[var(--surface-2)] border-b border-[var(--border)] ef-mono text-[10px] font-bold tracking-[0.08em] text-[var(--text-3)] truncate">
              ACCOUNT // {username}
            </div>
            <button
              type="button"
              role="menuitem"
              onClick={openUsernameModal}
              className="ef-pressable w-full text-left px-3 py-2 text-[12.5px] font-bold text-[var(--text)] bg-transparent border-0 border-b border-[var(--border)] cursor-pointer hover:bg-[var(--surface-2)] hover:text-[var(--accent-ui)] transition-colors"
            >
              修改账号
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={openPasswordModal}
              className={`ef-pressable w-full text-left px-3 py-2 text-[12.5px] font-bold text-[var(--text)] bg-transparent border-0 ${
                onLogout ? 'border-b border-[var(--border)]' : ''
              } cursor-pointer hover:bg-[var(--surface-2)] hover:text-[var(--accent-ui)] transition-colors`}
            >
              修改密码
            </button>
            {onLogout && (
              <button
                type="button"
                role="menuitem"
                onClick={() => void handleLogoutClick()}
                className="ef-pressable w-full text-left px-3 py-2 text-[12.5px] font-bold text-[var(--danger)] bg-transparent border-0 cursor-pointer hover:bg-[var(--danger-bg)] transition-colors"
              >
                退出账号
              </button>
            )}
          </div>,
          document.body,
        )}

      <Modal
        open={activeModal === 'username'}
        onClose={() => !savingName && setActiveModal('none')}
        title="ACCOUNT // 修改账号"
        size="sm"
        dismissOnBackdrop={false}
        footer={
          <>
            <div className="flex-1" />
            <Button variant="outline" disabled={savingName} onClick={() => setActiveModal('none')}>
              取消
            </Button>
            <Button variant="accent" disabled={savingName} type="submit" form="ef-change-username-form">
              {savingName ? '保存中...' : 'APPLY // 保存'}
            </Button>
          </>
        }
      >
        <form id="ef-change-username-form" onSubmit={submitUsername} className="flex flex-col gap-3">
          <Field
            label="新账号名"
            value={nextName}
            onChange={e => {
              setNextName(e.target.value);
              if (nameErr) setNameErr('');
            }}
            hint="不含空格的登录用户名，修改后立即生效。"
            autoFocus
            required
          />
          {nameErr && <div className="text-[12px] font-bold text-[var(--danger)]">{nameErr}</div>}
        </form>
      </Modal>

      <Modal
        open={activeModal === 'password'}
        onClose={() => !savingPw && setActiveModal('none')}
        title="SECURITY // 修改密码"
        size="sm"
        dismissOnBackdrop={false}
        footer={
          <>
            <div className="flex-1" />
            <Button variant="outline" disabled={savingPw} onClick={() => setActiveModal('none')}>
              取消
            </Button>
            <Button variant="accent" disabled={savingPw} type="submit" form="ef-change-password-form">
              {savingPw ? '保存中...' : 'APPLY // 保存'}
            </Button>
          </>
        }
      >
        <form id="ef-change-password-form" onSubmit={submitPassword} className="flex flex-col gap-3">
          <Field
            label="当前密码"
            passwordToggle
            value={curPw}
            onChange={e => {
              setCurPw(e.target.value);
              if (pwErr) setPwErr('');
            }}
            autoFocus
            required
          />
          <Field
            label="新登录密码"
            passwordToggle
            minLength={6}
            value={newPw}
            onChange={e => {
              setNewPw(e.target.value);
              if (pwErr) setPwErr('');
            }}
            hint="密码长度不少于 6 位，保存后将刷新当前凭证并注销其余设备会话。"
            required
          />
          {pwErr && <div className="text-[12px] font-bold text-[var(--danger)]">{pwErr}</div>}
        </form>
      </Modal>
    </>
  );
}
