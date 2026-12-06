import { test } from "node:test";
import assert from "node:assert/strict";
import { compare } from "./compare-manifests.mjs";
const hash="a".repeat(32);
function fixture(global=62) {
  const items=n=>Array.from({length:n},(_,i)=>({name:"obj"+i}));
  return {tables:items(20).map(t=>({...t,rows:1,row_hash:hash})),sequences:items(19),functions:items(8),triggers:items(3),constraints:items(63),indexes:items(46),columns:items(253),policies:[],relations:items(39),menu_storage:{bucket:{public:true},objects:5,path_size_checksum:hash},auth:{global_count:global,linked_count:4,active_superadmins:2,unlinked_members:0,credential_checksum:hash}};
}
const pass=(a,b)=>compare(a,b).every(c=>c.ok);
test("match with only linked auth identities in target",()=>assert.equal(pass([{manifest:fixture()}],fixture(4)),true));
test("reject shared or contaminated target",()=>assert.equal(pass(fixture(),fixture()),false));
test("reject changed data even with same count",()=>{let b=fixture(4);b.tables[0].row_hash="b".repeat(32);assert.equal(pass(fixture(),b),false)});
test("reject missing constraint or trigger",()=>{for(const k of ["constraints","triggers"]){let b=fixture(4);b[k].pop();assert.equal(pass(fixture(),b),false)}});
test("reject auth loss, changed credential checksum, extra policy and storage discrepancy",()=>{for(const change of [b=>b.auth.linked_count--,b=>b.auth.credential_checksum="b".repeat(32),b=>b.policies.push({}),b=>b.menu_storage.objects--]){let b=fixture(4);change(b);assert.equal(pass(fixture(),b),false)}});
test("reject incomplete or empty input without throwing",()=>assert.equal(pass({},{}),false));
