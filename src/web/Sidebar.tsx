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
        <div className={'tree-item' + (path === active ? ' active' : '')}>
          <button style={{ paddingLeft: Math.min(depth, 5) * 17 + (directory ? 7 : 27) }} title={path}
            aria-current={path === active ? 'page' : undefined} aria-expanded={directory ? expanded : undefined}
            onClick={() => {
              if (!directory) return open(path)
              const next = new Set(collapsed)
              if (expanded) next.add(path)
              else next.delete(path)
              setCollapsed(next)
            }}>
            {directory ? <>{expanded ? <ChevronDown /> : <ChevronRight />}<Folder /></> : <FileText />}
            <span className="truncate">{basename(path)}</span>
          </button>
          {writable && <IconButton title={t.actions(path)} onClick={() => modal({ type: 'entry', entry })}><Ellipsis /></IconButton>}
        </div>
        {directory && expanded && render(path + '/', depth + 1)}
      </div>
    })
  }
  return <nav className="sidebar" aria-label={t.navigation}>
    <header><Brand /><IconButton className="mobile" title={t.closeNav} onClick={hide}><X /></IconButton></header>
    <button className="nav-action" onClick={() => modal('spaces')}><UserRound />
      <strong className="truncate fill">{space.name}</strong><ChevronDown /></button>
    <button className="nav-action search" onClick={() => modal('search')}>
      <Search /><span className="fill">{t.search}</span><kbd>{/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'} K</kbd>
    </button>
    <button className="nav-action" onClick={() => modal('history')}><Clock3 />{t.history}</button>
    <div className="tree-heading">
      <span className="fill">{t.files}</span>
      {writable && <>
        <IconButton title={t.newFile} onClick={() => modal({ type: 'file', folder: '' })}><FilePlus2 /></IconButton>
        <IconButton title={t.newFolder} onClick={() => modal({ type: 'dir', folder: '' })}><FolderPlus /></IconButton>
      </>}
    </div>
    <div className="tree">
      {!files ? <Loading /> : files.length ? render('', 0) : <p className="hint">{t.noFiles}</p>}
    </div>
    <LanguageSwitch />
    <button className="account" onClick={() => modal('settings')} title={t.settings}>
      <span className="avatar">{user.email[0].toUpperCase()}</span>
      <span className="fill truncate">{user.email}<small>{t[space.role]}</small></span><Settings />
    </button>
  </nav>
})
