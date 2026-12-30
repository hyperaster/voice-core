import type { ReactNode } from 'react';
import type { ThemeMode, ThemePref } from '../../hooks/useTheme';

export interface NavItem {
  id: string;
  idx: string;
  cn: string;
  mobileCn?: string;
  en: string;
  crumb: string;
}

interface AppShellProps {
  brandTitle: string;
  brandVersion: string;
  brandSub: string;
  brandIconLight?: string;
  brandIconDark?: string;
  navItems: NavItem[];
  activeTab: string;
  onSelectTab: (id: string) => void;
  theme: ThemeMode;
  themePref?: ThemePref;
  onToggleTheme: () => void;
  topbarRight?: ReactNode;
  sysMeta: { label: string; value: string }[];
  compactMain?: boolean;
  children: ReactNode;
}

export function AppShell({
  brandTitle,
  brandVersion,
  brandSub,
  brandIconLight = '/icons/icon-light-256.png',
  brandIconDark = '/icons/icon-dark-256.png',
  navItems,
  activeTab,
  onSelectTab,
  theme,
  themePref,
  onToggleTheme,
  topbarRight,
  sysMeta,
  compactMain = false,
  children,
}: AppShellProps) {
  const activeNav = navItems.find(n => n.id === activeTab) || navItems[0];
  const effectivePref: ThemePref = themePref ?? theme;
  const isManualTheme = effectivePref === 'dark' || effectivePref === 'light';
  const themeLabel = effectivePref === 'system' ? 'AUTO' : effectivePref.toUpperCase();
  const themeTooltip =
    effectivePref === 'system'
      ? `外观：跟随系统（当前为${theme === 'light' ? '浅色' : '深色'}），点击切换模式`
      : `外观：手动${effectivePref === 'light' ? '浅色' : '深色'}，点击切换模式`;
  const iconSrc = theme === 'light' ? brandIconLight : brandIconDark;

  return (
    <>
      <div className="ef-bg-grid" aria-hidden="true" />
      <div className="relative z-[1] flex flex-col w-full max-w-full min-h-screen overflow-x-clip">
        {/* Top Tactical Telemetry Bar */}
        <header className="sticky top-0 z-40 h-[50px] md:h-[56px] w-full bg-[color-mix(in_srgb,var(--surface)_94%,transparent)] backdrop-blur-md border-b border-[var(--border)] flex items-center justify-between px-3 md:px-[22px] gap-2 md:gap-4">
          <button
            type="button"
            onClick={() => onSelectTab(navItems[0]?.id || activeTab)}
            title={`返回 ${brandTitle} 首页`}
            className="ef-brand ef-pressable group flex items-center gap-2.5 md:gap-3 min-w-0 bg-transparent border-0 p-0 text-left cursor-pointer text-[var(--text)]"
          >
            <img
              src={iconSrc}
              alt={brandTitle}
              width={36}
              height={36}
              className="w-[32px] h-[32px] md:w-[36px] md:h-[36px] shrink-0 object-cover border border-[var(--border-strong)] group-hover:border-[var(--accent-ui)] transition-colors"
            />
            <div className="min-w-0">
              <div className="font-extrabold text-[14px] md:text-[15px] tracking-[0.06em] flex items-center gap-2 whitespace-nowrap">
                <span>{brandTitle}</span>
                <span className="hidden sm:inline-block ef-mono text-[10.5px] px-1.5 py-[1px] bg-[var(--surface-3)] text-[var(--text-2)] border border-[var(--border)] font-bold uppercase">
                  {brandVersion}
                </span>
              </div>
              <div className="hidden md:block ef-mono text-[10px] tracking-[0.08em] text-[var(--text-3)] truncate">
                {brandSub}
              </div>
            </div>
          </button>

          <div className="hidden lg:flex items-center gap-2.5 text-[12.5px] min-w-0">
            <span className="ef-mono px-2 py-0.5 bg-[var(--surface-2)] border border-[var(--border)] text-[var(--text-3)] text-[10.5px] font-bold tracking-[0.06em] shrink-0">
              ACTIVE SECTOR
            </span>
            <span className="text-[var(--text)] font-bold tracking-[0.02em] truncate">
              {activeNav?.crumb}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {topbarRight}
            <button
              type="button"
              onClick={onToggleTheme}
              title={themeTooltip}
              className={`ef-icon-btn ef-pressable h-[30px] px-2.5 sm:px-3 border ef-mono text-[11px] font-bold tracking-[0.08em] cursor-pointer ${
                isManualTheme
                  ? 'ef-active-accent bg-[var(--accent-ui)] border-[var(--accent-ui)] text-[var(--accent-ui-ink)] hover:bg-[var(--accent-ui-hover)] hover:border-[var(--accent-ui-hover)]'
                  : 'border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] hover:border-[var(--accent-ui)] hover:text-[var(--accent-ui)]'
              }`}
            >
              {themeLabel}
            </button>
          </div>
        </header>

        <div className="flex flex-1 w-full max-w-full min-w-0">
          {/* Desktop Left Rail (Top-Aligned) */}
          <aside className="hidden md:flex w-[224px] shrink-0 bg-[var(--surface)] border-r border-[var(--border)] flex-col justify-between px-3 pt-[18px] pb-4 sticky top-[56px] h-[calc(100vh-56px)]">
            <div>
              <div className="ef-mono text-[10px] font-bold tracking-[0.12em] text-[var(--text-3)] px-2.5 pb-2.5">
                NAVIGATION // INDEX
              </div>
              <nav className="flex flex-col gap-1.5" aria-label="主导航">
                {navItems.map(item => {
                  const active = item.id === activeTab;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelectTab(item.id)}
                      className={`ef-pressable relative flex items-center gap-3 px-3 py-2.5 border text-left cursor-pointer ${
                        active
                          ? 'ef-nav-active ef-chamfer-nav bg-[var(--accent-ui)] border-transparent text-[var(--accent-ui-ink)]'
                          : 'bg-transparent border-transparent text-[var(--text-2)] hover:bg-[var(--surface-2)] hover:border-[var(--border)] hover:text-[var(--text)]'
                      }`}
                    >
                      <span className="ef-nav-idx ef-mono text-[12px] font-extrabold opacity-78">
                        {item.idx}
                      </span>
                      <span className="flex flex-col leading-tight min-w-0">
                        <span className="text-[14px] font-bold">{item.cn}</span>
                        <span className="ef-mono text-[9.5px] tracking-[0.1em] opacity-68 mt-0.5">
                          {item.en}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </nav>
            </div>

            <div className="pt-3.5 border-t border-[var(--border)]">
              <div className="ef-hazard mb-3" aria-hidden="true" />
              <div className="flex flex-col gap-1 ef-mono text-[10.5px]">
                {sysMeta.map(row => (
                  <div key={row.label} className="flex justify-between gap-2 text-[var(--text-3)]">
                    <span className="shrink-0">{row.label}</span>
                    <b className="text-[var(--text-2)] font-bold whitespace-nowrap">{row.value}</b>
                  </div>
                ))}
              </div>
            </div>
          </aside>

          {/* Main Stage */}
          <main
            className={`flex-1 min-w-0 w-full max-w-full px-3 pt-3.5 pb-[calc(86px+env(safe-area-inset-bottom))] md:px-[clamp(18px,2.6vw,38px)] ${
              compactMain
                ? 'md:pt-4 md:pb-4 lg:h-[calc(100vh-56px)] lg:overflow-hidden lg:flex lg:flex-col'
                : 'md:pt-6 md:pb-16'
            }`}
          >
            {children}
          </main>
        </div>

        {/* Mobile Bottom Tactical Navigation */}
        <nav
          aria-label="移动端导航"
          style={{
            gridTemplateColumns: `repeat(${navItems.length}, minmax(0, 1fr))`,
            paddingBottom: 'env(safe-area-inset-bottom)',
          }}
          className="md:hidden fixed left-0 right-0 bottom-0 z-[60] grid bg-[var(--surface)] border-t border-[var(--border-strong)]"
        >
          {navItems.map(item => {
            const active = item.id === activeTab;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`ef-pressable flex flex-col items-center justify-center gap-0.5 h-[54px] border-0 cursor-pointer text-[12px] font-bold ${
                  active
                    ? 'ef-active-accent bg-[var(--accent-ui)] text-[var(--accent-ui-ink)]'
                    : 'bg-transparent text-[var(--text-2)]'
                }`}
              >
                <span className="ef-mono text-[10px] opacity-72">{item.idx}</span>
                <span>{item.mobileCn || item.cn}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </>
  );
}
