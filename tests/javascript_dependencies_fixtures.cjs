'use strict';
// 对真实网页中的全部脚本检查加载顺序、跨文件引用和间接循环。
const fs=require('node:fs'),assert=require('node:assert/strict');
const acorn=require('acorn'),scope=require('eslint-scope');

// 追踪顶层定义、全局对象的静态属性，以及局部显式别名。动态事件/注册回调需单独核验。
function inspect(files) {
 const names=new Map(),propertyOwners=new Map(),automatic=new Set();
 const ambiguous=new Set();
 const uses=[],issues=[],apps=files.map(s=>s.name);
 const note=(file,line,what)=>issues.push({file,line,what});
 function put(map,type,k,file,line) {
  if(map.has(k)&&map.get(k)!==file){ambiguous.add(k);note(file,line,type+'重复拥有者 '+k+'，原属 '+map.get(k));}
  else map.set(k,file);
 }
 for(const {name:file,source} of files){
  const tree=acorn.parse(source,{ecmaVersion:'latest',sourceType:'script',locations:true,ranges:true});
  const manager=scope.analyze(tree,{ecmaVersion:2022,sourceType:'script',optimistic:true,ignoreEval:true});
  const local=new WeakMap(),aliases=new Set(),nodes=[],parents=new WeakMap();
  for(const s of manager.scopes){
   for(const v of s.variables)for(const id of v.identifiers)local.set(id,v);
   for(const ref of s.references)if(ref.resolved)local.set(ref.identifier,ref.resolved);
  }
  for(const v of manager.globalScope.variables){
   put(names,'顶层名称',v.name,file,v.identifiers[0]?.loc.start.line);
   if(v.defs.some(x=>x.type==='FunctionName'||x.parent?.kind==='var'))automatic.add(v.name);
  }
  const use=(n,k,type)=>uses.push({file,line:n.loc.start.line,column:n.loc.start.column,name:k,type});
  for(const ref of manager.globalScope.through)use(ref.identifier,ref.identifier.name,'名称');
  function visit(node,p){
   if(!node||!node.type)return;
   nodes.push(node);if(p)parents.set(node,p);
   for(const v of Object.values(node)){
    if(v?.type)visit(v,node);
    else if(Array.isArray(v))for(const item of v)if(item?.type)visit(item,node);
   }
  }
  visit(tree);
  const root=n=>{
   if(n?.type==='Identifier')return local.has(n)?aliases.has(local.get(n)):['window','globalThis','self'].includes(n.name);
   if(n?.type==='ConditionalExpression')return root(n.consequent)||root(n.alternate);
   if(n?.type==='ChainExpression')return root(n.expression);
   if(n?.type==='MemberExpression'&&['window','globalThis','self'].includes(keyOf(n)))return root(n.object);
   return false;
  };
  function keyOf(n){
   const k=n.type==='Property'?n.key:n.property;
   if(!n.computed&&k.type==='Identifier')return k.name;
   if(k.type==='Literal')return String(k.value);
   if(k.type==='TemplateLiteral'&&!k.expressions.length)return k.quasis[0].value.cooked;
   return null;
  }
  const bind=(name,value)=>{
   if(name?.type==='Identifier'&&local.has(name)&&root(value))aliases.add(local.get(name));
  };
  let count=-1;
  while(count!==aliases.size){
   count=aliases.size;
   for(const n of nodes){
    if(n.type==='VariableDeclarator')bind(n.id,n.init);
    if(n.type==='AssignmentExpression')bind(n.left,n.right);
    if(n.type==='CallExpression'&&n.callee.params)n.callee.params.forEach((v,i)=>bind(v,n.arguments[i]));
   }
  }
  const exported=(node,name)=>{
   if(!name)note(file,node.loc.start.line,'无法核验动态公开名称');
   else put(propertyOwners,'公开名称',name,file,node.loc.start.line);
  };
  for(const n of nodes){
   const p=parents.get(n),line=n.loc.start.line;
   if(n.type==='MemberExpression'&&root(n.object)){
    const key=keyOf(n);
    if(!key){note(file,line,'运行时全局键无法证明归属');continue;}
    if(p?.type==='AssignmentExpression'&&p.left===n)exported(n,key);
    if(p?.type!=='AssignmentExpression'||p.left!==n||p.operator!=='=')use(n,key,'全局属性');
   }
   if(n.type==='VariableDeclarator'&&n.id.type==='ObjectPattern'&&root(n.init)){
    for(const x of n.id.properties){
     if(x.type!=='Property'||!keyOf(x))note(file,line,'无法追踪全局解构');
     else use(x,keyOf(x),'全局属性');
    }
   }
   if(n.type==='CallExpression'&&n.callee.type==='MemberExpression'&&n.callee.object.name==='Object'&&root(n.arguments[0])){
    const mode=keyOf(n.callee);
    if(mode==='assign'||mode==='defineProperties'){
     for(const item of n.arguments.slice(1)){
      if(item.type!=='ObjectExpression'){note(file,line,'非字面量公开对象须核验');continue;}
      for(const x of item.properties)exported(x,x.type==='Property'?keyOf(x):null);
     }
    }
    if(mode==='defineProperty')exported(n,n.arguments[1]?.value);
   }
   if(n.type==='ImportExpression'||(['CallExpression','NewExpression'].includes(n.type)&&['eval','Function'].includes(n.callee.name)))note(file,line,'动态载入或构造代码须核验');
  }
 }
 for(const [name,owner]of propertyOwners)if(names.has(name)&&names.get(name)!==owner)note(owner,0,'公开属性和顶层名称归属不一致 '+name);
 const deck=new Map(apps.map(k=>[k,new Map()]));
 let direct=0,extra=0;
 for(const x of uses){
  if(ambiguous.has(x.name))continue;
  const global=x.type==='全局属性';
  const directTarget=names.get(x.name);
  const owner=global?(propertyOwners.get(x.name)||(automatic.has(x.name)&&directTarget)):(directTarget||propertyOwners.get(x.name));
  if(!owner){
   if((global&&directTarget&&x.name!=='fetch')||/^Moyu[A-Z]/.test(x.name))note(x.file,x.line,'不存在的公开名称 '+x.name);
   continue;
  }
  if(owner===x.file)continue;
  const refs=deck.get(x.file);
  if(!refs.has(owner))refs.set(owner,[]);
  refs.get(owner).push(x);
  if(!global&&directTarget)direct++;else extra++;
 }
 const edges=[],back=[],pairs=[];
 for(const [from,links]of deck)for(const [to,rows]of links){
  rows.sort((a,b)=>a.line-b.line||a.column-b.column);
  const edge={from,to,count:rows.length,first:rows[0].line,name:rows[0].name};
  edges.push(edge);
  if(apps.indexOf(from)<apps.indexOf(to))back.push(edge);
  if(deck.get(to).has(from)&&from<to)pairs.push([from,to]);
 }
 const low=new Map(),seen=new Map(),trail=[],active=new Set(),rings=[];
 let next=0;
 function visit(v){
  low.set(v,next);seen.set(v,next++);trail.push(v);active.add(v);
  for(const w of deck.get(v).keys()){
   if(!seen.has(w)){visit(w);low.set(v,Math.min(low.get(v),low.get(w)))}
   else if(active.has(w))low.set(v,Math.min(low.get(v),seen.get(w)));
  }
  if(seen.get(v)!==low.get(v))return;
  const group=[];let t;
  do{t=trail.pop();active.delete(t);group.push(t)}while(t!==v);
  if(group.length>1)rings.push(group);
 }
 for(const f of apps)if(!seen.has(f))visit(f);
 return {ok:!back.length&&!rings.length&&!issues.length,files:apps.length,direct,extra,edgeCount:edges.length,pairs,cyclicComponents:rings,loadInversions:back,issues};
}
function fixtures(){
 let n=0;
 const test=(code,check)=>{n++;const result=inspect(code.map((source,i)=>({source,name:String(i)})));assert.ok(check(result),JSON.stringify(result));};
 test(['const a=1;','function b(){return a}'],r=>r.ok&&r.direct===1);
 test(['function a(){return b()}','function b(){return a()}'],r=>!r.ok&&r.pairs.length===1);
 test(['function a(){return b()}','function b(){return c()}','function c(){return a()}'],r=>!r.ok&&!r.pairs.length&&r.cyclicComponents[0].length===3);
 test(['function a(){return window.b()}','function b(){return a()}'],r=>!r.ok&&r.pairs.length===1);
 test(['function a(){return b()}','function b(){return window.a()}'],r=>!r.ok&&r.pairs.length===1);
 test(['const X=()=>window.Y();','globalThis.Y=()=>X();'],r=>!r.ok&&r.pairs.length===1);
 test(['const X=()=>window.Y();','((root)=>{root.Y=()=>X()})(globalThis);'],r=>!r.ok&&r.pairs.length===1);
 test(['const X=()=>window.Y();','Object.assign(window,{Y:()=>X()});'],r=>!r.ok&&r.pairs.length===1);
 test(['const X=()=>window.Y();','Object.defineProperty(window,"Y",{value:()=>X()});'],r=>!r.ok&&r.pairs.length===1);
 test(['const X=()=>window.Y();','const hub=globalThis;hub["Y"]=()=>X();'],r=>!r.ok&&r.pairs.length===1);
 test(['const X=()=>{const {Y}=window;return Y()};','window.Y=()=>X();'],r=>!r.ok&&r.pairs.length===1);
 test(['const X=()=>window[name]();'],r=>!r.ok&&r.issues.length===1);
 test(['const Hidden=0;window.Hidden?.close()'],r=>!r.ok&&r.issues.length===1);
 test(['globalThis.__same=true;','window.__same=false;'],r=>!r.ok&&r.issues.length===1);
 test(['function onlyLocal(globalThis){return globalThis.Y}','window.Y=1;'],r=>r.ok&&!r.extra);
 test(['const Box={};globalThis.Box=Box;','const value=window.Box;'],r=>r.ok&&r.extra===1);
 test(['const a=()=>window.b();\nconst c=()=>b();','function b(){return 1}'],
  r=>!r.ok&&r.loadInversions.length===1&&r.loadInversions[0].first===1&&!r.cyclicComponents.length);
 return n;
}
const probes=fixtures();
if(process.argv.includes('--probes')){console.log(JSON.stringify({probes,ok:true}));process.exit(0);}
const assets=require('./_frontend_sources.cjs');
const html=fs.readFileSync('frontend/index.html','utf8');
const files=[...html.matchAll(/<script\b[^>]*>/gi)].map(m=>{
 const tag=m[0];
 assert(!/\s(?:async|defer|type\s*=\s*["']module["'])/i.test(tag),'异步加载和模块脚本需专门检查顺序');
 const src=tag.match(/\ssrc\s*=\s*["']([^'"?#]+)[^'"]*["']/i)?.[1];
 assert(src&&!src.includes('..')&&!src.includes(':'),'请为内联或非本地脚本显式声明加载模型');
 const name='frontend/'+src.replace(/^\.?\//,'');
 return {name,source:fs.readFileSync(name,'utf8')};
});
assert(files.length&&new Set(files.map(x=>x.name)).size===files.length,'空脚本列表或重复脚本');
assert.deepEqual(files.map(file=>file.name),assets.scripts);
const result=inspect(files);console.log(JSON.stringify({...result,probes},null,2));if(!result.ok)process.exitCode=1;
