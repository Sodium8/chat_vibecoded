const $ = (selector) => document.querySelector(selector);
const welcome = $('#welcome');
const chat = $('#chat');
const messages = $('#messages');
const userList = $('#user-list');
const palette = [['#e5f4ed','#438767'],['#ffeadc','#bf7752'],['#e9e8fb','#7065bc'],['#e2effb','#5582ad'],['#fff0d9','#b1843d'],['#fbe7ef','#b35e7d']];
let state = { id: localStorage.getItem('openchat-id') || crypto.randomUUID(), name: localStorage.getItem('openchat-name') || '' };
let source;
const colorFor = (text) => palette[[...text].reduce((n,c)=>n+c.charCodeAt(0),0)%palette.length];
const initials = (name) => [...name.trim()][0]?.toUpperCase() || '?';
function post(url, body) { return fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(async r=>{const data=await r.json();if(!r.ok)throw new Error(data.error||'Something went wrong.');return data;}); }
function updateUsers(names) {
  $('#people-count').textContent = names.length;
  $('#room-count').textContent = `${names.length} ${names.length===1?'person':'people'} hanging out`;
  userList.replaceChildren();
  names.forEach(name=>{const [bg,fg]=colorFor(name);const row=document.createElement('div');row.className='person';const avatar=document.createElement('span');avatar.className='person-avatar';avatar.style.background=bg;avatar.style.color=fg;avatar.textContent=initials(name);const label=document.createElement('span');label.textContent=name;const dot=document.createElement('i');dot.className='person-dot';row.append(avatar,label,dot);userList.append(row);});
}
function addMessage(item) {
  $('#empty-state')?.remove();
  if(item.kind==='notice'){const note=document.createElement('div');note.className='notice';note.textContent=item.text;messages.append(note);messages.scrollTop=messages.scrollHeight;return;}
  const mine=item.userId===state.id;
  const row=document.createElement('article');row.className=`message${mine?' mine':''}`;
  const [bg,fg]=colorFor(item.name);
  const avatar=document.createElement('div');avatar.className='message-avatar';avatar.style.background=bg;avatar.style.color=fg;avatar.textContent=initials(item.name);
  const content=document.createElement('div');content.className='message-content';
  const meta=document.createElement('div');meta.className='message-meta';
  const name=document.createElement('b');name.textContent=mine?'You':item.name;
  const time=document.createElement('time');time.textContent=new Date(item.time).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
  const bubble=document.createElement('div');bubble.className='bubble';bubble.textContent=item.text;
  meta.append(name,time);content.append(meta,bubble);row.append(avatar,content);messages.append(row);messages.scrollTop=messages.scrollHeight;
}
function listen() {
  source?.close(); source=new EventSource('/api/events');
  source.addEventListener('message',event=>addMessage(JSON.parse(event.data)));
  source.addEventListener('users',event=>updateUsers(JSON.parse(event.data)));
  source.onopen=()=>{$('#top-status').textContent='The Lounge is live';};
  source.onerror=()=>{$('#top-status').textContent='Reconnecting…';};
  clearInterval(window.openChatHeartbeat);
  window.openChatHeartbeat=setInterval(()=>post('/api/ping',{id:state.id}).catch(()=>{}),30000);
}
async function enter(name) {
  const joined=await post('/api/join',{id:state.id,name});
  state={id:joined.id,name:joined.name};localStorage.setItem('openchat-id',state.id);localStorage.setItem('openchat-name',state.name);
  welcome.classList.add('hidden');chat.classList.remove('hidden');updateUsers(joined.users);
  const initial=await fetch('/api/state').then(r=>r.json());messages.replaceChildren();
  const divider=document.createElement('div');divider.className='day-divider';const title=document.createElement('span');title.textContent='THE LOUNGE';divider.append(title);messages.append(divider);
  if(initial.messages.length)initial.messages.forEach(addMessage);else{const empty=document.createElement('div');empty.id='empty-state';empty.className='empty-state';empty.innerHTML='<div class="empty-bubble">✳</div><b>It\'s nice and quiet in here.</b><span>Break the ice and say hello 👋</span>';messages.append(empty);}
  listen();$('#message-input').focus();
}
$('#join-form').addEventListener('submit',async e=>{e.preventDefault();const button=e.currentTarget.querySelector('button');const error=$('#join-error');error.textContent='';button.disabled=true;try{await enter($('#username').value);}catch(err){error.textContent=err.message;}finally{button.disabled=false;}});
$('#message-form').addEventListener('submit',async e=>{e.preventDefault();const input=$('#message-input');const text=input.value.trim();if(!text)return;try{await post('/api/messages',{id:state.id,text});input.value='';input.style.height='auto';}catch(err){$('#top-status').textContent=err.message;}});
$('#message-input').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();$('#message-form').requestSubmit();}});
$('#message-input').addEventListener('input',e=>{e.target.style.height='auto';e.target.style.height=`${Math.min(e.target.scrollHeight,120)}px`;});
$('#leave-button').addEventListener('click',async()=>{source?.close();clearInterval(window.openChatHeartbeat);try{await post('/api/leave',{id:state.id});}catch{}localStorage.removeItem('openchat-id');localStorage.removeItem('openchat-name');state={id:crypto.randomUUID(),name:''};chat.classList.add('hidden');welcome.classList.remove('hidden');$('#username').value='';$('#top-status').textContent='A little room for everyone';});
if(state.name)enter(state.name).catch(()=>{localStorage.removeItem('openchat-id');localStorage.removeItem('openchat-name');state={id:crypto.randomUUID(),name:''};});
