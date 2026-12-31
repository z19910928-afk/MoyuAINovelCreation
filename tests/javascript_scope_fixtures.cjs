'use strict';

// Run against the actual script order, as a browser does. Separate per-file
// syntax checks miss references to a let binding outside its block.
const fs = require('node:fs');
const path = require('node:path');
const {Linter} = require('eslint');
const globals = require('globals');
const home = path.resolve(__dirname,'..');
const read = file => fs.readFileSync(path.join(home,file),'utf8');
const scripts = [...read('frontend/index.html').matchAll(/<script\b[^>]*\bsrc="([^"?]+)(?:\?[^"]*)?"/g)]
  .map(match => 'frontend/'+match[1]);
if(!scripts.length || new Set(scripts).size!==scripts.length) throw new Error('脚本清单缺失或重复');
const checks = [
  'no-undef','no-redeclare','no-dupe-keys','no-dupe-args','no-dupe-else-if','no-duplicate-case',
  'no-unreachable','no-unsafe-finally','no-unsafe-optional-chaining','no-const-assign',
  'no-func-assign','no-constant-binary-expression','no-async-promise-executor',
  'no-promise-executor-return','no-self-assign','no-sparse-arrays','no-invalid-regexp',
  'no-self-compare','valid-typeof','use-isnan','no-setter-return','getter-return',
];
const linter = new Linter();
// Classic scripts share one global scope. Top-level let/const declarations
// live in the declaring file. Another file must call its owner's transition
// function so the corresponding draft, selection and timers follow it.
// Assignments through a shared object are writes too. This checks direct
// property paths and common mutators, without guessing about aliases.
const changesCollection=new Set(['add','set','push','shift','pop','unshift','splice','reverse','sort','clear','delete','fill','copyWithin']);
function mutatesSharedObject(node){
  let top=node;
  while(top.parent?.type==='MemberExpression'&&top.parent.object===top)top=top.parent;
  const parent=top.parent;
  if(top!==node){
    if(parent.type==='AssignmentExpression'&&parent.left===top||parent.type==='UpdateExpression'||
      parent.type==='UnaryExpression'&&parent.operator==='delete')return true;
    if(parent.type==='CallExpression'&&parent.callee===top){
      const name=top.computed?top.property.value:top.property.name;
      // storage.set is the storage module's public persistence method.
      if(node.name==='storage'&&top.object===node&&name==='set')return false;
      return changesCollection.has(name);
    }
  }
  return parent?.type==='CallExpression'&&parent.arguments[0]===top&&parent.callee.type==='MemberExpression'&&
    parent.callee.object.name==='Object'&&['assign','defineProperties','defineProperty'].includes(parent.callee.property.name);
}
function ownershipRule(section) {
  return {
    meta:{type:'problem',schema:[],messages:{foreign:'{{name}} 由 {{owner}} 管理，请通过该模块的入口更新。'}},
    create(context) {
      return {'Program:exit'() {
        for(const variable of context.sourceCode.scopeManager.globalScope.variables) {
          const first=variable.identifiers[0];
          if(!first)continue;
          const owner=section(first.loc.start.line);
          for(const reference of variable.references) {
            const node=reference.identifier;
            if(!reference.isWrite()&&!mutatesSharedObject(node))continue;
            if(section(node.loc.start.line)!==owner)
              context.report({node,messageId:'foreign',data:{name:variable.name,owner}});
          }
        }
      }};
    },
  };
}
const sectionRule=(section)=>({
  plugins:{moyu:{rules:{ownership:ownershipRule(section)}}},
  rules:{'moyu/ownership':'error'},
});
// Test the rule on mutations, a local shadow and a read-only reference.
const probe=linter.verify('let active=0; function update(){ active=1; }\n'+
  'active++; active=2; function local(active){active++;} const current=active; update();',
  {languageOptions:{sourceType:'script',ecmaVersion:'latest'},...sectionRule(n=>n===1?'editor':'chat')});
if(probe.length!==2||probe.some(x=>x.ruleId!=='moyu/ownership'))
  throw Error('跨脚本写入检查未正确区分本地和共享变量');

const objects=linter.verify('const book={chapters:[]}, tasks=new Map(), storage={set(){}};\n'+
  'book.chapters.push(1); delete book.chapters[0]; book.chapters[0]=2; tasks.set(1,2); Object.assign(book,{}); '+
  'const current=book.chapters[0]; tasks.get(0); storage.set("draft","1"); function own(book){ book.chapters.push(1); }',
  {languageOptions:{sourceType:'script',ecmaVersion:'latest'},...sectionRule(n=>n===1?'editor':'chat')});
if(objects.length!==5||objects.some(x=>x.ruleId!=='moyu/ownership'))
  throw Error('共享对象检查未正确区分集合修改、普通读取与持久化调用');

function check(files, browser) {
  const segments = [];
  let joined = '';
  let start = 1;
  for(const file of files) {
    const source = read(file) + '\n;\n';
    segments.push({file,start});
    joined += source;
    start += source.split('\n').length - 1;
  }
  // Both named globals are exported through globalThis or the IIFE root,
  // unlike ordinary top-level declarations. Check the exports themselves.
  if(browser && (!joined.includes('root.MoyuSync = api') || !joined.includes('globalThis.MoyuModelPicker ='))) {
    throw new Error('缺少编辑器同步或模型选择器导出');
  }
  const scope = browser ? {...globals.browser, MoyuSync:'readonly', MoyuModelPicker:'readonly',module:'readonly'} : globals.node;
  // app.js deliberately wraps the browser transport to attach book and branch.
  if(browser)delete scope.fetch;
  const ownership=browser ? sectionRule(line=>segments.findLast(s=>s.start<=line).file) : {};
  const problems=linter.verify(joined,{
    ...ownership,
    languageOptions:{sourceType:browser?'script':'commonjs',ecmaVersion:'latest',globals:scope},
    rules:{...Object.fromEntries(checks.map(rule=>[rule,'error'])),...ownership.rules},
  },{filename:'workspace.js'});
  for(const problem of problems) {
    const section=segments.findLast(segment=>segment.start<=problem.line)||segments[0];
    console.error(section.file+':'+(problem.line-section.start+1)+':'+problem.column,problem.ruleId,problem.message);
  }
  return problems.length;
}
let errors=check(scripts,true);
const modules=['desktop','scripts'].flatMap(dir=>fs.readdirSync(path.join(home,dir))
  .filter(name=>name.endsWith('.cjs')).map(name=>dir+'/'+name));
for(const item of modules)errors+=check([item],false);
console.log('脚本作用域检查',JSON.stringify({browser:scripts.length,node:modules.length,rules:checks.length,browserOwnership:true,propertyOwnership:true,errors}));
if(errors)process.exitCode=1;
