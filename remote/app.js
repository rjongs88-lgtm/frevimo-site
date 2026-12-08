import {config} from './config.js'

const $ = id => document.getElementById(id)
const say = message => { $('status').textContent=message }
const loginCode=new URLSearchParams(location.search).get('code')
if (location.search || location.hash) history.replaceState(null,'',location.pathname)
const el = (tag,text) => {const node=document.createElement(tag); if (text!==undefined) node.textContent=text; return node}
const button = (text,action) => {const b=el('button',text); b.type='button'; b.onclick=action; return b}

// Install the configured HTTP and WebSocket origins before loading the SDK or reading a session.
const backend=new URL(config.supabaseUrl)
const isLocalBackend=backend.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(backend.hostname)
if (backend.protocol!=='https:' && !isLocalBackend) {
  say('프레비모 서버 주소를 확인해 주세요.')
  throw new Error('Invalid server address')
}
const policy=el('meta')
policy.httpEquiv='Content-Security-Policy'
policy.content=$('page-policy').content+`; default-src 'none'; connect-src ${backend.origin} ${backend.origin.replace(/^http/,'ws')}`
document.head.append(policy)

// Register the minimal installability-only service worker (no fetch interception, no caching).
if ('serviceWorker' in navigator && (location.protocol==='https:' || ['127.0.0.1','localhost','[::1]'].includes(location.hostname))) {
  void navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).catch(()=>{})
}

await new Promise((resolve,reject)=>{
  const sdk=el('script')
  sdk.src='./vendor/supabase-2.107.0.js'
  sdk.onload=resolve
  sdk.onerror=()=>{say('휴대폰 편집 화면을 다시 열어 주세요.');reject(new Error('SDK unavailable'))}
  document.head.append(sdk)
})
const db = globalThis.supabase.createClient(config.supabaseUrl,config.anonKey,{auth:{
  flowType:'pkce',detectSessionInUrl:false,persistSession:true,autoRefreshToken:true,storageKey:'frevimo-remote-auth',
}})

const RTC_ICE_SERVERS=isLocalBackend ? [] : [{urls:['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302']}]
const LIVE_FALLBACK_DIRECT_TEXT='집 PC와 곧바로 이어지지 못해 그림으로 보여 드려요. 집 PC의 프레비모 → 휴대폰 원격 → 「내 중계 열쇠」를 넣으면 실시간으로 볼 수 있어요.'
const LIVE_FALLBACK_RELAY_TEXT='중계로도 이어지지 못했어요. 그림으로 보여 드려요.'
const LIVE_CONNECT_TIMEOUT_MS=15000
const CF_ICE_URL_RE=/^(stun|turn|turns):(stun|turn)\.cloudflare\.com(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$/i
const RELAY_TOKEN_RE=/^[\x21-\x7e]{1,512}$/
const RELAY_TURN_RE=/^turns?:/i
const MAX_RELAY_ICE_SERVERS=4, MAX_RELAY_URLS_PER_SERVER=8, MAX_RELAY_TOTAL_URLS=16, MAX_RELAY_URL_LENGTH=256, MAX_RELAY_ICE_BYTES=4096
const INSTALL_DISMISS_KEY='frevimo-remote-install-dismissed'
const lastPcKey='frevimo-remote-last-pc'
const reconnecting='집 PC와 다시 잇는 중이에요.'
const pcOff='집 PC의 원격 조작이 꺼져 있어요. PC에서 「원격 조작 받기」를 켜 주세요.'
const restartWindow=90000

let user=null, loginSession=null, selected=null, connected=false, generation=0, out=null, wake=null, outputReady=false, wakeReady=false
let seq=0, busy=false, rerun=false, syncPending=false, listCache='', nextWatch=0
let remembered=null, missing=''

// Live screen + fallback state
let viewEnabled=true, watchConfirmed=false, watchSeq=0, livePc=null, liveStreamId=null, liveActive=false, fallbackMode=false, windowHidden=false
let offerHadRelay=false, liveRelayed=false
let liveTimer=null, disconnectTimer=null, stopRetryTimer=null, relayCheckTimer=null, stopAckStream=null, pendingIce=[], soundOn=false, soundChosenByUser=false, hasAudioTrack=false

function isValidCloudflareIceUrl(raw) {
  if (typeof raw!=='string' || !raw || raw.length>MAX_RELAY_URL_LENGTH) return false
  const match=CF_ICE_URL_RE.exec(raw)
  if (!match) return false
  if (match[3]!==undefined) {
    const port=Number(match[3])
    if (!Number.isInteger(port) || port<1 || port>65535) return false
  }
  return true
}
function filterOfferIceServers(raw) {
  if (!Array.isArray(raw)) return []
  const encoder=new TextEncoder(), cleaned=[]
  let totalUrls=0
  for (const entry of raw) {
    if (cleaned.length>=MAX_RELAY_ICE_SERVERS || totalUrls>=MAX_RELAY_TOTAL_URLS) break
    if (!entry || typeof entry!=='object' || Array.isArray(entry)) continue
    const rawUrls=typeof entry.urls==='string' ? [entry.urls] : Array.isArray(entry.urls) ? entry.urls : null
    if (!rawUrls) continue
    const validUrls=[], seen=new Set()
    for (const candidate of rawUrls) {
      if (validUrls.length>=MAX_RELAY_URLS_PER_SERVER || totalUrls+validUrls.length>=MAX_RELAY_TOTAL_URLS) break
      if (!isValidCloudflareIceUrl(candidate) || seen.has(candidate)) continue
      seen.add(candidate); validUrls.push(candidate)
    }
    if (!validUrls.length) continue
    const hasTurn=validUrls.some(u=>RELAY_TURN_RE.test(u))
    const username=typeof entry.username==='string' && RELAY_TOKEN_RE.test(entry.username) ? entry.username : null
    const credential=typeof entry.credential==='string' && RELAY_TOKEN_RE.test(entry.credential) ? entry.credential : null
    let urls=validUrls, item
    if (hasTurn) {
      if (username && credential) item={urls,username,credential}
      else {
        urls=validUrls.filter(u=>!RELAY_TURN_RE.test(u))
        if (!urls.length) continue
        item={urls}
      }
    } else {
      item={urls}
    }
    if (encoder.encode(JSON.stringify([...cleaned,item])).length>MAX_RELAY_ICE_BYTES) break
    cleaned.push(item)
    totalUrls+=urls.length
  }
  return cleaned
}
const fallbackText=()=>offerHadRelay ? LIVE_FALLBACK_RELAY_TEXT : LIVE_FALLBACK_DIRECT_TEXT
async function detectLocalRelay(pc,g,retried=false) {
  if (livePc!==pc || !matches(g) || typeof pc.getStats!=='function') return
  try {
    const stats=await pc.getStats()
    if (livePc!==pc || !matches(g)) return
    const reports=new Map()
    stats.forEach((value,key)=>{ if (value && typeof value==='object') reports.set(key,value) })
    let selectedPair=null
    for (const report of reports.values()) {
      if (report.type==='transport' && typeof report.selectedCandidatePairId==='string') {
        const pair=reports.get(report.selectedCandidatePairId)
        if (pair) { selectedPair=pair; break }
      }
    }
    if (!selectedPair) {
      for (const report of reports.values()) {
        if (report.type==='candidate-pair' && (report.selected===true || (report.nominated===true && report.state==='succeeded'))) {
          selectedPair=report
          if (report.selected===true) break
        }
      }
    }
    if (!selectedPair) {
      if (!retried) {
        clearTimeout(relayCheckTimer)
        relayCheckTimer=setTimeout(()=>{ relayCheckTimer=null; void detectLocalRelay(pc,g,true) },300)
      }
      return
    }
    const local=typeof selectedPair.localCandidateId==='string' ? reports.get(selectedPair.localCandidateId) : null
    const remote=typeof selectedPair.remoteCandidateId==='string' ? reports.get(selectedPair.remoteCandidateId) : null
    if (local?.candidateType==='relay' || remote?.candidateType==='relay') {
      if (!liveRelayed) { liveRelayed=true; updateScreenUi() }
    }
  } catch { /* ignore stats error */ }
}

// Timeline summary & manual editing state
let timeline=null, selectedClipId=null, rippleOn=false, pxPerSec=40, editBusy=false

const shown=new Map()
const matches=g=>g===generation && !!selected

// ---- PWA install prompt & KakaoTalk in-app browser detection ----
let deferredInstallPrompt=null
const isStandalone=()=>window.matchMedia('(display-mode: standalone)').matches || navigator.standalone===true
function setupBrowserBanners() {
  const ua=navigator.userAgent || ''
  const isKakao=/KAKAOTALK/i.test(ua)
  const isIOS=/iPhone|iPad|iPod/i.test(ua) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1)
  const isAndroid=/Android/i.test(ua)
  const isSamsung=/SamsungBrowser/i.test(ua)
  if (isKakao) {
    $('kakao-banner').hidden=false
    if (isAndroid) {
      const scheme=location.protocol.replace(':','')
      const intent=`intent://${location.host}${location.pathname}${location.search}#Intent;scheme=${scheme};package=com.android.chrome;end`
      const link=$('kakao-open-browser')
      link.href=intent
      link.hidden=false
      $('kakao-guide').textContent='위 단추가 열리지 않으면 오른쪽 아래 메뉴(⋮)에서 「다른 브라우저로 열기」를 눌러 주세요.'
    } else if (isIOS) {
      $('kakao-guide').textContent='오른쪽 아래 공유 단추(또는 메뉴)에서 「Safari로 열기」를 눌러 주세요.'
    } else {
      $('kakao-guide').textContent='브라우저 메뉴에서 「다른 브라우저로 열기」를 눌러 주세요.'
    }
    $('kakao-dismiss').onclick=()=>{$('kakao-banner').hidden=true}
    return
  }
  if (isStandalone()) return
  let dismissed=false
  try { dismissed=localStorage.getItem(INSTALL_DISMISS_KEY)==='1' } catch { /* ignore */ }
  if (dismissed) return
  const banner=$('install-banner'), guide=$('install-guide'), installBtn=$('install-now')
  if (isIOS) {
    guide.textContent='아래 공유 단추(□↑)를 누른 뒤 「홈 화면에 추가」를 눌러 주세요.'
    guide.hidden=false
  } else if (isSamsung) {
    guide.textContent='오른쪽 아래 메뉴(≡) → 「현재 페이지 추가」 → 「홈 화면」을 눌러 주세요.'
    guide.hidden=false
  } else {
    guide.textContent='브라우저 메뉴에서 「홈 화면에 추가」 또는 「앱 설치」를 눌러 주세요.'
    guide.hidden=false
  }
  banner.hidden=false
  $('install-dismiss').onclick=()=>{
    banner.hidden=true
    try { localStorage.setItem(INSTALL_DISMISS_KEY,'1') } catch { /* ignore */ }
  }
  installBtn.onclick=async()=>{
    if (!deferredInstallPrompt) return
    const prompt=deferredInstallPrompt
    deferredInstallPrompt=null
    try {
      await prompt.prompt()
      const choice=await prompt.userChoice
      if (choice?.outcome==='accepted') banner.hidden=true
    } catch { /* ignore */ }
  }
  window.addEventListener('beforeinstallprompt',event=>{
    event.preventDefault()
    deferredInstallPrompt=event
    if (!isStandalone()) {
      let alreadyDismissed=false
      try { alreadyDismissed=localStorage.getItem(INSTALL_DISMISS_KEY)==='1' } catch { /* ignore */ }
      if (!alreadyDismissed) {
        banner.hidden=false
        installBtn.hidden=false
        guide.hidden=true
      }
    }
  })
  window.addEventListener('appinstalled',()=>{
    banner.hidden=true
    deferredInstallPrompt=null
  })
}
setupBrowserBanners()

function sessionId(token) {
  try {
    const payload=token.split('.')[1].replaceAll('-','+').replaceAll('_','/')
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(payload),c=>c.charCodeAt(0)))).session_id ?? null
  } catch {return null}
}
function lastPc() {
  try {
    remembered??=JSON.parse(localStorage.getItem(lastPcKey))
  } catch { /* The open page can remember the PC in memory. */ }
  return loginSession && remembered?.session===loginSession ? remembered : null
}
function rememberPc(pc) {
  remembered=pc && loginSession ? {session:loginSession,id:pc.id,pc:pc.pc,resumable:pc.resumable,retryUntil:pc.retryUntil} : null
  try {
    if (remembered) localStorage.setItem(lastPcKey,JSON.stringify(remembered))
    else localStorage.removeItem(lastPcKey)
  } catch { /* Manual selection still works when storage is unavailable. */ }
}
function choose(pc,again=false) {
  clearRoom(again); selected=pc; rememberPc(pc); accountView()
  say(again?reconnecting:'집 PC의 허용을 기다리고 있어요.'); void refresh()
}
async function rpc(name,params={}) {
  const {data,error,status}=await db.rpc('remote_'+name,params).abortSignal(AbortSignal.timeout(10000))
  if (error) {
    const failure=new Error(error.message==='rate_limit'?'잠시 뒤 다시 보내 주세요.':'집 PC와 연결을 확인해 주세요.')
    failure.retryable=!status || status>=500
    throw failure
  }
  return data
}
function closeChannels() {
  const rooms=[out,wake].filter(Boolean)
  out=null;wake=null;outputReady=false;wakeReady=false
  return Promise.allSettled(rooms.map(room=>db.removeChannel(room)))
}

// ---- Live screen & fallback ----
function updateScreenUi() {
  const video=$('live-video'), img=$('preview'), overlay=$('screen-overlay')
  const viewBtn=$('toggle-view'), soundBtn=$('toggle-sound'), retryBtn=$('retry-live')
  viewBtn.textContent=viewEnabled ? '화면 보기 켬' : '화면 보기 끔'
  viewBtn.setAttribute('aria-pressed',String(viewEnabled))
  viewBtn.classList.toggle('active',viewEnabled)
  soundBtn.hidden=!viewEnabled || !liveActive || !hasAudioTrack
  soundBtn.textContent=soundOn ? '소리 끄기' : '소리 켜기'
  soundBtn.setAttribute('aria-pressed',String(soundOn))
  soundBtn.classList.toggle('active',soundOn)
  retryBtn.hidden=!viewEnabled || !fallbackMode
  if (!viewEnabled) {
    video.hidden=true; img.hidden=true
    overlay.textContent='화면 보기가 꺼져 있어요. 다시 보려면 「화면 보기 끔」을 눌러 주세요.'
    overlay.hidden=false
    $('preview-caption').textContent='화면 보기를 껐어요.'
    return
  }
  if (windowHidden) {
    overlay.textContent='PC의 프레비모 창이 가려져 있어요.'
    overlay.hidden=false
  } else {
    overlay.hidden=true
  }
  if (liveActive) {
    video.hidden=false
    img.hidden=true
    const caption=$('preview-caption')
    if (windowHidden) {
      caption.textContent='PC의 프레비모 창이 가려져 있어요.'
    } else if (liveRelayed) {
      const note=el('small','중계로 보고 있어요')
      note.className='relay-note'
      caption.replaceChildren(document.createTextNode('실시간 화면을 보고 있어요. '),note)
    } else {
      caption.textContent='실시간 화면을 보고 있어요.'
    }
  } else {
    video.hidden=true
    if (fallbackMode) $('preview-caption').textContent=fallbackText()
    else if (img.hidden || !img.getAttribute('src')) $('preview-caption').textContent='실시간 화면을 연결하고 있어요.'
  }
}
function sendRtc(payload) {
  if (!connected || !selected || !wake || !wakeReady) return
  void wake.send({type:'broadcast',event:'rtc',payload:{v:1,lease:selected.id,...payload}})
}
function stopLive(notifyPc=false) {
  clearTimeout(liveTimer); liveTimer=null
  clearTimeout(disconnectTimer); disconnectTimer=null
  clearTimeout(stopRetryTimer); stopRetryTimer=null
  clearTimeout(relayCheckTimer); relayCheckTimer=null
  const prevStream=liveStreamId
  liveStreamId=null
  liveActive=false
  liveRelayed=false
  hasAudioTrack=false
  pendingIce.length=0
  if (livePc) {
    livePc.ontrack=null; livePc.onicecandidate=null; livePc.onconnectionstatechange=null
    try { livePc.close() } catch { /* already closed */ }
    livePc=null
  }
  const video=$('live-video')
  if (video.srcObject) {
    for (const track of video.srcObject.getTracks?.() ?? []) try { track.stop() } catch { /* ignore */ }
    video.srcObject=null
  }
  video.hidden=true
  if (notifyPc && prevStream) {
    sendRtc({type:'stop',stream:prevStream})
    stopAckStream=prevStream
    stopRetryTimer=setTimeout(()=>{
      stopRetryTimer=null
      if (stopAckStream===prevStream && connected && selected && wakeReady) sendRtc({type:'stop',stream:prevStream})
    },800)
  } else {
    stopAckStream=null
  }
  updateScreenUi()
}
function enterFallback(g,force=false) {
  if (!matches(g) || !viewEnabled || (!force && liveActive)) return
  stopLive(true)
  fallbackMode=true
  updateScreenUi()
  void watch()
}
function maybeStartLive(g) {
  if (!matches(g) || !connected || !outputReady || !wakeReady || !watchConfirmed || document.hidden || !viewEnabled || fallbackMode) return
  if (liveStreamId || livePc) return
  if (typeof RTCPeerConnection==='undefined') { enterFallback(g,true); return }
  stopAckStream=null
  clearTimeout(stopRetryTimer); stopRetryTimer=null
  offerHadRelay=false
  liveRelayed=false
  liveStreamId=crypto.randomUUID()
  pendingIce.length=0
  clearTimeout(liveTimer)
  liveTimer=setTimeout(()=>enterFallback(g,false),LIVE_CONNECT_TIMEOUT_MS)
  updateScreenUi()
  sendRtc({type:'start',stream:liveStreamId,audio:true})
}
async function handleRtc(g,p) {
  if (!matches(g)) return
  if (p.type==='window') {
    windowHidden=p.hidden===true
    updateScreenUi()
    return
  }
  if (p.type==='route' && typeof p.relayed==='boolean' && liveStreamId && p.stream===liveStreamId) {
    liveRelayed=p.relayed
    updateScreenUi()
    return
  }
  if (p.type==='bye') {
    if (p.stream && p.stream===stopAckStream) {
      stopAckStream=null
      clearTimeout(stopRetryTimer); stopRetryTimer=null
    }
    if (!p.stream || p.stream===liveStreamId) {
      stopLive(false)
      if (viewEnabled && !document.hidden && !fallbackMode && !$('preview').getAttribute('src')) {
        $('preview-caption').textContent='편집 화면을 기다리고 있어요.'
      }
    }
    return
  }
  if (!viewEnabled || document.hidden || fallbackMode || !liveStreamId || p.stream!==liveStreamId) return
  if (p.type==='offer' && typeof p.sdp==='string') {
    if (livePc) { try { livePc.close() } catch {} }
    const streamId=liveStreamId
    const relayServers=filterOfferIceServers(p.iceServers)
    offerHadRelay=relayServers.some(entry=>entry.urls.some(u=>RELAY_TURN_RE.test(u)))
    liveRelayed=false
    const pc=new RTCPeerConnection({iceServers:[...RTC_ICE_SERVERS,...relayServers]})
    livePc=pc
    const mediaStream=new MediaStream()
    const video=$('live-video')
    pc.ontrack=event=>{
      if (livePc!==pc || !matches(g)) return
      const incoming=event.streams?.[0]
      if (incoming) {
        for (const track of incoming.getTracks()) {
          if (!mediaStream.getTrackById(track.id)) mediaStream.addTrack(track)
        }
      } else if (event.track && !mediaStream.getTrackById(event.track.id)) {
        mediaStream.addTrack(event.track)
      }
      hasAudioTrack=mediaStream.getAudioTracks().length>0
      video.srcObject=mediaStream
      video.muted=!soundOn
      void video.play().catch(()=>{})
      const markReady=()=>{
        if (livePc!==pc || !matches(g)) return
        if (video.videoWidth>0 && video.videoHeight>0) {
          liveActive=true
          clearTimeout(liveTimer); liveTimer=null
          updateScreenUi()
        }
      }
      video.onloadeddata=markReady
      video.onplaying=markReady
      video.onresize=markReady
      markReady()
      updateScreenUi()
    }
    pc.onicecandidate=event=>{
      if (livePc!==pc || !matches(g)) return
      const candidate=event.candidate ? event.candidate.toJSON() : null
      sendRtc({type:'ice',stream:streamId,candidate:candidate ? {
        candidate:candidate.candidate ?? '',
        sdpMid:candidate.sdpMid ?? null,
        sdpMLineIndex:candidate.sdpMLineIndex ?? null,
        usernameFragment:candidate.usernameFragment ?? null,
      } : null})
    }
    pc.onconnectionstatechange=()=>{
      if (livePc!==pc || !matches(g)) return
      if (pc.connectionState==='connected') {
        clearTimeout(disconnectTimer); disconnectTimer=null
        void detectLocalRelay(pc,g)
      } else if (pc.connectionState==='failed' || pc.connectionState==='closed') {
        enterFallback(g,true)
      } else if (pc.connectionState==='disconnected') {
        clearTimeout(disconnectTimer)
        disconnectTimer=setTimeout(()=>{
          disconnectTimer=null
          if (livePc===pc && pc.connectionState!=='connected') enterFallback(g,true)
        },4000)
      }
    }
    try {
      await pc.setRemoteDescription({type:'offer',sdp:p.sdp})
      if (livePc!==pc || !matches(g)) return
      const queued=pendingIce.splice(0)
      for (const candidate of queued) {
        try { await pc.addIceCandidate(candidate ?? undefined) } catch { /* ignore */ }
      }
      const answer=await pc.createAnswer()
      if (livePc!==pc || !matches(g) || !answer.sdp) return
      await pc.setLocalDescription(answer)
      sendRtc({type:'answer',stream:streamId,sdp:answer.sdp})
    } catch {
      if (livePc===pc) enterFallback(g,true)
    }
    return
  }
  if (p.type==='ice') {
    if (!livePc || !livePc.remoteDescription) {
      if (pendingIce.length<64) pendingIce.push(p.candidate ?? null)
      return
    }
    try { await livePc.addIceCandidate(p.candidate ?? undefined) } catch { /* ignore */ }
  }
}

// ---- Timeline summary & manual edits ----
function fmtTime(seconds) {
  const s=Math.max(0,Math.floor(Number.isFinite(seconds)?seconds:0))
  const m=Math.floor(s/60), r=s%60
  return m+':'+(r<10?'0'+r:String(r))
}
function updatePlaybackUi() {
  const dur=timeline?.duration ?? 0
  const cur=timeline?.time ?? 0
  const playing=!!timeline?.playing
  $('play-toggle').textContent=playing ? '멈춤' : '재생'
  $('timeline-clock').textContent=fmtTime(cur)+' / '+fmtTime(dur)
  const playhead=$('timeline-playhead')
  playhead.style.left=Math.round(Math.max(0,Math.min(dur,cur))*pxPerSec)+'px'
}
function updateEditControls() {
  const t=timeline
  const clip=t?.clips?.find(c=>c.id===selectedClipId) ?? null
  if (selectedClipId && !clip) selectedClipId=null
  const aiBusy=!!t?.aiBusy
  $('timeline-busy').hidden=!aiBusy
  $('edit-split').disabled=editBusy || aiBusy || !t || t.clips.length===0
  $('edit-delete').disabled=editBusy || aiBusy || !clip
  $('edit-undo').disabled=editBusy || aiBusy || !t?.canUndo
  $('edit-redo').disabled=editBusy || aiBusy || !t?.canRedo
  const rippleBtn=$('edit-ripple')
  rippleBtn.textContent=rippleOn ? '빈 곳 당기기 켬' : '빈 곳 당기기 끔'
  rippleBtn.setAttribute('aria-pressed',String(rippleOn))
  if (clip) {
    const kindLabel=({video:'영상',audio:'소리',image:'사진',text:'자막',graphic:'그래픽'})[clip.kind] ?? '조각'
    $('timeline-selection').textContent=`고른 조각: [${kindLabel}] ${clip.name} (${fmtTime(clip.start)} · ${clip.duration.toFixed(1)}초)`
  } else {
    $('timeline-selection').textContent='띠를 누르면 그 자리로 이동하고, 조각을 누르면 골라져요.'
  }
  const capForm=$('caption-editor'), capInput=$('caption-input')
  if (clip && clip.kind==='text') {
    capForm.hidden=false
    if (document.activeElement!==capInput) capInput.value=clip.text ?? clip.name ?? ''
  } else {
    capForm.hidden=true
  }
}
function renderTimeline(summary) {
  timeline=summary
  selectedClipId=summary.selectedId ?? null
  $('timeline-title').textContent=summary.sequenceName || '타임라인'
  const dur=Math.max(summary.duration || 0, 1)
  const viewWidth=Math.max(300, $('timeline-scroll').clientWidth || 340)
  pxPerSec=Math.max(24, Math.min(80, Math.round(viewWidth / Math.min(dur, 12))))
  const totalWidth=Math.max(viewWidth, Math.ceil(dur * pxPerSec) + 24)
  const strip=$('timeline-strip')
  strip.style.width=totalWidth+'px'

  // Ruler ticks
  const ruler=$('timeline-ruler')
  ruler.replaceChildren()
  const step=pxPerSec >= 50 ? 2 : pxPerSec >= 30 ? 5 : 10
  for (let s=0; s<=dur; s+=step) {
    const tick=el('span',fmtTime(s))
    tick.className='tl-tick'
    tick.style.left=Math.round(s*pxPerSec)+'px'
    ruler.append(tick)
  }

  // Assign non-overlapping visual rows inside the compact horizontal strip so every track's clips stay tappable.
  const clipsBox=$('timeline-clips')
  clipsBox.replaceChildren()
  const rowEnds=[]
  const placed=[]
  for (const c of summary.clips) {
    let lane=rowEnds.findIndex(end=>end<=c.start+0.001)
    if (lane===-1) { lane=rowEnds.length; rowEnds.push(0) }
    rowEnds[lane]=c.start+c.duration
    placed.push({clip:c,lane})
  }
  const rows=Math.max(1,rowEnds.length)
  clipsBox.style.height=(rows*42+8)+'px'
  for (const {clip:c,lane} of placed) {
    const btn=el('button',c.kind==='text' ? (c.text || c.name) : c.name)
    btn.type='button'
    btn.className=`tl-clip tl-kind-${c.kind}${c.id===selectedClipId?' selected':''}`
    btn.dataset.clipId=c.id
    btn.style.left=Math.round(c.start*pxPerSec)+'px'
    btn.style.width=Math.max(24,Math.round(c.duration*pxPerSec))+'px'
    btn.style.top=(lane*42+4)+'px'
    btn.title=`${c.name} (${fmtTime(c.start)} ~ ${fmtTime(c.start+c.duration)})`
    btn.onclick=event=>{
      event.stopPropagation()
      const next=selectedClipId===c.id ? null : c.id
      selectedClipId=next
      for (const node of clipsBox.querySelectorAll('.tl-clip')) node.classList.toggle('selected',node.dataset.clipId===selectedClipId)
      updateEditControls()
      void runEdit({action:'select',clipId:selectedClipId})
    }
    clipsBox.append(btn)
  }
  updatePlaybackUi()
  updateEditControls()
}

function clearRoom(keepPc=false) {
  generation++
  watchSeq++
  missing=''
  if (!keepPc && loginSession) rememberPc(null)
  stopLive(false)
  watchConfirmed=false; fallbackMode=false; windowHidden=false; offerHadRelay=false; liveRelayed=false
  selected=null; connected=false; seq=0; syncPending=false; nextWatch=0
  timeline=null; selectedClipId=null; editBusy=false
  void closeChannels()
  shown.clear(); $('chat').replaceChildren()
  $('preview').removeAttribute('src'); $('preview').hidden=true; $('preview-caption').textContent='실시간 화면을 연결하고 있어요.'
  $('screen-overlay').hidden=true; $('retry-live').hidden=true; $('toggle-sound').hidden=true
  $('timeline-clips').replaceChildren(); $('timeline-ruler').replaceChildren(); $('caption-editor').hidden=true
  $('timeline-clock').textContent='0:00 / 0:00'; $('timeline-title').textContent='타임라인'
  $('editor').hidden=true; if (!keepPc) $('words').value=''
  $('pcs').replaceChildren();listCache=''
  exitFullscreenMode()
}
function accountView() {
  $('welcome').hidden=!!user; $('disconnect').hidden=!user; $('devices').hidden=!user || !!selected || !!missing
  $('back-to-pcs').hidden=!user || !missing
  if (!user) say('집 PC에서 쓰는 카카오 계정으로 로그인해 주세요.')
}
function showPCs(list) {
  const value=JSON.stringify(list)
  if (listCache===value) return
  $('pcs').replaceChildren(...list.map(pc=>button(pc.label+' · 원격 켜짐',()=>choose(pc))))
  listCache=value
}
async function command(kind,body) {
  const g=generation
  if (!connected || !selected) throw new Error('집 PC에 먼저 연결해 주세요.')
  const args={p_id:selected.id,p_command:crypto.randomUUID(),p_kind:kind,p_body:body}
  // An acknowledgement can be lost after SQL committed. Retry the same ID only on its original lease.
  const until=Date.now()+30000
  for (;;) {
    if (!matches(g)) throw new Error('연결이 바뀌었어요. 최근 대화를 확인해 주세요.')
    if (Date.now()>=until) throw new Error('전송 결과를 확인하지 못했어요. 최근 대화를 확인해 주세요.')
    try {await rpc('enqueue',args);break} catch (e) {
      if (!e.retryable) throw e
      if (Date.now()<until) {
        if (matches(g)) say(reconnecting)
        await new Promise(resolve=>setTimeout(resolve,1000))
      }
    }
  }
  if (matches(g) && wake?.state==='joined') void wake.send({type:'broadcast',event:'wake',payload:{}})
}
async function runPlay(action) {
  if (!connected || !selected) return
  if (!timeline?.sessionId || !timeline?.sequenceId) {
    say('타임라인을 불러오고 있어요. 잠시 뒤 다시 눌러 주세요.')
    return
  }
  if (action==='toggle' && hasAudioTrack && !soundChosenByUser) {
    soundOn=true
    $('live-video').muted=false
    void $('live-video').play().catch(()=>{})
    updateScreenUi()
  }
  try { await command('play',{action,sessionId:timeline.sessionId,sequenceId:timeline.sequenceId}) }
  catch(e) { say(e.message) }
}
async function runEdit(body) {
  if (!connected || !selected) return
  if (!timeline?.sessionId || !timeline?.sequenceId || !Number.isInteger(timeline.revision)) {
    say('타임라인을 불러오고 있어요. 잠시 뒤 다시 눌러 주세요.')
    return
  }
  const mutating=body.action!=='seek' && body.action!=='select'
  if (mutating) {
    if (editBusy) return
    editBusy=true
    updateEditControls()
  }
  try {
    await command('edit',{
      ...body,
      sessionId:timeline.sessionId,
      sequenceId:timeline.sequenceId,
      revision:timeline.revision,
    })
  }
  catch(e) { say(e.message) }
  finally {
    if (mutating) { editBusy=false; updateEditControls() }
  }
}
async function sync() {
  const g=generation
  if (!outputReady || syncPending || !connected) return
  syncPending=true
  try {await command('sync',{})} catch {if(matches(g)) say('최근 대화를 다시 받는 중이에요.')}
  finally {if(matches(g)) syncPending=false}
}
async function watch(attempt=0) {
  if (!connected || !selected) return
  const g=generation
  const on=!document.hidden && viewEnabled
  const seqNo=++watchSeq
  if (!on) watchConfirmed=false
  else nextWatch=Date.now()+10000
  try {
    await rpc('watch',{p_id:selected.id,p_on:on})
    if (!matches(g)) return
    const latestOn=!document.hidden && viewEnabled
    if (seqNo!==watchSeq || on!==latestOn) {
      if (on && !latestOn) void rpc('watch',{p_id:selected.id,p_on:false}).catch(()=>{})
      return
    }
    watchConfirmed=on
    if (wake?.state==='joined') void wake.send({type:'broadcast',event:'wake',payload:{}})
    if (on) maybeStartLive(g)
  } catch {
    if (!matches(g)) return
    if (on && seqNo===watchSeq) nextWatch=0
    if (!on && seqNo===watchSeq && (document.hidden || !viewEnabled) && attempt<2) {
      setTimeout(()=>{
        if (matches(g) && seqNo===watchSeq && (document.hidden || !viewEnabled)) void watch(attempt+1)
      },1000)
      return
    }
    if (seqNo===watchSeq) void refresh()
  }
}
function cardView(c,open) {
  const box=el('fieldset'), read=[]
  box.disabled=!open; box.append(el('legend',c.title || (c.kind==='choice'?'선택하기':'장면 설계표')))
  if (c.kind==='choice') {
    for (const q of c.questions) {
      box.append(el('p',q.question))
      const inputs=[],name=crypto.randomUUID()
      q.options.forEach((option,index)=>{
        const label=el('label'), input=el('input')
        input.type=q.many?'checkbox':'radio'; input.name=name; input.value=String(index)
        label.append(input,document.createTextNode(' '+option)); box.append(label); inputs.push(input)
      })
      const own=el('input'); own.type='text'; own.maxLength=500; own.placeholder='직접 쓰기'; own.setAttribute('aria-label',q.question+' 직접 쓰기'); box.append(own)
      read.push(()=>({picked:inputs.filter(i=>i.checked).map(i=>Number(i.value)),own:own.value.trim()}))
    }
  } else {
    for (const row of c.rows) {
      const section=el('fieldset')
      section.append(el('legend',[row.time,row.said].filter(Boolean).join(' · ') || '장면'))
      const pick=el('select');pick.setAttribute('aria-label','보일 장면')
      for (const s of [row.show,...row.alts]) pick.append(el('option',s))
      const memo=el('input');memo.type='text';memo.maxLength=200;memo.placeholder='바꾸고 싶은 점';memo.setAttribute('aria-label','바꾸고 싶은 점')
      section.append(el('p',[row.move,row.into,row.sound].filter(Boolean).join(' · ')),pick,memo); box.append(section)
      read.push(()=>({pick:pick.selectedIndex,memo:memo.value.trim()}))
    }
  }
  box.append(button(c.kind==='choice'?'답 보내기':'이대로 편집하기',async()=>{
    const answer=read.map(fn=>fn())
    if (c.kind==='choice' && answer.some(a=>!a.picked.length && !a.own)) {say('각 질문에 답을 골라 주세요.');return}
    await reply(box,c.id,answer)
  }))
  return box
}
async function reply(box,card,answer) {
  box.disabled=true
  try {await command('reply',{card,answer});say('PC에 답을 보냈어요.')}
  catch(e){box.disabled=false;say(e.message)}
}
function showItem(item) {
  if (!item || typeof item.id!=='string' || typeof item.text!=='string' || !['user','ai','notice','tool','approval'].includes(item.kind)) return
  const signature=JSON.stringify(item), existing=shown.get(item.id)
  if (existing?.signature===signature) return
  const node=el('article'); node.className=item.kind
  node.append(el('small',({user:'보낸 말',ai:'AI',tool:'편집 진행',approval:'허락 요청',notice:'알림'})[item.kind]),el('p',item.text))
  if (item.kind==='ai') for (const c of item.cards ?? []) node.append(cardView(c,item.open))
  if (item.kind==='approval' && item.open) {
    const box=el('fieldset');box.append(button('허용',()=>reply(box,item.id,true)),button('거절',()=>reply(box,item.id,false))); node.append(box)
  }
  if (existing) existing.node.replaceWith(node)
  else $('chat').append(node)
  shown.set(item.id,{node,signature})
}
function subscribe(g) {
  const lease=selected.id
  const roomOptions={config:{private:true,broadcast:{self:false}}}
  const wakeRoom=db.channel('fr:wake:'+lease,roomOptions)
  wake=wakeRoom
  wakeRoom.subscribe(status=>{
    if (!matches(g) || wakeRoom!==wake) return
    wakeReady=status==='SUBSCRIBED'
    if (wakeReady && outputReady && watchConfirmed) maybeStartLive(g)
  })
  const room=db.channel('fr:out:'+lease,roomOptions)
  out=room
  out.on('broadcast',{event:'*'},({event,payload:p})=>{
    if (!matches(g) || room!==out || p?.v!==1 || p.lease!==lease) return
    if (event==='closed') {clearRoom();missing='집 PC에서 이 휴대폰의 연결을 끊었어요.';accountView();say(missing);return}
    if (event==='reconnecting') {
      rememberPc({...selected,retryUntil:Date.now()+restartWindow})
      clearRoom(true);accountView();say(reconnecting);return
    }
    if (event==='rtc') { void handleRtc(g,p); return }
    if (event==='timeline' && p.timeline && Array.isArray(p.timeline.clips)) {
      renderTimeline(p.timeline)
      return
    }
    if (event==='playback' && typeof p.time==='number') {
      if (timeline) {
        timeline={...timeline,time:p.time,playing:!!p.playing,duration:typeof p.duration==='number'?p.duration:timeline.duration}
        if (p.selectedId!==undefined && p.selectedId!==selectedClipId) {
          selectedClipId=p.selectedId
          for (const node of $('timeline-clips').querySelectorAll('.tl-clip')) node.classList.toggle('selected',node.dataset.clipId===selectedClipId)
          updateEditControls()
        }
        updatePlaybackUi()
      }
      return
    }
    if (event==='picture') {
      if (document.hidden || !viewEnabled || liveActive || typeof p.data!=='string' || p.data.length>43700 || !/^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(p.data)) return
      $('preview').src='data:image/jpeg;base64,'+p.data; $('preview').hidden=false
      $('preview-caption').textContent=fallbackMode ? fallbackText() : '편집 화면 · '+new Date().toLocaleTimeString('ko-KR')
      return
    }
    if (!Number.isSafeInteger(p.seq) || p.seq<seq) return
    if (event==='sync' && Array.isArray(p.items)) {
      const keep=new Set(p.items.map(i=>i.id))
      for (const [id,row] of shown) if (!keep.has(id)) {row.node.remove();shown.delete(id)}
      p.items.forEach(showItem)
      const chat=$('chat')
      let next=chat.firstElementChild
      for (const item of p.items) {
        const node=shown.get(item.id)?.node
        if (!node) continue
        if (node!==next) chat.insertBefore(node,next)
        next=node.nextElementSibling
      }
      seq=p.seq
    } else if (event==='item') {
      if (p.seq>seq+1) void sync()
      showItem(p.item);seq=p.seq
    }
  }).subscribe(status=>{
    if (!matches(g) || room!==out) return
    outputReady=status==='SUBSCRIBED'
    if (outputReady) {
      say('집 PC에 연결됐어요.')
      void sync()
      void watch().then(()=>{ if (matches(g)) maybeStartLive(g) })
    }
    else if (status==='CHANNEL_ERROR' || status==='TIMED_OUT' || status==='CLOSED') say(reconnecting)
  })
}
async function refresh() {
  if (!user) return
  if (busy) {rerun=true; return}
  busy=true
  const g=generation
  try {
    const list=await rpc('list')
    if (g!==generation) return
    if (selected && !list.some(pc=>pc.id===selected.id)) clearRoom(true)
    if (!selected) {
      let recent=lastPc()
      if (recent?.retryUntil && recent.retryUntil<=Date.now()) {rememberPc(null);recent=null;missing=pcOff}
      const previous=recent && list.find(pc=>pc.id===recent.id || (recent.resumable!==false && recent.pc && pc.pc===recent.pc))
      if (previous) {choose(previous,true);return}
      if (recent) {
        missing=pcOff
        if (recent.resumable===false) rememberPc(null)
        else if (!recent.retryUntil) rememberPc({...recent,retryUntil:Date.now()+restartWindow})
      }
      accountView()
      showPCs(list)
      say(missing || (list.length?'연결할 PC를 골라 주세요.':'원격을 켠 PC가 없어요. 집 PC의 편집 화면에서 「원격 조작 받기」를 눌러 주세요.'))
      return
    }
    if (!connected) {
      const state=await rpc('join',{p_id:selected.id,p_label:(/iPhone|iPad/.test(navigator.userAgent)?'아이폰·아이패드':/Android/.test(navigator.userAgent)?'안드로이드':'웹')+' 브라우저'})
      if (!matches(g)) return
      if (state!=='connected') {
        if (state==='denied' || state==='occupied') {clearRoom();accountView();showPCs(list);say(state==='denied'?'집 PC에서 허용하지 않았어요.':'다른 휴대폰이 이 PC에 연결되어 있어요.')}
        else say('집 PC에서 「이 휴대폰 허용」을 눌러 주세요.')
        return
      }
      connected=true;$('pc-name').textContent=selected.label;$('editor').hidden=false;say('집 PC에 연결됐어요.');updateScreenUi();subscribe(g)
    } else if ([out,wake].some(room=>room?.state==='closed' || room?.state==='errored')) {
      say(reconnecting)
      stopLive(false)
      await closeChannels()
      if (!matches(g)) return
      subscribe(g)
    } else if (outputReady && $('status').textContent===reconnecting) {
      say('집 PC에 연결됐어요.')
    }
    if (Date.now()>=nextWatch && !document.hidden && viewEnabled) {nextWatch=Date.now()+10000;void watch()}
  } catch {if (g===generation && !missing) say(lastPc()?reconnecting:'집 PC와 연결을 확인하고 있어요.')}
  finally {busy=false;if(rerun){rerun=false;void refresh()}}
}

// ---- Fullscreen landscape viewer ----
function exitFullscreenMode() {
  const stage=$('screen-stage')
  stage.classList.remove('fullscreen-fallback')
  $('exit-fullscreen').hidden=true
  if (document.fullscreenElement===stage) void document.exitFullscreen().catch(()=>{})
  try { screen.orientation?.unlock?.() } catch { /* ignore */ }
}
async function enterFullscreenMode() {
  const stage=$('screen-stage'), video=$('live-video')
  if (document.fullscreenElement===stage || stage.classList.contains('fullscreen-fallback')) {
    exitFullscreenMode()
    return
  }
  if (typeof stage.requestFullscreen==='function') {
    try {
      await stage.requestFullscreen()
      $('exit-fullscreen').hidden=false
      try { await screen.orientation?.lock?.('landscape') } catch { /* not supported on all browsers */ }
      return
    } catch { /* fall through to CSS fullscreen */ }
  }
  if (!video.hidden && typeof video.webkitEnterFullscreen==='function') {
    try { video.webkitEnterFullscreen(); return } catch { /* fall through */ }
  }
  stage.classList.add('fullscreen-fallback')
  $('exit-fullscreen').hidden=false
  try { await screen.orientation?.lock?.('landscape') } catch { /* ignore */ }
}
document.addEventListener('fullscreenchange',()=>{
  const active=document.fullscreenElement===$('screen-stage')
  $('exit-fullscreen').hidden=!active && !$('screen-stage').classList.contains('fullscreen-fallback')
  if (!active) { try { screen.orientation?.unlock?.() } catch { /* ignore */ } }
})

// ---- UI event wiring ----
$('toggle-view').onclick=()=>{
  viewEnabled=!viewEnabled
  if (!viewEnabled) {
    watchConfirmed=false
    stopLive(true)
    $('preview').hidden=true
    void watch()
  } else {
    fallbackMode=false
    offerHadRelay=false
    updateScreenUi()
    void watch()
  }
}
$('toggle-sound').onclick=()=>{
  soundOn=!soundOn
  soundChosenByUser=true
  const video=$('live-video')
  video.muted=!soundOn
  void video.play().catch(()=>{})
  updateScreenUi()
}
$('retry-live').onclick=()=>{
  fallbackMode=false
  offerHadRelay=false
  $('retry-live').hidden=true
  updateScreenUi()
  void watch().then(()=>{ if (connected) maybeStartLive(generation) })
}
$('toggle-fullscreen').onclick=()=>{ void enterFullscreenMode() }
$('exit-fullscreen').onclick=()=>{ exitFullscreenMode() }

$('play-start').onclick=()=>{ void runPlay('start') }
$('play-back').onclick=()=>{ void runPlay('back5') }
$('play-toggle').onclick=()=>{ void runPlay('toggle') }
$('play-forward').onclick=()=>{ void runPlay('forward5') }

const seekAtPointer=event=>{
  if (!timeline) return
  const rect=$('timeline-strip').getBoundingClientRect()
  const x=Math.max(0,event.clientX-rect.left)
  const target=Math.max(0,Math.min(timeline.duration || 0,Number((x/pxPerSec).toFixed(3))))
  timeline={...timeline,time:target}
  updatePlaybackUi()
  void runEdit({action:'seek',time:target})
}
$('timeline-strip').onclick=event=>{
  if (event.target.closest('.tl-clip')) return
  seekAtPointer(event)
}
$('edit-split').onclick=()=>{ void runEdit({action:'split',clipId:selectedClipId}) }
$('edit-delete').onclick=()=>{
  if (!selectedClipId) return
  void runEdit({action:'delete',clipId:selectedClipId,ripple:rippleOn})
}
$('edit-ripple').onclick=()=>{
  rippleOn=!rippleOn
  updateEditControls()
}
$('edit-undo').onclick=()=>{ void runEdit({action:'undo'}) }
$('edit-redo').onclick=()=>{ void runEdit({action:'redo'}) }
$('caption-editor').onsubmit=async event=>{
  event.preventDefault()
  const text=$('caption-input').value
  if (!selectedClipId || !text.trim()) return
  await runEdit({action:'caption',clipId:selectedClipId,text})
}

$('login').onclick=async()=>{
  const {error}=await db.auth.signInWithOAuth({provider:'kakao',options:{redirectTo:location.origin+location.pathname}})
  if(error) say('카카오 로그인을 열지 못했어요.')
}
$('compose').onsubmit=async e=>{
  e.preventDefault()
  const field=$('words'), text=field.value.trim(), send=e.currentTarget.querySelector('button')
  if (!text || send.disabled) return
  send.disabled=true
  try {await command('chat',{text});if(field.value.trim()===text) field.value='';say('집 PC에 보냈어요.')}
  catch(err){say(err.message)}finally{send.disabled=false}
}
$('change').onclick=()=>{stopLive(true);void rpc('watch',{p_id:selected.id,p_on:false}).catch(()=>{});clearRoom();accountView();void refresh()}
$('back-to-pcs').onclick=()=>{clearRoom();accountView();void refresh()}
$('disconnect').onclick=async()=>{
  if (!confirm('이 휴대폰의 허용 기록을 지우고 로그아웃할까요? 다음에 연결할 때 PC에서 다시 허용해 주세요.')) return
  try {
    stopLive(true)
    await rpc('disconnect')
    clearRoom()
    const {error}=await db.auth.signOut({scope:'local'})
    if (error) throw error
    user=null;accountView()
  } catch {say('연결을 끊지 못했어요. 인터넷을 확인하고 다시 눌러 주세요.')}
}
document.addEventListener('visibilitychange',()=>{
  if (document.hidden) {
    watchConfirmed=false
    stopLive(true)
    void watch()
  } else {
    void watch()
    void refresh()
    void sync()
  }
})
window.addEventListener('online',()=>{void refresh();void sync()})
async function boot() {
  let exchangeFailed=false
  if (loginCode) {
    try {exchangeFailed=!!(await db.auth.exchangeCodeForSession(loginCode)).error}
    catch {exchangeFailed=true}
  }
  db.auth.onAuthStateChange((_event,session)=>{
    const id=session?.user.id ?? null, sid=sessionId(session?.access_token)
    if (id!==user || sid!==loginSession) clearRoom()
    user=id;loginSession=sid;accountView()
    if (user) {exchangeFailed=false;setTimeout(()=>void refresh(),0)}
    else if (exchangeFailed) say('로그인을 시작한 브라우저에서 다시 로그인해 주세요.')
  })
  setInterval(()=>{if(!document.hidden) void refresh()},4000)
}
void boot().catch(()=>{accountView();say('같은 브라우저에서 다시 로그인해 주세요.')})
