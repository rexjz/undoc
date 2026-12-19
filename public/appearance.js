// Synchronous, same-origin bootstrap before the stylesheet and React load.
{
  const root = document.documentElement
  let saved
  try { saved = JSON.parse(localStorage.getItem('undoc:appearance')) } catch { /* use defaults */ }
  root.dataset.theme = saved?.theme === 'fjord' ? 'fjord' : 'ember'
  const mode = ['dark', 'system'].includes(saved?.mode) ? saved.mode : 'light'
  root.dataset.preference = mode
  root.dataset.mode = mode === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : mode
}
