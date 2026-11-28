import { test } from 'node:test';
import assert from 'node:assert/strict';
import { downloadTurnitinFile } from '../src/lib/turnitin-file-download.ts';

function browser(response) {
  const saved = {fetch:globalThis.fetch,document:globalThis.document,create:URL.createObjectURL,revoke:URL.revokeObjectURL,timer:globalThis.setTimeout};
  const calls=[],links=[],revoked=[],timers=[],blobs=[];
  globalThis.fetch=async(url,options)=>{calls.push({url,options});return response;};
  URL.createObjectURL=blob=>{blobs.push(blob);return 'blob:test-original-bytes';};
  URL.revokeObjectURL=url=>revoked.push(url);
  globalThis.setTimeout=(fn,ms)=>{timers.push({fn,ms});return 1;};
  globalThis.document={createElement(tag){assert.equal(tag,'a');return {style:{},click(){this.clicked=true;},remove(){this.removed=true;}};},body:{appendChild(link){links.push(link);}}};
  return {calls,links,revoked,timers,blobs,restore(){globalThis.fetch=saved.fetch;if(saved.document===undefined)delete globalThis.document;else globalThis.document=saved.document;URL.createObjectURL=saved.create;URL.revokeObjectURL=saved.revoke;globalThis.setTimeout=saved.timer;}};
}

test('AI and Similarity downloads preserve brackets instead of the encoded attachment header',async()=>{
  for(const prefix of ['AI_','SI_']){
    const bytes=new TextEncoder().encode('%PDF-1.7 unchanged report bytes');
    const b=browser(new Response(bytes,{headers:{'Content-Type':'application/pdf','Content-Disposition':`attachment; filename="${prefix}DAM Plan %28Nike%29.pdf"`}}));
    try{
      await downloadTurnitinFile({url:'https://storage.example/signed?token=test',filename:`${prefix}DAM Plan (Nike).pdf`});
      assert.equal(b.links[0].download,`${prefix}DAM Plan (Nike).pdf`);
      assert.equal(b.links[0].href,'blob:test-original-bytes');
      assert(b.links[0].clicked&&b.links[0].removed);
      assert.deepEqual(new Uint8Array(await b.blobs[0].arrayBuffer()),bytes);
      assert.equal(b.calls[0].options.credentials,'omit');
      assert.equal(b.calls[0].options.referrerPolicy,'no-referrer');
      assert.equal(b.revoked.length,0);assert.equal(b.timers[0].ms,60000);
      b.timers[0].fn();assert.deepEqual(b.revoked,['blob:test-original-bytes']);
    }finally{b.restore();}
  }
});

test('original filenames keep spaces, Unicode and literal percent text without decoding',async()=>{
  for(const filename of ['Original (final).docx','Résumé [v2] (修正).pdf','Research %28literal%29.doc']){
    const b=browser(new Response('original bytes'));
    try{await downloadTurnitinFile({url:'https://storage.example/source',filename});assert.equal(b.links[0].download,filename);}finally{b.restore();}
  }
});

test('failed downloads do not save an error page as a report',async()=>{
  const b=browser(new Response('expired link',{status:403}));
  try{await assert.rejects(downloadTurnitinFile({url:'https://storage.example/expired',filename:'SI_Test.pdf'}),/Could not download/);assert.equal(b.links.length,0);assert.equal(b.blobs.length,0);}finally{b.restore();}
});
