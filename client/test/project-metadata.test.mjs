import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { normalizeMetadata } from '../bin/project-metadata.mjs';
const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/opendeploy.mjs', import.meta.url));

test('metadata normalizes Unicode and deduplicates tags without guessing a category', () => {
  assert.deepEqual(normalizeMetadata({category:'portfolio',tags:['  ФОТО  ', 'фото', 'ＷＥＢ', 'дизайн   сайтов']}), {category:'portfolio',tags:['фото','web','дизайн сайтов']});
  assert.deepEqual(normalizeMetadata({description:' Описание  проекта. '}), {description:'Описание проекта.'});
  assert.deepEqual(normalizeMetadata({description:null}), {description:null});
  for (const description of [1,{},[],true,'x'.repeat(281),'a\u0000']) assert.throws(()=>normalizeMetadata({description}));
  assert.deepEqual(normalizeMetadata({}), {});
  assert.deepEqual(normalizeMetadata({category:null,tags:[]}), {category:null,tags:[]});
  for (const data of [null, [], {category:'unknown'}, {tags:'design'}, {tags:[null]}, {tags:['']}, {tags:['x'.repeat(33)]}, {tags:Array(11).fill('a')}, {tags:['<script>']}, {tags:['a\u200bb']}]) assert.throws(() => normalizeMetadata(data));
});

test('CLI validates offline, sends metadata on create and deploy, and preserves legacy calls', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'od-metadata-'));
  const requests = [];
  const server = createServer(async (req,res) => {
    if (req.url.startsWith('/v1/agent/limits')) {
      res.writeHead(200, {'content-type':'application/json'});
      res.end(JSON.stringify({plan:'free',limits:{file_bytes:10*1024*1024,build_bytes:25*1024*1024,archive_bytes:10*1024*1024,files:500,storage_bytes:null}}));
      return;
    }
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({url:req.url, body:Buffer.concat(chunks).toString('utf8')});
    res.writeHead(201, {'content-type':'application/json'});
    res.end(JSON.stringify(req.url.endsWith('/deploy') ? {status:'published_local',category:'portfolio',tags:['фото']} : {project:{id:'test',category:'portfolio',tags:['фото']}}));
  });
  try {
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    const api = `http://127.0.0.1:${server.address().port}`;
    const env = {...process.env,HOME:folder,OPENDEPLOY_API:api,OPENDEPLOY_DISABLE_SCREENSHOT:'1'};
    const credentials = path.join(folder,'.opendeploy');
    await mkdir(credentials);
    await writeFile(path.join(credentials,createHash('sha256').update(api).digest('hex').slice(0,16)+'.json'), JSON.stringify({access_token:'test'}));
    const metadataFile = path.join(folder,'metadata.json');
    await writeFile(metadataFile,JSON.stringify({category:'portfolio',tags:[' ФОТО ','фото'],description:'  Портфолио   фотографа.  '}));
    const run = args => exec(process.execPath,[cli,...args],{env});
    assert.deepEqual(JSON.parse((await run(['validate-metadata',metadataFile])).stdout),{description:'Портфолио фотографа.',category:'portfolio',tags:['фото']});
    await run(['create','Фото','сайт','--metadata',metadataFile]);
    assert.deepEqual(JSON.parse(requests[0].body),{name:'Фото сайт',description:'Портфолио фотографа.',category:'portfolio',tags:['фото']});
    const build = path.join(folder,'build');await mkdir(build);await writeFile(path.join(build,'index.html'),'<h1>Портфолио фотографа</h1>');
    await run(['deploy','test','photo',build,'--content-reviewed','--metadata',metadataFile]);
    assert.match(requests[1].body,/name="metadata"/);
    assert.ok(requests[1].body.includes(JSON.stringify({description:'Портфолио фотографа.',category:'portfolio',tags:['фото']})));
    assert.match(requests[1].body,/name="file"; filename="site.zip"/);
    await run(['deploy','test','photo',build,'--content-reviewed']);
    assert.doesNotMatch(requests[2].body,/name="metadata"/);
    await writeFile(metadataFile,'{"category":"invalid","tags":[]}');
    await assert.rejects(run(['create','Bad','--metadata',metadataFile]),/Неизвестная категория/);
    await writeFile(metadataFile,JSON.stringify({category:'portfolio',tags:[],description:'x'.repeat(281)}));
    await assert.rejects(run(['create','Bad','--metadata',metadataFile]),/Описание должно быть не длиннее/);
    assert.equal(requests.length,3);
  } finally { server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(folder,{recursive:true,force:true}); }
});
