import {config} from './config.js'

const $ = id => document.getElementById(id)
const say = message => { $('status').textContent=message }
const loginCode=new URLSearchParams(location.search).get('code')
if (location.search || location.hash) history.replaceState(null,'',location.pathname)
const el = (tag,text) => {const node=document.createElement(tag); if (text!==undefined) node.textContent=text; return node}
const button = (text,action) => {const b=el('button',text); b.type='button'; b.onclick=action; return b}
// Install the configured HTTP and WebSocket origins before loading the SDK or reading a session.
const backend=new URL(config.supabaseUrl)
if (backend.protocol!=='https:' && !(backend.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(backend.hostname))) {
  say('프레비모 서버 주소를 확인해 주세요.')
  throw new Error('Invalid server address')
}
const policy=el('meta')
policy.httpEquiv='Content-Security-Policy'
policy.content=$('page-policy').content+`; default-src 'none'; connect-src ${backend.origin} ${backend.origin.replace(/^http/,'ws')}`
document.head.append(policy)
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
let user=null, loginSession=null, selected=null, connected=false, generation=0, out=null, wake=null, outputReady=false
let seq=0, busy=false, rerun=false, syncPending=false, listCache='', nextWatch=0
const shown=new Map()
const matches=g=>g===generation && !!selected
const lastPcKey='frevimo-remote-last-pc'
const reconnecting='집 PC와 다시 잇는 중이에요.'
const pcOff='집 PC의 원격 조작이 꺼져 있어요. PC에서 「원격 조작 받기」를 켜 주세요.'
const restartWindow=90000
let remembered=null, missing=''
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
  out=null;wake=null;outputReady=false
  return Promise.allSettled(rooms.map(room=>db.removeChannel(room)))
}
function clearRoom(keepPc=false) {
  generation++
  missing=''
  if (!keepPc && loginSession) rememberPc(null)
  selected=null; connected=false; seq=0; syncPending=false; nextWatch=0
  void closeChannels()
  shown.clear(); $('chat').replaceChildren()
  $('preview').removeAttribute('src'); $('preview').hidden=true; $('preview-caption').textContent='편집 화면을 기다리고 있어요.'
  $('editor').hidden=true; if (!keepPc) $('words').value=''
  $('pcs').replaceChildren();listCache=''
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
async function sync() {
  const g=generation
  if (!outputReady || syncPending || !connected) return
  syncPending=true
  try {await command('sync',{})} catch {if(matches(g)) say('최근 대화를 다시 받는 중이에요.')}
  finally {if(matches(g)) syncPending=false}
}
async function watch() {
  if (!connected || !selected) return
  const g=generation
  try {
    await rpc('watch',{p_id:selected.id,p_on:!document.hidden})
    if (matches(g) && wake?.state==='joined') void wake.send({type:'broadcast',event:'wake',payload:{}})
  } catch {if(matches(g)) void refresh()}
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
  wake=db.channel('fr:wake:'+lease,roomOptions).subscribe()
  const room=db.channel('fr:out:'+lease,roomOptions)
  out=room
  out.on('broadcast',{event:'*'},({event,payload:p})=>{
    if (!matches(g) || room!==out || p?.v!==1 || p.lease!==lease) return
    if (event==='closed') {clearRoom();missing='집 PC에서 이 휴대폰의 연결을 끊었어요.';accountView();say(missing);return}
    if (event==='reconnecting') {
      rememberPc({...selected,retryUntil:Date.now()+restartWindow})
      clearRoom(true);accountView();say(reconnecting);return
    }
    if (event==='picture') {
      if (document.hidden || typeof p.data!=='string' || p.data.length>43700 || !/^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(p.data)) return
      $('preview').src='data:image/jpeg;base64,'+p.data; $('preview').hidden=false
      $('preview-caption').textContent='편집 화면 · '+new Date().toLocaleTimeString('ko-KR');return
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
    if (outputReady) {say('집 PC에 연결됐어요.');void sync();void watch()}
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
      connected=true;$('pc-name').textContent=selected.label;$('editor').hidden=false;say('집 PC에 연결됐어요.');subscribe(g)
    } else if ([out,wake].some(room=>room?.state==='closed' || room?.state==='errored')) {
      say(reconnecting)
      await closeChannels()
      if (!matches(g)) return
      subscribe(g)
    } else if (outputReady && $('status').textContent===reconnecting) {
      say('집 PC에 연결됐어요.')
    }
    if (Date.now()>=nextWatch && !document.hidden) {nextWatch=Date.now()+10000;void watch()}
  } catch {if (g===generation && !missing) say(lastPc()?reconnecting:'집 PC와 연결을 확인하고 있어요.')}
  finally {busy=false;if(rerun){rerun=false;void refresh()}}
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
$('change').onclick=()=>{void rpc('watch',{p_id:selected.id,p_on:false}).catch(()=>{});clearRoom();accountView();void refresh()}
$('back-to-pcs').onclick=()=>{clearRoom();accountView();void refresh()}
$('disconnect').onclick=async()=>{
  if (!confirm('이 휴대폰의 허용 기록을 지우고 로그아웃할까요? 다음에 연결할 때 PC에서 다시 허용해 주세요.')) return
  try {
    await rpc('disconnect')
    clearRoom()
    const {error}=await db.auth.signOut({scope:'local'})
    if (error) throw error
    user=null;accountView()
  } catch {say('연결을 끊지 못했어요. 인터넷을 확인하고 다시 눌러 주세요.')}
}
document.addEventListener('visibilitychange',()=>{void watch();if (!document.hidden) {void refresh();void sync()}})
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
