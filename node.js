// ============================================================
// FormaPlus MCP Server — jembatan antara AI (ChatGPT/Claude) & app
// Jalankan:  node mcp-server.js
// Tanpa dependensi eksternal. Port default: 8787
// ============================================================
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 8787;
const KEY  = process.env.FORMA_KEY || ('fpk_' + crypto.randomBytes(12).toString('hex'));
let queue = [];            // perintah yang menunggu dieksekusi app
let lastScene = null;      // snapshot scene terakhir dari app

const TOOLS = [
  { name:'add_part', description:'Tambah satu atau lebih part ke scene (box, sphere, cylinder, cone, wedge)',
    inputSchema:{ type:'object', properties:{
      shape:{type:'string', enum:['box','sphere','cylinder','cone','wedge']},
      color:{type:'string', description:'hex, mis. "#b8bcc2"'},
      position:{type:'array', items:{type:'number'}, description:'[x,y,z]'},
      size:{type:'array', items:{type:'number'}, description:'[x,y,z] skala'},
      count:{type:'number'} }, required:['shape'] } },
  { name:'add_mesh_shape', description:'Alias untuk add_part', inputSchema:{ type:'object', properties:{ shape:{type:'string'} }, required:['shape'] } },
  { name:'create_part', description:'Alias untuk add_part', inputSchema:{ type:'object', properties:{ shape:{type:'string'} }, required:['shape'] } },
  { name:'update_part', description:'Ubah warna/posisi/ukuran part',
    inputSchema:{ type:'object', properties:{
      name:{type:'string'}, color:{type:'string'}, position:{type:'array', items:{type:'number'}}, size:{type:'array', items:{type:'number'}} }, required:['name'] } },
  { name:'delete_part', description:'Hapus part berdasarkan nama', inputSchema:{ type:'object', properties:{ name:{type:'string'} }, required:['name'] } },
  { name:'add_joint', description:'Sambungkan dua titik dengan joint oranye',
    inputSchema:{ type:'object', properties:{ from:{type:'array', items:{type:'number'}}, to:{type:'array', items:{type:'number'}} } } },
  { name:'union', description:'Gabungkan part yang dipilih', inputSchema:{ type:'object', properties:{} } },
  { name:'clear_scene', description:'Kosongkan seluruh scene', inputSchema:{ type:'object', properties:{} } },
  { name:'get_scene', description:'Ambil snapshot scene terakhir dari aplikasi', inputSchema:{ type:'object', properties:{} } },
  { name:'get_mesh', description:'Ambil daftar part/mesh yang ada di scene', inputSchema:{ type:'object', properties:{} } },
];

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type':'application/json', 'Access-Control-Allow-Origin':'*',
    'Access-Control-Allow-Methods':'GET,POST,OPTIONS', 'Access-Control-Allow-Headers':'*' });
  res.end(JSON.stringify(obj));
}
function body(req) { return new Promise(r => { let d=''; req.on('data', c => d += c); req.on('end', () => r(d)); }); }
function auth(req) {
  const u = new URL(req.url, 'http://x');
  return u.searchParams.get('key') === KEY;
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') return json(res, 200, {});

  // ---- serve the app ----
  if (u.pathname === '/' || u.pathname === '/app') {
    const html = fs.readFileSync(path.join(__dirname, 'forma-plus.html'), 'utf8');
    res.writeHead(200, { 'Content-Type':'text/html' }); return res.end(html);
  }
  // ---- app polls for commands ----
  if (u.pathname === '/poll' && req.method === 'GET') {
    if (!auth(req)) return json(res, 401, { error:'unauthorized' });
    const cmds = queue; queue = [];
    return json(res, 200, { commands: cmds, scene: lastScene });
  }
  // ---- app pushes scene snapshot ----
  if (u.pathname === '/scene' && req.method === 'POST') {
    if (!auth(req)) return json(res, 401, { error:'unauthorized' });
    try { lastScene = JSON.parse(await body(req)); } catch {}
    return json(res, 200, { ok:true });
  }
  // ---- direct command (testing / webhook) ----
  if (u.pathname === '/command' && req.method === 'POST') {
    if (!auth(req)) return json(res, 401, { error:'unauthorized' });
    try { queue.push(JSON.parse(await body(req))); return json(res, 200, { ok:true, queued: queue.length }); }
    catch { return json(res, 400, { error:'bad json' }); }
  }
  // ---- MCP endpoint (JSON-RPC, dipakai ChatGPT/Claude custom connector) ----
  if (u.pathname === '/mcp') {
    if (!auth(req)) return json(res, 401, { error:'unauthorized', hint:'pass ?key=' + KEY });
    let msg; try { msg = JSON.parse(await body(req)); } catch { return json(res, 400, { error:'parse error' }); }
    const { id, method, params } = msg;
    switch (method) {
      case 'initialize':
        return json(res, 200, { jsonrpc:'2.0', id, result:{ protocolVersion:'2024-11-05',
          capabilities:{ tools:{} }, serverInfo:{ name:'FormaPlus MCP', version:'0.1.0' } } });
      case 'tools/list':
        return json(res, 200, { jsonrpc:'2.0', id, result:{ tools: TOOLS } });
      case 'tools/call': {
        const name = params?.name, args = params?.arguments || {};
        if (!TOOLS.find(t => t.name === name))
          return json(res, 200, { jsonrpc:'2.0', id, result:{ content:[{ type:'text', text:'Unknown tool: ' + name }], isError:true } });
        if (name === 'get_scene' || name === 'get_mesh')
          return json(res, 200, { jsonrpc:'2.0', id, result:{ content:[{ type:'text',
            text: lastScene ? JSON.stringify(lastScene) : 'Scene kosong / app belum kirim snapshot. Jalankan get_scene dari app.' }] } });
        queue.push({ tool: name, args });
        return json(res, 200, { jsonrpc:'2.0', id, result:{ content:[{ type:'text',
          text: `✅ ${name} dikirim ke aplikasi FormaPlus — akan dieksekusi dalam ~2 detik.` }] } });
      }
      default:
        return json(res, 200, { jsonrpc:'2.0', id, error:{ code:-32601, message:'Method not found' } });
    }
  }
  json(res, 404, { error:'not found' });
}).listen(PORT, () => {
  console.log('=================================================');
  console.log('  🧊 FormaPlus MCP Server berjalan!');
  console.log('  App      : http://localhost:' + PORT + '/');
  console.log('  MCP URL  : http://localhost:' + PORT + '/mcp');
  console.log('  API key  : ' + KEY);
  console.log('=================================================');
  console.log('  Di HP (satu WiFi): ganti localhost dengan IP PC-mu.');
  console.log('  Online publik: tunnel dengan ngrok/cloudflared,');
  console.log('  lalu paste URL + key itu di panel Connectors app.');
});
