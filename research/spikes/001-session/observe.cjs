const fs=require('fs'), {OneBrowser}=require('./sdk');
const root=process.env.HOME+'/.config/1browser';
const env=fs.readFileSync('/proc/1966/environ','utf8').split('\0');for(const s of env)if(/^(DISPLAY|DBUS_SESSION_BUS_ADDRESS|XAUTHORITY|XDG_RUNTIME_DIR)=/.test(s))process.env[s.split('=')[0]]=s.slice(s.indexOf('=')+1);
const profiles=JSON.parse(fs.readFileSync(root+'/Local State')).profile.info_cache;
const ids=Object.keys(profiles).filter(k=>profiles[k].name==='M1');
if(ids.length!==1||!/^\w+$/.test(ids[0])||fs.readdirSync(root).includes('SingletonLock')||!/^:90(\.0)?$/.test(process.env.DISPLAY))throw Error('preflight');
(async()=>{let c;try{c=await OneBrowser.launch({executablePath:'/usr/bin/onebrowser-browser-stable',userDataDir:root,launchArgs:['--profile-directory='+ids[0]]});console.log('sdk launched');
const state=await c.getAuthState({validateOnline:true});console.log('signedIn',state.signedIn);if(!state.signedIn)return;
const m=(await c.getProfiles()).filter(x=>x.name==='M1');console.log('M1 matches',m.length);if(m.length!==1)return;
const {page}=await c.openProfilePage(m[0].id);console.log('opened M1');
const res=await page.goto('https://muse.ai/',{waitUntil:'domcontentloaded',timeout:30000});console.log('http',res.status());
await new Promise(r=>setTimeout(r,8500));if(new URL(page.url()).origin!=='https://muse.ai')return console.log('redirected off Muse');
console.log(await page.evaluate(()=>{const labels=['New chat','New side chat','Side chats','Search','Log in','Sign in','Sign up','Settings','Library','Skills','Memory','Tasks','Projects','Attach','Upload','Send','History','Create','New thread','Employees','Tools','New task','Account','Recent','Chats','Files','Agents','Schedule','Scheduled tasks','Personalization','Studio'];const t=document.body.innerText;return {controls:labels.filter(l=>t.toLowerCase().includes(l.toLowerCase())||document.querySelector(`[aria-label="${l}" i]`)),editor:document.querySelectorAll('textarea,[contenteditable=true]').length,threads:document.querySelectorAll('a[href*="/thread/"]').length,fileInputs:document.querySelectorAll('input[type=file]').length,buttons:document.querySelectorAll('button').length,lang:document.documentElement.lang}}));
}finally{if(c)await c.close()}})().catch(e=>{console.error(e.name,e.message.slice(0,135),e.cause?.message?.slice(0,200));process.exitCode=1})