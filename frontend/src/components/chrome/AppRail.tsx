import { memo } from 'react';
import { LayoutGrid, Copy, Wand2 } from 'lucide-react';
import { cn } from '../../lib/cn';

type Tab = 'gallery' | 'duplicates' | 'creative';

/* Left icon rail — the app's sections, Lightroom-style. These were a
 * segmented control in the header, competing with the folder, cloud and
 * grade controls for the same row. A rail keeps them one click away and
 * leaves the top bar to what acts on the photos. */
export const AppRail = memo(function AppRail({ mainTab, setMainTab, dupCount, madeCount }: {
  mainTab: Tab;
  setMainTab: (t: Tab) => void;
  dupCount: number;
  madeCount: number;
}) {
  const items: { id: Tab; label: string; icon: React.ReactNode; count?: number }[] = [
    { id: 'gallery',    label: 'Photos',        icon: <LayoutGrid size={18} strokeWidth={1.6}/> },
    { id: 'duplicates', label: 'Similar shots', icon: <Copy size={18} strokeWidth={1.6}/>, count: dupCount },
    { id: 'creative',   label: 'Creative',      icon: <Wand2 size={18} strokeWidth={1.6}/>, count: madeCount },
  ];
  return (
    <nav aria-label="Sections" className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-line bg-surface py-2">
      {items.map(it => {
        const active = mainTab === it.id;
        return (
          <button key={it.id} onClick={() => setMainTab(it.id)}
            aria-label={it.count ? `${it.label} (${it.count})` : it.label}
            aria-current={active ? 'page' : undefined}
            title={it.label}
            className={cn(
              'relative flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border-0',
              'transition-colors duration-fast ease',
              active ? 'bg-raised-hover text-ink' : 'bg-transparent text-ink-3 hover:bg-raised hover:text-ink-2',
            )}>
            {it.icon}
            {!!it.count && (
              <span aria-hidden className="t-num absolute right-0 top-0 rounded-full bg-raised px-1 text-[10px] leading-4 text-ink-2">
                {it.count > 99 ? '99+' : it.count}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
});
