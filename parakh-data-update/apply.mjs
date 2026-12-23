// Run from the existing PARAKH project: node <extracted-folder>/apply.mjs .
import { readFile, readdir, mkdir, writeFile, rename } from 'node:fs/promises';
import { dirname, resolve, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
const root=resolve(process.argv[2]??'.');
const payload=fileURLToPath(new URL('./payload/',import.meta.url));
const writes=new Map();

async function read(path){return readFile(join(root,path),'utf8');}
async function edit(path,fn){
  const source=await read(path);
  const lf=source.replaceAll('\r\n','\n');
  const next=fn(lf);
  if(next!==lf) writes.set(path,source.includes('\r\n')?next.replaceAll('\n','\r\n'):next);
}
function replaceOnce(source,old,next){
  if(source.includes(next)) return source;
  if(source.split(old).length!==2) throw new Error('Could not uniquely locate existing declaration: '+old.slice(0,80));
  return source.replace(old,()=>next);
}
function addImport(source,line){return source.includes(line)?source:line+'\n'+source;}
async function editJson(path,fn){
  await edit(path,txt=>{
    const value=JSON.parse(txt);const before=JSON.stringify(value);fn(value);
    return JSON.stringify(value)===before?txt:JSON.stringify(value,null,2)+'\n';
  });
}
function set(obj,key,value){
  if(Object.hasOwn(obj,key) && JSON.stringify(obj[key])!==JSON.stringify(value)) throw new Error('Existing setting differs: '+key);
  obj[key]=value;
}
async function collect(dir){
  for(const entry of await readdir(dir,{withFileTypes:true})){
    const full=join(dir,entry.name);
    if(entry.isDirectory()){await collect(full);continue;}
    const path=relative(payload,full),content=await readFile(full,'utf8');
    try{
      if((await read(path)).replaceAll('\r\n','\n')!==content.replaceAll('\r\n','\n')) throw new Error('Review existing local file: '+path);
    }catch(e){if(e.code!=='ENOENT') throw e;writes.set(path,content);}
  }
}

const api=JSON.parse(await read('apps/api/package.json'));
if(api.name!=='@parakh/api' || !api.dependencies?.zod) throw new Error('Select the root of the PARAKH project.');
await collect(payload);
await editJson('packages/contracts/package.json',pkg=>{
  if(pkg.name!=='@parakh/contracts') throw new Error('Unexpected contracts package');
  set(pkg.exports,'./assessment-data',{types:'./dist/assessment-data.d.ts',import:'./dist/assessment-data.js'});
  pkg.dependencies??={};set(pkg.dependencies,'zod',api.dependencies.zod);
});
await editJson('apps/api/package.json',pkg=>set(pkg.scripts,'assessment:data','tsx src/assessment-data/admin.ts'));
for(const [file,source] of [['packages/contracts/src/index.ts','./assessment-data.js'],['apps/api/src/platform-models.ts','@parakh/contracts/assessment-data']]){
  await edit(file,txt=>replaceOnce(txt,"status: 'draft' | 'cancelled';","status: import('"+source+"').Assessment['status'];"));
}
await edit('apps/api/src/platform-schema.ts',txt=>{
  const old=`export const assessmentSchema = z
  .object({
    name: nameSchema,
    targetId: z.string().regex(/^[a-fA-F0-9]{24}$/),
    mode: z.enum(['black-box', 'white-box', 'full']),
  })
  .strict();`;
  return addImport(replaceOnce(txt,old,'export const assessmentSchema = createAssessmentRequest;'),
    "import { createAssessmentRequest } from '@parakh/contracts/assessment-data';");
});
await edit('apps/api/src/platform.ts',txt=>{
  const mount=`  let assessmentDatabase: import('mongodb').Db | undefined;
  mountAssessmentReads(router, (req, read) =>
    scoped(req, 'read', ({ orgId, tx }) =>
      read((assessmentDatabase ??= db.client.db(db.assessments.dbName)), orgId, tx),
    ),
  );
  return router;`;
  return addImport(replaceOnce(txt,'  return router;',mount),
    "import { mountAssessmentReads } from './assessment-data/read-routes.js';");
});
// Validate every integration point before writing. Per-file rename also allows a
// rerun after an interrupted copy without truncating an existing project file.
for(const [path,content] of writes){
  const dest=join(root,path),temp=dest+'.'+randomUUID()+'.tmp';
  await mkdir(dirname(dest),{recursive:true});await writeFile(temp,content,{flag:'wx'});await rename(temp,dest);
  console.log(path);
}
console.log(writes.size?'Assessment data source update applied.':'Assessment data source already up to date.');
