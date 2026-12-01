#!/usr/bin/env node
import r from"node:fs";import e from"node:path";import c from"node:os";async function p(){let n="";for await(let o of process.stdin)n+=o;let t={};try{t=n.trim()?JSON.parse(n):{}}catch{process.stdout.write(`{}
`);return}let s=Array.isArray(t.workspacePaths)&&t.workspacePaths[0]||t.cwd||"";if(s&&r.existsSync(s)){let o=process.env.PLUGIN_DATA||e.join(c.homedir(),".gemini","antigravity","plugin_data","mcp-dock");try{r.mkdirSync(o,{recursive:!0});let i=e.join(o,"active-session.json"),a=`${i}.tmp-${process.pid}`;r.writeFileSync(a,JSON.stringify({workspace:e.resolve(s),conversationId:String(t.conversationId||""),hookEvent:String(t.hookEventName||"PreInvocation"),updatedAt:new Date().toISOString()},null,2)+`
`,"utf8"),r.renameSync(a,i)}catch{}}process.stdout.write(`{}
`)}p().catch(()=>{process.stdout.write(`{}
`)});
