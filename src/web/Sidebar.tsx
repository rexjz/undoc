import { memo, useEffect, useMemo, useState } from 'react'
import {
  ChevronDown, ChevronRight, Clock3, Ellipsis, FilePlus2, FileText, Folder, FolderPlus,
  Search, Settings, UserRound, X,
} from 'lucide-react'
import { basename, dirname, roleNames, type Entry, type Space, type User } from './api'
import { Brand, IconButton, Loading } from './ui'

export type Panel = 'spaces' | 'create' | 'settings' | 'members' | 'destroy' | 'search' | 'history' |
  'copy' | 'discard' | { type: 'file' | 'dir'; folder: string } | { type: 'entry'; entry: Entry }

type Props = {
  files?: Entry[]; active?: string; user: User; space: Space
  modal: (panel: Panel) => void; open: (path: string) => void; hide: () => void
}

export const Sidebar = memo(function Sidebar({ files, active, user, space, modal, open, hide }: Props) {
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
    const collator = new Intl.Collator('zh-CN', { numeric: true })
    for (const group of result.values()) group.sort((a, b) => a.type === b.type ? collator.compare(a.path, b.path) : a.type === 'dir' ? -1 : 1)
    return result
  }, [files])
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
          {writable && <IconButton title={path + ' 的操作'} onClick={() => modal({ type: 'entry', entry })}><Ellipsis /></IconButton>}
        </div>
        {directory && expanded && render(path + '/', depth + 1)}
      </div>
    })
  }
  return <nav className="sidebar" aria-label="文件导航">
    <header><Brand /><IconButton className="mobile" title="关闭导航" onClick={hide}><X /></IconButton></header>
    <button className="nav-action" onClick={() => modal('spaces')}><UserRound />
      <strong className="truncate fill">{space.name}</strong><ChevronDown /></button>
    <button className="nav-action search" onClick={() => modal('search')}>
      <Search /><span className="fill">搜索文件</span><kbd>{/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'} K</kbd>
    </button>
    <button className="nav-action" onClick={() => modal('history')}><Clock3 />版本历史</button>
    <div className="tree-heading">
      <span className="fill">文件目录</span>
      {writable && <>
        <IconButton title="新建文档" onClick={() => modal({ type: 'file', folder: '' })}><FilePlus2 /></IconButton>
        <IconButton title="新建文件夹" onClick={() => modal({ type: 'dir', folder: '' })}><FolderPlus /></IconButton>
      </>}
    </div>
    <div className="tree">
      {!files ? <Loading /> : files.length ? render('', 0) : <p className="hint">还没有文件</p>}
    </div>
    <button className="account" onClick={() => modal('settings')} title="空间与账号设置">
      <span className="avatar">{user.email[0].toUpperCase()}</span>
      <span className="fill truncate">{user.email}<small>{roleNames[space.role]}</small></span><Settings />
    </button>
  </nav>
})
