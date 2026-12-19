// Stub the SDK boundary only. Assistant renders the messages and follows scroll.
import { useEffect, useState } from 'react'

export function useAgent({ onOpen }) {
  useEffect(onOpen, [])
  return {}
}

export function useAgentChat() {
  const [text, setText] = useState(window.reply)
  window.setReply = setText
  return { messages: [
    { id:'q', role:'user', parts:[{type:'text', text:'Review this draft.'}] },
    { id:'a', role:'assistant', parts:[{type:'text', text}] },
  ] }
}
