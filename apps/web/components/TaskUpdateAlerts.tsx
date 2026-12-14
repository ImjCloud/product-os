'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { api, json } from '@/lib/api';
import { newTaskUpdates, type TaskUpdate } from '@/lib/task-updates';
import type { WorkTarget } from '@/lib/work-links';
import Icon from './Icon';

type AlertFeed = { since: string; items: TaskUpdate[] };
type Props = {
  organisationId: string; token: string; userId: string; showSettings: boolean;
  onOpen: (target: WorkTarget, type: TaskUpdate['type']) => void; onChanged: () => void;
};

const REFRESH_MS = 12000;
const LIFE_MS = 20000;

export default function TaskUpdateAlerts({ organisationId, token, userId, showSettings, onOpen, onChanged }: Props) {
  const [alerts,setAlerts] = useState<TaskUpdate[]>([]);
  const [sound,setSound] = useState(true);
  const [opening,setOpening] = useState('');
  const [error,setError] = useState('');
  const settingsId = useId();
  const key = 'product-os-task-alerts:' + userId;
  const soundOn = useRef(true), audio = useRef<AudioContext | null>(null);
  const latest = useRef({ onOpen, onChanged });
  latest.current = { onOpen, onChanged };
  const lifespan = useRef<AbortController | null>(null);
  const timers = useRef(new Map<string, number>());
  const cards = useRef(new Map<string, HTMLElement>());

  function chime() {
    if (!soundOn.current || audio.current?.state !== 'running') return;
    const ctx = audio.current, start = ctx.currentTime;
    for(const [frequency, volume, duration] of [[610,0.06,0.28],[1227,0.018,0.12]]){
      const tone=ctx.createOscillator(), gain=ctx.createGain();
      tone.type='sine'; tone.frequency.value=frequency;
      gain.gain.setValueAtTime(0.001,start);gain.gain.linearRampToValueAtTime(volume,start+0.012);
      gain.gain.exponentialRampToValueAtTime(0.001,start+duration);
      tone.connect(gain);gain.connect(ctx.destination);tone.start(start);tone.stop(start+duration+0.01);
    }
  }

  async function warmAudio() {
    if (!soundOn.current || typeof AudioContext === 'undefined' || audio.current?.state === 'running') return;
    try { audio.current ??= new AudioContext(); await audio.current.resume(); } catch { /* visual alerts remain on */ }
  }

  useEffect(() => {
    try { soundOn.current = localStorage.getItem(key) !== 'off'; } catch { soundOn.current = true; }
    setSound(soundOn.current);
    const unlock = () => { void warmAudio(); };
    window.addEventListener('pointerdown',unlock,{capture:true});
    window.addEventListener('keydown',unlock,{capture:true});
    return () => { window.removeEventListener('pointerdown',unlock,true);window.removeEventListener('keydown',unlock,true);
      if (audio.current) { void audio.current.close().catch(()=>{});audio.current=null; } };
  },[key]);

  function dismiss(id: string) {
    const timer=timers.current.get(id);
    if(timer!==undefined)window.clearTimeout(timer);
    timers.current.delete(id);
    setAlerts(current=>current.filter(alert=>alert.id!==id));
  }

  useEffect(() => {
    const controller = new AbortController(); lifespan.current=controller;
    const seen = new Set<string>();
    let since = '', inFlight = false;
    async function check() {
      if (controller.signal.aborted || inFlight || document.visibilityState!=='visible' || !document.hasFocus()) return;
      inFlight=true;
      try {
        const data=await api<AlertFeed>('/notifications/task-updates'+(since?'?since='+encodeURIComponent(since):''),{signal:controller.signal},organisationId,token);
        if(controller.signal.aborted||document.visibilityState!=='visible'||!document.hasFocus())return;
        since ||= data.since;
        const fresh=newTaskUpdates(data.items,seen);
        if(!fresh.length)return;
        setAlerts(current=>[...fresh,...current].slice(0,3));
        for(const alert of fresh)timers.current.set(alert.id,window.setTimeout(()=>{
          timers.current.delete(alert.id);
          if(!cards.current.get(alert.id)?.contains(document.activeElement))dismiss(alert.id);
        },LIFE_MS));
        chime(); latest.current.onChanged();
      } catch { /* a short outage must not interrupt someone's work */ }
      finally { inFlight=false; }
    }
    const wake=()=>{void check();};
    wake();
    const timer=window.setInterval(wake,REFRESH_MS);
    document.addEventListener('visibilitychange',wake);window.addEventListener('focus',wake);
    return ()=>{controller.abort();window.clearInterval(timer);document.removeEventListener('visibilitychange',wake);window.removeEventListener('focus',wake);
      for(const id of timers.current.values())window.clearTimeout(id);timers.current.clear();};
  },[organisationId,token]);

  async function open(alert: TaskUpdate) {
    if(opening)return;
    const signal=lifespan.current?.signal;
    setOpening(alert.id);setError('');
    try{
      const path='/notifications/'+encodeURIComponent(alert.id);
      const result=await api<{available:boolean;target:WorkTarget|null}>(path+'/target',{signal},organisationId,token);
      if(signal?.aborted)return;
      if(!result.available||result.target?.entityType!=='ActionItem')throw new Error('This task update is no longer available.');
      const target=result.target;
      dismiss(alert.id);
      latest.current.onOpen(target,alert.type);
      void api(path+'/read',{...json('PATCH',{}),signal},organisationId,token).then(()=>latest.current.onChanged()).catch(()=>{});
    }catch(e){if(!signal?.aborted)setError(e instanceof Error?e.message:'Could not open this task update.');}
    finally{if(!signal?.aborted)setOpening('');}
  }

  return <>
    {showSettings&&<section className="panel task-alert-settings" aria-labelledby={settingsId}><h3 id={settingsId}>In-app alerts</h3>
      <p className="muted">Show pop-ups for new assignments and tasks awaiting your review while this tab is active.</p>
      <label className="check-row"><input type="checkbox" checked={sound} onChange={e=>{
        const enabled=e.target.checked;setSound(enabled);soundOn.current=enabled;
        try{localStorage.setItem(key,enabled?'on':'off');}catch{/* keep this setting for the session */}
        if(enabled)void warmAudio().then(chime);
      }}/><span>Play a sound on this browser</span></label>
    </section>}
    <aside className="task-alert-stack" aria-label="Task alerts" aria-live="polite" aria-relevant="additions">
      {alerts.map(alert=><article className="task-alert" key={alert.id} ref={node=>{if(node)cards.current.set(alert.id,node);else cards.current.delete(alert.id);}}>
        <Icon name="bell"/><div className="task-alert-text"><b>{alert.type==='ACTION_ASSIGNED'?'New task assigned':'Task ready for review'}</b><p>{alert.body}</p>
          <button type="button" className="text-button" disabled={!!opening} onClick={()=>void open(alert)}>{alert.type==='ACTION_ASSIGNED'?'Open task':'Open review'}</button>
            </div><button type="button" className="icon-button" aria-label="Dismiss task alert" onClick={()=>dismiss(alert.id)}><Icon name="close"/></button>
      </article>)}
      {error&&alerts.length>0&&<p className="alert error" role="alert">{error}</p>}
    </aside>
  </>;
}
