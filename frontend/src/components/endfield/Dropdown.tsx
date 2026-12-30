import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface DropdownOption {
  value: string;
  label: string;
  sub?: string;
}

interface DropdownProps {
  options: DropdownOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  size?: 'md' | 'sm';
  className?: string;
  alignCenter?: boolean;
  active?: boolean;
}

export function Dropdown({
  options,
  value,
  onChange,
  placeholder = '请选择',
  size = 'md',
  className = '',
  alignCenter = false,
  active = false,
}: DropdownProps) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; minWidth: number; maxHeight: number }>({
    left: 0,
    top: 0,
    minWidth: 168,
    maxHeight: 240,
  });

  const selected = options.find(o => o.value === value) || options[0];

  const updatePos = useCallback(() => {
    const btn = btnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    const minWidth = Math.min(Math.max(rect.width, 168), vw - 20);
    const estW = Math.min(menuRef.current?.offsetWidth || minWidth, vw - 20);
    const estH = Math.min(menuRef.current?.offsetHeight || 240, 240);
    const left = Math.max(10, Math.min(rect.left, vw - estW - 10));
    const spaceBelow = vh - rect.bottom - 10;
    const openUp = spaceBelow < Math.min(estH, 180) && rect.top > spaceBelow;
    const maxHeight = Math.max(120, Math.min(240, openUp ? rect.top - 18 : spaceBelow));
    const top = openUp
      ? Math.max(10, rect.top - Math.min(estH, maxHeight) - 4)
      : Math.min(vh - 60, rect.bottom + 4);
    setPos({ left: Math.round(left), top: Math.round(top), minWidth: Math.round(minWidth), maxHeight: Math.round(maxHeight) });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePos();
    const raf = requestAnimationFrame(() => {
      updatePos();
      const menu = menuRef.current;
      const activeEl = menu?.querySelector<HTMLElement>('[data-active="true"]');
      if (menu && activeEl) {
        menu.scrollTop = Math.max(0, activeEl.offsetTop - (menu.clientHeight - activeEl.offsetHeight) / 2);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [open, updatePos]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onScroll = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target && menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const lastWidth = window.innerWidth;
    const onResize = () => {
      // Mobile address-bar show/hide fires height-only resize; only close on real width change
      if (window.innerWidth !== lastWidth) setOpen(false);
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
  }, [open]);

  const btnPad = size === 'sm' ? 'h-[32px] px-2.5 text-[12px]' : 'h-[36px] px-3 text-[13px]';
  const btnTone = active
    ? 'ef-active-accent bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)] hover:bg-[var(--accent-ui-hover)] hover:border-[var(--accent-ui-hover)]'
    : open
      ? 'border-[var(--accent-ui)] bg-[var(--surface)] text-[var(--text)]'
      : `${size === 'sm' ? 'bg-[var(--surface)]' : 'bg-[var(--surface-2)]'} border-[var(--border-strong)] text-[var(--text)] hover:border-[var(--accent-ui)] hover:bg-[var(--surface)]`;

  return (
    <div className={`relative inline-block min-w-0 ${size === 'sm' ? 'w-auto' : 'w-full'} ${className}`}>
      <button
        ref={btnRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={e => {
          e.stopPropagation();
          setOpen(prev => !prev);
        }}
        className={`ef-pressable w-full flex items-center justify-between gap-2 border font-bold text-left cursor-pointer transition-colors min-w-0 ${btnPad} ${btnTone}`}
      >
        <span className="flex-1 min-w-0 truncate">{selected?.label ?? placeholder}</span>
        <span
          className={`ef-mono text-[11px] shrink-0 transition-transform duration-150 ${
            active
              ? `${open ? 'rotate-180 ' : ''}text-[var(--accent-ui-ink)]`
              : open
                ? 'rotate-180 text-[var(--accent-ui)]'
                : 'text-[var(--text-2)]'
          }`}
        >
          ▾
        </span>
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{
              left: pos.left,
              top: pos.top,
              minWidth: pos.minWidth,
              maxHeight: pos.maxHeight,
              maxWidth: 'min(320px, calc(100vw - 20px))',
            }}
            className="ef-anim-pop fixed z-[320] overflow-y-auto overscroll-contain bg-[var(--surface)] border border-[var(--accent-ui)] shadow-[0_12px_32px_rgba(0,0,0,0.5)] flex flex-col"
          >
            {options.map(opt => {
              const isActive = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  data-active={isActive ? 'true' : undefined}
                  onClick={e => {
                    e.stopPropagation();
                    setOpen(false);
                    if (opt.value !== value) onChange(opt.value);
                  }}
                  className={`ef-pressable w-full border-0 border-b border-[var(--border)] last:border-b-0 px-3 py-2 text-[12.5px] cursor-pointer shrink-0 transition-colors ${
                    alignCenter ? 'text-center ef-mono' : 'text-left'
                  } ${
                    isActive
                      ? 'ef-active-accent bg-[var(--accent-ui)] text-[var(--accent-ui-ink)] font-extrabold'
                      : 'bg-transparent text-[var(--text)] font-semibold hover:bg-[var(--surface-2)]'
                  }`}
                >
                  <div className="truncate">{opt.label}</div>
                  {opt.sub && (
                    <div className="ef-mono text-[11px] opacity-75 truncate mt-0.5">{opt.sub}</div>
                  )}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </div>
  );
}
