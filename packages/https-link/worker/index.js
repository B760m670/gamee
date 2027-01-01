// Short lived, bounded pairings. No general purpose forwarding, public directory
// or URL input. Only the signed owner of a session may move its byte stream.
const key = /^[a-f0-9]{64}$/;
const room = /^[a-f0-9]{32}$/;
const hex = a => Array.from(new Uint8Array(a), x=>x.toString(16).padStart(2,'0')).join('');
const bytes = h => Uint8Array.from(h.match(/../g), x=>parseInt(x,16));
const utf = new TextEncoder();
async function hash(s) { return hex(await crypto.subtle.digest('SHA-256',utf.encode(s))); }
const seq = n => Number.isSafeInteger(n) && n>=0 && n<2147483647;
function frameOK(f) {
  return f && typeof f.id==='string' && room.test(f.id) && seq(f.ack) && seq(f.n)
    && typeof f.data==='string' && f.data.length<=43692 && f.data.length%4===0
    && /^[a-zA-Z0-9+/]*={0,2}$/.test(f.data) && (!f.data || f.n>0);
}
const reply=(body,status=200)=>Response.json(body,{status, headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const fail=status=>reply({error:status},status);
async function input(r) {
  if (Number(r.headers.get('content-length'))>140000 || !r.body) return;
  const rd=r.body.getReader(), dec=new TextDecoder('utf-8',{fatal:true});
  let size=0,s='';
  try {
    for (;;) {
      const {done,value}=await rd.read();
      if(done) return JSON.parse(s+dec.decode());
      if ((size+=value.length)>140000) { await rd.cancel();return; }
      s+=dec.decode(value,{stream:true});
    }
  } finally {rd.releaseLock();}
}
async function exchange(req,DB) {
  const v=await input(req).catch(()=>null);
  const now=Date.now(), cutoff=now-40000;
  if (!v || typeof v.peer!=='string' || !key.test(v.peer) || typeof v.token!=='string' || !key.test(v.token)
    || typeof v.tag!=='string' || (v.tag && !key.test(v.tag)) || typeof v.want!=='string'
    || (v.want && !/^[pn]:[0-9a-f]{64}$/.test(v.want))
    || !Number.isSafeInteger(v.stamp) || Math.abs(now/1000-v.stamp)>120
    || typeof v.proof!=='string' || !/^[a-f0-9]{128}$/.test(v.proof)
    || !Array.isArray(v.frames) || v.frames.length>3 || !v.frames.every(frameOK)
    || !Array.isArray(v.close) || v.close.length>3 || v.close.some(x=>typeof x!=='string'||!room.test(x))
    || new Set(v.frames.map(f=>f.id)).size!==v.frames.length || typeof v.bye!=='boolean') return fail(400);
  const peer=v.peer, session=await hash(v.token);
  const signingKey=await crypto.subtle.importKey('raw',bytes(peer),'Ed25519',false,['verify']).catch(()=>null);
  if (!signingKey || !(await crypto.subtle.verify('Ed25519',signingKey,bytes(v.proof),
       utf.encode('spirit-link-v1\n'+v.stamp+'\n'+session)))) return fail(401);
  const q=(sql,...args)=>DB.prepare(sql).bind(...args);
  const mine='((a=? AND sa=?) OR (b=? AND sb=?))', both=[peer,session,peer,session];
  if(v.bye) {
    await DB.batch([q('DELETE FROM pipes WHERE '+mine,...both),q('DELETE FROM online WHERE peer=? AND session=?',peer,session)]);
    return reply({rooms:[]});
  }
  const old=await q('SELECT seen, session, tag FROM online WHERE peer=?',peer).first();
  if (old && old.seen>now-85) return fail(429);
  if (old && old.session!==session && old.seen>now-1200) return fail(409);
  const batch=[];
  // Garbage collection happens on traffic. The cutoff is also checked on
  // reads so idle rows are never reactivated after the expiry window.
  if(!old || old.seen<now-3000 || Math.random()<0.035) {
    batch.push(q('DELETE FROM pipes WHERE live_a<? OR live_b<?',cutoff,cutoff),
      q('DELETE FROM online WHERE seen<?',cutoff));
  }
  const bucket=await hash(String(Math.floor(now/900000))+'|'+(req.headers.get('cf-connecting-ip')||'local'));
  if (!old || old.session!==session || old.seen<cutoff) {
    batch.push(q('DELETE FROM pipes WHERE a=? OR b=?',peer,peer));
    batch.push(q(`INSERT INTO online(peer,session,tag,bucket,seen) SELECT ?,?,?,?,?
      WHERE (SELECT count(*) FROM online)<256 AND (SELECT count(*) FROM online WHERE bucket=?)<16
      ON CONFLICT(peer) DO UPDATE SET session=excluded.session,tag=excluded.tag,bucket=excluded.bucket,seen=excluded.seen`,
      peer,session,v.tag,bucket,now,bucket));
  } else {
    batch.push(q('UPDATE online SET tag=?,seen=? WHERE peer=? AND session=? AND seen<?',v.tag,now,peer,session,now-84));
  }
  const registered=(await DB.batch(batch)).at(-1);
  if (!registered.meta.changes) return fail(429);
  if (v.want) {
    const field=v.want[0]==='n'?'tag':'peer';
    const target=await q('SELECT peer,session FROM online WHERE '+field+'=? AND peer<>? AND seen>=? ORDER BY seen DESC LIMIT 1',v.want.slice(2),peer,cutoff).first();
    if (target) {
      const [a,b]=[peer,target.peer].sort();
      const sa=a===peer?session:target.session, sb=b===peer?session:target.session;
      await q(`INSERT OR IGNORE INTO pipes(id,a,b,sa,sb,live_a,live_b)
        SELECT ?,?,?,?,?,?,? WHERE (SELECT count(*) FROM pipes WHERE a=? OR b=?)<3
        AND (SELECT count(*) FROM pipes WHERE a=? OR b=?)<3 AND (SELECT count(*) FROM pipes)<96`,
        hex(crypto.getRandomValues(new Uint8Array(16))),a,b,sa,sb,now,now,a,a,b,b).run();
    }
  }
  const ops=v.close.map(id=>q('DELETE FROM pipes WHERE id=? AND '+mine,id,...both));
  for(const f of v.frames) {
    for(const [x,y] of [['a','b'],['b','a']]) {
      // Single outstanding packet per direction. Duplicate requests can
      // advance acknowledgement but can never append a packet twice.
      const send=`(?=seq_${x}+1 AND seq_${x}=ack_${y} AND ?<>'')`;
      ops.push(q(`UPDATE pipes SET live_${x}=?,
        ack_${x}=max(ack_${x},min(?,seq_${y})),
        data_${y}=CASE WHEN ?>=seq_${y} THEN '' ELSE data_${y} END,
        traffic=traffic+CASE WHEN ${send} THEN ? ELSE 0 END,
        seq_${x}=CASE WHEN ${send} THEN ? ELSE seq_${x} END,
        data_${x}=CASE WHEN ${send} THEN ? ELSE data_${x} END
        WHERE id=? AND ${x}=? AND s${x}=? AND live_a>=? AND live_b>=? AND traffic<67108864`,
        now,f.ack,f.ack,f.n,f.data,f.data.length,f.n,f.data,f.n,f.n,f.data,f.data,f.id,peer,session,cutoff,cutoff));
    }
  }
  ops.push(q('SELECT * FROM pipes WHERE '+mine+' AND live_a>=? AND live_b>=? AND traffic<67108864 LIMIT 3',...both,cutoff,cutoff));
  const rows=(await DB.batch(ops)).at(-1).results;
  return reply({rooms:rows.map(row=>{
    const side=row.a===peer?'b':'a';
    return {id:row.id,peer:row[side],ack:row['ack_'+side],n:row['seq_'+side],data:row['data_'+side]};
  })});
}
export default {
  async fetch(request,env) {
    const path=new URL(request.url).pathname;
    try {
      if (path==='/v1/exchange' && request.method==='POST' && request.headers.get('content-type')?.split(';')[0]==='application/json')
        return await exchange(request,env.DB);
      if ((path==='/' || path==='/health') && request.method==='GET') {
        const ok=await env.DB.prepare('SELECT 1 AS ok FROM (SELECT count(*) FROM pipes)').first();
        return reply({service:'Spirit Link',version:1,ready:ok?.ok===1,transport:'HTTPS',leaseSeconds:40});
      }
      return fail(404);
    } catch {return fail(503);}
  }
};
