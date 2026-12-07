import {config} from './config.js'

const $ = id => document.getElementById(id)
const BUCKET = 'banner-images'
const PUBLIC_PATH = config.supabaseUrl + '/storage/v1/object/public/'
const OWN_PATH = PUBLIC_PATH + BUCKET + '/'
const LIMIT = 2 * 1024 * 1024
const types = {'image/png':'png', 'image/jpeg':'jpg', 'image/webp':'webp', 'image/gif':'gif'}
const slots = {
  start: {name:'프로그램을 켰을 때 큰 광고', size:[760,440], order:'오늘 아직 보지 않은 광고 중 맨 위의 한 개를 보여요.', guide:'편집 화면 위에 폭 420픽셀의 창이 떠요. 그림 높이는 최대 220픽셀이고 설명 글은 아래에 나와요.'},
  bar: {name:'편집 화면 맨 아래 띠', size:[288,88], order:'기간에 맞게 켜 둔 광고 중 맨 위의 한 개를 보여요.', guide:'높이 36픽셀의 띠예요. 그림 전체가 높이 22픽셀, 너비 최대 72픽셀 안에 들어가고 설명 글이 옆에 나와요.'},
  export: {name:'영상을 내보낼 때 광고', size:[336,208], order:'기간에 맞게 켜 둔 광고 중 맨 위의 한 개를 보여요.', guide:'내보내기 창에 그림이 84 × 52픽셀로 잘려 보이고 오른쪽에 설명 글이 나와요.'},
  home: {name:'홈 화면 가로 광고', size:[1200,300], order:'광고가 여러 개면 위에서부터 차례로 보여요.', guide:'홈의 가로 폭에 맞춰 가운데를 잘라 보여요. 미리 보기는 1040 × 144픽셀일 때예요. 창 높이에 따라 보이는 부분이 달라져요.'}
}
const savedNotice = '인터넷에 연결된 프로그램에는 최대 6시간 뒤에 반영돼요.'
const changed = '다른 화면에서 이 광고가 바뀌었어요. 목록을 다시 불러와 확인해 주세요.'
const loadFailed = '광고 목록을 불러오지 못했어요. 연결을 확인하고 다시 불러와 주세요.'
const number = new Intl.NumberFormat('ko-KR')
const client = globalThis.supabase?.createClient(config.supabaseUrl, config.anonKey, {auth:{
  flowType:'pkce', detectSessionInUrl:false, persistSession:true, autoRefreshToken:true, storageKey:'frevimo-ad-admin-auth'
}})
const query = new URLSearchParams(location.search)
const code = query.get('code')
let loginFailed = query.has('error') || new URLSearchParams(location.hash.slice(1)).has('error')
if (location.search || location.hash) history.replaceState(null,'',location.pathname)

let uid, epoch = 0, admin = false, busy = false, listRequest = 0
let ads = [], draft = null, chartDays = [], statsRequest = 0

function el(tag, text, css) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (css) node.className = css
  return node
}
function btn(text, action, css) {
  const node = el('button', text, css)
  node.type = 'button'
  node.addEventListener('click', action)
  return node
}
function notice(message = '', retry = false) {
  $('notice').textContent = message
  $('retry').hidden = !retry
}
function view(id) {
  for (const key of ['welcome','denied','catalog','editor']) $(key).hidden = key !== id
  $('top').hidden = id === 'denied'
  $('logout').hidden = !admin
}
function releaseDraft() {
  if (draft?.image) URL.revokeObjectURL(draft.image.url)
  draft = null
}
function clearUser() {
  epoch++
  listRequest++
  statsRequest++
  busy = false
  admin = false
  releaseDraft()
  ads = []
  chartDays = []
  $('ad-form').reset()
  for (const id of ['delete-dialog','stats-dialog']) if ($(id).open) $(id).close()
  for (const id of ['groups','preview','totals','days','stats-name','delete-name','file-info','copy-result']) $(id).replaceChildren()
  $('member-id').value = ''
  view(null)
}
function errorText(error, fallback) {
  if (error?.message === 'ad_changed') return changed
  if (error?.message === 'image_missing') return '저장된 그림을 찾지 못했어요. 그림을 다시 골라 주세요.'
  if (error?.code === '42501') return '운영 권한을 확인할 수 없어요. 화면을 다시 열어 주세요.'
  return fallback
}
function untilDone(request) { return request.abortSignal(AbortSignal.timeout(20000)) }
async function rpc(name, args = {}) {
  const {data,error} = await untilDone(client.rpc(name,args))
  if (error) throw error
  return data
}
async function loadList() {
  const current = ++listRequest
  const rows = []
  const page = 200
  for (let from = 0; ; from += page) {
    const request = client.rpc('banner_admin_list').order('slot').order('sort').order('id').range(from,from+page-1)
    const {data,error} = await untilDone(request)
    if (current !== listRequest || !admin) return
    if (error) throw error
    rows.push(...data)
    if (data.length < page) break
  }
  ads = rows
  renderList()
}
async function authorize() {
  const current = epoch
  if (!uid) {
    view('welcome')
    notice(loginFailed ? '로그인을 시작한 브라우저에서 다시 로그인해 주세요.' : '')
    return
  }
  try {
    const allowed = await rpc('is_banner_admin')
    if (current !== epoch) return
    if (allowed !== true) {
      clearUser()
      $('member-id').value = uid
      view('denied')
      notice()
      return
    }
    admin = true
    view('catalog')
    notice('광고를 불러오고 있어요.')
    await loadList()
    if (current === epoch) notice()
  } catch (error) {
    if (current === epoch) notice(errorText(error,admin ? loadFailed : '운영 권한을 확인하지 못했어요. 다시 불러와 주세요.'),true)
  }
}
async function boot() {
  if (!client) { notice('화면을 열지 못했어요. 다시 불러와 주세요.',true); return }
  if (code) {
    try { loginFailed = !!(await client.auth.exchangeCodeForSession(code)).error }
    catch { loginFailed = true }
  }
  client.auth.onAuthStateChange((_event,session) => {
    const next = session?.user.id ?? null
    if (next === uid) return
    uid = next
    clearUser()
    notice('로그인을 확인하고 있어요.')
    setTimeout(() => { void authorize() },0)
  })
}
$('login').onclick = async () => {
  try {
    const {error} = await client.auth.signInWithOAuth({provider:'kakao',options:{redirectTo:location.origin+location.pathname}})
    if (error) throw error
  } catch { notice('카카오 로그인을 열지 못했어요. 다시 눌러 주세요.') }
}
$('logout').onclick = async () => {
  if (busy) return
  const {error} = await client.auth.signOut({scope:'local'})
  if (error) notice('로그아웃하지 못했어요. 다시 눌러 주세요.')
}
$('retry').onclick = () => { if (!client) location.reload(); else void authorize() }
$('reload-list').onclick = () => { if (!busy) void authorize() }
document.addEventListener('visibilitychange',async () => {
  if (document.hidden || !uid || busy) return
  const current = epoch
  try {
    const allowed = await rpc('is_banner_admin')
    if (current === epoch && allowed !== admin) await authorize()
  } catch { /* 직접 새로고침하면 연결 상태를 안내한다. */ }
})
$('copy-id').onclick = async () => {
  try { await navigator.clipboard.writeText($('member-id').value); $('copy-result').textContent = '복사했어요.' }
  catch { $('member-id').select(); $('copy-result').textContent = '선택한 회원 번호를 길게 누르거나 복사 키를 눌러 주세요.' }
}

function kday(value) {
  if (!value) return ''
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time+9*3600000).toISOString().slice(0,10) : ''
}
function dateValue(id, key) {
  const day = $(id).value
  if (!day) return null
  const original = draft.row?.[key]
  if (day === kday(original)) return original
  return day + (id === 'starts' ? 'T00:00:00' : 'T23:59:59.999999') + '+09:00'
}
function state(row) {
  if (!row.active) return ['off','꺼짐']
  if (Date.parse(row.starts_at) > Date.now()) return ['scheduled','예약됨']
  if (Date.parse(row.ends_at) < Date.now()) return ['ended','기간 끝남']
  return ['live','나가는 중']
}
function period(row) {
  const start = kday(row.starts_at), end = kday(row.ends_at)
  if (start && end) return start+' ~ '+end
  return start ? start+'부터' : end ? end+'까지' : '기간 제한 없음'
}
function mini(slot) {
  const node = el('span',undefined,'slot-mini m-'+slot)
  node.setAttribute('aria-hidden','true')
  return node
}
function publicPicture(url) {
  try {
    const parsed = new URL(url)
    return parsed.href.startsWith(PUBLIC_PATH) && !parsed.username && !parsed.password ? parsed.href : ''
  } catch { return '' }
}
function thumb(row) {
  const fallback = el('span','그림','thumb fallback')
  const url = publicPicture(row.image_url)
  if (!url) return fallback
  const node = el('img',undefined,'thumb')
  node.alt = row.title
  node.loading = 'lazy'
  node.onerror = () => node.replaceWith(fallback)
  node.src = url
  return node
}
function metric(label, value) {
  const wrap = el('div')
  wrap.append(el('dt',label),el('dd',value))
  return wrap
}
function adRow(row, group, i) {
  const item = el('article',undefined,'ad-row')
  const info = el('div',undefined,'row-info')
  const [status,label] = state(row)
  info.append(btn(row.memo,() => showStats(row),'row-name'), el('span',label,'state '+status), el('span',period(row),'period'))
  const metrics = el('dl',undefined,'row-metrics')
  const rate = row.views ? (100*row.clicks/row.views).toLocaleString('ko-KR',{maximumFractionDigits:1})+'%' : '—'
  metrics.append(metric('본 횟수',number.format(row.views)),metric('누른 횟수',number.format(row.clicks)),metric('누른 비율',rate))
  const actions = el('div',undefined,'row-actions')
  for (const step of [-1,1]) {
    const neighbor = group[i+step]
    const move = btn(step < 0 ? '↑' : '↓',() => changeList(() => rpc('banner_admin_move',{p_id:row.id,p_neighbor:neighbor.id,p_step:step}),'순서를 바꿨어요.'))
    move.setAttribute('aria-label', step < 0 ? '위로' : '아래로')
    move.title = move.getAttribute('aria-label')
    move.disabled = !neighbor
    actions.append(move)
  }
  actions.append(btn(row.active ? '끄기' : '켜기',() => changeList(() => changeRow(row,'toggle'), row.active ? '광고를 껐어요.' : '광고를 켰어요.')), btn('고치기',() => openForm(row.slot,row)))
  item.append(thumb(row),info,metrics,actions)
  return item
}
function renderList() {
  const groups = []
  for (const [slot,setting] of Object.entries(slots)) {
    const group = ads.filter(row => row.slot === slot)
    const section = el('section',undefined,'group')
    section.dataset.slot = slot
    const head = el('div',undefined,'group-head'), title = el('h2',setting.name)
    title.append(el('small',group.length+'개'))
    head.append(mini(slot),title,btn('여기에 올리기',() => openForm(slot)))
    section.append(head)
    if (group.length) {
      section.append(el('p',setting.order,'order-hint'),...group.map((row,i) => adRow(row,group,i)))
    } else section.append(el('p','이 자리에 등록된 광고가 없어요.','empty'))
    groups.push(section)
  }
  $('groups').replaceChildren(...groups)
  $('live-count').textContent = number.format(ads.filter(row => state(row)[0] === 'live').length)+'개'
  $('all-views').textContent = number.format(ads.reduce((sum,row) => sum+Number(row.views),0))
  $('all-clicks').textContent = number.format(ads.reduce((sum,row) => sum+Number(row.clicks),0))
}
let lastStates = ''
setInterval(() => {
  if (document.hidden || $('catalog').hidden || busy) return
  const next = ads.map(row => state(row)[0]).join(',')
  if (lastStates !== next) { lastStates = next; renderList() }
},60000)

async function changeRow(row, action) {
  const table = client.from('banners')
  const request = action === 'delete' ? table.delete() : table.update({active:!row.active})
  const {data,error} = await untilDone(request.eq('id',row.id).eq('admin_revision',row.admin_revision).select('id'))
  if (error) throw error
  if (data.length !== 1) throw new Error('ad_changed')
}
async function afterWrite(message,current) {
  if (current !== epoch) return
  const leavingForm = !$('editor').hidden
  view('catalog')
  notice(message)
  if (leavingForm) window.scrollTo(0,0)
  try { await loadList() }
  catch { if (current === epoch) notice(message+' '+loadFailed,true) }
}
async function changeList(operation,message) {
  if (busy || !admin) return
  const current = epoch
  busy = true
  try {
    await operation()
    await afterWrite(message+' '+savedNotice,current)
  } catch (error) {
    if (current === epoch) notice(errorText(error,'변경 결과를 확인하지 못했어요. 목록을 다시 불러와 주세요.'),true)
  } finally { if (current === epoch) busy = false }
}

for (const [slot,setting] of Object.entries(slots)) {
  const label = el('label',undefined,'slot-choice')
  const input = el('input')
  input.type = 'radio'; input.name = 'slot'; input.value = slot
  input.onchange = renderPreview
  label.append(input,mini(slot),el('span',setting.name))
  $('slot-options').append(label)
}
function slotValue() { return $('ad-form').elements.slot.value }
function openForm(slot,row = null) {
  if (busy || !admin) return
  releaseDraft()
  $('ad-form').reset()
  draft = {id:row?.id || crypto.randomUUID(),row,image:null,fileTicket:0,reading:false,fileIssue:false,existingSize:null}
  $('form-heading').textContent = row ? '광고 고치기' : '광고 올리기'
  $('ad-form').elements.slot.value = slot
  $('memo').value = row?.memo || ''
  $('title').value = row?.title || ''
  $('link').value = row?.link_url || ''
  $('starts').value = kday(row?.starts_at)
  $('ends').value = kday(row?.ends_at)
  $('active').checked = row?.active ?? false
  $('file-info').textContent = row ? '기존 그림을 쓰고 있어요. 바꾸려면 새 그림을 고르세요.' : ''
  $('file-info').classList.remove('warning')
  $('form-error').textContent = ''
  $('save').disabled = false
  $('delete-open').hidden = !row
  notice()
  view('editor')
  renderPreview()
  window.scrollTo(0,0)
  $('memo').focus({preventScroll:true})
}
$('add').onclick = () => openForm('start')
function ownKey(url) {
  if (!url?.startsWith(OWN_PATH)) return ''
  const key = url.slice(OWN_PATH.length)
  return /^[\da-f-]{36}-\d{1,7}\.(png|jpg|gif|webp)$/.test(key) ? key : ''
}
async function removeImage(url) {
  const key = ownKey(url)
  if (!key) return ''
  try {
    const {error} = await client.storage.from(BUCKET).remove([key])
    if (!error) return ''
  } catch { /* 이미 저장한 광고 결과는 유지한다. */ }
  return ' 쓰지 않는 그림이 남았을 수 있어요.'
}
async function cancelForm() {
  if (busy || !draft) return
  const image = draft.image
  const current = epoch
  releaseDraft()
  view('catalog')
  notice()
  window.scrollTo(0,0)
  if (image?.uploaded && !image.uncertain) {
    const message = await removeImage(image.publicUrl)
    if (current === epoch && message) notice(message.trim())
  }
}
$('cancel').onclick = cancelForm
$('back').onclick = cancelForm
$('title').oninput = renderPreview
$('ad-form').addEventListener('input',() => { $('form-error').textContent = '' })
function updateGuide() {
  const slot = slots[slotValue()], [w,h] = slot.size
  const size = draft.image?.size || draft.existingSize
  let message = '권장 그림 크기 '+w+' × '+h+'픽셀'
  if (size) {
    const [width,height] = size
    const different = Math.abs((width/height)/(w/h)-1) > 0.1
    if (different || width < w || height < h) message += ' · '+(different ? '권장 비율과 달라요.' : '권장 크기보다 작아요.')+' 미리 보기를 확인해 주세요.'
  }
  $('size-note').textContent = message
}
function renderPreview() {
  if (!draft) return
  const slot = slotValue(), current = draft
  const source = draft.image?.url || publicPicture(draft.row?.image_url)
  const title = $('title').value.trim() || '그림 설명 글'
  const box = el('div',undefined,'mock mock-'+slot)
  const unavailable = () => el('span','이 그림은 편집기에서 확인해 주세요.','mock-picture unavailable')
  const pic = source ? el('img',undefined,'mock-picture') : draft.row ? unavailable() : el('div',undefined,'mock-picture picture-empty')
  if (source) {
    pic.alt = title
    pic.onload = () => {
      if (current === draft && !draft.image) { draft.existingSize = [pic.naturalWidth,pic.naturalHeight]; updateGuide() }
    }
    pic.onerror = () => pic.replaceWith(unavailable())
    pic.src = source
  }
  const badge = el('span','광고','mock-label'), caption = el('span',title,'mock-title'), arrow = el('span','↗','mock-arrow')
  const line = el('div',undefined,'mock-line'), footer = el('div',undefined,'mock-caption')
  if (slot === 'start') {
    const head = el('div',undefined,'mock-tools'), link = el('div',undefined,'mock-link'), tools = el('div',undefined,'mock-tools')
    head.append(badge,el('span','×'))
    footer.append(caption,arrow); link.append(pic,footer)
    tools.append(el('span','오늘은 그만 보기'),el('span','닫기','mock-pill'))
    box.append(head,link,tools)
  } else if (slot === 'bar') {
    box.append(badge,pic,caption,arrow,el('span','⌄ 접기','mock-pill'))
  } else if (slot === 'export') {
    line.append(pic,caption,arrow); box.append(badge,line)
  } else {
    footer.append(caption,arrow); box.append(pic,badge,footer)
    const others = ads.filter(row => row.id !== draft.id && row.slot === 'home' && state(row)[0] === 'live')
    if (others.length) box.append(el('span','●'+' ○'.repeat(others.length),'mock-dots'))
  }
  $('preview').replaceChildren(box)
  $('preview-name').textContent = slots[slot].name
  $('slot-guide').textContent = slots[slot].guide
  updateGuide()
}

function sniff(b) {
  if (b.length < 12) return ''
  if ([137,80,78,71,13,10,26,10].every((v,i) => b[i] === v)) return 'image/png'
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg'
  const signature = String.fromCharCode(...b)
  if (/^GIF8[79]a/.test(signature)) return 'image/gif'
  if (signature.startsWith('RIFF') && signature.slice(8,12) === 'WEBP') return 'image/webp'
  return ''
}
async function chooseFile(file) {
  if (!file || !draft || busy) return
  const current = draft, ticket = ++current.fileTicket
  const previous = current.image
  current.image = null
  current.reading = true
  current.fileIssue = false
  $('save').disabled = true
  $('file-info').classList.remove('warning')
  $('file-info').textContent = '그림을 확인하고 있어요.'
  $('form-error').textContent = ''
  if (previous) {
    URL.revokeObjectURL(previous.url)
    if (previous.uploaded && !previous.uncertain) void removeImage(previous.publicUrl)
  }
  let objectUrl
  try {
    if (file.size > LIMIT) throw readableError('그림은 2MB 이하로 골라 주세요.')
    const mime = sniff(new Uint8Array(await file.slice(0,12).arrayBuffer()))
    if (!mime || (file.type && mime !== file.type.toLowerCase())) throw readableError('파일 내용과 형식을 확인해 주세요. PNG, JPG, WEBP, GIF 그림만 올릴 수 있어요.')
    const blob = file.slice(0,file.size,mime)
    objectUrl = URL.createObjectURL(blob)
    const decoded = new Image()
    decoded.src = objectUrl
    try { await decoded.decode() } catch { throw readableError('열 수 없는 그림이에요. 다른 그림을 골라 주세요.') }
    if (draft !== current || ticket !== current.fileTicket) return
    const size = [decoded.naturalWidth,decoded.naturalHeight]
    const key = crypto.randomUUID()+'-'+file.size+'.'+types[mime]
    current.image = {blob,mime,key,size,url:objectUrl,publicUrl:client.storage.from(BUCKET).getPublicUrl(key).data.publicUrl}
    objectUrl = null
    $('file-info').textContent = file.name+' · '+size.join(' × ')+'픽셀'
  } catch (error) {
    if (draft !== current || ticket !== current.fileTicket) return
    current.fileIssue = true
    $('file-info').classList.add('warning')
    $('file-info').textContent = error.forUser ? error.message : '그림을 읽지 못했어요. 다시 골라 주세요.'
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    if (draft === current && ticket === current.fileTicket) {
      current.reading = false
      $('save').disabled = false
      renderPreview()
    }
  }
}
$('picture').onchange = event => {
  const file = event.target.files[0]
  event.target.value = ''
  void chooseFile(file)
}
const drop = $('drop-zone')
for (const name of ['dragenter','dragover','dragleave','drop']) drop.addEventListener(name,event => {
  event.preventDefault()
  drop.classList.toggle('dragging',name === 'dragenter' || name === 'dragover')
  if (name === 'drop') void chooseFile(event.dataTransfer.files[0])
})

function readableError(message) {
  const error = new Error(message)
  error.forUser = true
  return error
}
function invalid(id,message) {
  const field = $(id)
  field.focus()
  throw readableError(message)
}
function formValues() {
  const memo = $('memo').value.trim(), title = $('title').value.trim()
  if (!memo) invalid('memo','운영자만 볼 광고 이름을 써 주세요.')
  if (draft.fileIssue || (!draft.image && !draft.row)) invalid('picture','올릴 수 있는 그림을 골라 주세요.')
  if (!title) invalid('title','프로그램에 보일 그림 설명 글을 써 주세요.')
  let link
  try { link = new URL($('link').value.trim()) } catch { /* 주소를 적는 칸 아래에 안내한다. */ }
  if (link?.protocol !== 'https:') invalid('link','https://로 시작하는 주소를 적어 주세요.')
  if ($('starts').validity.badInput || $('ends').validity.badInput) invalid('starts','날짜를 끝까지 입력해 주세요.')
  const starts = dateValue('starts','starts_at'), ends = dateValue('ends','ends_at')
  if (starts && ends && Date.parse(starts) > Date.parse(ends)) invalid('ends','끝 날짜를 시작 날짜와 같거나 뒤로 골라 주세요.')
  return {p_id:draft.id,p_revision:draft.row?.admin_revision ?? null,p_slot:slotValue(),p_memo:memo,p_title:title,
    p_image_url:draft.image?.publicUrl || draft.row.image_url,p_link_url:link.href,p_active:$('active').checked,p_starts_at:starts,p_ends_at:ends}
}
async function upload(image) {
  if (image.uploaded) return
  const {error} = await client.storage.from(BUCKET).upload(image.key,image.blob,{contentType:image.mime,upsert:false})
  // 같은 초안이 응답을 잃고 다시 올렸다면 SQL이 완성된 파일의 이름·형식·크기를 재확인한다.
  if (error && error.status !== 409 && !['409','Duplicate','ResourceAlreadyExists'].includes(error.statusCode)) throw error
  image.uploaded = true
}
function sameSaved(row,p) {
  return row && row.slot === p.p_slot && row.memo === p.p_memo && row.title === p.p_title &&
    row.image_url === p.p_image_url && row.link_url === p.p_link_url && row.active === p.p_active &&
    Object.is(Date.parse(row.starts_at),Date.parse(p.p_starts_at)) &&
    Object.is(Date.parse(row.ends_at),Date.parse(p.p_ends_at))
}
function lockForm(on) {
  $('ad-form').inert = on
  $('back').disabled = on
  $('save').disabled = on
}
$('ad-form').onsubmit = async event => {
  event.preventDefault()
  if (busy || !admin || !draft || draft.reading) return
  const current = epoch, editing = draft
  $('form-error').textContent = ''
  let values
  try { values = formValues() } catch (error) {
    $('form-error').textContent = error.forUser ? error.message : '입력한 내용을 확인해 주세요.'
    return
  }
  busy = true
  lockForm(true)
  try {
    if (editing.image) await upload(editing.image)
    if (current !== epoch) return
    try { await rpc('banner_admin_save',values) } catch (error) {
      if (editing.image && !['P0001','23505','23514','42501'].includes(error.code)) editing.image.uncertain = true
      const {data:row} = await untilDone(client.rpc('banner_admin_list').eq('id',editing.id).maybeSingle())
      if (!sameSaved(row,values)) throw error
    }
    if (current !== epoch) return
    const oldUrl = editing.row?.image_url
    const cleanup = oldUrl && oldUrl !== values.p_image_url ? await removeImage(oldUrl) : ''
    if (current !== epoch) return
    releaseDraft()
    await afterWrite('광고를 저장했어요. '+savedNotice+cleanup,current)
  } catch (error) {
    if (current === epoch) $('form-error').textContent = errorText(error,'저장 결과를 확인하지 못했어요. 연결을 확인하고 다시 저장하거나 목록을 확인해 주세요.')
  } finally {
    if (current === epoch) busy = false
    lockForm(false)
  }
}
$('delete-open').onclick = () => {
  if (busy || !draft?.row) return
  $('delete-name').textContent = draft.row.memo
  $('delete-error').textContent = ''
  $('delete-dialog').showModal()
}
$('keep').onclick = () => { if (!busy) $('delete-dialog').close() }
$('delete-dialog').addEventListener('cancel',event => { if (busy) event.preventDefault() })
$('delete').onclick = async () => {
  if (busy || !draft?.row || !admin) return
  const current = epoch, row = draft.row, pending = draft.image
  busy = true
  $('delete').disabled = true
  try {
    await changeRow(row,'delete')
    if (current !== epoch) return
    let cleanup = await removeImage(row.image_url)
    if (pending?.uploaded && !pending.uncertain) cleanup += await removeImage(pending.publicUrl)
    if (current !== epoch) return
    $('delete-dialog').close()
    releaseDraft()
    await afterWrite('광고를 지웠어요. '+savedNotice+cleanup,current)
  } catch (error) {
    if (current === epoch) $('delete-error').textContent = errorText(error,'삭제 결과를 확인하지 못했어요. 목록을 다시 불러와 주세요.')
  } finally { if (current === epoch) busy = false; $('delete').disabled = false }
}

function statRow(label,data) {
  const tr = el('tr')
  const th = el('th',label)
  th.scope = 'row'
  tr.append(th,el('td',number.format(data.views)),el('td',number.format(data.clicks)),el('td',number.format(data.viewers)))
  return tr
}
async function showStats(row) {
  if (busy || !admin) return
  const order = ++statsRequest
  $('stats-name').textContent = row.memo
  $('stats-body').hidden = true
  $('day-details').open = false
  $('stats-status').textContent = '통계를 불러오고 있어요.'
  $('stats-dialog').showModal()
  try {
    const stats = await rpc('banner_admin_stats',{p_banner_id:row.id})
    if (order !== statsRequest) return
    chartDays = stats.days
    $('totals').replaceChildren(statRow('전체',stats.total),statRow('최근 7일',stats.week))
    $('days').replaceChildren(...chartDays.slice().reverse().map(day => statRow(day.date,day)))
    $('stats-body').hidden = false
    $('stats-status').textContent = ''
    drawChart()
  } catch (error) {
    if (order === statsRequest) $('stats-status').textContent = errorText(error,'통계를 불러오지 못했어요. 닫은 뒤 다시 눌러 주세요.')
  }
}
$('stats-close').onclick = () => $('stats-dialog').close()
$('stats-dialog').addEventListener('close',() => { statsRequest++; chartDays = [] })
function drawChart() {
  const canvas = $('chart'), width = canvas.clientWidth, height = canvas.clientHeight
  if (!chartDays.length || !width || !height) return
  const scale = window.devicePixelRatio || 1
  canvas.width = Math.round(width*scale); canvas.height = Math.round(height*scale)
  const ctx = canvas.getContext('2d')
  ctx.scale(scale,scale)
  ctx.font = '11px "Malgun Gothic", sans-serif'
  const peak = Math.max(1,...chartDays.map(d => Math.max(d.views,d.clicks)))
  const left = Math.ceil(ctx.measureText(number.format(peak)).width)+9, bottom = height-22, top = 12
  ctx.fillStyle = '#b7b9c2'
  ctx.fillText(number.format(peak),0,top+4); ctx.fillText('0',0,bottom+3)
  ctx.fillStyle = '#46474d'
  for (const y of [top,(top+bottom)/2,bottom]) ctx.fillRect(left,y,width-left,1)
  const step = (width-left)/chartDays.length
  chartDays.forEach((day,i) => {
    const x = left+i*step, barWidth = Math.max(1,step*.34)
    for (const [j,key,color] of [[0,'views','#e9bf7d'],[1,'clicks','#8bb9dc']]) {
      const h = Number(day[key])/peak*(bottom-top)
      ctx.fillStyle = color
      if (h > 0) ctx.fillRect(x+step*.1+j*barWidth,bottom-Math.max(1,h),barWidth,Math.max(1,h))
    }
    if (i === 0 || i === 14 || i === chartDays.length-1) {
      ctx.fillStyle = '#b7b9c2'; ctx.textAlign = i === 0 ? 'left' : i === 14 ? 'center' : 'right'
      ctx.fillText(day.date.slice(5).replace('-','/'),i === chartDays.length-1 ? width : x,height-3)
    }
  })
}
new ResizeObserver(drawChart).observe($('chart'))
void boot().catch(() => { notice('화면을 열지 못했어요. 다시 불러와 주세요.',true) })
