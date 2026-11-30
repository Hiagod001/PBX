const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reconcileExtensionMemberships: reconcile } = require('../src/extension-memberships');
const base = { extensions: [{number:'701'}], queues: [{id:'12',members:['701','863','999']}], ringGroups: [{id:'team',members:['701','863']}] };
test('reusing a deleted number cannot inherit old queue or ring group memberships', () => {
  const next = reconcile(base, {...base,extensions:[...base.extensions,{number:'863',name:'Jesse'}]});
  assert.deepEqual(next.queues[0].members,['701','999']);
  assert.deepEqual(next.ringGroups[0].members,['701']);
  assert.deepEqual(base.queues[0].members,['701','863','999']);
});
test('deletion removes only that extension; unrelated stale numbers and other settings stay intact', () => {
  const next = reconcile(base,{...base,extensions:[]});
  assert.deepEqual(next.queues[0].members,['863','999']);
  assert.deepEqual(next.ringGroups[0].members,['863']);
});
test('renaming preserves memberships and explicit new membership is allowed', () => {
  assert.deepEqual(reconcile(base,{...base,extensions:[{number:'701',name:'New name'}]}).queues,base.queues);
  const next=reconcile(base,{...base,extensions:[...base.extensions,{number:'702'}],queues:[{id:'12',members:['701','702']}]});
  assert.deepEqual(next.queues[0].members,['701','702']);
});
