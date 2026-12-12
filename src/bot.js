const TelegramBot = require('node-telegram-bot-api');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const yauzl = require('yauzl');
const cfg = require('../config');

const required = ['BOT_TOKEN','API_ID','API_HASH','GITHUB_OWNER','GITHUB_REPO','GITHUB_TOKEN'];
for (const k of required) if (!cfg[k] || String(cfg[k]).startsWith('ISI_') || String(cfg[k]).startsWith('USERNAME_')) { console.error(`Isi ${k} di config.js`); process.exit(1); }
const admins = (cfg.ADMIN_IDS || []).map(String);
const maxBytes = (Number(cfg.MAX_ZIP_MB) || 2000) * 1024 * 1024;
const apiBase = 'http://127.0.0.1:8081';
const bot = new TelegramBot(cfg.BOT_TOKEN, { polling: true, baseApiUrl: apiBase, filepath: true, request: { timeout: 0 } });
const api = `https://api.github.com/repos/${cfg.GITHUB_OWNER}/${cfg.GITHUB_REPO}`;
const sessions = new Map();
const menu = { reply_markup: { inline_keyboard: [[{text:'Build Flutter APK',callback_data:'build'}],[{text:'Panduan ZIP',callback_data:'guide'}]] } };
const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const quote = s => `<blockquote>${esc(s)}</blockquote>`;
const admin = id => admins.includes(String(id));
async function gh(url, method='GET', body) {
  const r = await fetch(url, { method, headers: { Authorization:`Bearer ${cfg.GITHUB_TOKEN}`, Accept:'application/vnd.github+json', 'X-GitHub-Api-Version':'2022-11-28', ...(body?{'Content-Type':'application/json'}:{}) }, body:body?JSON.stringify(body):undefined });
  const data = await r.json().catch(()=>({}));
  if (!r.ok) throw new Error(data.message || `GitHub API ${r.status}`);
  return data;
}
function inspectZip(file) {
 return new Promise((resolve,reject)=>yauzl.open(file,{lazyEntries:true,autoClose:true,validateEntrySizes:true},(err,z)=>{
  if(err) return reject(new Error(`ZIP tidak valid: ${err.message}`)); let pub=false,main=false,count=0;
  z.on('error',reject); z.on('entry',e=>{count++;const n=e.fileName.replace(/\\/g,'/');if(n.split('/').includes('..')||n.startsWith('/')){z.close();return reject(new Error('ZIP memiliki path tidak aman.'));}if(path.posix.basename(n)==='pubspec.yaml')pub=true;if(/(^|\/)lib\/main\.dart$/.test(n))main=true;z.readEntry();});
  z.on('end',()=>{if(!count)return reject(new Error('ZIP kosong.'));if(!pub||!main)return reject(new Error('pubspec.yaml atau lib/main.dart tidak ditemukan.'));resolve();});z.readEntry();
 }));
}
function requestUpload(url, file, size) {
 return new Promise((resolve,reject)=>{
  const u=new URL(url); const req=https.request({hostname:u.hostname,path:u.pathname+u.search,method:'POST',headers:{Authorization:`Bearer ${cfg.GITHUB_TOKEN}`,Accept:'application/vnd.github+json','Content-Type':'application/zip','Content-Length':size,'User-Agent':'MEKI-Flutter-Builder'}},res=>{let b='';res.on('data',c=>b+=c);res.on('end',()=>{if(res.statusCode<200||res.statusCode>=300)return reject(new Error(`Upload GitHub Release gagal (${res.statusCode}): ${b.slice(0,500)}`));try{resolve(JSON.parse(b));}catch{resolve({});}});});
  req.on('error',reject); const stream=fs.createReadStream(file);stream.on('error',reject);stream.pipe(req);
 });
}
async function uploadReleaseAsset(file, tag) {
 const release=await gh(`${api}/releases`, 'POST', {tag_name:tag,name:tag,draft:true,prerelease:true,target_commitish:cfg.GITHUB_BRANCH||'main'});
 const size=fs.statSync(file).size; const uploadUrl=release.upload_url.replace(/\{\?.*$/,'')+`?name=${encodeURIComponent('project.zip')}`;
 await requestUpload(uploadUrl,file,size);
 await gh(`${api}/releases/${release.id}`, 'PATCH', {draft:false});
 return {tag, release_id:release.id};
}
async function dispatchBuild(chatId,messageId,tag){
 await gh(`${api}/actions/workflows/flutter-build.yml/dispatches`,'POST',{ref:cfg.GITHUB_BRANCH||'main',inputs:{chat_id:String(chatId),message_id:String(messageId),release_tag:tag}});
}
function edit(chatId,messageId,text){return bot.editMessageText(text,{chat_id:chatId,message_id:messageId,parse_mode:'HTML',disable_web_page_preview:true});}
function guide(){return quote(`MEKI FLUTTER BUILDER\n\nTekan Build Flutter APK lalu kirim ZIP project. Bot tidak membalas pesan ZIP secara terpisah.\n\nWajib ada pubspec.yaml dan lib/main.dart.\nBatas konfigurasi: ${cfg.MAX_ZIP_MB||2000} MB.\n\nZIP sementara disimpan sebagai GitHub Release asset, tanpa Cloudflare.`);}
bot.onText(/\/start/,msg=>{if(!admin(msg.from.id))return bot.sendMessage(msg.chat.id,quote('Akses khusus admin.'),{parse_mode:'HTML'});bot.sendMessage(msg.chat.id,quote('MEKI FLUTTER BUILDER\n\nPilih menu untuk mulai build APK.'),{...menu,parse_mode:'HTML'});});
bot.onText(/\/help/,msg=>{if(admin(msg.from.id))bot.sendMessage(msg.chat.id,guide(),{...menu,parse_mode:'HTML'});});
bot.on('callback_query',async q=>{const id=q.from.id,chat=q.message.chat.id;if(!admin(id))return bot.answerCallbackQuery(q.id,{text:'Akses ditolak'});await bot.answerCallbackQuery(q.id);if(q.data==='guide')return bot.sendMessage(chat,guide(),{...menu,parse_mode:'HTML'});if(q.data==='build'){const m=await bot.sendMessage(chat,quote(`Kirim ZIP project Flutter.\nMaksimum ${cfg.MAX_ZIP_MB||2000} MB.\nWajib pubspec.yaml dan lib/main.dart.`),{parse_mode:'HTML',reply_markup:{inline_keyboard:[[{text:'Batal',callback_data:'cancel'}]]}});sessions.set(id,{chatId:chat,messageId:m.message_id,waiting:true});}if(q.data==='cancel'){sessions.delete(id);bot.sendMessage(chat,quote('Upload dibatalkan.'),{...menu,parse_mode:'HTML'});}});
bot.on('document',async msg=>{
 const uid=msg.from.id;if(!admin(uid))return;const s=sessions.get(uid);if(!s?.waiting)return;const d=msg.document;if(!d.file_name?.toLowerCase().endsWith('.zip'))return;
 sessions.delete(uid);const chat=s.chatId,mid=s.messageId;let local;
 try{
  await edit(chat,mid,quote('0% ░░░░░░░░░░\nMenerima ZIP...'));
  if(d.file_size&&d.file_size>maxBytes)throw new Error(`ZIP melewati batas ${cfg.MAX_ZIP_MB||2000} MB.`);
  const f=await bot.getFile(d.file_id);if(!path.isAbsolute(f.file_path))throw new Error('Local Bot API belum berjalan dengan mode --local.');local=f.file_path;
  if(!fs.existsSync(local))throw new Error('Path file tidak ditemukan di filesystem container Pterodactyl. Pastikan Local Bot API dan bot berjalan dalam container/server yang sama.');
  const size=fs.statSync(local).size;if(!size||size>maxBytes)throw new Error(`Ukuran ZIP tidak valid (${(size/1048576).toFixed(1)} MB).`);
  await edit(chat,mid,quote('3% ▰░░░░░░░░░\nMemeriksa struktur ZIP...'));await inspectZip(local);
  const tag=`meki-build-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  await edit(chat,mid,quote(`8% ▰░░░░░░░░░\nZIP valid (${(size/1048576).toFixed(1)} MB). Mengunggah ke GitHub Release...`));
  await uploadReleaseAsset(local,tag);
  await edit(chat,mid,quote('12% ▰░░░░░░░░░\nZIP tersimpan. Memulai GitHub Actions...'));
  await dispatchBuild(chat,mid,tag);
 }catch(e){await edit(chat,mid,quote(`BUILD GAGAL\n\nBagian: penerimaan / penyimpanan ZIP\nError: ${e.message}\n\nPeriksa konfigurasi Local Bot API, izin GitHub, dan log Pterodactyl.`)).catch(()=>{});}
});
bot.on('polling_error',e=>console.error('Polling:',e.message));
console.log(`MEKI Flutter Builder aktif. Local Bot API: ${apiBase}`);
