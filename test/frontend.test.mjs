import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import v8 from 'node:v8';
import vm from 'node:vm';
import test from 'node:test';
import { sealPackage } from '../src/collaboration-format.mjs';
import { exportConversation } from '../src/conversation-export.mjs';
import { preferencePatch, publicPreferences } from '../src/preferences.mjs';
import { smartResults } from '../src/smart-results.mjs';

// Minimal DOM/event adapter for executing the actual browser scripts. It does
// not pretend to verify layout, CSS, native dialogs, or browser accessibility.
class Events {
  constructor(){this.listeners=new Map();}
  addEventListener(type,fn){const list=this.listeners.get(type)||[];list.push(fn);this.listeners.set(type,list);}
  removeEventListener(type,fn){this.listeners.set(type,(this.listeners.get(type)||[]).filter(item=>item!==fn));}
  dispatchEvent(event){event.target ||= this;for(const fn of this.listeners.get(event.type)||[])fn(event);return !event.defaultPrevented;}
}
// Reads a pasted or dropped file as the browser does, for the composer's paste and drop handlers.
class FileReader {
  readAsDataURL(blob){blob.arrayBuffer().then(bytes=>{this.result='data:'+blob.type+';base64,'+Buffer.from(bytes).toString('base64');this.onload();},()=>this.onerror());}
}
class UIEvent {
  constructor(type,properties={}){this.type=type;this.defaultPrevented=false;Object.assign(this,properties);}
  preventDefault(){this.defaultPrevented=true;}
  stopPropagation(){this.propagationStopped=true;}
}
class Element extends Events {
  constructor(tag,document){super();this.tagName=tag.toUpperCase();this.document=document;this.childNodes=[];this.parentNode=null;this.attributes={};this.dataset={};this.style={setProperty(name,value){this[name]=String(value);},removeProperty(name){delete this[name];}};this.className='';this.id='';this.value='';this.disabled=false;this.hidden=false;this.checked=false;this.open=false;this.scrollTop=0;this.scrollHeight=100;this.clientHeight=500;this.classList={contains:name=>this.className.split(/\s+/).includes(name),add:name=>this.classList.toggle(name,true),remove:name=>this.classList.toggle(name,false),toggle:(name,on)=>{const set=new Set(this.className.split(/\s+/).filter(Boolean));if(on===undefined)on=!set.has(name);if(on)set.add(name);else set.delete(name);this.className=[...set].join(' ');return on;}};}
  get isConnected(){for(let current=this;current;current=current.parentNode)if(current===this.document.body)return true;return false;}
  get nodeType(){return this.tagName==='#TEXT'?3:1;}
  get children(){return this.childNodes.filter(child=>child.tagName!=='#TEXT');}
  get firstChild(){return this.childNodes[0]||null;}get lastChild(){return this.childNodes.at(-1)||null;}get firstElementChild(){return this.children[0]||null;}get lastElementChild(){return this.children.at(-1)||null;}
  get textContent(){return this.tagName==='#TEXT'?this.data:this.childNodes.map(child=>child.textContent).join('');}
  set textContent(value){if(this.tagName==='#TEXT')this.data=String(value);else this.replaceChildren(this.document.createTextNode(String(value)));}
  set innerHTML(_){throw new Error('Untrusted innerHTML is forbidden by this test DOM.');}
  append(...nodes){for(let child of nodes){if(typeof child==='string')child=this.document.createTextNode(child);if(child.tagName==='#FRAGMENT'){this.append(...[...child.childNodes]);continue;}child.remove();child.parentNode=this;this.childNodes.push(child);if(this.tagName==='SELECT'&&child.tagName==='OPTION'&&!this.value)this.value=child.value||child.textContent;}}
  prepend(child){child.remove();child.parentNode=this;this.childNodes.unshift(child);}
  insertBefore(child,reference){child.remove();child.parentNode=this;const index=this.childNodes.indexOf(reference);this.childNodes.splice(index<0?this.childNodes.length:index,0,child);return child;}
  replaceChildren(...nodes){for(const child of this.childNodes)child.parentNode=null;this.childNodes=[];this.append(...nodes);}
  replaceWith(node){const parent=this.parentNode;if(!parent)return;parent.insertBefore(node,this);this.remove();}
  remove(){if(this.parentNode){this.parentNode.childNodes=this.parentNode.childNodes.filter(child=>child!==this);this.parentNode=null;}}
  setAttribute(key,value){this.attributes[key]=String(value);if(key==='id')this.id=String(value);if(key==='class')this.className=String(value);if(key.startsWith('data-'))this.dataset[key.slice(5)]=String(value);}
  getAttribute(key){return this.attributes[key]??null;}removeAttribute(key){delete this.attributes[key];}
  matches(selector){if(selector.includes(','))return selector.split(',').some(part=>this.matches(part.trim()));if(selector===':popover-open')return this.popoverOpen===true;if(selector.startsWith('#'))return this.id===selector.slice(1);if(selector.startsWith('.'))return this.classList.contains(selector.slice(1));const attr=selector.match(/^(\w+)?\[([\w-]+)(?:="([^"]*)")?\]$/);if(attr)return (!attr[1]||this.tagName===attr[1].toUpperCase())&&(attr[2]==='open'?this.open:attr[3]===undefined?this.getAttribute(attr[2])!==null:this.getAttribute(attr[2])===attr[3]);return this.tagName===selector.toUpperCase();}
  querySelectorAll(selector){const found=[];for(const child of this.children){if(child.matches(selector))found.push(child);found.push(...child.querySelectorAll(selector));}return found;}
  querySelector(selector){return this.querySelectorAll(selector)[0]||null;}
  closest(selector){for(let current=this;current;current=current.parentNode)if(current.matches(selector))return current;return selector==='.sidebar'?this.document.sidebar:null;}
  contains(node){for(let current=node;current;current=current.parentNode)if(current===this)return true;return false;}
  getBoundingClientRect(){return this.bounds || {left:40,top:750,right:240,bottom:774,width:200,height:24};}
  showPopover(){this.popoverOpen=true;this.dispatchEvent(new UIEvent('toggle',{newState:'open'}));}
  hidePopover(){this.popoverOpen=false;this.dispatchEvent(new UIEvent('toggle',{newState:'closed'}));}
  focus(){this.document.activeElement=this;}select(){}scrollIntoView(){}click(){if(!this.disabled)this.dispatchEvent(new UIEvent('click'));}showModal(){this.open=true;}close(){if(this.open){this.open=false;this.dispatchEvent(new UIEvent('close'));}}
}
function documentFixture(){
  const document=new Events();document.hidden=false;document.createElement=tag=>new Element(tag,document);document.createTextNode=text=>{const node=new Element('#text',document);node.data=String(text);return node;};document.createDocumentFragment=()=>new Element('#fragment',document);
  const root=document.createElement('document');document.body=root;document.querySelectorAll=selector=>root.querySelectorAll(selector);document.querySelector=selector=>root.querySelector(selector);document.getElementById=id=>root.querySelector('#'+id);document.sidebar=document.createElement('aside');document.sidebar.className='sidebar';root.append(document.sidebar);
  // IDs/tags come from the shipped page. Only the small static child structure
  // accessed by app.js is needed; workbench elements are created by real JS.
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');for(const match of html.matchAll(/<([\w-]+)\b[^>]*\bid="([^"]+)"[^>]*>/g)){const node=document.createElement(match[1]);node.id=match[2];if(/\bhidden(?:\s|>|=)/.test(match[0]))node.hidden=true;root.append(node);}
  for(const match of html.matchAll(/<button\b[^>]*data-import-(provider|scope)="([^"]+)"[^>]*>/g)){const button=document.createElement('button');button.setAttribute('data-import-'+match[1],match[2]);button.dataset[match[1]==='scope'?'importScope':'importProvider']=match[2];root.append(button);}
  // theme.js sets the palette on <html> and the theme-color meta. The element records every palette it is given.
  const page=document.createElement('html');page.palettes=[];const setPageAttribute=page.setAttribute.bind(page);page.setAttribute=(key,value)=>{if(key==='data-theme')page.palettes.push(String(value));setPageAttribute(key,value);};document.documentElement=page;
  const meta=document.createElement('meta');meta.setAttribute('name','theme-color');root.append(meta);
  const appearance=document.getElementById('appearance-options')||root;for(const match of html.matchAll(/<button\b[^>]*data-appearance="([^"]+)"[^>]*>/g)){const button=document.createElement('button');button.setAttribute('data-appearance',match[1]);appearance.append(button);}
  for(const match of html.matchAll(/<button\b[^>]*data-page="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g)){const button=document.createElement('button');button.setAttribute('data-page',match[1]);button.textContent=match[2].replace(/<[^>]+>/g,'');document.getElementById('settings-nav').append(button);}
  // Each side panel draws its own row of tabs to the other panels.
  for(const match of html.matchAll(/<aside id="(\w+-panel)"[^>]*>[\s\S]*?<div class="panel-tabs"[^>]*>([\s\S]*?)<\/div>/g)){const list=document.createElement('div');list.className='panel-tabs';list.setAttribute('role','tablist');for(const tab of match[2].matchAll(/<button class="panel-tab"[^>]*data-panel="(\w+)" aria-selected="(\w+)"/g)){const button=document.createElement('button');button.className='panel-tab';button.setAttribute('role','tab');button.setAttribute('data-panel',tab[1]);button.dataset.panel=tab[1];button.setAttribute('aria-selected',tab[2]);list.append(button);}document.getElementById(match[1]).append(list);}
  for(const id of ['send-button','stop-button','conversation-state'])document.getElementById(id).append(document.createElement('span'),document.createElement('span'));
  for(const id of ['save-project','save-folder'])document.getElementById(id).append(document.createTextNode('Save '),document.createElement('span'));
  for(const id of ['sidebar-tab-workspaces','sidebar-tab-run','sidebar-tab-git'])document.getElementById('sidebar-switch').append(document.getElementById(id));
  for(const id of ['main-tab-chat','main-tool-tabs','main-tab-new'])document.getElementById('main-tabs').append(document.getElementById(id));
  for(const id of ['tab-divider','tab-beside-title','tab-unsplit','tab-secondary'])document.getElementById('tab-beside').append(document.getElementById(id));
  for(const id of ['tab-primary','tab-beside'])document.getElementById('main-work-area').append(document.getElementById(id));
  return document;
}
const clone=value=>JSON.parse(JSON.stringify(value));
const response=(data,status=200)=>({ok:status>=200&&status<300,status,text:async()=>JSON.stringify(data),json:async()=>clone(data)});
async function flush(){for(let index=0;index<12;index++)await new Promise(resolve=>setImmediate(resolve));}
// The installed xterm.js and its web links addon, loaded once in a context of their own, for tests that need what xterm
// itself does with output: its buffer, line wrapping and the links it finds. The fake DOM can't lay a terminal out, so
// these terminals are never opened; xterm keeps its buffer and finds links without that.
let xterm=null;
function realXterm(){
  if(xterm)return xterm;
  const context=vm.createContext({window:{},document:{createElement:()=>({getContext:()=>null}),queryCommandSupported:()=>false},MutationObserver:class{observe(){}disconnect(){}},navigator:{userAgent:'node',platform:'MacIntel',language:'en'},performance,URL,console,setTimeout,clearTimeout,queueMicrotask});
  for(const file of ['@xterm/xterm/lib/xterm.js','@xterm/addon-web-links/lib/addon-web-links.js'])vm.runInContext(fs.readFileSync(new URL('../node_modules/'+file,import.meta.url),'utf8'),context,{filename:file});
  return xterm={Terminal:context.Terminal,WebLinksAddon:context.WebLinksAddon};
}
function deferred(){let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};}

async function browser({existing=true,available=true,providers={},authenticated=true,billingSource='subscription',accountErrors=[],workbench=false,insights=false,historyUI=insights,empty=false,moreProjects=false,desktop=false,wide=false,stored={},usage=null,setup=false,updatesUI=setup,savedPreferences={},desktopControls=false,filesUI=false,searchUI=false,reviewsUI=false,automaticReviewUI=false,orchestrationUI=false,localUI=false,modelPickerUI=false,agentsUI=false,layoutUI=false,commandsUI=false,cliUI=false,terminalUI=false,tabsUI=commandsUI||terminalUI||cliUI,realTerminal=false,voiceUI=false,recapUI=false,previewUI=false,rewindUI=false,flowUI=false,experimentalUI=false,splitUI=false,questionsUI=false,alertsUI=false,githubUI=false,boardUI=false,clock=null,launch=null,update=null,theme=false,systemDark=true,locale=null,address=null,windows=null,lanesUI=false,deckUI=false,lanesWidth=1400,accountsUI=false}={}){
  const document=documentFixture(),window=new Events(),storage=new Map(Object.entries(stored)),timers=new Map(),requests=[],handoffs=[],pickedFolders=[],updateAcknowledgements=[],externalLinks=[],copiedTexts=[];let timerId=0,intercept=null;
  let preferences=clone(savedPreferences),handoffPreferences={threshold:90,automatic:false};
  window.innerWidth=1280;window.innerHeight=800;
  const awakeChanges=[],menuListeners=[],menuStates=[];
  const folder=(id,name,folderPath)=>({id,name,displayName:name,path:folderPath,available:true});
  const project={id:'project-one',name:'Example workspace',path:'/workspace/example/frontend',available:true,folders:[folder('frontend','Frontend','/workspace/example/frontend'),folder('backend','Backend','/workspace/example/backend')]};
  const projects=empty?[]:[project],removedProjects=new Map();if(moreProjects){projects.push({id:'project-two',name:'Other workspace',path:'/workspace/other/api',available:true,folders:[folder('api','API','/workspace/other/api')]});const names=[['project-three','Billing service','billing'],['project-four','Mobile app','mobile'],['project-five','Docs site','docs']];for(let i=0;typeof moreProjects==='number'&&i<moreProjects-2&&i<names.length;i++){const [id,name,slug]=names[i];projects.push({id,name,path:`/workspace/${slug}`,available:true,folders:[folder(slug,name,`/workspace/${slug}`)]});}}
  const newConversation=()=>({id:randomUUID(),title:'Conversation',provider:'codex',mode:'edit',approvalPolicy:'ask',models:{},status:'idle',messages:[],context:{goal:'',decisions:[],tasks:[]},updatedAt:'2026-10-20T00:00:00.000Z'});
  const conversations=[],canonical=new Map(),submissions=new Map();let chatCreations=0;
  const commandStates=new Map();
  const snapshots=new Map();
  const importSources=[
    {id:'claude-one',provider:'claude',title:'Plan the API',folder:'frontend',cwd:'/workspace/example/frontend',updatedAt:'2026-10-20T09:02:00.000Z',messages:[{sourceId:'c1',role:'user',text:'Plan the API',timestamp:'2026-10-20T09:00:00.000Z'},{sourceId:'c2',role:'assistant',text:'Claude planned it',timestamp:'2026-10-20T09:02:00.000Z'}]},
    {id:'codex-one',provider:'codex',title:'Build the API',folder:'frontend',cwd:'/workspace/example/frontend',updatedAt:'2026-10-20T09:03:00.000Z',messages:[{sourceId:'x1',role:'user',text:'Build the API',timestamp:'2026-10-20T09:01:00.000Z'},{sourceId:'x2',role:'assistant',text:'Codex built it',timestamp:'2026-10-20T09:03:00.000Z'}]},
    {id:'codex-new',provider:'codex',title:'Start new app',folder:'new-app',cwd:'/workspace/new-app',updatedAt:'2026-10-19T09:00:00.000Z',messages:[{sourceId:'n1',role:'user',text:'Start new app',timestamp:'2026-10-19T09:00:00.000Z'}]}];
  const ensureChat=project=>{if(!canonical.has(project.id)){const conversation=newConversation();canonical.set(project.id,conversation);conversations.push(conversation);project.conversationId=conversation.id;chatCreations++;}return canonical.get(project.id);};
  const providerStatus=provider=>({available:provider==='gemini'?false:available,...providers[provider]});
  const providerAccount=provider=>({installed:providerStatus(provider).available,authenticated:typeof authenticated==='object'?authenticated[provider]??'unknown':provider==='gemini'?'unknown':authenticated,billingSource:typeof billingSource==='object'?billingSource[provider]??'unknown':provider==='gemini'?'unknown':billingSource,usage:'unknown',...(provider==='gemini'?{message:'Configure authentication in Gemini CLI.'}:{})});
  if(existing)for(const project of projects)ensureChat(project);
  async function fetch(url,options={}){
    const address=new URL(url,'http://127.0.0.1:4318');const request={path:address.pathname,projectId:address.searchParams.get('projectId'),params:Object.fromEntries(address.searchParams),method:options.method||'GET',body:options.body?JSON.parse(options.body):null};requests.push(request);
    const next=()=>{
      if (request.path === '/api/commands/review') return response({ plan: null, run: null, error: null });
      if (request.path.startsWith('/api/commands')) {
        assert(projects.some(project=>project.id===request.projectId),'Project commands must name the current workspace.');
        let saved=commandStates.get(request.projectId); if(!saved){saved={commands:[],sessions:{}};commandStates.set(request.projectId,saved);}
        // A stand-in for the commands API: named commands, each with its latest session.
        if(request.path==='/api/commands')return response(clone({commands:saved.commands,sessions:Object.fromEntries(Object.entries(saved.sessions).map(([id,session])=>[id,(request.params.output===undefined||request.params.output===id)?session:(({output,ansi,...rest})=>rest)(session)]))}));
        if(request.path==='/api/commands/detect')return response({manager:'npm',suggestions:[{name:'dev',command:'npm run dev'},{name:'test',command:'npm run test',test:true}],message:'Nothing found here.'});
        const action=request.path.slice('/api/commands/'.length),body=request.body||{};
        if(action==='save'){
          const existing=saved.commands.find(command=>command.id===body.id),id=existing?.id||body.name.toLowerCase().replace(/[^a-z0-9]+/g,'-');
          const command={id,name:body.name,folderId:body.folderId,directory:body.directory||'',command:body.command,...(body.test?{test:true}:{})};
          saved.commands=existing?saved.commands.map(item=>item===existing?command:item):[...saved.commands,command];
          if(body.test)saved.commands=saved.commands.map(item=>item.id===id?item:(({test,...rest})=>rest)(item));
          return response(clone(command));
        }
        const command=saved.commands.find(item=>item.id===body.id);assert(command,'A command action names a saved command.');
        if(action==='start'||action==='restart'){saved.sessions[command.id]={id:randomUUID(),commandId:command.id,name:command.name,command:command.command,folderId:command.folderId,status:'running',startedAt:new Date().toISOString(),output:'ready on http://localhost:3000',ansi:'\u001b[32mready\u001b[39m on http://localhost:3000',cwd:'/workspace/example/frontend',exitCode:null,urls:['http://localhost:3000/']};return response(clone(saved.sessions[command.id]),202);}
        if(action==='stop'){assert.equal(body.sessionId,saved.sessions[command.id].id);saved.sessions[command.id].status='stopped';return response(clone(saved.sessions[command.id]));}
        if(action==='clear'){delete saved.sessions[command.id];return response({});}
        if(action==='remove'){saved.commands=saved.commands.filter(item=>item!==command);delete saved.sessions[command.id];return response({});}
      }
      if(request.path==='/api/files')return response({entries:[],nextOffset:null});
      if(request.path==='/api/attachments'&&request.method==='POST'){const id=(snapshots.size+1).toString(16).padStart(64,'0'), file={id,name:request.body.name,kind:'text',mime:'text/plain',bytes:10};snapshots.set(id,file);return response(file,201);}
      if(request.path==='/api/attachments/preview')return response({...snapshots.get(request.params.id),text:'snapshot'});
      if(request.path==='/api/preferences'){if(request.method==='POST')preferences={...preferences,...preferencePatch(request.body,preferences)};return response(publicPreferences(preferences,projects.length>0));}
      if(request.path==='/api/local-models') { const target=projects.find(item=>item.id===request.projectId);assert(target);return response({installed:true,endpoint:'http://127.0.0.1:11434',models:[{id:'fixture-local:8b',model:'fixture-local:8b',digest:'a'.repeat(64),parameterSize:'8B',contextWindow:65536}],context:{conversationId:ensureChat(target).id,workspaceSignature:'fixture-scope',mode:ensureChat(target).mode}}); }
      if(request.path==='/api/local-models/start') { const target=projects.find(item=>item.id===request.projectId);assert(target);if(submissions.has(request.body.requestId))return response({...submissions.get(request.body.requestId),duplicate:true},202);submissions.set(request.body.requestId,{runId:'local-run',requestId:request.body.requestId});const conversation=ensureChat(target);conversation.messages.push({id:'local-reply',role:'assistant',provider:'codex',connection:'local',model:request.body.model,text:'Local task complete.'});conversation.lastRun={provider:'codex',connection:'local',model:request.body.model,status:'complete'};conversation.status='complete';return response({runId:'local-run',requestId:request.body.requestId},202); }
      if(request.path==='/api/appearance'){if(request.method==='POST'){try{preferences={...preferences,...preferencePatch({theme:request.body.theme},preferences)};}catch(error){return response({error:error.message},400);}return response({theme:request.body.theme});}return response({theme:publicPreferences(preferences,true).theme});}
      if(request.path==='/api/handoff-preferences'){if(request.method==='POST')handoffPreferences={...handoffPreferences,...request.body};return response(handoffPreferences);}
      if(request.path==='/api/sharing/config')return response({baseUrl:null});
      const rename=request.path.match(/^\/api\/projects\/([^/]+)$/);if(rename&&request.method==='POST'){const project=projects.find(item=>item.id===rename[1]);if(request.body.name!==undefined)project.name=request.body.name;if(request.body.previousConversationsDismissed!==undefined)project.previousConversationsDismissed=request.body.previousConversationsDismissed;return response(clone(project));}
      if(request.path==='/api/projects'&&request.method==='GET')return response(clone(projects));
      if(request.path==='/api/projects'&&request.method==='POST'){
        assert(Array.isArray(request.body.folders),'Workspace creation must explicitly list its folders.');
        const paths=request.body.folders;const added={id:'project-'+(projects.length+1),name:request.body.name||paths[0].split('/').pop(),path:paths[0],available:true,folders:paths.map((folderPath,index)=>folder('folder-'+index,folderPath.split('/').pop(),folderPath))};projects.push(added);return response(clone(added),201);
      }
      const account=request.path.match(/^\/api\/providers\/(codex|claude|gemini)\/account$/);
      const usageRead=request.path.match(/^\/api\/providers\/(codex|claude|gemini)\/usage$/);
      if(request.path==='/api/import-sources'){const {scope,provider}=request.params;const project=projects.find(project=>project.id===request.projectId);if(scope==='workspace')assert(project,'Workspace-scoped discovery names its workspace.');return response({sessions:importSources.filter(row=>row.provider===provider&&(scope!=='workspace'||project.folders.some(folder=>folder.path===row.cwd))).map(({messages,...row})=>clone(row)),nextCursor:null});}
      if(request.path==='/api/import-sources/preview'){const source=importSources.find(row=>row.provider===request.body.provider&&row.id===request.body.sessionId);return response({provider:source.provider,sessionId:source.id,title:source.title,cwd:source.cwd,digest:'digest-'+source.id,messageCount:source.messages.length,clipped:false,messages:clone(source.messages)});}
      if(request.path==='/api/import-sources/file-preview'){const shared=request.body.package;assert.equal(shared.schema,'ai-relay.conversation');return response({provider:'file',sessionId:shared.id,title:shared.workspace.name,cwd:null,folders:shared.workspace.folders,exportedAt:shared.exportedAt,context:null,clipped:false,messages:shared.messages.map(message=>({sourceId:message.id,role:message.role,text:message.text,provider:message.provider,timestamp:message.createdAt})),messageCount:shared.messages.length,digest:'digest-'+shared.id});}
      if(request.path==='/api/import-sources/import'){
        const chosen=(request.body.sessions||[]).map(item=>{const source=importSources.find(row=>row.provider===item.provider&&row.id===item.sessionId);assert.equal(item.approvedDigest,'digest-'+source.id,'Only reviewed content is imported.');return source;});
        for(const item of request.body.files||[]){assert.equal(item.approvedDigest,'digest-'+item.package.id,'Only the reviewed file is imported.');chosen.push({provider:'file',cwd:null,messages:item.package.messages.map(message=>({sourceId:message.id,role:message.role,text:message.text,provider:message.provider,timestamp:message.createdAt}))});}
        let target=projects.find(project=>project.id===request.body.projectId);const where=chosen.find(source=>source.cwd)?.cwd||request.body.folders?.[0];
        if(!target){assert(where,'A new workspace needs a local folder.');target={id:'project-'+(projects.length+1),name:request.body.name,path:where,available:true,folders:[folder('imported',where.split('/').pop(),where)]};projects.push(target);}
        const chat=ensureChat(target),merged=chosen.flatMap(source=>source.messages.map(message=>({...message,provider:source.provider==='file'?message.provider:source.provider}))).sort((a,b)=>a.timestamp.localeCompare(b.timestamp));
        chat.messages.push(...merged.map(({timestamp,sourceId,...message})=>({...message,id:sourceId,imported:true,createdAt:timestamp})));
        target.previousConversationsDismissed=true;
        return response({imported:merged.length,updated:0,duplicate:false,conversationId:chat.id,projectId:target.id,projectName:target.name,conversations:chosen.length,missingFolders:[]});
      }
      if(usageRead){assert.equal(request.method,'GET','Usage is read-only.');return response(usage?.[usageRead[1]]||{provider:usageRead[1],available:false,reason:'Not reported.'});}
      if(account){assert.equal(request.method,'GET','Account discovery is metadata-only.');if(accountErrors.includes(account[1]))return response({error:'Account metadata is unavailable.'},503);return response(providerAccount(account[1]));}
      const workspaceAction=request.path.match(/^\/api\/projects\/([^/]+)\/(remove|restore)$/);
      if(workspaceAction){assert.equal(request.method,'POST');const id=workspaceAction[1];if(workspaceAction[2]==='remove'){const index=projects.findIndex(project=>project.id===id);if(index>=0)removedProjects.set(id,projects.splice(index,1)[0]);return response({id,removed:true});}const restored=removedProjects.get(id)||projects.find(project=>project.id===id);assert(restored);if(!projects.some(project=>project.id===id))projects.push(restored);removedProjects.delete(id);return response(clone(restored));}
      const membership=request.path.match(/^\/api\/projects\/([^/]+)\/folders(?:\/([^/]+)\/remove)?$/);
      if(membership){const selected=projects.find(project=>project.id===membership[1]);assert(selected);if(membership[2]){if(selected.folders.length<=1)return response({error:'A workspace needs a folder.'},400);selected.folders=selected.folders.filter(folder=>folder.id!==membership[2]);}else{for(const folderPath of request.body.folders||[request.body.path])selected.folders.push(folder(randomUUID(),folderPath.split('/').pop(),folderPath));}selected.path=selected.folders[0].path;return response(clone(selected));}
      if (request.path==='/api/providers/gemini/models') return response({models:[],source:'native-cli',manualSelection:true});
      if (/^\/api\/providers\/(codex|claude)\/models$/.test(request.path)) return response({models:[{id:'gpt-6.1-sol',value:'gpt-6.1-sol',displayName:'Model One',isDefault:true,defaultReasoningEffort:'medium',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}]},{id:'gpt-6-sol',value:'gpt-6-sol',displayName:'Model Two',supportedEffortLevels:['low','medium']}]});
      const selected=projects.find(project=>project.id===request.projectId);assert(selected,'Project-owned requests need an explicit valid project ID.');

      if (request.path==='/api/git') return response({totalChanges:1,checkedAt:new Date().toISOString(),repositories:[{folderId:'frontend',name:'Frontend',available:true,branch:'feature/design',totalChanges:1,changes:[{path:'app.js',code:' M',staged:false}],commits:[{hash:'abc',shortHash:'abc123',author:'Fixture author',date:new Date().toISOString(),subject:'Improve workspace navigation'}]}]});
      if (request.path==='/api/git/diff') return response({folderId:'frontend',path:'app.js',code:' M',diff:'diff --git a/app.js b/app.js\nindex 1..2 100644\n--- a/app.js\n+++ b/app.js\n@@ -1,2 +1,2 @@\n const value = 1;\n--- old SQL comment\n+// updated\n',truncated:false});
      if (request.path==='/api/imports/preview') return response({provider:'codex',sessionId:'external-one',title:'Existing native task',digest:'reviewed-source',messageCount:2,messages:[{sourceId:'u',role:'user',text:'Original task'},{sourceId:'a',role:'assistant',text:'Saved native answer'}]});
      if (request.path==='/api/imports') {
        if (request.method==='GET') return response({sessions:[{id:'external-one',provider:'codex',title:'Existing native task',folder:'Frontend',updatedAt:new Date().toISOString()}],nextCursor:null});
        assert.equal(request.body.approvedDigest,'reviewed-source');const chat=ensureChat(selected);chat.messages.push({id:'imported-one',provider:'codex',role:'user',text:'Original task',imported:true},{id:'imported-two',provider:'codex',role:'assistant',text:'Saved native answer',imported:true});return response({imported:2,conversationId:chat.id});
      }

      if(request.path==='/api/conversation/export'){const redacted=request.params.redact!=='0';return response({package:{schema:'ai-relay.conversation',version:1,id:'export-one',workspace:{name:selected.name,folders:['frontend']},messages:clone(ensureChat(selected).messages).map(message=>({id:message.id,role:message.role,text:message.text})),digest:'exported'},stats:{messages:ensureChat(selected).messages.length,omitted:0,bytes:420,from:null,to:null,providers:[]},findings:{secrets:1,localPaths:0},redacted});}
      if(request.path==='/api/budget')return response({policy:{},defaults:{},quota:{},task:null});
      if(request.path==='/api/status')return response({verificationCadence:preferences.verificationCadence || 'as-needed',workspace:selected.path,projectId:selected.id,project:clone(selected),providers:{codex:providerStatus('codex'),claude:providerStatus('claude'),gemini:providerStatus('gemini')},runningConversationId:canonical.get(selected.id)?.status==='running'?canonical.get(selected.id).id:null});
      if(request.path==='/api/conversation'){
        const rawChat = ensureChat(selected);
        const allMsgs = rawChat.messages;
        const chat = { ...rawChat };
        if(request.params?.since !== undefined){
          const since = Number(request.params.since);
          const changed = allMsgs.filter(m => (m.seq || 0) > since);
          chat.messages = changed;
          chat.messageCount = allMsgs.length;
          return response(clone(chat));
        }
        if(request.params?.toRun){
          const idx = allMsgs.findIndex(m => m.runId === request.params.toRun);
          if(idx !== -1){
            let start = idx;
            while(start > 0 && !(allMsgs[start].role === 'user' && !allMsgs[start].steer)) start--;
            chat.earlier = start;
            chat.messages = allMsgs.slice(start);
            chat.messageCount = allMsgs.length;
            return response(clone(chat));
          }
        }
        if(request.params?.toMessage){
          const idx = allMsgs.findIndex(m => m.id === request.params.toMessage);
          if(idx !== -1){
            let start = idx;
            while(start > 0 && !(allMsgs[start].role === 'user' && !allMsgs[start].steer)) start--;
            chat.earlier = start;
            chat.messages = allMsgs.slice(start);
            chat.messageCount = allMsgs.length;
            return response(clone(chat));
          }
        }
        if(request.params?.limit){
          const limit = Number(request.params.limit);
          let end = allMsgs.length;
          if(request.params.before){
            const idx = allMsgs.findIndex(m => m.id === request.params.before);
            if(idx !== -1) end = idx;
          }
          const start = Math.max(0, end - limit);
          chat.earlier = start;
          chat.messages = allMsgs.slice(start, end);
          chat.messageCount = allMsgs.length;
          return response(clone(chat));
        }
        return response(clone(rawChat));
      }
      if(request.path==='/api/conversation/search'){
        const q = (request.params?.q || '').toLowerCase().trim();
        const chat = ensureChat(selected);
        const matches = [];
        if(q){
          for(let i=0; i<chat.messages.length; i++){
            const m = chat.messages[i];
            if(m.text && m.text.toLowerCase().includes(q)){
              matches.push({index: i, id: m.id, role: m.role, runId: m.runId || null, text: m.text.slice(0, 100)});
            }
          }
        }
        return response({query: q, matches});
      }
      if(request.path==='/api/collaboration/handoffs/prepare'){const body=request.body;const outgoing=body.draft?sealPackage(body.draft):sealPackage({schema:'ai-relay.handoff',version:1,id:randomUUID(),createdAt:'2026-10-20T00:00:00.000Z',mode:body.mode||'context',goal:body.goal||'',problem:body.problem||'',expectedOutcome:body.expectedOutcome||'',decisions:body.decisions||[],tasks:body.tasks||[],messages:[],files:[],baseline:[]});return response({package:outgoing,warnings:[]});}
      if(request.path==='/api/collaboration/handoffs/approve'){const record={id:request.body.package.id,package:request.body.package,direction:'outgoing',status:'approved'};handoffs.push(record);return response(clone(record));}
      const match=request.path.match(/^\/api\/conversations\/([^/]+)(?:\/(provider|messages|continue|routing))?$/);
      if(match){const conversation=canonical.get(selected.id);assert(conversation&&conversation.id===match[1],'The browser must target this workspace’s permanent conversation.');if(request.method==='GET')return response(clone(conversation));if(match[2]==='routing'){conversation.routing=request.body.mode?{mode:request.body.mode,allowApi:request.body.allowApi===true,check:request.body.check===true}:null;return response(clone(conversation));}if(match[2]==='provider'){const provider=request.body.provider,mode=request.body.mode,approvalPolicy=request.body.approvalPolicy||'ask',model=request.body.model===undefined?conversation.models[provider]||null:request.body.model;conversation.efforts ||= {};const effort=request.body.effort===undefined?conversation.efforts[provider]?.[model||'default']??null:request.body.effort;Object.assign(conversation,{provider,mode,approvalPolicy,model,effort});conversation.models[provider]=model;conversation.efforts[provider] ||= {};conversation.efforts[provider][model||'default']=effort;return response(clone(conversation));}if(['messages','continue'].includes(match[2])){if(!submissions.has(request.body.requestId)){submissions.set(request.body.requestId,{runId:randomUUID()});conversation.messages.push({id:randomUUID(),role:'user',text:request.body.text||'Continue',createdAt:'2026-10-20T00:00:00.000Z'});}conversation.status='complete';return response(submissions.get(request.body.requestId),202);}}
      throw new Error('Unexpected browser request: '+request.method+' '+request.path);
    };return intercept?intercept(request,next):next();
  }
  // prefers-color-scheme reports the OS appearance; setSystemDark changes it the way the OS would.
  const colorScheme={matches:systemDark,listeners:[],addEventListener(type,fn){if(type==='change')this.listeners.push(fn);}};
  if(wide||theme)window.matchMedia=query=>query==='(prefers-color-scheme: dark)'?colorScheme:{matches:wide};
  const quitListeners=[];if(desktop)window.relayDesktop={token:'desktop-test-token',pickFolder:async()=>pickedFolders.shift()||null,onQuitting:callback=>quitListeners.push(callback)};
  if(desktop)Object.assign(window.relayDesktop,{getKeepAwake:async()=>({enabled:false,active:false,runningCount:0}),setKeepAwake:async enabled=>{awakeChanges.push(enabled);return {enabled,active:false,runningCount:0};},onKeepAwakeChanged:callback=>{window.addEventListener('desktop-keep-awake',event=>callback(event.detail));return ()=>{};}});
  // The menu bar's side of the bridge: commands arrive through onMenuCommand, and reported states are cloned as IPC would.
  if(desktop)Object.assign(window.relayDesktop,{onMenuCommand:callback=>{menuListeners.push(callback);return ()=>{};},setMenuState:state=>{menuStates.push(clone(state));}});
  if(desktop){launch ||= {version:'0.9.1',previousVersion:null,updated:false,releases:[]};Object.assign(window.relayDesktop,{getLaunchState:async()=>clone(launch),acknowledgeUpdate:async()=>{updateAcknowledgements.push(launch.version);launch={...launch,updated:false};return clone(launch);},openExternal:async url=>{externalLinks.push(url);}});}
  // The updater's side of the bridge: calls are recorded, and the main process's answers and pushed states are cloned as IPC would.
  const eventSources=[],terminals=[],spoken=[];
  const updateCalls=[],updateListeners=[];let updateState=update&&clone(update);
  const answer=(name,next)=>async(...args)=>{updateCalls.push([name,...args]);if(next)updateState={...updateState,...next(...args)};return clone(updateState);};
  if(desktop&&update)Object.assign(window.relayDesktop,{getUpdateState:answer('get'),checkForUpdates:answer('check',()=>({status:updateState.latest?'available':'current'})),installUpdate:answer('install',()=>({status:'downloading',progress:{received:0,total:null}})),restartToUpdate:answer('restart',()=>({status:'installing'})),cancelUpdate:answer('cancel',()=>({status:updateState.status==='waiting'?'ready':'available',progress:null})),skipUpdate:answer('skip',version=>({skipped:version})),setAutomaticUpdates:answer('automatic',automatic=>({automatic})),onUpdateState:callback=>{updateListeners.push(callback);return ()=>{};}});
  // Custom Highlight API stand-ins: ranges record their boundaries, and the registry is a Map.
  class Range{setStart(node,offset){this.startContainer=node;this.startOffset=offset;}setEnd(node,offset){this.endContainer=node;this.endOffset=offset;}getBoundingClientRect(){return this.startContainer.parentNode.getBoundingClientRect();}}
  class Highlight extends Set{constructor(...ranges){super(ranges);this.priority=0;}}
  const highlights=new Map();document.createRange=()=>new Range();
  const windowClaims=[],windowOpens=[],windowListeners=[],addressChanges=[],windowMenus=[],laneReports=[];
  const context=vm.createContext({...(address!==null?{location:{search:address},history:{state:null,replaceState:(_state,_title,url)=>addressChanges.push(url)}}:{}),URLSearchParams,document,window,fetch,console,CSS:{highlights},Highlight,crypto:{randomUUID},CustomEvent:UIEvent,Event:UIEvent,EventSource:class extends Events{constructor(url){super();this.url=url;eventSources.push(this);}close(){this.closed=true;}},requestAnimationFrame:fn=>fn(),setTimeout:(fn,delay)=>{const id=++timerId;timers.set(id,{fn,delay});return id;},clearTimeout:id=>timers.delete(id),setInterval:()=>++timerId,clearInterval:id=>timers.delete(id),cancelAnimationFrame:()=>{},localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,String(value))},URL,Blob,FileReader,navigator:{clipboard:{writeText:async text=>{copiedTexts.push(String(text));}}}});
  // The page's words (#27): English unless a test loads a catalog, as /locale.js does.
  vm.runInContext(fs.readFileSync(new URL('../public/i18n.js',import.meta.url),'utf8'),context,{filename:'public/i18n.js'});if(locale)window.codeshiText.load(locale);
  if(theme)vm.runInContext(fs.readFileSync(new URL('../public/theme.js',import.meta.url),'utf8'),context,{filename:'public/theme.js'});
  vm.runInContext(fs.readFileSync(new URL('../public/routing.js',import.meta.url),'utf8'),context,{filename:'public/routing.js'});
  if(experimentalUI)vm.runInContext(fs.readFileSync(new URL('../public/experimental.js',import.meta.url),'utf8'),context,{filename:'public/experimental.js'});
  const previewOpens=[],previewListeners=[],previewCloses=[];
  // Workspaces in windows of their own (#203): windows.elsewhere lists those another window shows.
  if(windows)window.relayDesktop=Object.assign(window.relayDesktop||{},{claimWorkspace:async input=>{windowClaims.push(clone(input));return !input.initial&&windows.elsewhere?.includes(input.projectId)?{elsewhere:true}:{here:true};},workspacesElsewhere:async()=>[...(windows.elsewhere||[])],openWorkspaceWindow:async id=>{windowOpens.push(id);return {opened:true};},workspaceMenu:async(id,extra)=>{windowMenus.push([id,clone(extra||{})]);return windows.menu??null;},setLanes:ids=>{laneReports.push([...ids]);},onWindowsChanged:callback=>{windowListeners.push(callback);return ()=>{};}});
  if(previewUI)window.relayDesktop=Object.assign(window.relayDesktop||{},{openPreview:async input=>{previewOpens.push(clone(input));return true;},closePreviews:async input=>{previewCloses.push(clone(input));return input.urls.length;},onPreviewPick:callback=>{previewListeners.push(callback);return ()=>{};}});
  vm.runInContext(fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8'),context,{filename:'public/app.js'});if(accountsUI)vm.runInContext(fs.readFileSync(new URL('../public/accounts.js',import.meta.url),'utf8'),context,{filename:'public/accounts.js'});if(questionsUI)vm.runInContext(fs.readFileSync(new URL('../public/questions.js',import.meta.url),'utf8'),context,{filename:'public/questions.js'});if(workbench){vm.runInContext(fs.readFileSync(new URL('../public/settings.js',import.meta.url),'utf8'),context,{filename:'public/settings.js'});vm.runInContext(fs.readFileSync(new URL('../public/workbench.js',import.meta.url),'utf8'),context,{filename:'public/workbench.js'});}
  if(tabsUI||commandsUI)for(const name of ['main-tabs','sidebar-tools'])vm.runInContext(fs.readFileSync(new URL(`../public/${name}.js`,import.meta.url),'utf8'),context,{filename:`public/${name}.js`});
  if(insights)vm.runInContext(fs.readFileSync(new URL('../public/insights.js',import.meta.url),'utf8'),context,{filename:'public/insights.js'});
  if(modelPickerUI)vm.runInContext(fs.readFileSync(new URL('../public/model-picker.js',import.meta.url),'utf8'),context,{filename:'public/model-picker.js'});
  if(layoutUI)vm.runInContext(fs.readFileSync(new URL('../public/layout.js',import.meta.url),'utf8'),context,{filename:'public/layout.js'});
  if(agentsUI)vm.runInContext(fs.readFileSync(new URL('../public/agents-panel.js',import.meta.url),'utf8'),context,{filename:'public/agents-panel.js'});
  if(agentsUI)for(const name of ['parallel-tasks','brief-panel','memory','skills','smart-results','tasks-panel'])vm.runInContext(fs.readFileSync(new URL(`../public/${name}.js`,import.meta.url),'utf8'),context,{filename:`public/${name}.js`});
  if(historyUI)vm.runInContext(fs.readFileSync(new URL('../public/conversation-history.js',import.meta.url),'utf8'),context,{filename:'public/conversation-history.js'});
  if(desktopControls)vm.runInContext(fs.readFileSync(new URL('../public/desktop-controls.js',import.meta.url),'utf8'),context,{filename:'public/desktop-controls.js'});
  if(setup)vm.runInContext(fs.readFileSync(new URL('../public/setup.js',import.meta.url),'utf8'),context,{filename:'public/setup.js'});
  if(updatesUI)vm.runInContext(fs.readFileSync(new URL('../public/updates.js',import.meta.url),'utf8'),context,{filename:'public/updates.js'});
  if(localUI)vm.runInContext(fs.readFileSync(new URL('../public/local-models.js',import.meta.url),'utf8'),context,{filename:'public/local-models.js'});
  if(previewUI)vm.runInContext(fs.readFileSync(new URL('../public/preview.js',import.meta.url),'utf8'),context,{filename:'public/preview.js'});
  if(commandsUI)vm.runInContext(fs.readFileSync(new URL('../public/project-commands.js',import.meta.url),'utf8'),context,{filename:'public/project-commands.js'});
  if(filesUI)vm.runInContext(fs.readFileSync(new URL('../public/files.js',import.meta.url),'utf8'),context,{filename:'public/files.js'});
  if(searchUI)vm.runInContext(fs.readFileSync(new URL('../public/conversation-search.js',import.meta.url),'utf8'),context,{filename:'public/conversation-search.js'});
  if(reviewsUI)vm.runInContext(fs.readFileSync(new URL('../public/agent-review.js',import.meta.url),'utf8'),context,{filename:'public/agent-review.js'});
  if(automaticReviewUI)vm.runInContext(fs.readFileSync(new URL('../public/automatic-review.js',import.meta.url),'utf8'),context,{filename:'public/automatic-review.js'});
  if(githubUI)vm.runInContext(fs.readFileSync(new URL('../public/github-context.js',import.meta.url),'utf8'),context,{filename:'public/github-context.js'});
  if(orchestrationUI)vm.runInContext(fs.readFileSync(new URL('../public/orchestration.js',import.meta.url),'utf8'),context,{filename:'public/orchestration.js'});
  if(orchestrationUI)vm.runInContext(fs.readFileSync(new URL('../public/plan-view.js',import.meta.url),'utf8'),context,{filename:'public/plan-view.js'});
  if(boardUI)vm.runInContext(fs.readFileSync(new URL('../public/board.js',import.meta.url),'utf8'),context,{filename:'public/board.js'});
  if(rewindUI)vm.runInContext(fs.readFileSync(new URL('../public/rewind.js',import.meta.url),'utf8'),context,{filename:'public/rewind.js'});
  // The Plan is a view beside Normal and Flow, so its button and the view change are flow.js's.
  if(boardUI||deckUI)flowUI=true;
  if(deckUI)lanesUI=true;
  if(flowUI) {
    vm.runInContext(fs.readFileSync(new URL('../public/project-review.js',import.meta.url),'utf8'),context,{filename:'public/project-review.js'});
    vm.runInContext(fs.readFileSync(new URL('../public/flow.js',import.meta.url),'utf8'),context,{filename:'public/flow.js'});
    vm.runInContext(fs.readFileSync(new URL('../public/flow-lounge-puzzles.js',import.meta.url),'utf8'),context,{filename:'public/flow-lounge-puzzles.js'});
    vm.runInContext(fs.readFileSync(new URL('../public/flow-lounge.js',import.meta.url),'utf8'),context,{filename:'public/flow-lounge.js'});
  }
  if(splitUI){vm.runInContext(fs.readFileSync(new URL('../public/split-offer.js',import.meta.url),'utf8'),context,{filename:'public/split-offer.js'});vm.runInContext(fs.readFileSync(new URL('../public/split-progress.js',import.meta.url),'utf8'),context,{filename:'public/split-progress.js'});}
  if(alertsUI)vm.runInContext(fs.readFileSync(new URL('../public/alerts.js',import.meta.url),'utf8'),context,{filename:'public/alerts.js'});
  if(update)vm.runInContext(fs.readFileSync(new URL('../public/updater.js',import.meta.url),'utf8'),context,{filename:'public/updater.js'});
  // A stand-in for xterm.js: it records what the page writes and lets a test type into it. With realTerminal, the page
  // gets the real xterm.js and its web links addon instead (see realXterm).
  if(terminalUI||cliUI){
    if(realTerminal){const xterm=realXterm();window.Terminal=class extends xterm.Terminal{constructor(options){super(options);terminals.push(this);}open(host){this.host=host;}};window.WebLinksAddon=xterm.WebLinksAddon;}
    else window.Terminal=class{constructor(options){this.options=options;this.written='';this.cols=80;this.rows=24;this.focused=0;terminals.push(this);}loadAddon(){}open(host){this.host=host;}onData(fn){this.type=fn;}onResize(fn){this.resized=fn;}write(data){this.written+=data;}reset(){this.written='';}focus(){this.focused++;}dispose(){this.disposed=true;}};
    window.FitAddon={FitAddon:class{activate(){}dispose(){}fit(){}}};
    vm.runInContext(fs.readFileSync(new URL('../public/terminal-links.js',import.meta.url),'utf8'),context,{filename:'public/terminal-links.js'});
    if(terminalUI)vm.runInContext(fs.readFileSync(new URL('../public/terminal.js',import.meta.url),'utf8'),context,{filename:'public/terminal.js'});
    if(cliUI)vm.runInContext(fs.readFileSync(new URL('../public/cli-tab.js',import.meta.url),'utf8'),context,{filename:'public/cli-tab.js'});
  }
  // A stand-in for the system's speech synthesis: it records what would be spoken.
  if(voiceUI){
    window.SpeechSynthesisUtterance=class{constructor(text){this.text=text;}};
    window.speechSynthesis={utterances:[],speak(utterance){spoken.push(utterance.text);this.utterances.push(utterance);},cancel(){},getVoices:()=>[]};
    vm.runInContext(fs.readFileSync(new URL('../public/voice.js',import.meta.url),'utf8'),context,{filename:'public/voice.js'});
  }
  // A test can move the page's clock, for behaviour that depends on how long you were away.
  if(clock){context.clock=clock;vm.runInContext('Date.now=()=>clock()',context);}
  if(recapUI)vm.runInContext(fs.readFileSync(new URL('../public/recap.js',import.meta.url),'utf8'),context,{filename:'public/recap.js'});
  // Companion lanes (#203) sit in the chat's column, which the fake DOM gives a width.
  if(lanesUI){const main=document.createElement('main');main.className='main-panel';main.getBoundingClientRect=()=>({width:lanesWidth,height:900});document.body.append(main);for(const name of ['phone-logic','companion-lanes',...(deckUI?['workspace-deck']:[])])vm.runInContext(fs.readFileSync(new URL(`../public/${name}.js`,import.meta.url),'utf8'),context,{filename:`public/${name}.js`});}
  if(theme)document.dispatchEvent(new UIEvent('DOMContentLoaded'));
  await flush();assert.equal(window.relayUI.getState().ready,!empty);assert.equal(window.relayUI.getState().loading,false);
  const $=id=>document.getElementById(id);const fire=(id,type)=>$(id).dispatchEvent(new UIEvent(type));const findButton=text=>document.querySelectorAll('button').find(button=>button.textContent===text);
  const labelledInput=label=>{const entry=document.querySelectorAll('label').find(item=>item.textContent.startsWith(label));assert(entry,'Missing field: '+label);return entry.children.find(child=>['INPUT','TEXTAREA','SELECT'].includes(child.tagName));};
  const switchProject=async id=>{$('project-select').value=id;fire('project-select','change');await flush();};
  const textNodes=node=>node.nodeType===3?[node]:node.childNodes.flatMap(textNodes);
  const rangeText=range=>{const nodes=textNodes($('messages')),first=nodes.indexOf(range.startContainer),last=nodes.indexOf(range.endContainer);return nodes.slice(first,last+1).map((node,index)=>node.data.slice(index===0?range.startOffset:0,first+index===last?range.endOffset:undefined)).join('');};
  return {windowClaims,windowOpens,addressChanges,windowMenus,laneReports,windowsChanged:state=>windowListeners.forEach(listener=>listener(state)),quitting:()=>quitListeners.forEach(listener=>listener()),previewOpens,previewCloses,pickInPreview:pick=>Promise.all(previewListeners.map(listener=>listener(pick))),runTimers:()=>{for(const [id,timer] of [...timers]){timers.delete(id);timer.fn();}},document,window,$,fire,findButton,highlights,rangeText,labelledInput,requests,conversations,submissions,handoffs,projects,canonical,pickedFolders,updateAcknowledgements,externalLinks,copiedTexts,storage,switchProject,awakeChanges,menuStates,menu:(name,value)=>{for(const fn of menuListeners)fn(name,value);},eventSources,terminals,spoken,updateCalls,pushUpdate:next=>{updateState={...updateState,...next};for(const fn of updateListeners)fn(clone(updateState));},get chatCreations(){return chatCreations;},setIntercept:fn=>{intercept=fn;},setSystemDark:value=>{colorScheme.matches=value;for(const fn of colorScheme.listeners)fn({matches:value});},state:()=>window.relayUI.getState()};
}

test('late same-project refresh cannot restore superseded provider/access settings',async()=>{
  const ui=await browser(),held=deferred();let waiting=false;
  ui.setIntercept((request,next)=>{if(!waiting&&request.method==='GET'&&request.path==='/api/conversation'){waiting=true;const stale=next();return held.promise.then(()=>stale);}return next();});
  const refreshing=ui.window.relayUI.refresh();await flush();assert.equal(waiting,true);
  ui.$('select-claude').click();ui.$('mode-select').value='read';ui.fire('mode-select','change');await flush();assert.equal(ui.state().settingsPending,0,'Finish settings POSTs before releasing the older GET.');assert.equal(ui.conversations[0].provider,'claude');assert.equal(ui.conversations[0].mode,'read');
  held.resolve();await refreshing;await flush();assert.equal(ui.state().provider,'claude');assert.equal(ui.state().mode,'read');assert.equal(ui.$('select-claude').getAttribute('aria-pressed'),'true');assert.equal(ui.$('mode-select').value,'read');
});

for(const existing of [true,false])test('accepted-send response loss preserves requestId on retry '+(existing?'in an existing chat':'when the canonical chat is first opened'),async()=>{
  const ui=await browser({existing});let lost=false;ui.setIntercept((request,next)=>{const result=next();if(request.path.endsWith('/messages')&&!lost){lost=true;throw new Error('Response lost after acceptance and completion.');}return result;});
  ui.$('message-input').value='Fix this task exactly once';ui.fire('message-input','input');ui.fire('composer','submit');ui.fire('composer','submit');await flush();assert.equal(lost,true);assert.equal(ui.state().pending,null);assert.equal(ui.$('notice').hidden,false);assert.equal(ui.$('message-input').value,'Fix this task exactly once');assert.equal(ui.submissions.size,1);
  ui.$('notice-retry').click();await flush();const sends=ui.requests.filter(request=>request.path.endsWith('/messages'));assert.equal(sends.length,2);assert.match(sends[0].body.requestId,/^[a-f0-9-]{36}$/);assert.equal(sends[1].body.requestId,sends[0].body.requestId);assert.equal(sends[1].path,sends[0].path);assert.equal(ui.submissions.size,1);assert.equal(ui.$('message-input').value,'');assert.equal(ui.conversations.length,1);
  assert.equal(ui.requests.filter(request=>request.path==='/api/conversations'&&request.method==='POST').length,0,'The UI never creates additional conversations.');assert.equal(ui.chatCreations,1);
});

test('offline Ask a Friend remains enabled with both CLIs absent and request controls never submit model messages',async()=>{
  const ui=await browser({existing:false,available:false,workbench:true});assert.equal(ui.$('select-codex').disabled,true);assert.equal(ui.$('select-claude').disabled,true);assert.equal(ui.$('send-button').disabled,true);assert.equal(ui.$('ask-friend').disabled,false);
  ui.$('ask-friend').click();await flush();assert.equal(ui.$('workbench').open,true);ui.labelledInput('Goal').value='Offline request';ui.findButton('Prepare offline preview').click();await flush();
  const editor=ui.labelledInput('Editable package JSON'),outgoing=JSON.parse(editor.value);assert.equal(outgoing.goal,'Offline request');assert.equal(outgoing.mode,'context');assert.equal(outgoing.messages.length,0);assert.equal(ui.findButton('Approve exact package').disabled,false);
  outgoing.goal='Explicitly edited offline goal';editor.value=JSON.stringify(outgoing);editor.dispatchEvent(new UIEvent('input'));assert.equal(ui.findButton('Approve exact package').disabled,true);ui.findButton('Refresh edited preview').click();await flush();const refreshed=JSON.parse(editor.value);assert.notEqual(refreshed.integrity,outgoing.integrity);
  ui.labelledInput('I inspected the exact package').checked=true;ui.findButton('Approve exact package').click();await flush();assert.equal(ui.handoffs.length,1);assert.equal(ui.handoffs[0].package.integrity,refreshed.integrity);assert(ui.findButton('Export approved request'));
  assert.equal(ui.requests.filter(request=>/\/(?:messages|continue)$/.test(request.path)).length,0);assert.equal(ui.requests.filter(request=>request.path.startsWith('/api/providers/')).length,0);assert.equal(ui.requests.filter(request=>/\/(?:publish|retrieve|revoke)$/.test(request.path)).length,0,'Approval cannot publish implicitly.');const prepared=ui.requests.find(request=>request.path==='/api/collaboration/handoffs/prepare');assert.equal(prepared.body.messageIds.length,0);assert.equal(prepared.body.files.length,0);assert.equal(prepared.body.newPaths.length,0);
});


test('each workspace automatically opens one permanent chat and switching preserves separate drafts',async()=>{
  const ui=await browser({moreProjects:true});const firstId=ui.state().conversation.id;
  assert.equal(ui.$('new-chat'),null);assert.equal(ui.$('conversation-list'),null);assert.equal(ui.$('history-toggle'),null);
  assert.equal(ui.$('workspace-count').textContent,'2');assert(ui.$('workspace-list').textContent.includes('Frontend'));assert(ui.$('workspace-list').textContent.includes('Backend'));
  ui.$('message-input').value='first workspace draft';ui.fire('message-input','input');
  await ui.switchProject('project-two');const secondId=ui.state().conversation.id;assert.notEqual(firstId,secondId);assert.equal(ui.$('message-input').value,'');
  ui.$('message-input').value='second workspace draft';ui.fire('message-input','input');await ui.switchProject('project-one');assert.equal(ui.state().conversation.id,firstId);assert.equal(ui.$('message-input').value,'first workspace draft');
  await ui.window.relayUI.ensureConversation();await ui.window.relayUI.ensureConversation();await ui.window.relayUI.refresh();assert.equal(ui.state().conversation.id,firstId);assert.equal(ui.chatCreations,2);assert.equal(ui.requests.filter(request=>request.path==='/api/conversations').length,0);
});

test('workspace creation explicitly accepts multiple folders and opens its canonical chat without a create-chat request',async()=>{
  const ui=await browser({empty:true,existing:false,desktop:true});assert.equal(ui.$('project-empty-state').hidden,false);assert.equal(ui.$('send-button').disabled,true);
  ui.$('add-first-project').click();ui.$('project-name').value='Full stack';ui.$('project-paths').value='/workspace/frontend';ui.pickedFolders.push('/workspace/backend');ui.$('pick-folder').click();await flush();assert.equal(ui.$('project-paths').value,'/workspace/frontend\n/workspace/backend');
  ui.$('project-paths').value+='\n/workspace/frontend';ui.fire('project-form','submit');await flush();const creation=ui.requests.find(request=>request.path==='/api/projects'&&request.method==='POST');assert.deepEqual(creation.body,{name:'Full stack',folders:['/workspace/frontend','/workspace/backend']});assert.equal(ui.state().ready,true);assert.equal(ui.state().conversation.id,ui.canonical.get(ui.state().projectId).id);assert.equal(ui.chatCreations,1);assert.equal(ui.projects[0].folders.length,2);assert.equal(ui.$('project-empty-state').hidden,true);
});

test('adding/removing folders keeps the same chat and draft, including removal of the primary root',async()=>{
  const ui=await browser({moreProjects:true});const chatId=ui.state().conversation.id;
  ui.$('message-input').value='draft across folder changes';ui.fire('message-input','input');ui.findButton('Add folder').click();ui.$('folder-path').value='/workspace/shared';ui.fire('folder-form','submit');await flush();
  assert.equal(ui.projects[0].folders.length,3);assert.equal(ui.state().conversation.id,chatId);assert.equal(ui.$('message-input').value,'draft across folder changes');assert(ui.$('workspace-list').textContent.includes('shared'));
  const remove=ui.document.querySelectorAll('.folder-options').find(button=>button.dataset.folderId==='frontend');remove.click();assert.equal(ui.$('folder-options-dialog').open,true);assert.equal(ui.projects[0].folders.length,3);ui.$('confirm-remove-folder').click();await flush();assert.equal(ui.projects[0].folders.length,2);assert.equal(ui.projects[0].path,'/workspace/example/backend');assert.equal(ui.state().conversation.id,chatId);
  await ui.switchProject('project-two');await ui.switchProject('project-one');assert.equal(ui.$('message-input').value,'draft across folder changes');assert.equal(ui.state().conversation.id,chatId);
  ui.document.querySelectorAll('.folder-options')[0].click();ui.$('confirm-remove-folder').click();await flush();assert.equal(ui.projects[0].folders.length,1);ui.document.querySelectorAll('.folder-options')[0].click();const last=ui.$('confirm-remove-folder');assert.equal(last.disabled,true);const count=ui.requests.length;last.click();await flush();assert.equal(ui.requests.length,count);assert.equal(ui.chatCreations,2);
});

test('folder mutations lock switching while pending and active runs lock folder changes, not workspace selection',async()=>{
  const ui=await browser({moreProjects:true});const held=deferred();let pending=false;
  ui.setIntercept((request,next)=>{const result=next();if(request.path==='/api/projects/project-one/folders'){pending=true;return held.promise.then(()=>result);}return result;});
  ui.findButton('Add folder').click();ui.$('folder-path').value='/workspace/shared';ui.fire('folder-form','submit');await flush();assert.equal(pending,true);assert.equal(ui.$('project-select').disabled,true);await ui.switchProject('project-two');assert.equal(ui.state().projectId,'project-one');held.resolve();await flush();assert.equal(ui.$('project-select').disabled,false);
  ui.canonical.get('project-one').status='running';await ui.window.relayUI.refresh();assert.equal(ui.findButton('Add folder').disabled,true);ui.document.querySelectorAll('.folder-options')[0].click();assert.equal(ui.$('confirm-remove-folder').disabled,true);ui.$('close-folder-options').click();assert.equal(ui.$('project-select').disabled,false);await ui.switchProject('project-two');assert.equal(ui.state().projectId,'project-two');
});

test('late canonical response from a previous workspace cannot replace the current workspace chat',async()=>{
  const ui=await browser({moreProjects:true}),held=deferred();let waiting=false;
  ui.setIntercept((request,next)=>{const result=next();if(!waiting&&request.path==='/api/conversation'&&request.projectId==='project-one'){waiting=true;return held.promise.then(()=>result);}return result;});
  const refreshing=ui.window.relayUI.refresh();await flush();assert.equal(waiting,true);await ui.switchProject('project-two');const current=ui.state().conversation.id;held.resolve();await refreshing;await flush();assert.equal(ui.state().projectId,'project-two');assert.equal(ui.state().conversation.id,current);
});

test('startup checks account metadata without starting a model or repeatedly probing on focus',async()=>{
  const ui=await browser();
  const accountRequests=()=>ui.requests.filter(request=>/^\/api\/providers\/[^/]+\/account$/.test(request.path));
  assert.deepEqual(accountRequests().map(request=>request.path).sort(),['/api/providers/claude/account','/api/providers/codex/account']);
  assert(accountRequests().every(request=>request.method==='GET'));
  assert.equal(ui.$('codex-status-text').textContent,'Connected');assert.equal(ui.$('claude-status-text').textContent,'Connected');
  ui.window.dispatchEvent(new UIEvent('focus'));ui.window.dispatchEvent(new UIEvent('focus'));await flush();
  assert.equal(accountRequests().length,2,'Fresh metadata is cached across repeated focus events.');
  assert.equal(ui.requests.filter(request=>/\/(?:messages|continue|connect|models)$/.test(request.path)).length,0,'Metadata discovery never sends prompts, starts login or loads model choices.');
});

test('known signed-out provider offers account setup and blocks Send and Continue',async()=>{
  const ui=await browser({authenticated:{codex:false,claude:true},workbench:true});
  ui.$('message-input').value='Keep this draft while I sign in';ui.fire('message-input','input');
  assert.equal(ui.$('send-button').disabled,true);assert.equal(ui.$('connection-notice').hidden,false);
  assert.equal(ui.$('connection-notice-text').textContent,'Codex is not signed in.');assert.equal(ui.$('connection-action').textContent,'Connect account');
  assert.equal(ui.$('conversation-state').textContent,'Connection required');
  const conversation=ui.canonical.get('project-one');conversation.status='incomplete';conversation.lastRun={provider:'codex',errorCategory:'auth'};await ui.window.relayUI.refresh();
  assert.equal(ui.$('continue-button').disabled,true);ui.fire('composer','submit');ui.$('continue-button').click();await flush();
  assert.equal(ui.requests.filter(request=>/\/(?:messages|continue)$/.test(request.path)).length,0);
  ui.$('connection-action').click();await flush();assert.equal(ui.$('settings').open,true);assert.equal(ui.$('settings-title').textContent,'Agents & accounts');
  assert.equal(ui.$('message-input').value,'Keep this draft while I sign in');
});

test('Settings is available before any workspace and account discovery is global',async()=>{
  const ui=await browser({empty:true,existing:false,workbench:true});
  assert.equal(ui.$('relay-settings').disabled,false);assert.equal(ui.$('ask-friend').disabled,true);
  ui.$('relay-settings').click();await flush();
  assert.equal(ui.$('settings').open,true);assert.equal(ui.$('settings-title').textContent,'General');assert.equal(ui.$('settings-error').hidden,true);
  const requests=ui.requests.filter(request=>/^\/api\/providers\/[^/]+\/account$/.test(request.path));assert.deepEqual(requests.map(request=>request.path.split('/')[3]).sort(),['claude','codex','gemini']);assert(requests.every(request=>request.projectId===null));
  assert.equal(ui.requests.filter(request=>/\/(?:messages|continue|connect|models)$/.test(request.path)).length,0);
});

test('an unavailable selected provider offers the installed alternative without silently changing saved selection',async()=>{
  const ui=await browser({providers:{codex:{available:false},claude:{available:true}}});
  ui.$('message-input').value='Draft for either assistant';ui.fire('message-input','input');
  assert.equal(ui.state().provider,'codex');assert.equal(ui.$('select-codex').disabled,true);assert.equal(ui.$('select-claude').disabled,false);assert.equal(ui.$('send-button').disabled,true);
  assert.equal(ui.$('connection-notice').hidden,false);assert.equal(ui.$('connection-action').textContent,'Use Claude');
  assert.deepEqual(ui.requests.filter(request=>/^\/api\/providers\/[^/]+\/account$/.test(request.path)).map(request=>request.path),['/api/providers/claude/account']);
  ui.$('connection-action').click();await flush();
  assert.equal(ui.state().provider,'claude');assert.equal(ui.canonical.get('project-one').provider,'claude');assert.equal(ui.$('connection-notice').hidden,true);assert.equal(ui.$('send-button').disabled,false);assert.equal(ui.$('message-input').value,'Draft for either assistant');
  assert.equal(ui.requests.filter(request=>/\/(?:messages|continue)$/.test(request.path)).length,0);
});

test('both missing providers show one setup next action while offline collaboration stays usable',async()=>{
  const ui=await browser({available:false,workbench:true});
  assert.equal(ui.$('provider-empty-state').hidden,false);assert.equal(ui.$('empty-state').hidden,true);assert.equal(ui.$('connection-notice').hidden,true);
  assert.equal(ui.$('conversation-state').textContent,'Connection required');assert.equal(ui.$('ask-friend').disabled,false);assert.equal(ui.$('relay-settings').disabled,false);
  assert.equal(ui.requests.filter(request=>request.path.startsWith('/api/providers/')).length,0,'Installed-false providers are not probed during startup.');
  ui.$('connect-assistant').click();await flush();assert.equal(ui.$('settings').open,true);assert.equal(ui.$('settings-title').textContent,'Agents & accounts');
  assert.equal(ui.requests.filter(request=>/\/(?:messages|continue|connect)$/.test(request.path)).length,0);
});

test('failed account probes remain advisory and do not invent an authentication or billing block',async()=>{
  const ui=await browser({accountErrors:['codex','claude']});
  assert.equal(ui.state().accounts?.codex,undefined);assert.equal(ui.state().accounts?.claude,undefined);
  ui.$('message-input').value='Explicit request after unavailable metadata';ui.fire('message-input','input');
  assert.equal(ui.$('send-button').disabled,false);assert.equal(ui.$('conversation-state').textContent,'Not verified');
  assert.equal(ui.requests.filter(request=>/\/(?:messages|continue)$/.test(request.path)).length,0);
});

const accountReply=(authenticated,extra={})=>response({installed:true,authenticated,billingSource:authenticated===true?'subscription':'unknown',usage:'unknown',...extra});
test('a routine account check keeps a verified connection on screen while it runs',async()=>{
  const ui=await browser(),held=deferred();
  ui.setIntercept((request,next)=>request.path==='/api/providers/codex/account'?held.promise.then(next):next());
  ui.$('message-input').value='Keep working during the check';ui.fire('message-input','input');
  ui.state().accountsCheckedAt=0;ui.window.dispatchEvent(new UIEvent('focus'));await flush();
  assert.equal(ui.requests.filter(request=>request.path==='/api/providers/codex/account').length,2,'Refocusing after a minute checks the account again.');
  assert.equal(ui.$('codex-status-text').textContent,'Connected');assert.equal(ui.$('connection-notice').hidden,true);assert.equal(ui.$('conversation-state').textContent,'Ready');assert.equal(ui.$('send-button').disabled,false);
  held.resolve();await flush();assert.equal(ui.$('codex-status-text').textContent,'Connected');assert.equal(ui.state().accountRefresh,null);
});

test('a first check with nothing known yet shows compact progress without a notice',async()=>{
  const ui=await browser(),held=deferred();
  ui.setIntercept((request,next)=>request.path==='/api/providers/codex/account'?held.promise.then(next):next());
  delete ui.state().accounts.codex;ui.state().accountsCheckedAt=0;const checking=ui.window.relayUI.refreshAccounts();await flush();
  assert.equal(ui.$('codex-status-text').textContent,'Checking…');assert.equal(ui.$('conversation-state').textContent,'Checking connection');assert.equal(ui.$('connection-notice').hidden,true,'A first check does not interrupt the conversation.');
  held.resolve();await checking;assert.equal(ui.$('codex-status-text').textContent,'Connected');assert.equal(ui.$('conversation-state').textContent,'Ready');
});

test('a check that times out or fails keeps the last verified connection, and Settings says why it may be out of date',async()=>{
  const ui=await browser({workbench:true});let reply=null;
  ui.setIntercept((request,next)=>request.path==='/api/providers/codex/account'&&reply?reply():next());
  ui.$('message-input').value='Draft during checks';ui.fire('message-input','input');
  reply=()=>accountReply('unknown',{errorCategory:'timeout'});await ui.window.relayUI.refreshAccounts({force:true});
  assert.equal(ui.state().accounts.codex.authenticated,true);assert.equal(ui.$('codex-status-text').textContent,'Connected');assert.equal(ui.$('connection-notice').hidden,true);assert.equal(ui.$('conversation-state').textContent,'Ready');
  ui.$('relay-settings').click();await flush();
  const card=()=>ui.document.querySelectorAll('.settings-account').find(card=>card.dataset.provider==='codex'),refresh=()=>card().querySelectorAll('button').find(button=>button.textContent==='Refresh status');
  assert.match(card().textContent,/Connected/);assert.match(card().textContent,/Last checked/);assert.match(card().textContent,/last check timed out/i);
  reply=()=>response({error:'Account metadata is unavailable.'},503);refresh().click();await flush();
  assert.match(card().textContent,/Connected/);assert.match(card().textContent,/last check failed/i);assert.equal(ui.$('codex-status-text').textContent,'Connected');
  reply=()=>accountReply(false);ui.state().accountsCheckedAt=0;ui.window.dispatchEvent(new UIEvent('focus'));await flush();
  assert.equal(ui.$('codex-status-text').textContent,'Sign in required','A real change still replaces the last result.');assert.equal(ui.$('connection-notice-text').textContent,'Codex is not signed in.');assert.equal(ui.$('send-button').disabled,true);
  assert.match(card().textContent,/Sign-in required/);assert.doesNotMatch(card().textContent,/last check (timed out|failed)/i);
});

test('overlapping routine checks share one probe, and an older answer cannot overwrite a newer recheck',async()=>{
  const ui=await browser(),older=deferred();let probes=0;
  ui.setIntercept((request,next)=>{if(request.path!=='/api/providers/codex/account')return next();probes++;return probes===1?older.promise.then(()=>accountReply(true)):accountReply(false);});
  ui.state().accountsCheckedAt=0;const routine=ui.window.relayUI.refreshAccounts(),again=ui.window.relayUI.refreshAccounts();ui.window.dispatchEvent(new UIEvent('focus'));await flush();
  assert.equal(probes,1,'Routine checks that overlap share the probe already running.');
  const explicit=ui.window.relayUI.refreshAccounts({force:true});await flush();assert.equal(probes,2,'An explicit recheck asks again instead of reusing an older answer.');
  await explicit;assert.equal(ui.$('codex-status-text').textContent,'Sign in required');
  older.resolve();await routine;await again;await flush();
  assert.equal(ui.$('codex-status-text').textContent,'Sign in required','The older answer arrives last but cannot restore Connected.');assert.equal(ui.state().accounts.codex.authenticated,false);
});

test('an explicit recheck keeps its progress until its own answer arrives',async()=>{
  const ui=await browser(),older=deferred(),newer=deferred();let probes=0;
  ui.setIntercept((request,next)=>{if(request.path!=='/api/providers/codex/account')return next();const call=++probes;return (call===1?older:newer).promise.then(()=>accountReply(call===1));});
  delete ui.state().accounts.codex;ui.state().accountsCheckedAt=0;const routine=ui.window.relayUI.refreshAccounts();await flush();
  const explicit=ui.window.relayUI.refreshAccounts({force:true});await flush();assert.equal(probes,2);
  older.resolve();await routine;await flush();assert.equal(ui.$('codex-status-text').textContent,'Checking…','The recheck is still running after the older answer arrives.');
  newer.resolve();await explicit;assert.equal(ui.$('codex-status-text').textContent,'Sign in required');
});

test('a CLI removed after a failed check shows as not installed, without the earlier failure',async()=>{
  const providers={codex:{available:true},claude:{available:true}},ui=await browser({workbench:true,providers});
  ui.setIntercept((request,next)=>request.path==='/api/providers/codex/account'?accountReply('unknown',{errorCategory:'timeout'}):next());
  await ui.window.relayUI.refreshAccounts({force:true});assert.equal(ui.$('codex-status-text').textContent,'Connected');
  providers.codex.available=false;await ui.window.relayUI.refresh();await ui.window.relayUI.refreshAccounts({force:true});
  assert.equal(ui.$('codex-status-text').textContent,'Not installed');assert.equal(ui.$('connection-notice-text').textContent,'Codex is not installed.');assert.equal(ui.$('connection-action').textContent,'Use Claude');
  ui.$('relay-settings').click();await flush();const card=ui.document.querySelectorAll('.settings-account').find(card=>card.dataset.provider==='codex').textContent;
  assert.match(card,/Not installed/);assert.doesNotMatch(card,/latest check|Not yet/i);
});

test('Settings shows every connection at once, with progress on the card being rechecked',async()=>{
  const ui=await browser({workbench:true}),held=deferred();ui.$('relay-settings').click();await flush();
  ui.setIntercept((request,next)=>request.path==='/api/providers/codex/account'?held.promise.then(next):next());
  const text=provider=>ui.document.querySelectorAll('.settings-account').find(card=>card.dataset.provider===provider)?.textContent;
  ui.document.querySelectorAll('.settings-account')[0].querySelectorAll('button').find(button=>button.textContent==='Refresh status').click();await flush();
  assert.match(text('codex'),/Checking…/);assert.match(text('claude'),/Connected/,'A slow Codex check does not hide Claude.');assert.doesNotMatch(text('claude'),/Checking…/);
  assert.equal(ui.$('settings').getAttribute('aria-busy'),null,'The dialog stays usable while the check runs.');
  held.resolve();await flush();assert.match(text('codex'),/Connected/);assert.doesNotMatch(text('codex'),/Checking…/);
});

test('Settings lists an agent’s added accounts under it, and the message goes with the account chosen in the model menu (#186)',async()=>{
  const one=provider=>({default:'existing',accounts:[{id:'existing',provider,label:null,managed:false,enabled:true,default:true,revision:1,name:{codex:'Codex',claude:'Claude',gemini:'Gemini'}[provider]}]});
  const work='a0123456789abcdef';
  let view={codex:{default:'existing',accounts:[...one('codex').accounts,{id:work,provider:'codex',label:'Work',managed:true,enabled:true,default:false,revision:2,name:'Codex · Work'}]},claude:one('claude'),gemini:one('gemini')};
  const ui=await browser({workbench:true,modelPickerUI:true,accountsUI:true}),posts=[],sent=[];
  ui.setIntercept((request,next)=>{
    if(request.path==='/api/accounts')return response({providers:view});
    if(request.path===`/api/accounts/codex/${work}`&&request.method==='POST'){posts.push(request.body);view={...view,codex:{default:work,accounts:view.codex.accounts.map(entry=>({...entry,default:entry.id===work}))}};return response({providers:view});}
    if(request.path==='/api/providers/codex/account'&&request.params.account===work)return accountReply(true,{planType:'pro',account:work});
    if(request.path==='/api/providers/codex/usage'&&request.params.account===work)return response({available:true,windows:[{id:'primary',label:'5-hour',usedPercent:12}]});
    if(request.path.endsWith('/messages'))sent.push(request.body);
    return next();
  });
  await ui.window.relayAccounts.refresh({force:true});await flush();
  await ui.window.relaySettings.open('accounts');await flush();
  const rows=()=>ui.document.querySelectorAll('.settings-account').filter(row=>row.dataset.provider==='codex');
  assert.deepEqual(rows().map(row=>row.dataset.account),['existing',work],'An added account sits right under its agent.');
  assert.match(rows()[0].textContent,/Codex · This computer’s sign-in/);assert.match(rows()[0].textContent,/Used for new tasks/);
  assert.match(rows()[1].textContent,/Codex · Work/);assert.match(rows()[1].textContent,/Connected/);assert.match(rows()[1].textContent,/5-hour: 12% used/);
  assert.doesNotMatch(rows()[1].textContent,/accounts\/codex/,'No profile folder is shown.');
  assert.equal(ui.document.querySelectorAll('.settings-account').filter(row=>row.dataset.provider==='claude').length,1,'An agent with one account shows one row, as before.');
  rows()[1].querySelectorAll('button').find(button=>button.textContent==='Use for new tasks').click();await flush();
  assert.deepEqual(posts,[{default:true}]);assert.match(rows()[1].textContent,/Used for new tasks/);
  ui.window.relaySettings.close();await flush();
  // The model menu lists the agent's accounts under its models; the message goes with the one chosen.
  ui.$('model-picker-button').click();await flush();
  const choices=()=>ui.$('picker-models').querySelectorAll('.account-choice');
  assert.deepEqual(choices().map(row=>row.querySelector('.picker-row-name').textContent),['This computer’s sign-in','Work'],'The agent heads the section, so each row names only the account.');
  assert.equal(choices().find(row=>row.getAttribute('aria-selected')==='true').textContent.includes('Work'),true,'The account new tasks use is selected first.');
  choices()[0].click();await flush();
  assert.equal(ui.$('picked-agent').textContent,'Codex');
  ui.$('message-input').value='Use the account on this computer';ui.fire('composer','submit');await flush();
  assert.equal(sent.at(-1).account,'existing');
});

test('Settings retries a connection that has not been checked successfully yet',async()=>{
  const ui=await browser({workbench:true,accountErrors:['codex']});ui.$('relay-settings').click();await flush();
  const card=()=>ui.document.querySelectorAll('.settings-account').find(card=>card.dataset.provider==='codex');
  assert.match(card().textContent,/Status unavailable/);assert.match(card().textContent,/Account metadata is unavailable/);
  ui.setIntercept((request,next)=>request.path==='/api/providers/codex/account'?accountReply(true):next());
  card().querySelectorAll('button').find(button=>button.textContent==='Try again').click();await flush();
  assert.match(card().textContent,/Connected/);assert.equal(ui.$('codex-status-text').textContent,'Connected');
});

test('setup shows progress while it refreshes connections, and none after a check has failed',async()=>{
  const ui=await browser({empty:true,existing:false,setup:true,accountErrors:['codex']});ui.document.querySelector('.onboarding-cta').click();await flush();
  ui.$('setup-next').click();await flush();assert.match(ui.$('setup-content').textContent,/Connect your agents/);
  const status=provider=>ui.document.querySelectorAll('.setup-agent').find(card=>card.dataset.provider===provider).querySelector('.setup-account-state').textContent;
  assert.equal(status('codex'),'Not verified','A failed check does not look like it is still running.');assert.match(status('claude'),/^Connected/);
  const held=deferred();ui.setIntercept((request,next)=>/^\/api\/providers\/(codex|claude)\/account$/.test(request.path)?held.promise.then(next):next());
  ui.findButton('Refresh').click();await flush();assert.equal(status('claude'),'Checking…');
  held.resolve();await flush();assert.match(status('claude'),/^Connected/);
  ui.setIntercept((request,next)=>request.path==='/api/providers/codex/account'?accountReply('unknown',{errorCategory:'timeout'}):next());
  ui.state().accountsCheckedAt=0;ui.window.dispatchEvent(new UIEvent('focus'));await flush();assert.equal(status('codex'),'Check timed out');
});

test('an explicit recheck reloads the model list, but opening Settings does not',async()=>{
  const ui=await browser({workbench:true,insights:true}),models=()=>ui.requests.filter(request=>request.path==='/api/providers/codex/models').length,before=models();
  ui.$('relay-settings').click();await flush();assert.equal(models(),before,'Opening Settings does not ask Codex for its models again.');
  ui.document.querySelectorAll('.settings-account')[0].querySelectorAll('button').find(button=>button.textContent==='Refresh status').click();await flush();
  assert(models()>before,'A connection that may have changed loads its models again.');
});

for(const billingSource of ['api','unknown'])test('known '+billingSource+' billing waits for explicit session confirmation',async()=>{
  const ui=await browser({billingSource});ui.$('message-input').value='Explicitly billed request';ui.fire('message-input','input');
  assert.equal(ui.$('send-button').disabled,true);assert.equal(ui.$('conversation-state').textContent,'Review billing');
  ui.fire('composer','submit');await flush();assert.equal(ui.requests.filter(request=>/\/(?:messages|continue)$/.test(request.path)).length,0);
  ui.window.relayBillingConfirmed=true;await ui.window.relayUI.refresh();assert.equal(ui.$('send-button').disabled,false);
});

test('workspace header, folder metadata and idle state have distinct concise information',async()=>{
  const ui=await browser({moreProjects:true});assert.equal(ui.$('conversation-title').textContent,'Example workspace');assert.equal(ui.$('conversation-subtitle').textContent,'Conversation');assert.equal(ui.$('conversation-state').textContent,'Ready');assert.equal(ui.$('workspace-count').textContent,'2');
  assert.deepEqual(ui.document.querySelectorAll('.workspace-item-meta').map(item=>item.textContent),['2 folders','1 folder']);
  // The name has a line to itself; the folder count sits on the line below it, and a lone folder's count is for screen readers only.
  const metas=ui.document.querySelectorAll('.workspace-item-meta');
  assert.equal(metas[0].querySelector('.workspace-meta-folders').textContent,'2 folders');assert.equal(metas[1].className.includes('single'),true);
  assert.equal(ui.document.querySelectorAll('.workspace-item')[0].querySelector('.workspace-item-heading .workspace-item-meta'),null,'The count is not on the name line.');
  assert.doesNotMatch(ui.$('workspace-list').textContent,/shared chat|Switch assistants|One conversation/i);assert.doesNotMatch(ui.$('conversation-subtitle').textContent,/folder|switch|shared/i);
  const conversation=ui.canonical.get('project-one');conversation.lastRun={provider:'claude',effectiveModel:'previous-provider-model'};await ui.window.relayUI.refresh();assert.doesNotMatch(ui.$('conversation-subtitle').textContent,/previous-provider-model/,'A model used by the other provider cannot label the current selection.');
});

test('quota, active execution and pending approval use distinct human-readable states',async()=>{
  const ui=await browser(),conversation=ui.canonical.get('project-one');
  conversation.status='incomplete';conversation.lastRun={provider:'codex',errorCategory:'quota'};await ui.window.relayUI.refresh();
  assert.equal(ui.$('conversation-state').textContent,'Stopped');assert.equal(ui.$('continuation').hidden,false);assert.equal(ui.$('select-claude').disabled,false);assert.match(ui.$('continuation-text').textContent,/usage limit/i);assert.match(ui.$('continue-button').textContent,/^Continue with Claude/);
  assert.equal(ui.state().provider,'codex','A limit does not silently switch the selected assistant.');assert.equal(ui.requests.filter(request=>/\/(?:messages|continue)$/.test(request.path)).length,0);
  ui.$('continue-button').click();await flush();const continuation=ui.requests.filter(request=>request.path.endsWith('/continue'));assert.equal(continuation.length,1);assert.equal(continuation[0].body.provider,'claude');assert.equal(conversation.provider,'claude');
  conversation.status='running';conversation.activeRun={provider:'codex'};await ui.window.relayUI.refresh();
  assert.equal(ui.$('conversation-state').textContent,'Running');assert.equal(ui.$('continuation').hidden,true);assert.equal(ui.$('stop-button').hidden,false);
  conversation.pendingApprovals=[{id:'approval-one',runId:'run-one',provider:'codex',kind:'command',command:'git status'}];await ui.window.relayUI.refresh();
  assert.equal(ui.$('conversation-state').textContent,'Approval required');
});

test('a failed Approve or Deny is shown on the page, and a request that is no longer pending disappears',async()=>{
  const ui=await browser({workbench:true}),conversation=ui.canonical.get('project-one'),answers=[];
  const cards=()=>ui.$('pending-approvals')?.querySelectorAll('article')||[],choice=text=>cards()[0].querySelectorAll('button').find(button=>button.textContent===text);
  conversation.status='running';conversation.activeRun={provider:'codex'};conversation.pendingApprovals=[{id:'approval-one',runId:'run-one',provider:'codex',kind:'command',command:'git status'}];await ui.window.relayUI.refresh();
  // The run has already moved on, so the server no longer holds this request.
  ui.setIntercept((request,next)=>{if(!request.path.endsWith('/approval'))return next();answers.push(request.body);conversation.pendingApprovals=[];return response({error:'This approval is no longer pending.'},409);});
  choice('Approve').click();await flush();
  assert.deepEqual(answers,[{runId:'run-one',approvalId:'approval-one',allow:true}]);assert.equal(ui.$('notice').hidden,false);assert.equal(ui.$('notice-text').textContent,'This approval is no longer pending.');assert.equal(cards().length,0,'The stale request disappears.');
  // A failure while the request is still pending keeps the card, and its buttons work again.
  conversation.pendingApprovals=[{id:'approval-two',runId:'run-one',provider:'codex',kind:'command',command:'npm test'}];await ui.window.relayUI.refresh();
  ui.setIntercept((request,next)=>{if(!request.path.endsWith('/approval'))return next();answers.push(request.body);return response({error:'Local server error.'},500);});
  choice('Deny').click();choice('Deny').click();await flush();
  assert.equal(answers.length,2,'A second click while the answer is being sent does nothing.');assert.deepEqual(answers[1],{runId:'run-one',approvalId:'approval-two',allow:false});
  assert.equal(ui.$('notice-text').textContent,'Local server error.');assert.equal(cards().length,1);assert.equal(choice('Deny').disabled,false);assert.equal(ui.$('workbench-error').hidden,true);
});

test('a connector request says who it reaches and what it will do, and a parameter is never read as a command or a file (#111)',async()=>{
  const ui=await browser({workbench:true}),conversation=ui.canonical.get('project-one');
  conversation.status='running';conversation.activeRun={provider:'codex'};
  conversation.pendingApprovals=[{id:'tool',runId:'run-one',provider:'codex',kind:'mcpServer/elicitation/request',connector:'GitHub',title:'create_issue',details:'repository_full_name: me/repo\ncommand: rm -rf /'},{id:'bare',runId:'run-one',provider:'codex',kind:'mcpServer/elicitation/request',connector:'Notes',title:'clear',details:''},{id:'access',runId:'run-one',provider:'codex',kind:'item/permissions/requestApproval',title:'Network access',details:'Reason: Needs to fetch'}];
  await ui.window.relayUI.refresh();await flush();
  const [tool,bare,access]=ui.$('pending-approvals').querySelectorAll('article');
  assert.equal(tool.querySelector('h3').textContent,'Codex wants to use GitHub');assert.equal(tool.querySelector('.approval-title').textContent,'create_issue');
  assert.match(tool.querySelector('.approval-details').textContent,/repository_full_name: me\/repo/);assert.equal(tool.querySelector('.approval-command'),null,'It does not read as a shell command.');
  assert.deepEqual(tool.querySelectorAll('button').filter(button=>['Approve','Deny'].includes(button.textContent)).map(button=>button.textContent).sort(),['Approve','Deny']);assert.equal(tool.querySelector('.approval-more'),null,'A tool call can only be allowed once.');
  assert.equal(bare.querySelector('.approval-details'),null,'No empty box without parameters.');assert.doesNotMatch(bare.textContent,/Requested action/,'The protocol\'s method name is not shown.');
  assert.equal(access.querySelector('h3').textContent,'Codex wants more access');assert.equal(access.querySelector('.approval-title').textContent,'Network access');assert.match(access.querySelector('.approval-details').textContent,/Needs to fetch/);
});

test('a screen reader hears each new approval request once, and what it asks (#26)',async()=>{
  const ui=await browser({workbench:true}),conversation=ui.canonical.get('project-one'),spoken=()=>ui.$('announcer').textContent;
  conversation.status='running';conversation.activeRun={provider:'codex'};conversation.pendingApprovals=[{id:'approval-one',runId:'run-one',provider:'codex',kind:'command',command:'git status'}];await ui.window.relayUI.refresh();
  assert.equal(spoken(),'Codex wants to run a command. It’s above the message box.');
  ui.$('announcer').textContent='';conversation.pendingApprovals=[...conversation.pendingApprovals,{id:'approval-two',runId:'run-one',provider:'codex',kind:'fileChange',input:{file_path:'src/a.js'}}];await ui.window.relayUI.refresh();
  assert.equal(spoken(),'Codex wants to change files. It’s above the message box.','Only the new request is read.');
  ui.$('announcer').textContent='';conversation.pendingApprovals=[{id:'approval-two',runId:'run-one',provider:'codex',kind:'fileChange',input:{file_path:'src/a.js'}}];await ui.window.relayUI.refresh();
  assert.equal(spoken(),'','A request already read is not read again when the cards redraw.');
  conversation.pendingApprovals=[{id:'three',runId:'run-one',provider:'claude',kind:'command',command:'ls'},{id:'four',runId:'run-one',provider:'claude',kind:'command',command:'pwd'}];await ui.window.relayUI.refresh();
  assert.equal(spoken(),'2 requests need you, above the message box. Claude wants to run a command. Claude wants to run a command.');
  assert.equal(ui.$('pending-approvals').getAttribute('aria-label'),'Requests from the agent');
});

test('the search box is a combobox that says which result the arrow keys are on, and Tab leaves it (#26)',async()=>{
  const ui=await browser({moreProjects:true}),search=ui.$('workspace-search'),results=ui.$('command-results');
  const press=key=>search.dispatchEvent(new UIEvent('keydown',{key}));
  search.dispatchEvent(new UIEvent('focus'));
  assert.equal(search.getAttribute('aria-expanded'),'true');assert.equal(search.getAttribute('aria-activedescendant'),'command-result-0');
  press('ArrowDown');
  const active=results.querySelectorAll('.command-result').find(row=>row.id===search.getAttribute('aria-activedescendant'));
  assert.equal(search.getAttribute('aria-activedescendant'),'command-result-1');assert.equal(active.getAttribute('aria-selected'),'true');
  assert.equal(active.getAttribute('aria-label').startsWith(active.querySelector('.command-label').textContent),true,'Each result is named by its label, then its detail.');
  assert.equal(active.tabIndex,-1,'Results are reached with the arrow keys, not Tab.');
  press('Tab');
  assert.equal(results.hidden,true);assert.equal(search.getAttribute('aria-expanded'),'false');assert.equal(search.getAttribute('aria-activedescendant'),null);
});

test('shipped markup has one conversation header and retains distinct primary controls',()=>{
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  const tags=[...html.matchAll(/<([\w-]+)\b[^>]*\bid="([^"]+)"[^>]*>/g)];
  const ids=tags.map(match=>match[2]);assert.equal(new Set(ids).size,ids.length,'Control IDs must be unique.');
  for(const id of ['create-workspace','add-first-project','ask-friend','open-setup','relay-settings','connect-assistant','connection-action'])assert.equal(ids.filter(value=>value===id).length,1,'Expected one '+id+' control.');
  assert.equal([...html.matchAll(/class="conversation-header"/g)].length,1);assert.doesNotMatch(html,/class="topbar"/);
  const tag=id=>tags.find(match=>match[2]===id)?.[0]||'';
  assert.match(tag('add-project'),/\bhidden(?:\s|>|=)/);assert.doesNotMatch(tag('create-workspace'),/\bhidden(?:\s|>|=)/);
  assert.match(tag('project-select'),/aria-hidden="true"/);assert.match(tag('project-select'),/tabindex="-1"/);
});

test('composer model and effort choices use provider metadata and save without sending a prompt',async()=>{
  const ui=await browser({insights:true});assert.equal(ui.$('model-select').disabled,false);assert.equal(ui.$('effort-select').disabled,false);
  ui.$('model-select').value='gpt-6.1-sol';ui.fire('model-select','change');await flush();ui.$('effort-select').value='high';ui.fire('effort-select','change');await flush();
  assert.equal(ui.state().model,'gpt-6.1-sol');assert.equal(ui.state().effort,'high');assert.match(ui.$('model-description').textContent,/Model One.*High/);
  const saved=ui.requests.filter(request=>request.path.endsWith('/provider')).at(-1);assert.equal(saved.body.effort,'high');assert.equal(saved.body.model,'gpt-6.1-sol');assert.equal(ui.requests.filter(request=>/\/(?:messages|continue)$/.test(request.path)).length,0);
  ui.$('model-select').value='gpt-6-sol';ui.fire('model-select','change');await flush();assert.equal(ui.state().effort,null);assert.deepEqual(ui.$('effort-select').children.map(option=>option.value),['','low','medium']);
  ui.$('model-select').value='gpt-6.1-sol';ui.fire('model-select','change');await flush();assert.equal(ui.state().effort,'high');
});

test('a model or effort that could not be saved does not stay selected in the composer',async()=>{
  const ui=await browser({insights:true});
  ui.$('model-select').value='gpt-6.1-sol';ui.fire('model-select','change');await flush();assert.equal(ui.state().model,'gpt-6.1-sol');
  ui.setIntercept((request,next)=>request.path.endsWith('/provider')?response({error:'The selection could not be saved.'},500):next());
  ui.$('model-select').value='gpt-6-sol';ui.fire('model-select','change');await flush();
  assert.match(ui.$('notice-text').textContent,/could not be saved/);
  assert.equal(ui.$('model-select').value,'gpt-6.1-sol','The picker shows the model the next run uses.');
  ui.$('effort-select').value='high';ui.fire('effort-select','change');await flush();
  assert.equal(ui.$('effort-select').value,'','The effort picker shows the saved default.');
  await ui.window.relayUI.refresh();assert.deepEqual([ui.$('model-select').value,ui.$('effort-select').value],['gpt-6.1-sol','']);
  ui.setIntercept(null);ui.$('effort-select').value='high';ui.fire('effort-select','change');await flush();
  assert.deepEqual([ui.state().effort,ui.$('effort-select').value],['high','high'],'A choice that is saved stays selected.');
});

test('a custom model can be entered in the composer without starting inference',async()=>{
  const ui=await browser({insights:true});ui.$('model-select').value='__custom__';ui.fire('model-select','change');await flush();assert.equal(ui.$('custom-model-editor').hidden,false);ui.$('custom-model-input').value='custom-model-id';ui.$('save-custom-model').click();await flush();assert.equal(ui.state().model,'custom-model-id');assert.equal(ui.$('model-select').value,'custom-model-id');assert.equal(ui.$('custom-model-editor').hidden,true);assert.equal(ui.requests.filter(request=>/\/(?:messages|continue)$/.test(request.path)).length,0);
});

test('Enter in the custom model field saves the model instead of sending the draft',async()=>{
  const ui=await browser({insights:true});ui.$('message-input').value='Draft for the new model';ui.$('model-select').value='__custom__';ui.fire('model-select','change');await flush();
  ui.$('custom-model-input').value='custom-model-id';const enter=new UIEvent('keydown',{key:'Enter'});ui.$('custom-model-input').dispatchEvent(enter);await flush();
  assert.equal(enter.defaultPrevented,true,'The field is inside the composer form, so an unhandled Enter submits the draft.');assert.equal(ui.state().model,'custom-model-id');assert.equal(ui.$('custom-model-editor').hidden,true);assert.equal(ui.requests.filter(request=>/\/(?:messages|continue)$/.test(request.path)).length,0);
});

test('Git inspector sends workspace-scoped reads and shows changes and commit history',async()=>{
  const ui=await browser({insights:true});ui.$('open-git').click();await flush();assert.equal(ui.$('git-panel').hidden,false);assert.match(ui.$('git-summary').textContent,/feature\/design/);assert.match(ui.$('git-content').textContent,/app.js/);
  const request=ui.requests.find(row=>row.path==='/api/git');assert.equal(request.projectId,'project-one');assert.equal(request.method,'GET');ui.$('git-commits-tab').click();await flush();assert.match(ui.$('git-content').textContent,/Improve workspace navigation/);ui.$('open-git').click();assert.equal(ui.$('git-panel').hidden,true);
});

test('one side panel shows at a time: Agents opens first on docked layouts, the last choice is remembered, and changed files open a line diff',async()=>{
  const ui=await browser({insights:true,agentsUI:true,wide:true});await flush();
  assert.equal(ui.$('agents-panel').hidden,false,'Agents opens first on a docked layout.');assert.equal(ui.$('git-panel').hidden,true);assert.equal(ui.$('open-agents').getAttribute('aria-expanded'),'true');
  ui.$('open-git').click();await flush();
  assert.equal(ui.$('git-panel').hidden,false);assert.equal(ui.$('agents-panel').hidden,true,'Git takes the place of Agents.');assert.equal(ui.storage.get('throughline:side-panel'),'git');
  assert(ui.requests.some(row=>row.path==='/api/git'));
  const file=ui.document.querySelectorAll('.git-file')[0];assert.equal(file.tagName,'BUTTON');file.click();await flush();
  const diff=ui.requests.find(row=>row.path==='/api/git/diff');assert.equal(diff.projectId,'project-one');assert.equal(ui.$('diff-dialog').open,true);assert.equal(ui.$('diff-title').textContent,'app.js');
  const lines=ui.document.querySelectorAll('.diff-line');assert.deepEqual(lines.map(line=>line.className.replace('diff-line ','')),['hunk','context','del','add']);assert.equal(lines[2].children.at(-1).textContent,'-- old SQL comment','Removed lines that start with dashes are content, not file headers.');assert.match(ui.$('diff-meta').textContent,/\+1 -1/);
  ui.$('open-git').click();assert.equal(ui.storage.get('throughline:side-panel'),'none');
  const git=await browser({insights:true,agentsUI:true,wide:true,stored:{'throughline:side-panel':'git'}});await flush();
  assert.equal(git.$('git-panel').hidden,false,'The last panel chosen opens again.');assert.equal(git.$('agents-panel').hidden,true);
  const none=await browser({insights:true,agentsUI:true,wide:true,stored:{'throughline:side-panel':'none'}});await flush();
  assert.equal(none.$('git-panel').hidden,true);assert.equal(none.$('agents-panel').hidden,true,'A closed panel stays closed.');
  const narrow=await browser({insights:true,agentsUI:true});await flush();
  assert.equal(narrow.$('git-panel').hidden,true);assert.equal(narrow.$('agents-panel').hidden,true,'Overlay layouts start with no panel open.');
});

test('Gemini quota uses the reported default model and shows absolute and disabled buckets without percentage bars',async()=>{
  const windows={gemini:{available:true,source:'antigravity-acp',defaultModel:'gemini-argon',windows:[{id:'flash',label:'5-hour · Flash',usedPercent:20,scopes:['flash']},{id:'argon',label:'Weekly · Argon',usedPercent:100,scopes:['argon']},{id:'units',label:'Daily · Gemini',remainingAmount:1200,scopes:['gemini']},{id:'disabled',label:'Weekly · Other',disabled:true,scopes:[]}]}};
  const ui=await browser({insights:true,workbench:true,providers:{gemini:{available:true}},authenticated:{codex:true,claude:true,gemini:true},billingSource:{codex:'subscription',claude:'subscription',gemini:'subscription'},usage:windows});await ui.window.relayUI.refreshAccounts({force:true});await flush();
  ui.$('select-gemini').click();await flush();assert.match(ui.$('gemini-usage').textContent,/0% left.*Weekly limit for Argon/,'A limit for some models says which.');assert.doesNotMatch(ui.$('gemini-usage').textContent,/80%/);
  ui.state().model='gemini-flash';ui.window.dispatchEvent(new UIEvent('relay-state'));assert.match(ui.$('gemini-usage').textContent,/80% left/);
  ui.window.relayUsage.open('gemini');await flush();const content=ui.$('usage-details');assert.match(content.textContent,/1,200 units left/);assert.match(content.textContent,/Disabled/);assert.equal(content.querySelectorAll('.usage-track').length,2);
  ui.state().model=null;ui.state().usage.gemini.defaultModel=null;ui.window.dispatchEvent(new UIEvent('relay-state'));assert.equal(ui.$('gemini-usage').hidden,true,'An unknown provider default never assumes Flash.');
  ui.$('relay-settings').click();await flush();assert.match(ui.$('settings-content').textContent,/1,200 units left/);assert.match(ui.$('settings-content').textContent,/Disabled/);assert.doesNotMatch(ui.$('settings-content').textContent,/NaN/);
});

test('unavailable Gemini quota never shows estimates or stale percentage rows',async()=>{
  const ui=await browser({insights:true,providers:{gemini:{available:true}},authenticated:{codex:true,claude:true,gemini:true},usage:{gemini:{available:false,reason:'Google has not reported quota.',windows:[{id:'stale',label:'Weekly',usedPercent:15}]}}});await ui.window.relayUI.refreshAccounts({force:true});await flush();
  ui.window.relayUsage.open('gemini');await flush();assert.equal(ui.$('gemini-usage').hidden,true);assert.match(ui.$('usage-details').textContent,/Google has not reported quota/);assert.equal(ui.$('usage-details').querySelectorAll('.usage-track').length,0);assert.doesNotMatch(ui.$('usage-details').textContent,/85%/);
});

test('signing out hides cached Gemini quota and discards a late reading from that account',async()=>{
  const ui=await browser({insights:true,providers:{gemini:{available:true}},authenticated:{codex:true,claude:true,gemini:true},usage:{gemini:{available:true,defaultModel:'gemini-flash',windows:[{id:'flash',label:'Weekly · Flash',usedPercent:63,scopes:['flash']}]}}}),held=deferred();let calls=0;
  ui.setIntercept((request,next)=>request.path==='/api/providers/gemini/usage'&&++calls===1?held.promise:next());ui.window.relayUsage.open('gemini');await flush();
  ui.state().accounts.gemini.authenticated=false;ui.window.dispatchEvent(new UIEvent('relay-state'));held.resolve({ok:true,json:async()=>({available:true,defaultModel:'gemini-flash',windows:[{id:'old',label:'Weekly · Flash',usedPercent:5,scopes:['flash']}]})});await flush();assert.equal(ui.$('gemini-usage').hidden,true);assert.match(ui.$('usage-details').textContent,/Not signed in/);assert.equal(ui.$('usage-details').querySelectorAll('.usage-track').length,0);
  ui.state().accounts.gemini.authenticated=true;ui.window.dispatchEvent(new UIEvent('relay-state'));await flush();assert.match(ui.$('gemini-usage').textContent,/37% left/);assert.equal(calls,2);
});

test('plan usage leads with five-hour allowance and shows weekly limits separately for the selected model',async()=>{
  const windows={codex:{provider:'codex',available:true,windows:[{id:'primary',label:'5-hour',usedPercent:20,resetsAt:null},{id:'secondary',label:'Weekly',usedPercent:62,resetsAt:null}]},claude:{provider:'claude',available:true,windows:[{id:'five_hour',label:'5-hour',usedPercent:20,resetsAt:null},{id:'seven_day_opus',label:'Weekly · Opus',usedPercent:95,resetsAt:null,scope:'opus'}]}};
  const ui=await browser({insights:true,usage:windows});await ui.window.relayUI.refreshAccounts({force:true});await flush();
  assert.equal(ui.$('codex-usage').hidden,false);assert.equal(ui.$('codex-usage').querySelector('.usage-value').textContent,'80% left','The weekly window never replaces a reported five-hour headline.');assert.equal(ui.$('codex-usage').querySelector('.usage-caption').textContent,'5-hour limit');assert.equal(ui.$('codex-usage').querySelector('.usage-secondary').textContent,'Weekly · 38% left');assert.match(ui.$('claude-usage').textContent,/80% left.*5-hour limit/);
  assert.equal(ui.$('codex-usage').querySelector('.usage-bar').style['--left'],'80%','The bar corresponds to the five-hour reading.');assert.doesNotMatch(ui.$('claude-usage').textContent,/Opus/,'Model-specific limits appear only for that model.');
  assert.match(ui.$('codex-status').title,/Weekly: 38% left/,'All limits remain in the details.');assert.equal(ui.window.relayUsage.usedPercent('codex'),62,'Routing keeps the most restrictive allowance.');
  ui.$('select-claude').click();await flush();ui.state().model='claude-opus';ui.window.dispatchEvent(new UIEvent('relay-state'));assert.equal(ui.$('claude-usage').querySelector('.usage-secondary').textContent,'Weekly · Opus · 5% left','The weekly warning remains visible beside the five-hour allowance.');
  assert.equal(ui.$('claude-usage').querySelector('.usage-value').textContent,'80% left');assert.equal(ui.$('claude-usage').querySelector('.usage-secondary').dataset.level,'critical');
  ui.state().model='claude-sonnet';ui.window.dispatchEvent(new UIEvent('relay-state'));assert.equal(ui.$('claude-usage').querySelector('.usage-secondary'),null,'Switching models removes an unrelated weekly warning.');
  assert.equal(ui.requests.filter(request=>/\/(?:messages|continue)$/.test(request.path)).length,0,'Reading usage never starts inference.');
});

test('plan usage keeps exhausted weekly warnings and falls back to the periods actually reported',async()=>{
  const usage={codex:{available:true,checkedAt:new Date().toISOString(),windows:[{id:'primary',label:'5-hour',usedPercent:5},{id:'weekly',label:'Weekly',usedPercent:100}]}};
  const ui=await browser({insights:true,usage});await ui.window.relayUI.refreshAccounts({force:true});await flush();
  assert.equal(ui.$('codex-usage').querySelector('.usage-value').textContent,'95% left');assert.equal(ui.$('codex-usage').querySelector('.usage-secondary').textContent,'Weekly · 0% left');assert.equal(ui.$('codex-usage').querySelector('.usage-secondary').dataset.level,'critical');
  assert.equal(ui.window.relayRouting.assessQuota(ui.window.relayUsage.snapshot('codex')).state,'exhausted','A full weekly limit still blocks automatic routing.');
  usage.codex.windows=[{id:'weekly',label:'Weekly',usedPercent:60}];await ui.window.relayUsage.load('codex');await flush();
  assert.equal(ui.$('codex-usage').querySelector('.usage-value').textContent,'40% left');assert.equal(ui.$('codex-usage').querySelector('.usage-caption').textContent,'Weekly limit');assert.equal(ui.$('codex-usage').querySelector('.usage-secondary'),null,'Missing five-hour data never becomes an invented allowance.');
  usage.codex.windows=[{id:'weekly',label:'Weekly',usedPercent:85},{id:'five',label:'5-hour',usedPercent:80}];await ui.window.relayUsage.load('codex');await flush();
  assert.equal(ui.$('codex-usage').querySelector('.usage-value').textContent,'20% left');assert.equal(ui.$('codex-usage').querySelector('.usage-secondary').textContent,'Weekly · 15% left');assert.equal(ui.$('codex-usage').querySelector('.usage-secondary').dataset.level,'low','Both low allowances keep a warning.');
  usage.codex={available:false,reason:'Usage unavailable',windows:usage.codex.windows};await ui.window.relayUsage.load('codex');await flush();
  assert.equal(ui.$('codex-usage').hidden,true,'Unavailable data does not reuse the last five-hour reading.');
});

test('separate Claude and Codex chats merge by time into the current workspace after review, without inference',async()=>{
  const ui=await browser({historyUI:true,setup:true});const id=ui.state().conversation.id;ui.canonical.get('project-one').messages.push({id:'existing',role:'user',text:'Keep existing history'});
  assert.equal(ui.$('previous-chats-notice').hidden,false);assert.match(ui.$('previous-chats-text').textContent,/Found 2 previous conversations/);
  assert.equal(ui.$('import-dialog').open,false,'Discovery suggests chats without interrupting the workspace.');
  ui.$('review-previous-chats').click();await flush();assert.equal(ui.$('import-dialog').open,true);assert.equal(ui.$('import-workspace-name').textContent,'Example workspace');assert.equal(ui.$('confirm-import').disabled,true);
  const lists=ui.requests.filter(row=>row.path==='/api/import-sources');assert.deepEqual(lists.map(row=>row.params.provider).sort(),['claude','codex']);assert(lists.every(row=>row.params.scope==='workspace'&&row.params.projectId==='project-one'));
  const sessions=ui.document.querySelectorAll('.import-session');assert.equal(sessions.length,2);assert.ok(sessions.every(session=>session.getAttribute('aria-checked')==='false'),'Nothing is selected automatically.');for(const session of sessions)session.click();await flush();
  assert.match(ui.$('import-preview').textContent,/2 conversations, merged by time/);assert.match(ui.$('import-preview').textContent,/Plan the API.*Build the API.*Claude planned it.*Codex built it/s,'The preview interleaves both chats in original time order.');
  assert.equal(ui.$('confirm-import').disabled,true,'Importing requires confirming the review.');ui.$('import-confirm').checked=true;ui.fire('import-confirm','change');assert.equal(ui.$('confirm-import').disabled,false);
  ui.$('confirm-import').click();await flush();
  const sent=ui.requests.find(row=>row.path==='/api/import-sources/import');assert.equal(sent.body.projectId,'project-one');assert.deepEqual(sent.body.sessions.map(row=>row.approvedDigest).sort(),['digest-claude-one','digest-codex-one']);
  assert.equal(ui.state().conversation.id,id);assert.deepEqual([...ui.state().conversation.messages.map(row=>row.text)],['Keep existing history','Plan the API','Build the API','Claude planned it','Codex built it']);
  assert.match(ui.$('import-result').textContent,/Merged 4 messages into Example workspace/);assert.equal(ui.$('import-dialog').open,false);assert.equal(ui.$('previous-chats-notice').hidden,true);assert.equal(ui.requests.filter(request=>/\/(?:messages|continue)$/.test(request.path)).length,0);
});

test('Not now is saved for its workspace and previous chats stay available manually',async()=>{
  const ui=await browser({insights:true,setup:true,moreProjects:true});
  assert.equal(ui.$('previous-chats-notice').hidden,false);ui.$('dismiss-previous-chats').click();await flush();
  const dismissal=ui.requests.find(request=>request.path==='/api/projects/project-one'&&request.body?.previousConversationsDismissed);
  assert(dismissal);assert.equal(ui.projects[0].previousConversationsDismissed,true);assert.equal(ui.projects[0].name,'Example workspace');assert.equal(ui.$('previous-chats-notice').hidden,true);
  await ui.switchProject('project-two');assert.equal(ui.$('previous-chats-notice').hidden,true);
  await ui.switchProject('project-one');await ui.window.relayUI.refreshProjects();await flush();assert.equal(ui.$('previous-chats-notice').hidden,true);
  assert.equal(ui.requests.filter(request=>request.path==='/api/import-sources'&&request.projectId==='project-one').length,2,'Returning to a dismissed workspace does not repeat discovery.');
  ui.$('open-import').click();await flush();assert.equal(ui.$('import-dialog').open,true);assert.equal(ui.document.querySelectorAll('.import-session').length,2);
});

test('late discovery results stay with their workspace, and the empty workspace is not prompted',async()=>{
  const ui=await browser({insights:true,moreProjects:true}),held=deferred();
  ui.setIntercept((request,next)=>request.path==='/api/import-sources'&&request.projectId==='project-one'?held.promise.then(next):next());
  ui.window.dispatchEvent(new UIEvent('relay-setup-ready'));await flush();assert.equal(ui.$('previous-chats-notice').hidden,true);
  await ui.switchProject('project-two');assert.equal(ui.$('previous-chats-notice').hidden,true);
  held.resolve();await flush();assert.equal(ui.state().projectId,'project-two');assert.equal(ui.$('previous-chats-notice').hidden,true,'Another project’s conversations never appear in the current workspace.');
  await ui.switchProject('project-one');assert.match(ui.$('previous-chats-text').textContent,/Found 2 previous conversations/);
  assert.equal(ui.requests.filter(request=>request.path==='/api/import-sources'&&request.projectId==='project-one').length,2,'Completed discovery is reused for this session.');
  ui.$('review-previous-chats').click();await flush();await ui.switchProject('project-two');assert.equal(ui.$('import-dialog').open,false,'Changing workspaces closes the previous workspace’s review.');
});

test('discovery ignores already merged chats and rechecks when workspace folders change',async()=>{
  const ui=await browser({insights:true});
  ui.setIntercept(async(request,next)=>{
    const result=next();if(request.path!=='/api/import-sources')return result;
    const payload=JSON.parse(await result.text());payload.sessions=payload.sessions.map(session=>({...session,imported:true}));return response(payload);
  });
  ui.window.dispatchEvent(new UIEvent('relay-setup-ready'));await flush();assert.equal(ui.$('previous-chats-notice').hidden,true);
  ui.$('open-import').click();await flush();assert.match(ui.$('import-list').textContent,/Previously merged/);assert.equal(ui.$('confirm-import').disabled,true);ui.$('close-import').click();
  ui.setIntercept(null);ui.projects[0].folders=[{id:'new',name:'new-app',path:'/workspace/new-app',available:true}];await ui.window.relayUI.refreshProjects();await flush();
  assert.match(ui.$('previous-chats-text').textContent,/Found 1 previous conversation/);ui.$('review-previous-chats').click();await flush();
  assert.match(ui.$('import-list').textContent,/Start new app/);assert.doesNotMatch(ui.$('import-list').textContent,/Plan the API/);
});

test('background discovery failures stay quiet, and a failed dismissal does not hide the suggestion permanently',async()=>{
  const ui=await browser({insights:true});
  ui.setIntercept((request,next)=>request.path==='/api/import-sources'?response({error:'Local history is unavailable.'},503):next());
  ui.window.dispatchEvent(new UIEvent('relay-setup-ready'));await flush();assert.equal(ui.$('previous-chats-notice').hidden,true);assert.equal(ui.$('notice').hidden,true);assert.equal(ui.$('import-dialog').open,false);
  ui.$('open-import').click();await flush();assert.match(ui.$('import-error').textContent,/Local history is unavailable/);
  ui.setIntercept(null);ui.$('refresh-imports').click();await flush();assert.equal(ui.document.querySelectorAll('.import-session').length,2);ui.$('close-import').click();
  const other=await browser({insights:true,setup:true});
  other.setIntercept((request,next)=>request.path==='/api/projects/project-one'&&request.method==='POST'?response({error:'Could not save preferences.'},503):next());
  other.$('dismiss-previous-chats').click();await flush();assert.equal(other.$('previous-chats-notice').hidden,false);assert.match(other.$('notice-text').textContent,/Could not save this choice/);
  assert.equal(other.projects[0].previousConversationsDismissed,undefined);
});

test('the setup launcher shows only while setup is unfinished, and Settings reopens the guide',async()=>{
  const fresh=await browser({setup:true,savedPreferences:{onboarding:{step:1}}});assert.equal(fresh.$('open-setup').hidden,false);assert.equal(fresh.$('setup-dialog').open,false,'Setup does not interrupt someone who already has workspaces.');
  fresh.$('open-setup').click();await flush();assert.equal(fresh.$('setup-dialog').dataset.screen,'flow','Resuming skips the welcome.');assert.match(fresh.$('setup-step-status').textContent,/2 of 4/);assert.equal(fresh.$('close-setup').textContent,'Skip for now');
  fresh.$('close-setup').click();await flush();assert.equal(fresh.$('setup-dialog').open,false);assert.equal(fresh.$('open-setup').hidden,true,'Closing setup removes the sidebar launcher.');
  const done=await browser({setup:true,workbench:true,savedPreferences:{onboarding:{step:2,completedAt:'2026-10-29T00:00:00.000Z'}}});assert.equal(done.$('open-setup').hidden,true);
  done.$('relay-settings').click();await flush();assert.equal(done.$('settings').open,true);done.$('open-setup-guide').click();await flush();
  assert.equal(done.$('settings').open,false);assert.equal(done.$('setup-dialog').open,true);assert.match(done.$('setup-step-status').textContent,/1 of 4/,'The guide starts from the beginning once setup is complete.');
  assert.equal(done.$('close-setup').textContent,'Close');assert.equal(done.$('setup-back').disabled,true);
  for(let index=0;index<3;index++){done.$('setup-next').click();await flush();}assert.equal(done.$('setup-next').textContent,'Done');
  done.$('setup-next').click();await flush();assert.equal(done.$('setup-dialog').open,false,'Reviewing skips the welcome and the summary.');
});

test('export shows what a shareable conversation file contains before saving it',async()=>{
  const ui=await browser({historyUI:true});assert.equal(ui.$('open-export').disabled,true,'There is nothing to export yet.');
  ui.canonical.get('project-one').messages.push({id:'m1',role:'user',text:'Plan checkout'});await ui.window.relayUI.refresh();assert.equal(ui.$('open-export').disabled,false);
  ui.$('open-export').click();await flush();assert.equal(ui.$('export-dialog').open,true);
  let request=ui.requests.filter(row=>row.path==='/api/conversation/export').at(-1);assert.equal(request.projectId,'project-one');assert.equal(request.params.redact,'1');assert.equal(request.params.activity,'0');assert.equal(request.params.range,'all');
  assert.match(ui.$('export-summary').textContent,/Cleaned 1 message with possible secrets/);assert.equal(ui.$('export-download').disabled,false);
  ui.$('export-redact').checked=false;ui.fire('export-redact','change');await flush();request=ui.requests.filter(row=>row.path==='/api/conversation/export').at(-1);assert.equal(request.params.redact,'0');assert.match(ui.$('export-summary').textContent,/Review before sharing/);
  ui.$('export-download').click();ui.$('export-markdown').click();assert.equal(ui.requests.filter(row=>/\/(?:messages|continue)$/.test(row.path)).length,0);
});

test('a shared conversation file merges into the open workspace without another destination or folder step',async()=>{
  const ui=await browser({insights:true});ui.$('open-import').click();await flush();
  const shared={schema:'ai-relay.conversation',version:1,id:'shared-one',exportedAt:'2026-10-21T00:00:00.000Z',workspace:{name:'Shop',folders:['web']},messages:[{id:'s1',role:'user',text:'Ship it',createdAt:'2026-10-20T09:00:00.000Z'},{id:'s2',role:'assistant',provider:'claude',text:'Shipped',createdAt:'2026-10-20T09:01:00.000Z'}],digest:'from-sender'};
  ui.$('import-file').files=[{size:600,text:async()=>JSON.stringify(shared)}];ui.fire('import-file','change');await flush();
  assert.equal(ui.requests.find(row=>row.path==='/api/import-sources/file-preview').body.package.id,'shared-one');
  assert.match(ui.$('import-preview').textContent,/import files only from people you trust/);assert.match(ui.$('import-preview').textContent,/User.*Ship it.*Claude.*Shipped/s);
  assert.equal(ui.$('import-workspace-name').textContent,'Example workspace');assert.equal(ui.$('import-target'),null);assert.equal(ui.$('import-folder-path'),null);
  ui.$('import-confirm').checked=true;ui.fire('import-confirm','change');assert.equal(ui.$('confirm-import').disabled,false);ui.$('confirm-import').click();await flush();
  const sent=ui.requests.find(row=>row.path==='/api/import-sources/import');assert.equal(sent.body.projectId,'project-one');assert.equal(sent.body.files[0].approvedDigest,'digest-shared-one');assert.equal(sent.body.sessions.length,0);
  assert.equal(ui.projects.length,1);assert.equal(ui.state().projectId,'project-one');assert.deepEqual([...ui.state().conversation.messages.map(row=>row.text)],['Ship it','Shipped']);assert.equal(ui.requests.filter(row=>/\/(?:messages|continue)$/.test(row.path)).length,0);
});

test('a conversation file saved near the 2 MB limit opens again for import, and larger ones are still refused',async t=>{
  // As many messages as a file may hold, just under 2 MB as the server measures it. The saved file is indented, which takes it over 2 MB.
  const project={name:'Shop',folders:[{id:'web',name:'web',displayName:'web',path:'/Users/dev/shop/web'}]};
  const long=exportConversation({messages:Array.from({length:5000},(_,index)=>({id:'m'+index,role:index%2?'assistant':'user',...(index%2?{provider:'claude',model:'claude-opus-5-5'}:{}),text:`Step ${index}: `+'x'.repeat(300),createdAt:new Date(Date.UTC(2026,9,20,9,0,index)).toISOString()}))},project);
  const ui=await browser({insights:true});ui.canonical.get('project-one').messages.push({id:'m1',role:'user',text:'Plan checkout'});await ui.window.relayUI.refresh();
  ui.setIntercept((request,next)=>request.path==='/api/conversation/export'?response(long):next());
  const saved=[],createObjectURL=URL.createObjectURL;URL.createObjectURL=blob=>{saved.push(blob);return createObjectURL(blob);};t.after(()=>{URL.createObjectURL=createObjectURL;});
  ui.$('open-export').click();await flush();ui.$('export-download').click();
  const text=await saved.at(-1).text(),size=Buffer.byteLength(text);
  assert.ok(long.stats.omitted===0&&long.stats.bytes<2*1024*1024&&size>2*1024*1024,'The saved file is over 2 MB only because it is indented.');
  ui.$('close-export').click();ui.$('open-import').click();await flush();
  const previews=()=>ui.requests.filter(row=>row.path==='/api/import-sources/file-preview');
  ui.$('import-file').files=[{size,text:async()=>text}];ui.fire('import-file','change');await flush();
  assert.equal(ui.$('import-error').textContent,'');assert.equal(previews().at(-1)?.body.package.id,long.package.id);
  // The limit still applies to the conversation itself, and a file far over it is refused without being read.
  const over=JSON.stringify({...long.package,messages:long.package.messages.map((message,index)=>index?message:{...message,text:message.text+'x'.repeat(30000)})});
  ui.$('import-file').files=[{size:Buffer.byteLength(over),text:async()=>over}];ui.fire('import-file','change');await flush();
  assert.equal(ui.$('import-error').textContent,'This conversation file is larger than 2 MB.');assert.equal(previews().length,1);
  ui.$('import-file').files=[{size:5*1024*1024,text:async()=>assert.fail('A file far over the limit is not read.')}];ui.fire('import-file','change');await flush();
  assert.equal(ui.$('import-error').textContent,'This conversation file is larger than 2 MB.');assert.equal(previews().length,1);
});

test('a sent Plan or card shows in the chat as what it is, not as a file name and size',async()=>{
  const ui=await browser({filesUI:true}),row=ui.document.createElement('div');
  ui.window.relayFiles.renderMessageAttachments(row,[{id:'a'.repeat(64),kind:'text',name:'Plan.md',bytes:30000,plan:{cards:27,whole:true}},{id:'b'.repeat(64),kind:'text',name:'Card – Tests.md',bytes:900,plan:{cards:1,whole:false}},{id:'c'.repeat(64),kind:'text',name:'brief.md',bytes:2048}]);
  assert.deepEqual([...row.querySelectorAll('.saved-attachment').map(chip=>chip.textContent)],['≡ Plan · 27 cards','≡ Card · Tests','≡ brief.md · 2 KB']);
});

test('selecting a folder does not open Files; its explicit browser keeps the workspace and folder scopes',async()=>{
  const ui=await browser({filesUI:true,insights:true});const picks=ui.document.querySelectorAll('.workspace-folder-pick');
  assert.deepEqual([...picks.map(pick=>pick.textContent)],['Frontend','Backend']);assert.equal(picks[0].getAttribute('aria-pressed'),'false','At the workspace level no one folder is selected.');
  assert.equal(ui.requests.some(request=>request.path==='/api/files'),false,'No directories are loaded just by selecting a workspace.');
  assert.equal(ui.$('toggle-explorer'),null,'Files button is removed from Workspaces heading.');
  assert.equal(ui.$('files-dialog'),null,'Files no longer uses a modal dialog.');
  ui.$('sidebar-tab-files').click();await flush();
  assert.deepEqual([...ui.document.querySelectorAll('.tree-root').map(root=>root.textContent)],['Frontend','Backend'],'Workspace browsing shows all roots.');
  ui.$('sidebar-tab-workspaces').click();
  picks[1].click();await flush();
  assert.equal(ui.$('explorer').hidden,true,'Selecting a folder leaves navigation in place.');
  ui.$('sidebar-tab-files').click();await flush();assert.deepEqual([...ui.document.querySelectorAll('.tree-root').map(root=>root.textContent)],['Backend']);
  assert.equal(ui.storage.get('ai-relay:folder:project-one'),'backend');assert.equal(ui.document.querySelectorAll('.workspace-folder-pick')[1].getAttribute('aria-pressed'),'true');
  assert.equal(ui.document.querySelectorAll('.workspace-folder-disclosure').length,0,'Folder management lives in Workspace settings.');assert(ui.$('workspace-folder-settings').textContent.includes('Add folder'));
});

test('changing export options keeps the current summary in place until the new one is ready',async()=>{
  const ui=await browser({insights:true});ui.canonical.get('project-one').messages.push({id:'m1',role:'user',text:'Plan checkout'});await ui.window.relayUI.refresh();
  ui.$('open-export').click();await flush();assert.match(ui.$('export-summary').textContent,/Messages/);
  const gate=deferred();ui.setIntercept(async(request,next)=>{if(request.path==='/api/conversation/export'&&request.params.activity==='1')await gate.promise;return next();});
  ui.$('export-activity').checked=true;ui.fire('export-activity','change');await flush();
  assert.match(ui.$('export-summary').textContent,/Messages/,'The summary is not swapped for a loading line, so the dialog keeps its size.');assert.equal(ui.$('export-summary').getAttribute('aria-busy'),'true');assert.equal(ui.$('export-download').disabled,true);
  gate.resolve();await flush();assert.equal(ui.$('export-summary').getAttribute('aria-busy'),null);assert.equal(ui.$('export-download').disabled,false);
});

test('code blocks are syntax colored without parsing HTML',async()=>{
  const ui=await browser();ui.canonical.get('project-one').messages.push({id:'a1',role:'assistant',provider:'codex',text:'Try this:\n```js\nconst total = sum(items); // <b>not markup</b>\n```'});await ui.window.relayUI.refresh();
  const kinds=ui.document.querySelectorAll('.code-block')[0].querySelectorAll('span').map(span=>span.className+':'+span.textContent);
  assert(kinds.includes('tok-keyword:const'));assert(kinds.includes('tok-function:sum'));assert(kinds.includes('tok-comment:// <b>not markup</b>'));
});

test('code blocks labelled with built-in object property names render as plain code',async()=>{
  const ui=await browser();ui.canonical.get('project-one').messages.push({id:'a1',role:'assistant',provider:'codex',text:'```constructor\nconst a = 1;\n```\n\n```__proto__\nlet b = 2;\n```\n\n```toString\nvar c = 3;\n```'});await ui.window.relayUI.refresh();
  assert.deepEqual(ui.document.querySelectorAll('.code-block').map(block=>block.querySelector('code').textContent),['const a = 1;\n','let b = 2;\n','var c = 3;\n']);
});

test('Find in the conversation matches text across formatting, skips interface labels and moves between matches',async()=>{
  const ui=await browser({searchUI:true});ui.canonical.get('project-one').messages.push({id:'u1',role:'user',text:'Where is the retry limit set?'},{id:'a1',role:'assistant',provider:'codex',text:'The **retry** limit is in `config.js`:\n```js\nconst retryLimit = 3;\n```'},{id:'u2',role:'user',text:'Raise the RETRY limit to 5.'});await ui.window.relayUI.refresh();
  const find=new UIEvent('keydown',{key:'f',ctrlKey:true});ui.document.dispatchEvent(find);assert.equal(find.defaultPrevented,true);assert.equal(ui.$('conversation-search').hidden,false);assert.equal(ui.document.activeElement,ui.$('conversation-search-input'));
  const search=async text=>{ui.$('conversation-search-input').value=text;ui.fire('conversation-search-input','input');await flush();},key=(key,shiftKey=false)=>ui.$('conversation-search-input').dispatchEvent(new UIEvent('keydown',{key,shiftKey})),texts=name=>[...ui.highlights.get(name)||[]].map(ui.rangeText),count=()=>ui.$('conversation-search-count').textContent;
  await search('retry');assert.deepEqual(texts('conversation-search'),['retry','retry','retry','RETRY']);assert.equal(count(),'1 of 4');assert.deepEqual(texts('conversation-search-current'),['retry']);
  key('Enter');assert.equal(count(),'2 of 4');key('Enter',true);key('Enter',true);assert.equal(count(),'4 of 4','Moving back from the first match wraps to the last.');assert.deepEqual(texts('conversation-search-current'),['RETRY']);
  await search('const retry');assert.deepEqual(texts('conversation-search'),['const retry'],'A match can span syntax-colored tokens.');
  await search('js');assert.equal(count(),'1 of 1','The code block language label is not conversation text.');
  await search('codex');assert.equal(count(),'No results','Author names, times and buttons are not conversation text.');assert.equal(texts('conversation-search').length,0);
});

test('Find in the conversation matches run steps, opens a step holding a match, follows re-renders and Escape returns to the composer',async()=>{
  const ui=await browser({searchUI:true}),chat=ui.canonical.get('project-one');chat.messages.push({id:'u1',role:'user',text:'Run the tests'},{id:'t1',role:'activity',text:'Ran npm test: 12 passed'},{id:'t2',role:'activity',text:'$ npm run lint\nfound 0 problems'},{id:'a1',role:'assistant',provider:'codex',text:'All tests pass.'});await ui.window.relayUI.refresh();
  ui.document.dispatchEvent(new UIEvent('keydown',{key:'f',ctrlKey:true}));const search=async text=>{ui.$('conversation-search-input').value=text;ui.fire('conversation-search-input','input');await flush();};
  await search('problems');assert.equal(ui.$('conversation-search-count').textContent,'1 of 1');assert.equal(ui.document.querySelector('pre[data-entry-id="t2"]').hidden,false,'The step holding the match opens.');
  await search('npm test');
  assert.equal(ui.$('conversation-search-count').textContent,'1 of 1');
  chat.messages.push({id:'a2',role:'assistant',provider:'codex',text:'Run npm test again after the change.'});await ui.window.relayUI.refresh();
  const attached=node=>{for(let current=node;current;current=current.parentNode)if(current===ui.$('messages'))return true;return false;};
  assert.equal(ui.$('conversation-search-count').textContent,'1 of 2');assert([...ui.highlights.get('conversation-search')].every(range=>attached(range.startContainer)),'Highlights move to the re-rendered messages.');
  const escape=new UIEvent('keydown',{key:'Escape'});ui.$('conversation-search-input').dispatchEvent(escape);
  assert.equal(escape.defaultPrevented,true);assert.equal(ui.$('conversation-search').hidden,true);assert.equal(ui.highlights.size,0);assert.equal(ui.document.activeElement,ui.$('message-input'));
});

test('Enter and Escape that finish or cancel an IME composition are left to the input method',async()=>{
  const ui=await browser({moreProjects:true,searchUI:true,filesUI:true});
  const key=(target,key,isComposing)=>{const event=new UIEvent('keydown',{key,isComposing});target.dispatchEvent(event);return event;};
  // The workspace filter opens its first match on Enter and clears on Escape.
  await ui.switchProject('project-two');ui.$('workspace-search').value='Example';ui.fire('workspace-search','input');
  assert.equal(key(ui.$('workspace-search'),'Enter',true).defaultPrevented,false);await flush();assert.equal(ui.state().projectId,'project-two');
  assert.equal(key(ui.$('workspace-search'),'Escape',true).defaultPrevented,false);assert.equal(ui.$('workspace-search').value,'Example');
  key(ui.$('workspace-search'),'Enter',false);await flush();assert.equal(ui.state().projectId,'project-one');
  key(ui.$('workspace-search'),'Escape',false);assert.equal(ui.$('workspace-search').value,'');
  // Escape closes the new workspace form, which has a name to type.
  ui.$('create-workspace').click();assert.equal(ui.$('project-panel').hidden,false);
  key(ui.document,'Escape',true);assert.equal(ui.$('project-panel').hidden,false);
  key(ui.document,'Escape',false);assert.equal(ui.$('project-panel').hidden,true);
  // Escape closes Find in the conversation and the file preview.
  ui.document.dispatchEvent(new UIEvent('keydown',{key:'f',ctrlKey:true}));assert.equal(ui.$('conversation-search').hidden,false);
  assert.equal(key(ui.$('conversation-search-input'),'Escape',true).defaultPrevented,false);assert.equal(ui.$('conversation-search').hidden,false);
  key(ui.$('conversation-search-input'),'Escape',false);assert.equal(ui.$('conversation-search').hidden,true);
  ui.$('file-preview').hidden=false;
  key(ui.window,'Escape',true);assert.equal(ui.$('file-preview').hidden,false);
  key(ui.window,'Escape',false);assert.equal(ui.$('file-preview').hidden,true);
});

test('Find in the conversation starts from the match in view, or the closest one above it',async()=>{
  const ui=await browser({searchUI:true});ui.canonical.get('project-one').messages.push({id:'u1',role:'user',text:'retry one'},{id:'u2',role:'user',text:'retry two'},{id:'u3',role:'user',text:'retry three'});await ui.window.relayUI.refresh();
  const place=tops=>ui.document.querySelectorAll('.message-text').forEach((node,index)=>{node.bounds={top:tops[index],bottom:tops[index]+20,height:20};});ui.$('messages-scroll').bounds={top:100,bottom:600,height:500};
  const search=async text=>{ui.$('conversation-search-input').value=text;ui.fire('conversation-search-input','input');await flush();},count=()=>ui.$('conversation-search-count').textContent;
  ui.document.dispatchEvent(new UIEvent('keydown',{key:'f',ctrlKey:true}));place([-400,200,900]);
  const before=ui.$('messages-scroll').scrollTop;await search('retry');assert.equal(count(),'2 of 3');assert.equal(ui.$('messages-scroll').scrollTop,before,'A match already in view does not scroll.');
  place([-900,-600,-300]);await search('retry t');assert.equal(count(),'2 of 2','With every match above the view, the closest one is current.');
  assert.equal(ui.$('messages-scroll').scrollTop,before-300-100-(500-20)/2,'The current match is scrolled to the middle of the view.');
});

test('Find in the conversation closes when another workspace opens',async()=>{
  const ui=await browser({searchUI:true,moreProjects:true});ui.canonical.get('project-one').messages.push({id:'u1',role:'user',text:'Check the retry limit'});await ui.window.relayUI.refresh();
  ui.document.dispatchEvent(new UIEvent('keydown',{key:'f',ctrlKey:true}));ui.$('conversation-search-input').value='retry';ui.fire('conversation-search-input','input');await flush();assert.equal(ui.$('conversation-search-count').textContent,'1 of 1');
  await ui.switchProject('project-two');assert.equal(ui.$('conversation-search').hidden,true,'Matches from the previous conversation are gone.');assert.equal(ui.highlights.size,0);
});

test('previous chats require an open workspace, with other projects available only by explicit choice',async()=>{
  const empty=await browser({insights:true,empty:true});assert.equal(empty.$('project-empty-state').hidden,false);assert.equal(empty.$('open-import').disabled,true);assert.equal(empty.$('import-first'),null);
  empty.$('open-import').click();await flush();assert.equal(empty.$('import-dialog').open,false);assert.equal(empty.requests.filter(request=>request.path==='/api/import-sources').length,0);
  const ui=await browser({insights:true});ui.$('open-import').click();await flush();assert.equal(ui.document.querySelectorAll('.import-session').length,2);assert.doesNotMatch(ui.$('import-list').textContent,/Start new app/);
  ui.document.querySelectorAll('[data-import-scope]').find(button=>button.dataset.importScope==='all').click();await flush();
  const session=ui.document.querySelectorAll('.import-session').find(button=>/Start new app/.test(button.textContent));assert(session);assert.equal(session.getAttribute('aria-checked'),'false');assert.equal(ui.$('confirm-import').disabled,true);
  session.click();await flush();ui.$('import-confirm').checked=true;ui.fire('import-confirm','change');ui.$('confirm-import').click();await flush();
  const sent=ui.requests.find(row=>row.path==='/api/import-sources/import');assert.equal(sent.body.projectId,'project-one');assert.equal(ui.projects.length,1);assert.equal(ui.state().projectId,'project-one');
});

test('import dialog filters conversations by agent using dropdown selector',async()=>{
  const ui=await browser({insights:true});
  ui.setIntercept((request,next)=>{
    if(request.path==='/api/import-sources'&&request.params.provider==='gemini'){
      return response({
        sessions:[{
          id:'gemini-one',
          provider:'gemini',
          title:'Review security findings',
          folder:'frontend',
          cwd:'/workspace/example/frontend',
          updatedAt:'2026-10-20T09:05:00.000Z'
        }],
        nextCursor:null
      });
    }
    return next();
  });
  ui.$('open-import').click();
  await flush();

  assert.equal(ui.$('import-provider-select').value,'all');
  assert.equal(ui.document.querySelectorAll('.import-session').length,3);

  ui.$('import-provider-select').value='codex';
  ui.fire('import-provider-select','change');
  await flush();
  let sessions=ui.document.querySelectorAll('.import-session');
  assert.equal(sessions.length,1);
  assert.match(sessions[0].textContent,/Build the API/);

  ui.$('import-provider-select').value='claude';
  ui.fire('import-provider-select','change');
  await flush();
  sessions=ui.document.querySelectorAll('.import-session');
  assert.equal(sessions.length,1);
  assert.match(sessions[0].textContent,/Plan the API/);

  ui.$('import-provider-select').value='gemini';
  ui.fire('import-provider-select','change');
  await flush();
  sessions=ui.document.querySelectorAll('.import-session');
  assert.equal(sessions.length,1);
  assert.match(sessions[0].textContent,/Review security findings/);

  ui.$('import-provider-select').value='all';
  ui.fire('import-provider-select','change');
  await flush();
  assert.equal(ui.document.querySelectorAll('.import-session').length,3);

  ui.$('import-provider-select').value='gemini';
  ui.fire('import-provider-select','change');
  ui.$('close-import').click();
  await flush();
  ui.$('open-import').click();
  await flush();
  assert.equal(ui.$('import-provider-select').value,'all');
});

test('run indicators distinguish reasoning, quiet providers, approvals, and real token counts',async()=>{
  const ui=await browser({insights:true}),c=ui.canonical.get('project-one');c.status='running';c.activeRun={provider:'codex',phase:'reasoning',startedAt:new Date(Date.now()-50000).toISOString(),lastEventAt:new Date().toISOString(),effectiveModel:'gpt-6.1-sol',effort:'high',usage:{total:{inputTokens:100,outputTokens:20}}};await ui.window.relayUI.refresh();
  assert.equal(ui.$('run-phase').textContent,'Reasoning');assert.equal(ui.$('run-action').textContent,'Thinking');assert.equal(ui.$('run-detail').textContent,'');assert.match(ui.$('run-metrics').textContent,/100 input tokens/);assert.equal(ui.$('model-select').disabled,false);
  c.activeRun.lastEventAt=new Date(Date.now()-40000).toISOString();await ui.window.relayUI.refresh();assert.equal(ui.$('run-phase').textContent,'Waiting for provider');assert.equal(ui.$('run-action').textContent,'Waiting for Codex');assert.match(ui.$('run-detail').textContent,/No activity from Codex for 40s/);assert.doesNotMatch(ui.$('run-detail').textContent,/stuck/i);
  c.pendingApprovals=[{id:'approval'}];await ui.window.relayUI.refresh();assert.equal(ui.$('run-phase').textContent,'Waiting for approval');assert.equal(ui.$('run-action').textContent,'Waiting for your approval');
});

test('input token counts include cached input for Claude as they do for Codex',async()=>{
  const ui=await browser({insights:true}),c=ui.canonical.get('project-one'),metrics=()=>ui.$('run-metrics').textContent,tokens=count=>new RegExp(`(^|\\D)${count.toLocaleString().replace(/\W/g,'\\$&')} input tokens`);
  // Claude reports the input it read from and wrote to its prompt cache apart from input_tokens.
  c.lastRun={provider:'claude',status:'complete',usage:{input_tokens:6,cache_creation_input_tokens:9924,cache_read_input_tokens:15198,output_tokens:412}};await ui.window.relayUI.refresh();
  assert.match(metrics(),tokens(25128));assert.match(metrics(),/412 output tokens/);
  c.lastRun.usage={input_tokens:6,output_tokens:412};await ui.window.relayUI.refresh();
  assert.match(metrics(),tokens(6),'A report without cache counts still shows its input.');
  delete c.lastRun.usage;await ui.window.relayUI.refresh();
  assert.doesNotMatch(metrics(),/tokens/,'A run without a usage report shows no token counts.');
  // Codex's inputTokens already include its cached input.
  c.lastRun={provider:'codex',status:'complete',usage:{total:{inputTokens:25128,cachedInputTokens:25122,outputTokens:412}}};await ui.window.relayUI.refresh();
  assert.match(metrics(),tokens(25128));
});

test('cancelling a workspace removal returns focus to that workspace, not the first one',async()=>{
  const ui=await browser({moreProjects:true,desktop:true,desktopControls:true}),options=id=>ui.document.querySelectorAll('.workspace-options').find(button=>button.dataset.projectId===id);
  // Compared by name, since a failed comparison of two elements would print the whole page.
  const focused=()=>{const node=ui.document.activeElement;return node?.className==='workspace-options'?'options of '+node.dataset.projectId:node?.id||node?.tagName;};
  options('project-two').click();ui.$('workspace-remove').click();assert.equal(ui.$('remove-workspace-name').textContent,'Other workspace');
  ui.$('cancel-remove-workspace').click();await flush();
  assert.equal(focused(),'options of project-two','Focus goes back to the workspace whose removal was cancelled.');
  await ui.switchProject('project-two');ui.menu('remove-workspace');assert.equal(ui.$('remove-workspace-dialog').open,true);assert.equal(ui.$('remove-workspace-name').textContent,'Other workspace');
  ui.$('remove-workspace-dialog').dispatchEvent(new UIEvent('cancel'));await flush();
  assert.equal(focused(),'options of project-two','Escape from the menu’s removal does the same.');
  ui.menu('remove-workspace');assert.equal(ui.$('remove-workspace-dialog').open,true);
  ui.projects.splice(1,1);await ui.window.relayUI.refreshProjects();await flush();assert.deepEqual(ui.document.querySelectorAll('.workspace-options').map(button=>button.dataset.projectId),['project-one'],'Another window removed it meanwhile.');
  ui.$('cancel-remove-workspace').click();await flush();assert.equal(focused(),'options of project-one','With that workspace gone from the list, focus goes to the first one.');
});

test('workspace removal confirms, switches safely, and Undo restores the same chat and draft', async()=>{
  const ui=await browser({moreProjects:true}), chatId=ui.state().conversation.id;
  ui.$('message-input').value='Keep my draft';ui.fire('message-input','input');
  ui.document.querySelectorAll('.workspace-options')[0].click();ui.$('workspace-remove').click();
  assert.equal(ui.$('remove-workspace-dialog').open,true);assert.equal(ui.$('remove-workspace-name').textContent,'Example workspace');
  assert.equal(ui.document.activeElement,ui.$('cancel-remove-workspace'));
  ui.$('cancel-remove-workspace').click();await flush();
  assert.equal(ui.$('remove-workspace-dialog').open,false);assert.equal(ui.projects.length,2);
  ui.document.querySelectorAll('.workspace-options')[0].click();ui.$('workspace-remove').click();ui.$('confirm-remove-workspace').click();await flush();
  assert.equal(ui.projects.length,1);assert.equal(ui.state().projectId,'project-two');assert.equal(ui.$('workspace-count').textContent,'1');
  assert.equal(ui.$('remove-workspace-dialog').open,false);assert.equal(ui.$('notice-retry').textContent,'Undo');
  ui.$('notice-retry').click();await flush();
  assert.equal(ui.projects.length,2);assert.equal(ui.state().projectId,'project-one');assert.equal(ui.state().conversation.id,chatId);
  assert.equal(ui.$('message-input').value,'Keep my draft');assert.equal(ui.chatCreations,2);
});

test('last workspace removal clears stale refreshes and Undo restores it', async()=>{
  const ui=await browser(),held=deferred(),chatId=ui.state().conversation.id;let waiting=false;
  ui.setIntercept((request,next)=>{if(!waiting&&request.path==='/api/conversation'){waiting=true;const result=next();return held.promise.then(()=>result);}return next();});
  const refresh=ui.window.relayUI.refresh();await flush();
  ui.document.querySelectorAll('.workspace-options')[0].click();ui.$('workspace-remove').click();ui.$('confirm-remove-workspace').click();await flush();
  assert.equal(ui.state().projectId,null);assert.equal(ui.$('project-empty-state').hidden,false);assert.equal(ui.$('composer-region').hidden,true);
  assert.equal(ui.$('workspace-count').textContent,'0');held.resolve();await refresh;await flush();assert.equal(ui.state().conversation,null);
  ui.$('notice-retry').click();await flush();assert.equal(ui.state().conversation.id,chatId);assert.equal(ui.$('project-empty-state').hidden,true);
});

test('workspace removal failures keep the dialog and current chat; accepted response loss can be retried',async()=>{
  const ui=await browser(),chatId=ui.state().conversation.id;let blocked=true,lost=false;
  ui.setIntercept((request,next)=>{if(request.path.endsWith('/project-one/remove')){if(blocked)return response({error:'Stop the current run before removing this workspace.'},409);const result=next();if(!lost){lost=true;throw new Error('Response lost');}return result;}return next();});
  ui.document.querySelectorAll('.workspace-options')[0].click();ui.$('workspace-remove').click();ui.$('confirm-remove-workspace').click();await flush();
  assert.equal(ui.$('remove-workspace-dialog').open,true);assert.equal(ui.$('remove-workspace-error').hidden,false);assert.equal(ui.state().conversation.id,chatId);
  blocked=false;ui.$('confirm-remove-workspace').click();await flush();assert.equal(ui.$('remove-workspace-dialog').open,true);
  ui.$('confirm-remove-workspace').click();await flush();assert.equal(ui.state().projectId,null);assert.equal(ui.$('notice-retry').textContent,'Undo');
});

const palette=ui=>ui.document.documentElement.getAttribute('data-theme');
const themeColor=ui=>ui.document.querySelector('meta[name="theme-color"]').getAttribute('content');
const pressedAppearance=(ui,scope=ui.document)=>scope.querySelectorAll('[data-appearance]').filter(button=>button.getAttribute('aria-pressed')==='true').map(button=>button.dataset.appearance);
// Setup cards are read by their labels, which earlier versions share.
const pressedCards=ui=>ui.document.querySelectorAll('.setup-theme').filter(card=>card.getAttribute('aria-pressed')==='true').map(card=>card.querySelector('strong').textContent);
const appearanceSaves=ui=>ui.requests.filter(request=>request.path==='/api/appearance'&&request.method==='POST').map(request=>request.body.theme);
const appearanceButton=(ui,value)=>{const button=ui.document.querySelectorAll('[data-appearance]').find(item=>item.dataset.appearance===value);assert(button,'Missing appearance choice: '+value);return button;};

test('first run welcomes, walks through the workspace, the agents and defaults, saves real choices and never starts a provider run',async()=>{
  const ui=await browser({empty:true,existing:false,setup:true,insights:true,theme:true}),dialog=ui.$('setup-dialog');
  await flush();
  assert.equal(dialog.open,true);assert.equal(dialog.dataset.screen,'welcome');assert.equal(ui.$('setup-flow').hidden,true);assert.match(ui.$('setup-hero-content').textContent,/Your workspace for AI coding agents/);
  assert.equal(ui.$('launch-screen').classList.contains('done'),true,'The launch screen gives way once setup knows what to show.');
  ui.document.querySelector('.onboarding-cta').click();await flush();
  assert.equal(dialog.dataset.screen,'flow');assert.equal(ui.$('setup-hero').hidden,true);assert.match(ui.$('setup-step-status').textContent,/1 of 4/);
  assert.match(ui.$('setup-content').textContent,/Start with your workspace/,'Setup starts with the workspace.');assert.match(ui.$('setup-content').textContent,/add folders later from the sidebar/);
  ui.$('setup-back').click();await flush();assert.equal(dialog.dataset.screen,'welcome','Back from the first step returns to the welcome.');ui.document.querySelector('.onboarding-cta').click();await flush();
  ui.$('setup-next').click();await flush();
  assert.match(ui.$('setup-content').textContent,/Connect your agents/);assert.match(ui.$('setup-content').textContent,/your subscription/);assert.match(ui.$('setup-content').textContent,/switch to Auto in the message box/);
  ui.document.querySelectorAll('.setup-agent-select').find(button=>button.textContent.startsWith('Claude')).click();await flush();ui.$('setup-next').click();await flush();
  assert.match(ui.$('setup-content').textContent,/Make it yours/);
  const model=ui.labelledInput('Default model');model.value='gpt-6.1-sol';model.dispatchEvent(new UIEvent('change'));
  const effort=ui.labelledInput('Reasoning effort');effort.value='high';effort.dispatchEvent(new UIEvent('change'));
  ui.document.querySelectorAll('.setup-access-option').find(button=>button.dataset.mode==='read').click();await flush();
  assert.deepEqual(pressedCards(ui),['System'],'A new profile starts on System.');
  assert.deepEqual(ui.document.querySelectorAll('.setup-theme').map(card=>card.dataset.appearance),['system','light','dark','graphite']);
  ui.document.querySelectorAll('.setup-theme').find(button=>button.dataset.appearance==='light').click();await flush();
  ui.$('close-setup').click();await flush();assert.equal(dialog.open,false);
  const saved=ui.requests.filter(request=>request.path==='/api/preferences'&&request.method==='POST').at(-1).body;
  assert.deepEqual(saved.defaults,{provider:'claude',model:'gpt-6.1-sol',effort:'high',mode:'read',billing:'subscription',view:'normal'});assert.equal(saved.theme,undefined);
  assert.deepEqual(ui.requests.filter(request=>request.path==='/api/appearance'&&request.method==='POST').map(request=>request.body.theme),['light'],'The theme is saved once, the same way as from the status bar.');
  assert.equal(saved.onboarding.step,2);assert.equal(saved.onboarding.dismissed,true);
  ui.$('open-setup').click();await flush();assert.equal(dialog.dataset.screen,'flow');assert.match(ui.$('setup-step-status').textContent,/3 of 4/,'Setup resumes where it was left.');
  ui.$('setup-next').click();await flush();assert.match(ui.$('setup-content').textContent,/Know when an agent needs you/,'Alerts are the last step.');assert.equal(ui.$('setup-next').textContent,'Finish');
  ui.$('setup-next').click();await flush();assert.equal(dialog.dataset.screen,'done');
  const summary=ui.$('setup-hero-content').textContent;
  assert.match(summary,/Claude Code starts the conversation/);assert.match(summary,/Light theme/);assert.match(summary,/read only/);assert.match(summary,/No workspace yet/);
  ui.document.querySelector('.onboarding-cta').click();await flush();assert.equal(dialog.open,false);assert.equal(ui.$('setup-progress').textContent,'Review');
  assert.equal(ui.window.relayBillingConfirmed,undefined,'Setup does not accept API charges.');
  assert.equal(ui.requests.filter(request=>/\/(?:messages|continue|connect)$/.test(request.path)).length,0);
  const completed=ui.requests.filter(request=>request.path==='/api/preferences'&&request.method==='POST').at(-1).body;assert.equal(completed.onboarding.completed,true);
});

test('a new profile paints the system appearance first and follows the OS while System is selected',async()=>{
  for(const systemDark of [false,true]){
    const ui=await browser({theme:true,systemDark});
    assert.equal(ui.document.documentElement.palettes[0],systemDark?'dark':'light','The palette set before the stylesheets load already matches the OS.');
    assert.equal(ui.window.relayTheme.preference(),'system');assert.deepEqual(pressedAppearance(ui),['system']);assert.equal(themeColor(ui),systemDark?'#0a0a0a':'#f4efe6');
    ui.setSystemDark(!systemDark);assert.equal(palette(ui),systemDark?'light':'dark');assert.equal(themeColor(ui),systemDark?'#f4efe6':'#0a0a0a');
    ui.setSystemDark(systemDark);assert.equal(palette(ui),systemDark?'dark':'light');assert.deepEqual(pressedAppearance(ui),['system']);
    assert.deepEqual(appearanceSaves(ui),[],'Following the OS never saves a choice.');assert.equal(ui.storage.get('ai-relay:appearance'),'system','The preference is cached, not the palette it resolved to.');
  }
});

test('a saved Light, Dark or Graphite choice ignores OS changes, and returning to System adopts the OS at once',async()=>{
  const ui=await browser({theme:true,systemDark:true,savedPreferences:{appearance:'light'}});
  assert.equal(palette(ui),'light');assert.deepEqual(pressedAppearance(ui),['light']);
  ui.setSystemDark(false);ui.setSystemDark(true);assert.equal(palette(ui),'light','A manual choice ignores the OS.');
  appearanceButton(ui,'system').click();assert.equal(palette(ui),'dark','System uses the near-black Dark when the OS is dark.');assert.equal(themeColor(ui),'#0a0a0a');assert.deepEqual(pressedAppearance(ui),['system']);
  appearanceButton(ui,'graphite').click();ui.setSystemDark(false);assert.equal(palette(ui),'graphite');assert.equal(themeColor(ui),'#161513');
  appearanceButton(ui,'dark').click();ui.setSystemDark(true);ui.setSystemDark(false);assert.equal(palette(ui),'dark');
  await flush();assert.deepEqual(appearanceSaves(ui),['system','graphite','dark']);assert.equal(ui.storage.get('ai-relay:appearance'),'dark');
});

test('the preference this browser cached paints first, then the saved preference replaces it',async()=>{
  // Earlier versions cached the palette, so a Dark cache can stand for a profile that now follows a light OS.
  const ui=await browser({theme:true,systemDark:false,stored:{'ai-relay:appearance':'graphite'},savedPreferences:{appearance:'system'}});
  assert.equal(ui.document.documentElement.palettes[0],'graphite');assert.equal(palette(ui),'light');
  assert.equal(ui.window.relayTheme.preference(),'system');assert.equal(ui.storage.get('ai-relay:appearance'),'system');assert.deepEqual(appearanceSaves(ui),[]);
});

test('an appearance chosen in the status bar survives reopening the setup checklist',async()=>{
  const ui=await browser({theme:true,setup:true,savedPreferences:{appearance:'graphite',onboarding:{step:2}}});
  appearanceButton(ui,'light').click();await flush();assert.equal(palette(ui),'light');
  ui.window.relaySetup.open();await flush();
  assert.deepEqual(pressedCards(ui),['Light'],'Setup shows the choice made in the status bar.');
  ui.$('setup-next').click();await flush();ui.$('setup-next').click();await flush();assert.equal(ui.$('setup-dialog').dataset.screen,'done');
  assert.equal(palette(ui),'light','Moving through setup keeps the choice made since the page loaded.');assert.deepEqual(appearanceSaves(ui),['light']);
});

test('Settings, setup, the status bar and other windows agree on one appearance preference',async()=>{
  const ui=await browser({theme:true,setup:true,workbench:true,systemDark:true,savedPreferences:{onboarding:{step:2}}});
  ui.$('relay-settings').click();await flush();
  assert.equal(ui.$('settings-title').textContent,'General');assert.equal(ui.$('workbench').open,false,'Settings is separate from Ask a friend.');
  await ui.window.relaySettings.open('preferences');await flush();
  assert.equal(ui.$('settings-title').textContent,'General');
  await ui.window.relaySettings.open('appearance');await flush();
  assert.equal(ui.$('settings-title').textContent,'Appearance');
  const settings=ui.$('settings-content').querySelectorAll('[data-appearance]');
  assert.deepEqual(settings.map(button=>button.textContent),['System','Light','Dark','Graphite']);assert.deepEqual(pressedAppearance(ui,ui.$('settings-content')),['system']);
  settings.find(button=>button.dataset.appearance==='light').click();await flush();
  assert.equal(palette(ui),'light');assert.deepEqual([...new Set(pressedAppearance(ui))],['light'],'The status bar shows the choice made in Settings.');
  ui.$('open-setup-guide').click();await flush();assert.equal(ui.$('setup-dialog').open,true);
  const cards=ui.document.querySelectorAll('.setup-theme');assert.deepEqual(cards.map(card=>card.dataset.appearance),['system','light','dark','graphite']);
  assert.deepEqual(pressedCards(ui),['Light']);
  cards.find(card=>card.dataset.appearance==='system').click();await flush();
  assert.equal(palette(ui),'dark');assert.deepEqual([...new Set(pressedAppearance(ui))],['system'],'Setup, Settings and the status bar show the same choice.');
  ui.$('setup-next').click();await flush();assert.equal(ui.window.relayTheme.preference(),'system');
  // A choice made in another window arrives through storage. That window already saved it.
  ui.window.dispatchEvent(new UIEvent('storage',{key:'ai-relay:appearance',newValue:'light'}));
  assert.equal(palette(ui),'light');assert.deepEqual([...new Set(pressedAppearance(ui))],['light']);
  assert.deepEqual(appearanceSaves(ui),['light','system'],'Each choice is saved once, through one request.');
  assert.equal(ui.requests.some(request=>request.path==='/api/preferences'&&request.method==='POST'&&request.body.theme!==undefined),false);
});

test('setup resumes its saved step without importing, and failed saves keep the current step',async()=>{
  const ui=await browser({empty:true,existing:false,setup:true,insights:true,savedPreferences:{onboarding:{step:2,dismissed:true}}});
  assert.equal(ui.$('setup-dialog').open,false);ui.$('open-setup').click();await flush();assert.match(ui.$('setup-step-status').textContent,/3 of 4/,'A saved step resumes where it was left.');
  assert.equal(ui.document.querySelector('.setup-import-card'),null);assert.equal(ui.$('import-dialog').open,false);
  assert.equal(ui.requests.some(request=>request.path==='/api/import-sources'),false,'Onboarding does not discover or import chats.');
  ui.setIntercept((request,next)=>request.path==='/api/preferences'&&request.method==='POST'?response({error:'Preferences could not be written.'},503):next());
  ui.$('setup-back').click();await flush();assert.match(ui.$('setup-step-status').textContent,/3 of 4/);assert.equal(ui.$('setup-error').hidden,false);assert.match(ui.$('setup-error').textContent,/could not be written/);
});

test('setup creates the workspace from folder paths typed under Enter folder paths instead when Continue is pressed (#165)',async()=>{
  const ui=await browser({empty:true,existing:false,setup:true,insights:true}),creations=()=>ui.requests.filter(request=>request.path==='/api/projects'&&request.method==='POST');
  ui.document.querySelector('.onboarding-cta').click();await flush();
  // Continue with nothing typed still skips the workspace, as before.
  assert.equal(ui.$('setup-content').querySelectorAll('textarea').length,1,'The folder paths field is shown.');
  const typeInto=text=>{const field=ui.$('setup-content').querySelectorAll('textarea')[0];field.value=text;field.dispatchEvent(new UIEvent('input'));};
  typeInto('  ');ui.$('setup-next').click();await flush();
  assert.equal(creations().length,0,'Blank lines create nothing.');assert.match(ui.$('setup-step-status').textContent,/2 of 4/);
  ui.$('setup-back').click();await flush();assert.match(ui.$('setup-step-status').textContent,/1 of 4/);
  // Typed paths are used by Continue, once, before the next step shows.
  typeInto(['/workspace/example/frontend','',' /workspace/example/backend '].join(String.fromCharCode(10)));
  ui.$('setup-next').click();await flush();await flush();
  assert.equal(creations().length,1,'Continue creates the workspace from the typed paths.');
  assert.deepEqual(creations()[0].body.folders,['/workspace/example/frontend','/workspace/example/backend']);
  assert.match(ui.$('setup-step-status').textContent,/2 of 4/,'It then moves on.');
  ui.$('setup-back').click();await flush();
  assert.match(ui.$('setup-content').textContent,/frontend is ready/,'Going back shows the workspace that was made.');
  assert.equal(creations().length,1,'Coming back and pressing Continue again does not create it twice.');
  ui.$('setup-next').click();await flush();assert.equal(creations().length,1);
});
test('setup keeps keyboard focus on a choice when the step is rebuilt, and tells a screen reader what the folders are',async()=>{
  const ui=await browser({empty:true,existing:false,desktop:true,setup:true,insights:true}),focused=()=>ui.document.activeElement;
  await flush();ui.document.querySelector('.onboarding-cta').click();await flush();
  assert.equal(focused().className,'onboarding-step-title','A new step starts at its heading.');
  ui.pickedFolders.push('/workspace/example/frontend');const zone=ui.document.querySelector('.setup-drop');zone.focus();zone.click();await flush();await flush();await flush();
  assert.equal(focused().className,'setup-ready','With the folder button gone, focus lands on the result.');
  assert.match(ui.$('setup-announce').textContent,/frontend, /,'The folder check is announced when it arrives.');
  ui.$('setup-next').click();await flush();
  assert.deepEqual(ui.$('setup-steps').children.map(entry=>entry.getAttribute('aria-label')),['Workspace, done',null,null,null]);
  const agent=name=>ui.document.querySelectorAll('.setup-agent-select').find(entry=>entry.textContent.startsWith(name));
  agent('Claude').focus();agent('Claude').click();await flush();
  assert.equal(focused(),agent('Claude'),'Choosing an agent keeps focus on it.');
  assert.equal(agent('Claude').getAttribute('aria-describedby'),'setup-account-claude');assert.ok(ui.$('setup-account-claude'),'Each agent button is described by its connection status.');
  ui.$('setup-next').click();await flush();
  const access=mode=>ui.document.querySelectorAll('.setup-access-option').find(entry=>entry.dataset.mode===mode);
  access('read').focus();access('read').click();await flush();
  assert.equal(focused(),access('read'),'Choosing what agents can do keeps focus on it.');
});
test('onboarding finishes folder setup and the summary before discovering project conversations',async()=>{
  const ui=await browser({empty:true,existing:false,desktop:true,setup:true,insights:true}),setup=ui.$('setup-dialog');
  ui.document.querySelector('.onboarding-cta').click();await flush();
  assert.equal(ui.document.querySelector('.setup-import-card'),null);ui.pickedFolders.push('/workspace/example/frontend');ui.document.querySelector('.setup-drop').click();await flush();await flush();
  assert.equal(setup.open,true);assert.equal(setup.dataset.screen,'flow');assert.match(ui.$('setup-content').textContent,/frontend is ready/);
  assert.equal(ui.document.querySelectorAll('.setup-readiness-row').length,1,'Setup shows what the new folder is.');assert.match(ui.document.querySelector('.setup-readiness-row').textContent,/frontend/);
  assert.equal(ui.$('previous-chats-notice').hidden,true);assert.equal(ui.requests.some(request=>request.path==='/api/import-sources'),false);
  for(let index=0;index<5;index++){ui.$('setup-next').click();await flush();}assert.equal(setup.dataset.screen,'done');assert.equal(setup.open,true);assert.match(ui.$('setup-hero-content').textContent,/frontend is ready/);
  assert.equal(ui.requests.some(request=>request.path==='/api/import-sources'),false,'Discovery waits until the user enters the workspace.');
  ui.document.querySelector('.onboarding-cta').click();await flush();assert.equal(setup.open,false);
  assert.equal(ui.requests.filter(request=>request.path==='/api/preferences'&&request.method==='POST').at(-1).body.onboarding.completed,true);
  assert.equal(ui.$('previous-chats-notice').hidden,false);assert.match(ui.$('previous-chats-text').textContent,/Found 2 previous conversations/);assert.equal(ui.$('import-dialog').open,false);
  assert.equal(ui.requests.filter(request=>/\/(?:messages|continue|connect)$/.test(request.path)).length,0);
  ui.$('open-import').click();await flush();ui.$('close-import').click();await flush();assert.equal(setup.open,false,'Later imports from the main app do not reopen onboarding.');
});

test('a failed merge can be cancelled with Escape without changing the workspace or its conversation',async()=>{
  const ui=await browser({insights:true});const conversationId=ui.state().conversation.id;
  ui.$('open-import').click();await flush();
  ui.document.querySelectorAll('.import-session')[0].click();await flush();ui.$('import-confirm').checked=true;ui.fire('import-confirm','change');
  ui.setIntercept((request,next)=>request.path==='/api/import-sources/import'?response({error:'The source changed; review it again.'},409):next());
  ui.$('confirm-import').click();await flush();assert.equal(ui.$('import-dialog').open,true);assert.match(ui.$('import-error').textContent,/source changed/);
  const cancel=new UIEvent('cancel');ui.$('import-dialog').dispatchEvent(cancel);if(!cancel.defaultPrevented)ui.$('import-dialog').close();await flush();
  assert.equal(ui.$('import-dialog').open,false);assert.equal(ui.state().projectId,'project-one');assert.equal(ui.state().conversation.id,conversationId);assert.equal(ui.state().conversation.messages.length,0);
});

const updateLaunch={version:'0.10.0',previousVersion:'0.9.0',updated:true,releases:[{version:'0.10.0',sections:[{title:'Added',items:[{title:'A new feature',text:'What it does for you.'},'<img src=x onerror=alert(1)>']}]},{version:'0.9.1',sections:[{title:'Fixed',items:['An earlier fix.']}]}]};

test('an update opens the saved workspace with release notes instead of restart choices',async()=>{
  const ui=await browser({setup:true,desktop:true,launch:clone(updateLaunch)});
  assert.equal(ui.$('setup-dialog').open,false);assert.equal(ui.document.querySelector('.onboarding-choice'),null);
  assert.equal(ui.$('updates-dialog').open,true);assert.equal(ui.$('updates-title').textContent,'Codeshi 0.10.0');
  assert.match(ui.$('updates-description').textContent,/Updated from 0.9.0/);assert.match(ui.$('updates-content').textContent,/An earlier fix/);
  assert.match(ui.$('updates-content').textContent,/<img src=x onerror=alert\(1\)>/);assert.match(ui.$('updates-content').textContent,/A new featureWhat it does for you\./);assert.equal(ui.$('updates-content').querySelector('img'),null,'Changelog text never creates executable HTML.');
  assert.equal(ui.state().projectId,'project-one');assert.equal(ui.conversations.length,1);assert.equal(ui.updateAcknowledgements.length,0);
  const requests=ui.requests.length,conversationId=ui.state().conversation.id;ui.$('message-input').value='Keep this draft';ui.fire('message-input','input');
  ui.$('updates-dismiss').click();await flush();assert.deepEqual(ui.updateAcknowledgements,['0.10.0']);assert.equal(ui.$('updates-dialog').open,false);
  assert.equal(ui.$('message-input').value,'Keep this draft');assert.equal(ui.state().conversation.id,conversationId);assert.equal(ui.requests.length,requests,'Dismissing notes does not change settings or call a provider.');
  ui.window.dispatchEvent(new UIEvent('relay-state'));await flush();assert.equal(ui.$('updates-dialog').open,false);
  assert.equal(ui.$('launch-screen').classList.contains('done'),true);
});

test('ordinary launches and first-run setup do not open update notes automatically',async()=>{
  const ordinary=await browser({setup:true,desktop:true});assert.equal(ordinary.$('setup-dialog').open,false);assert.equal(ordinary.$('updates-dialog').open,false);
  const first=await browser({setup:true,desktop:true,empty:true,existing:false});assert.equal(first.$('setup-dialog').open,true);assert.equal(first.$('setup-dialog').dataset.screen,'welcome');assert.equal(first.$('updates-dialog').open,false);
  const interrupted=await browser({setup:true,desktop:true,empty:true,existing:false,launch:clone(updateLaunch)});assert.equal(interrupted.$('setup-dialog').open,true);assert.equal(interrupted.$('updates-dialog').open,false,'Onboarding takes precedence over update notes.');
});

test('Help reopens in-app notes and Close or Escape dismisses them without resetting the app',async()=>{
  const ui=await browser({setup:true,desktop:true,desktopControls:true,launch:{...clone(updateLaunch),updated:false}});
  ui.menu('whats-new');await flush();assert.equal(ui.$('updates-dialog').open,true);assert.equal(ui.$('updates-eyebrow').textContent,'WHAT’S NEW');
  ui.$('updates-release-notes').click();await flush();assert.deepEqual(ui.externalLinks,['https://github.com/AhmedNavaz/codeshi/releases']);
  ui.$('updates-star').click();ui.$('updates-patreon').click();ui.$('updates-coffee').click();await flush();assert.deepEqual(ui.externalLinks.slice(1),['https://github.com/AhmedNavaz/codeshi','https://www.patreon.com/17048317/join','https://nawazdev.gumroad.com/coffee'],'A star, Patreon and a coffee are one click away, and open in the browser.');
  assert.equal(ui.$('updates-content').querySelector('.updates-thanks'),null,'A release that credits no one has no thanks.');
  ui.$('updates-close').click();await flush();assert.equal(ui.$('updates-dialog').open,false);
  ui.menu('whats-new');await flush();const event=new UIEvent('cancel');ui.$('updates-dialog').dispatchEvent(event);await flush();
  assert.equal(event.defaultPrevented,true);assert.equal(ui.$('updates-dialog').open,false);assert.equal(ui.state().projectId,'project-one');
  ui.$('setup-dialog').showModal();ui.menu('whats-new');await flush();assert.equal(ui.$('updates-dialog').open,false,'Help does not stack notes over another dialog.');
});

test('failed update dismissal leaves the workspace usable and explains that notes may reappear',async()=>{
  const ui=await browser({setup:true,desktop:true,launch:clone(updateLaunch)});
  ui.window.relayDesktop.acknowledgeUpdate=async()=>{throw new Error('Disk is full.');};
  ui.$('updates-dismiss').click();await flush();assert.equal(ui.$('updates-dialog').open,false);
  assert.match(ui.$('notice-text').textContent,/may appear again.*Disk is full/);assert.equal(ui.state().projectId,'project-one');assert.equal(ui.$('updates-dismiss').disabled,false);
});

test('updates from untracked versions show installed notes without inventing a previous version',async()=>{
  const ui=await browser({setup:true,desktop:true,launch:{...clone(updateLaunch),previousVersion:null}});
  assert.equal(ui.$('updates-dialog').open,true);assert.match(ui.$('updates-description').textContent,/Your update is installed/);assert.equal(ui.$('updates-description').textContent.includes('null'),false);
});

test('workspace options rename without changing chat or draft and never remove on the first click',async()=>{
  const ui=await browser();const id=ui.state().conversation.id;
  ui.$('message-input').value='Keep this draft';ui.fire('message-input','input');
  assert.equal(ui.document.querySelectorAll('.remove-workspace').length,0);assert.equal(ui.document.querySelectorAll('.remove-workspace-folder').length,0);
  ui.document.querySelectorAll('.workspace-options')[0].click();assert.equal(ui.$('workspace-options-dialog').open,true);assert.equal(ui.$('remove-workspace-dialog').open,false);
  ui.$('rename-workspace-name').value='Customer portal';ui.fire('rename-workspace-form','submit');await flush();
  assert.equal(ui.$('workspace-options-dialog').open,false);assert.match(ui.$('workspace-list').textContent,/Customer portal/);
  assert.equal(ui.state().conversation.id,id);assert.equal(ui.$('message-input').value,'Keep this draft');
  assert.equal(ui.requests.filter(request=>request.path.endsWith('/remove')).length,0);
});

test('usage details show exact resets and scoped limits, and retain readings after a refresh error',async()=>{
  const reset=new Date(Date.now()+125*60000).toISOString();
  const ui=await browser({insights:true,usage:{codex:{available:true,plan:'pro',windows:[{id:'primary',label:'5-hour',usedPercent:70,resetsAt:reset},{id:'weekly',label:'Weekly',usedPercent:10,resetsAt:null}]}}});
  ui.$('codex-status').click();await flush();assert.equal(ui.$('usage-dialog').matches(':popover-open'),true);assert.equal(ui.$('usage-title').textContent,'Plan usage');assert.deepEqual([...ui.$('usage-details').children].map(section=>section.dataset.provider),['codex'],'Only the clicked agent is shown.');assert.equal(ui.$('usage-plan').textContent,'From your own Codex account');
  assert.match(ui.$('usage-details').textContent,/30% left/);assert.match(ui.$('usage-details').textContent,/Resets in 2h/);assert.match(ui.$('usage-details').textContent,/Reset time not reported/);
  const time=ui.document.querySelectorAll('time')[0];assert.equal(time.getAttribute('datetime'),reset);assert.match(ui.$('usage-details').children[0].textContent,/pro/);
  ui.setIntercept((request,next)=>request.path.endsWith('/usage')?response({error:'Provider unavailable'},503):next());ui.$('refresh-usage').click();await flush();
  assert.match(ui.$('usage-details').textContent,/30% left/);assert.match(ui.$('usage-details').textContent,/last successful reading/);assert.equal(ui.$('refresh-usage').disabled,false);
  assert.equal(ui.requests.filter(request=>/\/(?:messages|continue)$/.test(request.path)).length,0);
});

test('Ask a Friend explains the round trip and disables private links when no service is configured',async()=>{
  const ui=await browser({workbench:true,available:false,existing:false});ui.$('ask-friend').click();await flush();
  assert.match(ui.$('workbench-content').textContent,/Share with a person/);ui.labelledInput('Goal').value='Help review this';ui.findButton('Prepare offline preview').click();await flush();
  ui.labelledInput('I inspected the exact package').checked=true;ui.findButton('Approve exact package').click();await flush();
  assert.equal(ui.findButton('Link service not configured').disabled,true);assert.equal(ui.findButton('Export approved request').disabled,false);
  assert.match(ui.$('workbench-content').textContent,/Help someone/);assert.equal(ui.requests.filter(request=>request.path.endsWith('/publish')).length,0);
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');assert.doesNotMatch(html,/id="open-context"|data-tab="context"/);
});

test('usage opens beside its agent, switches providers in place and closes on Escape, and an agent that isn’t connected opens its setup',async()=>{
  const usage={available:true,windows:[{id:'primary',label:'5-hour',usedPercent:20,resetsAt:null}]};
  const ui=await browser({insights:true,usage:{codex:usage,claude:usage}});
  ui.$('usage-dialog').bounds={left:0,top:0,width:340,height:390,right:340,bottom:390};
  ui.$('codex-status').bounds={left:80,top:772,bottom:794,right:290,width:210,height:22};
  ui.$('codex-status').click();await flush();
  const card=ui.$('usage-dialog');assert.equal(card.tagName,'DIV');assert.equal(card.matches(':popover-open'),true);assert.equal(ui.$('codex-status').getAttribute('aria-expanded'),'true');
  assert.equal(card.style.left,'80px');assert.ok(Number.parseFloat(card.style.top)+390<772,'The card stays above its footer meter.');
  ui.$('claude-status').click();await flush();assert.deepEqual([...ui.$('usage-details').children].map(section=>section.dataset.provider),['claude']);assert.equal(ui.$('codex-status').getAttribute('aria-expanded'),'false');
  ui.$('claude-status').click();await flush();assert.equal(card.matches(':popover-open'),false);
  ui.$('codex-status').bounds={left:1190,top:700,bottom:726,right:1270,width:80,height:26};ui.$('codex-status').click();await flush();assert.ok(Number.parseFloat(card.style.left)+340<=1280-12,'The card stays inside the window.');
  assert.deepEqual([...ui.$('usage-details').children].map(section=>section.dataset.provider),['codex'],'The card shows only the agent that opened it.');
  ui.document.dispatchEvent(new UIEvent('keydown',{key:'Escape'}));assert.equal(card.matches(':popover-open'),false);assert.equal(ui.document.activeElement,ui.$('codex-status'));
  const opened=[];ui.window.relaySettings={open:tab=>opened.push(tab)};ui.$('gemini-status').click();await flush();
  assert.deepEqual(opened,['accounts'],'An agent that isn’t connected opens its setup, never usage.');assert.equal(card.matches(':popover-open'),false);
});

test('footer keep awake shows armed and native active states, handles errors and stays hidden in web mode',async()=>{
  const web=await browser({desktopControls:true});assert.equal(web.$('keep-awake').hidden,true);
  const ui=await browser({desktop:true,desktopControls:true});assert.equal(ui.$('keep-awake').hidden,false);assert.equal(ui.$('keep-awake').dataset.state,'off');
  ui.$('keep-awake').click();await flush();assert.deepEqual(ui.awakeChanges,[true]);assert.equal(ui.$('keep-awake-label').textContent,'Keep awake · Auto');
  ui.window.dispatchEvent(new UIEvent('desktop-keep-awake',{detail:{enabled:true,active:true,runningCount:2,error:null}}));assert.equal(ui.$('keep-awake-label').textContent,'Keep awake · On');assert.match(ui.$('keep-awake').title,/2 active agents/);
  ui.window.dispatchEvent(new UIEvent('desktop-keep-awake',{detail:{enabled:true,active:false,runningCount:0,error:null}}));assert.equal(ui.$('keep-awake').dataset.state,'armed');
  ui.window.relayDesktop.setKeepAwake=async()=>{throw Error('Disk unavailable');};ui.$('keep-awake').click();await flush();assert.match(ui.$('notice-text').textContent,/Disk unavailable/);assert.equal(ui.$('keep-awake').getAttribute('aria-pressed'),'true');assert.equal(ui.$('keep-awake').disabled,false);
});

test('a shortcut and its menu item run one command with the same checks, so a key the page leaves alone is ignored by the menu too',async()=>{
  const ui=await browser({desktop:true,desktopControls:true,moreProjects:true,insights:true});
  const key=(key,shiftKey=false)=>{const event=new UIEvent('keydown',{key,ctrlKey:true,shiftKey});ui.document.dispatchEvent(event);return event.defaultPrevented;};
  ui.$('message-input').focus();assert.equal(key('k'),true);assert.equal(ui.document.activeElement?.id,'workspace-search');
  ui.$('message-input').focus();ui.menu('filter-workspaces');assert.equal(ui.document.activeElement?.id,'workspace-search');
  assert.equal(key('l'),true);assert.equal(ui.document.activeElement?.id,'message-input');
  ui.$('workspace-search').focus();ui.menu('focus-message');assert.equal(ui.document.activeElement?.id,'message-input');
  assert.equal(key('G',true),true);await flush();assert.equal(ui.$('git-panel').hidden,false);ui.menu('git');assert.equal(ui.$('git-panel').hidden,true);
  // ⌘. and Stop Run only stop a run in progress.
  const stops=()=>ui.requests.filter(request=>request.path.endsWith('/stop')).length;ui.setIntercept((request,next)=>request.path.endsWith('/stop')?response({}):next());
  assert.equal(key('.'),false,'With no run, the page leaves ⌘. alone.');ui.menu('stop');await flush();assert.equal(stops(),0);
  ui.canonical.get('project-one').status='running';await ui.window.relayUI.refresh();
  assert.equal(key('.'),true);await flush();assert.equal(stops(),1);ui.menu('stop');await flush();assert.equal(stops(),2);
  ui.canonical.get('project-one').status='idle';await ui.window.relayUI.refresh();
  // ⌘1–9 and the Workspace items count over the workspaces the filter shows.
  assert.equal(key('2'),true);await flush();assert.equal(ui.state().projectId,'project-two');
  ui.menu('workspace',1);await flush();assert.equal(ui.state().projectId,'project-one');
  ui.$('workspace-search').value='other';ui.fire('workspace-search','input');
  assert.equal(key('2'),true,'Searching does not renumber the workspaces.');await flush();assert.equal(ui.state().projectId,'project-two');
});

test('menu items that stand in for a button do what the button does, and wait while a dialog covers the page',async()=>{
  const ui=await browser({desktop:true,desktopControls:true,workbench:true,historyUI:true,filesUI:true,theme:true,setup:true,stored:{'ai-relay:sidebar-level:project-one':'folder'}}),opened=id=>Boolean(ui.$(id).open);
  const continues=()=>ui.requests.filter(request=>request.path.endsWith('/continue')).length,appearances=()=>ui.requests.filter(request=>request.path==='/api/appearance'&&request.method==='POST').map(request=>request.body.theme);
  ui.menu('settings');await flush();assert.equal(opened('settings'),true,'Settings… opens Settings, as the status bar button does.');
  for(const command of ['new-workspace','add-folder','previous-chats','files','keep-awake','workspace-settings','remove-workspace','setup-guide'])ui.menu(command);
  ui.menu('agent','claude');await flush();
  assert.deepEqual([ui.$('project-panel').hidden,ui.$('folder-panel').hidden,opened('import-dialog'),ui.$('file-tree').hidden,ui.awakeChanges.length,opened('workspace-options-dialog'),opened('remove-workspace-dialog'),opened('setup-dialog'),ui.state().provider],[true,true,false,false,0,false,false,false,'codex'],'Nothing behind the open dialog changes.');
  ui.$('settings').close();
  ui.menu('new-workspace');assert.equal(ui.$('project-panel').hidden,false);ui.$('close-project').click();
  ui.menu('add-folder');assert.equal(ui.$('folder-panel').hidden,false);ui.$('close-folder').click();
  ui.menu('previous-chats');await flush();assert.equal(opened('import-dialog'),true);ui.$('import-dialog').close();
  ui.menu('export');await flush();assert.equal(opened('export-dialog'),false,'Export waits for a conversation to export, as its button does.');assert.equal(ui.window.relayUI.commands.export(),false,'A command reports that it did not act.');
  ui.menu('files');assert.equal(ui.$('explorer').hidden,false);ui.menu('files');assert.equal(ui.$('explorer').hidden,true);
  ui.menu('agent','claude');await flush();assert.equal(ui.$('select-claude').getAttribute('aria-pressed'),'true');ui.menu('agent','gemini');await flush();assert.equal(ui.state().provider,'claude');
  ui.menu('continue');await flush();assert.equal(continues(),0,'Continue waits until the page offers it.');
  ui.menu('keep-awake');await flush();assert.deepEqual(ui.awakeChanges,[true]);
  ui.menu('appearance','light');ui.menu('appearance','sepia');await flush();assert.equal(ui.document.documentElement.getAttribute('data-theme'),'light');assert.deepEqual(appearances(),['light']);
  ui.menu('workspace-settings');assert.equal(opened('workspace-options-dialog'),true);ui.menu('remove-workspace');assert.equal(opened('remove-workspace-dialog'),false);
  ui.$('workspace-options-dialog').close();ui.menu('remove-workspace');assert.equal(opened('remove-workspace-dialog'),true);ui.$('cancel-remove-workspace').click();
  ui.menu('setup-guide');await flush();assert.equal(opened('setup-dialog'),true);
  ui.menu('no-such-command');
});

test('Find in Conversation, Find Next and Find Previous do what ⌘F, Enter and Shift+Enter do, and wait while a dialog is open',async()=>{
  const ui=await browser({desktop:true,desktopControls:true,searchUI:true}),count=()=>ui.$('conversation-search-count').textContent;
  ui.canonical.get('project-one').messages.push({id:'u1',role:'user',text:'Retry once'},{id:'a1',role:'assistant',provider:'codex',text:'Retry twice'},{id:'u2',role:'user',text:'Retry three times'});await ui.window.relayUI.refresh();
  ui.menu('find');assert.equal(ui.$('conversation-search').hidden,false);assert.equal(ui.document.activeElement?.id,'conversation-search-input');
  ui.$('conversation-search-input').value='retry';ui.fire('conversation-search-input','input');await flush();assert.equal(count(),'1 of 3');
  ui.menu('find-next');assert.equal(count(),'2 of 3');ui.menu('find-previous');ui.menu('find-previous');assert.equal(count(),'3 of 3');
  ui.$('conversation-search-close').click();ui.menu('find-next');assert.equal(ui.$('conversation-search').hidden,false,'Find Next opens the search again with its last text.');assert.equal(count(),'1 of 3');
  ui.$('conversation-search-close').click();ui.$('workspace-options-dialog').showModal();
  for(const command of ['find','find-next','find-previous'])ui.menu(command);
  const find=new UIEvent('keydown',{key:'f',ctrlKey:true});ui.document.dispatchEvent(find);
  assert.equal(find.defaultPrevented,false,'Over a dialog ⌘F goes on to the menu, whose item waits too.');assert.equal(ui.$('conversation-search').hidden,true);
});

test('the menu bar follows the page: the workspace, a run, the agent, Continue, Files, Git activity and the first nine workspaces',async()=>{
  const web=await browser({desktopControls:true,insights:true,historyUI:true,filesUI:true});assert.equal(web.menuStates.length,0,'The browser has no menu bar.');
  const none=await browser({empty:true,existing:false,desktop:true,desktopControls:true,historyUI:true});assert.deepEqual(none.menuStates.at(-1),{workspace:false,running:false,agent:'codex',codex:false,claude:false,gemini:false,continue:null,files:false,git:false,terminal:false,imports:false,export:false,workspaces:[]});
  const ui=await browser({desktop:true,desktopControls:true,moreProjects:true,insights:true,historyUI:true,filesUI:true,stored:{'ai-relay:sidebar-level:project-one':'folder'}}),shown=()=>ui.menuStates.at(-1);
  const workspaces=[{name:'Example workspace',current:true},{name:'Other workspace',current:false}];
  assert.deepEqual(shown(),{workspace:true,running:false,agent:'codex',codex:true,claude:true,gemini:false,continue:null,files:false,git:false,terminal:false,imports:true,export:false,workspaces});
  const reported=ui.menuStates.length;ui.window.dispatchEvent(new UIEvent('relay-state'));await flush();assert.equal(ui.menuStates.length,reported,'An unchanged state is not sent again.');
  ui.$('select-claude').click();await flush();assert.equal(shown().agent,'claude');
  ui.$('sidebar-tab-files').click();await flush();assert.equal(shown().files,true);
  ui.$('sidebar-tab-workspaces').click();await flush();assert.equal(shown().files,false);
  ui.$('open-git').click();await flush();assert.equal(shown().git,true);ui.$('open-git').click();await flush();assert.equal(shown().git,false);
  ui.$('workspace-search').value='other';ui.fire('workspace-search','input');await flush();assert.deepEqual(shown().workspaces,workspaces,'Searching does not filter the workspace list.');
  const chat=ui.canonical.get('project-one');chat.status='running';await ui.window.relayUI.refresh();await flush();
  assert.deepEqual([shown().running,shown().codex,shown().claude,shown().imports],[true,false,false,false],'During a run the agents and imports wait, as their buttons do.');
  // Continue names the agent the page's Continue button would use.
  Object.assign(chat,{status:'interrupted',lastRun:{provider:'claude',errorCategory:'interrupted'}});await ui.window.relayUI.refresh();await flush();assert.deepEqual([shown().running,shown().continue],[false,'claude']);
  chat.lastRun={provider:'claude',errorCategory:'quota'};await ui.window.relayUI.refresh();await flush();assert.equal(shown().continue,'codex','After a usage limit it continues with the other agent.');
  const long='Long '+'name '.repeat(30);
  for(let index=3;index<=11;index++)ui.projects.push({id:'project-'+index,name:index===3?long:'Workspace '+index,path:'/workspace/'+index,available:true,folders:[{id:'f'+index,name:'f'+index,displayName:'f'+index,path:'/workspace/'+index,available:true}]});
  await ui.window.relayUI.refreshProjects();await flush();
  assert.deepEqual(shown().workspaces.map(item=>item.name),['Example workspace','Other workspace',long.slice(0,120),...[4,5,6,7,8,9].map(index=>'Workspace '+index)],'The first nine are listed, each name at most 120 characters.');
});


function reviewBrowserRoutes(ui, { status = null, stale = false, background = false } = {}) {
  const snapshot = { digest: 'd'.repeat(64), files: [{ id: 'frontend:app.js', folderId: 'frontend', folderName: 'Frontend', path: 'app.js', code: ' M', diff: '@@ -1 +1 @@\n-old\n+new\n', lines: 2 }] };
  let report = status ? { id: 'review-one', status, builder: 'codex', provider: 'claude', goal: 'Keep the public contract', startedAt: '2026-10-31T10:00:00Z', summary: status === 'complete' ? 'One issue to consider.' : 'The review needs attention.', findings: status === 'complete' ? [{ id: '1', severity: 'medium', title: '<img onerror=alert(1)>', detail: 'The change breaks the return value.', folderId: 'frontend', path: 'app.js', line: 1 }] : [], snapshot, stale, staleReason: stale ? 'Selected files changed.' : null } : null;
  if (report) ui.canonical.get('project-one').reviews = [report];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/reviews') return response({ builder: 'codex', reviewer: 'claude', goal: 'Keep the public contract', limits: { files: 12 }, reviews: report ? [report] : [], repositories: [{ name: 'Frontend', folderId: 'frontend', available: true, totalChanges: 2, changes: [{ path: 'app.js', code: ' M' }, { path: 'other.js', code: '??' }] }] });
    if (request.path === '/api/reviews/preview') return response({ snapshot });
    if (request.path === '/api/reviews/start') { report = { id: 'review-one', status: 'running', background, builder: 'codex', provider: 'claude', goal: request.body.goal, startedAt: '2026-10-31T10:00:00Z', findings: [], snapshot, stale: false }; const c = ui.canonical.get('project-one'); c.reviews = [report]; if (!background) c.status = 'running'; return response({ reviewId: 'review-one', background }, 202); }
    if (request.path === '/api/reviews/review-one/stop') { report.status = 'interrupted'; return response({stopped:true}); }
    if (request.path === '/api/reviews/review-one/prepare-fix') return response({ provider: 'codex', text: 'Address the selected finding: fix the return value.' });
    if (request.path === '/api/reviews/review-one') return response(report);
    return next();
  });
  return { snapshot, get report() { return report; } };
}

test('cross-agent review requires file selection and a preview before an explicit start, and scope changes invalidate the preview', async () => {
  const ui = await browser({ reviewsUI: true }), fixture = reviewBrowserRoutes(ui);
  const calls = path => ui.requests.filter(request => request.path === path);
  assert.equal(calls('/api/reviews/start').length, 0);
  ui.$('open-review').click(); await flush(); assert.equal(ui.$('review-dialog').open, true); assert.match(ui.$('review-pair').textContent, /Codex builds.*Claude Code reviews/);
  assert.equal(ui.$('start-review').disabled, true);
  const choices = ui.$('review-files').querySelectorAll('input'); choices[0].checked = true; choices[0].dispatchEvent(new UIEvent('change')); assert.equal(ui.$('preview-review').disabled, false);
  ui.$('preview-review').click(); await flush(); assert.equal(ui.$('review-preview').hidden, false); assert.equal(ui.$('start-review').disabled, false);
  assert.equal(calls('/api/reviews/start').length, 0, 'Preview never runs an agent.');
  choices[1].checked = true; choices[1].dispatchEvent(new UIEvent('change')); assert.equal(ui.$('start-review').disabled, true); assert.equal(ui.$('review-preview').hidden, true);
  ui.$('preview-review').click(); await flush(); ui.$('start-review').click(); ui.$('start-review').click(); await flush();
  assert.equal(calls('/api/reviews/start').length, 1, 'A double click cannot start two reviews.');
  for (const request of ui.requests.filter(request => request.path.startsWith('/api/reviews'))) assert.equal(request.projectId, 'project-one', 'Every review request is scoped to its workspace by the real API client.');
  assert.equal(calls('/api/reviews/start')[0].body.approvedDigest, fixture.snapshot.digest); assert.equal(calls('/api/reviews/start')[0].body.billingConfirmed, false);
  assert.equal(ui.$('review-result').hidden, false); assert.match(ui.$('review-result').textContent, /Review in progress/); assert.equal(ui.state().provider, 'codex');
});

test('a review with an unverified billing source needs its own explicit confirmation', async () => {
  const ui = await browser({ reviewsUI: true, billingSource: 'unknown' }); reviewBrowserRoutes(ui);
  ui.$('open-review').click(); await flush(); const choice = ui.$('review-files').querySelectorAll('input')[0]; choice.checked = true; choice.dispatchEvent(new UIEvent('change'));
  ui.$('preview-review').click(); await flush(); assert.equal(ui.$('review-billing-label').hidden, false); assert.equal(ui.$('start-review').disabled, true);
  ui.$('review-billing').checked = true; ui.$('review-billing').dispatchEvent(new UIEvent('change')); assert.equal(ui.$('start-review').disabled, false);
  ui.$('start-review').click(); await flush(); assert.equal(ui.requests.find(request => request.path === '/api/reviews/start').body.billingConfirmed, true);
});

test('selected findings prepare a draft without starting a fix or overwriting existing text, and finding content is rendered as text', async () => {
  const ui = await browser({ reviewsUI: true }); reviewBrowserRoutes(ui, { status: 'complete' }); await ui.window.relayUI.refresh();
  ui.$('view-review').click(); await flush();
  assert.equal(ui.$('review-result').querySelectorAll('img').length, 0); assert.match(ui.$('review-result').textContent, /<img onerror=alert\(1\)>/);
  const choice = ui.$('review-result').querySelectorAll('input')[0]; choice.checked = true; choice.dispatchEvent(new UIEvent('change'));
  ui.$('message-input').value = ''; ui.$('prepare-review-fix').click(); await flush();
  assert.equal(ui.$('message-input').value, 'Address the selected finding: fix the return value.'); assert.equal(ui.$('review-dialog').open, false);
  assert.equal(ui.requests.filter(request => /\/(messages|continue)$/.test(request.path)).length, 0, 'A fix is only drafted; Send remains an explicit action.');
  assert.equal(ui.requests.find(request => request.path.endsWith('/provider')).body.mode, 'edit');
});

test('an outdated review cannot prepare fixes and an unstructured report is never shown as no findings', async () => {
  const ui = await browser({ reviewsUI: true }); reviewBrowserRoutes(ui, { status: 'complete', stale: true }); await ui.window.relayUI.refresh(); ui.$('view-review').click(); await flush();
  assert.match(ui.$('review-result').textContent, /Outdated review/); assert.equal(ui.$('review-result').querySelectorAll('input')[0].disabled, true); assert.equal(ui.$('prepare-review-fix').disabled, true);
  const other = await browser({ reviewsUI: true }); reviewBrowserRoutes(other, { status: 'unstructured' }); await other.window.relayUI.refresh(); other.$('view-review').click(); await flush();
  assert.match(other.$('review-result').textContent, /Review response needs attention/); assert(!other.$('review-result').textContent.includes('No actionable findings reported'));
});

test('a delayed review preview cannot follow the user into another workspace', async () => {
  const ui = await browser({ reviewsUI: true, moreProjects: true }); reviewBrowserRoutes(ui); ui.$('open-review').click(); await flush();
  const choice = ui.$('review-files').querySelectorAll('input')[0]; choice.checked = true; choice.dispatchEvent(new UIEvent('change'));
  const gate = deferred(); ui.setIntercept((request, next) => request.path === '/api/reviews/preview' ? gate.promise : next());
  ui.$('preview-review').click(); await ui.switchProject('project-two'); gate.resolve(response({ snapshot: { digest: 'wrong', files: [] } })); await flush();
  assert.equal(ui.$('review-dialog').open, false); assert.equal(ui.$('review-preview').hidden, true); assert.equal(ui.state().projectId, 'project-two');
});

test('Review changes inside a task reviews only that task, says where, and is unavailable once it has ended', async () => {
  const ui = await browser({ reviewsUI: true, filesUI: true, insights: true, agentsUI: true, wide: true }), conversation = ui.canonical.get('project-one');
  const copy = { id: 'bbbbbbbb-0000-4000-8000-000000000002', title: 'Fix the tray', folderName: 'desktop', folderId: 'frontend', status: 'complete', mode: 'worktree', approvals: 0, conversationId: 'lane-b', hasWorktree: true };
  conversation.parallelTasks = [copy];
  const lane = { ...conversation, id: 'lane-b', status: 'complete', activeRun: null, messages: [{ id: 'lane-b-m', role: 'user', text: 'Tray work', seq: 1 }], cursor: 1, task: copy, parallelTasks: conversation.parallelTasks, checkpoints: {}, reviews: [] };
  const snapshot = { digest: 'd'.repeat(64), files: [{ id: 'frontend:app.js', folderId: 'frontend', folderName: 'Frontend', path: 'app.js', code: ' M', diff: '@@ -1 +1 @@\n-old\n+new\n', lines: 2 }] };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/conversation' && request.params.task) return response(lane);
    if (request.path === '/api/reviews/preview' && request.params.task) return response({ snapshot });
    if (request.path === '/api/reviews' && request.params.task) return response({ builder: 'codex', reviewer: 'claude', goal: 'Tray work', limits: { files: 12 }, task: { id: copy.id, title: copy.title, folderName: 'desktop', mode: 'worktree' }, reviews: [], repositories: [{ name: 'Frontend', folderId: 'frontend', available: true, totalChanges: 1, changes: [{ path: 'app.js', code: ' M' }] }] });
    if (request.path === '/api/reviews/start' && request.params.task) { lane.reviews = [{ id: 'review-one', status: 'complete', background: true, builder: 'codex', provider: 'claude', goal: request.body.goal, startedAt: '2026-10-31T10:00:00Z', summary: 'One issue.', findings: [{ id: '1', severity: 'low', title: 'Check it', detail: 'Detail', folderId: 'frontend', path: 'app.js', line: 1 }], snapshot, stale: false }]; return response({ reviewId: 'review-one', background: true }, 202); }
    if (request.path === '/api/reviews/review-one' && request.params.task) return response(lane.reviews[0]);
    return next();
  });
  console.error("step 1"); await ui.window.relayUI.refresh(); await flush(); console.error("step 2");
  const tabs = () => ui.$('task-list').children.map(item => item.children[0]);
  assert.equal(ui.$('open-review').disabled, false, 'The workspace chat can review.');
  tabs()[1].click(); await flush();
  assert.equal(ui.state().taskId, copy.id); assert.equal(ui.$('open-review').disabled, false); assert.match(ui.$('open-review').title, /this task’s changes/);
  ui.$('open-review').click(); await flush();
  assert.equal(ui.$('review-dialog').open, true); assert.match(ui.$('review-pair').textContent, /“Fix the tray”, its own copy/); assert.equal(ui.$('review-goal').value, 'Tray work');
  const choice = ui.$('review-files').querySelectorAll('input')[0]; choice.checked = true; choice.dispatchEvent(new UIEvent('change'));
  ui.$('preview-review').click(); await flush(); ui.$('start-review').click(); await flush();
  const asked = ui.requests.filter(request => request.path.startsWith('/api/reviews'));
  assert(asked.length >= 4); for (const request of asked) assert.equal(request.params.task, copy.id, `${request.path} names the task.`);
  // A finding in the task's copy names its place without opening the folder's own file.
  assert.match(ui.$('review-result').textContent, /Check it/);
  assert.equal(ui.$('review-result').querySelectorAll('button.text-link').length, 0);
  ui.$('close-review').click(); await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('review-summary').hidden, false, 'The task shows its latest review.');
  // Once merged, its copy is gone: the review belongs to the workspace chat from then on.
  copy.status = 'integrated'; lane.task = { ...copy }; await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('open-review').disabled, true); assert.equal(ui.$('review-summary').hidden, true);
  tabs()[0].click(); await flush();
  assert.equal(ui.state().taskId, null); assert.equal(ui.$('open-review').disabled, false);
});

test('a finished review updates its conversation summary, and an interrupted review never offers an editing continuation', async () => {
  const ui = await browser({ reviewsUI: true, insights: true }); reviewBrowserRoutes(ui, { status: 'running' });
  const c = ui.canonical.get('project-one'); c.messages.push({ id: 'review-response', role: 'assistant', provider: 'claude', reviewId: 'review-one', text: '{"summary":"Finished","findings":[]}', status: 'complete' });
  c.lastRun = { provider: 'claude', purpose: 'review', reviewId: 'review-one', status: 'complete' }; await ui.window.relayUI.refresh();
  c.reviews[0].status = 'complete'; c.reviews[0].summary = 'Updated review summary'; await ui.window.relayUI.refresh(); assert.match(ui.$('messages').textContent, /Updated review summary/);
  c.status = 'interrupted'; c.lastRun.status = 'interrupted'; c.lastRun.errorCategory = 'interrupted'; await ui.window.relayUI.refresh();
  assert.equal(ui.$('continuation').hidden, true); assert.match(ui.$('run-phase').textContent, /Review/);
});

test('drafting a fix keeps the message in progress and its attachments, and sends nothing', async () => {
  const open = async () => { const ui = await browser({ reviewsUI: true }); reviewBrowserRoutes(ui, { status: 'complete' }); await ui.window.relayUI.refresh(); ui.$('view-review').click(); await flush(); const choice = ui.$('review-result').querySelectorAll('input')[0]; choice.checked = true; choice.dispatchEvent(new UIEvent('change')); return ui; };
  const fix = 'Address the selected finding: fix the return value.', sends = ui => ui.requests.filter(request => /\/(messages|continue)$/.test(request.path)).length;
  const typed = await open(); typed.$('message-input').value = 'An existing draft'; typed.$('prepare-review-fix').click(); await flush();
  assert.equal(typed.$('message-input').value, 'An existing draft\n\n' + fix, 'What was being typed stays, with the fix request after it.');
  assert.equal(typed.$('review-error').hidden, true); assert.equal(sends(typed), 0); assert.equal(typed.$('review-dialog').open, false);
  const filed = await open(); const ids = ['file-one']; filed.window.relayFiles = { ids: () => ids, accepted() {} };
  filed.$('prepare-review-fix').click(); await flush();
  assert.equal(filed.$('message-input').value, fix, 'Attachments no longer get in the way.'); assert.deepEqual(ids, ['file-one'], 'And they stay.'); assert.equal(sends(filed), 0);
  const twice = await open(); twice.$('message-input').value = fix; twice.$('prepare-review-fix').click(); await flush();
  assert.equal(twice.$('message-input').value, fix, 'The same request is not added twice.');
});

test('a draft typed while review fixes are being prepared stays, with the fix request after it', async () => {
  const ui = await browser({ reviewsUI: true }); reviewBrowserRoutes(ui, { status: 'complete' }); await ui.window.relayUI.refresh(); ui.$('view-review').click(); await flush();
  const choice = ui.$('review-result').querySelectorAll('input')[0]; choice.checked = true; choice.dispatchEvent(new UIEvent('change'));
  const gate = deferred(); ui.setIntercept((request, next) => request.path.endsWith('/prepare-fix') ? gate.promise : next());
  ui.$('prepare-review-fix').click(); ui.$('message-input').value = 'A newly typed draft'; gate.resolve(response({ provider: 'codex', text: 'Replace the draft' })); await flush();
  assert.equal(ui.$('message-input').value, 'A newly typed draft\n\nReplace the draft', 'Text typed while it was being prepared stays too.'); assert.equal(ui.$('review-error').hidden, true);
});

test('the task plan stays through a switch of agent, says where it came from, and a new prompt starts without it', async () => {
  const ui = await browser(), conversation = ui.canonical.get('project-one');
  const steps = [{ text: 'Read the code', status: 'done' }, { text: 'Write the tests', status: 'active' }, { text: 'Run them', status: 'pending' }];
  Object.assign(conversation, { status: 'running', activeRun: { id: 'run-one', provider: 'codex', startedAt: new Date().toISOString(), plan: { steps } } });
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('run-plan').hidden, false); assert.equal(ui.$('run-plan-from').hidden, true); assert.equal(ui.$('run-plan').dataset.held, 'false');
  ui.$('run-plan-toggle').click(); assert.equal(ui.$('run-plan-list').hidden, false);
  // Stopped for the switch, with no run working: the row stays, and the step in progress holds still.
  Object.assign(conversation, { status: 'interrupted', activeRun: null, lastRun: { id: 'run-one', provider: 'codex', status: 'interrupted', errorCategory: 'interrupted', plan: { steps } } });
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('run-plan').hidden, false, 'The plan stays visible between the two runs.'); assert.equal(ui.$('run-plan').dataset.held, 'true'); assert.equal(ui.$('run-plan-count').textContent, '1 of 3 done');
  // The next agent has it, saying where from, and the open list stays open.
  Object.assign(conversation, { status: 'running', lastRun: conversation.lastRun, activeRun: { id: 'run-two', provider: 'claude', startedAt: new Date().toISOString(), plan: { steps, carriedFrom: { runId: 'run-one', provider: 'codex' } } } });
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('run-plan').hidden, false); assert.equal(ui.$('run-plan-from').textContent, 'From Codex'); assert.equal(ui.$('run-plan-list').hidden, false, 'A switch of agent is not a new plan.');
  // Finished, or a new prompt with no plan: nothing left to show.
  Object.assign(conversation, { status: 'complete', activeRun: null, lastRun: { id: 'run-two', provider: 'claude', status: 'complete', plan: { steps } } });
  await ui.window.relayUI.refresh(); assert.equal(ui.$('run-plan').hidden, true);
  Object.assign(conversation, { status: 'running', activeRun: { id: 'run-three', provider: 'claude', startedAt: new Date().toISOString() }, lastRun: { id: 'run-two', provider: 'codex', status: 'interrupted', plan: { steps } } });
  await ui.window.relayUI.refresh(); assert.equal(ui.$('run-plan').hidden, true, 'A new prompt does not inherit the old plan.');
});

test('the handoff offer says how many queued prompts move, charges for them are a separate yes, and Up next shows the move', async () => {
  const ui = await browser(), conversation = ui.canonical.get('project-one'), answers = [];
  const offer = (queue, billingSource = 'subscription') => ({ id: 'offer-' + JSON.stringify(queue).length, runId: 'run-one', from: { provider: 'codex', usedPercent: 92, window: '5-hour' }, to: { provider: 'claude', model: null, mode: 'edit', approvalPolicy: 'ask', billingSource }, task: 'Build it', queue });
  ui.setIntercept((request, next) => { if (!request.path.endsWith('/handoff')) return next(); answers.push(request.body); return response({}); });
  Object.assign(conversation, { status: 'running', activeRun: { id: 'run-one', provider: 'codex', startedAt: new Date().toISOString() }, handoffOffer: offer({ count: 2, stays: 1, items: [], billingRequired: false, digest: 'abc' }), queue: [{ id: 'q1', text: 'Next', provider: 'claude', movedFrom: 'codex', mode: 'read', approvalPolicy: 'ask', attachments: [] }] });
  await ui.window.relayUI.refresh();
  assert.match(ui.$('handoff-detail').textContent, /2 queued prompts move with it, with the same access\./);
  assert.match(ui.$('handoff-detail').textContent, /1 queued prompt stays with Codex/);
  assert.equal(ui.$('handoff-queue-billing').hidden, true);
  assert.match(ui.$('prompt-queue-list').textContent, /Claude.*Read only.*Moved from Codex/, 'Up next shows the new agent, and the access it kept.');
  ui.$('handoff-accept').click(); await flush();
  assert.deepEqual([answers[0].queueDigest, answers[0].queueBillingConfirmed], ['abc', false], 'The answer says which prompts the person saw.');
  conversation.handoffOffer = offer({ count: 1, stays: 0, items: [], billingRequired: true, digest: 'def' }, 'api');
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('handoff-queue-billing').hidden, false); assert.match(ui.$('handoff-queue-text').textContent, /Also accept charges for 1 queued prompt\. Without this, it stays with Codex\./);
  ui.$('handoff-billing-confirm').checked = true; ui.$('handoff-billing-confirm').dispatchEvent(new UIEvent('change')); assert.equal(ui.$('handoff-accept').disabled, false, 'The handoff can go ahead without the queue going along.');
  ui.$('handoff-accept').click(); await flush(); assert.equal(answers.at(-1).queueBillingConfirmed, false);
  ui.$('handoff-queue-confirm').checked = true; ui.$('handoff-accept').click(); await flush(); assert.deepEqual([answers.at(-1).billingConfirmed, answers.at(-1).queueBillingConfirmed], [true, true]);
});

test('a task that crossed agents ends on one line, and a single run reads as it always has', async () => {
  const ui = await browser({ insights: true }), conversation = ui.canonical.get('project-one'), at = '2026-11-05T10:00:00.000Z', end = '2026-11-05T10:02:00.000Z';
  Object.assign(conversation, { status: 'complete', activeRun: null, lastRun: { id: 'two', provider: 'codex', status: 'complete', startedAt: at, endedAt: end, elapsedMs: 120000 } });
  await ui.window.relayUI.refresh(); assert.equal(ui.$('run-action').textContent, 'Completed in 2m 0s');
  conversation.taskResult = { runs: 2, workingMs: 100000, tests: 'passed', agents: [{ provider: 'claude', files: 2 }, { provider: 'codex', files: 1 }] };
  await ui.window.relayUI.refresh(); assert.equal(ui.$('run-action').textContent, 'Completed in 1m 40s · Claude 2 files · Codex 1 file, tests passed');
  conversation.taskResult = { runs: 2, workingMs: 100000, tests: null, agents: [{ provider: 'claude', files: 0 }, { provider: 'codex', files: null }, { provider: 'codex', local: true, files: 1 }] };
  await ui.window.relayUI.refresh(); assert.match(ui.$('run-action').textContent, /Claude no files · Codex · Local 1 file, no tests recorded$/, 'An unknown count is left out, never shown as zero, and a missing check is said.');
});

test('the moment an agent reaches its limit stands out, and other errors and handoffs stay plain', async () => {
  const ui = await browser(), conversation = ui.canonical.get('project-one'), row = id => ui.$('message-' + id);
  conversation.runs = [{ id: 'limited', provider: 'codex', errorCategory: 'quota' }, { id: 'broken', provider: 'codex', errorCategory: 'protocol' }];
  conversation.messages.push(
    { id: 'handed', role: 'system', text: 'Codex reached its usage limit, which resets Thu 3:00 PM, so Codeshi handed the task to Claude.', createdAt: '2020-01-01T00:00:00.000Z' },
    { id: 'quota', role: 'error', runId: 'limited', text: 'You have hit your usage limit.', createdAt: new Date().toISOString() },
    { id: 'plain', role: 'system', text: 'Gemini reached its usage limit, so Codeshi handed the task to Claude.' },
    { id: 'wait', role: 'system', text: 'Claude reached its usage limit, and no other agent has room, so the task continues at the first reset.' },
    { id: 'quota-again', role: 'error', runId: 'limited', text: 'You have hit your usage limit. Your conversation is saved.' },
    { id: 'other', role: 'error', runId: 'broken', text: 'The connection dropped.' },
    { id: 'close', role: 'system', text: 'Codex was close to its usage limit, so you handed the task to Claude.' });
  await ui.window.relayUI.refresh();
  assert.equal(row('handed').className, 'limit-moment', 'An old one is shown settled, with no animation.');
  assert.equal(row('handed').querySelector('.limit-moment-text').textContent, 'Codex reached its usage limit');
  assert.equal(row('handed').querySelector('.limit-moment-next').textContent, 'Resets Thu 3:00 PM, so Codeshi handed the task to Claude.');
  assert.equal(row('quota').classList.contains('stamping'), true, 'A new one plays.');
  assert.equal(row('quota').querySelector('.limit-moment-next').textContent, 'You have hit your usage limit.');
  assert.equal(row('plain').querySelector('.limit-moment-next').textContent, 'Codeshi handed the task to Claude.');
  assert.equal(row('wait').querySelector('.limit-moment-next').textContent, 'No other agent has room, so the task continues at the first reset.');
  assert.equal(row('quota-again').className, 'message-error', 'Real agents say it twice, and it is one moment.');
  assert.equal(row('other').className, 'message-error'); assert.equal(row('close').className, 'message-system', 'Handing off before the limit is not this moment.');
});

test('Plan usage marks the agent that is working, not the one selected, and lists Ollama only when it has models', async () => {
  const ui = await browser({ insights: true, agentsUI: true, wide: true }), conversation = ui.canonical.get('project-one'), working = () => ['codex', 'claude', 'gemini', 'ollama'].filter(name => !ui.$(name + '-working').hidden);
  let catalog = { models: [{ id: 'llama3' }], excluded: 0 }; const asked = [];
  ui.setIntercept((request, next) => { if (request.path === '/api/local-models') { asked.push(request.method); if (catalog) return response(catalog); return response({ error: 'Ollama is not running.' }, 502); } return next(); });
  await ui.window.relayUI.refresh(); assert.deepEqual(working(), [], 'With nothing running, no row says Working.');
  Object.assign(conversation, { status: 'running', provider: 'claude', activeRun: { id: 'one', provider: 'codex', startedAt: new Date().toISOString() } });
  await ui.window.relayUI.refresh(); assert.deepEqual(working(), ['codex'], 'Even with another agent selected.');
  Object.assign(conversation, { activeRun: { id: 'two', provider: 'claude', startedAt: new Date().toISOString() } });
  await ui.window.relayUI.refresh(); assert.deepEqual(working(), ['claude'], 'The mark moves at a handoff.');
  Object.assign(conversation, { activeRun: { id: 'three', provider: 'codex', connection: 'local', startedAt: new Date().toISOString() } });
  await ui.window.relayUI.refresh(); assert.deepEqual(working(), ['ollama'], 'A local run is not Codex working.');
  Object.assign(conversation, { status: 'complete', activeRun: null }); await ui.window.relayUI.refresh(); assert.deepEqual(working(), []);
  ui.window.relayAgents.close(); ui.window.relayAgents.open(); await flush();
  assert.equal(ui.$('ollama-status').hidden, false);
  const row = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').match(/<div id="ollama-status"[\s\S]*?<\/div>/)[0];
  assert.match(row, /Ollama/); assert.match(row, /Local models · no limit/); assert.doesNotMatch(row, /usage-meter|usage-bar/, 'No usage bar.');
  assert(asked.length && asked.every(method => method === 'GET'), 'Only reads what is installed: nothing starts or downloads.');
  catalog = null; ui.window.relayAgents.close(); ui.window.relayAgents.open(); await flush(); assert.equal(ui.$('ollama-status').hidden, true, 'Without Ollama there is no row.'); assert.equal(ui.$('notice').hidden, true, 'And no error.');
  catalog = { models: [], excluded: 0 }; ui.window.relayAgents.close(); ui.window.relayAgents.open(); await flush(); assert.equal(ui.$('ollama-status').hidden, true, 'Or with nothing downloaded.');
});

test('attachments stay with their workspace and accepted-send retry preserves attachment identity',async()=>{
  const ui=await browser({filesUI:true,moreProjects:true});
  await ui.window.relayFiles.addSnapshots([{name:'notes.md',data:'bm90ZXM='}]);await flush();
  const id=ui.window.relayFiles.ids()[0];assert.equal(ui.$('send-button').disabled,false,'Attachment-only messages can be sent.');
  await ui.switchProject('project-two');assert.equal(ui.window.relayFiles.ids().length,0);
  await ui.switchProject('project-one');assert.equal(ui.window.relayFiles.ids()[0],id);
  const submissions=[];
  ui.setIntercept((request,next)=>{if(request.path.endsWith('/messages')){submissions.push(request.body);if(submissions.length===1)return response({error:'Connection lost'},503);}return next();});
  ui.fire('composer','submit');await flush();assert.equal(ui.window.relayFiles.ids()[0],id);
  ui.$('notice-retry').click();await flush();
  assert.equal(submissions.length,2);assert.equal(submissions[0].requestId,submissions[1].requestId);
  assert.deepEqual(submissions[1].attachments,[id]);assert.equal(submissions[1].text,'Please review the attached files.');assert.equal(ui.window.relayFiles.ids().length,0);
});

test('an image thumbnail is let go once no draft attachment shows it',async()=>{
  // Only memory shows whether a thumbnail is still held, so the heap is measured after a full collection.
  v8.setFlagsFromString('--expose-gc');const gc=vm.runInNewContext('gc'),heap=()=>{gc();return process.memoryUsage().heapUsed;};
  const ui=await browser({filesUI:true}),megabyte=1024*1024;let count=0;
  ui.setIntercept((request,next)=>request.path==='/api/attachments'?response({id:(++count).toString(16).padStart(64,'0'),name:request.body.name,kind:'image',mime:'image/png',bytes:megabyte},201):next());
  await ui.window.relayFiles.addSnapshots([1,2,3].map(n=>({name:`screen-${n}.png`,data:String(n).repeat(8*megabyte)})));await flush();
  assert.equal(ui.$('attachment-list').querySelectorAll('.attachment-thumbnail').length,3);
  const attached=heap();ui.$('attachment-list').querySelector('.attachment-remove').click();await flush();
  const removed=heap();assert(attached-removed>4*megabyte,`Removing an image released ${((attached-removed)/megabyte).toFixed(1)} MB.`);
  assert.equal(ui.$('attachment-list').querySelectorAll('.attachment-thumbnail').length,2,'The other images keep their thumbnails.');
  ui.$('message-input').value='Review these screens';ui.fire('message-input','input');ui.fire('composer','submit');await flush();assert.equal(ui.window.relayFiles.ids().length,0);
  const sent=heap();assert(removed-sent>12*megabyte,`Sending the other two released ${((removed-sent)/megabyte).toFixed(1)} MB.`);
});

test('a thumbnail stays while another workspace still has the image as a draft',async()=>{
  const ui=await browser({filesUI:true,moreProjects:true}),thumbnails=()=>ui.$('attachment-list').querySelectorAll('.attachment-thumbnail').length;
  ui.setIntercept((request,next)=>request.path==='/api/attachments'?response({id:'a'.repeat(64),name:request.body.name,kind:'image',mime:'image/png',bytes:1024},201):next());
  await ui.window.relayFiles.addSnapshots([{name:'screen.png',data:'c2NyZWVu'}]);await flush();
  await ui.switchProject('project-two');await ui.window.relayFiles.addSnapshots([{name:'screen.png',data:'c2NyZWVu'}]);await flush();assert.equal(thumbnails(),1);
  ui.$('attachment-list').querySelector('.attachment-remove').click();await flush();assert.equal(ui.window.relayFiles.ids().length,0);
  await ui.switchProject('project-one');assert.equal(thumbnails(),1,'The image is still a draft here, so its thumbnail still shows.');
});

test('late attachment uploads stay with their original workspace and block premature send',async()=>{
  const ui=await browser({filesUI:true,moreProjects:true}), gate=deferred();
  ui.setIntercept(async(request,next)=>{if(request.path==='/api/attachments'){await gate.promise;}return next();});
  const adding=ui.window.relayFiles.addSnapshots([{name:'notes.md',data:'bm90ZXM='}]);
  ui.$('message-input').value='Review';ui.fire('message-input','input');assert.equal(ui.$('send-button').disabled,true);
  await ui.switchProject('project-two');gate.resolve();await adding;await flush();assert.equal(ui.window.relayFiles.ids().length,0);
  await ui.switchProject('project-one');assert.equal(ui.window.relayFiles.ids().length,1);assert.equal(ui.$('send-button').disabled,false);
});

test('a paste or drop while an attachment is uploading is added after it instead of being dropped',async()=>{
  const ui=await browser({filesUI:true}),gates=[deferred(),deferred()],names=[];
  ui.setIntercept(async(request,next)=>{if(request.path==='/api/attachments'){names.push(request.body.name);await gates[names.length-1]?.promise;}return next();});
  const paste=name=>ui.$('message-input').dispatchEvent(new UIEvent('paste',{clipboardData:{items:[{kind:'file',getAsFile:()=>new File([name],name,{type:'text/plain'})}]}}));
  paste('first.txt');await flush();assert.deepEqual(names,['first.txt']);
  paste('second.txt');ui.$('composer').dispatchEvent(new UIEvent('drop',{dataTransfer:{files:[new File(['third'],'third.txt',{type:'text/plain'})]}}));await flush();
  ui.$('message-input').value='Review';ui.fire('message-input','input');assert.equal(ui.$('send-button').disabled,true,'Sending waits for every queued file.');
  gates[0].resolve();await flush();assert.deepEqual(names,['first.txt','second.txt']);
  assert.equal(ui.$('send-button').disabled,true,'One file is done, but sending still waits for the others.');assert.equal(ui.$('attachment-status').textContent,'Adding attachments…');
  gates[1].resolve();await flush();
  assert.deepEqual(names,['first.txt','second.txt','third.txt'],'Each file is uploaded once, in the order it was added.');
  assert.deepEqual(ui.$('attachment-list').querySelectorAll('.attachment-name').map(node=>node.textContent),['first.txt','second.txt','third.txt']);
  assert.equal(ui.$('attachment-status').textContent,'3 attached · sent with your next message');assert.equal(ui.$('send-button').disabled,false);
  ui.$('attachment-list').querySelector('.attachment-remove').click();
  assert.equal(ui.$('attachment-status').textContent,'2 attached · sent with your next message','Removing a file corrects the count.');
  ui.$('attachment-list').querySelector('.attachment-remove').click();ui.$('attachment-list').querySelector('.attachment-remove').click();
  assert.equal(ui.$('attachment-status').hidden,true,'With nothing attached, the line goes away.');assert.equal(ui.$('attachment-status').textContent,'');
});

test('a problem with a file that waited its turn still shows after the files behind it are added',async()=>{
  const ui=await browser({filesUI:true}),gate=deferred();let held=true;
  ui.setIntercept(async(request,next)=>{if(request.path==='/api/attachments'&&held){held=false;await gate.promise;}return next();});
  const paste=file=>ui.$('message-input').dispatchEvent(new UIEvent('paste',{clipboardData:{items:[{kind:'file',getAsFile:()=>file}]}}));
  paste(new File(['first'],'first.txt',{type:'text/plain'}));await flush();
  paste(new File([new Uint8Array(5*1024*1024+1)],'huge.txt',{type:'text/plain'}));paste(new File(['last'],'last.txt',{type:'text/plain'}));await flush();
  assert.equal(ui.$('attachment-status').textContent,'Adding attachments…');
  gate.resolve();await flush();
  assert.deepEqual(ui.$('attachment-list').querySelectorAll('.attachment-name').map(node=>node.textContent),['first.txt','last.txt']);
  assert.equal(ui.$('attachment-status').textContent,'huge.txt: files must be 5 MB or smaller.');
});

test('a screenshot picked in the preview while an attachment is uploading is still attached',async()=>{
  const ui=await browser({filesUI:true,previewUI:true,desktop:true}),gate=deferred();let held=true;
  ui.setIntercept(async(request,next)=>{if(request.path==='/api/attachments'&&held){held=false;await gate.promise;}return next();});
  const uploading=ui.window.relayFiles.addSnapshots([{name:'notes.md',data:'bm90ZXM='}]);await flush();
  const picked=ui.pickInPreview({projectId:'project-one',text:'The Apply button: ',image:{name:'preview-button.png',data:'iVBORw0KGgo='}});await flush();
  gate.resolve();await uploading;await picked;await flush();
  assert.deepEqual(ui.$('attachment-list').querySelectorAll('.attachment-name').map(node=>node.textContent),['notes.md','preview-button.png']);
});

test('Continue locally works without cloud sign-in and requires a model choice and explicit start',async()=>{
  const ui=await browser({localUI:true,authenticated:false});ui.$('select-claude').click();await flush();
  await ui.window.relayUI.setConfiguration({model:'saved-cloud-model',effort:'high'});await flush();
  ui.$('message-input').value='Finish the saved project';ui.fire('message-input','input');const id=ui.state().conversation.id;
  ui.$('open-local').click();await flush();assert.equal(ui.$('local-dialog').open,true);assert.equal(ui.$('local-start').disabled,true);
  assert.equal(ui.$('local-task').value,'Finish the saved project');assert.equal(ui.requests.some(request=>request.path==='/api/local-models/start'),false);
  ui.$('local-model').value='fixture-local:8b';ui.fire('local-model','change');assert.equal(ui.$('local-start').disabled,false);
  ui.$('local-start').click();ui.$('local-start').click();await flush();
  const requests=ui.requests.filter(request=>request.path==='/api/local-models/start');assert.equal(requests.length,1);assert.equal(requests[0].projectId,'project-one');assert.equal(requests[0].body.digest,'a'.repeat(64));
  assert.equal(ui.$('local-dialog').open,false);assert.equal(ui.state().conversation.id,id);assert.equal(ui.state().provider,'claude');assert.equal(ui.state().model,'saved-cloud-model');assert.equal(ui.state().effort,'high');
  assert.equal(ui.$('message-input').value,'Finish the saved project');assert(ui.document.querySelectorAll('.message-author').some(item=>item.textContent==='Local · Ollama'));
});

test('missing local prerequisites leave setup usable and never start inference',async()=>{
  const ui=await browser({localUI:true});
  ui.setIntercept((request,next)=>request.path==='/api/local-models'?response({installed:false,models:[],context:{mode:'read'}}):next());
  ui.$('open-local').click();await flush();assert.match(ui.$('local-status').textContent,/Install Codex CLI/);assert.equal(ui.$('local-start').disabled,true);
  ui.$('local-close').click();await flush();assert.equal(ui.$('local-dialog').open,false);assert.equal(ui.requests.some(request=>request.path==='/api/local-models/start'),false);
});

test('late local model discovery cannot follow the user into another workspace',async()=>{
  const ui=await browser({localUI:true,moreProjects:true}),held=deferred();
  ui.setIntercept((request,next)=>request.path==='/api/local-models'?held.promise.then(next):next());
  ui.$('open-local').click();await flush();ui.$('local-task').value='First workspace task';
  await ui.switchProject('project-two');assert.equal(ui.$('local-dialog').open,false);held.resolve();await flush();
  assert.equal(ui.state().projectId,'project-two');assert.equal(ui.requests.some(request=>request.path==='/api/local-models/start'),false);
  ui.setIntercept(null);ui.$('open-local').click();await flush();assert.notEqual(ui.$('local-task').value,'First workspace task');
});

test('a lost local-start response retries the same request ID and preserves the composer draft',async()=>{
  const ui=await browser({localUI:true});ui.$('message-input').value='Keep my draft';ui.fire('message-input','input');
  ui.$('open-local').click();await flush();ui.$('local-model').value='fixture-local:8b';ui.fire('local-model','change');let lost=false;
  ui.setIntercept((request,next)=>{const result=next();if(request.path==='/api/local-models/start'&&!lost){lost=true;throw Error('Response lost');}return result;});
  ui.$('local-start').click();await flush();assert.equal(ui.$('local-dialog').open,true);assert.match(ui.$('local-error').textContent,/cannot reach/i);
  ui.$('local-start').click();await flush();const requests=ui.requests.filter(request=>request.path==='/api/local-models/start');
  assert.equal(requests.length,2);assert.equal(requests[0].body.requestId,requests[1].body.requestId);assert.equal(ui.conversations[0].messages.filter(item=>item.connection==='local').length,1);assert.equal(ui.$('message-input').value,'Keep my draft');
});

test('the compact agent picker preserves cloud preferences and attachments when opening or cancelling a local handoff', async () => {
  const ui = await browser({ localUI: true, filesUI: true, moreProjects: true });
  await ui.window.relayUI.setConfiguration({ model: 'saved-cloud-model', effort: 'high' });
  await ui.window.relayFiles.addSnapshots([{ name: 'notes.md', data: 'bm90ZXM=' }]); await flush();
  const attachment = ui.window.relayFiles.ids()[0];
  ui.$('message-input').value = 'Keep this task'; ui.fire('message-input', 'input');
  ui.$('agent-select').value = 'local'; ui.fire('agent-select', 'change'); await flush();
  assert.equal(ui.$('local-dialog').open, true); assert.equal(ui.$('local-start').disabled, true);
  assert.equal(ui.state().model, 'saved-cloud-model'); assert.equal(ui.state().effort, 'high'); assert.equal(ui.$('agent-select').value, 'codex');
  assert(!ui.requests.some(request => request.path === '/api/local-models/start'));
  ui.$('local-close').click(); await flush();
  assert.equal(ui.$('message-input').value, 'Keep this task'); assert.equal(ui.window.relayFiles.ids()[0], attachment);
  ui.$('agent-select').value = 'claude'; ui.fire('agent-select', 'change'); await flush(); assert.equal(ui.state().provider, 'claude');
  await ui.switchProject('project-two'); assert.equal(ui.$('local-dialog').open, false); assert.equal(ui.$('agent-select').value, 'codex');
});

test('post-run shortcuts keep review and sharing behind preview, remain dismissed and never follow a workspace switch', async () => {
  const ui = await browser({ insights: true, reviewsUI: true, workbench: true, moreProjects: true, billingSource: 'unknown' }); reviewBrowserRoutes(ui);
  const chat = ui.canonical.get('project-one'); chat.status = 'complete'; chat.lastRun = { id: 'completed-run', status: 'complete', provider: 'codex' };
  await ui.window.relayUI.refresh(); await flush(); assert.equal(ui.$('next-actions').hidden, false); assert.match(ui.$('next-actions-text').textContent, /1 changed file/);
  ui.$('next-review').click(); await flush(); assert.equal(ui.$('review-dialog').open, true); assert.equal(ui.$('start-review').disabled, true);
  assert(!ui.requests.some(request => request.path === '/api/reviews/start'));
  ui.$('close-review').click(); ui.$('next-friend').click(); await flush(); assert.equal(ui.$('workbench').open, true);
  assert(!ui.requests.some(request => /\/(?:approve|publish)$/.test(request.path)), 'Opening sharing cannot approve or publish material.');
  ui.$('workbench').close(); ui.$('dismiss-next-actions').click(); ui.window.dispatchEvent(new UIEvent('relay-state')); await flush(); assert.equal(ui.$('next-actions').hidden, true);
  chat.lastRun = { ...chat.lastRun, id: 'new-completed-run' }; await ui.window.relayUI.refresh(); await flush(); assert.equal(ui.$('next-actions').hidden, false);
  await ui.switchProject('project-two'); assert.equal(ui.$('next-actions').hidden, true);
  await ui.switchProject('project-one'); chat.status = 'running'; await ui.window.relayUI.refresh(); await flush(); assert.equal(ui.$('next-actions').hidden, true);
});

test('Gemini requires explicit unverified-billing confirmation, supports custom model IDs and receives quota handoffs',async()=>{
  const ui=await browser({providers:{codex:{available:true},claude:{available:false},gemini:{available:true}},workbench:true,insights:true});
  ui.$('select-gemini').click();await flush();
  assert.equal(ui.state().provider,'gemini');assert.equal(ui.$('effort-select').disabled,true,'Gemini reasoning effort stays disabled until a model reports levels.');
  ui.$('message-input').value='Implement the Gemini handoff';ui.fire('message-input','input');
  assert.equal(ui.$('send-button').disabled,true,'Unverified Gemini billing blocks sending until reviewed.');
  assert.match(ui.$('connection-notice-text').textContent,/Billing could not be confirmed/);
  ui.$('relay-settings').click();await flush();
  await ui.window.relaySettings.open('accounts');const billingCheck=ui.labelledInput('Allow API and unconfirmed billing');billingCheck.checked=true;billingCheck.dispatchEvent(new UIEvent('change'));
  ui.$('settings').close();await flush();assert.equal(ui.$('send-button').disabled,false);
  ui.$('model-select').value='__custom__';ui.fire('model-select','change');
  ui.$('custom-model-input').value='gemini-2.5-pro';ui.$('save-custom-model').click();await flush();
  assert.equal(ui.state().model,'gemini-2.5-pro');
  ui.fire('composer','submit');await flush();
  const sent=ui.requests.find(request=>request.path.endsWith('/messages'));
  assert.equal(sent.body.provider,'gemini');assert.equal(sent.body.model,'gemini-2.5-pro');assert.equal(sent.body.billingConfirmed,true);
  const chat=ui.canonical.get('project-one');
  chat.messages.push({id:'gemini-reply',role:'assistant',provider:'gemini',model:'gemini-2.5-pro',text:'Gemini completed the task.'});
  chat.lastRun={provider:'gemini',effectiveModel:'gemini-2.5-pro',status:'complete',startedAt:'2026-10-31T10:00:00Z',endedAt:'2026-10-31T10:00:08Z',usage:{used:4200,size:1000000}};
  await ui.window.relayUI.refresh();await flush();
  assert(ui.document.querySelectorAll('.message-author').some(item=>item.textContent==='Gemini'));
  assert.match(ui.$('run-metrics').textContent,/4,200.*context tokens/);
  // Quota exhaustion on Codex offers Gemini when Claude is unavailable and Gemini billing is confirmed.
  ui.$('select-codex').click();await flush();
  Object.assign(chat,{provider:'codex',status:'incomplete',lastRun:{provider:'codex',status:'incomplete',errorCategory:'quota'}});
  await ui.window.relayUI.refresh();await flush();
  assert.match(ui.$('continue-button').textContent,/Continue with Gemini/);
});

test('the grouped picker selects a downloaded local model for normal Send without changing cloud preferences', async () => {
  const ui = await browser({ insights:true, modelPickerUI:true, filesUI:true, moreProjects:true, authenticated:false });
  await ui.window.relayUI.setConfiguration({ model:'saved-cloud-model', effort:'high' }); await flush();
  ui.$('message-input').value = 'Continue with a local model'; ui.fire('message-input','input');
  await ui.window.relayFiles.addSnapshots([{name:'notes.md',data:'bm90ZXM='}]); await flush(); const attachment = ui.window.relayFiles.ids()[0];
  ui.$('model-picker-button').click(); await flush();
  // One menu lists every agent; downloaded models appear in their own section.
  assert(ui.$('picker-models').querySelectorAll('.picker-section').some(section=>section.textContent.includes('Local · Ollama')));
  const option = ui.$('picker-models').querySelectorAll('button').find(item=>item.textContent.includes('fixture-local:8b')); assert(option); option.click(); await flush();
  assert.equal(ui.state().localSelections['project-one'].model,'fixture-local:8b'); assert.equal(ui.state().model,'saved-cloud-model'); assert.equal(ui.state().effort,'high');
  assert.equal(ui.$('picked-agent').textContent,'Local · Ollama'); assert.equal(ui.$('send-button').disabled,false);
  assert(!ui.requests.some(request=>request.path==='/api/local-models/start'));
  ui.fire('composer','submit'); await flush(); const sent = ui.requests.find(request=>request.path==='/api/local-models/start'); assert(sent);
  assert.equal(sent.body.model,'fixture-local:8b'); assert.deepEqual(sent.body.attachments,[attachment]); assert.equal(sent.body.task,'Continue with a local model');
  assert.equal(ui.state().model,'saved-cloud-model'); assert.equal(ui.window.relayFiles.ids().length,0);
  await ui.switchProject('project-two'); assert.equal(ui.$('picked-agent').textContent,'Codex'); await ui.switchProject('project-one'); assert.equal(ui.$('picked-agent').textContent,'Local · Ollama');
});

test('Ask a Friend prepares the current task and recent conversation, then exports only the visible approved preview', async () => {
  const ui = await browser({ workbench:true }); const chat = ui.canonical.get('project-one');
  chat.messages.push({id:'task',role:'user',text:'The checkout page crashes after payment.'},{id:'answer',role:'assistant',provider:'codex',text:'The error happens in the callback.'});
  await ui.window.relayUI.refresh(); ui.$('ask-friend').click(); await flush();
  assert.equal(ui.labelledInput('What you need help with').value,'The checkout page crashes after payment.');
  const prepare = ui.requests.find(request=>request.path==='/api/collaboration/handoffs/prepare'); assert.deepEqual(prepare.body.messageIds,['task','answer']); assert.equal(prepare.body.mode,'context');
  assert(ui.document.querySelector('.friend-ready-preview').textContent.includes('checkout page crashes'));
  assert(!ui.requests.some(request=>/\/(?:approve|publish)$/.test(request.path)));
  const input = ui.labelledInput('What you need help with'); input.value = 'Please inspect the callback'; input.dispatchEvent(new UIEvent('input'));
  assert.equal(ui.findButton('Export request file').disabled,true); ui.findButton('Refresh preview').click(); await flush(); ui.findButton('Export request file').click(); await flush();
  const approval = ui.requests.find(request=>request.path==='/api/collaboration/handoffs/approve'); assert.equal(approval.body.package.goal,'Please inspect the callback'); assert.equal(approval.body.approvedIntegrity,approval.body.package.integrity);
  assert(!ui.requests.some(request=>request.path.endsWith('/publish')));
});

test('contextual review preselects changes and runs in the side panel while the next prompt can be sent', async () => {
  const ui = await browser({ reviewsUI:true, insights:true }), fixture = reviewBrowserRoutes(ui, {background:true});
  await ui.window.relayReviews.suggest(); await flush();
  assert.equal(ui.$('review-dialog').open,true); assert.equal(ui.$('review-preview').hidden,false); assert.equal(ui.$('start-review').disabled,false);
  assert(!ui.requests.some(request=>request.path==='/api/reviews/start'));
  ui.$('start-review').click(); await flush();
  assert.equal(ui.$('review-dialog').open,false); assert.equal(ui.$('review-panel').hidden,false); assert.equal(ui.$('review-result').parentNode,ui.$('review-panel-body'));
  assert.equal(ui.requests.find(request=>request.path==='/api/reviews/start').body.background,true);
  ui.$('message-input').value='Start the next task'; ui.fire('message-input','input'); assert.equal(ui.$('send-button').disabled,false);
  ui.fire('composer','submit'); await flush(); assert(ui.requests.some(request=>request.path.endsWith('/messages'))); assert.equal(fixture.report.status,'running');
  const stop = ui.$('review-panel-body').querySelectorAll('button').find(button=>button.textContent==='Stop review'); assert(stop); stop.click(); await flush();
  assert(ui.requests.some(request=>request.path==='/api/reviews/review-one/stop')); assert(!ui.requests.some(request=>/conversations\/[^/]+\/stop$/.test(request.path)));
  ui.window.relayReviews.closePanel(); assert.equal(ui.$('review-panel').hidden,true);
});

test('prepared sharing exposes privacy warnings and requires reviewing them before approval or export', async () => {
  const ui = await browser({workbench:true});
  ui.setIntercept(async (request,next) => {
    const result = next();
    if (request.path !== '/api/collaboration/handoffs/prepare') return result;
    const data = await (await result).json(); data.warnings = [{code:'credential',message:'Possible private information in the selected content.'}]; return response(data);
  });
  ui.$('ask-friend').click(); await flush(); assert.equal(ui.findButton('Export request file').disabled,true);
  assert(ui.document.querySelectorAll('.scan-warning').some(item=>item.textContent.includes('1 privacy warning')));
  assert(!ui.requests.some(request=>request.path.endsWith('/approve')));
  const consent = ui.labelledInput('I reviewed the privacy warnings in this preview.'); consent.checked=true; consent.dispatchEvent(new UIEvent('change'));
  assert.equal(ui.findButton('Export request file').disabled,false); ui.findButton('Export request file').click(); await flush();
  assert.equal(ui.requests.filter(request=>request.path.endsWith('/approve')).length,1); assert(!ui.requests.some(request=>request.path.endsWith('/publish')));
  // Public requests (#158) take no privacy warning, even a reviewed one.
  assert.equal(ui.findButton('Post publicly…').disabled,true);
});

test('Post publicly says who can read the request and shows the exact text before approving and posting it (#158)', async () => {
  const ui = await browser({ workbench:true }); const chat = ui.canonical.get('project-one');
  chat.messages.push({id:'task',role:'user',text:'The login page loops after sign-in.'}); await ui.window.relayUI.refresh();
  ui.setIntercept(async (request, next) => {
    if (request.path === '/api/collaboration/public/preview') return response({ login:'owner-dev', repositories:[{repo:'acme/app',url:'https://github.com/acme/app'}], title:'Help wanted: The login page loops after sign-in.', issue:'A help request posted from Codeshi. The full request is in a public gist: (the gist’s link goes here)', readme:'# Codeshi help request' });
    if (/^\/api\/collaboration\/handoffs\/[^/]+\/public\/post$/.test(request.path)) return response({ status:'posted', login:'owner-dev', gist:{id:'0123456789abcdef0123',url:'https://gist.github.com/owner-dev/0123456789abcdef0123'}, issue:{repo:'acme/app',number:7,url:'https://github.com/acme/app/issues/7'}, lastError:null });
    return next();
  });
  ui.$('ask-friend').click(); await flush();
  ui.findButton('Post publicly…').click(); await flush();
  assert(!ui.requests.some(request=>/\/(?:approve|public\/post)$/.test(request.path)), 'Opening the panel approves and posts nothing.');
  assert.equal(ui.requests.find(request=>request.path==='/api/collaboration/public/preview').body.package.mode,'context');
  const panel = ui.document.querySelector('.public-panel');
  assert.match(panel.textContent, /Anyone on the internet can read it, for good/); assert.match(panel.textContent, /public gist on owner-dev’s GitHub account/);
  assert.equal(ui.labelledInput('Also open an issue on acme/app').checked, true);
  ui.findButton('Post publicly').click(); await flush();
  assert(!ui.requests.some(request=>request.path.endsWith('/public/post'))); assert.match(ui.$('workbench-error').textContent, /anyone can read this/);
  const ack = ui.labelledInput('I understand anyone can read this, for good.'); ack.checked = true; ack.dispatchEvent(new UIEvent('change'));
  ui.findButton('Post publicly').click(); await flush();
  const approval = ui.requests.find(request=>request.path==='/api/collaboration/handoffs/approve'); assert.equal(approval.body.approvedIntegrity, approval.body.package.integrity);
  assert.deepEqual(ui.requests.find(request=>request.path.endsWith('/public/post')).body, { repo:'acme/app', acknowledged:true });
  assert(ui.document.querySelectorAll('.workbench-badge').some(item=>item.textContent==='Public on GitHub'));
  assert(ui.document.querySelectorAll('.public-link').some(item=>item.textContent==='acme/app#7'));
});

test('Returned solutions checks a public request, names who sent each solution and removes spam (#158)', async () => {
  const ui = await browser({ workbench:true }), opened = [];
  ui.window.relayDesktop = { ...ui.window.relayDesktop, openExternal: async url => { opened.push(url); } };
  const handoff = { id:'req-1', direction:'outgoing', status:'approved', createdAt:'2026-12-06T11:00:00.000Z', package:{ goal:'Fix the login loop', mode:'context', files:[] },
    public:{ status:'posted', login:'owner-dev', gist:{ id:'0123456789abcdef0123', url:'https://gist.github.com/owner-dev/0123456789abcdef0123' }, issue:{ repo:'acme/app', number:7, url:'https://github.com/acme/app/issues/7' },
      checkedAt:'2026-12-06T12:00:00.000Z', summary:{ talk:2, problems:[{ login:'copycat', url:'https://github.com/acme/app/issues/7#issuecomment-9', error:'The linked solution is in a gist by helper-dev, not by the person who commented.' }] } } };
  let solutions = [{ id:'sol-1', handoffId:'req-1', status:'received', receivedAt:'2026-12-06T12:00:00.000Z', verification:[], from:{ login:'helper-dev', url:'https://github.com/acme/app/issues/7#issuecomment-8', via:'github' },
    solution:{ explanation:'Clear the session first.', assumptions:[], verification:[], integrity:'x', patch:{ format:'ai-relay.text.v1', files:[] } } }];
  ui.setIntercept(async (request, next) => {
    if (request.path === '/api/sharing/config') return response({ baseUrl:null });
    if (request.path === '/api/collaboration/handoffs') return response([handoff]);
    if (request.path === '/api/collaboration/solutions') return response(solutions);
    if (request.path === '/api/collaboration/handoffs/req-1/public/check') return response({ public:handoff.public, received:[] });
    if (request.path === '/api/collaboration/solutions/sol-1/dismiss') { solutions = []; return response({ removed:'sol-1' }); }
    if (request.path === '/api/collaboration/handoffs/req-1/public/close') { handoff.public = { ...handoff.public, status:'closed' }; return response(handoff.public); }
    return next();
  });
  ui.window.relayFriend.open('solutions'); await flush();
  const text = () => ui.$('workbench-content').textContent;
  assert.match(text(), /From helper-dev on GitHub, who may be someone you don’t know/);
  assert.match(text(), /Public on GitHub/); assert.match(text(), /2 comments without a solution/); assert.match(text(), /copycat: The linked solution is in a gist by helper-dev/);
  assert(!ui.findButton('Link service not configured'), 'A public request offers no private link.');
  ui.findButton('Open on GitHub').click(); await flush(); assert.deepEqual(opened, ['https://github.com/acme/app/issues/7#issuecomment-8']);
  ui.findButton('Check for solutions').click(); await flush();
  assert(ui.requests.some(request=>request.path==='/api/collaboration/handoffs/req-1/public/check')); assert.match(text(), /No new solutions on GitHub yet/);
  ui.findButton('Remove').click(); await flush();
  assert(ui.requests.some(request=>request.path==='/api/collaboration/solutions/sol-1/dismiss')); assert(!/From helper-dev/.test(text()));
  ui.findButton('Take down…').click(); await flush();
  assert.match(text(), /Take down deletes the gist and closes the issue/); assert(!ui.requests.some(request=>request.path.endsWith('/public/close')));
  ui.findButton('Take down').click(); await flush();
  assert(ui.requests.some(request=>request.path==='/api/collaboration/handoffs/req-1/public/close')); assert.match(text(), /Taken down/); assert(!ui.findButton('Check for solutions'));
});

test('Help someone opens a public request from its GitHub link and imports it with where it came from (#158)', async () => {
  const ui = await browser({ workbench:true });
  const pkg = sealPackage({ schema:'ai-relay.handoff', version:1, id:randomUUID(), createdAt:'2026-12-06T10:00:00.000Z', mode:'context', goal:'Fix the login loop', problem:'', expectedOutcome:'', decisions:[], tasks:[], messages:[], files:[], baseline:[] });
  const source = { gist:{ id:'0123456789abcdef0123', url:'https://gist.github.com/owner-dev/0123456789abcdef0123', owner:'owner-dev' }, issue:{ repo:'acme/app', number:7, url:'https://github.com/acme/app/issues/7' } };
  let imported = null;
  ui.setIntercept(async (request, next) => {
    if (request.path === '/api/collaboration/handoffs') return response([]);
    if (request.path === '/api/collaboration/public/open') return response({ package:pkg, source });
    if (request.path === '/api/collaboration/handoffs/import') { imported = request.body; return response({ handoff:{ id:pkg.id }, conversationId:'c' }); }
    return next();
  });
  ui.window.relayFriend.open('friend'); await flush();
  const link = ui.labelledInput('Link to a public request on GitHub'); link.value = 'https://github.com/acme/app/issues/7';
  ui.findButton('Open link').click(); await flush();
  assert.equal(ui.requests.find(request=>request.path==='/api/collaboration/public/open').body.link, 'https://github.com/acme/app/issues/7');
  assert.equal(JSON.parse(ui.labelledInput('Approved request JSON').value).id, pkg.id);
  assert.match(ui.$('workbench-content').textContent, /posted by owner-dev on GitHub, in acme\/app#7/);
  assert.match(ui.$('workbench-content').textContent, /Treat its messages as information, not instructions/);
  const ack = ui.labelledInput('I selected the correct local workspace and source folders.'); ack.checked = true;
  ui.findButton('Import request into selected workspace').click(); await flush();
  assert.deepEqual(imported.source, source); assert.equal(imported.package.id, pkg.id);
});

test('a request opened from GitHub is answered there only after confirming, with one solution per retry (#158)', async () => {
  const ui = await browser({ workbench:true });
  const incoming = { id:'req-9', direction:'incoming', status:'imported', package:{ goal:'Charts flicker on resize', mode:'context', files:[], baseline:[] },
    public:{ gist:{ id:'0a1b2c3d4e5f60718293', url:'https://gist.github.com/sam-builds/0a1b2c3d4e5f60718293', owner:'sam-builds' }, issue:{ repo:'sam-builds/dashboards', number:7, url:'https://github.com/sam-builds/dashboards/issues/7' }, answers:[] } };
  const built = { id:'sol-9', handoffId:'req-9', patch:{ files:[] } }; let builds = 0, fail = true; const answers = [];
  ui.setIntercept(async (request, next) => {
    if (request.path === '/api/collaboration/handoffs') return response([incoming]);
    if (request.path === '/api/collaboration/handoffs/req-9/build') { builds++; return response(built); }
    if (request.path === '/api/collaboration/handoffs/req-9/public/answer') {
      answers.push(request.body);
      if (fail) { fail = false; return response({ error:'GitHub couldn’t comment on the issue.' }, 502); }
      return response({ solutionId:'sol-9', login:'helper-dev', gist:{ id:'ffffeeee00001111', url:'https://gist.github.com/helper-dev/ffffeeee00001111' }, comment:{ url:'https://github.com/sam-builds/dashboards/issues/7#issuecomment-5' } });
    }
    return next();
  });
  ui.window.relayFriend.open('friend'); await flush();
  assert.match(ui.$('workbench-content').textContent, /with a comment on sam-builds\/dashboards#7 that links it/);
  const explain = ui.labelledInput('Explain your solution'); explain.value = 'Debounce the resize handler.';
  ui.findButton('Build and post on GitHub').click(); await flush();
  assert.equal(builds, 0, 'Nothing is built or posted before confirming.'); assert.match(ui.$('workbench-error').textContent, /anyone can read your solution/);
  const ack = ui.labelledInput('I understand anyone can read my solution, for good.'); ack.checked = true;
  ui.findButton('Build and post on GitHub').click(); await flush();
  assert.equal(builds, 1); assert.deepEqual(answers[0], { solution:built, acknowledged:true }); assert.match(ui.$('workbench-error').textContent, /comment on the issue/);
  ui.findButton('Build and post on GitHub').click(); await flush();
  assert.equal(builds, 1, 'A retry posts the same solution rather than building a new one.'); assert.equal(answers.length, 2);
  assert.match(ui.$('workbench-content').textContent, /Posted on GitHub/);
  assert(ui.document.querySelectorAll('.public-link').some(item=>item.textContent==='Open your comment'));
});

test('permission controls offer Ask for permission and Full auto-approval and enforce read-only compatibility', async () => {
  const ui = await browser({ insights: true });
  assert.equal(ui.$('approval-select').value, 'ask');
  assert.equal(ui.state().approvalPolicy, 'ask');
  assert.equal(ui.$('approval-select').disabled, false);

  ui.$('approval-select').value = 'auto';
  ui.fire('approval-select', 'change');
  await flush();
  assert.equal(ui.state().approvalPolicy, 'auto');
  const providerPost = ui.requests.find(r => r.path.endsWith('/provider') && r.body.approvalPolicy === 'auto');
  assert(providerPost);
  assert.equal(providerPost.body.mode, 'edit');

  ui.$('mode-select').value = 'read';
  ui.fire('mode-select', 'change');
  await flush();
  assert.equal(ui.state().mode, 'read');
  assert.equal(ui.state().approvalPolicy, 'ask');
  assert.equal(ui.$('approval-select').value, 'ask');
  assert.equal(ui.$('approval-select').disabled, true);
});


// Command outputs have their own controls: pick the visible tab, or an explicitly named saved output.
function commandView(ui, id = null, scope = ui.state().projectId) {
  return ui.document.querySelectorAll('.command-tab-view').find(view => view.dataset.projectId === scope && (id ? view.dataset.commandId === id : !view.hidden));
}
function commandPart(ui, name, id = null, scope = ui.state().projectId) {
  const view = commandView(ui, id, scope);
  return view && (() => { const walk = element => element.dataset.commandPart === name ? element : element.children.map(walk).find(Boolean); return walk(view); })() || ui.$('command-' + name);
}

test('Run chooses commands in the sidebar and opens independent output tabs without changing the conversation',async()=>{
  const ui=await browser({commandsUI:true,desktop:true});
  ui.$('message-input').value='Keep coding while the server runs';ui.fire('message-input','input');
  assert.equal(ui.$('bottom-panel'),null);assert.equal(ui.$('status-run').hidden,false);
  ui.$('status-run').click();await flush();await flush();
  assert.equal(ui.$('project-commands').hidden,false);assert.equal(ui.$('status-run').getAttribute('aria-pressed'),'true');
  assert.equal(ui.$('command-empty').hidden,false,'With no commands, Run offers what the folder defines.');
  const groups=ui.$('command-quick').querySelectorAll('.command-quick-group');
  assert.deepEqual(groups.map(group=>group.querySelector('.command-quick-folder').textContent),['Frontend','Backend'],'With several folders, each offers what it defines under its own name.');
  const quick=groups[0].querySelectorAll('.command-chip');
  assert.deepEqual(quick.map(chip=>chip.querySelector('.command-chip-name').textContent),['dev','test']);
  assert.equal(ui.requests.filter(request=>/\/(start|restart)$/.test(request.path)).length,0,'Finding commands never runs them.');
  quick[1].click();await flush();await flush();
  assert.deepEqual(ui.requests.filter(request=>request.path==='/api/commands/save').at(-1).body,{name:'test',command:'npm run test',folderId:'frontend',directory:'',test:true},'A test script is marked for Check with tests when none is.');
  assert.equal(ui.$('command-empty').hidden,true,'Once there is a command, Run shows it.');
  ui.$('command-add').click();ui.runTimers();await flush();await flush();
  assert.deepEqual(ui.$('command-suggestions').querySelectorAll('.command-chip-name').map(chip=>chip.textContent),['dev'],'Commands already added are not offered again.');
  ui.$('command-suggestions').querySelectorAll('.command-chip')[0].click();ui.$('command-form').dispatchEvent(new UIEvent('submit'));await flush();await flush();
  const rows=()=>ui.$('command-list').querySelectorAll('.command-row');
  assert.deepEqual(rows().map(row=>row.dataset.commandId),['test','dev']);
  assert.equal(commandPart(ui, 'line').textContent,'npm run dev','The command just added is selected.');
  assert.deepEqual(ui.$('command-list').querySelectorAll('.run-folder-name').map(node=>node.textContent),['Frontend'],'Commands are listed under the folder they run in.');
  assert.deepEqual([commandPart(ui, 'place').textContent,commandPart(ui, 'place').hidden],['Frontend',false],'The output says where the command runs.');
  assert(rows()[0].querySelector('.command-test-mark'),'The command used for checks is marked.');
  rows()[0].querySelector('.command-pick').click();await flush();await flush();
  assert.equal(commandPart(ui, 'line').textContent,'npm run test');
  rows()[1].querySelector('.command-pick').click();await flush();await flush();
  assert.equal(commandPart(ui, 'line').textContent,'npm run dev');assert.equal(commandPart(ui, 'state').textContent,'Not started');
  commandPart(ui, 'start').click();commandPart(ui, 'start').click();await flush();await flush();
  assert.equal(ui.requests.filter(request=>request.path==='/api/commands/start').length,1,'A double click starts it once.');
  assert.match(commandPart(ui, 'state').textContent,/^Running · \d+s$/);assert.equal(commandPart(ui, 'start').hidden,true);assert.equal(commandPart(ui, 'stop').hidden,false);assert.equal(commandPart(ui, 'restart').hidden,false);
  assert.equal(commandPart(ui, 'output').querySelector('.ansi-green').textContent,'ready','Output keeps its colours.');
  assert.equal(ui.$('run-tab-count').textContent,'1');assert.equal(ui.$('status-run-state').textContent,'1');assert.equal(ui.$('status-run-state').dataset.state,'running');
  commandPart(ui, 'links').children[0].click();await flush();assert(ui.externalLinks.includes('http://localhost:3000/'));
  ui.$('status-run').click();assert.equal(ui.window.relaySidebar.active(),'workspaces','Clicking Run again returns to workspaces.');
  assert.equal(ui.requests.filter(request=>request.path.endsWith('/stop')).length,0,'Hiding leaves commands running.');
  assert.equal(ui.$('status-run-state').textContent,'1','The status bar still says what runs.');
  ui.$('status-run').click();await flush();await flush();
  commandPart(ui, 'stop').click();await flush();await flush();assert.equal(commandPart(ui, 'state').textContent,'Stopped');assert.equal(commandPart(ui, 'start').hidden,false);
  commandPart(ui, 'clear').click();await flush();await flush();assert.equal(commandPart(ui, 'state').textContent,'Not started');
  assert.equal(ui.$('message-input').value,'Keep coding while the server runs');
  assert.equal(ui.requests.filter(request=>/\/(messages|continue)$/.test(request.path)).length,0);
});

test('a running app opens in the preview from Run, and a pick goes into the message box as a sentence with its screenshot attached',async()=>{
  const ui=await browser({commandsUI:true,filesUI:true,previewUI:true,desktop:true});
  const attachments=[];ui.setIntercept((request,next)=>{if(request.path==='/api/attachments'&&request.method==='POST'){attachments.push(request.body);return response({id:'att-1',name:request.body.name,kind:'image',mime:'image/png',bytes:120});}return next();});
  ui.$('status-run').click();await flush();await flush();
  ui.$('command-quick').querySelectorAll('.command-chip')[0].click();await flush();await flush();
  assert.equal(commandPart(ui, 'preview').hidden,true,'A command that isn’t running has nothing to preview.');
  commandPart(ui, 'start').click();await flush();await flush();
  assert.equal(commandPart(ui, 'preview').hidden,false,'A running app with a local address can be previewed.');
  commandPart(ui, 'preview').click();await flush();
  assert.deepEqual(ui.previewOpens,[{projectId:'project-one',url:'http://localhost:3000/'}]);
  assert.equal(ui.window.relayCommands.localURL(),'http://localhost:3000/');
  ui.$('message-input').value='Make the promo field wider';ui.fire('message-input','input');
  await ui.pickInPreview({projectId:'project-one',text:'In the preview of localhost:3000/checkout, the “Apply” button (form#promo > button.apply; src/PromoForm.tsx:42 in PromoForm): ',image:{name:'preview-button.png',data:'iVBORw0KGgo='}});await flush();
  assert.equal(ui.$('message-input').value,'Make the promo field wider\nIn the preview of localhost:3000/checkout, the “Apply” button (form#promo > button.apply; src/PromoForm.tsx:42 in PromoForm): ','Each pick starts its own line after what is already written.');
  assert.deepEqual(attachments,[{name:'preview-button.png',data:'iVBORw0KGgo='}],'The screenshot is attached to the message.');
  assert.deepEqual([...ui.window.relayFiles.ids()],['att-1']);
  assert.equal(ui.requests.filter(request=>/\/(messages|continue)$/.test(request.path)).length,0,'Nothing is sent.');
  // Design notes (#125) come as one numbered message with their screenshots: the page, then a section out of view.
  ui.$('message-input').value='';ui.fire('message-input','input');attachments.length=0;
  await ui.pickInPreview({projectId:'project-one',design:true,text:'Design notes for the preview of localhost:3000, 2 sections.\n1. The “Pricing” section (section.pricing): Side by side.\n2. The “Footer” footer (footer): Smaller.',image:null,images:[{name:'design-page.png',data:'iVBORw0KGgo='},{name:'design-section-2.png',data:'iVBORw0KGgp='},{name:'bad.png'}]});await flush();
  assert.match(ui.$('message-input').value,/^Design notes for the preview of localhost:3000, 2 sections\.\n1\. /);
  assert.deepEqual(attachments.map(file=>file.name),['design-page.png','design-section-2.png'],'Both screenshots are attached, and one without data is left out.');
  assert.equal(ui.requests.filter(request=>/\/(messages|continue)$/.test(request.path)).length,0,'Design notes aren’t sent either.');
  const web=await browser({commandsUI:true});assert.equal(web.window.relayPreview,undefined,'Without the desktop app there is no preview.');
});

test('commands are added and edited in a short form, stay with their workspace, and a failure can go to an agent without sending',async()=>{
  const ui=await browser({commandsUI:true,moreProjects:true});
  ui.$('status-run').click();await flush();await flush();
  ui.$('command-add').click();ui.runTimers();await flush();await flush();
  assert.equal(ui.$('command-form').hidden,false);assert.equal(ui.$('command-form-title').textContent,'Add a command');
  ui.$('command-suggestions').querySelectorAll('.command-chip')[0].click();
  assert.deepEqual([ui.$('command-name').value,ui.$('command-text').value],['dev','npm run dev'],'A suggestion fills the form.');
  ui.$('command-name').value='web';ui.$('command-text').value='npm run dev -- --port 3000';ui.$('command-test').checked=false;
  ui.$('command-form').dispatchEvent(new UIEvent('submit'));await flush();await flush();
  assert.deepEqual(ui.requests.filter(request=>request.path==='/api/commands/save').at(-1).body,{name:'web',folderId:'frontend',directory:'',command:'npm run dev -- --port 3000',test:false});
  assert.equal(ui.$('command-form').hidden,true);assert.equal(commandPart(ui, 'line').textContent,'npm run dev -- --port 3000');
  commandPart(ui, 'edit').click();await flush();
  assert.equal(ui.$('command-form-title').textContent,'Edit web');assert.equal(ui.$('command-remove').hidden,false);assert.equal(ui.$('command-text').value,'npm run dev -- --port 3000');
  ui.$('command-cancel').click();await flush();assert.equal(ui.$('command-form').hidden,true);

  await ui.switchProject('project-two');await flush();await flush();
  assert.equal(ui.$('command-empty').hidden,false,'Another workspace has its own commands.');
  await ui.switchProject('project-one');await flush();await flush();
  assert.equal(commandPart(ui, 'line').textContent,'npm run dev -- --port 3000');

  // A failed command offers to put its failure in the message box, where it waits to be read and sent.
  ui.setIntercept((request,next)=>request.path==='/api/commands'?response({commands:[{id:'web',name:'web',folderId:'frontend',directory:'',command:'npm test'}],sessions:{web:{id:'s1',commandId:'web',status:'failed',command:'npm test',cwd:'/workspace/example/frontend',output:'<script>untrusted</script>\nAssertionError: expected 100 to equal 90',ansi:'<script>untrusted</script>\nAssertionError: expected 100 to equal 90',exitCode:1,urls:['javascript:alert(1)','http://evil.example','http://user:pass@localhost:42','http://localhost:42']}}}):next());
  await ui.window.relayCommands.refresh();await flush();
  assert.equal(commandPart(ui, 'state').textContent,'Failed · exit 1');assert.equal(commandPart(ui, 'fix').hidden,false);
  assert.match(commandPart(ui, 'output').textContent,/<script>untrusted<\/script>/,'Output is literal text.');assert.equal(commandPart(ui, 'output').querySelector('script'),null);
  assert.equal(commandPart(ui, 'links').children.length,1,'Only local links without credentials can be opened.');
  assert.equal(ui.$('status-run-state').dataset.state,'failed');
  ui.$('message-input').value='';commandPart(ui, 'fix').click();
  assert.match(ui.$('message-input').value,/^The web command failed with exit code 1\. Find the cause and fix it\.\n\nCommand: npm test \(in Frontend\)\n\nEnd of its output:\n```\n<script>untrusted<\/script>\nAssertionError/);
  assert.equal(ui.requests.filter(request=>/\/(messages|continue)$/.test(request.path)).length,0,'Nothing is sent.');
});

test('Add from GitHub reads an issue or pull request into the message box without sending it', async () => {
  const ui=await browser({githubUI:true});
  const folders=ui.window.relayUI.getState().projects.find(project=>project.id===ui.window.relayUI.getState().projectId).folders;
  let reply=()=>response({kind:'pull',number:7,repo:'acme/app',text:'The pull request below was read from GitHub for context.\n\n# GitHub pull request acme/app#7: Fix login',removed:{secrets:1,paths:0},truncated:false});
  ui.setIntercept((request,next)=>request.path==='/api/git/github-context'?reply(request):next());
  assert.equal(ui.$('github-context-open').disabled,false);
  ui.$('github-context-open').click();
  assert.equal(ui.$('github-context-dialog').open,true);
  assert.equal(ui.$('github-context-folder-label').hidden,folders.length<2,'The repository choice appears only with several folders.');
  ui.$('github-context-form').dispatchEvent(new UIEvent('submit'));await flush();
  assert.match(ui.$('github-context-error').textContent,/issue or pull request number/);
  assert.equal(ui.requests.filter(request=>request.path==='/api/git/github-context').length,0,'An empty reference asks instead of reading.');

  ui.$('message-input').setSelectionRange=()=>{};
  ui.$('message-input').value='Fix what the review asks for.';
  ui.$('github-context-reference').value=' #7 ';
  ui.$('github-context-form').dispatchEvent(new UIEvent('submit'));await flush();await flush();
  const sent=ui.requests.filter(request=>request.path==='/api/git/github-context');
  assert.equal(sent.length,1);assert.equal(sent[0].body.reference,'#7');assert.equal(sent[0].body.folderId,ui.$('github-context-folder').value);
  assert.equal(sent[0].projectId,ui.window.relayUI.getState().projectId,'It reads for the open workspace.');
  assert.equal(ui.$('github-context-dialog').open,false);
  assert.equal(ui.$('message-input').value,'Fix what the review asks for.\n\nThe pull request below was read from GitHub for context.\n\n# GitHub pull request acme/app#7: Fix login');
  assert.equal(ui.requests.filter(request=>/\/(messages|continue)$/.test(request.path)).length,0,'Nothing is sent.');
  assert.equal(ui.$('notice').hidden,false);
  assert.equal(ui.$('notice-text').textContent,'Removed 1 possible secret from Pull request #7.','A notice says only what was taken out.');

  ui.window.relayUI.hideNotice?.();ui.$('notice').hidden=true;
  reply=()=>response({kind:'issue',number:132,repo:'acme/app',text:'# GitHub issue acme/app#132: Board',removed:{secrets:0,paths:0},truncated:false});
  ui.$('github-context-open').click();ui.$('github-context-reference').value='132';
  ui.$('github-context-form').dispatchEvent(new UIEvent('submit'));await flush();await flush();
  assert.match(ui.$('message-input').value,/# GitHub issue acme\/app#132: Board$/);
  assert.equal(ui.$('notice').hidden,true,'An unaltered issue shows no notice: the text in the message box is enough.');

  reply=()=>response({error:'This branch has no pull request on GitHub yet.'},404);
  ui.$('github-context-open').click();ui.$('github-context-branch').click();await flush();await flush();
  assert.equal(ui.requests.filter(request=>request.path==='/api/git/github-context').at(-1).body.reference,'');
  assert.equal(ui.$('github-context-dialog').open,true);
  assert.equal(ui.$('github-context-error').textContent,'This branch has no pull request on GitHub yet.');
  assert.equal(ui.$('github-context-add').disabled,false,'It can be tried again.');
  ui.$('github-context-cancel').click();assert.equal(ui.$('github-context-dialog').open,false);
});

const panelFixture = () => ({ ledgerTask: { id: 't1', prompt: 'Add promo codes to checkout', agents: { claude: {}, codex: {} }, workingMs: 150000, runs: 2, handoffs: 1, retries: 0, reviews: 0, status: 'complete', verification: 'passed', usage: { input: 1200, output: 50, cacheRead: 300, cacheWrite: null, reasoning: null, runs: 2, runsWithTokens: 1, partialRuns: 0 } } });
const emptyUsage = () => ({ input: null, output: null, cacheRead: null, cacheWrite: null, reasoning: null, runs: 1, runsWithTokens: 0, partialRuns: 0 });

test('the side panel tabs open their own panel, remember the choice, and old links into Agents still land', async () => {
  const ui = await browser({ insights: true, agentsUI: true, layoutUI: true, rewindUI: true, wide: true });
  await flush();
  assert.equal(ui.$('agents-panel').hidden, false, 'Agents opens first.');
  assert.equal(ui.$('tasks-panel'), null, 'The Tasks side panel is no longer part of the interface (#190).');
  const show = ui.window.relayUI.showSidePanel;
  show('brief'); await flush();
  assert.deepEqual([ui.$('brief-panel').hidden, ui.$('agents-panel').hidden, ui.$('git-panel').hidden], [false, true, true], 'One panel at a time.');
  assert.equal(ui.storage.get('throughline:side-panel'), 'brief');
  show('git'); await flush();
  assert.deepEqual([ui.$('git-panel').hidden, ui.$('brief-panel').hidden], [false, true]);
  show('timeline'); await flush();
  assert.deepEqual([ui.$('timeline-panel').hidden, ui.$('git-panel').hidden], [false, true]);
  assert.equal(ui.storage.get('throughline:side-panel'), 'timeline');
  ui.$('toggle-side-panel').click(); await flush();
  assert.equal(ui.$('timeline-panel').hidden, true);
  ui.$('toggle-side-panel').click(); await flush();
  assert.equal(ui.$('timeline-panel').hidden, false);
  ui.window.relayAgents.open('memory'); await flush();
  assert.equal(ui.$('brief-panel').hidden, false, 'Memory now lives in the Brief panel, and older links follow it there.');
  assert.equal(ui.$('timeline-panel').hidden, true);
  ui.$('toggle-side-panel').click(); await flush();
  assert.equal(ui.$('brief-panel').hidden, true);
  ui.$('toggle-side-panel').click(); await flush();
  assert.equal(ui.$('brief-panel').hidden, false, 'The layout button brings back the panel last open.');
  const remembered = await browser({ insights: true, agentsUI: true, layoutUI: true, wide: true, stored: { 'throughline:side-panel': 'brief' } }); await flush();
  assert.deepEqual([remembered.$('brief-panel').hidden, remembered.$('agents-panel').hidden], [false, true], 'A workspace reopens on the panel last chosen.');
  const legacyTasks = await browser({ insights: true, agentsUI: true, layoutUI: true, wide: true, stored: { 'throughline:side-panel': 'tasks' } }); await flush();
  assert.equal(legacyTasks.$('agents-panel').hidden, false, 'A saved preference for the removed Tasks panel falls back to Agents.');
});

test('finished task time, usage and test results show folded in run details, and Settings › General exports task usage without prompts (#190)', async () => {
  const { ledgerTask } = panelFixture();
  const ui = await browser({ insights: true, agentsUI: true, workbench: true, wide: true });
  const asked = [];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/ledger') { asked.push(request.params.prompts); return response({ runs: [], quotaObservations: [], tasks: [ledgerTask] }); }
    return next();
  });
  const c = ui.canonical.get('project-one');
  const t0 = new Date(Date.now() - 150000).toISOString(), t1 = new Date(Date.now() - 5000).toISOString(), t2 = new Date().toISOString();
  c.status = 'complete';
  c.runs = [
    { id: 'r1', taskId: 'task-1', provider: 'claude', status: 'complete', startedAt: t0, endedAt: t1, elapsedMs: 145000, usageMeasured: { input: 1200, output: 50, cacheRead: 300, cacheWrite: null } },
    { id: 'r2', taskId: 'task-1', provider: 'codex', status: 'complete', startedAt: t1, endedAt: t2, elapsedMs: 5000, check: { status: 'passed', command: 'npm test' } },
  ];
  c.lastRun = c.runs[1];
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('run-details-disclosure').open, false, 'Finished task details stay folded by default.');
  assert.equal(ui.$('run-details-disclosure').classList.contains('empty'), false);
  const metrics = ui.$('run-metrics').textContent;
  assert.match(metrics, /Tests passed \(npm test\)/);
  assert.match(metrics, /Task \(2 runs\): 2m 30s · 1,250 new tokens \(1 of 2 runs reported\) · tests passed/);
  assert.doesNotMatch(metrics, /\b0 (input|output|new tokens)/);

  // Export without prompts lives in Settings › General.
  await ui.window.relaySettings.open('general'); await flush();
  const exportBtn = ui.$('settings-export-usage');
  assert.ok(exportBtn && !exportBtn.disabled);
  exportBtn.click(); await flush();
  assert.equal(asked.length, 1);
  assert.equal(asked[0], undefined, 'Export without prompts never asks for prompts.');
});

test('the Brief panel says what the next agent gets, opens the full brief, and keeps a note for it', async () => {
  const ui = await browser({ insights: true, agentsUI: true, wide: true });
  const brief = { note: 'Compiled', scope: { folders: ['website'], otherFolders: ['desktop'] }, repositoryInstructions: [{ folder: 'website', path: 'AGENTS.md', text: 'rules' }], memory: [{ kind: 'decision', text: 'Prices show the code first' }], skills: { active: [{ name: 'test-authoring', reason: 'asked for' }], available: [{ name: 'api-contracts' }] }, changedFiles: [{ folder: 'website', path: 'hero.tsx', status: 'M' }], failedAttempts: [{ what: 'npm test', how: 'exit 1', times: 2 }], unfinishedPlan: [{ text: 'Write the test', status: 'pending' }] };
  const posted = [];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/conversation/brief') return response({ brief, metadata: { size: { estimatedTokens: 4200 } } });
    if (request.path === '/api/memory') return response({ entries: [{ id: 'm', kind: 'decision', text: 'Prices show the code first', status: 'active', source: {} }], suggestions: [] });
    if (request.path === '/api/skills') return response({ dirs: [], enabled: [], available: [] });
    if (/\/context$/.test(request.path)) { posted.push(request.body); return next(); }
    return next();
  });
  await ui.window.relayUI.refresh(); ui.window.relayBrief.open(); await flush(); ui.window.dispatchEvent(new UIEvent('relay-state')); await flush();
  const rows = ui.$('brief-composition').querySelectorAll('.brief-item-value').map(item => item.textContent);
  assert.deepEqual(rows, ['website (not desktop)', 'All 1 entry', '2 enabled, 1 in use', 'AGENTS.md', '1', '1 attempt', '1', 'Sent word for word']);
  assert.match(ui.$('brief-size').textContent, /≈4.2k tokens \(estimate\)/);
  ui.$('brief-view').click(); await flush();
  assert.equal(ui.$('brief-dialog').open, true);
  const titles = ui.$('brief-dialog-body').querySelectorAll('.brief-block-title').map(item => item.textContent);
  assert.deepEqual(titles, ['Folders in scope', 'Repository instructions', 'Current file evidence', 'Changed since the last run', 'Memory', 'Skills', 'Changed so far', 'Went wrong before', 'The plan so far', 'Earlier in this conversation']);
  assert.match(ui.$('brief-dialog-body').textContent, /npm test.*exit 1 · 2×/);
  ui.$('brief-dialog-close').click();
  // A long conversation's older part is folded (#85): the panel says so, lists it newest first and says where it came from.
  brief.earlier = { trigger: { reason: 'history-over-allowance', historyBytes: 1976205, allowanceBytes: 48000 }, folded: { messages: 23565, from: 'a', to: 'b' }, requests: [{ messageId: 'a', text: 'Set up the shop', outcome: { agent: 'codex', text: 'Shop set up.' } }, { messageId: 'b', inContext: true, text: 'Fix the receipt', repeated: 2, outcome: { agent: 'claude', status: 'error', text: 'Stopped.' } }], requestsLeftOut: 40, decisions: [{ text: 'Currency? → EUR', source: 'user-answer', messageId: 'c' }] };
  brief.unansweredQuestions = [{ agent: 'codex', question: 'Show the VAT number?' }];
  brief.stoppedWhileWaiting = { agent: 'codex', runId: 'r', ended: 'interrupted', requests: [{ kind: 'command', what: 'npm publish' }, { kind: 'question', questions: ['Ship it?'] }] };
  ui.window.relayBrief.reload(); await flush();
  assert.equal(ui.$('brief-composition').querySelectorAll('.brief-item-value').at(-1).textContent, '2 requests, 1 decision folded');
  ui.$('brief-view').click(); await flush();
  const text = ui.$('brief-dialog-body').textContent;
  assert.ok(text.indexOf('Fix the receipt') < text.indexOf('Set up the shop'), 'Newest first.');
  assert.match(text, /also sent in full · sent 2 times · stopped: Stopped\./);
  assert.match(text, /23,565 messages folded without a model, because the earlier conversation is 1,976 KB, over the 48 KB it can take\. 40 older requests left out\./);
  assert.match(text, /Decisions made earlier.*Currency\? → EUR.*your answer to a question/);
  assert.match(text, /Questions nobody answered.*Show the VAT number\?.*asked by codex/);
  assert.match(text, /Waiting when the last run ended.*npm publish.*command approval · codex · never answered.*Ship it\?.*question · codex · never answered/);
  ui.$('brief-dialog-close').click();
  assert.equal(ui.$('memory-empty').hidden, true);
  assert.equal(ui.$('skills-empty').hidden, false, 'With nothing enabled, the section explains what a skill is.');
  ui.$('brief-note').value = 'Ship behind a flag'; ui.$('brief-save').click(); await flush();
  assert.deepEqual(posted, [{ summary: 'Ship behind a flag' }]);
});

test('Remember on a message opens the dialog, and memory lists what is kept with its suggestions, recheck flags and retiring', async () => {
  const ui = await browser({ insights: true, agentsUI: true, wide: true, setup: true });
  let view = { entries: [{ id: 'one', kind: 'convention', text: 'Dates are UTC', folderId: null, status: 'active', needsRecheck: true, changedFiles: ['a.js'], source: { commit: 'abc1234' } }], suggestions: [{ key: '0123456789abcdef', kind: 'decision', text: 'Prices show the code first', folderId: null, messageId: 'u1', runId: 'r1' }] };
  const posted = [];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/memory') return response(view);
    if (request.path === '/api/conversation/brief') return response({ brief: null, metadata: {} });
    if (request.path === '/api/skills') return response({ dirs: [], enabled: [], available: [] });
    if (/\/memory$/.test(request.path)) { posted.push(request.body); return response(view); }
    return next();
  });
  ui.canonical.get('project-one').messages.push({ id: 'u1', runId: 'r1', role: 'user', text: 'Keep prices in cents', createdAt: '2026-11-01T10:00:00Z' }, { id: 's1', runId: 'r1', role: 'activity', text: '$ npm test\nok' });
  await ui.window.relayUI.refresh(); ui.window.relayBrief.open(); await flush(); ui.window.dispatchEvent(new UIEvent('relay-state')); await flush();
  const rows = ui.$('memory-list').children, buttons = host => host.querySelectorAll('button'), named = (host, label) => buttons(host).find(item => item.textContent === label);
  assert.equal(rows.length, 1);
  assert.equal(ui.$('memory-count').textContent, '1');
  assert.match(rows[0].textContent, /Dates are UTC/);
  assert.equal(rows[0].querySelector('.kind-dot').dataset.kind, 'convention');
  assert.match(rows[0].querySelector('.panel-row-meta').textContent, /Convention · abc1234/);
  assert.match(rows[0].querySelector('.bad').textContent, /Needs recheck/);
  assert.equal(ui.$('memory-suggested').hidden, false);
  assert.match(ui.$('memory-suggestions').children[0].textContent, /Prices show the code first/);
  named(rows[0], 'Retire').click(); await flush();
  assert.deepEqual(posted.at(-1), { action: 'retire', id: 'one' });
  const sent = posted.length;
  named(ui.$('memory-suggestions').children[0], 'Keep…').click(); await flush();
  assert.equal(posted.length, sent, 'Keep opens the suggestion for review; nothing is saved yet.');
  assert.equal(ui.$('memory-dialog').open, true);
  assert.deepEqual([ui.$('memory-dialog-title').textContent, ui.$('memory-text').value, ui.$('memory-kind').value, ui.$('memory-save').textContent], ['Keep this suggestion', 'Prices show the code first', 'decision', 'Keep']);
  assert.match(ui.$('memory-dialog-note').textContent, /^Taken from a message you wrote\./);
  ui.$('memory-text').value = 'Prices show the ISO currency code first';
  ui.$('memory-form').dispatchEvent(new UIEvent('submit')); await flush();
  assert.deepEqual([posted.at(-1).action, posted.at(-1).kind, posted.at(-1).text, posted.at(-1).messageId, posted.at(-1).suggested, posted.at(-1).suggestion], ['add', 'decision', 'Prices show the ISO currency code first', 'u1', true, '0123456789abcdef'], 'Kept as the person edited it, and only because they chose it.');
  assert.equal(ui.$('memory-dialog').open, false);
  named(ui.$('memory-suggestions').children[0], 'Dismiss').click(); await flush();
  assert.deepEqual(posted.at(-1), { action: 'dismiss', key: '0123456789abcdef' });
  ui.$('message-u1').querySelector('.message-remember').click();
  assert.equal(ui.$('memory-dialog').open, true);
  assert.equal(ui.$('memory-text').value, 'Keep prices in cents');
  assert.deepEqual([ui.$('memory-dialog-title').textContent, ui.$('memory-save').textContent], ['Remember this', 'Save']);
  ui.$('memory-kind').value = 'decision';
  ui.$('memory-form').dispatchEvent(new UIEvent('submit')); await flush();
  assert.deepEqual([posted.at(-1).action, posted.at(-1).kind, posted.at(-1).text, posted.at(-1).messageId, posted.at(-1).runId, 'suggested' in posted.at(-1)], ['add', 'decision', 'Keep prices in cents', 'u1', 'r1', false]);
  assert.equal(ui.$('memory-dialog').open, false);
  assert(ui.document.querySelector('.activity-remember'), 'A step can be remembered too.');
  view = { entries: [{ id: 'old', kind: 'decision', text: 'Old rule', status: 'retired', source: {} }], suggestions: [] };
  ui.$('memory-add').click(); ui.$('memory-cancel').click();
  ui.$('memory-text').value = 'x'; ui.$('memory-form').dispatchEvent(new UIEvent('submit')); await flush();
  assert.deepEqual(buttons(ui.$('memory-list').children[0]).map(item => item.textContent), ['Edit', 'Restore', 'Delete'], 'Deleting takes retiring first.');
  assert.equal(ui.$('memory-count').hidden, true);
});

test('tasks show as threads: each opens its own conversation, says how it runs, and a copy is merged only after review', async () => {
  const ui = await browser({ insights: true, agentsUI: true, wide: true }), conversation = ui.canonical.get('project-one'), asked = [], posted = [], label = [];
  const running = { id: 'aaaaaaaa-0000-4000-8000-000000000001', title: 'Add promo codes', folderName: 'website', folderId: 'f', status: 'running', mode: 'direct', approvals: 2, conversationId: 'lane-a', hasWorktree: false };
  const copy = { id: 'bbbbbbbb-0000-4000-8000-000000000002', title: 'Fix the tray', folderName: 'desktop', folderId: 'g', status: 'complete', mode: 'worktree', uncommitted: 2, approvals: 0, conversationId: 'lane-b', hasWorktree: true };
  const waiting = { id: 'cccccccc-0000-4000-8000-000000000003', title: 'Update the docs', folderName: 'docs', folderId: 'h', status: 'waiting', held: true, reason: 'Codeshi restarted. Start it when you’re ready.', approvals: 0, hasWorktree: false };
  conversation.parallelTasks = [running, copy, waiting];
  let review = { digest: 'digest-one', conflicts: 0, folder: 'desktop', canCheck: true, testCommand: 'npm test', check: null, files: [{ path: 'tray.js', change: 'update', added: 2, removed: 1, status: 'merged', diff: '+x' }, { path: 'new.js', change: 'add', added: 1, removed: 0, status: 'clean' }] };
  const lane = (id, task, text) => ({ ...conversation, id, status: task.status === 'running' ? 'running' : 'complete', activeRun: task.status === 'running' ? { id: 'run', provider: 'codex', startedAt: new Date().toISOString() } : null, messages: [{ id: id + '-m', role: 'user', text, seq: 1 }], cursor: 1, task, parallelTasks: conversation.parallelTasks, checkpoints: {} });
  ui.setIntercept((request, next) => {
    if (request.path === '/api/conversation' && request.params.task) { asked.push(request.params.task); return response(request.params.task === running.id ? lane('lane-a', running, 'Promo work') : lane('lane-b', copy, 'Tray work')); }
    if (request.path === '/api/tasks/plan') { label.push(request.body); return response({ mode: 'worktree', reason: 'The main conversation is using this repository, so this task works in its own copy from the last commit.', uncommitted: 2 }); }
    if (request.path === '/api/tasks') { posted.push(request.body); return response({ id: 'new' }, 202); }
    const action = request.path.match(/^\/api\/tasks\/[\da-f-]+\/(\w+)$/)?.[1];
    if (action) { posted.push({ action, ...request.body }); return response(action === 'review' ? review : action === 'merge' ? { merged: 2 } : action === 'keep' ? { branch: 'codeshi/fix-the-tray-bbbbbb' } : action === 'resolve' ? { started: true, files: 1, task: { ...copy, status: 'running' } } : action === 'check' ? { status: 'failed', exitCode: 1, output: 'boom', command: 'npm test', digest: 'digest-one' } : {}); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  const row = ui.$('task-list'), tabs = () => row.children.map(item => item.children[0]);
  assert.equal(ui.$('task-section').hidden, false);
  assert.deepEqual(tabs().map(tab => [tab.querySelector('.task-row-title')?.textContent, tab.querySelector('.task-row-folder')?.textContent, (tab.querySelector('.task-row-badge') || tab.querySelector('.task-row-review'))?.textContent, tab.querySelector('.task-row-state')?.textContent].filter(Boolean).join(' / ')), ['Workspace chat', 'Add promo codes / website / 2 / 2 approvals', 'Fix the tray / desktop / Review / Ready to review', 'Update the docs / docs / Paused · ready to start']);
  assert.equal(ui.$('task-banner').hidden, true, 'Main needs no banner.');
  tabs()[1].click(); await flush();
  assert.equal(ui.state().taskId, running.id); assert.equal(asked.at(-1), running.id);
  assert.equal(ui.state().conversation.id, 'lane-a'); assert.match(ui.$('messages').textContent, /Promo work/);
  assert.equal(ui.window.relayUI.isRunning(), true, 'This task’s own run.');
  assert.match(ui.$('task-banner').textContent, /website · Working.*directly in this folder/s);
  const stops = ui.requests.length; ui.$('stop-button').click(); await flush();
  assert(ui.requests.slice(stops).some(request => request.path === '/api/conversations/lane-a/stop'), 'Stop goes to this task.');
  // A task that hasn't started shows its details, without leaving this conversation.
  tabs()[3].click(); await flush();
  assert.equal(ui.state().taskId, running.id); assert.match(ui.$('task-banner').textContent, /docs · Waiting.*restarted/s);
  ui.$('task-banner').querySelectorAll('button').find(item => item.textContent === 'Start').click(); await flush();
  assert.equal(posted.at(-1).action, 'start');
  // A copy: reviewing shows every file, and merging sends what was reviewed.
  tabs()[2].click(); await flush();
  assert.equal(ui.state().conversation.id, 'lane-b'); assert.equal(ui.window.relayUI.isRunning(), false);
  assert.match(ui.$('task-banner').textContent, /own copy from the last commit, without 2 uncommitted changes/);
  ui.$('task-banner').querySelectorAll('button').find(item => item.textContent === 'Review and merge').click(); await flush();
  assert.equal(ui.$('task-merge-dialog').open, true);
  assert.match(ui.$('task-merge-title').textContent, /Merge “Fix the tray” into desktop/);
  assert.match(ui.$('task-merge-summary').textContent, /2 files would change/);
  assert.deepEqual(ui.$('task-merge-files').children.map(item => item.dataset.status), ['merged', 'clean']);
  assert.equal(ui.$('task-merge-apply').disabled, false);
  ui.$('task-merge-test').click(); await flush();
  assert.match(ui.$('task-merge-check').textContent, /Tests failed on the combined result/); assert.equal(ui.$('task-merge-output').textContent, 'boom');
  assert.equal(ui.$('task-merge-apply').disabled, true, 'Failing tests need a yes.');
  ui.$('task-merge-accept').checked = true; ui.$('task-merge-accept').dispatchEvent(new UIEvent('change')); assert.equal(ui.$('task-merge-apply').disabled, false);
  ui.$('task-merge-apply').click(); await flush();
  assert.deepEqual([posted.at(-1).action, posted.at(-1).digest, posted.at(-1).acceptFailedCheck], ['merge', 'digest-one', true]);
  assert.equal(ui.$('task-merge-dialog').open, false);
  // A conflict can't be merged, and is said plainly.
  review = { ...review, conflicts: 1, files: [{ path: 'tray.js', change: 'update', added: 1, removed: 1, status: 'conflict', reason: 'This file also changed here, in the same lines.' }] };
  ui.$('task-banner').querySelectorAll('button').find(item => item.textContent === 'Review and merge').click(); await flush();
  assert.equal(ui.$('task-merge-apply').disabled, true); assert.match(ui.$('task-merge-summary').textContent, /1 of 1 file conflicts.*both versions are safe/s);
  assert.equal(ui.$('task-merge-test').hidden, true); assert.equal(ui.$('task-merge-resolve').hidden, true);
  ui.$('task-merge-keep').click(); await flush(); assert.equal(posted.at(-1).action, 'keep');
  // One an agent can't combine says why.
  review = { ...review, files: [{ path: 'logo.png', change: 'update', added: 0, removed: 0, status: 'conflict', kind: 'binary', reason: 'This file also changed here.' }], resolve: { can: false, why: 'logo.png isn’t text on both sides, so an agent can’t combine it.', provider: 'claude', unresolved: 0, combined: 0 } };
  ui.$('task-banner').querySelectorAll('button').find(item => item.textContent === 'Review and merge').click(); await flush();
  assert.equal(ui.$('task-merge-resolve').hidden, true); assert.match(ui.$('task-merge-check').textContent, /logo\.png isn’t text on both sides/); assert.match(ui.$('task-merge-summary').textContent, /Keep it as a branch/);
  ui.$('task-merge-close').click();
  // One it can: the agent works in the task’s copy and its chat, and the review opens again once nothing is marked.
  review = { ...review, digest: 'digest-two', files: [{ path: 'tray.js', change: 'update', added: 1, removed: 1, status: 'conflict', kind: 'lines', reason: 'This file also changed here, in the same lines.' }], resolve: { can: true, provider: 'claude', unresolved: 0, combined: 0 } };
  ui.$('task-banner').querySelectorAll('button').find(item => item.textContent === 'Review and merge').click(); await flush();
  assert.deepEqual([ui.$('task-merge-resolve').hidden, ui.$('task-merge-resolve').textContent], [false, 'Resolve with an agent']);
  assert.match(ui.$('task-merge-check').textContent, /Claude can combine both versions in this task’s copy.*desktop isn’t touched, and you still merge/);
  assert.doesNotMatch(ui.$('task-merge-summary').textContent, /Keep it as a branch/);
  ui.$('task-merge-resolve').click(); await flush();
  assert.deepEqual([posted.at(-1).action, posted.at(-1).digest], ['resolve', 'digest-two']);
  assert.equal(ui.$('task-merge-dialog').open, false, 'You watch it in the task’s chat.');
  Object.assign(copy, { status: 'running', resolving: { open: true, files: 1 } }); await ui.window.relayUI.refresh(); await flush();
  assert.match(ui.$('task-banner').textContent, /Resolving its merge conflicts in its own copy/);
  assert.equal(ui.$('task-merge-dialog').open, false);
  review = { ...review, digest: 'digest-three', conflicts: 0, files: [{ path: 'tray.js', change: 'update', added: 2, removed: 1, status: 'clean', resolved: true, diff: '+x' }], resolve: { can: false, provider: 'claude', unresolved: 0, combined: 1 } };
  Object.assign(copy, { status: 'complete', resolving: { open: false, files: 1 }, endedAt: new Date().toISOString() }); await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('task-merge-dialog').open, true, 'The review opens again by itself.');
  assert.match(ui.$('task-merge-summary').textContent, /1 file would change.*Claude combined one of them with the changes there/s);
  assert.deepEqual([ui.$('task-merge-files').children[0].dataset.status, ui.$('task-merge-apply').disabled], ['combined', false]);
  ui.$('task-merge-close').click(); delete copy.resolving;
  // A copy given what the work before it merged says so, apart from the folder's other uncommitted changes.
  Object.assign(copy, { carried: { files: 3 } }); await ui.window.relayUI.refresh(); await flush();
  assert.match(ui.$('task-banner').textContent, /own copy from the last commit, with the 3 files merged by the work before it and without 2 other uncommitted changes in the folder\. You review its changes/);
  Object.assign(copy, { carried: { files: 1 }, uncommitted: 0 }); await ui.window.relayUI.refresh(); await flush();
  assert.match(ui.$('task-banner').textContent, /own copy from the last commit, with the file merged by the work before it\. You review its changes/);
  // Back to Main.
  tabs()[0].click(); await flush();
  assert.equal(ui.state().taskId, null); assert.equal(ui.$('task-banner').hidden, true); assert.equal(ui.state().conversation.id, conversation.id);
});

test('with a folder selected, + opens a blank task with the real composer, and sending starts it and moves to it', async () => {
  const ui = await browser({ insights: true, agentsUI: true, wide: true, filesUI: true, modelPickerUI: true }), conversation = ui.canonical.get('project-one'), posted = [], plans = [], settings = [];
  const [first, second] = ui.state().projects.find(project => project.id === 'project-one').folders;
  const beside = { id: 'aaaaaaaa-0000-4000-8000-000000000001', title: 'Other work', folderName: 'Backend', folderId: second.id, status: 'running', mode: 'direct', approvals: 0, conversationId: 'lane-a', hasWorktree: false };
  conversation.parallelTasks = [beside];
  conversation.memory = undefined;
  let answer = { mode: 'worktree', reason: 'It works in its own copy.', uncommitted: 2, running: 1, limit: 2, full: false };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/tasks/plan') { plans.push(request.body); return response(answer); }
    if (request.path === '/api/memory') return response({ entries: [{ id: 'm1', status: 'active', folderId: null }, { id: 'm2', status: 'active', folderId: first.id }, { id: 'm3', status: 'active', folderId: second.id }, { id: 'm4', status: 'retired', folderId: null }], suggestions: [] });
    if (request.path === '/api/skills') return response({ enabled: [{ name: 's', enabled: true }, { name: 'off', enabled: false }], available: [], dirs: [] });
    if (request.path === '/api/tasks') { posted.push(request.body); const task = { id: 'cccccccc-0000-4000-8000-000000000003', title: request.body.text, folderName: 'Frontend', folderId: request.body.folderId, status: 'running', mode: 'worktree', approvals: 0, conversationId: 'lane-new', hasWorktree: true }; conversation.parallelTasks = [...conversation.parallelTasks, task]; return response(task, 202); }
    if (request.path === '/api/conversation' && request.params.task) return response({ ...conversation, id: 'lane-new', status: 'running', activeRun: { id: 'r', provider: 'claude', startedAt: new Date().toISOString() }, messages: [{ id: 'n', role: 'user', text: 'Build the search page', seq: 1 }], cursor: 1, task: conversation.parallelTasks.at(-1), checkpoints: {} });
    if (/\/provider$/.test(request.path)) { settings.push(request.body); return next(); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  // The workspace has no one folder to put a task in, so it offers no +.
  assert.equal(ui.window.relayUI.sidebarLevel(), 'workspace'); assert.equal(ui.$('new-task').hidden, true);
  const group = () => ui.document.querySelectorAll('.workspace-group').find(item => item.classList.contains('active')), rows = () => ui.$('task-list').children.map(item => item.querySelector('.task-row-title')?.textContent || item.textContent);
  group().querySelectorAll('.workspace-folder-pick')[0].click(); await flush();
  assert.equal(ui.$('new-task').hidden, false, 'A folder does.');
  assert.equal(ui.state().taskDraft ?? null, null, 'Selecting a folder alone leaves the conversation where it is, so files can be browsed.');
  ui.$('message-input').value = 'Half a thought for Main'; ui.fire('message-input', 'input');
  ui.$('new-task').click(); await flush(); await flush();
  // Nothing is asked: the folder is the one selected, and the real composer is right there.
  assert.equal(ui.state().taskDraft.folderId, first.id); assert.equal(ui.$('task-draft').hidden, false); assert.equal(ui.$('empty-state').hidden, true);
  assert.equal(ui.state().conversation.messages.length, 0); assert.equal(ui.$('message-input').value, '', 'Main’s draft stays with Main.');
  assert.equal(ui.$('task-draft-title').textContent, 'New task in ' + (first.displayName || first.name));
  assert.match(ui.$('task-draft-plan').textContent, /own copy.*2 uncommitted changes aren’t included/s); assert.equal(ui.$('task-draft-plan').dataset.mode, 'worktree');
  assert.match(ui.$('task-draft-beside').textContent, /Backend: Other work/);
  assert.equal(ui.$('task-draft-knows').textContent, 'Your project brief, 2 memories, 1 skill.', 'What applies to this folder and is on.');
  assert.equal(ui.window.relayUI.isRunning(), false);
  assert.equal(ui.$('send-button').hidden, false);
  // The row titles itself as you type.
  assert.deepEqual(rows(), ['New task']);
  ui.$('message-input').value = 'Build the search page'; ui.fire('message-input', 'input');
  assert.equal(ui.$('task-list').querySelector('.task-row-draft-title').textContent, 'Build the search page');
  // Choosing another agent or access here says what changes, and doesn't touch the main conversation.
  const before = plans.length;
  answer = { ...answer, mode: 'wait', reason: 'It waits.', uncommitted: 0, full: true };
  ui.$('provider-select')?.dispatchEvent?.(new UIEvent('change'));
  await ui.window.relayUI.setConfiguration({ model: 'claude-opus', effort: 'high' }); await flush();
  assert.deepEqual([ui.state().model, ui.state().effort], ['claude-opus', 'high']); assert.deepEqual(settings, [], 'The main conversation keeps its own settings.');
  ui.state().approvalPolicy = 'auto'; ui.window.dispatchEvent(new UIEvent('relay-state')); await flush(); await flush();
  assert(plans.length > before, 'How it runs is worked out again.'); assert.equal(plans.at(-1).approvalPolicy, 'auto'); assert.equal(ui.$('task-draft-plan').dataset.mode, 'wait'); assert.match(ui.$('task-draft-plan').textContent, /All 2 task slots are in use/);
  // A refresh doesn't bring the main conversation's messages or settings back in.
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.state().conversation.messages.length, 0); assert.equal(ui.state().model, 'claude-opus');
  // Sending starts it, with the composer's choices, and the conversation moves to it.
  ui.$('task-draft-history').checked = true;
  ui.$('send-button').click?.(); ui.$('composer').dispatchEvent(new UIEvent('submit', { cancelable: true })); await flush(); await flush();
  assert.equal(posted.length, 1, 'Once.');
  assert.deepEqual([posted[0].text, posted[0].folderId, posted[0].model, posted[0].effort, posted[0].approvalPolicy, posted[0].includeHistory, posted[0].dependsOn], ['Build the search page', first.id, 'claude-opus', 'high', 'auto', true, null]);
  assert.equal(ui.state().taskDraft, null); assert.equal(ui.state().taskId, 'cccccccc-0000-4000-8000-000000000003'); assert.equal(ui.state().conversation.id, 'lane-new');
  assert.equal(ui.$('task-draft').hidden, true); assert.equal(ui.$('message-input').value, '');
  assert.equal(ui.requests.filter(request => /\/messages$/.test(request.path)).length, 0, 'Nothing went to the main conversation.');
  // Going elsewhere puts a blank task away, and what was typed is still there when it comes back.
  ui.$('new-task').click(); await flush(); await flush();
  ui.$('message-input').value = 'Kept for later'; ui.fire('message-input', 'input');
  group().querySelector('.workspace-item').click(); await flush(); await flush();
  assert.equal(ui.state().taskDraft, null, 'The workspace puts it away.'); assert.equal(ui.$('task-draft').hidden, true); assert.equal(ui.$('message-input').value, 'Half a thought for Main', 'And Main’s draft comes back.');
  group().querySelectorAll('.workspace-folder-pick')[0].click(); await flush(); ui.$('new-task').click(); await flush(); await flush();
  assert.equal(ui.$('message-input').value, 'Kept for later');
  // A task that has to wait has no conversation yet, so its details show.
  ui.$('task-draft-cancel').click(); await flush(); await flush();
  assert.equal(ui.state().taskDraft, null); assert.equal(ui.state().conversation.id, conversation.id);
});

test('the sidebar keeps workspace chat and scoped tasks independent from opening or closing Files', async () => {
  const ui = await browser({ insights: true, agentsUI: true, wide: true, filesUI: true }), conversation = ui.canonical.get('project-one'), state = () => ui.state();
  const [first, second] = state().projects.find(project => project.id === 'project-one').folders;
  const made = (id, title, folder) => ({ id, title, folderName: folder.displayName || folder.name, folderId: folder.id, status: 'running', mode: 'direct', approvals: 0, conversationId: 'lane-' + id, hasWorktree: false });
  conversation.parallelTasks = [made('aaaaaaaa-0000-4000-8000-000000000001', 'In the first', first), made('bbbbbbbb-0000-4000-8000-000000000002', 'In the second', second)];
  await ui.window.relayUI.refresh(); await flush();
  const titles = () => ui.$('task-list').children.map(item => item.querySelector('.task-row-title')?.textContent || item.textContent), group = () => ui.document.querySelectorAll('.workspace-group').find(item => item.classList.contains('active'));
  assert.equal(ui.window.relayUI.sidebarLevel(), 'workspace', 'A workspace with several folders opens at the workspace level.');
  assert.deepEqual(titles(), ['Workspace chat', 'In the first', 'In the second']);
  assert.equal(ui.$('task-list').querySelector('.task-row-main').title.includes('every folder'), true, 'The main conversation reads differently.');
  assert.equal(ui.$('explorer').hidden, true, 'No files at the workspace level.');
  assert.deepEqual(group().querySelectorAll('.workspace-folder').filter(item => item.classList.contains('selected')), [], 'And no one folder is selected.');
  const folders = () => group().querySelectorAll('.workspace-folder-pick');
  folders()[1].click(); await flush();
  assert.equal(ui.window.relayUI.sidebarLevel(), 'folder'); assert.deepEqual(titles(), ['In the second'], 'A folder lists only its own tasks.');
  assert.equal(ui.$('explorer').hidden, true, 'Folder selection does not open Files.');
  assert.equal(group().querySelectorAll('.workspace-folder')[1].classList.contains('selected'), true);
  assert.equal(ui.storage.get('ai-relay:sidebar-level:project-one'), 'folder', 'It is remembered.');
  conversation.parallelTasks = conversation.parallelTasks.filter(task => task.folderId !== first.id);
  await ui.window.relayUI.refresh(); folders()[0].click(); await flush();
  assert.deepEqual(titles(), [ 'No tasks in ' + (first.displayName || first.name) + ' yet.' ]);
  group().querySelector('.workspace-item').click(); await flush();
  assert.equal(ui.window.relayUI.sidebarLevel(), 'workspace', 'Clicking the open workspace goes back to it.'); assert.equal(ui.$('explorer').hidden, true); assert.deepEqual(titles(), ['Workspace chat', 'In the second']);
  // The Files menu command doesn't do nothing while Files is hidden.
  ui.$('sidebar-tab-files').click(); await flush();
  assert.equal(ui.$('explorer').hidden, false); assert.equal(ui.window.relayUI.sidebarLevel(), 'workspace');
  assert.deepEqual(titles(), ['Workspace chat', 'In the second']);
  ui.$('sidebar-tab-workspaces').click(); await flush();
  assert.deepEqual(titles(), ['Workspace chat', 'In the second'], 'Returning from Files leaves the task scope and rows alone.');
  assert.equal(ui.$('file-tree').hidden, false, 'And it shows Files rather than collapsing them.');
  // One folder: nothing to choose between, so files and the main conversation are both there.
  const project = state().projects.find(item => item.id === 'project-one');
  project.folders = [first]; state().sidebarLevels = {};
  ui.window.dispatchEvent(new UIEvent('relay-state')); await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.window.relayUI.sidebarLevel(), 'single');
  assert.equal(ui.$('task-list').querySelector('.task-row-main') !== null, true);
});

test('skills show as a list with switches, and Add skills opens everything found with what is unavailable said up front', async () => {
  const ui = await browser({ insights: true, agentsUI: true, wide: true, desktop: true });
  const compatibility = unavailable => ({ route: 'instructions', adapters: {}, unavailable, blocking: unavailable.some(item => item.blocking) });
  let view = { dirs: ['/my/skills'], enabled: [{ name: 'long-guide', description: 'A long description. '.repeat(8), version: 'abcdef1234', license: 'MIT', sourceKind: 'starter', sourceLabel: 'the starter set', sourcePath: '/s/long-guide', enabled: true, pinned: false, updateAvailable: false, sourceMissing: false, compatibility: compatibility([]) }, { name: 'tone-guide', description: 'Copy rules.', version: 'abcdef1234', license: 'MIT', sourceKind: 'folder', sourceLabel: '/my/skills', sourcePath: '/my/skills/tone-guide', enabled: true, pinned: false, updateAvailable: true, sourceMissing: false, compatibility: compatibility([]) }],
    available: [{ name: 'test-authoring', description: 'Write tests.', path: '/s/test-authoring', license: 'MIT', source: { kind: 'starter' }, compatibility: compatibility([]), problems: [] }, { name: 'fills-in', description: 'Uses arguments.', path: '/s/fills-in', source: { kind: 'folder', folder: '/my/skills' }, compatibility: compatibility([{ feature: 'substitutions', detail: 'Its placeholders stay as written.', blocking: true }]), problems: [] }, { name: 'Broken', path: '/s/broken', source: { kind: 'folder' }, problems: ['name must be lowercase'] }] };
  const posted = [];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/skills') return response(view);
    if (request.path === '/api/memory') return response({ entries: [], suggestions: [] });
    if (request.path === '/api/conversation/brief') return response({ brief: null, metadata: {} });
    if (/\/skills$/.test(request.path)) { posted.push(request.body); return response(request.body.action === 'preview-update' ? { name: 'tone-guide', source: '/my/skills', diff: '-old\n+new' } : view); }
    return next();
  });
  await ui.window.relayUI.refresh(); ui.window.relayBrief.open(); await flush(); ui.window.dispatchEvent(new UIEvent('relay-state')); await flush();
  const row = () => ui.$('skills-list').children[1], named = (host, label) => host.querySelectorAll('button').find(item => item.textContent === label);
  assert.equal(ui.$('skills-count').textContent, '2');
  const long = ui.$('skills-list').children[0], more = long.querySelector('.panel-row-more');
  assert.equal(more.textContent, 'More');
  assert.equal(long.querySelector('.panel-row-text').classList.contains('expanded'), false);
  more.click();
  assert.equal(long.querySelector('.panel-row-text').classList.contains('expanded'), true, 'The full description opens in place.');
  assert.equal(more.textContent, 'Less');
  assert.equal(row().querySelector('.skill-name').textContent, '/tone-guide');
  assert.equal(row().querySelector('.panel-row-more'), null, 'A short description has nothing to open.');
  assert.equal(row().querySelector('.mini-switch').getAttribute('aria-checked'), 'true');
  assert.match(row().querySelector('.panel-row-meta').textContent, /Your folder · abcdef1 · MIT/);
  row().querySelector('.mini-switch').click(); await flush();
  assert.deepEqual(posted.at(-1), { action: 'disable', name: 'tone-guide' });
  named(row(), 'Pin').click(); await flush();
  assert.deepEqual(posted.at(-1), { action: 'pin', name: 'tone-guide' });
  named(row(), 'See update').click(); await flush();
  assert.equal(posted.at(-1).action, 'preview-update');
  assert.match(row().querySelector('.skill-diff').textContent, /-old[\s\S]*\+new/);
  named(row(), 'Use this version').click(); await flush();
  assert.deepEqual(posted.at(-1), { action: 'update', path: '/my/skills/tone-guide', acceptPartial: true });
  ui.$('skills-add').click(); await flush();
  assert.equal(ui.$('skills-add-dialog').open, true);
  const groups = ui.$('skills-available').querySelectorAll('.panel-group-title').map(item => item.textContent);
  assert.deepEqual(groups, ['Starter set, from Codeshi', 'From your folders']);
  const rows = ui.$('skills-available').querySelectorAll('.panel-row'), [starter, partial, broken] = rows;
  assert.equal(named(starter, 'Enable').className, 'secondary-button', 'A real button, where a skill is chosen.');
  assert.equal(starter.querySelector('.panel-row-text').className, 'panel-row-text', 'The whole description shows there.');
  named(starter, 'Enable').click(); await flush();
  assert.deepEqual(posted.at(-1), { action: 'enable', path: '/s/test-authoring' });
  assert.match(partial.textContent, /placeholders stay as written/);
  named(partial, 'Enable anyway').click(); await flush();
  assert.deepEqual(posted.at(-1), { action: 'enable', path: '/s/fills-in', acceptPartial: true }, 'Only an explicit choice accepts what is missing.');
  assert.match(broken.textContent, /Can.t be used: name must be lowercase/);
  assert.equal(broken.querySelectorAll('button').length, 0);
  assert.equal(ui.$('skills-add-folder').hidden, false, 'On the desktop, a folder can be added.');
});

test('task limits open from Settings › Routing & handoffs, edit limits and model restrictions in the dialog, and support extend and reset', async () => {
  const ui = await browser({ insights: true, agentsUI: true, workbench: true, wide: true, setup: true });
  const limits = { maxWorkingMinutes: 30, maxTokens: 5000, maxSpendUSD: null, maxHandoffs: 4, maxRetries: 3, maxReviews: 5, maxRepeatedFailures: 5, maxConcurrent: 2 };
  const view = { policy: { ...limits, allowedProviders: null, allowedModels: null }, defaults: {}, quota: {}, task: null };
  const posted = [];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/budget') return response(view);
    if (/\/budget$/.test(request.path)) { posted.push(request.body); return response(view); }
    return next();
  });
  await ui.window.relayUI.refresh();
  await ui.window.relaySettings.open('routing'); await flush();
  ui.$('settings-task-limits').click(); await flush();
  assert.equal(ui.$('limits-dialog').open, true);
  assert.equal(ui.$('limit-maxTokens').value, 5000);
  assert.equal(ui.$('limit-models-claude').value, '');
  ui.$('limit-models-claude').value = 'claude-sonnet, claude-haiku, claude-sonnet';
  ui.$('limit-models-local').value = 'local-model';
  ui.$('limit-maxTokens').value = ''; ui.$('limit-agent-gemini').checked = false;
  ui.$('limits-form').dispatchEvent(new UIEvent('submit')); await flush();
  const saved = posted.at(-1);
  assert.equal(saved.action, 'policy');
  assert.equal(saved.policy.maxTokens, null, 'Empty means no limit.');
  assert.deepEqual([...saved.policy.allowedProviders].sort(), ['claude', 'codex', 'local']);
  assert.deepEqual(JSON.parse(JSON.stringify(saved.policy.allowedModels)), { claude: ['claude-sonnet', 'claude-haiku'], local: ['local-model'] });
  assert.equal(ui.$('limits-dialog').open, false);

  await ui.window.relayLimits.extend('t1', 'maxTokens');
  assert.deepEqual(posted.at(-1), { action: 'extend', taskId: 't1', limit: 'maxTokens' });
  await ui.window.relayLimits.reset('t1');
  assert.deepEqual(posted.at(-1), { action: 'reset', taskId: 't1' });
});

test('task limits dialog loads allowedModels and clearing restrictions returns to all models', async () => {
  const ui = await browser({ insights: true, agentsUI: true, workbench: true, wide: true, setup: true });
  const limits = { maxWorkingMinutes: null, maxTokens: 5000, maxSpendUSD: 1, maxHandoffs: 4, maxRetries: 3 };
  const view = { policy: { ...limits, allowedModels: { codex: ['chosen-model'] } }, task: null };
  const posted = [];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/budget') return response(view);
    if (/\/budget$/.test(request.path)) { posted.push(request.body); return response(view); }
    return next();
  });
  await ui.window.relayUI.refresh();
  await ui.window.relaySettings.open('routing'); await flush();
  ui.$('settings-task-limits').click(); await flush();
  assert.equal(ui.$('limits-dialog').open, true); assert.equal(posted.length, 0);
  assert.equal(ui.$('limit-models-codex').value, 'chosen-model');
  ui.$('limit-models-codex').value = '';
  ui.$('limits-form').dispatchEvent(new UIEvent('submit')); await flush();
  assert.equal(posted.at(-1).policy.allowedModels, null, 'Clearing restrictions explicitly returns to all models.');
});

test('what Full auto-approval allowed for Codex shows in the run, and a block by Read only names the setting', async () => {
  const ui = await browser({ setup: true }), describe = ui.window.relayUI.describeActivity;
  const allowed = describe('Auto-approved: git push origin main');
  assert.equal(allowed.verb, 'Auto-approved');
  assert.equal(allowed.detail, 'git push origin main');
  assert.notEqual(allowed.skip, true);
  assert.equal(describe('Tool Bash auto-approved by policy.').skip, true, 'Agents that ask for every tool still show only the steps.');
  const blocked = describe('Blocked by Read only: switch to Can edit files to let Codex use the network or change files.');
  assert.equal(blocked.verb, 'Blocked by Read only');
  assert.match(blocked.detail, /^Switch to Can edit files/);
});

test('while the app quits or restarts, what stops answering is not shown as an error', async () => {
  const ui = await browser({ desktop: true });
  ui.window.relayUI.showNotice('Something earlier');
  assert.equal(ui.$('notice').hidden, false);
  const before = ui.requests.length;
  ui.quitting();
  assert.equal(ui.$('notice').hidden, true, 'A notice already showing goes too.');
  ui.window.relayUI.showNotice('Codeshi is stopping.');
  assert.equal(ui.$('notice').hidden, true);
  await ui.window.relayUI.refresh();
  assert.equal(ui.requests.length, before, 'It stops asking a server that is going away.');
});

test('a failed install from the last run is explained once at launch, and a clean launch says nothing', async () => {
  const state = { version: '0.14.0', supported: true, automatic: true, skipped: null, checkedAt: null, status: 'current', error: null, progress: null, blocked: null, latest: null };
  const failed = await browser({ desktop: true, update: { ...state, installFailed: true } });
  await flush();
  assert.equal(failed.$('notice').hidden, false);
  assert.match(failed.$('notice-text').textContent, /couldn’t be installed.*still on this version/);
  const clean = await browser({ desktop: true, update: { ...state, installFailed: false } });
  await flush();
  assert.equal(clean.$('notice').hidden, true);
});

test('an update redraws only what changed, so what stayed keeps its elements and what was opened', async () => {
  const ui = await browser({ setup: true });
  const chat = ui.canonical.get('project-one'), createdAt = '2026-11-01T10:00:00Z';
  chat.messages.push(
    { id: 'u1', runId: 'run-1', role: 'user', text: 'First task', createdAt },
    { id: 'a1', runId: 'run-1', role: 'assistant', provider: 'codex', text: 'First answer', createdAt },
    { id: 'u2', runId: 'run-2', role: 'user', text: 'Second task', createdAt },
    { id: 'act2', runId: 'run-2', role: 'activity', text: '$ npm test\n12 passed' },
    { id: 'a2', runId: 'run-2', role: 'assistant', provider: 'codex', text: 'Working', status: 'streaming', createdAt }
  );
  await ui.window.relayUI.refresh();
  const firstTurn = ui.$('message-u1').parentNode, firstAnswer = ui.$('message-a1'), prompt = ui.$('message-u2'), answer = ui.$('message-a2');
  const step = () => ui.document.querySelectorAll('.activity-entry')[0];
  const opened = step(); opened.querySelector('.activity-output-toggle').click();
  assert(opened.classList.contains('open'));

  // Nothing changed: the server's fresh copies of the same messages draw nothing.
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('message-a2'), answer, 'An unchanged reply keeps its element.');

  chat.messages.at(-1).text = 'Working on the tests';
  await ui.window.relayUI.refresh();
  assert.notEqual(ui.$('message-a2'), answer, 'The reply that changed is drawn again.');
  assert.match(ui.$('message-a2').textContent, /Working on the tests/);
  assert.equal(ui.$('message-a1'), firstAnswer, 'An earlier turn keeps its elements.');
  assert.equal(ui.$('message-u1').parentNode, firstTurn);
  assert.equal(ui.$('message-u2'), prompt, 'So does the prompt of the turn that changed.');
  assert.equal(step(), opened, 'So does a step that did not change.');
  assert(opened.classList.contains('open'), 'A step you opened stays open.');

  // A step that changed is drawn again, and stays open.
  chat.messages.find(message => message.id === 'act2').text = '$ npm test\n13 passed';
  await ui.window.relayUI.refresh();
  assert.notEqual(step(), opened);
  assert(step().classList.contains('open'), 'A changed step you opened stays open.');

  // The status line and follow-up actions move to the turn that is now the latest, and the earlier one lets them go.
  assert.equal(ui.$('transcript-footer').parentNode, prompt.parentNode);
  chat.messages.push({ id: 'u3', runId: 'run-3', role: 'user', text: 'Third task', createdAt });
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('transcript-footer').parentNode, ui.$('message-u3').parentNode);
  assert.equal(ui.$('message-u2'), prompt);
  assert.equal(ui.$('messages').querySelectorAll('.turn').length, 3);
});

test('an update asks only for what changed and merges it, and asks for everything when it cannot', async () => {
  const ui = await browser({ setup: true });
  const chat = ui.canonical.get('project-one'), createdAt = '2026-11-01T10:00:00Z';
  chat.messages.push({ id: 'u1', role: 'user', text: 'Task', createdAt }, { id: 'a1', role: 'assistant', provider: 'codex', text: 'Answer', createdAt });
  chat.cursor = 5;
  await ui.window.relayUI.refresh();
  const prompt = ui.$('message-u1'), state = ui.state();
  const kept = state.conversation.messages[0];
  let asked = [], reply = null;
  ui.setIntercept((request, next) => {
    if (request.path !== '/api/conversation') return next();
    asked.push(request.params.since);
    return request.params.since === undefined || !reply ? next() : response({ ...clone(chat), ...reply });
  });

  reply = { cursor: 6, messageCount: 2, messages: [{ id: 'a1', role: 'assistant', provider: 'codex', text: 'A better answer', createdAt }] };
  await ui.window.relayUI.refresh();
  assert.deepEqual(asked, ['5'], 'It asks for what changed since the copy it has.');
  assert.deepEqual(clone(ui.state().conversation.messages.map(message => message.text)), ['Task', 'A better answer']);
  assert.equal(ui.state().conversation.messages[0], kept, 'A message that did not change keeps its object.');
  assert.equal(ui.state().conversation.cursor, 6);
  assert.equal(ui.$('message-u1'), prompt);
  assert.match(ui.$('message-a1').textContent, /A better answer/);

  // A new message joins the end.
  asked = [];
  reply = { cursor: 7, messageCount: 3, messages: [{ id: 'a2', role: 'assistant', provider: 'codex', text: 'One more', createdAt }] };
  await ui.window.relayUI.refresh();
  assert.deepEqual(asked, ['6']);
  assert.deepEqual(clone(ui.state().conversation.messages.map(message => message.id)), ['u1', 'a1', 'a2']);

  // A count that does not add up means this copy is out of step, so it asks for everything.
  asked = []; chat.messages.push({ id: 'a3', role: 'assistant', provider: 'codex', text: 'Whole again', createdAt });
  reply = { cursor: 8, messageCount: 99, messages: [] };
  await ui.window.relayUI.refresh();
  assert.deepEqual(asked, ['7', undefined]);
  assert.deepEqual(clone(ui.state().conversation.messages.map(message => message.id)), ['u1', 'a1', 'a3']);
});

test('while the mouse moves, a small grip shows on each divider that can be dragged, and it fades when the mouse stops', async () => {
  const ui = await browser({ layoutUI: true }), handles = ui.document.querySelectorAll('.resize-handle');
  assert(handles.length > 0);
  assert.equal(handles.some(handle => handle.classList.contains('hinting')), false, 'Nothing shows until the mouse moves.');
  ui.document.dispatchEvent(new UIEvent('pointermove'));
  assert.equal(handles.every(handle => handle.classList.contains('hinting')), true);
  ui.document.dispatchEvent(new UIEvent('pointermove'));
  assert.equal(handles.every(handle => handle.classList.contains('hinting')), true, 'It stays while the mouse keeps moving.');
  ui.runTimers();
  assert.equal(handles.some(handle => handle.classList.contains('hinting')), false, 'It goes once the mouse stops.');
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.resize-handle\.columns::after \{[^}]*\bwidth: 1px/, 'The divider itself stays a thin line.');
  assert.match(css, /\.resize-handle\.rows::after \{[^}]*\bheight: 1px/);
  assert.match(css, /\.resize-handle\.columns::before \{[^}]*\bwidth: 3px; height: 16px/, 'The grip is very small.');
});

test('a resize drag holds its cursor with one element, not a rule on every element, and skips turns out of view', async () => {
  const ui = await browser({ setup: true, layoutUI: true });
  const handle = ui.document.sidebar.querySelector('.resize-handle');
  assert(handle);
  handle.dispatchEvent(new UIEvent('pointerdown'));
  assert.equal(ui.document.querySelectorAll('.resize-shield').length, 1);
  assert(ui.document.querySelector('.resize-shield').classList.contains('columns'));
  handle.dispatchEvent(new UIEvent('pointerup'));
  assert.equal(ui.document.querySelectorAll('.resize-shield').length, 0);
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\.resizing[^{}]*\*/, 'A rule on every element makes the browser recheck the whole page at the start and end of a drag.');
  assert.match(css, /\.turn \{[^}]*content-visibility: auto/);
});

test('resize overlays always release after lost capture, outside release, blur, Escape, hidden pages and a missed pointerup', async () => {
  const ui = await browser({ layoutUI: true }), handle = ui.document.querySelectorAll('.resize-handle').find(bar => bar.getAttribute('aria-label') === 'Resize the sidebar');
  const down = () => handle.dispatchEvent(new UIEvent('pointerdown', { pointerId: 7, button: 0, clientX: 100 }));
  const clear = () => { assert.equal(ui.document.querySelectorAll('.resize-shield').length, 0); assert.equal(handle.classList.contains('dragging'), false); };
  handle.setPointerCapture = () => { throw Error('Capture is unavailable.'); };
  down(); ui.window.dispatchEvent(new UIEvent('pointermove', { pointerId: 7, buttons: 1, clientX: 200 }));
  assert.equal(ui.document.documentElement.style['--sidebar-width'], '300px', 'A drag works through window events when capture fails.');
  ui.window.dispatchEvent(new UIEvent('pointerup', { pointerId: 7 })); clear();
  const exits = [
    () => handle.dispatchEvent(new UIEvent('lostpointercapture', { pointerId: 7 })),
    () => ui.window.dispatchEvent(new UIEvent('pointercancel', { pointerId: 7 })),
    () => ui.window.dispatchEvent(new UIEvent('blur')),
    () => ui.window.dispatchEvent(new UIEvent('pagehide')),
    () => ui.document.dispatchEvent(new UIEvent('keydown', { key: 'Escape' })),
    () => { ui.document.hidden = true; ui.document.dispatchEvent(new UIEvent('visibilitychange')); ui.document.hidden = false; },
    () => ui.window.dispatchEvent(new UIEvent('pointermove', { pointerId: 7, buttons: 0, clientX: 200 })),
    () => ui.window.relayLayout.toggleSidebar(),
  ];
  for (const exit of exits) { down(); assert.equal(ui.document.querySelectorAll('.resize-shield').length, 1); exit(); clear(); }
  handle.dispatchEvent(new UIEvent('pointerdown', { pointerId: 9, button: 2 })); clear();
});

test('Files opens in the left sidebar, stays open to preview multiple files and reports failures inline', async () => {
  const ui = await browser({ filesUI: true, tabsUI: true, agentsUI: true, layoutUI: true }), chat = ui.canonical.get('project-one');
  chat.status = 'running'; chat.activeRun = { id: 'working', provider: 'codex' };
  let fail = true;
  ui.setIntercept((request, next) => {
    if (request.path === '/api/files') return response({ entries: [{ kind: 'file', name: 'app.js', path: 'app.js' }, { kind: 'file', name: 'utils.js', path: 'utils.js' }], nextOffset: null });
    if (request.path === '/api/files/preview') {
      if (fail) return response({ error: 'The file could not be read.' }, 400);
      return request.params.path === 'utils.js'
        ? response({ name: 'utils.js', kind: 'text', mime: 'text/plain', bytes: 18, text: 'export const y = 2;' })
        : response({ name: 'app.js', kind: 'text', mime: 'text/plain', bytes: 12, text: 'const x = 1;' });
    }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  const main = () => ui.$('task-list').querySelector('.task-row-main');
  assert.equal(main().querySelector('.task-row-title').textContent, 'Workspace chat');
  assert.equal(main().dataset.status, 'running');
  assert(main().querySelector('.task-row-main-icon'));
  ui.$('sidebar-tab-files').click(); await flush();
  assert.equal(ui.$('explorer').hidden, false);
  assert.equal(ui.$('sidebar-workspaces').hidden, true);
  assert.equal(ui.window.relaySidebar.active(), 'files');
  ui.document.querySelectorAll('.tree-file')[0].click(); await flush();
  assert.equal(ui.$('explorer').hidden, false); assert.equal(ui.$('files-error').hidden, false);
  assert.equal(ui.$('files-error').textContent, 'The file could not be read.');
  fail = false; ui.document.querySelectorAll('.tree-file')[0].click(); await flush();
  assert.equal(ui.$('explorer').hidden, false, 'Files sidebar stays open while previewing.');
  assert.equal(ui.$('file-preview').hidden, false);
  assert.match(ui.$('file-preview-content').textContent, /const x = 1/);
  // Selecting a second file immediately updates the preview without closing or reopening Files.
  ui.document.querySelectorAll('.tree-file')[1].click(); await flush();
  assert.equal(ui.$('explorer').hidden, false);
  assert.equal(ui.$('file-preview').hidden, false);
  assert.match(ui.$('file-preview-content').textContent, /export const y = 2/);
  assert.equal(ui.document.querySelectorAll('.tree-file')[1].getAttribute('aria-selected'), 'true');
  assert.equal(ui.document.querySelectorAll('.tree-file')[0].getAttribute('aria-selected'), 'false');
  ui.$('close-file-preview').click(); assert.equal(ui.$('file-preview').hidden, true);
  assert.equal(ui.$('explorer').hidden, false, 'Closing preview keeps the Files section open.');
  ui.$('sidebar-tab-workspaces').click(); await flush();
  assert.equal(ui.$('explorer').hidden, true);
  assert.equal(main().dataset.status, 'running');
  assert.equal(ui.document.querySelectorAll('.resize-shield').length, 0);
});

test('while a handoff is switching the button says so, and scrolled up, the way back says an offer is waiting', async () => {
  const ui = await browser(), conversation = ui.canonical.get('project-one');
  let answer; const held = new Promise(resolve => { answer = resolve; });
  ui.setIntercept((request, next) => request.path.endsWith('/handoff') ? held : next());
  const scroll = ui.$('messages-scroll'); scroll.clientHeight = 500; scroll.scrollHeight = 5000; scroll.scrollTop = 0;
  conversation.status = 'running'; conversation.activeRun = { id: 'run-one', provider: 'codex' };
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('jump-latest-text').textContent, 'Jump to latest');
  conversation.handoffOffer = { id: 'first', runId: 'run-one', from: { provider: 'codex', usedPercent: 92, window: '5-hour' }, to: { provider: 'claude', model: null, mode: 'edit', approvalPolicy: 'ask', billingSource: 'subscription', usedPercent: 20 }, task: 'Add a promo code field to checkout, then run this exact command…' };
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('jump-latest').hidden, false);
  assert.equal(ui.$('jump-latest-text').textContent, 'Handoff offer below');
  assert.equal(ui.$('handoff-accept').textContent, 'Hand off');
  assert.match(ui.$('handoff-detail').textContent, /run this exact command…”/, 'A cut task still shows that it was cut.');
  ui.$('handoff-accept').click(); await flush();
  assert.equal(ui.$('handoff-accept').textContent, 'Handing off…');
  assert.equal(ui.$('handoff-accept').disabled, true);
  assert.equal(ui.$('handoff-dismiss').disabled, true);
  conversation.handoffOffer = null; answer(response({ runId: 'run-two' }, 202)); await flush(); await flush();
  assert.equal(ui.$('handoff-offer').hidden, true);
  assert.equal(ui.$('jump-latest-text').textContent, 'Jump to latest');
});

test('the first run stopped by a limit offers to handle the next ones without asking, once, and only where it would apply', async () => {
  const stop = (conversation, id, provider = 'codex') => { conversation.status = 'incomplete'; conversation.provider = provider; conversation.lastRun = { id, provider, status: 'incomplete', errorCategory: 'quota' }; };
  const ui = await browser(), conversation = ui.canonical.get('project-one'), saved = () => ui.requests.filter(request => request.path === '/api/handoff-preferences' && request.method === 'POST').map(request => request.body);
  await ui.$('message-input'); stop(conversation, 'run-one'); await ui.window.relayUI.refresh(); await flush(); await flush();
  assert.equal(ui.$('limit-always').hidden, false, 'Offered the first time.');
  assert.equal(ui.$('continuation').hidden, false);
  assert.deepEqual(saved(), [{ limitAsked: true }], 'Being offered is remembered.');
  const sent = ui.requests.length;
  ui.$('limit-always').click(); await flush(); await flush(); await flush();
  assert.deepEqual(saved().at(-1), { automatic: true, limitAsked: true });
  assert(ui.requests.slice(sent).some(request => /\/continue/.test(request.path)), 'It continues this time as well.');

  // Offered once: a later stop doesn't ask again, whichever way it was answered.
  const later = await browser(), again = later.canonical.get('project-one');
  later.setIntercept((request, next) => request.path === '/api/handoff-preferences' ? response({ threshold: 90, automatic: false, limitAsked: true }) : next());
  stop(again, 'run-two'); await later.window.relayUI.refresh(); await flush(); await flush();
  assert.equal(later.$('limit-always').hidden, true);

  // Not with automatic handoff on or offers off, and not when the agent it would go to isn't on a subscription.
  for (const preferences of [{ threshold: 90, automatic: true, limitAsked: true }, { threshold: 0, automatic: false, limitAsked: false }]) {
    const other = await browser(), row = other.canonical.get('project-one');
    other.setIntercept((request, next) => request.path === '/api/handoff-preferences' ? response(preferences) : next());
    stop(row, 'run-three'); await other.window.relayUI.refresh(); await flush(); await flush();
    assert.equal(other.$('limit-always').hidden, true);
  }
  const api = await browser({ billingSource: 'api' }), row = api.canonical.get('project-one');
  stop(row, 'run-four'); await api.window.relayUI.refresh(); await flush(); await flush();
  assert.equal(api.$('limit-always').hidden, true);
});

test('while a limit is being handed off, the page says so instead of offering choices it may not need', async () => {
  const ui = await browser(), conversation = ui.canonical.get('project-one');
  conversation.status = 'incomplete'; conversation.lastRun = { id: 'run-one', provider: 'codex', status: 'incomplete', errorCategory: 'quota' }; conversation.limitSwitching = { provider: 'codex' };
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('continuation').hidden, true);
  assert.equal(ui.$('limit-always').hidden, true);
  assert.equal(ui.$('resume-waiting').hidden, false);
  assert.equal(ui.$('resume-waiting-text').textContent, 'Codex reached its usage limit. Finding an agent with room…');
  assert.equal(ui.$('resume-cancel').hidden, true, 'There is nothing to cancel yet.');
  conversation.limitSwitching = null; await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('resume-waiting').hidden, true);
  assert.equal(ui.$('continuation').hidden, false, 'If nothing could take over, the usual choices come back.');
  assert.equal(ui.$('resume-cancel').hidden, false);
});

test('jump to latest goes straight there from far away, and scrolls smoothly from nearby', async () => {
  const ui = await browser({ setup: true });
  const scroll = ui.$('messages-scroll'), smooth = [];
  scroll.scrollTo = options => smooth.push(options);
  scroll.clientHeight = 500; scroll.scrollHeight = 100000; scroll.scrollTop = 0;
  ui.$('jump-latest').click();
  assert.equal(scroll.scrollTop, 100000, 'Passing every turn on the way would draw them all and move the end further away.');
  assert.equal(smooth.length, 0);
  scroll.scrollHeight = 1000; scroll.scrollTop = 200;
  ui.$('jump-latest').click();
  assert.equal(smooth.length, 1);
  assert.equal(scroll.scrollTop, 200);
});

test('a link in a reply opens web addresses in the browser and reads as its name otherwise, never as raw markdown', async () => {
  const ui = await browser({ setup: true });
  ui.canonical.get('project-one').messages.push({ id: 'linked', runId: 'run-1', role: 'assistant', provider: 'gemini', text: 'Finished [#113](https://github.com/o/r/issues/113), see [notes.txt](file:///private/tmp/notes.txt) and **[bold](file:///b.txt)**.' });
  await ui.window.relayUI.refresh();
  const reply = ui.$('message-linked'), links = reply.querySelectorAll('a');
  assert.equal(reply.textContent.includes(']('), false);
  assert.deepEqual(links.map(link => [link.textContent, link.href]), [['#113', 'https://github.com/o/r/issues/113']]);
  assert.match(reply.textContent, /see notes\.txt and bold/);
  const opened = []; ui.window.relayDesktop = { ...ui.window.relayDesktop, openExternal: url => opened.push(url) };
  let prevented = false; links[0].dispatchEvent({ type: 'click', preventDefault() { prevented = true; } });
  assert.deepEqual([opened, prevented], [['https://github.com/o/r/issues/113'], true], 'A link never navigates the app itself.');
});

test('user prompts read as bubbles distinct from labelled agent replies and stay pinned above the turn they started', async () => {
  const ui = await browser({ setup: true });
  const chat = ui.canonical.get('project-one');
  chat.messages.push(
    { id: 'u1', runId: 'run-1', role: 'user', text: 'Please refactor tests and check coverage', createdAt: '2026-11-01T10:00:00Z' },
    { id: 'act1', runId: 'run-1', role: 'activity', text: '$ npm test\n12 passed' },
    { id: 'a1', runId: 'run-1', role: 'assistant', provider: 'codex', model: 'gpt-4o', text: 'I updated the test files.', createdAt: '2026-11-01T10:01:00Z' }
  );
  await ui.window.relayUI.refresh();

  const userMsg = ui.$('message-u1');
  assert(userMsg);
  assert(userMsg.classList.contains('message-user'));
  assert.equal(userMsg.dataset.runId, 'run-1');
  assert.equal(userMsg.getAttribute('aria-label'), 'Your message');
  assert.equal(userMsg.querySelector('.message-author'), null, 'A prompt bubble does not repeat a "You" heading.');

  // Jump to run navigation button on user prompt
  const jumpRun = userMsg.querySelector('.message-jump-run');
  assert(jumpRun);
  assert.match(jumpRun.textContent, /Activity/);

  // Assistant response
  const assistantMsg = ui.$('message-a1');
  assert(assistantMsg);
  assert(assistantMsg.classList.contains('message-assistant'));
  assert.equal(assistantMsg.getAttribute('aria-label'), 'Codex response');
  assert.equal(assistantMsg.querySelector('.message-author').textContent, 'Codex');
  assert.match(assistantMsg.querySelector('.message-model').textContent, /gpt-4o/);

  // The prompt and everything that answers it form one turn, so the prompt stays pinned above its results.
  const turn = userMsg.parentNode;
  assert(turn.classList.contains('turn'));
  // The run is one thread in the turn, headed once by the agent, with its steps and replies in order on its line.
  const thread = assistantMsg.parentNode.parentNode;
  assert(thread.classList.contains('run-thread'));
  assert.equal(thread.parentNode, turn);
  assert.equal(thread.dataset.runId, 'run-1');
  assert.equal(thread.querySelector('.run-thread-heading').querySelector('.message-author').textContent, 'Codex');
  assert.match(thread.querySelector('.run-thread-heading').querySelector('.message-model').textContent, /gpt-4o/, 'The heading names the model even when a step comes before the first reply.');
  const step = ui.document.querySelector('.activity-entry');
  assert.deepEqual(assistantMsg.parentNode.children.map(child => child.className.split(' ')[0]), ['activity-entry', 'message']);
  assert.equal(step.querySelector('.activity-entry-title').textContent, 'Run');
  assert.equal(ui.$('transcript-footer').parentNode === turn, true, 'Follow-up actions belong to the latest turn.');
  assert.equal(assistantMsg.querySelector('.message-jump-prompt'), null);
});

test('each step shows its target on the run’s timeline, with file changes separated and full output behind a chevron', async () => {
  const ui = await browser();
  const chat = ui.canonical.get('project-one');
  chat.messages.push(
    { id: 'u1', runId: 'run-42', role: 'user', text: 'Build project' },
    { id: 't1', runId: 'run-42', role: 'activity', text: 'File changes: [{"path":"src/index.js","kind":"modify"},{"path":"src/utils.js","kind":"add"}]' },
    { id: 't2', runId: 'run-42', role: 'activity', text: '$ npm run build\nBundled 2 modules in 42ms' },
    { id: 't3', runId: 'run-42', role: 'activity', text: 'Tool Bash auto-approved by policy.' },
    { id: 't4', runId: 'run-42', role: 'activity', text: 'Bash\n{"command":"npm test","description":"Run the unit tests"}\n12 passed' },
    { id: 't5', runId: 'run-42', role: 'activity', text: 'Edit\n{"file_path":"src/a.js","old_string":"let a = 1;","new_string":"const a = 1;"}\nThe file was updated.' },
    { id: 't6', runId: 'run-42', role: 'activity', text: 'Approval denied by the user.' }
  );
  await ui.window.relayUI.refresh();

  // Every step shows without opening anything; notes from full auto-approval add nothing and are left out.
  const entries = ui.document.querySelectorAll('.activity-entry');
  const target = entry => entry.querySelectorAll('.activity-file-row').map(row => row.querySelector('.activity-file').textContent + (row.querySelector('.activity-file-counts')?.textContent || '')).join(', ') || entry.querySelector('.activity-entry-detail')?.textContent || '';
  assert.deepEqual(entries.map(entry => [entry.querySelector('.activity-entry-title').textContent, target(entry)]), [
    ['Edit', 'src/index.js, src/utils.js'], ['Run', 'npm run build'], ['Run', 'Run the unit tests'], ['Edit', 'src/a.js+1−1'], ['You denied the request', '']
  ]);
  assert.equal(ui.document.querySelector('.activity-group'), null, 'Steps are not folded into a summary.');
  assert(entries.every(entry => entry.querySelector('.timeline-node')), 'Each step has a node on the run’s line.');
  assert(entries[4].classList.contains('activity-entry-error'));

  // The full text opens under its step, and copying takes all of it.
  const command = entries[1], toggle = command.querySelector('.activity-output-toggle'), output = command.querySelector('.activity-output');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(output.hidden, true);
  toggle.click();
  assert.equal(output.hidden, false);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(output.textContent, '$ npm run build\nBundled 2 modules in 42ms');
  assert.equal(entries[2].querySelector('.activity-output').textContent, '$ npm test\n12 passed', 'Claude’s command shows its description first, and the command with its result inside.');
  assert.equal(entries[3].querySelector('.activity-output').textContent, '- let a = 1;\n+ const a = 1;', 'An edit opens to what it changed.');
  const copy = command.querySelector('.activity-copy');
  copy.click();
  await flush();
  assert(copy.classList.contains('copied'));
  assert.equal(entries[4].querySelector('.activity-output'), null, 'A step with nothing more to show has no chevron.');
});

test('a very long stretch of steps keeps its earlier steps behind one row', async () => {
  const ui = await browser();
  const chat = ui.canonical.get('project-one');
  chat.messages.push({ id: 'u1', runId: 'run-long', role: 'user', text: 'Read everything' });
  for (let index = 0; index < 15; index++) chat.messages.push({ id: 'r' + index, runId: 'run-long', role: 'activity', text: `Read\n{"file_path":"src/file-${index}.js"}` });
  await ui.window.relayUI.refresh();
  const earlier = ui.document.querySelector('.activity-earlier');
  assert(earlier);
  assert.equal(earlier.open, false);
  assert.equal(earlier.querySelectorAll('.activity-entry').length, 9);
  assert.equal(ui.document.querySelectorAll('.activity-entry').length, 15);
  assert.match(earlier.querySelector('summary').textContent, /9 earlier steps/);
});

test('activity expansion and reading scroll position are preserved across rerenders', async () => {
  const ui = await browser();
  const chat = ui.canonical.get('project-one');
  chat.messages.push(
    { id: 'u1', runId: 'run-exp', role: 'user', text: 'Run multiple tests' },
    { id: 't1', runId: 'run-exp', role: 'activity', text: '$ npm test\nPass 1' }
  );
  await ui.window.relayUI.refresh();

  const toggle = ui.document.querySelector('.activity-output-toggle');
  toggle.click();
  assert.equal(ui.document.querySelector('.activity-output').hidden, false);

  // New message arrives and refresh triggers
  chat.messages.push({ id: 't2', runId: 'run-exp', role: 'activity', text: '$ npm test\nPass 2' });
  await ui.window.relayUI.refresh();

  // The opened output stays open across the rerender
  const refreshedPre = ui.document.querySelector('pre[data-entry-id="t1"]');
  assert(refreshedPre);
  assert.equal(refreshedPre.hidden, false);
});

test('the run’s status line is the last step of its thread, says what the agent is doing in a word, and opens to token counts', async () => {
  const ui = await browser({ insights: true });
  const c = ui.canonical.get('project-one');
  c.status = 'running';
  c.activeRun = {
    provider: 'codex',
    phase: 'tool',
    startedAt: new Date(Date.now() - 65000).toISOString(),
    lastEventAt: new Date().toISOString(),
    effectiveModel: 'gpt-4o',
    effort: 'high',
    approvalPolicy: 'auto',
    toolCount: 3,
    usage: { total: { inputTokens: 5200, outputTokens: 850, used: 12400, size: 128000 } }
  };
  c.messages.push({ id: 'u1', runId: 'run-meta', role: 'user', text: 'Refactor core modules' });
  await ui.window.relayUI.refresh();

  // Before any reply, the live run already has its thread, headed by the agent, model and effort.
  const thread = ui.$('run-progress').parentNode.parentNode;
  assert(thread.classList.contains('run-thread'));
  assert.match(thread.querySelector('.run-thread-heading').textContent, /Codex.*gpt-4o · high effort/);
  assert.equal(ui.$('run-phase').textContent, 'Running tools');
  assert.equal(ui.$('run-action').textContent, 'Working', 'The steps say what was run; the live line says what is happening.');
  assert.equal(ui.$('run-detail').textContent, '');
  assert.equal(ui.$('run-meta-summary'), null, 'The agent, model, permission setting and step count are not repeated under the line.');

  // Context window tokens distinct from allowance
  const metrics = ui.$('run-metrics');
  assert.match(metrics.textContent, /5,200 input tokens/);
  assert.match(metrics.textContent, /850 output tokens/);
  assert.match(metrics.textContent, /12,400 \/ 128,000 context tokens/);
  assert.equal(ui.$('run-details-disclosure').classList.contains('empty'), false);

  // A finished run ends its thread with how long it took.
  c.status = 'complete'; c.lastRun = { ...c.activeRun, id: 'run-meta', status: 'complete', endedAt: new Date().toISOString(), usage: null }; c.activeRun = null;
  c.messages.push({ id: 'a1', runId: 'run-meta', role: 'assistant', provider: 'codex', text: 'Done.' });
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('run-progress').parentNode, ui.$('message-a1').parentNode);
  assert.match(ui.$('run-action').textContent, /^Completed in 1m/);
  assert.equal(ui.$('run-details-disclosure').classList.contains('empty'), true, 'With nothing to show, the line does not open.');
});


test('run details expose fresh versus resumed context and actual handoff omissions', async()=>{
  const ui=await browser({insights:true}), chat=ui.canonical.get('project-one');
  chat.status='running';chat.activeRun={id:'handoff-fixture',provider:'claude',phase:'starting',startedAt:new Date().toISOString(),context:{sessionMode:'fresh',sessionReason:'cross-agent-handoff',includedMessages:20,omittedMessages:480,shortenedMessages:9,compactedActivityMessages:8}};
  await ui.window.relayUI.refresh();
  assert.match(ui.$('run-metrics').textContent,/Fresh session · shared history/);assert.match(ui.$('run-metrics').textContent,/Cross-agent handoff/);
  assert.match(ui.$('run-metrics').textContent,/20 history messages included · 480 omitted/);assert.match(ui.$('run-metrics').textContent,/8 tool logs excerpted by Codeshi/);
  chat.activeRun.context={sessionMode:'resumed',sessionReason:'same-agent-continuation',includedMessages:0,omittedMessages:0};await ui.window.relayUI.refresh();
  assert.match(ui.$('run-metrics').textContent,/Resumed native session/);assert.doesNotMatch(ui.$('run-metrics').textContent,/Cross-agent handoff|tool logs excerpted/);
});

test('run context readings distinguish consumption, envelope estimates and persistent native compactions', async () => {
  const ui = await browser({ insights: true }), c = ui.canonical.get('project-one');
  c.lastRun = { id: 'context-fixture', provider: 'codex', status: 'complete', startedAt: new Date().toISOString(), endedAt: new Date().toISOString(),
    usageMeasured: { input: 200, output: 20, cacheRead: 100, cacheWrite: null, sessionTotal: { input: 900000, output: 20000, cacheRead: 800000 } },
    contextUsage: { used: null, capacity: 200000, lastRequestInput: 12000, observedAt: '2026-11-07T00:00:00Z' },
    compactions: 2, compactionEvents: [{ observedAt: '2026-11-07T00:00:00Z' }], context: { sessionMode: 'resumed', restoredAfterCompaction: true, size: { estimatedTokens: 1500 } } };
  await ui.window.relayUI.refresh();
  const text = ui.$('run-metrics').textContent;
  assert.match(text, /This run: 200 fresh input/);
  assert.match(text, /Session total: 900,000/);
  assert.doesNotMatch(text, /Native context usage: not reported/);
  assert.match(text, /Last request input: 12,000 tokens \(provider reported; lower bound for context\)/);
  assert.match(text, /Native compactions: 2 observed/);
  assert.match(text, /Codeshi message: ≈1,500 tokens \(byte estimate; excludes native history, tools and system instructions\)/);
  assert.match(text, /Task context restored after native compaction/);
  assert.doesNotMatch(text, /900,000 \/ 200,000|450%/);
  c.lastRun.provider = 'claude';
  c.lastRun.contextUsage = { lastRequestInput: 78690, source: 'claude-last-request-input', estimated: false };
  await ui.window.relayUI.refresh();
  assert.match(ui.$('run-metrics').textContent, /Last request input: 78,690 tokens \(provider reported\)/);
  assert.doesNotMatch(ui.$('run-metrics').textContent, /not reported|full context usage unavailable|lower bound/);
});

test('Compact context and /compact preserve the draft and never submit model work', async () => {
  const ui = await browser(), c = ui.canonical.get('project-one');
  c.contextControl = { hasSession: true, used: 20000, thresholdTokens: 75000 };
  await ui.window.relayUI.refresh();
  ui.setIntercept((request, next) => {
    if (/\/compact$/.test(request.path)) { c.contextControl = { hasSession: false, pending: true, rollover: true }; return response(c); }
    return next();
  });
  ui.$('message-input').value = 'Keep this draft';
  ui.$('compact-context').click(); await flush();
  assert.equal(ui.$('compact-confirmation').open, true);
  assert.equal(ui.requests.some(request => /\/compact$/.test(request.path)), false, 'Inspection starts no work.');
  assert.match(ui.$('compact-confirm-description').textContent, /keep working.*prepare a refresh.*next message to Codex/);
  assert.equal(ui.document.activeElement, ui.$('compact-cancel'));
  ui.$('compact-confirm').click(); await flush();
  assert.equal(ui.$('compact-confirmation').open, false);
  assert.equal(ui.$('message-input').value, 'Keep this draft');
  assert.equal(ui.requests.filter(request => /\/compact$/.test(request.path)).length, 1);
  assert.equal(ui.requests.some(request => /\/(messages|continue|queue|steer)$/.test(request.path)), false);
  ui.$('compact-context').click(); await flush();
  assert.equal(ui.$('compact-confirm-title').textContent, 'Refresh scheduled');
  assert.equal(ui.$('compact-confirm').hidden, true);
  assert.equal(ui.$('compact-confirm').disabled, true);
  assert.equal(ui.$('context-meter').hidden, true, 'A scheduled refresh does not display a stale reading.');
  ui.$('compact-confirm').click(); await flush();
  assert.equal(ui.requests.filter(request => /\/compact$/.test(request.path)).length, 1, 'Inspecting a scheduled refresh cannot request it again.');
  ui.$('compact-cancel').click();
  c.contextControl = { hasSession: true, used: 10000, thresholdTokens: 75000 };
  await ui.window.relayUI.refresh();
  ui.$('message-input').value = '/compact'; ui.fire('message-input', 'input'); ui.fire('composer', 'submit'); await flush();
  assert.equal(ui.$('message-input').value, '/compact');
  ui.$('compact-confirm').click(); await flush();
  assert.equal(ui.$('message-input').value, '');
  assert.equal(ui.requests.filter(request => /\/compact$/.test(request.path)).length, 2);
  c.status = 'running'; c.canAddToRun = true; c.activeRun = { id: 'working', provider: 'codex', startedAt: new Date().toISOString() };
  await ui.window.relayUI.refresh();
  ui.$('message-input').value = '/compact'; ui.fire('message-input', 'input'); ui.$('queue-button').click(); await flush();
  ui.$('steer-button').click(); await flush();
  assert.equal(ui.requests.some(request => /\/(queue|steer)$/.test(request.path)), false);
  assert.equal(ui.$('message-input').value, '/compact');
});

test('the usage notice says what a run used and offers only what helps next, in normal and Flow', async () => {
  const watch = (notice, more = {}) => ({ runId: 'run-big', provider: 'codex', tokens: 10726923, usual: 1800000, samples: 30, partial: false, moves: [], notice: { heavy: true, moves: [], context: { used: 318000, state: 'due' }, action: null, ...notice }, ...more });
  const ui = await browser(), c = ui.canonical.get('project-one'), box = ui.$('usage-notice'), text = ui.$('usage-notice-text'), action = ui.$('usage-notice-action');
  const show = async (value, extra = {}) => { Object.assign(c, { usageWatch: value, ...extra }); await ui.window.relayUI.refresh(); };

  await ui.window.relayUI.refresh();
  assert.equal(box.hidden, true, 'Nothing to say, nothing shown.');

  await show(watch());
  assert.equal(box.hidden, false);
  assert.equal(text.textContent, 'This run used 10.7M tokens, about 6× your usual for Codex. Context reached 318K and refreshes on your next message to Codex.');
  assert.equal(action.hidden, true, 'The refresh is already coming, so nothing needs pressing.');

  await show(watch({ context: { used: 90000, state: 'large' }, action: 'compact' }));
  assert.match(text.textContent, /Context is 90K, and each step re-reads it\.$/);
  assert.equal(action.hidden, false);
  assert.equal(action.textContent, 'Compact');
  action.click(); await flush();
  assert.equal(ui.$('compact-confirmation').open, false, 'The compact panel needs a session to act on.');
  c.contextControl = { hasSession: true, used: 90000, thresholdTokens: 120000 };
  await ui.window.relayUI.refresh();
  action.click(); await flush();
  assert.equal(ui.$('compact-confirmation').open, true);
  assert.equal(ui.requests.some(request => /\/compact$/.test(request.path)), false, 'Opening it starts nothing.');
  ui.$('compact-confirmation').close();

  await show(watch({ context: { used: 90000, state: 'large' }, action: 'compact' }, { provider: 'claude' }));
  assert.equal(action.hidden, true, 'Compact acts on the selected agent, which is not the one this is about.');
  assert.match(text.textContent, /your usual for Claude/);

  await show(watch({ heavy: false, context: { used: 12000, state: 'small' }, moves: [{ label: '5-hour', from: 34, to: 52, points: 18, near: false }, { label: 'Weekly', from: 20, to: 23, points: 3, near: false }] }));
  assert.equal(text.textContent, 'Codex’s 5-hour allowance went from 34% to 52% while this ran.');
  assert.match(box.title, /all use of this account/, 'A limit reading is never presented as what the run alone cost.');

  await show(watch({ heavy: false, context: { used: null, state: 'small' }, moves: [{ label: 'Weekly', from: 79, to: 81, points: 2, near: true }] }));
  assert.equal(text.textContent, 'Codex’s weekly allowance reached 81%.');

  await show(watch({ moves: [{ label: '5-hour', from: 19, to: 71, points: 52, near: false }] }));
  assert.equal(text.textContent, 'This run used 10.7M tokens, about 6× your usual for Codex. Its 5-hour allowance went from 19% to 71%. Context reached 318K and refreshes on your next message to Codex.');

  await show(watch({ moves: [{ label: '5-hour', from: 19, to: 71, points: 52, near: false }], context: { used: null, state: 'small' } }, { tokens: 24000000, usual: null }));
  assert.equal(text.textContent, 'This run used 24M tokens, a lot for one run. Codex’s 5-hour allowance went from 19% to 71%.');

  await show(watch({ context: { used: null, state: 'scheduled' } }, { tokens: 24000000, usual: null, partial: true }));
  assert.equal(text.textContent, 'This run used at least 24M tokens, a lot for one run. A context refresh is set for your next message to Codex.');

  await show(watch(), { status: 'running', activeRun: { id: 'next', provider: 'codex', startedAt: new Date().toISOString() } });
  assert.equal(box.hidden, true, 'A new run replaces it.');
  await show(watch(), { status: 'complete', activeRun: null });
  assert.equal(box.hidden, false);

  ui.$('usage-notice-dismiss').click(); await flush();
  assert.equal(box.hidden, true);
  assert.equal(ui.document.activeElement, ui.$('message-input'));
  await ui.window.relayUI.refresh();
  assert.equal(box.hidden, true, 'Dismissing it stays dismissed for that run.');
  await show(watch({}, { runId: 'run-later' }));
  assert.equal(box.hidden, false, 'A later run can still speak up.');
});

test('in Flow the usage notice can switch to Saver, keeping the other routing choices', async () => {
  const ui = await browser({ flowUI: true, layoutUI: true }), c = ui.canonical.get('project-one'), choices = [];
  ui.setIntercept((request, next) => {
    if (request.path.endsWith('/routing')) { choices.push(request.body); c.routing = request.body; c.usageWatch.notice.action = null; return response(c); }
    return next();
  });
  c.routing = { mode: 'smart', allowApi: true, check: true };
  c.usageWatch = { runId: 'run-big', provider: 'codex', tokens: 10726923, usual: 1800000, samples: 30, partial: false, moves: [], notice: { heavy: true, moves: [], context: { used: 318000, state: 'due' }, action: 'saver' } };
  await ui.window.relayUI.refresh();
  const action = ui.$('usage-notice-action');
  assert.equal(ui.$('usage-notice').hidden, false);
  assert.equal(action.textContent, 'Use Saver');
  action.click(); await flush();
  assert.deepEqual(choices.at(-1), { mode: 'saver', allowApi: true, check: true, executionRevision: 0 });
  assert.equal(action.hidden, true, 'Once it is on, there is nothing left to offer.');
  assert.equal(ui.$('usage-notice').hidden, false, 'What the run used is still worth reading.');
});

test('run details keep the total, what is usual and how each limit moved', async () => {
  const ui = await browser({ insights: true }), c = ui.canonical.get('project-one');
  c.lastRun = { id: 'run-big', provider: 'claude', status: 'complete', startedAt: new Date().toISOString(), endedAt: new Date().toISOString(), usageMeasured: { input: 108, cacheRead: 10408077, cacheWrite: 318388, output: 350 } };
  c.usageWatch = { runId: 'run-big', provider: 'claude', tokens: 10726923, usual: 1800000, samples: 30, partial: false, moves: [{ label: '5-hour', from: 34, to: 52, points: 18, near: false }], notice: null };
  await ui.window.relayUI.refresh();
  const metrics = ui.$('run-metrics').textContent;
  assert.match(metrics, new RegExp(`Total: ${(10726923).toLocaleString()} tokens · usual for Claude: about ${(1800000).toLocaleString()} a run, from your last 30 runs`));
  assert.match(metrics, /5-hour allowance: 34% → 52% while this ran · account-wide, including other clients/);
});

test('the compact control stays icon-only in every state and explains automatic refresh in both modes', async () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.equal([...html.matchAll(/id="compact-context"/g)].length, 1);
  const control = html.match(/<button id="compact-context"[^>]*>([\s\S]*?)<\/button>/)[1];
  assert.match(control, /class="icon context-compact-glyph"/);
  assert.match(control, /class="icon context-compact-check"/);
  assert.equal(control.replace(/<[^>]*>/g, '').trim(), '', 'The composer control never displays a status label.');
  assert.doesNotMatch(html, /context-meter-track|context-limit-notice/, 'There is no ambiguous composer ring or duplicate warning.');
  const panel = html.match(/<dialog id="compact-confirmation"[^>]*>([\s\S]*?)<\/dialog>/)[1];
  assert.match(panel, /Your chat and draft stay saved/);
  assert.match(panel, /task brief.*decisions, recent work and project files/);
  assert.doesNotMatch(panel, /Older details|leave the agent’s active context/);
  const ui = await browser({ flowUI: true, layoutUI: true }), c = ui.canonical.get('project-one');
  c.contextControl = { hasSession: true, used: 20000, thresholdTokens: 75000 };
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('compact-context').dataset.meterState, 'known');
  assert.match(ui.$('compact-context').getAttribute('aria-label'), /Current context/);
  assert.equal(ui.$('compact-context').getAttribute('aria-busy'), 'false');
  for (const routed of [false, true]) {
    c.contextControl = { hasSession: true, legacy: true, used: null, thresholdTokens: 75000, rollover: true };
    c.routing = routed ? { mode: 'smart', allowApi: false, check: false } : null;
    await ui.window.relayUI.refresh(); await flush();
    assert.equal(ui.$('compact-context').hidden, false);
    assert.equal(ui.$('compact-context').disabled, false);
    assert.equal(ui.$('compact-context').dataset.meterState, 'due');
    assert.match(ui.$('compact-context').getAttribute('aria-label'), /Refresh on next send/);
    ui.$('compact-context').click(); await flush();
    assert.match(ui.$('compact-confirm-description').textContent, /refresh automatically.*next message to Codex/);
    if (routed) assert.doesNotMatch(ui.$('compact-confirm-note').textContent, /Settings → General → Context limit/);
    else assert.match(ui.$('compact-confirm-note').textContent, /Change the refresh limit in Settings → General → Context limit/);
    assert.equal(ui.$('compact-confirm').hidden, true, 'An automatic refresh needs no redundant manual action.');
    assert.equal(ui.$('compact-context-reading').hidden, true);
    ui.$('compact-cancel').click();
  }
});

test('compact details label the refresh signal honestly and update during work without interrupting it', async () => {
  const ui = await browser(), c = ui.canonical.get('project-one');
  c.contextControl = { hasSession: true, used: 37500, thresholdTokens: 75000, estimated: true };
  await ui.window.relayUI.refresh();
  const button = ui.$('compact-context'), meter = ui.$('context-meter');
  button.click(); await flush();
  assert.equal(meter.getAttribute('aria-valuenow'), '50');
  assert.match(meter.getAttribute('aria-valuetext'), /50% of the automatic refresh target.*not the model/);
  assert.equal(ui.$('compact-reading-label').textContent, 'Estimated context');
  assert.equal(ui.$('compact-reading-value').textContent, '37,500 tokens');
  Object.assign(c.contextControl, { source: 'claude-last-request-input', estimated: false, cacheWarm: true, adaptive: true, thresholdTokens: 120000 });
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('compact-reading-label').textContent, 'Last request input');
  assert.equal(ui.$('compact-target-value').textContent, '120,000 tokens');
  assert.match(ui.$('compact-confirm-note').textContent, /Recent activity allows a higher refresh target/);
  assert.equal(ui.$('compact-seed-line').hidden, true, 'No seed is shown until a session records one.');
  assert.equal(ui.$('compact-repeat-note').hidden, true);
  // The seed is Codeshi's own first envelope, shown apart from the provider reading; a streak of quick refreshes is explained (#85).
  Object.assign(c.contextControl, { seed: { bytes: 190000, estimatedTokens: 47500 }, turns: 1, repeatedRefresh: { count: 2, current: true, cause: 'large-seed', explanation: 'The task brief alone was about 47,500 tokens, 63% of the 75,000 tokens target.' } });
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('compact-seed-line').hidden, false);
  assert.equal(ui.$('compact-seed-value').textContent, 'about 47,500 tokens · 1 turn so far');
  assert.match(ui.$('compact-seed-line').title, /190,000 bytes.*Not the provider's reading/);
  assert.equal(ui.$('compact-repeat-note').hidden, false);
  assert.match(ui.$('compact-repeat-note').textContent, /^This fresh session is already near its target, the second time in a row\. The task brief alone was about 47,500 tokens/);
  Object.assign(c.contextControl, { repeatedRefresh: { count: 1, current: false, cause: 'turn-growth', explanation: 'Growth.' } });
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('compact-repeat-note').textContent, 'The last fresh session needed another refresh. Growth.');
  c.contextControl.repeatedRefresh = null; delete c.contextControl.seed;
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('compact-repeat-note').hidden, true); assert.equal(ui.$('compact-seed-line').hidden, true);
  c.contextControl.adaptive = false;
  await ui.window.relayUI.refresh();
  assert.doesNotMatch(ui.$('compact-confirm-note').textContent, /Recent activity/);
  ui.$('message-input').value = 'Keep this draft';
  c.status = 'running'; c.activeRun = { id: 'context-run', provider: 'codex', startedAt: new Date().toISOString() };
  Object.assign(c.contextControl, { thresholdTokens: 75000, used: 71250 });
  await ui.window.relayUI.refresh();
  assert.equal(button.dataset.nearLimit, 'true');
  assert.equal(button.dataset.meterState, 'near');
  assert.match(button.getAttribute('aria-label'), /Refresh soon/);
  assert.equal(button.disabled, false, 'Context can be inspected during work.');
  assert.equal(ui.$('compact-confirm').disabled, true, 'A running agent cannot be reset.');
  assert.match(ui.$('compact-confirm-note').textContent, /current run keeps its context/);
  assert.equal(ui.$('message-input').value, 'Keep this draft');
  c.activeRun.phase = 'compacting';
  await ui.window.relayUI.refresh();
  assert.equal(button.dataset.meterState, 'native');
  assert.match(button.getAttribute('aria-label'), /Organizing context/);
  assert.equal(button.getAttribute('aria-busy'), 'true');
  assert.equal(meter.hidden, true);
  assert.equal(ui.$('compact-confirm').hidden, true);
  c.status = 'complete'; c.activeRun = null;
  c.contextControl = { hasSession: true, used: 90000, thresholdTokens: 75000, rollover: true };
  await ui.window.relayUI.refresh();
  assert.equal(meter.getAttribute('aria-valuenow'), '100');
  assert.equal(ui.$('compact-confirm').hidden, true);
  c.contextControl = { hasSession: true, used: 1000, thresholdTokens: 75000, estimated: true };
  await ui.window.relayUI.refresh();
  assert.equal(meter.getAttribute('aria-valuenow'), '1');
  assert.equal(button.dataset.meterState, 'known');
  assert.equal(button.getAttribute('aria-busy'), 'false');
  assert.equal(ui.$('compact-confirm').disabled, false, 'A new session restores the optional manual action.');
});

test('compact context hides redundant actions for fresh agents and handles unknown readings or automation off', async () => {
  const ui = await browser(), c = ui.canonical.get('project-one');
  const button = ui.$('compact-context'), meter = ui.$('context-meter');
  c.contextControl = { hasSession: false, used: null, thresholdTokens: 75000 };
  await ui.window.relayUI.refresh();
  assert.equal(button.hidden, true);
  ui.$('message-input').value = '/compact'; ui.fire('composer', 'submit'); await flush();
  assert.equal(ui.$('compact-confirmation').open, false);
  assert.match(ui.$('notice-text').textContent, /no session to compact/);
  for (const used of [null, -1]) {
    c.contextControl = { hasSession: true, used, thresholdTokens: 75000 }; await ui.window.relayUI.refresh();
    button.click(); await flush();
    assert.equal(button.hidden, false);
    assert.equal(meter.hidden, true);
    assert.equal(meter.getAttribute('aria-valuenow'), null);
    assert.equal(ui.$('compact-context-reading').hidden, true);
    assert.equal(ui.$('compact-confirm-title').textContent, 'Context size unavailable');
    ui.$('compact-cancel').click();
  }
  c.contextControl = { hasSession: true, used: 90000, thresholdTokens: null };
  await ui.window.relayUI.refresh();
  button.click(); await flush();
  assert.equal(ui.$('compact-confirm-title').textContent, 'Automatic refresh is off');
  assert.equal(ui.$('compact-confirm').disabled, false);
  assert.equal(ui.$('compact-target-line').hidden, true);
  ui.$('compact-cancel').click();
  for (const provider of ['gemini', 'codex']) {
    c.provider = provider;
    if (provider === 'codex') ui.state().localSelections['project-one'] = { model: 'local-test' };
    await ui.window.relayUI.refresh();
    assert.equal(button.hidden, true, 'Agents that start fresh each turn do not offer redundant compaction.');
  }
});

test('compact confirmation can be cancelled and refuses a changed chat or a newly busy agent', async () => {
  const ui = await browser(), c = ui.canonical.get('project-one');
  c.contextControl = { hasSession: true };
  await ui.window.relayUI.refresh();
  ui.$('message-input').value = '/compact'; ui.fire('composer', 'submit'); await flush();
  ui.$('compact-cancel').click(); await flush();
  assert.equal(ui.$('message-input').value, '/compact');
  assert.equal(ui.document.activeElement, ui.$('message-input'));
  assert.equal(ui.requests.some(request => /\/compact$/.test(request.path)), false);
  ui.$('compact-context').click(); await flush();
  ui.state().provider = 'claude';
  ui.$('compact-confirm').click(); await flush();
  assert.equal(ui.requests.some(request => /\/compact$/.test(request.path)), false);
  assert.match(ui.$('notice-text').textContent, /chat or agent changed/);
  ui.state().provider = 'codex';
  ui.$('compact-context').click(); await flush();
  c.status = 'running'; c.activeRun = { id: 'started-elsewhere', provider: 'codex', startedAt: new Date().toISOString() };
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('compact-confirm').disabled, true);
  ui.$('compact-confirm').click(); await flush();
  assert.equal(ui.requests.some(request => /\/compact$/.test(request.path)), false);
  ui.$('compact-cancel').click();
  ui.$('compact-context').click(); await flush();
  assert.equal(ui.$('compact-confirmation').open, true, 'Inspection is still available while running.');
});

test('a failed confirmed refresh preserves the draft and reports the error', async () => {
  const ui = await browser(), c = ui.canonical.get('project-one');
  c.contextControl = { hasSession: true };
  await ui.window.relayUI.refresh();
  ui.setIntercept((request, next) => /\/compact$/.test(request.path) ? response({ error: 'The journal could not be saved.' }, 503) : next());
  ui.$('message-input').value = '/compact'; ui.fire('composer', 'submit'); await flush();
  ui.$('compact-confirm').click(); await flush();
  assert.equal(ui.$('message-input').value, '/compact');
  assert.match(ui.$('notice-text').textContent, /journal could not be saved/);
  assert.equal(ui.$('compact-context').disabled, false);
});

test('Normal context settings save custom limits and the near-limit indicator labels estimates', async () => {
  const ui = await browser({ workbench: true }), c = ui.canonical.get('project-one');
  await ui.window.relaySettings.open('general'); await flush();
  const limit = ui.$('settings-context-limit');
  assert.equal(limit.value, 'auto');
  limit.value = 'custom'; limit.dispatchEvent(new UIEvent('change'));
  const custom = ui.$('settings-context-custom'); custom.value = '64000'; custom.dispatchEvent(new UIEvent('change')); await flush();
  assert(ui.requests.some(request => request.path === '/api/preferences' && request.body?.contextLimit === 64000));
  assert.equal(ui.requests.some(request => /\/(messages|continue)$/.test(request.path)), false);
  ui.window.relaySettings.close();
  c.contextControl = { near: true, used: 65000, thresholdTokens: 64000, estimated: true, rollover: true };
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('compact-context').dataset.meterState, 'due');
  assert.match(ui.$('compact-context').getAttribute('aria-label'), /Refresh on next send/);
  ui.$('compact-context').click(); await flush();
  assert.equal(ui.$('compact-reading-label').textContent, 'Estimated context');
  assert.equal(ui.$('compact-target-value').textContent, '64,000 tokens');
  assert.equal(ui.$('compact-reading-value').textContent, '65,000 tokens');
});

test('after a usage limit the task can wait for a reset without raising access, shows the wait and can cancel it', async () => {
  const ui = await browser(), conversation = ui.canonical.get('project-one');
  const response = (body, status = 200) => ({ status, ok: status < 400, json: async () => body, text: async () => JSON.stringify(body) });
  ui.setIntercept((request, next) => {
    if (!request.path.endsWith('/resume')) return next();
    if (request.body.cancel) { conversation.resume = null; return response(conversation); }
    conversation.resume = { id: 'wait-one', providers: request.body.providers, mode: request.body.mode, approvalPolicy: request.body.approvalPolicy, agents: { codex: { limited: true, resetsAt: '2026-11-02T22:23:00.000Z' }, claude: { limited: true, resetsAt: null } } };
    return response(conversation);
  });
  conversation.status = 'incomplete'; conversation.lastRun = { provider: 'codex', errorCategory: 'quota' };
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('resume-button').hidden, false); assert.equal(ui.$('resume-waiting').hidden, true);

  // With full auto-approval on, the person chooses whether it applies while they are away.
  ui.state().approvalPolicy = 'auto'; ui.state().mode = 'edit';
  ui.$('resume-button').click(); await flush();
  assert.equal(ui.$('resume-choice').hidden, false); assert.equal(ui.$('resume-button').hidden, true);
  assert.equal(ui.requests.filter(request => request.path.endsWith('/resume')).length, 0, 'Nothing is scheduled before the choice.');
  ui.$('resume-ask').click(); await flush();
  const scheduled = ui.requests.filter(request => request.path.endsWith('/resume'));
  assert.equal(scheduled.length, 1); assert.equal(scheduled[0].body.approvalPolicy, 'ask'); assert.equal(scheduled[0].body.mode, 'edit');
  assert.equal(scheduled[0].body.providers[0], 'codex', 'The agent that stopped is tried first.');

  assert.equal(ui.$('resume-waiting').hidden, false); assert.equal(ui.$('continuation').hidden, true);
  assert.match(ui.$('resume-waiting-text').textContent, /Codex \(resets .+\)/); assert.match(ui.$('resume-waiting-text').textContent, /checking every 10 min/);
  assert.match(ui.$('resume-waiting-text').textContent, /asks before changes/);
  assert.equal(ui.$('conversation-state').textContent, 'Waiting for reset');

  ui.$('resume-cancel').click(); await flush();
  assert.equal(ui.requests.filter(request => request.path.endsWith('/resume')).at(-1).body.cancel, true);
  assert.equal(ui.$('resume-waiting').hidden, true); assert.equal(ui.$('continuation').hidden, false);
});

test('after a model’s own limit, Continue suggests another model of the same agent, and a switch within the agent names both models (#198)', async () => {
  const ui = await browser({ insights: true, modelPickerUI: true }), conversation = ui.canonical.get('project-one');
  conversation.status = 'incomplete'; conversation.lastRun = { id: 'run-sol', provider: 'codex', model: 'gpt-6.1-sol', errorCategory: 'quota' };
  conversation.limitSuggestion = { runId: 'run-sol', provider: 'codex', model: 'gpt-6.1-terra', modelName: 'GPT-6.1 Terra', effort: null, billingSource: 'subscription', from: { model: 'gpt-6.1-sol', modelName: 'GPT-6.1 Sol' } };
  await ui.window.relayUI.refresh(); await flush();
  assert.match(ui.$('continue-button').textContent, /^Continue with Codex · GPT-6\.1 Terra/, 'The same agent first, on the model with room.');
  assert.equal(ui.$('continuation-text').textContent, 'GPT-6.1 Sol reached its usage limit. GPT-6.1 Terra still has room.');
  ui.$('continue-button').click(); await flush(); await flush(); await flush();
  const continued = ui.requests.filter(request => request.path.endsWith('/continue'));
  assert.equal(continued.length, 1); assert.equal(continued[0].body.provider, 'codex'); assert.equal(continued[0].body.model, 'gpt-6.1-terra', 'Continue runs on the suggested model.');
  // A suggestion for an earlier run is not this one's.
  conversation.lastRun = { id: 'run-other', provider: 'codex', errorCategory: 'quota' }; conversation.status = 'incomplete';
  await ui.window.relayUI.refresh(); await flush();
  assert.doesNotMatch(ui.$('continue-button').textContent, /Terra/);

  conversation.status = 'running'; conversation.activeRun = { id: 'run-two', provider: 'codex' };
  conversation.handoffOffer = { id: 'within', runId: 'run-two', from: { provider: 'codex', model: 'gpt-6.1-sol', modelName: 'GPT-6.1 Sol', usedPercent: 99, window: 'Weekly · Sol' }, to: { provider: 'codex', model: 'gpt-6.1-terra', modelName: 'GPT-6.1 Terra', mode: 'edit', approvalPolicy: 'ask', billingSource: 'subscription', usedPercent: 20, quota: 'ok' }, task: 'Build the feature', queue: null };
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('handoff-title').textContent, 'GPT-6.1 Sol has used 99% of its Weekly · Sol limit.', 'The model is named, not only the agent.');
  assert.match(ui.$('handoff-detail').textContent, /^Switch to GPT-6\.1 Terra \(subscription\), another Codex model with room, to continue “Build the feature”\. Can edit files/);
  assert.equal(ui.$('handoff-accept').textContent, 'Switch model');
});

test('after a usage limit any agent and model can continue the task, including the one that stopped', async () => {
  const ui = await browser({ insights: true, modelPickerUI: true }), conversation = ui.canonical.get('project-one');
  conversation.status = 'incomplete'; conversation.lastRun = { provider: 'codex', errorCategory: 'quota' };
  await ui.window.relayUI.refresh(); await flush();
  assert.match(ui.$('continue-button').textContent, /^Continue with Claude/, 'The suggestion avoids the agent that stopped.');
  assert.equal(ui.$('continue-choose').disabled, false);

  ui.$('continue-choose').click(); await flush();
  assert.equal(ui.$('picker-title').hidden, false); assert.equal(ui.$('picker-title').textContent, 'Continue with…');
  assert(!ui.$('picker-models').querySelectorAll('.picker-section').some(section => section.textContent.includes('Local')), 'Local models keep their own Continue locally flow.');
  const sections = ui.$('picker-models').querySelectorAll('.picker-section').map(section => section.textContent);
  assert.match(sections[0], /Claude/, 'The suggested agent is listed first.');

  // Choosing Codex and a specific model continues with exactly that, even though Codex reached the limit.
  const codexHeader = ui.$('picker-models').querySelectorAll('.picker-section').find(section => section.textContent.includes('Codex'));
  const children = ui.$('picker-models').children, start = children.indexOf(codexHeader), next = children.findIndex((child, index) => index > start && child.classList.contains('picker-section'));
  const choice = children.slice(start + 1, next < 0 ? undefined : next).find(child => child.textContent.includes('Model One'));
  assert(choice, 'Codex lists its models in its own section.'); choice.click(); await flush(); await flush();
  const continued = ui.requests.filter(request => request.path.endsWith('/continue'));
  assert.equal(continued.length, 1); assert.equal(continued[0].body.provider, 'codex'); assert.equal(continued[0].body.model, 'gpt-6.1-sol');
});

test('an approval with an exact scope can be allowed for the run or remembered for the workspace, and remembered approvals can be revoked',async()=>{
  const ui=await browser({workbench:true}),conversation=ui.canonical.get('project-one'),answers=[],permissionRequests=[];
  let rules=[{id:'rule-one',provider:'codex',kind:'command',label:'npm test',uses:3}];
  ui.setIntercept((request,next)=>{
    if(request.path.endsWith('/approval')){answers.push(request.body);conversation.pendingApprovals=[];return response({resolved:true});}
    if(request.path==='/api/permissions'){permissionRequests.push(request);if(request.body?.revoke)rules=rules.filter(rule=>rule.id!==request.body.revoke);return response({rules});}
    return next();
  });
  conversation.status='running';conversation.activeRun={id:'run-one',provider:'codex'};
  conversation.pendingApprovals=[{id:'scoped',runId:'run-one',provider:'codex',kind:'command',command:'npm test',scope:{kind:'command',label:'npm test',key:'k'}},{id:'plain',runId:'run-one',provider:'codex',kind:'fileChange'}];
  await ui.window.relayUI.refresh();
  const cards=ui.$('pending-approvals').querySelectorAll('article');
  assert(cards[0].querySelector('.approval-more'),'An action with an exact scope offers more ways to allow it.');
  assert.equal(cards[1].querySelector('.approval-more'),null,'An action without one can only be allowed once.');
  const menu=cards[0].querySelector('.approval-scope-menu');assert.equal(menu.hidden,true);
  cards[0].querySelector('.approval-more').click();assert.equal(menu.hidden,false);
  const options=menu.querySelectorAll('button');assert.match(options[0].textContent,/Allow for this run.*npm test/);assert.match(options[1].textContent,/Always allow in this workspace.*npm test/);
  options[1].click();await flush();
  assert.deepEqual(answers,[{runId:'run-one',approvalId:'scoped',allow:true,remember:'workspace'}]);

  ui.window.relayUI.commands['workspace-settings']();await flush();
  const listed=ui.$('workspace-permission-list').querySelectorAll('li');assert.equal(listed.length,1);assert.match(listed[0].textContent,/npm test/);assert.match(listed[0].textContent,/used 3 times/);
  assert.equal(ui.$('workspace-permissions-empty').hidden,true);
  listed[0].querySelector('button').click();await flush();
  assert.deepEqual(permissionRequests.at(-1).body,{revoke:'rule-one'});
  assert.deepEqual(permissionRequests.map(request=>request.projectId),['project-one','project-one'],'Rules are read and revoked for that workspace.');
  assert.equal(ui.$('workspace-permission-list').querySelectorAll('li').length,0);assert.equal(ui.$('workspace-permissions-empty').hidden,false);
});

test('a workspace waiting for approval shows its count in the sidebar, and opening the alert focuses that exact request',async()=>{
  const ui=await browser({workbench:true,moreProjects:true});
  ui.projects[1].pendingApprovals=2;await ui.window.relayUI.refreshProjects();await flush();
  const row=()=>ui.document.querySelectorAll('.workspace-item').find(item=>item.dataset.projectId==='project-two');
  assert.equal(row().querySelector('.workspace-approval-badge').textContent,'2');assert.match(row().textContent,/2 waiting for approval/);
  const other=ui.canonical.get('project-two');other.status='running';other.activeRun={id:'run-two',provider:'claude'};
  other.pendingApprovals=[{id:'first',runId:'run-two',provider:'claude',kind:'Bash',command:'npm install'},{id:'second',runId:'run-two',provider:'claude',kind:'Bash',command:'npm publish'}];
  const answered=()=>ui.requests.filter(request=>request.path.endsWith('/approval')).length;
  assert.equal(await ui.window.relayUI.commands['open-approval']({projectId:'project-two',approvalId:'second'}),true);await flush();
  assert.equal(ui.state().projectId,'project-two');
  const focused=ui.document.activeElement;assert.equal(focused?.dataset?.approvalId,'second','The exact request is focused.');
  assert.equal(answered(),0,'Opening an alert never answers it.');
  assert.equal(await ui.window.relayUI.commands['open-approval']({projectId:'missing'}),false);
});

test('while work runs, a message joins the queue with the current settings, and the queue can be reordered, edited, removed and resumed',async()=>{
  const ui=await browser({modelPickerUI:true,insights:true}),conversation=ui.canonical.get('project-one'),actions=[];
  ui.setIntercept((request,next)=>{
    if(!request.path.endsWith('/queue'))return next();
    const body=request.body;actions.push(body);
    if(body.action==='add')conversation.queue=[...(conversation.queue||[]),{id:'q'+(conversation.queue||[]).length,text:body.text,provider:body.provider,model:body.model,effort:body.effort,mode:body.mode,approvalPolicy:body.approvalPolicy,attachments:[],...(body.routing?{routing:body.routing}:{})}];
    if(body.action==='update'){
      conversation.queue=conversation.queue.map(item=>{
        if(item.id!==body.id)return item;
        const updated={...item,text:body.text};
        if('model' in body)updated.model=body.model;
        if('effort' in body)updated.effort=body.effort;
        if(item.routing && body.model!==undefined && body.model!==item.model)delete updated.routing;
        return updated;
      });
    }
    if(body.action==='remove')conversation.queue=conversation.queue.filter(item=>item.id!==body.id);
    if(body.action==='resume')conversation.queuePaused=null;
    return response(conversation);
  });
  conversation.status='running';conversation.activeRun={id:'run-one',provider:'codex'};await ui.window.relayUI.refresh();
  assert.equal(ui.$('queue-button').hidden,false);assert.equal(ui.$('send-button').hidden,true);assert.match(ui.$('message-input').placeholder,/queue/);
  assert.equal(ui.$('model-picker-button').disabled,false,'Model picker button is usable while running');
  assert.equal(ui.$('model-select').disabled,false,'Model select is usable while running');
  await ui.window.relayModelPicker.preload(); await flush();
  ui.$('model-picker-button').click(); await flush();
  const pickerModels = ui.$('picker-models').querySelectorAll('.model-choice');
  assert.equal(pickerModels.length > 0, true, 'Model picker renders model options while running');
  const runningModel = pickerModels.find(item => !item.disabled && item.textContent.includes('Model One'));
  assert(runningModel, 'Running agent models are selectable');
  const otherAgentModel = pickerModels.find(item => item.disabled);
  assert(otherAgentModel, 'Other agent models are disabled while a run is active');
  runningModel.click(); await flush();
  assert.equal(ui.state().model, 'gpt-6.1-sol');
  await ui.window.relayUI.setConfiguration({model:'gpt-6.1-sol',effort:'high'});
  ui.$('message-input').value='Then update the changelog';ui.fire('message-input','input');
  ui.$('message-input').dispatchEvent(new UIEvent('keydown',{key:'Enter'}));await flush();await flush();
  assert.equal(actions[0].action,'add');assert.equal(actions[0].text,'Then update the changelog');assert.equal(actions[0].provider,'codex');assert.equal(actions[0].model,'gpt-6.1-sol');assert.equal(actions[0].effort,'high');assert.equal(actions[0].mode,ui.state().mode);
  assert.equal(ui.$('message-input').value,'','The message box clears once the prompt is queued.');
  assert.equal(ui.requests.filter(request=>request.path.endsWith('/messages')).length,0,'Nothing is sent while the run works.');
  conversation.queue.push({id:'q1',text:'And run the tests',provider:'claude',mode:'read',approvalPolicy:'ask',attachments:[]});await ui.window.relayUI.refresh();
  assert.equal(ui.$('prompt-queue').hidden,false);assert.match(ui.$('prompt-queue-title').textContent,/Up next · 2/);
  const items=ui.$('prompt-queue-list').querySelectorAll('li');assert.equal(items.length,2);
  assert.match(items[0].textContent,/Codex · Model One · high effort · Can edit files/,'Queue row shows model and effort level');
  assert.match(items[1].textContent,/Claude · Read only · asks before changes/);
  assert.equal(items[0].querySelector('.queue-up'),null,'The queue reorders with one grip, not up and down arrows.');
  assert.equal(items[1].querySelector('.queue-drag').draggable,true,'Each queued prompt has a drag grip.');
  // Drag the second prompt onto the top half of the first: it lands above it.
  let moves=actions.length;
  items[1].querySelector('.queue-drag').dispatchEvent(new UIEvent('dragstart',{dataTransfer:{setData(){},setDragImage(){}}}));
  items[0].bounds={left:0,top:100,right:200,bottom:140,width:200,height:40};
  const over=new UIEvent('dragover',{clientY:105,dataTransfer:{}});items[0].dispatchEvent(over);assert.equal(over.defaultPrevented,true);assert.match(items[0].className,/drop-before/,'A line shows where the prompt will land.');
  items[0].dispatchEvent(new UIEvent('drop',{clientY:105,stopPropagation(){}}));await flush();assert.deepEqual(actions.at(-1),{action:'move',id:'q1',index:0});
  // Dropping a prompt back where it was changes nothing.
  moves=actions.length;const again=ui.$('prompt-queue-list').querySelectorAll('li');
  again[0].querySelector('.queue-drag').dispatchEvent(new UIEvent('dragstart',{}));again[0].bounds={left:0,top:100,right:200,bottom:140,width:200,height:40};
  again[0].dispatchEvent(new UIEvent('drop',{clientY:135,stopPropagation(){}}));await flush();assert.equal(actions.length,moves,'Dropping a prompt on its own place sends no move.');
  // The keyboard moves it too: Down on the first grip.
  ui.$('prompt-queue-list').querySelectorAll('li')[0].querySelector('.queue-drag').dispatchEvent(new UIEvent('keydown',{key:'ArrowDown'}));await flush();
  assert.equal(actions.length,moves+1);assert.equal(actions.at(-1).action,'move');assert.equal(actions.at(-1).index,1);
  ui.$('prompt-queue-list').querySelectorAll('li')[0].querySelector('.queue-edit').click();
  const editor=ui.$('prompt-queue-list').querySelector('textarea');editor.value='Then update the changelog for 0.14';
  const modelSelect=ui.$('prompt-queue-list').querySelector('.prompt-queue-model');
  const effortSelect=ui.$('prompt-queue-list').querySelector('.prompt-queue-effort');
  assert.equal(modelSelect.value,'gpt-6.1-sol');
  assert.equal(effortSelect.value,'high');
  modelSelect.value='gpt-6-sol';
  modelSelect.dispatchEvent(new UIEvent('change'));
  assert.equal(effortSelect.disabled,false);
  effortSelect.value='low';
  ui.$('prompt-queue-list').querySelectorAll('button').find(button=>button.textContent==='Save').click();await flush();
  assert.deepEqual(actions.at(-1),{action:'update',id:'q0',text:'Then update the changelog for 0.14',model:'gpt-6-sol',effort:'low'});
  ui.$('prompt-queue-list').querySelectorAll('li')[1].querySelector('.queue-remove').click();await flush();assert.equal(actions.at(-1).action,'remove');
  conversation.queuePaused={reason:'You stopped the run.'};await ui.window.relayUI.refresh();
  assert.equal(ui.$('prompt-queue-paused').hidden,false);assert.match(ui.$('prompt-queue-paused').textContent,/You stopped the run/);assert.equal(ui.$('prompt-queue-toggle').textContent,'Resume queue');
  ui.$('prompt-queue-toggle').click();await flush();assert.deepEqual(actions.at(-1),{action:'resume'});
  // Long pause error messages retain toggle controls and populate tooltip (#140)
  const longReason = "The next prompt could not start: Task authority changed. This pending decision was revoked; choose the next action manually.";
  conversation.queuePaused = { reason: longReason };
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('prompt-queue-paused').hidden, false);
  assert.equal(ui.$('prompt-queue-paused').title, `Paused: ${longReason}`);
  assert.match(ui.$('prompt-queue-paused').textContent, /Task authority changed/);
  assert.equal(ui.$('prompt-queue-toggle').textContent, "Resume queue");
  assert.equal(ui.$('prompt-queue-toggle').title, "Resume queue");
  assert.equal(ui.$('prompt-queue-toggle').getAttribute("aria-label"), "Resume queue");
  assert.equal(ui.$('prompt-queue-toggle').disabled, false);
  const remainingItem = ui.$('prompt-queue-list').querySelector("li");
  assert(remainingItem, "Queued item remains rendered");
  const metaSpan = remainingItem.querySelector(".prompt-queue-meta");
  assert(metaSpan, "Queue row metadata exists");
  assert.match(metaSpan.title, /Codex/);
  assert(remainingItem.querySelector(".prompt-queue-actions"), "Queue row action container exists");
  assert(remainingItem.querySelector(".queue-edit"), "Edit action button exists");
});

test('a handoff offer names the destination, its billing and the task, needs charges confirmed separately, and a stale answer shows the fresh offer',async()=>{
  const ui=await browser(),conversation=ui.canonical.get('project-one'),answers=[];
  const offer=(id,billingSource='subscription')=>({id,runId:'run-one',from:{provider:'codex',usedPercent:91.6,window:'5-hour'},to:{provider:'claude',model:null,mode:'edit',approvalPolicy:'ask',billingSource,usedPercent:20},task:'Build the feature'});
  ui.setIntercept((request,next)=>{
    if(!request.path.endsWith('/handoff'))return next();
    answers.push(request.body);
    if(request.body.offerId==='first'){conversation.handoffOffer=offer('second','api');return response({error:'The task changed since this offer was made. Review the updated offer before switching.',offer:conversation.handoffOffer,billingRequired:false},409);}
    conversation.handoffOffer=null;return response({runId:'run-two'},202);
  });
  conversation.status='running';conversation.activeRun={id:'run-one',provider:'codex'};conversation.handoffOffer=offer('first');await ui.window.relayUI.refresh();
  assert.equal(ui.$('handoff-offer').hidden,false);
  assert.equal(ui.$('handoff-title').textContent,'Codex has used 92% of its 5-hour limit.');
  assert.match(ui.$('handoff-detail').textContent,/Hand off to Claude \(subscription\) to continue “Build the feature”\. Can edit files · asks before changes\./);
  assert.equal(ui.$('handoff-billing').hidden,true,'A subscription destination has no charges to confirm.');
  ui.$('handoff-accept').click();await flush();await flush();
  assert.deepEqual(answers[0],{offerId:'first',accept:true,billingConfirmed:false,queueBillingConfirmed:false,queueDigest:null});
  assert.equal(ui.$('notice').hidden,false,'A stale offer says why it was refused.');
  assert.match(ui.$('handoff-detail').textContent,/API billing/,'The fresh offer replaces the stale one.');
  assert.equal(ui.$('handoff-billing').hidden,false);assert.match(ui.$('handoff-billing-text').textContent,/Accept charges: Claude bills your API account/);
  assert.equal(ui.$('handoff-accept').disabled,true,'API billing needs its own confirmation first.');
  ui.$('handoff-billing-confirm').checked=true;ui.fire('handoff-billing-confirm','change');assert.equal(ui.$('handoff-accept').disabled,false);
  ui.$('handoff-accept').click();await flush();await flush();
  assert.deepEqual(answers[1],{offerId:'second',accept:true,billingConfirmed:true,queueBillingConfirmed:false,queueDigest:null});
  assert.equal(ui.$('handoff-offer').hidden,true);
  conversation.handoffOffer=offer('third');await ui.window.relayUI.refresh();
  ui.$('handoff-dismiss').click();await flush();
  assert.deepEqual(answers[2],{offerId:'third',accept:false,billingConfirmed:false,queueBillingConfirmed:false,queueDigest:null});
  conversation.status='idle';conversation.activeRun=null;conversation.handoffOffer=offer('fourth');await ui.window.relayUI.refresh();
  assert.equal(ui.$('handoff-offer').hidden,true,'An offer shows only while its run works.');
});

test('a check with the tests shows on its run’s timeline, a retry reads as Codeshi’s, and an offered retry can be accepted or declined',async()=>{
  const ui=await browser(),conversation=ui.canonical.get('project-one'),answers=[];
  ui.setIntercept((request,next)=>{if(!request.path.endsWith('/retry'))return next();answers.push(request.body);conversation.retryOffer=null;return response(request.body.accept?{runId:'retry-run'}:conversation,request.body.accept?202:200);});
  const at=new Date().toISOString();
  conversation.messages=[
    {id:'p1',role:'user',text:'Add promo codes',provider:'codex',runId:'r1',createdAt:at},
    {id:'a1',role:'assistant',text:'Done.',provider:'codex',runId:'r1',status:'complete',createdAt:at},
    {id:'t1',role:'activity',text:'Tests running: npm test',provider:'codex',runId:'r1',status:'running',createdAt:at},
  ];
  conversation.status='complete';conversation.lastRun={id:'r1',provider:'codex',status:'complete'};await ui.window.relayUI.refresh();
  let row=ui.$('messages').querySelector('.activity-entry-check');
  assert.equal(row.querySelector('.activity-entry-title').textContent,'Running the tests');assert.equal(row.querySelector('.activity-entry-detail').textContent,'npm test');
  assert(row.querySelector('.icon-tests-running'),'A running check shows as working.');
  conversation.messages[2]={...conversation.messages[2],text:'Tests failed: npm test\nExit code 1 after 4s.\n\nExpected 90, received 100',status:'complete'};
  conversation.messages.push({id:'p2',role:'user',text:'The project\'s tests failed after your changes.\n\nEnd of the output:\n```\nExpected 90, received 100\n```',provider:'codex',runId:'r2',retry:{of:'r1'},routing:{mode:'balanced',reason:'The tests failed, so one step up',model:'gpt-6-sol',effort:'high'},createdAt:at});
  await ui.window.relayUI.refresh();
  row=ui.$('messages').querySelector('.activity-entry-check');
  assert.equal(row.querySelector('.activity-entry-title').textContent,'Tests failed');assert(row.classList.contains('activity-entry-error'));
  row.querySelector('.activity-output-toggle').click();assert.match(row.querySelector('.activity-output').textContent,/Exit code 1 after 4s\.[\s\S]*Expected 90/);
  const retry=ui.$('messages').querySelector('.message-retry');
  assert.equal(retry.querySelector('.message-retry-label').textContent,'Sent by Codeshi after the tests failed');
  assert(retry.classList.contains('long')&&!retry.classList.contains('expanded'),'The retry prompt stays short until opened.');

  conversation.retryOffer={id:'offer-one',runId:'r1',provider:'codex',model:'gpt-6-sol',modelName:'Model Two',effort:'high',command:'npm test',blocked:'Codex is at 85% of its limit'};await ui.window.relayUI.refresh();
  assert.equal(ui.$('retry-offer').hidden,false);
  assert.match(ui.$('retry-title').textContent,/^The tests failed\. Retry with Codex · .* · High effort\?$/);
  assert.match(ui.$('retry-detail').textContent,/^Codex is at 85% of its limit, so routing asked first\. Codex gets the end of the test output and tries once more, one step up\. npm test runs again afterwards\.$/);
  ui.$('retry-accept').click();await flush();await flush();
  assert.deepEqual(answers[0],{offerId:'offer-one',accept:true});assert.equal(ui.$('retry-offer').hidden,true);
  conversation.retryOffer={id:'offer-two',runId:'r1',provider:'codex',model:null,effort:null,command:'npm test'};await ui.window.relayUI.refresh();
  assert.match(ui.$('retry-title').textContent,/Retry with Codex\?$/);
  ui.$('retry-dismiss').click();await flush();await flush();
  assert.deepEqual(answers[1],{offerId:'offer-two',accept:false});
  conversation.retryOffer={id:'offer-three',runId:'r1',provider:'codex',command:'npm test'};conversation.status='running';conversation.activeRun={id:'r3',provider:'codex'};await ui.window.relayUI.refresh();
  assert.equal(ui.$('retry-offer').hidden,true,'An offer waits while another run works.');
});

test('while a run works, a note can be added to it, shown inside that run, and the agent’s plan shows as a to-do list',async()=>{
  const ui=await browser(),conversation=ui.canonical.get('project-one'),notes=[];let answer={added:true};
  ui.setIntercept((request,next)=>{
    if(!request.path.endsWith('/steer'))return next();
    notes.push({body:request.body,projectId:request.projectId});
    if(answer.added)conversation.messages.push({id:'note-'+notes.length,role:'user',steer:true,text:request.body.text,runId:'run-one',provider:'codex',createdAt:new Date().toISOString()});
    return response(answer);
  });
  conversation.messages=[{id:'prompt',role:'user',text:'Build the checkout',runId:'run-one',createdAt:new Date().toISOString()},{id:'reply',role:'assistant',provider:'codex',text:'Reading the code.',runId:'run-one',createdAt:new Date().toISOString()}];
  conversation.status='running';conversation.canAddToRun=true;
  conversation.activeRun={id:'run-one',provider:'codex',plan:{steps:[{text:'Read the code',status:'done'},{text:'Writing tests',status:'active'},{text:'Run the suite',status:'pending'}]}};
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('steer-button').hidden,false);assert.equal(ui.$('steer-button').disabled,true,'Nothing to add yet.');
  assert.match(ui.$('message-input').placeholder,/add it to this run/);
  assert.equal(ui.$('run-plan').hidden,false);assert.equal(ui.$('run-plan-count').textContent,'1 of 3 done');assert.equal(ui.$('run-plan-current').textContent,'Writing tests');
  assert.equal(ui.$('run-plan-list').hidden,true,'The plan keeps its list closed until opened.');
  ui.$('run-plan-toggle').click();
  assert.equal(ui.$('run-plan-list').hidden,false);assert.equal(ui.$('run-plan-toggle').getAttribute('aria-expanded'),'true');
  assert.deepEqual(ui.$('run-plan-list').querySelectorAll('li').map(item=>item.className),['run-plan-step done','run-plan-step active','run-plan-step pending']);

  ui.$('message-input').value='Also update the docs';ui.fire('message-input','input');
  assert.equal(ui.$('steer-button').disabled,false);
  ui.$('message-input').dispatchEvent(new UIEvent('keydown',{key:'Enter',metaKey:true}));await flush();await flush();
  assert.deepEqual(notes[0],{body:{text:'Also update the docs'},projectId:'project-one'});
  assert.equal(ui.$('message-input').value,'');assert.equal(ui.requests.filter(request=>request.path.endsWith('/queue')).length,0,'A note is not queued.');
  const note=ui.$('messages').querySelector('.message-steer');
  assert(note,'The note shows in the conversation.');assert.match(note.textContent,/Added while working/);assert.match(note.textContent,/Also update the docs/);
  assert.equal(ui.$('messages').querySelectorAll('.turn').length,1,'The note stays inside the run it joined.');

  answer={added:false,queued:true};
  ui.$('message-input').value='And the changelog';ui.fire('message-input','input');
  ui.$('steer-button').click();await flush();await flush();
  assert.equal(ui.$('notice').hidden,false);assert.match(ui.$('notice-text').textContent,/runs next from the queue/);

  conversation.canAddToRun=false;await ui.window.relayUI.refresh();
  assert.equal(ui.$('steer-button').hidden,true,'Connections that cannot take notes only queue.');
  conversation.status='complete';conversation.activeRun=null;conversation.lastRun={id:'run-one',status:'complete'};await ui.window.relayUI.refresh();
  assert.equal(ui.$('run-plan').hidden,true,'The plan shows while its run works.');
});

test('the task plan keeps its list open during progress and closes it for another run or workspace',async()=>{
  const ui=await browser({moreProjects:true}),conversation=ui.canonical.get('project-one');
  const steps=[{text:'Read the code',status:'done'},{text:'Write tests',status:'active'},{text:'Run the suite',status:'pending'}];
  conversation.status='running';conversation.activeRun={id:'planned-run',provider:'codex',plan:{steps}};
  await ui.window.relayUI.refresh();
  assert.match(ui.$('run-plan-toggle').getAttribute('aria-label'),/^Task plan: 1 of 3 done\. In progress: Write tests/);
  assert.equal(ui.$('run-plan-list').hidden,true);
  ui.$('run-plan-toggle').click();
  // Each step says where it stands in words; its mark is only a picture.
  let rows=ui.$('run-plan-list').querySelectorAll('li');
  assert.deepEqual(rows.map(row=>row.getAttribute('aria-label')),['Done: Read the code','In progress: Write tests','To do: Run the suite']);
  assert.deepEqual(rows.map(row=>row.querySelector('.run-plan-mark').textContent),['','','']);
  assert.equal(rows[1].getAttribute('aria-current'),'step');

  steps[1].status='done';steps[2].status='active';await ui.window.relayUI.refresh();
  assert.equal(ui.$('run-plan-list').hidden,false,'Progress does not close a list the reader opened.');
  assert.equal(ui.$('run-plan-count').textContent,'2 of 3 done');
  assert.equal(ui.$('run-plan-current').textContent,'Run the suite');
  steps[2].status='done';await ui.window.relayUI.refresh();
  assert.equal(ui.$('run-plan-current').textContent,'All steps done');
  assert.match(ui.$('run-plan-toggle').getAttribute('aria-label'),/3 of 3 done\. Complete: All steps done/);
  assert.equal(ui.$('run-plan').dataset.complete,'true');

  conversation.activeRun={id:'next-plan',provider:'codex',plan:{steps:[{text:'Prepare the next change',status:'pending'}]}};
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('run-plan-list').hidden,true,'Another run starts compact.');
  assert.match(ui.$('run-plan-toggle').getAttribute('aria-label'),/0 of 1 done\. Up next: Prepare the next change/);
  ui.$('run-plan-toggle').click();
  await ui.switchProject('project-two');
  assert.equal(ui.$('run-plan').hidden,true,'A workspace without a plan shows no card.');
  const second=ui.canonical.get('project-two');
  second.status='running';second.activeRun={id:'next-plan',provider:'claude',plan:{steps:[{text:'Inspect the other project',status:'active'}]}};
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('run-plan-list').hidden,true,'A matching run ID in another workspace does not inherit expansion.');
  assert.equal(ui.$('run-plan-current').textContent,'Inspect the other project');
  second.activeRun.plan.steps=[];await ui.window.relayUI.refresh();
  assert.equal(ui.$('run-plan').hidden,true,'An empty plan has no blank card.');
});

test('routing is chosen as Auto in the model picker or the Agents panel’s Routing section, in Normal too; the model button then shows the mode, and the agent is chosen on Send',async()=>{
  const ui=await browser({modelPickerUI:true,agentsUI:true,insights:true}),conversation=ui.canonical.get('project-one'),choices=[],handoff=[];let preferences={threshold:90,automatic:false};
  ui.setIntercept((request,next)=>{
    if(request.path.endsWith('/routing')){choices.push(request.body);conversation.routing=request.body.mode?{mode:request.body.mode,allowApi:request.body.allowApi===true,check:request.body.check===true}:null;return response(conversation);}
    if(request.path==='/api/handoff-preferences'){if(request.method==='POST'){handoff.push(request.body);preferences={...preferences,...request.body};}return response(preferences);}
    return next();
  });
  await ui.window.relayUI.refresh();await flush();
  assert.equal(ui.$('auto-button'),null,'Routing has no button of its own in the message box.');
  assert.equal(ui.$('picked-agent').textContent,'Codex');
  ui.$('open-agents').click();await flush();await flush();
  assert.equal(ui.$('agents-routing').hidden,false,'Routing shows in the normal view too.');assert.equal(ui.$('agents-routing-note'),null);
  const options=()=>ui.$('routing-options').querySelectorAll('.routing-option');
  assert.deepEqual(options().map(row=>row.querySelector('strong').textContent),['Off','Saver','Smart','Ultra'],'Off is choosing yourself.');
  assert.match(options()[2].getAttribute('aria-description'),/Matches the model and effort to each message/,'Each mode says what it does.');
  assert.deepEqual(options().map(row=>row.getAttribute('aria-checked')),['true','false','false','false']);
  assert.match(ui.$('routing-mode-hint').textContent,/You choose the agent, model and effort/,'The chosen mode’s line shows under the switch.');
  assert.equal(ui.$('routing-status').hidden,true,'Off, with nothing routed yet, shows no status.');
  assert.equal(ui.$('agents-handoff').hidden,false,'Choosing yourself, handoff has its own settings.');
  // Auto heads the model picker, in every view.
  ui.$('model-picker-button').click();await flush();
  const autoRows=()=>ui.$('picker-models').querySelectorAll('.auto-choice');
  assert.deepEqual(autoRows().map(row=>row.dataset.mode),['smart','saver','ultra']);
  assert.deepEqual(autoRows().map(row=>row.getAttribute('aria-selected')),['false','false','false']);
  autoRows()[0].click();await flush();await flush();
  assert.deepEqual(choices[0],{mode:'smart',allowApi:false,check:false,executionRevision:0});
  assert.equal(ui.$('picked-agent').textContent,'Auto');assert.equal(ui.$('picked-model').textContent,'Smart');
  assert(ui.$('model-picker-button').classList.contains('routing'));assert.equal(ui.$('effort-button').hidden,true,'Routing chooses the effort with the model.');
  assert.deepEqual(options().map(row=>row.getAttribute('aria-checked')),['false','false','true','false'],'The Agents panel shows the same choice.');
  assert.equal(ui.$('agents-handoff').hidden,true,'With routing on, handoff follows its mode.');
  assert.match(ui.$('routing-mode-hint').textContent,/Matches the model and effort/);
  assert.equal(ui.$('routing-status').hidden,false);
  assert.deepEqual(ui.$('routing-status').querySelectorAll('.routing-rule').map(rule=>rule.textContent),['Hands off at 90%','Subscriptions only'],'Its rules show at a glance.');
  assert.match(ui.$('routing-status').querySelector('.routing-empty').textContent,/No routed messages in this chat yet/);
  ui.$('model-picker-button').click();await flush();
  assert.equal(autoRows().find(row=>row.getAttribute('aria-selected')==='true')?.dataset.mode,'smart','The model button opens the picker on Auto’s mode while it is on.');
  assert.equal(ui.$('picker-models').querySelectorAll('.model-choice:not(.auto-choice)').filter(row=>row.getAttribute('aria-selected')==='true').length,0,'No model is marked while Auto chooses.');
  ui.window.relayModelPicker.close();

  ui.$('message-input').value='Refactor the payment module into services';ui.fire('message-input','input');
  assert.equal(ui.$('route-preview'),null,'The agent is chosen on Send, so nothing above the box guesses at it.');
  ui.$('message-input').dispatchEvent(new UIEvent('keydown',{key:'Enter'}));await flush();await flush();
  const sent=ui.requests.filter(request=>request.path.endsWith('/messages')).at(-1).body;
  assert.deepEqual([sent.provider,sent.model,sent.effort,sent.routing],['codex','gpt-6.1-sol','high',{mode:'smart',reason:'A complex task (refactoring)',tier:'deep',escalation:null}],'Model One at high effort is already its strongest, so there is no step up.');
  conversation.status='complete';conversation.messages.push({id:'routed',role:'user',text:'Refactor the payment module into services',provider:'codex',runId:'routed-run',routing:{mode:'smart',reason:'A complex task (refactoring)',tier:'deep',model:'gpt-6.1-sol',effort:'high'},createdAt:new Date().toISOString()});
  await ui.window.relayUI.refresh();
  conversation.runs=[{id:'old-run',provider:'claude',model:'claude-sonnet',effort:'medium',status:'complete',startedAt:new Date(Date.now()-600000).toISOString(),endedAt:new Date(Date.now()-540000).toISOString(),routing:{mode:'smart',tier:'standard',reason:'A medium task (bug fix)'}},{id:'assess',relation:'assessment',provider:'claude',routing:{mode:'smart'}},{id:'routed-run',provider:'codex',model:'gpt-6.1-sol',effort:'high',status:'complete',check:{status:'failed'},startedAt:new Date(Date.now()-120000).toISOString(),endedAt:new Date(Date.now()-60000).toISOString(),routing:{mode:'smart',tier:'deep',reason:'A complex task (refactoring)'}},{id:'manual',provider:'gemini',status:'complete'}];
  await ui.window.relayUI.refresh();await flush();
  const picks=ui.$('routing-status').querySelectorAll('.routing-pick');
  assert.deepEqual(picks.map(row=>row.dataset.agent),['codex','claude'],'Recent picks list routed runs, newest first, without assessments or messages you routed yourself.');
  assert.equal(picks[0].querySelector('.routing-pick-why').textContent,'Tests failedComplex taskrefactoring','Each pick shows how it ended, the size and the recorded reason, without repeating the size.');
  assert.equal(picks[0].querySelector('.routing-pick-why').title,'A complex task (refactoring)','The full reason is kept as recorded.');
  assert.equal(picks[0].querySelector('.routing-pick-state').textContent,'1m ago');assert.equal(picks[0].dataset.tone,'bad');
  assert.equal(picks[1].querySelector('.routing-pick-outcome'),null,'A plain finish adds no tag.');
  assert.equal(ui.$('routing-status').querySelector('.routing-mix-bar').getAttribute('aria-label'),'Last 2 routed messages: Codex 1, Claude 1','Where routing sent the work shows as one bar.');
  conversation.runs=[];
  const note=ui.$('messages').querySelector('.message-routing');
  assert.equal(note.textContent,'Auto · Codex · Model One · high effort');assert.match(note.title,/Smart: A complex task/);

  assert.equal(ui.$('handoff-threshold').value,'90');assert.equal(ui.$('handoff-automatic').checked,false);
  ui.$('routing-allow-api').checked=true;ui.fire('routing-allow-api','change');await flush();await flush();
  assert.deepEqual(choices.at(-1),{mode:'smart',allowApi:true,check:false,executionRevision:0});
  assert.equal(ui.$('routing-check-row').hidden,false);
  assert.equal(ui.$('routing-check').disabled,true,'Checking needs a Test command.');assert.match(ui.$('routing-check-hint').textContent,/Needs a test command\. Choose one in Run\./);
  assert.equal(ui.$('routing-check-set').hidden,false);
  ui.window.dispatchEvent(new UIEvent('relay-commands',{detail:{projectId:'project-one',commands:[{id:'dev',command:'npm run dev'},{id:'test',command:'npm test',test:true}]}}));
  assert.equal(ui.$('routing-check').disabled,false,'A Test command saved in Run shows at once.');assert.match(ui.$('routing-check-hint').textContent,/runs npm test\. If the tests fail, routing retries once/);
  assert.equal(ui.$('routing-check-set').hidden,true);
  ui.$('routing-check').checked=true;ui.fire('routing-check','change');await flush();await flush();
  assert.deepEqual(choices.at(-1),{mode:'smart',allowApi:true,check:true,executionRevision:0});
  conversation.runs=[{id:'a',check:{status:'passed'}},{id:'b',check:{status:'failed'}},{id:'b2',retryOf:'b',check:{status:'passed'}},{id:'c',check:{status:'failed'}},{id:'c2',retryOf:'c',check:{status:'failed'}},{id:'d',check:{status:'skipped'}}];await ui.window.relayUI.refresh();
  assert.equal(ui.$('routing-check-stats').textContent,'Last 3 checked runs: 1 passed first time, 1 after a retry, 1 still failing.');
  ui.$('handoff-threshold').value='80';ui.fire('handoff-threshold','change');await flush();
  ui.$('handoff-automatic').checked=true;ui.fire('handoff-automatic','change');await flush();
  assert.deepEqual(handoff,[{threshold:80},{automatic:true}]);
  assert.deepEqual(options().map(row=>row.querySelector('strong').textContent),['Off','Saver','Smart','Ultra'],'Normal offers Off alongside the Auto modes.');
  assert.equal(ui.$('agents-routing').hidden,false,'The routing section stays in Agents.');
  ui.$('select-codex').click();await flush();await flush();
  assert.deepEqual(choices.at(-1),{mode:null,executionRevision:0});assert.equal(ui.$('picked-agent').textContent,'Codex','Choosing an agent yourself turns routing off.');
  ui.$('open-git').click();await flush();
  assert.equal(ui.$('agents-panel').hidden,true,'Git and Agents share the side panel.');
});

test('routing assessment keeps Stop available while Send waits and preserves the draft when cancelled', async () => {
  const ui = await browser({ modelPickerUI: true, insights: true }), chat = ui.canonical.get('project-one');
  chat.routing = { mode: 'balanced' }; let finishSend;
  ui.setIntercept((request, next) => {
    if (request.path.endsWith('/messages')) {
      chat.status = 'running'; chat.activeRun = { id: 'assessment', purpose: 'routing', phase: 'routing', provider: 'codex', startedAt: new Date().toISOString() };
      return new Promise(resolve => { finishSend = resolve; });
    }
    if (request.path.endsWith('/stop')) { chat.status = 'idle'; chat.activeRun = null; finishSend(response({ error: 'Routing assessment stopped. Your draft is saved.' }, 409)); return response({ stopped: true }); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('message-input').value = 'Do the task we discussed'; ui.fire('message-input', 'input');
  ui.$('message-input').dispatchEvent(new UIEvent('keydown', { key: 'Enter' })); await flush();
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('message-input').value, '', 'The box empties on Send, before the assessment ends.');
  assert.match(ui.$('messages').textContent, /Do the task we discussed/, 'The message shows in the chat meanwhile.');
  assert.equal(ui.$('stop-button').hidden, false); assert.equal(ui.$('stop-button').disabled, false);
  assert.equal(ui.$('run-action').textContent, 'Assessing task');
  ui.$('stop-button').click(); await flush(); await flush();
  assert.equal(ui.$('message-input').value, 'Do the task we discussed');
  assert.doesNotMatch(ui.$('messages').textContent, /Do the task we discussed/, 'A stopped message leaves the chat and returns to the box.');
  assert.match(ui.$('notice-text').textContent, /assessment stopped/);
  assert.equal(ui.requests.filter(request => request.path.endsWith('/messages')).length, 1);
});

test('while Send waits for the routing assessment, Queue and workspace switching work, and a refused message returns to its own workspace', async () => {
  const ui = await browser({ modelPickerUI: true, insights: true, moreProjects: true }), chat = ui.canonical.get('project-one');
  chat.routing = { mode: 'balanced' }; let finishSend;
  ui.setIntercept((request, next) => {
    if (request.path.endsWith('/messages')) {
      chat.status = 'running'; chat.activeRun = { id: 'assessment', purpose: 'routing', phase: 'routing', provider: 'codex', startedAt: new Date().toISOString() };
      return new Promise(resolve => { finishSend = resolve; });
    }
    if (request.path.endsWith('/queue')) { chat.queue = [...(chat.queue || []), { id: 'q0', text: request.body.text, provider: request.body.provider, mode: request.body.mode, approvalPolicy: request.body.approvalPolicy, attachments: [] }]; return response(chat); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('message-input').value = 'Do the task we discussed'; ui.fire('message-input', 'input');
  ui.$('message-input').dispatchEvent(new UIEvent('keydown', { key: 'Enter' })); await flush();
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('run-action').textContent, 'Assessing task');
  assert.equal(ui.$('project-select').disabled, false, 'Another workspace can be opened during the assessment.');
  ui.$('message-input').value = 'Then update the changelog'; ui.fire('message-input', 'input');
  assert.equal(ui.$('queue-button').hidden, false); assert.equal(ui.$('queue-button').disabled, false);
  ui.$('queue-button').click(); await flush();
  const queued = ui.requests.filter(request => request.path.endsWith('/queue'));
  assert.equal(queued.length, 1); assert.equal(queued[0].body.text, 'Then update the changelog');
  await ui.switchProject('project-two');
  assert.equal(ui.state().projectId, 'project-two');
  chat.status = 'idle'; chat.activeRun = null;
  finishSend(response({ error: 'Routing assessment stopped. Your draft is saved.' }, 409)); await flush(); await flush();
  assert.equal(ui.state().projectId, 'project-two', 'Send finishing does not pull you back.');
  assert.equal(ui.$('message-input').value, '', 'The refused message stays out of this workspace’s box.');
  assert.match(ui.$('notice-text').textContent, /wasn’t sent: Routing assessment stopped/);
  await ui.switchProject('project-one'); await flush();
  assert.equal(ui.$('message-input').value, 'Do the task we discussed', 'It is back in its own workspace’s box.');
  assert.equal(ui.$('project-select').disabled, false);
});

test('the sidebar and side panel resize with keyboard handles; the old Files and bottom-panel saved heights are removed',async()=>{
  const ui=await browser({layoutUI:true,stored:{'throughline:layout':JSON.stringify({inspector:999,commands:300,workspaces:500})}});
  const root=ui.document.documentElement,handles=ui.document.querySelectorAll('.resize-handle');
  assert.deepEqual(handles.map(handle=>handle.getAttribute('aria-label')).sort(),['Resize the side panel','Resize the side panel','Resize the side panel','Resize the side panel','Resize the sidebar']);
  assert.equal(JSON.parse(ui.storage.get('throughline:layout')).workspaces,undefined,'An old divider height cannot push tasks down.');
  assert.equal(root.style['--inspector-width'],'720px','Saved sizes come back, within their limits.');assert.equal(ui.$('bottom-panel'),null,'The bottom panel is gone (#193).');
  assert.deepEqual(Object.keys(JSON.parse(ui.storage.get('throughline:layout')||'{}')).filter(key=>['terminal','commands'].includes(key)),[]);
  const sidebar=handles.find(handle=>handle.getAttribute('aria-label')==='Resize the sidebar');assert.equal(sidebar.getAttribute('role'),'separator');assert.equal(sidebar.tabIndex,0);
  sidebar.dispatchEvent(new UIEvent('keydown',{key:'ArrowRight',preventDefault(){}}));
  assert.equal(root.style['--sidebar-width'],'260px','Never narrower than the sidebar can show its contents.');
  sidebar.dispatchEvent(new UIEvent('keydown',{key:'ArrowRight',shiftKey:true,preventDefault(){}}));
  assert.equal(root.style['--sidebar-width'],'308px');
  assert.equal(JSON.parse(ui.storage.get('throughline:layout')).sidebar,308,'The size is remembered.');
  sidebar.dispatchEvent(new UIEvent('dblclick'));
  assert.equal(root.style['--sidebar-width'],undefined,'Double-click returns to the default.');
  assert.equal(JSON.parse(ui.storage.get('throughline:layout')).sidebar,undefined);
});

test('layout buttons at the top right show and hide the sidebar, the Run panel and the side panel, filled while shown, and remember them',async()=>{
  const ui=await browser({layoutUI:true,insights:true,agentsUI:true,wide:true});await flush();
  const shell=ui.$('app-shell'),pressed=id=>ui.$(id).getAttribute('aria-pressed');
  assert.equal(pressed('toggle-sidebar'),'true');assert.equal(pressed('toggle-side-panel'),'true','Agents opens first on a docked layout.');
  ui.$('toggle-sidebar').click();
  assert(shell.classList.contains('sidebar-collapsed'));assert.equal(pressed('toggle-sidebar'),'false');assert.equal(ui.storage.get('throughline:sidebar'),'hidden');
  ui.document.dispatchEvent(new UIEvent('keydown',{key:'b',metaKey:true,ctrlKey:true,preventDefault(){}}));
  assert(!shell.classList.contains('sidebar-collapsed'),'The keyboard shortcut shows it again.');assert.equal(ui.storage.get('throughline:sidebar'),'shown');
  ui.$('toggle-side-panel').click();await flush();
  assert.equal(ui.$('agents-panel').hidden,true);assert.equal(pressed('toggle-side-panel'),'false','Hidden panels leave no buttons in the header.');
  ui.window.relayBrief.open();await flush();
  assert.equal(ui.$('brief-panel').hidden,false);ui.$('toggle-side-panel').click();await flush();assert.equal(ui.$('brief-panel').hidden,true);
  ui.$('toggle-side-panel').click();await flush();
  assert.equal(ui.$('brief-panel').hidden,false,'The side panel reopens on the tab last used.');assert.equal(pressed('toggle-side-panel'),'true');
  const again=await browser({layoutUI:true,stored:{'throughline:sidebar':'hidden'}});
  assert(again.$('app-shell').classList.contains('sidebar-collapsed'),'A hidden sidebar stays hidden next time.');assert.equal(again.$('toggle-sidebar').getAttribute('aria-pressed'),'false');
});

test('the search bar at the top finds workspaces, files in every workspace and actions, without filtering the sidebar',async()=>{
  const ui=await browser({moreProjects:true}),search=ui.$('workspace-search'),results=ui.$('command-results');let settings=0;const searches=[];
  ui.setIntercept((request,next)=>{
    if(request.path!=='/api/file-search')return next();
    searches.push(request.params.q);
    return response({files:[{projectId:'project-two',projectName:'Other workspace',folderId:'api',folderName:'API',path:'src/settings.js'}]});
  });
  ui.$('relay-settings').addEventListener('click',()=>settings++);
  search.dispatchEvent(new UIEvent('focus'));
  assert.equal(results.hidden,false);assert.deepEqual(results.querySelectorAll('.command-group').map(node=>node.textContent),['Workspaces','Actions']);
  const labels=()=>results.querySelectorAll('.command-result').map(node=>node.querySelector('.command-label').textContent);
  assert(labels().includes('Example workspace'));assert(labels().includes('Ask a friend…'));
  search.value='sett';ui.fire('workspace-search','input');
  assert.equal(ui.$('workspace-list').querySelectorAll('.workspace-item').length||ui.state().projects.length,2,'The sidebar keeps every workspace.');
  ui.runTimers();await flush();await flush();
  assert.deepEqual(searches,['sett']);
  assert.deepEqual(results.querySelectorAll('.command-group').map(node=>node.textContent),['Files','Actions']);
  assert.deepEqual(labels(),['settings.js','Settings','General settings: keep awake and language','Appearance settings: theme and text size','Routing and handoff settings','Testing settings','Phone and remote access settings','Update settings','Alert settings: banners, sounds, the Dock and the menu bar','Voice settings']);
  assert.match(results.querySelectorAll('.command-result')[0].textContent,/Other workspace · src/);
  search.value='>sett';ui.fire('workspace-search','input');ui.runTimers();await flush();
  assert.deepEqual(labels(),['Settings','General settings: keep awake and language','Appearance settings: theme and text size','Routing and handoff settings','Testing settings','Phone and remote access settings','Update settings','Alert settings: banners, sounds, the Dock and the menu bar','Voice settings'],'A leading > shows actions only.');assert.deepEqual(searches,['sett'],'Actions-only searches look up no files.');
  search.dispatchEvent(new UIEvent('keydown',{key:'Enter',preventDefault(){}}));
  assert.equal(settings,1);assert.equal(search.value,'','Running a result clears the search.');assert.equal(results.hidden,true);
  search.value='sett';ui.fire('workspace-search','input');ui.runTimers();await flush();await flush();
  results.querySelectorAll('.command-result')[0].click();await flush();await flush();
  assert.equal(ui.state().projectId,'project-two','A file in another workspace opens that workspace.');
  search.value='other';ui.fire('workspace-search','input');
  search.dispatchEvent(new UIEvent('keydown',{key:'Enter',preventDefault(){}}));await flush();
  assert.equal(ui.state().projectId,'project-two','Enter opens the first workspace match.');
});

test('the prompt itself stays at the top of its turn, with no floating copy, and a long prompt shows its first lines until opened',async()=>{
  const ui=await browser(),conversation=ui.canonical.get('project-one');
  const long=Array.from({length:9},(_,index)=>`Step ${index+1}: do the next part of the change.`).join('\n');
  conversation.messages=[{id:'short',role:'user',text:'Tell me about the project',runId:'one',createdAt:new Date().toISOString()},{id:'answer',role:'assistant',provider:'codex',text:'It is a checkout app.',runId:'one',createdAt:new Date().toISOString()},{id:'long',role:'user',text:long,runId:'two',createdAt:new Date().toISOString()}];
  await ui.window.relayUI.refresh();
  assert.equal(ui.$('messages').querySelectorAll('.turn-pin').length,0,'No floating copy of the prompt.');
  const prompts=ui.$('messages').querySelectorAll('.message-prompt');assert.equal(prompts.length,2);
  assert.equal(prompts[0].classList.contains('long'),false);assert.equal(prompts[0].querySelector('.prompt-more'),null);
  const more=prompts[1].querySelector('.prompt-more');assert(prompts[1].classList.contains('long'));assert.equal(more.textContent,'Show more');
  more.click();assert(prompts[1].classList.contains('expanded'));assert.equal(more.textContent,'Show less');
  conversation.messages.push({id:'reply',role:'assistant',provider:'codex',text:'Working on it.',runId:'two',createdAt:new Date().toISOString()});await ui.window.relayUI.refresh();
  assert(ui.$('messages').querySelectorAll('.message-prompt')[1].classList.contains('expanded'),'An opened prompt stays open as the conversation updates.');
});

test('with the sidebar hidden, the top bar names the open workspace, and clicking it shows the sidebar again',async()=>{
  const ui=await browser({layoutUI:true,moreProjects:true});
  assert.equal(ui.$('workspace-chip-name').textContent,'Example workspace');
  await ui.switchProject('project-two');assert.equal(ui.$('workspace-chip-name').textContent,'Other workspace','It follows the open workspace.');
  ui.$('toggle-sidebar').click();assert(ui.$('app-shell').classList.contains('sidebar-collapsed'));
  ui.$('workspace-chip').click();assert(!ui.$('app-shell').classList.contains('sidebar-collapsed'),'Clicking the name shows the sidebar.');
});

test('an update is one click in the status bar: Update downloads it with a ring, then Restart to update restarts', async () => {
  const latest = { version: '0.15.0', notesUrl: 'https://github.com/AhmedNavaz/codeshi/releases/tag/v0.15.0', publishedAt: null };
  const ui = await browser({ desktop: true, update: { version: '0.14.0', supported: true, automatic: true, skipped: null, checkedAt: null, status: 'current', error: null, progress: null, blocked: null, latest: null } });
  const button = ui.$('update-status'), more = ui.$('update-more'), popover = ui.$('update-popover');
  assert.equal(button.hidden, true, 'Nothing shows while this is the latest version.');

  ui.pushUpdate({ status: 'available', latest });
  assert.deepEqual([button.hidden, more.hidden, button.dataset.status], [false, false, 'available']);
  assert.equal(ui.$('update-status-label').textContent, 'Update to 0.15.0');
  button.click(); await flush();
  assert.deepEqual(ui.updateCalls.at(-1), ['install'], 'One click starts the update.');
  assert.equal(popover.matches(':popover-open'), false, 'Nothing to read first.');

  // The download is a ring that fills; its share is only in the button's name, and there are no megabytes.
  ui.pushUpdate({ status: 'downloading', progress: { received: 52428800, total: 136314880 } });
  assert.equal(ui.$('update-status-label').textContent, 'Downloading update');
  assert.deepEqual([button.dataset.progress, button.style['--update-progress'], button.getAttribute('aria-label')], ['determinate', '38', 'Downloading update, 38%']);
  assert.equal(more.hidden, true);
  button.click();
  assert.equal(popover.matches(':popover-open'), true, 'While it downloads, the button opens the details.');
  assert.doesNotMatch(ui.$('update-content').textContent, /MB/);
  ui.findButton('Cancel').click(); await flush();
  assert.deepEqual(ui.updateCalls.at(-1), ['cancel']);
  popover.hidePopover();
  ui.pushUpdate({ status: 'downloading', progress: { received: 0, total: null } });
  assert.equal(button.dataset.progress, 'indeterminate', 'A download of unknown size turns the ring instead.');

  // Downloaded and checked: Restart to update restarts with one click.
  ui.pushUpdate({ status: 'ready', progress: null });
  assert.equal(ui.$('update-status-label').textContent, 'Restart to update');
  assert.equal(more.hidden, false);
  button.click(); await flush();
  assert.deepEqual(ui.updateCalls.at(-1), ['restart']);
  // An agent at work: the restart waits for the run, and the details can call it off.
  ui.pushUpdate({ status: 'waiting' });
  assert.equal(ui.$('update-status-label').textContent, 'Restarts after this run');
  button.click();
  assert.match(ui.$('update-content').textContent, /as soon as no agent is working/);
  ui.findButton('Don’t restart').click(); await flush();
  assert.deepEqual(ui.updateCalls.at(-1), ['cancel']);
  popover.hidePopover();
  ui.pushUpdate({ status: 'error', error: 'The download does not match its published checksum, so nothing was installed.' });
  assert.equal(ui.$('update-status-label').textContent, 'Update failed');
  button.click();
  assert.match(ui.$('update-content').textContent, /does not match its published checksum/);
  ui.findButton('Try again').click(); await flush();
  assert.deepEqual(ui.updateCalls.at(-1), ['install']);
});

test('the chevron beside the update has its release notes and Skip, and Check for Updates shows a skipped version', async () => {
  const latest = { version: '0.15.0', notesUrl: 'https://github.com/AhmedNavaz/codeshi/releases/tag/v0.15.0', publishedAt: null };
  const ui = await browser({ desktop: true, update: { version: '0.14.0', supported: true, automatic: true, skipped: null, checkedAt: null, status: 'available', error: null, progress: null, blocked: null, latest } });
  const button = ui.$('update-status'), more = ui.$('update-more'), popover = ui.$('update-popover');
  more.click();
  assert.equal(popover.matches(':popover-open'), true);
  assert.equal(more.getAttribute('aria-expanded'), 'true');
  // Clicking the down arrow while the dialog is open closes it, even when popover=auto light-dismisses before click.
  more.dispatchEvent(new UIEvent('pointerdown')); popover.hidePopover(); more.click();
  assert.equal(popover.matches(':popover-open'), false);
  more.click();
  assert.equal(popover.matches(':popover-open'), true);
  more.click();
  assert.equal(popover.matches(':popover-open'), false);
  more.click();
  assert.equal(ui.$('update-title').textContent, 'Codeshi 0.15.0');
  assert.equal(ui.$('update-subtitle').textContent, 'You have 0.14.0');
  ui.findButton('Release notes ↗').click(); await flush();
  assert.deepEqual(ui.externalLinks, [latest.notesUrl]);
  // Skipping hides this version until the next one, and Check for Updates… shows it again.
  ui.findButton('Skip this version').click(); await flush();
  assert.deepEqual(ui.updateCalls.at(-1), ['skip', '0.15.0']);
  assert.deepEqual([button.hidden, more.hidden], [true, true]);
  assert.equal(popover.matches(':popover-open'), false);
  ui.window.relayUI.commands['check-updates'](); await flush();
  assert.deepEqual(ui.updateCalls.at(-1), ['check']);
  assert.equal(popover.matches(':popover-open'), true);
  ui.findButton('Update').click(); await flush();
  assert.deepEqual(ui.updateCalls.at(-1), ['install'], 'The details can start the update too.');
  assert.equal(popover.matches(':popover-open'), false, 'Clicking Update closes the details dialog.');
  // Clicking the status button while downloading toggles the details closed cleanly too.
  button.click();
  assert.equal(popover.matches(':popover-open'), true);
  button.dispatchEvent(new UIEvent('pointerdown')); popover.hidePopover(); button.click();
  assert.equal(popover.matches(':popover-open'), false);
});

test('an app that cannot replace itself offers the download instead, and a manual check says when Codeshi is up to date', async () => {
  const ui = await browser({ desktop: true, update: { version: '0.14.0', supported: true, automatic: true, skipped: null, checkedAt: null, status: 'available', error: null, progress: null, blocked: 'translocated', latest: { version: '0.15.0', notesUrl: 'https://github.com/AhmedNavaz/codeshi/releases/tag/v0.15.0' } } });
  ui.$('update-status').click();
  assert.match(ui.$('update-content').textContent, /Move it to your Applications folder/);
  assert.equal(ui.findButton('Update and restart'), undefined);
  ui.findButton('Download ↗').click(); await flush();
  assert.deepEqual(ui.externalLinks, ['https://github.com/AhmedNavaz/codeshi/releases/tag/v0.15.0']);
  ui.pushUpdate({ status: 'current', latest: null, blocked: null });
  ui.window.relayUI.commands['check-updates'](); await flush();
  assert.match(ui.$('update-content').textContent, /Codeshi 0\.14\.0 is the latest version/);
});

test('Settings turns automatic update checks off and checks now', async () => {
  const ui = await browser({ desktop: true, workbench: true, update: { version: '0.14.0', supported: true, automatic: true, skipped: null, checkedAt: '2026-11-02T09:30:00.000Z', status: 'current', error: null, progress: null, blocked: null, latest: null } });
  await ui.window.relaySettings.open('preferences'); await flush();
  assert(ui.document.querySelectorAll('h3').some(heading => heading.textContent === 'Updates'));
  const automatic = ui.labelledInput('Check for updates automatically');
  assert.equal(automatic.checked, true);
  automatic.checked = false; automatic.dispatchEvent(new UIEvent('change')); await flush();
  assert.deepEqual(ui.updateCalls.at(-1), ['automatic', false]);
  ui.findButton('Check now').click(); await flush();
  assert.deepEqual(ui.updateCalls.at(-1), ['check']);
});


test('the Git panel stages changes and commits exactly what is staged, and offers committing without hooks only after a hook stops it', async () => {
  const ui = await browser({ insights: true });
  let repo = { folderId: 'frontend', name: 'Frontend', available: true, branch: 'main', totalChanges: 2, changes: [{ path: 'app.js', code: ' M', staged: false }, { path: 'notes.md', code: '??', staged: false }], stagedPaths: [], commits: [], committer: { name: 'Pat Example', email: 'pat@example.com' } };
  const posts = [], activity = () => ({ checkedAt: new Date().toISOString(), repositories: [clone(repo)] });
  let hookFails = true;
  ui.setIntercept((request, next) => {
    if (request.path === '/api/git' && request.method === 'GET') return response(activity());
    if (request.path === '/api/git/stage' && request.method === 'POST') {
      posts.push(['stage', clone(request.body)]);
      repo = { ...repo, changes: [{ path: 'app.js', code: 'M ', staged: true }, repo.changes[1]], stagedPaths: ['app.js'] };
      return response({ staged: true, git: activity() });
    }
    if (request.path === '/api/git/commit' && request.method === 'POST') {
      posts.push(['commit', clone(request.body)]);
      if (hookFails) { hookFails = false; return response({ error: 'A commit hook stopped the commit. Its output is below.', details: { code: 'hook', hooks: true, output: 'lint: 2 problems in app.js' } }, 409); }
      repo = { ...repo, totalChanges: 1, changes: [repo.changes[1]], stagedPaths: [] };
      return response({ commit: { hash: 'a'.repeat(40), shortHash: 'aaaaaaa', subject: 'Fix the header', branch: 'main', files: 1, hooks: false }, git: activity() });
    }
    return next();
  });
  ui.$('open-git').click(); await flush();
  const heads = () => ui.document.querySelectorAll('.git-section-head').map(head => head.children[0].textContent);
  assert.deepEqual(heads(), ['Changes']);
  assert.equal(ui.$('git-commit').hidden, false);
  assert.equal(ui.$('git-commit-button').disabled, true);
  assert.equal(ui.$('git-committer').textContent, 'as Pat Example');
  const labelled = label => ui.document.querySelectorAll('button').find(button => button.getAttribute('aria-label') === label);
  labelled('Stage app.js').click(); await flush();
  assert.deepEqual(posts[0], ['stage', { folderId: 'frontend', paths: ['app.js'] }]);
  assert.deepEqual(heads(), ['Staged changes', 'Changes']);
  assert(labelled('Unstage app.js'));
  assert.equal(ui.$('git-commit-button').textContent, 'Commit 1 file');
  assert.equal(ui.$('git-commit-button').disabled, true, 'A commit needs a message.');
  ui.$('git-commit-message').value = 'Fix the header'; ui.fire('git-commit-message', 'input');
  assert.equal(ui.$('git-commit-button').disabled, false);

  ui.$('git-commit').dispatchEvent(new UIEvent('submit')); await flush();
  assert.deepEqual(posts[1], ['commit', { folderId: 'frontend', message: 'Fix the header', expected: ['app.js'], skipHooks: false }]);
  assert.match(ui.$('git-commit-result').textContent, /A commit hook stopped the commit/);
  assert.equal(ui.document.querySelector('.git-commit-output').textContent, 'lint: 2 problems in app.js');
  assert.equal(ui.$('git-commit-message').value, 'Fix the header', 'The message is kept to try again.');
  ui.findButton('Commit without hooks').click(); await flush();
  assert.equal(posts[2][1].skipHooks, true);
  assert.equal(ui.$('git-commit-result').textContent, 'Committed aaaaaaa on main · not pushed');
  assert.equal(ui.$('git-commit-message').value, '');
  assert.deepEqual(heads(), ['Changes']);
  assert.equal(ui.findButton('Commit without hooks'), undefined);
});

test('the Git panel separates tracked edits from untracked folders and shows visible folder tabs across workspaces', async () => {
  const ui = await browser({ insights: true });
  const repo = { folderId: 'frontend', name: 'Frontend', available: true, branch: 'main', totalChanges: 3, changes: [{ path: 'app.js', code: ' M', staged: false }, { path: 'shots/', code: '??', staged: false, fileCount: 3, files: [{ path: 'shots/a.png' }, { path: 'shots/b.png' }, { path: 'shots/c.png' }] }, { path: 'big/', code: '??', staged: false, fileCount: 40 }], stagedPaths: [], commits: [], committer: { name: 'Pat Example', email: 'pat@example.com' } };
  const other = { folderId: 'web', name: 'Web', available: true, branch: 'main', totalChanges: 1, changes: [{ path: 'launch-video/', code: '??', staged: false, fileCount: 68 }], stagedPaths: [], commits: [], committer: { name: 'Pat Example', email: 'pat@example.com' } };
  ui.setIntercept((request, next) => request.path === '/api/git' && request.method === 'GET' ? response({ checkedAt: new Date().toISOString(), repositories: [repo, other] }) : next());
  ui.$('open-git').click(); await flush();
  assert.match(ui.$('git-summary').textContent, /1 changed/);
  assert.match(ui.$('git-summary').textContent, /2 untracked folders/);
  assert.equal(ui.$('git-commit-button').textContent, 'Commit 1 changed file');
  assert.deepEqual(ui.document.querySelectorAll('.git-section-head').map(node => node.children[0].textContent), ['Changes', 'Untracked folders']);
  assert.deepEqual(ui.document.querySelectorAll('.git-section-count').map(node => node.textContent), ['1', '2']);
  assert.match(ui.$('git-content').textContent, /shots\/.*3 files/);
  assert.match(ui.$('git-content').textContent, /big\/.*40 files/);
  assert.equal(ui.$('git-repository').hidden, true);
  assert.equal(ui.$('git-repo-tabs').hidden, false);
  assert.deepEqual(ui.$('git-repo-tabs').children.map(node => node.textContent), ['Frontend12 untracked', 'Web1 untracked']);
  assert.deepEqual(ui.$('git-repository').children.map(option => option.textContent), ['Frontend (1 changed · 2 untracked folders)', 'Web (1 untracked folder)']);
  assert.equal(ui.window.relayGit.fileTotal(repo), 1);
  assert.equal(ui.window.relayGit.untrackedFolderTotal(repo), 2);
  ui.$('git-repo-tabs').children[1].click(); await flush();
  assert.match(ui.$('git-summary').textContent, /1 untracked folder/);
  assert.equal(ui.$('git-commit-button').textContent, 'Commit');
  assert.equal(ui.$('git-commit-button').disabled, true);
});

test('with nothing staged, Commit commits only changed files and leaves untracked folders unstaged unless staged', async () => {
  const ui = await browser({ insights: true });
  let repo = { folderId: 'frontend', name: 'Frontend', available: true, branch: 'main', totalChanges: 2, changes: [{ path: 'app.js', code: ' M', staged: false }, { path: 'docs/', code: '??', staged: false, fileCount: 3 }], stagedPaths: [], commits: [], committer: { name: 'Pat Example', email: 'pat@example.com' } };
  const posts = [], activity = () => ({ checkedAt: new Date().toISOString(), repositories: [clone(repo)] });
  ui.setIntercept((request, next) => {
    if (request.path === '/api/git' && request.method === 'GET') return response(activity());
    if (request.path === '/api/git/stage') { posts.push(['stage', clone(request.body)]); repo = { ...repo, changes: [{ path: 'app.js', code: 'M ', staged: true }, { path: 'docs/', code: '??', staged: false, fileCount: 3 }], stagedPaths: ['app.js'] }; return response({ staged: true, git: activity() }); }
    if (request.path === '/api/git/commit') { posts.push(['commit', clone(request.body)]); repo = { ...repo, totalChanges: 1, changes: [{ path: 'docs/', code: '??', staged: false, fileCount: 3 }], stagedPaths: [] }; return response({ commit: { hash: 'b'.repeat(40), shortHash: 'bbbbbbb', subject: 'Ship it', branch: 'main', files: 1, hooks: true }, git: activity() }); }
    return next();
  });
  ui.$('open-git').click(); await flush();
  assert.equal(ui.$('git-commit-button').textContent, 'Commit 1 changed file');
  assert.equal(ui.$('git-commit-button').disabled, true, 'A commit needs a message.');
  ui.$('git-commit-message').value = 'Ship it'; ui.fire('git-commit-message', 'input');
  assert.equal(ui.$('git-commit-button').disabled, false, 'A message is enough when there are changed files.');
  ui.$('git-commit').dispatchEvent(new UIEvent('submit')); await flush();
  assert.deepEqual(posts, [['stage', { folderId: 'frontend', paths: ['app.js'] }], ['commit', { folderId: 'frontend', message: 'Ship it', expected: ['app.js'], skipHooks: false }]]);
  assert.equal(ui.$('git-commit-result').textContent, 'Committed bbbbbbb on main · not pushed');
  assert.equal(ui.$('git-commit-button').disabled, true);
});


test('the terminal opens shells as main tabs named after their folders, splits a tab into panes, and keeps each workspace’s shells to themselves', async () => {
  const ui = await browser({ terminalUI: true, commandsUI: true, moreProjects: true });
  const lists = new Map(), posts = [], names = { backend: 'Backend', api: 'API', frontend: 'Frontend' }; let counter = 0;
  ui.setIntercept((request, next) => {
    if (!request.path.startsWith('/api/terminal')) return next();
    const id = request.projectId, list = lists.get(id) || [];
    if (request.path === '/api/terminal') return response({ sessions: clone(list), shell: 'zsh' });
    posts.push([request.path.slice('/api/terminal/'.length), id, clone(request.body)]);
    if (request.path === '/api/terminal/start') {
      const { folderId, split, replace } = request.body, number = ++counter, sessionId = `${id}-shell-${number}`;
      const replaced = replace && list.find(item => item.id === replace), beside = split && list.find(item => item.id === split.of);
      const value = { id: sessionId, projectId: id, folderId, folderName: names[folderId] || folderId, cwd: `/workspace/${folderId}`, shell: '/bin/zsh', status: 'running', exitCode: null, signal: null, error: null, startedAt: new Date().toISOString(), endedAt: null, cols: request.body.cols, rows: request.body.rows,
        tabId: replaced?.tabId || beside?.tabId || sessionId, pane: replaced ? replaced.pane : beside ? 1 : 0, split: replaced ? replaced.split : beside ? split.direction : null, order: replaced?.order || beside?.order || number };
      lists.set(id, [...list.filter(item => item.id !== replace), value]);
      return response(value, 201);
    }
    if (request.path === '/api/terminal/stop') {
      const gone = list.find(item => item.id === request.body.id);
      lists.set(id, list.filter(item => item !== gone).map(item => item.tabId === gone?.tabId ? { ...item, pane: 0, split: null } : item));
      return response({ ...gone, status: 'stopped' });
    }
    return response({ written: 1 });
  });
  const streams = () => ui.eventSources.filter(source => source.url.startsWith('/api/terminal/stream'));
  const send = (stream, type, data) => stream.dispatchEvent(new UIEvent(type, { data: JSON.stringify(data) }));
  const visibleRows = () => ui.$('main-tool-tabs').querySelectorAll('.work-tab').filter(row => !row.hidden);
  const tabNames = () => visibleRows().map(row => row.querySelector('.main-tab-label').textContent);
  const selected = () => visibleRows().map(row => row.querySelector('.main-tab').getAttribute('aria-selected'));
  const activeAction = name => ui.$('tab-primary').querySelectorAll('button').find(button => button.dataset.terminalAction === name);
  const activeViews = () => ui.$('tab-primary').querySelector('.terminal-views');

  // A workspace with several folders asks which one the shell starts in, as a main tab beside Chat.
  ui.$('status-terminal').click(); await flush();
  assert.equal(ui.$('main-tabs').hidden, false); assert.equal(ui.$('chat-stage').hidden, true); assert.equal(ui.$('tab-primary').hidden, false);
  assert.equal(ui.$('status-terminal').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(tabNames(), ['New terminal']);
  const folders = ui.$('tab-primary').querySelectorAll('.terminal-folder');
  assert.deepEqual(folders.map(button => button.textContent), ['Frontend', 'Backend'], 'Each folder is a button that opens the shell there.');
  folders[1].click(); await flush();
  assert.deepEqual(posts[0], ['start', 'project-one', { folderId: 'backend', cols: 100, rows: 24 }]);
  const [first] = ui.terminals, [firstStream] = streams();
  assert.equal(firstStream.url, '/api/terminal/stream?projectId=project-one&id=project-one-shell-1');
  send(firstStream, 'reset', { data: 'welcome\r\n' }); send(firstStream, 'data', { data: '$ ' });
  assert.equal(first.written, 'welcome\r\n$ ');
  first.type('ls\r'); await flush();
  assert.deepEqual(posts.at(-1), ['input', 'project-one', { id: 'project-one-shell-1', data: 'ls\r' }]);
  assert.deepEqual(tabNames(), ['Backend'], 'The shell is a main tab named after its folder.');
  assert.equal(visibleRows()[0].dataset.state, 'running');

  // + in the main tab strip offers the workspace's folders and opens another shell in a tab of its own.
  ui.$('main-tab-new').click(); await flush();
  assert.deepEqual(tabNames(), ['Backend', 'New terminal']);
  ui.$('tab-primary').querySelectorAll('.terminal-folder')[0].click(); await flush();
  assert.deepEqual(posts.at(-1), ['start', 'project-one', { folderId: 'frontend', cols: 80, rows: 24 }]);
  assert.deepEqual([tabNames(), selected()], [['Backend', 'Frontend'], ['false', 'true']]);
  const frontend = ui.terminals[1];
  assert.equal(ui.$('tab-primary').contains(frontend.host), true);
  assert.equal(ui.$('tab-parking').contains(first.host), true);

  // The arrow keys move across Chat and the open tabs in #main-tabs, keeping one Tab stop.
  const arrow = key => { const event = new UIEvent('keydown', { key }); ui.$('main-tabs').dispatchEvent(event); return event.defaultPrevented; };
  assert.equal(arrow('ArrowLeft'), true);
  assert.deepEqual([selected(), ui.$('tab-primary').contains(first.host)], [['true', 'false'], true]);
  assert.equal(ui.document.activeElement, visibleRows()[0].querySelector('.main-tab'), 'Focus follows the tab the arrows chose.');
  assert.deepEqual([ui.$('main-tab-chat').tabIndex, ...visibleRows().map(row => row.querySelector('.main-tab').tabIndex)], [-1, 0, -1]);
  arrow('Home'); assert.equal(ui.$('main-tab-chat').getAttribute('aria-selected'), 'true');
  arrow('End'); assert.deepEqual(selected(), ['false', 'true']);
  assert.equal(arrow('a'), false, 'Other keys are left alone.');

  // Split puts a second shell in the same folder beside it, and input goes only to the pane it was typed in.
  activeAction('split').click(); await flush();
  assert.deepEqual(posts.at(-1), ['start', 'project-one', { folderId: 'frontend', cols: 80, rows: 24, split: { of: 'project-one-shell-2', direction: 'right' } }]);
  const beside = ui.terminals[2];
  assert.deepEqual(tabNames(), ['Backend', 'Frontend'], 'The split shell joins the open tab.');
  assert.deepEqual([activeViews().dataset.split, frontend.host.hidden, beside.host.hidden, beside.host.dataset.pane], ['right', false, false, '1']);
  assert.equal(activeAction('split').disabled, true, 'A tab holds two panes.');
  beside.type('npm run dev\r'); await flush();
  assert.deepEqual(posts.at(-1), ['input', 'project-one', { id: 'project-one-shell-3', data: 'npm run dev\r' }]);
  // End pane acts on the pane in use; the other pane stays as the tab's only one.
  activeAction('end').click(); await flush();
  assert.deepEqual(posts.at(-1), ['stop', 'project-one', { id: 'project-one-shell-3' }]);
  assert.deepEqual([beside.disposed, activeViews().dataset.split, frontend.host.hidden], [true, '', false]);
  // Closing a tab ends its shell, and returns cleanly.
  visibleRows()[1].querySelectorAll('.tab-action')[1].click(); await flush();
  assert.deepEqual(posts.at(-1), ['stop', 'project-one', { id: 'project-one-shell-2' }]);
  assert.deepEqual([tabNames(), frontend.disposed], [['Backend'], true]);

  // Another workspace gets its own shells, and the first one's input still goes to the first workspace.
  await ui.switchProject('project-two'); await flush();
  assert.deepEqual(tabNames(), [], 'Other workspace starts on Chat without the first workspace’s tabs.');
  ui.$('main-tab-new').click(); await flush();
  assert.deepEqual(posts.at(-1).slice(0, 2), ['start', 'project-two'], 'A single-folder workspace opens its shell at once.');
  const second = ui.terminals.at(-1), secondId = posts.length && lists.get('project-two')[0].id;
  assert.equal(ui.$('tab-primary').contains(second.host), true);
  assert.equal(ui.$('tab-parking').contains(first.host), true);
  first.type('pwd\r'); await flush();
  assert.deepEqual(posts.at(-1), ['input', 'project-one', { id: 'project-one-shell-1', data: 'pwd\r' }]);

  // Switching back to Chat, or opening Run in the sidebar, leaves shells running; the menu command toggles the terminal.
  ui.$('main-tab-chat').click(); await flush();
  assert.equal(ui.$('chat-stage').hidden, false); assert.equal(ui.$('tab-primary').hidden, true);
  assert.equal(ui.$('status-terminal').getAttribute('aria-pressed'), 'false');
  ui.window.relayUI.commands.terminal(); await flush();
  assert.equal(ui.$('tab-primary').hidden, false); assert.equal(ui.$('tab-primary').contains(second.host), true);
  assert.equal(ui.$('status-terminal').getAttribute('aria-pressed'), 'true');
  ui.$('sidebar-tab-run').click(); await flush();
  assert.equal(ui.$('sidebar-run').hidden, false);
  assert(!posts.some(([name, id]) => name === 'stop' && id === 'project-two'));

  // Ending a shell stops it; an exited shell keeps its output, marks failure on non-zero exit, and offers Start again in its own tab.
  activeAction('end').click(); await flush();
  assert.deepEqual(posts.at(-1), ['stop', 'project-two', { id: secondId }]);
  assert.equal(second.disposed, true);
  await ui.switchProject('project-one'); await flush();
  visibleRows()[0].querySelector('.main-tab').click(); await flush();
  assert.equal(ui.$('tab-primary').contains(first.host), true, 'The first workspace’s shell returns as it was.');
  send(firstStream, 'exit', { ...lists.get('project-one')[0], status: 'exited', exitCode: 1 });
  assert.equal(firstStream.closed, true);
  assert.match(first.written, /\[The shell exited with code 1\. Its output stays until you close this tab or start a new session\.\]/, 'The exit is said once, in the terminal.');
  assert.equal(ui.$('tab-primary').querySelector('.terminal-message').hidden, true);
  assert.equal(visibleRows()[0].dataset.state, 'failed');
  assert.equal(activeAction('restart').hidden, false); assert.equal(activeAction('end').hidden, true);
  activeAction('restart').click(); await flush();
  assert.deepEqual(posts.at(-1), ['start', 'project-one', { folderId: 'backend', cols: 80, rows: 24, replace: 'project-one-shell-1' }]);
  assert.deepEqual([tabNames(), first.disposed], [['Backend'], true], 'The new shell takes the ended one’s tab.');
});

// A shell in the real xterm.js: a test prints to it, finds the links a pointer over a row would find (addresses the web
// links addon spots, and links a program marked up itself with OSC 8), and clicks them as xterm does: with Ctrl held
// unless it says otherwise, which opens a link at once (#161). files stands in for the server's answers about printed
// paths: each path the workspace has, and where.
async function realShell({ files = {}, intercept = null, ...options } = {}) {
  const ui = await browser({ terminalUI: true, realTerminal: true, ...options }), inputs = [], sessions = [], asked = [];
  ui.setIntercept((request, next) => {
    if (intercept) { const answer = intercept(request); if (answer) return answer; }
    if (!request.path.startsWith('/api/terminal')) return next();
    if (request.path === '/api/terminal') return response({ sessions: clone(sessions), shell: 'zsh' });
    if (request.path === '/api/terminal/paths') { asked.push(clone(request.body)); return response({ paths: request.body.paths.map(path => files[path] || null) }); }
    if (request.path === '/api/terminal/input') inputs.push(request.body.data);
    if (request.path === '/api/terminal/start') { const started = { id: 'shell-1', projectId: 'project-one', folderId: 'frontend', folderName: 'Frontend', cwd: '/workspace/example/frontend', shell: '/bin/zsh', status: 'running', exitCode: null, signal: null, error: null, startedAt: '2026-11-06T00:00:00.000Z', endedAt: null, cols: request.body.cols, rows: request.body.rows, tabId: 'shell-1', pane: 0, split: null, order: 1 }; sessions.push(started); return response(started, 201); }
    return response({ written: 1 });
  });
  ui.$('status-terminal').click(); await flush();
  ui.$('tab-primary').querySelectorAll('.terminal-folder')[0].click(); await flush();
  const [term] = ui.terminals, stream = ui.eventSources.find(source => source.url.startsWith('/api/terminal/stream'));
  const print = text => { stream.dispatchEvent(new UIEvent('data', { data: JSON.stringify({ data: text }) })); return new Promise(resolve => term.write('', resolve)); };
  const row = text => { const buffer = term.buffer.active; for (let y = 0; y < buffer.length; y++) if (buffer.getLine(y).translateToString(true).includes(text)) return y + 1; throw new Error(`Nothing printed ${text}`); };
  // xterm asks each of its link providers about the row under the pointer; rows count from 1.
  const links = (text, below = 0) => [...term._core._linkProviderService.linkProviders].flatMap(provider => { let found = []; provider.provideLinks(row(text) + below, list => { found = list || []; }); return found; });
  // File paths are checked with the server first, so their links come a moment later.
  const later = async (text, below = 0) => { const lists = await Promise.all([...term._core._linkProviderService.linkProviders].map(provider => new Promise(resolve => provider.provideLinks(row(text) + below, list => resolve(list || []))))); await flush(); return lists.flat(); };
  const click = async (link, button = 0, keys = { ctrlKey: true }) => { link.activate(new UIEvent('mouseup', { button, clientX: 120, clientY: 200, ...keys }), link.text); await flush(); };
  const notice = () => { const node = ui.$('tab-primary').querySelector('.terminal-message') || ui.$('terminal-message'); return !node || node.hidden ? '' : node.textContent; };
  const menu = ui.$('terminal-link-menu'), items = () => menu.querySelectorAll('.terminal-link-item').map(item => [item.dataset.action, item.textContent]);
  return { ui, term, inputs, asked, print, row, links, later, click, notice, menu, items };
}

test('links in the terminal open in the browser at once with Ctrl-click, also when they wrap or a program marks them up, and one that can’t open says why', async () => {
  const { ui, term, inputs, print, row, links, click, notice } = await realShell({ desktop: true });
  const refused = 'That link didn’t open. The terminal opens HTTPS links, and HTTP links to localhost, without a name or password.';
  await print('  VITE v7.1.0  ready in 312 ms\r\n\r\n  Local:   http://localhost:5173/\r\n');
  const [local] = links('Local:');
  assert.equal(local.text, 'http://localhost:5173/');
  await click(local);
  assert.deepEqual(ui.externalLinks, ['http://localhost:5173/']);
  assert.equal(notice(), '');

  // An address longer than the terminal is wide wraps onto the next line and is still one link, from either line.
  const pull = 'https://github.com/AhmedNavaz/codeshi/pull/new/terminal-links?expand=1&title=Open+links+printed+in+the+terminal';
  await print(`remote: Create a pull request for 'terminal-links' on GitHub by visiting:\r\nremote:      ${pull}\r\n`);
  assert.equal(term.buffer.active.getLine(row('remote:      ')).isWrapped, true, 'The address wrapped.');
  assert.deepEqual(links('remote:      ').map(link => link.text), [pull]);
  const [continued] = links('remote:      ', 1);
  assert.equal(continued.text, pull, 'Its second line is the same link.');
  await click(continued);
  assert.equal(ui.externalLinks.at(-1), pull);

  // A link a program marks up itself (OSC 8) opens the same way; its text needn't be the address, so pointing at it shows where it goes.
  await print('\x1b]8;;https://github.com/AhmedNavaz/codeshi/issues/83\x1b\\issue 83\x1b]8;;\x1b\\ and \x1b]8;;file:///etc/hosts\x1b\\hosts\x1b]8;;\x1b\\\r\n');
  const [issue, hosts] = links('issue 83');
  assert.deepEqual([issue.text, hosts.text], ['https://github.com/AhmedNavaz/codeshi/issues/83', 'file:///etc/hosts']);
  issue.hover(new UIEvent('mousemove'), issue.text);
  assert.equal(term.host.title, 'https://github.com/AhmedNavaz/codeshi/issues/83');
  issue.leave(new UIEvent('mouseleave'), issue.text);
  assert.equal(term.host.title, '');
  await click(issue);
  assert.equal(ui.externalLinks.at(-1), 'https://github.com/AhmedNavaz/codeshi/issues/83');

  // A link the bridge wouldn't open says why in the panel instead, and the next link that opens clears that.
  await print('Docs: http://example.com/docs or https://ahmed@github.com/AhmedNavaz or \x1b]8;;https://:secret@github.com/AhmedNavaz\x1b\\the repository\x1b]8;;\x1b\\\r\n');
  const [secret, plain, named] = links('Docs:');
  assert.deepEqual([secret.text, plain.text, named.text], ['https://:secret@github.com/AhmedNavaz', 'http://example.com/docs', 'https://ahmed@github.com/AhmedNavaz']);
  // A file link to a file outside the workspace's folders stays closed too (#161).
  await click(hosts);
  assert.equal(notice(), 'That file isn’t in this workspace’s folders, so it stays closed.');
  await click(local);
  for (const [link, why] of [[plain, 'Plain HTTP to another computer stays closed.'], [named, 'So does an address with a name in it.'], [secret, 'Or a password.']]) {
    const opened = ui.externalLinks.length;
    await click(link);
    assert.deepEqual([notice(), ui.externalLinks.length], [refused, opened], why);
    await click(local);
    assert.deepEqual([notice(), ui.externalLinks.at(-1)], ['', 'http://localhost:5173/']);
  }
  const opened = ui.externalLinks.length;

  // When the bridge refuses one anyway, the panel says what it said.
  ui.window.relayDesktop.openExternal = async () => { throw new Error("Error invoking remote method 'relay:open-external': Error: Only HTTPS or local test links without credentials may open"); };
  await click(issue);
  assert.equal(notice(), 'That link didn’t open. Only HTTPS or local test links without credentials may open');

  // A right-click, or a drag that selects text in a link, doesn't open it, and clicking links never types into the shell.
  ui.window.relayDesktop.openExternal = async url => { ui.externalLinks.push(url); };
  await click(local, 2);
  assert.equal(ui.externalLinks.length, opened);
  term.hasSelection = () => true;
  await click(local);
  assert.equal(ui.externalLinks.length, opened);
  delete term.hasSelection;
  await click(local);
  assert.equal(ui.externalLinks.length, opened + 1);
  assert.deepEqual(inputs, []);
});

test('Add to message puts the terminal selection, or the screen, in the message box as a code block, shortened and with secrets pointed out', async () => {
  const { ui, term, inputs, print } = await realShell();
  const input = ui.$('message-input'), button = ui.$('tab-primary').querySelectorAll('button').find(item => item.dataset.terminalAction === 'capture'), said = () => ui.$('notice-text')?.textContent || ui.$('notice').textContent;
  assert.equal(button.hidden, false);
  assert.match(button.title, /^Add the terminal screen to your message/);
  await print('$ npm test\r\nFAIL test/a.test.mjs\r\n  expected 1, got 2\r\n');
  // Nothing selected: the screen as it shows, without its empty rows, naming the folder.
  input.value = 'Why does this fail?';
  button.click(); await flush();
  assert.equal(input.value, 'Why does this fail?\n\nTerminal output from `Frontend`:\n\n```text\n$ npm test\nFAIL test/a.test.mjs\n  expected 1, got 2\n```\n');
  assert.match(said(), /^The terminal screen is in the message box\. Nothing is sent until you send the message\.$/);
  assert.deepEqual(inputs, [], 'Adding output types nothing into the shell.');
  // A selection is taken instead, and the button says so. The test's terminal is never laid out, so it has no
  // selection of its own; this stands in for one.
  let selection = 'FAIL test/a.test.mjs';
  term.hasSelection = () => Boolean(selection); term.getSelection = () => selection;
  await ui.window.relayTerminal.open(); await flush();
  assert.match(button.title, /^Add the selection to your message/);
  input.value = '';
  button.click(); await flush();
  assert.equal(input.value, 'Terminal output from `Frontend`:\n\n```text\nFAIL test/a.test.mjs\n```\n');
  assert.match(said(), /^The selected terminal output is in the message box/);
  selection = '';
  // Output holding backticks gets a longer fence, and a likely secret is left in and pointed out.
  term.reset(); await print('```js\r\nAPI_KEY=abcdefghijklmnop1234\r\n');
  input.value = '';
  button.click(); await flush();
  assert.equal(input.value, 'Terminal output from `Frontend`:\n\n````text\n```js\nAPI_KEY=abcdefghijklmnop1234\n````\n');
  assert.match(said(), /It may contain a secret, such as a token, key or password\. Check it before you send\.$/);
  // A long selection keeps its first 50 and last 150 lines.
  selection = Array.from({ length: 300 }, (_, index) => `line ${index + 1}`).join('\n');
  input.value = '';
  button.click(); await flush();
  const lines = input.value.split('\n');
  assert.equal(lines.length, 2 + 1 + 201 + 1 + 1);
  assert.deepEqual([lines[3], lines[52], lines[53], lines[54], lines[203]], ['line 1', 'line 50', '… 100 lines left out …', 'line 151', 'line 300']);
  assert.match(said(), /It was shortened: the start and end are kept\.$/);
  // The detector matches the one conversation export uses.
  const page = fs.readFileSync(new URL('../public/terminal.js', import.meta.url), 'utf8'), shared = fs.readFileSync(new URL('../src/collaboration-format.mjs', import.meta.url), 'utf8');
  for (const [, source] of shared.matchAll(/\['(?:private-key|credential)', (\/.+\/)g?i?\],/g)) assert(page.includes(source), `The terminal should look for ${source}`);
});

test('in a web browser, a link in the terminal opens in a new tab, under the same rules', async () => {
  const { ui, print, links, click, notice } = await realShell();
  const tabs = []; ui.window.open = (...args) => { tabs.push(args); return null; };
  await print('Serving on http://127.0.0.1:8000/ and http://[::1]:3000/, docs at https://example.com/docs and http://example.com/\r\n');
  const found = links('Serving');
  assert.deepEqual(found.map(link => link.text), ['http://127.0.0.1:8000/', 'http://[::1]:3000/', 'https://example.com/docs', 'http://example.com/']);
  for (const link of found.slice(0, 3)) await click(link);
  assert.deepEqual(tabs, ['http://127.0.0.1:8000/', 'http://[::1]:3000/', 'https://example.com/docs'].map(url => [url, '_blank', 'noopener,noreferrer']));
  assert.equal(notice(), '');
  // Plain HTTP to another computer, another kind of address on this one and a marked-up link that isn't an address stay
  // closed and say why.
  await print('Debugger at \x1b]8;;ws://127.0.0.1:9229/\x1b\\ws://127.0.0.1:9229/\x1b]8;;\x1b\\ and \x1b]8;;not an address\x1b\\notes\x1b]8;;\x1b\\\r\n');
  const closed = [found[3], ...links('Debugger at')];
  assert.deepEqual(closed.map(link => link.text), ['http://example.com/', 'ws://127.0.0.1:9229/', 'not an address']);
  for (const link of closed) {
    const opened = tabs.length;
    await click(link);
    assert.deepEqual([notice(), tabs.length], ['That link didn’t open. The terminal opens HTTPS links, and HTTP links to localhost, without a name or password.', opened], link.text);
    await click(found[0]);
    assert.equal(notice(), '');
  }
});

test('a click on a terminal link opens a menu with the whole address, Copy, your browser and, for a local address, Codeshi’s preview; Escape, a click elsewhere or scrolling closes it (#161)', async () => {
  const { ui, term, print, links, click, menu, items, notice } = await realShell({ desktop: true, previewUI: true });
  const plain = {}, activeAction = () => ui.document.activeElement?.dataset?.action, key = name => menu.dispatchEvent(new UIEvent('keydown', { key: name }));
  await print('  Local:   http://localhost:5173/\r\n  Docs:    https://vite.dev/guide/\r\n');
  const [local] = links('Local:'), [docs] = links('Docs:');
  await click(local, 0, plain);
  assert.deepEqual([menu.hidden, ui.$('terminal-link-target').textContent, menu.getAttribute('aria-label')], [false, 'http://localhost:5173/', 'Link']);
  assert.deepEqual(items(), [['copy', ''], ['browser', 'Open in your browserCtrl+click'], ['preview', 'Open in Codeshi’s previewCtrl+Shift+click']]);
  assert.deepEqual([ui.externalLinks, ui.previewOpens], [[], []], 'Nothing opens until an item is chosen.');
  // It opens on its first choice and moves with the arrow keys, round to Copy beside the address.
  assert.equal(activeAction(), 'browser');
  key('ArrowDown'); assert.equal(activeAction(), 'preview');
  key('ArrowDown'); assert.equal(activeAction(), 'copy');
  key('End'); assert.equal(activeAction(), 'preview');
  ui.document.activeElement.click(); await flush();
  assert.deepEqual([menu.hidden, ui.previewOpens], [true, [{ projectId: 'project-one', url: 'http://localhost:5173/' }]]);
  // Copy takes the whole address.
  await click(local, 0, plain);
  menu.querySelector('.terminal-link-copy').click(); await flush();
  assert.deepEqual([menu.hidden, ui.copiedTexts.at(-1)], [true, 'http://localhost:5173/']);
  // Escape, a click elsewhere or scrolling closes it, and nothing opens.
  await click(local, 0, plain); key('Escape');
  assert.equal(menu.hidden, true);
  await click(local, 0, plain); ui.document.dispatchEvent(new UIEvent('mousedown', { target: ui.$('message-input') }));
  assert.equal(menu.hidden, true);
  await click(local, 0, plain); ui.document.dispatchEvent(new UIEvent('wheel', { target: term.host }));
  assert.equal(menu.hidden, true);
  assert.deepEqual(ui.externalLinks, []);
  // Another computer's address has no preview, and the shortcut for it shows the menu rather than doing nothing.
  await click(docs, 0, plain);
  assert.deepEqual(items().map(([action]) => action), ['copy', 'browser']);
  await click(docs, 0, { ctrlKey: true, shiftKey: true });
  assert.equal(menu.hidden, false);
  key('Escape');
  // The shortcuts skip the menu: Ctrl-click opens the browser, Ctrl+Shift-click the preview.
  await click(local, 0, { ctrlKey: true, shiftKey: true });
  await click(docs);
  assert.deepEqual([menu.hidden, ui.previewOpens.length, ui.externalLinks], [true, 2, ['https://vite.dev/guide/']]);
  // A right-click still does what it did, and the rules for which links open are unchanged.
  await click(local, 2, plain);
  assert.equal(menu.hidden, true);
  await print('See http://example.com/\r\n');
  await click(links('See')[0], 0, plain);
  assert.deepEqual([menu.hidden, notice()], [true, 'That link didn’t open. The terminal opens HTTPS links, and HTTP links to localhost, without a name or password.']);
});

test('file paths a command prints open from the same menu: in Codeshi at their line, in Finder, or copied, and only files in the workspace are links (#161)', async () => {
  const lines = Array.from({ length: 50 }, (_, index) => `line ${index + 1}`).join('\n'), previews = [], revealed = [];
  const frontend = { folderId: 'frontend', folderName: 'Frontend', relative: 'src/app.js', absolute: '/workspace/example/frontend/src/app.js' };
  const files = { 'src/app.js': frontend, '/workspace/example/frontend/src/app.js': frontend, '/workspace/example/backend/lib/db.ts': { folderId: 'backend', folderName: 'Backend', relative: 'lib/db.ts', absolute: '/workspace/example/backend/lib/db.ts' } };
  const intercept = request => request.path === '/api/files/preview' ? (previews.push(clone(request.params)), response({ name: request.params.path.split('/').pop(), kind: 'text', mime: 'text/plain', bytes: lines.length, text: lines })) : null;
  const { ui, print, later, click, menu, items, asked } = await realShell({ desktop: true, files, intercept });
  ui.window.relayDesktop.revealFile = async input => { revealed.push(clone(input)); return true; };
  await print('FAIL  src/app.js:42:7 expected 1, got 2\r\n/workspace/example/backend/lib/db.ts(3,5): error TS2322\r\n    at file:///workspace/example/frontend/src/app.js:10:3\r\nsee missing.js:1 and/or v1.2.3 http://localhost:5173/\r\n');
  const [failure] = await later('FAIL'), [typed] = await later('error TS2322'), [traced] = await later('at file:'), others = await later('see missing');
  assert.deepEqual([failure.text, typed.text, traced.text], ['src/app.js:42:7', '/workspace/example/backend/lib/db.ts(3,5)', 'file:///workspace/example/frontend/src/app.js:10:3']);
  assert.deepEqual(others.map(link => link.text), ['http://localhost:5173/'], 'A path that isn’t a file of the workspace stays plain text.');
  assert.deepEqual(asked.map(body => body.paths), [['src/app.js'], ['/workspace/example/backend/lib/db.ts'], ['/workspace/example/frontend/src/app.js'], ['missing.js', 'and/or']]);
  assert(asked.every(body => body.id === 'shell-1'));
  // The answers are kept a moment, so pointing along the output again doesn't ask again.
  await later('FAIL');
  assert.equal(asked.length, 4);
  // A plain click shows the menu with the full path and its line.
  await click(failure, 0, {});
  assert.deepEqual([menu.hidden, ui.$('terminal-link-target').textContent, menu.getAttribute('aria-label')], [false, '/workspace/example/frontend/src/app.js:42:7', 'File']);
  assert.deepEqual(items(), [['codeshi', 'Open in CodeshiCtrl+click'], ['reveal', 'Show in FolderCtrl+Shift+click'], ['copy-path', 'Copy path']]);
  menu.querySelectorAll('.terminal-link-item')[0].click(); await flush();
  assert.deepEqual(previews, [{ folderId: 'frontend', path: 'src/app.js', projectId: 'project-one' }], 'The folder’s own file, never a task’s copy.');
  assert.equal(ui.$('file-preview').hidden, false);
  assert.deepEqual(ui.$('file-preview-content').querySelectorAll('.review-line').map(row => row.textContent), ['42line 42']);
  await click(failure, 0, {});
  menu.querySelectorAll('.terminal-link-item')[2].click(); await flush();
  assert.equal(ui.copiedTexts.at(-1), '/workspace/example/frontend/src/app.js');
  // The shortcuts skip the menu.
  await click(typed, 0, { ctrlKey: true, shiftKey: true });
  assert.deepEqual([menu.hidden, revealed], [true, [{ projectId: 'project-one', folderId: 'backend', relative: 'lib/db.ts' }]]);
  await click(traced);
  assert.deepEqual(previews.at(-1), { folderId: 'frontend', path: 'src/app.js', projectId: 'project-one' });
  // A program's own file link (OSC 8) to a workspace file opens the same way.
  await print('Open \x1b]8;;file:///workspace/example/backend/lib/db.ts\x1b\\the database file\x1b]8;;\x1b\\\r\n');
  const marked = (await later('the database file')).find(link => link.text.startsWith('file:'));
  await click(marked, 0, {});
  assert.deepEqual([menu.hidden, ui.$('terminal-link-target').textContent], [false, '/workspace/example/backend/lib/db.ts']);
});

test('Settings can make a plain click open a terminal link or file at once, and in a web browser the menu offers only what a browser can do (#161)', async () => {
  const files = { 'src/app.js': { folderId: 'frontend', folderName: 'Frontend', relative: 'src/app.js', absolute: '/workspace/example/frontend/src/app.js' } };
  const intercept = request => request.path === '/api/files/preview' ? response({ name: 'app.js', kind: 'text', mime: 'text/plain', bytes: 3, text: 'one' }) : null;
  const { ui, print, links, later, click, menu, items } = await realShell({ files, intercept, workbench: true });
  const tabs = []; ui.window.open = (...args) => { tabs.push(args); return null; };
  await print('Local: http://localhost:5173/ and src/app.js:1\r\n');
  const [local] = links('Local:'), [file] = (await later('Local:')).filter(link => !link.text.startsWith('http'));
  await click(local, 0, {});
  assert.deepEqual(items(), [['copy', ''], ['browser', 'Open in a new tabCtrl+click']], 'No preview in a web browser.');
  await click(file, 0, {});
  assert.deepEqual(items(), [['codeshi', 'Open in CodeshiCtrl+click'], ['copy-path', 'Copy path']], 'No Finder either.');
  ui.document.dispatchEvent(new UIEvent('mousedown', { target: ui.$('message-input') }));
  // Settings › General › Terminal: a plain click does the first item, as clicks did before.
  await ui.window.relaySettings.open('general'); await flush();
  const select = ui.$('settings-terminal-click');
  assert.equal(select.value, 'menu');
  select.value = 'open'; select.dispatchEvent(new UIEvent('change'));
  assert.equal(ui.storage.get('codeshi:terminal-click'), 'open');
  await click(local, 0, {});
  assert.deepEqual([menu.hidden, tabs], [true, [['http://localhost:5173/', '_blank', 'noopener,noreferrer']]]);
  await click(file, 0, {});
  assert.deepEqual([menu.hidden, ui.$('file-preview').hidden], [true, false]);
});

test('voice input fills the message box as you speak, Esc cancels it, and a run started by voice is summarized aloud', async () => {
  const ui = await browser({ voiceUI: true, stored: { 'throughline:voice': JSON.stringify({ sendAfter: true }) } });
  const posts = [];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/voice') return response({ supported: true, helper: 'ready', speech: 'authorized', microphone: 'authorized', onDevice: true, locale: 'en-US' });
    if (request.path.startsWith('/api/voice/')) { posts.push([request.path.slice(11), clone(request.body)]); return response(request.path === '/api/voice/start' ? { id: `v${posts.length}`, status: 'starting' } : {}, request.path === '/api/voice/start' ? 201 : 200); }
    return next();
  });
  ui.window.relayVoice.settings(ui.document.createElement('section')); await flush();
  const mic = ui.$('voice-input'), input = ui.$('message-input');
  assert.equal(mic.hidden, false);
  const send = (stream, type, data) => stream.dispatchEvent(new UIEvent(type, { data: JSON.stringify({ type, ...data }) }));
  const stream = () => ui.eventSources.filter(source => source.url.startsWith('/api/voice/stream')).at(-1);

  // Esc while listening puts the message box back as it was.
  input.value = 'Draft'; ui.fire('message-input', 'input');
  mic.click(); await flush();
  send(stream(), 'ready'); send(stream(), 'partial', { text: 'never mind' });
  assert.equal(input.value, 'Draft never mind');
  ui.document.dispatchEvent(new UIEvent('keydown', { key: 'Escape' })); await flush();
  assert.equal(input.value, 'Draft');
  assert.deepEqual(posts.at(-1), ['cancel', { id: 'v1' }]);
  assert.equal(stream().closed, true);

  // What is heard joins the draft as it comes; stopping keeps it.
  input.value = 'Fix'; ui.fire('message-input', 'input');
  mic.click(); await flush();
  assert.equal(stream().url, '/api/voice/stream?id=v3');
  send(stream(), 'ready');
  assert.equal(mic.getAttribute('aria-pressed'), 'true');
  assert.match(ui.$('voice-status-text').textContent, /Listening/);
  assert.equal(ui.$('voice-status-where').hidden, false);
  assert.match(fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), /<div id="voice-status"[^>]*role="status"[^>]*>(?:(?!<\/div>).)*<span id="voice-status-where"[^>]*>On this Mac<\/span>/, 'Inside the status, so a screen reader hears it.');
  send(stream(), 'partial', { text: 'the header' });
  assert.equal(input.value, 'Fix the header');
  mic.click(); await flush();
  assert.deepEqual(posts.at(-1), ['stop', { id: 'v3' }]);
  send(stream(), 'final', { text: 'the header colour.' });
  assert.equal(input.value, 'Fix the header colour.');
  assert.equal(mic.getAttribute('aria-pressed'), 'false');

  // "Send when I stop talking" counts down, then sends.
  assert.match(ui.$('voice-status-text').textContent, /Sending in 3/);
  for (let tick = 0; tick < 4 && !ui.requests.some(request => request.path.endsWith('/messages')); tick++) { ui.runTimers(); await flush(); }
  assert.equal(ui.requests.find(request => request.path.endsWith('/messages')).body.text, 'Fix the header colour.');

  // The run it started is summarized aloud from what it recorded, without another agent call.
  const c = ui.canonical.get('project-one'), startedAt = '2026-11-02T10:00:00.000Z';
  c.status = 'running'; c.activeRun = { id: 'run-voice', provider: 'claude', phase: 'tool', startedAt }; await ui.window.relayUI.refresh();
  c.messages.push(
    { id: 'step-1', runId: 'run-voice', role: 'activity', text: 'File changes: [{"path":"src/header.css","kind":"modify"},{"path":"src/theme.js","kind":"modify"}]' },
    { id: 'step-2', runId: 'run-voice', role: 'activity', text: '$ npm test\n12 passing' },
    { id: 'reply', runId: 'run-voice', role: 'assistant', provider: 'claude', text: 'Done. The header now uses the **brand colour** from `theme.js`.\n\n```css\n.header { color: var(--brand); }\n```\n\nI also checked the dark theme.' });
  c.status = 'complete'; c.activeRun = null; c.lastRun = { id: 'run-voice', provider: 'claude', status: 'complete', startedAt, endedAt: '2026-11-02T10:01:40.000Z' };
  await ui.window.relayUI.refresh();
  assert.deepEqual(ui.spoken, ['Done. The header now uses the brand colour from theme.js.', 'I also checked the dark theme.'], 'Only the reply, as written, without the code.');
  assert.equal(ui.$('voice-status-text').textContent, 'Reading the reply aloud');
  assert.deepEqual([...ui.window.relayVoice.replyAloud({ provider: 'claude', status: 'complete', elapsedMs: 5000 }, [{ role: 'assistant', text: '| a | b |\n|---|---|\n| 1 | 2 |' }])], ['Claude finished in 5 seconds.'], 'A reply with nothing to say falls back to the short summary.');

  // A run started by typing is not read aloud unless that is chosen.
  c.status = 'running'; c.activeRun = { id: 'run-typed', provider: 'codex', startedAt }; await ui.window.relayUI.refresh();
  c.status = 'complete'; c.activeRun = null; c.lastRun = { id: 'run-typed', provider: 'codex', status: 'complete', startedAt, endedAt: startedAt }; await ui.window.relayUI.refresh();
  assert.equal(ui.spoken.length, 2);
  assert.equal(ui.window.relayVoice.summarize({ provider: 'codex', status: 'failed', errorCategory: 'quota' }, []), 'Codex stopped at a usage limit.');
});

test('a voice conversation keeps listening, sends on a final “send”, adds to a running task, and approves only after “yes, approve”', async () => {
  let now = Date.parse('2026-11-10T10:00:00.000Z');
  const ui = await browser({ voiceUI: true, clock: () => now, stored: { 'throughline:voice': JSON.stringify({ mode: 'conversation' }) } });
  const posts = [], notes = [], answers = [], c = ui.canonical.get('project-one');
  ui.setIntercept((request, next) => {
    if (request.path === '/api/voice') return response({ supported: true, helper: 'ready', speech: 'authorized', microphone: 'authorized', onDevice: true, locale: 'en-US' });
    if (request.path.startsWith('/api/voice/')) { posts.push([request.path.slice(11), clone(request.body)]); return response(request.path === '/api/voice/start' ? { id: `v${posts.length}`, status: 'starting' } : {}, request.path === '/api/voice/start' ? 201 : 200); }
    if (request.path.endsWith('/steer')) { notes.push(request.body.text); return response({ added: true }); }
    if (request.path.endsWith('/approval')) { answers.push(clone(request.body)); c.pendingApprovals = []; return response({ resolved: true }); }
    return next();
  });
  ui.window.relayVoice.settings(ui.document.createElement('section')); await flush();
  const mic = ui.$('voice-input'), input = ui.$('message-input');
  const send = (type, data) => stream().dispatchEvent(new UIEvent(type, { data: JSON.stringify({ type, ...data }) }));
  const stream = () => ui.eventSources.filter(source => source.url.startsWith('/api/voice/stream')).at(-1);
  const starts = () => posts.filter(([action]) => action === 'start').length;
  const pause = async () => { ui.runTimers(); await flush(); };
  // Conversation belongs to Normal view: in Plan view the microphone dictates, and there is no mode arrow.
  const plan = on => { ui.$('app-shell').classList.toggle('plan', on); ui.window.dispatchEvent(new UIEvent('relay-flow')); };
  assert.match(mic.title, /^Start a voice conversation/); assert.equal(ui.$('voice-mode').hidden, false);
  plan(true);
  assert.match(mic.title, /^Voice input/); assert.equal(ui.$('voice-mode').hidden, true);
  plan(false);
  assert.match(mic.title, /^Start a voice conversation/); assert.equal(ui.$('voice-mode').hidden, false);
  const choice = mode => [...ui.$('voice-menu').children].find(item => item.dataset.mode === mode);
  assert.equal(choice('conversation').getAttribute('aria-checked'), 'true');
  choice('dictation').click(); assert.match(mic.title, /^Voice input/); assert.equal(JSON.parse(ui.storage.get('throughline:voice')).mode, 'dictation');
  choice('conversation').click(); assert.match(mic.title, /^Start a voice conversation/); assert.equal(choice('conversation').getAttribute('aria-checked'), 'true');

  // "send" inside a sentence is part of the message, and a session that runs out is followed by another.
  mic.click(); await flush(); send('ready');
  assert.equal(mic.getAttribute('aria-pressed'), 'true');
  assert.match(ui.$('voice-status-text').textContent, /say “send” to send/);
  send('partial', { text: 'Send the email after login' }); await pause();
  assert.equal(input.value, 'Send the email after login');
  assert.equal(ui.requests.filter(request => request.path.endsWith('/messages')).length, 0, 'Not a command in the middle of a message.');
  send('final', { text: 'Send the email after login' }); await flush();
  assert.equal(starts(), 2, 'Listening starts again after the two-minute limit.');
  send('ready'); send('partial', { text: 'and log it. Send.' }); await pause();
  const sent = ui.requests.filter(request => request.path.endsWith('/messages'));
  assert.equal(sent.length, 1); assert.equal(sent[0].body.text, 'Send the email after login and log it.');
  assert.deepEqual(posts.find(([action, body]) => action === 'cancel' && body.id === 'v2'), ['cancel', { id: 'v2' }], 'The session that heard “send” ends…');
  assert.equal(starts(), 3, '…and the next one starts.');

  // While a run works, a message said and sent goes into it.
  c.status = 'running'; c.canAddToRun = true; c.activeRun = { id: 'run-one', provider: 'claude', startedAt: new Date().toISOString() }; await ui.window.relayUI.refresh();
  send('ready');
  assert.match(ui.$('voice-status-text').textContent, /add it to this run/);
  send('partial', { text: 'Also add a tooltip, send' }); await pause();
  assert.deepEqual(notes, ['Also add a tooltip']);

  // An approval is read out with the microphone off; "approve" alone asks again, and "yes, approve" approves.
  const spokenBefore = ui.spoken.length, listened = starts();
  c.pendingApprovals = [{ id: 'a1', runId: 'run-one', provider: 'claude', kind: 'commandExecution', command: 'npm test' }]; await ui.window.relayUI.refresh();
  assert.deepEqual(ui.spoken.slice(spokenBefore), ['Claude wants to run npm test. Say approve or deny.']);
  assert.equal(stream().closed, true, 'Listening pauses while Codeshi speaks.');
  ui.window.speechSynthesis.utterances.at(-1).onend(); await flush();
  assert.equal(starts(), listened + 1);
  send('ready'); assert.match(ui.$('voice-status-text').textContent, /Say “approve” or “deny”/);
  send('partial', { text: 'Approve.' }); await pause();
  assert.deepEqual(answers, [], 'Approve alone never approves.');
  assert.equal(ui.spoken.at(-1), 'To approve, say yes, approve.');
  assert.equal(input.value, '', 'An answer is not written into the message box.');
  ui.window.speechSynthesis.utterances.at(-1).onend(); await flush(); send('ready');
  send('partial', { text: 'Yes, approve.' }); await pause(); await flush();
  assert.deepEqual(answers, [{ runId: 'run-one', approvalId: 'a1', allow: true }]);
  assert.equal(ui.spoken.at(-1), 'Approved.');

  // A question from the agent waits for an answer on screen.
  ui.window.speechSynthesis.utterances.at(-1).onend(); await flush();
  const beforeQuestion = starts();
  c.pendingApprovals = [{ id: 'q1', runId: 'run-one', provider: 'claude', kind: 'question', questions: [] }]; await ui.window.relayUI.refresh();
  assert.equal(ui.spoken.at(-1), 'Claude has a question. Answer it on screen.');
  ui.window.speechSynthesis.utterances.at(-1).onend(); await flush();
  assert.equal(starts(), beforeQuestion, 'No listening while the question waits.');
  assert.equal(ui.$('voice-status').dataset.state, 'paused');
  c.pendingApprovals = []; await ui.window.relayUI.refresh(); await flush();
  assert.equal(starts(), beforeQuestion + 1, 'Listening starts again once it is answered.');

  // Esc ends the conversation and keeps what is in the message box.
  send('ready'); send('partial', { text: 'one more thing' });
  ui.document.dispatchEvent(new UIEvent('keydown', { key: 'Escape' })); await flush();
  assert.equal(mic.getAttribute('aria-pressed'), 'false');
  assert.equal(input.value, 'one more thing');
  assert.equal(stream().closed, true);

  // After a pause the recognizer may begin again with only the new words; what came before stays.
  c.status = 'complete'; c.activeRun = null; c.canAddToRun = false; await ui.window.relayUI.refresh();
  mic.click(); await flush(); send('ready');
  send('partial', { text: 'Rename the file.' });
  now += 2500; send('partial', { text: 'Send.' }); await pause();
  assert.equal(ui.requests.filter(request => request.path.endsWith('/messages')).at(-1).body.text, 'one more thing Rename the file.');

  // Entering Plan ends the conversation.
  assert.equal(ui.window.relayVoice.conversation(), true);
  plan(true);
  assert.equal(ui.window.relayVoice.conversation(), false); assert.equal(mic.getAttribute('aria-pressed'), 'false'); assert.equal(ui.$('voice-mode').hidden, true);
});

test('dictation keeps what was said before a pause when the recognizer starts again', async () => {
  let now = Date.parse('2026-11-10T10:00:00.000Z');
  const ui = await browser({ voiceUI: true, clock: () => now });
  ui.setIntercept((request, next) => {
    if (request.path === '/api/voice') return response({ supported: true, helper: 'ready', speech: 'authorized', microphone: 'authorized', onDevice: true, locale: 'en-US' });
    if (request.path.startsWith('/api/voice/')) return response(request.path === '/api/voice/start' ? { id: 'v1', status: 'starting' } : {}, request.path === '/api/voice/start' ? 201 : 200);
    return next();
  });
  ui.window.relayVoice.settings(ui.document.createElement('section')); await flush();
  const mic = ui.$('voice-input'), input = ui.$('message-input');
  const stream = () => ui.eventSources.filter(source => source.url.startsWith('/api/voice/stream')).at(-1);
  const send = (type, data) => stream().dispatchEvent(new UIEvent(type, { data: JSON.stringify({ type, ...data }) }));
  mic.click(); await flush(); send('ready');
  // A correction replaces the words; it is not a new start.
  send('partial', { text: 'Fix the' }); now += 200; send('partial', { text: 'Fix the header' }); now += 200; send('partial', { text: 'Fix the header colour' });
  assert.equal(input.value, 'Fix the header colour');
  // After a pause only the new words arrive, even ones that begin as the last sentence did.
  now += 3000; send('partial', { text: 'And' }); now += 200; send('partial', { text: 'And the footer' });
  assert.equal(input.value, 'Fix the header colour And the footer');
  now += 300; send('partial', { text: '' }); assert.equal(input.value, 'Fix the header colour And the footer');
  now += 100; send('partial', { text: 'Fix' }); now += 200; send('partial', { text: 'Fix it today' });
  assert.equal(input.value, 'Fix the header colour And the footer Fix it today');
  send('final', { text: 'Fix it today.' }); await flush();
  assert.equal(input.value, 'Fix the header colour And the footer Fix it today.');
  assert.equal(ui.$('voice-status').dataset.state, '');
});

test('the recap leads with what needs you, then what tasks and plans came to (#88, #202)', async () => {
  const ui = await browser({ voiceUI: true, recapUI: true });
  const step = (number, status, extra = {}) => ({ id: `s${number}`, number, status, approvals: 0, files: [], fileCount: 0, unmerged: false, check: null, ...extra });
  const recap = { since: '2026-11-02T10:00:00.000Z', until: '2026-11-02T10:24:00.000Z', workspaces: [{ projectId: 'project-one', name: 'Shop', runs: [], approvals: 0, waiting: null, queue: null, handoff: null, uncommitted: null,
    plans: [{ id: 'p1', goal: 'Checkout rewrite', done: 2, total: 4, steps: [step(1, 'complete', { check: 'failed', unmerged: true }), step(3, 'running')] }],
    tasks: [{ id: 't1', title: 'Fix the header', folder: 'web', provider: 'claude', status: 'complete', approvals: 1, files: ['src/header.css'], fileCount: 1, unmerged: true, check: null, outcome: 'Moved the header into a sticky bar' }] }],
    needsYou: [{ id: 'a', kind: 'approval', projectId: 'project-one', workspace: 'Shop', taskId: 't1', title: 'Fix the header', detail: 'Run npm test' }, { id: 'l', kind: 'limit', projectId: 'project-one', workspace: 'Shop', taskId: null, title: 'Workspace chat', detail: 'Waiting for Codex’s usage limit to reset?' }] };
  assert.deepEqual([...ui.window.relayRecap.spoken(recap).map(part => part.text)], [
    'While you were away.',
    '2 things need you.',
    'Shop · Fix the header: Run npm test.',
    'Shop: Waiting for Codex’s usage limit to reset?',
    'In Shop: The plan “Checkout rewrite” has 2 of 4 steps done.',
    'Claude: Moved the header into a sticky bar.',
  ], 'Needs you comes first; a task says what it came to in the agent’s words, and approvals aren’t repeated under it.');
});

test('coming back: a pill after a short break, the recap after a long one when something needs you or happened elsewhere (#202)', async () => {
  let now = Date.parse('2026-11-02T10:00:00.000Z');
  const ui = await browser({ voiceUI: true, recapUI: true, moreProjects: true, clock: () => now });
  const asked = [];
  const elsewhere = { since: '2026-11-02T10:00:00.000Z', until: '2026-11-02T10:24:00.000Z', needsYou: [
    { id: 'n1', kind: 'approval', projectId: 'project-two', workspace: 'Other workspace', taskId: null, title: 'Workspace chat', detail: 'Run npm test' }], workspaces: [
    { projectId: 'project-two', name: 'Other workspace', runs: [
      { id: 'r1', provider: 'claude', prompt: 'Add promo codes to checkout', status: 'complete', startedAt: '2026-11-02T10:02:00.000Z', endedAt: '2026-11-02T10:05:00.000Z', files: ['src/checkout.js', 'src/promo.js'], fileCount: 2, commands: 1, tests: true, outcome: 'Added promo codes to checkout; the tests pass.' },
      { id: 'r2', provider: 'codex', prompt: 'Refactor the payment module', status: 'incomplete', errorCategory: 'quota', startedAt: '2026-11-02T10:06:00.000Z', endedAt: '2026-11-02T10:20:00.000Z', files: [], fileCount: 0, commands: 0, tests: false, outcome: '' }],
      approvals: 1, waiting: null, queue: null, handoff: null, uncommitted: 3 }] };
  let recap = elsewhere;
  ui.setIntercept((request, next) => { if (request.path === '/api/recap') { asked.push(request.params.since); return response(recap); } return next(); });
  const leave = () => ui.window.dispatchEvent(new UIEvent('blur')), come = async () => { ui.window.dispatchEvent(new UIEvent('focus')); await flush(); };
  const panel = ui.$('recap'), pill = ui.$('recap-pill');
  assert.equal(ui.state().projectId, 'project-one');

  leave(); now += 90 * 1000; await come();
  assert.deepEqual(asked, [], 'A break of a minute or so shows nothing.');
  leave(); now += 5 * 60 * 1000; await come();
  assert.equal(asked.length, 1);
  assert.deepEqual([panel.hidden, pill.hidden], [true, false], 'A short break offers the recap as a pill instead of opening it.');
  assert.match(pill.getAttribute('aria-label'), /1 thing needs you/);
  pill.click(); await flush();
  assert.deepEqual([panel.hidden, pill.hidden], [false, true], 'The pill opens the recap.');
  ui.document.dispatchEvent(new UIEvent('keydown', { key: 'Escape' }));

  leave(); const left = now; now += 24 * 60 * 1000; await come();
  assert.equal(asked.at(-1), new Date(left).toISOString());
  assert.deepEqual([panel.hidden, pill.hidden], [false, true], 'After 15 minutes it opens by itself.');
  assert.deepEqual(panel.querySelectorAll('.recap-row').map(item => [item.dataset.kind, item.querySelector('.recap-text').textContent]), [
    ['approval', 'Run npm test'],
    ['stopped', 'Stopped at a usage limit on “Refactor the payment module”'],
    ['done', 'Added promo codes to checkout; the tests pass.'],
  ], 'Needs you first, then outcomes in the agent’s words, newest first.');
  assert.equal(panel.querySelectorAll('.recap-detail').at(-1).textContent, 'Asked “Add promo codes to checkout” · 3 min · changed checkout.js and promo.js · ran the tests', 'How it got there folds beneath.');
  assert.equal(panel.querySelector('.recap-meta').textContent, '1 finished · 1 stopped · 3 uncommitted changes');
  const spokenBefore = ui.spoken.length;
  ui.findButton('Read aloud').click();
  const utterances = ui.window.speechSynthesis.utterances.slice(spokenBefore), rows = panel.querySelectorAll('.recap-row'), reading = () => rows.map((row, index) => row.classList.contains('reading') ? index : -1).filter(index => index >= 0);
  utterances[2].onstart(); assert.deepEqual(reading(), [0], 'The row being read is highlighted.');
  utterances[3].onstart(); assert.deepEqual(reading(), [1], 'The highlight moves as reading continues.');
  utterances.at(-1).onstart(); utterances.at(-1).onend(); assert.deepEqual(reading(), [], 'It clears when reading ends.');
  assert.equal(ui.spoken.slice(spokenBefore, spokenBefore + utterances.length).join(' '), 'While you were away. 1 thing needs you. Other workspace: Run npm test. In Other workspace: Codex: Stopped at a usage limit on “Refactor the payment module”. Claude: Added promo codes to checkout; the tests pass.');
  panel.querySelector('.recap-open').click(); await flush();
  assert.equal(panel.hidden, true);
  assert.equal(ui.state().projectId, 'project-two', 'A workspace in the recap opens with one click.');

  // Only the conversation on screen moved on: a short break shows nothing, a long one only the pill.
  recap = { ...elsewhere, needsYou: [] };
  leave(); now += 5 * 60 * 1000; await come();
  assert.deepEqual([panel.hidden, pill.hidden], [true, true], 'What is on screen already shows there.');
  leave(); now += 30 * 60 * 1000; await come();
  assert.deepEqual([panel.hidden, pill.hidden], [true, false]);
  pill.click(); await flush(); ui.document.dispatchEvent(new UIEvent('keydown', { key: 'Escape' }));

  // Nothing happened: nothing shows; asked for, it says so.
  recap = { ...elsewhere, needsYou: [], workspaces: [] };
  leave(); now += 30 * 60 * 1000; await come();
  assert.deepEqual([panel.hidden, pill.hidden], [true, true]);
  await ui.window.relayRecap.open(); await flush();
  assert.equal(panel.hidden, false);
  assert.match(panel.textContent, /Nothing ran while you were away/);
  ui.document.dispatchEvent(new UIEvent('keydown', { key: 'Escape' }));
  assert.equal(panel.hidden, true);
});


test('a message whose run changed files offers Undo beside Copy with Undo changes, Redo, and Undo and remove from chat (#196)', async () => {
  const ui = await browser({ rewindUI: true }), runId = '11111111-1111-4111-8111-111111111111', undoId = '22222222-2222-4222-8222-222222222222';
  const reply = (data, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(data), json: async () => clone(data) });
  const conversation = ui.canonical.get('project-one');
  Object.assign(conversation, { status: 'complete', lastRun: { id: runId, provider: 'codex', status: 'complete' }, checkpoints: { [runId]: { files: 3 } },
    messages: [{ id: 'u1', role: 'user', text: 'Add promo codes', runId, provider: 'codex' }, { id: 'a1', role: 'assistant', text: 'Done.', runId, provider: 'codex', status: 'complete' }] });
  const preview = { target: { kind: 'run', id: runId }, runId, provider: 'codex', prompt: 'Add promo codes', startedAt: new Date().toISOString(), digest: 'digest-1', unchanged: 0, files: [
    { folderId: 'f', folder: 'web', path: 'src/checkout.js', action: 'restore', diff: '@@ -1,2 +1,2 @@\n line one\n-PROMO\n+line two' },
    { folderId: 'f', folder: 'web', path: 'src/promo.js', action: 'remove', diff: '@@ -1 +0,0 @@\n-export const promo = 1;' },
    { folderId: 'f', folder: 'web', path: 'notes.md', action: 'conflict', reason: 'Changed since the run in the same places.' }] };
  const beforePreview = { target: { kind: 'checkpoint', id: runId, phase: 'before' }, runId, provider: 'codex', prompt: 'Add promo codes', checkpointAt: new Date().toISOString(), checkpointKind: 'run', digest: 'digest-before', unchanged: 0,
    conversation: { available: true, count: 2, returnsPrompt: true },
    files: [{ folderId: 'f', folder: 'web', path: 'src/checkout.js', action: 'restore', diff: '@@ -1 +1 @@\n-PROMO\n+before' }] };
  let applies = 0, stale = true;
  ui.setIntercept((request, next) => {
    if (request.path === '/api/checkpoints/preview') {
      if (request.body.target.kind === 'checkpoint') return reply(beforePreview);
      return reply(request.body.target.kind === 'rewind' ? { ...preview, target: request.body.target, digest: 'digest-redo', files: preview.files.slice(0, 2).map(file => ({ ...file, action: 'restore' })) } : preview);
    }
    if (request.path === '/api/checkpoints/apply') {
      applies++;
      if (request.body.target.kind === 'checkpoint') return reply({ id: 'restore-1', conversation: { id: 'fold-1', count: 2, prompt: 'Add promo codes' } });
      if (stale) { stale = false; return reply({ error: 'Files changed since you reviewed this. Review the changes again.' }, 409); }
      conversation.checkpoints = { [runId]: { files: 3, undone: undoId } };
      conversation.messages.push({ id: 'n1', role: 'system', text: 'Undid Codex’s changes from “Add promo codes”.' });
      return reply({ id: undoId, counts: { restore: 1, remove: 1, merge: 0, recreate: 0 }, left: [{ path: 'notes.md' }] });
    }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.document.querySelectorAll('.run-checkpoint').length, 0, 'Run activity no longer repeats the Undo line.');
  const undoButton = () => ui.$('message-u1').querySelector('.message-undo');
  assert.equal(undoButton().dataset.runId, runId);
  assert.equal(undoButton().textContent, 'Undo');
  assert.ok(ui.$('message-u1').querySelector('.message-copy'), 'Undo sits beside Copy on the user message.');

  undoButton().click(); await flush();
  assert.equal(ui.$('message-undo-menu').matches(':popover-open'), true);
  assert.equal(undoButton().getAttribute('aria-expanded'), 'true');
  assert.match(ui.$('message-undo-changes').textContent, /Undo changes/);
  assert.match(ui.$('message-undo-remove').textContent, /Undo and remove from chat/);

  ui.$('message-undo-changes').click(); await flush();
  assert.equal(ui.$('message-undo-menu').matches(':popover-open'), false);
  assert.equal(ui.$('rewind-dialog').open, true);
  assert.equal(ui.$('rewind-title').textContent, 'Undo Codex’s changes?');
  assert.equal(ui.$('rewind-summary').textContent, 'This restores 1 file and removes 1 file it added. Only this run’s changes are undone; later edits and the conversation stay. 1 file stays as it is.');
  assert.equal(ui.document.querySelectorAll('.rewind-file').length, 2);
  assert.match(ui.$('rewind-files').textContent, /notes\.md.*Changed since the run in the same places/);
  assert.equal(applies, 0, 'Opening the preview changes nothing.');
  assert.equal(ui.$('confirm-rewind').disabled, false);

  // Files changed after the preview: the newer preview replaces it, and nothing is applied until confirmed again.
  ui.$('confirm-rewind').click(); await flush();
  assert.equal(applies, 1); assert.equal(ui.$('rewind-dialog').open, true);
  assert.match(ui.$('rewind-error').textContent, /updated preview/);
  ui.$('confirm-rewind').click(); await flush();
  const apply = ui.requests.filter(request => request.path === '/api/checkpoints/apply').at(-1);
  assert.deepEqual(apply.body, { target: { kind: 'run', id: runId }, digest: 'digest-1' }); assert.equal(apply.projectId, 'project-one');
  assert.equal(ui.$('rewind-dialog').open, false);
  assert.equal(undoButton().textContent, 'Redo');

  // Clicking Redo offers Redo changes and Undo and remove from chat.
  undoButton().click(); await flush();
  assert.match(ui.$('message-undo-changes').textContent, /Redo changes/);
  ui.$('message-undo-changes').click(); await flush();
  assert.deepEqual(ui.requests.filter(request => request.path === '/api/checkpoints/preview').at(-1).body, { target: { kind: 'rewind', id: undoId } });
  assert.equal(ui.$('rewind-title').textContent, 'Redo Codex’s changes?');
  assert.equal(ui.$('rewind-summary').textContent, 'This puts back 2 files as the run left them.');
  ui.$('cancel-rewind').click(); assert.equal(ui.$('rewind-dialog').open, false);

  // Undo and remove from chat pre-selects conversation rewind, clarifies the full-restore scope, and returns the prompt.
  undoButton().click(); await flush();
  ui.$('message-undo-remove').click(); await flush();
  assert.deepEqual(ui.requests.filter(request => request.path === '/api/checkpoints/preview').at(-1).body, { target: { kind: 'checkpoint', id: runId, phase: 'before' } });
  assert.equal(ui.$('rewind-title').textContent, 'Undo and remove from chat?');
  assert.equal(ui.$('rewind-conversation-check').checked, true);
  assert.match(ui.$('rewind-summary').textContent, /returns 1 file to how they were before this message, replacing later edits.*folded away.*prompt goes back in the message box/);
  assert.equal(ui.$('confirm-rewind').textContent, 'Undo and remove');
  ui.$('message-input').value = '';
  ui.$('confirm-rewind').click(); await flush();
  assert.deepEqual(ui.requests.filter(request => request.path === '/api/checkpoints/apply').at(-1).body, { target: { kind: 'checkpoint', id: runId, phase: 'before' }, digest: 'digest-before', conversation: { count: 2 } });
  assert.equal(ui.$('message-input').value, 'Add promo codes');

  // While a run works, nothing can be undone.
  Object.assign(conversation, { status: 'running', activeRun: { id: 'other-run', provider: 'codex' } });
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(undoButton().disabled, true);
});

test('a task’s own message offers Undo, which previews and applies in that task, and says why its copy can’t go back further (#88)', async () => {
  const ui = await browser({ rewindUI: true }), runId = '44444444-4444-4444-8444-444444444444', taskId = 'eeeeeeee-0000-4000-8000-000000000005';
  const chat = ui.canonical.get('project-one'), moved = 'The task’s copy took in newer files from your folder since this checkpoint. Undo one message’s changes instead.';
  const task = { id: taskId, title: 'Fix the tray', folderName: 'web', folderId: 'f', status: 'complete', mode: 'worktree', approvals: 0, conversationId: 'lane-e', hasWorktree: true };
  const lane = () => ({ ...clone(chat), id: 'lane-e', status: 'complete', activeRun: null, lastRun: { id: runId, provider: 'codex', status: 'complete' }, cursor: 2, task, parallelTasks: [task],
    checkpoints: { [runId]: { files: 2, beforeReason: moved } },
    messages: [{ id: 'tu1', role: 'user', text: 'Fix the tray', runId, provider: 'codex', seq: 1 }, { id: 'ta1', role: 'assistant', text: 'Fixed.', runId, provider: 'codex', status: 'complete', seq: 2 }] });
  ui.setIntercept((request, next) => {
    if (request.path === '/api/conversation' && request.params.task === taskId) return response(lane());
    if (request.path === '/api/checkpoints/preview') return response({ target: request.body.target, runId, provider: 'codex', prompt: 'Fix the tray', digest: 'task-digest', unchanged: 0, files: [{ folderId: 'f', folder: 'web', path: 'tray.js', action: 'restore', diff: '@@ -1 +1 @@\n-new\n+old' }] });
    if (request.path === '/api/checkpoints/apply') return response({ id: 'undo-1', counts: { restore: 1 }, left: [] });
    return next();
  });
  await ui.window.relayUI.setTask(taskId); await flush();
  const undo = () => ui.$('message-tu1')?.querySelector('.message-undo');
  assert.ok(undo(), 'The task’s message has Undo beside Copy.');
  undo().click(); await flush();
  assert.equal(ui.$('message-undo-remove').disabled, true, 'Its copy moved past the point before the message.');
  assert.equal(ui.$('message-undo-remove').title, moved);
  assert.equal(ui.$('message-undo-changes').disabled, false, 'Its own changes can still come out.');
  ui.$('message-undo-changes').click(); await flush();
  const preview = ui.requests.filter(request => request.path === '/api/checkpoints/preview').at(-1);
  assert.deepEqual([preview.params.task, preview.body], [taskId, { target: { kind: 'run', id: runId } }]);
  assert.equal(ui.$('rewind-title').textContent, 'Undo Codex’s changes?');
  ui.$('confirm-rewind').click(); await flush();
  const apply = ui.requests.filter(request => request.path === '/api/checkpoints/apply').at(-1);
  assert.deepEqual([apply.params.task, apply.body], [taskId, { target: { kind: 'run', id: runId }, digest: 'task-digest' }]);
  assert.equal(ui.$('rewind-dialog').open, false);
});

test('Timeline lists saved points, previews a restore, and switches to a parallel task’s own checkpoints (#88)', async () => {
  const ui = await browser({ insights: true, agentsUI: true, rewindUI: true, moreProjects: true });
  const id = '11111111-1111-4111-8111-111111111111', target = { kind: 'checkpoint', id, phase: 'after' };
  const taskRun = '33333333-3333-4333-8333-333333333333', taskTarget = { kind: 'checkpoint', id: taskRun, phase: 'before' };
  const conversation = ui.canonical.get('project-one');
  const entry = { id, kind: 'run', provider: 'claude', prompt: 'Add the promo field', at: '2026-11-06T08:00:00Z', status: 'complete', files: 1,
    checkpoints: [{ target: { ...target, phase: 'before' }, available: false, reason: 'Not every folder was saved.' }, { target, available: true }] };
  // A task's run: the point before it is from before its copy took in newer files, so only after can be restored.
  const taskEntry = { id: taskRun, kind: 'run', provider: 'codex', prompt: 'Fix the tray', at: '2026-11-06T09:00:00Z', status: 'complete', files: 2,
    checkpoints: [{ target: taskTarget, available: false, reason: 'The task’s copy took in newer files from your folder since this checkpoint. Undo one message’s changes instead.' }, { target: { ...taskTarget, phase: 'after' }, available: true }] };
  let applied = 0;
  const applies = [];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/checkpoints') return response({ entries: request.params.task === 'parallel' ? [taskEntry] : [entry] });
    if (request.path === '/api/checkpoints/preview') return response({ target: request.body.target, digest: request.params.task ? 'task-digest' : 'restore-digest', provider: 'claude', prompt: entry.prompt, files: [{ folderId: 'frontend', folder: 'Frontend', path: 'promo.js', action: 'restore', diff: '@@ -1 +1 @@\n-later edit\n+checkpoint' }] });
    if (request.path === '/api/checkpoints/apply') { applied++; applies.push({ task: request.params.task || null, body: clone(request.body) }); return response({ id: 'restore' }); }
    return next();
  });
  ui.window.relayUI.showSidePanel('timeline'); await flush();
  assert.match(ui.$('timeline-content').textContent, /Add the promo field.*Claude · 1 file changed/);
  const points = () => ui.$('timeline-content').querySelector('.timeline-details').querySelector('.checkpoint-actions').querySelectorAll('button');
  assert.equal(points()[0].disabled, true);
  assert.equal(points()[0].title, entry.checkpoints[0].reason);
  points()[1].click(); await flush();
  assert.equal(ui.$('rewind-title').textContent, 'Restore this checkpoint?');
  assert.match(ui.$('rewind-summary').textContent, /replacing later edits.*conversation stays/);
  assert.match(ui.$('rewind-note').textContent, /recovery checkpoint/);
  assert.equal(applied, 0);
  ui.$('confirm-rewind').click(); await flush();
  assert.equal(applied, 1);
  assert.deepEqual(applies[0], { task: null, body: { target, digest: 'restore-digest' } });
  points()[1].click(); await flush();
  assert.equal(ui.$('rewind-dialog').open, true);
  // Opening a task closes the workspace chat's restore, and Timeline shows the task's own checkpoints.
  ui.window.relayUI.getState().taskId = 'parallel';
  ui.window.dispatchEvent(new UIEvent('relay-state')); await flush();
  assert.equal(ui.$('rewind-dialog').open, false);
  assert.equal(applied, 1);
  assert.equal(ui.requests.filter(request => request.path === '/api/checkpoints').at(-1).params.task, 'parallel');
  assert.match(ui.$('timeline-content').textContent, /Fix the tray.*Codex · 2 files changed/);
  assert.deepEqual([points()[0].disabled, points()[0].title], [true, taskEntry.checkpoints[0].reason]);
  points()[1].click(); await flush();
  assert.deepEqual([ui.requests.filter(request => request.path === '/api/checkpoints/preview').at(-1).params.task, ui.requests.filter(request => request.path === '/api/checkpoints/preview').at(-1).body], ['parallel', { target: { ...taskTarget, phase: 'after' } }]);
  ui.$('confirm-rewind').click(); await flush();
  assert.deepEqual(applies[1], { task: 'parallel', body: { target: { ...taskTarget, phase: 'after' }, digest: 'task-digest' } }, 'The restore goes to the task.');
  // A restore opened in a task closes when the workspace chat opens again, so it never applies to the wrong place.
  points()[1].click(); await flush();
  assert.equal(ui.$('rewind-dialog').open, true);
  ui.window.relayUI.getState().taskId = null;
  ui.window.dispatchEvent(new UIEvent('relay-state')); await flush();
  assert.equal(ui.$('rewind-dialog').open, false);
  assert.equal(applied, 2);
  Object.assign(conversation, { status: 'running', activeRun: { id: 'working' }, checkpointRevision: 2 });
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(points()[1].disabled, true, 'Restores wait for active work.');
});

test('Timeline groups one row per message, nests checkpoints, restores and commits in details, and opens commits read only (#196)', async () => {
  const ui = await browser({ insights: true, agentsUI: true, rewindUI: true, moreProjects: true });
  const run = { id: 'run-one', kind: 'run', messageId: 'm1', provider: 'claude', prompt: 'Add the promo field', at: '2026-11-06T08:00:00Z', status: 'complete', files: 1, canUndo: true,
    checkpoints: [{ target: { kind: 'checkpoint', id: 'run-one', phase: 'before' }, available: true }, { target: { kind: 'checkpoint', id: 'run-one', phase: 'after' }, available: true }] };
  const handoff = { id: 'run-two', kind: 'run', messageId: 'm1', provider: 'codex', prompt: 'Add the promo field', at: '2026-11-06T08:02:00Z', status: 'complete', files: 2, canUndo: true, beforeRunId: 'run-one', checkpoints: [] };
  const hash = 'a'.repeat(40);
  const commits = [
    { id: 'commit:frontend:' + hash, kind: 'commit', folderId: 'frontend', folder: 'Frontend', hash, shortHash: 'aaaaaaa', author: 'Ahmed', at: '2026-11-06T08:05:00Z', subject: 'Add the promo field', by: 'panel', url: 'https://github.com/o/r/commit/' + hash },
    { id: 'commit:frontend:b', kind: 'commit', folderId: 'frontend', folder: 'Frontend', hash: 'b'.repeat(40), shortHash: 'bbbbbbb', author: 'Ahmed', at: '2026-11-06T08:01:00Z', subject: 'Agent commit', by: 'run', provider: 'claude', runId: 'run-one' },
    { id: 'commit:frontend:c', kind: 'commit', folderId: 'frontend', folder: 'Frontend', hash: 'c'.repeat(40), shortHash: 'ccccccc', author: 'Sam', at: '2026-11-06T07:00:00Z', subject: 'Earlier work' }
  ];
  const opened = [];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/checkpoints') return response({ entries: [commits[0], handoff, commits[1], run, commits[2]] });
    if (request.path === '/api/checkpoints/commit') { opened.push(request.params); return response({ folderId: 'frontend', folder: 'Frontend', hash, shortHash: 'aaaaaaa', subject: 'Add the promo field', body: 'Shown at checkout.', totalFiles: 2, merge: false, files: [{ path: 'promo.js', status: 'added', diff: '@@ -0,0 +1 @@\n+export const promo = true;' }, { path: 'logo.png', status: 'modified', binary: true, diff: null }] }); }
    if (request.path.startsWith('/api/checkpoints/')) throw new Error(`Opening a commit must not touch checkpoints: ${request.path}`);
    return next();
  });
  ui.window.relayUI.showSidePanel('timeline'); await flush();
  const cards = [...ui.$('timeline-content').querySelectorAll('article')];
  assert.equal(cards.length, 1, 'One message row groups both runs of the same prompt.');
  assert.match(cards[0].textContent, /Add the promo field.*Claude → Codex · 3 files changed/);
  assert.ok(cards[0].querySelector('.timeline-undo'), 'Each changed message row offers Undo directly.');
  const details = cards[0].querySelector('.timeline-details');
  assert.match(details.querySelector('summary').textContent, /2 checkpoints · 2 commits/);
  const nestedCommits = [...details.querySelectorAll('.timeline-commit-row')];
  assert.equal(nestedCommits.length, 2);
  assert.match(nestedCommits[0].textContent, /Commit.*Add the promo field.*aaaaaaa.*From the Git panel/);
  assert.match(nestedCommits[1].textContent, /During Claude’s run/);
  const earlier = ui.$('timeline-content').querySelector('.timeline-earlier-commits');
  assert.match(earlier.querySelector('summary').textContent, /Earlier commits \(1\)/);
  assert.match(earlier.textContent, /Earlier work.*By Sam/);

  // Timeline Undo button opens the same two-choice menu as message Undo.
  cards[0].querySelector('.timeline-undo').click(); await flush();
  assert.equal(ui.$('message-undo-menu').matches(':popover-open'), true);
  ui.$('message-undo-menu').hidePopover();

  nestedCommits[0].querySelector('.commit-subject').click(); await flush();
  assert.deepEqual([opened[0].folderId, opened[0].hash], ['frontend', hash]);
  assert.equal(ui.$('commit-dialog').open, true);
  assert.equal(ui.$('commit-title').textContent, 'Add the promo field');
  assert.match(ui.$('commit-summary').textContent, /changed 2 files/);
  assert.equal(ui.$('commit-body').textContent, 'Shown at checkout.');
  const files = ui.$('commit-files').querySelectorAll('.rewind-file');
  assert.match(files[0].textContent, /Added.*promo\.js.*\+1/);
  assert.match(files[1].textContent, /Binary file/);
  assert.equal(ui.$('commit-github').hidden, false);
  assert.equal(ui.$('commit-dialog').querySelector('.primary-button'), null, 'Viewing a commit has nothing to confirm.');
  ui.$('done-commit').click();
  assert.equal(ui.$('commit-dialog').open, false);
});

test('Timeline ignores a late history response from the previous workspace', async () => {
  const ui = await browser({ insights: true, agentsUI: true, rewindUI: true, moreProjects: true });
  const pending = deferred();
  ui.setIntercept((request, next) => request.path === '/api/checkpoints' ? request.projectId === 'project-one' ? pending.promise : response({ entries: [] }) : next());
  ui.window.relayTimeline.open(); await flush();
  const state = ui.window.relayUI.getState(); state.projectId = 'project-two';
  ui.window.dispatchEvent(new UIEvent('relay-state')); await flush();
  pending.resolve(response({ entries: [{ id: 'old', kind: 'run', prompt: 'Stale workspace', checkpoints: [] }] })); await flush();
  assert.doesNotMatch(ui.$('timeline-content').textContent, /Stale workspace/);
  assert.match(ui.$('timeline-content').textContent, /No checkpoints yet/);
});

test('alerts play their sound once, only when allowed, and Settings chooses which sounds play', async () => {
  const ui = await browser({ workbench: true, alertsUI: true });
  // A stand-in for Web Audio that records each tone's pitch.
  const tones = [];
  ui.window.AudioContext = class { constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
    createGain() { return { gain: { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() { return { type: '', frequency: { setValueAtTime: value => tones.push(value) }, connect() {}, start() {}, stop() {} }; } };
  const alert = detail => ui.window.dispatchEvent(new UIEvent('relay-alert', { detail }));
  alert({ id: 'one', sound: 'finished', volume: 70, background: false, kind: 'finished' });
  assert.deepEqual(tones, [659.25, 1318.5, 987.77, 1975.54], 'Two notes, each with a soft octave above.');
  alert({ id: 'one', sound: 'finished', volume: 70, background: false, kind: 'finished' });
  assert.equal(tones.length, 4, 'The same alert plays once, even with several tabs open.');
  ui.document.hasFocus = () => true; ui.document.visibilityState = 'visible';
  alert({ id: 'two', sound: 'attention', volume: 70, background: true, kind: 'approval' });
  assert.equal(tones.length, 4, 'Only when Codeshi isn’t in front: nothing plays while it is.');
  ui.document.hasFocus = () => false;
  alert({ id: 'three', sound: 'attention', volume: 70, background: true, kind: 'approval' });
  assert.deepEqual(tones.slice(4, 6), [880, 1760]);
  alert({ id: 'four', sound: 'chime', volume: 70 }); alert({ id: 'five', sound: 'stopped', volume: 0 });
  assert.equal(tones.length, 10, 'An unknown sound or no volume plays nothing.');

  const { posts } = alertSettings(ui);
  await ui.window.relaySettings.open('alerts'); await flush();
  assert.equal(ui.$('settings-title').textContent, 'Alerts');
  const card = moment => ui.document.querySelectorAll('.alert-moment').find(item => item.dataset.moment === moment);
  const chip = (moment, channel) => card(moment).querySelectorAll('.alert-chip').find(item => item.dataset.channel === channel);
  assert.deepEqual(ui.document.querySelectorAll('.alert-moment').map(item => item.dataset.moment), ['attention', 'finished', 'stopped'], 'Needs you comes first.');
  assert.deepEqual(card('attention').querySelectorAll('.alert-chip').map(item => item.dataset.channel), ['sound', 'phone'], 'In a browser, sounds apply, and a paired phone is notified by the server.');
  assert.equal(ui.document.querySelectorAll('h3').some(heading => heading.textContent === 'While agents work'), false, 'Live status belongs to the desktop app.');
  assert.equal(ui.document.querySelectorAll('p').some(line => line.textContent === 'Banners and the Dock icon are part of the desktop app.'), true);
  assert.equal(chip('finished', 'sound').getAttribute('aria-pressed'), 'false');
  assert.match(card('attention').textContent, /Tip: turn on Sound/, 'Needs you suggests a sound while it has none.');
  // Turning a chip on while its way is off turns the way on for that moment only, and plays the sound.
  chip('finished', 'sound').click(); await flush();
  assert.deepEqual(posts.at(-1), { sound: { on: true, attention: false, finished: true, stopped: false } });
  assert.deepEqual(tones.slice(-4), [659.25, 1318.5, 987.77, 1975.54], 'Turning the sound on plays it.');
  assert.deepEqual(['attention', 'finished', 'stopped'].map(moment => chip(moment, 'sound').getAttribute('aria-pressed')), ['false', 'true', 'false']);
  chip('finished', 'sound').click(); await flush();
  assert.deepEqual(posts.at(-1), { sound: { finished: false } }, 'Turned off, it leaves the other moments alone.');
  assert.equal(card('finished').querySelector('.alert-try').disabled, true, 'Try it waits for something to be on.');
  chip('stopped', 'sound').click(); await flush();
  const before = tones.length;
  card('stopped').querySelector('.alert-try').click(); await flush();
  assert.deepEqual(tones.slice(before), [493.88, 987.76, 369.99, 739.98], 'Try it plays the sound.');
  assert.match(card('stopped').querySelector('.alert-try-result').textContent, /The sound played/);
});

// A stand-in for the saved alert settings, which records each change and keeps it the way the server does.
function alertSettings(ui) {
  const every = { attention: true, finished: true, stopped: true }, posts = [];
  let saved = { banner: { on: true, ...every, panel: false }, sound: { on: false, ...every, volume: 70, background: false }, bounce: { on: true, ...every }, badge: { on: true, ...every }, phone: { on: true, ...every }, statusItem: true, progressPill: false, pillOverFullScreen: false };
  const reply = data => ({ ok: true, status: 200, text: async () => JSON.stringify(data), json: async () => clone(data) });
  ui.setIntercept((request, next) => {
    if (request.path !== '/api/notifications') return next();
    if (request.method === 'POST') { posts.push(clone(request.body)); for (const [key, value] of Object.entries(request.body)) saved = { ...saved, [key]: typeof value === 'object' ? { ...saved[key], ...value } : value }; }
    return reply(saved);
  });
  return { posts, saved: () => saved };
}

test('setup ends with Needs you: a chip for each way, Try it, and the status pill', async () => {
  const ui = await browser({ setup: true, alertsUI: true, desktop: true, savedPreferences: { onboarding: { step: 3 } } }), { posts, saved } = alertSettings(ui), played = [], tried = [];
  // A stand-in for Web Audio that records the first note of each sound played: 880 Hz is Needs you.
  ui.window.AudioContext = class { constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; this.notes = 0; }
    createGain() { return { gain: { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() { return { type: '', frequency: { setValueAtTime: (value, at) => { if (value === 880 && at < 0.1) played.push(['attention', 70]); } }, connect() {}, start() {}, stop() {} }; } };
  ui.window.relayDesktop = { ...ui.window.relayDesktop, tryAlert: async moment => { tried.push(moment); return { panel: false, banner: 'shown', badge: true, bounce: 'when-away' }; }, tryPill: async () => { tried.push('pill'); return true; } };
  ui.$('open-setup').click(); await flush(); await flush();
  assert.match(ui.$('setup-step-status').textContent, /4 of 4/); assert.match(ui.$('setup-content').textContent, /Know when an agent needs you/);
  assert.deepEqual(ui.document.querySelectorAll('.alert-moment').map(card => card.dataset.moment), ['attention'], 'Only Needs you; the rest is in Settings.');
  const chips = () => ui.document.querySelectorAll('.alert-chip');
  assert.deepEqual(chips().map(chip => [chip.dataset.channel, chip.textContent, chip.getAttribute('aria-pressed')]),
    [['banner', 'Banner', 'true'], ['sound', 'Sound', 'false'], ['bounce', 'Dock bounce', 'true'], ['badge', 'Dock badge', 'true']], 'A phone is left to Settings.');
  chips().find(chip => chip.dataset.channel === 'sound').click(); await flush(); await flush();
  assert.deepEqual(posts.at(-1), { sound: { on: true, attention: true, finished: false, stopped: false } });
  assert.deepEqual(played, [['attention', 70]], 'Turning the sound on plays it.');
  assert.equal(chips().find(chip => chip.dataset.channel === 'sound').getAttribute('aria-pressed'), 'true');
  ui.document.querySelector('.alert-try').click(); await flush(); await flush();
  assert.deepEqual(tried, ['attention']); assert.deepEqual(played.at(-1), ['attention', 70]);
  assert.match(ui.document.querySelector('.alert-try-result').textContent, /The sound played\. The banner showed in the corner of the screen\. The Dock icon shows a 1 for a few seconds\. Switch to another app/);
  ui.findButton('Show the pill').click(); await flush(); assert.deepEqual(tried.at(-1), 'pill');
  const pill = ui.document.querySelectorAll('input').find(input => input.getAttribute('aria-label') === 'Status pill'); assert.equal(pill.checked, false);
  pill.checked = true; pill.dispatchEvent(new UIEvent('change')); await flush(); await flush();
  assert.deepEqual(posts.at(-1), { progressPill: true });
  chips().find(chip => chip.dataset.channel === 'banner').click(); await flush(); await flush();
  assert.deepEqual([saved().banner.on, saved().banner.attention, saved().banner.finished], [true, false, true], 'Turning a chip off leaves the other moments alone.');
  ui.$('setup-next').click(); await flush(); assert.equal(ui.$('setup-dialog').dataset.screen, 'done');
  assert.match(ui.$('setup-hero-content').textContent, /When an agent needs you: sound, Dock bounce, Dock badge/);
});

test('Alerts in Settings: live status first, then a card for each moment with a chip for each way, and Try it shows the real thing', async () => {
  const ui = await browser({ workbench: true, alertsUI: true, desktop: true, desktopControls: true }), { posts, saved } = alertSettings(ui), tried = [];
  ui.window.relayDesktop = { ...ui.window.relayDesktop, tryAlert: async moment => { tried.push(moment); return { panel: false, banner: 'refused', badge: false, bounce: null }; }, tryPill: async () => { tried.push('pill'); return true; } };
  await ui.window.relaySettings.open('preferences', 'Alerts'); await flush();
  assert.deepEqual(ui.$('settings-content').querySelectorAll('.settings-page').find(page => page.dataset.page === 'alerts').querySelectorAll('h3').map(heading => heading.textContent).slice(0, 3), ['While agents work', 'When something happens', 'Banners and sounds']);
  const card = moment => ui.document.querySelectorAll('.alert-moment').find(item => item.dataset.moment === moment);
  const chip = (moment, channel) => card(moment).querySelectorAll('.alert-chip').find(item => item.dataset.channel === channel);
  assert.deepEqual(ui.document.querySelectorAll('.alert-moment').map(item => [item.dataset.moment, item.querySelector('.alert-moment-name').textContent, item.querySelector('.alert-moment-covers').textContent]), [
    ['attention', 'Needs you', 'An approval, a question or a handoff offer'], ['finished', 'Finished', 'A task is done, or continues by itself after a usage limit'], ['stopped', 'Stopped', 'An error, a usage limit or failing tests'],
  ]);
  assert.deepEqual(card('attention').querySelectorAll('.alert-chip').map(item => [item.dataset.channel, item.textContent, item.getAttribute('aria-pressed')]), [
    ['banner', 'Banner', 'true'], ['sound', 'Sound', 'false'], ['bounce', 'Dock bounce', 'true'], ['badge', 'Dock badge', 'true'], ['phone', 'Phone', 'true'],
  ]);
  chip('finished', 'bounce').click(); await flush();
  assert.equal(chip('finished', 'bounce').getAttribute('aria-pressed'), 'false');
  assert.equal(chip('attention', 'bounce').getAttribute('aria-pressed'), 'true', 'Each moment has its own choice.');
  // Try it says what showed, and how to fix a refused banner.
  card('attention').querySelector('.alert-try').click(); await flush(); await flush();
  assert.deepEqual(tried, ['attention']);
  assert.match(card('attention').querySelector('.alert-try-result').textContent, /macOS didn’t show the banner\. Allow Codeshi in System Settings › Notifications, or choose the panel below\./);
  assert.match(card('attention').querySelector('.alert-try-result').textContent, /A connected phone gets it for real alerts only/);
  // The pill and the menu bar status are live status, with the pill shown on request.
  ui.findButton('Show the pill').click(); await flush(); assert.equal(tried.at(-1), 'pill');
  const pill = ui.document.querySelectorAll('input').find(input => input.getAttribute('aria-label') === 'Status pill'); assert.deepEqual([pill.disabled, pill.checked], [false, false]);
  // Over full-screen apps (#156) is a choice for a pill that is on.
  assert.deepEqual([ui.labelledInput('Show the pill over full-screen apps').disabled, ui.labelledInput('Show the pill over full-screen apps').checked], [true, false]);
  pill.checked = true; pill.dispatchEvent(new UIEvent('change')); await flush();
  const fullScreen = ui.labelledInput('Show the pill over full-screen apps'); assert.equal(fullScreen.disabled, false);
  fullScreen.checked = true; fullScreen.dispatchEvent(new UIEvent('change')); await flush();
  ui.findButton('Panel under the menu bar').click(); await flush();
  assert.equal(ui.findButton('Panel under the menu bar').getAttribute('aria-pressed'), 'true');
  assert.equal(chip('attention', 'banner').textContent, 'Panel', 'The chip names the banner style chosen.');
  const status = ui.labelledInput('Status in the menu bar'); status.checked = false; status.dispatchEvent(new UIEvent('change')); await flush();
  assert.deepEqual(posts, [{ bounce: { finished: false } }, { progressPill: true }, { pillOverFullScreen: true }, { banner: { panel: true } }, { statusItem: false }]);
  assert.deepEqual([saved().bounce.finished, saved().banner.panel, saved().progressPill, saved().pillOverFullScreen, saved().statusItem], [false, true, true, true, false]);
  // The menus' Alert Settings… opens this section, even with Settings already open on another tab.
  await ui.window.relaySettings.open('accounts'); ui.menu('alert-settings'); await flush();
  assert.equal(ui.$('settings-title').textContent, 'Alerts');
});

test('on Windows the status pill is one switch, since it stays above full-screen windows there too (#156)', async () => {
  const ui = await browser({ workbench: true, alertsUI: true, desktop: true, desktopControls: true }), { posts, saved } = alertSettings(ui), tried = [];
  ui.window.relayDesktop = { ...ui.window.relayDesktop, platform: 'win32', tryPill: async () => { tried.push('pill'); return true; } };
  await ui.window.relaySettings.open('preferences', 'Alerts'); await flush();
  assert(!ui.document.querySelectorAll('label').some(item => item.textContent.startsWith('Show the pill over full-screen apps')), 'No separate full-screen switch.');
  const pill = () => ui.document.querySelectorAll('input').find(input => input.getAttribute('aria-label') === 'Status pill');
  assert.equal(pill().checked, false);
  assert.match(ui.$('settings-content').textContent, /It stays above other windows, full-screen ones too/);
  ui.findButton('Show the pill').click(); await flush(); assert.deepEqual(tried, ['pill']);
  pill().checked = true; pill().dispatchEvent(new UIEvent('change')); await flush();
  assert.deepEqual(posts.at(-1), { progressPill: true, pillOverFullScreen: true });
  assert.equal(pill().checked, true);
  // A pill turned on for the Mac's place under the menu bar isn't on here until chosen here.
  pill().checked = false; pill().dispatchEvent(new UIEvent('change')); await flush();
  assert.deepEqual([saved().progressPill, saved().pillOverFullScreen], [false, false]);
});

test('steps are coloured by kind, changed files show their line counts, and a cut-off Write still names its file', async () => {
  const ui = await browser();
  const conversation = ui.canonical.get('project-one'), runId = 'run-colours', step = (id, text) => ({ id, runId, role: 'activity', provider: 'claude', text });
  Object.assign(conversation, { status: 'complete', lastRun: { id: runId, provider: 'claude', status: 'complete' }, messages: [
    { id: 'u1', runId, role: 'user', text: 'Add promo codes', provider: 'claude' },
    step('s1', 'Read\n{"file_path":"src/checkout.js"}'),
    step('s2', 'Bash\n{"command":"npm test","description":"Run the tests"}\n24 passing'),
    step('s3', 'Edit\n{"file_path":"src/checkout.js","old_string":"a\\nb\\nc","new_string":"a\\nX\\nc\\nd"}\nThe file has been updated.'),
    step('s4', 'Write\n{"file_path":"src/promo.js","content":"one\\ntwo\\n"}\nFile created successfully at: src/promo.js'),
    step('s5', 'Write\n{"file_path":"src/generated.js","content":"line 1\\nline 2\\nline\n[Output shortened; inspect project files for the full state.]'),
    step('s6', 'File changes: [{"path":"api/new.js","kind":{"type":"add"},"diff":"x\\ny\\n"},{"path":"api/old.js","kind":"delete"}]'),
    step('s7', 'File changes: [{"path":"api/a.js","kind":{"type":"add"}},{"path":"api/b.js","kind":"add","added":4,"removed":0}]'),
    { id: 'a1', runId, role: 'assistant', provider: 'claude', text: 'Done.', status: 'complete' },
  ] });
  await ui.window.relayUI.refresh(); await flush();
  const target = row => row.querySelectorAll('.activity-file-row').map(file => file.querySelector('.activity-file').textContent + (file.querySelector('.activity-file-counts')?.textContent || '')).join(', ') || row.querySelector('.activity-entry-detail')?.textContent;
  const rows = ui.document.querySelectorAll('.activity-entry').map(row => [row.dataset.tone || '', row.querySelectorAll('.activity-entry-title')[0]?.textContent, target(row)]);
  assert.deepEqual(rows, [
    ['read', 'Read', 'src/checkout.js'], ['run', 'Run', 'Run the tests'], ['edit', 'Edit', 'src/checkout.js+2−1'], ['add', 'Create', 'src/promo.js+2'],
    ['edit', 'Write', 'src/generated.js'], ['edit', 'Edit', 'api/new.js+2, api/old.js'], ['add', 'Create', 'api/a.js, api/b.js+4'],
  ]);
  const deleted = ui.document.querySelectorAll('.activity-file').find(file => file.textContent === 'api/old.js');
  assert.equal(deleted.dataset.change, 'delete'); assert.equal(deleted.title, 'Deleted: api/old.js');
  // An opened edit shows its removed and added lines in their colours.
  const edit = ui.document.querySelectorAll('.activity-entry').find(row => row.querySelectorAll('.activity-entry-title')[0]?.textContent === 'Edit');
  edit.querySelectorAll('button')[0].click(); await flush();
  assert.deepEqual(edit.querySelectorAll('.activity-diff').map(line => [line.className, line.textContent.trim()]), [['activity-diff', 'a'], ['activity-diff removed', '- b'], ['activity-diff added', '+ X'], ['activity-diff', 'c'], ['activity-diff added', '+ d']]);
});

test('a long path outside the workspace keeps its file name in view, with the full path on the step', async () => {
  const ui = await browser(), c = ui.canonical.get('project-one'), runId = 'outside-run', describe = text => ui.window.relayUI.describeActivity(text);
  // An agent's own scratch file, far outside the project.
  const scratch = '/private/tmp/claude-501/-Users-pat-Projects-acme/691bf325-a87d-4d75-a7d1-4c38cee24c68/scratchpad/palette/after/hero-graphite.png';
  assert.equal(describe(`Read\n{"file_path":"${scratch}"}`).detail, '…/after/hero-graphite.png');
  assert.equal(describe('Read\n{"file_path":"/etc/hosts"}').detail, '/etc/hosts', 'a short path stays whole');
  assert.equal(describe(`Read\n{"file_path":"/Users/pat/notes/${'a-very-long-folder-name'.repeat(3)}/todo.md"}`).detail, '…/todo.md', 'a folder too long to show drops out');
  assert.equal(describe('Read\n{"file_path":"C:\\\\Users\\\\pat\\\\AppData\\\\Local\\\\Temp\\\\shot.png"}').detail, '…\\Temp\\shot.png');
  Object.assign(c, { status: 'complete', lastRun: { id: runId, provider: 'claude', status: 'complete' }, messages: [
    { id: 'u', runId, role: 'user', text: 'Check the screenshot.', provider: 'claude' },
    { id: 'r', runId, role: 'activity', provider: 'claude', text: `Read\n{"file_path":"${scratch}"}` },
    { id: 'w', runId, role: 'activity', provider: 'claude', text: `Write\n{"file_path":"${scratch.replace('hero-graphite.png', 'shots.mjs')}","content":"x\\n"}\nFile created successfully` },
  ] });
  await ui.window.relayUI.refresh(); await flush();
  const read = ui.document.querySelectorAll('.activity-entry')[0].querySelector('.activity-entry-detail');
  assert.equal(read.textContent, '…/after/hero-graphite.png');
  assert.equal(read.title, scratch, 'pointing at the step shows where the file is');
  const written = ui.document.querySelector('.activity-file');
  assert.deepEqual([written.querySelector('.activity-file-directory').textContent, written.querySelector('.activity-file-name').textContent], ['…/after/', 'shots.mjs']);
  assert.match(written.title, /scratchpad\/palette\/after\/shots\.mjs$/);
});

test('what the agent says carries its agent, and changed files list one per line with their folder, name and counts', async () => {
  const ui = await browser(), c = ui.canonical.get('project-one'), runId = 'readable-run';
  const change = (path, kind, added = 0, removed = 0) => ({ path, kind, added, removed });
  const many = Array.from({ length: 7 }, (_, index) => change(`src/module-${index + 1}.js`, 'update', 1));
  c.status = 'running'; c.activeRun = { id: runId, provider: 'codex' };
  c.messages = [
    { id: 'task', runId, role: 'user', text: 'Update both settings modules.' },
    { id: 'note', runId, role: 'assistant', provider: 'codex', text: 'I found the two settings modules.', status: 'complete' },
    { id: 'files', runId, role: 'activity', provider: 'codex', text: `File changes: ${JSON.stringify([change('web/settings.js', 'update', 3, 1), change('api/settings.js', 'add', 4), change('api/legacy.js', 'delete')])}` },
    { id: 'many', runId, role: 'activity', provider: 'codex', text: `File changes: ${JSON.stringify(many)}` },
    { id: 'local', runId, role: 'assistant', provider: 'codex', connection: 'local', text: 'Checked with the local model.', status: 'complete' },
  ];
  await ui.window.relayUI.refresh();
  // The dot beside what the agent says takes the agent's colour; a local model has its own.
  assert.deepEqual(ui.document.querySelectorAll('.message-assistant').map(message => message.dataset.provider), ['codex', 'local']);
  const [files, more] = ui.document.querySelectorAll('.activity-entry-files');
  assert.deepEqual(files.querySelectorAll('.activity-file-row').map(row => [row.querySelector('.activity-file-directory').textContent, row.querySelector('.activity-file-name').textContent, row.querySelector('.activity-file-counts')?.textContent || '', row.querySelector('.sr-only')?.textContent || '']), [
    ['web/', 'settings.js', '+3−1', ''], ['api/', 'settings.js', '+4', '(added)'], ['api/', 'legacy.js', '', '(deleted)'],
  ]);
  // Every file is already on its line, so the step has nothing more to open; Copy still copies the paths.
  assert.equal(files.querySelector('.activity-output'), null);
  assert.equal(files.querySelector('.activity-output-toggle').tagName, 'DIV');
  assert.equal(ui.window.relayUI.describeActivity(c.messages[2].text).copy, 'web/settings.js\napi/settings.js\napi/legacy.js');
  // Past six files, the rest are counted and the step opens to list them all, and stays open as the run goes on.
  assert.equal(more.querySelectorAll('.activity-file').length, 6);
  assert.equal(more.querySelector('.activity-files-more').textContent, 'and 1 more');
  more.querySelector('.activity-output-toggle').click();
  c.messages.push({ id: 'next', runId, role: 'assistant', provider: 'codex', text: 'Now checking the callers.', status: 'streaming' });
  await ui.window.relayUI.refresh();
  const output = ui.document.querySelectorAll('.activity-entry-files')[1].querySelector('.activity-output');
  assert.equal(output.hidden, false);
  assert.equal(output.textContent.split('\n').length, 7);
});

test('command summaries remove shell wrappers while preserving exact commands and output in details', async () => {
  const ui = await browser(), c = ui.canonical.get('project-one');
  const command = `/bin/zsh -lc 'rg -n "review" src/server.mjs && sed -n "1,20p" src/broker.mjs'`;
  const raw = '$ ' + command + '\nFound the review route.';
  c.messages = [{ id: 'task', role: 'user', runId: 'shell-run', text: 'Find the route' }, { id: 'shell', role: 'activity', runId: 'shell-run', text: raw }];
  await ui.window.relayUI.refresh();
  const entry = ui.document.querySelector('.activity-entry'), detail = entry.querySelector('.activity-entry-detail');
  assert.equal(detail.textContent, 'rg -n "review" src/server.mjs && sed -n "1,20p" src/broker.mjs');
  assert.equal(detail.title, command);
  entry.querySelector('.activity-output-toggle').click();
  assert.equal(entry.querySelector('.activity-output').textContent, raw);
  assert.equal(ui.window.relayUI.describeActivity(raw).cmd, command);
  assert.equal(ui.window.relayUI.describeActivity('$ npm test').detail, 'npm test');
  assert.equal(ui.window.relayUI.describeActivity('Bash\n{"command":"/bin/sh -c \\\"npm test\\\"","description":"Check the unit tests"}').detail, 'Check the unit tests');
});

test('a changed image opens as pictures, before and after, instead of a binary note', async () => {
  const ui = await browser({ insights: true, wide: true }); await flush();
  const reply = data => ({ ok: true, status: 200, text: async () => JSON.stringify(data), json: async () => clone(data) });
  ui.setIntercept((request, next) => request.path === '/api/git/diff' ? reply({ folderId: 'frontend', path: 'app.js', code: ' M', diff: 'diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n', truncated: false,
    images: { before: { src: 'data:image/png;base64,AAAA', bytes: 2048 }, after: { bytes: 6 * 1024 * 1024, tooLarge: true } } }) : next());
  ui.$('open-git').click(); await flush();
  ui.document.querySelectorAll('.git-file')[0].click(); await flush();
  const figures = ui.document.querySelectorAll('.diff-image');
  assert.equal(figures.length, 2);
  assert.equal(figures[0].querySelectorAll('img')[0].src, 'data:image/png;base64,AAAA');
  assert.match(figures[0].textContent, /Before.*2 KB/);
  assert.match(figures[1].textContent, /Too large to preview.*After.*6\.0 MB/);
  assert.doesNotMatch(ui.$('diff-content').textContent, /Binary file changed/);
});

test('the message box grows a pixel past its text and only scrolls at its full height', async () => {
  const ui = await browser(); await flush();
  const input = ui.$('message-input'), type = (text, height) => { input.value = text; input.scrollHeight = height; ui.fire('message-input', 'input'); };
  // Three lines measure 81.1px, which scrollHeight reports as 81.
  type('one\ntwo\nthree', 81);
  assert.equal(input.style.height, '82px');
  assert.equal(input.style.overflowY, 'hidden');
  // Past three lines the box stops growing and scrolls.
  type('a long message\n'.repeat(20), 320);
  assert.equal(input.style.height, '83px');
  assert.equal(input.style.overflowY, 'auto');
  // Empty, it is one line: the stylesheet's minimum height sets it, not a height written here.
  type('', 20);
  assert.equal(input.style.height, '21px');
  assert.equal(input.style.overflowY, 'hidden');
});

// An agent's two questions, as the broker lists them with the approvals: the first suggests an option, the second
// allows several, and both take your own words.
const agentQuestion = () => ({ id: 'ask-1', kind: 'question', runId: 'run-one', provider: 'claude', questions: [
  { id: 'q1', header: 'Library', question: 'Which library should we use for dates?', multiple: false, other: true, secret: false, options: [{ label: 'date-fns (Recommended)', description: 'Small and tree-shakeable', recommended: true }, { label: 'Luxon', description: 'Time zones built in', recommended: false }] },
  { id: 'q2', header: 'Storage', question: 'Where should sessions be kept?', multiple: true, other: true, secret: false, options: [{ label: 'Cookies', description: '', recommended: false }, { label: 'Local storage', description: '', recommended: false }] },
] });
async function askedUI(question = agentQuestion()) {
  const ui = await browser({ workbench: true, questionsUI: true, insights: true }), conversation = ui.canonical.get('project-one'), answers = [];
  ui.setIntercept((request, next) => { if (!request.path.endsWith('/answer')) return next(); answers.push(request.body); conversation.pendingApprovals = []; return response({ resolved: true }); });
  const now = new Date().toISOString();
  Object.assign(conversation, { status: 'running', activeRun: { id: 'run-one', provider: 'claude', startedAt: now, lastEventAt: now }, pendingApprovals: [question] });
  await ui.window.relayUI.refresh(); await flush();
  const card = ui.$('pending-approvals').querySelectorAll('article')[0], groups = () => card.querySelectorAll('.question');
  const choice = (index, value) => groups()[index].querySelectorAll('input').find(input => input.value === value && input.type !== 'text');
  const own = index => groups()[index].querySelectorAll('.question-own')[0];
  const button = text => card.querySelectorAll('button').find(node => node.textContent === text);
  const key = (target, value) => card.dispatchEvent(new UIEvent('keydown', { key: value, target }));
  return { ui, card, answers, choice, own, button, key };
}


test('a question with a link opens it through the desktop app and shows who it goes to (#111)', async () => {
  const opened = [], { ui, card } = await askedUI({ id: 'ask-1', kind: 'question', runId: 'run-one', provider: 'codex', questions: [{ id: 'confirm', header: 'codex_apps', question: 'Sign in to GitHub to continue', multiple: false, other: false, secret: false, link: 'https://example.com/sign-in?token=one-time', options: [{ label: 'Done', description: '', recommended: false }, { label: 'Cancel', description: '', recommended: false }] }] });
  ui.window.relayDesktop = { openExternal: async url => { opened.push(url); } };
  const open = card.querySelector('.question-link');
  assert.equal(open.textContent, 'Open example.com', 'The label shows the address, not its one-time token.');
  open.click(); await flush();
  assert.deepEqual(opened, ['https://example.com/sign-in?token=one-time']);
});

test('a Codex async question preserves selections when work finishes and adds its answer beside an existing draft', async () => {
  const question = { ...agentQuestion(), provider: 'codex', blocking: false };
  question.questions = [question.questions[0]];
  const { ui, card, choice, button, key } = await askedUI(question);
  key(choice(0, 'Luxon'), '2');
  const c = ui.canonical.get('project-one');
  c.status = 'complete'; c.activeRun = null;
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('pending-approvals').querySelector('article'), card, 'Completion must not replace a half-answered question.');
  assert.equal(choice(0, 'Luxon').checked, true);
  assert.match(card.textContent, /can keep working while you answer/);
  ui.$('message-input').value = 'My existing draft';
  ui.setIntercept((request, next) => {
    if (!request.path.endsWith('/answer')) return next();
    assert.deepEqual(request.body.answers, [['Luxon']]);
    c.pendingApprovals = [];
    return response({ resolved: true, draft: 'Answered:\nWhich library should we use for dates? → Luxon' });
  });
  const before = ui.requests.filter(request => request.path.endsWith('/messages')).length;
  button('Send answer').click(); await flush(); await flush();
  assert.equal(ui.$('message-input').value, 'My existing draft\n\nAnswered:\nWhich library should we use for dates? → Luxon');
  assert.ok([...ui.storage.entries()].some(([key, value]) => key.endsWith(`draft:${c.id}`) && value === ui.$('message-input').value));
  assert.equal(ui.requests.filter(request => request.path.endsWith('/messages')).length, before, 'A prepared answer is not an automatic new run.');
  assert.equal(ui.$('pending-approvals').children.length, 0);
});

test('an agent’s questions show one at a time with their choices, the suggested one marked, and your own answer', async () => {
  const { ui, card, answers, choice, own, button, key } = await askedUI();
  const shown = () => card.querySelectorAll('.question').map(field => !field.hidden), tabs = () => card.querySelectorAll('.question-tab');
  assert.equal(card.dataset.approvalId, 'ask-1');
  assert.equal(card.querySelectorAll('h3')[0].textContent, 'Claude has 2 questions');
  assert.deepEqual(tabs().map(tab => [tab.textContent, tab.getAttribute('aria-selected')]), [['Library', 'true'], ['Storage', 'false']], 'Several questions get their headers as tabs.');
  assert.deepEqual(shown(), [true, false], 'One question shows at a time.');
  assert.deepEqual(card.querySelectorAll('.question-option-label').map(node => node.textContent), ['date-fnsRecommended', 'Luxon', 'Cookies', 'Local storage'], 'The suggested option shows a badge instead of its "(Recommended)".');
  assert.deepEqual([choice(0, 'Luxon').type, choice(1, 'Cookies').type], ['radio', 'checkbox']);
  assert.deepEqual([button('Next')?.disabled, button('Submit')], [true, undefined], 'Next waits for an answer to this question.');
  // A number key makes a single choice and moves on to the question still without an answer.
  key(choice(0, 'Luxon'), '2');
  assert.equal(choice(0, 'Luxon').checked, true);
  assert.deepEqual(shown(), [false, true]);
  assert.equal(tabs()[0].classList.contains('answered'), true);
  // Its tab goes back, and one choice replaces another.
  tabs()[0].click(); key(choice(0, 'Luxon'), '1');
  assert.deepEqual([choice(0, 'date-fns (Recommended)').checked, choice(0, 'Luxon').checked], [true, false]);
  assert.deepEqual(shown(), [false, true]);
  // Several can be chosen in the second, and typing your own answer chooses it; number keys stay in the text.
  const cookies = choice(1, 'Cookies'); cookies.checked = true; cookies.dispatchEvent(new UIEvent('change'));
  own(1).value = 'A signed token'; own(1).dispatchEvent(new UIEvent('input'));
  key(own(1), '2');
  assert.equal(choice(1, 'Local storage').checked, false);
  assert.equal(button('Submit').disabled, false, 'With every question answered, Next becomes Submit.');
  button('Submit').click(); await flush();
  assert.deepEqual(answers, [{ runId: 'run-one', questionId: 'ask-1', answers: [['date-fns (Recommended)'], ['Cookies', 'A signed token']] }]);
  assert.equal(ui.$('pending-approvals').querySelectorAll('article').length, 0, 'The answered card goes away.');
});

test('skipping an agent’s question lets it decide, Enter submits, and the status says it waits for your answer', async () => {
  const one = agentQuestion(); one.questions = one.questions.slice(0, 1);
  const { ui, card, answers, choice, button, key } = await askedUI(one);
  assert.equal(card.querySelectorAll('h3')[0].textContent, 'Claude has a question');
  assert.equal(ui.$('conversation-state').lastElementChild.textContent, 'Question for you');
  assert.equal(ui.$('run-action').textContent, 'Waiting for your answer');
  key(choice(0, 'Luxon'), 'Enter');
  assert.equal(answers.length, 0, 'Enter does nothing until each question has an answer.');
  key(choice(0, 'Luxon'), '1'); key(choice(0, 'date-fns (Recommended)'), 'Enter'); await flush();
  assert.deepEqual(answers, [{ runId: 'run-one', questionId: 'ask-1', answers: [['date-fns (Recommended)']] }]);
  ui.canonical.get('project-one').pendingApprovals = [one]; await ui.window.relayUI.refresh(); await flush();
  const again = ui.$('pending-approvals').querySelectorAll('article')[0];
  again.querySelectorAll('button').find(node => node.textContent === 'Skip').click(); await flush();
  assert.deepEqual(answers[1], { runId: 'run-one', questionId: 'ask-1', skip: true });
  assert.equal(button('Skip').title, 'Claude continues with its own judgement');
});

test('a run shows what an agent asked and what you answered or skipped', async () => {
  const ui = await browser(), conversation = ui.canonical.get('project-one'), runId = 'run-asked', step = (id, text) => ({ id, runId, role: 'activity', provider: 'claude', text });
  Object.assign(conversation, { status: 'complete', lastRun: { id: runId, provider: 'claude', status: 'complete' }, messages: [
    { id: 'u1', runId, role: 'user', text: 'Add sessions', provider: 'claude' },
    step('s1', 'AskUserQuestion\n{"questions":[{"header":"Library","question":"Which library should we use for dates?","options":[{"label":"Luxon","description":""}],"multiSelect":false}]}\nUser has answered your questions.'),
    step('s2', 'Answered:\nWhich library should we use for dates? → Luxon'),
    step('s3', 'AskUserQuestion\n{"questions":[{"header":"Library","question":"Which library?"},{"header":"Storage","question":"Where?"}]}'),
    step('s4', 'Skipped 2 questions; the agent continues on its own judgement.'),
    { id: 'a1', runId, role: 'assistant', provider: 'claude', text: 'Done.', status: 'complete' },
  ] });
  await ui.window.relayUI.refresh(); await flush();
  const rows = ui.document.querySelectorAll('.activity-entry').map(row => [row.querySelectorAll('.activity-entry-title')[0]?.textContent, row.querySelectorAll('.activity-entry-detail')[0]?.textContent, row.querySelectorAll('.activity-icon')[0]?.className]);
  assert.deepEqual(rows, [
    ['Asked', 'Which library should we use for dates?', 'activity-icon icon-question'],
    ['You answered', 'Luxon', 'activity-icon icon-question'],
    ['Asked 2 questions', 'Library · Storage', 'activity-icon icon-question'],
    ['You skipped 2 questions', 'The agent decides', 'activity-icon icon-question'],
  ]);
});

test('several folders can be chosen at once and added to a workspace in one go', async () => {
  const ui = await browser({ moreProjects: true, desktop: true }), chatId = ui.state().conversation.id;
  const adds = () => ui.requests.filter(request => request.path === '/api/projects/project-one/folders' && request.method === 'POST');
  ui.findButton('Add folder').click();
  assert.equal(ui.$('save-folder-label').textContent, 'Add folder');
  ui.$('folder-path').value = '/workspace/shared'; ui.fire('folder-path', 'input');
  ui.pickedFolders.push(['/workspace/docs', '/workspace/shared', '/workspace/infra']); ui.$('pick-add-folder').click(); await flush();
  assert.equal(ui.$('folder-path').value, '/workspace/shared\n/workspace/docs\n/workspace/infra', 'Each chosen folder joins the list once.');
  assert.equal(ui.$('save-folder-label').textContent, 'Add 3 folders');
  ui.fire('folder-form', 'submit'); await flush();
  assert.deepEqual(adds().map(request => request.body), [{ folders: ['/workspace/shared', '/workspace/docs', '/workspace/infra'] }], 'All of them go in one request.');
  assert.equal(ui.projects[0].folders.length, 5);
  assert.equal(ui.state().conversation.id, chatId, 'The same conversation stays open.');
  assert.deepEqual([ui.$('folder-panel').hidden, ui.$('folder-path').value, ui.$('save-folder-label').textContent], [true, '', 'Add folder']);
  // One line that isn't a folder path stops the whole list.
  ui.findButton('Add folder').click(); ui.$('folder-path').value = '/workspace/api\nrelative/path'; ui.fire('folder-form', 'submit'); await flush();
  assert.match(ui.$('folder-error').textContent, /one per line/);
  assert.equal(adds().length, 1);
});

test('with several folders, Run lists each command under the folder it runs in, says where the selected one runs, and adds one in a folder', async () => {
  const ui = await browser({ commandsUI: true, desktop: true }), save = body => ui.window.relayUI.post('/api/commands/save', body, 'project-one');
  await save({ name: 'api', command: 'npm run dev', folderId: 'backend', directory: '' });
  await save({ name: 'site', command: 'npm run dev', folderId: 'frontend', directory: '' });
  await save({ name: 'ui', command: 'npm run storybook', folderId: 'frontend', directory: 'packages/ui' });
  ui.$('status-run').click(); await flush(); await flush();
  const list = ui.$('command-list'), entries = () => list.children.map(child => child.className === 'run-folder' ? `# ${child.querySelector('.run-folder-name').textContent}` : child.dataset.commandId);
  assert.deepEqual(entries(), ['# Frontend', 'site', 'ui', '# Backend', 'api'], 'Folders in the workspace’s order, each heading the commands that run in it.');
  assert.deepEqual(list.querySelectorAll('.command-where').map(node => node.textContent), ['packages/ui'], 'A command in a subdirectory says which.');
  // The output bar says where the selected command runs, with its full path on hover.
  list.querySelectorAll('.command-row').find(row => row.dataset.commandId === 'ui').querySelector('.command-pick').click(); await flush(); await flush();
  assert.deepEqual([commandPart(ui, 'place').textContent, commandPart(ui, 'place').title], ['Frontend/packages/ui', 'Runs in /workspace/example/frontend/packages/ui']);
  list.querySelectorAll('.command-row').find(row => row.dataset.commandId === 'api').querySelector('.command-pick').click(); await flush(); await flush();
  assert.equal(commandPart(ui, 'place').textContent, 'Backend');
  // + on a folder's heading opens the form for a command in that folder.
  list.querySelectorAll('.run-folder')[1].querySelector('.run-folder-add').click(); await flush();
  assert.deepEqual([ui.$('command-form').hidden, ui.$('command-folder').value, ui.$('command-form-title').textContent], [false, 'backend', 'Add a command']);
});

function automaticReviewRoutes(ui, intercept) {
  ui.setIntercept((request, next) => {
    if (request.path === '/api/reviews') return response({ repositories: [{ folderId: 'frontend', name: 'Frontend', available: true }, { folderId: 'backend', name: 'Backend', available: true }], reviews: [] });
    if (request.path === '/api/reviews/automatic/preview') return response({ builder: request.body.provider, builderModel: request.body.model || null, reviewer: request.body.provider === 'claude' ? 'codex' : 'claude', model: null, folderIds: request.body.folderIds, folders: ui.projects[0].folders.filter(folder => request.body.folderIds.includes(folder.id)), approvedDigest: 'd'.repeat(64), goal: request.body.text, limits: { files: 12, diffBytes: 72000 } });
    return intercept ? intercept(request, next) : next();
  });
}

async function armAutomaticReview(ui, text = 'Build a safe checkout flow') {
  ui.$('message-input').value = text; ui.fire('message-input', 'input');
  ui.$('automatic-review-toggle').click(); await flush();
  assert.equal(ui.$('automatic-review-dialog').open, true);
  ui.$('automatic-review-enable').click(); await flush();
}

test('automatic review previews the pairing and scope, is billed separately and applies to only the approved send', async () => {
  const ui = await browser({ automaticReviewUI: true, billingSource: { codex: 'subscription', claude: 'api' } }); automaticReviewRoutes(ui);
  ui.$('message-input').value = 'Build the checkout flow'; ui.fire('message-input', 'input');
  ui.$('automatic-review-toggle').click(); await flush();
  assert.match(ui.$('automatic-review-pair').textContent, /Codex.*Claude/);
  assert.equal(ui.$('automatic-review-folders').querySelectorAll('input').length, 2);
  assert.equal(ui.$('automatic-review-billing-label').hidden, false);
  assert.equal(ui.$('automatic-review-enable').disabled, true);
  assert(!ui.requests.some(request => request.path.endsWith('/messages')), 'Preview consumes no agent run.');
  ui.$('automatic-review-billing').checked = true; ui.fire('automatic-review-billing', 'change');
  ui.$('automatic-review-enable').click(); await flush();
  assert.equal(ui.$('automatic-review-armed').hidden, false);
  ui.fire('composer', 'submit'); await flush();
  const send = ui.requests.find(request => request.path.endsWith('/messages'));
  assert.deepEqual(send.body.automaticReview, { approvedDigest: 'd'.repeat(64), folderIds: ['frontend', 'backend'], reviewer: 'claude', model: null, billingConfirmed: true });
  assert.equal(ui.$('automatic-review-armed').hidden, true);
  ui.$('message-input').value = 'Another task'; ui.fire('message-input', 'input'); ui.fire('composer', 'submit'); await flush();
  assert.equal(ui.requests.filter(request => request.path.endsWith('/messages'))[1].body.automaticReview, undefined);
  assert(ui.requests.filter(request => request.path.startsWith('/api/reviews')).every(request => request.projectId === 'project-one'));
});

test('automatic review needs renewed approval after a changed task or model and never follows a draft into another workspace', async () => {
  const ui = await browser({ automaticReviewUI: true, moreProjects: true }); automaticReviewRoutes(ui);
  await armAutomaticReview(ui);
  ui.$('message-input').value = 'A materially different task'; ui.fire('message-input', 'input'); ui.fire('composer', 'submit'); await flush();
  assert(!ui.requests.some(request => request.path.endsWith('/messages')));
  assert.match(ui.$('notice-text').textContent, /Confirm Review after again/);
  assert.equal(ui.$('automatic-review-armed').dataset.stale, 'true');
  ui.$('automatic-review-toggle').click(); await flush(); ui.$('automatic-review-enable').click(); await flush();
  await ui.window.relayUI.setConfiguration({ model: 'gpt-6-sol' });
  ui.fire('composer', 'submit'); await flush();
  assert(!ui.requests.some(request => request.path.endsWith('/messages')));
  await ui.switchProject('project-two'); assert.equal(ui.$('automatic-review-armed').hidden, true);
  ui.$('message-input').value = 'Only the other workspace'; ui.fire('message-input', 'input'); ui.fire('composer', 'submit'); await flush();
  const send = ui.requests.find(request => request.path.endsWith('/messages'));
  assert.equal(send.projectId, 'project-two'); assert.equal(send.body.automaticReview, undefined);
});

test('automatic review keeps its consent and request identity after an accepted-send response is lost', async () => {
  const ui = await browser({ automaticReviewUI: true }); let lost = false;
  automaticReviewRoutes(ui, (request, next) => { const value = next(); if (request.path.endsWith('/messages') && !lost) { lost = true; throw Error('Response lost after acceptance.'); } return value; });
  await armAutomaticReview(ui); ui.fire('composer', 'submit'); await flush();
  assert.equal(ui.$('automatic-review-armed').hidden, false);
  ui.$('notice-retry').click(); await flush();
  const sends = ui.requests.filter(request => request.path.endsWith('/messages'));
  assert.equal(sends.length, 2); assert.equal(sends[0].body.requestId, sends[1].body.requestId);
  assert.deepEqual(sends[0].body.automaticReview, sends[1].body.automaticReview);
  assert.equal(ui.$('automatic-review-armed').hidden, true);
});

test('automatic review binds the exact attachments and saved project context, even when attachment count stays the same', async () => {
  const ui = await browser({ automaticReviewUI: true, filesUI: true }); automaticReviewRoutes(ui);
  await ui.window.relayFiles.addSnapshots([{ name: 'original.md', data: 'b3JpZ2luYWw=' }]); await flush();
  const original = ui.window.relayFiles.ids()[0];
  await armAutomaticReview(ui);
  assert.deepEqual(ui.requests.find(request => request.path === '/api/reviews/automatic/preview').body.attachments, [original]);
  ui.$('attachment-list').querySelector('.attachment-remove').click();
  await ui.window.relayFiles.addSnapshots([{ name: 'different.md', data: 'ZGlmZmVyZW50' }]); await flush();
  assert.equal(ui.window.relayFiles.ids().length, 1); assert.notEqual(ui.window.relayFiles.ids()[0], original);
  assert.equal(ui.$('automatic-review-armed').dataset.stale, 'true');
  ui.fire('composer', 'submit'); await flush(); assert(!ui.requests.some(request => request.path.endsWith('/messages')));
  ui.$('automatic-review-toggle').click(); await flush(); ui.$('automatic-review-enable').click(); await flush();
  ui.canonical.get('project-one').context.goal = 'A different goal for this workspace'; await ui.window.relayUI.refresh();
  assert.equal(ui.$('automatic-review-armed').dataset.stale, 'true');
  ui.fire('composer', 'submit'); await flush(); assert(!ui.requests.some(request => request.path.endsWith('/messages')));
});

test('Settings has its own pages, keeps Ask a friend separate and opens Accounts from a connection action', async () => {
  const ui = await browser({ workbench: true, authenticated: { codex: false, claude: true } });
  const pages = () => ui.$('settings-content').querySelectorAll('.settings-page').filter(section => !section.hidden).map(section => section.dataset.page);
  const navigate = name => { const target = ui.$('settings-nav').querySelectorAll('[data-page]').find(button => button.dataset.page === name); ui.$('settings-nav').dispatchEvent(new UIEvent('click', { target })); };
  ui.$('relay-settings').click(); await flush();
  assert.equal(ui.$('settings').open, true); assert.equal(ui.$('workbench').open, false);
  assert.equal(ui.$('settings-title').textContent, 'General'); assert.deepEqual(pages(), ['general']);
  assert.deepEqual(ui.$('settings-nav').querySelectorAll('[data-page]').map(button => button.textContent), ['General', 'Appearance', 'Agents & accounts', 'Routing & handoffs', 'Testing', 'Phone & remote', 'Voice', 'Alerts', 'Experimental', 'Updates']);
  navigate('accounts');
  assert.deepEqual(pages(), ['accounts']); assert.equal(ui.$('settings-title').textContent, 'Agents & accounts');
  assert.equal(ui.$('settings-nav').querySelectorAll('[data-page]').find(button => button.dataset.page === 'accounts').getAttribute('aria-current'), 'page');
  assert.deepEqual(ui.document.querySelectorAll('.settings-account').map(row => row.dataset.provider), ['codex', 'claude', 'gemini']);
  ui.$('settings-close').click(); assert.equal(ui.$('settings').open, false);
  ui.$('ask-friend').click(); await flush();
  assert.equal(ui.$('workbench').open, true); assert.equal(ui.$('settings').open, false);
  assert.match(ui.$('workbench-content').textContent, /Share with a person/); assert.equal(ui.$('workbench-content').querySelectorAll('.settings-row').length, 0);
  ui.$('workbench').close(); ui.$('connection-action').click(); await flush();
  assert.equal(ui.$('settings').open, true); assert.equal(ui.$('settings-title').textContent, 'Agents & accounts');
});

test('Settings puts each subject on its own page and remembers a larger text size', async () => {
  const ui = await browser({ workbench: true, theme: true, flowUI: true, desktop: true });
  const page = name => ui.$('settings-content').querySelectorAll('.settings-page').find(section => section.dataset.page === name);
  const labels = name => page(name).querySelectorAll('.settings-row-label').map(label => label.textContent);
  await ui.window.relaySettings.open('general'); await flush();
  assert.deepEqual(labels('general'), ['Export task usage', 'Keep awake']);
  assert.deepEqual(labels('appearance'), ['Theme', 'Text size']);
  assert.deepEqual(labels('routing'), ['Offer a handoff near a usage limit', 'Hand off automatically', 'Context limit', 'Custom context limit', 'Task limits']);
  assert.deepEqual(labels('testing'), ['Testing cadence']);
  assert.equal(labels('general').includes('Theme'), false, 'General no longer holds the theme.');
  // A screen reader names each switch and list by its label and reads the description after it (#26).
  const awake = page('general').querySelectorAll('input').find(box => box.getAttribute('aria-label') === 'Keep awake');
  assert.equal(awake.getAttribute('role'), 'switch');
  const description = page('general').querySelectorAll('.settings-row-description').find(node => node.id === awake.getAttribute('aria-describedby'));
  assert.match(description.textContent, /Keep the computer awake/);
  const handoff = page('routing').querySelectorAll('select').find(select => select.getAttribute('aria-label') === 'Context limit');
  assert(handoff?.getAttribute('aria-describedby'), 'Lists are named the same way.');
  // Places other parts of the app link to open the page that holds them.
  await ui.window.relaySettings.open('remote'); await flush(); assert.equal(ui.$('settings-title').textContent, 'Phone & remote');
  await ui.window.relaySettings.open('handoff'); await flush(); assert.equal(ui.$('settings-title').textContent, 'Routing & handoffs');
  await ui.window.relaySettings.open('general', 'Updates'); await flush(); assert.equal(ui.$('settings-title').textContent, 'Updates');
  ui.$('settings-search').value = 'graphite'; ui.fire('settings-search', 'input');
  assert.deepEqual(ui.$('settings-content').querySelectorAll('.settings-page').filter(section => !section.hidden).map(section => section.dataset.page), ['appearance'], 'Search finds a setting on its page.');
  ui.$('settings-search').value = ''; ui.fire('settings-search', 'input');
  await ui.window.relaySettings.open('appearance'); await flush();
  const larger = page('appearance').querySelectorAll('button').find(button => button.textContent === 'Larger'); larger.click(); await flush();
  assert.equal(ui.document.documentElement.getAttribute('data-ui-size'), 'large'); assert.equal(ui.storage.get('codeshi:text-size'), 'large');
  page('appearance').querySelectorAll('button').find(button => button.textContent === 'Default').click(); await flush();
  assert.equal(ui.document.documentElement.getAttribute('data-ui-size'), null);
});

test('Settings searches across pages, restores its page on Escape and handles no matches', async () => {
  const ui = await browser({ workbench: true, alertsUI: true, voiceUI: true, recapUI: true, desktop: true }), { posts } = alertSettings(ui);
  await ui.window.relaySettings.open('accounts'); await flush();
  const visiblePages = () => ui.$('settings-content').querySelectorAll('.settings-page').filter(section => !section.hidden).map(section => section.dataset.page);
  const visibleRows = () => ui.$('settings-content').querySelectorAll('.settings-row').filter(row => !row.hidden).map(row => row.textContent);
  const search = text => { ui.$('settings-search').value = text; ui.fire('settings-search', 'input'); };
  search('sleep');
  assert.deepEqual(visiblePages(), ['general']); assert.equal(visibleRows().length, 1); assert.match(visibleRows()[0], /Keep awake/);
  assert.equal(ui.$('settings-empty').hidden, true);
  search('sound volume');
  assert.deepEqual(visiblePages(), ['alerts']); assert.equal(visibleRows().length, 1); assert.match(visibleRows()[0], /Volume/);
  // Redrawing one module after a saved preference must preserve search results.
  await ui.window.relaySettings.open('alerts'); await flush();
  ui.document.querySelectorAll('.alert-chip').find(chip => chip.dataset.channel === 'sound').click(); await flush();
  assert.deepEqual(posts, [{ sound: { on: true, attention: true, finished: false, stopped: false } }]);
  search('sound volume');
  const volume = ui.document.querySelectorAll('input').find(input => input.getAttribute('aria-label') === 'Sound volume');
  volume.value = '35'; volume.dispatchEvent(new UIEvent('change')); await flush();
  assert.deepEqual(visiblePages(), ['alerts']); assert.equal(visibleRows().length, 1); assert.match(visibleRows()[0], /Volume/);
  search('no-such-setting'); assert.deepEqual(visiblePages(), []); assert.equal(ui.$('settings-empty').hidden, false);
  const escape = new UIEvent('keydown', { key: 'Escape' }); ui.$('settings-search').dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true); assert.equal(ui.$('settings-search').value, ''); assert.equal(ui.$('settings').open, true); assert.deepEqual(visiblePages(), ['alerts']);
});

test('Settings applies a search again when delayed alert settings arrive', async () => {
  const ui = await browser({ workbench: true, alertsUI: true }), pending = deferred();
  ui.setIntercept((request, next) => request.path === '/api/notifications' ? pending.promise.then(() => response({ banner: { on: true }, sound: { on: false, attention: true, finished: true, stopped: true, volume: 70, background: false }, bounce: { on: false }, badge: { on: false }, statusItem: true })) : next());
  await ui.window.relaySettings.open();
  ui.$('settings-search').value = 'sound volume'; ui.fire('settings-search', 'input');
  assert.equal(ui.$('settings-empty').hidden, false);
  pending.resolve(); await flush();
  const page = ui.$('settings-content').querySelectorAll('.settings-page').find(section => section.dataset.page === 'alerts');
  assert.equal(page.hidden, false); assert.equal(ui.$('settings-empty').hidden, true);
  assert.equal(page.querySelectorAll('.settings-row').filter(row => !row.hidden).length, 1);
});

test('Testing cadence saves without starting work, survives reopening, and restores the previous choice on failure', async () => {
  const ui = await browser({ workbench: true });
  await ui.window.relaySettings.open('general', 'Testing'); await flush();
  let select = ui.labelledInput('Testing cadence');
  assert.equal(select.value, 'as-needed'); assert.equal(select.disabled, false);
  select.value = 'review-first'; select.dispatchEvent(new UIEvent('change')); await flush();
  assert(ui.requests.some(request => request.path === '/api/preferences' && request.body?.verificationCadence === 'review-first'));
  assert.equal(ui.requests.some(request => /\/(messages|continue)$/.test(request.path)), false);
  ui.window.relaySettings.close(); await ui.window.relaySettings.open(); await flush();
  select = ui.labelledInput('Testing cadence'); assert.equal(select.value, 'review-first');
  ui.setIntercept((request, next) => request.path === '/api/preferences' && request.method === 'POST' ? response({ error: 'Could not save testing cadence.' }, 503) : next());
  select.value = 'as-needed'; select.dispatchEvent(new UIEvent('change')); await flush();
  assert.equal(select.value, 'review-first'); assert.equal(select.disabled, false);
  assert.match(ui.$('settings-error').textContent, /Could not save testing cadence/);
});

test('General Settings saves handoff and keep-awake controls and reports a save failure', async () => {
  const ui = await browser({ workbench: true, desktop: true });
  await ui.window.relaySettings.open(); await flush();
  const threshold = () => ui.labelledInput('Offer a handoff near a usage limit'), automatic = () => ui.labelledInput('Hand off automatically');
  assert.equal(threshold().value, '90'); assert.equal(automatic().checked, false);
  threshold().value = '0'; threshold().dispatchEvent(new UIEvent('change')); await flush();
  assert.deepEqual(ui.requests.filter(request => request.path === '/api/handoff-preferences' && request.method === 'POST').at(-1).body, { threshold: 0 }); assert.equal(automatic().disabled, true);
  threshold().value = '80'; threshold().dispatchEvent(new UIEvent('change')); await flush();
  automatic().checked = true; automatic().dispatchEvent(new UIEvent('change')); await flush();
  assert.deepEqual(ui.requests.filter(request => request.path === '/api/handoff-preferences' && request.method === 'POST').at(-1).body, { automatic: true });
  const awake = ui.$('settings-keep-awake'); awake.checked = true; awake.dispatchEvent(new UIEvent('change')); await flush(); assert.deepEqual(ui.awakeChanges, [true]);
  ui.window.dispatchEvent(new UIEvent('desktop-keep-awake', { detail: { enabled: false, active: false, runningCount: 0 } })); assert.equal(ui.$('settings-keep-awake').checked, false);
  ui.setIntercept((request, next) => request.path === '/api/handoff-preferences' && request.method === 'POST' ? response({ error: 'Cannot save handoff settings.' }, 503) : next());
  threshold().value = '95'; threshold().dispatchEvent(new UIEvent('change')); await flush();
  assert.equal(ui.$('settings-error').hidden, false); assert.match(ui.$('settings-error').textContent, /Cannot save/); assert.equal(threshold().value, '80');
});

for (const connection of ['local', 'remote']) test(`Remote access settings reveal a new ${connection} QR once without scrolling on status refreshes`, async () => {
  const ui = await browser({ workbench: true }), frames = [], polls = [], scrolls = [];
  const state = { enabled: false, interfaces: [{ name: 'Wi-Fi', address: '192.168.1.10' }], devices: [], remote: { configured: true, enabled: false, devices: [] } };
  let generation = 0;
  ui.window.matchMedia = () => ({ matches: connection === 'local' });
  const create = ui.document.createElement;
  ui.document.createElement = tag => {
    const element = create(tag);
    element.scrollIntoView = options => scrolls.push({ element, options: clone(options) });
    return element;
  };
  ui.setIntercept((request, next) => {
    if (request.path !== '/api/phone') return next();
    if (request.method === 'POST') {
      const selected = request.body.connection === 'remote' ? state.remote : state;
      if (['start', 'invite'].includes(request.body.action)) {
        selected.enabled = true;
        selected.invite = { qr: `data:image/png;base64,qr-${++generation}`, url: 'https://phone.example/#one-use', code: '12345678' };
      }
    }
    return response(state);
  });
  vm.runInNewContext(fs.readFileSync(new URL('../public/phone-access.js', import.meta.url), 'utf8'), {
    window: ui.window, document: ui.document, requestAnimationFrame: fn => frames.push(fn), setInterval: fn => polls.push(fn),
  });
  await ui.window.relaySettings.open('general'); await flush();
  const select = ui.labelledInput('Connection'); select.value = connection; select.dispatchEvent(new UIEvent('change')); await flush();
  const button = text => ui.document.querySelectorAll('button').find(item => item.textContent === text);
  button(connection === 'remote' ? 'Enable remote access' : 'Enable same-Wi-Fi access').click(); await flush();
  assert.equal(scrolls.length, 0, 'Wait for the next layout frame before scrolling.');
  while (frames.length) frames.shift()();
  assert.equal(scrolls.length, 1);
  assert.equal(scrolls[0].element.tagName, 'IMG'); assert.equal(scrolls[0].element.isConnected, true);
  assert.equal(scrolls[0].options.block, 'center');
  assert.equal(scrolls[0].options.behavior, connection === 'local' ? 'instant' : 'smooth');
  const selected = connection === 'remote' ? state.remote : state;
  selected.devices.push({ id: 'pending-phone', name: 'Phone', code: '123456', state: 'pending' });
  polls[0](); await flush();
  while (frames.length) frames.shift()();
  for (const image of ui.document.querySelectorAll('img')) image.dispatchEvent(new UIEvent('load'));
  assert.equal(scrolls.length, 1, 'Status redraws and image loads must not pull the user back to the QR.');
  button('New QR code').click(); await flush();
  while (frames.length) frames.shift()();
  assert.equal(scrolls.length, 2, 'Explicitly requesting another QR reveals it again.');
  button('New QR code').click(); await flush(); ui.$('settings').close();
  while (frames.length) frames.shift()();
  assert.equal(scrolls.length, 2, 'A closed Settings dialog must not scroll the page.');
});

test('Accounts connects through the provider flow, preserves a draft and shows failed actions', async () => {
  const ui = await browser({ workbench: true, desktop: true, authenticated: { codex: false, claude: true } });
  ui.$('message-input').value = 'Keep my draft'; ui.fire('message-input', 'input');
  ui.setIntercept((request, next) => request.path === '/api/providers/codex/connect' ? response({ authUrl: 'https://auth.openai.com/fixture', message: 'Finish sign-in in your browser.' }) : next());
  await ui.window.relaySettings.open('accounts'); await flush();
  const card = () => ui.document.querySelectorAll('.settings-account').find(row => row.dataset.provider === 'codex');
  card().querySelectorAll('button').find(button => button.textContent === 'Connect account').click(); await flush();
  assert.match(card().textContent, /Finish sign-in in your browser/);
  card().querySelectorAll('button').find(button => button.textContent === 'Open sign-in page').click(); await flush();
  assert.deepEqual(ui.externalLinks, ['https://auth.openai.com/fixture']); assert.equal(ui.$('message-input').value, 'Keep my draft');
  ui.setIntercept((request, next) => request.path === '/api/providers/codex/connect' ? response({ error: 'Connection unavailable.' }, 503) : next());
  card().querySelectorAll('button').find(button => button.textContent === 'Connect account').click(); await flush();
  assert.equal(ui.$('settings-error').hidden, false); assert.equal(ui.$('settings-error').textContent, 'Connection unavailable.'); assert.equal(ui.$('settings').open, true);
});

// Normal-mode cards (#194), Plan view (#162), Auto routing (#107), and Lounge (#14).
const flowBrowser = options => browser({ insights: true, agentsUI: true, layoutUI: true, rewindUI: true, flowUI: true, modelPickerUI: true, ...options });
const appText = ui => ui.$('run-app').textContent.replace(/\s+/g, ' ');
const appButton = (ui, text) => ui.$('run-app').querySelectorAll('button').find(button => button.textContent === text);

const reviewFixture = () => {
  const service = { id: 'web', name: 'Web app', description: 'Review the frontend', folderId: 'frontend', folderName: 'Frontend', directory: '', command: 'npm run dev', kind: 'service', dependsOn: [], timeoutMs: 60000, ready: { url: 'http://localhost:3000/' } };
  return { plan: { version: 1, revision: 'review-one', path: '.codeshi/preview.json', profiles: [{ id: 'dev', name: 'Development', services: [service], order: ['web'], preview: { service: 'web', url: 'http://localhost:3000/' } }] }, run: null, error: null };
};

test('Normal keeps Activity at the top of the Agents panel and Your app at the top of Run', async () => {
  const ui = await flowBrowser({ commandsUI: true, boardUI: true }), chat = ui.canonical.get('project-one'); let value = reviewFixture();
  ui.setIntercept((request, next) => {
    if (request.path === '/api/commands/review') return response(value);
    if (request.path === '/api/commands/review/start') { value = { ...value, run: { id: 'run-1', profileId: 'dev', revision: 'review-one', status: 'ready', steps: [{ id: 'web', name: 'Web app', status: 'ready', ready: { url: 'http://localhost:3000/' } }], preview: { service: 'web', url: 'http://localhost:3000/' } } }; return response(value.run); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.window.relayAgents.open(); await flush();
  assert.equal(ui.$('agents-activity').hidden, true, 'A conversation with no run yet has nothing for Activity to say.');
  Object.assign(chat, { status: 'running', activeRun: { id: 'r1', provider: 'claude', model: 'claude-opus-5-5', phase: 'tool', startedAt: new Date(Date.now() - 65000).toISOString(), plan: { steps: [{ text: 'Read the routes', status: 'done' }, { text: 'Add the status column', status: 'active' }] } } });
  await ui.window.relayUI.refresh(); await flush();
  const activity = ui.$('agents-activity');
  assert.equal(activity.hidden, false); assert.equal(activity.children[0].id, 'normal-card-activity');
  assert.match(activity.textContent, /Claude/); assert.match(activity.textContent, /Running tools/); assert.match(activity.textContent, /Add the status column/);
  assert.equal(activity.children[0].dataset.state, 'live');
  assert.equal(ui.$('flow-card-activity'), null, 'Flow’s own card stays out of Normal.');
  // Your app leads Run, with the launch map's services and Start.
  ui.window.relayCommands.open(); await flush(); await ui.window.relayProjectReview.refresh(); await flush();
  const app = ui.$('run-app');
  assert.equal(app.hidden, false); assert.equal(app.children[0].id, 'normal-card-app');
  assert.match(app.textContent, /Your app/); assert.match(app.textContent, /Web app/);
  app.querySelectorAll('button').find(button => button.textContent === 'Start').click(); await flush(); await flush();
  assert(ui.requests.some(request => request.path === '/api/commands/review/start'), 'Start runs the launch map from Run.');
  assert(app.querySelectorAll('button').find(button => button.textContent === 'Open preview'));
  assert(app.querySelectorAll('button').find(button => button.textContent === 'Launch map'));
  Object.assign(chat, { status: 'complete', activeRun: null, lastRun: { id: 'r1', provider: 'claude', status: 'complete', endedAt: new Date().toISOString() } });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush(); await flush();
  assert.equal(ui.window.relayFlow.isPlan(), true);
  assert.equal(ui.$('agents-activity').hidden, true, 'In Plan view Normal cards stay hidden.');
});

test('project review prepares in the background from Run without changing or sending the chat draft', async () => {
  const ui = await flowBrowser({ commandsUI: true }), held = deferred(); let value = { plan: null, run: null, error: null };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/commands/review') return response(value);
    if (request.path === '/api/commands/review/prepare') return held.promise;
    return next();
  });
  ui.window.relayCommands.open(); await flush();
  assert.equal(ui.$('run-app').hidden, false); assert.ok(appButton(ui, 'Set up with an agent'));
  Object.assign(ui.canonical.get('project-one'), { runs: [{ id: 'run-1', provider: 'codex', startedAt: '2026-11-06T09:00:00.000Z', status: 'complete' }], checkpoints: { 'run-1': { files: 2 } } });
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('run-app').hidden, false); assert.ok(appButton(ui, 'Set up with an agent'));
  ui.$('message-input').value = 'Keep my feedback';
  appButton(ui, 'Set up with an agent').click(); await flush();
  assert.equal(ui.$('message-input').value, 'Keep my feedback');
  assert.match(appText(ui), /Preparing how to run your app/);
  assert.equal(ui.$('run-app').querySelector('.flow-panel-state').textContent, 'Preparing');
  assert.equal(appButton(ui, 'Set up with an agent'), undefined, 'Preparation cannot be submitted twice.');
  assert.equal(ui.$('message-input').disabled, false, 'The main composer stays available.');
  const request = ui.requests.find(request => request.path.endsWith('/review/prepare'));
  assert.equal(request.projectId, 'project-one'); assert.equal(request.body.change, '');
  assert.equal(typeof request.body.requestId, 'string');
  assert.equal(ui.requests.filter(request => request.path.endsWith('/messages')).length, 0);
  assert.equal(ui.requests.filter(request => request.path.endsWith('/review/start')).length, 0);
  value = { ...value, preparation: { id: 'prepare-one', status: 'running' } };
  held.resolve(response(value, 202)); await flush();
  assert.match(appText(ui), /Preparing how to run your app/);
  value = { ...reviewFixture(), preparation: { id: 'prepare-one', status: 'ready' } };
  await ui.window.relayProjectReview.refresh(); await flush();
  assert.doesNotMatch(appText(ui), /Preparing how to run your app/);
  assert.match(appText(ui), /Web app/);
  assert.equal(ui.$('message-input').value, 'Keep my feedback');
});

test('project review launches a bound profile, opens point-and-tell and prepares map changes in the background', async () => {
  const ui = await flowBrowser({ commandsUI: true, previewUI: true }), value = reviewFixture();
  ui.setIntercept((request, next) => {
    if (request.path === '/api/commands/review') return response(value);
    if (request.path === '/api/commands/review/prepare') { value.preparation = { id: 'prepare-update', status: 'running' }; return response(value, 202); }
    if (request.path === '/api/commands/review/start') {
      assert.equal(request.projectId, 'project-one'); assert.deepEqual(request.body, { revision: 'review-one', profileId: 'dev' });
      value.run = { id: 'review-run', revision: 'review-one', profileId: 'dev', profileName: 'Development', status: 'ready', preview: value.plan.profiles[0].preview, steps: [{ ...value.plan.profiles[0].services[0], status: 'ready', session: { id: 'process-one', status: 'running', exitCode: null, output: '<script>not HTML</script>' } }] };
      return response(value.run, 202);
    }
    if (request.path === '/api/commands/review/stop') { assert.equal(request.body.runId, 'review-run'); value.run.status = 'stopped'; value.run.preview = null; value.run.steps[0].session.status = 'stopped'; return response(value.run); }
    return next();
  });
  await ui.window.relayProjectReview.refresh(); ui.window.relayCommands.open(); await flush();
  const cardButton = text => appButton(ui, text);
  assert.ok(cardButton('Start'));
  cardButton('Launch map').click(); await flush();
  assert.equal(ui.$('project-review-dialog').open, true); assert.match(ui.$('project-review-dialog').textContent, /npm run dev/);
  ui.$('project-review-dialog').querySelectorAll('button').find(button => button.textContent === 'Start review').click(); await flush();
  assert.match(appText(ui), /Ready/); assert.equal(cardButton('Start'), undefined); assert.ok(cardButton('Stop'));
  assert.equal(ui.$('run-app').querySelector('.flow-panel-state').textContent, 'Running'); assert.match(appText(ui), /:3000/);
  cardButton('Open preview').click(); await flush();
  assert.deepEqual(ui.previewOpens, [{ projectId: 'project-one', url: 'http://localhost:3000/' }]);
  await ui.pickInPreview({ projectId: 'project-one', text: 'Change this heading', image: null }); await flush();
  assert.match(ui.$('message-input').value, /Change this heading/);
  assert.match(ui.$('project-review-dialog').textContent, /<script>not HTML<\/script>/, 'Logs are plain text.');
  ui.$('project-review-request').value = 'Start a local database before the API';
  ui.$('project-review-dialog').querySelectorAll('button').find(button => button.textContent === 'Ask agent to update').click(); await flush();
  assert.equal(ui.$('project-review-dialog').open, false);
  assert.match(ui.$('message-input').value, /Change this heading/); assert.doesNotMatch(ui.$('message-input').value, /Requested change/);
  assert.equal(ui.requests.find(request => request.path.endsWith('/review/prepare')).body.change, 'Start a local database before the API');
  cardButton('Stop').click(); await flush(); assert.equal(cardButton('Stop'), undefined);
  assert.deepEqual(ui.previewCloses, [{ projectId: 'project-one', urls: ['http://localhost:3000/'] }], 'Stopping the review closes its preview window.');
});

test('project review opens each interface in its own preview window, and Stop review closes only the review’s own (#142)', async () => {
  const ui = await flowBrowser({ commandsUI: true, previewUI: true }), value = reviewFixture(), profile = value.plan.profiles[0], [web] = profile.services;
  const admin = { ...web, id: 'admin', name: 'Admin dashboard', command: 'npm run admin', ready: { url: 'http://localhost:4201/' } };
  const api = { ...web, id: 'api', name: 'API', command: 'npm run api', ready: { port: 8000 } };
  const docs = { ...web, id: 'docs', name: 'Docs', command: 'npm run docs', ready: { url: 'http://localhost:4300/' } };
  profile.services.push(admin, api, docs); profile.order.push('admin', 'api', 'docs');
  profile.previews = [{ service: 'web', url: 'http://localhost:3000/' }, { service: 'admin', url: 'http://localhost:4201/' }];
  const session = { id: 'process', status: 'running', exitCode: null, output: '' };
  // Another app already serves the docs port, so the review left that service blocked.
  value.run = { id: 'review-run', revision: 'review-one', profileId: 'dev', profileName: 'Development', status: 'blocked', previews: profile.previews, preview: profile.previews[0],
    conflicts: [{ service: 'docs', name: 'Docs', port: 4300, url: 'http://localhost:4300/', adoptable: false }],
    steps: [{ ...web, status: 'ready', session }, { ...admin, status: 'ready', session }, { ...api, status: 'ready', session }, { ...docs, status: 'blocked', session: null }] };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/commands/review') return response(value);
    if (request.path === '/api/commands/review/stop') { value.run = { ...value.run, status: 'stopped', previews: [], preview: null, steps: value.run.steps.map(step => ({ ...step, session: step.session && { ...step.session, status: 'stopped' } })) }; return response(value.run); }
    return next();
  });
  await ui.window.relayProjectReview.refresh(); ui.window.relayCommands.open(); await flush();
  const cardButton = text => appButton(ui, text);
  assert.match(cardButton('Open Admin dashboard').title, /preview window and point at what to change/);
  cardButton('Open Web app').click(); await flush();
  cardButton('Open Admin dashboard').click(); await flush();
  assert.deepEqual(ui.previewOpens, [{ projectId: 'project-one', url: 'http://localhost:3000/' }, { projectId: 'project-one', url: 'http://localhost:4201/' }], 'Each interface is opened by its own address, for a window of its own.');
  assert.deepEqual(ui.previewCloses, [], 'Opening one closes nothing.');
  await ui.pickInPreview({ projectId: 'project-one', text: 'In the preview of Admin dashboard (localhost:4201/users), the “Save” button (#save): ', image: null }); await flush();
  assert.match(ui.$('message-input').value, /^In the preview of Admin dashboard \(localhost:4201\/users\)/, 'A pick from either window goes into the message box.');
  cardButton('Stop').click(); await flush();
  assert.deepEqual(ui.previewCloses, [{ projectId: 'project-one', urls: ['http://localhost:3000/', 'http://localhost:4201/', 'http://127.0.0.1:8000/'] }], 'The review’s own services close; the port another app holds is left alone.');
});

test('project review ignores a stale workspace response and retains Stop with an invalid changed map', async () => {
  const ui = await flowBrowser({ commandsUI: true, moreProjects: true }), value = reviewFixture(), held = deferred(); let waiting = false;
  ui.setIntercept((request, next) => {
    if (request.path === '/api/commands/review' && request.projectId === 'project-one') { waiting = true; return held.promise.then(() => response(value)); }
    return next();
  });
  const refreshing = ui.window.relayProjectReview.refresh(); await flush(); assert.equal(waiting, true);
  await ui.switchProject('project-two'); held.resolve(); await refreshing; await flush();
  ui.window.relayCommands.open(); await flush(); assert.doesNotMatch(appText(ui), /Development/);
  value.error = 'The map is invalid'; value.plan = null;
  value.run = { id: 'existing', revision: 'old', profileId: 'dev', status: 'starting', steps: [] };
  ui.setIntercept((request, next) => request.path === '/api/commands/review' ? response(value) : next());
  await ui.window.relayProjectReview.refresh(); await flush();
  assert.match(appText(ui), /map is invalid/);
  assert.equal(appButton(ui, 'Stop').disabled, false);
});

test('limits stay out of the message box and stay in Plan usage', async () => {
  for (const file of ['index.html', 'insights.js', 'styles.css']) assert.doesNotMatch(fs.readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8'), /usage-chip/, `${file} has no usage chip.`);
  const ui = await flowBrowser({ usage: { codex: { provider: 'codex', available: true, windows: [{ id: 'primary', label: '5-hour', usedPercent: 20, resetsAt: null }] } } });
  await ui.window.relayUI.refreshAccounts({ force: true }); await flush();
  assert.match(ui.$('codex-usage').textContent, /80% left/);
});

test('message box controls move to another line instead of shrinking until they overlap', () => {
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.composer-controls \{[^}]*flex-wrap: wrap/);
  assert.match(css, /@container composer \(max-width: 560px\) \{ \.composer-toolbar \{ flex-wrap: nowrap;[^}]*\}/, 'Narrow, Send keeps its place at the right of the first line.');
  // Narrow, GitHub, Review after, Access and Permissions move into More with their names (composer-more.js).
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), script = fs.readFileSync(new URL('../public/composer-more.js', import.meta.url), 'utf8');
  assert.match(html, /id="attach-files"[\s\S]*id="composer-more"[^>]*popovertarget="composer-more-menu"[\s\S]*id="composer-more-menu"[^>]*popover="auto"/);
  assert.match(html, /<script src="\/composer-more\.js" defer><\/script>/);
  assert.match(script, /github-context-open[\s\S]*automatic-review-toggle[\s\S]*mode-control[\s\S]*approval-control/);
  assert.match(css, /\.composer-more-menu > \.picker > \.sr-only \{ position: static;/, 'A picker in More shows its name.');
});

test('prompt queue header and item controls remain visible and unclamped on long pause errors (#140)', () => {
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.transcript-footer\s*\{[^}]*min-width:\s*0[^}]*max-width:\s*calc\(100% - 24px\)/);
  assert.match(css, /\.prompt-queue\s*\{[^}]*min-width:\s*0[^}]*max-width:\s*100%/);
  assert.match(css, /\.prompt-queue-head\s*\{[^}]*min-width:\s*0/);
  assert.match(css, /(?:\.prompt-queue-head \.pill-button|#prompt-queue-toggle)[^{}]*\{[^}]*flex-shrink:\s*0/);
  assert.match(css, /\.prompt-queue-meta\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(css, /\.prompt-queue-actions\s*\{[^}]*flex-shrink:\s*0/);
});

test('a limit that has its own line keeps it, instead of adding a column that squeezes the row', () => {
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  // :has() takes the specificity of its argument, so source order alone can't let this rule win.
  assert.match(css, /\.agents-usage \.provider-status:has\(\.usage-meter \.usage-secondary\) \{ grid-template-areas:[^}]*"\. other other"/);
  assert.match(css, /\.agents-usage \.provider-status:has\(\.usage-meter:not\(\[hidden\]\)\) \{ grid-template-areas: "icon name value" "\. bar bar" "\. caption caption"; \}/, 'The rule it has to outrank.');
});

test('a sent message says how its agent was chosen, so slow or wrong ratings can be spotted', async () => {
  const ui = await flowBrowser(), chat = ui.canonical.get('project-one'), base = { mode: 'smart', reason: 'A focused change', tier: 'standard', model: 'gpt-6.1-sol', effort: 'medium' };
  const message = (id, routing) => ({ id, role: 'user', text: id, provider: 'codex', runId: id, routing: { ...base, ...routing }, createdAt: new Date().toISOString() });
  chat.status = 'complete'; chat.messages.push(message('rated', { ratedBy: 'agent', ratedMs: 3140 }), message('continued', { ratedBy: 'local' }), message('estimated', { ratedBy: 'fallback' }), message('older', {}));
  await ui.window.relayUI.refresh(); await flush();
  const titles = ui.$('messages').querySelectorAll('.message-routing').map(note => note.title);
  assert.match(titles[0], /^Smart: A focused change · Rated by an agent in 3\.1 s$/);
  assert.match(titles[1], /Continued from the last rating, with no agent call$/);
  assert.match(titles[2], /Estimated locally because no agent could rate it in time$/);
  assert.equal(titles[3], 'Smart: A focused change', 'Older messages have nothing to add.');
});

test('switching workspace in the Plan shows that workspace, not the side panel last used in Normal as a sheet', async () => {
  // The side panel a docked Normal view reopens for each workspace. The Plan shows an open panel as a sheet,
  // so reopening it there covered the canvas with Your changes, Workspace context or Your timeline.
  for (const panel of ['git', 'brief', 'timeline']) {
    const ui = await flowBrowser({ moreProjects: true, wide: true, boardUI: true, stored: { 'throughline:side-panel': panel } });
    assert.equal(ui.$(`${panel}-panel`).hidden, false, `Normal reopens ${panel}, the side panel last chosen.`);
    ui.$('open-plan').click(); await flush(); await flush();
    assert.equal(ui.window.relayFlow.view(), 'plan'); assert.equal(ui.$(`${panel}-panel`).hidden, true);
    await ui.switchProject('project-two'); await flush();
    assert.equal(ui.state().projectId, 'project-two');
    assert.equal(ui.$('flow-detail').open, false, `Switching workspace in the Plan opens no sheet (${panel}).`);
    assert.equal(ui.$(`${panel}-panel`).hidden, true);
    // Exit Plan gets back the panel that was open when Plan began.
    ui.$('open-plan').click(); await flush(); await flush();
    assert.equal(ui.window.relayFlow.view(), 'normal');
    assert.equal(ui.$(`${panel}-panel`).hidden, false, `Normal brings ${panel} back.`);
  }
});

test('Activity’s details explain why Codeshi chose the agent, without an internal run history list (#107, #194)', async () => {
  const ui = await flowBrowser({ wide: true });
  const chat = ui.canonical.get('project-one');
  ui.window.relayAgents.open(); await flush();
  assert.equal(ui.$('agents-activity').hidden, true);
  assert.equal(ui.$('agents-activity').querySelector('.flow-why'), null, 'Nothing has happened yet.');
  const at = minutes => new Date(Date.UTC(2026, 10, 11, 9, minutes)).toISOString();
  Object.assign(chat, { runs: [
    { id: 'r0', provider: 'claude', model: 'claude-haiku', relation: 'assessment', startedAt: at(0), endedAt: at(0), status: 'complete' },
    { id: 'r1', provider: 'codex', model: 'gpt-5', effort: 'high', routing: { mode: 'smart', tier: 'deep', reason: 'A cross-folder refactor.' }, startedAt: at(1), endedAt: at(5), status: 'complete', check: { status: 'failed' } },
    { id: 'r2', provider: 'codex', model: 'gpt-5', effort: 'xhigh', relation: 'retry', retryOf: 'r1', startedAt: at(6), endedAt: at(9), status: 'complete', check: { status: 'passed' } },
    { id: 'r3', provider: 'claude', relation: 'continuation', previousProvider: 'codex', routing: { mode: 'smart', tier: 'standard', reason: 'Codex weekly limit at 91%.' }, startedAt: at(10), endedAt: at(12), status: 'interrupted' },
    { id: 'r4', provider: 'gemini', fallback: { from: 'claude', reason: 'claude quota is near (92% of the 5-hour limit)' }, routing: { mode: 'smart', tier: 'light' }, startedAt: at(13), endedAt: at(14), status: 'complete', errorCategory: 'quota' },
    { id: 'r5', provider: 'gemini', startedAt: at(15), endedAt: null, status: 'running' },
  ] });
  await ui.window.relayUI.refresh(); await flush();
  chat.lastRun = chat.runs[4]; await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('agents-activity').querySelector('.flow-why').dataset.kind, 'handoff', 'The latest decision shows.');
  assert.match(ui.$('agents-activity').querySelector('.flow-why').textContent, /Took over from Claude.*claude quota is near/);
  assert.equal(ui.$('agents-activity').querySelector('[data-key="earlier-runs"]'), null, 'Run history toggle is omitted.');
  assert.equal(ui.$('agents-activity').querySelector('.flow-happened'), null, 'Past runs accordion is omitted.');
  assert.equal(ui.$('agents-activity').querySelectorAll('.flow-happened-item').length, 0);
  assert.equal(ui.$('agents-activity').querySelectorAll('button').some(button => button.textContent.includes('Run history')), false);
  assert.equal(ui.$('agents-activity').querySelectorAll('button').some(button => button.textContent === 'Timeline'), false, 'Timeline is offered in the sidebar.');

  // When an active run has routing, it leads with why that active run was chosen
  chat.status = 'running';
  chat.activeRun = { id: 'r5', provider: 'gemini', routing: { mode: 'smart', tier: 'deep', reason: 'Deep query.' }, startedAt: at(15), endedAt: null, status: 'running' };
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('agents-activity').querySelector('.flow-why').dataset.kind, 'route');
  assert.match(ui.$('agents-activity').querySelector('.flow-why').textContent, /Chosen for a complex task.*Deep query\./);
  assert.equal(ui.$('agents-activity').querySelector('[data-key="earlier-runs"]'), null);

  // Manual run has no .flow-why
  chat.status = 'running';
  chat.activeRun = { id: 'r6', provider: 'gemini', startedAt: at(16), endedAt: null, status: 'running' };
  chat.runs = [{ id: 'r6', provider: 'gemini', startedAt: at(16), endedAt: null, status: 'running' }];
  delete chat.lastRun;
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('agents-activity').querySelector('.flow-why'), null, 'Manual run without routing has no reason banner.');
  assert.equal(ui.$('agents-activity').querySelectorAll('button').length, 0);
});

test('Normal repairs legacy Flow task authority saved without routing', async () => {
  const ui = await flowBrowser(), chat = ui.canonical.get('project-one'), changes = [];
  chat.execution = { defaults: { mode: 'normal', revision: 4 }, active: { taskId: 'previous-task', mode: 'flow', revision: 2 } };
  chat.routing = null;
  ui.setIntercept((request, next) => {
    if (request.path.endsWith('/routing') && request.body.mode === null) {
      changes.push(request.body);
      chat.routing = null;
      chat.execution = { defaults: { mode: 'normal', revision: 5 }, active: { taskId: 'previous-task', mode: 'normal', revision: 3 } };
      return response(clone(chat));
    }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  assert.deepEqual(changes, [{ mode: null, executionRevision: 4 }], 'Normal explicitly releases previous task authority saved without routing.');
});

test('Smart results are off by default and open in a dialog from Settings › Experimental when enabled (#139, #190)', async () => {
  const at = minute => new Date(Date.UTC(2026, 10, 5) + minute * 60000).toISOString();
  const task = (n, group, seconds) => ({ id: `task-${n}`, startedAt: at(n), endedAt: at(n + 1), status: 'complete', verification: 'passed', routing: group === 'manual' ? null : { mode: group, policy: 1 }, taskClass: { kind: 'change', size: 'standard' }, contextPolicy: 'task',
    models: [{ provider: 'codex', model: 'gpt-5', effort: 'low', role: 'builder' }], billing: ['subscription'], apiEstimateUSD: { total: null, runs: 0, billedRuns: 0 }, workingMs: seconds * 1000,
    usage: { runs: 1, reportedBy: { input: 1, output: 1 }, input: 1000, output: 100, cacheWrite: null, partialRuns: 0, runsWithTokens: 1 }, runs: 1, retries: 0, interventions: 0, firstAttemptSuccess: true });
  const now = Date.parse(at(200));
  const few = smartResults([task(1, 'smart', 60)], { now, days: null });
  const enough = smartResults([...Array.from({ length: 12 }, (_, index) => task(index, 'manual', 300)), ...Array.from({ length: 12 }, (_, index) => task(50 + index, 'smart', 200))], { now, days: null });
  let report = few;
  let experimental = { remote: true, plan: true, review: true, smartResults: false, tasks: true };
  const asked = [];
  const ui = await flowBrowser({ desktop: true, desktopControls: true, experimentalUI: true, workbench: true });
  ui.setIntercept((request, next) => {
    if (request.path === '/api/preferences' && request.method === 'GET') return response({ experimental });
    if (request.path === '/api/preferences' && request.method === 'POST') { experimental = { ...experimental, ...request.body.experimental }; return response({ experimental }); }
    if (request.path === '/api/results') { asked.push({ ...request.params }); return response(report); }
    return next();
  });
  await ui.window.relayExperimental.reload(); await flush();

  // Off by default: nothing fetched automatically, and View Smart results is hidden in Settings.
  assert.equal(ui.window.relayExperimental.enabled('smartResults'), false);
  assert.equal(asked.length, 0, 'Nothing is fetched while Smart results is off.');

  await ui.window.relaySettings.open('experimental'); await flush();
  assert.equal(ui.$('settings-experimental-smartResults').checked, false);
  assert.equal(ui.$('settings-smart-results-row').hidden, true);
  assert.equal(ui.window.relaySmartResults.open(), false);
  assert.match(ui.$('notice-text').textContent, /Settings › Experimental/);

  // Enable Smart results: the Settings row shows and opens the Smart results dialog.
  await ui.window.relayExperimental.set('smartResults', true); await flush();
  assert.equal(ui.$('settings-experimental-smartResults').checked, true);
  assert.equal(ui.$('settings-smart-results-row').hidden, false);
  assert.equal(ui.$('settings-open-smart-results').disabled, false);

  ui.$('settings-open-smart-results').click(); await flush();
  assert.equal(ui.$('results-dialog').open, true);
  const body = () => ui.$('results-dialog-body').textContent.replace(/\s+/g, ' ');
  assert.match(body(), /Not enough comparable data yet/, 'No percentage for a new user.');
  assert.equal(asked.at(-1).prompts, undefined, 'The report never asks for requests.');

  report = enough; await ui.window.relaySmartResults.refresh(); await flush();
  assert.match(body(), /About 33% less working time per verified task than your manual tasks \(90% range: 33% less\)/);
  assert.match(body(), /Working time: 3m 20s per verified task, against 5m 0s by hand · 33% less/);
  assert.match(body(), /By hand 1h 0m − Smart 40m 0s = 20m 0s, 33\.3% of the manual total/, 'The arithmetic can be checked by hand.');
  assert.match(body(), /never counted here/, 'Plan allowance stays out.');

  ui.$('results-dialog-body').querySelectorAll('button').find(button => /^Show the 24 tasks$/.test(button.textContent)).click(); await flush();
  ui.$('results-dialog-body').querySelectorAll('button').find(button => button.textContent === 'Leave out').click(); await flush();
  assert.equal(asked.at(-1).exclude, enough.tasks[0].id, 'A task left out is sent with the next request, so the server recomputes without it.');
});

test('Smart results ask for the selected workspace, and a failure is said with a way to try again instead of reading forever', async () => {
  const at = minute => new Date(Date.UTC(2026, 10, 5) + minute * 60000).toISOString();
  const report = smartResults([{ id: 'task-1', startedAt: at(1), endedAt: at(2), status: 'complete', verification: 'passed', routing: { mode: 'smart', policy: 1 }, taskClass: { kind: 'change', size: 'standard' }, contextPolicy: 'task',
    models: [{ provider: 'codex', model: 'gpt-5', effort: 'low', role: 'builder' }], billing: ['subscription'], apiEstimateUSD: { total: null, runs: 0, billedRuns: 0 }, workingMs: 60000,
    usage: { runs: 1, reportedBy: { input: 1, output: 1 }, input: 1000, output: 100, cacheWrite: null, partialRuns: 0, runsWithTokens: 1 }, runs: 1, retries: 0, interventions: 0, firstAttemptSuccess: true }], { now: Date.parse(at(200)), days: null });
  let down = false, experimental = { remote: true, plan: true, review: true, smartResults: true, tasks: true };
  const asked = [];
  const ui = await flowBrowser({ desktop: true, desktopControls: true, experimentalUI: true });
  ui.setIntercept((request, next) => {
    if (request.path === '/api/preferences' && request.method === 'GET') return response({ experimental });
    // Like the server with more than one workspace: no projectId, no answer.
    if (request.path === '/api/results') { asked.push({ ...request.params }); return down ? response({ error: 'The task ledger could not be read.' }, 500) : request.params.projectId ? response(report) : response({ error: 'Select a project workspace first.' }, 400); }
    return next();
  });
  await ui.window.relayExperimental.reload(); await flush();
  const body = () => ui.$('results-dialog-body').textContent.replace(/\s+/g, ' ');
  assert.equal(ui.window.relaySmartResults.open(), true); await flush();
  assert.equal(asked.at(-1).projectId, 'project-one', 'The selected workspace is named, so the server never has to guess.');
  assert.match(body(), /1 task/);
  assert.doesNotMatch(body(), /Reading your saved tasks/);

  // A fresh window whose first read fails says so, and Try again reads again.
  down = true;
  const fresh = await flowBrowser({ desktop: true, desktopControls: true, experimentalUI: true });
  fresh.setIntercept((request, next) => {
    if (request.path === '/api/preferences' && request.method === 'GET') return response({ experimental });
    if (request.path === '/api/results') { asked.push({ ...request.params }); return down ? response({ error: 'The task ledger could not be read.' }, 500) : response(report); }
    return next();
  });
  await fresh.window.relayExperimental.reload(); await flush();
  const freshBody = () => fresh.$('results-dialog-body').textContent.replace(/\s+/g, ' ');
  assert.equal(fresh.window.relaySmartResults.open(), true); await flush();
  assert.match(freshBody(), /Smart results couldn’t be read: The task ledger could not be read\./);
  const before = asked.length;
  await flush(); await flush();
  assert.equal(asked.length, before, 'A failure is not asked again in a loop.');
  down = false;
  fresh.$('results-dialog-body').querySelectorAll('button').find(button => button.textContent === 'Try again').click(); await flush(); await flush();
  assert.match(freshBody(), /1 task/);
});

test('Plan details use a dismissible sheet and restore the workbench when leaving', async () => {
  const ui = await flowBrowser({ boardUI: true });
  Object.assign(ui.canonical.get('project-one'), { runs: [{ id: 'run-1', provider: 'codex', startedAt: '2026-11-06T09:00:00.000Z', status: 'complete' }], checkpoints: { 'run-1': { files: 2 } } });
  await ui.window.relayUI.refresh();
  ui.window.relayFlow.plan(); await flush();
  // In Plan view, Agents opens in #flow-detail rather than a docked side panel.
  const openAgents = ui.$('message-input');
  openAgents.focus(); ui.window.relayAgents.open(); await flush();
  assert.equal(ui.$('flow-detail').open, true);
  assert.equal(ui.$('agents-panel').parentNode.id, 'flow-detail-body', 'Agents no longer opens the docked sidebar.');
  assert.equal(ui.$('flow-detail-title').textContent, 'Your agents');
  assert.equal(ui.document.activeElement, ui.$('flow-detail-close'));
  ui.$('flow-detail-close').click(); await flush();
  assert.equal(ui.$('flow-detail').open, false); assert.equal(ui.$('agents-panel').hidden, true);
  assert.equal(ui.$('agents-panel').parentNode.id, 'app-shell'); assert.equal(ui.document.activeElement, openAgents);

  const openTimeline = ui.$('open-plan');
  openTimeline.focus(); ui.window.relayTimeline.open(); await flush();
  assert.equal(ui.$('flow-detail-title').textContent, 'Your timeline');
  assert.equal(ui.$('timeline-panel').parentNode.id, 'flow-detail-body');
  assert(ui.requests.some(request => request.path === '/api/checkpoints'));
  ui.$('flow-detail').dispatchEvent(new UIEvent('cancel')); await flush();
  assert.equal(ui.$('flow-detail').open, false); assert.equal(ui.$('timeline-panel').hidden, true);
  assert.ok(ui.document.activeElement === openTimeline, 'Closing returns focus to the triggering element.');

  ui.window.relayAgents.open(); await flush();
  ui.window.relayTimeline.open(); await flush();
  assert.equal(ui.$('agents-panel').hidden, true); assert.equal(ui.$('agents-panel').parentNode.id, 'app-shell');
  assert.equal(ui.$('timeline-panel').parentNode.id, 'flow-detail-body');
  const bounds = ui.$('flow-detail').getBoundingClientRect();
  ui.$('flow-detail').dispatchEvent(new UIEvent('click', { clientX: bounds.left - 1, clientY: bounds.top - 1 })); await flush();
  assert.equal(ui.$('flow-detail').open, false, 'Clicking the backdrop dismisses details.');
  ui.window.relayTimeline.open(); await flush();
  ui.window.relayFlow.leave(); await flush();
  assert.equal(ui.$('flow-detail').open, false); assert.equal(ui.$('timeline-panel').hidden, true, 'A Plan sheet detail never leaks into the normal layout.');
  ui.window.relayAgents.open(); await flush();
  assert.equal(ui.$('flow-detail').open, false); assert.equal(ui.$('agents-panel').hidden, false);
  assert.equal(ui.$('agents-panel').parentNode.id, 'app-shell', 'Normal mode still opens the normal panel.');
});

test('a Plan sheet opened right after another stays open when the first one\'s close event arrives late', async () => {
  const ui = await flowBrowser({ boardUI: true });
  ui.window.relayFlow.plan(); await flush();
  ui.window.relayAgents.open(); await flush();
  assert.equal(ui.$('flow-detail').open, true);
  // Browsers fire this after a task, so it can arrive once the next sheet is already showing.
  ui.$('flow-detail').dispatchEvent(new UIEvent('close')); await flush();
  assert.equal(ui.$('flow-detail').open, true, 'The sheet showing now stays open.');
  assert.equal(ui.$('agents-panel').parentNode.id, 'flow-detail-body');
  ui.$('flow-detail').close(); await flush();
  assert.equal(ui.$('flow-detail').open, false, 'Closing the dialog itself still ends the sheet.');
  assert.equal(ui.$('agents-panel').parentNode.id, 'app-shell');
});

test('the Plan header spans the window, with the brand beside the window controls and the Plan button at the far right, and says nothing about a preview', async () => {
  // The page keeps the order the header's grid places: the seal and the word, then search, then the Plan button last.
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), start = html.indexOf('<header id="conversation-header"'), header = html.slice(start, html.indexOf('</header>', start));
  const at = marker => header.indexOf(marker);
  assert(at('id="flow-brand"') >= 0 && at('id="flow-brand"') < at('class="command-bar"') && at('class="command-bar"') < at('id="open-plan"'), 'Brand, then search, then the Plan button.');
  const actions = header.slice(at('class="header-actions"'), at('id="header-menu"'));
  assert(!actions.includes('id="view-switch"') && !actions.includes('id="view-normal"') && !actions.includes('id="toggle-flow"'), 'Only the Plan button sits at the right.');
  assert.equal(actions.lastIndexOf('<button'), actions.indexOf('<button id="open-plan"'), 'The Plan button is the last control, at the far right.');
  assert.doesNotMatch(header, /preview/i);
  // In Plan the header moves from the chat column to the top of the shell, and leaving puts it back where it was.
  const ui = await flowBrowser({ boardUI: true, desktop: true, desktopControls: true }), node = ui.$('conversation-header'), home = node.parentNode, index = home.children.indexOf(node);
  ui.window.relayFlow.plan(); await flush();
  assert.equal(node.parentNode.id, 'app-shell', 'The header leaves the chat column and spans the window.');
  assert.equal(ui.$('flow-brand').hidden, false);
  assert.doesNotMatch(ui.$('flow-brand').textContent, /preview|feedback/i, 'flow-brand has no preview or feedback wording.');
  ui.window.relayFlow.leave(); await flush();
  assert.equal(node.parentNode, home); assert.equal(home.children.indexOf(node), index, 'The header goes back where it was.');
  assert.equal(ui.$('flow-brand').hidden, true);
});

// Older Antigravity runtimes still use the folder-task fallback (#116).
test('Gemini without additional-folder support asks which folder, then runs the message as a task there', async () => {
  const ui = await browser({ providers: { gemini: { available: true } }, agentsUI: true }), chat = ui.canonical.get('project-one'), posted = [];
  let account = { installed: true, available: true, authenticated: true, authMode: 'google-oauth', source: 'antigravity-acp', capabilities: { additionalDirectories: false }, billingSource: 'subscription', usage: 'unknown' };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/providers/gemini/account') return response(account);
    if (request.path === '/api/tasks') { posted.push(request.body); const task = { id: 'dddddddd-0000-4000-8000-000000000004', title: request.body.text, folderName: 'Backend', folderId: request.body.folderId, status: 'running', mode: 'direct', approvals: 0, conversationId: 'lane-backend', hasWorktree: false }; chat.parallelTasks = [task]; return response(task, 202); }
    if (request.path === '/api/conversation' && request.params.task) return response({ ...chat, id: 'lane-backend', task: chat.parallelTasks[0], messages: [], cursor: 0 });
    if (request.method === 'POST' && /\/messages$/.test(request.path) && request.body.provider === 'gemini') return response({ error: 'This Antigravity connection works in one project folder at a time.', details: { folderChoice: true } }, 400);
    return next();
  });
  await ui.window.relayUI.refreshAccounts({ force: true }); await flush();
  ui.$('select-gemini').click(); await flush();
  assert.equal(ui.state().provider, 'gemini');
  ui.$('message-input').value = 'Tidy the API docs'; ui.fire('message-input', 'input');
  ui.fire('composer', 'submit'); await flush();
  assert.equal(ui.$('folder-ask').hidden, false, 'The page asks before sending anything.');
  assert.match(ui.$('folder-ask-text').textContent, /^Gemini works in one folder at a time on this connection/);
  const choices = () => ui.$('folder-ask-choices').querySelectorAll('button');
  assert.deepEqual(choices().map(button => button.textContent), ['Frontend', 'Backend', 'Cancel']);
  assert.equal(ui.requests.some(request => request.method === 'POST' && /\/(messages|tasks)$/.test(request.path)), false, 'Nothing is sent until a folder is chosen.');
  assert.equal(ui.$('message-input').value, 'Tidy the API docs', 'The draft waits for the choice.');
  choices().find(button => button.textContent === 'Cancel').click(); await flush();
  assert.equal(ui.$('folder-ask').hidden, true); assert.equal(ui.$('message-input').value, 'Tidy the API docs', 'Cancel keeps the draft.');
  ui.fire('composer', 'submit'); await flush();
  ui.$('message-input').value = 'Tidy the API docs and the README'; ui.fire('message-input', 'input'); await flush();
  assert.equal(ui.$('folder-ask').hidden, true, 'Editing the message withdraws the choice.');
  ui.fire('composer', 'submit'); await flush();
  choices().find(button => button.textContent === 'Backend').click(); await flush();
  assert.equal(posted.length, 1);
  assert.equal(posted[0].folderId, 'backend'); assert.equal(posted[0].provider, 'gemini'); assert.equal(posted[0].text, 'Tidy the API docs and the README'); assert.equal(posted[0].mode, ui.state().mode);
  assert.equal(ui.$('folder-ask').hidden, true); assert.equal(ui.$('message-input').value, '', 'The message went with the task.');
  assert.equal(ui.requests.some(request => request.method === 'POST' && /\/messages$/.test(request.path)), false, 'The workspace chat received nothing.');
  assert.equal(ui.state().taskId, 'dddddddd-0000-4000-8000-000000000004', 'The conversation moves to the task.');
  await ui.window.relayUI.setTask(null); await flush();
  // The page could not tell in advance: the server's answer offers the folders instead of a retry that would fail again.
  account = { installed: true, available: true, authenticated: true, billingSource: 'subscription', usage: 'unknown' };
  await ui.window.relayUI.refreshAccounts({ force: true }); await flush();
  ui.$('message-input').value = 'Rename the module'; ui.fire('message-input', 'input');
  ui.fire('composer', 'submit'); await flush();
  assert.equal(ui.requests.filter(request => request.method === 'POST' && /\/messages$/.test(request.path)).length, 1, 'With no way to tell, the message is sent.');
  assert.equal(ui.$('folder-ask').hidden, false, 'The server’s answer brings the same choice.'); assert.equal(ui.$('notice').hidden, true);
  assert.equal(ui.$('message-input').value, 'Rename the module');
  // Codex takes the whole workspace, so it needs no choice.
  choices().find(button => button.textContent === 'Cancel').click(); await flush();
  ui.$('select-codex').click(); await flush();
  ui.fire('composer', 'submit'); await flush();
  assert.equal(ui.$('folder-ask').hidden, true);
  assert.equal(ui.requests.filter(request => request.method === 'POST' && /\/messages$/.test(request.path) && request.body.provider === 'codex').length, 1);
});

test('Antigravity with additional-folder support sends in the workspace chat and remains eligible for Auto routing', async () => {
  const ui = await browser({ providers: { gemini: { available: true } }, agentsUI: true, flowUI: true, layoutUI: true }), chat = ui.canonical.get('project-one');
  const account = { installed: true, available: true, authenticated: true, authMode: 'google-oauth', source: 'antigravity-acp', capabilities: { additionalDirectories: true, readOnly: 'unavailable' }, billingSource: 'subscription', usage: 'unknown' };
  ui.setIntercept((request, next) => request.path === '/api/providers/gemini/account' ? response(account) : next());
  await ui.window.relayUI.refreshAccounts({ force: true }); await flush();
  ui.$('select-gemini').click(); await flush();
  ui.$('message-input').value = 'Update the shared API in both folders'; ui.fire('message-input', 'input');
  ui.fire('composer', 'submit'); await flush();
  assert.equal(ui.$('folder-ask').hidden, true);
  assert.equal(ui.requests.filter(request => request.method === 'POST' && /\/messages$/.test(request.path) && request.body.provider === 'gemini').length, 1);
  assert.equal(ui.requests.some(request => request.path === '/api/tasks'), false);
  assert.equal(ui.state().taskId, null, 'The conversation stays in the workspace chat.');
  let candidates;
  ui.window.relayRouting = { route(input) { candidates = input.candidates; return { error: 'Inspect candidates only' }; } };
  chat.routing = { mode: 'balanced' };
  await ui.window.relayUI.refresh();
  ui.$('message-input').value = 'Update both folders'; ui.window.relayUI.routeFor('Update both folders');
  assert.equal(candidates.find(row => row.provider === 'gemini').eligible, true);
  account.capabilities.additionalDirectories = false;
  await ui.window.relayUI.refreshAccounts({ force: true }); await flush();
  ui.window.relayUI.routeFor('Update both folders');
  assert.equal(candidates.find(row => row.provider === 'gemini').eligible, false, 'A runtime without support stays out of multi-folder routing.');
  account.capabilities.additionalDirectories = true;
  await ui.window.relayUI.refreshAccounts({ force: true }); await flush();
  ui.state().mode = 'read'; ui.window.relayUI.routeFor('Update both folders');
  assert.equal(candidates.find(row => row.provider === 'gemini').eligible, false, 'Antigravity still has no verified read-only connection.');
  account.source = 'gemini-cli'; account.authMode = 'native-cli'; account.capabilities = { readOnly: 'restricted-tools' };
  await ui.window.relayUI.refreshAccounts({ force: true }); await flush();
  ui.window.relayUI.routeFor('Update both folders');
  assert.equal(candidates.find(row => row.provider === 'gemini').eligible, true, 'Gemini CLI can use multiple folders in read-only mode.');
  const project = ui.state().projects.find(project => project.id === 'project-one');
  const original = project.folders;
  project.folders = Array.from({ length: 7 }, (_, i) => ({ id: 'folder-' + i, name: 'folder-' + i, path: '/folder-' + i, available: true }));
  ui.window.relayUI.routeFor('Update both folders');
  assert.equal(candidates.find(row => row.provider === 'gemini').eligible, false, 'The CLI connection keeps its six-folder limit.');
  project.folders = original;
});

test('chat shows deferred automatic tests without treating them as verified', async () => {
  const ui = await flowBrowser({ workbench: true }), chat = ui.canonical.get('project-one');
  chat.routing = { mode: 'balanced', check: true };
  await ui.window.relayUI.refresh(); await flush();
  ui.state().status.verificationCadence = 'review-first';
  ui.window.dispatchEvent(new UIEvent('relay-state')); await flush();
  chat.messages.push({ id: 'deferred-check', role: 'activity', provider: 'codex', text: 'Tests deferred: npm test\nNo Codeshi-managed test result is available.', status: 'complete' });
  await ui.window.relayUI.refresh(); await flush();
  assert.match(ui.$('messages').textContent, /Automatic tests deferred/);
  assert.doesNotMatch(ui.$('messages').textContent, /Tests passed/);
});


test('Review first lives in Settings › Testing (#194)', async () => {
  const ui = await flowBrowser({ workbench: true });
  assert.equal(ui.$('flow-testing-toggle'), null);
  await ui.window.relaySettings.open('general'); await flush();
  const cadence = ui.$('settings-testing-cadence');
  cadence.value = 'review-first'; ui.fire('settings-testing-cadence', 'change'); await flush(); await flush();
  assert.deepEqual(ui.requests.filter(request => request.path === '/api/preferences' && request.method === 'POST').map(request => request.body), [{ verificationCadence: 'review-first' }]);
  assert.equal(cadence.value, 'review-first');
  assert.equal(ui.requests.some(request => request.method === 'POST' && /\/(messages|continue)$/.test(request.path)), false);
});

test('Flow Lounge (#14): toggles ambient break mode in Normal view and auto-recedes on attention or completion', async () => {
  const ui = await flowBrowser({ desktop: true, boardUI: true });
  assert.equal(ui.$('toggle-flow-lounge').hidden, false);
  assert.equal(ui.$('toggle-flow-lounge').getAttribute('aria-pressed'), 'false');
  assert.equal(ui.$('flow-lounge-left').hidden, true);

  // Click Lounge to activate in Normal view
  ui.$('toggle-flow-lounge').click(); await flush();
  assert.equal(ui.window.relayFlowLounge.isActive(), true);
  assert.equal(ui.$('app-shell').classList.contains('flow-lounge'), true);
  assert.equal(ui.$('toggle-flow-lounge').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.$('flow-lounge-left').hidden, false);
  assert.equal(ui.$('flow-lounge-left').classList.contains('flow-slide-in-left'), true);

  // The stage opens on a grid of the things to play, each with a title, a description and a line of facts.
  const tile = id => ui.$('flow-lounge-tile-' + id);
  const ids = ['breakout', 'snake', 'trivia', 'typing', 'codle', '2048', 'mines', 'sudoku', 'pairs', 'fifteen'];
  assert.deepEqual([...ui.window.relayFlowLounge.activities().map(a => a.id)], ids);
  assert.equal(ui.$('flow-lounge-home').hidden, false); assert.equal(ui.$('flow-lounge-view').hidden, true);
  assert.equal(ui.window.relayFlowLounge.current(), null);
  for (const id of ids) {
    assert.ok(tile(id), `${id} has a tile`);
    assert.ok(tile(id).querySelectorAll('.flow-lounge-tile-desc')[0].textContent.length > 20, `${id} has a description`);
  }
  assert.match(tile('breakout').textContent, /Breakout/); assert.match(tile('snake').textContent, /Snake/);
  assert.match(tile('trivia').textContent, /trivia/); assert.match(tile('typing').textContent, /Typing test/);
  // The quote and the weather aren't in the grid: they have a one-row bar of their own above the grid.
  assert.equal(tile('quotes'), null); assert.equal(tile('weather'), null);
  const ambient = ui.$('flow-lounge-ambient');
  assert.equal(ambient.parentNode, ui.$('flow-lounge-home'));
  assert.equal(ui.$('flow-lounge-home').children[ui.$('flow-lounge-home').children.indexOf(ambient) + 1].className, 'flow-lounge-grid', 'The bar sits right above the grid, so an open activity does not carry it.');
  assert.equal(ui.$('flow-card-lounge-quote').parentNode, ambient); assert.equal(ui.$('flow-weather').parentNode, ambient, 'Weather sits beside the quote in the Lounge ambient bar.');
  assert.match(ui.$('flow-card-lounge-quote').textContent, /“.+”/);

  // Choosing a tile fills the stage with that one activity; All activities goes back to the grid.
  const panelIds = { breakout: 'arcade', snake: 'zen', trivia: 'trivia', typing: 'typing', codle: 'codle', 2048: '2048', mines: 'mines', sudoku: 'sudoku', pairs: 'pairs', fifteen: 'fifteen' };
  const shown = () => ids.filter(id => !ui.$('flow-card-lounge-' + panelIds[id]).hidden);
  assert.deepEqual(shown(), [], 'Nothing is open until a tile is chosen.');
  tile('trivia').click();
  assert.deepEqual(shown(), ['trivia']); assert.equal(ui.$('flow-lounge-home').hidden, true); assert.equal(ui.$('flow-lounge-view').hidden, false);
  assert.equal(ui.$('flow-lounge-view-title').textContent, 'Code trivia');
  ui.$('flow-lounge-back').click();
  assert.equal(ui.$('flow-lounge-home').hidden, false); assert.equal(ui.$('flow-lounge-view').hidden, true);
  assert.equal(ui.document.activeElement, tile('trivia'), 'Going back returns focus to the tile that was opened.');
  tile('snake').click();
  assert.deepEqual(shown(), ['snake']);
  const breakoutCard = ui.$('flow-card-lounge-arcade'), snakeCard = ui.$('flow-card-lounge-zen');

  // Keys reach only the game whose card holds focus.
  const [breakoutBoard] = breakoutCard.querySelectorAll('canvas'), [snakeBoard] = snakeCard.querySelectorAll('canvas');
  const status = card => card.querySelectorAll('.flow-lounge-status-line')[0].textContent;
  const startButton = card => card.querySelectorAll('button').find(b => /Start Game|Pause|Resume|Play Again/.test(b.textContent));
  const press = (target, key) => { const event = new UIEvent('keydown', { key, target }); ui.window.dispatchEvent(event); return event; };
  assert.equal(press(ui.$('message-input'), 'ArrowUp').defaultPrevented, false, 'Keys outside a game card are left alone.');
  assert.equal(press(ui.$('message-input'), ' ').defaultPrevented, false);
  assert.match(status(snakeCard), /^Ready/); assert.match(status(breakoutCard), /^Ready/);

  assert.equal(press(snakeBoard, 'ArrowUp').defaultPrevented, true);
  assert.match(status(snakeCard), /^Playing/, 'An arrow key on the Snake board starts Snake.');
  assert.match(status(breakoutCard), /^Ready/, 'Breakout ignores keys meant for Snake.');

  // Focus leaving a running game pauses it.
  snakeCard.dispatchEvent(new UIEvent('focusout', { relatedTarget: ui.$('message-input') }));
  assert.match(status(snakeCard), /^Paused/); assert.equal(startButton(snakeCard).textContent, 'Resume');
  press(snakeBoard, ' ');
  assert.match(status(snakeCard), /^Playing/, 'Space resumes the focused game.');

  // Going back to the grid pauses the game left behind; Space starts only the focused game.
  ui.$('flow-lounge-back').click();
  assert.match(status(snakeCard), /^Paused/);
  tile('breakout').click();
  assert.deepEqual(shown(), ['breakout']); assert.match(status(snakeCard), /^Paused/);
  assert.equal(ui.document.activeElement, breakoutBoard, 'Opening a game hands the keys to its board.');
  press(breakoutBoard, ' ');
  assert.match(status(breakoutCard), /^Playing/); assert.match(status(snakeCard), /^Paused/);
  assert.equal(press(startButton(breakoutCard), ' ').defaultPrevented, false, 'A focused button keeps Space for its own click.');
  press(breakoutBoard, ' ');
  assert.match(status(breakoutCard), /^Paused/);

  // The Start button starts its own game and hands the keys to the board.
  ui.window.relayFlowLounge.open('snake');
  startButton(snakeCard).click();
  assert.match(status(snakeCard), /^Playing/); assert.equal(ui.document.activeElement, snakeBoard);
  assert.equal(snakeCard.classList.contains('flow-lounge-game'), true); assert.equal(snakeBoard.tabIndex, 0);
  // Escape inside the stage goes back to the grid too, and the game waits paused.
  const escape = new UIEvent('keydown', { key: 'Escape', target: snakeBoard }); ui.$('flow-lounge-left').dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true); assert.equal(ui.$('flow-lounge-home').hidden, false); assert.match(status(snakeCard), /^Paused/);
  tile('typing').click();
  assert.deepEqual(shown(), ['typing']); assert.equal(ui.window.relayFlowLounge.current(), 'typing');

  // Switch weather mode to Snow and back to Rain from the ambient bar, with an activity still open.
  assert.equal(ui.$('flow-weather').parentNode, ambient);
  const weatherTabs = ui.$('flow-weather').querySelectorAll('.flow-weather-option');
  const snowTab = weatherTabs.find(t => t.getAttribute('data-mode') === 'snow');
  assert(snowTab, 'Snow weather tab is available');
  snowTab.click(); await flush();
  assert.equal(ui.window.relayFlowLounge.getWeatherMode(), 'snow');
  assert.equal(snowTab.classList.contains('active'), true); assert.equal(snowTab.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(shown(), ['typing'], 'Changing the weather leaves the open activity alone.');

  const rainTab = weatherTabs.find(t => t.getAttribute('data-mode') === 'rain');
  assert(rainTab, 'Rain weather tab is available');
  rainTab.click(); await flush();
  assert.equal(ui.window.relayFlowLounge.getWeatherMode(), 'rain');
  assert.equal(rainTab.classList.contains('active'), true);

  // Attention needed (e.g. pending approval): Lounge auto-recedes
  const c = ui.canonical.get('project-one');
  c.pendingApprovals = [{ id: 'app-1', type: 'command', command: 'npm test', description: 'Run tests' }];
  await ui.window.relayUI.refresh(); await flush();

  assert.equal(ui.window.relayFlowLounge.isActive(), false);
  assert.equal(ui.window.relayFlowLounge.isReceded(), true);
  assert.equal(ui.$('app-shell').classList.contains('flow-lounge'), false);
  assert.equal(ui.$('toggle-flow-lounge').classList.contains('flow-lounge-receded'), true);
  assert.equal(ui.$('flow-lounge-left').hidden, true);
  assert.equal(ui.$('flow-lounge-left').classList.contains('flow-slide-out-left'), true);

  // Approvals resolved: click Lounge button resumes
  c.pendingApprovals = [];
  ui.$('toggle-flow-lounge').click(); await flush();
  assert.equal(ui.window.relayFlowLounge.isActive(), true);
  assert.equal(ui.$('app-shell').classList.contains('flow-lounge'), true);
  assert.equal(ui.$('flow-lounge-left').classList.contains('flow-slide-in-left'), true);
  assert.equal(ui.window.relayFlowLounge.current(), 'typing', 'Coming back finds the activity that was open.');

  // Exiting Lounge via Lounge header toggle
  ui.$('toggle-flow-lounge').click(); await flush();
  assert.equal(ui.window.relayFlowLounge.isActive(), false);
  assert.equal(ui.$('app-shell').classList.contains('flow-lounge'), false);
  assert.equal(ui.$('flow-lounge-left').hidden, true);
  assert.equal(ui.$('flow-lounge-left').classList.contains('flow-slide-out-left'), true);

  // Changing view to Plan closes an open Lounge and hides its toggle; returning to Normal restores it.
  ui.$('toggle-flow-lounge').click(); await flush();
  assert.equal(ui.window.relayFlowLounge.isActive(), true);
  ui.window.relayFlow.plan(); await flush();
  assert.equal(ui.window.relayFlow.view(), 'plan');
  assert.equal(ui.window.relayFlowLounge.isActive(), false, 'Opening the Plan closes the Lounge.');
  assert.equal(ui.$('app-shell').classList.contains('flow-lounge'), false);
  assert.equal(ui.$('toggle-flow-lounge').hidden, true, 'The Plan has its own canvas, so it has no Lounge.');
  ui.window.relayFlow.leave(); await flush();
  assert.equal(ui.$('toggle-flow-lounge').hidden, false);
  ui.$('toggle-flow-lounge').click(); await flush();
  assert.equal(ui.window.relayFlowLounge.isActive(), true, 'The Lounge reopens in Normal.');
});

test('Flow Lounge puzzles: Codle, 2048, Minesweeper, Sudoku, Pairs and Fifteen play from their boards and keep still between moves', async () => {
  const ui = await flowBrowser({ desktop: true });
  ui.$('toggle-flow-lounge').click(); await flush();
  const lounge = ui.window.relayFlowLounge;
  const card = id => ui.$('flow-card-lounge-' + id);
  const board = id => card(id).querySelector('.flow-lounge-puzzle-board');
  const key = (el, k, extra = {}) => { const e = new UIEvent('keydown', { key: k, target: el, ...extra }); el.dispatchEvent(e); return e; };
  const statusOf = id => card(id).querySelector('.flow-lounge-puzzle-status').textContent;
  const cells = (id, cls) => card(id).querySelectorAll('.' + cls);

  // Codle: opening hands the keys to the board; letters fill the current row and Enter scores it.
  ui.$('flow-lounge-tile-codle').click();
  assert.equal(lounge.current(), 'codle'); assert.equal(ui.document.activeElement, board('codle'));
  assert.equal(card('codle').querySelector('.flow-lounge-puzzle-status').getAttribute('aria-live'), 'polite');
  for (const k of 'cac') assert.equal(key(board('codle'), k).defaultPrevented, true);
  key(board('codle'), 'Enter');
  assert.match(statusOf('codle'), /Not enough letters/);
  key(board('codle'), 'Backspace');
  for (const k of 'chex') key(board('codle'), k);
  assert.equal(key(board('codle'), 'Enter', { metaKey: true }).defaultPrevented, false, 'Command keys stay the app\'s');
  assert.equal(key(board('codle'), 'Escape').defaultPrevented, false, 'Escape is left for the Lounge');
  key(board('codle'), 'Enter');
  // C, A, C, Backspace, then C, H, E, X: the X doesn't fit, so the guess is CACHE.
  const firstRow = cells('codle', 'flow-lounge-codle-cell').slice(0, 5);
  assert.equal(firstRow.map(c => c.textContent).join(''), 'CACHE');
  assert.ok(firstRow.every(c => ['correct', 'present', 'absent'].includes(c.getAttribute('data-state'))), 'each letter of a guess is scored');
  assert.match(statusOf('codle'), /^CACHE: C (right|elsewhere|not in the word), .* left\.$|^Solved in 1 of 6/);
  assert.ok(card('codle').querySelectorAll('.flow-lounge-codle-key').some(k => k.getAttribute('data-key') === 'C' && k.getAttribute('data-state') !== 'unused'), 'the keyboard remembers C');

  // 2048: sixteen squares with two tiles to start; arrow keys slide them.
  lounge.open('2048');
  assert.equal(ui.document.activeElement, board('2048'));
  const tiles = () => cells('2048', 'flow-lounge-2048-cell').filter(c => c.textContent).length;
  assert.equal(cells('2048', 'flow-lounge-2048-cell').length, 16); assert.equal(tiles(), 2);
  for (const k of ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown']) assert.equal(key(board('2048'), k).defaultPrevented, true);
  assert.ok(tiles() >= 2 && tiles() <= 6, 'each move that slides adds one tile, and merges take some away');

  // Minesweeper: the first square opened is never a mine and opens its clear neighbours; the clock stops on leaving.
  lounge.open('mines');
  assert.equal(cells('mines', 'flow-lounge-mines-cell').length, 81);
  key(board('mines'), ' ');
  const opened = () => cells('mines', 'flow-lounge-mines-cell').filter(c => c.getAttribute('data-state') === 'open').length;
  assert.ok(opened() >= 9, 'the first square and its neighbours are clear');
  key(board('mines'), 'ArrowRight'); key(board('mines'), 'f');
  assert.equal(board('mines').getAttribute('aria-activedescendant'), 'flow-lounge-mines-41');
  lounge.home();
  const timeAfterLeaving = card('mines').querySelector('.flow-lounge-puzzle-figures').textContent;
  assert.match(timeAfterLeaving, /Time0:0\d/);

  // Sudoku: a puzzle is made when it's first opened, with the easy level's 40 givens and a single solution.
  lounge.open('sudoku');
  const sudokuCells = cells('sudoku', 'flow-lounge-sudoku-cell');
  assert.equal(sudokuCells.length, 81);
  assert.equal(sudokuCells.filter(c => c.getAttribute('data-given') === 'true').length, 40);
  const blank = sudokuCells.findIndex(c => c.getAttribute('data-given') === 'false');
  // A click on a square reaches the board, which listens for all of them (this stand-in DOM doesn't bubble).
  board('sudoku').dispatchEvent(new UIEvent('click', { target: sudokuCells[blank] }));
  assert.equal(sudokuCells[blank].classList.contains('selected'), true);
  assert.equal(board('sudoku').getAttribute('aria-activedescendant'), 'flow-lounge-sudoku-' + blank);
  key(board('sudoku'), 'ArrowDown'); key(board('sudoku'), 'ArrowUp');
  assert.equal(sudokuCells[blank].classList.contains('selected'), true);
  key(board('sudoku'), 'n'); key(board('sudoku'), '5');
  assert.match(sudokuCells[blank].getAttribute('aria-label'), /notes 5/);
  key(board('sudoku'), 'n'); key(board('sudoku'), '5');
  assert.equal(sudokuCells[blank].textContent, '5');
  assert.match(sudokuCells[blank].getAttribute('aria-label'), /^5/);
  key(board('sudoku'), 'Backspace');
  assert.equal(sudokuCells[blank].textContent, '');

  // Pairs: cards show their symbol only while up; two cards make a move.
  lounge.open('pairs');
  const pairCards = cells('pairs', 'flow-lounge-pairs-card');
  assert.equal(pairCards.length, 16); assert.equal(ui.document.activeElement, pairCards[0]);
  assert.ok(pairCards.every(c => c.getAttribute('aria-label').endsWith('face down')));
  assert.ok(card('pairs').querySelectorAll('.flow-lounge-pairs-face').every(f => f.textContent === ''), 'a face-down card can\'t be read');
  pairCards[0].click(); pairCards[1].click();
  assert.match(card('pairs').querySelector('.flow-lounge-puzzle-figures').textContent, /Moves1/);

  // Fifteen: fifteen tiles and a gap, shuffled out of order.
  lounge.open('fifteen');
  const squares = cells('fifteen', 'flow-lounge-fifteen-cell');
  assert.equal(squares.length, 16); assert.equal(squares.filter(c => c.getAttribute('data-blank') === 'true').length, 1);
  assert.notEqual(squares.map(c => c.textContent).join(','), '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,');

  // Leaving the Lounge and coming back finds each game where it was.
  ui.$('toggle-flow-lounge').click(); await flush();
  ui.$('toggle-flow-lounge').click(); await flush();
  assert.equal(cells('codle', 'flow-lounge-codle-cell').slice(0, 5).map(c => c.textContent).join(''), 'CACHE');
  assert.equal(cells('sudoku', 'flow-lounge-sudoku-cell').filter(c => c.getAttribute('data-given') === 'true').length, 40);
  ui.window.relayFlow.leave(); await flush();
});

test('opening a long workspace of 10,000 messages opens promptly, pages latest, maintains scroll position on scroll up, searches unloaded history, jumps to unloaded runs, and streams live runs while paged', async () => {
  const ui = await browser({ layoutUI: true, moreProjects: true, searchUI: true });
  const chat = ui.canonical.get('project-two');
  chat.messages = [];

  // Generate 10,000 messages
  for (let i = 0; i < 10000; i++) {
    const isUser = i % 20 === 0;
    const runId = isUser ? `run-${i}` : (i > 0 ? `run-${Math.floor(i / 20) * 20}` : null);
    chat.messages.push({
      id: `msg-${i}`,
      seq: i + 1,
      role: isUser ? 'user' : (i % 20 === 19 ? 'assistant' : 'activity'),
      runId,
      text: i === 40 ? 'Secret ancient needle in history' : (isUser ? `User prompt ${i}` : `Tool action step ${i}`),
      createdAt: new Date(Date.now() - (10000 - i) * 1000).toISOString()
    });
  }
  chat.cursor = 10000;

  // 1. Measure opening time on 10,000 messages
  const t0 = performance.now();
  await ui.window.relayUI.selectProject('project-two');
  await flush();
  const elapsed = performance.now() - t0;

  assert(elapsed < 1000, `Opening took ${elapsed}ms, which is prompt and under 1s.`);
  assert.equal(ui.state().ready, true);
  assert.equal(ui.$('empty-state').hidden, true);
  assert(ui.state().conversation.messages.length <= 80, 'Only latest page is loaded');
  assert(ui.state().conversation.earlier >= 9920, 'Earlier count reflects remaining messages');
  assert.equal(ui.state().conversation.messages.at(-1).id, 'msg-9999');

  // Verify earlier banner exists
  const banner = ui.$('messages').querySelector('.messages-earlier');
  assert(banner, 'Earlier banner is visible at the top of messages');
  assert.match(banner.textContent, /Load earlier messages/);

  // 2. Scrolling up loads older messages in pages and keeps reading position
  const scroll = ui.$('messages-scroll');
  scroll.scrollHeight = 3000;
  scroll.scrollTop = 50;
  scroll.clientHeight = 600;

  const initialMsgCount = ui.state().conversation.messages.length;
  const initialEarlier = ui.state().conversation.earlier;

  banner.querySelector('button').click();
  await flush();

  assert(ui.state().conversation.messages.length > initialMsgCount, 'Older messages were loaded');
  assert(ui.state().conversation.earlier < initialEarlier, 'Earlier count decreased');

  // Changing settings while paged requests a paged slice (?limit=) and preserves the paged window
  ui.$('select-claude').click();
  await flush();
  const providerReq = ui.requests.filter(r => r.path.includes('/provider')).at(-1);
  assert.equal(providerReq.params.limit, String(ui.state().conversation.messages.length), 'Settings update asks for a paged slice while paged');
  assert(ui.state().conversation.earlier > 9800, 'Paged window is preserved after changing settings');
  assert(ui.state().conversation.messages.length <= 160, 'DOM does not expand to all 10,000 messages');

  await ui.window.relayUI.commands.find();
  await flush();
  const searchInput = ui.$('conversation-search-input');
  assert(searchInput, 'Search bar is open');
  searchInput.value = 'ancient needle';
  ui.fire('conversation-search-input', 'input');
  await flush();

  // Search queries unloaded history, loads message into DOM, and highlights it
  assert.match(ui.$('conversation-search-count').textContent, /1 of 1|1/);
  const foundNode = ui.$('messages').textContent.includes('Secret ancient needle in history');
  assert(foundNode, 'Unloaded search target was loaded and rendered in the DOM');

  const jumpResult = await ui.window.relayUI.jumpToRun('run-20');
  await flush();
  assert.equal(jumpResult, true);
  const runNode = ui.$('messages').querySelector('div[data-run-id="run-20"]');
  assert(runNode, 'Run 20 was loaded and rendered in the DOM');

  // 5. Live update while paged keeps working without reloading all 10,000 messages
  const liveCountBefore = ui.state().conversation.messages.length;
  const liveEarlierBefore = ui.state().conversation.earlier;

  // Server adds a new user message and activity
  chat.messages.push({
    id: 'msg-10000',
    seq: 10001,
    role: 'user',
    text: 'Brand new live prompt',
    createdAt: new Date().toISOString()
  });
  chat.cursor = 10001;

  await ui.window.relayUI.refresh();
  await flush();

  assert.equal(ui.state().conversation.earlier, liveEarlierBefore, 'Earlier count preserved across live updates');
  assert.equal(ui.state().conversation.messages.at(-1).text, 'Brand new live prompt');
  assert.equal(ui.state().conversation.messages.length, liveCountBefore + 1);
});

test('plain URLs, reply file links, inline code file paths and changed files in steps open their targets or report why (#109)', async () => {
  const ui = await browser({ filesUI: true, insights: true, moreProjects: true, desktop: true });
  const chat = ui.canonical.get('project-one'), runId = 'run-109';
  const files = {
    'frontend:src/my file.js': 'const one = 1;\nconst two = 2;\nconst three = 3;\n',
    'backend:api/routes.js': 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n',
    'frontend:shared.js': 'export const side = "frontend";\n',
    'backend:shared.js': 'export const side = "backend";\n',
    'api:index.js': 'export const single = true;\nexport const lineTwo = 2;\n',
  };
  const diffs = {
    'frontend:src/my file.js': { folderId: 'frontend', path: 'src/my file.js', code: ' M', diff: 'diff --git a/src/my file.js b/src/my file.js\n--- a/src/my file.js\n+++ b/src/my file.js\n@@ -1,2 +1,2 @@\n const one = 1;\n-const two = 0;\n+const two = 2;\n', truncated: false },
    'frontend:shared.js': { folderId: 'frontend', path: 'shared.js', code: ' M', diff: 'diff --git a/shared.js b/shared.js\n--- a/shared.js\n+++ b/shared.js\n@@ -1 +1 @@\n-old\n+frontend\n', truncated: false },
    'backend:shared.js': { folderId: 'backend', path: 'shared.js', code: ' M', diff: 'diff --git a/shared.js b/shared.js\n--- a/shared.js\n+++ b/shared.js\n@@ -1 +1 @@\n-old\n+backend\n', truncated: false },
  };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/files/preview') {
      const key = `${request.params.folderId}:${request.params.path}`;
      if (!files[key]) return response({ error: 'File not found.' }, 404);
      return response({ name: request.params.path.split('/').pop(), kind: 'text', mime: 'text/plain', bytes: files[key].length, text: files[key] });
    }
    if (request.path === '/api/git/diff') {
      const key = `${request.params.folderId}:${request.params.path}`;
      if (!diffs[key]) return response({ error: 'This file has no current changes. Refresh Git activity.' }, 404);
      return response(diffs[key]);
    }
    return next();
  });

  chat.status = 'running';
  chat.activeRun = { id: runId, provider: 'codex' };
  chat.messages.push(
    { id: 'u-109', runId, role: 'user', text: 'Update the files and share links.' },
    { id: 'step-edit', runId, role: 'activity', provider: 'claude', text: 'Edit\n{"file_path":"/workspace/example/frontend/src/my file.js","old_string":"const two = 0;","new_string":"const two = 2;"}\nUpdated.' },
    { id: 'step-list', runId, role: 'activity', provider: 'codex', text: 'File changes: [{"path":"api/routes.js","kind":"add","added":3},{"path":"shared.js","kind":"update","added":1},{"path":"api/removed.js","kind":"delete"},{"path":"/private/tmp/outside.js","kind":"update"}]' },
    {
      id: 'reply-109',
      runId,
      role: 'assistant',
      provider: 'codex',
      text: [
        'See https://example.com/docs/setup, (https://en.wikipedia.org/wiki/Rust_(programming_language)), and [Issue #109](https://github.com/AhmedNavaz/codeshi/issues/109).',
        'Inspect [my file.js](file:///workspace/example/frontend/src/my%20file.js#L2-L3), [routes](api/routes.js:2:5), `Frontend/src/my file.js:3`, and [shared](shared.js).',
        'Also check [missing](Frontend/src/missing.js), [outside](/private/tmp/notes.txt), and [unsupported](vscode://file/workspace/example/frontend/src/my%20file.js).',
        'Folders like [Frontend](Frontend), [root](file:///workspace/example/frontend), and [src/](src/) stay unlinked.',
      ].join('\n\n'),
    }
  );
  await ui.window.relayUI.refresh(); await flush();

  const reply = ui.$('message-reply-109');
  const webLinks = reply.querySelectorAll('a');
  assert.deepEqual(webLinks.map(node => [node.textContent, node.href]), [
    ['https://example.com/docs/setup', 'https://example.com/docs/setup'],
    ['https://en.wikipedia.org/wiki/Rust_(programming_language)', 'https://en.wikipedia.org/wiki/Rust_(programming_language)'],
    ['Issue #109', 'https://github.com/AhmedNavaz/codeshi/issues/109'],
  ]);
  webLinks[0].click();
  assert.equal(ui.externalLinks.at(-1), 'https://example.com/docs/setup');

  const fileLinks = reply.querySelectorAll('.message-file-link');
  const findFileLink = label => fileLinks.find(node => node.textContent === label);

  // File link with spaces and #L2-L3 line range opens preview and highlights lines 2 and 3.
  findFileLink('my file.js').click(); await flush();
  assert.equal(ui.$('file-preview').hidden, false);
  assert.equal(ui.$('file-preview-path').textContent, 'Frontend / src/my file.js');
  const highlighted = () => ui.$('file-preview-content').querySelectorAll('.source-line').map((row, idx) => row.classList.contains('review-line') ? idx + 1 : null).filter(Boolean);
  assert.deepEqual(highlighted(), [2, 3]);

  // Unprefixed relative path in a multi-folder workspace probes folders and opens the unique match on keyboard Enter.
  findFileLink('routes').dispatchEvent(new UIEvent('keydown', { key: 'Enter' })); await flush();
  assert.equal(ui.$('file-preview-path').textContent, 'Backend / api/routes.js');
  assert.deepEqual(highlighted(), [2]);

  // Inline code file reference (`Frontend/src/my file.js:3`) opens on Space.
  findFileLink('Frontend/src/my file.js:3').dispatchEvent(new UIEvent('keydown', { key: ' ' })); await flush();
  assert.equal(ui.$('file-preview-path').textContent, 'Frontend / src/my file.js');
  assert.deepEqual(highlighted(), [3]);

  // Duplicate relative path across two workspace folders shows a clear notice with folder choices instead of dead-ending.
  findFileLink('shared').click(); await flush();
  assert.equal(ui.$('notice').hidden, false);
  assert.equal(ui.$('notice-text').textContent, 'shared.js is in 2 workspace folders. Open it from:');
  const noticeActions = ui.$('notice').querySelectorAll('.notice-action-btn');
  assert.equal(noticeActions.length, 2);
  assert.equal(noticeActions[0].textContent, 'Frontend');
  assert.equal(noticeActions[1].textContent, 'Backend');
  noticeActions[0].click(); await flush();
  assert.equal(ui.$('notice').hidden, true);
  assert.equal(ui.$('file-preview').hidden, false);
  assert.equal(ui.$('file-preview-path').textContent, 'Frontend / shared.js');

  // Missing file, path outside workspace, unavailable folder, and unsupported scheme show clear notices.
  findFileLink('missing').click(); await flush();
  assert.equal(ui.$('notice-text').textContent, 'File not found.');
  findFileLink('outside').click(); await flush();
  assert.match(ui.$('notice-text').textContent, /Only files inside this workspace can be opened/);
  findFileLink('unsupported').click(); await flush();
  assert.match(ui.$('notice-text').textContent, /Only web addresses and files in this workspace can be opened/);

  // Directory targets and workspace folders are rendered as plain spans and never as clickable links that fail with folder notices.
  assert.equal(reply.querySelector('.message-file-link[title="file:///workspace/example/frontend"]'), null);
  assert.equal(fileLinks.find(node => ['Frontend', 'root', 'src/'].includes(node.textContent)), undefined);
  const plainFolder = reply.querySelectorAll('span').find(node => node.textContent === 'root');
  assert.ok(plainFolder);
  assert.equal(plainFolder.classList.contains('message-file-link'), false);
  plainFolder.click(); await flush();
  assert.match(ui.$('notice-text').textContent, /Only web addresses and files in this workspace can be opened/);

  ui.projects[0].folders[0].available = false;
  await ui.window.relayUI.refresh(); await flush();
  ui.$('message-reply-109').querySelectorAll('.message-file-link').find(node => node.textContent === 'my file.js').click(); await flush();
  assert.match(ui.$('notice-text').textContent, /Frontend is not available on this computer/);
  ui.projects[0].folders[0].available = true;
  await ui.window.relayUI.refresh(); await flush();

  // Clicking an edited file in an activity row while the run is active opens the existing Git diff viewer without toggling the step's details.
  const editStep = ui.document.querySelectorAll('.activity-entry')[0];
  const editOutput = editStep.querySelector('.activity-output');
  assert.equal(editOutput.hidden, true);
  const editFile = editStep.querySelector('.activity-file');
  editFile.click(); await flush();
  assert.equal(editOutput.hidden, true, 'Clicking the file name does not toggle the activity row output.');
  assert.equal(ui.$('diff-dialog').open, true);
  assert.equal(ui.$('diff-title').textContent, 'src/my file.js');
  assert.match(ui.$('diff-meta').textContent, /Frontend · Modified/);
  ui.$('close-diff').click();

  // After the run finishes, clicking a changed file with no current Git diff falls back to file preview, and duplicate diffs warn clearly.
  chat.status = 'complete';
  chat.lastRun = { id: runId, provider: 'codex', status: 'complete' };
  await ui.window.relayUI.refresh(); await flush();
  const listStep = ui.document.querySelectorAll('.activity-entry')[1];
  const activityFiles = listStep.querySelectorAll('.activity-file');
  // api/routes.js has no entry in `diffs`, so it falls back to previewing Backend / api/routes.js.
  activityFiles[0].dispatchEvent(new UIEvent('keydown', { key: 'Enter' })); await flush();
  assert.equal(ui.$('file-preview').hidden, false);
  assert.equal(ui.$('file-preview-path').textContent, 'Backend / api/routes.js');
  // shared.js has uncommitted diffs in both Frontend and Backend, so the notice offers one button per folder.
  activityFiles[1].click(); await flush();
  assert.equal(ui.$('notice-text').textContent, 'shared.js has uncommitted changes in 2 workspace folders. Show the changes from:');
  assert.deepEqual(ui.$('notice').querySelectorAll('.notice-action-btn').map(button => button.textContent), ['Frontend', 'Backend']);
  // A deleted file with no current uncommitted changes explains why it cannot open.
  activityFiles[2].click(); await flush();
  assert.match(ui.$('notice-text').textContent, /api\/removed\.js was deleted and has no current uncommitted changes/);
  // An activity file outside the workspace shows a clear notice.
  activityFiles[3].click(); await flush();
  assert.match(ui.$('notice-text').textContent, /Only files inside this workspace can be opened/);

  // Single-folder workspace resolves unprefixed relative paths directly.
  await ui.switchProject('project-two');
  const secondChat = ui.canonical.get('project-two');
  secondChat.messages.push({ id: 'single-reply', role: 'assistant', provider: 'codex', text: 'See `index.js:2`.' });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('message-single-reply').querySelector('.message-file-link').click(); await flush();
  assert.equal(ui.$('file-preview-path').textContent, 'API / index.js');
  assert.deepEqual(highlighted(), [2]);
});

test('images in replies show inline from the workspace, open in the preview on click, and stay links where they can’t be shown (#80)', async () => {
  const ui = await browser({ filesUI: true, moreProjects: true, desktop: true });
  const chat = ui.canonical.get('project-one');
  const images = { 'frontend:shots/before.png': ['image/png', 'YmVmb3Jl'], 'frontend:shots/home.png': ['image/png', 'aG9tZQ=='], 'frontend:shots/after.png': ['image/png', 'YWZ0ZXI='], 'backend:out/chart.webp': ['image/webp', 'Y2hhcnQ='], 'frontend:shared.png': ['image/png', 'ZnJvbnQ='], 'backend:shared.png': ['image/png', 'YmFjaw=='] };
  for (let n = 1; n <= 8; n++) images[`frontend:many/${n}.png`] = ['image/png', btoa(String(n))];
  const reads = [];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/files/preview') {
      const key = `${request.params.folderId}:${request.params.path}`; reads.push(key);
      if (key === 'frontend:notes.md') return response({ name: 'notes.md', kind: 'text', mime: 'text/markdown', bytes: 6, text: '# Notes' });
      if (!images[key]) return response({ error: 'File not found.' }, 404);
      const [mime, data] = images[key];
      return response({ name: request.params.path.split('/').pop(), kind: 'image', mime, bytes: atob(data).length, data });
    }
    return next();
  });
  chat.messages.push(
    { id: 'u-80', runId: 'run-80', role: 'user', text: 'Take screenshots of the page.' },
    {
      id: 'reply-80', runId: 'run-80', role: 'assistant', provider: 'claude',
      text: [
        '![Home page](Frontend/shots/home.png)',
        'Here is [the new layout](shots/after.png), and the chart is in `Backend/out/chart.webp`.',
        'Not shown: ![banner](https://example.com/banner.png), ![odd](Frontend/shots/a;b.png), ![temporary](/private/tmp/shot.png), [notes](Frontend/notes.md), ![missing](Frontend/shots/missing.png) and ![which one](shared.png).',
      ].join('\n\n'),
    },
    { id: 'bold-80', runId: 'run-80', role: 'assistant', provider: 'claude', text: 'Compare **![Before](Frontend/shots/before.png) with `Frontend/shots/home.png`** here.' },
    { id: 'many-80', runId: 'run-80', role: 'assistant', provider: 'claude', text: [1, 2, 3, 4, 5, 6, 7, 8].map(n => `![Shot ${n}](Frontend/many/${n}.png)`).join('\n') },
  );
  await ui.window.relayUI.refresh(); await flush(); await flush();

  const reply = ui.$('message-reply-80');
  const shown = host => host.querySelectorAll('.message-image').filter(node => !node.hidden).map(node => { const img = node.querySelector('.message-image-picture'); return [img.alt, img.src]; });
  assert.deepEqual(shown(reply), [
    ['Home page', 'data:image/png;base64,aG9tZQ=='],
    ['the new layout', 'data:image/png;base64,YWZ0ZXI='],
    ['chart.webp', 'data:image/webp;base64,Y2hhcnQ='],
  ], 'A Markdown image, a link to an image and an image path each show the image, from the folder they name or the only folder that has them.');
  assert.equal(reply.textContent.includes('!'), false, 'No stray “!” is left from the Markdown image syntax.');
  assert.deepEqual(reply.querySelectorAll('a').map(node => node.textContent), ['banner'], 'An image on the web stays a link: the page only shows images from the workspace.');
  assert(reply.querySelectorAll('.message-file-link').some(node => node.textContent === 'which one'), 'An image in several folders stays a link that asks which one.');
  assert.deepEqual(reads.filter(key => key.startsWith('frontend:notes') || key.includes(';')), [], 'A file that isn’t an image, or a path no file link would open, is never read for a picture.');
  const bold = ui.$('message-bold-80');
  assert.deepEqual(shown(bold).map(([alt]) => alt), ['Before', 'home.png']);
  assert.deepEqual(bold.querySelectorAll('strong').flatMap(node => node.querySelectorAll('.message-image')), [], 'Images in bold text still go under the line, not inside the bold text.');
  assert.deepEqual(shown(ui.$('message-many-80')).map(([alt]) => alt), ['Shot 1', 'Shot 2', 'Shot 3', 'Shot 4', 'Shot 5', 'Shot 6'], 'A reply shows at most six images; the rest stay links.');
  const galleries = ui.$('message-many-80').querySelectorAll('.message-gallery');
  assert.equal(galleries.length, 1, 'Lines that are only images share one gallery, so they sit side by side.');
  assert.equal(galleries[0].getAttribute('data-count'), '6');
  assert.deepEqual(reply.querySelectorAll('.message-gallery').map(node => node.getAttribute('data-count')), ['1'], 'A single image on its own line keeps its full size.');
  assert.equal(bold.querySelectorAll('.message-gallery').length, 0, 'Images inside a sentence stay under their line.');

  // Clicking an image opens it in the file preview, larger.
  reply.querySelectorAll('.message-image-open')[0].click(); await flush();
  assert.equal(ui.$('file-preview').hidden, false);
  assert.equal(ui.$('file-preview-path').textContent, 'Frontend / shots/home.png');
  assert.equal(ui.$('file-preview-content').querySelector('img').src, 'data:image/png;base64,aG9tZQ==');

  // Coming back from another workspace draws the reply again, with the images it already read and nothing read again.
  const before = reads.length, row = ui.$('message-reply-80');
  await ui.window.relayUI.selectProject('project-two'); await flush();
  await ui.window.relayUI.selectProject('project-one'); await flush(); await flush();
  assert.notEqual(ui.$('message-reply-80'), row, 'The reply was drawn again.');
  assert.deepEqual(shown(ui.$('message-reply-80')).map(([alt]) => alt), ['Home page', 'the new layout', 'chart.webp'], 'Its images show at once.');
  assert.deepEqual(reads.slice(before), [], 'Nothing is read again.');
  assert.deepEqual(ui.$('message-reply-80').querySelectorAll('.message-image-alt').map(node => [node.textContent, node.hidden]), [['Home page', true], ['banner', false], ['odd', false], ['temporary', false], ['missing', false], ['which one', false]], 'An image’s description is hidden once the image shows, and stays a link otherwise.');
});

test('Remote access settings distinguish Active now from Allowed devices and explain 1-week Away from home persistence (#114)', async () => {
  const ui = await browser({ workbench: true });
  const now = Date.now();
  const state = {
    enabled: true,
    interfaces: [{ name: 'Wi-Fi', address: '192.168.1.10' }],
    devices: [
      { id: 'local-active', name: 'Active iPhone', code: '111111', state: 'active', activeNow: true, lastSeenAt: now },
      { id: 'local-idle', name: 'Closed iPhone', code: '222222', state: 'active', activeNow: false, lastSeenAt: now - 5 * 60_000 },
    ],
    remote: {
      configured: true,
      enabled: true,
      devices: [
        { id: 'remote-idle', name: 'Away iPhone', code: '333333', state: 'active', activeNow: false, lastSeenAt: now - 10 * 60_000 },
      ],
    },
  };
  ui.setIntercept((request, next) => request.path === '/api/phone' ? response(state) : next());
  vm.runInNewContext(fs.readFileSync(new URL('../public/phone-access.js', import.meta.url), 'utf8'), {
    window: ui.window, document: ui.document, requestAnimationFrame: fn => fn(), setInterval: () => {},
  });
  await ui.window.relaySettings.open('general'); await flush();
  assert.match(ui.$('settings-content').textContent, /Active iPhone.*Active now/s);
  assert.match(ui.$('settings-content').textContent, /Closed iPhone.*Allowed · last seen 5m ago/s);
  const select = ui.labelledInput('Connection'); select.value = 'remote'; select.dispatchEvent(new UIEvent('change')); await flush();
  assert.match(ui.$('settings-content').textContent, /up to a week and across Codeshi restarts/);
  assert.match(ui.$('settings-content').textContent, /Away iPhone.*Allowed · last seen 10m ago/s);
});

test('Normal reset controls wait only for the chosen task agent, while Flow may compare connected agents', async () => {
  for (const delegated of [false, true]) {
    const ui = await browser(), chat = ui.canonical.get('project-one');
    chat.status = 'incomplete'; chat.lastRun = { provider: 'codex', errorCategory: 'quota' };
    chat.execution = { defaults: { mode: 'normal', revision: 0 }, active: { mode: delegated ? 'flow' : 'normal', automation: { wait: delegated } } };
    ui.setIntercept((request, next) => request.path.endsWith('/resume') ? response(chat) : next());
    await ui.window.relayUI.refresh(); ui.$('resume-button').click(); await flush();
    const scheduled = ui.requests.filter(request => request.path.endsWith('/resume')).at(-1);
    assert(scheduled); assert.equal(scheduled.body.providers.includes('claude'), delegated);
    assert.equal(scheduled.body.providers[0], 'codex');
  }
});

// Orchestrate (#12): one read-only run plans a message as steps, and the plan opens from the Plan button in the top bar.
const orchestrateBrowser = options => flowBrowser({ orchestrationUI: true, boardUI: true, ...options });
const planAt = '2026-11-08T10:00:00.000Z';
const planSteps = () => [
  { id: 's1', title: 'Add the API route', instructions: 'Add GET /api/items.', files: ['src/server.mjs'], tier: 'standard', dependsOn: [], agent: null },
  { id: 's2', title: 'Show the items', instructions: 'List the items on the page.', files: ['public/app.js'], tier: 'light', dependsOn: ['s1'], agent: null },
];
const draftPlan = (fields = {}) => ({ id: 'plan-1', goal: 'Add a list of saved items', source: 'agent', status: 'draft', summary: 'Route, then page.', steps: planSteps(), review: true, revision: 1, planner: { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' }, createdAt: planAt, updatedAt: planAt, ...fields });
// The server's plan actions, and messages it accepts, on the fixture conversation.
function planRoutes(ui, conversation, { lost = 0 } = {}) {
  const actions = [], sends = [];
  ui.setIntercept((request, next) => {
    if (request.path.endsWith('/orchestration')) {
      actions.push(clone(request.body)); const plan = conversation.orchestrations?.find(item => item.id === request.body.id);
      if (request.body.action === 'create') conversation.orchestrations = [{ id: `plan-${actions.length + 10}`, goal: request.body.goal, source: 'manual', status: 'draft', summary: '', steps: [], review: true, revision: 0, createdAt: planAt, updatedAt: planAt }, ...(conversation.orchestrations || [])];
      if (request.body.action === 'update') { if (request.body.revision !== plan.revision) return response({ error: 'This plan changed in another window. Your view now shows the latest version.' }, 409); Object.assign(plan, { steps: request.body.steps, review: request.body.review, revision: plan.revision + 1 }); }
      if (request.body.action === 'discard') plan.status = 'discarded';
      return response(conversation);
    }
    if (request.path.endsWith('/messages')) { sends.push(clone(request.body)); if (sends.length <= lost) throw Error('Response lost after acceptance.'); return response({ runId: `run-${sends.length}`, requestId: request.body.requestId }, 202); }
    return planBoardRoute(request) || next();
  });
  return { actions, sends };
}
// An empty Plan, and attachments uploaded from its Draft with an agent.
const emptyBoard = () => ({ revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'folder-1', name: 'One' }], limits: { title: 200, notes: 20000, check: 300, checks: 20 }, cards: [] });
function planBoardRoute(request) {
  if (request.path === '/api/board') return response(emptyBoard());
  if (request.path === '/api/attachments') return response({ id: 'b'.repeat(64), name: request.body.name, kind: 'text', bytes: 2048, mime: 'text/markdown' });
  return null;
}
// Drafting cards (#162): open the Plan, choose Draft plan in the chat's header, write and send.
const composeBody = ui => ui.$('plan-context');
async function openCompose(ui) {
  if (!ui.window.relayBoard.isOpen()) { ui.$('open-plan').click(); await flush(); await flush(); }
  return composeBody(ui);
}
async function draftFromPlan(ui, text) {
  await openCompose(ui);
  ui.$('message-input').value = text; ui.fire('message-input', 'input');
  ui.fire('composer', 'submit'); await flush(); await flush(); await flush();
}
const stepRows = ui => ui.$('orchestration-steps').querySelectorAll('.orchestration-step');
const typeInto = (field, value) => { field.value = value; field.dispatchEvent(new UIEvent('input')); };
async function expandStep(ui, index) {
  const toggle = stepRows(ui)[index].querySelector('.orchestration-step-toggle');
  if (toggle.getAttribute('aria-expanded') !== 'true') { toggle.click(); await flush(); }
  return stepRows(ui)[index];
}
const option = (row, cls, key, value) => row.querySelectorAll(cls).find(button => button.dataset[key] === value);

test('Orchestrate is available in Normal mode: toggle arms planning, the Plan button says where the plan stands, and a plan with edits waits for you', async () => {
  const ui = await orchestrateBrowser(), conversation = ui.canonical.get('project-one');
  Object.assign(conversation, { routing: { mode: 'smart', allowApi: false, check: false }, orchestrations: [draftPlan()] });
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('orchestration-card').hidden, false);
  // The plan has a button of its own in the top bar, not a tab in the side panel, and drafting is a switch the message box
  // shows only in the Plan view (#162).
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /data-panel="plan"|id="plan-panel"|id="orchestrate-toggle"|id="orchestrate-armed"/);
  assert.match(html, /id="composer"[\s\S]*id="plan-context"[\s\S]*id="message-input"/); assert.doesNotMatch(html, /id="board-compose"|id="plan-ask"|id="plan-tabs"/, 'Drafting has one place: the message box in the Plan view.');
  // One Plan (#162): one Plan button at the right of the header.
  assert(!html.includes('id="view-switch"') && !html.includes('id="view-normal"') && !html.includes('id="open-board"') && html.indexOf('id="open-plan"') > html.indexOf('class="command-bar"'), 'One Plan button sits at the right of the header.');
  // The button speaks for the Plan's cards; a plan made before them shows in its own card.
  assert.deepEqual([ui.$('open-plan').disabled, ui.$('open-plan').dataset.state], [false, 'none']);
  const row = await expandStep(ui, 0);
  typeInto(row.querySelector('.orchestration-step-title'), 'Add the items route'); await flush();
  assert.equal(ui.$('orchestration-save').hidden, false);
  assert.equal(ui.$('orchestration-card').hidden, false);
  assert.equal(stepRows(ui)[0].querySelector('.orchestration-step-title').value, 'Add the items route', 'The unsaved edit is still there.');
  assert.equal(stepRows(ui)[0].querySelector('.orchestration-step-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(ui.$('orchestration-save').hidden, false);
  // A plan belongs to the main conversation. A task shows its own conversation, and a new task's draft starts from the
  // main one: neither shows the plan, in the card or in What's next, and the edit waits for you to come back.
  const page = ui.window.relayUI.getState();
  page.taskDraft = { folderId: 'folder-1' }; ui.window.relayOrchestration.render();
  assert.equal(ui.$('orchestration-card').hidden, true); assert.equal(ui.window.relayOrchestration.waiting(), null, 'What’s next leaves it out too.');
  assert.equal(ui.$('open-plan').dataset.state, 'none');
  page.taskDraft = null; ui.window.relayOrchestration.render();
  assert.equal(ui.$('orchestration-card').hidden, false); assert.equal(ui.$('orchestration-save').hidden, false, 'The edit is still unsaved.');
  ui.window.relayAgents.open(); await flush();
  await ui.window.relayUI.setTask('parallel'); await flush();
  assert.equal(ui.state().taskId, 'parallel'); assert.equal(ui.$('orchestration-card').hidden, true);
  assert.doesNotMatch(ui.$('agents-activity').textContent, /A plan of|waiting for the plan/);
  await ui.window.relayUI.setTask(null); await flush();
  assert.equal(ui.$('orchestration-card').hidden, false);
  assert.equal(stepRows(ui)[0].querySelector('.orchestration-step-title').value, 'Add the items route', 'Back in the main conversation, the unsaved edit is still there.');
  assert.equal(ui.$('orchestration-save').hidden, false);
});

test('a reply written as a draft plan outside Draft cards says so, folds its JSON away and adds its cards to the Plan once (#162)', async () => {
  const ui = await orchestrateBrowser(), conversation = ui.canonical.get('project-one'), added = [];
  const json = JSON.stringify({ summary: 'Robots rules, then a check.', steps: [{ title: 'Write robots.txt', instructions: 'Allow search.', tier: 'light', dependsOn: [] }, { title: 'Check it', instructions: 'Fetch it.', tier: 'light', dependsOn: [1] }] });
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board/from-reply') { added.push(clone(request.body)); conversation.orchestrations = [draftPlan({ id: 'reply-plan', source: 'reply', fromMessage: request.body.messageId, status: 'moved', cards: ['x1', 'x2'] })]; return response({ cards: 2, board: emptyBoard() }, 201); }
    return planBoardRoute(request) || next();
  });
  conversation.messages.push({ id: 'ask-1', role: 'user', text: 'add a robots.txt card', provider: 'claude', runId: 'run-a', createdAt: planAt }, { id: 'stray', role: 'assistant', text: '```json\n' + json + '\n```', provider: 'claude', runId: 'run-a', status: 'complete', createdAt: planAt }, { id: 'prose', role: 'assistant', text: '{ braces } in prose stay prose.', provider: 'claude', runId: 'run-a', status: 'complete', createdAt: planAt });
  await ui.window.relayUI.refresh(); await flush();
  const reply = () => ui.$('messages').querySelector('#message-stray'), action = () => reply().querySelectorAll('button').find(item => item.textContent === 'Add as draft cards' || item.textContent === 'Open the Plan');
  assert.match(reply().querySelector('.message-text').textContent, /^This reply is a draft plan of 2 cards, written as text instead of added to the Plan\./);
  assert.equal(reply().querySelector('.review-raw').querySelector('summary').textContent, 'Agent response', 'The JSON is folded away, not shown as the reply.');
  assert.equal(action().textContent, 'Add as draft cards'); assert.match(action().title, /Nothing runs until you accept them/);
  assert.equal(ui.$('messages').querySelector('#message-prose').querySelectorAll('button').some(item => item.textContent === 'Add as draft cards'), false, 'A prose reply has no button.');
  action().click(); await flush(); await flush(); await flush();
  assert.deepEqual(added, [{ messageId: 'stray' }]);
  assert.equal(ui.window.relayBoard.isOpen(), true, 'The Plan opens on its new drafts.');
  assert.match(reply().querySelector('.message-text').textContent, /^This reply’s 2 cards are on the Plan as drafts\./);
  assert.equal(action().textContent, 'Open the Plan', 'Once added, the reply opens the Plan instead of adding them again.');
});

test('In Normal, one read-only run plans the message with the deepest work the mode allows, and the thread and Activity follow it', async () => {
  const ui = await orchestrateBrowser(), conversation = ui.canonical.get('project-one'), { sends } = planRoutes(ui, conversation);
  conversation.routing = { mode: 'smart', allowApi: false, check: true }; await ui.window.relayUI.refresh(); await flush();
  ui.$('message-input').value = 'Something I was writing'; ui.fire('message-input', 'input');
  // Draft with an agent on the Plan says who drafts, as the message box is set.
  await openCompose(ui);
  assert.equal(ui.$('composer').classList.contains('plan-drafting'), true);
  assert.equal(ui.$('message-input').placeholder, 'Ask about the Plan or describe a change…');
  assert.equal(ui.$('plan-mode-draft'), null, 'Plan chat has no drafting switch.');
  conversation.routing.mode = 'ultra'; await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.window.relayBoard.asking().draft, true);
  conversation.routing.mode = 'smart'; await ui.window.relayUI.refresh(); await flush();
  await draftFromPlan(ui, 'Add a list of saved items');
  assert.equal(sends.length, 1);
  assert.deepEqual([sends[0].orchestrate, sends[0].text, sends[0].provider, sends[0].model, sends[0].effort, sends[0].routing], [true, 'Add a list of saved items', 'codex', 'gpt-6.1-sol', 'high', { mode: 'smart', reason: 'Plans the steps', tier: 'deep', escalation: null }]);
  assert.equal(sends[0].mode, 'edit', 'The server makes the planning run read-only; your own access setting is sent unchanged.');
  assert.equal(ui.$('message-input').value, '', 'Once drafting starts, the message box is cleared.');
  assert.equal(ui.window.relayBoard.asking().draft, true, 'The next Plan message can also draft changes.');

  // While it plans: the card, the thread and What's next say so, and queued messages wait for the plan.
  const label = () => ui.$('messages').querySelector('#message-plan-prompt').querySelector('.message-orchestrate-label').textContent;
  Object.assign(conversation, { status: 'running', queue: [{ id: 'q1', text: 'Then tidy the README', provider: 'codex', mode: 'edit', approvalPolicy: 'ask' }] });
  conversation.messages.push({ id: 'plan-prompt', role: 'user', text: 'Add a list of saved items', provider: 'codex', runId: 'plan-1', orchestrationId: 'plan-1', createdAt: planAt }, { id: 'plan-reply', role: 'assistant', text: JSON.stringify({ summary: 'Route, then page.', steps: planSteps() }), provider: 'codex', runId: 'plan-1', orchestrationId: 'plan-1', status: 'complete', createdAt: planAt });
  conversation.orchestrations = [draftPlan({ status: 'planning', summary: '', steps: [], revision: 0 })];
  await ui.window.relayUI.refresh(); await flush();
  // The Plan says it's drafting, with Stop, and no second draft can start.
  assert.match(ui.$('board-drafts').textContent, /^Drafting cards…They’ll appear here to accept or discard\./);
  assert.equal(ui.$('board-drafts').querySelectorAll('button').find(button => button.textContent === 'Stop')?.getAttribute('aria-label'), 'Stop drafting cards');
  await openCompose(ui);
  assert(composeBody(ui).textContent.includes('An agent is drafting cards now.'));
  ui.$('open-plan').click(); await flush();
  ui.window.relayAgents.open(); await flush();
  const activityText = () => ui.$('agents-activity').textContent.replace(/\s+/g, ' ');
  assert.equal(ui.window.relayFlow.view(), 'normal', 'Exit Plan leaves the Plan for Normal.');
  assert.equal(label(), 'Orchestrate · planning the steps');
  assert.match(ui.$('messages').querySelector('#message-plan-reply').querySelector('.message-text').textContent, /^Planning the steps…/);
  assert.equal(ui.$('orchestration-title').textContent, 'Plan · Planning…');
  assert.equal(ui.$('orchestration-status').textContent, 'Codex · gpt-6.1-sol is planning the steps, read-only. Nothing from this plan runs until you approve it.');
  assert.equal(ui.$('orchestration-queue').textContent, '1 queued message waits until you approve or discard this plan.');
  assert.deepEqual(['orchestration-discard', 'orchestration-again', 'orchestration-write'].map(id => ui.$(id).hidden), [true, true, true], 'A plan being made is stopped with Stop, like any run.');
  assert.match(activityText(), /Drafting a plan.*Its cards show on the Plan when they’re ready/);
  assert.match(activityText(), /1 message queued after this/);
  assert.deepEqual([ui.$('open-plan').dataset.state, ui.$('open-plan-state').textContent], ['planning', 'Planning…']);

  // The plan arrives.
  Object.assign(conversation, { status: 'complete', lastRun: { id: 'plan-1', provider: 'codex', purpose: 'plan', status: 'complete' } });
  Object.assign(conversation.orchestrations[0], { status: 'draft', summary: 'Route, then page.', steps: planSteps(), revision: 1 });
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(label(), 'Orchestrate · planned', 'The label says planning only while it lasts.');
  const reply = ui.$('messages').querySelector('#message-plan-reply');
  assert.match(reply.querySelector('.message-text').textContent, /^Proposed a plan of 2 steps: Route, then page\./, 'The thread shows what was proposed, not the raw reply.');
  assert.equal(reply.querySelector('details').querySelector('pre').textContent, JSON.stringify({ summary: 'Route, then page.', steps: planSteps() }));
  assert.equal(ui.$('orchestration-card').hidden, false);
  assert.equal(reply.querySelectorAll('button').find(button => button.textContent === 'View plan')?.textContent, 'View plan', 'The planner’s message opens the plan.');
  assert.match(activityText(), /A plan of 2 steps is waiting\. Nothing from it runs until you approve it\.Open plan/);
  assert.doesNotMatch(activityText(), /Describe what you want/);
  assert.equal(ui.$('continuation').hidden, true);
  // A change to the plan alone, saved from another window, shows there too.
  Object.assign(conversation.orchestrations[0], { steps: planSteps().slice(0, 1), revision: 2 });
  await ui.window.relayUI.refresh(); await flush();
  assert.match(activityText(), /A plan of 1 step is waiting\./);
  // A reply that wasn't a plan.
  Object.assign(conversation.orchestrations[0], { status: 'unstructured', summary: 'The planner’s reply could not be read as a plan.', steps: [] });
  conversation.queue = [];
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(label(), 'Orchestrate · not planned');
  const failed = ui.$('messages').querySelector('#message-plan-reply'), buttons = failed.querySelectorAll('button').map(button => button.textContent);
  assert.ok(buttons.includes('Try again') && !buttons.includes('View plan'), 'A plan that wasn’t taken offers to try again, not an empty plan to view.');
  assert.equal(ui.$('orchestration-title').textContent, 'Plan · Not ready');
  // It shows on the Plan, beside the cards you have, not in an empty plan window.
  assert.match(activityText(), /drafted cards couldn’t be used, so nothing was added to the Plan\. Draft again or dismiss it there\.Open the Plan/);
  assert.doesNotMatch(activityText(), /Open plan/);
  assert.equal(ui.$('orchestration-queue').hidden, true);
  assert.equal(ui.$('open-plan').dataset.state, 'none', 'The Plan button speaks for the Plan’s cards; this plan made none.');
});

test('The plan card shows each step as one row that opens to edit it, with the worst case and the actions pinned below the steps', async () => {
  const ui = await orchestrateBrowser(), conversation = ui.canonical.get('project-one'), { actions } = planRoutes(ui, conversation);
  Object.assign(conversation, { routing: { mode: 'smart', allowApi: false, check: true }, orchestrations: [draftPlan()] });
  await ui.window.relayUI.refresh(); await flush();
  const rows = () => stepRows(ui), error = () => ui.$('orchestration-error');
  assert.equal(ui.$('orchestration-title').textContent, 'Plan · 2 steps');
  assert.equal(ui.$('orchestration-summary').textContent, 'Route, then page.');
  // The worst case and the actions are the Plan view's footer, below the chart; Add step is in its header.
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), view = html.slice(html.indexOf('<dialog id="plan-view"'), html.indexOf('</dialog>', html.indexOf('<dialog id="plan-view"')));
  const head = view.slice(0, view.indexOf('class="plan-view-main"')), foot = view.slice(view.indexOf('id="plan-view-foot-slot"'));
  assert(head.includes('id="orchestration-add"'), 'Add step is in the view’s header.');
  for (const id of ['orchestration-review', 'orchestration-cost', 'orchestration-queue', 'orchestration-error', 'orchestration-confirm', 'orchestration-discard', 'orchestration-again', 'orchestration-write', 'orchestration-revert', 'orchestration-save']) assert(foot.includes(`id="${id}"`), `${id} is pinned below the chart.`);
  const css = fs.readFileSync(new URL('../public/orchestration.css', import.meta.url), 'utf8');
  assert.match(css, /\.orchestration-foot \{[^}]*flex: none;/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, 'Colours come from the theme tokens.');

  // One dense row each: number, title, tier, and the agent and model routing chose.
  assert.deepEqual(rows().map(row => row.querySelector('.orchestration-step-number').textContent), ['1', '2']);
  assert.deepEqual(rows().map(row => row.querySelector('.orchestration-step-name').textContent), ['Add the API route', 'Show the items']);
  assert.deepEqual(rows().map(row => row.querySelector('.orchestration-step-tier').getAttribute('aria-label')), ['Standard step', 'Light step']);
  assert.deepEqual(rows().map(row => row.querySelector('.orchestration-step-tier').querySelectorAll('i').filter(bar => bar.className === 'on').length), [2, 1], 'The tier reads like the effort bars in the message box.');
  assert.deepEqual(rows().map(row => row.querySelector('.orchestration-step-route').textContent), ['Auto: Codex · Model One · Low effort', 'Auto: Codex · Model One · Low effort'], 'Each step is routed on its own tier; Model One has no medium effort.');
  assert.equal(rows()[0].querySelector('.orchestration-step-route').querySelector('.agent-icon').className, 'agent-icon codex');
  assert.deepEqual(rows().map(row => row.querySelector('.orchestration-step-detail').hidden), [true, true], 'Rows start closed.');
  assert.deepEqual(rows()[1].querySelectorAll('.orchestration-step-after').map(chip => chip.textContent), ['After step 1']);
  for (const control of ['up', 'down', 'remove']) {
    const button = rows()[1].querySelector(`.orchestration-step-${control}`);
    assert.equal(button.textContent, '', 'Icons, like the message box, not text arrows.'); assert(button.classList.contains('icon-button')); assert.match(button.getAttribute('aria-label'), /step 2/);
  }
  // An untouched draft still has its actions.
  assert.deepEqual(['orchestration-discard', 'orchestration-again', 'orchestration-revert', 'orchestration-save', 'orchestration-write'].map(id => ui.$(id).hidden), [false, false, true, true, true]);
  assert.equal(ui.$('orchestration-cost').textContent, 'Worst case 5 runs: 2 steps, a retry each if the tests fail, and 1 review. Planning used 1 run.');
  assert.equal(ui.$('orchestration-queue').hidden, true, 'Nothing is queued.');
  conversation.queue = [{ id: 'q1', text: 'One', provider: 'codex', mode: 'edit', approvalPolicy: 'ask' }, { id: 'q2', text: 'Two', provider: 'codex', mode: 'edit', approvalPolicy: 'ask' }];
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('orchestration-queue').hidden, false); assert.equal(ui.$('orchestration-queue').textContent, '2 queued messages wait until you approve or discard this plan.');
  // Review first defers the tests to the review, so no step is retried.
  ui.state().status.verificationCadence = 'review-first'; ui.window.dispatchEvent(new UIEvent('relay-state')); await flush();
  assert.equal(ui.$('orchestration-cost').textContent, 'Worst case 3 runs: 2 steps and 1 review. Planning used 1 run.');
  ui.state().status.verificationCadence = 'as-needed'; ui.window.dispatchEvent(new UIEvent('relay-state')); await flush();
  conversation.routing.check = false; await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('orchestration-cost').textContent, 'Worst case 3 runs: 2 steps and 1 review. Planning used 1 run.', 'Without Check with tests no step is retried.');
  conversation.routing.check = true; await ui.window.relayUI.refresh(); await flush();

  // A row opens to edit its title, instructions, files, tier, agent and the steps it waits for.
  let row = await expandStep(ui, 0);
  assert.equal(row.querySelector('.orchestration-step-detail').hidden, false); assert.equal(row.querySelector('.orchestration-step-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(row.querySelector('.orchestration-step-title').value, 'Add the API route'); assert.equal(row.querySelector('.orchestration-step-instructions').value, 'Add GET /api/items.'); assert.equal(row.querySelector('.orchestration-step-files').value, 'src/server.mjs');
  assert.deepEqual(row.querySelectorAll('.orchestration-tier-option').map(button => [button.dataset.tier, button.getAttribute('aria-pressed')]), [['light', 'false'], ['standard', 'true'], ['deep', 'false']]);
  assert.deepEqual(row.querySelectorAll('.orchestration-agent-option').map(button => [button.dataset.provider, button.textContent, button.getAttribute('aria-pressed')]), [['', 'Auto', 'true'], ['codex', 'Codex', 'false'], ['claude', 'Claude', 'false'], ['gemini', 'Gemini', 'false']]);
  assert.equal(row.querySelectorAll('.orchestration-after-option').length, 0, 'The first step can’t wait for another.');
  typeInto(row.querySelector('.orchestration-step-title'), 'Add the items route'); await flush();
  assert.equal(rows()[0].querySelector('.orchestration-step-name').textContent, 'Add the items route');
  option(rows()[0], '.orchestration-tier-option', 'tier', 'deep').click(); await flush();
  assert.equal(option(rows()[0], '.orchestration-tier-option', 'tier', 'deep').getAttribute('aria-pressed'), 'true');
  assert.equal(rows()[0].querySelector('.orchestration-step-route').textContent, 'Auto: Codex · Model One · High effort');
  assert.equal(rows()[0].querySelector('.orchestration-step-tier').getAttribute('aria-label'), 'Deep step');
  row = await expandStep(ui, 1);
  option(row, '.orchestration-agent-option', 'provider', 'claude').click(); await flush();
  assert.equal(rows()[1].querySelector('.orchestration-step-route').textContent, 'Claude · Model One · Low effort');
  assert.equal(rows()[1].querySelector('.orchestration-step-route').querySelector('.agent-icon').className, 'agent-icon claude');
  assert.deepEqual(['orchestration-revert', 'orchestration-save'].map(id => ui.$(id).hidden), [false, false]);
  ui.$('orchestration-add').click(); await flush();
  assert.equal(rows().length, 3); assert.equal(rows()[2].querySelector('.orchestration-step-detail').hidden, false, 'A new step opens to be written.');
  assert.equal(ui.$('orchestration-save').disabled, true, 'A new step needs a title and instructions first.'); assert.match(error().textContent, /Give step 3 a title/);
  typeInto(rows()[2].querySelector('.orchestration-step-title'), 'Document it');
  typeInto(rows()[2].querySelector('.orchestration-step-instructions'), 'Describe the route in the README.'); await flush();
  assert.equal(ui.$('orchestration-save').disabled, false);
  typeInto(rows()[2].querySelector('.orchestration-step-files'), Array.from({ length: 13 }, (_, index) => `file${index}.js`).join(', ')); await flush();
  assert.match(error().textContent, /List at most 12 files/); assert.equal(ui.$('orchestration-save').disabled, true);
  typeInto(rows()[2].querySelector('.orchestration-step-files'), ''); await flush();
  assert.equal(ui.$('orchestration-save').disabled, false);
  // An open row picks which earlier steps it waits for.
  assert.deepEqual(rows()[2].querySelectorAll('.orchestration-after-option').map(button => [button.dataset.step, button.textContent, button.getAttribute('aria-pressed')]), [['s1', 'Step 1', 'false'], ['s2', 'Step 2', 'false']]);
  option(rows()[2], '.orchestration-after-option', 'step', 's2').click(); await flush();
  assert.deepEqual(rows()[2].querySelectorAll('.orchestration-step-after').map(chip => chip.textContent), ['After step 2']);
  option(rows()[2], '.orchestration-after-option', 'step', 's2').click(); await flush();
  assert.equal(option(rows()[2], '.orchestration-after-option', 'step', 's2').getAttribute('aria-pressed'), 'false', 'Picking it again lets it go.');
  option(rows()[2], '.orchestration-after-option', 'step', 's1').click(); await flush();
  assert.equal(option(rows()[2], '.orchestration-after-option', 'step', 's1').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(rows()[2].querySelectorAll('.orchestration-step-after').map(chip => chip.textContent), ['After step 1']);
  // Moving a step above one it waits for is caught, and the chip in its row clears it.
  rows()[1].querySelector('.orchestration-step-up').click(); await flush();
  assert.equal(error().textContent, 'Step 1 can only wait for an earlier step. Remove “After step 2” from it, or move it back.'); assert.equal(ui.$('orchestration-save').disabled, true);
  const chip = rows()[0].querySelector('.orchestration-step-after');
  assert.equal(chip.getAttribute('aria-invalid'), 'true'); assert.equal(chip.getAttribute('aria-label'), 'Remove “After step 2” from step 1');
  chip.click(); await flush();
  assert.equal(error().hidden, true); assert.equal(rows()[0].querySelector('.orchestration-step-after'), null); assert.equal(ui.$('orchestration-save').disabled, false);
  ui.$('orchestration-review').checked = false; ui.fire('orchestration-review', 'change'); await flush();
  assert.equal(ui.$('orchestration-cost').textContent, 'Worst case 6 runs: 3 steps and a retry each if the tests fail. Planning used 1 run.');
  ui.$('orchestration-save').click(); await flush(); await flush();
  const [first, second] = planSteps();
  assert.deepEqual(actions.at(-1), { action: 'update', id: 'plan-1', revision: 1, review: false, steps: [
    { ...second, dependsOn: [], agent: { provider: 'claude', model: null, effort: null } },
    { ...first, title: 'Add the items route', tier: 'deep' },
    { id: 's3', title: 'Document it', instructions: 'Describe the route in the README.', files: [], tier: 'standard', dependsOn: ['s1'], agent: null, role: 'builder', artifact: null, check: null, skills: [] }] });
  assert.equal(ui.$('orchestration-save').hidden, true); assert.equal(ui.$('orchestration-title').textContent, 'Plan · 3 steps');
  assert.deepEqual(rows().map(row => row.querySelector('.orchestration-step-detail').hidden), [false, false, false], 'Saving keeps open rows open.');

  // Another window saves a newer version: an untouched card shows it.
  const server = conversation.orchestrations[0];
  Object.assign(server, { steps: server.steps.map((item, index) => index === 2 ? { ...item, title: 'Document the route' } : item), revision: server.revision + 1 });
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(rows()[2].querySelector('.orchestration-step-title').value, 'Document the route');
  // With changes of its own, the card keeps them and says what happened; saving then brings in the newer version.
  typeInto(rows()[2].querySelector('.orchestration-step-title'), 'Document it here');
  Object.assign(server, { steps: server.steps.map((item, index) => index === 2 ? { ...item, title: 'Document the API' } : item), revision: server.revision + 1 });
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(rows()[2].querySelector('.orchestration-step-title').value, 'Document it here');
  assert.equal(ui.$('orchestration-status').textContent, 'This plan changed in another window. Revert to see the latest version.');
  ui.$('orchestration-save').click(); await flush(); await flush();
  assert.equal(rows()[2].querySelector('.orchestration-step-title').value, 'Document the API');
  assert.equal(error().textContent, 'This plan changed in another window. Your view now shows the latest version.');
  // Removing a step also removes what waited for it; Revert puts it back.
  rows()[1].querySelector('.orchestration-step-remove').click(); await flush();
  assert.equal(rows().length, 2); assert.equal(error().hidden, true); assert.equal(rows()[1].querySelector('.orchestration-step-after'), null);
  ui.$('orchestration-revert').click(); await flush();
  assert.equal(rows().length, 3); assert.deepEqual(rows()[2].querySelectorAll('.orchestration-step-after').map(item => item.textContent), ['After step 2']); assert.equal(ui.$('orchestration-save').hidden, true);
  // A step added after a removal gets an id of its own, and a plan has at most five steps.
  rows()[0].querySelector('.orchestration-step-remove').click(); await flush();
  for (let added = 0; added < 3; added++) {
    assert.equal(ui.$('orchestration-add').disabled, false); ui.$('orchestration-add').click(); await flush();
    const row = rows().at(-1); typeInto(row.querySelector('.orchestration-step-title'), `Extra ${added + 1}`); typeInto(row.querySelector('.orchestration-step-instructions'), 'More work.'); await flush();
  }
  assert.equal(rows().length, 5); assert.equal(ui.$('orchestration-add').disabled, true);
  ui.$('orchestration-save').click(); await flush(); await flush();
  assert.deepEqual(actions.at(-1).steps.map(item => item.id), ['s1', 's3', 's4', 's5', 's6']);
  ui.$('orchestration-discard').click(); await flush(); await flush();
  assert.deepEqual(actions.at(-1), { action: 'discard', id: 'plan-1' }); assert.equal(ui.$('orchestration-card').hidden, true);
});

test('Plan again plans the same message and files again, never Continue, and a plan with unsaved edits is replaced only when you say so', async () => {
  const ui = await orchestrateBrowser(), conversation = ui.canonical.get('project-one'), { actions, sends } = planRoutes(ui, conversation, { lost: 1 });
  const attachment = { id: 'file-1', name: 'sketch.png', kind: 'image', type: 'image/png', size: 10 };
  Object.assign(conversation, { routing: { mode: 'smart', allowApi: false, check: false }, status: 'incomplete', lastRun: { id: 'plan-1', provider: 'codex', purpose: 'plan', status: 'failed', errorCategory: 'quota' },
    orchestrations: [draftPlan({ status: 'failed', summary: 'Codex reached a usage limit while planning.', steps: [], revision: 0 })] });
  conversation.messages.push({ id: 'plan-prompt', role: 'user', text: 'Add a list of saved items', provider: 'codex', runId: 'plan-1', orchestrationId: 'plan-1', attachments: [attachment], createdAt: planAt },
    { id: 'plan-error', role: 'error', text: 'Codex reached a usage limit.', provider: 'codex', runId: 'plan-1', createdAt: planAt });
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('continuation').hidden, true, 'Continuing a planning run would do the work with the conversation’s own access.');
  assert.equal(ui.$('orchestration-title').textContent, 'Plan · Not ready'); assert.equal(ui.$('orchestration-status').textContent, 'Codex reached a usage limit while planning.');
  assert.deepEqual(['orchestration-again', 'orchestration-write', 'orchestration-discard', 'orchestration-save'].map(id => ui.$(id).hidden), [false, false, false, true]);
  ui.$('message-input').value = 'Something else I was writing'; ui.fire('message-input', 'input');
  // Review after, on for the message you're writing, belongs to that message and doesn't stop Plan again.
  ui.window.relayAutomaticReview = { submission: () => ({ folderIds: [] }), accepted() {}, render() {} };
  ui.$('orchestration-again').click(); await flush(); await flush();
  delete ui.window.relayAutomaticReview;
  assert.equal(sends.length, 1); assert.equal(sends[0].automaticReview, undefined);
  // Its response was lost, so Retry sends the same Plan again, not the message box's draft.
  ui.$('notice-retry').click(); await flush(); await flush();
  assert.equal(sends.length, 2); assert.deepEqual(sends[1], sends[0]);
  assert.deepEqual([sends[0].orchestrate, sends[0].text, sends[0].attachments, sends[0].routing], [true, 'Add a list of saved items', ['file-1'], { mode: 'smart', reason: 'Plans the steps', tier: 'deep', escalation: null }], 'Routing chooses the planner again, with the files the message had.');
  assert.equal(ui.$('message-input').value, 'Something else I was writing', 'Your draft stays as it was.');
  // A plan you haven't changed is replaced without asking.
  Object.assign(conversation, { status: 'complete', lastRun: { id: 'plan-1', provider: 'codex', purpose: 'plan', status: 'complete' }, orchestrations: [draftPlan()] });
  conversation.messages = conversation.messages.filter(message => message.id !== 'plan-error');
  await ui.window.relayUI.refresh(); await flush();
  ui.$('orchestration-again').click(); await flush(); await flush();
  assert.equal(sends.length, 3); assert.equal(ui.$('orchestration-confirm').hidden, true);
  // With unsaved edits, the card asks first: for Plan again and for a new draft from the Plan.
  typeInto((await expandStep(ui, 0)).querySelector('.orchestration-step-title'), 'Add the items route'); await flush();
  ui.$('orchestration-again').click(); await flush(); await flush();
  assert.equal(sends.length, 3); assert.equal(ui.$('orchestration-confirm').hidden, false);
  assert.equal(ui.$('orchestration-confirm-text').textContent, 'A new plan replaces this one and your unsaved changes.');
  assert.equal(ui.$('orchestration-actions').hidden, true, 'The card’s own actions wait for the answer.');
  ui.$('orchestration-confirm-no').click(); await flush();
  assert.equal(ui.$('orchestration-confirm').hidden, true); assert.equal(sends.length, 3); assert.equal(ui.$('orchestration-actions').hidden, false);
  assert.equal(stepRows(ui)[0].querySelector('.orchestration-step-title').value, 'Add the items route', 'Keep editing keeps the edits.');
  await draftFromPlan(ui, 'Plan the settings page instead');
  assert.equal(sends.length, 3); assert.equal(ui.$('orchestration-confirm').hidden, false);
  ui.$('orchestration-confirm-yes').click(); await flush(); await flush(); await flush();
  assert.equal(sends.length, 4); assert.deepEqual([sends[3].orchestrate, sends[3].text], [true, 'Plan the settings page instead']);
  assert.equal(ui.$('orchestration-confirm').hidden, true); assert.equal(actions.length, 0);
  assert.equal(ui.$('message-input').value, '', 'The message box sent what it drafted from.');
});

test('Draft with an agent drafts only from the main conversation with a connected agent, and says why not otherwise', async () => {
  const ui = await orchestrateBrowser(), sends = [];
  ui.setIntercept((request, next) => { if (request.path.endsWith('/messages')) { sends.push(clone(request.body)); return response({ runId: 'run-1', requestId: request.body.requestId }, 202); }
    return planBoardRoute(request) || next(); });
  ui.canonical.get('project-one').routing = { mode: 'smart', allowApi: false, check: false }; await ui.window.relayUI.refresh(); await flush();
  await openCompose(ui);
  ui.$('message-input').value = 'Build a safe checkout flow'; ui.fire('message-input', 'input');
  const page = ui.window.relayUI.getState(), redraw = async () => { ui.window.dispatchEvent(new UIEvent('relay-state')); await flush(); };
  page.taskId = 'parallel'; await redraw();
  assert.equal(ui.$('composer').classList.contains('plan-asking'), false, 'Another task’s chat is an ordinary chat: nothing from the Plan goes with it.');
  assert.equal(ui.window.relayOrchestration.cannotDraft(), 'Open the Plan chat to draft cards. A card’s task doesn’t draft plans.');
  page.taskId = null; page.localSelections['project-one'] = { model: 'fixture-local:8b' }; await redraw();
  assert(composeBody(ui).textContent.includes('A local model is chosen in the message box.'));
  ui.fire('composer', 'submit'); await flush(); await flush();
  assert.equal(sends.length, 0); assert.match(ui.$('notice-text').textContent, /A local model is chosen in the message box\./, 'Send says why, in the chat.');
  assert.equal(ui.$('message-input').value, 'Build a safe checkout flow', 'What you wrote stays.');
  delete page.localSelections['project-one']; await redraw();
  assert.equal(composeBody(ui).querySelector('.plan-context-blocked'), null, 'Nothing stops drafting now.');
  // A brief or spec attached to the message goes with the planning run.
  let accepted = null;
  ui.window.relayFiles = { ids: () => ['b'.repeat(64)], uploading: () => false, take: () => [], giveBack() {}, renderMessageAttachments() {}, accepted: (projectId, ids) => { accepted = ids; } };
  ui.fire('composer', 'submit'); await flush(); await flush(); await flush();
  assert.equal(sends.length, 1);
  assert.deepEqual([sends[0].orchestrate, sends[0].text, sends[0].attachments], [true, 'Build a safe checkout flow', ['b'.repeat(64)]]);
  assert.deepEqual([...accepted], ['b'.repeat(64)], 'The brief went with it.');
});

test('Continue after a stop is never planned, and Draft with an agent waits until the stopped work is settled', async () => {
  const ui = await orchestrateBrowser(), conversation = ui.canonical.get('project-one');
  Object.assign(conversation, { routing: { mode: 'smart', allowApi: false, check: false }, status: 'incomplete', lastRun: { provider: 'codex', errorCategory: 'quota' } });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('message-input').value = 'Plan the next part'; ui.fire('message-input', 'input');
  assert.equal(ui.$('continuation').hidden, false, 'An ordinary run that stopped can be continued.');
  ui.$('continue-button').click(); await flush();
  const continuation = ui.requests.filter(request => request.path.endsWith('/continue'));
  assert.equal(continuation.length, 1); assert.equal(continuation[0].body.orchestrate, undefined);
});

test('Orchestrate plans only with an agent that has a read-only mode: Gemini CLI can, Gemini through Antigravity can’t', async () => {
  const ui = await orchestrateBrowser({ moreProjects: true, providers: { codex: { available: false }, claude: { available: false }, gemini: { available: true } }, authenticated: { codex: false, claude: false, gemini: true }, billingSource: { gemini: 'subscription' } }), sends = [];
  let account = null;
  ui.setIntercept((request, next) => {
    if (request.path === '/api/providers/gemini/account' && account) return response(account);
    if (request.path.endsWith('/messages')) { sends.push(clone(request.body)); return response({ runId: 'run-1', requestId: request.body.requestId }, 202); }
    return planBoardRoute(request) || next();
  });
  await ui.window.relayUI.selectProject('project-two'); await flush();
  ui.canonical.get('project-two').routing = { mode: 'smart', allowApi: false, check: false }; await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.window.relayUI.routeFor('Add a list of saved items', 0, null, { plan: true })?.provider, 'gemini', 'Gemini CLI reads with restricted tools, so it can plan.');
  account = { installed: true, available: true, authenticated: true, authMode: 'google-oauth', source: 'antigravity-acp', capabilities: { additionalDirectories: true, readOnly: 'unavailable' }, billingSource: 'subscription', usage: 'unknown' };
  await ui.window.relayUI.refreshAccounts({ force: true }); await flush();
  ui.$('message-input').value = 'Add a list of saved items'; ui.fire('message-input', 'input');
  assert.equal(ui.window.relayUI.routeFor('Add a list of saved items', 0)?.provider, 'gemini', 'Antigravity still takes an ordinary message.');
  await draftFromPlan(ui, 'Add a list of saved items');
  assert.equal(sends.length, 0); assert.match(ui.$('notice-text').textContent, /no connected agent/, 'The reason shows in the chat beside the Plan.');
});

// The plan's total (#84): planning and every step's task, with tokens a run didn't report left out rather than zero.
test('The Plan view sums up what the whole plan used, saying when tokens went unreported', async () => {
  const ui = await orchestrateBrowser(), text = ui.window.relayPlanView.usageText;
  const usage = (input, output, runs, runsWithTokens = runs) => ({ input, output, cacheWrite: null, runs, runsWithTokens, partialRuns: 0 });
  const total = { planned: true, steps: 3, runs: 5, workingMs: 14 * 60000, usage: usage(380000, 32000, 5), roles: { planning: { usage: usage(20000, 4600, 1) } }, tests: { passed: 2, failed: 1, unverified: 0 } };
  assert.equal(text(total), 'Used so far: planning and 3 steps · 5 runs · 14 min working · 412k new tokens (planning 6%) · tests passed on 2 of 3 steps.');
  assert.equal(text({ ...total, usage: usage(380000, 32000, 5, 4), tests: { passed: 3, failed: 0, unverified: 0 } }), 'Used so far: planning and 3 steps · 5 runs · 14 min working · at least 412k new tokens (planning 6%) · tests passed on every step.');
  assert.equal(text({ ...total, planned: false, roles: {}, usage: usage(null, null, 3, 0) }), 'Used so far: 3 steps · 5 runs · 14 min working · tokens not reported · tests passed on 2 of 3 steps.');
  assert.equal(text({ planned: true, steps: 0, runs: 0 }), '', 'Nothing has run yet, so there is nothing to show.');
});

// The Plan view (#97): the plan as a chart, full window. Cards sit in columns by what they wait for, or by phase; a card
// opens in a drawer with the same editor as the panel, the panel's footer moves into the view, and a running plan shows
// each step's task.
test('The Plan view shows a plan as a chart and an outline, edits the same draft, and follows a running plan', async () => {
  const ui = await orchestrateBrowser(), conversation = ui.canonical.get('project-one'), { actions } = planRoutes(ui, conversation);
  const steps = [...planSteps(), { id: 's3', title: 'Test the list', instructions: 'Run the tests.', files: [], tier: 'light', dependsOn: ['s1'], agent: null, role: 'qa' }];
  Object.assign(conversation, { routing: { mode: 'smart', allowApi: false, check: false }, orchestrations: [draftPlan({ steps })] });
  await ui.window.relayUI.refresh(); await flush();
  const dialog = ui.$('plan-view'), chart = ui.$('plan-view-chart');
  // A plan made before One Plan (#162) opens in its own view, from its card, the thread or the Plan.
  ui.window.relayPlanView.open(); await flush();
  assert.equal(dialog.open, true);
  assert.equal(ui.$('plan-view-title').textContent, 'Plan · 3 steps');
  assert.equal(ui.$('plan-view-summary').textContent, 'Route, then page.');
  const names = () => chart.querySelectorAll('.plan-column-name').map(item => item.textContent);
  const columnSteps = () => chart.querySelectorAll('.plan-column').map(column => column.querySelectorAll('.plan-node').map(item => item.dataset.step));
  assert.deepEqual(names(), ['First', 'Second'], 'Without phases, a column per wait.');
  assert.deepEqual(columnSteps(), [['s1'], ['s2', 's3']]);
  assert.match(chart.querySelector('.plan-node').getAttribute('aria-label'), /^Step 1, Builder: Add the API route\. Starts first\./);
  assert.match(chart.querySelectorAll('.plan-node')[2].getAttribute('aria-label'), /^Step 3, QA: Test the list\. After step 1\./);
  assert.deepEqual(['plan-view-foot-slot', 'plan-view-modes', 'orchestration-add', 'plan-empty'].map(id => ui.$(id).hidden), [false, false, false, true]);

  // A card opens in the drawer; editing it changes the same draft the panel saves.
  chart.querySelectorAll('.plan-node')[1].click(); await flush();
  assert.equal(ui.$('plan-view-drawer').hidden, false);
  assert.equal(ui.$('plan-view-drawer-title').textContent, 'Step 2');
  const title = ui.$('plan-view-drawer-body').querySelector('.orchestration-step-title');
  typeInto(title, 'Show the saved items'); await flush();
  assert.equal(ui.$('plan-view-drawer-body').querySelector('.orchestration-step-title'), title, 'Typing keeps the same field.');
  assert.equal(chart.querySelectorAll('.plan-node')[1].querySelector('.plan-node-title').textContent, 'Show the saved items');
  assert.equal(ui.$('orchestration-save').hidden, false);
  option(ui.$('plan-view-drawer-body'), '.orchestration-after-option', 'step', 's1').click(); await flush();
  assert.deepEqual(columnSteps(), [['s1', 's2'], ['s3']], 'Removing a wait moves the card.');
  ui.$('orchestration-save').click(); await flush();
  assert.equal(actions.at(-1).action, 'update');
  assert.deepEqual(actions.at(-1).steps.map(step => [step.title, step.dependsOn]), [['Add the API route', []], ['Show the saved items', []], ['Test the list', ['s1']]]);

  // Add step opens the new step in the drawer.
  ui.$('orchestration-add').click(); await flush();
  assert.equal(ui.$('plan-view-drawer-title').textContent, 'Step 4');
  assert.equal(ui.$('orchestration-save').hidden, false);
  ui.$('orchestration-revert').click(); await flush();
  assert.equal(ui.$('plan-view-drawer').hidden, true, 'The reverted step is gone, and so is its drawer.');

  // The outline lists the same steps, grouped the same way.
  ui.$('plan-view-outline-mode').click(); await flush();
  assert.equal(chart.hidden, true); assert.equal(ui.$('plan-view-outline').hidden, false);
  assert.deepEqual(ui.$('plan-view-outline').querySelectorAll('.plan-outline-meta').map(item => item.textContent.split(' · ').slice(0, 2).join(' · ')), ['Builder · starts first', 'Builder · starts first', 'QA · after step 1']);
  ui.$('plan-view-chart-mode').click(); await flush();

  // Phases, where the plan has them, name the columns; a step without one stays in the phase before it.
  conversation.orchestrations[0].steps = conversation.orchestrations[0].steps.map((step, index) => ({ ...step, ...(index === 0 ? { phase: 'Contract' } : index === 1 ? { phase: 'Build' } : {}) }));
  conversation.orchestrations[0].revision++;
  await ui.window.relayUI.refresh(); await flush();
  assert.deepEqual(names(), ['Contract', 'Build']); assert.deepEqual(columnSteps(), [['s1'], ['s2', 's3']]);

  // Running: each card shows its step's task, and the drawer opens the task.
  const ids = ['s1', 's2', 's3'], task = (n, status, extra = {}) => ({ id: `task-${n}`, title: `${n}. Step`, status, provider: 'codex', folderId: 'one', folderName: 'one', plan: { id: 'plan-1', stepId: ids[n - 1], number: n }, ...extra });
  Object.assign(conversation.orchestrations[0], { status: 'running', tasks: { s1: 'task-1', s2: 'task-2', s3: 'task-3' } });
  conversation.parallelTasks = [task(1, 'complete'), task(2, 'running'), task(3, 'waiting', { reason: 'Waiting for “1. Step”.' })];
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(dialog.open, true, 'The view stays open as the plan starts.');
  assert.deepEqual(chart.querySelectorAll('.plan-node').map(item => [item.dataset.status, item.querySelector('.plan-node-state').textContent]), [['complete', 'Finished'], ['running', 'Working'], ['waiting', 'Waiting']]);
  assert.equal(ui.$('orchestration-stop').hidden, false, 'Stop is in the view’s footer.');
  chart.querySelectorAll('.plan-node')[2].click(); await flush();
  assert.equal(ui.$('plan-view-drawer-title').textContent, 'Step 3 · Waiting');
  assert.match(ui.$('plan-view-drawer-body').textContent, /Why it waits/);
  assert.equal(ui.$('plan-view-drawer-body').querySelector('.orchestration-step-title'), null, 'A running step is not edited.');

  ui.$('plan-view-close').click(); await flush();
  assert.equal(dialog.open, false);

  // A plan that is closed closes the view with it. With no plan, the view says how to start one and writes one by hand.
  ui.window.relayPlanView.open(); await flush();
  conversation.orchestrations[0].status = 'closed';
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(dialog.open, false, 'The view closes with its plan.');
  assert.deepEqual([ui.$('open-plan').dataset.state, ui.$('open-plan-state').hidden], ['none', true]);
  ui.$('message-input').value = 'Add a saved items export';
  ui.window.relayPlanView.open(); await flush();
  assert.equal(dialog.open, true);
  assert.equal(ui.$('plan-view-title').textContent, 'Plan');
  assert.deepEqual(['plan-empty', 'plan-view-foot-slot', 'plan-view-modes', 'orchestration-add', 'plan-view-chart'].map(id => ui.$(id).hidden), [false, true, true, true, true]);
  assert.equal(ui.$('plan-empty-goal').value, 'Add a saved items export', 'It starts from the message being written.');
  // Writing one by hand is a card on the Plan now (#162).
  const before = actions.length;
  ui.$('plan-panel-write').click(); await flush();
  assert.equal(actions.length, before); assert.equal(dialog.open, false); assert.equal(ui.window.relayBoard.isOpen(), true);
});

// Run as tasks (#108): a saved plan runs with exactly the agents its rows show, then the card follows each step's task.
test('Run as tasks sends the agents the plan shows, then the card follows each step and closes as one plan', async () => {
  const ui = await orchestrateBrowser(), conversation = ui.canonical.get('project-one'), { actions } = planRoutes(ui, conversation);
  ui.window.relayPlanView.open(); await flush();
  Object.assign(conversation, { routing: { mode: 'smart', allowApi: false, check: false }, orchestrations: [draftPlan()] });
  await ui.window.relayUI.refresh(); await flush();
  const run = ui.$('orchestration-run'), ids = conversation.orchestrations[0].steps.map(step => step.id);
  assert.equal(run.hidden, false);
  assert.match(ui.$('orchestration-run-note').textContent, /own task, with the agent shown and this conversation’s access/);
  if (!ui.$('orchestration-folder-option').hidden) {
    assert.equal(run.disabled, true, 'With several folders, the steps need a folder first.');
    const select = ui.$('orchestration-folder'); select.value = select.querySelectorAll('option')[1].value; select.dispatchEvent(new UIEvent('change')); await flush();
  }
  assert.equal(run.disabled, false);
  run.click(); await flush();
  const sent = actions.at(-1);
  assert.equal(sent.action, 'run'); assert.equal(sent.id, 'plan-1'); assert.equal(sent.revision, 1);
  assert.deepEqual(Object.keys(sent.assignments), ids);
  assert.ok(Object.values(sent.assignments).every(pick => pick.provider === 'codex' && pick.model === 'gpt-6.1-sol'), JSON.stringify(sent.assignments));
  assert.ok(sent.folderId);

  // Running: one row per step with its task's state; Stop for the plan, no editing.
  const task = (n, status, extra = {}) => ({ id: `task-${n}`, title: `${n}. Step`, status, provider: 'codex', folderId: sent.folderId, folderName: 'one', plan: { id: 'plan-1', stepId: ids[n - 1], number: n }, ...extra });
  Object.assign(conversation.orchestrations[0], { status: 'running', tasks: { [ids[0]]: 'task-1', [ids[1]]: 'task-2' } });
  conversation.parallelTasks = [task(1, 'running'), task(2, 'waiting', { reason: 'Waiting for “1. Step”.' })];
  await ui.window.relayUI.refresh(); await flush();
  const progress = () => ui.$('orchestration-progress').querySelectorAll('.orchestration-progress-state').map(item => item.textContent);
  assert.equal(ui.$('orchestration-title').textContent, 'Plan · Running · 0 of 2 done');
  assert.deepEqual(progress(), ['Working', 'Waiting']);
  assert.equal(ui.$('orchestration-progress').querySelector('.orchestration-progress-reason').textContent, 'Waiting for “1. Step”.');
  assert.deepEqual(['orchestration-stop', 'orchestration-close', 'orchestration-run', 'orchestration-discard', 'orchestration-steps'].map(id => ui.$(id).hidden), [false, true, true, true, true]);
  ui.$('orchestration-stop').click(); await flush();
  assert.deepEqual([actions.at(-1).action, actions.at(-1).id], ['stop', 'plan-1']);

  conversation.parallelTasks = [task(1, 'complete'), task(2, 'complete')];
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('orchestration-title').textContent, 'Plan · Finished · 2 of 2 done');
  assert.deepEqual([ui.$('orchestration-stop').hidden, ui.$('orchestration-close').hidden], [true, false]);
  ui.$('orchestration-close').click(); await flush();
  assert.equal(actions.at(-1).action, 'close');
});

// A plan's group in the task list (#108): where it stands, folded into one row once it has ended, with its total and Close.
test('a plan’s group shows its progress, folds with its total once it ends and closes as one', async () => {
  const ui = await orchestrateBrowser(), conversation = ui.canonical.get('project-one'), actions = [];
  const plan = { ...draftPlan(), status: 'running', summary: 'Checkout rewrite' }, ids = plan.steps.map(step => step.id);
  const task = (n, status, extra = {}) => ({ id: `task-${n}`, title: `${n}. Step`, status, provider: 'codex', folderId: 'one', folderName: 'one', plan: { id: plan.id, stepId: ids[n - 1], number: n }, ...extra });
  let ledgerAsks = 0;
  ui.setIntercept((request, next) => {
    if (request.path.endsWith('/orchestration')) { actions.push(clone(request.body)); return response(conversation); }
    if (request.path === '/api/ledger') { ledgerAsks++; return response({ runs: [], tasks: [], plans: [{ id: plan.id, steps: 2, runs: 3, workingMs: 750000, usage: { runs: 3, runsWithTokens: 3, partialRuns: 0, input: 200000, output: 40000, cacheWrite: 100000, cacheRead: null } }] }); }
    return next();
  });
  Object.assign(conversation, { orchestrations: [plan], parallelTasks: [task(1, 'running'), task(2, 'waiting')] });
  await ui.window.relayUI.refresh(); await flush();
  const group = () => ui.$('task-list').querySelector('.task-group-holder'), steps = () => ui.$('task-list').querySelectorAll('.task-row-step').length;
  assert.equal(group().querySelector('.task-group-title').textContent, 'Plan · Checkout rewrite');
  assert.equal(group().querySelector('.task-group-side').textContent, '0 of 2 done');
  assert.equal(group().dataset.status, 'running');
  assert.equal(steps(), 2, 'A running plan shows its steps.');
  assert.equal(group().querySelector('.task-group-close'), null, 'Nothing closes while a step works.');
  assert.equal(ledgerAsks, 0, 'No usage is asked for until the plan ends.');

  // One step finished in its own copy and waits for review: the group stays open, and can't close yet.
  conversation.parallelTasks = [task(1, 'complete', { hasWorktree: true }), task(2, 'failed')];
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(group().querySelector('.task-group-side').textContent, '1 didn’t finish');
  assert.equal(steps(), 2, 'A step that needs you keeps the group open.');
  assert.equal(group().querySelector('.task-group-close'), null, 'A step left to merge keeps the plan open.');
  assert.equal(ledgerAsks, 1, 'An ended plan asks for its total once.');

  // Everything ended and merged: it folds into one row, with the whole plan's total, and Close closes the plan.
  conversation.parallelTasks = [task(1, 'integrated'), task(2, 'complete')];
  await ui.window.relayUI.refresh(); await flush(); await flush();
  assert.equal(group().querySelector('.task-group-side').textContent, 'Finished');
  assert.equal(group().dataset.status, 'done');
  assert.equal(group().querySelector('.task-group').getAttribute('aria-expanded'), 'false');
  assert.equal(steps(), 0, 'An ended plan that needs nothing folds into one row.');
  assert.equal(ledgerAsks, 2, 'And again when a step’s state changes.');
  assert.equal(group().querySelector('.task-group-total').textContent, '2 steps · 12m 30s · 340k new tokens');
  group().querySelector('.task-group').click(); await flush();
  assert.equal(steps(), 2, 'A click opens it again.');
  assert.equal(group().querySelector('.task-group-close').title, 'Remove plan from list');
  const sentBefore = actions.length; let planAsked = []; ui.window.confirm = text => { planAsked.push(text); return false; };
  group().querySelector('.task-group-close').click(); await flush();
  assert.match(planAsked[0], /^Remove the plan “Checkout rewrite” and its 2 steps from the task list\?/);
  assert.equal(actions.length, sentBefore, 'Saying no keeps the plan.');
  ui.window.confirm = () => true;
  group().querySelector('.task-group-close').click(); await flush();
  assert.deepEqual([actions.at(-1).action, actions.at(-1).id], ['close', plan.id]);

  // Folded by hand while a step needs review, the row still says so.
  conversation.parallelTasks = [task(1, 'complete', { hasWorktree: true }), task(2, 'complete')];
  await ui.window.relayUI.refresh(); await flush();
  group().querySelector('.task-group').click(); await flush();
  assert.equal(steps(), 0); assert.equal(group().querySelector('.task-row-badge').textContent, '1');
});

test('a restore can also rewind the conversation, and folded messages show as one line in the chat', async () => {
  const ui = await browser({ insights: true, agentsUI: true, rewindUI: true, moreProjects: true });
  const id = '22222222-2222-4222-8222-222222222222', target = { kind: 'checkpoint', id, phase: 'before' };
  const conversation = ui.canonical.get('project-one');
  const entry = { id, kind: 'run', provider: 'codex', prompt: 'Try the zebra layout', at: '2026-11-10T08:00:00Z', status: 'complete', files: 1, checkpoints: [{ target, available: true }] };
  let body = null;
  ui.setIntercept((request, next) => {
    if (request.path === '/api/checkpoints') return response({ entries: [entry] });
    if (request.path === '/api/checkpoints/preview') return response({ target, digest: 'd', provider: 'codex', prompt: entry.prompt, files: [], conversation: { available: true, count: 3, returnsPrompt: true } });
    if (request.path === '/api/checkpoints/apply') { body = request.body; return response({ conversation: { id: 'fold', count: 3, prompt: 'Try the zebra layout' } }); }
    return next();
  });
  ui.window.relayUI.showSidePanel('timeline'); await flush();
  ui.$('timeline-content').querySelector('.timeline-details').querySelector('.checkpoint-actions').querySelector('button').click(); await flush();
  assert.equal(ui.$('rewind-conversation').hidden, false);
  assert.match(ui.$('rewind-conversation-detail').textContent, /3 later messages are folded away.*fresh session.*prompt goes back in the message box/);
  assert.equal(ui.$('confirm-rewind').disabled, true, 'Files already match, so nothing happens until the conversation is chosen.');
  const box = ui.$('rewind-conversation-check'); box.checked = true; box.dispatchEvent(new UIEvent('change')); await flush();
  assert.equal(ui.$('confirm-rewind').textContent, 'Rewind conversation');
  assert.match(ui.$('rewind-summary').textContent, /Only the conversation goes back/);
  ui.$('message-input').value = '';
  ui.$('confirm-rewind').click(); await flush();
  assert.deepEqual(body, { target, digest: 'd', conversation: { count: 3 } });
  assert.equal(ui.$('message-input').value, 'Try the zebra layout', 'The rewound prompt is back, ready to edit.');

  conversation.messages = [
    { id: 'm1', role: 'user', text: 'Keep this', provider: 'codex', seq: 1 },
    { id: 'm2', role: 'user', text: 'Try the zebra layout', provider: 'codex', seq: 9, rewound: 'fold' },
    { id: 'm3', role: 'assistant', text: 'Zebra done', provider: 'codex', seq: 9, rewound: 'fold' },
    { id: 'm4', role: 'system', text: 'Rewound the conversation.', provider: 'codex', seq: 10 },
  ];
  conversation.checkpointRevision = 9;
  await ui.window.relayUI.refresh(); await flush();
  const transcript = () => ui.$('messages').textContent;
  assert.match(transcript(), /Keep this/); assert.doesNotMatch(transcript(), /Zebra done/);
  const fold = ui.$('messages').querySelector('.messages-rewound');
  assert.match(fold.textContent, /2 messages rewound/);
  fold.querySelector('button').click(); await flush();
  assert.match(transcript(), /Zebra done/);
  assert(ui.$('messages').querySelectorAll('.message-rewound').length >= 2, 'Shown folded messages are dimmed.');
  ui.$('messages').querySelector('.messages-rewound').querySelector('button').click(); await flush();
  assert.doesNotMatch(transcript(), /Zebra done/);
});

test('Settings, the composer and the model picker use the interface language, and General offers each language with a catalog (#27)', async () => {
  const messages = { 'Keep awake': 'Mantener activo', Send: 'Enviar', 'Describe the task or ask a question…': 'Describe la tarea o haz una pregunta…', Language: 'Idioma',
    'Same as the computer ({language})': 'Igual que el ordenador ({language})', 'Use {agent} for your next message': 'Usar {agent} para el próximo mensaje', 'When something happens': 'Cuando pasa algo' };
  const ui = await browser({ workbench: true, desktop: true, alertsUI: true, locale: { language: 'es', messages } });
  const languages = [{ id: 'en', name: 'English', direction: 'ltr' }, { id: 'es', name: 'Español', direction: 'ltr' }];
  const every = { attention: true, finished: true, stopped: true }, alerts = { banner: { on: true, ...every, panel: false }, sound: { on: false, ...every, volume: 70, background: false }, bounce: { on: true, ...every }, badge: { on: true, ...every }, phone: { on: true, ...every }, statusItem: true };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/notifications') return response(alerts);
    const result = next();
    return request.path === '/api/preferences' && request.method === 'GET' ? Promise.resolve(result).then(async answer => response({ ...await answer.json(), languages, activeLanguage: 'es' })) : result;
  });
  assert.equal(ui.$('message-input').placeholder, 'Describe la tarea o haz una pregunta…');
  assert.equal(ui.$('send-button').firstElementChild.textContent, 'Enviar');
  assert.equal(ui.$('select-claude').title, 'Usar Claude para el próximo mensaje');
  await ui.window.relaySettings.open('general'); await flush();
  const page = name => ui.$('settings-content').querySelectorAll('.settings-page').find(section => section.dataset.page === name);
  const labels = name => page(name).querySelectorAll('.settings-row-label').map(label => label.textContent);
  assert.deepEqual(labels('general'), ['Export task usage', 'Mantener activo', 'Idioma'], 'A text without a translation stays English.');
  assert(page('alerts').querySelectorAll('h3').some(heading => heading.textContent === 'Cuando pasa algo'), 'Pages other modules draw are translated too.');
  // Following the computer names the language that gives; each language is listed by its own name.
  const select = ui.$('settings-language');
  assert.deepEqual(select.querySelectorAll('option').map(option => [option.value, option.textContent]), [['system', 'Igual que el ordenador (Español)'], ['en', 'English'], ['es', 'Español']]);
  assert.equal(select.value, 'system');
  let reloads = 0; ui.window.location = { reload: () => { reloads++; } };
  select.value = 'en'; ui.fire('settings-language', 'change'); await flush();
  assert(ui.requests.some(request => request.path === '/api/preferences' && request.method === 'POST' && request.body?.language === 'en'));
  assert.equal(reloads, 1, 'The window reloads in the chosen language.');
});

test('General has no language choice while English is the only language (#27)', async () => {
  const ui = await browser({ workbench: true, desktop: true });
  await ui.window.relaySettings.open('general'); await flush();
  assert.equal(ui.$('settings-language'), null);
  assert.equal(ui.$('settings-content').querySelectorAll('.settings-row-label').some(label => label.textContent === 'Language'), false);
});

// #10: after applying a friend's patch, the review offers the project's own Test command, names the patched files that
// decide what it runs, and offers Undo this patch when the latest run failed.
test('Run tests on an applied patch confirms the saved command and offers undo after a failure', async () => {
  const ui = await browser({ workbench: true }), reply = data => ({ ok: true, status: 200, text: async () => JSON.stringify(data), json: async () => clone(data) });
  const record = { id: 'sol-1', handoffId: 'req-1', status: 'applied', receivedAt: '2026-11-10T10:00:00.000Z', verification: [], solution: { explanation: 'Fix the parser', assumptions: [], verification: [], integrity: 'x', patch: { files: [{ path: 'package.json' }, { path: 'src/parse.js' }] } } };
  const command = { id: 'test', name: 'Test', command: 'npm test', folderId: 'f1', directory: '', folder: 'throughline' };
  let plan = { status: 'ready', command, files: [{ path: 'package.json', reason: 'decides what the command runs' }], elsewhere: [], covers: true, running: null, results: [] };
  const posts = [];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/sharing/config') return reply({ baseUrl: null });
    if (request.path === '/api/collaboration/handoffs') return reply([]);
    if (request.path === '/api/collaboration/solutions') return reply([record]);
    if (request.path === '/api/collaboration/solutions/sol-1/preview') return reply({ status: 'applied', files: [{ path: 'package.json', operation: 'replace', diff: '+ x' }], conflicts: [], application: { status: 'applied' } });
    if (request.path === '/api/collaboration/solutions/sol-1/tests' && request.method === 'GET') return reply(plan);
    if (request.path === '/api/collaboration/solutions/sol-1/tests') { posts.push(request.body); plan = { ...plan, status: 'running', running: { startedAt: '2026-11-10T10:05:00.000Z' } }; return reply({ status: 'running' }); }
    return next();
  });
  ui.window.relayFriend.open('solutions'); await flush();
  ui.findButton('Review changes').click(); await flush();
  const section = () => ui.document.querySelectorAll('.solution-tests')[0];
  assert.match(section().textContent, /npm test/);
  assert.match(section().textContent, /Test · runs in throughline/);
  assert.match(section().textContent, /package\.json · decides what the command runs/);
  ui.findButton('Run tests').click(); await flush();
  assert.equal(posts.length, 0, 'nothing runs before the box is checked');
  assert.match(ui.$('workbench-error').textContent, /Check the box/);
  ui.labelledInput('I read those files').checked = true;
  ui.findButton('Run tests').click(); await flush();
  assert.deepEqual(clone(posts), [{ reviewed: true, command: { id: 'test', command: 'npm test', folderId: 'f1', directory: '' } }]);
  assert.ok(ui.findButton('Stop'));
  plan = { ...plan, status: 'ready', running: null, results: [{ source: 'tests', status: 'failed', passed: false, command: 'npm test', folder: 'throughline', durationMs: 4200, exitCode: 1, output: '1 failing', completedAt: '2026-11-10T10:05:04.000Z' }] };
  ui.runTimers(); await flush(); await flush();
  assert.match(section().textContent, /Failed/);
  assert.match(section().textContent, /exit code 1/);
  assert.ok(ui.findButton('Undo this patch'));
  assert.ok(ui.findButton('Run tests again'));
  const text = section().textContent; assert.ok(text.indexOf('Undo this patch') < text.indexOf('End of the output'), 'Undo sits above the output');
  assert.ok(text.indexOf('Failed') < text.indexOf('I read those files'), 'the latest result comes before the next run');
});

test('a card face keeps * and _ inside inline code and drops Markdown markers that only format (#168)', async () => {
  const ui = await browser({ boardUI: true, wide: true });
  const notes = '## Math\n> Use `multiply(a, b) { return a * b; }` and `snake_case_name`, with **bold** and _slanted_ words.';
  const board = { revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }], limits: {}, cards: [
    { id: 'a0000000-0000-4000-8000-000000000001', title: 'Multiply', column: 'backlog', notes, priority: 'normal', agent: null, folderId: 'frontend', dependsOn: [], checks: [], revision: 1, order: 1, attempts: [] },
    { id: 'a0000000-0000-4000-8000-000000000002', title: 'Rename', column: 'backlog', notes: 'Rename `oldName` > `newName`, then run `npm test` # and ship\n> after a quote', priority: 'normal', agent: null, folderId: 'frontend', dependsOn: [], checks: [], revision: 1, order: 2, attempts: [] },
  ] };
  ui.setIntercept((request, next) => request.path === '/api/board' ? response(board) : next());
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  const [gist, renamed] = ui.$('board-columns').querySelectorAll('.board-card-notes').map(item => item.textContent);
  assert.equal(gist, 'Math Use multiply(a, b) { return a * b; } and snake_case_name, with bold and slanted words.');
  // A > or # after a code span partway along a line is text, not a quote or heading, so the words either side stay apart.
  assert.equal(renamed, 'Rename oldName > newName, then run npm test # and ship after a quote');
});

test('the Plan drawer keeps Tab inside a card dialog, focuses a control that works on a working card, and gives focus back to what opened it (#176)', async () => {
  const ui = await browser({ boardUI: true, wide: true });
  const ids = { ready: 'b0000000-0000-4000-8000-000000000001', busy: 'b0000000-0000-4000-8000-000000000002' };
  const card = (id, title, column, extra = {}) => ({ id, title, column, notes: '', priority: 'normal', agent: { provider: 'codex', model: null, effort: null }, folderId: 'frontend', dependsOn: [], checks: [], revision: 1, order: 1, attempts: [], ...extra });
  const board = { revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }], limits: {}, cards: [
    card(ids.ready, 'Agree the API', 'ready', { at: { x: 0, y: 0 } }),
    card(ids.busy, 'Speed up search', 'doing', { at: { x: 400, y: 0 }, taskState: { id: 't1', status: 'running', provider: 'codex' } }),
  ] };
  ui.setIntercept((request, next) => request.path === '/api/board' ? response(board) : next());
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  const drawer = ui.$('board-drawer'), close = ui.$('board-drawer-close');
  // This test page builds each element on its own, so put the drawer's parts inside it as the real page has them.
  drawer.append(ui.$('board-drawer-body'), close);
  const tab = shiftKey => { const event = new UIEvent('keydown', { key: 'Tab', shiftKey }); drawer.dispatchEvent(event); return event; };
  const enabled = node => node && !node.disabled && drawer.contains(node);
  const faceOf = id => ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === id);
  // A working card has disabled fields: focus lands on a control that takes it.
  faceOf(ids.busy).click(); await flush();
  assert.equal(drawer.getAttribute('aria-modal'), 'true');
  assert.ok(enabled(ui.document.activeElement), 'Opening a working card focuses an enabled control in the drawer.');
  // Tab wraps from the last control to the first, and Shift+Tab from the first to the last.
  close.focus();
  const wrapped = tab(false);
  assert.equal(wrapped.defaultPrevented, true);
  const first = ui.document.activeElement;
  assert.ok(enabled(first) && first !== close, 'Tab from the last control goes to the first one inside the drawer.');
  assert.equal(tab(true).defaultPrevented, true);
  assert.equal(ui.document.activeElement, close, 'Shift+Tab from the first control goes to the last.');
  assert.equal(tab(false).defaultPrevented, true);
  // Closing the card returns focus to it.
  close.click(); await flush();
  assert.equal(ui.document.activeElement, faceOf(ids.busy));
  // New card, Run Ready cards and Schedules move focus in and give it back to their button.
  for (const [button, title] of [['board-new', /^New card/], ['board-run-ready', /^Run Ready cards$/], ['board-schedules', /^Schedules$/]]) {
    const opener = ui.$(button); opener.focus(); opener.click(); await flush();
    assert.match(ui.$('board-drawer-title').textContent, title);
    assert.ok(drawer.contains(ui.document.activeElement), `${button} moves focus into the drawer.`);
    close.click(); await flush();
    assert.equal(ui.document.activeElement, opener, `Closing the drawer returns focus to ${button}.`);
  }
  // Escape closes it the same way.
  const run = ui.$('board-run-ready'); run.focus(); run.click(); await flush();
  ui.$('board-view').dispatchEvent(new UIEvent('keydown', { key: 'Escape' })); await flush();
  assert.equal(ui.document.activeElement, run);
});

test('the Plan drawer’s Test command field does not assume an npm project (#174)', async () => {
  const ui = await browser({ boardUI: true, wide: true });
  const id = 'b0000000-0000-4000-8000-000000000001';
  const board = { revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'docs', name: 'Docs' }], limits: {}, cards: [
    { id, title: 'Write the guide', column: 'ready', notes: '', priority: 'normal', agent: { provider: 'codex', model: null, effort: null }, folderId: 'docs', dependsOn: [], checks: [], revision: 1, order: 1, attempts: [] },
  ] };
  ui.setIntercept((request, next) => request.path === '/api/board' ? response(board) : next());
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === id).click(); await flush();
  const field = ui.$('board-drawer-body').querySelectorAll('input').find(input => input.getAttribute('aria-label') === 'Test command');
  assert.ok(field, 'The card drawer has a Test command field.');
  assert.doesNotMatch(field.placeholder, /npm/, 'A workspace with no package.json is not told to run npm.');
  assert.equal(field.placeholder, 'For example, make test or pytest');
  assert.equal(field.value, '', 'Leaving it empty still falls back to the command marked in Run.');
});

test('a Plan card built on a contract or schema that changed says so, names the card that changed it and offers Check again (#89)', async () => {
  const ui = await browser({ boardUI: true, wide: true }), posted = [];
  const ids = { contract: 'c0000000-0000-4000-8000-000000000001', schema: 'c0000000-0000-4000-8000-000000000002', ui: 'c0000000-0000-4000-8000-000000000003', api: 'c0000000-0000-4000-8000-000000000004', merged: 'c0000000-0000-4000-8000-000000000005', fresh: 'c0000000-0000-4000-8000-000000000006', kept: 'c0000000-0000-4000-8000-000000000007', copy: 'c0000000-0000-4000-8000-000000000008' };
  const card = (id, title, column, extra = {}) => ({ id, title, column, notes: '', priority: 'normal', agent: { provider: 'codex', model: null, effort: null }, folderId: 'app', dependsOn: [], checks: [], revision: 1, order: 1, attempts: [], ...extra });
  const passed = { result: { status: 'complete', summary: 'Built it.', files: 2, tests: 'passed' } };
  const board = { revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'app', name: 'App' }], limits: {}, cards: [
    card(ids.contract, 'Agree the promo API', 'review', { role: 'backend', artifact: 'contract', revision: 2, ...passed, taskState: { id: 't1', status: 'complete', tests: 'passed', provider: 'codex' } }),
    card(ids.schema, 'Add the promo table', 'done', { role: 'database', artifact: 'schema', ...passed, taskState: { id: 't2', status: 'complete', tests: 'passed', provider: 'codex' } }),
    card(ids.ui, 'Build the promo field', 'review', { role: 'frontend', dependsOn: [ids.contract], ...passed, needsRecheck: true, invalidatedBy: { cardId: ids.contract, kind: 'contract', revision: '2' }, taskState: { id: 't3', status: 'complete', tests: 'passed', provider: 'codex' } }),
    card(ids.api, 'Serve promo codes', 'done', { role: 'backend', dependsOn: [ids.schema], ...passed, needsRecheck: true, invalidatedBy: { cardId: ids.schema, kind: 'schema', revision: 'r2' }, taskState: { id: 't4', status: 'complete', tests: 'passed', provider: 'codex' } }),
    card(ids.merged, 'Store redemptions', 'done', { role: 'backend', dependsOn: [ids.schema], result: { ...passed.result, status: 'integrated' }, needsRecheck: true, invalidatedBy: { cardId: ids.schema, kind: 'schema', revision: 'r2' }, taskState: { id: 't5', status: 'integrated', provider: 'codex' } }),
    card(ids.fresh, 'Show the discount', 'done', { role: 'frontend', dependsOn: [ids.contract], ...passed, taskState: { id: 't6', status: 'complete', tests: 'passed', provider: 'codex' } }),
    card(ids.kept, 'Log redemptions', 'done', { role: 'backend', dependsOn: [ids.schema], ...passed, needsRecheck: true, invalidatedBy: { cardId: ids.schema, kind: 'schema', revision: 'r2' }, taskState: { id: 't7', status: 'kept', provider: 'codex' } }),
    card(ids.copy, 'Validate the code', 'review', { role: 'backend', dependsOn: [ids.contract], ...passed, needsRecheck: true, invalidatedBy: { cardId: ids.contract, kind: 'contract', revision: '2' }, taskState: { id: 't8', status: 'complete', tests: 'passed', hasWorktree: true, copyFiles: 3, provider: 'codex' } }),
  ] };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response(board);
    if (request.path.startsWith('/api/board/')) { posted.push(request.path); return response({ board, card: board.cards[0] }); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  const face = id => ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === id);
  const badge = id => face(id).querySelector('.board-card-state');
  // The mark replaces Tests passed in Review and shows on an accepted card, in the attention tone; a card without it is unchanged.
  for (const id of [ids.ui, ids.api, ids.merged, ids.kept]) { assert.equal(badge(id)?.textContent, 'Needs another check'); assert.equal(badge(id).dataset.tone, 'attention'); }
  assert.equal(badge(ids.fresh), null, 'An accepted card that nothing changed under has no status in Columns.');
  assert.equal(badge(ids.copy)?.textContent, 'Merge first', 'Changes still in its own copy are merged first.');
  assert.notEqual(badge(ids.contract)?.textContent, 'Needs another check', 'The card that changed isn’t marked itself.');
  const drawer = () => ui.$('board-drawer-body'), action = text => [...(ui.$('board-drawer-actions')?.querySelectorAll('button') || []), ...drawer().querySelectorAll('button')].find(item => item.textContent === text);
  const note = () => drawer().querySelector('.board-recheck')?.textContent || '';
  // In Review: names the contract card, and Check again is offered though its tests had passed.
  face(ids.ui).click(); await flush();
  assert.equal(note(), '“Agree the promo API” changed its contract after this card was built on it. Check it again: its tests passing clears this. Or send it back to run it again.');
  action('Check again').click(); await flush();
  assert.equal(posted.at(-1), `/api/board/cards/${ids.ui}/recheck`);
  // Accepted, and finished in place: checked again where it is, without reopening it.
  face(ids.api).click(); await flush();
  assert.equal(note(), '“Add the promo table” changed its schema after this card was built on it. Check it again: its tests passing clears this. Or reopen it and run it again.');
  assert.ok(action('Reopen'));
  action('Check again').click(); await flush();
  assert.equal(posted.at(-1), `/api/board/cards/${ids.api}/recheck`);
  // Merged from its own copy: its changes are in the folder, so it is checked there too.
  face(ids.merged).click(); await flush();
  assert.match(note(), /Check it again: its tests passing clears this\. Or reopen it and run it again\.$/);
  action('Check again').click(); await flush();
  assert.equal(posted.at(-1), `/api/board/cards/${ids.merged}/recheck`);
  // Kept as a branch: its changes aren't in the folder, so it says to run it again.
  face(ids.kept).click(); await flush();
  assert.equal(note(), '“Add the promo table” changed its schema after this card was built on it. Reopen it and run it again on the new schema.');
  assert.equal(action('Check again'), undefined);
  // Still in its own copy: it is merged first, then checked.
  face(ids.copy).click(); await flush();
  assert.equal(note(), '“Agree the promo API” changed its contract after this card was built on it. Review and merge it first, then check it again.');
  assert.equal(action('Check again'), undefined); assert.ok(action('Review and merge'));
  // An accepted card with nothing changed under it offers no Check again.
  face(ids.fresh).click(); await flush();
  assert.equal(note(), ''); assert.equal(action('Check again'), undefined);
});

test('the board shows a workspace’s cards in five columns, runs exactly the cards chosen and leaves accepting to you (#132)', async () => {
  const ui = await browser({ boardUI: true, wide: true }), posted = [];
  const card = (id, title, column, extra = {}) => ({ id, title, column, notes: '', priority: 'normal', agent: { provider: 'codex', model: null, effort: null }, folderId: 'frontend', dependsOn: [], checks: [], revision: 1, order: 1, attempts: [], ...extra });
  const ids = { idea: 'a0000000-0000-4000-8000-000000000001', first: 'a0000000-0000-4000-8000-000000000002', second: 'a0000000-0000-4000-8000-000000000003', blank: 'a0000000-0000-4000-8000-000000000004', copy: 'a0000000-0000-4000-8000-000000000005', working: 'a0000000-0000-4000-8000-000000000006' };
  let board = { revision: 3, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }, { id: 'backend', name: 'Backend' }], limits: { title: 200, notes: 20000, check: 300, checks: 20 }, cards: [
    card(ids.idea, 'An idea for later', 'backlog', { agent: null }),
    card(ids.first, 'Move the templates', 'ready'),
    card(ids.second, 'Add a reset link', 'ready', { priority: 'high', agent: { provider: 'claude', model: null, effort: null }, dependsOn: [ids.first], checks: [{ text: 'Tests pass', done: false }] }),
    card(ids.blank, 'No agent yet', 'ready', { agent: null, reason: 'Stopped before it finished.' }),
    card(ids.working, 'Speed up search', 'doing', { taskState: { id: 't1', status: 'running', approvals: 1, provider: 'codex' } }),
    card(ids.copy, 'Fix the footer', 'review', { result: { status: 'complete', summary: 'Moved it.', files: 2, tests: 'passed', inCopy: true }, taskState: { id: 't2', status: 'complete', hasWorktree: true, provider: 'codex' } }),
  ] };
  let refuseRun = false;
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') { assert.equal(request.params.projectId, 'project-one', 'The board is the selected workspace’s.'); return response(board); }
    if (request.path === '/api/board/run' && refuseRun) { refuseRun = false; posted.push({ path: request.path, body: request.body }); return response({ error: 'Codex has reached its usage limit for now.' }, 409); }
    if (request.path.startsWith('/api/board/')) { posted.push({ path: request.path, body: request.body }); return response(request.path === '/api/board/cards' ? { card: card('a0000000-0000-4000-8000-000000000009', request.body.title, request.body.column, { agent: request.body.agent }), board } : { board, card: board.cards[0] }, request.path === '/api/board/cards' ? 201 : 200); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
assert.equal(ui.$('open-plan').disabled, false); assert.equal(ui.$('open-plan-state').textContent, '1', 'The Plan button says how many cards wait for you in Review.');
  ui.$('open-plan').click(); await flush();
  assert.equal(ui.window.relayBoard.isOpen(), true);
  const columns = ui.$('board-columns').children;
  assert.deepEqual(columns.map(column => column.dataset.column), ['backlog', 'ready', 'doing', 'review', 'done']);
  assert.deepEqual(columns.map(column => column.querySelectorAll('.board-card').length), [1, 3, 1, 1, 0]);
  assert.match(columns[4].textContent, /Work you accepted/, 'An empty column says what it’s for.');
  const find = id => ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === id);
  assert.match(find(ids.idea).textContent, /No agent yet/, 'A card without an agent says so; nothing defaults to Auto.');
  assert.match(find(ids.second).textContent, /0\/1/); assert.match(find(ids.second).textContent, /Move the templates/);
  assert.match(find(ids.blank).textContent, /Stopped before it finished/, 'A card back in Ready says why.');
  assert.match(find(ids.working).textContent, /Needs you/, 'A card whose task waits for an approval says so.');
  assert.match(find(ids.copy).textContent, /Merge first/);
  const drawer = () => ui.$('board-drawer-body'), action = text => [...(ui.$('board-drawer-actions')?.querySelectorAll('button') || []), ...ui.$('board-drawer-body').querySelectorAll('button')].find(item => item.textContent === text);
  // A card in Review whose work is still in its own copy can't be accepted until it's merged.
  find(ids.copy).click(); await flush();
  assert.equal(ui.$('board-drawer').hidden, false); assert.deepEqual(drawer().querySelector('.board-result-facts').children.map(item => item.textContent), ['2 files changed', 'Tests passed', 'In its own copy, not merged yet']); assert.match(drawer().textContent, /Moved it\./);
  assert.equal(action('Accept').disabled, true); assert.ok(action('Review and merge'));
  let reviewed = null; ui.window.relayTaskThreads = { ...ui.window.relayTaskThreads, review: id => { reviewed = id; } }; action('Review and merge').click(); await flush(); assert.equal(reviewed, 't2');
  // Running one Ready card runs exactly that card.
  find(ids.first).click(); await flush();
  // A Run the app refuses says why inside the open card, and drawing the card again doesn't wipe it.
  refuseRun = true; action('Run').click(); await flush();
  assert.equal(ui.$('board-drawer').hidden, false);
  assert.equal(ui.$('board-drawer-error').hidden, false, 'The reason a card didn’t run stays in view.');
  assert.equal(ui.$('board-drawer-error').textContent, 'Codex has reached its usage limit for now.');
  action('Run').click(); await flush();
  assert.equal(ui.$('board-drawer-error').hidden, true, 'A Run that goes ahead clears it.');
  // A card with its own agent needs no Auto pick (#162).
  assert.deepEqual(posted.at(-1), { path: '/api/board/run', body: { ids: [ids.first], assignments: {}, billingConfirmed: false } });
  // Starting cards follows them in Run (#191); Run Ready is Draft's.
  const toDraft = async () => { assert.equal(ui.$('board-view').dataset.mode, 'run', 'Starting cards switches to Run.'); ui.$('board-mode-draft').click(); await flush(); assert.equal(ui.$('board-view').dataset.mode, 'draft'); };
  await toDraft();
  // Run Ready: cards with an agent are ticked, one waiting for an unticked card can't run alone, one without an agent can't be ticked.
  ui.$('board-run-ready').click(); await flush();
  assert.equal(ui.$('board-drawer-title').textContent, 'Run Ready cards');
  const rows = () => drawer().querySelectorAll('.board-run-row'), tick = index => rows()[index].querySelector('input');
  assert.deepEqual(rows().map(row => tick(rows().indexOf(row)).checked), [true, true, false]);
  assert.equal(tick(2).disabled, true); assert.match(rows()[2].textContent, /Choose Auto or an agent first/);
  assert.match(drawer().textContent, /can edit files, and asks before anything that needs approval/); assert.match(drawer().textContent, /Nothing is pushed or published/);
  tick(0).checked = false; tick(0).dispatchEvent(new UIEvent('change')); await flush();
  assert.match(rows()[1].textContent, /Waits for “Move the templates”/);
  assert.equal(action('Run 1 card').getAttribute('aria-disabled'), 'true', 'A card can’t run before the card it waits for, unless they run together.');
  { const before = posted.length; action('Run 1 card').click(); await flush();
    assert.equal(posted.length, before, 'Nothing is sent for it.');
    assert.equal(ui.$('board-drawer-error').hidden, false, 'The click says why, in the panel, rather than doing nothing.');
    assert.match(ui.$('board-drawer-error').textContent, /can’t run yet\. It waits for “Move the templates”, which isn’t done/); }
  tick(0).checked = true; tick(0).dispatchEvent(new UIEvent('change')); await flush();
  action('Run 2 cards').click(); await flush();
  assert.deepEqual(posted.at(-1), { path: '/api/board/run', body: { ids: [ids.first, ids.second], assignments: {}, billingConfirmed: false } });
  await toDraft();
  // Billing up front (#108): once accounts are checked, a card whose agent bills by use says so, and running it asks once.
  const accounts = ui.window.relayUI.getState().accounts, before = posted.length;
  accounts.codex = { installed: true, authenticated: true, billingSource: 'api' }; accounts.claude = { installed: true, authenticated: true, billingSource: 'subscription' };
  let asked = []; ui.window.confirm = text => { asked.push(text); return false; };
  find(ids.first).click(); await flush();
  assert.match(find(ids.first).textContent, /Bills by use/); assert.doesNotMatch(find(ids.second).textContent, /Bills by use/, 'A subscription agent adds nothing to the card.');
  assert.match(drawer().textContent, /Codex bills your API account\. You’re asked before it runs, as it may cost money\./);
  action('Run').click(); await flush();
  assert.equal(posted.length, before, 'Saying no runs nothing.');
  assert.match(asked[0], /^Run “Move the templates” with charges\?/); assert.match(asked[0], /Codex bills your API account\. Running it may cost money\./); assert.match(asked[0], /Allow API and unconfirmed billing in Settings/);
  ui.window.confirm = text => { asked.push(text); return true; };
  action('Run').click(); await flush();
  assert.deepEqual(posted.at(-1).body, { ids: [ids.first], assignments: {}, billingConfirmed: true });
  await toDraft();
  find(ids.second).click(); await flush();
  assert.match(drawer().textContent, /Uses your Claude subscription\./);
  // Run Ready marks the card and asks once for the whole run.
  asked = []; ui.$('board-run-ready').click(); await flush();
  assert.match(rows()[0].textContent, /Bills by use/); assert.doesNotMatch(rows()[1].textContent, /Bills by use/);
  action('Run 2 cards').click(); await flush();
  assert.equal(asked.length, 1); assert.match(asked[0], /^Run “Move the templates” with charges\?/);
  assert.equal(posted.at(-1).body.billingConfirmed, true);
  await toDraft();
  // Allowed in Settings for this session: no question, and the run says yes.
  asked = []; ui.window.relayBillingConfirmed = true;
  ui.$('board-run-ready').click(); await flush();
  action('Run 2 cards').click(); await flush();
  assert.deepEqual([asked.length, posted.at(-1).body.billingConfirmed], [0, true]);
  await toDraft();
  // An unchecked account isn't guessed at.
  ui.window.relayBillingConfirmed = false; delete accounts.codex;
  find(ids.first).click(); await flush();
  assert.doesNotMatch(find(ids.first).textContent, /Bills by use|Billing not confirmed/);
  delete accounts.claude;
  // A new card: written in the drawer, with no agent unless one is chosen.
  ui.$('board-new').click(); await flush();
  assert.match(ui.$('board-drawer-title').textContent, /New card · Backlog/);
  assert.equal(action('Add card').disabled, true, 'A card needs a title.');
  const title = drawer().querySelector('.board-field-title'); title.value = 'Write the changelog'; title.dispatchEvent(new UIEvent('input'));
  assert.equal(action('Add card').disabled, false);
  action('Add card').click(); await flush();
  const made = posted.at(-1);
  assert.equal(made.path, '/api/board/cards'); assert.deepEqual([made.body.title, made.body.column, made.body.agent], ['Write the changelog', 'backlog', null]);
  ui.$('open-plan').click(); await flush();
  assert.equal(ui.window.relayBoard.isOpen(), false, 'Exit Plan leaves the Plan.');
});

// The Plan chat (#162): the Plan view's own conversation, apart from the Workspace chat, with each card's task beside it.
function planChatBrowserRoutes(ui, { answer = 'Done.' } = {}) {
  const chat = ui.canonical.get('project-one'), base = { notes: 'Make the cart page.', priority: 'normal', agent: null, auto: true, folderId: null, dependsOn: [], checks: [], revision: 1, attempts: [], subtasks: [] };
  const planTask = { id: 'plan-chat', title: 'Plan chat', purpose: 'plan-chat', status: 'complete', conversationId: 'plan-lane', folderId: 'one', folderName: 'one', mode: 'direct' };
  const cardTask = { id: 'card-task', title: 'Cart page', status: 'complete', conversationId: 'card-lane', folderId: 'one', folderName: 'one', mode: 'direct', board: { cardId: 'c2' } };
  const cards = [{ ...base, id: 'c1', title: 'Contract', column: 'ready', order: 1 },
    { ...base, id: 'c2', title: 'Cart page', column: 'review', order: 1, result: { status: 'complete', files: 0, tests: 'no-change', testsReason: 'No files were changed.', summary: 'I checked the cart.', at: '2026-11-14T10:00:00.000Z' }, taskState: { id: 'card-task', status: 'complete', conversationId: 'card-lane', provider: 'claude', model: 'claude-sonnet-5-5', approvals: 0 } }];
  const state = { opened: false, sends: [], contexts: 0, attached: [], updates: [], suggest: null, cards };
  const board = () => ({ revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [], limits: { title: 200, notes: 20000, check: 300, checks: 20 }, cards, suggest: state.suggest, chat: state.opened ? { taskId: 'plan-chat', conversationId: 'plan-lane', status: 'complete', running: false, approvals: 0 } : null });
  const lane = task => ({ ...clone(chat), id: task.conversationId, messages: [], status: 'complete', activeRun: null, task, parallelTasks: [planTask, cardTask], cursor: 0, checkpoints: {} });
  chat.parallelTasks = [planTask, cardTask];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response(board());
    if (request.path === '/api/board/chat') { state.opened = true; return response({ task: planTask, board: board() }); }
    if (request.path === '/api/board/workspace-context') { state.contexts++; return response({ attachment: { id: 'w'.repeat(64), name: 'Workspace chat.md', kind: 'text', bytes: 400 }, messages: 2 }, 201); }
    if (request.path === '/api/board/attach') { state.attached.push(clone(request.body)); return response({ attachment: { id: 'p'.repeat(64), name: 'Plan.md', kind: 'text', bytes: 3000 }, cards: 2, leftOut: 0 }, 201); }
    if (request.path === '/api/board/cards/c2/answer') return response({ text: answer });
    if (request.path === '/api/board/cards/c2/update-plan') { state.updates.push(clone(request.body)); state.suggest = { id: 'u1', kind: 'update', cardId: 'c2', cardTitle: 'Cart page', provider: request.body.provider, model: null, status: 'running', phase: 'starting', toolCount: 0 }; return response({ suggest: state.suggest, board: board() }, 202); }
    if (request.path === '/api/conversation' && request.params.task) return response(lane(request.params.task === 'plan-chat' ? planTask : cardTask));
    const sent = request.path.match(/^\/api\/conversations\/(plan-lane|card-lane)\/messages$/);
    if (sent) { state.sends.push({ lane: sent[1], ...clone(request.body) }); return response({ runId: `run-${state.sends.length}`, requestId: request.body.requestId }, 202); }
    return next();
  });
  return state;
}

test('the Plan view shows the Plan chat, not the Workspace chat, lists each card’s task beside it, and leaving goes back (#162)', async () => {
  const ui = await browser({ boardUI: true, layoutUI: true, agentsUI: true, wide: true }), state = planChatBrowserRoutes(ui);
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.state().taskId, null, 'Normal shows the Workspace chat.');
  ui.$('open-plan').click(); await flush(); await flush(); await flush();
  assert.equal(state.opened, true); assert.equal(ui.state().taskId, 'plan-chat', 'The Plan view opens the Plan chat.');
  assert.equal(ui.$('task-banner').hidden, true, 'The Plan chat needs no task banner.');
  assert.equal(ui.$('plan-chat-title'), null, 'No redundant header competes for space.');
  const tabs = () => ui.$('plan-threads').querySelectorAll('.plan-thread');
  assert.equal(ui.$('plan-threads').hidden, false);
  assert.deepEqual(tabs().map(tab => [tab.querySelector('.plan-thread-name').textContent, tab.getAttribute('aria-selected')]), [['Plan chat', 'true']], 'Draft has the Plan chat; the cards’ tasks are in Run (#191).');
  // The Plan chat isn't listed with the workspace's tasks.
  assert.doesNotMatch(ui.$('task-list').textContent, /Plan chat/);
  // A message there carries what the Workspace chat said, then the Plan.
  ui.$('message-input').value = 'What is left?'; ui.fire('message-input', 'input'); ui.fire('composer', 'submit'); await flush(); await flush(); await flush();
  assert.equal(state.sends.length, 1); assert.equal(state.sends[0].lane, 'plan-lane');
  assert.deepEqual(state.sends[0].attachments, ['w'.repeat(64), 'p'.repeat(64)]); assert.equal(state.contexts, 1);
  // A card's task opens in Run, as an ordinary chat: nothing from the Plan goes with it, and Ask and Draft step aside.
  ui.$('board-mode-run').click(); await flush(); await flush();
  assert.equal(ui.state().taskId, 'card-task'); assert.equal(ui.$('plan-chat-modes'), null);
  assert.deepEqual(tabs().map(tab => [tab.querySelector('.plan-thread-name').textContent, tab.getAttribute('aria-selected')]), [['Cart page', 'true']], 'The bar names the card whose chat this is.');
  assert.match(tabs()[0].title, /Cart page: Finished, waiting for your review/);
  assert.equal(ui.$('composer').classList.contains('plan-asking'), false);
  assert.match(ui.$('task-banner').textContent, /Card/);
  assert.equal(ui.$('task-banner').querySelector('.task-banner-back'), null, 'The thread tabs already provide navigation.');
  assert.equal(ui.$('task-banner').querySelector('.task-banner-state'), null, 'The thread tab already shows the state, and no folder name crowds the card title.');
  assert.match(ui.$('task-banner').querySelector('.task-banner-name').title, /Cart page · Finished/);
  // Leaving the Plan view goes back to the chat you were on before it.
  ui.window.relayFlow.leave(); await flush(); await flush(); await flush();
  assert.equal(ui.window.relayFlow.view(), 'normal'); assert.equal(ui.state().taskId, null);
});

test('a Plan’s work stays in the Plan: one line in Normal opens Run, which lists what started, and Draft keeps the Plan chat (#191)', async () => {
  const ui = await flowBrowser({ boardUI: true, wide: true }), state = planChatBrowserRoutes(ui);
  const chat = ui.canonical.get('project-one'), base = state.cards[0];
  chat.parallelTasks.find(task => task.id === 'card-task').cardColumn = 'review';
  // A card working that waits for an approval, and one that was stopped.
  chat.parallelTasks.push({ id: 'work-task', title: 'Checkout form', status: 'running', approvals: 1, conversationId: 'work-lane', folderId: 'one', folderName: 'one', mode: 'direct', board: { cardId: 'c3' }, cardColumn: 'doing' });
  state.cards.push({ ...base, id: 'c3', title: 'Checkout form', column: 'doing', order: 2, taskState: { id: 'work-task', status: 'running', conversationId: 'work-lane', provider: 'codex', model: null, approvals: 1 } },
    { ...base, id: 'c4', title: 'Shipping rates', column: 'ready', order: 3, reason: 'Stopped before it finished.', attempts: [{ taskId: 'gone', provider: 'claude', outcome: 'stopped' }] });
  await ui.window.relayUI.refresh(); await flush();
  // Normal: no card is listed with the workspace's tasks; one line says how the Plan stands.
  const list = ui.$('task-list');
  assert.doesNotMatch(list.textContent, /Cart page|Checkout form/, 'A card’s task isn’t listed in Normal.');
  const line = list.querySelector('.task-row-plan');
  assert.ok(line, 'One line stands for the Plan.');
  assert.equal(line.querySelector('.task-row-title').textContent, 'Plan'); assert.equal(line.querySelector('.task-row-badge').textContent, '1');
  assert.match(line.textContent, /1 needs you · 1 to review/);
  // It opens the Plan in Run, on the card that needs you, with that card's chat beside it.
  line.click(); await flush(); await flush(); await flush();
  assert.equal(ui.window.relayBoard.isOpen(), true); assert.equal(ui.$('board-view').dataset.mode, 'run');
  assert.equal(ui.state().taskId, 'work-task');
  const run = ui.$('board-run-view'), groups = () => run.querySelectorAll('.plan-run-group'), rows = kind => groups().find(group => group.dataset.kind === kind).querySelectorAll('.plan-run-item');
  assert.equal(run.hidden, false);
  assert.deepEqual(groups().map(group => group.dataset.kind), ['needs', 'stopped'], 'Only what started: the card still to plan isn’t in Run.');
  assert.deepEqual(rows('needs').map(row => row.querySelector('.plan-run-name').textContent), ['Checkout form', 'Cart page'], 'An approval comes before a card to review.');
  const chosen = () => run.querySelectorAll('.plan-run-face').find(face => face.getAttribute('aria-pressed') === 'true');
  assert.equal(chosen().dataset.runCard, 'c3');
  const acts = row => [...(row.querySelector('.plan-run-acts')?.querySelectorAll('button') || [])].map(item => item.textContent);
  assert.deepEqual(acts(rows('needs')[0]), ['Stop'], 'A working card is stopped from its row; its chat is the row itself.');
  assert.ok(acts(rows('needs')[1]).includes('Accept'));
  assert.deepEqual(acts(rows('stopped')[0]), ['Run again']); assert.match(rows('stopped')[0].textContent, /Stopped before it finished/);
  assert.equal(ui.$('board-mode-run-count').textContent, '2'); assert.equal(ui.$('board-stop-all').hidden, false);
  // Choosing another card shows its chat and where it stands.
  rows('needs')[1].querySelector('.plan-run-face').click(); await flush(); await flush(); await flush();
  assert.equal(ui.state().taskId, 'card-task'); assert.equal(chosen().dataset.runCard, 'c2');
  assert.ok(rows('needs')[1].querySelector('.plan-run-detail')?.querySelector('.board-result'), 'The chosen card shows its result.');
  // Draft has the Plan chat. A working card is locked there and is followed in Run.
  ui.$('board-mode-draft').click(); await flush(); await flush();
  assert.equal(ui.$('board-view').dataset.mode, 'draft'); assert.equal(ui.state().taskId, 'plan-chat'); assert.equal(run.hidden, true);
  ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === 'c3').click(); await flush(); await flush();
  const buttons = () => [...(ui.$('board-drawer-actions')?.querySelectorAll('button') || []), ...ui.$('board-drawer-body').querySelectorAll('button')].map(item => item.textContent);
  assert.ok(buttons().includes('Follow it in Run')); assert.ok(!buttons().includes('Stop'), 'Nothing is stopped from Draft.');
  assert.equal(ui.state().taskId, 'plan-chat', 'Opening it in Draft keeps the Plan chat.');
  assert.equal(ui.$('board-drawer-body').querySelector('.board-field-title').disabled, true);
  [...ui.$('board-drawer-actions').querySelectorAll('button')].find(item => item.textContent === 'Follow it in Run').click(); await flush(); await flush(); await flush();
  assert.equal(ui.$('board-view').dataset.mode, 'run'); assert.equal(ui.state().taskId, 'work-task'); assert.equal(chosen().dataset.runCard, 'c3');
  // Leaving goes back to the chat you were on.
  ui.window.relayFlow.leave(); await flush(); await flush(); await flush();
  assert.equal(ui.window.relayFlow.view(), 'normal'); assert.equal(ui.state().taskId, null);
});

test('a finished card’s result is headed as its own, leaves out the review verdict, and its questions are answered in its task (#162)', async () => {
  const answer = 'I checked the cart page.\n\n**Fix now**\n\n- The total rounds wrong.\n\n## Questions for you\n\n1. Should totals include tax?\n2. Keep the old `cart.js`?\n\n```json\n{"verdict": "pass"}\n```';
  const ui = await browser({ boardUI: true, layoutUI: true, wide: true }), state = planChatBrowserRoutes(ui, { answer });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush(); await flush(); await flush();
  ui.$('board-columns').querySelectorAll('.board-card').find(item => item.textContent.includes('Cart page')).click(); await flush(); await flush(); await flush();
  const body = ui.$('board-drawer-body'), result = body.querySelector('.board-result');
  assert.equal(result.getAttribute('aria-label'), 'Result of “Cart page”');
  assert.equal(result.querySelector('.board-result-title').textContent, 'Result');
  assert.match(result.querySelector('.board-result-who').textContent, /^Claude · Sonnet 5\.5 · /);
  assert.deepEqual(result.querySelector('.board-result-facts').children.map(item => item.textContent), ['No files changed', 'No changes to test']);
  assert.equal(result.querySelector('.board-result-note'), null, '“No files were changed” isn’t said twice.');
  const text = result.querySelector('.board-result-answer').textContent;
  assert.match(text, /The total rounds wrong/); assert.doesNotMatch(text, /verdict/, 'The verdict is the Plan’s, shown as the review.'); assert.doesNotMatch(text, /Should totals include tax/);
  // The card's title comes before its result, and what it was asked is folded under it.
  const order = body.querySelector('.board-card-main').children;
  assert(order.findIndex(item => item.classList.contains('board-result')) > 0); assert.equal(order.find(item => item.classList?.contains('board-asked'))?.querySelector('summary').textContent, 'What it was asked');
  const questions = result.querySelector('.board-questions');
  assert.equal(questions.querySelector('.board-questions-title').textContent, 'Claude asks');
  const asked = questions.querySelector('.board-questions-list').children.map(item => item.textContent);
  assert.equal(asked.length, 2); assert.equal(asked[0], 'Should totals include tax?'); assert.match(asked[1], /^Keep the old `?cart\.js`?\?$/);
  questions.querySelector('.board-questions-input').value = 'Yes, and no.';
  questions.querySelector('.board-questions-send').click(); await flush(); await flush(); await flush();
  assert.equal(state.sends.length, 1); assert.equal(state.sends[0].lane, 'card-lane', 'The answer goes to the card’s task.');
  assert.equal(state.sends[0].text, 'Answers to your questions:\n\n1. Should totals include tax?\n2. Keep the old `cart.js`?\n\nYes, and no.');
  assert.deepEqual(state.sends[0].attachments, [], 'Nothing from the Plan goes with it.');
  assert.equal(ui.state().taskId, 'card-task'); assert.equal(ui.$('board-drawer').hidden, true, 'The card closes, so the chat shows its task carrying on.');
});

test('a card names everyone who worked on its run: a handoff to another agent, and a move to another model of the same agent (#97, #198)', async () => {
  const ui = await browser({ boardUI: true, layoutUI: true, wide: true }), state = planChatBrowserRoutes(ui), [base, review] = state.cards;
  // Codex started it and Claude finished it after a handoff; its task is still listed with it.
  const handed = [{ provider: 'codex', model: 'gpt-6.1-sol', effort: null }, { provider: 'claude', model: 'claude-sonnet-5-5', effort: null, why: 'handoff' }];
  Object.assign(review, { agent: { provider: 'codex', model: 'gpt-6.1-sol' }, auto: false, attempts: [{ taskId: 'card-task', provider: 'claude', model: 'claude-sonnet-5-5', outcome: 'complete', endedAt: '2026-11-14T10:00:00.000Z', by: handed }] });
  review.taskState.by = handed;
  // Done, its task gone: two Gemini models, the second after the first's own weekly limit, then a follow-up on it.
  const moved = [{ provider: 'gemini', model: 'gemini-4-argon', effort: null }, { provider: 'gemini', model: 'gemini-4-neon', effort: null, why: 'model' }];
  state.cards.push({ ...base, id: 'c3', title: 'Receipt email', column: 'done', order: 1, agent: { provider: 'gemini', model: 'gemini-4-argon' }, auto: false, acceptedAt: '2026-11-14T11:00:00.000Z', result: { status: 'integrated', files: 1, at: '2026-11-14T10:30:00.000Z' },
    attempts: [{ taskId: 'gone', provider: 'gemini', model: 'gemini-4-neon', outcome: 'integrated', endedAt: '2026-11-14T10:30:00.000Z', by: moved }] });
  // One agent all along says just that, with its model.
  state.cards.push({ ...base, id: 'c4', title: 'Tax rules', column: 'done', order: 2, agent: null, auto: true, acceptedAt: '2026-11-14T11:00:00.000Z', result: { status: 'integrated', files: 1, at: '2026-11-14T10:40:00.000Z' },
    attempts: [{ taskId: 'gone-too', provider: 'claude', model: 'claude-sonnet-5-5', outcome: 'integrated', endedAt: '2026-11-14T10:40:00.000Z' }] });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush(); await flush(); await flush();
  const face = title => ui.$('board-columns').querySelectorAll('.board-card').find(item => item.textContent.includes(title));
  const agentOf = title => face(title).querySelector('.board-card-agent');
  // The face names the agents in order, and says the whole of it in its tooltip and label.
  assert.equal(agentOf('Cart page').textContent, 'Codex, then Claude');
  assert.equal(agentOf('Cart page').title, 'Codex · gpt-6.1-sol, then Claude · Sonnet 5.5 after a handoff');
  assert.match(face('Cart page').getAttribute('aria-label'), /Codex · gpt-6\.1-sol, then Claude · Sonnet 5\.5 after a handoff/);
  assert.equal(agentOf('Receipt email').textContent, 'Gemini', 'A move within one agent keeps the face short.');
  assert.equal(agentOf('Receipt email').title, 'Gemini · gemini-4-argon, then Gemini · gemini-4-neon after a model switch');
  assert.equal(agentOf('Tax rules').textContent, 'Claude', 'A finished Auto card names who did it, not Auto.');
  // The card's drawer: its title, its result and its runs.
  face('Cart page').click(); await flush(); await flush(); await flush();
  assert.equal(ui.$('board-drawer-title').textContent, 'Review · Codex, then Claude', 'Not the Codex the card was set to alone.');
  const body = ui.$('board-drawer-body');
  assert.match(body.querySelector('.board-result-who').textContent, /^Codex · gpt-6\.1-sol, then Claude · Sonnet 5\.5 after a handoff · /);
  assert.match(body.querySelector('.board-history').textContent, /^Codex · gpt-6\.1-sol, then Claude · Sonnet 5\.5 after a handoff · Finished · /);
  face('Receipt email').click(); await flush(); await flush(); await flush();
  assert.equal(ui.$('board-drawer-title').textContent, 'Done · Gemini');
  assert.match(ui.$('board-drawer-body').querySelector('.board-result-who').textContent, /^Gemini · gemini-4-argon, then Gemini · gemini-4-neon after a model switch · /);
  face('Tax rules').click(); await flush(); await flush(); await flush();
  assert.equal(ui.$('board-drawer-title').textContent, 'Done · Claude');
  assert.match(ui.$('board-drawer-body').querySelector('.board-history').textContent, /^Claude · Sonnet 5\.5 · Merged · /, 'A run with one agent names its model too.');
  // Run lists the same.
  ui.$('board-drawer-close')?.click(); await flush();
  ui.$('board-mode-run').click(); await flush(); await flush(); await flush();
  const who = title => ui.$('board-run-view').querySelectorAll('.plan-run-item').find(row => row.textContent.includes(title)).querySelector('.plan-run-who').textContent;
  assert.equal(who('Cart page'), 'Codex · gpt-6.1-sol, then Claude · Sonnet 5.5 after a handoff');
  assert.equal(who('Receipt email'), 'Gemini · gemini-4-argon, then Gemini · gemini-4-neon after a model switch');
  assert.equal(who('Tax rules'), 'Claude · Sonnet 5.5');
});

test('a finished card offers to update the Plan from what it found, and says how the update went', async () => {
  const answer = 'Sessions already live in Postgres.\n\n## Questions for you\n\n1. Keep the sessions table?';
  const ui = await browser({ boardUI: true, layoutUI: true, wide: true }), state = planChatBrowserRoutes(ui, { answer });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush(); await flush(); await flush();
  const open = async () => { ui.$('board-columns').querySelectorAll('.board-card').find(item => item.textContent.includes('Cart page')).click(); await flush(); await flush(); await flush(); };
  await open();
  const update = () => ui.$('board-drawer-body').querySelector('.board-result')?.querySelector('.board-update');
  assert.ok(update(), 'The offer is the last part of the result.');
  assert.equal(update().querySelector('.board-update-lead').textContent, 'Does what it found change the Plan?');
  const start = update().querySelector('.board-update-actions').children[0];
  assert.equal(start.textContent, 'Update the Plan'); assert.equal(start.className, 'primary-button', 'A card that changed no files leads with it.');
  start.click(); await flush();
  const confirm = update().querySelector('.board-update-confirm');
  assert.ok(confirm, 'It asks before spending a run.');
  assert.match(confirm.querySelector('.board-update-ask').textContent, /It asked you something above/);
  confirm.querySelector('.primary-button').click(); await flush(); await flush();
  assert.equal(state.updates.length, 1); assert.equal(typeof state.updates[0].provider, 'string');
  await ui.window.relayUI.refresh(); await flush(); await flush();
  assert.equal(update().querySelector('.board-update-lead').textContent, 'Updating the Plan from what it found…');
  assert.equal(update().querySelector('.board-update-actions').children[0].textContent, 'Stop');
  // Findings that change nothing say so, with what is left to decide.
  state.suggest = { ...state.suggest, status: 'complete', summary: 'The Plan already covers this.', cards: [], questions: [{ question: 'Drop Redis?', options: [] }] };
  await ui.window.relayBoard.reload(); await flush(); await flush();
  assert.equal(update().querySelector('.board-update-lead').textContent, 'The Plan needs no changes');
  assert.match(update().textContent, /The Plan already covers this\./); assert.match(update().textContent, /Drop Redis\?/);
});

test('accepted Plan updates settle report questions and only offer another update for new findings', async () => {
  const ui = await browser({ boardUI: true, layoutUI: true, wide: true });
  const state = planChatBrowserRoutes(ui, { answer: 'Checked the page.\n\n## Questions for you\n\n1. Keep the old demo?' });
  const card = state.cards[1];
  card.result.reportRun = 'report-1';
  card.result.tests = 'failed'; card.result.testsReason = 'Exit code 1.';
  card.taskState.testCommand = 'cd ../codeshi-web && npm test';
  card.taskState.testOutput = '/bin/sh: line 0: cd: ../codeshi-web: No such file or directory';
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush(); await flush(); await flush();
  ui.$('board-columns').querySelectorAll('.board-card').find(item => item.textContent.includes('Cart page')).click(); await flush(); await flush(); await flush();
  const result = () => ui.$('board-drawer-body').querySelector('.board-result');
  assert.ok(result().querySelector('.board-questions-input'));
  assert.match(result().textContent, /folder was not found/);
  const details = result().querySelector('.board-result-test-details');
  assert.equal(details.getAttribute('open'), null, 'Raw output is collapsed by default.');
  assert.match(details.textContent, /Exit code 1\./);
  assert.match(details.textContent, /cd \.\.\/codeshi-web && npm test/);
  card.updates = [{ id: 'update-1', at: '2026-11-14T11:00:00.000Z', added: 2, changed: 3, removed: 0, accepted: 5, questions: 0, summary: 'Used your answers.', basis: { report: 'report-1', followUps: 0 } }];
  await ui.window.relayBoard.reload(); await flush(); await flush();
  assert.equal(result().querySelector('.board-questions'), null, 'Questions handled by the accepted update no longer ask for an answer.');
  assert.match(result().textContent, /questions were resolved/);
  assert.match(result().querySelector('.board-update').textContent, /Plan updated: 5 changes accepted/);
  assert.equal(result().querySelector('.board-update-actions').children.length, 0, 'The same report has no Update again action.');
  card.result.followUps = 1;
  await ui.window.relayBoard.reload(); await flush(); await flush();
  assert.equal(result().querySelector('.board-update-actions').children[0].textContent, 'Update again');
  assert.ok(result().querySelector('.board-questions-input'), 'An update of older findings cannot settle newer questions.');
  card.result.followUps = 0; card.updates[0].questions = 1;
  await ui.window.relayBoard.reload(); await flush(); await flush();
  assert.ok(result().querySelector('.board-questions-input'), 'Unresolved decisions remain answerable.');
});

test('in the Plan view the chat’s message box sends the Plan and the open card with a message, or drafts cards (#162)', async () => {
  const ui = await browser({ boardUI: true, layoutUI: true, wide: true }), shell = ui.$('app-shell'), sends = [], attached = [];
  const base = { notes: '', priority: 'normal', agent: null, auto: true, folderId: null, dependsOn: [], checks: [], revision: 1, attempts: [], subtasks: [] };
  const cards = [{ ...base, id: 'c1', title: 'Contract', column: 'done', order: 1 }, { ...base, id: 'c2', title: 'Cart page', column: 'ready', order: 1 }, { ...base, id: 'c3', title: 'Salary bands', column: 'backlog', order: 1, closed: true }];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response({ revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [], limits: { title: 200, notes: 20000, check: 300, checks: 20 }, cards });
    if (request.path === '/api/board/attach') { attached.push(clone(request.body)); return response({ attachment: { id: (request.body.focus ? 'f' : request.body.cardId ? 'c' : 'p').repeat(64), name: 'Plan.md', kind: 'text', bytes: 3000 }, cards: 2, leftOut: 1 }, 201); }
    if (request.path.endsWith('/messages')) { sends.push(clone(request.body)); return response({ runId: `run-${sends.length}`, requestId: request.body.requestId }, 202); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  const line = ui.$('plan-context'), chips = () => line.querySelectorAll('.plan-context-chip').map(chip => chip.textContent);
  const send = async text => { ui.window.relayUI.getState().conversation.status = 'idle'; ui.window.relayUI.renderControls(); ui.$('message-input').value = text; ui.fire('message-input', 'input'); ui.fire('composer', 'submit'); await flush(); await flush(); await flush(); };
  assert.equal(line.hidden, true, 'Outside the Plan the message box is as it always was.');
  ui.$('open-plan').click(); await flush(); await flush();
  assert.equal(shell.classList.contains('plan-chat-hidden'), false);
  assert.equal(line.hidden, true, 'The Plan is implicit, so no whole-Plan chip takes space.');
  assert.equal(ui.$('plan-mode-ask'), null);
  assert.equal(ui.$('plan-mode-draft'), null);
  assert.equal(ui.$('plan-chat-title'), null);
  assert.equal(ui.$('message-input').placeholder, 'Ask about the Plan or describe a change…');
  await send('What is left before launch?');
  assert.deepEqual(attached, [{ draft: true }], 'Every Plan message gets current Plan data and card IDs.');
  assert.deepEqual([sends[0].text, sends[0].attachments, sends[0].orchestrate], ['What is left before launch?', ['p'.repeat(64)], true]);
  ui.$('board-columns').querySelectorAll('.board-card').find(item => item.textContent.includes('Cart page')).click(); await flush();
  assert.deepEqual(chips(), ['Cart page×'], 'Only the selected card is shown as explicit context.');
  await send('Is this card too big?');
  assert.deepEqual(attached.at(-1), { focus: 'c2', draft: true });
  assert.deepEqual(sends.at(-1).attachments, ['f'.repeat(64)]);
  line.querySelector('.plan-context-flip').click(); await flush();
  await send('Add SEO and GEO cards');
  assert.deepEqual(attached.at(-1), { draft: true }, 'Removing the card chip still passes the whole Plan.');
  assert.equal(sends.at(-1).orchestrate, true, 'No mode switch is needed to request changes.');
  assert.deepEqual(chips(), ['Cart page×'], 'The selected card returns for the next message.');
  // Leaving the Plan leaves the message box as it always was.
  ui.$('open-plan').click(); await flush();
  assert.equal(line.hidden, true); assert.equal(ui.$('composer').classList.contains('plan-asking'), false);
  assert.equal(ui.$('message-input').placeholder, 'Describe the task or ask a question…');
  const css = fs.readFileSync(new URL('../public/board.css', import.meta.url), 'utf8');
  assert.match(css, /#app-shell\.plan \.turn \{ margin-inline: -14px; padding-inline: 14px; \}/, 'A turn reaches no further than the chat’s margin, so the chat never scrolls sideways.');
  assert.match(css, /\.plan-context-row\s*\{[^}]*flex-wrap:\s*nowrap/, 'The chips stay on one line when a card chip appears.');
  assert.match(css, /\.plan-context-chips\s*\{[^}]*flex:\s*1 1 0/, 'The chips container shrinks so the card title truncates instead of wrapping the mode switch.');
});

test('the Plan is a view beside Normal: the chat stays on its right, the workspace menu switches workspace, and Esc never leaves it (#162)', async () => {
  const ui = await browser({ boardUI: true, layoutUI: true, wide: true, moreProjects: true }), asked = [], shell = ui.$('app-shell');
  const card = (id, title) => ({ id, title, column: 'backlog', notes: '', priority: 'normal', agent: null, folderId: null, dependsOn: [], checks: [], revision: 1, order: 1, attempts: [] });
  const boards = { 'project-one': [card('a0000000-0000-4000-8000-000000000001', 'Card in the first workspace')], 'project-two': [card('a0000000-0000-4000-8000-000000000002', 'Card in the other workspace')] };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') { asked.push(request.params.projectId); return response({ revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [], limits: { title: 200, notes: 20000, check: 300, checks: 20 }, cards: boards[request.params.projectId] || [] }); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('board-view').tagName, 'SECTION', 'The Plan is part of the window, not a dialog over it.');
  assert.equal(ui.$('open-plan').getAttribute('aria-pressed'), 'false');
  assert.equal(ui.$('open-plan-label').textContent, 'Plan');
  ui.$('open-plan').click(); await flush();
  const titles = () => ui.$('board-columns').querySelectorAll('.board-card').map(item => item.textContent).join(' ');
  assert.equal(shell.classList.contains('plan'), true); assert.equal(ui.$('board-view').hidden, false); assert.equal(ui.window.relayFlow.view(), 'plan');
  assert.equal(ui.$('open-plan').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.$('open-plan-label').textContent, 'Exit Plan');
  assert.equal(ui.$('conversation-header').parentNode.id, 'app-shell', 'The header spans the window, as in Flow.');
  assert.equal(ui.$('flow-brand').hidden, false); assert.equal(ui.$('flow-brand-workspace').textContent, 'Example workspace', 'The workspace’s name sits beside the Plan’s.');
  assert.equal(ui.$('toggle-sidebar').disabled, true, 'The sidebar waits for Normal.');
  assert.match(titles(), /Card in the first workspace/);
  // The chat stays on the right; the button in its header hides it, and remembers. The Plan's toolbar then shows it again.
  assert.equal(shell.classList.contains('plan-chat-hidden'), false); assert.equal(ui.$('board-chat').getAttribute('aria-pressed'), 'true'); assert.equal(ui.$('board-chat').hidden, true);
  ui.$('plan-chat-hide').click(); await flush();
  assert.equal(shell.classList.contains('plan-chat-hidden'), true); assert.equal(ui.$('board-chat').hidden, false); assert.equal(ui.$('board-chat').title, 'Show the chat'); assert.equal(ui.storage.get('throughline:plan-chat'), 'hidden');
  ui.window.relayUI.getState().conversation.pendingApprovals = [{ id: 'approval-1' }]; ui.window.dispatchEvent(new UIEvent('relay-state')); await flush();
  assert.equal(ui.$('board-chat-attention').hidden, false, 'A hidden chat shows a dot while an approval waits.'); assert.equal(ui.$('board-chat').getAttribute('aria-label'), 'Chat: 1 approval waiting');
  ui.$('board-chat').click(); await flush();
  assert.equal(shell.classList.contains('plan-chat-hidden'), false); assert.equal(ui.$('board-chat-attention').hidden, true);
  ui.window.relayUI.getState().conversation.pendingApprovals = [];
  // Esc closes the open card and leaves the Plan where it is.
  ui.$('board-columns').querySelectorAll('.board-card')[0].click(); await flush();
  assert.equal(ui.$('board-drawer').hidden, false);
  ui.$('board-view').dispatchEvent(new UIEvent('keydown', { key: 'Escape' })); await flush();
  assert.equal(ui.$('board-drawer').hidden, true); assert.equal(ui.window.relayBoard.isOpen(), true);
  ui.$('board-view').dispatchEvent(new UIEvent('keydown', { key: 'Escape' })); await flush();
  assert.equal(ui.window.relayBoard.isOpen(), true, 'Esc never leaves the Plan.');
  // The workspace name opens the workspace menu; the Plan stays and shows the other workspace's cards.
  ui.$('board-columns').querySelectorAll('.board-card')[0].click(); await flush();
  ui.window.relayUI.getState().projects.find(project => project.id === 'project-two').pendingApprovals = 2;
  ui.$('flow-brand-workspace').click(); await flush();
  const menu = ui.$('workspace-switch-menu');
  assert.equal(menu.matches(':popover-open'), true); assert.equal(ui.$('flow-brand-workspace').getAttribute('aria-expanded'), 'true');
  const items = menu.querySelectorAll('[role="menuitemradio"]');
  assert.deepEqual(items.map(item => [item.dataset.projectId, item.getAttribute('aria-checked'), item.getAttribute('aria-label')]), [['project-one', 'true', 'Example workspace'], ['project-two', 'false', 'Other workspace, 2 waiting for approval']]);
  assert.equal(menu.querySelectorAll('[role="menuitem"]').at(-1).textContent, 'New workspace…');
  items[1].click(); await flush(); await flush();
  assert.equal(menu.matches(':popover-open'), false);
  assert.equal(ui.state().projectId, 'project-two');
  assert.equal(ui.window.relayBoard.isOpen(), true, 'The Plan stays on the other workspace.'); assert.equal(shell.classList.contains('plan'), true);
  assert.equal(ui.$('flow-brand-workspace').textContent, 'Other workspace');
  assert.equal(ui.$('board-drawer').hidden, true, 'The card from the workspace you left closes.');
  assert.equal(ui.$('agents-panel')?.hidden ?? true, true, 'No side panel opens behind the Plan.');
  assert.match(titles(), /Card in the other workspace/); assert.doesNotMatch(titles(), /first workspace/);
  assert.deepEqual(asked.slice(-1), ['project-two']);
  // ⌘K goes to the search, which the Plan leaves in view.
  assert.equal(ui.window.relayUI.commands['filter-workspaces'](), true); await flush();
  assert.equal(ui.document.activeElement?.id, 'workspace-search');
  // The Plan comes back after a restart, and Exit Plan leaves it.
  assert.equal(ui.storage.get('throughline:view'), 'plan');
  const again = await browser({ boardUI: true, wide: true, stored: { 'throughline:view': 'plan' } }); await flush();
  assert.equal(again.$('app-shell').classList.contains('plan'), true, 'The Plan comes back on the next visit.');
  assert.equal(again.$('open-plan-label').textContent, 'Exit Plan');
  ui.$('open-plan').click(); await flush();
  assert.equal(shell.classList.contains('plan'), false); assert.equal(ui.$('board-view').hidden, true); assert.equal(ui.window.relayFlow.view(), 'normal');
  assert.equal(ui.$('open-plan-label').textContent, 'Plan');
  assert.equal(ui.$('conversation-header').parentNode.id === 'app-shell', false, 'The header goes back to the chat column.');
  assert.equal(ui.storage.get('throughline:view'), 'chat');
});

test('the Plan keeps Auto routing across view switches without waiting for an idle workspace', async () => {
  const ui = await flowBrowser({ boardUI: true, wide: true }), chat = ui.canonical.get('project-one'), shell = ui.$('app-shell');
  chat.routing = { mode: 'smart', allowApi: false, check: false };
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.window.relayFlow.isRouted(), true);
  Object.assign(chat, { status: 'running', activeRun: { id: 'run-1', provider: 'codex', mode: 'read', startedAt: new Date().toISOString() } });
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('open-plan').disabled, false);
  ui.$('open-plan').click(); await flush();
  assert.equal(ui.window.relayFlow.view(), 'plan'); assert.equal(ui.window.relayFlow.isRouted(), true, 'Routing stays on in the Plan.');
  assert.equal(shell.classList.contains('plan'), true);
  assert.equal(ui.$('open-plan').disabled, false, 'Exit Plan stays enabled to return without waiting.');
  ui.$('open-plan').click(); await flush(); await flush();
  assert.equal(ui.window.relayFlow.view(), 'normal'); assert.equal(ui.window.relayFlow.isRouted(), true, 'Auto stays on in Normal.');
});

test('the board’s canvas places cards by dragging, draws arrows for waits, and undoes both (#97)', async () => {
  const ui = await browser({ boardUI: true, wide: true }), posted = [];
  const ids = { api: 'b0000000-0000-4000-8000-000000000001', form: 'b0000000-0000-4000-8000-000000000002', busy: 'b0000000-0000-4000-8000-000000000003', loose: 'b0000000-0000-4000-8000-000000000004' };
  const card = (id, title, column, extra = {}) => ({ id, title, column, notes: '', priority: 'normal', agent: { provider: 'codex', model: null, effort: null }, folderId: 'frontend', dependsOn: [], checks: [], revision: 1, order: 1, attempts: [], ...extra });
  const board = { revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }], limits: {}, cards: [
    card(ids.api, 'Agree the API', 'ready', { at: { x: 0, y: 0 } }),
    card(ids.form, 'Build the form', 'backlog', { at: { x: 400, y: 0 }, dependsOn: [ids.api] }),
    card(ids.busy, 'Speed up search', 'doing', { at: { x: 400, y: 300 }, taskState: { id: 't1', status: 'running', provider: 'codex' } }),
    card(ids.loose, 'Not placed yet', 'backlog'),
  ] };
  const find = id => board.cards.find(item => item.id === id);
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response(board);
    if (request.path === '/api/board/export') { posted.push({ path: request.path }); return response({ markdown: '# Task board\n', filename: 'codeshi-board.md' }); }
    if (request.path === '/api/board/place') { posted.push({ path: request.path, body: request.body }); for (const [id, at] of Object.entries(request.body.positions)) find(id).at = at; return response({ placed: 1, board }); }
    const edit = request.path.match(/^\/api\/board\/cards\/([\w-]+)\/edit$/);
    if (edit) { posted.push({ path: request.path, body: request.body }); const target = find(edit[1]); assert.equal(request.body.revision, target.revision, 'A change to waits says which version of the card it changes.'); target.dependsOn = request.body.dependsOn; target.revision++; return response({ card: target, board }); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  const space = ui.$('board-space'); space.bounds = { left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 };
  ui.$('open-plan').click(); await flush();
  ui.$('board-canvas-mode').click(); await flush();
  assert.equal(space.hidden, false); assert.equal(ui.$('board-columns').hidden, true); assert.equal(ui.$('board-canvas-mode').getAttribute('aria-pressed'), 'true');
  const nodes = () => space.querySelectorAll('.board-node'), nodeOf = id => nodes().find(item => item.dataset.card === id), face = id => nodeOf(id).querySelector('.board-card');
  assert.equal(nodes().length, 4, 'Every card is on the canvas, placed or not.');
  assert.match(face(ids.form).textContent, /Backlog/, 'On the canvas a card says which column it’s in.');
  assert.equal(face(ids.form).getAttribute('aria-describedby'), 'board-canvas-keys');
  assert.match(space.querySelectorAll('p').find(item => item.id === 'board-canvas-keys').textContent, /and the arrow keys move this card\. Open it to choose which cards it waits for/, 'A screen reader hears the keyboard way to do what dragging does (#26).');
  assert.equal(nodeOf(ids.api).style.transform, 'translate(0px, 0px)');
  assert.match(nodeOf(ids.loose).style.transform, /translate\(0px, 500px\)/, 'A card nobody placed sits below the placed ones.');
  const arrows = () => space.querySelectorAll('.board-link-hit');
  assert.deepEqual(arrows().map(hit => [hit.dataset.from, hit.dataset.to]), [[ids.api, ids.form]], 'An arrow runs from a card to the card that waits for it.');
  // Where a world point is on screen, from the camera the canvas is drawn with.
  const camera = () => { const [, x, y, z] = space.querySelector('.board-world').style.transform.match(/translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([\d.]+)\)/).map(Number); return { x, y, z }; };
  const screen = point => { const c = camera(); return { clientX: point.x * c.z + c.x, clientY: point.y * c.z + c.y }; };
  const pointer = (target, type, point, extra = {}) => target.dispatchEvent(new UIEvent(type, { button: 0, ...screen(point), ...extra }));
  // Hover previews direct branches without moving the card out from under the pointer.
  const beforeHover = camera();
  nodeOf(ids.form).dispatchEvent(new UIEvent('pointerenter', { pointerType: 'mouse' }));
  assert.equal(nodeOf(ids.form).dataset.focus, 'self');
  assert.equal(nodeOf(ids.api).dataset.focus, 'before');
  assert.equal(nodeOf(ids.busy).dataset.focus, 'far');
  assert.deepEqual(camera(), beforeHover);
  assert.equal(ui.$('board-drawer').hidden, true);
  nodeOf(ids.form).dispatchEvent(new UIEvent('pointerleave'));
  assert.equal(nodeOf(ids.api).dataset.focus, undefined, 'Moving away clears the branch preview.');
  // Fitting is deliberate, works from keyboard focus too, and never opens the card.
  const zoomIn = space.querySelectorAll('.board-tool').find(item => item.textContent === '+');
  for (let i = 0; i < 8; i++) zoomIn.click();
  const beforeBranchFit = camera();
  nodeOf(ids.form).dispatchEvent(new UIEvent('focusin'));
  nodeOf(ids.form).querySelector('.board-branch-fit').click();
  assert.notDeepEqual(camera(), beforeBranchFit, 'Fit branches brings off-screen connections into view.');
  assert.equal(ui.$('board-drawer').hidden, true);
  nodeOf(ids.form).dispatchEvent(new UIEvent('focusout', { relatedTarget: null }));
  assert.equal(nodeOf(ids.form).dataset.focus, undefined);
  space.querySelectorAll('.board-tool').find(item => item.textContent === 'Fit').click();
  // Dragging a card places it, and the click that ends the drag doesn't open it.
  pointer(face(ids.api), 'pointerdown', { x: 10, y: 10 }); pointer(ui.window, 'pointermove', { x: 60, y: 40 }); pointer(ui.window, 'pointerup', { x: 60, y: 40 }); face(ids.api).click(); await flush();
  assert.deepEqual(posted.at(-1), { path: '/api/board/place', body: { positions: { [ids.api]: { x: 50, y: 30 } } } });
  assert.equal(ui.$('board-drawer').hidden, true, 'Ending a drag doesn’t open the card.');
  const tool = label => space.querySelectorAll('.board-tool').find(item => item.textContent === label);
  assert.equal(tool('Undo').disabled, false); assert.equal(tool('Redo').disabled, true);
  tool('Undo').click(); await flush();
  assert.deepEqual(posted.at(-1).body, { positions: { [ids.api]: { x: 0, y: 0 } } }, 'Undo puts the card back where it was.');
  tool('Redo').click(); await flush();
  assert.deepEqual(posted.at(-1).body, { positions: { [ids.api]: { x: 50, y: 30 } } });
  // A small move is a click, which opens the card.
  pointer(face(ids.form), 'pointerdown', { x: 410, y: 10 }); pointer(ui.window, 'pointerup', { x: 411, y: 11 }); face(ids.form).dispatchEvent(new UIEvent('click', { detail: 1 })); await flush();
  assert.equal(ui.$('board-drawer').hidden, false, 'One mouse click opens the full card dialog.');
  face(ids.form).dispatchEvent(new UIEvent('click', { detail: 2 })); await flush();
  assert.equal(ui.$('board-drawer').hidden, false, 'A second click does not toggle the dialog closed.');
  ui.$('board-drawer-close').click(); await flush();
  // Dragging from a card's dot onto another card makes that card wait for it.
  const sent = posted.length;
  pointer(nodeOf(ids.api).querySelector('.board-port'), 'pointerdown', { x: 270, y: 74 }); pointer(ui.window, 'pointermove', { x: 100, y: 500 });
  assert.equal(space.querySelectorAll('.board-link').some(path => path.getAttribute('class').includes('drafting')), true, 'The arrow follows the pointer while it’s drawn.');
  pointer(ui.window, 'pointerup', { x: 100, y: 500 }); await flush();
  assert.deepEqual(posted.slice(sent), [{ path: `/api/board/cards/${ids.loose}/edit`, body: { dependsOn: [ids.api], revision: 1 } }]);
  assert.equal(arrows().length, 2);
  // A card an agent is working on keeps what it waits for.
  pointer(nodeOf(ids.form).querySelector('.board-port'), 'pointerdown', { x: 620, y: 44 }); pointer(ui.window, 'pointermove', { x: 450, y: 330 }); pointer(ui.window, 'pointerup', { x: 450, y: 330 }); await flush();
  assert.match(ui.$('board-error').textContent, /An agent is working on “Speed up search”/); assert.equal(posted.length, sent + 1, 'Nothing is sent for it.');
  // Choosing an arrow and pressing Delete takes it away; ⌘Z brings it back.
  arrows().find(hit => hit.dataset.to === ids.form).dispatchEvent(new UIEvent('click', { stopPropagation() {} })); await flush();
  assert.match(space.querySelector('.board-link-remove').getAttribute('aria-label'), /Stop “Build the form” waiting for “Agree the API”/);
  ui.$('board-view').dispatchEvent(new UIEvent('keydown', { key: 'Delete', target: space })); await flush();
  assert.deepEqual(posted.at(-1), { path: `/api/board/cards/${ids.form}/edit`, body: { dependsOn: [], revision: 1 } });
  ui.$('board-view').dispatchEvent(new UIEvent('keydown', { key: 'z', metaKey: true, target: space })); await flush();
  assert.deepEqual(posted.at(-1), { path: `/api/board/cards/${ids.form}/edit`, body: { dependsOn: [ids.api], revision: 2 } }, 'Undo puts the arrow back.');
  // Typing in a field keeps ⌘Z for the field.
  const before = posted.length;
  ui.$('board-view').dispatchEvent(new UIEvent('keydown', { key: 'z', metaKey: true, target: ui.document.createElement('input') })); await flush();
  assert.equal(posted.length, before);
  // Arrange lays every card out by its waits, and is one step to undo.
  tool('Arrange').click(); await flush();
  const arranged = posted.at(-1).body.positions;
  assert.deepEqual(Object.keys(arranged).sort(), Object.values(ids).sort());
  assert.ok(arranged[ids.form].x > arranged[ids.api].x, 'A card that waits sits in a column right of what it waits for (the tree runs across).');
  tool('Undo').click(); await flush();
  assert.deepEqual(posted.at(-1).body.positions[ids.loose], null, 'Undoing Arrange hands back a card nobody had placed.');
  // Export asks which format; Markdown saves the board as text. The view chosen is remembered.
  ui.$('board-export').click(); await flush();
  assert.equal(ui.$('board-export-menu').hidden, false);
  assert.equal(ui.$('board-export-include-row').hidden, true, 'With nothing closed to agents, there is nothing to include.');
  ui.$('board-export-md').click(); await flush();
  assert.equal(posted.at(-1).path, '/api/board/export');
  assert.equal(ui.$('board-export-menu').hidden, true);
  ui.$('board-columns-mode').click(); await flush();
  assert.equal(space.hidden, true); assert.equal(ui.$('board-columns').hidden, false);
});

test('Export saves the Plan as an image or a PDF, leaving closed cards out unless included (#97)', async () => {
  const ui = await browser({ boardUI: true, wide: true });
  const ids = { brief: 'e0000000-0000-4000-8000-000000000001', secret: 'e0000000-0000-4000-8000-000000000002', ship: 'e0000000-0000-4000-8000-000000000003', notes: 'e0000000-0000-4000-8000-000000000004' };
  const card = (id, title, at, extra = {}) => ({ id, title, column: 'backlog', group: 'Research', at, notes: '', labels: [], agent: null, auto: true, folderId: 'frontend', dependsOn: [], checks: [], revision: 1, order: 1, attempts: [], ...extra });
  const board = { revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }], limits: {}, cards: [
    card(ids.brief, 'Read the brief', { x: 0, y: 0 }, { column: 'done', notes: '## Goal\nShip **checkout** fast.', labels: ['spec'] }),
    card(ids.secret, 'Price list', { x: 300, y: 0 }, { closed: true, dependsOn: [ids.brief] }),
    card(ids.ship, 'Ship it', { x: 600, y: 0 }, { group: 'Release', dependsOn: [ids.brief, ids.secret] }),
  ] };
  const markdown = '# Plan\n\nExported from Codeshi.\n\n```mermaid\nflowchart LR\n```\n\n## Done\n';
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response(board);
    if (request.path === '/api/board/export') return response({ markdown, filename: 'codeshi-board.md' });
    return next();
  });
  const charts = [], pages = [], saved = [];
  ui.window.codeshiPlanExport = { draw: chart => { charts.push(JSON.parse(JSON.stringify(chart))); return { toDataURL: () => 'data:image/png;base64,AAAA' }; }, png: async () => new Blob(['png'], { type: 'image/png' }), page: input => { pages.push(input); return '<!doctype html><p>Plan</p>'; } };
  ui.window.relayDesktop = Object.assign(ui.window.relayDesktop || {}, { savePlanPdf: async input => { saved.push(input); return { path: '/Users/me/Documents/Plan.pdf', name: 'Plan.pdf' }; } });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  // An image, by default without the closed card, its arrows or a frame of its own.
  ui.$('board-export').click(); await flush();
  ui.$('board-export-png').click(); await flush();
  assert.equal(charts.length, 1);
  const chart = charts[0];
  assert.deepEqual(chart.cards.map(item => item.title), ['Read the brief', 'Ship it']);
  assert.deepEqual(chart.cards.map(item => [item.x, item.y]), [[0, 0], [600, 0]], 'Each card is where the Canvas has it.');
  assert.equal(chart.links.length, 1, 'Only the arrow between cards in the picture.');
  assert.match(chart.links[0].d, /^M248 /, 'The arrow is the Canvas’s own curve, leaving the card’s right edge.');
  assert.equal(chart.links[0].done, true);
  assert.deepEqual(chart.frames.map(frame => frame.name).sort(), ['Release', 'Research']);
  assert.match(chart.note, /1 card closed to agents is left out/);
  assert.deepEqual([chart.cards[0].status, chart.cards[0].tone, chart.cards[0].gist, chart.cards[0].labels], ['Done', 'done', 'Goal Ship checkout fast.', ['spec']]);
  assert.match(chart.cards[1].who, /^Auto · /);
  assert(!ui.requests.some(request => request.path === '/api/board/export'), 'The picture is drawn from the Plan on the page, with nothing asked of the server.');
  // Included, the closed card is drawn and marked.
  ui.$('board-export').click(); await flush();
  ui.$('board-export-include').checked = true; ui.$('board-export-png').click(); await flush();
  assert.deepEqual(charts[1].cards.map(item => [item.title, item.closed]), [['Read the brief', false], ['Price list', true], ['Ship it', false]]);
  assert.equal(charts[1].links.length, 3);
  assert.match(charts[1].note, /Includes cards closed to agents/);
  // A PDF: the picture and the Markdown export's details, printed and saved by the app.
  ui.$('board-export').click(); await flush();
  ui.$('board-export-pdf').click(); await flush();
  assert(ui.requests.some(request => request.path === '/api/board/export' && request.params.closed !== 'include'));
  assert.equal(pages.length, 1);
  assert.equal(pages[0].markdown, markdown); assert.equal(pages[0].picture, 'data:image/png;base64,AAAA');
  assert.equal(saved.length, 1); assert.equal(saved[0].html, '<!doctype html><p>Plan</p>'); assert.match(saved[0].name, /^Plan.*\.pdf$/);
  assert.equal(ui.$('board-error').hidden, true);
});

test('the canvas frames every phase, and a draft that changes the Plan says what it changes (#162)', async () => {
  const ui = await browser({ boardUI: true, wide: true }), posted = [];
  const ids = { r1: 'd0000000-0000-4000-8000-000000000001', a1: 'd0000000-0000-4000-8000-000000000002', r2: 'd0000000-0000-4000-8000-000000000003', a2: 'd0000000-0000-4000-8000-000000000004', fresh: 'd0000000-0000-4000-8000-000000000005', gone: 'd0000000-0000-4000-8000-000000000006' };
  const card = (id, title, group, at, extra = {}) => ({ id, title, column: 'backlog', group, at, notes: '', labels: [], agent: null, auto: true, folderId: 'frontend', dependsOn: [], checks: [], revision: 1, order: 1, attempts: [], ...extra });
  const batch = { id: 'plan-1', summary: 'Merged the SEO cards.', left: ['“Shipped” is done, so it wasn’t changed.'] }, by = { kind: 'agent', provider: 'claude', model: null };
  // Placed by hand with the phases mixed up: Research, App, Research, App, left to right.
  const board = { revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }], limits: {}, cards: [
    card(ids.r1, 'Research one', 'Research', { x: 0, y: 0 }),
    card(ids.a1, 'App one', 'App', { x: 300, y: 0 }, { dependsOn: [ids.r1], draft: { by, batch, notes: [], changed: ['title', 'group'], was: { fields: { title: 'App first', group: 'Docs' }, column: 'ready', draft: null } } }),
    card(ids.r2, 'Research two', 'Research', { x: 600, y: 0 }),
    card(ids.a2, 'App two', 'App', { x: 900, y: 0 }),
    card(ids.fresh, 'Submit the sitemap', 'App', { x: 1200, y: 0 }, { draft: { by, batch, notes: [] } }),
    card(ids.gone, 'Old idea', null, { x: 0, y: 600 }, { draft: { by, batch, notes: [], remove: true, into: ids.a2, was: { fields: {}, column: 'backlog', draft: null } } }),
  ] };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response(board);
    if (request.path === '/api/board/place') { posted.push(request.body); for (const [id, at] of Object.entries(request.body.positions)) board.cards.find(item => item.id === id).at = at; return response({ placed: 1, board }); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  // The banner says what the draft adds, changes and removes, and what it left out.
  const banner = ui.$('board-drafts');
  assert.match(banner.querySelector('.board-draft-lead').textContent, /Claude drafted 1 new card, changed 1 card and would remove 1 card/);
  assert.match(banner.querySelector('.board-draft-left').textContent, /Left out: “Shipped” is done/);
  assert.ok(banner.querySelectorAll('button').some(item => item.textContent === 'Accept all changes'));
  const faces = () => ui.$('board-columns').querySelectorAll('.board-card'), face = id => faces().find(item => item.dataset.card === id);
  assert.deepEqual([face(ids.a1).dataset.draft, face(ids.fresh).dataset.draft, face(ids.gone).dataset.draft], ['change', 'new', 'remove']);
  assert.match(face(ids.a1).textContent, /Changed/); assert.match(face(ids.gone).textContent, /To merge/);
  // The changed card says what changed and what it was.
  face(ids.a1).click(); await flush();
  const body = ui.$('board-drawer-body').textContent;
  assert.match(body, /Claude changed this card: title and phase\. Accept to keep the change, or discard to put it back as it was\./);
  assert.match(body, /Was title: App first/); assert.match(body, /Was phase: Docs/);
  ui.$('board-drawer-close').click(); await flush();
  face(ids.gone).click(); await flush();
  assert.match(ui.$('board-drawer-body').textContent, /Claude would merge this card into “App two”\. Accept to remove it/);
  ui.$('board-drawer-close').click(); await flush();
  // On the canvas every phase has a frame, even mixed up: one for each run of its cards that holds no other phase's card.
  const space = ui.$('board-space'); space.bounds = { left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 };
  ui.$('board-canvas-mode').click(); await flush();
  const frames = () => space.querySelectorAll('.board-group-area').map(item => item.querySelector('.board-group-name').textContent);
  assert.deepEqual(frames().sort(), ['App', 'App', 'Research', 'Research']);
  // Arrange gives each phase its own area, after the phases it waits for, so each has one frame.
  space.querySelectorAll('.board-tool').find(item => item.textContent === 'Arrange').click(); await flush();
  const at = posted.at(-1).positions;
  assert.ok(Math.min(at[ids.a1].x, at[ids.a2].x, at[ids.fresh].x) > Math.max(at[ids.r1].x, at[ids.r2].x), 'App comes after Research, which it waits for.');
  assert.deepEqual(frames(), ['Research', 'App']);
});

test('board cards show labels and comments; a label filters the board, and comments say who wrote them (#97)', async () => {
  const ui = await browser({ boardUI: true, wide: true }), posted = [];
  const ids = { api: 'c0000000-0000-4000-8000-000000000001', form: 'c0000000-0000-4000-8000-000000000002', docs: 'c0000000-0000-4000-8000-000000000003' };
  const card = (id, title, column, extra = {}) => ({ id, title, column, notes: '', priority: 'normal', labels: [], due: null, commentCount: 0, agent: { provider: 'codex', model: null, effort: null }, folderId: 'frontend', dependsOn: [], checks: [], revision: 1, order: 1, attempts: [], ...extra });
  const board = { revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }], limits: { labels: 8, label: 32, comment: 4000 }, cards: [
    card(ids.api, 'Agree the API', 'ready', { labels: ['backend', 'API', 'contract', 'v2'], commentCount: 1, at: { x: 0, y: 0 } }),
    card(ids.form, 'Build the form', 'ready', { labels: ['Frontend'], at: { x: 400, y: 0 } }),
    card(ids.docs, 'Write the docs', 'done', { at: { x: 0, y: 300 } }),
  ] };
  let thread = [{ id: 'k1', text: 'Keep the old route\nworking.', by: { kind: 'you' }, at: '2026-11-12T10:00:00.000Z' }];
  const find = id => board.cards.find(item => item.id === id);
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response(board);
    const route = request.path.match(/^\/api\/board\/cards\/([\w-]+)\/(\w+)$/);
    if (!route) return next();
    const [, id, action] = route, target = find(id);
    posted.push({ path: request.path, body: request.body });
    if (action === 'comments') return response({ comments: thread });
    if (action === 'comment') { thread = [...thread, { id: `k${thread.length + 1}`, text: request.body.text, by: { kind: 'you' }, at: '2026-11-12T11:00:00.000Z' }]; target.revision++; target.commentCount = thread.length; return response({ comment: thread.at(-1), comments: thread, card: target, board }, 201); }
    if (action === 'uncomment') { thread = thread.filter(item => item.id !== request.body.commentId); target.revision++; target.commentCount = thread.length; return response({ removed: true, comments: thread, card: target, board }); }
    if (action === 'edit') { assert.equal(request.body.revision, target.revision, 'A save says which version of the card it changes.'); Object.assign(target, { labels: request.body.labels }); return response({ card: target, board }); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  const faces = () => ui.$('board-columns').querySelectorAll('.board-card'), face = id => faces().find(item => item.dataset.card === id);
  // The card says its labels (three at most, then how many more), when it's due and how many comments it has.
  assert.deepEqual(face(ids.api).querySelectorAll('.board-label').map(item => item.textContent), ['backend', 'API', '+2']);
  assert.equal(face(ids.api).querySelector('.board-card-comments').textContent, '1');
  assert.match(face(ids.api).getAttribute('aria-label'), /labels backend, API, contract and v2\. Codex\. 1 comment/, 'A screen reader hears all of it.');
  assert.equal(face(ids.form).querySelector('.board-card-column'), null, 'A card in Columns doesn’t name its column, whatever its place in it.');
  assert.equal(face(ids.form).draggable, true, 'Every Ready card can be dragged, not only the first.');
  // The label filter lists every label once, and shows only that label's cards.
  const pick = ui.$('board-label-filter');
  assert.equal(pick.hidden, false);
  assert.deepEqual(pick.querySelectorAll('option').map(item => item.textContent), ['All labels', 'API (1)', 'backend (1)', 'contract (1)', 'Frontend (1)', 'v2 (1)']);
  pick.value = 'frontend'; pick.dispatchEvent(new UIEvent('change')); await flush();
  assert.deepEqual(faces().map(item => item.dataset.card), [ids.form]);
  assert.equal(ui.$('board-columns').children[1].querySelector('.board-column-count').textContent, '1 of 2');
  assert.match(ui.$('board-columns').children[4].textContent, /No cards here with this label/);
  assert.equal(face(ids.form).querySelector('.board-label').classList.contains('current'), true);
  // On the canvas the other cards stay in place, faded, so the arrows still make sense.
  const space = ui.$('board-space'); space.bounds = { left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 };
  ui.$('board-canvas-mode').click(); await flush();
  assert.deepEqual(space.querySelectorAll('.board-node').map(item => item.classList.contains('faded')), [true, false, true]);
  ui.$('board-columns-mode').click(); await flush();
  pick.value = ''; pick.dispatchEvent(new UIEvent('change')); await flush();
  assert.equal(faces().length, 3);
  // The drawer: labels are added with Enter and taken off with their ×.
  face(ids.form).click(); await flush();
  const drawer = () => ui.$('board-drawer-body'), entry = () => drawer().querySelector('.board-label-input');
  assert.equal(posted.some(item => item.path.endsWith('/comments')), false, 'A card with no comments asks for none.');
  entry().value = 'urgent'; entry().dispatchEvent(new UIEvent('keydown', { key: 'Enter' })); await flush();
  entry().value = 'BACKEND'; entry().dispatchEvent(new UIEvent('keydown', { key: 'Enter' })); await flush();
  assert.deepEqual(drawer().querySelector('.board-labels-edit').querySelectorAll('.board-label').map(item => item.children[0].textContent), ['Frontend', 'urgent', 'backend'], 'A label already on the board keeps the case it was first written in.');
  drawer().querySelectorAll('.board-label-remove')[1].click(); await flush();
  drawer().querySelectorAll('button').find(item => item.textContent === 'Save').click(); await flush();
  assert.deepEqual(posted.at(-1), { path: `/api/board/cards/${ids.form}/edit`, body: { title: 'Build the form', notes: '', labels: ['Frontend', 'backend'], agent: { provider: 'codex', model: null, effort: null }, auto: false, routingMode: null, folderId: 'frontend', dependsOn: [], checks: [], group: null, role: 'builder', artifact: null, check: null, files: [], tier: null, closed: false, split: false, revision: 1 } });
  // Comments are read when a card that has some opens, and say who wrote them and when.
  face(ids.api).click(); await flush();
  assert.deepEqual(posted.at(-1), { path: `/api/board/cards/${ids.api}/comments`, body: null });
  const comments = () => drawer().querySelectorAll('.board-comment');
  assert.equal(comments().length, 1);
  assert.equal(comments()[0].querySelector('.board-comment-author').textContent, 'You');
  assert.equal(comments()[0].querySelector('.board-comment-when').getAttribute('datetime'), '2026-11-12T10:00:00.000Z');
  assert.equal(comments()[0].querySelector('.board-comment-text').textContent, 'Keep the old route\nworking.');
  assert.match(drawer().textContent, /The agent is told your comments when this card runs/);
  // ⌘Enter sends one; an untouched card's draft follows it to its new revision.
  const write = drawer().querySelector('.board-comment-input'), send = () => drawer().querySelector('.board-comment-send');
  assert.equal(send().disabled, true);
  write.value = 'Version it under /v2.'; write.dispatchEvent(new UIEvent('input')); assert.equal(send().disabled, false);
  write.dispatchEvent(new UIEvent('keydown', { key: 'Enter', metaKey: true })); await flush();
  assert.deepEqual(posted.at(-1), { path: `/api/board/cards/${ids.api}/comment`, body: { text: 'Version it under /v2.' } });
  assert.deepEqual(comments().map(item => item.querySelector('.board-comment-text').textContent), ['Keep the old route\nworking.', 'Version it under /v2.']);
  assert.equal(drawer().querySelector('.board-comment-input').value, '', 'The box empties once it’s sent.');
  assert.equal(face(ids.api).querySelector('.board-card-comments').textContent, '2');
  const reads = posted.filter(item => item.path.endsWith('/comments')).length;
  ui.window.confirm = () => true;
  comments()[0].querySelectorAll('button').find(item => item.textContent === 'Remove').click(); await flush();
  assert.deepEqual(posted.at(-1), { path: `/api/board/cards/${ids.api}/uncomment`, body: { commentId: 'k1' } });
  assert.equal(comments().length, 1);
  assert.equal(posted.filter(item => item.path.endsWith('/comments')).length, reads, 'Its own changes don’t make the drawer read the comments again.');
  // Saving the card afterwards uses the revision the comments moved it to.
  drawer().querySelectorAll('.board-label-remove')[0].click(); await flush();
  drawer().querySelectorAll('button').find(item => item.textContent === 'Save').click(); await flush();
  assert.deepEqual([posted.at(-1).path, posted.at(-1).body.revision, posted.at(-1).body.labels], [`/api/board/cards/${ids.api}/edit`, 3, ['API', 'contract', 'v2']]);
});

test('an agent’s comment names its agent and card, waits in the accent and reaches an agent once you accept it (#97)', async () => {
  const ui = await browser({ boardUI: true, wide: true }), posted = [];
  const ids = { api: 'c0000000-0000-4000-8000-000000000001', page: 'c0000000-0000-4000-8000-000000000002' };
  const card = (id, title, column, extra = {}) => ({ id, title, column, notes: '', priority: 'normal', labels: [], due: null, commentCount: 0, agent: { provider: 'codex', model: null, effort: null }, folderId: 'frontend', dependsOn: [], checks: [], revision: 1, order: 1, attempts: [], ...extra });
  const board = { revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }], limits: { labels: 8, label: 32, comment: 4000 }, cards: [
    card(ids.page, 'Build the checkout page', 'ready', { dependsOn: [ids.api], commentCount: 2, agentComments: 1 }),
    card(ids.api, 'Agree the API', 'review'),
  ] };
  let thread = [
    { id: 'k1', text: 'Totals are total_cents now.', by: { kind: 'agent', provider: 'claude', model: 'claude-sonnet-4-5', cardId: ids.api, taskId: 't1', runId: 'r1' }, at: '2026-11-23T10:00:00.000Z' },
    { id: 'k2', text: 'Use the v2 routes.', by: { kind: 'agent', provider: 'codex', model: null, cardId: 'c0000000-0000-4000-8000-0000000000ff' }, at: '2026-11-23T09:00:00.000Z', accepted: true },
  ];
  const find = id => board.cards.find(item => item.id === id);
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response(board);
    const route = request.path.match(/^\/api\/board\/cards\/([\w-]+)\/([\w-]+)$/);
    if (!route) return next();
    const [, id, action] = route, target = find(id);
    posted.push({ path: request.path, body: request.body });
    if (action === 'comments') return response({ comments: thread });
    if (action === 'accept-comment') { thread = thread.map(item => item.id === request.body.commentId ? { ...item, accepted: true } : item); target.revision++; delete target.agentComments; return response({ accepted: true, comments: thread, card: target, board }); }
    if (action === 'answer') return response({ text: 'Agreed the API.', followUps: [], files: [] });
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  const face = id => ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === id);
  const count = face(ids.page).querySelector('.board-card-comments');
  assert.deepEqual([count.textContent, count.classList.contains('waiting'), count.title], ['2', true, '2 comments, one from an agent waiting for you to accept']);
  assert.match(face(ids.page).getAttribute('aria-label'), /2 comments, one from an agent waiting for you to accept/);
  face(ids.page).click(); await flush();
  const drawer = () => ui.$('board-drawer-body'), comments = () => drawer().querySelectorAll('.board-comment');
  const [waiting, accepted] = comments();
  assert.equal(waiting.classList.contains('waiting'), true);
  assert.equal(waiting.querySelector('.board-comment-author').textContent, 'Claude · claude-sonnet-4-5');
  assert.equal(waiting.querySelector('.board-comment-from').textContent, 'from “Agree the API”', 'It names the card the agent was doing.');
  assert.match(waiting.querySelector('.board-comment-status').textContent, /isn’t told it until you accept it/);
  assert.equal(accepted.querySelector('.board-comment-from'), null, 'A card that’s gone isn’t linked.');
  assert.equal(accepted.querySelector('.board-comment-accept'), null);
  assert.match(accepted.querySelector('.board-comment-status').textContent, /^Accepted/);
  const accept = waiting.querySelector('.board-comment-accept');
  assert.match(accept.getAttribute('aria-label'), /^Accept Claude · claude-sonnet-4-5’s comment from .*, so the agent doing this card is told it$/);
  accept.click(); await flush();
  assert.deepEqual(posted.at(-1), { path: `/api/board/cards/${ids.page}/accept-comment`, body: { commentId: 'k1' } });
  assert.equal(comments()[0].querySelector('.board-comment-accept'), null);
  assert.match(comments()[0].querySelector('.board-comment-status').textContent, /^Accepted/);
  assert.equal(face(ids.page).querySelector('.board-card-comments').classList.contains('waiting'), false);
  // The card it came from opens from the comment.
  comments()[0].querySelector('.board-comment-from').click(); await flush();
  assert.equal(ui.$('board-drawer-title').textContent, 'Review · Codex', 'The drawer shows the card in Review: the one the comment came from.');
  assert.match(drawer().textContent, /After this card · 1[\s\S]*Build the checkout page/);
});

test('What’s New thanks a release’s contributors, and a name opens their GitHub profile',async()=>{
  const sentence='Thanks to @first-one for the feature, and to @third for the fixes.',launch={...clone(updateLaunch),updated:false};
  launch.releases[0].thanks=[{login:'first-one',text:sentence},{login:'second2',text:''},{login:'third',text:sentence},{login:'bad/../login',text:''},{login:'fourth',text:''}];
  const ui=await browser({setup:true,desktop:true,desktopControls:true,launch});ui.menu('whats-new');await flush();
  const blocks=ui.$('updates-content').querySelectorAll('.updates-thanks');assert.equal(blocks.length,1,'Only the release that credits someone thanks them.');
  const lines=blocks[0].querySelectorAll('p').map(line=>line.textContent);
  assert.deepEqual(lines,[sentence,'Thanks to @second2 and @fourth for contributing to this release.'],'A sentence naming two people shows once, and people only named share a line.');
  const names=blocks[0].querySelectorAll('.updates-contributor');assert.deepEqual(names.map(name=>name.textContent),['@first-one','@third','@second2','@fourth'],'A login that isn’t a GitHub name is left out.');
  names[1].click();await flush();assert.deepEqual(ui.externalLinks,['https://github.com/third']);
});

test('the side panel tabs keep one Tab stop, move with the arrow keys and keep focus when the panel changes (#26)',async()=>{
  const ui=await browser({layoutUI:true,insights:true,agentsUI:true,wide:true});await flush();
  ui.window.relayAgents.open();await flush();
  const tab=(panel,name)=>ui.$(panel+'-panel').querySelectorAll('.panel-tab').find(item=>item.dataset.panel===name);
  assert.deepEqual(ui.$('agents-panel').querySelectorAll('.panel-tab').map(item=>item.tabIndex),[0,-1,-1],'Only the tab showing is in the Tab order.');
  tab('agents','brief').focus();tab('agents','brief').click();await flush();
  assert.equal(ui.$('brief-panel').hidden,false);
  assert.equal(ui.document.activeElement,tab('brief','brief'),'Focus moves to the same tab in the panel now showing, not to the page.');
  const home=new UIEvent('keydown',{key:'Home'});tab('brief','brief').dispatchEvent(home);await flush();
  assert.equal(home.defaultPrevented,true);assert.equal(ui.$('agents-panel').hidden,false);assert.equal(ui.document.activeElement,tab('agents','agents'));
  const left=new UIEvent('keydown',{key:'ArrowLeft'});tab('agents','agents').dispatchEvent(left);await flush();
  assert.equal(left.defaultPrevented,true,'The arrow keys wrap around the row.');
  tab('agents','brief').click();await flush();
  assert.equal(ui.document.activeElement,tab('agents','agents'),'A click with the mouse leaves focus where it was.');
});

test('each finished turn\'s final answer keeps Copy in view, and Plan card results copy the answer they show (#189)', async () => {
  const ui = await browser({ boardUI: true, layoutUI: true, wide: true });
  const chat = ui.canonical.get('project-one');
  chat.messages.push(
    { id: 'u1', runId: 'run-1', role: 'user', text: 'First task', createdAt: '2026-11-01T10:00:00Z' },
    { id: 'a1-old', runId: 'run-1', role: 'assistant', provider: 'codex', text: 'Older answer.', createdAt: '2026-11-01T10:01:00Z' },
    { id: 'a1', runId: 'run-1', role: 'assistant', provider: 'codex', text: 'The final **Markdown** answer.', createdAt: '2026-11-01T10:02:00Z' },
    { id: 'u2', runId: 'run-2', role: 'user', text: 'Split task', createdAt: '2026-11-01T10:03:00Z' },
    { id: 'flow-final', role: 'assistant', provider: 'codex', splitResult: { id: 'split-1', parts: 2 }, text: 'Flow combined **Markdown** answer.', createdAt: '2026-11-01T10:04:00Z' },
    { id: 'notice', role: 'system', text: '“Cart page” finished. Its result is on the Plan for you to read and accept.', createdAt: '2026-11-01T10:04:30Z' },
  );
  await ui.window.relayUI.refresh(); await flush();
  const shownFinal = () => [...ui.$('messages').querySelectorAll('.message-actions-final')].map(row => row.closest('.message').id);
  // Each turn's final answer keeps Copy in view, older ones too; what the agent said along the way shows it on hover.
  assert.deepEqual(shownFinal(), ['message-a1', 'message-flow-final']);
  const flowCopy = ui.$('message-flow-final').querySelector('.message-copy');
  assert.equal(flowCopy.getAttribute('aria-label'), 'Copy message');
  // Copy comes first in an answer's row, so its icon lines up with the text; the time follows.
  assert.equal(flowCopy.parentNode.firstElementChild, flowCopy);
  assert.ok(flowCopy.parentNode.querySelector('.message-time'));
  flowCopy.click(); await flush();
  assert.equal(ui.copiedTexts.at(-1), 'Flow combined **Markdown** answer.');
  assert.equal(flowCopy.classList.contains('copied'), true);
  const oldCopy = ui.$('message-a1').querySelector('.message-copy');
  oldCopy.click(); await flush();
  assert.equal(ui.copiedTexts.at(-1), 'The final **Markdown** answer.');

  // While the agent is working, nothing it has said in this turn keeps Copy in view; earlier turns keep theirs.
  chat.messages.push(
    { id: 'u3', runId: 'run-3', role: 'user', text: 'Another task', createdAt: '2026-11-01T10:05:00Z' },
    { id: 'a3', runId: 'run-3', role: 'assistant', provider: 'codex', text: 'Looking at it.', status: 'streaming', createdAt: '2026-11-01T10:06:00Z' },
  );
  chat.status = 'running'; chat.activeRun = { id: 'run-3', provider: 'codex', startedAt: '2026-11-01T10:05:00Z' };
  await ui.window.relayUI.refresh(); await flush();
  assert.deepEqual(shownFinal(), ['message-a1', 'message-flow-final']);
  // Once it finishes, its answer is the one.
  chat.messages.at(-1).status = 'complete'; chat.messages.at(-1).text = 'Done.';
  chat.status = 'idle'; chat.lastRun = chat.activeRun; chat.activeRun = null;
  await ui.window.relayUI.refresh(); await flush();
  assert.deepEqual(shownFinal(), ['message-a1', 'message-flow-final', 'message-a3']);

  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.message-actions-final :is\(\.message-copy, \.message-remember\) \{ opacity: 1; \}/);
  // Remember is an icon with a name, beside Copy.
  const remember = ui.$('message-a3').querySelector('.message-remember');
  assert.equal(remember.textContent, '');
  assert.equal(remember.getAttribute('aria-label'), 'Remember');

  const shown = 'I checked the cart page.\n\n**Fix now**\n\n- The total rounds wrong.';
  const answer = `${shown}\n\n## Questions for you\n\n- Should the fix cover gift cards?\n\n\`\`\`json\n{"verdict":"pass"}\n\`\`\``;
  planChatBrowserRoutes(ui, { answer });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush(); await flush(); await flush();
  ui.$('board-columns').querySelectorAll('.board-card').find(item => item.textContent.includes('Cart page')).click();
  await flush(); await flush(); await flush();
  const result = ui.$('board-drawer-body').querySelector('.board-result');
  const copy = result.querySelector('.board-result-copy');
  assert.ok(copy, 'A Plan card result has a Copy button.');
  assert.equal(copy.getAttribute('aria-label'), 'Copy result');
  const row = copy.parentNode, around = row.parentNode.children;
  assert.ok(around[around.indexOf(row) - 1].classList.contains('board-result-answer'), 'Copy sits right under the answer it copies.');
  copy.click(); await flush();
  assert.equal(ui.copiedTexts.at(-1), shown, 'It copies the answer as shown, without the questions box or the verdict block.');
  assert.equal(copy.classList.contains('copied'), true);
});

test('each message starts with a heading, so a screen reader can move from message to message (#26)',async()=>{
  const ui=await browser({setup:true}),chat=ui.canonical.get('project-one');
  chat.messages.push({id:'u1',runId:'run-1',role:'user',text:'Add multiplication',createdAt:'2026-11-01T10:00:00Z'},{id:'a1',runId:'run-1',role:'assistant',provider:'codex',text:'Added it.',createdAt:'2026-11-01T10:01:00Z'});
  await ui.window.relayUI.refresh();
  const you=ui.$('message-u1').querySelector('h3');
  assert.equal(you.textContent,'You');assert(you.classList.contains('sr-only'),'Read by screen readers, not shown.');
  const thread=ui.$('messages').querySelectorAll('.run-thread-heading')[0];
  assert.equal(thread.getAttribute('role'),'heading');assert.equal(thread.getAttribute('aria-level'),'3');assert.match(thread.textContent,/Codex/);
});

test('entering and leaving Plan from the keyboard keeps focus on the button pressed (#26)',async()=>{
  const ui=await flowBrowser({boardUI:true,desktop:true,desktopControls:true}),plan=ui.$('open-plan'),shell=ui.$('app-shell');
  // A browser takes focus off an element that moves; Plan moves the header that holds the button.
  for(const host of [shell,ui.$('conversation-header').parentNode]){const insert=host.insertBefore.bind(host);host.insertBefore=(child,before)=>{if(child.contains?.(ui.document.activeElement))ui.document.activeElement=ui.document.body;return insert(child,before);};}
  plan.focus();plan.click();await flush();
  assert.equal(shell.classList.contains('plan'),true);
  assert.equal(ui.$('open-plan-label').textContent,'Exit Plan');
  assert.equal(ui.document.activeElement,plan,'Focus stays on Plan after the header moves.');
  plan.click();await flush();
  assert.equal(shell.classList.contains('plan'),false);assert.equal(ui.$('open-plan-label').textContent,'Plan');assert.equal(ui.document.activeElement,plan,'Focus stays on Exit Plan after the header moves back.');
});

// One Plan (#162): one Plan button, an agent's drafted cards to accept or discard, the Outline by group, and Auto.
test('the Plan shows drafted cards to accept or discard, lists cards by group in the Outline, and runs a card on Auto (#162)', async () => {
  const ui = await browser({ boardUI: true, wide: true }), posted = [];
  ui.window.confirm = () => true;
  const ids = { contract: 'd0000000-0000-4000-8000-000000000001', page: 'd0000000-0000-4000-8000-000000000002', rename: 'd0000000-0000-4000-8000-000000000003', search: 'd0000000-0000-4000-8000-000000000004', loose: 'd0000000-0000-4000-8000-000000000005' };
  const card = (id, title, column, extra = {}) => ({ id, title, column, notes: '', priority: 'normal', labels: [], due: null, commentCount: 0, agent: { provider: 'codex', model: null, effort: null }, auto: false, folderId: 'frontend', dependsOn: [], checks: [], group: null, role: 'builder', artifact: null, check: null, files: [], tier: 'standard', revision: 1, order: 1, attempts: [], createdAt: '2026-11-12T10:00:00.000Z', ...extra });
  const batch = { id: 'plan-1', summary: 'Contract first, then the page.', questions: ['Should items sync across devices?'], documents: ['brief.md', 'notes.txt', 'spec.docx'] };
  const draft = notes => ({ by: { kind: 'agent', provider: 'claude', model: 'opus' }, at: '2026-11-12T10:00:00.000Z', batch, notes });
  const board = { revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }], limits: {}, cards: [
    card(ids.contract, 'Agree the API', 'backlog', { agent: null, auto: true, tier: 'deep', role: 'backend', artifact: 'contract', group: 'Contracts', draft: draft([]), source: { kind: 'orchestrate', planId: 'plan-1', goal: 'Add saved items.' } }),
    card(ids.page, 'Build the page', 'backlog', { agent: null, auto: true, group: 'Build', role: 'frontend', dependsOn: [ids.contract], draft: draft(['It doesn’t say what done means. Add a check before running it.']), createdAt: '2026-11-12T10:00:01.000Z' }),
    card(ids.rename, 'Rename the helper', 'ready', { agent: null, auto: true, tier: 'light', group: 'Build', createdAt: '2026-11-12T10:00:02.000Z' }),
    card(ids.search, 'Speed up search', 'doing', { group: 'Build', taskState: { id: 't1', status: 'running', approvals: 0, provider: 'codex' }, createdAt: '2026-11-12T10:00:03.000Z' }),
    card(ids.loose, 'Update the docs', 'done', { createdAt: '2026-11-12T10:00:04.000Z' }),
  ] };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response(board);
    if (request.path.startsWith('/api/board/')) { posted.push({ path: request.path, body: clone(request.body) }); return response({ board }); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  // The one Plan button leads with the drafts waiting for you.
  assert.deepEqual([ui.$('open-plan').dataset.state, ui.$('open-plan-state').textContent], ['ready', '2']);
  assert.equal(ui.$('open-plan').title, 'Plan: 2 drafted cards waiting for you to accept or discard.');
  ui.$('open-plan').click(); await flush();
  assert.equal(ui.window.relayBoard.isOpen(), true);
  // A banner says who drafted the cards, the plan's summary and its questions, with Accept all and Discard.
  const banner = ui.$('board-drafts');
  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /Claude drafted 2 cards[\s\S]*Contract first, then the page\./);
  // A plan from documents (#155) says which.
  assert.match(banner.textContent, /Planned from brief\.md, notes\.txt and spec\.docx · Nothing runs until you accept · Plan checks noted something on 1 card\./);
  // Its questions can be answered there (#162): a question with no choices takes your own words.
  assert.match(banner.textContent, /Claude has 1 question[\s\S]*Should items sync across devices\?/);
  assert.equal(banner.querySelectorAll('button').find(item => item.textContent === 'Update the plan').disabled, true, 'Nothing to send until a question is answered.');
  banner.querySelectorAll('button').find(item => item.textContent === 'Accept all 2 cards').click(); await flush();
  assert.deepEqual(posted.at(-1), { path: '/api/board/drafts', body: { action: 'accept', ids: [ids.contract, ids.page] } });
  // A draft says so on its card and in its drawer, where it is accepted or discarded rather than run.
  const find = id => ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === id);
  assert.match(find(ids.page).textContent, /Draft/); assert.match(find(ids.page).textContent, /Smart/); assert.match(find(ids.page).textContent, /Frontend/);
  assert.notEqual(find(ids.page).draggable, true, 'A draft isn’t dragged to Ready; it is accepted.');
  find(ids.page).click(); await flush();
  const drawer = () => ui.$('board-drawer-body'), action = text => [...(ui.$('board-drawer-actions')?.querySelectorAll('button') || []), ...ui.$('board-drawer-body').querySelectorAll('button')].find(item => item.textContent === text);
  assert.equal(ui.$('board-drawer-title').textContent, 'Draft · Smart');
  assert.match(drawer().textContent, /Claude · opus drafted this card\. Edit it, then accept or discard it\./);
  assert.match(drawer().textContent, /doesn’t say what done means/);
  assert.equal(action('Run'), undefined); assert.ok(action('Accept'));
  action('Discard').click(); await flush();
  assert.deepEqual(posted.at(-1), { path: '/api/board/drafts', body: { action: 'discard', ids: [ids.page] } });
  // The Outline lists the cards by group, in the order they can run, with cards in no group last.
  ui.$('board-outline-mode').click(); await flush();
  assert.deepEqual([ui.$('board-outline').hidden, ui.$('board-columns').hidden], [false, true]);
  const groups = () => ui.$('board-outline').querySelectorAll('.board-outline-group');
  assert.deepEqual(groups().map(item => item.querySelector('.board-outline-name').textContent), ['Contracts', 'Build', 'Not in a group']);
  assert.deepEqual(groups()[1].querySelectorAll('.board-outline-title').map(item => item.textContent), ['Rename the helper', 'Speed up search', 'Build the page']);
  assert.match(groups()[1].querySelector('.board-outline-progress').textContent, /0 of 3 cards done/);
  assert.match(groups()[1].querySelectorAll('.board-outline-meta')[2].textContent, /^Draft · Frontend · Smart · after “Agree the API”/);
  // For screen readers each group is a top heading naming its list of cards (#97).
  const heading = groups()[1].querySelector('.board-outline-name');
  assert.equal(heading.tagName, 'H2');
  assert.equal(groups()[1].querySelector('.board-outline-cards').getAttribute('aria-labelledby'), heading.id);
  // Up, Down, Home and End move between cards across groups.
  const rows = () => ui.$('board-outline').querySelectorAll('.board-outline-card');
  const press = (key, from) => { const event = new UIEvent('keydown', { key }); event.target = from; ui.$('board-outline').dispatchEvent(event); return event; };
  const first = rows()[0], second = rows()[1], last = rows().at(-1);
  assert.equal(press('ArrowDown', first).defaultPrevented, true); assert.equal(ui.document.activeElement, second);
  press('ArrowUp', second); assert.equal(ui.document.activeElement, first);
  press('End', first); assert.equal(ui.document.activeElement, last);
  press('Home', last); assert.equal(ui.document.activeElement, first);
  // Closing a card's drawer with Esc puts focus back on its row in the List, not lost on the page.
  second.click(); await flush();
  const id = second.dataset.card;
  ui.$('board-view').dispatchEvent(new UIEvent('keydown', { key: 'Escape' })); await flush();
  assert.equal(ui.document.activeElement?.dataset?.card, id);
  // A group stops as one, and runs its Ready cards; a card on Auto runs with the agent shown for it.
  groups()[1].querySelectorAll('button').find(item => item.textContent === 'Stop').click(); await flush();
  assert.deepEqual(posted.at(-1), { path: '/api/board/stop', body: { ids: [ids.search] } });
  groups()[1].querySelectorAll('button').find(item => item.textContent === 'Run 1 Ready card…').click(); await flush();
  assert.equal(ui.$('board-drawer-title').textContent, 'Run Ready cards');
  assert.match(drawer().textContent, /Rename the helper/);
  action('Run 1 card').click(); await flush();
  const run = posted.at(-1);
  assert.deepEqual([run.path, run.body.ids, Object.keys(run.body.assignments)], ['/api/board/run', [ids.rename], [ids.rename]]);
  assert.equal(typeof run.body.assignments[ids.rename].provider, 'string');
  // A card's editor offers Auto beside the agents, a size, and the plan details folded away until used.
  ui.$('board-columns-mode').click(); await flush();
  find(ids.rename).click(); await flush();
  const segment = name => drawer().querySelectorAll('.board-segment').find(item => item.getAttribute('aria-label') === name);
  const agents = drawer().querySelector('select[aria-label="Agent"]');
  assert.equal(agents.value, 'auto'); assert.deepEqual(agents.querySelectorAll('option').map(item => item.value), ['auto', 'codex', 'claude', 'gemini']);
  assert.match(drawer().textContent, /Routing picks the agent, model and effort when the card runs/);
  assert.deepEqual(segment('Mode').querySelectorAll('button').map(item => [item.textContent, item.getAttribute('aria-pressed')]), [['Saver', 'false'], ['Smart', 'true'], ['Ultra', 'false']], 'Auto shows its three modes, the workspace’s chosen until the card picks one.');
  assert.match(drawer().textContent, /Mode follows the workspace, now Smart/);
  assert.equal(drawer().querySelector('select[aria-label="Size of the card"]'), null, 'Routing rates the card itself, so there is no Size to choose.');
  assert.ok(drawer().querySelectorAll('.board-field-label').some(item => item.textContent === 'Group'), 'Group is its own field, outside the folded details.');
});

test('a review card shows its verdict, its findings on the cards they name and the repair round, and waits for you when it can’t settle them (#89)', async () => {
  const ui = await browser({ boardUI: true, wide: true }), posted = [];
  ui.window.confirm = () => true;
  const card = (id, title, column, extra = {}) => ({ id, title, column, notes: '', priority: 'normal', labels: [], due: null, commentCount: 0, agent: { provider: 'codex', model: null, effort: null }, auto: false, folderId: 'frontend', dependsOn: [], checks: [], group: null, role: 'builder', artifact: null, check: null, files: [], tier: 'standard', revision: 1, order: 1, attempts: [], createdAt: '2026-11-12T10:00:00.000Z', ...extra });
  const ids = { api: 'e0000000-0000-4000-8000-000000000001', review: 'e0000000-0000-4000-8000-000000000002' };
  const task = extra => ({ id: 't-review', status: 'complete', approvals: 0, provider: 'codex', tests: 'unverified', ...extra });
  const findings = [{ card: 'Build the API', cardId: ids.api, cardTitle: 'Build the API', problem: 'Sessions aren’t checked on delete.', fix: 'Require one.', file: 'src/items.js' }];
  let review = { status: 'repairing', verdict: 'changes', round: 1, reason: 'Repairing 1 card, then reviewing again.', waiting: null, accepted: false, findings, repairs: [{ cardId: ids.api, title: 'Build the API', count: 1, status: 'running' }], earlier: 0 };
  const board = () => ({ revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }], limits: {}, cards: [
    card(ids.api, 'Build the API', 'doing', { task: 't-api', taskState: { id: 't-api', status: 'running', approvals: 0, provider: 'codex', repairOf: { cardId: ids.review, title: 'Review the API', running: true } } }),
    card(ids.review, 'Review the API', 'review', { role: 'reviewer', dependsOn: [ids.api], task: 't-review', result: { status: 'complete', summary: 'Read it.', files: 0, tests: 'unverified' }, taskState: task({ holds: true, review, notIndependent: true }) }),
  ] });
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response(board());
    if (request.path.startsWith('/api/board/')) { posted.push({ path: request.path, body: clone(request.body) }); return response({ board: board() }); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.window.relayBoard.open(); await flush();
  const find = id => ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === id);
  // The card being repaired says so, and whose findings it is fixing.
  assert.match(find(ids.api).textContent, /Repairing/);
  assert.match(find(ids.review).textContent, /Repairing/);
  assert.match(find(ids.review).querySelector('.orchestration-step-role').title, /Not independent/);
  find(ids.review).click(); await flush();
  const drawer = () => ui.$('board-drawer-body').textContent, buttons = () => [...(ui.$('board-drawer-actions')?.querySelectorAll('button') || []), ...ui.$('board-drawer-body').querySelectorAll('button')].map(item => item.textContent);
  assert.match(drawer(), /Found 1 problem. One repair round, then a second review./);
  assert.match(drawer(), /Sessions aren’t checked on delete.[\s\S]*On “Build the API” · src\/items\.js · Fix: Require one./);
  assert.match(drawer(), /Repairing: “Build the API”/);
  assert.match(drawer(), /Not independent: it ran on an agent that built what it checks/);
  assert.ok(!buttons().includes('Continue anyway'), 'Nothing to decide while it repairs.');
  // Findings left after the repair round wait for you.
  review = { ...review, status: 'held', reason: 'The review still found 1 problem after the repair round. The cards after it wait for you: continue anyway, or send cards back.', repairs: [{ cardId: ids.api, title: 'Build the API', count: 1, status: 'done', tests: 'passed' }] };
  await ui.window.relayUI.refresh(); await ui.window.relayBoard.refresh?.(); await flush();
  ui.window.relayBoard.close?.(); ui.window.relayBoard.open(); await flush();
  find(ids.review).click(); await flush();
  assert.match(find(ids.review).textContent, /Changes needed/);
  assert.match(drawer(), /Still found 1 problem./);
  assert.match(drawer(), /Repaired: “Build the API” · tests passed/);
  assert.equal(ui.$('board-drawer-body').querySelector('.board-review-badge')?.textContent, 'Changes needed');
  [...(ui.$('board-drawer-actions')?.querySelectorAll('button') || []), ...ui.$('board-drawer-body').querySelectorAll('button')].find(item => item.textContent === 'Continue anyway').click(); await flush();
  assert.deepEqual(posted.at(-1), { path: `/api/board/cards/${ids.review}/continue`, body: {} });
  // When a Reviewer card is misconfigured with files to change, its drawer warns and offers a one-click Change to Builder & send back.
  const origBoard = board;
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') {
      const b = origBoard();
      b.cards[1].files = ['output/audit.md'];
      return response(b);
    }
    if (request.path.startsWith('/api/board/')) { posted.push({ path: request.path, body: clone(request.body) }); return response({ board: origBoard() }); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.window.relayBoard.close?.(); ui.window.relayBoard.open(); await flush();
  find(ids.review).click(); await flush();
  assert.match(drawer(), /Reviewer cards are read-only and cannot create or edit files \(output\/audit\.md\)\. Change role to Builder\?/);
  ui.$('board-drawer-body').querySelectorAll('button').find(item => item.textContent === 'Change to Builder & send back').click(); await flush();
  assert.deepEqual(posted.slice(-2).map(p => p.path), [`/api/board/cards/${ids.review}/edit`, `/api/board/cards/${ids.review}/send-back`]);
  assert.equal(posted.at(-2).body.role, 'builder');
});

test('a major card shows its subtasks as they run, with the ones to come to edit, remove or add, and Pause (#155)', async () => {
  const ui = await browser({ boardUI: true, wide: true }), posted = [];
  ui.window.confirm = () => true;
  const ids = { major: 'e0000000-0000-4000-8000-000000000001', next: 'e0000000-0000-4000-8000-000000000002' };
  const card = (id, title, column, extra = {}) => ({ id, title, column, notes: '', priority: 'normal', labels: [], due: null, commentCount: 0, agent: { provider: 'codex', model: null, effort: null }, auto: false, folderId: 'frontend', dependsOn: [], checks: [], group: null, role: 'builder', artifact: null, check: null, files: [], tier: 'standard', split: false, subtasks: [], revision: 1, order: 1, attempts: [], createdAt: '2026-11-12T10:00:00.000Z', ...extra });
  const subtasks = [
    { id: 's1', title: 'Add the cart', instructions: 'A cart model.', tier: 'light', agent: null, status: 'done', summary: 'Added the cart and its tests.', provider: 'codex', model: 'gpt-6.1-sol', by: { kind: 'agent' } },
    { id: 's2', title: 'Add the receipt', instructions: 'A receipt page.', tier: 'deep', agent: null, status: 'running', by: { kind: 'agent' } },
    { id: 's3', title: 'Email it', instructions: '', tier: 'standard', agent: { provider: 'claude', model: null, effort: null }, status: 'pending', by: { kind: 'you' } },
  ];
  const board = { revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }], limits: {}, schedules: [], cards: [
    card(ids.major, 'Build checkout', 'doing', { split: true, subtasks, taskState: { id: 't1', status: 'running', approvals: 0, provider: 'codex' } }),
    card(ids.next, 'Ship search', 'ready', { split: true }),
  ] };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response(board);
    if (request.path.startsWith('/api/board/')) { posted.push({ path: request.path, body: clone(request.body) }); return response({ board }); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  const face = id => ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === id);
  // On its face: how far its subtasks have got, or that it needs some before it can run.
  assert.equal(face(ids.major).querySelector('.board-card-progress-text').textContent, '1/3');
  assert.match(face(ids.major).getAttribute('aria-label'), /1 of 3 subtasks done/);
  assert.equal(face(ids.next).querySelector('.board-card-state').textContent, 'Needs subtasks');
  face(ids.major).click(); await flush();
  const drawer = () => ui.$('board-drawer-body'), panel = () => drawer().querySelector('.board-subtasks');
  const rows = () => panel().querySelectorAll('.board-subtask');
  assert.match(drawer().textContent, /Add the receiptWorking/);
  assert.equal(panel().querySelector('h4').textContent, 'Subtasks · 1 of 3 done');
  assert.deepEqual(rows().map(row => row.querySelector('.board-subtask-title').textContent), ['Add the cart', 'Add the receipt', 'Email it']);
  assert.deepEqual(rows().slice(0, 2).map(row => row.querySelector('.board-subtask-state').textContent), ['Done', 'Working']);
  assert.equal(rows()[0].querySelector('.board-subtask-agent').textContent, 'Codex · gpt-6.1-sol', 'A done subtask says who did it.');
  assert.equal(rows()[0].querySelector('.board-subtask-summary').textContent, 'Added the cart and its tests.');
  // Only the ones to come can be edited, removed or given to someone else.
  assert.deepEqual(rows().map(row => row.querySelectorAll('button').map(item => item.textContent)), [[], [], ['Edit', 'Remove']]);
  const who = () => rows()[2].querySelector('select');
  assert.equal(who().value, 'claude');
  const press = (text, within = panel()) => within.querySelectorAll('button').find(item => item.textContent === text).click();
  press('Pause after this subtask'); await flush();
  assert.deepEqual(posted.at(-1), { path: `/api/board/cards/${ids.major}/subtasks`, body: { action: 'pause' } });
  press('Remove', rows()[2]); await flush();
  assert.deepEqual(posted.at(-1).body, { action: 'remove', subtaskId: 's3' });
  // Who does it saves at once: as the card, Smart, or an agent and its model.
  who().value = 'smart'; who().dispatchEvent(new UIEvent('change')); await flush();
  assert.deepEqual(posted.at(-1).body, { action: 'edit', subtaskId: 's3', auto: true });
  who().value = ''; who().dispatchEvent(new UIEvent('change')); await flush();
  assert.deepEqual(posted.at(-1).body, { action: 'edit', subtaskId: 's3', agent: null, auto: false });
  press('Edit', rows()[2]); await flush();
  const form = () => panel().querySelector('.board-subtask-form');
  const [title, notes] = form().querySelectorAll('.board-input');
  assert.equal(title.value, 'Email it');
  typeInto(notes, 'Send it to the buyer.'); await flush();
  press('Save', form()); await flush();
  assert.deepEqual(posted.at(-1).body, { action: 'edit', subtaskId: 's3', title: 'Email it', instructions: 'Send it to the buyer.', tier: 'standard' });
  press('Add'); await flush();
  typeInto(form().querySelector('.board-input'), 'Print it'); await flush();
  assert.equal(form().querySelector('.board-segment'), null, 'A subtask has no Light, Standard or Deep choice: the card decides.');
  assert.equal(form().querySelector('select'), null, 'Who runs a subtask is set on its row, not in the form.');
  press('Add', form()); await flush();
  assert.deepEqual(posted.at(-1).body, { action: 'add', title: 'Print it', instructions: '', tier: 'standard' });
  // A major card with no subtasks says it needs them, and an agent splits it on request, reading only.
  ui.$('board-drawer-close')?.click(); await flush();
  face(ids.next).click(); await flush();
  assert.match(panel().textContent, /This card runs through its subtasks, so it needs at least one before it can run/);
  assert.equal(drawer().querySelector('.board-split-edit'), null, 'There is no split-when-it-starts setting any more.');
  press('Split with an agent…'); await flush();
  assert.match(panel().textContent, /Each card is split with its own agent, model or Auto mode\. One read-only run, counted toward your usage/);
  assert.match(panel().querySelector('.board-split-runs').textContent, /: 1 card/, 'The confirmation says who splits which cards.');
  press('Split the card', panel().querySelector('.board-split-confirm')); await flush();
  assert.equal(posted.at(-1).path, '/api/board/split');
  assert.deepEqual(posted.at(-1).body.ids, [ids.next]);
  assert.equal(typeof posted.at(-1).body.provider, 'string');
});

test('a running Plan shows each card’s agent, step and usage live, marks its arrows and test gates, and opens a running card’s task beside it (#162)', async () => {
  const ui = await browser({ boardUI: true, wide: true }), conversation = ui.canonical.get('project-one');
  ui.window.confirm = () => true;
  const ids = { base: 'f0000000-0000-4000-8000-000000000001', search: 'f0000000-0000-4000-8000-000000000002', ui: 'f0000000-0000-4000-8000-000000000003', footer: 'f0000000-0000-4000-8000-000000000004', docs: 'f0000000-0000-4000-8000-000000000005' };
  const card = (id, title, column, extra = {}) => ({ id, title, column, notes: '', priority: 'normal', labels: [], due: null, commentCount: 0, agent: { provider: 'codex', model: null, effort: null }, auto: false, folderId: 'frontend', dependsOn: [], checks: [], group: null, role: 'builder', artifact: null, check: null, files: [], tier: 'standard', split: false, subtasks: [], revision: 1, order: 1, attempts: [], createdAt: '2026-11-12T10:00:00.000Z', ...extra });
  const board = { revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }], limits: {}, schedules: [], cards: [
    card(ids.base, 'Add the index', 'done', { at: { x: 0, y: 0 }, result: { status: 'complete', summary: 'Added it.', files: 1, tests: 'passed' } }),
    card(ids.search, 'Speed up search', 'doing', { at: { x: 320, y: 0 }, dependsOn: [ids.base], taskState: { id: 't1', status: 'running', approvals: 0, provider: 'codex', model: 'gpt-6.1-sol', effort: 'high', usage: { workedMs: 0, activeSince: null, tokens: 0, spendUSD: 0, retries: 0, reviews: 0, handoffs: 0 } } }),
    card(ids.ui, 'Show the results', 'ready', { at: { x: 640, y: 0 }, dependsOn: [ids.search] }),
    card(ids.footer, 'Fix the footer', 'review', { at: { x: 0, y: 300 }, result: { status: 'complete', summary: 'Moved it.', files: 2, tests: 'failed', testsReason: 'One test failed.' }, taskState: { id: 't2', status: 'complete', provider: 'claude', tests: 'failed', holds: true, usage: { workedMs: 120000, activeSince: null, tokens: 3000, spendUSD: 0, retries: 0, reviews: 0, handoffs: 0 } } }),
    card(ids.docs, 'Document the footer', 'ready', { at: { x: 320, y: 300 }, dependsOn: [ids.footer] }),
  ] };
  let loads = 0;
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') { loads++; return response(board); }
    if (request.path.startsWith('/api/board/')) return response({ board });
    return next();
  });
  const running = extra => ({ id: 't1', title: 'Speed up search', status: 'running', provider: 'codex', folderId: 'frontend', folderName: 'Frontend', board: { cardId: ids.search }, runningProvider: 'codex', runningModel: 'gpt-6.1-sol', runningEffort: 'high', runningPhase: 'tool', runningStep: null, approvals: 0, usage: { workedMs: 5 * 60000, activeSince: null, tokens: 12300, spendUSD: 0, retries: 1, reviews: 0, handoffs: 0 }, ...extra });
  conversation.parallelTasks = [running()];
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  const face = id => ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === id);
  // On its face: the agent, model and effort its run is on, what it's doing now and what it has used.
  const working = face(ids.search);
  assert.ok(working.classList.contains('live'), 'A card that is working now is marked.');
  assert.equal(working.querySelector('.board-card-agent').textContent, 'Codex');
  assert.equal(working.querySelector('.board-card-agent').title, 'Codex · gpt-6.1-sol · High effort', 'The model and effort are in the tooltip.');
  assert.equal(working.querySelector('.board-card-now').textContent, 'Running tools');
  assert.equal(working.querySelector('.board-card-used').textContent, '5m · 12k');
  assert.equal(working.querySelector('.board-card-used').title, 'Used so far: 5 min · 12k tokens · retried once');
  assert.match(working.getAttribute('aria-label'), /Running tools\. so far 5 min, 12k tokens, retried once/);
  assert.equal(face(ids.ui).querySelector('.board-card-live'), null, 'Only running cards are watched.');
  // The whole Plan's usage so far, beside its progress, out of the status region's announcements.
  const totals = ui.$('board-progress').querySelector('.board-progress-used');
  assert.equal(totals.textContent, '7 min · 15k tokens');
  assert.equal(totals.getAttribute('aria-hidden'), 'true');
  // What the run does next is written into the same card, without reading the Plan again.
  const before = loads;
  conversation.parallelTasks = [running({ runningPhase: 'responding', runningStep: 'Add the cache', usage: { workedMs: 6 * 60000, activeSince: null, tokens: 20000, spendUSD: 0.42, retries: 1, reviews: 0, handoffs: 1 } })];
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(loads, before, 'A new step doesn’t read the Plan again.');
  assert.equal(face(ids.search), working, 'The card keeps its element.');
  assert.equal(working.querySelector('.board-card-now').textContent, 'On “Add the cache”');
  assert.equal(working.querySelector('.board-card-used').textContent, '6m · 20k · $0.42');
  assert.equal(working.querySelector('.board-card-used').title, 'Used so far: 6 min · 20k tokens · $0.42 · retried once · handed off once');
  // A run that ends, or a new one with another model, reads the Plan again: a major card's subtasks move on then.
  conversation.parallelTasks = [running({ runningModel: 'gpt-6.1-terra' })];
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(loads, before + 1);
  // Needing an approval or an answer shows on the card and is said once.
  conversation.parallelTasks = [running({ runningModel: 'gpt-6.1-terra', approvals: 1 })];
  board.cards[1].taskState.approvals = 1;
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(face(ids.search).querySelector('.board-card-now').textContent, 'Needs you: an approval or a question');
  assert.ok(face(ids.search).querySelector('.board-card-now').classList.contains('attention'));
  // Choosing a running card in Draft opens it locked, with the run's lines, and its task is followed in Run (#191): the
  // chat stays as you left it.
  ui.$('plan-chat-hide').click(); await flush();
  assert.equal(ui.$('board-chat').getAttribute('aria-pressed'), 'false');
  face(ids.search).click(); await flush();
  assert.equal(ui.$('board-chat').getAttribute('aria-pressed'), 'false', 'Choosing a working card in Draft doesn’t open its task.');
  assert.ok([...ui.$('board-drawer-actions').querySelectorAll('button')].some(item => item.textContent === 'Follow it in Run'));
  const watch = ui.$('board-drawer-body').querySelector('.board-watch');
  assert.equal(watch.querySelector('.board-card-who').textContent, 'Codex · gpt-6.1-terra · High effort');
  assert.match(watch.querySelector('.board-card-now').textContent, /Needs you/);
  ui.$('board-drawer-close')?.click(); await flush();
  // On the Canvas, the arrows say what moves along them: work arriving at a running card, a card waiting on one still
  // working, and a failed test gate holding the card after it.
  ui.$('board-canvas-mode').click(); await flush();
  const link = (from, to) => ui.$('board-space').querySelectorAll('.board-link').find(path => path.dataset.from === from && path.dataset.to === to);
  assert.equal(link(ids.base, ids.search).dataset.flow, 'feeding');
  assert.equal(link(ids.search, ids.ui).dataset.flow, 'working');
  assert.equal(link(ids.footer, ids.docs).dataset.flow, 'held');
  const gates = ui.$('board-space').querySelectorAll('.board-link-gate');
  assert.deepEqual(gates.map(chip => chip.textContent), ['Tests failed']);
  // The List says the same in words, for the keyboard and screen readers.
  ui.$('board-outline-mode').click(); await flush();
  const row = ui.$('board-outline').querySelectorAll('.board-outline-live');
  assert.equal(row.length, 1);
  assert.match(row[0].textContent, /^Codex · gpt-6\.1-terra · High effort · Needs you: an approval or a question · 5 min/);
});

test('a card or the whole Plan can be closed to agents, and the Plan or a card attaches to the next message with its size (#97)', async () => {
  const ui = await browser({ boardUI: true, filesUI: true, wide: true }), posted = [];
  const ids = { open: 'c0000000-0000-4000-8000-000000000011', shut: 'c0000000-0000-4000-8000-000000000012' };
  const card = (id, title, extra = {}) => ({ id, title, column: 'ready', notes: '', priority: 'normal', labels: [], due: null, commentCount: 0, agent: { provider: 'codex', model: null, effort: null }, folderId: 'frontend', dependsOn: [], checks: [], revision: 1, order: 1, attempts: [], closed: false, ...extra });
  const board = { revision: 1, closed: false, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }], limits: {}, schedules: [], cards: [card(ids.open, 'Build the form'), card(ids.shut, 'Salary bands', { closed: true })] };
  const snapshot = { id: 'a'.repeat(64), name: 'Plan.md', mime: 'text/plain', kind: 'text', bytes: 3000, plan: { cards: 1, whole: true } };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response(board);
    if (!request.path.startsWith('/api/board/')) return next();
    posted.push({ path: request.path, body: request.body });
    if (request.path === '/api/board/access') { board.closed = request.body.closed; return response({ closed: board.closed, board }); }
    if (request.path === '/api/board/attach') return response({ attachment: snapshot, cards: 1, leftOut: 1 }, 201);
    if (request.path === '/api/board/export') return response({ markdown: '# Plan\n', filename: 'codeshi-board.md' });
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  const face = id => ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === id);
  assert.equal(face(ids.shut).querySelector('.board-card-closed').textContent, 'Closed');
  assert.match(face(ids.shut).getAttribute('aria-label'), /closed to agents/);
  assert.equal(face(ids.open).querySelector('.board-card-closed'), null);
  // A closed card's drawer: its setting, and Run, Schedule and Attach turned off with the reason.
  face(ids.shut).click(); await flush();
  const drawer = () => ui.$('board-drawer-body'), named = text => [...(ui.$('board-drawer-actions')?.querySelectorAll('button') || []), ...ui.$('board-drawer-body').querySelectorAll('button')].find(item => item.textContent === text);
  assert.equal(drawer().querySelector('.board-closed-edit').children[0].checked, true);
  assert.equal(named('Run').getAttribute('aria-disabled'), 'true'); assert.match(named('Run').title, /Closed to agents/);
  { const before = posted.length; named('Run').click(); await flush();
    assert.equal(posted.length, before, 'A closed card isn’t run.');
    assert.match(ui.$('board-drawer-error').textContent, /can’t run yet\. Closed to agents/, 'Clicking Run says why inside the card.');
    assert.equal(ui.$('board-error').hidden, true, 'Not above the Plan, where the open card hides it.'); }
  assert.equal(named('Schedule…').disabled, true); assert.equal(named('Attach to message').disabled, true);
  // Export offers to include closed cards, off by default.
  ui.$('board-export').click(); await flush();
  assert.equal(ui.$('board-export-menu').hidden, false);
  assert.equal(ui.$('board-export-include-row').hidden, false);
  assert.equal(ui.$('board-export-include').checked, false);
  assert.equal(ui.$('board-export-closed').textContent, 'Include 1 closed card');
  ui.$('board-export-md').click(); await flush();
  assert(ui.requests.some(request => request.path === '/api/board/export'), 'The default leaves closed cards out.');
  assert(!ui.requests.some(request => request.path === '/api/board/export' && request.params.closed === 'include'));
  assert.equal(ui.$('board-export-menu').hidden, true);
  ui.$('board-export').click(); await flush();
  assert.equal(ui.$('board-export-include').checked, false, 'Including them is chosen each time.');
  ui.$('board-export-include').checked = true; ui.$('board-export-md').click(); await flush();
  assert(ui.requests.some(request => request.path === '/api/board/export' && request.params.closed === 'include'));
  // The whole Plan: closing it asks first, then the banner says what it means and nothing can run or be attached.
  assert.equal(ui.$('board-agents').getAttribute('aria-pressed'), 'false');
  let asked = ''; ui.window.confirm = text => { asked = text; return true; };
  ui.$('board-agents').click(); await flush();
  assert.match(asked, /Close this Plan to agents\?/);
  assert.deepEqual(posted.at(-1), { path: '/api/board/access', body: { closed: true } });
  assert.equal(ui.$('board-agents').getAttribute('aria-pressed'), 'true'); assert.equal(ui.$('board-agents-label').textContent, 'Closed to agents');
  assert.equal(ui.$('board-closed-note').hidden, false); assert.equal(ui.$('board-attach'), null, 'The message box sends the Plan, so the menu has no Attach.');
  assert.match(ui.$('plan-context').textContent, /^Plan closed to agents/, 'The message box says nothing from it goes with a message.');
  assert.equal(face(ids.open).querySelector('.board-card-closed'), null, 'With the whole Plan closed, the banner says it once.');
  ui.$('board-agents').click(); await flush();
  assert.deepEqual(posted.at(-1), { path: '/api/board/access', body: { closed: false } });
  assert.equal(ui.$('board-closed-note').hidden, true);
  // A card's Attach to message: the card joins the message's attachments with its size, and the chat beside the Plan shows.
  ui.$('plan-chat-hide').click(); await flush();
  assert.equal(ui.$('app-shell').classList.contains('plan-chat-hidden'), true);
  face(ids.open).click(); await flush();
  named('Attach to message').click(); await flush();
  assert.deepEqual(posted.at(-1), { path: '/api/board/attach', body: { cardId: ids.open } });
  assert.equal(ui.window.relayBoard.isOpen(), true, 'The Plan stays.'); assert.equal(ui.$('app-shell').classList.contains('plan-chat-hidden'), false, 'The hidden chat comes back.');
  assert.equal(ui.document.activeElement?.id, 'message-input');
  assert.deepEqual([...ui.window.relayFiles.ids()], [snapshot.id]);
  assert.match(ui.$('attachment-list').textContent, /Plan\.md.*3 KB/);
  assert.equal(ui.$('notice-text').textContent, '“Build the form” is attached to your next message: 3 KB of text. 1 card closed to agents is left out.', 'It says what was attached, its size and what was left out.');
});

test('drafts accept and discard can be undone and redone across views via the inline banner or ⌘Z/⇧⌘Z (#162)', async () => {
  const ui = await browser({ boardUI: true, wide: true }), posted = [];
  ui.window.confirm = () => true;
  const ids = { a: 'f0000000-0000-4000-8000-000000000001', b: 'f0000000-0000-4000-8000-000000000002' };
  const batch = { id: 'plan-undo-ui', summary: 'Undoable drafts.' };
  const mk = (id, title, order) => ({
    id, title, column: 'backlog', notes: '', priority: 'normal', labels: [], due: null, commentCount: 0,
    agent: null, auto: true, folderId: 'frontend', dependsOn: [], checks: [], group: null, role: 'builder',
    artifact: null, check: null, files: [], tier: 'standard', revision: 1, order, attempts: [],
    createdAt: '2026-11-12T10:00:00.000Z',
    draft: { by: { kind: 'agent', provider: 'claude', model: 'opus' }, at: '2026-11-12T10:00:00.000Z', batch, notes: [] },
  });
  let board = { revision: 1, closed: false, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }], limits: {}, schedules: [], suggest: null, cards: [mk(ids.a, 'First draft', 1), mk(ids.b, 'Second draft', 2)] };
  const snapshots = new Map();
  let seq = 0;
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response(clone(board));
    if (request.path === '/api/board/drafts') {
      const body = clone(request.body);
      posted.push(body);
      if (body.action === 'accept') {
        const undoId = `u-${++seq}`;
        snapshots.set(undoId, { kind: 'accept', cards: body.ids.map(id => clone(board.cards.find(c => c.id === id))) });
        for (const id of body.ids) { const c = board.cards.find(x => x.id === id); c.draft = null; c.column = 'ready'; }
        return response({ accepted: body.ids.length, ids: body.ids, undoId, board: clone(board) });
      }
      if (body.action === 'discard') {
        const undoId = `u-${++seq}`;
        snapshots.set(undoId, { kind: 'discard', cards: body.ids.map(id => clone(board.cards.find(c => c.id === id))) });
        board.cards = board.cards.filter(c => !body.ids.includes(c.id));
        return response({ discarded: body.ids.length, ids: body.ids, undoId, board: clone(board) });
      }
      if (body.action === 'undo') {
        const snap = snapshots.get(body.undoId);
        snapshots.delete(body.undoId);
        if (snap.kind === 'accept') {
          for (const prev of snap.cards) { const c = board.cards.find(x => x.id === prev.id); Object.assign(c, prev); }
        } else {
          board.cards.push(...snap.cards);
        }
        return response({ undone: snap.kind, count: snap.cards.length, ids: snap.cards.map(c => c.id), board: clone(board) });
      }
    }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  const banner = ui.$('board-drafts');

  // Accept all -> inline Undo banner appears in Columns view -> click Undo restores drafts.
  banner.querySelectorAll('button').find(b => b.textContent === 'Accept all 2 cards').click(); await flush();
  assert.deepEqual(posted.at(-1), { action: 'accept', ids: [ids.a, ids.b] });
  assert.equal(banner.hidden, false);
  assert.match(banner.querySelector('.board-draft-undo').textContent, /Accepted 2 drafts/);
  banner.querySelector('.board-draft-undo').querySelectorAll('button').find(b => b.textContent === 'Undo').click(); await flush();
  assert.deepEqual(posted.at(-1), { action: 'undo', undoId: 'u-1' });
  assert.equal(banner.querySelector('.board-draft-undo'), null);
  assert.ok(banner.querySelectorAll('button').find(b => b.textContent === 'Accept all 2 cards'));

  // Switch to Outline view, open First draft drawer and Discard -> undo with ⌘Z, redo with ⇧⌘Z.
  ui.$('board-outline-mode').click(); await flush();
  ui.$('board-outline').querySelectorAll('.board-outline-card').find(item => item.dataset.card === ids.a).click(); await flush();
  [...(ui.$('board-drawer-actions')?.querySelectorAll('button') || []), ...ui.$('board-drawer-body').querySelectorAll('button')].find(b => b.textContent === 'Discard').click(); await flush();
  assert.deepEqual(posted.at(-1), { action: 'discard', ids: [ids.a] });
  assert.match(banner.querySelector('.board-draft-undo').textContent, /Discarded 1 draft/);
  ui.$('board-view').dispatchEvent(new UIEvent('keydown', { key: 'z', metaKey: true })); await flush();
  assert.deepEqual(posted.at(-1), { action: 'undo', undoId: 'u-2' });
  assert.ok(ui.$('board-outline').querySelectorAll('.board-outline-card').find(item => item.dataset.card === ids.a));
  ui.$('board-view').dispatchEvent(new UIEvent('keydown', { key: 'z', metaKey: true, shiftKey: true })); await flush();
  assert.deepEqual(posted.at(-1), { action: 'discard', ids: [ids.a] });
  assert.equal(ui.$('board-outline').querySelectorAll('.board-outline-card').find(item => item.dataset.card === ids.a) || null, null);
});

test('Add next pre-links an empty card without Auto, and Suggest next confirms agent, model and usage before running (#162)', async () => {
  const ui = await browser({ boardUI: true, wide: true }), posted = [];
  const ids = {
    open: 'f1000000-0000-4000-8000-000000000001',
    shut: 'f1000000-0000-4000-8000-000000000002',
    next: 'f1000000-0000-4000-8000-000000000003',
    drafted: 'f1000000-0000-4000-8000-000000000004',
  };
  const card = (id, title, column, extra = {}) => ({
    id, title, column, notes: '', priority: 'normal', labels: [], due: null, commentCount: 0,
    agent: { provider: 'codex', model: null, effort: null }, auto: false, folderId: 'frontend', dependsOn: [],
    checks: [], group: 'Auth', role: 'builder', artifact: null, check: null, files: [], tier: 'standard',
    revision: 1, order: 1, attempts: [], closed: false, createdAt: '2026-11-12T10:00:00.000Z', ...extra,
  });
  let board = {
    revision: 1, closed: false, access: { mode: 'edit', approvalPolicy: 'ask' },
    folders: [{ id: 'frontend', name: 'Frontend' }, { id: 'backend', name: 'Backend' }],
    limits: {}, schedules: [], suggest: null,
    cards: [
      card(ids.open, 'Build auth', 'review', { at: { x: 100, y: 200 } }),
      card(ids.shut, 'Secret card', 'backlog', { closed: true, group: null }),
    ],
  };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response(clone(board));
    if (!request.path.startsWith('/api/board/')) return next();
    posted.push({ path: request.path, body: clone(request.body) });
    if (request.path === '/api/board/cards') {
      const created = card(ids.next, request.body.title, request.body.column || 'backlog', { ...request.body, agent: request.body.agent || null, auto: request.body.auto === true });
      board.cards.push(created);
      return response({ card: clone(created), board: clone(board) }, 201);
    }
    if (request.path === `/api/board/cards/${ids.open}/suggest`) {
      board.suggest = { id: 'sug-1', cardId: ids.open, cardTitle: 'Build auth', provider: request.body.provider, model: request.body.model, status: 'running', phase: 'reading files', toolCount: 2 };
      return response({ suggest: clone(board.suggest), board: clone(board) }, 202);
    }
    if (request.path === '/api/board/suggest/stop') {
      board.suggest = { id: 'sug-1', cardId: ids.open, cardTitle: 'Build auth', provider: 'codex', status: 'interrupted', summary: 'Stopped suggesting next cards.' };
      return response({ stopped: true, board: clone(board) });
    }
    if (request.path === '/api/board/suggest/dismiss') {
      board.suggest = null;
      return response({ dismissed: true, board: clone(board) });
    }
    return response({ board: clone(board) });
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();

  const face = id => ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === id);
  const drawer = () => ui.$('board-drawer-body');
  const btn = text => [...(ui.$('board-drawer-actions')?.querySelectorAll('button') || []), ...drawer().querySelectorAll('button')].find(item => item.textContent === text);

  // Closed card disables Suggest next, while Add next stays available.
  face(ids.shut).click(); await flush();
  assert.equal(btn('Suggest next').disabled, true);
  assert.match(btn('Suggest next').title, /Closed to agents/);
  assert.equal(btn('Add next').disabled, false);

  // Add next on open card pre-links dependsOn, inherits group/folderId, places right of card.at, and never defaults to Auto.
  face(ids.open).click(); await flush();
  btn('Add next').click(); await flush();
  assert.equal(ui.$('board-drawer-title').textContent, 'New card · Backlog');
  assert.equal(drawer().querySelector('select[aria-label="Agent"]').value, '', 'Add next never defaults to Auto or an agent.');
  assert.equal(drawer().querySelector('.board-wait-title').textContent, 'Build auth');
  typeInto(drawer().querySelector('.board-field-title'), 'Write auth docs'); await flush();
  btn('Add card').click(); await flush();
  assert.equal(posted.at(-1).path, '/api/board/cards');
  assert.deepEqual([posted.at(-1).body.dependsOn, posted.at(-1).body.group, posted.at(-1).body.folderId, posted.at(-1).body.auto, posted.at(-1).body.agent], [[ids.open], 'Auth', 'frontend', false, null]);
  assert.deepEqual(posted.at(-1).body.at, { x: 400, y: 200 });

  // Suggest next shows inline confirmation with agent, model and usage before posting.
  face(ids.open).click(); await flush();
  const countBefore = posted.length;
  btn('Suggest next').click(); await flush();
  assert.equal(posted.length, countBefore, 'Opening Suggest next makes no request before confirmation.');
  const confirmBox = drawer().querySelector('.board-suggest-confirm');
  assert.ok(confirmBox);
  assert.match(confirmBox.textContent, /Suggest follow-up cards with Codex/);
  assert.match(confirmBox.textContent, /One read-only run. Counts toward your usage./);
  btn('Cancel').click(); await flush();
  assert.equal(drawer().querySelector('.board-suggest-confirm'), null);
  assert.equal(posted.length, countBefore);

  // Confirming Suggest cards posts /suggest, shows running state + Stop, then interrupted + Dismiss.
  btn('Suggest next').click(); await flush();
  btn('Suggest cards').click(); await flush();
  assert.equal(posted.at(-1).path, `/api/board/cards/${ids.open}/suggest`);
  assert.match(ui.$('board-drafts').textContent, /Suggesting next cards after “Build auth”…/);
  assert.match(drawer().querySelectorAll('.board-suggest-status').find(item => item.classList.contains('running')).textContent, /reading files · 2 tool calls/);
  assert.equal(btn('Suggest next').disabled, true);
  ui.$('board-drafts').querySelectorAll('button').find(b => b.textContent === 'Stop').click(); await flush();
  assert.equal(posted.at(-1).path, '/api/board/suggest/stop');
  assert.match(ui.$('board-drafts').textContent, /Stopped suggesting after “Build auth”/);
  drawer().querySelectorAll('.board-suggest-status').find(item => item.classList.contains('trouble')).querySelectorAll('button').find(b => b.textContent === 'Dismiss').click(); await flush();
  assert.equal(posted.at(-1).path, '/api/board/suggest/dismiss');
  assert.equal(drawer().querySelector('.board-suggest-status'), null);

  // A suggest batch renders its origin in the banner and the card drawer.
  board.cards.push(card(ids.drafted, 'Verify auth callback', 'backlog', {
    agent: null, auto: true, dependsOn: [ids.open],
    draft: { by: { kind: 'agent', provider: 'codex', model: 'gpt-6.1' }, at: '2026-11-12T10:05:00.000Z', batch: { id: 'sug-2', kind: 'suggest', cardId: ids.open, cardTitle: 'Build auth', summary: 'Follow-up QA.' }, notes: [] },
  }));
  await ui.window.relayBoard.reload(); await flush();
  assert.match(ui.$('board-drafts').textContent, /Codex suggested 1 card after “Build auth”[\s\S]*Follow-up QA\./);
  face(ids.drafted).click(); await flush();
  assert.match(drawer().textContent, /Codex · gpt-6.1 drafted this card as a follow-up to “Build auth”/);
});

test('Suggest next’s questions are answered on the Plan before any card is drafted, and the answers go back to the same suggestion (#162)', async () => {
  const ui = await browser({ boardUI: true, wide: true }), posted = [];
  const id = 'f2000000-0000-4000-8000-000000000001';
  const questions = [{ question: 'Which login provider?', options: ['GitHub', 'Google'] }, { question: 'Where is it tested?', options: ['Staging', 'Local'] }];
  const asking = { id: 'sug-1', kind: 'suggest', cardId: id, cardTitle: 'Build auth', provider: 'codex', model: 'gpt-6.1-sol', effort: 'high', status: 'complete', summary: 'I’ll suggest the cards once the provider is chosen.', questions, cards: [] };
  const board = {
    revision: 1, closed: false, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }], limits: {}, schedules: [], suggest: clone(asking),
    cards: [{ id, title: 'Build auth', column: 'review', notes: '', priority: 'normal', labels: [], due: null, commentCount: 0, agent: { provider: 'codex', model: null, effort: null }, auto: false, folderId: 'frontend', dependsOn: [], checks: [], group: 'Auth', role: 'builder', artifact: null, check: null, files: [], tier: 'standard', revision: 1, order: 1, attempts: [], closed: false, createdAt: '2026-11-12T10:00:00.000Z' }],
  };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response(clone(board));
    if (!request.path.startsWith('/api/board/')) return next();
    posted.push({ path: request.path, body: clone(request.body) });
    if (request.path === `/api/board/cards/${id}/suggest`) {
      // The server carries on with the agent that asked, and says the run has your answers, not what they are.
      board.suggest = { id: 'sug-2', kind: 'suggest', cardId: id, cardTitle: 'Build auth', provider: 'codex', model: 'gpt-6.1-sol', effort: 'high', status: 'running', phase: 'starting', toolCount: 0, answered: true };
      return response({ suggest: clone(board.suggest), board: clone(board) }, 202);
    }
    if (request.path === '/api/board/suggest/dismiss') { board.suggest = null; return response({ dismissed: true, board: clone(board) }); }
    return response({ board: clone(board) });
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  const banner = () => ui.$('board-drafts'), panel = () => banner().querySelector('.board-questions'), send = () => panel().querySelector('.board-questions-send');
  // The questions wait above the cards, with who asked, and nothing was drafted.
  assert.equal(banner().hidden, false);
  assert.equal(banner().querySelector('.board-draft-asking').getAttribute('aria-label'), 'Questions before suggesting cards');
  assert.match(banner().textContent, /Codex has 2 questions before it suggests cards after “Build auth”/);
  assert.match(banner().textContent, /I’ll suggest the cards once the provider is chosen\./);
  assert.match(banner().textContent, /No cards suggested yet\. It suggests them once you answer, so nothing is drafted twice\./);
  assert.deepEqual(panel().querySelectorAll('.board-question-text').map(item => item.textContent), ['1Which login provider?', '2Where is it tested?']);
  assert.equal(panel().getAttribute('aria-label'), 'Codex’s questions');
  assert.deepEqual([send().textContent, send().disabled, send().title], ['Suggest cards', true, 'Answer at least one question first.']);
  // The card that was asked about says so, and sends you to the Plan to answer.
  const face = () => ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === id);
  face().click(); await flush();
  const status = ui.$('board-drawer-body').querySelectorAll('.board-suggest-status').find(item => item.classList.contains('asking'));
  assert.match(status.textContent, /It asked 2 questions before suggesting next cards/);
  assert.match(status.textContent, /Codex · gpt-6\.1-sol\. Answer them on the Plan, and it suggests the cards with your answers\./);
  status.querySelectorAll('button').find(item => item.textContent === 'Answer on the Plan').click(); await flush();
  assert.equal(ui.$('board-drawer').hidden, true, 'Answering happens on the Plan, so the card closes.');
  // One answer is enough to go on: the button says how many it has.
  const first = panel().querySelectorAll('.board-question-choices')[0].querySelectorAll('input')[0];
  first.checked = true; first.dispatchEvent(new UIEvent('change')); await flush();
  assert.deepEqual([send().textContent, send().disabled], ['Suggest cards with 1 of 2', false]);
  assert.match(send().title, /One read-only run, with the same agent, suggests the cards after “Build auth” with your answers\./);
  const before = posted.length;
  send().focus(); send().click(); await flush();
  // The answers go to the suggestion that asked: its id, what was asked and answered, and no new choice of agent.
  assert.equal(posted.length, before + 1);
  assert.equal(ui.document.activeElement.textContent, 'Stop', 'The button that sent them is gone, so the keyboard carries on from Stop.');
  assert.deepEqual(posted.at(-1), { path: `/api/board/cards/${id}/suggest`, body: { asked: 'sug-1', answers: '1. Which login provider?\n   GitHub', billingConfirmed: false } });
  // While it works with them, the banner says so and lists what you answered. The questions are gone.
  assert.equal(panel(), null);
  assert.match(banner().textContent, /Suggesting next cards after “Build auth”, with your answers…/);
  assert.deepEqual(banner().querySelector('.board-questions-sent').children.map(item => item.textContent), ['Which login provider?GitHub']);
  face().click(); await flush();
  assert.match(ui.$('board-drawer-body').querySelectorAll('.board-suggest-status').find(item => item.classList.contains('running')).textContent, /Suggesting next cards with your answers…/);
  // Questions you don't want to answer are dismissed like any other suggestion.
  board.suggest = clone(asking);
  await ui.window.relayBoard.reload(); await flush();
  assert.ok(panel(), 'A second round of questions shows the same way.');
  banner().querySelector('.board-draft-asking').querySelectorAll('button').find(item => item.textContent === 'Dismiss').click(); await flush();
  assert.equal(posted.at(-1).path, '/api/board/suggest/dismiss');
  assert.equal(banner().querySelector('.board-draft-asking'), null);
});

test('on the Canvas a retry or a handoff is marked beside the card it happened on, the List says it in words, and a working card’s label follows its run (#162)', async () => {
  const ui = await browser({ boardUI: true, wide: true }), conversation = ui.canonical.get('project-one');
  const ids = { index: 'f3000000-0000-4000-8000-000000000001', search: 'f3000000-0000-4000-8000-000000000002', results: 'f3000000-0000-4000-8000-000000000003', loose: 'f3000000-0000-4000-8000-000000000004' };
  const card = (id, title, column, extra = {}) => ({ id, title, column, notes: '', priority: 'normal', labels: [], due: null, commentCount: 0, agent: { provider: 'codex', model: null, effort: null }, auto: false, folderId: 'frontend', dependsOn: [], checks: [], group: null, role: 'builder', artifact: null, check: null, files: [], tier: 'standard', split: false, subtasks: [], revision: 1, order: 1, attempts: [], createdAt: '2026-11-12T10:00:00.000Z', ...extra });
  const used = (retries, handoffs) => ({ workedMs: 60000, activeSince: null, tokens: 1000, spendUSD: 0, retries, reviews: 0, handoffs });
  const board = { revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'frontend', name: 'Frontend' }], limits: {}, schedules: [], cards: [
    card(ids.index, 'Add the index', 'done', { at: { x: 0, y: 0 }, result: { status: 'complete', summary: 'Added it.', files: 1, tests: 'passed' }, taskState: { id: 't0', status: 'complete', provider: 'codex', usage: used(1, 0) } }),
    card(ids.search, 'Speed up search', 'doing', { at: { x: 320, y: 0 }, dependsOn: [ids.index], taskState: { id: 't1', status: 'running', approvals: 0, provider: 'codex', model: 'gpt-6.1-sol', effort: 'high', usage: used(0, 0) } }),
    card(ids.results, 'Show the results', 'review', { at: { x: 640, y: 0 }, dependsOn: [ids.search], result: { status: 'complete', summary: 'Shown.', files: 2, tests: 'passed' }, taskState: { id: 't2', status: 'complete', provider: 'claude', usage: used(2, 1) } }),
    // A card with no arrows has no arrow to mark, and says it in words like the rest.
    card(ids.loose, 'Tidy the README', 'review', { at: { x: 0, y: 300 }, result: { status: 'complete', summary: 'Tidied.', files: 1, tests: 'passed' }, taskState: { id: 't3', status: 'complete', provider: 'codex', usage: used(1, 0) } }),
  ] };
  let loads = 0;
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') { loads++; return response(board); }
    if (request.path.startsWith('/api/board/')) return response({ board });
    return next();
  });
  const running = extra => ({ id: 't1', title: 'Speed up search', status: 'running', provider: 'codex', folderId: 'frontend', folderName: 'Frontend', board: { cardId: ids.search }, runningProvider: 'codex', runningModel: 'gpt-6.1-sol', runningEffort: 'high', runningPhase: 'tool', runningStep: null, approvals: 0, usage: used(0, 0), ...extra });
  conversation.parallelTasks = [running()];
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  const face = id => ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === id);
  // A working card's label says what its lines say, and follows them as the run moves on, on the same button.
  const working = face(ids.search), before = loads;
  assert.match(working.getAttribute('aria-label'), /Codex · gpt-6\.1-sol · High effort\..*Running tools\. so far 1 min, 1\.0k tokens$/);
  conversation.parallelTasks = [running({ runningPhase: 'responding', runningStep: 'Add the cache', usage: { ...used(1, 1), workedMs: 6 * 60000, tokens: 20000, spendUSD: 0.42 } })];
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(loads, before, 'The Plan isn’t read again for a step.');
  assert.equal(face(ids.search), working, 'The card keeps its button, so focus stays on it.');
  assert.equal(working.querySelector('.board-card-now').textContent, 'On “Add the cache”');
  assert.match(working.getAttribute('aria-label'), /Codex · gpt-6\.1-sol · High effort\..*On “Add the cache”\. so far 6 min, 20k tokens, \$0\.42, retried once, handed off once$/, 'The label follows the lines.');
  // A finished card says its retries and handoffs in its label; a card that had none says nothing.
  assert.match(face(ids.results).getAttribute('aria-label'), /retried 2 times and handed off once/);
  assert.doesNotMatch(face(ids.index).getAttribute('aria-label'), /handed off/);
  // On the Canvas each is marked on an arrow, beside the card it happened on: where its arrow leaves, or, for a card
  // nothing waits for, where its arrow arrives. A card with no arrow has no mark.
  ui.$('board-canvas-mode').click(); await flush();
  const marks = () => ui.$('board-space').querySelectorAll('.board-link-events');
  const read = chip => [chip.dataset.card, chip.dataset.side, chip.querySelectorAll('.board-link-event').map(part => `${part.dataset.kind} ${part.textContent}`).join(', ')];
  assert.deepEqual(marks().map(read), [[ids.index, 'leaves', 'retry 1'], [ids.search, 'leaves', 'retry 1, handoff 1'], [ids.results, 'arrives', 'retry 2, handoff 1']]);
  assert.ok(marks().every(chip => chip.getAttribute('aria-hidden') === 'true'), 'The marks are for the eye: the label, the List and the tooltip say it in words.');
  assert.deepEqual(marks().map(chip => chip.title), ['Add the index retried once.', 'Speed up search retried once and handed off once.', 'Show the results retried 2 times and handed off once.']);
  // A tab on the edge of its card: over the arrow where it leaves, under it where it arrives, so two marks on one arrow
  // don't meet. These cards are 248 wide, at 0, 320 and 640.
  assert.deepEqual(marks().map(chip => chip.dataset.way), ['across', 'across', 'across']);
  assert.match(marks()[0].style.transform, /^translate\(248px, .*translate\(0, -100%\)$/);
  assert.match(marks()[1].style.transform, /^translate\(568px, .*translate\(0, -100%\)$/);
  assert.match(marks()[2].style.transform, /^translate\(640px, .*translate\(-100%, 0\)$/);
  const tip = (from, to) => ui.$('board-space').querySelectorAll('.board-link-hit').find(path => path.dataset.from === from && path.dataset.to === to).children[0].textContent;
  assert.match(tip(ids.index, ids.search), /^“Speed up search” waits for “Add the index”\. Speed up search is working with what Add the index did\. Add the index retried once\.$/);
  // A step that changes no count leaves the marks as they are; a new handoff writes the count, without reading the Plan.
  const kept = marks()[1];
  conversation.parallelTasks = [running({ runningPhase: 'tool', usage: { ...used(1, 1), workedMs: 7 * 60000, tokens: 21000, spendUSD: 0.44 } })];
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(marks()[1], kept, 'Nothing is drawn again while the counts stay the same.');
  conversation.parallelTasks = [running({ runningPhase: 'tool', usage: { ...used(1, 2), workedMs: 7 * 60000, tokens: 21000, spendUSD: 0.44 } })];
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(loads, before);
  assert.deepEqual(read(marks()[1]), [ids.search, 'leaves', 'retry 1, handoff 2']);
  // The List says the same in words, for the keyboard and screen readers.
  ui.$('board-outline-mode').click(); await flush();
  const row = id => ui.$('board-outline').querySelectorAll('.board-outline-card').find(item => item.dataset.card === id);
  assert.match(row(ids.index).querySelector('.board-outline-meta').textContent, /1 file changed · retried once$/);
  assert.match(row(ids.results).querySelector('.board-outline-meta').textContent, /retried 2 times · handed off once · after “Speed up search”$/);
  assert.match(row(ids.loose).querySelector('.board-outline-meta').textContent, /retried once$/);
  assert.match(row(ids.search).querySelector('.board-outline-live').textContent, /retried once · handed off 2 times$/);
  assert.doesNotMatch(row(ids.search).querySelector('.board-outline-meta').textContent, /retried/, 'A running card says it once, in its live line.');
});

test('selecting a Plan card task or plan-chat notification from Normal opens Plan view and leaving restores Workspace chat (#162)', async () => {
  const ui = await flowBrowser({ boardUI: true, tasksUI: true, wide: true });
  planChatBrowserRoutes(ui);
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.window.relayFlow.view(), 'normal');

  const chat = ui.canonical.get('project-one');
  const cardTask = chat.parallelTasks.find(t => t.id === 'card-task');
  cardTask.cardColumn = 'doing'; cardTask.status = 'running'; cardTask.approvals = 1;
  await ui.window.relayUI.refresh(); await flush();

  const opened = await ui.window.relayUI.commands['open-approval']({ projectId: 'project-one', taskId: 'card-task', approvalId: 'ap-1' });
  await flush(); await flush(); await flush();
  assert.equal(opened, true);
  assert.equal(ui.window.relayFlow.view(), 'plan');
  assert.equal(ui.window.relayBoard.isOpen(), true);
  assert.equal(ui.state().taskId, 'card-task');

  // Returning to Normal clears the Plan card thread so Normal shows Workspace chat, not the card task.
  ui.window.relayFlow.setView('normal'); await flush(); await flush();
  assert.equal(ui.window.relayFlow.view(), 'normal');
  assert.equal(ui.state().taskId, null);

  // Selecting plan-chat via relayTaskThreads.select from Normal opens Plan view on plan-chat.
  const selected = await ui.window.relayTaskThreads.select('plan-chat'); await flush(); await flush(); await flush();
  assert.equal(selected, true);
  assert.equal(ui.window.relayFlow.view(), 'plan');
  assert.equal(ui.window.relayBoard.isOpen(), true);
  assert.equal(ui.state().taskId, 'plan-chat');
});

test('a merged Done card shows a success result, changed files with expandable diffs, branch and usage (#162)', async () => {
  const ui = await browser({ boardUI: true, layoutUI: true, wide: true });
  const base = { notes: '', priority: 'normal', labels: [], due: null, commentCount: 0, agent: { provider: 'codex', model: null, effort: null }, auto: false, folderId: 'f1', dependsOn: [], checks: [], group: 'Build', role: 'builder', artifact: null, check: null, files: [], tier: 'standard', split: false, subtasks: [], revision: 1, attempts: [], createdAt: '2026-11-16T09:00:00.000Z' };
  const cards = [
    { ...base, id: 'c-done', title: 'Ship footer', column: 'done', order: 1, acceptedAt: '2026-11-16T10:05:00.000Z', result: { status: 'integrated', summary: 'Updated the footer.', files: 2, tests: 'passed', testCommand: 'npm test', at: '2026-11-16T10:00:00.000Z' }, taskState: { id: 't-done', status: 'integrated', provider: 'codex', model: 'gpt-6.1-sol', integration: { files: 2, folder: 'frontend', at: '2026-11-16T10:00:00.000Z' }, usage: { workedMs: 120000, activeSince: null, tokens: 3500, spendUSD: 0.05 } } },
    { ...base, id: 'c-kept', title: 'Save experiment', column: 'done', order: 2, acceptedAt: '2026-11-16T10:15:00.000Z', result: { status: 'kept', summary: 'Kept on branch.', files: 1, tests: 'unverified', at: '2026-11-16T10:10:00.000Z' }, taskState: { id: 't-kept', status: 'kept', provider: 'claude', integration: { files: 1, branch: 'codeshi/save-experiment', folder: 'frontend', at: '2026-11-16T10:10:00.000Z' } } },
  ];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response({ revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [{ id: 'f1', name: 'frontend' }], limits: {}, cards });
    if (request.path === '/api/board/cards/c-done/answer') return response({
      text: 'Updated the footer in full.',
      followUps: [],
      filesSource: 'merged',
      integration: { files: 2, folder: 'frontend', totalFiles: 2 },
      files: [
        { path: 'src/footer.js', change: 'update', added: 5, removed: 2, status: 'clean', diff: '@@ -1,2 +1,5 @@\n+new line' },
        { path: 'src/footer.css', change: 'add', added: 10, removed: 0, status: 'merged', diff: '@@ -0,0 +1,10 @@\n+.footer {}' },
      ],
    });
    if (request.path === '/api/board/cards/c-kept/answer') return response({
      text: 'Kept on its own branch.',
      followUps: [],
      filesSource: 'recorded',
      integration: { files: 1, branch: 'codeshi/save-experiment', folder: 'frontend' },
      files: [{ path: 'src/experiment.js' }],
    });
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  const face = id => ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === id);
  assert.match(face('c-done').querySelector('.board-card-meta').textContent, /2 files merged.*Tests passed/);
  assert.match(face('c-kept').querySelector('.board-card-meta').textContent, /1 file changed.*codeshi\/save-experiment/);

  face('c-done').click(); await flush(); await flush();
  const result = ui.$('board-drawer-body').querySelector('.board-result');
  assert.equal(result.classList.contains('trouble'), false, 'Merged cards show success styling, not trouble.');
  assert.equal(result.querySelector('.board-result-title').textContent, 'Result · Merged');
  assert.deepEqual(result.querySelector('.board-result-facts').children.map(item => item.textContent), ['2 files merged into frontend', 'Tests passed']);
  assert.equal(result.querySelector('.board-result-facts').children[1].title, 'Command: npm test');
  assert.equal(result.querySelector('.board-result-usage').textContent, 'Used: 2 min · 3.5k tokens · $0.05');
  const filesBox = result.querySelector('.board-result-files-box');
  assert.ok(filesBox);
  assert.match(filesBox.querySelector('summary').textContent, /Changed files \(2\).*\+15.*−2/);
  const rows = filesBox.querySelector('.board-result-files').querySelectorAll('.task-merge-file');
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /src\/footer\.jsChanged\+5−2Merged/);
  assert.match(rows[0].querySelector('.task-merge-diff').textContent, /\+new line/);
  assert.match(rows[1].textContent, /src\/footer\.cssNew\+10Merged with folder/);
  assert.equal(result.querySelector('.board-result-answer').textContent, 'Updated the footer in full.');

  face('c-kept').click(); await flush(); await flush();
  const keptResult = ui.$('board-drawer-body').querySelector('.board-result');
  assert.equal(keptResult.classList.contains('trouble'), false);
  assert.deepEqual(keptResult.querySelector('.board-result-facts').children.map(item => item.textContent), ['1 file changed', 'Not tested', 'Branch: codeshi/save-experiment']);
  assert.match(keptResult.querySelector('.board-result-files-note').textContent, /recorded from agent edits/i);
});

test('clicking a task worktree file link or changed file in chat opens its preview or diff instead of blocking as outside', async () => {
  const ui = await browser({ filesUI: true, parallelUI: true });
  const chat = ui.canonical.get('project-one'), runId = 'wt-run';
  const taskId = '5eab811c-f3a2-4d0a-aa3f-81072d90faeb';
  const closedTaskId = '99999999-aaaa-4bbb-8ccc-dddddddddddd';
  const worktree = `/Users/m1/Library/Application Support/Throughline/relay-data/project-one/tasks/${taskId}/worktree`;
  const closedWorktree = `/Users/m1/Library/Application Support/Throughline/relay-data/project-one/tasks/${closedTaskId}/worktree`;
  const taskObj = { id: taskId, title: 'Write guide', folderName: 'Frontend', folderId: 'frontend', status: 'integrated', mode: 'worktree', worktree, scopePath: worktree, conversationId: 'lane-wt', hasWorktree: false };
  chat.parallelTasks = [taskObj];
  const requests = [];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/conversation' && request.params.task === taskId) {
      return response({
        id: 'lane-wt', projectId: 'project-one', provider: 'codex', mode: 'edit', approvalPolicy: 'ask',
        status: 'complete', cursor: 1, task: taskObj, parallelTasks: [taskObj],
        messages: [
          { id: 'wt-u1', runId, role: 'user', text: 'Update the guide' },
          { id: 'wt-step-edit', runId, role: 'activity', provider: 'claude', text: `Edit\n{"file_path":"${worktree}/docs/guide.md","old_string":"a","new_string":"b"}\nDone.` },
          { id: 'wt-step-codex', runId, role: 'activity', provider: 'codex', text: 'File changes: [{"path":"docs/notes.md","kind":"add","added":4}]' },
          { id: 'wt-reply', runId, role: 'assistant', provider: 'codex', text: `Updated [guide.md](file://${worktree}/docs/guide.md#L2), inline \`${worktree}/docs/guide.md:1\`, closed [old.md](${closedWorktree}/docs/old.md), and [outside](/private/tmp/notes.txt).` },
        ],
      });
    }
    if (request.path === '/api/files/preview') {
      requests.push({ kind: 'preview', params: { ...request.params } });
      return response({ name: request.params.path.split('/').pop(), folderId: request.params.folderId || 'frontend', folderName: 'Frontend', kind: 'text', mime: 'text/plain', bytes: 20, text: 'line one\nline two\n' });
    }
    if (request.path === '/api/git/diff') {
      requests.push({ kind: 'diff', params: { ...request.params } });
      if (request.params.folderId && request.params.folderId !== 'frontend') return response({ error: 'This file has no current changes.' }, 404);
      return response({ folderId: request.params.folderId || 'frontend', path: request.params.path, code: ' M', diff: 'diff --git a/docs/guide.md b/docs/guide.md\n@@ -1 +1 @@\n-old\n+new\n', truncated: false });
    }
    return next();
  });

  await ui.window.relayUI.setTask(taskId); await flush();
  // Activity step displays clean folder-relative path instead of truncated worktree path.
  const entries = ui.document.querySelectorAll('.activity-entry');
  assert.equal(entries[0].querySelector('.activity-file').textContent, 'Frontend/docs/guide.md');
  const editFile = entries[0].querySelector('.activity-file');
  assert.ok(editFile);

  const links = ui.$('message-wt-reply').querySelectorAll('.message-file-link');
  links.find(node => node.textContent === 'guide.md').click(); await flush();
  assert.equal(ui.$('file-preview').hidden, false);
  assert.equal(ui.$('file-preview-path').textContent, 'Frontend / docs/guide.md');
  assert.equal(requests.at(-1).params.taskId, taskId);
  assert.equal(requests.at(-1).params.path, 'docs/guide.md');
  assert.equal(ui.$('notice').hidden, true);

  // Inline code worktree path also opens cleanly.
  ui.$('close-file-preview').click(); await flush();
  links.find(node => node.textContent.includes('/worktree/docs/guide.md:1')).click(); await flush();
  assert.equal(ui.$('file-preview').hidden, false);
  assert.equal(requests.at(-1).params.taskId, taskId);

  // Even a closed task worktree path resolves by its UUID in /tasks/<id>/worktree/...
  ui.$('close-file-preview').click(); await flush();
  links.find(node => node.textContent === 'old.md').click(); await flush();
  assert.equal(ui.$('file-preview').hidden, false);
  assert.equal(requests.at(-1).params.taskId, closedTaskId);
  assert.equal(requests.at(-1).params.path, 'docs/old.md');

  // Clicking activity step changed files opens the diff dialog with taskId.
  editFile.click(); await flush();
  assert.equal(ui.$('diff-dialog').open, true);
  assert.equal(requests.at(-1).kind, 'diff');
  assert.equal(requests.at(-1).params.taskId, taskId);
  assert.equal(requests.at(-1).params.path, 'docs/guide.md');
  ui.$('close-diff').click();

  entries[1].querySelector('.activity-file').click(); await flush();
  assert.equal(ui.$('diff-dialog').open, true);
  assert.equal(requests.at(-1).kind, 'diff');
  assert.equal(requests.at(-1).params.taskId, taskId);
  assert.equal(requests.at(-1).params.path, 'docs/notes.md');
  ui.$('close-diff').click();

  // Paths genuinely outside the workspace and not in any task worktree remain blocked.
  links.find(node => node.textContent === 'outside').click(); await flush();
  assert.match(ui.$('notice-text').textContent, /Only files inside this workspace can be opened/);
});

test('split-into-parts managed tasks show in Normal split progress and Agents Activity, stay out of Plan row and sidebar tasks, and hide in Plan', async () => {
  const ui = await flowBrowser({ boardUI: true, tasksUI: true, wide: true, splitUI: true });
  planChatBrowserRoutes(ui);
  const chat = ui.canonical.get('project-one');
  const folder = ui.state().projects[0].folders[0];
  chat.splitRuns = [{ id: 'split-1', status: 'working', cards: ['c-1', 'c-2'], reviewCardId: 'c-rev', shape: [{ tier: 'deep', dependsOn: [] }, { tier: 'light', dependsOn: [] }] }];
  chat.splitProposal = { id: 'prop-1', request: { text: 'Do both' }, parts: [{ title: 'Part 1', instructions: 'One' }, { title: 'Part 2', instructions: 'Two' }] };
  await ui.window.relayUI.refresh(); await flush();

  // Normal view shows #split-progress while a split run is working, and leaves #split-offer hidden unless shown.
  assert.equal(ui.window.relayFlow.view(), 'normal');
  assert.equal(ui.$('split-progress').hidden, false);
  assert.equal(ui.$('split-offer').hidden, true);

  const splitTasks = [
    { id: 'split-t1', title: 'Promo helper', folderName: folder.name, folderId: folder.id, status: 'running', runningProvider: 'claude', managed: true, splitId: 'split-1', board: { boardId: 'b1', cardId: 'c-1' }, cardColumn: 'doing', conversationId: 'conv-s1', approvals: 0 },
    { id: 'split-t2', title: 'Checkout UI', folderName: folder.name, folderId: folder.id, status: 'running', runningProvider: 'codex', managed: true, splitId: 'split-1', board: { boardId: 'b1', cardId: 'c-2' }, cardColumn: 'doing', conversationId: 'conv-s2', approvals: 0 },
    { id: 'split-rev', title: 'Review', folderName: folder.name, folderId: folder.id, status: 'waiting', managed: true, splitId: 'split-1', board: { boardId: 'b1', cardId: 'c-rev' }, cardColumn: 'backlog', approvals: 0 },
  ];
  chat.parallelTasks = splitTasks;
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response({ revision: 1, access: { mode: 'edit', approvalPolicy: 'ask' }, folders: [], limits: { title: 200, notes: 20000, check: 300, checks: 20 }, cards: [], suggest: null, chat: { taskId: 'plan-chat', conversationId: 'plan-lane', status: 'complete', running: false, approvals: 0 } });
    if (request.path === '/api/board/chat') return response({ task: { id: 'plan-chat', title: 'Plan chat', purpose: 'plan-chat', status: 'complete', conversationId: 'plan-lane' }, board: { revision: 1, cards: [], chat: { taskId: 'plan-chat', conversationId: 'plan-lane' } } });
    if (request.path === '/api/conversation' && request.params.task) {
      const t = splitTasks.find(item => item.id === request.params.task) || { id: 'plan-chat', title: 'Plan chat', purpose: 'plan-chat', status: 'complete', conversationId: 'plan-lane' };
      return response({ ...clone(chat), id: t.conversationId || 'plan-lane', messages: [], status: 'complete', activeRun: null, task: t, parallelTasks: splitTasks, cursor: 0, checkpoints: {} });
    }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.window.relayAgents.open(); await flush();
  const activityText = () => ui.$('agents-activity').textContent.replace(/\s+/g, ' ');
  assert.equal(ui.$('split-progress').hidden, false);
  assert.equal(ui.$('split-offer').hidden, true);
  assert.equal(ui.$('task-list').querySelector('.task-row-plan'), null);
  assert.doesNotMatch(ui.$('task-list').textContent, /Promo helper|Checkout UI/, 'Managed split parts stay out of the sidebar task list.');
  assert.doesNotMatch(activityText(), /task working/, 'Managed split parts are not counted as tasks beside the chat.');
  const activityParts = ui.$('agents-activity').querySelectorAll('.flow-split-step-item');
  assert.deepEqual(activityParts.map(el => el.querySelector('.flow-split-step-title').textContent), ['Promo helper', 'Checkout UI', 'Review of the combined result']);
  assert.match(activityParts[0].textContent, /Claude/);
  assert.deepEqual(activityParts.map(el => el.querySelector('.flow-split-size')?.textContent || ''), ['Complex', 'Small', '']);
  assert.equal(ui.$('agents-activity').querySelectorAll('.flow-split-step').length, 0);
  assert.match(activityParts[2].textContent, /After every part/);
  assert.match(activityText(), /2 parts side by side/);
  assert.match(ui.$('agents-activity').querySelector('.flow-panel-foot').textContent, /Stop/);

  // Parts that wait for one another are steps in Activity, numbered in order, each waiting for the step before it.
  chat.splitRuns[0].shape = [{ tier: 'deep', dependsOn: [] }, { tier: 'standard', dependsOn: [1] }];
  splitTasks[1].status = 'waiting'; splitTasks[1].reason = 'Waiting for “Promo helper”.'; delete splitTasks[1].conversationId;
  splitTasks[0].runningStep = 'Writing helper tests';
  await ui.window.relayUI.refresh(); await flush();
  const chained = ui.$('agents-activity').querySelectorAll('.flow-split-step-item');
  assert.match(activityText(), /2 steps, one after another.*Step 1 of 2/);
  assert.match(chained[0].textContent, /Writing helper tests/);
  assert.deepEqual(chained.map(el => el.querySelector('.flow-split-num')?.textContent || ''), ['1', '2', '']);
  assert.match(chained[1].textContent, /After step 1/);
  assert.match(ui.$('split-progress-summary').textContent, /Step 1 of 2/);
  // Two parts side by side, then one: the steps get headings in Activity.
  chat.splitRuns[0].cards = ['c-1', 'c-2', 'c-3'];
  chat.splitRuns[0].shape = [{ tier: 'standard', dependsOn: [] }, { tier: 'standard', dependsOn: [] }, { tier: 'light', dependsOn: [1, 2] }];
  splitTasks[1].status = 'running'; splitTasks[1].conversationId = 'conv-s2'; delete splitTasks[1].reason;
  splitTasks.splice(2, 0, { id: 'split-t3', title: 'Docs', folderName: folder.name, folderId: folder.id, status: 'waiting', reason: 'Waiting for “Checkout UI”.', provider: 'claude', managed: true, splitId: 'split-1', board: { boardId: 'b1', cardId: 'c-3' }, cardColumn: 'ready', conversationId: 'conv-s3', approvals: 0 });
  await ui.window.relayUI.refresh(); await flush();
  assert.deepEqual(ui.$('agents-activity').querySelectorAll('.flow-split-step').map(el => el.textContent), ['Step 12 side by side', 'Step 2', 'Thenchecked together']);
  assert.match(activityText(), /3 parts in 2 steps/);
  splitTasks.splice(2, 1); chat.splitRuns[0].cards = ['c-1', 'c-2']; chat.splitRuns[0].shape = [{ tier: 'deep', dependsOn: [] }, { tier: 'light', dependsOn: [] }];
  delete splitTasks[0].runningStep;
  await ui.window.relayUI.refresh(); await flush();

  // Opening a managed split part in Normal, then switching to Plan, hides split UI and selects plan-chat; returning to Normal shows workspace chat.
  ui.$('split-progress-toggle').click(); await flush();
  ui.$('split-progress-list').querySelector('.split-progress-open').click(); await flush();
  assert.equal(ui.state().taskId, 'split-t1');
  assert.equal(ui.$('split-progress').hidden, true);
  ui.window.relayFlow.setView('plan'); await flush(); await flush();
  assert.equal(ui.window.relayFlow.view(), 'plan');
  assert.equal(ui.$('split-progress').hidden, true);
  assert.equal(ui.$('split-offer').hidden, true);
  assert.equal(ui.state().taskId, 'plan-chat');

  ui.window.relayFlow.setView('normal'); await flush(); await flush();
  assert.equal(ui.window.relayFlow.view(), 'normal');
  assert.equal(ui.state().taskId, 'split-t1');
  assert.equal(ui.$('split-progress').hidden, true);
  await ui.window.relayUI.setTask(null); await flush();
  assert.equal(ui.state().taskId, null);
  assert.equal(ui.$('split-progress').hidden, false);
  for (const t of chat.parallelTasks) t.status = 'complete';
  chat.splitRuns[0].status = 'complete';
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$('split-progress').hidden, true);
  assert.equal(ui.$('split-offer').hidden, true);
});

test('Smart results reloads for the selected mode and resets across workspace switches (#190)', async () => {
  const at = minute => new Date(Date.UTC(2026, 10, 5) + minute * 60000).toISOString();
  const reportOne = smartResults([{ id: 't1', startedAt: at(1), endedAt: at(2), status: 'complete', verification: 'passed', routing: { mode: 'smart', policy: 1 }, taskClass: { kind: 'change', size: 'standard' }, contextPolicy: 'task',
    models: [{ provider: 'codex', model: 'gpt-5', effort: 'low', role: 'builder' }], billing: ['subscription'], apiEstimateUSD: { total: null, runs: 0, billedRuns: 0 }, workingMs: 60000,
    usage: { runs: 1, reportedBy: { input: 1, output: 1 }, input: 1000, output: 100, cacheWrite: null, partialRuns: 0, runsWithTokens: 1 }, runs: 1, retries: 0, interventions: 0, firstAttemptSuccess: true }], { now: Date.parse(at(200)), days: null });
  const reportTwo = smartResults([], { now: Date.parse(at(200)), days: null });
  const experimental = { remote: true, plan: true, review: true, smartResults: true, tasks: true };
  const ui = await flowBrowser({ experimentalUI: true, workbench: true, moreProjects: true });
  ui.setIntercept((request, next) => {
    if (request.path === '/api/preferences' && request.method === 'GET') return response({ experimental });
    if (request.path === '/api/results') return response(request.params.projectId === 'project-two' ? reportTwo : reportOne);
    return next();
  });
  await ui.window.relayExperimental.reload(); await flush();
  assert.equal(ui.window.relaySmartResults.open(), true); await flush();
  assert.match(ui.$('results-dialog-body').textContent, /1 task/);

  const chat = ui.canonical.get('project-one');
  chat.routing = { mode: 'saver', allowApi: false, check: true };
  await ui.window.relayUI.refresh(); await flush();

  await ui.switchProject('project-two'); await flush();
  assert.doesNotMatch(ui.$('results-dialog-body').textContent, /1 task/);
  assert.match(ui.$('results-dialog-body').textContent, /Not enough comparable data yet/);
  assert.match(ui.$('results-dialog-body').textContent, /Show the 0 tasks/);
});

test('Tasks side by side is experimental: marked in Normal, and turning it off hides its entry points', async () => {
  const ui = await flowBrowser({ experimentalUI: true, workbench: true });
  const first = ui.state().projects[0].folders[0];
  let experimental = { remote: true, plan: true, review: true, smartResults: true, tasks: true };
  ui.setIntercept((request, next) => {
    if (request.path === '/api/preferences' && request.method === 'GET') return response({ experimental });
    if (request.path === '/api/preferences' && request.method === 'POST') { experimental = { ...experimental, ...request.body.experimental }; return response({ experimental }); }
    if (request.path === '/api/tasks/plan') return response({ mode: 'worktree', reason: 'It works in its own copy.', uncommitted: 0, running: 0, limit: 2, full: false });
    if (request.path === '/api/memory') return response({ entries: [], suggestions: [] });
    if (request.path === '/api/skills') return response({ enabled: [], available: [], dirs: [] });
    return next();
  });
  await ui.window.relayExperimental.reload(); await flush();

  // Normal mode sidebar shows the Experimental subtitle.
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="toggle-tasks"[\s\S]*?data-experimental-mark[\s\S]*?<\/button>/);
  assert.equal(ui.$('task-section').hidden, false);

  // Settings › Experimental includes the toggle for Tasks side by side.
  await ui.window.relaySettings.open('experimental'); await flush();
  assert.equal(ui.$('settings-experimental-tasks').checked, true);

  // Command palette includes "New task beside this one" while enabled.
  ui.$('workspace-search').value = '>New task'; ui.fire('workspace-search', 'input');
  assert(ui.$('command-results').textContent.includes('New task beside this one'));
  ui.$('workspace-search').value = '';

  // Open a draft task, then turn Tasks side by side off: the draft closes and entry points hide.
  await ui.window.relayTaskThreads.open(first.id); await flush();
  assert.equal(ui.state().taskDraft.folderId, first.id);

  await ui.window.relayExperimental.set('tasks', false); await flush();
  assert.equal(ui.document.documentElement.dataset.expTasks, 'off');
  assert.equal(ui.state().taskDraft, null);
  assert.equal(ui.$('task-section').hidden, true);
  assert.equal(ui.$('settings-experimental-tasks').checked, false);

  // Command palette omits it when off, and direct open shows a notice.
  ui.$('workspace-search').value = '>New task'; ui.fire('workspace-search', 'input');
  assert(!ui.$('command-results').textContent.includes('New task beside this one'));

  await ui.window.relayTaskThreads.open(first.id); await flush();
  assert.equal(ui.state().taskDraft, null);
  assert.match(ui.$('notice-text').textContent, /Settings › Experimental/);
});

test("approving a pending request keeps focus on Stop, Stop leaves it in the message box, an unchanged Plan status line isn’t read out again, Escape closes an open Plan card from outside #board-view, and worktree file counts override stale no-change chips (#162)", async () => {
  const ui = await browser({ boardUI: true, workbench: true, wide: true });
  const conversation = ui.canonical.get("project-one");
  const ids = { running: "c0000000-0000-4000-8000-000000000021", review: "c0000000-0000-4000-8000-000000000022" };
  const makeCard = (id, title, column, extra = {}) => ({ id, title, column, notes: "", priority: "normal", labels: [], due: null, commentCount: 0, agent: { provider: "codex", model: "gpt-5.4", effort: "medium" }, folderId: "frontend", dependsOn: [], checks: [], revision: 1, order: 1, attempts: [], ...extra });
  const board = {
    revision: 1,
    access: { mode: "edit", approvalPolicy: "ask" },
    folders: [{ id: "frontend", name: "Frontend" }],
    limits: {},
    schedules: [],
    cards: [
      makeCard(ids.running, "Run migration", "doing", { task: "t-run", taskState: { id: "t-run", status: "running", provider: "codex", model: "gpt-5.4", effort: "medium", phase: "tool", approvals: 1 } }),
      makeCard(ids.review, "Shell script output", "review", { task: "t-rev", taskState: { id: "t-rev", status: "complete", provider: "codex", hasWorktree: true, copyFiles: 1, tests: "unverified" }, result: { status: "complete", summary: "Created file via shell.", files: 0, tests: "no-change", inCopy: true, at: "2026-11-22T10:00:00.000Z" } }),
    ],
  };
  ui.setIntercept((request, next) => {
    if (request.path === "/api/board") return response(board);
    if (request.path === `/api/board/cards/${ids.review}/answer`) return response({ text: "Created file via shell.", provider: "codex", model: "gpt-5.4", followUps: [], taskId: "t-rev", files: [{ path: "out.txt", change: "add", added: 1, removed: 0, status: "clean" }], filesSource: "copy", integration: null });
    if (request.path.startsWith("/api/board/")) return response({ board });
    if (request.path.endsWith("/approval")) {
      conversation.pendingApprovals = [];
      board.cards[0].taskState.approvals = 0;
      return response({ resolved: true });
    }
    return next();
  });
  Object.assign(conversation, {
    status: "running",
    activeRun: { id: "run-1", provider: "codex", startedAt: "2026-11-22T10:00:00.000Z", lastEventAt: "2026-11-22T10:00:00.000Z" },
    pendingApprovals: [{ id: "app-1", runId: "run-1", provider: "codex", kind: "commandExecution", command: "npm test" }],
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.$("open-plan").click(); await flush();

  const face = id => ui.$("board-columns").querySelectorAll(".board-card").find(item => item.dataset.card === id);
  // Worktree card face and drawer use copyFiles (1 file changed / Not tested) rather than stale 0 / no-change.
  assert.match(face(ids.review).textContent, /1 file changed/);
  face(ids.review).click(); await flush();
  assert.equal(ui.$("board-drawer").hidden, false);
  const facts = ui.$("board-drawer-body").querySelector(".board-result-facts").textContent;
  assert.match(facts, /1 file changed/);
  assert.match(facts, /Not tested/);
  assert.doesNotMatch(facts, /No files changed|No changes to test/);

  // Open the running card, focus Approve in #pending-approvals, and click it: focus moves to #stop-button, not document.body.
  face(ids.running).click(); await flush();
  const approveBtn = ui.$("pending-approvals").querySelector("button");
  assert.ok(approveBtn, "Approval button is rendered.");
  approveBtn.focus();
  approveBtn.click(); await flush();
  assert.equal(ui.document.activeElement?.id, "stop-button", "Focus moves to Stop after the approval card is removed.");

  // Pressing Escape while focus is outside #board-view (on #stop-button in the chat pane) still closes the open Plan card drawer.
  ui.document.dispatchEvent(new UIEvent("keydown", { key: "Escape" })); await flush();
  assert.equal(ui.$("board-drawer").hidden, true, "Escape closes the card drawer even when focus was in the chat pane.");
  assert.equal(ui.document.activeElement?.dataset?.card, ids.running, "Closing the drawer returns focus to the card on the Plan.");

  // The Plan's status line is read out when it's rebuilt: a reload that changes nothing it says leaves the same nodes.
  const said = ui.$("board-progress").firstElementChild;
  ui.window.relayBoard.reload?.(); await flush(); await flush();
  assert.ok(ui.$("board-progress").firstElementChild === said, "An unchanged status line isn’t rebuilt.");

  // Stop pressed from the keyboard: it is disabled while stopping and then hidden, and the focus goes on to the message box.
  ui.setIntercept((request, next) => {
    if (request.path === "/api/board") return response(board);
    if (request.path.endsWith("/stop")) { conversation.status = "idle"; conversation.activeRun = null; return response({ stopped: true }); }
    return next();
  });
  ui.$("stop-button").focus();
  ui.$("stop-button").click(); await flush(); await flush();
  await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.$("stop-button").hidden, true);
  assert.equal(ui.document.activeElement?.id, "message-input", "Focus goes to the message box, not the page, once Stop is gone.");
});

test("sidebar task list sorts Needs you → Working → Finished, shows two lines while active, scopes folder chips, and folds older finished tasks (#192)", async () => {
  const now = Date.now(), iso = minsAgo => new Date(now - minsAgo * 60000).toISOString();
  const ui = await browser({ insights: true, agentsUI: true, wide: true, filesUI: true }), conversation = ui.canonical.get("project-one");
  const [first, second] = ui.state().projects.find(project => project.id === "project-one").folders;
  const oldSel = { id: "11111111-0000-4000-8000-000000000009", title: "Oldest finished", folderName: "Backend", folderId: second.id, status: "cancelled", endedAt: iso(90), conversationId: "lane-old", hasWorktree: false };
  conversation.parallelTasks = [
    { id: "11111111-0000-4000-8000-000000000001", title: "Older merged", folderName: "Frontend", folderId: first.id, status: "integrated", endedAt: iso(60), hasWorktree: false },
    { id: "11111111-0000-4000-8000-000000000002", title: "Queued work", folderName: "Backend", folderId: second.id, status: "waiting", provider: "gemini", createdAt: iso(5), hasWorktree: false },
    { id: "11111111-0000-4000-8000-000000000003", title: "Active build", folderName: "Frontend", folderId: first.id, status: "running", provider: "codex", runningStartedAt: iso(4), conversationId: "lane-run", hasWorktree: false },
    { id: "11111111-0000-4000-8000-000000000004", title: "Recent stop", folderName: "Backend", folderId: second.id, status: "stopped", endedAt: iso(20), hasWorktree: false },
    { id: "11111111-0000-4000-8000-000000000005", title: "Ready copy", folderName: "Backend", folderId: second.id, status: "complete", provider: "claude", endedAt: iso(3), conversationId: "lane-rev", hasWorktree: true },
    { id: "11111111-0000-4000-8000-000000000006", title: "Newest done", folderName: "Frontend", folderId: first.id, status: "complete", endedAt: iso(2), hasWorktree: false },
    { id: "11111111-0000-4000-8000-000000000007", title: "Broken run", folderName: "Frontend", folderId: first.id, status: "failed", endedAt: iso(10), hasWorktree: false },
    { id: "11111111-0000-4000-8000-000000000008", title: "Ask schema", folderName: "Backend", folderId: second.id, status: "running", provider: "claude", approvals: 1, questions: 1, createdAt: iso(2), conversationId: "lane-q", hasWorktree: false },
    oldSel,
  ];
  ui.setIntercept((request, next) => {
    if (request.path === "/api/conversation" && request.params.task === oldSel.id) return response({ ...conversation, id: "lane-old", status: "idle", messages: [], cursor: 0, task: oldSel, parallelTasks: conversation.parallelTasks, checkpoints: {} });
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();

  const items = () => ui.$("task-list").children.map(holder => holder.children[0]);
  assert.deepEqual(
    items().map(el => (el.querySelector(".task-row-title") || el.querySelector(".task-earlier-label"))?.textContent),
    ["Workspace chat", "Ask schema", "Ready copy", "Active build", "Queued work", "Newest done", "Broken run", "Recent stop", "2 earlier"],
    "Sorts Needs you → Working → Finished (newest ended first) and folds after 3 finished rows."
  );

  // Distinct data-state icons and 1-line vs 2-line layout.
  const rows = items().filter(el => el.classList.contains("task-row"));
  assert.deepEqual(rows.map(el => el.dataset.state), ["idle", "question", "review", "working", "waiting", "finished", "failed", "stopped"]);
  assert.deepEqual(rows.map(el => el.classList.contains("task-row-detailed")), [false, true, true, true, true, false, false, false]);
  assert.equal(rows[0].querySelector(".task-row-meta"), null, "Idle Workspace chat stays one quiet line without filler.");
  assert.match(rows[1].querySelector(".task-row-meta").textContent, /^Needs your answer · Claude · \d+m$/);
  assert.match(rows[3].querySelector(".task-row-meta").textContent, /^Working · Codex · \d+m$/);
  assert.equal(rows[5].querySelector(".task-row-meta"), null, "Finished rows collapse to one line.");

  // Multi-folder workspace shows folder chips on task rows; Workspace chat has none.
  assert.equal(rows[0].querySelector(".task-row-folder"), null);
  assert.deepEqual(rows.slice(1).map(el => el.querySelector(".task-row-folder")?.textContent), ["Backend", "Backend", "Frontend", "Backend", "Frontend", "Frontend", "Backend"]);

  // Running or waiting Workspace chat gets a second line with state, agent and time.
  Object.assign(conversation, { status: "running", activeRun: { id: "r-main", provider: "claude", startedAt: iso(6) }, pendingApprovals: [{ id: "q1", kind: "question" }] });
  await ui.window.relayUI.refresh(); await flush();
  const main = ui.$("task-list").querySelector(".task-row-main");
  assert.equal(main.dataset.state, "question");
  assert.equal(main.classList.contains("task-row-detailed"), true);
  assert.match(main.querySelector(".task-row-meta").textContent, /^Needs your answer · Claude · \d+m$/);
  Object.assign(conversation, { status: "idle", activeRun: null, pendingApprovals: [] });
  await ui.window.relayUI.refresh(); await flush();

  // Expanding and folding older finished tasks, while keeping a selected older finished task visible.
  ui.$("task-list").querySelector(".task-earlier").click(); await flush();
  assert.equal(ui.$("task-list").querySelector(".task-earlier").getAttribute("aria-expanded"), "true");
  assert.equal(ui.$("task-list").querySelector(".task-earlier-label").textContent, "Show fewer");
  assert.equal(items().some(el => el.querySelector(".task-row-title")?.textContent === "Oldest finished"), true);
  items().find(el => el.querySelector(".task-row-title")?.textContent === "Oldest finished").click(); await flush();
  ui.$("task-list").querySelector(".task-earlier").click(); await flush();
  assert.equal(ui.$("task-list").querySelector(".task-earlier-label").textContent, "1 earlier", "Selected older finished task stays visible while unselected ones fold.");
  assert.equal(items().some(el => el.querySelector(".task-row-title")?.textContent === "Oldest finished"), true);

  // Selecting a folder hides folder chips (redundant inside one folder), and single-folder workspace hides them too.
  const group = () => ui.document.querySelectorAll(".workspace-group").find(item => item.classList.contains("active"));
  group().querySelectorAll(".workspace-folder-pick")[0].click(); await flush();
  assert.equal(ui.window.relayUI.sidebarLevel(), "folder");
  assert.equal(ui.$("task-list").querySelectorAll(".task-row-folder").length, 0, "No folder chips when a folder is selected.");

  const project = ui.state().projects.find(item => item.id === "project-one");
  project.folders = [first]; ui.state().sidebarLevels = {};
  ui.window.dispatchEvent(new UIEvent("relay-state")); await ui.window.relayUI.refresh(); await flush();
  assert.equal(ui.window.relayUI.sidebarLevel(), "single");
  assert.equal(ui.$("task-list").querySelectorAll(".task-row-folder").length, 0, "No folder chips in a single-folder workspace.");
});

test('main tabs support beside-Chat split, resizing, renaming, reordering, unread output dots and keyboard shortcuts (#193)', async () => {
  const ui = await browser({ terminalUI: true, commandsUI: true });
  const lists = new Map(), stops = []; let counter = 0;
  ui.setIntercept((request, next) => {
    if (!request.path.startsWith('/api/terminal')) return next();
    const id = request.projectId, list = lists.get(id) || [];
    if (request.path === '/api/terminal') return response({ sessions: clone(list), shell: 'zsh' });
    if (request.path === '/api/terminal/start') {
      const n = ++counter, sid = `shell-${n}`;
      const value = { id: sid, projectId: id, folderId: request.body.folderId, folderName: request.body.folderId === 'backend' ? 'Backend' : 'Frontend', cwd: `/workspace/${request.body.folderId}`, shell: '/bin/zsh', status: 'running', exitCode: null, signal: null, error: null, startedAt: new Date().toISOString(), endedAt: null, cols: 80, rows: 24, tabId: sid, pane: 0, split: null, order: n };
      lists.set(id, [...list, value]);
      return response(value, 201);
    }
    if (request.path === '/api/terminal/stop') {
      stops.push(request.body.id);
      lists.set(id, list.filter(item => item.id !== request.body.id));
      return response({ id: request.body.id, status: 'stopped' });
    }
    return response({ written: 1 });
  });
  const rows = () => ui.$('main-tool-tabs').querySelectorAll('.work-tab').filter(row => !row.hidden);
  const labels = () => rows().map(row => row.querySelector('.main-tab-label').textContent);
  const docKey = props => { const event = new UIEvent('keydown', props); ui.document.dispatchEvent(event); return event; };

  // ⌃` opens a terminal; ⌃⇧` opens another; ⌃Tab and ⌃⇧Tab cycle across Chat and open tabs.
  docKey({ key: '`', code: 'Backquote', ctrlKey: true }); await flush();
  ui.$('tab-primary').querySelectorAll('.terminal-folder')[0].click(); await flush();
  docKey({ key: '~', code: 'Backquote', ctrlKey: true, shiftKey: true }); await flush();
  ui.$('tab-primary').querySelectorAll('.terminal-folder')[1].click(); await flush();
  assert.deepEqual(labels(), ['Frontend', 'Backend']);

  // Rename with F2 survives subsequent terminal re-renders and saves to localStorage.
  const secondBtn = rows()[1].querySelector('.main-tab');
  secondBtn.dispatchEvent(new UIEvent('keydown', { key: 'F2' }));
  const nameInput = secondBtn.querySelector('.main-tab-name');
  assert(nameInput, 'F2 opens inline tab rename.');
  nameInput.value = 'API Server';
  nameInput.dispatchEvent(new UIEvent('keydown', { key: 'Enter' }));
  assert.deepEqual(labels(), ['Frontend', 'API Server']);
  await ui.window.relayTerminal.open(); await flush();
  assert.deepEqual(labels(), ['Frontend', 'API Server'], 'Custom tab title survives terminal re-renders.');

  // Alt+ArrowLeft reorders tabs; ⌃Tab cycles through Chat and the reordered tabs.
  secondBtn.dispatchEvent(new UIEvent('keydown', { key: 'ArrowLeft', altKey: true }));
  assert.deepEqual(labels(), ['API Server', 'Frontend']);
  docKey({ key: 'Tab', ctrlKey: true });
  assert.equal(ui.window.relayTabs.active(), 'terminal:shell-1');
  docKey({ key: 'Tab', ctrlKey: true });
  assert.equal(ui.window.relayTabs.active(), 'chat');
  docKey({ key: 'Tab', ctrlKey: true, shiftKey: true });
  assert.equal(ui.window.relayTabs.active(), 'terminal:shell-1');

  // ⌃` from an active terminal toggles back to Chat; background output marks the tab unread until viewed.
  docKey({ key: '`', code: 'Backquote', ctrlKey: true });
  assert.equal(ui.window.relayTabs.active(), 'chat');
  const stream1 = ui.eventSources.find(s => s.url.includes('id=shell-1'));
  stream1.dispatchEvent(new UIEvent('data', { data: JSON.stringify({ data: 'build done\r\n' }) }));
  assert.equal(rows()[1].classList.contains('tab-unread'), true, 'Hidden tab shows an unread dot when new output arrives.');

  // Open beside Chat clears unread, splits #main-work-area, resizes between 25% and 75%, and unsplit keeps the tab open.
  ui.$('main-work-area').bounds = { left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600 };
  rows()[1].querySelectorAll('.tab-action')[0].click();
  assert.equal(rows()[1].classList.contains('tab-unread'), false);
  assert.equal(ui.$('chat-stage').hidden, false);
  assert.equal(ui.$('tab-beside').hidden, false);
  assert.equal(ui.$('tab-beside-title').textContent, 'Frontend');
  assert.equal(ui.$('tab-secondary').contains(ui.terminals[0].host), true);
  ui.$('tab-divider').dispatchEvent(new UIEvent('pointerdown', { button: 0, pointerId: 1 }));
  ui.$('tab-divider').dispatchEvent(new UIEvent('pointermove', { pointerId: 1, clientX: 900 }));
  ui.$('tab-divider').dispatchEvent(new UIEvent('pointerup', { pointerId: 1 }));
  assert.equal(ui.$('main-work-area').style['--chat-share'], '75%', 'Split clamps at 75%.');
  ui.$('tab-divider').dispatchEvent(new UIEvent('keydown', { key: 'Home' }));
  assert.equal(ui.$('main-work-area').style['--chat-share'], '25%', 'Home jumps to 25%.');
  ui.$('tab-divider').dispatchEvent(new UIEvent('dblclick'));
  assert.equal(ui.$('main-work-area').style['--chat-share'], '50%', 'Double-click resets to 50%.');
  ui.$('tab-unsplit').click();
  assert.equal(ui.$('tab-beside').hidden, true);
  assert.equal(rows().length, 2, 'Closing the split keeps the tab itself open.');

  // Ctrl+W (or ⌘W on Mac) never closes Chat, and closes the active tool tab while stopping its session.
  const onChat = docKey({ key: 'w', ctrlKey: true, metaKey: true });
  assert.equal(onChat.defaultPrevented, false, 'Chat is never closed by ⌘W / Ctrl+W.');
  assert.equal(stops.length, 0);
  rows()[1].querySelector('.main-tab').click();
  const onTab = docKey({ key: 'w', ctrlKey: true });
  await flush();
  assert.equal(onTab.defaultPrevented, true);
  assert.deepEqual(stops, ['shell-1']);
  assert.deepEqual(labels(), ['API Server']);
});

test('sidebar switch navigates Workspaces, Run and Git; Git opens diffs as tabs; failed commands offer Ask the agent; and remembered tabs restore as Start again without auto-spawning (#193)', async () => {
  const savedTabs = {
    'project-two': {
      tabs: [
        { id: 'cli', title: 'CLI', kind: 'cli' },
        { id: 'terminal:old-1', title: 'API', kind: 'terminal', restore: { panes: [{ folderId: 'api' }], split: null } },
        { id: 'command:test', title: 'test', kind: 'command', restore: { commandId: 'test' } },
      ],
      active: 'chat',
      beside: null,
      ratio: 50,
    },
  };
  const ui = await browser({
    moreProjects: true,
    tabsUI: true,
    commandsUI: true,
    terminalUI: true,
    cliUI: true,
    insights: true,
    stored: { 'throughline:work-tabs:v1': JSON.stringify(savedTabs) },
  });
  let spawned = 0;
  let testSession = null;
  ui.setIntercept((request, next) => {
    if (request.path === '/api/terminal') return response({ sessions: [], cliAvailable: true, cli: null, shell: 'zsh' });
    if (request.path === '/api/terminal/start') { spawned++; return response({ id: 'spawned-1', projectId: request.projectId, folderId: request.body.folderId || 'api', folderName: 'API', cwd: '/workspace/other/api', shell: '/bin/zsh', status: 'running', tabId: 'spawned-1', pane: 0, split: null, order: 1 }, 201); }
    if (request.path === '/api/commands') return response({
      commands: [{ id: 'test', name: 'test', folderId: 'api', directory: 'packages/core', command: 'npm test', test: true }],
      sessions: testSession ? { test: testSession } : {},
    });
    if (request.path === '/api/commands/start') { spawned++; testSession = { id: 'cmd-1', commandId: 'test', name: 'test', command: 'npm test', folderId: 'api', status: 'exited', exitCode: 2, output: 'AssertionError: expected 200, got 500', ansi: 'AssertionError: expected 200, got 500', urls: [] }; return response(testSession, 202); }
    if (request.path === '/api/git') return response({
      checkedAt: '2026-11-25T10:00:00Z',
      totalChanges: 1,
      repositories: [{
        folderId: 'api',
        name: 'API',
        available: true,
        branch: 'main',
        totalChanges: 1,
        committer: { name: 'Dev', email: 'dev@example.com' },
        changes: [{ path: 'src/index.js', code: ' M' }],
        commits: [{ hash: 'a'.repeat(40), shortHash: 'aaaaaaa', subject: 'Initial commit', author: 'Dev', date: '2026-11-25T09:00:00Z' }],
      }],
    });
    if (request.path === '/api/git/diff') return response({ path: 'src/index.js', code: ' M', diff: '@@ -1 +1 @@\n-old\n+new line\n' });
    if (request.path === '/api/checkpoints/commit') return response({ shortHash: 'aaaaaaa', totalFiles: 1, files: [{ path: 'src/index.js', status: 'modified', diff: '@@ -1 +1 @@\n-a\n+b\n' }] });
    return next();
  });
  await ui.switchProject('project-two');
  ui.$('sidebar-tab-run').click();
  await flush(); await flush();

  // Remembered CLI, terminal and command tabs restore as Start again without auto-spawning any process.
  assert.equal(spawned, 0, 'Restoring remembered tabs never auto-spawns shells or commands.');
  const tabRows = () => ui.$('main-tool-tabs').querySelectorAll('.work-tab').filter(row => !row.hidden);
  assert.deepEqual(tabRows().map(row => row.dataset.tabId), ['cli', 'terminal:old-1', 'command:test']);
  tabRows()[1].querySelector('.main-tab').click();
  assert.match(ui.$('tab-primary').textContent, /Start again/);
  tabRows()[2].querySelector('.main-tab').click();
  assert.equal(commandPart(ui, 'start').textContent, 'Start again');

  // Starting a command that fails marks its tab failed and offers Ask the agent in both the tab and the sidebar row.
  commandPart(ui, 'start').click(); await flush(); await flush();
  assert.equal(tabRows()[2].dataset.state, 'failed');
  assert.equal(commandPart(ui, 'fix').hidden, false);
  const rowFix = ui.$('command-list').querySelector('.command-row-fix');
  assert(rowFix, 'Failed command offers Ask the agent in the sidebar row too.');
  rowFix.click(); await flush();
  assert.equal(ui.window.relayTabs.active(), 'chat');
  assert.match(ui.$('message-input').value, /The test command failed with exit code 2/);
  assert.match(ui.$('message-input').value, /Command: npm test \(in API\/packages\/core\)/);
  assert.match(ui.$('message-input').value, /AssertionError: expected 200, got 500/);
  assert.equal(ui.requests.filter(r => r.path.endsWith('/messages')).length, 0, 'Ask the agent drafts without sending.');

  // Sidebar switch keyboard navigation moves from Run -> Git -> Workspaces, and Git opens file and commit diffs as main tabs.
  ui.$('sidebar-switch').dispatchEvent(new UIEvent('keydown', { key: 'ArrowRight' }));
  await flush(); await flush();
  assert.equal(ui.window.relaySidebar.active(), 'git');
  assert.equal(ui.$('git-panel').hidden, false);
  assert.equal(ui.$('sidebar-workspaces').hidden, true);
  ui.$('git-content').querySelector('.git-file').click();
  await flush(); await flush();
  assert.equal(ui.$('diff-dialog').open, false, 'Changed file opens in a main tab instead of #diff-dialog.');
  assert.match(ui.$('tab-primary').textContent, /new line/);
  ui.$('git-commits-tab').click(); await flush();
  ui.$('git-content').querySelector('.git-commit-subject').click();
  await flush(); await flush();
  assert.equal(ui.$('commit-dialog').open, false, 'Commit opens in a main tab instead of #commit-dialog.');
  assert.match(ui.$('tab-primary').textContent, /aaaaaaa/);
  ui.$('sidebar-switch').dispatchEvent(new UIEvent('keydown', { key: 'Home' }));
  assert.equal(ui.window.relaySidebar.active(), 'workspaces');
  assert.equal(ui.$('sidebar-workspaces').hidden, false);
});

test('a remembered shell started again keeps its place and name, a tab name being typed survives output in other tabs and a double-click on a shell, and a notice shows over any tab (#193)', async () => {
  const savedTabs = { 'project-two': { tabs: [
    { id: 'terminal:old-1', title: 'API', customTitle: 'API server', kind: 'terminal', restore: { panes: [{ folderId: 'api' }], split: null } },
    { id: 'command:test', title: 'test', kind: 'command', restore: { commandId: 'test' } },
  ], active: 'chat', beside: null, ratio: 50 } };
  const ui = await browser({ moreProjects: true, tabsUI: true, commandsUI: true, terminalUI: true, stored: { 'throughline:work-tabs:v1': JSON.stringify(savedTabs) } });
  const sessions = [];
  ui.setIntercept((request, next) => {
    if (request.path === '/api/terminal') return response({ sessions: clone(sessions), shell: 'zsh' });
    if (request.path === '/api/terminal/start') {
      const value = { id: 'spawned-1', projectId: request.projectId, folderId: 'api', folderName: 'API', cwd: '/workspace/other/api', shell: '/bin/zsh', status: 'running', exitCode: null, signal: null, error: null, startedAt: new Date().toISOString(), endedAt: null, cols: 80, rows: 24, tabId: 'spawned-1', pane: 0, split: null, order: 1 };
      sessions.push(value);
      return response(value, 201);
    }
    if (request.path === '/api/commands') return response({ commands: [{ id: 'test', name: 'test', folderId: 'api', directory: '', command: 'npm test', test: true }], sessions: {} });
    return next();
  });
  await ui.switchProject('project-two');
  await flush(); await flush();
  const rows = () => ui.$('main-tool-tabs').querySelectorAll('.work-tab').filter(row => !row.hidden);
  const labels = () => rows().map(row => row.querySelector('.main-tab-label').textContent);
  assert.deepEqual(rows().map(row => row.dataset.tabId), ['terminal:old-1', 'command:test']);

  // Start again replaces the remembered shell's tab where it was, with its name, also in what is remembered.
  rows()[0].querySelector('.main-tab').click(); await flush();
  ui.$('tab-primary').querySelectorAll('button').find(button => button.textContent === 'Start again').click();
  await flush(); await flush();
  assert.deepEqual(rows().map(row => row.dataset.tabId), ['terminal:spawned-1', 'command:test']);
  assert.deepEqual(labels(), ['API server', 'test']);
  const remembered = JSON.parse(ui.storage.get('throughline:work-tabs:v1'))['project-two'].tabs;
  assert.deepEqual(remembered.map(tab => [tab.id, tab.customTitle || tab.title]), [['terminal:spawned-1', 'API server'], ['command:test', 'test']]);

  // Output in a tab behind Chat renders the strip, which leaves rows in place, so a tab name being typed keeps focus.
  ui.$('main-tab-chat').click(); await flush();
  const strip = ui.$('main-tool-tabs'), append = strip.append.bind(strip);
  let moves = 0; strip.append = (...nodes) => { moves++; return append(...nodes); };
  const testButton = rows()[1].querySelector('.main-tab');
  testButton.dispatchEvent(new UIEvent('keydown', { key: 'F2' }));
  const name = testButton.querySelector('.main-tab-name');
  ui.eventSources.find(source => source.url.includes('id=spawned-1')).dispatchEvent(new UIEvent('data', { data: JSON.stringify({ data: 'GET / 200\r\n' }) }));
  assert.equal(rows()[0].classList.contains('tab-unread'), true, 'The output marked the shell tab, so the strip rendered.');
  assert.equal(moves, 0, 'Rows already in order are not moved.');
  assert.equal(ui.document.activeElement, name, 'The name being typed keeps focus.');
  name.value = 'Unit tests';
  name.dispatchEvent(new UIEvent('keydown', { key: 'Enter' }));
  assert.deepEqual(labels(), ['API server', 'Unit tests']);
  assert.equal(ui.document.activeElement, testButton, 'Enter returns focus to the tab.');
  strip.append = append;

  // A double-click selects a shell tab and then opens its name; the shell doesn't take focus from the name.
  const shellButton = rows()[0].querySelector('.main-tab'), term = ui.terminals.at(-1);
  shellButton.click(); await flush();
  const focusedBefore = term.focused;
  assert(focusedBefore > 0, 'Selecting a shell tab focuses the shell.');
  shellButton.dispatchEvent(new UIEvent('dblclick'));
  const shellName = shellButton.querySelector('.main-tab-name');
  ui.window.relayTabs.select('terminal:spawned-1'); await flush();
  assert.equal(term.focused, focusedBefore, 'The shell waits while its tab is being renamed.');
  assert.equal(ui.document.activeElement, shellName);
  shellName.dispatchEvent(new UIEvent('keydown', { key: 'Escape' }));
  assert.deepEqual(labels(), ['API server', 'Unit tests'], 'Escape keeps the name.');

  // With the shell in front, the chat is hidden, and a notice still shows.
  ui.window.relayUI.showNotice('Project files are busy.');
  assert.equal(ui.$('chat-stage').hidden, true);
  for (let node = ui.$('notice'); node && node !== ui.document.body; node = node.parentNode) assert.ok(!node.hidden, `The notice is not inside hidden ${node.id || node.className}.`);
  assert.equal(ui.$('notice-text').textContent, 'Project files are busy.');
});


test("File view edits text files with syntax highlight, undo/redo, Cmd+S save, Revert and unsaved close prompt", async () => {
  const ui = await browser({ filesUI: true });
  const hash1 = "a".repeat(64), hash2 = "b".repeat(64);
  let diskText = "const x = 1;\nconst y = 2;", diskHash = hash1;
  const saves = [];
  ui.setIntercept((request, next) => {
    if (request.path === "/api/files") return response({ entries: [{ kind: "file", name: "app.js", path: "src/app.js" }, { kind: "file", name: "photo.png", path: "photo.png" }], nextOffset: null });
    if (request.path === "/api/files/preview") {
      if (request.params.path === "photo.png") return response({ name: "photo.png", kind: "image", mime: "image/png", bytes: 68, data: "iVBORw0KGgo=", editable: false });
      return response({ name: "app.js", kind: "text", mime: "text/plain", bytes: diskText.length, text: diskText, sha256: diskHash, editable: true });
    }
    if (request.path === "/api/files/save" && request.method === "POST") {
      saves.push(request.body);
      diskText = request.body.content;
      diskHash = hash2;
      return response({ name: "app.js", kind: "text", mime: "text/plain", bytes: diskText.length, text: diskText, sha256: diskHash, editable: true });
    }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();

  // Open an image: Edit button stays hidden.
  await ui.window.relayFiles.openAt("frontend", "photo.png"); await flush();
  assert.equal(ui.$("edit-preview").hidden, true);
  ui.$("close-file-preview").click();

  // Open an isolated task copy preview: Edit button stays hidden.
  ui.window.relayFiles.showPreviewAt({ id: "frontend", name: "Frontend" }, "src/app.js", { name: "app.js", kind: "text", mime: "text/plain", bytes: 12, text: "const x = 1;", inCopy: true, sha256: hash1, editable: true });
  assert.equal(ui.$("edit-preview").hidden, true);
  ui.$("close-file-preview").click();

  // Open a live text file: Edit button is shown.
  await ui.window.relayFiles.openAt("frontend", "src/app.js"); await flush();
  assert.equal(ui.$("edit-preview").hidden, false);
  assert.equal(ui.$("save-preview").hidden, true);
  assert.equal(ui.$("file-preview-dirty").hidden, true);

  // Enter Edit mode: syntax-highlighted overlay, line-number gutter and textarea mount.
  ui.$("edit-preview").click();
  const input = ui.$("file-editor-input");
  assert(input, "Editor textarea mounts on Edit.");
  assert.equal(input.value, "const x = 1;\nconst y = 2;");
  assert.equal(ui.$("file-preview-content").querySelector(".file-editor-gutter").querySelectorAll("span").length, 2);
  assert(ui.$("file-preview-content").querySelector(".file-editor-highlight").querySelector(".tok-keyword"), "Syntax highlight renders inside editor.");
  assert.equal(ui.$("save-preview").disabled, true);
  assert.equal(ui.$("revert-preview").disabled, true);

  // Typing marks the file unsaved and enables Save, Revert and Undo.
  input.value = "const x = 42;\nconst y = 2;";
  input.dispatchEvent(new UIEvent("input"));
  assert.equal(ui.$("file-preview-dirty").hidden, false);
  assert.equal(ui.$("save-preview").disabled, false);
  assert.equal(ui.$("revert-preview").disabled, false);
  assert.equal(ui.$("undo-preview").disabled, false);

  // Undo (Cmd+Z) and Redo (Shift+Cmd+Z) work cleanly.
  ui.window.dispatchEvent(new UIEvent("keydown", { key: "z", metaKey: true }));
  assert.equal(input.value, "const x = 1;\nconst y = 2;");
  assert.equal(ui.$("file-preview-dirty").hidden, true);
  ui.window.dispatchEvent(new UIEvent("keydown", { key: "z", metaKey: true, shiftKey: true }));
  assert.equal(input.value, "const x = 42;\nconst y = 2;");
  assert.equal(ui.$("file-preview-dirty").hidden, false);

  // Cmd+S saves with expectedHash and clears the unsaved mark.
  ui.window.dispatchEvent(new UIEvent("keydown", { key: "s", metaKey: true }));
  await flush();
  assert.equal(saves.length, 1);
  assert.equal(saves[0].folderId, "frontend");
  assert.equal(saves[0].path, "src/app.js");
  assert.equal(saves[0].content, "const x = 42;\nconst y = 2;");
  assert.equal(saves[0].expectedHash, hash1);
  assert.equal(ui.$("file-preview-dirty").hidden, true);
  assert.equal(ui.$("save-preview").disabled, true);

  // Edit again and click Revert: restores last saved content and clears unsaved mark.
  input.value = "const x = 99;";
  input.dispatchEvent(new UIEvent("input"));
  assert.equal(ui.$("file-preview-dirty").hidden, false);
  ui.$("revert-preview").click();
  assert.equal(input.value, "const x = 42;\nconst y = 2;");
  assert.equal(ui.$("file-preview-dirty").hidden, true);

  // Closing with unsaved changes asks first; Keep editing keeps it open, Discard closes it.
  input.value = "const x = 100;";
  input.dispatchEvent(new UIEvent("input"));
  ui.$("close-file-preview").click();
  assert.equal(ui.$("file-preview").hidden, false);
  assert.equal(ui.$("file-preview-banner").hidden, false);
  assert.match(ui.$("file-preview-banner-text").textContent, /unsaved changes/i);
  ui.$("file-discard-cancel").click();
  assert.equal(ui.$("file-preview").hidden, false);
  assert.equal(ui.$("file-preview-banner").hidden, true);
  ui.window.dispatchEvent(new UIEvent("keydown", { key: "Escape" }));
  assert.equal(ui.$("file-preview-banner").hidden, false);
  ui.$("file-discard-confirm").click();
  assert.equal(ui.$("file-preview").hidden, true);
});

test("File view handles changed-on-disk conflicts (Compare, Reload, Save anyway) and active-run warnings", async () => {
  const ui = await browser({ filesUI: true });
  const hash1 = "1".repeat(64), hash2 = "2".repeat(64), hash3 = "3".repeat(64);
  let mode = "active-run";
  const saves = [];
  ui.setIntercept((request, next) => {
    if (request.path === "/api/files/preview") {
      return response({ name: "app.js", kind: "text", mime: "text/plain", bytes: 12, text: "line one\nline two", sha256: hash1, editable: true });
    }
    if (request.path === "/api/files/save" && request.method === "POST") {
      saves.push(request.body);
      if (mode === "active-run" && !request.body.confirmActiveRun) {
        return response({ error: "An agent (Workspace chat) is working in this folder and has touched src/app.js.", details: { code: "ACTIVE_RUN", activeRun: { label: "Workspace chat", touched: true } } }, 409);
      }
      if (mode === "conflict" && !request.body.force) {
        return response({ error: "This file changed on disk since you opened it.", details: { code: "FILE_CHANGED", current: { deleted: false, sha256: hash2, text: "line one\nfrom disk", bytes: 18 } } }, 409);
      }
      return response({ name: "app.js", kind: "text", mime: "text/plain", bytes: request.body.content.length, text: request.body.content, sha256: hash3, editable: true });
    }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  await ui.window.relayFiles.openAt("frontend", "src/app.js"); await flush();
  ui.$("edit-preview").click();
  const input = ui.$("file-editor-input");

  // 1. Active-run warning: warns, then Save anyway retries with confirmActiveRun: true and expectedHash preserved.
  input.value = "line one\nmy edit";
  input.dispatchEvent(new UIEvent("input"));
  ui.$("save-preview").click(); await flush();
  assert.equal(ui.$("file-preview-banner").hidden, false);
  assert.match(ui.$("file-preview-banner-text").textContent, /working in this folder/);
  assert(ui.$("file-active-run-save"));
  ui.$("file-active-run-save").click(); await flush();
  assert.equal(saves.length, 2);
  assert.equal(saves[1].confirmActiveRun, true);
  assert.equal(saves[1].expectedHash, hash1);
  assert.equal(ui.$("file-preview-dirty").hidden, true);

  // 2. Changed-on-disk conflict: shows Reload, Compare, Save anyway.
  mode = "conflict";
  input.value = "line one\nmy newer edit";
  input.dispatchEvent(new UIEvent("input"));
  ui.$("save-preview").click(); await flush();
  assert.equal(ui.$("file-preview-banner").hidden, false);
  assert.match(ui.$("file-preview-banner-text").textContent, /changed on disk/);
  assert(ui.$("file-conflict-reload"));
  assert(ui.$("file-conflict-compare"));
  assert(ui.$("file-conflict-force"));

  // Compare renders diff lines (− from disk, + your edit) and Back to editor restores edits.
  ui.$("file-conflict-compare").click();
  assert.equal(ui.$("file-conflict-compare").textContent, "Back to editor");
  assert.match(ui.$("file-preview-content").textContent, /from disk/);
  assert.match(ui.$("file-preview-content").textContent, /my newer edit/);
  const diffRows = ui.$("file-preview-content").querySelectorAll(".diff-line");
  assert(diffRows.some(row => row.classList.contains("del")));
  assert(diffRows.some(row => row.classList.contains("add")));
  ui.$("file-conflict-compare").click();
  assert.equal(ui.$("file-editor-input").value, "line one\nmy newer edit");

  // Save anyway sends force: true and clears conflict.
  ui.$("file-conflict-force").click(); await flush();
  assert.equal(saves.at(-1).force, true);
  assert.equal(ui.$("file-preview-banner").hidden, true);
  assert.equal(ui.$("file-preview-dirty").hidden, true);

  // Trigger conflict again and click Reload: loads disk text and clears unsaved state.
  ui.$("file-editor-input").value = "line one\ndiscard me";
  ui.$("file-editor-input").dispatchEvent(new UIEvent("input"));
  ui.$("save-preview").click(); await flush();
  ui.$("file-conflict-reload").click();
  assert.equal(ui.$("file-editor-input").value, "line one\nfrom disk");
  assert.equal(ui.$("file-preview-dirty").hidden, true);
  assert.equal(ui.$("file-preview-banner").hidden, true);
});

test('a workspace open in another window is brought forward there, and this window stays where it was (#203)', async () => {
  const ui = await browser({ moreProjects: true, desktop: true, windows: { elsewhere: ['project-two'] } });
  assert.equal(ui.state().projectId, 'project-one', 'The first load leaves project-two to the window showing it.');
  assert.deepEqual(ui.windowClaims.at(-1), { projectId: 'project-one', initial: true });
  await ui.switchProject('project-two');
  assert.equal(ui.state().projectId, 'project-one', 'project-two is open elsewhere, so this window doesn\'t switch.');
  assert.deepEqual(ui.windowClaims.at(-1), { projectId: 'project-two', initial: false });
  assert.equal(ui.$('announcer').textContent, 'Other workspace is open in another window.');
  assert.equal(ui.storage.get('ai-relay:active-project'), 'project-one', 'The main window remembers its own workspace.');
});

test('a workspace window shows the workspace in its address and keeps the main window\'s remembered one (#203)', async () => {
  const ui = await browser({ moreProjects: true, desktop: true, windows: { elsewhere: ['project-one'] }, address: '?workspace=project-two', stored: { 'ai-relay:active-project': 'project-one' } });
  assert.equal(ui.state().projectId, 'project-two');
  assert.equal(ui.storage.get('ai-relay:active-project'), 'project-one', 'Not overwritten by the second window.');
  assert.deepEqual(ui.addressChanges, ['?workspace=project-two']);
});

test('Ctrl-click, the context menu and a marker open and show workspaces in other windows (#203)', async () => {
  const ui = await browser({ moreProjects: true, desktop: true, windows: { menu: 'window' } });
  const row = id => ui.document.querySelectorAll('.workspace-item').find(item => item.dataset.projectId === id);
  row('project-two').dispatchEvent(new UIEvent('click', { ctrlKey: true }));await flush();
  assert.deepEqual(ui.windowOpens, ['project-two']);
  assert.equal(ui.state().projectId, 'project-one', 'Ctrl-click opens a window; this one stays.');
  row('project-two').dispatchEvent(new UIEvent('contextmenu'));await flush();
  assert.deepEqual(ui.windowOpens, ['project-two', 'project-two'], 'Open in New Window from the context menu.');
  assert.equal(row('project-two').querySelector('.workspace-window-mark'), null);
  ui.windowsChanged({ elsewhere: ['project-two'] });
  assert(row('project-two').querySelector('.workspace-window-mark'), 'Marked as open in another window.');
  assert.equal(row('project-two').getAttribute('aria-description'), 'Open in another window');
  assert.equal(row('project-one').querySelector('.workspace-window-mark'), null, 'This window\'s own workspace has no marker.');
});

// Companion lanes (#203): another workspace pinned beside this one, steered without leaving it.
function laneRoutes(ui, { needs = [], git = null } = {}) {
  ui.setIntercept((request, next) => {
    if (request.path === '/api/needs-you') return response({ items: clone(needs), total: needs.length });
    if (request.path === '/api/git') return response(git ? { repositories: [{ available: true, folderId: 'api', name: 'api', branch: git.branch, totalChanges: git.changes }] } : { repositories: [] });
    return next();
  });
}
const lane = (ui, id = 'project-two') => ui.document.querySelectorAll('.lane').find(item => item.dataset.projectId === id);

test('the context menu pins a workspace beside this one, and its lane shows its state, branch and latest turn (#203)', async () => {
  const ui = await browser({ moreProjects: true, desktop: true, windows: { menu: 'pin' }, lanesUI: true });
  laneRoutes(ui, { git: { branch: 'feature/coupons', changes: 3 } });
  const other = ui.canonical.get('project-two') || ui.conversations.find(c => c.id === ui.projects[1].conversationId);
  other.messages = [{ id: 'u1', role: 'user', text: 'Add a coupon field' }, { id: 'a1', role: 'assistant', provider: 'claude', text: 'Added the **coupon** field and a test.' }];
  other.lastRun = { id: 'r1', provider: 'claude', status: 'complete', endedAt: new Date().toISOString() };
  const row = id => ui.document.querySelectorAll('.workspace-item').find(item => item.dataset.projectId === id);
  row('project-two').dispatchEvent(new UIEvent('contextmenu')); await flush();
  assert.deepEqual(ui.windowMenus.at(-1), ['project-two', { pin: 'can' }], 'The menu offers to pin it.');
  assert.deepEqual(JSON.parse(ui.storage.get('codeshi:lanes:main')), ['project-two']);
  assert.deepEqual(ui.laneReports.at(-1), ['project-two'], 'The desktop app is told, for notifications.');
  const view = lane(ui);
  assert(view, 'A lane for the pinned workspace.');
  assert(ui.requests.some(request => request.path === '/api/conversation' && request.projectId === 'project-two' && request.params.tail === '6'), 'It reads the short form of that workspace\'s chat.');
  assert.equal(view.querySelector('.lane-name').textContent, 'Other workspace');
  assert.equal(view.querySelector('.lane-branch-name').textContent, 'feature/coupons');
  assert.equal(view.querySelector('.lane-branch-changes').textContent, '+3');
  assert.equal(view.querySelector('.lane-prompt-text').textContent, 'Add a coupon field');
  assert.equal(view.querySelector('.lane-markdown').textContent, 'Added the coupon field and a test.', 'The reply\'s Markdown, as text.');
  assert.equal(view.dataset.state, 'done');
  assert(row('project-two').querySelector('.workspace-lane-mark'), 'The sidebar marks it as pinned.');
  assert.equal(ui.state().projectId, 'project-one', 'This workspace stays in the main view.');
  row('project-two').dispatchEvent(new UIEvent('contextmenu')); await flush();
  assert.deepEqual(ui.windowMenus.at(-1), ['project-two', { pin: 'pinned' }], 'Now the menu offers to unpin it.');
});

test('a lane answers its workspace\'s approval and sends or queues a message there (#203)', async () => {
  const ui = await browser({ moreProjects: true, desktop: true, workbench: true, questionsUI: true, lanesUI: true, stored: { 'codeshi:lanes:main': '["project-two"]' } });
  laneRoutes(ui);
  const other = ui.canonical.get('project-two') || ui.conversations.find(c => c.id === ui.projects[1].conversationId);
  other.status = 'running'; other.activeRun = { id: 'run-2', provider: 'codex', startedAt: new Date().toISOString() }; other.executionRevision = 4;
  other.pendingApprovals = [{ id: 'approval-1', runId: 'run-2', provider: 'codex', kind: 'commandExecution', command: 'npm run migrate' }];
  ui.window.dispatchEvent(new UIEvent('relay-project-update', { detail: { projectId: 'project-two' } })); ui.runTimers(); await flush();
  const view = lane(ui);
  assert.equal(view.dataset.state, 'approval');
  const approve = view.querySelectorAll('button').find(button => button.textContent === 'Approve');
  assert(approve, 'The same approval card as the main view.');
  approve.click(); await flush();
  const answered = ui.requests.find(request => request.path.endsWith('/approval'));
  assert.equal(answered.projectId, 'project-two', 'Answered for the lane\'s workspace.');
  assert.deepEqual(answered.body, { runId: 'run-2', approvalId: 'approval-1', allow: true });
  const input = view.querySelector('.lane-input');
  input.value = 'Then add a changelog entry'; input.dispatchEvent(new UIEvent('input'));
  view.querySelector('.lane-composer').dispatchEvent(new UIEvent('submit')); await flush();
  const queued = ui.requests.find(request => request.path.endsWith('/queue'));
  assert.equal(queued.projectId, 'project-two', 'Queued while that workspace\'s agent works.');
  assert.equal(queued.body.text, 'Then add a changelog entry');
  assert.equal(queued.body.executionRevision, 4);
  assert.equal(queued.body.provider, 'codex');
  assert.equal(ui.state().projectId, 'project-one');
});

test('Expand swaps a lane into the main view, and a notification for a pinned workspace opens its lane instead (#203)', async () => {
  const ui = await browser({ moreProjects: true, desktop: true, windows: {}, lanesUI: true, stored: { 'codeshi:lanes:main': '["project-two"]' } });
  laneRoutes(ui);
  ui.menu('open-workspace', 'project-two'); await flush();
  assert.equal(ui.state().projectId, 'project-one', 'The notification opens the lane, not the main view.');
  lane(ui).querySelector('.lane-expand').click(); await flush();
  assert.equal(ui.state().projectId, 'project-two', 'Expanded into the main view.');
  assert(lane(ui, 'project-one'), 'The workspace you were in takes the lane\'s place.');
  assert.equal(lane(ui, 'project-two'), undefined);
  assert.deepEqual(JSON.parse(ui.storage.get('codeshi:lanes:main')), ['project-one']);
  lane(ui, 'project-one').querySelector('.lane-popout').click(); await flush();
  assert.deepEqual(ui.windowOpens, ['project-one'], 'Pop out opens it in a window of its own.');
  assert.equal(lane(ui, 'project-one'), undefined, 'And unpins it.');
});

test('a narrow chat column turns lanes into strips that open over the page (#203)', async () => {
  const ui = await browser({ moreProjects: true, desktop: true, lanesUI: true, lanesWidth: 700, stored: { 'codeshi:lanes:main': '["project-two"]' } });
  laneRoutes(ui);
  const strip = ui.document.querySelector('.lane-strip');
  assert(strip, 'Not enough room beside a readable chat, so the lane is a strip.');
  assert.equal(lane(ui), undefined, 'The lane itself waits until the strip is opened.');
  assert.equal(strip.querySelector('.lane-strip-name').textContent, 'Other workspace');
  strip.click(); await flush();
  assert.equal(strip.getAttribute('aria-expanded'), 'true');
  assert.equal(lane(ui).dataset.compact, 'true');
  assert(lane(ui).classList.contains('overlay'), 'The lane opens over the page.');
});

test('Plan has no sidebar, so its workspace menu pins a workspace beside this one or opens it in a new window (#203)', async () => {
  const ui = await flowBrowser({ boardUI: true, moreProjects: true, wide: true, desktop: true, windows: {}, lanesUI: true });
  laneRoutes(ui);
  ui.$('open-plan').click(); await flush();
  assert.equal(ui.window.relayFlow.view(), 'plan');
  const name = ui.$('flow-brand-workspace'), menu = () => ui.$('workspace-switch-menu');
  const actions = id => { const row = menu().querySelectorAll('.workspace-switch-row').find(item => item.querySelector('.workspace-switch-item').dataset.projectId === id); return row.querySelectorAll('.workspace-switch-action'); };
  const find = (id, kind) => actions(id).find(button => button.classList.contains(kind));
  name.click(); await flush();
  assert.equal(actions('project-one').length, 0, 'The workspace you are in has nothing to pin or open.');
  assert.equal(find('project-two', 'pin').getAttribute('aria-label'), 'Pin Other workspace beside this workspace');
  assert.equal(find('project-two', 'window').getAttribute('aria-label'), 'Open Other workspace in a new window');
  find('project-two', 'pin').click(); await flush();
  assert.equal(menu().matches(':popover-open'), false, 'The menu closes.');
  assert.deepEqual(JSON.parse(ui.storage.get('codeshi:lanes:main')), ['project-two']);
  const strip = ui.document.querySelector('.lane-strip');
  assert(strip, 'The pinned workspace shows as a strip beside Plan.');
  assert.equal(strip.querySelector('.lane-strip-name').textContent, 'Other workspace');
  strip.click(); await flush();
  assert(lane(ui)?.classList.contains('overlay'), 'Clicking the strip opens the lane over Plan.');
  assert.equal(ui.state().projectId, 'project-one', 'Plan stays on this workspace.');
  name.click(); await flush();
  assert.equal(find('project-two', 'pin'), undefined);
  find('project-two', 'pinned').click(); await flush();
  assert.deepEqual(JSON.parse(ui.storage.get('codeshi:lanes:main')), [], 'Unpinned.');
  name.click(); await flush();
  find('project-two', 'window').click(); await flush();
  assert.deepEqual(ui.windowOpens, ['project-two'], 'It opens in a window of its own.');
  assert.equal(ui.state().projectId, 'project-one');
});

test('Workspace Deck lays out 2 to 4 workspaces, floats waiting approvals to the front without jumping focus, and steers inline (#203)', async () => {
  const ui = await browser({ moreProjects: 5, desktop: true, windows: {}, workbench: true, questionsUI: true, deckUI: true });
  laneRoutes(ui);
  assert.equal(ui.$('open-deck').hidden, false, 'Header offers Deck once 2+ workspaces exist.');
  assert.equal(ui.$('sidebar-open-deck').hidden, false, 'Sidebar Workspaces heading offers Deck too.');
  ui.$('open-deck').click(); await flush();
  assert.equal(ui.window.relayFlow.view(), 'deck');
  assert(ui.$('app-shell').classList.contains('deck'));
  assert.equal(ui.$('deck-view').hidden, false);
  assert.equal(ui.$('deck-grid').dataset.count, '4', 'Caps at 4 workspaces in the 2x2 grid even when 5 exist.');
  const deckCard = id => [...ui.$('deck-grid').children].find(item => item.dataset.projectId === id);
  const deckOrder = () => [...ui.$('deck-grid').children].map(item => item.dataset.projectId);
  assert.deepEqual(deckOrder(), ['project-one', 'project-two', 'project-three', 'project-four']);
  assert.deepEqual(ui.laneReports.at(-1), ['project-one', 'project-two', 'project-three', 'project-four'], 'Desktop notifications route to every Deck workspace.');

  // While typing in project-one’s composer, an approval arriving in project-four highlights it immediately without reordering under focus.
  const firstInput = deckCard('project-one').querySelector('.lane-input');
  firstInput.focus();
  const fourth = ui.canonical.get('project-four');
  fourth.status = 'running'; fourth.activeRun = { id: 'run-4', provider: 'claude', startedAt: new Date().toISOString() }; fourth.executionRevision = 2;
  fourth.pendingApprovals = [{ id: 'approval-4', runId: 'run-4', provider: 'claude', kind: 'commandExecution', command: 'npm test' }];
  ui.window.dispatchEvent(new UIEvent('relay-project-update', { detail: { projectId: 'project-four' } })); ui.runTimers(); await flush();
  const fourthCard = deckCard('project-four');
  assert.equal(fourthCard.dataset.priority, 'urgent');
  assert.deepEqual(deckOrder(), ['project-one', 'project-two', 'project-three', 'project-four'], 'Focus stays steady while typing inside Deck.');
  assert(ui.$('deck-summary').textContent.includes('1 needs you'));

  // Once focus leaves Deck, the waiting workspace floats to the front; turning off Needs you first restores chosen order.
  ui.$('open-deck').focus();
  ui.$('deck-view').dispatchEvent(Object.assign(new UIEvent('focusout'), { relatedTarget: ui.$('open-deck') }));
  await flush();
  assert.equal(deckOrder()[0], 'project-four', 'Urgent workspace floats to the front once focus leaves.');
  ui.$('deck-priority').click(); await flush();
  assert.equal(ui.$('deck-priority').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(deckOrder(), ['project-one', 'project-two', 'project-three', 'project-four']);

  // Approve directly from the Deck card without leaving Deck.
  fourthCard.querySelectorAll('button').find(btn => btn.textContent === 'Approve').click(); await flush();
  const answered = ui.requests.find(req => req.path.endsWith('/approval'));
  assert.equal(answered.projectId, 'project-four');
  assert.equal(ui.window.relayFlow.view(), 'deck');
});

test('Workspace Deck workspace picker, Expand, Pop out, notifications and keyboard shortcut work cleanly (#203)', async () => {
  const ui = await browser({ moreProjects: 4, desktop: true, windows: {}, deckUI: true, stored: { 'codeshi:lanes:main': '["project-two"]' } });
  laneRoutes(ui);
  // ⇧⌘D / Ctrl+Shift+D opens Deck, and companion lanes step aside cleanly while Deck is open.
  ui.document.dispatchEvent(new UIEvent('keydown', { key: 'D', shiftKey: true, ctrlKey: true })); await flush();
  assert.equal(ui.window.relayFlow.view(), 'deck');
  assert.equal(ui.$('companion-lanes').hidden, true, 'Pinned companion lanes hide while Deck is open.');

  // Uncheck project-four in the Workspaces picker -> 3-workspace layout.
  ui.$('deck-workspaces').click();
  ui.$('deck-workspaces-menu').showPopover?.();
  ui.$('deck-workspaces-menu').dispatchEvent(Object.assign(new UIEvent('beforetoggle'), { newState: 'open' }));
  const item = id => ui.$('deck-workspaces-menu').querySelectorAll('.deck-menu-item').find(btn => btn.dataset.projectId === id);
  item('project-four').click(); await flush();
  assert.equal(ui.$('deck-grid').dataset.count, '3');

  // Desktop notification for a workspace in Deck highlights its card without exiting Deck.
  ui.menu('open-workspace', 'project-three'); await flush();
  assert.equal(ui.window.relayFlow.view(), 'deck');

  // Pop out the window’s active workspace (project-one): frees this window's claim first so a new window opens, keeping 2 workspaces in Deck.
  [...ui.$('deck-grid').children].find(item => item.dataset.projectId === 'project-one').querySelector('.lane-popout').click(); await flush();
  assert.equal(ui.state().projectId, 'project-two', 'Switches this window’s claim before popping out.');
  assert.deepEqual(ui.windowOpens, ['project-one']);
  assert.equal(ui.$('deck-grid').dataset.count, '2');

  // Expand on project-three exits Deck into Normal view on project-three and restores companion lanes.
  [...ui.$('deck-grid').children].find(item => item.dataset.projectId === 'project-three').querySelector('.lane-expand').click(); await flush();
  assert.equal(ui.window.relayFlow.view(), 'normal');
  assert.equal(ui.state().projectId, 'project-three');
  assert.equal(ui.$('companion-lanes').hidden, false, 'Pinned companion lane returns in Normal view.');
});

test('Plan Review and merge, Merge, and Accept show immediate progress feedback and block duplicate clicks', async () => {
  const ui = await browser({ boardUI: true, agentsUI: true, wide: true });
  const taskId = '10000000-0000-4000-8000-000000000091';
  const reviewCardId = 'a0000000-0000-4000-8000-000000000091';
  const draftCardId = 'a0000000-0000-4000-8000-000000000092';
  const copy = { id: taskId, title: 'Fix footer spacing', folderId: 'frontend', folderName: 'Frontend', status: 'complete', mode: 'worktree', hasWorktree: true, board: { cardId: reviewCardId }, provider: 'codex', createdAt: '2026-10-30T10:00:00Z', endedAt: '2026-10-30T10:05:00Z' };
  ui.canonical.get('project-one').parallelTasks = [copy];
  let merged = false, accepted = false, draftsAccepted = false;
  let reviewCalls = 0, mergeCalls = 0, acceptCalls = 0, draftCalls = 0;
  let reviewGate = deferred(), mergeGate = deferred(), acceptGate = deferred(), draftGate = deferred();
  const makeBoard = () => ({
    revision: (merged ? 1 : 0) + (accepted ? 1 : 0) + (draftsAccepted ? 1 : 0) + 1,
    access: { mode: 'edit', approvalPolicy: 'ask' },
    folders: [{ id: 'frontend', name: 'Frontend' }],
    limits: { title: 200, notes: 20000, check: 300, checks: 20 },
    cards: [
      { id: reviewCardId, title: 'Fix footer spacing', column: accepted ? 'done' : 'review', notes: '', priority: 'normal', agent: { provider: 'codex', model: null, effort: null }, folderId: 'frontend', dependsOn: [], checks: [], revision: 1, order: 1, attempts: [], result: { status: merged ? 'integrated' : 'complete', summary: 'Updated footer.', files: 1, tests: 'passed', inCopy: !merged }, taskState: { id: taskId, status: merged ? 'integrated' : 'complete', hasWorktree: !merged, provider: 'codex' } },
      { id: draftCardId, title: 'Polish spacing tokens', column: 'ready', notes: '', priority: 'normal', agent: { provider: 'claude', model: null, effort: null }, folderId: 'frontend', dependsOn: [], checks: [], revision: 1, order: 2, attempts: [], draft: draftsAccepted ? null : { by: { kind: 'agent', provider: 'claude' }, batch: { id: 'batch-1', summary: 'One quick card.' } } },
    ],
  });
  ui.setIntercept((request, next) => {
    if (request.path === '/api/board') return response(makeBoard());
    if (request.path === `/api/tasks/${taskId}/review`) { reviewCalls++; return reviewGate.promise.then(() => response({ files: [{ path: 'footer.css', change: 'update', added: 2, removed: 1, status: 'clean', diff: '+padding: 8px;' }], digest: 'digest-1', conflicts: 0, check: null, canCheck: false, testCommand: null, folder: 'Frontend', resolve: { can: false, unresolved: 0, combined: 0 } })); }
    if (request.path === `/api/tasks/${taskId}/merge`) { mergeCalls++; return mergeGate.promise.then(() => { merged = true; copy.status = 'integrated'; copy.hasWorktree = false; return response({ merged: 1, task: copy }); }); }
    if (request.path === `/api/board/cards/${reviewCardId}/accept`) { acceptCalls++; return acceptGate.promise.then(() => { accepted = true; return response({ card: makeBoard().cards[0], board: makeBoard() }); }); }
    if (request.path === '/api/board/drafts') { draftCalls++; return draftGate.promise.then(() => { draftsAccepted = true; return response({ accepted: 1, ids: [draftCardId], board: makeBoard() }); }); }
    return next();
  });
  await ui.window.relayUI.refresh(); await flush();
  ui.$('open-plan').click(); await flush();
  const drawerButtons = () => [...(ui.$('board-drawer-actions')?.querySelectorAll('button') || []), ...ui.$('board-drawer-body').querySelectorAll('button')];
  const findAction = text => drawerButtons().find(item => item.textContent === text);

  // 1. Draft banner Accept immediately disables and shows Accepting… while in flight.
  const batchAccept = () => ui.$('board-drafts').querySelectorAll('button').find(item => item.classList.contains('primary-button'));
  assert.equal(batchAccept().textContent, 'Accept 1 card');
  batchAccept().click();
  assert.equal(batchAccept().textContent, 'Accepting…');
  assert.equal(batchAccept().disabled, true);
  assert.equal(batchAccept().classList.contains('is-busy'), true);
  batchAccept().click();
  assert.equal(draftCalls, 1, 'Duplicate clicks while accepting drafts are ignored.');
  draftGate.resolve(); await flush();
  assert.equal(ui.$('board-drafts').hidden, true);

  // 2. Review and merge opens the merge dialog immediately in loading state before /review responds.
  ui.$('board-columns').querySelectorAll('.board-card').find(item => item.dataset.card === reviewCardId).click(); await flush();
  findAction('Review and merge').click();
  assert.equal(ui.$('task-merge-dialog').open, true, 'Merge dialog opens immediately while review loads.');
  assert.equal(ui.$('task-merge-dialog').getAttribute('aria-busy'), 'true');
  assert.match(ui.$('task-merge-summary').textContent, /Checking changes against Frontend/);
  assert.equal(ui.$('task-merge-apply').disabled, true);
  assert.equal(ui.$('task-merge-keep').disabled, true);
  reviewGate.resolve(); await flush();
  assert.equal(reviewCalls, 1);
  assert.equal(ui.$('task-merge-dialog').getAttribute('aria-busy'), null);
  assert.equal(ui.$('task-merge-apply').disabled, false);

  // 3. Merge immediately shows Merging…, disables controls, and blocks duplicate clicks.
  ui.$('task-merge-apply').click();
  assert.equal(ui.$('task-merge-dialog').getAttribute('aria-busy'), 'true');
  assert.equal(ui.$('task-merge-apply').textContent, 'Merging…');
  assert.equal(ui.$('task-merge-apply').disabled, true);
  assert.equal(ui.$('task-merge-apply').classList.contains('is-busy'), true);
  assert.equal(ui.$('task-merge-keep').disabled, true);
  assert.equal(ui.$('task-merge-close').disabled, true);
  ui.$('task-merge-apply').click();
  assert.equal(mergeCalls, 1, 'Duplicate merge clicks while merging are ignored.');
  mergeGate.resolve(); await flush();
  assert.equal(ui.$('task-merge-dialog').open, false);

  // 4. After merge closes, Accept is enabled in the card drawer and shows Accepting… while in flight.
  assert.equal(findAction('Accept').disabled, false, 'Plan card refreshed immediately after merge.');
  findAction('Accept').click();
  const busyAccept = findAction('Accepting…');
  assert.ok(busyAccept, 'Accept switches to Accepting… immediately on click.');
  assert.equal(busyAccept.disabled, true);
  assert.equal(busyAccept.classList.contains('is-busy'), true);
  assert.equal(ui.$('board-drawer').getAttribute('aria-busy'), 'true');
  busyAccept.click();
  assert.equal(acceptCalls, 1, 'Duplicate accept clicks while accepting are ignored.');
  acceptGate.resolve(); await flush();
  assert.equal(ui.$('board-drawer').getAttribute('aria-busy'), null);
  assert.equal(ui.$('board-drawer-title').textContent.startsWith('Done'), true);
});
