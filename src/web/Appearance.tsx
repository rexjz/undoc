import { Check, Monitor, Moon, Sun } from 'lucide-react'
import { updateAppearance, useAppearance } from './appearanceStore'
import { segment, segments } from './classes'
import { useI18n } from './i18n'

const modes = { light: Sun, dark: Moon, system: Monitor }
const swatches = { ember: 'bg-ember-swatch', fjord: 'bg-fjord-swatch' }
const choice = segment + ' size-8 compact:size-11'

export function Appearance() {
  const { t } = useI18n()
  const current = useAppearance()
  return <div role="group" aria-label={t.appearance} className="flex flex-wrap items-center justify-between gap-2">
    <div className={segments} role="group" aria-label={t.palette}>
      {(['ember', 'fjord'] as const).map(theme =>
        <button key={theme} type="button" className={choice} title={t[theme]} aria-label={t[theme]}
          aria-pressed={current.theme === theme} onClick={() => updateAppearance({ theme })}>
          <span className={'grid size-[17px] place-items-center rounded-full ' + swatches[theme]}>
            {current.theme === theme && <Check className="size-[13px] stroke-[2.5] text-on-action" />}
          </span>
        </button>)}
    </div>
    <div className={segments} role="group" aria-label={t.mode}>
      {(['light', 'dark', 'system'] as const).map(mode => {
        const Icon = modes[mode]
        return <button key={mode} type="button" className={choice} title={t[mode]} aria-label={t[mode]}
          aria-pressed={current.mode === mode} onClick={() => updateAppearance({ mode })}><Icon /></button>
      })}
    </div>
  </div>
}
