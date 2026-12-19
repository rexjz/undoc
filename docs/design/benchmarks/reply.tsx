// Isolate the mounted text part and the real follow-to-bottom effect from the chat SDK.
import { useEffect, useRef, useState } from 'react'
import { Markdown } from './Markdown'

export default function Assistant({ open }) {
  const [text, setText] = useState(window.reply)
  const list = useRef<HTMLDivElement>(null)
  window.setReply = setText
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight
  }, [text])
  return <>
    <header className="topbar"><h2>Assistant</h2></header>
    <div className="messages" ref={list}>
      <div className="question">Review this draft.</div>
      <div className="response"><Markdown content={text} open={open} /></div>
    </div>
  </>
}
