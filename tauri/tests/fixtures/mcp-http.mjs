// Loopback-only, synthetic bearer and a single read-only tool. Exits with its test parent.
import { createServer } from 'node:http'
import {readFileSync} from 'node:fs'
const {schema,proposal:{payload:p}}=JSON.parse(readFileSync(new URL('./read-proposal.json',import.meta.url),'utf8'))
const listener=createServer(async(req,res)=>{
 const fail=status=>{res.writeHead(status);res.end()}
 if(req.headers.authorization!=='Bearer only-for-loopback')return fail(401)
 if(req.url!=='/mcp')return fail(404)
 if(req.method==='GET')return fail(405)
 if(req.method==='DELETE')return fail(204)
 if(req.method!=='POST')return fail(405)
 let data=''
 for await(const chunk of req)data+=chunk
 const {id,method,params}=JSON.parse(data)
 if(id===undefined)return fail(202)
 let result
 if(method==='initialize'){
  result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'test-only',version:'1.0.0'}}
  res.setHeader('Mcp-Session-Id','fixture-session')
 }else if(req.headers['mcp-session-id']!=='fixture-session')return fail(400)
 else if(method==='tools/list')result={tools:[{name:p.tool,inputSchema:schema}]}
 else if(method==='tools/call'&&params.name===p.tool){
  result={content:[{type:'text',text:'테스트'}],structuredContent:{line:params.arguments.line}}
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  res.write('event: message\ndata: '+JSON.stringify({jsonrpc:'2.0',id,result})+'\n')
  setImmediate(()=>res.end('\n'))
  return
 }else return fail(400)
 res.writeHead(200,{'Content-Type':'application/json'})
 res.end(JSON.stringify({jsonrpc:'2.0',id,result}))
})
listener.listen(0,'127.0.0.1',()=>console.log(listener.address().port))
setTimeout(()=>process.exit(0),15000).unref()
