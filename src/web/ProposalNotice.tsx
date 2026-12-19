import { field } from './classes'
import { useI18n } from './i18n'
import { lazy, Suspense, useState } from 'react'
import { docs, request } from './api'
import { Loading } from './ui'

const Review = lazy(() => import('./Review'))

export function ProposalNotice({ id, proposals, refresh }: {
  id: string; proposals: { runId: string; path: string }[]; refresh: () => Promise<void>
}) {
  const { t } = useI18n()
  const [review, show] = useState('')
  const active = proposals.find(item => item.runId === review)
  return <div className="bg-wash px-4 py-2 text-accent">
    <label className="flex flex-wrap items-center gap-2">{t.external} ({proposals.length}) <select className={field + ' max-w-full'} value="" onChange={event => show(event.target.value)}>
      <option disabled value="">{t.selectDraft}</option>
      {proposals.map(({ runId, path }) => <option key={runId} value={runId}>{path}</option>)}
    </select></label>
    {active && <Suspense fallback={<Loading />}>
      <Review key={active.runId} id={id} runId={active.runId} summary={'MCP · ' + active.path} connected
        close={() => show('')} decide={async approved => {
          await request(docs(id) + 'proposal', 'POST', { runId: active.runId, approved })
          show('')
          await refresh()
        }} />
    </Suspense>}
  </div>
}
