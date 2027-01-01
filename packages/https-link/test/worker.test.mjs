import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {createHash, randomBytes, generateKeyPairSync, sign} from 'node:crypto'
import worker from '../worker/index.js'
const sql=new DatabaseSync(':memory:')
sql.exec(readFileSync('drizzle/0000_link.sql','utf8'))
const DB={
  prepare(text){ return {bind(...args) {
    const stmt=sql.prepare(text)
    return {first:()=>stmt.get(...args),run:()=>({meta:stmt.run(...args)}),all:()=>({results:stmt.all(...args)}),text}
  },first:()=>sql.prepare(text).get()}},
  batch(ops){return ops.map(o=>o.text.startsWith('SELECT')?o.all():o.run())}
}
function phone(){
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  const peer=Buffer.from(publicKey.export({format:'jwk'}).x,'base64url').toString('hex')
  const token=randomBytes(32).toString('hex')
  const stamp=Math.floor(Date.now()/1000)
  const hash=createHash('sha256').update(token).digest('hex')
  const proof=sign(null,Buffer.from('spirit-link-v1\n'+stamp+'\n'+hash),privateKey).toString('hex')
  return {peer,token,stamp,proof,tag:'',want:'',frames:[],close:[],bye:false}
}
async function send(p,status=200){
  const res=await worker.fetch(new Request('https://example.org/v1/exchange',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(p)}),{DB})
  assert.equal(res.status,status)
  return (await res.json()).rooms
}
test('signed opt-in, two-way buffers, loss, duplicate, isolation, expiry',async()=>{
  const time=Date.now
  let now=time()
  Date.now=()=>now+=150
  try{
    let a=phone(),b=phone(),c=phone()
    const tag=randomBytes(32).toString('hex')
    await send({...a,peer:b.peer},401)
    await send({...a,token:c.token},401)
    await send({...a,frames:[{}]},400)
    await send({...a,stamp:0},400)
    await send({...a,want:'b:hello'},400)
    assert.deepEqual(await send({...b,tag}),[])
    const [r]=await send({...a,want:'n:'+tag})
    assert.equal(r.peer,b.peer)
    const f={id:r.id,n:1,ack:0,data:'YWJj'}
    await send({...a,frames:[f]})
    await send({...a,frames:[{...f,data:'YWJl'}]})
    await send({...a,frames:[{...f,n:2,data:'YWJl'}]})
    assert.deepEqual(await send({...c,frames:[f],close:[r.id]}),[])
    const [incoming]=await send(b)
    assert.deepEqual(incoming,{id:r.id,peer:a.peer,n:1,ack:0,data:'YWJj'})
    await send({...b,frames:[{...f,ack:1,data:'YQ=='}]})
    assert.deepEqual((await send(a))[0],{id:r.id,peer:b.peer,n:1,ack:1,data:'YQ=='})
    const big='YWJj'.repeat(10922)
    await send({...a,frames:[{...f,n:2,ack:1,data:big}]})
    assert.equal((await send(b))[0].data,big)
    await send({...a,close:[r.id]})
    assert.deepEqual(await send(b),[])
    assert.equal((await send({...b,want:'p:'+a.peer})).length,1)
    now+=41000
    assert.deepEqual(await send(a),[])
    await send({...a,bye:true})
    assert.deepEqual(await send({...b,want:'p:'+a.peer}),[])
  }finally{Date.now=time}
})
