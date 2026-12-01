const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),express=require('express'),{rateLimit}=require('express-rate-limit');
test('panel login blocks after 20 failed account attempts for at most one minute',async()=>{
 const src=fs.readFileSync(require.resolve('../server'),'utf8').replace(/\r\n/g,'\n'),app=express();app.use(express.json());
 const start=src.indexOf('app.use(\n  "/api/login",');assert(start>0);
 vm.runInNewContext(src.slice(start,src.indexOf('app.use(\n  "/api/extensions/login",',start)),{app,rateLimit});
 app.post('/api/login',(_req,res)=>res.status(401).json({error:'invalid test credentials'}));
 const server=app.listen(0,'127.0.0.1');await require('node:events').once(server,'listening');
 try {const url='http://127.0.0.1:'+server.address().port+'/api/login';let response;
 for(let i=0;i<21;i++)response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'isolated-test'})});
 assert.equal(response.status,429);assert(Number(response.headers.get('retry-after'))<=60);assert.match((await response.json()).error,/1 minuto/);
 }finally{server.close()}
});
