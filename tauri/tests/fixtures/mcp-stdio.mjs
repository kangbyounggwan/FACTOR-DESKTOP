// Local deterministic MCP peer. Started only by rust tests, no network or secrets.
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
const {schema,proposal}=JSON.parse(readFileSync(new URL('./read-proposal.json',import.meta.url),'utf8'))
const tool={name:proposal.payload.tool,inputSchema:schema}
const mode=process.argv[2]
const input=createInterface({input:process.stdin,crlfDelay:Infinity})
for await(const line of input){
 const {id,method,params}=JSON.parse(line)
 if(id===undefined)continue
 let result,error
 if(method==='initialize'){
  result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'local-test',version:'1.0'}}
 }else if(method==='tools/list'){
  result={tools:mode==='duplicate'?[tool,tool]:[tool]}
  if(mode==='pages')result.nextCursor=String(Number(params?.cursor||0)+1)
 }else if(method==='tools/call'){
  if(mode==='drop')process.exit(0)
  if(mode==='hold')continue
  if(mode==='reject')error={code:-32602,message:'fixture validation error'}
  else result={content:[{type:'text',text:mode==='huge'?'x'.repeat(1048577):'서한 테스트'}],structuredContent:{line:params.arguments.line}}
 }else error={code:-32601,message:'unexpected command'}
 process.stdout.write(JSON.stringify({id,jsonrpc:'2.0',result,error})+'\n')
}
