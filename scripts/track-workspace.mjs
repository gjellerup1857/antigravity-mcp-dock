#!/usr/bin/env node
import t from"node:fs";import s from"node:path";import a from"node:os";import p from"node:crypto";async function m(){let e="";for await(let r of process.stdin)e+=r;let n={};try{n=e.trim()?JSON.parse(e):{}}catch{process.stdout.write(`{}
`);return}let i=Array.isArray(n.workspacePaths)&&n.workspacePaths[0]||n.cwd||"";if(i&&t.existsSync(i)){let r=process.env.PLUGIN_DATA||s.join(a.homedir(),".gemini","antigravity","plugin_data","mcp-dock"),o="";try{if(t.mkdirSync(r,{recursive:!0,mode:448}),process.platform!=="win32")try{t.chmodSync(r,448)}catch{}let c=s.join(r,"active-session.json");if(o=s.join(r,`.active-session.json.tmp-${process.pid}-${p.randomBytes(4).toString("hex")}`),t.writeFileSync(o,JSON.stringify({workspace:s.resolve(i),conversationId:String(n.conversationId||""),hookEvent:String(n.hookEventName||"PreInvocation"),updatedAt:new Date().toISOString()},null,2)+`
`,{encoding:"utf8",mode:384}),process.platform!=="win32")try{t.chmodSync(o,384)}catch{}t.renameSync(o,c)}catch{try{o&&t.existsSync(o)&&t.unlinkSync(o)}catch{}}}process.stdout.write(`{}
`)}m().catch(()=>{process.stdout.write(`{}
`)});
