"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001"
type Message = { role: "assistant" | "user"; text: string }

export default function AgentChat({ projectId, environmentId, flagId, onClose }: { projectId:string; environmentId:string; flagId?:string; onClose:()=>void }) {
  const [sessionId,setSessionId]=useState("")
  const [messages,setMessages]=useState<Message[]>([])
  const [input,setInput]=useState("")
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState("")
  const [canConfirm,setCanConfirm]=useState(false)

  async function send(message?:string,confirm=false){
    setBusy(true);setError("");
    try{
      let id=sessionId
      if(!id){const created=await fetch(`${API}/api/agent/session`,{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify({projectId,environmentId,flagId})});const data=await created.json();if(!created.ok)throw new Error(data.message||"Could not start agent");id=data.sessionId;setSessionId(id)}
      if(message)setMessages(v=>[...v,{role:"user",text:message}])
      const response=await fetch(`${API}/api/agent/chat`,{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify({sessionId:id,message,confirm})});const data=await response.json();if(!response.ok)throw new Error(data.message||"Agent request failed");
      setMessages(v=>[...v,{role:"assistant",text:data.message||""}]);setCanConfirm(Boolean(data.needsConfirmation));setInput("")
    }catch(e){setError(e instanceof Error?e.message:"Agent request failed")}finally{setBusy(false)}
  }
  return <section className="rounded-xl border border-border bg-card p-4 space-y-3">
    <header className="flex justify-between"><div><h2 className="font-semibold">FlipFlag Agent</h2><p className="text-xs text-muted-foreground">Describe the flag or targeting you need. Nothing changes before confirmation.</p></div><button onClick={onClose} className="text-sm text-muted-foreground">Close</button></header>
    <div className="max-h-80 min-h-24 overflow-y-auto space-y-2">{messages.map((m,i)=><div key={i} className={`rounded-lg p-3 text-sm ${m.role==="user"?"ml-8 bg-primary/10":"mr-8 bg-muted"}`}><span className="font-medium">{m.role==="user"?"You":"Agent"}: </span>{m.text}</div>)}</div>
    {error&&<p className="text-sm text-destructive">{error}</p>}
    {canConfirm&&<Button disabled={busy} onClick={()=>{setCanConfirm(false);void send(undefined,true)}}>Confirm plan and apply</Button>}
    <form className="flex gap-2" onSubmit={e=>{e.preventDefault();if(input.trim())void send(input.trim())}}><input value={input} onChange={e=>setInput(e.target.value)} placeholder="e.g. Create a flag for beta users…" className="min-w-0 flex-1 rounded-lg border border-input bg-background px-3 py-2 text-sm"/><Button disabled={busy||!input.trim()}>{busy?"Working…":"Send"}</Button></form>
  </section>
}
