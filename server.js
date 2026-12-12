const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createClient } = require('@libsql/client');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const LEGACY_LOG = path.join(DATA_DIR, 'messages.jsonl');
const clients = new Set();
const users = new Map();
const HISTORY_LIMIT = 100;
const history = [];
const dbUrl = process.env.TURSO_DATABASE_URL || `file:${path.join(DATA_DIR, 'chat.db')}`;
const db = createClient({ url: dbUrl, authToken: process.env.TURSO_AUTH_TOKEN });

async function initializeStorage() {
  if (!process.env.TURSO_DATABASE_URL) fs.mkdirSync(DATA_DIR, { recursive: true });
  await db.execute(`CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('chat', 'notice')),
    user_id TEXT,
    name TEXT,
    text TEXT NOT NULL,
    time INTEGER NOT NULL,
    recipient_id TEXT,
    image TEXT
  )`);
  for (const column of ['recipient_id TEXT', 'image TEXT']) {
    try { await db.execute(`ALTER TABLE messages ADD COLUMN ${column}`); }
    catch (error) { if (!String(error.message).includes('duplicate column')) throw error; }
  }
  await db.execute('CREATE INDEX IF NOT EXISTS messages_direct_idx ON messages(user_id, recipient_id, time)');

  const count = await db.execute('SELECT COUNT(*) AS count FROM messages');
  if (Number(count.rows[0].count) === 0) await importLegacyMessages();
  const result = await db.execute({
    sql: 'SELECT id, kind, user_id, name, text, time, recipient_id, image FROM messages WHERE recipient_id IS NULL ORDER BY rowid DESC LIMIT ?',
    args: [HISTORY_LIMIT],
  });
  history.push(...result.rows.reverse().map(row => ({
    id: row.id,
    kind: row.kind,
    ...(row.kind === 'chat' ? { userId: row.user_id, name: row.name } : {}),
    text: row.text,
    time: Number(row.time),
  })));
}

async function importLegacyMessages() {
  let lines;
  try { lines = fs.readFileSync(LEGACY_LOG, 'utf8').split('\n'); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const item = JSON.parse(line);
      if (!item || typeof item.id !== 'string' || !['chat', 'notice'].includes(item.kind)) continue;
      await db.execute({
        sql: 'INSERT OR IGNORE INTO messages (id, kind, user_id, name, text, time) VALUES (?, ?, ?, ?, ?, ?)',
        args: [item.id, item.kind, item.userId || null, item.name || null, String(item.text || ''), Number(item.time) || Date.now()],
      });
    } catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
  }
  console.log('Imported existing messages from data/messages.jsonl.');
}

async function storeMessage(item) {
  await db.execute({
    sql: 'INSERT INTO messages (id, kind, user_id, name, text, time) VALUES (?, ?, ?, ?, ?, ?)',
    args: [item.id, item.kind, item.userId || null, item.name || null, item.text, item.time],
  });
  history.push(item);
  if (history.length > HISTORY_LIMIT) history.shift();
}

function safeName(value) {
  return String(value || '').replace(/[<>\u0000-\u001f]/g, '').trim().replace(/\s+/g, ' ').slice(0, 24);
}
function send(res, status, data, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}
function broadcast(event, data) {
  const packet = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of clients) client.write(packet);
}
function listUsers() { return [...users.entries()].map(([id, {name}]) => ({id,name})).sort((a, b) => a.name.localeCompare(b.name)); }
async function notice(text) {
  const item = { id: crypto.randomUUID(), kind: 'notice', text, time: Date.now() };
  await storeMessage(item);
  broadcast('message', item);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'GET' && url.pathname === '/healthz') return send(res, 200, { ok: true });
  if (req.method === 'GET' && url.pathname === '/api/state') return send(res, 200, { messages: history, users: listUsers() });
  if (req.method === 'GET' && url.pathname === '/api/direct') {
    const id = url.searchParams.get('id') || '', peer = url.searchParams.get('peer') || '';
    if (!users.has(id) || !users.has(peer)) return send(res, 400, {error:'Both people must be online.'});
    db.execute({sql:'SELECT id, user_id, name, text, time, image FROM messages WHERE (user_id=? AND recipient_id=?) OR (user_id=? AND recipient_id=?) ORDER BY time DESC LIMIT 100',args:[id,peer,peer,id]}).then(r=>send(res,200,{messages:r.rows.reverse().map(x=>({id:x.id,kind:'chat',userId:x.user_id,name:x.name,text:x.text,time:Number(x.time),image:x.image||null}))})).catch(()=>send(res,500,{error:'Could not load conversation.'}));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    res.chatUserId = url.searchParams.get('id') || '';
    clients.add(res);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => { clearInterval(heartbeat); clients.delete(res); });
    return;
  }
  if (req.method === 'POST' && ['/api/join', '/api/leave', '/api/messages', '/api/ping'].includes(url.pathname)) {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 3_000_000) { send(res,413,{error:'Request is too large.'}); req.destroy(); } });
    req.on('end', async () => {
      let data;
      try { data = JSON.parse(body || '{}'); } catch { return send(res, 400, { error: 'Invalid request.' }); }
      const id = String(data.id || '');
      try {
        if (url.pathname === '/api/join') {
          const name = safeName(data.name);
          if (name.length < 2) return send(res, 400, { error: 'Choose a name with at least 2 characters.' });
          const occupied = [...users.entries()].some(([otherId, user]) => otherId !== id && user.name.toLowerCase() === name.toLowerCase());
          if (occupied) return send(res, 409, { error: 'That name is already in use. Try another one.' });
          const wasHere = users.has(id);
          users.set(id, { name, seen: Date.now() });
          if (!wasHere) await notice(`${name} joined the chat`);
          broadcast('users', listUsers());
          return send(res, 200, { id, name, users: listUsers() });
        }
        if (!users.has(id)) return send(res, 401, { error: 'Join the chat before sending messages.' });
        if (url.pathname === '/api/ping') { users.get(id).seen = Date.now(); return send(res, 200, { ok: true }); }
        if (url.pathname === '/api/leave') {
          const { name } = users.get(id); users.delete(id);
          await notice(`${name} left the chat`); broadcast('users', listUsers());
          return send(res, 200, { ok: true });
        }
        const text = String(data.text || '').trim().slice(0, 1000);
        const image = typeof data.image === 'string' && /^data:image\/(png|jpeg|gif|webp);base64,/.test(data.image) ? data.image : null;
        if (!text && !image) return send(res, 400, { error: 'Write a message or choose a picture.' });
        if (data.image && (!image || image.length > 2_800_000)) return send(res, 413, {error:'Pictures must be PNG, JPG, GIF or WebP under 2 MB.'});
        const recipientId = data.recipientId ? String(data.recipientId) : null;
        if (recipientId && (!users.has(recipientId) || recipientId === id)) return send(res, 400, {error:'Choose someone who is online.'});
        const item = { id: crypto.randomUUID(), kind: 'chat', userId: id, name: users.get(id).name, text, time: Date.now(), ...(recipientId?{recipientId}:{}), ...(image?{image}: {}) };
        await db.execute({sql:'INSERT INTO messages (id,kind,user_id,name,text,time,recipient_id,image) VALUES (?,?,?,?,?,?,?,?)',args:[item.id,item.kind,id,item.name,text,item.time,recipientId,image]});
        if(!recipientId){ history.push(item); if(history.length>HISTORY_LIMIT)history.shift(); }
        const packet=`event: message\ndata: ${JSON.stringify(item)}\n\n`;
        for(const client of clients) if(!recipientId || client.chatUserId===id || client.chatUserId===recipientId) client.write(packet);
        return send(res, 201, { ok: true });
      } catch (error) {
        console.error('Could not save chat data:', error);
        return send(res, 500, { error: 'Could not save chat data. Please try again.' });
      }
    });
    return;
  }
  const file = url.pathname === '/' ? 'index.html' : path.basename(url.pathname);
  const full = path.join(PUBLIC, file);
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
  fs.readFile(full, (err, content) => err ? send(res, 404, 'Not found', 'text/plain; charset=utf-8') : send(res, 200, content, types[path.extname(full)] || 'application/octet-stream'));
});

// Remove idle users if their browser disappears without sending a leave request.
setInterval(() => {
  const cutoff = Date.now() - 90_000;
  for (const [id, user] of users) if (user.seen < cutoff) {
    users.delete(id);
    notice(`${user.name} left the chat`).catch(error => console.error('Could not save chat notice:', error));
  }
  broadcast('users', listUsers());
}, 30_000).unref();

initializeStorage().then(() => {
  server.listen(PORT, '0.0.0.0', () => console.log(`Open Chat is running on port ${PORT}`));
}).catch(error => {
  console.error('Could not initialize message storage:', error);
  process.exit(1);
});
