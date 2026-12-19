import { Appearance } from './Appearance'
import { hint } from './classes'
import { useI18n, LanguageSwitch } from './i18n'
import { memo, useEffect, useMemo, useState } from 'react'
import {
  ChevronDown, ChevronRight, Clock3, Ellipsis, FilePlus2, FileText, Folder, FolderPlus,
  Search, Settings, UserRound, X,
} from 'lucide-react'
import { basename, dirname, type Entry, type Space, type User } from './api'
import { Brand, IconButton, Loading } from './ui'

export type Panel = 'spaces' | 'create' | 'settings' | 'members' | 'destroy' | 'search' | 'history' |
  'copy' | 'discard' | { type: 'file' | 'dir'; folder: string } | { type: 'entry'; entry: Entry }

type Props = {
  files?: Entry[]; active?: string; user: User; space: Space
  modal: (panel: Panel) => void; open: (path: string) => void; hide: () => void
}

const navItem = 'flex min-h-9 items-center justify-start gap-2.5 px-2.5 text-left text-secondary hover:bg-hover compact:min-h-11'

export const Sidebar = memo(function Sidebar({ files, active, user, space, modal, open, hide }: Props) {
  const { t, locale } = useI18n()
  const writable = space.role !== 'viewer'
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  useEffect(() => {
    if (active) setCollapsed(previous => new Set([...previous].filter(path => !active.startsWith(path + '/'))))
  }, [active])
  const children = useMemo(() => {
    const result = new Map<string, Entry[]>()
    for (const file of files ?? []) {
      const key = dirname(file.path)
      if (!result.has(key)) result.set(key, [])
      result.get(key)!.push(file)
    }
    const collator = new Intl.Collator(locale, { numeric: true })
    for (const group of result.values()) group.sort((a, b) => a.type === b.type ? collator.compare(a.path, b.path) : a.type === 'dir' ? -1 : 1)
    return result
  }, [files, locale])
  function render(folder: string, depth: number): React.ReactNode {
    return children.get(folder)?.map(entry => {
      const { path, type } = entry
      const directory = type === 'dir'
      const expanded = !collapsed.has(path)
      return <div key={path}>
        <div className={'group my-px flex items-center rounded-md ' + (path === active
          ? 'bg-wash font-semibold text-accent shadow-[inset_3px_0_var(--brand)]'
          : 'text-secondary hover:bg-hover')}>
          <button className="min-h-[34px] min-w-0 flex-1 justify-start text-left compact:min-h-11" style={{ paddingLeft: Math.min(depth, 5) * 17 + (directory ? 7 : 27) }} title={path}
            aria-current={path === active ? 'page' : undefined} aria-expanded={directory ? expanded : undefined}
            onClick={() => {
              if (!directory) return open(path)
              const next = new Set(collapsed)
              if (expanded) next.add(path)
              else next.delete(path)
              setCollapsed(next)
            }}>
            {directory ? <>{expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}<Folder /></> : <FileText />}
            <span className="truncate">{basename(path)}</span>
          </button>
          {writable && <IconButton className="pointer-fine:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" title={t.actions(path)} onClick={() => modal({ type: 'entry', entry })}><Ellipsis /></IconButton>}
        </div>
        {directory && expanded && render(path + '/', depth + 1)}
      </div>
    })
  }
  return <nav tabIndex={-1} className="flex w-[clamp(224px,17.5vw,300px)] flex-none flex-col overflow-auto border-r border-line bg-surface px-3 compact:fixed compact:inset-y-0 compact:left-0 compact:z-20 compact:w-[min(88vw,324px)]" aria-label={t.navigation}>
    <header className="flex h-14 flex-none items-center justify-between pl-2"><Brand /><IconButton className="hidden compact:inline-flex" title={t.closeNav} onClick={hide}><X /></IconButton></header>
    <button className={navItem} onClick={() => modal('spaces')}><UserRound />
      <strong className="min-w-0 flex-1 truncate font-semibold text-ink">{space.name}</strong><ChevronDown /></button>
    <button className={navItem} onClick={() => modal('search')}>
      <Search /><span className="min-w-0 flex-1">{t.search}</span><kbd className="text-[12px] text-muted">{/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'} K</kbd>
    </button>
    <button className={navItem} onClick={() => modal('history')}><Clock3 />{t.history}</button>
    <div className="mt-4 flex flex-none items-center pl-2.5 text-[12px] font-semibold text-muted compact:mt-2">
      <span className="min-w-0 flex-1">{t.files}</span>
      {writable && <>
        <IconButton title={t.newFile} onClick={() => modal({ type: 'file', folder: '' })}><FilePlus2 /></IconButton>
        <IconButton title={t.newFolder} onClick={() => modal({ type: 'dir', folder: '' })}><FolderPlus /></IconButton>
      </>}
    </div>
    <div className="min-h-24 flex-1 overflow-auto pb-4">
      {!files ? <Loading /> : files.length ? render('', 0) : <p className={hint}>{t.noFiles}</p>}
    </div>
    <div className="flex flex-none flex-col gap-1 border-t border-line pt-2 pb-[max(10px,env(safe-area-inset-bottom))]">
      <Appearance />
      <LanguageSwitch />
      <button className={navItem} onClick={() => modal('settings')} aria-label={t.settings} title={t.settings}>
        <span className="grid size-8 flex-none place-items-center rounded-full bg-subtle font-semibold text-body">{user.email[0].toUpperCase()}</span>
        <span className="min-w-0 flex-1 truncate">{user.email}<small className="block font-normal">{t[space.role]}</small></span><Settings />
      </button>
    </div>
  </nav>
})
